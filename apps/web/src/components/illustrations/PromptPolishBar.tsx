import { GIF_MOTION_REFINE_CHIPS, IMAGE_PROMPT_REFINE_CHIPS, type ArtOutputFormat } from '@tavern/shared';
import { RotateCcw, Sparkles, Square } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button, Input } from '../ui';

type Snapshot = { prompt: string; negativePrompt: string };
const differs = (a: Snapshot, b: Snapshot) => a.prompt !== b.prompt || a.negativePrompt !== b.negativePrompt;

export function usePromptVersions(initial = '') {
  const [prompt, setPrompt] = useState(initial);
  const [negativePrompt, setNegativePrompt] = useState('');
  const [instruction, setInstruction] = useState('');
  const [note, setNote] = useState('');
  const [baseline, setBaseline] = useState<Snapshot | undefined>(
    initial ? { prompt: initial, negativePrompt: '' } : undefined,
  );
  const [history, setHistory] = useState<Snapshot[]>([]);
  const current = { prompt, negativePrompt };
  function write(value: Snapshot) {
    setPrompt(value.prompt);
    setNegativePrompt(value.negativePrompt);
  }
  function accept(next: Snapshot, fromScratch: boolean, changeNote?: string) {
    if (prompt.trim() && differs(current, next)) setHistory((items) => [...items.slice(-9), current]);
    if (fromScratch || !prompt.trim()) setBaseline(next);
    else if (!baseline) setBaseline(current);
    write(next);
    setNote(changeNote ?? '提示词已更新');
    setInstruction('');
  }
  function reset() {
    write({ prompt: '', negativePrompt: '' });
    setBaseline(undefined);
    setHistory([]);
    setNote('');
    setInstruction('');
  }
  function undo() {
    const previous = history.at(-1);
    if (previous) {
      write(previous);
      setHistory((items) => items.slice(0, -1));
      setNote('已还原上一版');
    }
  }
  function restoreDefault() {
    if (baseline) {
      write(baseline);
      setHistory([]);
      setNote('已恢复默认提示词');
    }
  }
  return {
    prompt,
    setPrompt,
    negativePrompt,
    setNegativePrompt,
    instruction,
    setInstruction,
    note,
    accept,
    reset,
    canUndo: !!history.length,
    canRestoreDefault: !!baseline && differs(baseline, current),
    undo,
    restoreDefault,
  };
}

export function PromptPolishBar({
  versions: v,
  busy,
  disabled,
  outputFormat = 'static',
  onRun,
  onCancel,
}: {
  versions: ReturnType<typeof usePromptVersions>;
  busy: boolean;
  disabled: boolean;
  outputFormat?: ArtOutputFormat;
  onRun: (fromScratch?: boolean) => void;
  onCancel: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const hasPrompt = !!v.prompt.trim();
  const isGif = outputFormat === 'gif';
  const chips = isGif ? GIF_MOTION_REFINE_CHIPS : IMAGE_PROMPT_REFINE_CHIPS;
  const label = hasPrompt
    ? v.instruction.trim()
      ? '按想法修改提示词'
      : isGif
        ? 'AI 转为动图润色'
        : 'AI 再润色'
    : v.instruction.trim()
      ? '按想法生成提示词'
      : '生成默认提示词';
  return (
    <div className="prompt-polish-bar">
      <div className="prompt-polish-row">
        <Input
          ref={field}
          aria-label="修改或润色提示词的想法"
          maxLength={500}
          placeholder={
            isGif
              ? '描述想让画面怎么动（如：发丝随风飘动、眨眼微笑再归位），留空可自动补全循环动作'
              : hasPrompt
                ? '想怎么改这版提示词？留空可再润色'
                : '可先填修改想法，或直接生成默认提示词'
          }
          value={v.instruction}
          disabled={disabled || busy}
          onChange={(e) => v.setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              e.stopPropagation();
              if (!busy && !disabled) onRun();
            }
          }}
        />
        {busy ? (
          <Button type="button" onClick={onCancel}>
            <Square />
            取消润色
          </Button>
        ) : (
          <Button type="button" disabled={disabled} onClick={() => onRun()}>
            <Sparkles />
            {label}
          </Button>
        )}
      </div>
      <div className="prompt-polish-chips">
        {chips.map((chip) => (
          <Button
            key={chip}
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || disabled}
            onClick={() => {
              if (!v.instruction.includes(chip))
                v.setInstruction([v.instruction.trim(), chip].filter(Boolean).join('、').slice(0, 500));
              field.current?.focus();
            }}
          >
            {chip}
          </Button>
        ))}
      </div>
      {(hasPrompt || v.note || v.canUndo || v.canRestoreDefault) && (
        <div className="prompt-polish-status">
          {v.note && <span role="status">{v.note}</span>}
          {v.canUndo && (
            <Button type="button" size="sm" disabled={busy || disabled} onClick={v.undo}>
              <RotateCcw />
              还原上一版
            </Button>
          )}
          {v.canRestoreDefault && (
            <Button type="button" size="sm" disabled={busy || disabled} onClick={v.restoreDefault}>
              恢复默认提示词
            </Button>
          )}
          {hasPrompt && (
            <Button type="button" size="sm" variant="ghost" disabled={busy || disabled} onClick={() => onRun(true)}>
              重生成默认词
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
