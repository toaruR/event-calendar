import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.ts';
import { defaultConfig } from '../src/config.ts';
import type { Config } from '../src/config.ts';
import type { Clock } from '../src/clock.ts';
import { RateLimiter } from '../src/net/rate-limiter.ts';
import { RobotsCache } from '../src/net/robots.ts';
import type { FetchStageDeps } from '../src/pipeline/fetch-stage.ts';
import { upsertRegion } from '../src/service/regions.ts';
import type { SourceDeps } from '../src/service/sources.ts';
import { listCandidates, rejectCandidate } from '../src/service/discover.ts';
import { evaluateCandidate, reevaluateDue } from '../src/service/candidate-eval.ts';
import { candidateEval, renderCandidates } from '../gui/render.js';
import { startMockServer } from './helpers/mock-server.ts';
import type { MockServer } from './helpers/mock-server.ts';

const jsonld3 = readFileSync(new URL('./fixtures/jsonld-3.html', import.meta.url), 'utf8');
const DAY = 86400_000;

class AutoClock implements Clock {
  t = Date.parse('2026-10-01T00:00:00Z');
  now(): number { return this.t; }
  async sleep(ms: number): Promise<void> { this.t += ms; }
}

let srv: MockServer;
let page = '<html><body>まだ告知はありません</body></html>';
let robots = 'User-agent: *\nAllow: /';
before(async () => {
  srv = await startMockServer();
  srv.route('/robots.txt', (_q, res) => { res.setHeader('content-type', 'text/plain'); res.end(robots); });
  srv.route('/events', (_q, res) => { res.setHeader('content-type', 'text/html'); res.end(page); });
  srv.text('/ok', jsonld3);
  srv.route('/down', (_q, res) => { res.statusCode = 503; res.end('down'); });
});
after(async () => { await srv.close(); });

function setup(over: Partial<Config> = {}) {
  const db = openDb(':memory:');
  upsertRegion(db, 'r1', { name: '世田谷', tz: 'Asia/Tokyo', keywords: ['世田谷'] });
  const clock = new AutoClock();
  const config: Config = { ...defaultConfig(), ssrf_allowlist: ['127.0.0.1'], candidate_auto_approve: false, ...over };
  const net: FetchStageDeps = {
    clock, rand: () => 0.5, limiter: new RateLimiter(config.host_rate, clock), robotsCache: new RobotsCache(),
    config: { ssrf_allowlist: ['127.0.0.1'] },
  };
  const deps: SourceDeps = { net, config };
  let n = 0;
  const addCandidate = (path: string, status = 'proposed'): string => {
    const id = `c${++n}`;
    db.prepare("INSERT INTO source_candidate(id,region_id,url,kind_guess,robots_allowed,status,found_at) VALUES(?,?,?,'html',1,?,?)")
      .run(id, 'r1', `${srv.base}${path}`, status, new Date(clock.now() + n * 1000).toISOString());
    return id;
  };
  return { db, deps, clock, addCandidate };
}

test('candidate with no events yet is re-evaluated after the interval and then shows its items', async () => {
  page = '<html><body>まだ告知はありません</body></html>';
  const { db, deps, clock, addCandidate } = setup();
  const id = addCandidate('/events');
  const first = await reevaluateDue(db, deps);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.ok, false);
  assert.equal(first[0]!.item_count, 0);
  // not due again before candidate_reeval_interval_sec
  clock.t += DAY;
  assert.deepEqual(await reevaluateDue(db, deps), []);
  page = jsonld3;
  clock.t += 7 * DAY;
  const second = await reevaluateDue(db, deps);
  assert.equal(second.length, 1);
  assert.equal(second[0]!.ok, true);
  assert.ok(second[0]!.item_count > 0);
  const c = listCandidates(db).candidates.find((x) => x.id === id)!;
  assert.equal(c.status, 'proposed', 're-evaluation never approves');
  assert.equal(c.eval_ok, true);
  assert.equal(c.eval_item_count, second[0]!.item_count);
  assert.equal(c.eval_runs, 2);
  assert.equal(c.evaluated_at, second[0]!.evaluated_at);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM source').get()!['n'], 0);
});

