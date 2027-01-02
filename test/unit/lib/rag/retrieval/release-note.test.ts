import { describe, expect, it } from 'vitest';
import { releaseNote } from '../../../../../lib/rag/retrieval/source-intent.js';
import { chunkReleases } from '../../../../../lib/rag/chunking/releases.js';

const chunks = (...releases: Array<[string, string]>) =>
  chunkReleases('public:1', releases.map(([tag, date]) => ({
    tag_name: tag,
    name: tag,
    body: '',
    html_url: '',
    published_at: `${date}T00:00:00Z`,
    prerelease: tag.includes('canary'),
  }))).map((chunk) => ({ chunk, score: 1 }));

const ONLY_PREVIEWS = chunks(['v16.6.0-canary.43', '2027-01-01'], ['v16.6.0-canary.42', '2026-12-31']);
const MIXED = chunks(['v16.6.0-canary.43', '2027-01-01'], ['v16.5.2', '2026-12-15'], ['v16.5.3', '2026-12-17']);

const note = (question: string, releases = ONLY_PREVIEWS) => releaseNote(question, releases);

describe('releaseNote', () => {
  it.each([
    'What is the latest version?',
    '最新版本是什么？',
    '最近发布了哪些版本？',
    'What is the current version?',
    '当前版本是多少？',
    'Which version should I install?',
    'What is the latest 16.6 release?',
  ])(
    'says previews are all there is: "%s"',
    (question) => {
      expect(note(question)).toContain('may exist but not be indexed');
    },
  );

  it.each(['What is the latest version?', '最新版本是什么？'])('names the newest stable release: "%s"', (question) => {
    expect(note(question, MIXED)).toContain('v16.5.3 is the newest stable one');
  });

  it.each([
    'What is the latest canary release?',
    'What is in the latest beta?',
    'What is the latest release candidate?',
    'Is there a preview release?',
    '最新的候选版本是什么？',
    '最新的 canary 版本是什么？',
    '最新的预览版是什么？',
    'What is in release v16.6.0-canary.43?',
    'Which file implements the image optimizer?',
    'What are the latest issues?',
  ])('says nothing for "%s"', (question) => {
    expect(note(question)).toBe('');
  });

  it('says nothing when every cited release is stable', () => {
    expect(note('What is the latest version?', chunks(['v5.3.0', '2026-10-09']))).toBe('');
  });

  const BACKPORTS = chunks(
    ['v16.6.0-canary.43', '2027-01-01'], ['v15.5.9', '2026-12-20'], ['v16.5.3', '2026-12-17'],
  );

  it('does not take a later backport for the latest version', () => {
    expect(note('What is the latest version?', BACKPORTS)).toContain('v16.5.3 is the newest');
  });

  it('names the newest of the asked release line', () => {
    expect(note('What is the latest v15 release?', BACKPORTS)).toContain('v15.5.9 is the newest');
  });
});
