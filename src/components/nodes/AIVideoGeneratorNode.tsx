import React, { useState, useCallback, useEffect, useRef } from 'react';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { Button, Textarea } from '../ui';
import { Video, Loader2, Copy, Trash2, Info, Scissors, Maximize2 } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { handleFirestoreError, OperationType } from '../../utils/errorHandling';
import { debouncedUpdateNodeData } from '../../utils/dbUtils';
import VideoModal from '../VideoModal';
import { saveMedia } from '../../utils/mediaStore';

import { compressImage } from '../../utils/imageUtils';

const ensureBase64 = async (urlOrBase64: string): Promise<string> => {
  if (!urlOrBase64) return '';
  if (urlOrBase64.startsWith('data:')) return urlOrBase64;
  if (urlOrBase64.startsWith('blob:')) {
    try {
      const res = await fetch(urlOrBase64);
      const blob = await res.blob();
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } catch (e) {
      console.error('Failed to convert blob to base64:', e);
      throw e;
    }
  }
  if (urlOrBase64.startsWith('http')) {
    try {
      const res = await fetch(`/api/proxy-image?url=${encodeURIComponent(urlOrBase64)}`);
      if (!res.ok) throw new Error('Failed to proxy image');
      const blob = await res.blob();
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } catch (e) {
      console.error('Error converting URL to base64:', e);
      throw e;
    }
  }
  return urlOrBase64;
};

