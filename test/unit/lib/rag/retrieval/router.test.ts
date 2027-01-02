import { describe, expect, it } from 'vitest';
import { classifyQuery } from '../../../../../lib/rag/retrieval/router.js';

describe('classifyQuery', () => {
  it('routes documentation questions to readme/release chunks', () => {
    expect(classifyQuery('How do I install this project?')).toEqual({
      category: 'documentation',
      typeFilter: ['readme', 'release'],
    });
  });

  it('routes change questions to commit/pr/release chunks', () => {
    expect(classifyQuery('What changed in the latest release?')).toEqual({
      category: 'changes',
      typeFilter: ['commit', 'pr', 'release'],
    });
  });

  it('routes community questions to issue/pr chunks', () => {
    expect(classifyQuery('What are the most common issues people report?')).toEqual({
      category: 'community',
      typeFilter: ['issue', 'pr'],
    });
  });

  it('routes code lookup questions to code_summary path', () => {
    expect(classifyQuery('Where is the retry handler implemented?')).toEqual({
      category: 'code',
      typeFilter: ['code_summary', 'pr', 'commit', 'readme'],
    });
  });

  it('prefers code routing over community terms when file lookup intent is explicit', () => {
    expect(classifyQuery('Which file handles pull requests?')).toEqual({
      category: 'code',
      typeFilter: ['code_summary', 'pr', 'commit', 'readme'],
    });
  });

  it('prefers code routing over change terms when asking about a source module', () => {
    expect(classifyQuery('Which module changed the auth token refresh flow?')).toEqual({
      category: 'code',
      typeFilter: ['code_summary', 'pr', 'commit', 'readme'],
    });
  });

  it('keeps documentation intent ahead of generic import/export wording', () => {
    expect(classifyQuery('How do I import this package?')).toEqual({
      category: 'documentation',
      typeFilter: ['readme', 'release'],
    });
  });

  it('does not confuse important/classic substrings with import/class code cues', () => {
    expect(classifyQuery('What are the most important changes in the latest release?')).toEqual({
      category: 'changes',
      typeFilter: ['commit', 'pr', 'release'],
    });
    expect(classifyQuery('What changed in the classic theme release?')).toEqual({
      category: 'changes',
      typeFilter: ['commit', 'pr', 'release'],
    });
  });

  it('falls back to general when no route-specific intent is present', () => {
    expect(classifyQuery('Summarize this repository for me')).toEqual({
      category: 'general',
      typeFilter: undefined,
    });
  });

  it.each([
    'Show me the code of createApplication in lib/express.js',
    'How does res.send decide the Content-Type and ETag?',
    'What does compileETag do?',
    'What is `listen` for?',
    'Explain lib/router/index.js',
    'What happens when app.use() is called?',
    'Show me the code for the view lookup',
    'Is there a bug in compileETag?',
    'How is the new ImageOptimizerCache keyed?',
    'Show me the code in App.js',
    'What does App.js do?',
    'Show me the code in express.js',
    'Where is the setup code?',
    'Where is the release script?',
    'Where is the commit hook?',
  ])('treats a named file, function or code request as a code question: %s', (question) => {
    expect(classifyQuery(question).category).toBe('code');
  });

  it.each([
    ['Does express support HTTP/2?', 'general'],
    ['How do I install vercel/next.js?', 'documentation'],
    ['How do I install Next.js with TypeScript?', 'documentation'],
    ['Which PRs changed lib/response.js?', 'changes'],
    ['Are there open issues about res.send?', 'community'],
    ['What do the release notes say about compileETag?', 'changes'],
    ['Does the README document app.use()?', 'documentation'],
    ['Is there news about the project?', 'documentation'],
    ['What is the renewal policy?', 'documentation'],
    ['Why was the exchange rate provided?', 'general'],
    ['What changed in lib/response.js recently?', 'changes'],
    ['Does it run on linux/mac/windows?', 'general'],
    ['Does it work on iPhone?', 'general'],
    ['Does it work in Node.js?', 'general'],
    ['Where are the release notes?', 'changes'],
    ['What components changed in the latest release?', 'changes'],
    ['Where are issues tracked?', 'community'],
    ['What method do contributors use to submit PRs?', 'community'],
    ['How are issues triaged and implemented?', 'community'],
    ['How does authentication work?', 'documentation'],
    ['Does it support PyTorch or gRPC?', 'general'],
    ['Is Alpine.js supported on macOS/Linux/Windows?', 'general'],
    ['How does release() free the lock in lib/pool.js?', 'code'],
  ])('matches whole words only: %s', (question, category) => {
    expect(classifyQuery(question).category).toBe(category);
  });

  it.each([
    '哪个文件实现了图片优化器？',
    '图片优化器在哪个文件实现的？',
    '路由匹配是在哪里实现的？',
    '中间件在哪儿定义？',
    '给我看一下缓存的源码',
    '处理重定向的函数是哪个？',
    '图片优化是怎么实现的？',
    '安装脚本在哪里？',
    'compileETag 是做什么的？',
    'lib/express.js 里写了什么？',
    '版本比较是怎么实现的？',
    '发布流程是怎么实现的？',
    '安装命令是怎么实现的？',
  ])('routes a Chinese code question to code: %s', (question) => {
    expect(classifyQuery(question).category).toBe('code');
  });

  it.each([
    ['有哪些未解决的问题？', 'community'],
    ['关于图片优化的 issue 有哪些？', 'community'],
    ['哪些 PR 修改了缓存逻辑？', 'community'],
    ['最常见的问题是什么？', 'community'],
    ['主要贡献者是谁？', 'community'],
    ['最新版本有什么变化？', 'changes'],
    ['最近的提交改了什么？', 'changes'],
    ['更新日志里提到了 compileETag 吗？', 'changes'],
    ['lib/response.js 最近改了什么？', 'changes'],
    ['如何安装这个项目？', 'documentation'],
    ['文档里怎么说缓存配置？', 'documentation'],
    ['这个项目是什么？', 'documentation'],
    ['支持 HTTP/2 吗？', 'general'],
    ['这个功能在哪个版本实现的？', 'changes'],
    ['流式响应是在哪一版实现的？', 'changes'],
    ['哪些类型的 issue 最多？', 'community'],
    ['哪个组件的 bug 最多？', 'community'],
    ['哪些模块的 issue 最多？', 'community'],
    ['有哪些方法可以安装这个项目？', 'documentation'],
    ['最新版本新增了哪些函数？', 'changes'],
    ['哪些文件最近被修改了？', 'changes'],
    ['哪些功能还没有实现？', 'community'],
    ['在哪里下载？', 'general'],
    ['在哪里反馈问题？', 'community'],
  ])('keeps a Chinese non-code question off code: %s', (question, category) => {
    expect(classifyQuery(question).category).toBe(category);
  });

  it.each(['What are the latest issues?', '最近有哪些 issue？', 'What issues were fixed in the latest release?'])(
    'searches issues when they are asked for alongside history: %s',
    (question) => {
      expect(classifyQuery(question).typeFilter).toContain('issue');
    },
  );

  it('ignores the repository name', () => {
    expect(classifyQuery('What is discord.js?', 'discordjs/discord.js').category).toBe('documentation');
    expect(classifyQuery('What is pdf.js used for?', 'mozilla/pdf.js').category).toBe('documentation');
    expect(classifyQuery('Summarize vercel/next.js', 'vercel/next.js').category).toBe('general');
    expect(classifyQuery('Summarize socketio/socket.io', 'socketio/socket.io').category).toBe('general');
  });
});
