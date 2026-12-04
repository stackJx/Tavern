import type { ImageJob } from '@tavern/shared';
import { LoaderCircle } from 'lucide-react';
import { Popover } from 'radix-ui';
import { lazy, Suspense, useState } from 'react';
import { aiCreatorApi } from '../../api/ai-creator';
import type { AiCreatorSession } from '@tavern/shared';
import { reportError } from '../../lib/actions';
import { activeImageJob, useImageJobs } from '../../stores/image-jobs.store';
import { useUI } from '../../stores/ui.store';
import { useElapsedSeconds } from '../illustrations/use-elapsed-seconds';
import { Badge, Button } from '../ui';

const ArtGeneratorModal = lazy(() => import('../illustrations/ArtGeneratorModal'));

const types = { character_art: '角色配图', world_art: '世界美术', chat_illustration: '剧情插画', creator_art: '草稿配图' };
const stages = {
  queued: '排队中',
  prompting: '提炼画面',
  rendering: '绘制中',
  succeeded: '已生成',
  failed: '失败',
  cancelled: '已取消',
};
function Row({ job, view }: { job: ImageJob; view: () => void }) {
  const active = activeImageJob(job);
  const start = Date.parse(job.started_at ?? job.created_at);
  const elapsed = useElapsedSeconds(active ? start : undefined);
  return (
    <li className="panel stack">
      <div className="toolbar">
        <strong>{job.target_label}</strong>
        <Badge>{types[job.kind]}</Badge>
      </div>
      <small>
        {stages[job.status]} ·{' '}
        {active ? elapsed : Math.max(0, Math.floor((Date.parse(job.finished_at ?? job.updated_at) - start) / 1000))}s
      </small>
      {job.error_message && <p>{job.error_message}</p>}
      <div className="toolbar">
        <Button size="sm" onClick={view}>
          去查看
        </Button>
        {active && (
          <Button size="sm" onClick={() => void useImageJobs.getState().cancel(job.id).catch(reportError)}>
            取消
          </Button>
        )}
      </div>
    </li>
  );
}
export function ImageJobCenter() {
  const jobs = useImageJobs((state) => state.jobs);
  const items = Object.values(jobs).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const count = items.filter(activeImageJob).length;
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState<AiCreatorSession>();
  const navigate = useUI((state) => state.navigate);
  async function view(job: ImageJob) {
    setOpen(false);
    switch (job.kind) {
      case 'chat_illustration':
        navigate('chats', job.target_id);
        break;
      case 'world_art':
        navigate('lorebooks', job.target_id);
        break;
      case 'character_art':
        navigate('characters', job.target_id, false, 'art');
        break;
      case 'creator_art':
        setSession(await aiCreatorApi.get(job.target_id));
        break;
    }
  }
  if (!items.length && !session) return null;
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <Button size="sm" aria-label="后台生图任务">
            {count > 0 && <LoaderCircle className="animate-spin" />}
            {count ? '生图中 ' + count : '生图任务'}
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="end"
            sideOffset={6}
            collisionPadding={12}
            aria-label="后台生图任务列表"
            className="image-job-center panel stack"
          >
            <strong>后台生图任务</strong>
            <ul className="stack">
              {items.map((job) => (
                <Row key={job.id} job={job} view={() => void view(job).catch(reportError)} />
              ))}
            </ul>
            {items.some((job) => !activeImageJob(job)) && (
              <Button
                onClick={() =>
                  void Promise.all(
                    items.filter((job) => !activeImageJob(job)).map((job) => useImageJobs.getState().remove(job.id)),
                  ).catch(reportError)
                }
              >
                清除已完成记录
              </Button>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {session && (
        <Suspense fallback={null}>
          <ArtGeneratorModal mode="creator" session={session} onGenerated={setSession} close={() => setSession(undefined)} />
        </Suspense>
      )}
    </>
  );
}
