import { assetUrl } from '../../api/client';
import { Button, Dialog } from '../ui';

export function ArtThumbnail({ path, title, cover = false, onView }: {
  path: string; title: string; cover?: boolean; onView: () => void;
}) {
  return <Button className={'art-thumbnail' + (cover ? ' art-cover' : '')} variant="ghost" aria-label={'放大 ' + title} onClick={onView}>
    <img src={assetUrl(path)} alt={title} loading="lazy" />
  </Button>;
}

export function ArtLightbox({ image, close }: { image?: { path: string; title: string }; close: () => void }) {
  if (!image) return null;
  return <Dialog open title={image.title} onOpenChange={(open) => { if (!open) close(); }} className="art-lightbox">
    <img src={assetUrl(image.path)} alt={image.title} />
    <a href={assetUrl(image.path) + '?original=1'} download>下载原图</a>
  </Dialog>;
}
