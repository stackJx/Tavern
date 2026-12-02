import { optimisticAssistantId } from '../../stores/chat.store';
import type { Generation } from '../../stores/chat.store';

export function GenerationStatus({ generation }: { generation: Generation }) {
  const label = generation.phase === 'thinking' ? '正在构思与推理…'
    : generation.assistantId === optimisticAssistantId ? '正在整理上下文与回忆…' : '等待模型首字…';
  return <span className="generation-status" role="status">
    {label}<span className="typing-indicator" aria-hidden="true"><i /><i /><i /></span>
  </span>;
}
