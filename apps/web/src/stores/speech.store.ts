import { cleanForSpeech } from '@tavern/shared/speech-text';
import type { CharacterVoiceConfig, PublicTtsProvider, TtsSynthesizeRequest } from '@tavern/shared';
import { create } from 'zustand';
import { ttsApi } from '../api/tts';
import { reportError } from '../lib/actions';

export function speechProvider(providers: readonly PublicTtsProvider[] | undefined, config?: CharacterVoiceConfig) {
  if (config?.enabled === false) return;
  const usable = providers?.filter(({ type }) => type !== 'browser' || Boolean(window.speechSynthesis && window.SpeechSynthesisUtterance));
  return usable?.find(({ id }) => id === config?.tts_provider_id) ?? usable?.find(({ is_default }) => is_default) ?? usable?.[0];
}
type Input = TtsSynthesizeRequest & { provider: PublicTtsProvider; config?: CharacterVoiceConfig };
interface Speech {
  key?: string;
  status?: 'loading' | 'playing' | 'ready';
  emotion?: string;
  stop: (key?: string) => void;
  play: (key: string, input: Input) => Promise<void>;
}
let abort: AbortController | undefined;
let audio: HTMLAudioElement | undefined;
let objectUrl: string | undefined;
let browserSpeech = false;
export const useSpeech = create<Speech>((set, get) => ({
  stop(key) {
    if (key && key !== get().key) return;
    const playing = audio;
    const url = objectUrl;
    audio = undefined;
    objectUrl = undefined;
    playing?.pause();
    if (url) URL.revokeObjectURL(url);
    abort?.abort();
    abort = undefined;
    if (browserSpeech) {
      browserSpeech = false;
      window.speechSynthesis?.cancel();
    }
    set({ key: undefined, status: undefined, emotion: undefined });
  },
  async play(key, { provider, config, ...input }) {
    const current = get();
    if (current.key === key && current.status === 'ready' && audio) {
      try {
        await audio.play();
        if (get().key === key) set({ status: 'playing' });
      } catch (error) { reportError(error); get().stop(key); }
      return;
    }
    if (current.key === key) { current.stop(key); return; }
    current.stop();
    set({ key, status: 'loading' });
    const controller = new AbortController();
    abort = controller;
    try {
      const speakMode = input.speak_mode ?? config?.speak_mode ?? 'dialogue_only';
      const text = cleanForSpeech(input.text, speakMode);
      if (!text) throw new Error(speakMode === 'dialogue_only' ? '该消息没有可朗读的台词' : '该消息没有可朗读的文本');
      if (provider.type === 'browser') {
        const voiceId = (!config?.tts_provider_id || config.tts_provider_id === provider.id ? config?.voice_id : '') || provider.default_voice;
        const speech = new SpeechSynthesisUtterance(text);
        speech.lang = /[\u3400-\u9fff]/.test(text) ? 'zh-CN' : 'en-US';
        speech.voice = window.speechSynthesis.getVoices().find((voice) => voice.name === voiceId || voice.voiceURI === voiceId) ?? null;
        speech.rate = config?.speed ?? 1;
        speech.onend = () => { if (!controller.signal.aborted) get().stop(key); };
        speech.onerror = () => {
          if (controller.signal.aborted) return;
          reportError(new Error('当前浏览器未能朗读这段文字'));
          get().stop(key);
        };
        browserSpeech = true;
        set({ status: 'playing' });
        window.speechSynthesis.speak(speech);
        return;
      }
      const result = await ttsApi.synthesize({ ...input, speak_mode: speakMode, providerId: provider.id }, controller.signal);
      const blob = await result.blob();
      if (controller.signal.aborted) return;
      const encodedEmotion = result.headers.get('X-TTS-Emotion');
      if (encodedEmotion) {
        try { set({ emotion: decodeURIComponent(encodedEmotion) }); }
        catch { /* Ignore malformed optional response metadata. */ }
      }
      objectUrl = URL.createObjectURL(blob);
      const player = new Audio(objectUrl);
      audio = player;
      player.onended = () => { if (!controller.signal.aborted) get().stop(key); };
      player.onerror = () => {
        if (controller.signal.aborted) return;
        reportError(new Error('音频无法播放'));
        get().stop(key);
      };
      try {
        await player.play();
        if (!controller.signal.aborted) set({ status: 'playing' });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotAllowedError' && !controller.signal.aborted) set({ status: 'ready' });
        else throw error;
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      reportError(error);
      get().stop(key);
    }
  },
}));
