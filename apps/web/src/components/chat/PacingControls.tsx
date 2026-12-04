import type { ChatDetail, DialogueDensity, PacingConfig, PacingMode, ReplyLength } from '@tavern/shared';
import { useEffect, useState } from 'react';
import { useAction } from '../../lib/actions';
import { defaultPacingConfig } from '../../lib/defaults';
import { usePlayer } from '../../stores/account.store';
import { useChat } from '../../stores/chat.store';
import { Field } from '../Field';
import { Button, Input, Select, Switch, TagInput } from '../ui';

const pacingModeOptions: readonly { value: PacingMode; label: string }[] = [
  { value: 'beat', label: '一回合一拍（默认）' },
  { value: 'balanced', label: '自然推进' },
  { value: 'story', label: '剧情展开' },
  { value: 'off', label: '关闭节奏约束' },
];

const replyLengthOptions: readonly { value: ReplyLength; label: string }[] = [
  { value: 'short', label: '简短（1~2 段）' },
  { value: 'medium', label: '适中（2~3 段，默认）' },
  { value: 'long', label: '详细（小说风）' },
  { value: 'auto', label: '自由（跟随预设）' },
];

const dialogueDensityOptions: readonly { value: DialogueDensity; label: string }[] = [
  { value: 'dialogue_first', label: '口语对白为主（适配语音）' },
  { value: 'balanced', label: '对白与动作均衡（默认）' },
  { value: 'descriptive', label: '画面描写为主' },
];

const DEFAULT_PACING = defaultPacingConfig();

/** Reusable controls for chat pacing, reply length, anti-godmodding, trimming, and VN beat paging. */
export function PacingControls({ chat }: { chat: ChatDetail }) {
  const player = usePlayer();
  const generating = useChat((s) => s.generation?.id === chat.id);
  const { run, busy } = useAction();
  const pacing = chat.pacing_config ?? DEFAULT_PACING;
  const disabled = busy || generating;
  const savedCap = pacing.soft_max_tokens === null ? '' : String(pacing.soft_max_tokens);
  const [tokenCap, setTokenCap] = useState(savedCap);

  useEffect(() => {
    setTokenCap(savedCap);
  }, [savedCap, chat.id]);

  const save = (fields: Partial<PacingConfig>) =>
    void run(() => useChat.getState().patch(chat.id, { pacing_config: fields }), '节奏与篇幅已保存');

  const trimmedCap = tokenCap.trim();
  const parsedCap = trimmedCap === '' ? null : Number(trimmedCap);
  const validCap = parsedCap === null || (Number.isInteger(parsedCap) && parsedCap >= 120 && parsedCap <= 4096);
  const capChanged = trimmedCap !== savedCap;

  return (
    <div className="pacing-panel stack">
      <Field label="推进节奏">
        {(id) => (
          <Select
            id={id}
            label="推进节奏"
            disabled={disabled}
            value={pacing.pacing_mode}
            options={pacingModeOptions}
            onChange={(pacing_mode) => save({ pacing_mode })}
          />
        )}
      </Field>
      <Field label="回复篇幅">
        {(id) => (
          <Select
            id={id}
            label="回复篇幅"
            disabled={disabled}
            value={pacing.reply_length}
            options={replyLengthOptions}
            onChange={(reply_length) => save({ reply_length })}
          />
        )}
      </Field>
      <Field label="对白密度">
        {(id) => (
          <Select
            id={id}
            label="对白密度"
            disabled={disabled}
            value={pacing.dialogue_density ?? 'balanced'}
            options={dialogueDensityOptions}
            onChange={(dialogue_density) => save({ dialogue_density })}
          />
        )}
      </Field>
      <Switch
        label="动态防复读纠偏"
        checked={pacing.anti_repetition ?? true}
        disabled={disabled}
        onChange={(anti_repetition) => save({ anti_repetition })}
      />
      <Field label="个人避雷词（可选）" hint="仅避开最近出现的自定禁用词，例如：空气凝固、不是…而是…（最多 20 条）">
        {(id) => (
          <TagInput
            id={id}
            label="个人避雷词"
            value={pacing.avoid_phrases ?? []}
            maxTags={20}
            maxLength={40}
            onChange={(avoid_phrases) => {
              if (!disabled) save({ avoid_phrases });
            }}
          />
        )}
      </Field>
      <Switch
        label="对白直出预填充（实验）"
        checked={pacing.dialogue_prefill ?? false}
        disabled={disabled}
        onChange={(dialogue_prefill) => save({ dialogue_prefill })}
      />
      <Switch
        label="禁止替我说话或行动"
        checked={pacing.anti_godmodding}
        disabled={disabled}
        onChange={(anti_godmodding) => save({ anti_godmodding })}
      />
      {pacing.anti_godmodding && (
        <Switch
          label="自动注入防抢话停止词"
          checked={pacing.auto_stop_sequences}
          disabled={disabled}
          onChange={(auto_stop_sequences) => save({ auto_stop_sequences })}
        />
      )}
      <Switch
        label="截断时自动修剪残句"
        checked={pacing.trim_incomplete}
        disabled={disabled}
        onChange={(trim_incomplete) => save({ trim_incomplete })}
      />
      <Switch
        label="剧场模式按段逐拍推进"
        checked={pacing.vn_paragraph_paging}
        disabled={disabled}
        onChange={(vn_paragraph_paging) => save({ vn_paragraph_paging })}
      />
      {!player && (
        <form
          className="pacing-token-form stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!validCap || !capChanged) return;
            save({ soft_max_tokens: parsedCap });
          }}
        >
          <Field
            label="自定义单轮 Token 上限（可选）"
            hint="留空按篇幅自动适配；推理/思考模型不硬砍 Token，仅用提示词控长。"
          >
            {(id) => (
              <div className="pacing-token-row">
                <Input
                  id={id}
                  type="number"
                  min={120}
                  max={4096}
                  step={1}
                  placeholder="自动（120–4096）"
                  disabled={disabled}
                  value={tokenCap}
                  onChange={(event) => setTokenCap(event.target.value)}
                />
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={disabled || !validCap || !capChanged}
                >
                  保存
                </Button>
                {(pacing.soft_max_tokens !== null || trimmedCap !== '') && (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => {
                      setTokenCap('');
                      if (pacing.soft_max_tokens !== null) save({ soft_max_tokens: null });
                    }}
                  >
                    清空
                  </Button>
                )}
              </div>
            )}
          </Field>
        </form>
      )}
    </div>
  );
}
