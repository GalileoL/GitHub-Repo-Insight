import type { Chunk } from '../types.js';

/** Code the question names explicitly. */
export interface CodeTargets {
  paths: string[];
  /** `res.send`-style member accesses */
  members: string[];
  symbols: string[];
}

/** One path segment, including framework forms such as `[slug]`, `[...all]` and `(shop)`. */
const SEGMENT = String.raw`(?:\[{1,2}(?:\.\.\.)?[\w-]+\]{1,2}|\([\w.-]+\)|[\w@.-]+)`;
const PATH_RE = new RegExp(String.raw`(?:${SEGMENT}/)*${SEGMENT}\.(?:tsx?|jsx?|[cm][jt]s|py|go|rs|java|kt)\b`, 'g');
/** A conventional source root or a trailing slash, so "linux/mac/windows" is not a directory. */
const DIRECTORY_RE = /\b(?:(?:src|lib|packages|apps?|api|pkg|internal|cmd|tests?)\/(?:[\w.-]+\/)*[\w-]+\/?|(?:[\w-]+\/){2,}(?![\w-]))/g;
const MEMBER_RE = /\b[a-z_$][\w$]+\.[A-Za-z_$][\w$]+\b/g;
const IDENTIFIER_RES = [
  /`([A-Za-z_$][\w$.]*)(?:\(\))?`/g,
  /\b([A-Za-z_$][\w$]*)\(\)/g,
  /\b([a-z]+[A-Z][\w$]*)\b/g,
  /\b([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+)\b/g,
  /\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g,
];

/** Products that share their name with a file. They are matched as files but not as words. */
export const PRODUCT_RE = /(?<![\w/.-])(?:next|node|vue|nuxt|express|react|nest|three|d3|chart|socket)\.(?:js|io)\b/gi;
const PRODUCT_WORDS = new Set([
  'javascript', 'typescript', 'github', 'gitlab', 'graphql', 'websocket', 'oauth', 'openai',
  'devops', 'postgresql', 'mongodb', 'ios', 'macos', 'grpc', 'iphone', 'ipad',
]);
const NOT_MEMBER_RE = /\.(?:json|md|ya?ml|toml|lock|txt|html|css|com|org|dev|app)$/i;

/** Words that describe the question, not the code it is about. */
const STOPWORDS = new Set([
  'the', 'and', 'are', 'for', 'how', 'does', 'what', 'which', 'where', 'why', 'when', 'who',
  'this', 'that', 'with', 'from', 'into', 'show', 'file', 'files', 'code', 'function', 'class',
  'method', 'module', 'source', 'implement', 'implements', 'implemented', 'implementation',
  'defined', 'located', 'handle', 'handles', 'handler', 'work', 'works', 'use', 'used', 'decide',
  'repo', 'repository', 'project', 'explain', 'about', 'can', 'its', 'not', 'all', 'get', 'set',
]);

/** Drop links and the repository's own name, which say nothing about what is asked. */
export function stripNoise(query: string, repo?: string): string {
  let text = query.replace(/https?:\/\/\S+/g, ' ');
  if (repo) {
    const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'gi'), ' ');
    // A dotted name such as `pdf.js` reads as a file, so drop it on its own too.
    const name = escaped.split('/').pop()!;
    if (name.includes('.')) text = text.replace(new RegExp(`(?<![\\w/.-])${name}(?![\\w/-])`, 'gi'), ' ');
  }
  return text;
}

export function extractCodeTargets(query: string, repo?: string): CodeTargets {
  let text = stripNoise(query, repo);

  const paths = [...(text.match(PATH_RE) ?? [])];
  text = text.replace(PATH_RE, ' ');
  paths.push(...(text.match(DIRECTORY_RE) ?? []));
  text = text.replace(DIRECTORY_RE, ' ');

  const members = (text.match(MEMBER_RE) ?? []).filter((m) => !NOT_MEMBER_RE.test(m));
  const unmembered = text.replace(MEMBER_RE, ' ');

  const symbols = IDENTIFIER_RES.flatMap((re) => [...unmembered.matchAll(re)].map((m) => m[1]))
    .filter((s) => !PRODUCT_WORDS.has(s.toLowerCase()));

  return { paths: [...new Set(paths)], members: [...new Set(members)], symbols: [...new Set(symbols)] };
}

