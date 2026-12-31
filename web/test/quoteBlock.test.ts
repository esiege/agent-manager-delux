import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import { quotedMarkdown } from '../src/components/CodeBlock';

function quotes(source: string): string[] {
  const found: string[] = [];
  const blockquote = ({ node }: { node?: unknown }) => {
    found.push(quotedMarkdown(source, node));
    return null;
  };
  renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm], components: { blockquote } }, source));
  return found;
}

describe('quotedMarkdown', () => {
  it('copies the block as Markdown, without its marks or the words around it', () => {
    const source = 'Add this as a task:\n\n> **A video for every song**\n>\n> Start here:\n> - `a.py` makes them\n>   - nested\n\nThat is all.';
    expect(quotes(source)).toEqual(['**A video for every song**\n\nStart here:\n- `a.py` makes them\n  - nested']);
  });

  it('keeps a quote inside the block, code, Windows line ends and lines with no mark', () => {
    expect(quotes('> one\r\n> > two\r\n>\r\n> ```\r\n> x > y\r\n> ```')).toEqual(['one\n> two\n\n```\nx > y\n```']);
    expect(quotes('> one\ntwo')).toEqual(['one\ntwo']);
  });

  it('takes each block on its own, in a list too', () => {
    expect(quotes('> a\n\ntext\n\n> b')).toEqual(['a', 'b']);
    expect(quotes('1. Send:\n\n   > a\n   > b')).toEqual(['a\nb']);
  });
});