test('fetch failures are recorded; rejected candidates are skipped; batch limits each pass, oldest first', async () => {
  const { db, deps, addCandidate } = setup({ candidate_reeval_batch: 2 });
  const down = addCandidate('/down');
  const ok = addCandidate('/ok');
  const rej = addCandidate('/ok', 'rejected');
  const third = addCandidate('/ok');
  const pass1 = await reevaluateDue(db, deps);
  assert.equal(pass1.length, 2);
  const pass2 = await reevaluateDue(db, deps);
  assert.deepEqual(pass2.map((r) => r.candidate_id), [third]);
  const all = new Map([...pass1, ...pass2].map((r) => [r.candidate_id, r]));
  assert.ok(!all.has(rej));
  assert.equal(all.get(down)!.ok, false);
  assert.match(all.get(down)!.note ?? '', /fetch failed/);
  assert.equal(all.get(ok)!.ok, true);
  await assert.rejects(evaluateCandidate(db, rej, deps), (e: any) => e.code === 'CONFLICT');
  rejectCandidate(db, ok);
  assert.equal(listCandidates(db, { status: 'rejected' }).candidates.length, 2);
});

test('robots.txt changes are picked up on re-evaluation', async () => {
  robots = 'User-agent: *\nDisallow: /';
  try {
    const { db, deps, addCandidate } = setup();
    const id = addCandidate('/ok');
    const r = await evaluateCandidate(db, id, deps);
    assert.equal(r.robots_allowed, false);
    assert.equal(listCandidates(db).candidates[0]!.robots_allowed, false);
  } finally { robots = 'User-agent: *\nAllow: /'; }
});

test('auto approve: a candidate with enough items becomes an enabled source; too few items stays proposed', async () => {
  const { db, deps, addCandidate } = setup({ candidate_auto_approve: true, candidate_auto_approve_min_items: 3 });
  const good = addCandidate('/ok');
  const r = await reevaluateDue(db, deps);
  assert.equal(r.length, 1);
  assert.ok(r[0]!.item_count >= 3, `items: ${r[0]!.item_count}`);
  const sid = r[0]!.auto_approved_source_id;
  assert.ok(sid);
  const src = db.prepare('SELECT enabled,state,allow_redistribute,terms_note,url FROM source WHERE id = ?').get(sid!)!;
  assert.equal(src['enabled'], 1);
  assert.equal(src['state'], 'active');
  assert.equal(src['allow_redistribute'], 0);
  assert.equal(src['terms_note'], '再評価で自動承認');
  assert.equal(listCandidates(db, { status: 'approved' }).candidates[0]!.id, good);

  const { db: db2, deps: deps2, addCandidate: add2 } = setup({ candidate_auto_approve: true, candidate_auto_approve_min_items: 99 });
  add2('/ok');
  const r2 = await reevaluateDue(db2, deps2);
  assert.equal(r2[0]!.ok, true);
  assert.equal(r2[0]!.auto_approved_source_id, undefined);
  assert.equal(listCandidates(db2).candidates.length, 1);
  assert.equal(db2.prepare('SELECT COUNT(*) n FROM source').get()!['n'], 0);
});

test('interval 0 disables re-evaluation', async () => {
  const { db, deps, addCandidate } = setup({ candidate_reeval_interval_sec: 0 });
  addCandidate('/ok');
  assert.deepEqual(await reevaluateDue(db, deps), []);
});

test('openDb adds the eval columns to an existing database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ec-reeval-'));
  try {
    const path = join(dir, 'old.db');
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE source_candidate (id TEXT PRIMARY KEY, region_id TEXT NOT NULL, url TEXT NOT NULL, kind_guess TEXT,
      robots_allowed INTEGER, spec_guess_json TEXT, status TEXT NOT NULL, found_at TEXT)`);
    old.exec("INSERT INTO source_candidate(id,region_id,url,status) VALUES('x','r','https://a.example/','proposed')");
    old.close();
    const db = openDb(path);
    const cols = (db.prepare('PRAGMA table_info(source_candidate)').all() as Array<{ name: string }>).map((c) => c.name);
    for (const c of ['eval_at', 'eval_ok', 'eval_item_count', 'eval_note', 'eval_runs']) assert.ok(cols.includes(c), c);
    assert.equal(db.prepare("SELECT eval_runs FROM source_candidate WHERE id = 'x'").get()!['eval_runs'], 0);
    db.close();
    openDb(path).close(); // idempotent
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('GUI shows the last evaluation per candidate', () => {
  assert.equal(candidateEval({ evaluated_at: null }), '未評価');
  const at = new Date(2026, 9, 8, 12).toISOString();
  assert.equal(candidateEval({ evaluated_at: at, eval_ok: true, eval_item_count: 3 }), '再評価: 3件 (10/8)');
  assert.equal(candidateEval({ evaluated_at: at, eval_ok: false, eval_item_count: 0, eval_note: 'fetch failed: x' }), '再評価: 0件 (10/8) fetch failed: x');
  const html = renderCandidates([{ id: 'a', url: 'https://a.example/', robots_allowed: true, evaluated_at: at, eval_ok: true, eval_item_count: 3 }]);
  assert.match(html, /class="eval good">再評価: 3件/);
});
