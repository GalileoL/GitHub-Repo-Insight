import React from 'react';
import { describe, expect, it } from 'vitest';
import { parseMarkdown, renderMarkdownInline } from '../../../../src/utils/markdown-parser';

describe('renderMarkdownInline url safety', () => {
  it('renders allowed links as anchors', () => {
    const nodes = renderMarkdownInline('See [repo](https://github.com/owner/repo)');
    const anchor = nodes.find((node) => React.isValidElement(node) && node.type === 'a');

    expect(anchor).toBeTruthy();
    if (React.isValidElement(anchor)) {
      expect(anchor.props.href).toBe('https://github.com/owner/repo');
    }
  });

  it('renders blocked links as plain text spans', () => {
    const nodes = renderMarkdownInline('Click [malicious](javascript:alert(1)) now');
    const span = nodes.find((node) => React.isValidElement(node) && node.type === 'span');

    expect(span).toBeTruthy();
    if (React.isValidElement(span)) {
      expect(span.props.children).toBe('malicious');
    }
  });

  it('replaces blocked image URLs with a placeholder', () => {
    const nodes = renderMarkdownInline('![img](https://example.com/x.png)');
    const span = nodes.find((node) => React.isValidElement(node) && node.type === 'span');

    expect(span).toBeTruthy();
    if (React.isValidElement(span)) {
      expect(span.props.children).toBe('[Blocked unsafe image URL]');
    }
  });
});

describe('parseMarkdown block parsing', () => {
  it('terminates on a table header that has no separator yet', () => {
    expect(parseMarkdown('Intro\n\n| a | b |')).toEqual([
      { type: 'paragraph', content: 'Intro' },
      { type: 'paragraph', content: '| a | b |' },
    ]);
  });

  it.each([
    ['```c++\nint x;\n```', 'c++'],
    ['```objective-c\nint x;\n```', 'objective-c'],
    ['```ts title="x"\nint x;\n```', 'ts'],
  ])('renders a fence with an info string as code: %j', (source, lang) => {
    expect(parseMarkdown(source)).toEqual([{ type: 'code', content: 'int x;', lang }]);
  });

  it('consumes a backtick line that is not a valid fence', () => {
    expect(parseMarkdown('```a``` inline')).toEqual([{ type: 'paragraph', content: '```a``` inline' }]);
  });

  it('parses an indented quote', () => {
    expect(parseMarkdown('  > quote')).toEqual([{ type: 'blockquote', content: 'quote' }]);
  });

  it('keeps a multi-word heading whole', () => {
    expect(parseMarkdown('## Getting started with this')).toEqual([
      { type: 'heading', level: 2, content: 'Getting started with this' },
    ]);
  });

  it('ends a paragraph at a heading line', () => {
    expect(parseMarkdown('Intro\n## Next step here')).toEqual([
      { type: 'paragraph', content: 'Intro' },
      { type: 'heading', level: 2, content: 'Next step here' },
    ]);
  });

  it('parses every prefix of a mixed document', () => {
    const doc = [
      '# A title with several words',
      'Intro text',
      '## Table section',
      '| a | b |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '```c++',
      'int x;',
      '```',
      '- one',
      '  - nested',
      '    - deeper',
      '1. first',
      '',
      '> quoted',
      '  > indented quote',
      '### End',
    ].join('\r\n');

    for (const source of [doc, doc.replaceAll('\r', '')]) {
      for (let end = 0; end <= source.length; end += 1) {
        expect(Array.isArray(parseMarkdown(source.slice(0, end)))).toBe(true);
      }
    }
  });

  it('parses CRLF documents like LF documents', () => {
    const doc = '# Title here now\n\n> quote\n\n- item\n\n```ts\nx\n```';
    expect(parseMarkdown(doc.replace(/\n/g, '\r\n'))).toEqual(parseMarkdown(doc));
  });
});
