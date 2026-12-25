import type { CanvasNode } from './model';

// Group selection is transient. Never rewrite document order or membership when
// expanding a click, a marquee or a keyboard move into the full set of members.
export function expandGroupIds(nodes: CanvasNode[], ids: string[]): string[] {
  if (!ids.length) return ids;
  const picked = new Set(ids);
  const unique = picked.size === ids.length;
  const groups = new Set<string>();
  for (const node of nodes) {
    if (node.group && picked.has(node.id)) groups.add(node.group);
  }
  if (groups.size) {
    for (const node of nodes) {
      if (node.group && groups.has(node.group)) picked.add(node.id);
    }
  }
  return unique && picked.size === ids.length ? ids : [...picked];
}
