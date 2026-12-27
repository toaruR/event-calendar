import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { applyRunOutcome } from '../src/jobs/source-state.ts';
import { setupDb } from './helpers/run-helpers.ts';

const lastSuccess = (db: ReturnType<typeof openDb>, id = 's1'): unknown =>
  db.prepare('SELECT last_success_at FROM source WHERE id = ?').get(id)!['last_success_at'];

test('applyRunOutcome records last_success_at on ok / not_modified / partial only', () => {
  const { db } = setupDb();
  applyRunOutcome(db, 's1', 'failed', { nowIso: '2026-12-01T00:00:00.000Z' });
  assert.equal(lastSuccess(db), null);
  applyRunOutcome(db, 's1', 'ok', { nowIso: '2026-12-02T00:00:00.000Z' });
  assert.equal(lastSuccess(db), '2026-12-02T00:00:00.000Z');
  applyRunOutcome(db, 's1', 'failed', { nowIso: '2026-12-03T00:00:00.000Z' });
  assert.equal(lastSuccess(db), '2026-12-02T00:00:00.000Z', 'a failure keeps the previous success');
  applyRunOutcome(db, 's1', 'not_modified', { nowIso: '2026-12-04T00:00:00.000Z' });
  assert.equal(lastSuccess(db), '2026-12-04T00:00:00.000Z');
  applyRunOutcome(db, 's1', 'partial', { nowIso: '2026-12-05T00:00:00.000Z' });
  assert.equal(lastSuccess(db), '2026-12-05T00:00:00.000Z');
  applyRunOutcome(db, 's1', 'ok');
  assert.equal(lastSuccess(db), '2026-12-05T00:00:00.000Z', 'no timestamp given: unchanged');
});

test('openDb fills a missing last_success_at from the latest successful run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ec-lastok-'));
  try {
    const path = join(dir, 'ec.db');
    const db = openDb(path);
    db.exec("INSERT INTO region(id,name,tz) VALUES('r1','r','Asia/Tokyo')");
    for (const id of ['a', 'b']) {
      db.prepare("INSERT INTO source(id,region_id,url,kind,terms_note,allow_redistribute) VALUES(?,'r1','https://x.example/','rss','n',0)").run(id);
    }
    const run = db.prepare('INSERT INTO run(id,source_id,finished_at,outcome) VALUES(?,?,?,?)');
    run.run('1', 'a', '2026-12-10T00:00:00.000Z', 'ok');
    run.run('2', 'a', '2026-12-11T00:00:00.000Z', 'not_modified');
    run.run('3', 'a', '2026-12-12T00:00:00.000Z', 'failed');
    run.run('4', 'b', '2026-12-12T00:00:00.000Z', 'failed');
    db.close();
    const db2 = openDb(path);
    assert.equal(lastSuccess(db2, 'a'), '2026-12-11T00:00:00.000Z');
    assert.equal(lastSuccess(db2, 'b'), null);
    db2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
