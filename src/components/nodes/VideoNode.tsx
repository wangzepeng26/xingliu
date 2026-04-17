import React, { useCallback, useState, useEffect } from 'react';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { Video, Upload, Copy, Trash2, Scissors, Loader2, Maximize2 } from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { Button } from '../ui';
import { saveMedia, loadMedia } from '../../utils/mediaStore';
import VideoModal from '../VideoModal';
import { handleFirestoreError, OperationType } from '../../utils/errorHandling';
import { debouncedUpdateNodeData } from '../../utils/dbUtils';

export default function VideoNode({ data, id }: any) {
  const { setNodes, getNodes, getEdges } = useReactFlow();
  const [videoUrl, setVideoUrl] = useState<string>('');
  const [isSlicing, setIsSlicing] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const handleSlice = async () => {
    if (!videoUrl || isSlicing) return;
    setIsSlicing(true);
    try {
      const { sliceVideo } = await import('../../utils/videoSlicer');
      const frames = await sliceVideo(videoUrl);
      if (frames.length > 0) {
        const nodePos = getNodes().find(n => n.id === id)?.position || { x: 0, y: 0 };
        window.dispatchEvent(new CustomEvent('create-image-nodes', { 
          detail: { 
            images: frames, 
            sourceNodeId: id,
            position: { x: nodePos.x, y: nodePos.y + 300 } 
          } 
        }));
      } else {
        alert('未能提取到有效画面');
      }
    } catch (err) {
      console.error('Slicing failed:', err);
      alert('切片失败，请重试');
    } finally {
      setIsSlicing(false);
    }
  };

  const handleScreenshot = (base64Image: string) => {
    const nodePos = getNodes().find(n => n.id === id)?.position || { x: 0, y: 0 };
    window.dispatchEvent(new CustomEvent('create-image-nodes', { 
      detail: { 
        images: [base64Image], 
        sourceNodeId: id,
        position: { x: nodePos.x, y: nodePos.y + 300 } 
      } 
    }));
  };

  useEffect(() => {
    if (data.videoUrl) {
      setIsLoading(true);
      
      const checkAndRepoll = async (vid: string) => {
        if (vid.includes('X-Tos-Expires')) {
          try {
            const urlObj = new URL(vid);
            const dateStr = urlObj.searchParams.get('X-Tos-Date');
            const expiresStr = urlObj.searchParams.get('X-Tos-Expires');
            if (dateStr && expiresStr) {
              const year = dateStr.substring(0, 4);
              const month = dateStr.substring(4, 6);
              const day = dateStr.substring(6, 8);
              const hour = dateStr.substring(9, 11);
              const minute = dateStr.substring(11, 13);
              const second = dateStr.substring(13, 15);
              const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
              const expiresSeconds = parseInt(expiresStr, 10);
              const expirationDate = new Date(date.getTime() + (expiresSeconds - 3600) * 1000);
              if (new Date() > expirationDate && data.operationName) {
                console.log('Found expired video URL, re-polling operation...');
                const res = await fetch(`/api/poll-video?operationName=${encodeURIComponent(data.operationName)}`);
                const result = await res.json();
                if (result.done && result.uri) {
                  try {
                    const proxyUrl = `/api/video-proxy?b64url=${btoa(result.uri)}`;
                    const proxyRes = await fetch(proxyUrl);
                    if (proxyRes.ok) {
                      const blob = await proxyRes.blob();
                      const permanentUri = await saveMedia(blob, true);
                      updateNodeData({ videoUrl: permanentUri });
                      return permanentUri;
                    }
                  } catch (e) {}
                  updateNodeData({ videoUrl: result.uri });
                  return result.uri;
                }
              }
            }
          } catch (e) {}
        }
        return vid;
      };

      checkAndRepoll(data.videoUrl).then(validUrl => {
        loadMedia(validUrl).then((url) => {
          setVideoUrl(url);
          setIsLoading(false);
        });
      });
    }
  }, [data.videoUrl, data.operationName]);

  const updateNodeData = useCallback((newData: any) => {
    setNodes((nds) =>
      nds.map((n) => {
        if (n.id === id) {
          const updatedData = { ...n.data, ...newData };
          debouncedUpdateNodeData(id, updatedData);
          return { ...n, data: updatedData };
        }
        return n;
      })
    );
  }, [id, setNodes]);

  useEffect(() => {
    const handleGenerationComplete = (e: CustomEvent) => {
      const edges = getEdges();
      const incomingEdges = edges.filter(edge => edge.target === id);
      
      for (const edge of incomingEdges) {
        if (edge.source === e.detail.nodeId) {
          const sourceNode = getNodes().find(n => n.id === edge.source);
          if (sourceNode && sourceNode.data.resultVideo) {
            loadMedia(sourceNode.data.resultVideo as string).then(setVideoUrl);
            updateNodeData({ videoUrl: sourceNode.data.resultVideo });
          }
        }
      }
    };

    window.addEventListener('node-generation-complete', handleGenerationComplete as EventListener);
    return () => {
      window.removeEventListener('node-generation-complete', handleGenerationComplete as EventListener);
    };
  }, [id, getNodes, getEdges, updateNodeData]);

  const handleVideoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = async () => {
        const base64String = reader.result as string;
        setVideoUrl(base64String);
        try {
          const mediaRef = await saveMedia(base64String);
          updateNodeData({ videoUrl: mediaRef });
        } catch (err) {
          console.error("Failed to save media:", err);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div 
      className="border-4 border-black bg-white shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] w-56 font-sans flex flex-col transition-transform hover:scale-[1.02]"
    >
      <Handle type="target" position={Position.Left} className="w-6 h-6 border-2 border-black bg-gray-200 -ml-3" />
      
      <div className="bg-gray-200 border-b-4 border-black p-2 flex justify-between items-center cursor-grab active:cursor-grabbing">
        <div className="font-black uppercase flex items-center gap-1 text-sm">
          <Video className="w-4 h-4" /> 视频
        </div>
        <div className="flex gap-1">
          <Button variant="ghost" className="p-1 h-auto text-black hover:bg-gray-300" onClick={(e) => { e.stopPropagation(); data.onDuplicate(); }} title="复制">
            <Copy className="w-3 h-3" />
          </Button>
          <Button variant="ghost" className="p-1 h-auto text-black hover:bg-red-500 hover:text-white" onClick={(e) => { e.stopPropagation(); data.onDelete(); }} title="删除">
            <Trash2 className="w-3 h-3" />
          </Button>
        </div>
      </div>

      <div className="p-3 flex flex-col gap-2 nodrag">
        {isLoading ? (
          <div className="border-2 border-black p-8 flex flex-col items-center justify-center bg-gray-50">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gray-900 mb-2"></div>
            <span className="font-bold text-sm">加载中...</span>
          </div>
        ) : !videoUrl ? (
          <label className="border-2 border-dashed border-black p-8 flex flex-col items-center justify-center cursor-pointer hover:bg-gray-50 transition-colors">
            <Upload className="w-8 h-8 mb-2" />
            <span className="font-bold text-sm">上传视频</span>
            <input type="file" accept="video/*" className="hidden" onChange={handleVideoUpload} />
          </label>
        ) : (
          <div className="relative group border-2 border-black">
            <video 
              src={videoUrl ? (videoUrl.startsWith('blob:') ? videoUrl : (videoUrl.startsWith('http') ? `/api/video-proxy?b64url=${btoa(videoUrl)}` : videoUrl)) : undefined} 
              controls 
              className="w-full h-auto block cursor-grab active:cursor-grabbing nodrag" 
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', `video:${data.videoUrl}`);
              }}
            />
            <div className="absolute top-2 right-2 flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              <Button variant="secondary" className="p-1 text-xs" title="展开操作" onClick={() => setIsModalOpen(true)}>
                <Maximize2 className="w-4 h-4" />
              </Button>
              <Button variant="secondary" className="p-1 text-xs" title="智能切片" onClick={handleSlice} disabled={isSlicing}>
                {isSlicing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Scissors className="w-4 h-4" />}
              </Button>
              <label className="cursor-pointer bg-white border-2 border-black p-1 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:bg-gray-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none">
                <Upload className="w-4 h-4" />
                <input type="file" accept="video/*" className="hidden" onChange={handleVideoUpload} />
              </label>
            </div>
          </div>
        )}
      </div>

      <Handle type="source" position={Position.Right} className="w-6 h-6 border-2 border-black bg-gray-200 -mr-3" />
      
      {videoUrl && (
        <VideoModal 
          isOpen={isModalOpen} 
          onClose={() => setIsModalOpen(false)} 
          videoUrl={videoUrl} 
          onScreenshot={handleScreenshot} 
        />
      )}
    </div>
  );
}
