import { useState } from 'react';
import { assetUrl } from '../../api/client';
import { Button, Dialog } from '../ui';

export function PreviewImage({ path, alt, thumbnail = false, className }: {
  path: string; alt: string; thumbnail?: boolean; className?: string;
}) {
  const src = assetUrl(path);
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const [failedSrc, setFailedSrc] = useState<string>();
  const loaded = loadedSrc === src;
  const failed = failedSrc === src;
  return <span className={'image-preview-frame' + (thumbnail ? ' image-preview-thumbnail' : '')}>
    <img key={src} className={className} src={src} alt={alt} loading={thumbnail ? 'lazy' : undefined} decoding="async"
      onLoad={({ currentTarget }) => {
        void currentTarget.decode().then(
          () => { if (currentTarget.isConnected) setLoadedSrc(src); },
          () => {
            if (!currentTarget.isConnected) return;
            if (currentTarget.naturalWidth > 0) setLoadedSrc(src);
            else setFailedSrc(src);
          },
        );
      }} onError={() => setFailedSrc(src)} data-loaded={loaded && !failed} />
    <span className={'image-preview-overlay' + (!loaded && !failed ? ' image-shimmer' : '')}
      data-hidden={loaded && !failed} aria-hidden={loaded && !failed}>
      {failed ? '图片加载失败' : !thumbnail && '正在加载预览…'}
    </span>
  </span>;
}

export function ArtThumbnail({ path, title, cover = false, onView }: {
  path: string; title: string; cover?: boolean; onView: () => void;
}) {
  return <Button className={'art-thumbnail' + (cover ? ' art-cover' : '')} variant="ghost" aria-label={'放大 ' + title} onClick={onView}>
    <PreviewImage path={path} alt={title} thumbnail />
  </Button>;
}

export function ArtLightbox({ image, close }: { image?: { path: string; title: string }; close: () => void }) {
  if (!image) return null;
  return <Dialog open title={image.title} onOpenChange={(open) => { if (!open) close(); }} className="art-lightbox">
    <PreviewImage path={image.path} alt={image.title} />
    <a href={assetUrl(image.path) + '?original=1'} download>下载原图</a>
  </Dialog>;
}
