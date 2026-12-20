import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchEvents } from '../service/events.ts';
import { buildCalendar } from '../ics/calendar.ts';
import { AppError } from '../errors.ts';
import { openWithDefaultApp } from '../os/open-file.ts';
import type { Router, RouteCtx } from './server.ts';

const DAY_MS = 86_400_000;

function calendarFor({ core, params, query }: RouteCtx, path: string) {
  const file = params['file']!;
  if (!file.endsWith('.ics')) throw new AppError('NOT_FOUND', `no route: ${path}`, { path });
  const regionId = file.slice(0, -4);
  const now = core.deps.net.clock.now();
  const input: Record<string, string> = {};
  for (const k of ['from', 'to']) {
    const v = query.get(k);
    if (v !== null) input[k] = v;
  }
  const from = input['from'] ?? new Date(now - 90 * DAY_MS).toISOString();
  const to = input['to'] ?? new Date(now + 365 * DAY_MS).toISOString();
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to)) || Date.parse(from) > Date.parse(to)) {
    throw new AppError('INVALID_ARGUMENT', 'invalid from/to range', { from, to });
  }
  const eventId = query.get('event_id');
  const cal = buildCalendar(core.db, regionId, { from, to, now, ...(eventId ? { eventId } : {}), ...(core.deps.config ? { config: core.deps.config } : {}) });
  return { cal, regionId, eventId };
}

/** Temp-file name from untrusted ids: keep only safe characters. */
function safeName(...parts: (string | null)[]): string {
  return parts.filter(Boolean).join('-').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) || 'calendar';
}

export function registerEventRoutes(r: Router): void {
  r.add('GET', '/events', ({ core, query }) => {
    const input: Record<string, string> = {};
    for (const k of ['region_id', 'from', 'to', 'q', 'source']) {
      const v = query.get(k);
      if (v !== null) input[k] = v;
    }
    return { body: searchEvents(core.db, input) };
  });

  // The router only supports whole-segment parameters, so `{region}.ics` is handled as `{file}` + suffix check.
  r.add('GET', '/calendar/{file}', (ctx) => {
    const { cal } = calendarFor(ctx, `GET /calendar/${ctx.params['file']}`);
    const headers = { 'content-type': 'text/calendar; charset=utf-8', etag: cal.etag };
    const inm = ctx.req.headers['if-none-match'];
    if (typeof inm === 'string' && inm.split(',').some((t) => t.trim() === cal.etag || t.trim() === '*')) {
      return { status: 304, headers };
    }
    return { raw: cal.body, headers };
  });

  // Open the ICS with the OS default app on the daemon host (GUI only: X-GUI-Token is mandatory, blocking CSRF).
  r.add('POST', '/calendar/{file}/open', (ctx) => {
    if (ctx.req.headers['x-gui-token'] === undefined) throw new AppError('INVALID_ARGUMENT', 'X-GUI-Token required', {});
    const { cal, regionId, eventId } = calendarFor(ctx, `POST /calendar/${ctx.params['file']}/open`);
    const dir = join(tmpdir(), 'event-calendar');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${safeName(regionId, eventId)}.ics`);
    writeFileSync(path, cal.body, 'utf8');
    (ctx.core.openFile ?? openWithDefaultApp)(path);
    return { body: { opened: true, path } };
  });
}
