// levelup — D1 헬퍼 (전부 prepared statement 바인딩)

export function nowIso() {
  return new Date().toISOString();
}

/** D1 bind() 는 undefined/boolean 을 받지 않는다 → null / 0·1 로 정규화 */
function cleanParams(params) {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

export function stmt(db, sql, ...params) {
  return db.prepare(sql).bind(...cleanParams(params));
}

export async function first(db, sql, ...params) {
  const row = await stmt(db, sql, ...params).first();
  return row ?? null;
}

export async function all(db, sql, ...params) {
  const res = await stmt(db, sql, ...params).all();
  return res?.results ?? [];
}

export async function run(db, sql, ...params) {
  const res = await stmt(db, sql, ...params).run();
  return res?.meta ?? {};
}
