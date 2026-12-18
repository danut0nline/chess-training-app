// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import type { Env } from '../middleware.ts';
import { createSiteApp } from '../site.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

describe('site server', () => {
  it('serves static assets and falls back to the SPA without swallowing API 404s', async () => {
    const distDir = await mkdtemp(join(tmpdir(), 'lichess-api-ui-'));
    tempDirs.push(distDir);
    await mkdir(join(distDir, 'assets'));
    await writeFile(join(distDir, 'index.html'), '<!doctype html><title>app shell</title>');
    await writeFile(join(distDir, 'assets', 'app.js'), 'console.log("app")');

    const app = new Hono<Env>();
    app.get('/api/health', c => c.json({ ok: true }));
    const site = await createSiteApp(app, distDir);

    const asset = await site.request('http://localhost/assets/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('console.log');

    const route = await site.request('http://localhost/endpoint/woodpecker/sets/example');
    expect(route.status).toBe(200);
    expect(await route.text()).toContain('app shell');

    const health = await site.request('http://localhost/api/health');
    expect(await health.json()).toEqual({ ok: true });

    const missingApi = await site.request('http://localhost/api/missing');
    expect(missingApi.status).toBe(404);
    expect(await missingApi.json()).toEqual({ error: 'Not found' });
  });
});
