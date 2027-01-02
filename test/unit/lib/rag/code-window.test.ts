import { describe, expect, it } from 'vitest';
import { extractCodeWindow } from '../../../../lib/rag/code-fetch.js';

describe('extractCodeWindow', () => {
  it('keeps the symbol in the window when long lines precede it', () => {
    const content = `${'// a fairly long comment line that takes up room\n'.repeat(80)}function compileETag() {}\n`;

    expect(extractCodeWindow(content, ['compileETag'], 2500)).toContain('function compileETag');
  });
});
