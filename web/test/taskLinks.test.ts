import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import { remarkTaskLinks, type TaskLinkOf } from '../src/lib/taskLinks';

const known = new Set(['T-1020', 'T-1037', 'T-7']);
const linkOf: TaskLinkOf = (key) => (known.has(key) ? { url: `/tasks/task?key=${key}`, title: `${key} · Done` } : null);
const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm, [remarkTaskLinks, linkOf]], skipHtml: true }, text));

describe('remarkTaskLinks', () => {
  it('links the number a list item starts with, and keys anywhere, when the task is known', () => {
    const html = render('- 1020: UFOs only in Las Vegas\n- 1031: unknown task\n- **1037**: Debug option, with T-7\n\n1020: not a list item');
    expect(html).toContain('<li><a href="/tasks/task?key=T-1020" title="T-1020 · Done">1020</a>: UFOs only in Las Vegas</li>');
    expect(html).toContain('<li>1031: unknown task</li>');
    expect(html).toContain('<strong><a href="/tasks/task?key=T-1037" title="T-1037 · Done">1037</a></strong>: Debug option, with <a href="/tasks/task?key=T-7" title="T-7 · Done">T-7</a>');
    expect(html).toContain('<p>1020: not a list item</p>');
  });

  it('leaves code and existing links alone', () => {
    const html = render('See `T-7` and [T-7](https://example.com/T-7) and T-7.');
    expect(html).toBe('<p>See <code>T-7</code> and <a href="https://example.com/T-7">T-7</a> and <a href="/tasks/task?key=T-7" title="T-7 · Done">T-7</a>.</p>');
  });

  it('only takes a list item\'s first words, not a later line or a nested paragraph', () => {
    const html = render('- Fixed it\n  1020: later line');
    expect(html).not.toContain('<a');
  });
});
