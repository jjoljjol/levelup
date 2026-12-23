// levelup — 하루 다이어리(digest) 집계 + daily_digest 스냅샷 + Cron

import { first, all, run, nowIso } from '../db.js';
import { kstDayRange, todayKst, yesterdayKst, serializeItem, serializeEvent } from '../domain.js';
import { getItemRowById, getAgentNames } from './store.js';

export function fmtKstTime(iso) {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  return new Date(t + 9 * 60 * 60 * 1000).toISOString().slice(11, 16);
}

export async function computeDigest(env, dateStr) {
  const db = env.DB;
  const { startIso, endIso } = kstDayRange(dateStr);

  const doneRows = await all(
    db,
    `SELECT * FROM items WHERE status = 'DONE' AND closed_at >= ? AND closed_at < ? ORDER BY closed_at DESC, id DESC`,
    startIso,
    endIso
  );
  const createdRows = await all(
    db,
    `SELECT * FROM items WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC, id DESC`,
    startIso,
    endIso
  );
  const blockedRows = await all(
    db,
    `SELECT * FROM items i
      WHERE i.status = 'BLOCKED'
        AND (
          (i.updated_at >= ? AND i.updated_at < ?)
          OR EXISTS (
            SELECT 1 FROM events e
             WHERE e.item_id = i.id
               AND e.event_type = 'STATUS_CHANGE'
               AND e.created_at >= ? AND e.created_at < ?
               AND e.meta LIKE '%"to":"BLOCKED"%'
          )
        )
      ORDER BY i.updated_at DESC, i.id DESC`,
    startIso,
    endIso,
    startIso,
    endIso
  );
  const inProgRow = await first(db, `SELECT COUNT(*) AS c FROM items WHERE status = 'IN_PROGRESS'`);

  const dayEvents = await all(
    db,
    `SELECT * FROM events WHERE created_at >= ? AND created_at < ? ORDER BY created_at ASC, id ASC`,
    startIso,
    endIso
  );
  const byItem = new Map();
  for (const e of dayEvents) {
    if (!byItem.has(e.item_id)) byItem.set(e.item_id, []);
    byItem.get(e.item_id).push(e);
  }
  const names = await getAgentNames(db);
  const changed = [];
  for (const [itemId, evts] of byItem.entries()) {
    const row = await getItemRowById(db, itemId);
    if (!row) continue;
    changed.push({
      ...serializeItem(row),
      events: evts.map((e) => serializeEvent(e, { agentName: names[e.agent_id] ?? e.agent_id })),
      _last: evts[evts.length - 1].created_at,
    });
  }
  changed.sort((a, b) => (a._last < b._last ? 1 : a._last > b._last ? -1 : 0));
  for (const c of changed) delete c._last;

  const done = doneRows.map(serializeItem);
  const created = createdRows.map(serializeItem);
  const blocked = blockedRows.map(serializeItem);
  const counts = {
    done: done.length,
    created: created.length,
    blocked: blocked.length,
    in_progress: Number(inProgRow?.c ?? 0),
    changed: changed.length,
  };

  const summary_md = buildSummaryMd(dateStr, counts, { done, created, blocked, names });

  return {
    date: dateStr,
    counts,
    done,
    created,
    blocked,
    changed,
    summary_md,
    generated_at: nowIso(),
  };
}

function buildSummaryMd(dateStr, counts, { done, created, blocked, names }) {
  const lines = [];
  lines.push(
    `- 완료 ${counts.done}건 · 새로 ${counts.created}건 · 막힘 ${counts.blocked}건 · 진행 중 ${counts.in_progress}건 · 변경 ${counts.changed}건`
  );
  const who = (id) => (id ? names[id] || id : '-');
  if (done.length) {
    lines.push('', '### 완료');
    for (const it of done) lines.push(`- ${it.title} (${who(it.owner_agent)}, ${fmtKstTime(it.closed_at)})`);
  }
  if (created.length) {
    lines.push('', '### 새로 열림');
    for (const it of created) lines.push(`- ${it.title} (${who(it.owner_agent)})`);
  }
  if (blocked.length) {
    lines.push('', '### 막힘');
    for (const it of blocked) lines.push(`- ${it.title} (${who(it.owner_agent)})`);
  }
  return lines.join('\n');
}

/** 실시간 계산 + daily_digest 캐시 upsert */
export async function coreDigest(env, dateStr) {
  const digest = await computeDigest(env, dateStr);
  const db = env.DB;
  const ids = [...new Set([...digest.done, ...digest.created, ...digest.blocked, ...digest.changed].map((x) => x.id))];
  await run(
    db,
    `INSERT INTO daily_digest (date, summary_md, counts_json, item_ids_json, generated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET
       summary_md    = excluded.summary_md,
       counts_json   = excluded.counts_json,
       item_ids_json = excluded.item_ids_json,
       generated_at  = excluded.generated_at`,
    dateStr,
    digest.summary_md,
    JSON.stringify(digest.counts),
    JSON.stringify(ids),
    digest.generated_at
  );
  return digest;
}

/** Cron (`5 15 * * *` UTC = 00:05 KST): 전날(KST) 다이어리 스냅샷 */
export async function handleScheduled(event, env) {
  const now = new Date((event && event.scheduledTime) || Date.now());
  const date = yesterdayKst(now);
  return coreDigest(env, date);
}

export { todayKst };
