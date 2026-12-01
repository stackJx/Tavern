import { swipeMetaSchema } from '@tavern/shared';
import type { ChatTree, Message, SwipeMetaItem } from '@tavern/shared';

const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const interactionOrder = (a: Message, b: Message) =>
  compareText(a.updated_at, b.updated_at) || compareText(a.created_at, b.created_at) || compareText(a.id, b.id);

export function chatTree(messages: Message[], savedLeaf: string | null) {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const children = new Map<string | null, Message[]>();
  let fallback: Message | undefined;
  for (const message of messages) {
    const siblings = children.get(message.parent_id);
    if (siblings) siblings.push(message);
    else children.set(message.parent_id, [message]);
    if (!fallback || fallback.seq <= message.seq) fallback = message;
  }
  const leaf = (savedLeaf && byId.get(savedLeaf)) || fallback;

  function pathTo(target: string | null): Message[] {
    const path: Message[] = [];
    const visited = new Set<string>();
    let id = target;
    while (id && !visited.has(id)) {
      visited.add(id);
      const current = byId.get(id);
      if (!current) break;
      path.push(current);
      id = current.parent_id;
    }
    return path.reverse();
  }

  function descendants(target: string) {
    const first = byId.get(target);
    if (!first) return [];
    const queue = [first];
    const seen = new Set([target]);
    for (let index = 0; index < queue.length; index++) {
      for (const child of children.get(queue[index].id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        queue.push(child);
      }
    }
    return queue;
  }

  function resolveDescendantLeaf(target: string) {
    const nodes = descendants(target);
    const latest = new Map<string, { leaf: Message; interaction: Message }>();
    for (let index = nodes.length - 1; index >= 0; index--) {
      const node = nodes[index];
      let branch: { leaf: Message; interaction: Message } | undefined;
      for (const child of children.get(node.id) ?? []) {
        const candidate = latest.get(child.id);
        if (candidate && (!branch || interactionOrder(candidate.interaction, branch.interaction) > 0)) branch = candidate;
      }
      latest.set(node.id, {
        leaf: branch?.leaf ?? node,
        interaction: branch && interactionOrder(branch.interaction, node) > 0 ? branch.interaction : node,
      });
    }
    return latest.get(target)?.leaf;
  }

  const activeIds = pathTo(leaf?.id ?? null);
  const activePath = activeIds.map((node) => {
    const siblings = children.get(node.parent_id)!;
    if (siblings.length < 2) return node;
    const siblingIds = siblings.map(({ id }) => id);
    return { ...node, branch: { index: siblingIds.indexOf(node.id), count: siblingIds.length, siblingIds } };
  });
  const hasBranches = [...children.values()].some((siblings) => siblings.length > 1);

  return {
    leaf, activePath, hasBranches, byId, children, pathTo, descendants, resolveDescendantLeaf,
    view(): ChatTree {
      const selected = new Set(activePath.map(({ id }) => id));
      return {
        active_leaf_message_id: leaf?.id ?? null, has_branches: hasBranches,
        nodes: messages.map((node) => ({
          id: node.id, parent_id: node.parent_id, seq: node.seq, role: node.role,
          excerpt: Array.from(node.content.replace(/\s+/g, ' ').trim()).slice(0, 140).join(''),
          swipe_count: Math.max(1, node.swipes.length), active_swipe_index: node.active_swipe_index,
          is_on_active_path: selected.has(node.id), created_at: node.created_at,
        })),
      };
    },
  };
}

const mirrored = ['reasoning', 'model', 'status', 'usage', 'finishReason', 'trimmed'] as const;
function swipeItem(raw: unknown): SwipeMetaItem {
  const item = swipeMetaSchema.safeParse(raw);
  return item.success ? item.data : {};
}

export function swipeState(message: Message) {
  const swipes = message.swipes.length ? [...message.swipes] : [message.content];
  const active = Math.min(message.active_swipe_index, swipes.length - 1);
  const raw = message.metadata.swipeMeta;
  const meta: Record<string, SwipeMetaItem> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (let index = 0; index < swipes.length; index++) {
      const item = (raw as Record<string, unknown>)[index];
      if (item !== undefined) meta[index] = swipeItem(item);
    }
  }
  meta[active] ??= swipeItem({ ...message.metadata, createdAt: message.created_at });
  return { swipes, active, meta };
}

export function mirrorSwipe(base: Message['metadata'], index: number, meta: Record<string, SwipeMetaItem>): Message['metadata'] {
  const result = { ...base, swipeMeta: meta };
  for (const key of mirrored) {
    delete (result as Message['metadata'])[key];
    if (meta[index]?.[key] !== undefined) (result as Message['metadata'])[key] = meta[index][key];
  }
  return result;
}

export function updateSwipeMeta(existing: SwipeMetaItem, metadata: Message['metadata']) {
  const { reasoning, model, status, usage, finishReason, trimmed } = swipeItem(metadata);
  return { ...existing, reasoning, model, status, usage, finishReason, trimmed };
}
