import type { CreateImageJobRequest, ImageJob } from '@tavern/shared';
import { toast } from 'sonner';
import { create } from 'zustand';
import { ApiError } from '../api/client';
import { imageJobsApi } from '../api/image-jobs';
import { parseImageJob } from '../lib/defaults';
import { useCatalog } from './catalog.store';
import { useChat } from './chat.store';
import { useUI } from './ui.store';

export const activeImageJob = (job: ImageJob) => ['queued', 'prompting', 'rendering'].includes(job.status);
export function latestJob(jobs: Record<string, ImageJob>, match: (job: ImageJob) => boolean) {
  return Object.values(jobs)
    .filter(match)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
}
const success = {
  chat_illustration: '剧情插画已生成',
  character_art: '角色配图已生成',
  world_art: '世界美术已生成',
  creator_art: '草稿配图已生成',
};
function completed(job: ImageJob) {
  if (job.status === 'failed') {
    toast.error(job.error_message || '生图任务失败');
    return;
  }
  if (job.status !== 'succeeded') return;
  const ui = useUI.getState();
  if (job.kind === 'chat_illustration') {
    if (ui.view === 'chats' && ui.recordId === job.target_id) void useChat.getState().load(job.target_id);
    toast.success(success[job.kind], { action: { label: '查看', onClick: () => ui.navigate('chats', job.target_id) } });
  } else {
    if (job.kind === 'character_art') void useCatalog.getState().refresh('characters');
    if (job.kind === 'world_art') void useCatalog.getState().refresh('lorebooks', 'chats');
    window.dispatchEvent(new CustomEvent('tavern:image-generated', { detail: job }));
    toast.success(success[job.kind]);
  }
}
interface State {
  jobs: Record<string, ImageJob>;
  initialized: boolean;
  pollTimer?: number;
  sync: () => Promise<void>;
  enqueue: (input: CreateImageJobRequest) => Promise<ImageJob>;
  cancel: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  pause: () => void;
  reset: () => void;
}
export const useImageJobs = create<State>((set, get) => {
  let epoch = 0,
    revision = 0;
  let syncing: Promise<void> | undefined;
  function pause() {
    window.clearTimeout(get().pollTimer);
    set({ pollTimer: undefined });
  }
  function schedule() {
    pause();
    if (!document.hidden && Object.values(get().jobs).some(activeImageJob))
      set({ pollTimer: window.setTimeout(() => void get().sync(), 1500) });
  }
  function merge(job: ImageJob) {
    const old = get().jobs[job.id];
    set({ jobs: { ...get().jobs, [job.id]: job } });
    if (old && activeImageJob(old) && !activeImageJob(job)) completed(job);
  }
  return {
    jobs: {},
    initialized: false,
    pause,
    reset() {
      epoch++;
      revision++;
      syncing = undefined;
      pause();
      set({ jobs: {}, initialized: false });
    },
    sync() {
      if (syncing) return syncing;
      const current = epoch,
        version = revision;
      syncing = imageJobsApi
        .list()
        .then(({ jobs }) => {
          if (current !== epoch || version !== revision) return;
          const previous = get().jobs;
          set({ initialized: true, jobs: Object.fromEntries(jobs.map((job) => [job.id, job])) });
          jobs.forEach((job) => {
            if (previous[job.id] && activeImageJob(previous[job.id]) && !activeImageJob(job)) completed(job);
          });
        })
        .catch(() => {
          /* Reconnect and foreground events retry a failed initial sync. */
        })
        .finally(() => {
          if (current === epoch) {
            syncing = undefined;
            schedule();
          }
        });
      return syncing;
    },
    async enqueue(input) {
      const current = epoch;
      let job: ImageJob;
      try {
        ({ job } = await imageJobsApi.create(input));
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'IMAGE_JOB_ACTIVE') throw error;
        const parsed = parseImageJob((error.details as { job?: unknown })?.job);
        if (!parsed) throw error;
        job = parsed;
      }
      if (current === epoch) {
        revision++;
        merge(job);
        schedule();
      }
      return job;
    },
    async cancel(id) {
      const current = epoch;
      const { job } = await imageJobsApi.cancel(id);
      if (current === epoch) {
        revision++;
        merge(job);
        schedule();
      }
    },
    async remove(id) {
      const current = epoch;
      await imageJobsApi.remove(id);
      if (current === epoch) {
        revision++;
        const jobs = { ...get().jobs };
        delete jobs[id];
        set({ jobs });
        schedule();
      }
    },
  };
});
export function connectImageJobs() {
  const sync = () => void useImageJobs.getState().sync();
  const visibility = () => {
    if (document.hidden) useImageJobs.getState().pause();
    else sync();
  };
  sync();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('online', sync);
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('online', sync);
    useImageJobs.getState().reset();
  };
}
