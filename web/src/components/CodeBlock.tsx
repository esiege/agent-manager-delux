// A code block in rendered Markdown, with a copy button (U-06).

import type { ReactNode } from 'react';
import { CopyIcon } from './Copy';

/** The plain text of a Markdown syntax-tree node. */
export function textOf(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: unknown; value?: unknown; children?: unknown };
  if (n.type === 'text' && typeof n.value === 'string') return n.value;
  return Array.isArray(n.children) ? n.children.map(textOf).join('') : '';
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
