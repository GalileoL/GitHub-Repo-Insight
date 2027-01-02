import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Clients made anywhere else would let preview deployments write to production data. */
const SHARED_MODULE = 'lib/upstash.ts';
const ROOT = join(import.meta.dirname, '../../..');

const sources = [
  // Root files too, e.g. a Vercel middleware.
  ...readdirSync(ROOT, { withFileTypes: true }),
  ...['api', 'lib', 'src', 'scripts'].flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })),
]
  .filter((entry) => entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name))
  .map((entry) => {
    const file = join(entry.parentPath, entry.name);
    return { name: relative(ROOT, file).split(sep).join('/'), text: readFileSync(file, 'utf8') };
  });

const filesMatching = (pattern: RegExp) =>
  sources.filter(({ name, text }) => name !== SHARED_MODULE && pattern.test(text)).map(({ name }) => name);

describe('Upstash clients come from one place', () => {
  it('scans the server code', () => {
    expect(sources.map((s) => s.name)).toEqual(expect.arrayContaining([SHARED_MODULE, 'api/rag/ask.ts']));
  });

  it('is the only file that imports an Upstash, Redis or KV package', () => {
    expect(filesMatching(/['"`](@upstash\/[^'"`]+|@redis\/[^'"`]+|@vercel\/kv|ioredis|redis)['"`]/)).toEqual([]);
  });

  it('is the only file that reads the Upstash credentials', () => {
    expect(filesMatching(/UPSTASH_\w*(URL|TOKEN)|\b(KV|REDIS)_(URL|REST_API)/)).toEqual([]);
  });

  it('keeps Lua scripts to keys passed in KEYS, which get the preview prefix', () => {
    const count = (pattern: RegExp) => sources.reduce((n, { text }) => n + (text.match(pattern)?.length ?? 0), 0);
    // Single-key commands only: extend this together with any script that needs more.
    const allowed = count(/redis\.call\('(get|del|expire)',\s*KEYS\[\d+\](,\s*ARGV\[\d+\])?\)/g);

    expect(allowed).toBeGreaterThan(0);
    expect(count(/redis\.p?call\b/g)).toBe(allowed);
  });
});
