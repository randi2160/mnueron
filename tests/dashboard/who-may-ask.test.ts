import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDashboard, type DashboardHandle } from '../../src/dashboard/server.js';

const saved: unknown[] = [];
const provider: any = { list: async () => [{ id: 'm1', content: 'private' }], namespaces: async () => [], save: async (m: unknown) => { saved.push(m); return m; } };
let handle: DashboardHandle;
let port: number;

beforeAll(async () => {
  port = 20_000 + Math.floor(Math.random() * 20_000);
  handle = await startDashboard(provider, port);
});
afterAll(() => handle.close());

/** node:http, because fetch doesn't let a test choose Host or Origin. */
const ask = (headers: Record<string, string>, method = 'GET', body?: string) => new Promise<{ status: number; body: string; allow?: string }>((done, fail) => {
  const r = request({ port, host: '127.0.0.1', path: '/api/memories', method, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; }).on('end', () => done({ status: res.statusCode!, body: text, allow: res.headers['access-control-allow-origin'] as string }));
  });
  r.on('error', fail);
  r.end(body);
});

describe('the local server', () => {
  it('answers programs, the dashboard and extensions', async () => {
    for (const origin of [undefined, `http://localhost:${port}`, 'chrome-extension://abcdefghijklmnop', 'moz-extension://1b2c-3d']) {
      const r = await ask(origin ? { Origin: origin } : {});
      expect([origin, r.status, r.allow]).toEqual([origin, 200, origin]);
    }
  });

  it('tells websites nothing and saves nothing for them', async () => {
    for (const origin of ['https://evil.example', 'http://localhost:1', 'null', 'https://chrome-extension.evil.example', `http://localhost:${port}.evil.example`]) {
      const r = await ask({ Origin: origin });
      expect([origin, r.status, r.allow]).toEqual([origin, 403, undefined]);
      expect(r.body).not.toContain('private');
      expect((await ask({ Origin: origin, 'Content-Type': 'text/plain' }, 'POST', '{"content":"planted"}')).status).toBe(403);
    }
    expect(saved).toEqual([]);
  });

  it('refuses a name that a website made point to this computer', async () => {
    expect((await ask({ Host: `evil.example:${port}` })).status).toBe(403);
    expect((await ask({ Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` })).status).toBe(403);
  });
});
