import type { LorebookWithEntries, WorldArtDeleteInput, WorldArtTarget } from '@tavern/shared';
import { ImagePlus, ImageUp, Trash2, Wallpaper } from 'lucide-react';
import { useState } from 'react';
import { lorebooksApi } from '../../api/lorebooks';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { FileButton } from '../FileButton';
import ArtGeneratorModal from '../illustrations/ArtGeneratorModal';
import { ArtLightbox, ArtThumbnail } from '../illustrations/ArtPreview';
import { Button, ConfirmDialog, Dialog, Select } from '../ui';

export const worldImageTypes = '.png,.jpg,.jpeg,.webp,.gif';
export function worldImageForm(file: File, target: WorldArtTarget, entryId?: string) {
  const form = new FormData();
  form.set('file', file);
  form.set('target', target);
  if (entryId) form.set('entry_id', entryId);
  if (target === 'scene') form.set('title', file.name.replace(/\.[^.]+$/, '').slice(0, 120));
  return form;
}

type Picture = { title: string; path: string; params: WorldArtDeleteInput };
export function WorldArtPanel({ book, onUpdated }: { book: LorebookWithEntries; onUpdated: (book: LorebookWithEntries) => void }) {
  const [open, setOpen] = useState(false);
  const [generator, setGenerator] = useState<WorldArtTarget>();
  const [selected, setSelected] = useState<Picture>();
  const [remove, setRemove] = useState<Picture>();
  const [background, setBackground] = useState<Picture>();
  const [chatId, setChatId] = useState('');
  const chats = useCatalog((state) => state.chats);
  const refresh = useCatalog((state) => state.refresh);
  const { busy, run } = useAction();
  const cover = book.cover_path ? { title: book.name + '封面', path: book.cover_path, params: { target: 'cover' as const } } : undefined;
  const gallery = book.assets.map((art) => ({
    title: art.title, path: art.asset_path, params: { target: 'scene' as const, asset_id: art.id },
  }));
  function upload(file: File, target: WorldArtTarget) {
    void run(async () => {
      const result = await lorebooksApi.uploadArt(book.id, worldImageForm(file, target));
      onUpdated(result.lorebook);
      await refresh('lorebooks', 'chats');
    }, '图片已上传');
  }
  const actions = (picture: Picture) => <div className="toolbar">
    <Button onClick={() => {
      setChatId(chats?.[0]?.id ?? '');
      setBackground(picture);
    }}><Wallpaper />设为会话背景</Button>
    <Button disabled={busy} onClick={() => void run(() =>
      lorebooksApi.promoteBackground(book.id, picture.path), '已保存到聊天背景库')}>保存到聊天背景库</Button>
    <Button size="icon" variant="ghost" aria-label={'删除 ' + picture.title} onClick={() => setRemove(picture)}><Trash2 /></Button>
  </div>;

  return <>
    <div className="toolbar"><Button onClick={() => setOpen(true)}><ImagePlus />世界美术</Button></div>
    {cover && <div className="panel stack">
      <ArtThumbnail path={cover.path} title={cover.title} cover onView={() => setSelected(cover)} />
      <div className="toolbar"><Button variant="ghost" onClick={() => setGenerator('cover')}>更换封面</Button>{actions(cover)}</div>
    </div>}
    <Dialog open={open} title="世界美术" className="world-art-dialog" onOpenChange={setOpen}>
      <div className="stack">
        <div className="toolbar">
          <Button onClick={() => setGenerator('cover')}><ImagePlus />AI 生成封面</Button>
          <Button onClick={() => setGenerator('scene')}><ImagePlus />AI 生成场景</Button>
          <FileButton accept={worldImageTypes} disabled={busy} onFile={(file) => upload(file, 'cover')}><ImageUp />上传封面</FileButton>
          <FileButton accept={worldImageTypes} disabled={busy} onFile={(file) => upload(file, 'scene')}><ImageUp />上传场景</FileButton>
        </div>
        {cover && <article className="panel stack">
          <h3>世界封面</h3>
          <ArtThumbnail path={cover.path} title={cover.title} cover onView={() => setSelected(cover)} />
          {actions(cover)}
        </article>}
        <h3>场景画廊 <span className="muted">{gallery.length} / 50</span></h3>
        {gallery.length === 0 && <p className="muted text-sm">还没有场景图。</p>}
        <div className="art-gallery">{gallery.map((picture) => <article key={picture.path} className="panel stack art-card">
          <ArtThumbnail path={picture.path} title={picture.title} cover onView={() => setSelected(picture)} />
          <strong className="break-text">{picture.title}</strong>
          {actions(picture)}
        </article>)}</div>
      </div>
    </Dialog>
    {generator && <ArtGeneratorModal mode="world" id={book.id} target={generator} entries={book.entries}
      close={() => setGenerator(undefined)} onGenerated={onUpdated} />}
    <Dialog open={Boolean(background)} title="设为会话背景" onOpenChange={(next) => { if (!next && !busy) setBackground(undefined); }}>
      <div className="stack">
        {chats?.length ? <Select label="选择会话" value={chatId} onChange={setChatId} options={chats.map(({ id, title }) => ({ value: id, label: title }))} />
          : <p className="muted">请先创建会话。</p>}
        <Button variant="primary" disabled={!chatId || !chats?.length} loading={busy} onClick={() => void run(async () => {
          if (!background) return;
          await useChat.getState().patch(chatId, { visual_config: { background_path: background.path } });
          setBackground(undefined);
        }, '会话背景已更新')}>设为背景</Button>
      </div>
    </Dialog>
    <ArtLightbox image={selected} close={() => setSelected(undefined)} />
    <ConfirmDialog confirm={remove && {
      title: '删除世界图片？', description: `「${remove.title}」及其会话背景引用将被移除。`,
      action: async () => { onUpdated(await lorebooksApi.deleteArt(book.id, remove.params)); await refresh('lorebooks', 'chats'); },
    }} onClose={() => setRemove(undefined)} />
  </>;
}
