/**
 * Fixed offline evaluation corpus. Code summaries and PR chunks are built by the real
 * chunkers; PR bodies are long, recent and reuse the questions' wording, so they compete
 * with the short code summaries the way they did on the live site.
 */
import { chunkCodeSummaries, chunkCommits, chunkIssues, chunkPulls, chunkReleases } from '../../../../../../lib/rag/chunking/index.js';
import type { Chunk, ChunkType } from '../../../../../../lib/rag/types.js';

export const EXPRESS = 'expressjs/express';
export const NEXT = 'vercel/next.js';
/** Express as indexed, with its real release dates, for the history questions. */
export const HISTORY = 'expressjs/express-history';

const filler =
  'This change was discussed with the maintainers and covered by additional tests. ' +
  'It keeps backwards compatibility, updates the documentation and was verified by running the full suite. ';

function pulls(repo: string, topics: Array<[string, string]>): Chunk[] {
  return chunkPulls(
    repo,
    topics.map(([title, body], i) => ({
      number: 100 + i,
      title,
      body: `${body}\n\n${filler.repeat(4)}`,
      state: 'closed',
      user: 'contributor',
      created_at: `2026-12-${String(10 + i).padStart(2, '0')}T00:00:00Z`,
      merged_at: `2026-12-${String(11 + i).padStart(2, '0')}T00:00:00Z`,
      html_url: `https://github.com/${repo}/pull/${100 + i}`,
      labels: [],
      changedFiles: ['History.md', 'test/acceptance.js'],
    })),
  );
}

function doc(repo: string, type: ChunkType, key: string, title: string, content: string): Chunk {
  return {
    id: `${repo}:${key}`,
    content,
    metadata: { repo, type, title, githubUrl: `https://github.com/${repo}/${key}`, createdAt: '2026-11-01T00:00:00Z' },
  };
}

const expressFiles = [
  {
    path: 'lib/express.js',
    content: `var app = require('./application');
exports = module.exports = createApplication;
function createApplication() { return app; }
exports.Router = require('router');`,
  },
  {
    path: 'lib/response.js',
    content: `var contentType = require('content-type');
var res = Object.create(require('http').ServerResponse.prototype);
module.exports = res;
res.send = function send(body) { this.set('Content-Type', 'text/html'); var etagFn = this.app.get('etag fn'); };
function sendfile(res, file, options, callback) {}
function stringify(value) {}`,
  },
  {
    path: 'lib/utils.js',
    content: `exports.methods = [];
exports.etag = createETagGenerator({ weak: false });
exports.wetag = createETagGenerator({ weak: true });
exports.compileETag = function(val) { return exports.wetag; };
exports.compileQueryParser = function(val) {};
exports.compileTrust = function(val) {};
function createETagGenerator(options) {}`,
  },
  {
    path: 'lib/application.js',
    content: `var app = exports = module.exports = {};
app.init = function init() {};
function logerror(err) {}
function tryRender(view, options, callback) {}`,
  },
  {
    path: 'lib/request.js',
    content: `var req = Object.create(require('http').IncomingMessage.prototype);
module.exports = req;
function defineGetter(obj, name, getter) {}`,
  },
  {
    path: 'lib/view.js',
    content: `module.exports = View;
function View(name, options) {}
function tryStat(path) {}`,
  },
];

const nextFiles = [
  {
    path: 'packages/next/src/server/image-optimizer.ts',
    content: `export function getHash(items: string[]) { return ''; }
export async function optimizeImage(buffer: Buffer) { return buffer; }
export class ImageOptimizerCache { validateParams() {} }
export async function imageOptimizer(req: Request) {}`,
  },
  {
    path: 'packages/next/src/shared/lib/image-config.ts',
    content: `export type ImageConfig = { deviceSizes: number[] };
export const imageConfigDefault: ImageConfig = { deviceSizes: [] };`,
  },
  {
    path: 'packages/next/src/server/base-server.ts',
    content: `export default abstract class Server { handleRequest() {} render() {} }`,
  },
  {
    path: 'packages/next/src/server/lib/router-server.ts',
    content: `export async function initialize(opts: object) {}`,
  },
  {
    path: 'packages/next/src/build/webpack-config.ts',
    content: `export default async function getBaseWebpackConfig(dir: string) {}`,
  },
];

const expressPulls: Array<[string, string]> = [
  ['res.send: improve Content-Type and ETag handling', 'How does res.send decide the Content-Type and ETag? This PR changes which function implements it and in which file.'],
  ['Fix ETag generation in res.send', 'res.send now sets the ETag before checking freshness. The Content-Type default is unchanged.'],
  ['Refactor compileETag', 'The function compileETag is implemented in utils. Where is it used? This clarifies the etag setting.'],
  ['docs: explain createApplication', 'Show me the code of createApplication in lib/express.js is a common request; this adds JSDoc for the express app factory.'],
  ['Deprecate res.send(status)', 'Calling res.send with a number is deprecated. Use res.sendStatus for the code.'],
  ['Add weak ETag option', 'Adds the weak etag setting and changes how the Content-Type of a response is decided.'],
  ['express: drop old node versions', 'The express app and the express function require a newer node.'],
  ['Use content-type package in lib/express', 'Switches the file that implements Content-Type parsing.'],
  ['ETag for HEAD requests', 'HEAD requests to res.send now include an ETag header.'],
  ['createApplication mixin order', 'createApplication in express now mixes EventEmitter first; the code of the app function moved.'],
];

