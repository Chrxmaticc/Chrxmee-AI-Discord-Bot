// utils/state.ts
// Postgres-backed Map for everything the bot used to keep in client.memory.
// Reads stay synchronous (the cache is hydrated once at startup); writes are
// debounced and saved to the bot_state table.

import type { Pool, QueryResultRow } from "pg";

export interface PersistentMapOptions {
  table?: string;
  debounceMs?: number;
  ignore?: ((key: string) => boolean) | null;
}

interface StateRow extends QueryResultRow {
  key: string;
  value: unknown;
}

export class PersistentMap<V = unknown> extends Map<string, V> {
  pool: Pool | null;
  table: string;
  debounceMs: number;
  ignore: ((key: string) => boolean) | null;
  private _timers = new Map<string, NodeJS.Timeout>();
  private _backoffUntil = 0;

  constructor(pool: Pool | null | undefined, options: PersistentMapOptions = {}) {
    super();
    this.pool = pool ?? null;
    this.table = options.table || "bot_state";
    this.debounceMs = options.debounceMs ?? 250;
    this.ignore = options.ignore || null;
  }

  private _persists(key: string): boolean {
    return !this.ignore || !this.ignore(key);
  }

  async init(): Promise<boolean> {
    if (!this.pool) return false;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS bot_state (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    const res = await this.pool.query<StateRow>(`SELECT key, value FROM bot_state`);
    for (const row of res.rows) {
      if (!this._persists(row.key)) continue;
      // keep anything that was written in memory before hydration finished
      if (!super.has(row.key)) super.set(row.key, row.value as V);
      else this._schedule(row.key);
    }
    return true;
  }

  set(key: string, value: V): this {
    super.set(key, value);
    const k = String(key);
    if (this._persists(k)) this._schedule(k);
    return this;
  }

  delete(key: string): boolean {
    const k = String(key);
    const had = super.delete(key);
    const timer = this._timers.get(k);
    if (timer) {
      clearTimeout(timer);
      this._timers.delete(k);
    }
    if (had && this.pool) {
      this.pool
        .query(`DELETE FROM ${this.table} WHERE key = $1`, [k])
        .catch((err: Error) => console.error("[state] delete failed:", err.message));
    }
    return had;
  }

  clear(): void {
    for (const timer of this._timers.values()) clearTimeout(timer);
    this._timers.clear();
    super.clear();
    if (this.pool) {
      this.pool
        .query(`DELETE FROM ${this.table}`)
        .catch((err: Error) => console.error("[state] clear failed:", err.message));
    }
  }

  private _schedule(key: string): void {
    if (!this.pool || !this._persists(key)) return;
    const old = this._timers.get(key);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      this._timers.delete(key);
      void this._flush(key);
    }, this.debounceMs);
    if (typeof timer.unref === "function") timer.unref();
    this._timers.set(key, timer);
  }

  private async _flush(key: string): Promise<void> {
    if (!this.pool || !super.has(key) || !this._persists(key)) return;
    if (Date.now() < this._backoffUntil) return;
    const value = super.get(key);
    let json: string | undefined;
    try {
      json = JSON.stringify(value === undefined ? null : value, (_k: string, v: unknown) =>
        typeof v === "bigint" ? v.toString() : v
      );
    } catch (err) {
      console.error("[state] serialize failed for", key, ":", err instanceof Error ? err.message : String(err));
      return;
    }
    if (json === undefined) json = "null";
    try {
      await this.pool.query(
        `INSERT INTO ${this.table} (key, value, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [key, json]
      );
    } catch (err) {
      this._backoffUntil = Date.now() + 30000;
      console.error("[state] save failed for", key, ":", err instanceof Error ? err.message : String(err));
    }
  }

  async flushAll(): Promise<void> {
    for (const timer of this._timers.values()) clearTimeout(timer);
    this._timers.clear();
    const keys = [...this.keys()].map(String);
    await Promise.all(keys.map((key) => this._flush(key)));
  }
}
