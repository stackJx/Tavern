import type { Character, CharacterArtTarget } from '@tavern/shared';
import { visualAnchorMaxLength } from '@tavern/shared';
import { ImagePlus, Trash2, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { charactersApi } from '../../api/characters';
import type { CharacterDetail } from '../../api/characters';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import ArtGeneratorModal from '../illustrations/ArtGeneratorModal';
import { ArtLightbox, ArtThumbnail } from '../illustrations/ArtPreview';
import { Field } from '../Field';
import { Badge, Button, Collapsible, ConfirmDialog, Textarea } from '../ui';

export function CharacterArtTab({ card, onUpdated }: { card: Character; onUpdated: (card: CharacterDetail) => void }) {
  const [target, setTarget] = useState<CharacterArtTarget>();
  const [selected, setSelected] = useState<{ path: string; title: string }>();
  const [deleting, setDeleting] = useState<{ name: string; uri: string }>();
  const { busy, run } = useAction();
  const refresh = useCatalog((state) => state.refresh);
  const savedAnchor = typeof card.extensions.tavern_visual_anchor === 'string'
    ? card.extensions.tavern_visual_anchor.slice(0, visualAnchorMaxLength) : '';
  const [anchor, setAnchor] = useState(savedAnchor);
  useEffect(() => setAnchor(savedAnchor), [savedAnchor, card.id]);
  const artwork = card.assets.flatMap((art) => {
    if (!['portrait', 'emotion'].includes(art.type) || !art.uri.startsWith('embedded://')) return [];
    try { return [{ ...art, path: card.id + '/' + decodeURIComponent(art.uri.slice('embedded://'.length)) }]; }
    catch { return []; }
  });
  return <div className="stack">
    <Collapsible label="固定外观锚点（防跨图换脸）">
      <div className="stack">
        <Field label="外观锚点" hint="建议填写英文外观标签，例如发色、瞳色、服饰和标志性特征。">{(id) =>
          <Textarea id={id} rows={3} maxLength={visualAnchorMaxLength} disabled={busy} value={anchor}
            onChange={(event) => setAnchor(event.target.value)} />}</Field>
        <Button size="sm" loading={busy} disabled={anchor.trim() === savedAnchor}
          onClick={() => void run(async () => {
            onUpdated(await charactersApi.saveVisualAnchor(card.id, anchor));
            await refresh('characters');
          }, '外观锚点已保存')}>保存外观锚点</Button>
      </div>
    </Collapsible>
    <div className="toolbar">
      <Button onClick={() => setTarget('portrait')}><ImagePlus />AI 生成立绘</Button>
      <Button onClick={() => setTarget('expression')}><ImagePlus />AI 生成表情差分</Button>
    </div>
    <p className="muted text-sm">表情差分可在聊天和视觉小说剧场中按角色表情切换。</p>
    {!artwork.length && <p className="muted text-sm">还没有立绘或表情差分。</p>}
    <div className="art-gallery">
      {artwork.map(({ name, type, uri, path }) => <article key={uri} className="panel stack art-card">
        <ArtThumbnail path={path} title={name} onView={() => setSelected({ path, title: name })} />
        <div className="toolbar"><strong className="break-text">{name}</strong><Badge>{type === 'emotion' ? '表情差分' : '立绘'}</Badge></div>
        <div className="toolbar">
          <Button disabled={busy || path === card.avatar_path} onClick={() => void run(async () => {
            onUpdated(await charactersApi.avatarFromAsset(card.id, uri));
            await refresh('characters');
          }, '已设为头像')}><UserRound />{path === card.avatar_path ? '当前头像' : '设为头像'}</Button>
          <Button size="icon" variant="ghost" aria-label={'删除素材 ' + name} onClick={() => setDeleting({ name, uri })}><Trash2 /></Button>
        </div>
      </article>)}
    </div>
    {target && <ArtGeneratorModal mode="character" id={card.id} target={target} onGenerated={onUpdated} close={() => setTarget(undefined)} />}
    <ArtLightbox image={selected} close={() => setSelected(undefined)} />
    <ConfirmDialog confirm={deleting && {
      title: '删除角色素材？', description: `「${deleting.name}」及其会话引用将被移除。`,
      action: async () => { onUpdated(await charactersApi.deleteAsset(card.id, deleting.uri)); await refresh('characters', 'chats'); },
    }} onClose={() => setDeleting(undefined)} />
  </div>;
}