const nextPulls: Array<[string, string]> = [
  ['Image optimizer: add AVIF support', 'Which file implements the image optimizer? This PR extends the image optimizer with AVIF.'],
  ['Fix image optimizer cache headers', 'The image optimizer now implements stale-while-revalidate in the file cache.'],
  ['next/image: lazy loading', 'Changes which component implements lazy loading for the image optimizer.'],
  ['Image optimizer: limit concurrency', 'Limits the number of images the optimizer implements at once.'],
  ['docs: image optimizer configuration', 'Documents the file options of the image optimizer.'],
  ['Turbopack: image imports', 'Implements image imports so the optimizer gets the file dimensions.'],
  ['Security: image optimizer allowlist', 'The image optimizer checks remotePatterns before fetching the file.'],
  ['Router server refactor', 'Moves which file implements request routing.'],
  ['Standalone output includes sharp', 'The image optimizer file tracing implements copying sharp.'],
];

/** Stored chunks carry the index key in `metadata.repo`, as ingest writes them. */
const indexed = (key: string, chunks: Chunk[]) =>
  chunks.map((chunk) => ({ ...chunk, metadata: { ...chunk.metadata, repo: key } }));

const REPOS: Record<string, Chunk[]> = {
  [EXPRESS]: [
    ...chunkCodeSummaries(EXPRESS, expressFiles, 'abc123'),
    ...pulls(EXPRESS, expressPulls),
    doc(EXPRESS, 'readme', 'readme:0', 'README', 'Express is a fast web framework. Installation: npm install express. Getting started with the documentation and examples.'),
    doc(EXPRESS, 'release', 'release:1', 'Release 5.1.0', 'Release 5.1.0 changelog: adds Uint8Array support in res.send and deprecates old signatures.'),
    doc(EXPRESS, 'issue', 'issue:7', 'Issue #7 — ETag mismatch behind proxy', 'Users report a bug: the ETag differs behind a proxy. Open issue about caching.'),
    doc(EXPRESS, 'commit', 'commits:0', 'Recent commits', 'fix: ETag on res.send; chore: bump content-type'),
  ],
  [NEXT]: [
    ...chunkCodeSummaries(NEXT, nextFiles, 'def456'),
    ...pulls(NEXT, nextPulls),
    doc(NEXT, 'readme', 'readme:0', 'README', 'Next.js is a React framework. Getting started: run npx create-next-app. Read the documentation.'),
    doc(NEXT, 'release', 'release:1', 'Release v16.1.0', 'Release v16.1.0 changelog: image optimizer improvements.'),
    doc(NEXT, 'issue', 'issue:9', 'Issue #9 — Image optimizer memory leak', 'Users report high memory use in the image optimizer.'),
  ],
};

/** Tag, publication date and body length of Express releases; older bodies are long too. */
const releases: Array<[string, string, number]> = [
  ['v6.0.0-beta.1', '2026-12-20', 600],
  ['v5.3.0', '2026-10-09', 3000],
  ['v4.22.3', '2026-09-14', 800],
  ['v4.22.2', '2026-05-11', 700],
  ['v5.2.1', '2025-12-01', 450],
  ['v5.1.0', '2025-03-31', 3000],
  ['v5.0.0', '2024-09-10', 3000],
  ['5.0.0-beta.2', '2024-03-25', 3000],
  ['4.18.3', '2024-02-29', 2800],
];

const issue = (number: number, title: string, body: string, created: string, state = 'open') => ({
  number,
  title,
  body,
  state,
  user: 'reporter',
  created_at: `${created}T00:00:00Z`,
  html_url: `https://github.com/${HISTORY}/issues/${number}`,
  labels: [],
});

/** Ingest order: commits, releases, pulls, issues. */
const history: Chunk[] = [
  ...chunkCommits(HISTORY, Array.from({ length: 100 }, (_, i) => ({
    sha: `${i}`.padStart(7, '0'),
    message: `deps: bump version for the next release (#${7000 + i})`,
    html_url: '',
    date: new Date(Date.UTC(2026, 11, 30) - i * 86_400_000).toISOString(),
    author: 'maintainer',
  }))),
  ...chunkReleases(HISTORY, releases.map(([tag, date, length]) => ({
    tag_name: tag,
    name: tag,
    body: "## What's Changed\n* fix and improve things\n".repeat(80).slice(0, length),
    html_url: `https://github.com/${HISTORY}/releases/tag/${tag}`,
    published_at: `${date}T00:00:00Z`,
    prerelease: tag.includes('beta'),
  }))),
  ...pulls(HISTORY, expressPulls),
  ...chunkIssues(HISTORY, [
    issue(11, 'Router drops trailing slash', 'Reported on Windows.', '2024-05-02', 'closed'),
    issue(12, 'ETag mismatch behind a proxy', 'The ETag differs behind a proxy.', '2025-02-10'),
    issue(13, 'Memory leak with large bodies', 'Memory grows on upload.', '2025-08-21'),
    issue(14, 'Types missing for res.sendFile', 'Typings are out of date.', '2026-03-03'),
    issue(15, 'Query parser changes in v5', 'Nested objects are no longer parsed.', '2026-07-19'),
    issue(16, 'Crash on malformed cookie header', 'The server throws on startup.', '2026-10-30'),
    issue(17, 'Static files served twice', 'Duplicate responses with two mounts.', '2026-11-12'),
  ]),
];

export const CORPUS: Record<string, Chunk[]> = {
  [EXPRESS]: indexed('public:237159', REPOS[EXPRESS]),
  [NEXT]: indexed('public:70107786', REPOS[NEXT]),
  [HISTORY]: indexed('public:1', history),
};
