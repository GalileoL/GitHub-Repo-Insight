import { describe, expect, it } from 'vitest';
import { chunkRepoData, getUnverifiedChunkIds } from '../../../../../lib/rag/chunking/index.js';
import { MAX_REPO_CHUNKS } from '../../../../../lib/rag/limits.js';
import type { RawIssue, RawPull } from '../../../../../lib/rag/types.js';

const pull = (number: number, changedFiles?: string[]): RawPull => ({
  number, title: 't', body: null, state: 'open', merged_at: null, html_url: '', created_at: '2024-01-01', user: null, labels: [], changedFiles,
});
const issue = (number: number): RawIssue => ({
  number, title: 't', body: null, state: 'open', html_url: '', created_at: '2024-01-01', user: null, labels: [],
});

describe('repo chunk caps', () => {
  it('caps the repo, keeps code, and puts positional IDs in the first upsert request', () => {
    const chunks = chunkRepoData('o/r', {
      readme: Array.from({ length: 500 }, (_, i) => `# Section ${i}\nsome text long enough to keep`).join('\n'),
      commits: Array.from({ length: 100 }, (_, i) => ({ sha: `${i}`, message: 'm', html_url: '', date: '2024-01-01', author: null })),
      sourceFiles: Array.from({ length: 300 }, (_, i) => ({ path: `pkg/f${i}.go`, content: 'func A() {}', size: 11 })),
      issues: Array.from({ length: 2000 }, (_, i) => issue(i)),
      pulls: [],
      releases: [],
    });

    expect(chunks).toHaveLength(MAX_REPO_CHUNKS);
    expect(chunks.filter((c) => c.metadata.type === 'code_summary')).toHaveLength(300);
    const lastPositional = chunks.findLastIndex((c) => /:(?:readme|commits):/.test(c.id));
    expect(lastPositional).toBeLessThan(100);
  });
});

describe('getUnverifiedChunkIds', () => {
  it('lists chunks whose source could not be read', () => {
    expect(getUnverifiedChunkIds('o/r', {
      readme: null, issues: [], releases: [], commits: [],
      pulls: [pull(1), pull(2, []), pull(3, ['a.ts'])],
      failedSourcePaths: ['pkg/a.go'],
    })).toEqual(['o/r:code:pkg/a.go', 'o/r:pr-files:1']);
  });
});