export default function AIVideoGeneratorNode({ data, id }: any) {
  const { globalSettings } = useStore();
  const [prompt, setPrompt] = useState(data.prompt || '');
  const [model, setModel] = useState(data.model || 'global');
  const [isGenerating, setIsGenerating] = useState(false);
  const [resultVideo, setResultVideo] = useState(data.resultVideo || null);
  const [resultVideos, setResultVideos] = useState<string[]>(data.resultVideos || []);
  const [loadedVideos, setLoadedVideos] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [operationName, setOperationName] = useState<string | null>(data.operationName || null);
  const [operationNames, setOperationNames] = useState<string[]>(data.operationNames || []);
  const [progress, setProgress] = useState(0);
  const [pollStatus, setPollStatus] = useState<string | null>(null);
  const [details, setDetails] = useState<any>(data.details || null);
  const [isSlicing, setIsSlicing] = useState(false);
  const [activeVideoIndex, setActiveVideoIndex] = useState<number | null>(null);

  const handleSlice = async (vid: string, idx: number) => {
    if (!vid || isSlicing) return;
    setIsSlicing(true);
    try {
      const { sliceVideo } = await import('../../utils/videoSlicer');
      const frames = await sliceVideo(vid);
      if (frames.length > 0) {
        const nodePos = getNodes().find(n => n.id === id)?.position || { x: 0, y: 0 };
        window.dispatchEvent(new CustomEvent('create-image-nodes', { 
          detail: { 
            images: frames, 
            sourceNodeId: id,
            position: { x: nodePos.x, y: nodePos.y + 450 + (idx * 150) } 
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
    if (activeVideoIndex === null) return;
    const nodePos = getNodes().find(n => n.id === id)?.position || { x: 0, y: 0 };
    window.dispatchEvent(new CustomEvent('create-image-nodes', { 
      detail: { 
        images: [base64Image], 
        sourceNodeId: id,
        position: { x: nodePos.x, y: nodePos.y + 450 + (activeVideoIndex * 150) } 
      } 
    }));
  };

  const [showDetails, setShowDetails] = useState(false);
  const [startTime, setStartTime] = useState<number | null>(data.startTime || null);
  const [numberOfVideos, setNumberOfVideos] = useState(data.numberOfVideos || 1);
  const [duration, setDuration] = useState(data.duration !== undefined ? data.duration : -1);
  const [aspectRatio, setAspectRatio] = useState(data.aspectRatio || 'global');
  const [resolution, setResolution] = useState(data.resolution || '720p');
  const { setNodes, getEdges, getNodes, setCenter } = useReactFlow();

  useEffect(() => {
    if (data.prompt !== undefined && data.prompt !== prompt) setPrompt(data.prompt);
    if (data.model !== undefined && data.model !== model) setModel(data.model);
    if (data.numberOfVideos !== undefined && data.numberOfVideos !== numberOfVideos) setNumberOfVideos(data.numberOfVideos);
    if (data.duration !== undefined && data.duration !== duration) setDuration(data.duration);
    if (data.aspectRatio !== undefined && data.aspectRatio !== aspectRatio) setAspectRatio(data.aspectRatio);
    if (data.resolution !== undefined && data.resolution !== resolution) setResolution(data.resolution);
  }, [data.prompt, data.model, data.numberOfVideos, data.duration, data.aspectRatio, data.resolution]);

  const lastLoadedVideosRef = useRef<string>('');

  useEffect(() => {
    if (isGenerating) return;

    const currentVideosStr = JSON.stringify(data.resultVideos || []);
    const currentVideoStr = data.resultVideo || '';
    const currentKey = currentVideosStr + currentVideoStr;

    if (lastLoadedVideosRef.current === currentKey) return;
    lastLoadedVideosRef.current = currentKey;

    const loadVideos = async () => {
      const { loadMedia, saveMedia } = await import('../../utils/mediaStore');
      
      const checkAndRepoll = async (videos: string[]) => {
        let hasExpired = false;
        for (const vid of videos) {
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
                const expirationDate = new Date(date.getTime() + (expiresSeconds - 3600) * 1000); // 1 hour buffer
                if (new Date() > expirationDate) {
                  hasExpired = true;
                  break;
                }
              }
            } catch (e) {}
          }
        }

        if (hasExpired && data.operationNames && data.operationNames.length > 0) {
          console.log('Found expired video URLs, re-polling operations...');
          try {
            const promises = data.operationNames.map((op: string) => 
              fetch(`/api/poll-video?operationName=${encodeURIComponent(op)}`).then(res => res.json())
            );
            const results = await Promise.all(promises);
            if (results.every(r => r.done)) {
              const uris = results.map(r => r.uri);
              const permanentUris = await Promise.all(uris.map(async (uri) => {
                if (!uri) return '';
                try {
                  const proxyUrl = `/api/video-proxy?b64url=${btoa(uri)}`;
                  const res = await fetch(proxyUrl);
                  if (!res.ok) throw new Error(`Failed to fetch video: ${res.statusText}`);
                  const blob = await res.blob();
                  return await saveMedia(blob, true);
                } catch (e) {
                  return uri;
                }
              }));
              updateNodeData({ resultVideos: permanentUris, resultVideo: permanentUris[0] });
              return permanentUris;
            }
          } catch (e) {
            console.error('Failed to re-poll expired videos:', e);
          }
        }
        return videos;
      };

      if (data.resultVideos && data.resultVideos.length > 0) {
        const validVideos = await checkAndRepoll(data.resultVideos);
        const loaded = await Promise.all(validVideos.map((vid: string) => loadMedia(vid)));
        setResultVideos(validVideos);
        setLoadedVideos(loaded);
      } else if (data.resultVideo) {
        const validVideos = await checkAndRepoll([data.resultVideo]);
        const loaded = await loadMedia(validVideos[0]);
        setResultVideo(validVideos[0]);
        setResultVideos([validVideos[0]]);
        setLoadedVideos([loaded]);
      } else {
        setResultVideos([]);
        setResultVideo(null);
        setLoadedVideos([]);
      }
    };
    loadVideos();
  }, [data.resultVideo, data.resultVideos, isGenerating]);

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

  const handleGenerate = async () => {
    if (isGenerating) return;
    setIsGenerating(true);
    setError(null);
    setResultVideo(null);
    setResultVideos([]);
    setProgress(0);
    const start = Date.now();
    setStartTime(start);
    let combinedText = prompt;
    
    try {
      let imagesBase64: string[] = [];
      let incomingImages: string[] = [];
      const edges = getEdges();
      const incomingEdges = edges.filter(e => e.target === id);
      const nodes = getNodes();
      
      for (const edge of incomingEdges) {
        const sourceNode = nodes.find(n => n.id === edge.source);
        if (sourceNode) {
          if (Array.isArray(sourceNode.data.resultImages) && sourceNode.data.resultImages.length > 0) {
            const { loadMedia } = await import('../../utils/mediaStore');
            for (const img of sourceNode.data.resultImages) {
              const base64 = await loadMedia(img as string);
              if (base64) {
                imagesBase64.push(base64);
                incomingImages.push(img as string);
              }
            }
          } else if (sourceNode.data.resultImage) {
            const { loadMedia } = await import('../../utils/mediaStore');
            const base64 = await loadMedia(sourceNode.data.resultImage as string);
            if (base64) {
              imagesBase64.push(base64);
              incomingImages.push(sourceNode.data.resultImage as string);
            }
          } else if (sourceNode.data.imageUrl) {
            const { loadMedia } = await import('../../utils/mediaStore');
            const base64 = await loadMedia(sourceNode.data.imageUrl as string);
            if (base64) {
              imagesBase64.push(base64);
              incomingImages.push(sourceNode.data.imageUrl as string);
            }
          }
          if (sourceNode.data.text) {
            combinedText += `\n${sourceNode.data.text}`;
          }
          if (sourceNode.data.resultText) {
            combinedText += `\n${sourceNode.data.resultText}`;
          }
        }
      }

      for (let i = 0; i < imagesBase64.length; i++) {
        imagesBase64[i] = await ensureBase64(imagesBase64[i]);
        imagesBase64[i] = await compressImage(imagesBase64[i]);
      }

      const finalModel = model === 'global' ? globalSettings.videoModel : model;
      const finalAspectRatio = aspectRatio === 'global' ? globalSettings.aspectRatio : aspectRatio;

      const promises = Array.from({ length: numberOfVideos }).map(() => 
        fetch('/api/generate-video', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: combinedText.trim(),
            aspectRatio: finalAspectRatio,
            model: finalModel,
            imagesBase64,
            duration,
            resolution,
          }),
        }).then(async res => {
          if (!res.ok) {
            let errorMsg = 'Failed to start video generation';
            try {
              const errData = await res.json();
              if (errData.error) errorMsg = errData.error;
            } catch (e) {}
            throw new Error(errorMsg);
          }
          return res.json();
        })
      );

      const results = await Promise.all(promises);
      const ops = results.map(r => r.operationName);
      setOperationNames(ops);
      const incomingTexts = combinedText !== prompt ? combinedText.replace(prompt, '').trim() : undefined;
      updateNodeData({ prompt, model, operationNames: ops, startTime: start, incomingTexts, incomingImages, resultVideos: [] });
    } catch (err: any) {
      setError(err.message);
      setIsGenerating(false);
      const timeSpent = ((Date.now() - start) / 1000).toFixed(1) + 's';
      const finalModel = model === 'global' ? globalSettings.videoModel : model;
      const newDetails = { 
        prompt, 
        incomingTexts: combinedText !== prompt ? combinedText.replace(prompt, '').trim() : undefined,
        incomingImages: data.incomingImages || [],
        model: finalModel, 
        timeSpent, 
        error: err.message 
      };
      setDetails(newDetails);
      updateNodeData({ details: newDetails });
      window.dispatchEvent(new CustomEvent('node-generation-error', { detail: { nodeId: id, error: err.message } }));
    }
  };

  const promptRef = useRef(prompt);
  const modelRef = useRef(model);
  const startTimeRef = useRef(startTime);

  useEffect(() => {
    promptRef.current = prompt;
    modelRef.current = model;
    startTimeRef.current = startTime;
  }, [prompt, model, startTime]);

  useEffect(() => {
    if (!operationNames || operationNames.length === 0 || resultVideos.length === operationNames.length) return;

    let intervalId: NodeJS.Timeout;
    let progressInterval: NodeJS.Timeout;

    let isPolling = false;

    const poll = async () => {
      if (isPolling) return;
      isPolling = true;
      try {
        const promises = operationNames.map(op => 
          fetch(`/api/poll-video?operationName=${encodeURIComponent(op)}`).then(async res => {
            const data = await res.json();
            if (!res.ok) {
              throw new Error(data.error || 'Failed to poll video status');
            }
            if (data.error) {
              throw new Error(data.error);
            }
            return data;
          })
        );
        const results = await Promise.all(promises);
        
        const completedCount = results.filter(r => r.done).length;
        const totalCount = results.length;
        
        if (totalCount > 1) {
          setPollStatus(`已完成 ${completedCount}/${totalCount}`);
        } else {
          const currentStatus = results.map(r => r.status).find(s => s) || null;
          if (currentStatus) {
            setPollStatus(currentStatus);
          }
        }

        if (results.every(r => r.done)) {
          const uris = results.map(r => r.uri);
          
          // Download and save videos permanently
          const permanentUris = await Promise.all(uris.map(async (uri) => {
            if (!uri) return '';
            try {
              // Use proxy to avoid CORS issues when downloading from TOS
              const proxyUrl = `/api/video-proxy?b64url=${btoa(uri)}`;
              const res = await fetch(proxyUrl);
              if (!res.ok) {
                throw new Error(`Failed to fetch video: ${res.statusText}`);
              }
              const blob = await res.blob();
              return await saveMedia(blob, true);
            } catch (e) {
              console.error('Failed to save video permanently:', e);
              return uri; // Fallback to original URI
            }
          }));

          setResultVideos(permanentUris);
          setIsGenerating(false);
          setPollStatus(null);
          setOperationNames([]);
          
          const timeSpent = startTimeRef.current ? ((Date.now() - startTimeRef.current) / 1000).toFixed(1) + 's' : 'unknown';
          const newDetails = { 
            prompt: promptRef.current, 
            incomingTexts: data.incomingTexts,
            incomingImages: data.incomingImages,
            model: globalSettings.videoModel, 
            timeSpent, 
            error: null 
          };
          setDetails(newDetails);
          
          updateNodeData({ resultVideos: permanentUris, operationNames: [], details: newDetails });
          clearInterval(intervalId);
          clearInterval(progressInterval);
          setProgress(100);
          setTimeout(() => setProgress(0), 1000);
          window.dispatchEvent(new CustomEvent('node-generation-complete', { detail: { nodeId: id } }));
        }
      } catch (err: any) {
        console.error(err);
        setError(err.message);
        setIsGenerating(false);
        setPollStatus(null);
        clearInterval(intervalId);
        clearInterval(progressInterval);
        
        const timeSpent = startTimeRef.current ? ((Date.now() - startTimeRef.current) / 1000).toFixed(1) + 's' : 'unknown';
        const newDetails = { 
          prompt: promptRef.current, 
          incomingTexts: data.incomingTexts,
          incomingImages: data.incomingImages,
          model: globalSettings.videoModel, 
          timeSpent, 
          error: err.message 
        };
        setDetails(newDetails);
        updateNodeData({ details: newDetails });
        window.dispatchEvent(new CustomEvent('node-generation-error', { detail: { nodeId: id, error: err.message } }));
      } finally {
        isPolling = false;
      }
    };

    setIsGenerating(true);
    intervalId = setInterval(poll, 10000); // Poll every 10 seconds
    
    // Simulate progress for video generation (which can take minutes)
    progressInterval = setInterval(() => {
      setProgress(p => Math.min(p + Math.random() * 2, 95));
    }, 2000);
    
    poll(); // Initial poll

    return () => {
      clearInterval(intervalId);
      clearInterval(progressInterval);
    };
  }, [operationNames, resultVideos, updateNodeData, id, data.incomingTexts, globalSettings.videoModel]);

  const handleGenerateRef = useRef(handleGenerate);
  useEffect(() => {
    handleGenerateRef.current = handleGenerate;
  });

  useEffect(() => {
    const handleRunEvent = (e: CustomEvent) => {
      if (e.detail.nodeId === id) {
        handleGenerateRef.current();
      }
    };
    window.addEventListener('run-node', handleRunEvent as EventListener);
    return () => window.removeEventListener('run-node', handleRunEvent as EventListener);
  }, [id]);

  return (
    <div 
      className="border-4 border-black bg-white shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] w-64 font-sans flex flex-col relative overflow-hidden transition-transform hover:scale-[1.02]"
    >
      {progress > 0 && (
        <div className="absolute top-0 left-0 h-1 bg-blue-500 transition-all duration-300 z-10" style={{ width: `${progress}%` }} />
      )}
      {pollStatus && (
        <div className="absolute top-1 right-1 text-[8px] font-mono bg-black text-white px-1 z-10 opacity-70">
          {pollStatus}
        </div>
      )}
      <Handle type="target" position={Position.Left} className="w-6 h-6 border-2 border-black bg-yellow-400 -ml-3" />
      
      <div className="bg-yellow-400 border-b-4 border-black p-2 flex justify-between items-center cursor-grab active:cursor-grabbing">
        <div className="font-black uppercase flex items-center gap-1 text-sm">
          <Video className="w-4 h-4" /> AI 视频生成
        </div>
        <div className="flex gap-1">
          <Button variant="ghost" className="p-1 h-auto text-black hover:bg-yellow-500" onClick={(e) => { e.stopPropagation(); data.onDuplicate(); }} title="复制">
            <Copy className="w-3 h-3" />
          </Button>
          <Button variant="ghost" className="p-1 h-auto text-black hover:bg-red-500 hover:text-white" onClick={(e) => { e.stopPropagation(); data.onDelete(); }} title="删除">
            <Trash2 className="w-3 h-3" />
          </Button>
        </div>
      </div>

      <div className="p-3 flex flex-col gap-2 nodrag">
        <select
          value={model}
          onChange={(e) => {
            setModel(e.target.value);
            updateNodeData({ model: e.target.value });
          }}
          className="w-full border-2 border-black p-1 text-xs font-bold bg-white"
        >
          <option value="global">跟随全局设置</option>
          <option value="veo-3.1-fast-generate-preview">Veo 3.1 Fast Generate</option>
          <option value="veo-3.1-generate-preview">Veo 3.1 Generate (官方)</option>
          <option value="doubao-seedance-2-0-fast-260128">Seedance 2.0 Fast</option>
          <option value="doubao-seedance-2-0-260128">Seedance 2.0</option>
        </select>
        <div className="flex flex-col gap-1">
          <div className="flex justify-between items-center gap-2">
            <span className="text-[10px] font-bold uppercase w-10">比例</span>
            <select 
              className="flex-1 px-1 py-0.5 text-[10px] border-2 border-black bg-white focus:outline-none focus:ring-2 focus:ring-yellow-400"
              value={aspectRatio}
              onChange={(e) => {
                setAspectRatio(e.target.value);
                updateNodeData({ aspectRatio: e.target.value });
              }}
            >
              <option value="global">全局默认</option>
              <option value="16:9">16:9</option>
              <option value="9:16">9:16</option>
              <option value="1:1">1:1</option>
              <option value="4:3">4:3</option>
            </select>
          </div>
          <div className="flex justify-between items-center gap-2">
            <span className="text-[10px] font-bold uppercase w-10">清晰度</span>
            <select 
              className="flex-1 px-1 py-0.5 text-[10px] border-2 border-black bg-white focus:outline-none focus:ring-2 focus:ring-yellow-400"
              value={resolution}
              onChange={(e) => {
                setResolution(e.target.value);
                updateNodeData({ resolution: e.target.value });
              }}
            >
              <option value="720p">720p</option>
              <option value="480p">480p</option>
            </select>
          </div>
          <div className="flex justify-between items-center gap-2">
            <span className="text-[10px] font-bold uppercase w-10">时长</span>
            <select 
              className="flex-1 px-1 py-0.5 text-[10px] border-2 border-black bg-white focus:outline-none focus:ring-2 focus:ring-yellow-400"
              value={duration}
              onChange={(e) => {
                setDuration(Number(e.target.value));
                updateNodeData({ duration: Number(e.target.value) });
              }}
            >
              <option value={-1}>智能时长</option>
              {Array.from({ length: 16 }, (_, i) => i).map(num => (
                <option key={num} value={num}>{num}秒</option>
              ))}
            </select>
          </div>
          <div className="flex justify-between items-center gap-2">
            <span className="text-[10px] font-bold uppercase w-10">数量</span>
            <select 
              className="flex-1 px-1 py-0.5 text-[10px] border-2 border-black bg-white focus:outline-none focus:ring-2 focus:ring-yellow-400"
              value={numberOfVideos}
              onChange={(e) => {
                setNumberOfVideos(Number(e.target.value));
                updateNodeData({ numberOfVideos: Number(e.target.value) });
              }}
            >
              <option value={1}>1个</option>
              <option value={2}>2个</option>
              <option value={3}>3个</option>
              <option value={4}>4个</option>
            </select>
          </div>
        </div>
        <Textarea
          placeholder="输入视频提示词..."
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onBlur={() => updateNodeData({ prompt })}
          className="text-xs min-h-[60px] p-2"
        />
        
        <Button 
          onClick={handleGenerate} 
          disabled={isGenerating || !prompt.trim()}
          className="w-full flex justify-center items-center gap-2 py-1 text-xs"
        >
          {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : '生成视频'}
        </Button>

        {isGenerating && (
          <div className="text-xs font-bold text-center text-gray-500 animate-pulse">
            正在生成视频... 这可能需要几分钟时间。
          </div>
        )}

        {error && (
          <div className="text-red-500 text-xs font-bold border-2 border-red-500 p-2 bg-red-50 break-words">
            API Error: {error}
          </div>
        )}

        {loadedVideos.length > 0 && (
          <div className="mt-2 flex flex-col gap-2">
            {loadedVideos.map((vid, idx) => (
              <div key={idx} className="border-2 border-black relative group">
                <video 
                  src={vid ? (vid.startsWith('blob:') ? vid : (vid.startsWith('http') ? `/api/video-proxy?b64url=${btoa(vid)}` : vid)) : undefined} 
                  controls 
                  className="w-full h-auto block cursor-grab active:cursor-grabbing nodrag" 
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', `video:${resultVideos[idx]}`);
                  }}
                />
                <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity flex gap-2">
                  <Button variant="secondary" className="p-1 text-xs" title="展开操作" onClick={() => setActiveVideoIndex(idx)}>
                    <Maximize2 className="w-4 h-4" />
                  </Button>
                  <Button variant="secondary" className="p-1 text-xs" title="智能切片" onClick={() => handleSlice(vid, idx)} disabled={isSlicing}>
                    {isSlicing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Scissors className="w-4 h-4" />}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {details && (
          <div className="mt-2 border-2 border-blue-200 bg-blue-50 text-xs text-blue-800 flex flex-col">
            <button 
              className="flex items-center justify-between p-2 font-bold hover:bg-blue-100 w-full text-left"
              onClick={() => setShowDetails(!showDetails)}
            >
              <div className="flex items-center gap-1"><Info className="w-3 h-3" /> 生成详情</div>
              <span className="text-[10px]">{showDetails ? '收起' : '展开'}</span>
            </button>
            {showDetails && (
              <div className="p-2 border-t-2 border-blue-200 flex flex-col gap-1">
                <div><span className="font-semibold">模型:</span> {details.model}</div>
                <div><span className="font-semibold">耗时:</span> {details.timeSpent}</div>
                {(details as any).incomingImages && (details as any).incomingImages.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <span className="font-semibold">传入图片 ({((details as any).incomingImages as string[]).length}张):</span>
                    <div className="flex flex-wrap gap-1">
                      {((details as any).incomingImages as string[]).map((img, idx) => (
                        <img 
                          key={idx} 
                          src={img.startsWith('http') ? `/api/proxy-image?url=${encodeURIComponent(img)}` : img} 
                          alt={`传入图片 ${idx + 1}`} 
                          className="w-12 h-12 object-cover border border-gray-300"
                          referrerPolicy="no-referrer"
                        />
                      ))}
                    </div>
                  </div>
                )}
                {(details as any).incomingTexts && (
                  <div className="whitespace-pre-wrap break-words"><span className="font-semibold">传入文本:</span> {(details as any).incomingTexts}</div>
                )}
                <div className="whitespace-pre-wrap break-words"><span className="font-semibold">提示词:</span> {details.prompt}</div>
              </div>
            )}
          </div>
        )}
      </div>

      <Handle type="source" position={Position.Right} className="w-6 h-6 border-2 border-black bg-yellow-400 -mr-3" />
      
      {activeVideoIndex !== null && loadedVideos[activeVideoIndex] && (
        <VideoModal 
          isOpen={activeVideoIndex !== null} 
          onClose={() => setActiveVideoIndex(null)} 
          videoUrl={loadedVideos[activeVideoIndex]} 
          onScreenshot={handleScreenshot} 
        />
      )}
    </div>
  );
}
