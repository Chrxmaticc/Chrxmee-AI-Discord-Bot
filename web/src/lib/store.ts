// Tiny JSON record store.
// Uses Postgres (DATABASE_URL) when present, otherwise a file in /tmp (lost on cold start).
// Tables are created lazily, so no migration step is needed.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

type Row = Record<string, any>;

const g = globalThis as unknown as { __pgPool?: any };
let schemaReady: Promise<void> | null = null;

function hasDb() {
  return Boolean(process.env.DATABASE_URL);
}

async function pool() {
  if (!hasDb()) return null;
  if (!g.__pgPool) {
    const { Pool } = await import("pg");
    g.__pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 3,
      ssl: process.env.DATABASE_URL!.includes("localhost") ? undefined : { rejectUnauthorized: false },
    });
  }
  return g.__pgPool;
}

async function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const p = await pool();
      if (!p) return;
      await p.query(`CREATE TABLE IF NOT EXISTS kv (
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        data JSONB NOT NULL,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (collection, id)
      )`);
      await p.query(`CREATE INDEX IF NOT EXISTS kv_collection_idx ON kv (collection)`);
    })().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

const TMP = path.join("/tmp", "chromed-web");
function filePath(collection: string) {
  return path.join(TMP, `${collection}.json`);
}
function readFile(collection: string): Row[] {
  try {
    return JSON.parse(fs.readFileSync(filePath(collection), "utf8"));
  } catch {
    return [];
  }
}
function writeFile(collection: string, rows: Row[]) {
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(filePath(collection), JSON.stringify(rows));
}

export function newId(prefix = "") {
  return prefix + crypto.randomBytes(8).toString("hex");
}

export async function insert(collection: string, data: Row, id?: string): Promise<Row> {
  const now = Date.now();
  const row = { id: id || data.id || newId(), ...data, createdAt: data.createdAt ?? now, updatedAt: now };
  const p = await pool();
  if (p) {
    await ensureSchema();
    await p.query(
      `INSERT INTO kv (collection, id, data, created_at, updated_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (collection, id) DO UPDATE SET data = $3, updated_at = $5`,
      [collection, row.id, JSON.stringify(row), row.createdAt, row.updatedAt]
    );
    return row;
  }
  const rows = readFile(collection);
  const i = rows.findIndex((r) => r.id === row.id);
  if (i >= 0) rows[i] = row;
  else rows.push(row);
  writeFile(collection, rows);
  return row;
}

export async function get(collection: string, id: string): Promise<Row | null> {
  const p = await pool();
  if (p) {
    await ensureSchema();
    const r = await p.query(`SELECT data FROM kv WHERE collection=$1 AND id=$2`, [collection, id]);
    return r.rows[0]?.data || null;
  }
  return readFile(collection).find((r) => r.id === id) || null;
}

export async function update(collection: string, id: string, patch: Row): Promise<Row | null> {
  const cur = await get(collection, id);
  if (!cur) return null;
  return insert(collection, { ...cur, ...patch, id }, id);
}

export async function remove(collection: string, id: string): Promise<void> {
  const p = await pool();
  if (p) {
    await ensureSchema();
    await p.query(`DELETE FROM kv WHERE collection=$1 AND id=$2`, [collection, id]);
    return;
  }
  writeFile(collection, readFile(collection).filter((r) => r.id !== id));
}

export async function list(collection: string, max = 200): Promise<Row[]> {
  const p = await pool();
  if (p) {
    await ensureSchema();
    const r = await p.query(`SELECT data FROM kv WHERE collection=$1 ORDER BY updated_at DESC LIMIT $2`, [collection, max]);
    return r.rows.map((x: any) => x.data);
  }
  return readFile(collection).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, max);
}

export async function findBy(collection: string, key: string, value: any): Promise<Row[]> {
  const rows = await list(collection, 1000);
  return rows.filter((r) => r[key] === value);
}

/** Shared key/value settings (GitHub tokens, owner email, etc.). */
export async function getSetting<K = Row>(key: string, fallback: K): Promise<K> {
  const r = await get("settings", key);
  return (r?.value as K) ?? fallback;
}
export async function setSetting(key: string, value: any) {
  return insert("settings", { value }, key);
}
