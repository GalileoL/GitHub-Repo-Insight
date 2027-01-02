import type { QueryCategory, ChunkType } from '../types.js';
import { extractCodeTargets, stripNoise, PRODUCT_RE } from './code-match.js';
import { askedSources } from './source-intent.js';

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
const CHANGE_SOURCES = /\b(?:releases?|changelog|commits?|breaking changes?|(?:latest|newest) versions?)\b/;
const COMMUNITY_SOURCES = /\b(?:issues?|prs?|pull requests?|discussions?|contributors?|feature requests?)\b/;

// A location question that a named source above takes precedence over.
const LOOSE_CODE_LOOKUP = /\bwhere (?:is|are)\b|\bwhat (?:function|method|class|handler|hook|component)s?\b(?! of\b)|\bhow (?:is|are)\b.*\bimplemented\b/;

// Looser wording, considered only when the question names no code.
const DOC_WORDS = /\b(?:what does|what is|how to|how do(?:es)?|purpose|about|overview|introduction|usage|examples?)\b/;
const CHANGE_WORDS = /\b(?:changes?|changed|recent(?:ly)?|latest|new(?:est)?|versions?|updates?|updated|deprecat\w*|migrat\w*)\b/;
const COMMUNITY_WORDS = /\b(?:bugs?|community|themes?|common|frequent(?:ly)?|popular|most discussed|requested)\b/;
const CODE_WORDS = /\b(?:files?|code|functions?|class(?:es)?|implement\w*)\b/;

// Chinese has no spaces, so these match anywhere. They mirror the English groups above.
const ZH_CODE_LOOKUP = [
  /哪(?:一)?(?:个|些)?(?:源)?(?:文件|模块|函数|方法(?!可以|能)|类(?!型|别|问题|库)|目录|组件)/,
  /(?:文件|模块|函数|方法|类|目录|组件)是哪/,
  /(?:在|于)哪(?:里|儿)?[^，。？?]{0,8}(?:实现|定义)|(?:实现|定义)(?:在|于)哪/,
  /(?:怎么|怎样|如何)实现的/,
];
/** "在哪个版本实现的" asks for a release, not a place in the code. */
const ZH_WHICH_VERSION = /哪(?:一)?个?版本|哪一?版/;
/** With one of these, a Chinese lookup is about code even if a source word appears too. */
const ZH_IMPLEMENTATION = /实现|定义|负责/;
const ZH_NOT_CODE = /\bprs?\b|\bissues?\b|议题|(?:还没有?|尚未|未)实现/;
/** "在哪里下载" asks for a place that is not in the code. */
const ZH_NOT_LOCATION = /下载|官网|反馈|讨论|社区/;
const ZH_DOC_SOURCES = /文档|教程|安装|入门指南|快速开始/;
const ZH_CHANGE_SOURCES = /版本|发布|更新日志|变更日志|提交记录|提交历史|破坏性变更/;
const ZH_COMMUNITY_SOURCES = /(?:bug|缺陷|问题)[^，。？?]{0,4}最多|(?:还没有?|尚未)实现|议题|拉取请求|合并请求|贡献者|讨论区|功能请求|常见(?:的)?问题|(?:开放|未解决|已知)的?问题|哪些问题|问题有哪些|(?:最新|最近|近期)的?问题/;
const ZH_HISTORY_WORDS = /(?:最近|近期)[^，。？?]{0,10}(?:改|变|更新|提交)|改了什么|改动历史|修改历史|变更历史/;
const ZH_LOOSE_CODE_LOOKUP = /源码|源代码|函数|在哪(?:里|儿)?|(?:怎么|怎样|如何)实现|实现(?:原理|方式|逻辑)|代码实现/;
const ZH_DOC_WORDS = /是什么|做什么|怎么用|如何使用|用法|示例|介绍|简介|用途/;
const ZH_COMMUNITY_WORDS = /缺陷|社区|热门|反馈/;
const ZH_CODE_WORDS = /代码|文件|实现/;
const ZH_SOURCE_AS_ADJECTIVE = /(?:安装|发布|版本|提交)(?=(?:脚本|代码|逻辑|函数|模块|钩子))/g;

