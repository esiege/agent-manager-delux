// Code blocks and quoted blocks in rendered Markdown, with a copy button (U-06).

import type { ReactNode } from 'react';
import { CopyIcon } from './Copy';

/** The plain text of a Markdown syntax-tree node. */
export function textOf(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: unknown; value?: unknown; children?: unknown };
  if (n.type === 'text' && typeof n.value === 'string') return n.value;
  return Array.isArray(n.children) ? n.children.map(textOf).join('') : '';
}

/** The Markdown inside a quoted block of `source`, without the block's own `>` marks, so it pastes with its headings and lists. */
export function quotedMarkdown(source: string, node: unknown): string {
  const position = (node as { position?: { start: { offset?: number }; end: { offset?: number } } } | undefined)?.position;
  const start = position?.start.offset;
  const end = position?.end.offset;
  if (start === undefined || end === undefined) return textOf(node).trim();
  return source
    .slice(start, end)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*> ?/, ''))
    .join('\n')
    .trim();
}

/** A quoted block (instructions to pass on, a draft), and a button that copies `value`. */
export function QuoteBlock({ value, children }: { value: string; children?: ReactNode }) {
  return (
    <div className="am-quote-block">
      <blockquote>{children}</blockquote>
      <div className="am-code-copy">
        <CopyIcon value={value} label="Copy text" />
      </div>
    </div>
  );
}

/** react-markdown's `pre`: the block, and a button that copies its text. */
export function CodeBlock({ node, children }: { node?: unknown; children?: ReactNode }) {
  return (
    <div className="am-code-block">
      <pre>{children}</pre>
      <div className="am-code-copy">
        <CopyIcon value={textOf(node).replace(/\n$/, '')} label="Copy text" />
      </div>
    </div>
  );
}
