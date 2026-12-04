import { GitBranch } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ChatTree, ChatTreeNode } from '@tavern/shared';
import { chatsApi } from '../../api/chats';
import { useAction } from '../../lib/actions';
import { useChat } from '../../stores/chat.store';
import { Badge, Button, Drawer, Skeleton } from '../ui';

function ordered(nodes: ChatTreeNode[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const groups = new Map<string | null, ChatTreeNode[]>();
  for (const node of nodes) {
    const parent = node.parent_id && byId.has(node.parent_id) ? node.parent_id : null;
    groups.set(parent, [...(groups.get(parent) ?? []), node]);
  }
  const visited = new Set<string>();
  const result: { node: ChatTreeNode; depth: number; fork: boolean }[] = [];
  for (const root of [...(groups.get(null) ?? []), ...nodes]) {
    const queue = [{ node: root, depth: 0 }];
    while (queue.length) {
      const { node, depth } = queue.pop()!;
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const children = groups.get(node.id) ?? [];
      const fork = children.length > 1 || (groups.get(node.parent_id)?.length ?? 0) > 1;
      result.push({ node, depth, fork });
      for (let index = children.length - 1; index >= 0; index--) queue.push({ node: children[index], depth: depth + 1 });
    }
  }
  return result;
}

export default function BranchTreeDrawer({ chatId, open, close }: { chatId: string; open: boolean; close: () => void }) {
  const generating = useChat((state) => state.generation?.id === chatId);
  const [data, setData] = useState<ChatTree>();
  const [failed, setFailed] = useState(false);
  const action = useAction();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setData(undefined);
    setFailed(false);
    void chatsApi.tree(chatId, controller.signal).then(setData).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [chatId, open]);

  return <Drawer open={open} onOpenChange={(value) => { if (!value) close(); }} title="分支图" className="branch-tree-drawer">
    {failed ? <p role="alert">无法读取分支图</p> : !data ? <Skeleton lines={6} /> : <div className="branch-timeline stack">
      {ordered(data.nodes).map(({ node, depth, fork }) => <Button key={node.id} variant="ghost" className="branch-node"
        style={{ marginInlineStart: Math.min(4, depth) * 8 }}
        aria-current={node.is_on_active_path ? 'true' : undefined}
        disabled={action.busy || generating}
        onClick={() => void action.run(async () => { await useChat.getState().switchBranch(chatId, node.id); close(); })}>
        <span className="branch-node-meta">
          {fork && <GitBranch size={15} aria-hidden="true" />}<Badge>{node.role === 'assistant' ? '角色' : node.role === 'user' ? '你' : '系统'}</Badge>
          {node.swipe_count > 1 && <span className="mono">{node.active_swipe_index + 1}/{node.swipe_count}</span>}
        </span>
        <span className="branch-node-excerpt">{node.excerpt || '空消息'}</span>
      </Button>)}
    </div>}
  </Drawer>;
}