/** "setup code" or "release script" names code, not the documentation or the release. */
const SOURCE_AS_ADJECTIVE = /\b(?:setup|install(?:ation)?|release|commit|issue|discussion)\s+(?=(?:code|script|hook|logic|handler|function|module|class)\b)/g;
const HISTORY_WORDS = /\b(?:changed|recently|history)\b/;
/** `App.js` may be a file and `Alpine.js` a product; the words before it tell them apart. */
const CAPITALISED_NAME = /^[A-Z][\w-]*\.(?:js|io)$/;
const FILE_CONTEXT = /\b(?:in|inside|from|of|does|explain|open|file)\s+`?$/i;
/** "in Node.js" is about the product, so a product name needs clearer wording. */
const PRODUCT_FILE_CONTEXT = /\b(?:code (?:in|of)|file|open)\s+`?$/i;

export function isFile(path: string, query: string): boolean {
  const before = query.slice(0, query.indexOf(path));
  if (path.match(PRODUCT_RE)?.[0] === path) return PRODUCT_FILE_CONTEXT.test(before);
  return !CAPITALISED_NAME.test(path) || FILE_CONTEXT.test(before);
}

/** A two-part capitalised word is as often a product ("PyTorch") as a class. */
const AMBIGUOUS_SYMBOL = /^[A-Z][a-z0-9]*[A-Z][A-Za-z0-9]*$/;
const THREE_PART_NAME = /^(?:[A-Z][a-z0-9]+){3,}$/;

function categorize(q: string, unnamed: string, namesCode: boolean): QueryCategory {
  const either = (en: RegExp, zh: RegExp, text: string) => en.test(text) || zh.test(text);
  if (CODE_LOOKUP.some((pattern) => pattern.test(q))) return 'code';
  if (ZH_WHICH_VERSION.test(q)) return 'changes';

  const namesSource = [
    DOC_SOURCES, ZH_DOC_SOURCES, CHANGE_SOURCES, ZH_CHANGE_SOURCES,
    COMMUNITY_SOURCES, ZH_COMMUNITY_SOURCES, ZH_HISTORY_WORDS,
  ].some((pattern) => pattern.test(unnamed));
  const zhLookup = ZH_CODE_LOOKUP.some((pattern) => pattern.test(q));
  if (zhLookup && (!namesSource || (ZH_IMPLEMENTATION.test(q) && !ZH_NOT_CODE.test(q)))) return 'code';

  // Source words are looked for outside code names, so `setup()` is not documentation.
  if (either(DOC_SOURCES, ZH_DOC_SOURCES, unnamed)) return 'documentation';
  if (either(CHANGE_SOURCES, ZH_CHANGE_SOURCES, unnamed)) return 'changes';
  if (either(COMMUNITY_SOURCES, ZH_COMMUNITY_SOURCES, unnamed)) {
    return either(CHANGE_WORDS, ZH_HISTORY_WORDS, unnamed) ? 'changes' : 'community';
  }

  if (either(HISTORY_WORDS, ZH_HISTORY_WORDS, unnamed)) return 'changes';
  const zhLoose = ZH_LOOSE_CODE_LOOKUP.test(q) && !ZH_NOT_LOCATION.test(q);
  if (namesCode || LOOSE_CODE_LOOKUP.test(q) || zhLoose) return 'code';

  if (either(DOC_WORDS, ZH_DOC_WORDS, q)) return 'documentation';
  if (CHANGE_WORDS.test(q)) return 'changes';
  if (either(COMMUNITY_WORDS, ZH_COMMUNITY_WORDS, q)) return 'community';
  if (either(CODE_WORDS, ZH_CODE_WORDS, q)) return 'code';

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
    unnamed.toLowerCase().replace(SOURCE_AS_ADJECTIVE, '').replace(ZH_SOURCE_AS_ADJECTIVE, ''),
    names.length > 0,
  );
  const route = ROUTES[category];
  // "Latest issues" reads as a history question, which would otherwise leave issues out.
  const typeFilter = route && [...new Set([...route, ...askedSources(query, category).types])];
  return { category, typeFilter };
}
