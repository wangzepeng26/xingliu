import React, { useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Play, Pause, ChevronLeft, ChevronRight, Camera } from 'lucide-react';
import { Button } from './ui';

interface VideoModalProps {
  isOpen: boolean;
  onClose: () => void;
  videoUrl: string;
  onScreenshot: (base64Image: string) => void;
}

export default function VideoModal({ isOpen, onClose, videoUrl, onScreenshot }: VideoModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (!isOpen && videoRef.current) {
      videoRef.current.pause();
      setIsPlaying(false);
      stopStepping();
    }
  }, [isOpen]);

  useEffect(() => {
    return () => stopStepping();
  }, []);

  const togglePlay = () => {
    if (videoRef.current) {
      if (isPlaying) {
        videoRef.current.pause();
      } else {
        videoRef.current.play();
      }
      setIsPlaying(!isPlaying);
    }
  };

  const stepFrame = (direction: number) => {
    if (videoRef.current) {
      videoRef.current.pause();
      setIsPlaying(false);
      // Assuming 24fps, 1 frame is ~0.0416s
      videoRef.current.currentTime += direction * 0.0416;
    }
  };

  const startStepping = (direction: number) => {
    stepFrame(direction);
    intervalRef.current = setInterval(() => {
      stepFrame(direction);
    }, 100);
  };

  const stopStepping = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  };

  const handleScreenshot = () => {
    if (videoRef.current) {
      const canvas = document.createElement('canvas');
      canvas.width = videoRef.current.videoWidth;
      canvas.height = videoRef.current.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
        const base64Image = canvas.toDataURL('image/jpeg', 0.9);
        onScreenshot(base64Image);
      }
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] w-full max-w-[90vw] flex flex-col">
        <div className="flex justify-between items-center p-3 border-b-4 border-black bg-gray-200">
          <h2 className="font-black text-lg">视频预览</h2>
          <Button variant="ghost" className="p-1" onClick={onClose}>
            <X className="w-6 h-6" />
          </Button>
        </div>
        
        <div className="p-4 flex-1 flex flex-col items-center justify-center bg-gray-100">
          <video
            ref={videoRef}
            src={videoUrl.startsWith('http') ? `/api/video-proxy?b64url=${btoa(videoUrl)}` : videoUrl}
            className="max-h-[75vh] border-2 border-black"
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            controls={false}
          />
        </div>

        <div className="p-4 border-t-4 border-black flex justify-center items-center gap-4 bg-white">
          <Button 
            variant="secondary" 
            onMouseDown={() => startStepping(-1)}
            onMouseUp={stopStepping}
            onMouseLeave={stopStepping}
            onTouchStart={() => startStepping(-1)}
            onTouchEnd={stopStepping}
            title="上一帧 (支持长按)"
          >
            <ChevronLeft className="w-5 h-5" />
          </Button>
          
          <Button variant="primary" onClick={togglePlay} className="w-16 flex justify-center">
            {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
          </Button>
          
          <Button 
            variant="secondary" 
            onMouseDown={() => startStepping(1)}
            onMouseUp={stopStepping}
            onMouseLeave={stopStepping}
            onTouchStart={() => startStepping(1)}
            onTouchEnd={stopStepping}
            title="下一帧 (支持长按)"
          >
            <ChevronRight className="w-5 h-5" />
          </Button>

          <div className="w-px h-8 bg-black mx-2"></div>

          <Button variant="secondary" onClick={handleScreenshot} title="截图到新节点" className="flex gap-2 items-center">
            <Camera className="w-5 h-5" /> 截图
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