const singular = (word: string) => (word.length > 3 ? word.replace(/s$/, '') : word);

function tokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(singular);
}

/** The repository's `owner/name`. `metadata.repo` holds the index key, not the name. */
function repoNameOf(chunk: Chunk): string | undefined {
  return /github\.com\/([^/]+\/[^/]+)/.exec(chunk.metadata.githubUrl)?.[1];
}

function parseQuestion(query: string, repo: string | undefined) {
  const targets = extractCodeTargets(query, repo);
  const words = new Set(
    (stripNoise(query, repo).replace(PRODUCT_RE, ' ').toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])
      .filter((w) => !STOPWORDS.has(w))
      .map(singular),
  );
  for (const word of tokens(repo ?? '')) words.delete(word);

  return {
    paths: targets.paths.map((p) => p.toLowerCase().replace(/^(?:\.{0,2}\/)+/, '').replace(/\/$/, '')),
    directories: new Set(targets.paths.filter((p) => !/\.\w+$/.test(p)).map((p) => p.toLowerCase().replace(/\/$/, ''))),
    symbols: targets.symbols.map((s) => s.toLowerCase()),
    members: targets.members.map((m) => m.toLowerCase().split('.')),
    targets,
    words: [...words],
  };
}

/**
 * How well a file path fits a description such as "the image optimizer": words of the
 * question found in the path, weighted toward a file named for exactly those words.
 * A single shared word counts only when it is all the question asks about.
 */
export function createPathScorer(query: string, repo: string) {
  const question = parseQuestion(query, repo);
  // `imageOptimizer` names the same words as "image optimizer".
  const { symbols, members } = question.targets;
  const words = [...new Set([
    ...question.words,
    ...tokens([...symbols, ...members.map((m) => m.split('.').pop()!)].join(' '))
      .filter((w) => w.length >= 3),
  ])];
  const asked = new Set(words);

  const score = (path: string) => {
    const parts = path.replace(/\.\w+$/, '').split('/');
    const name = tokens(parts.pop()!);
    const all = new Set([...parts.flatMap(tokens), ...name]);
    const matched = words.filter((w) => all.has(w)).length;
    const inName = name.filter((w) => asked.has(w)).length;
    const onlyWord = words.length === 1 && name.length === 1 && inName === 1;
    if (matched < 2 && !onlyWord) return 0;
    return matched * 100 + inName * 10 + (inName / name.length) * 5;
  };

  /** Identifiers a file so named probably declares, to place the code window. */
  const symbolGuesses = (path: string) => {
    const name = path.split('/').pop()!.replace(/\.\w+$/, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
    const pascal = name.map((part) => part[0].toUpperCase() + part.slice(1)).join('');
    return pascal ? [pascal[0].toLowerCase() + pascal.slice(1), pascal] : [];
  };

  return { score, symbolGuesses };
}

/**
 * Score code summaries against one question: exact file path, then symbol, then words
 * shared with the path and symbol names. 0 means no match by name; `exact` is false when
 * only words are shared.
 */
export function createCodeMatcher(query: string) {
  const parsed = new Map<string | undefined, ReturnType<typeof parseQuestion>>();

  return (chunk: Chunk) => {
    const repo = repoNameOf(chunk);
    let question = parsed.get(repo);
    if (!question) parsed.set(repo, question = parseQuestion(query, repo));

    const { filePath = '', symbolNames = [] } = chunk.metadata;
    const path = filePath.toLowerCase();
    const names = new Set(symbolNames.map((s) => s.toLowerCase()));
    let score = 0;
    let exact = false;
    const add = (points: number) => {
      score += points;
      exact = true;
    };

    for (const target of question.paths) {
      if (question.directories.has(target)) {
        if (`/${path}`.includes(`/${target}/`)) add(30);
      } else if (path === target || (target.includes('/') && path.endsWith(`/${target}`))) {
        add(100);
      } else if (path.split('/').pop() === target) {
        add(60);
      }
    }
    for (const symbol of question.symbols) {
      if (names.has(symbol)) add(40);
    }
    for (const [owner, property] of question.members) {
      if (names.has(property)) add(30);
      if (names.has(owner)) add(15);
    }

    const known = new Set(tokens(`${filePath} ${symbolNames.join(' ')}`));
    score += 5 * question.words.filter((word) => known.has(word)).length;

    return { score, exact, targets: question.targets };
  };
}
