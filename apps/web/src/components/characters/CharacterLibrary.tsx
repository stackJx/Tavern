import { Download, Ellipsis, GalleryVerticalEnd, ImagePlus, MessagesSquare, Pencil, Plus, Search, Sparkles, Trash2, X } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { charactersApi } from '../../api/characters';
import { toast } from 'sonner';
import { startChat } from '../../lib/start-chat';
import { downloadFile, useAction } from '../../lib/actions';
import { usePlayer } from '../../stores/account.store';
import { useCatalog } from '../../stores/catalog.store';
import { useUI } from '../../stores/ui.store';
import { Avatar } from '../Avatar';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, DropdownMenu, EmptyState, Input, Skeleton } from '../ui';
import { BatchControls, SelectForBatch, useBatchSelection } from '../ui/BatchManagement';
import { CharacterDeleteDialog } from './CharacterDeleteDialog';
import { CharacterDetailDrawer } from './CharacterDetailDrawer';
import { ImportDropzone } from './ImportDropzone';

const ArtGeneratorModal = lazy(() => import('../illustrations/ArtGeneratorModal'));
const AiCreatorModal = lazy(() => import('../ai-assist/AiCreatorModal'));
const versions = { chara_card_v1: 'V1', chara_card_v2: 'V2', chara_card_v3: 'V3', custom: '自建' };
export default function CharacterLibrary({ id, stage = false }: { id: string; stage?: boolean }) {
  const characters = useCatalog((s) => s.characters);
  const refresh = useCatalog.getState().refresh;
  const navigate = useUI((state) => state.navigate);
  const player = usePlayer();
  const characterTab = useUI(state=>state.characterTab);
  const [ai, setAi] = useState(false);
  const [drawing, setDrawing] = useState<string>();
  const [deleting, setDeleting] = useState<{ targets: { id: string; name: string }[]; batch?: boolean }>();
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState('');
  const upload = useAction();
  const starting = useAction();
  const text = query.trim().toLocaleLowerCase();
  const tags = [...new Set(characters?.flatMap((card) => card.tags) ?? [])].sort((a, b) => a.localeCompare(b));
  const list = characters?.filter((card) => (!text || [card.name, card.description].some((value) => value.toLocaleLowerCase().includes(text)))
    && (!tag || card.tags.includes(tag)));
  const batch = useBatchSelection(list?.map(({ id }) => id) ?? []);
  return <div className="view-scroll">
    <div className={stage ? 'view-container opening-stage' : 'view-container'}>
      <ViewHeading title={player ? '角色大厅' : stage ? '选一个角色开聊' : '角色库'}
        description={stage && !player ? '点选角色，或拖入一张自己的角色卡。' : undefined}
        actions={!player && !stage && <div className="toolbar"><Button onClick={() => setAi(true)}><Sparkles />AI 生成角色</Button>
          <Button variant="primary" onClick={() => navigate('characters', 'new')}><Plus />新建角色</Button>
          {!!list?.length && <Button size="sm" variant="ghost" aria-pressed={batch.enabled} onClick={batch.toggle}>批量管理</Button>}</div>} />
      {!player && <ImportDropzone busy={upload.busy} onImport={(file) => void upload.run(async () => {
        const card = await charactersApi.import(file);
        void refresh('characters', 'lorebooks');
        await startChat(card.id);
        toast.success('角色卡已导入，可随时在角色库编辑');
      })} stage={stage} />}
      {!stage && <div className="character-filters">
        <div className="search-field"><Search size={17} aria-hidden="true" />
          <Input aria-label="搜索角色" placeholder="搜索角色名称或描述" value={query} onChange={(event) => setQuery(event.target.value)} />
          {query && <Button size="icon" variant="ghost" aria-label="清除搜索" onClick={() => setQuery('')}><X /></Button>}
        </div>
        {tags.length > 0 && <div className="toolbar" aria-label="按标签筛选">
          <Button size="sm" className="filter-chip" variant={tag ? 'ghost' : 'secondary'} aria-pressed={!tag} onClick={() => setTag('')}>全部标签</Button>
          {tags.map((entry) => <Button size="sm" key={entry} className="filter-chip" variant={tag === entry ? 'secondary' : 'ghost'} aria-pressed={tag === entry} onClick={() => setTag(tag === entry ? '' : entry)}>{entry}</Button>)}
        </div>}
      </div>}
      {!list ? <Skeleton lines={5} /> : !list.length ? <EmptyState icon={<GalleryVerticalEnd />} title={characters?.length ? '没有匹配的角色' : '角色库是空的'}
        description={characters?.length ? '可清除筛选以查看全部角色。' : player ? '等候角色发布后开始对话。' : '导入角色卡或从空白角色开始。'}
        action={(characters?.length || !player) ? <Button onClick={() => {
          if (characters?.length) { setTag(''); setQuery(''); }
          else navigate('characters', 'new');
        }}>{characters?.length ? '清除筛选' : '新建角色'}</Button> : undefined} /> : <div className="character-grid">
        {list.map((card) => <article className="character-card" key={card.id}>
          <button type="button" className="character-cover" aria-label={`与${card.name}开聊`} disabled={starting.busy}
            onClick={() => void starting.run(() => startChat(card.id))}>
            <Avatar name={card.name} path={card.avatar_path} className="card-avatar" defer />
            <div className="cover-caption">
              <div className="toolbar"><Badge variant="accent">{versions[card.spec]}</Badge></div>
              <h2 title={card.name}>{card.name}</h2>
              {card.tags.length > 0 && <div className="cover-tags">{card.tags.slice(0, 3).map((tag, index) => <Badge key={tag + index}>{tag}</Badge>)}</div>}
            </div>
          </button>
          {!stage && !player && (batch.enabled
            ? <div className="character-card-menu"><SelectForBatch label={card.name} selected={batch.ids.includes(card.id)} onChange={() => batch.select(card.id)} /></div>
            : <div className="character-card-menu"><DropdownMenu trigger={<Button size="icon" aria-label={card.name + '的角色操作'}><Ellipsis /></Button>} items={[
              { label: '开始对话', icon: <MessagesSquare size={16} />, select: () => void starting.run(() => startChat(card.id)) },
              { label: '编辑角色', icon: <Pencil size={16} />, select: () => navigate('characters', card.id) },
              { label: 'AI 生图', icon: <ImagePlus size={16} />, select: () => setDrawing(card.id) },
              { label: '导出角色卡', icon: <Download size={16} />, select: () => downloadFile(charactersApi.exportUrl(card.id, 'json')) },
              { label: '删除角色', icon: <Trash2 size={16} />, danger: true, select: () => setDeleting({ targets: [card] }) },
            ]} /></div>)}
        </article>)}
      </div>}
      {!player && !stage && <BatchControls selection={batch} onDelete={(ids) => setDeleting({
        targets: list?.filter(({ id }) => ids.includes(id)) ?? [], batch: true,
      })} />}
    </div>
    {drawing && <Suspense fallback={null}><ArtGeneratorModal mode="character" id={drawing} close={() => setDrawing(undefined)} /></Suspense>}
    {deleting && <CharacterDeleteDialog targets={deleting.targets} batch={deleting.batch} onClose={() => setDeleting(undefined)} onDeleted={() => batch.clear()} />}
    {!player && ai && <Suspense fallback={null}><AiCreatorModal mode="character" close={() => setAi(false)} /></Suspense>}
    {!player && id && <CharacterDetailDrawer key={id + (characterTab ?? '')} id={id} initialTab={characterTab} onClose={() => navigate('characters')} />}
  </div>;
}
