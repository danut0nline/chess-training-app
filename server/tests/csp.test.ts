// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CSP_HEADER, CSP_META } from '../../shared/csp.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const repoFile = (name: string) => join(repoRoot, name);

/** Extract the `content` of the CSP `<meta http-equiv>` tag, if present. */
const metaCsp = (html: string): string | undefined => {
  const tag = html.match(/<meta[^>]*http-equiv="Content-Security-Policy"[^>]*>/i)?.[0];
  return tag?.match(/content="([^"]*)"/i)?.[1];
};

interface VercelConfig {
  headers?: { source: string; headers: { key: string; value: string }[] }[];
}

/** Find a single response header value in the Vercel config. */
const vercelHeader = (json: string, key: string): string | undefined => {
  const config = JSON.parse(json) as VercelConfig;
  return config.headers
    ?.flatMap(entry => entry.headers)
    .find(header => header.key.toLowerCase() === key.toLowerCase())?.value;
};

describe('CSP single source of truth', () => {
  it('keeps the index.html meta policy in sync with shared/csp.ts', async () => {
    const html = await readFile(repoFile('index.html'), 'utf8');
    expect(metaCsp(html)).toBe(CSP_META);
  });

  it('keeps the vercel.json header policy in sync with shared/csp.ts', async () => {
    const json = await readFile(repoFile('vercel.json'), 'utf8');
    expect(vercelHeader(json, 'Content-Security-Policy')).toBe(CSP_HEADER);
  });

  it('only omits frame-ancestors from the meta policy', () => {
    // Meta tags cannot express frame-ancestors, so the meta policy is the
    // header policy minus that one directive; nothing else may differ.
    expect(CSP_HEADER).toBe(`${CSP_META}; frame-ancestors 'none'`);
    expect(CSP_META).not.toContain('frame-ancestors');
  });
});
