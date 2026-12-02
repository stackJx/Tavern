import type { GenerateIllustrationRequest } from '@tavern/shared';
import { toast } from 'sonner';
import { create } from 'zustand';
import { imageApi } from '../api/illustrations';
import { reportError } from '../lib/actions';
import { useChat } from './chat.store';
import { useUI } from './ui.store';

export interface IllustrationJob {
  key: string;
  chatId: string;
  messageId: string;
  swipeIndex: number;
  phase: 'prompt' | 'image';
  startedAt: number;
  controller: AbortController;
}

type JobInput = { chatId: string; messageId: string; autoPrompt: boolean;
  request: GenerateIllustrationRequest & { swipeIndex: number } };

export const illustrationJobKey = (chatId: string, messageId: string, swipeIndex: number) => `${chatId}:${messageId}:${swipeIndex}`;

export const useIllustrationJobs = create<{
  jobs: Record<string, IllustrationJob>;
  startJob: (input: JobInput) => boolean;
  cancelJob: (key: string) => void;
}>((set, get) => ({
  jobs: {},
  startJob({ chatId, messageId, autoPrompt, request }) {
    const key = illustrationJobKey(chatId, messageId, request.swipeIndex);
    if (get().jobs[key]) return false;
    const controller = new AbortController();
    const phase = autoPrompt && !request.prompt?.trim() ? 'prompt' : 'image';
    const job: IllustrationJob = { key, chatId, messageId, swipeIndex: request.swipeIndex,
      phase, startedAt: Date.now(), controller };
    set(({ jobs }) => ({ jobs: { ...jobs, [key]: job } }));
    void (async () => {
      const { signal } = controller;
      try {
        let prompt = request.prompt?.trim() || undefined;
        let negativePrompt = request.negativePrompt?.trim() || undefined;
        if (phase === 'prompt') {
          const prepared = await imageApi.prompt(chatId, messageId, request, signal);
          prompt = prepared.prompt;
          negativePrompt = prepared.negativePrompt ?? negativePrompt;
          signal.throwIfAborted();
          set(({ jobs }) => ({ jobs: { ...jobs, [key]: { ...job, phase: 'image' } } }));
        }
        const art = await imageApi.create(
          chatId,
          messageId,
          { ...request, prompt, ...(negativePrompt ? { negativePrompt } : {}) },
          signal,
        );
        signal.throwIfAborted();
        const view = useUI.getState();
        if (view.view === 'chats' && view.recordId === chatId && useChat.getState().id === chatId) {
          useChat.setState(({ detail }) => detail?.id === chatId && !detail.illustrations.some(({ id }) => id === art.id)
            ? { detail: { ...detail, illustrations: [...detail.illustrations, art] } } : {});
          void useChat.getState().load(chatId);
        }
        toast.success('剧情插画已生成');
      } catch (error) {
        if (!signal.aborted) reportError(error);
      } finally {
        set(({ jobs }) => {
          const next = { ...jobs };
          delete next[key];
          return { jobs: next };
        });
      }
    })();
    return true;
  },
  cancelJob(key) { get().jobs[key]?.controller.abort(); },
}));
