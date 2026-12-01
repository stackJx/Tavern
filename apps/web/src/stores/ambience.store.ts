import { create } from 'zustand';
import { assetUrl } from '../api/client';
import { reportError } from '../lib/actions';

type Selection = { chatId: string; path: string; volume: number };
type AmbienceState = {
  playing?: Selection;
  toggle: (selection: Selection) => void;
  sync: (selection?: Selection) => void;
  volume: (chatId: string, value: number) => void;
};

const fadeMs = 500;
let player: HTMLAudioElement | undefined;
let context: AudioContext | undefined;
let gain: GainNode | undefined;
let frame = 0;
let revision = 0;

function media() {
  if (player) return player;
  player = new Audio();
  player.loop = true;
  try {
    if (typeof AudioContext !== 'undefined') {
      context = new AudioContext();
      gain = context.createGain();
      gain.gain.value = 0;
      context.createMediaElementSource(player).connect(gain).connect(context.destination);
    }
  } catch {
    gain = undefined;
  }
  return player;
}

function level() { return gain?.gain.value ?? player?.volume ?? 0; }
function setLevel(volume: number) {
  if (gain) gain.gain.value = volume;
  else if (player) player.volume = volume;
}
function fade(target: number, finish?: () => void) {
  cancelAnimationFrame(frame);
  const start = level();
  const time = performance.now();
  function tick(now: number) {
    const amount = Math.min(1, Math.max(0, now - time) / fadeMs);
    setLevel(start + (target - start) * amount);
    if (amount < 1) frame = requestAnimationFrame(tick);
    else finish?.();
  }
  frame = requestAnimationFrame(tick);
}

export const useAmbience = create<AmbienceState>((set, get) => {
  function stop() {
    revision++;
    set({ playing: undefined });
    if (player) fade(0, () => player?.pause());
  }
  function start(selection: Selection) {
    const token = ++revision;
    const audio = media();
    setLevel(0);
    audio.src = assetUrl(selection.path)!;
    set({ playing: selection });
    void context?.resume().catch(() => {});
    void audio.play().then(() => {
      if (revision === token) fade(get().playing?.volume ?? 0);
    }).catch((error) => {
      if (revision !== token) return;
      stop();
      reportError(error);
    });
  }
  return {
    toggle(selection) {
      const active = get().playing;
      if (active?.chatId === selection.chatId) { stop(); return; }
      start(selection);
    },
    sync(selection) {
      const active = get().playing;
      if (!active) return;
      if (!selection || active.chatId !== selection.chatId) { stop(); return; }
      if (active.path !== selection.path) {
        const token = ++revision;
        set({ playing: selection });
        fade(0, () => { if (revision === token) start(get().playing ?? selection); });
      } else if (active.volume !== selection.volume) {
        get().volume(selection.chatId, selection.volume);
      }
    },
    volume(chatId, volume) {
      const active = get().playing;
      if (!active || chatId !== active.chatId) return;
      set({ playing: { ...active, volume } });
      if (player?.getAttribute('src') === assetUrl(active.path)) fade(volume);
    },
  };
});
