import type { Chunk } from '../types.js';

/** Code the question names explicitly. */
export interface CodeTargets {
  paths: string[];
  /** `res.send`-style member accesses */
  members: string[];
  symbols: string[];
}

const PATH_RE = /(?:[\w@.-]+\/)*[\w@.-]+\.(?:tsx?|jsx?|[cm][jt]s|py|go|rs|java|kt)\b/g;
const DIRECTORY_RE = /\b(?:[a-z0-9_-]+\/){2,}[a-z0-9_-]*/g;
const MEMBER_RE = /\b[a-z_$][\w$]+\.[A-Za-z_$][\w$]+\b/g;
const IDENTIFIER_RES = [
  /`([A-Za-z_$][\w$.]*)(?:\(\))?`/g,
  /\b([A-Za-z_$][\w$]*)\(\)/g,
  /\b([a-z]+[A-Z][\w$]*)\b/g,
  /\b([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+)\b/g,
  /\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g,
];

/** Names of products that look like files or identifiers. */
const PRODUCT_RE = /(?<![\w/.-])(?:next|node|vue|nuxt|express|react|nest|three|d3|chart|socket)\.(?:js|io)\b/gi;
/** `Alpine.js`, `Discord.js`: a capitalised bare name is a product, not a file. */
const CAPITALISED_PRODUCT_RE = /(?<![\w/.-])[A-Z][\w-]*\.(?:js|io)\b/g;
const PRODUCT_WORDS = new Set([
  'javascript', 'typescript', 'github', 'gitlab', 'graphql', 'websocket', 'oauth', 'openai',
  'devops', 'postgresql', 'mongodb', 'ios', 'macos', 'grpc',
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
  }
  return text.replace(PRODUCT_RE, ' ').replace(CAPITALISED_PRODUCT_RE, ' ');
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
    (stripNoise(query, repo).toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])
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
 * Score code summaries against one question: exact file path, then symbol, then words
 * shared with the path and symbol names. 0 means no match by name.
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

    for (const target of question.paths) {
      if (question.directories.has(target)) {
        if (`/${path}`.includes(`/${target}/`)) score += 30;
      } else if (path === target || (target.includes('/') && path.endsWith(`/${target}`))) {
        score += 100;
      } else if (path.split('/').pop() === target) {
        score += 60;
      }
    }
    for (const symbol of question.symbols) {
      if (names.has(symbol)) score += 40;
    }
    for (const [owner, property] of question.members) {
      if (names.has(property)) score += 30;
      if (names.has(owner)) score += 15;
    }

    const known = new Set(tokens(`${filePath} ${symbolNames.join(' ')}`));
    score += 5 * question.words.filter((word) => known.has(word)).length;

    return { score, targets: question.targets };
  };
}
