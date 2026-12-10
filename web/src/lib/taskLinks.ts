// Task links in Markdown: a remark plugin that links the tasks some text names ("T-12", "task 1763",
// or the number a list item starts with: "1020: UFOs only in Las Vegas"), as taskMentionsIn finds
// them. Only the ones `link` knows become links, so a "UTF-8" or a year stays text.

import { taskMentionsIn } from '@agent-manager-delux/shared';

/** The little of an mdast node this needs. */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: MdNode[];
}

/** Where a task links to and what its link says on hover; null leaves it as text. */
export type TaskLinkOf = (key: string) => { url: string; title: string } | null;

/** Nodes whose text is never linked: links already, code, raw HTML. */
const SKIP = new Set(['link', 'linkReference', 'definition', 'inlineCode', 'code', 'html']);
/** Inline wrappers a list item's first words can sit in: "**1020**: ...". */
const WRAPPERS = new Set(['strong', 'emphasis']);

/** The text node a list item starts with, through bold or italics, if it starts with text. */
function leadingText(item: MdNode): MdNode | null {
  let node = item.children?.[0];
  if (node?.type !== 'paragraph') return null;
  node = node.children?.[0];
  while (node && WRAPPERS.has(node.type)) node = node.children?.[0];
  return node?.type === 'text' ? node : null;
}

function linkText(node: MdNode, leading: boolean, linkOf: TaskLinkOf): MdNode[] {
  const text = node.value ?? '';
  const out: MdNode[] = [];
  let at = 0;
  for (const m of taskMentionsIn(text, { leading })) {
    const link = linkOf(m.key);
    if (!link) continue;
    if (m.start > at) out.push({ type: 'text', value: text.slice(at, m.start) });
    out.push({ type: 'link', url: link.url, title: link.title, children: [{ type: 'text', value: text.slice(m.start, m.end) }] });
    at = m.end;
  }
  if (!out.length) return [node];
  if (at < text.length) out.push({ type: 'text', value: text.slice(at) });
  return out;
}

function walk(node: MdNode, linkOf: TaskLinkOf, leading: MdNode | null) {
  if (!node.children) return;
  const lead = node.type === 'listItem' ? leadingText(node) : leading;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text') return linkText(child, child === lead, linkOf);
    if (!SKIP.has(child.type)) walk(child, linkOf, lead);
    return [child];
  });
}

/** The plugin, for react-markdown's remarkPlugins: [[remarkTaskLinks, linkOf]]. */
export function remarkTaskLinks(linkOf: TaskLinkOf) {
  return (tree: MdNode) => walk(tree, linkOf, null);
}
