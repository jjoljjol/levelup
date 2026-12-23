// 테스트용 D1 어댑터 — Cloudflare D1 API(prepare/bind/first/all/run/batch)를 node:sqlite 로 흉내낸다.
// Node 22.12+: `node --experimental-sqlite --test test/`

import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(HERE, '../../migrations');

function normalizeParam(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

class NodePreparedStatement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.params = [];
  }
  bind(...params) {
    this.params = params.map(normalizeParam);
    return this;
  }
  _stmt() {
    return this.db.prepare(this.sql);
  }
  async first(col) {
    const row = this._stmt().get(...this.params);
    if (!row) return null;
    if (col !== undefined) return row[col] ?? null;
    return { ...row };
  }
  async all() {
    const rows = this._stmt().all(...this.params);
    return { success: true, results: rows.map((r) => ({ ...r })), meta: { changes: 0 } };
  }
  async run() {
    const info = this._stmt().run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0) },
    };
  }
}

/** in-memory(또는 파일) SQLite 를 D1 호환 객체로 감싼다 */
export function createTestD1(filename = ':memory:') {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON');
  return {
    _db: db,
    prepare(sql) {
      return new NodePreparedStatement(db, sql);
    },
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of statements) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
    async exec(sql) {
      db.exec(sql);
      return { count: 1 };
    },
    close() {
      db.close();
    },
  };
}

/** migrations/*.sql 을 이름순으로 적용 */
export function applyMigrations(d1, dir = MIGRATIONS_DIR) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of files) {
    d1._db.exec(readFileSync(path.join(dir, f), 'utf8'));
  }
  return files;
}

export function createMigratedD1() {
  const d1 = createTestD1();
  applyMigrations(d1);
  return d1;
}
