import { saveMedia } from './mediaStore';

export async function sliceVideo(videoUrl: string, threshold = 20): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    // Proxy all HTTP URLs to avoid CORS issues when drawing to canvas
    if (videoUrl.startsWith('http')) {
      video.src = `/api/video-proxy?b64url=${btoa(videoUrl)}`;
    } else {
      video.src = videoUrl;
    }
    
    video.muted = true;
    video.playsInline = true;

    video.onloadeddata = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return reject('No canvas context');

      // Scale down for faster processing
      const scale = Math.min(1, 320 / (video.videoWidth || 320));
      canvas.width = Math.floor((video.videoWidth || 320) * scale);
      canvas.height = Math.floor((video.videoHeight || 240) * scale);

      const duration = video.duration;
      if (!duration || !isFinite(duration)) {
        return reject('Invalid video duration');
      }

      const fps = 2; // Check 2 frames per second
      const interval = 1 / fps;
      let currentTime = 0;
      const frames: string[] = [];
      let prevImageData: ImageData | null = null;

      const processFrame = () => {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const currentImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

        let isNewScene = false;

        if (!prevImageData) {
          isNewScene = true;
        } else {
          let diff = 0;
          const data1 = prevImageData.data;
          const data2 = currentImageData.data;
          const len = data1.length;
          let count = 0;
          for (let i = 0; i < len; i += 16) {
            diff += Math.abs(data1[i] - data2[i]);
            diff += Math.abs(data1[i+1] - data2[i+1]);
            diff += Math.abs(data1[i+2] - data2[i+2]);
            count += 3;
          }
          const avgDiff = diff / count;
          if (avgDiff > threshold) {
            isNewScene = true;
          }
        }

        if (isNewScene) {
          // Draw full resolution for the actual saved image
          const fullCanvas = document.createElement('canvas');
          fullCanvas.width = video.videoWidth || 320;
          fullCanvas.height = video.videoHeight || 240;
          const fullCtx = fullCanvas.getContext('2d');
          if (fullCtx) {
            fullCtx.drawImage(video, 0, 0, fullCanvas.width, fullCanvas.height);
            frames.push(fullCanvas.toDataURL('image/jpeg', 0.8));
          }
          prevImageData = currentImageData;
        }

        currentTime += interval;
        if (currentTime <= duration) {
          video.currentTime = currentTime;
        } else {
          resolve(frames);
        }
      };

      video.onseeked = processFrame;
      video.onerror = (e) => reject(e);
      
      // Trigger first frame
      processFrame();
    };
    
    video.onerror = (e) => reject(e);
  });
}
