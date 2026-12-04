import type { ChatDetail, ProviderModelInfo } from '@tavern/shared';
import { Cable, Check, ChevronDown, Plus } from 'lucide-react';
import { DropdownMenu as Radix } from 'radix-ui';
import { useAction } from '../../lib/actions';
import { ModelBadges, modelOptions } from '../../lib/model-display';
import { usePlayer } from '../../stores/account.store';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Button } from '../ui';

export function ChatModelMenu({ chat }: { chat: ChatDetail }) {
  const player = usePlayer();
  const accessible = useCatalog((state) => state.models) ?? [];
  const providers = useCatalog((state) => state.providers) ?? [];
  const generating = useChat((state) => state.generation?.id === chat.id);
  const setQuickConnect = useUI((state) => state.setQuickConnect);
  const action = useAction();
  const unavailable = action.busy || generating;
  const current = (player ? accessible.find(({ providerId, modelId }) => providerId === chat.provider?.id && modelId === chat.model)?.modelName
    : chat.model) || '选择模型';

  return <Radix.Root>
    <Radix.Trigger asChild>
      <Button className="model-pill model-menu-trigger" variant="secondary" aria-label={'切换模型 · ' + current} disabled={unavailable}>
        <Cable aria-hidden="true" /><span title={current}>{current}</span><ChevronDown aria-hidden="true" />
      </Button>
    </Radix.Trigger>
    <Radix.Portal>
      <Radix.Content className="ui-menu chat-model-menu" sideOffset={8} align="start" collisionPadding={10}>
        <div className="model-menu-list">
          {player ? accessible.length ? accessible.map((model) => <Radix.Item
            key={model.providerId + ':' + model.modelId} className="ui-menu-item model-menu-item"
            onSelect={() => void action.run(() => useChat.getState().patch(chat.id, { provider_id: model.providerId, model_override: model.modelId }), '已切换模型')}>
            <span>{model.modelName} <small className="muted">{model.providerLabel}</small></span>
            {model.modelId === chat.model && model.providerId === chat.provider?.id && <Check size={16} className="accent" />}
          </Radix.Item>) : <p className="muted px-2 py-2 text-sm">暂无开放模型</p> : providers.map((provider) => {
            const models = modelOptions(provider);
            if (chat.provider?.id === provider.id && chat.model && !models.some((entry) => entry.id === chat.model)) {
              models.unshift({ id: chat.model, source: 'api' });
            }
            if (!models.length) return null;
            return <Radix.Group key={provider.id}>
              <Radix.Label className="model-menu-label">{provider.name}</Radix.Label>
              {models.map((model: ProviderModelInfo) => {
                const selected = chat.provider?.id === provider.id && chat.model === model.id;
                return <Radix.Item key={model.id} className="ui-menu-item model-menu-item" aria-label={model.id + (selected ? '，当前模型' : '')}
                  onSelect={() => void action.run(() => useChat.getState().patch(chat.id, { provider_id: provider.id, model_override: model.id }), '已切换模型')}>
                  <span>{model.name ?? model.id}</span><ModelBadges model={model} />{selected && <Check size={16} className="accent" />}
                </Radix.Item>;
              })}
            </Radix.Group>;
          })}
        </div>
        {!player && <Radix.Item className="ui-menu-item model-menu-add" onSelect={() => setQuickConnect(true)}><Plus size={16} />快速接入新模型…</Radix.Item>}
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>;
}
