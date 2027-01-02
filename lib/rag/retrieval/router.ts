import type { QueryCategory, ChunkType } from '../types.js';
import { extractCodeTargets, stripNoise, PRODUCT_RE } from './code-match.js';

type Route = { category: QueryCategory; typeFilter: ChunkType[] | undefined };

const ROUTES: Record<QueryCategory, ChunkType[] | undefined> = {
  code: ['code_summary', 'pr', 'commit', 'readme'],
  documentation: ['readme', 'release'],
  changes: ['commit', 'pr', 'release'],
  community: ['issue', 'pr'],
  general: undefined,
};

// All patterns match whole words, so "express" is not "pr" and "renewal" is not "new".
const CODE_LOOKUP = [
  /\b(?:which|what) (?:file|module|directory|folder)s?\b/,
  /\bwhich (?:function|method|class|handler|hook|component)s?\b/,
  /\bsource code\b/,
  /\b(?:show|display|print)(?: me)?(?: the)? (?:source|code|implementation)\b/,
  /\bimplementation of\b/,
  /\bwhere (?:do|does|is|are)\b.*\b(?:implemented|defined|live|located)\b/,
];

// Naming one of these asks about that kind of source, even if code is mentioned too.
const DOC_SOURCES = /\b(?:readme|documentation|docs|tutorials?|getting started|install(?:ation|ing)?|setup)\b/;
const CHANGE_SOURCES = /\b(?:releases?|changelog|commits?|breaking changes?)\b/;
const COMMUNITY_SOURCES = /\b(?:issues?|prs?|pull requests?|discussions?|contributors?|feature requests?)\b/;

// A location question that a named source above takes precedence over.
const LOOSE_CODE_LOOKUP = /\bwhere (?:is|are)\b|\bwhat (?:function|method|class|handler|hook|component)s?\b(?! of\b)|\bhow (?:is|are)\b.*\bimplemented\b/;

// Looser wording, considered only when the question names no code.
const DOC_WORDS = /\b(?:what does|what is|how to|how do(?:es)?|purpose|about|overview|introduction|usage|examples?)\b/;
const CHANGE_WORDS = /\b(?:changes?|changed|recent(?:ly)?|latest|new(?:est)?|versions?|updates?|updated|deprecat\w*|migrat\w*)\b/;
const COMMUNITY_WORDS = /\b(?:bugs?|community|themes?|common|frequent(?:ly)?|popular|most discussed|requested)\b/;
const CODE_WORDS = /\b(?:files?|code|functions?|class(?:es)?|implement\w*)\b/;

/** "setup code" or "release script" names code, not the documentation or the release. */
const SOURCE_AS_ADJECTIVE = /\b(?:setup|install(?:ation)?|release|commit|issue|discussion)\s+(?=(?:code|script|hook|logic|handler|function|module|class)\b)/g;
const HISTORY_WORDS = /\b(?:changed|recently|history)\b/;
/** `App.js` may be a file and `Alpine.js` a product; the words before it tell them apart. */
const CAPITALISED_NAME = /^[A-Z][\w-]*\.(?:js|io)$/;
const FILE_CONTEXT = /\b(?:in|inside|from|of|does|explain|open|file)\s+`?$/i;
/** "in Node.js" is about the product, so a product name needs clearer wording. */
const PRODUCT_FILE_CONTEXT = /\b(?:code (?:in|of)|file|open)\s+`?$/i;

function isFile(path: string, query: string): boolean {
  const before = query.slice(0, query.indexOf(path));
  if (path.match(PRODUCT_RE)?.[0] === path) return PRODUCT_FILE_CONTEXT.test(before);
  return !CAPITALISED_NAME.test(path) || FILE_CONTEXT.test(before);
}

/** A two-part capitalised word is as often a product ("PyTorch") as a class. */
const AMBIGUOUS_SYMBOL = /^[A-Z][a-z0-9]*[A-Z][A-Za-z0-9]*$/;
const THREE_PART_NAME = /^(?:[A-Z][a-z0-9]+){3,}$/;

function categorize(q: string, unnamed: string, namesCode: boolean): QueryCategory {
  if (CODE_LOOKUP.some((pattern) => pattern.test(q))) return 'code';

  // Source words are looked for outside code names, so `setup()` is not documentation.
  if (DOC_SOURCES.test(unnamed)) return 'documentation';
  if (CHANGE_SOURCES.test(unnamed)) return 'changes';
  if (COMMUNITY_SOURCES.test(unnamed)) return CHANGE_WORDS.test(unnamed) ? 'changes' : 'community';

  if (HISTORY_WORDS.test(unnamed)) return 'changes';
  if (namesCode || LOOSE_CODE_LOOKUP.test(q)) return 'code';

  if (DOC_WORDS.test(q)) return 'documentation';
  if (CHANGE_WORDS.test(q)) return 'changes';
  if (COMMUNITY_WORDS.test(q)) return 'community';
  if (CODE_WORDS.test(q)) return 'code';

  // General — no filter, search everything
  return 'general';
}

/** Simple keyword-based query router */
export function classifyQuery(query: string, repo?: string): Route {
  const { paths, members, symbols } = extractCodeTargets(query, repo);
  const names = [
    ...paths.filter((p) => isFile(p, query)),
    ...members,
    ...symbols.filter((s) => !AMBIGUOUS_SYMBOL.test(s) || THREE_PART_NAME.test(s) || query.includes(`\`${s}`)),
  ];
  const text = stripNoise(query, repo);
  const unnamed = names.reduce((rest, name) => rest.split(name).join(' '), text);
  const category = categorize(
    text.toLowerCase(),
    unnamed.toLowerCase().replace(SOURCE_AS_ADJECTIVE, ''),
    names.length > 0,
  );
  return { category, typeFilter: ROUTES[category] && [...ROUTES[category]] };
}
