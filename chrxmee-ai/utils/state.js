// utils/state.js
// Postgres-backed Map for everything the bot used to keep in client.memory.
// Reads stay synchronous (the cache is hydrated once at startup); writes are
// debounced and saved to the bot_state table.

class PersistentMap extends Map {
  constructor(pool, options = {}) {
    super();
    this.pool = pool;
    this.table = options.table || "bot_state";
    this.debounceMs = options.debounceMs ?? 250;
    this.ignore = options.ignore || null;
    this._timers = new Map();
    this._backoffUntil = 0;
  }

  _persists(key) {
    return !this.ignore || !this.ignore(key);
  }

  async init() {
    if (!this.pool) return false;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS bot_state (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    const res = await this.pool.query(`SELECT key, value FROM bot_state`);
    for (const row of res.rows) {
      if (!this._persists(row.key)) continue;
      // keep anything that was written in memory before hydration finished
      if (!super.has(row.key)) super.set(row.key, row.value);
      else this._schedule(row.key);
    }
    return true;
  }

  set(key, value) {
    super.set(key, value);
    const k = String(key);
    if (this._persists(k)) this._schedule(k);
    return this;
  }

  delete(key) {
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
        .catch((err) => console.error("[state] delete failed:", err.message));
    }
    return had;
  }

  clear() {
    for (const timer of this._timers.values()) clearTimeout(timer);
    this._timers.clear();
    super.clear();
    if (this.pool) {
      this.pool
        .query(`DELETE FROM ${this.table}`)
        .catch((err) => console.error("[state] clear failed:", err.message));
    }
  }

  _schedule(key) {
    if (!this.pool || !this._persists(key)) return;
    const old = this._timers.get(key);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      this._timers.delete(key);
      this._flush(key);
    }, this.debounceMs);
    if (typeof timer.unref === "function") timer.unref();
    this._timers.set(key, timer);
  }

  async _flush(key) {
    if (!this.pool || !super.has(key) || !this._persists(key)) return;
    if (Date.now() < this._backoffUntil) return;
    const value = super.get(key);
    let json;
    try {
      json = JSON.stringify(value === undefined ? null : value, (_k, v) =>
        typeof v === "bigint" ? v.toString() : v
      );
    } catch (err) {
      console.error("[state] serialize failed for", key, ":", err.message);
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
      console.error("[state] save failed for", key, ":", err.message);
    }
  }

  async flushAll() {
    for (const timer of this._timers.values()) clearTimeout(timer);
    this._timers.clear();
    const keys = [...this.keys()].map(String);
    await Promise.all(keys.map((key) => this._flush(key)));
  }
}

module.exports = { PersistentMap };
