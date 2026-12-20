import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bootHttp } from './helpers/http-helpers.ts';
import { icsOpenPath } from '../gui/app.js';

test('POST /calendar/{region}.ics/open writes the ICS and opens it; token required', async () => {
  const s = await bootHttp();
  try {
    const opened: string[] = [];
    s.core.openFile = (p) => { opened.push(p); };
    s.db.prepare('INSERT INTO source(id,region_id,url,kind,terms_note,allow_redistribute) VALUES(?,?,?,?,?,?)').run('s1', 'r1', 'http://s1.test/', 'ical', 'n', 1);
    s.db.prepare(`INSERT INTO event(id,region_id,title,start_utc,all_day,tz,status,first_seen_at,last_seen_at,seq)
      VALUES('e1','r1','夏祭り','2026-11-03T10:00:00Z',0,'Asia/Tokyo','confirmed','2026-10-01T00:00:00Z','2026-10-01T00:00:00Z',0)`).run();
    s.db.prepare("INSERT INTO event_source_ref(event_id,source_id,source_uid) VALUES('e1','s1','u1')").run();
    const r = await s.call('POST', '/calendar/r1.ics/open?event_id=e1&from=2026-11-03T10:00:00Z&to=2026-11-03T10:00:00Z');
    assert.equal(r.status, 200);
    assert.equal(opened.length, 1);
    assert.match(opened[0]!, /r1-e1\.ics$/);
    assert.match(readFileSync(opened[0]!, 'utf8'), /夏祭り/);
    const port = (s.h.server.address() as { port: number }).port;
    const noToken = await fetch(`http://127.0.0.1:${port}/calendar/r1.ics/open`, { method: 'POST' });
    assert.equal(noToken.status, 400);
    assert.equal(opened.length, 1);
    const bad = await s.call('POST', '/calendar/r1.txt/open');
    assert.equal(bad.status, 404);
  } finally { await s.stop(); }
});

test('icsOpenPath appends /open before the query', () => {
  assert.equal(icsOpenPath('/calendar/r1.ics?event_id=e1'), '/calendar/r1.ics/open?event_id=e1');
});
