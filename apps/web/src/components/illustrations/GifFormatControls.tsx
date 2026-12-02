import {
  GIF_FRAME_COUNT_OPTIONS,
  GIF_FRAME_DURATION_OPTIONS,
  supportsNativeGifModel,
  type ArtOutputFormat,
  type PublicImageProvider,
} from '@tavern/shared';
import { Field } from '../Field';
import { Button, Select } from '../ui';

const frameCountOptions = GIF_FRAME_COUNT_OPTIONS.map((count) => ({
  value: String(count),
  label: count === 9 ? '9 帧（默认）' : `${count} 帧`,
}));

const frameDurationOptions = [
  { value: String(GIF_FRAME_DURATION_OPTIONS[0]), label: '120ms · 较快' },
  { value: String(GIF_FRAME_DURATION_OPTIONS[1]), label: '200ms · 自然' },
  { value: String(GIF_FRAME_DURATION_OPTIONS[2]), label: '300ms · 舒缓' },
];

/** Optional animated GIF output selector and frame timing controls for OpenAI-compatible GPT image providers. */
export function GifFormatControls({
  provider,
  outputFormat,
  frameCount,
  frameDurationMs,
  disabled,
  onOutputFormatChange,
  onFrameCountChange,
  onFrameDurationChange,
}: {
  provider?: Pick<PublicImageProvider, 'type' | 'default_model'>;
  outputFormat: ArtOutputFormat;
  frameCount: number;
  frameDurationMs: number;
  disabled: boolean;
  onOutputFormatChange: (value: ArtOutputFormat) => void;
  onFrameCountChange: (value: number) => void;
  onFrameDurationChange: (value: number) => void;
}) {
  if (provider?.type !== 'openai_compatible') return null;

  return (
    <div className="art-format-bar">
      <div className="toolbar" role="group" aria-label="输出格式">
        <span className="muted text-sm">输出格式</span>
        <Button
          size="sm"
          aria-pressed={outputFormat === 'static'}
          variant={outputFormat === 'static' ? 'primary' : 'secondary'}
          disabled={disabled}
          onClick={() => onOutputFormatChange('static')}
        >
          静态图
        </Button>
        <Button
          size="sm"
          aria-pressed={outputFormat === 'gif'}
          variant={outputFormat === 'gif' ? 'primary' : 'secondary'}
          disabled={disabled}
          onClick={() => onOutputFormatChange('gif')}
        >
          动态 GIF
        </Button>
      </div>
      {outputFormat === 'gif' && (
        <>
          <div className="field-grid single-phone art-gif-options">
            <Field label="帧数">
              {(id) => (
                <Select
                  id={id}
                  label="帧数"
                  value={String(frameCount)}
                  options={frameCountOptions}
                  disabled={disabled}
                  onChange={(value) => onFrameCountChange(Number(value))}
                />
              )}
            </Field>
            <Field label="帧间隔">
              {(id) => (
                <Select
                  id={id}
                  label="帧间隔"
                  value={String(frameDurationMs)}
                  options={frameDurationOptions}
                  disabled={disabled}
                  onChange={(value) => onFrameDurationChange(Number(value))}
                />
              )}
            </Field>
          </div>
          {!supportsNativeGifModel(provider.default_model) && (
            <p className="muted text-xs">
              原生 GIF 需支持动图输出的 GPT 模型（如 gpt-image-2.6-sunburst / gpt-image-2.6-flare），不支持的模型可能报错。
            </p>
          )}
        </>
      )}
    </div>
  );
}
