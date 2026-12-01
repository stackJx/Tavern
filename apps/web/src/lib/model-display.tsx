import type { ProviderModelInfo, PublicProvider } from '@tavern/shared';
import { Badge } from '../components/ui/Badge';

export function contextLabel(tokens: number) {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 1_048_576 * 10) / 10}M`;
  return tokens >= 1000 ? `${Math.round(tokens / (tokens % 1000 === 0 ? 1000 : 1024))}K` : String(tokens);
}

export function modelOptions(provider?: PublicProvider | null): ProviderModelInfo[] {
  if (!provider) return [];
  const list = new Map((provider.models_meta ?? []).map((model) => [model.id, model]));
  for (const id of [provider.default_model, ...provider.models_cache]) {
    if (id && !list.has(id)) list.set(id, { id, source: 'api' });
  }
  return [...list.values()];
}

export function ModelBadges({ model }: { model: ProviderModelInfo }) {
  return <span className="model-badges">
    {!!model.context_window && <Badge className="mono" title={model.source === 'catalog' ? '内置目录参考' : '上游模型接口'}>{contextLabel(model.context_window)}</Badge>}
    {model.supports_reasoning && <Badge variant="accent">思考</Badge>}
    {model.supports_vision && <Badge variant="info">视觉</Badge>}
  </span>;
}
