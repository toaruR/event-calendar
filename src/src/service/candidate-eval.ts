import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { dryRun } from './dry-run.ts';
import type { DryRunRegion } from './dry-run.ts';
import { approveCandidate, cfgOf, nowOf } from './sources.ts';
import type { SourceDeps } from './sources.ts';

export interface CandidateEval {
  candidate_id: string;
  /** dry run extracted >= 1 item (approval would succeed) */
  ok: boolean;
  item_count: number;
  robots_allowed: boolean;
  /** first warnings, or the fetch error; null when clean */
  note: string | null;
  evaluated_at: string;
  /** set by reevaluateDue when the candidate met the auto-approve bar and was promoted to this source */
  auto_approved_source_id?: string;
}

/** Terms note recorded on sources promoted by the periodic re-evaluation. */
export const AUTO_APPROVE_NOTE = '再評価で自動承認';

const NOTE_MAX = 300;

/**
 * Re-crawl one proposed candidate: dry run (robots/SSRF/fetch/extract/region filter, no DB writes besides the
 * candidate row) and store the verdict on source_candidate (eval_* columns, robots_allowed refreshed).
 * Never approves: promotion to a source stays a user decision.
 */
export async function evaluateCandidate(db: DatabaseSync, candidateId: string, deps: SourceDeps): Promise<CandidateEval> {
  const c = db.prepare('SELECT id,region_id,url,spec_guess_json,status,robots_allowed FROM source_candidate WHERE id = ?').get(candidateId) as
    | { id: string; region_id: string; url: string; spec_guess_json: string | null; status: string; robots_allowed: number | null }
    | undefined;
  if (!c) throw new AppError('NOT_FOUND', `candidate not found: ${candidateId}`, { candidate_id: candidateId });
  if (c.status !== 'proposed') throw new AppError('CONFLICT', `candidate already ${c.status}`, { status: c.status });
  const region = (db.prepare('SELECT tz,center_lat,center_lon,radius_km,keywords_json FROM region WHERE id = ?').get(c.region_id) ?? null) as
    DryRunRegion | null;
  const spec = c.spec_guess_json ? (JSON.parse(c.spec_guess_json) as Record<string, unknown>) : undefined;
  const now = nowOf(deps);
  let ok = false;
  let items = 0;
  let robots = c.robots_allowed === 1;
  let note: string | null;
  try {
    const r = await dryRun(c.url, spec, { net: deps.net, config: cfgOf(deps), now, region });
    ok = r.ok;
    items = r.item_count;
    robots = r.robots_allowed;
    note = r.warnings.slice(0, 3).join('; ') || null;
  } catch (e) {
    note = e instanceof Error ? e.message : String(e);
  }
  if (note !== null && note.length > NOTE_MAX) note = `${note.slice(0, NOTE_MAX)}…`;
  const at = now.toISOString();
  db.prepare(
    `UPDATE source_candidate SET robots_allowed = ?, eval_at = ?, eval_ok = ?, eval_item_count = ?, eval_note = ?,
     eval_runs = eval_runs + 1 WHERE id = ? AND status = 'proposed'`,
  ).run(robots ? 1 : 0, at, ok ? 1 : 0, items, note, candidateId);
  return { candidate_id: candidateId, ok, item_count: items, robots_allowed: robots, note, evaluated_at: at };
}

/**
 * Periodic re-evaluation: proposed candidates never evaluated, or last evaluated candidate_reeval_interval_sec ago,
 * oldest first, at most candidate_reeval_batch per call. Errors are per candidate. Approved/rejected are left alone.
 * With candidate_auto_approve, a candidate whose dry run is allowed by robots.txt and yields at least
 * candidate_auto_approve_min_items items is approved like the GUI does (no redistribution).
 */
export async function reevaluateDue(db: DatabaseSync, deps: SourceDeps): Promise<CandidateEval[]> {
  const cfg = cfgOf(deps);
  if (cfg.candidate_reeval_interval_sec <= 0 || cfg.candidate_reeval_batch <= 0) return [];
  const now = nowOf(deps);
  const cutoff = new Date(now.getTime() - cfg.candidate_reeval_interval_sec * 1000).toISOString();
  const due = db.prepare(
    `SELECT id FROM source_candidate WHERE status = 'proposed' AND (eval_at IS NULL OR eval_at <= ?)
     ORDER BY eval_at IS NOT NULL, eval_at, found_at, id LIMIT ?`,
  ).all(cutoff, Math.trunc(cfg.candidate_reeval_batch)) as Array<{ id: string }>;
  const out: CandidateEval[] = [];
  for (const { id } of due) {
    let r: CandidateEval;
    try { r = await evaluateCandidate(db, id, deps); } catch { continue; /* status changed meanwhile: skip */ }
    if (cfg.candidate_auto_approve && r.ok && r.robots_allowed && r.item_count >= cfg.candidate_auto_approve_min_items) {
      try {
        const a = await approveCandidate(db, id, { terms_note: AUTO_APPROVE_NOTE, allow_redistribute: false }, deps);
        r.auto_approved_source_id = a.source.id;
      } catch (e) {
        // e.g. the page changed between the two fetches: stays proposed, retried at the next re-evaluation
        const note = `auto approve failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, NOTE_MAX);
        db.prepare('UPDATE source_candidate SET eval_note = ? WHERE id = ?').run(note, id);
        r.note = note;
      }
    }
    out.push(r);
  }
  return out;
}
