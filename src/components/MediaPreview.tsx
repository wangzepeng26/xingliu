import React, { useState, useEffect } from 'react';
import { loadMedia } from '../utils/mediaStore';

interface MediaPreviewProps {
  mediaRef: string;
  type: 'image' | 'video';
  className?: string;
  onClick?: () => void;
  key?: React.Key;
}

export default function MediaPreview({ mediaRef, type, className, onClick }: MediaPreviewProps) {
  const [src, setSrc] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (mediaRef) {
      setIsLoading(true);
      loadMedia(mediaRef).then((loadedSrc) => {
        if (loadedSrc && loadedSrc.startsWith('http')) {
          const isVideo = loadedSrc.includes('.mp4') || loadedSrc.includes('%2Fvideo-');
          const proxyUrl = isVideo ? `/api/video-proxy?b64url=${btoa(loadedSrc)}` : `/api/proxy-image?url=${encodeURIComponent(loadedSrc)}`;
          setSrc(proxyUrl);
        } else {
          setSrc(loadedSrc);
        }
        setIsLoading(false);
      });
    }
  }, [mediaRef]);

  if (isLoading) {
    return (
      <div className={`flex items-center justify-center bg-gray-100 ${className || ''}`}>
        <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-gray-900"></div>
      </div>
    );
  }

  if (!src) return null;

  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData('text/plain', `${type}:${mediaRef}`);
  };

  if (type === 'video') {
    return <video src={src || undefined} className={`${className} cursor-grab active:cursor-grabbing nodrag`} autoPlay loop muted playsInline controls draggable onDragStart={handleDragStart} onClick={onClick} />;
  }

  return <img src={src || undefined} alt="Media preview" className={`${className} cursor-pointer nodrag`} draggable onDragStart={handleDragStart} onClick={onClick} referrerPolicy="no-referrer" />;
}
