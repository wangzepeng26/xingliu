import React, { useState, useCallback, useEffect, useRef } from 'react';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { Button, Input, Textarea } from '../ui';
import { ImageIcon, Loader2, Send, Copy, Trash2, Info } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { saveMedia, loadMedia } from '../../utils/mediaStore';
import { handleFirestoreError, OperationType } from '../../utils/errorHandling';
import { debouncedUpdateNodeData } from '../../utils/dbUtils';
import { GoogleGenAI } from "@google/genai";

const ensureBase64 = async (urlOrBase64: string): Promise<string> => {
  if (!urlOrBase64) return '';
  if (urlOrBase64.startsWith('data:')) return urlOrBase64;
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

const compressImage = async (base64Str: string, maxWidth = 1024, quality = 0.8): Promise<string> => {
  if (!base64Str.startsWith('data:image/')) return base64Str;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      let width = img.width;
      let height = img.height;

      if (width > maxWidth || height > maxWidth) {
        if (width > height) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        } else {
          width = Math.round((width * maxWidth) / height);
          height = maxWidth;
        }
      } else {
        // If image is already small enough, just return original to save quality
        resolve(base64Str);
        return;
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } else {
        resolve(base64Str);
      }
    };
    img.onerror = () => resolve(base64Str);
    img.src = base64Str;
  });
};

export default function AIImageGeneratorNode({ data, id }: any) {
  const { globalSettings } = useStore();
  const [prompt, setPrompt] = useState(data.prompt || '');
  const [isGenerating, setIsGenerating] = useState(false);
  const [resultImage, setResultImage] = useState<string | null>(null);
  const [resultImages, setResultImages] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isIndependent, setIsIndependent] = useState(data.isIndependent || false);

  useEffect(() => {
    if (data.isIndependent !== undefined && data.isIndependent !== isIndependent) {
      setIsIndependent(data.isIndependent);
    }
  }, [data.isIndependent]);

  useEffect(() => {
    if (data.prompt !== undefined && data.prompt !== prompt) setPrompt(data.prompt);
    if (data.model !== undefined && data.model !== model) setModel(data.model);
    if (data.aspectRatio !== undefined && data.aspectRatio !== aspectRatio) setAspectRatio(data.aspectRatio);
    if (data.imageSize !== undefined && data.imageSize !== imageSize) setImageSize(data.imageSize);
    if (data.numberOfImages !== undefined && data.numberOfImages !== numberOfImages) setNumberOfImages(data.numberOfImages);
  }, [data.prompt, data.model, data.aspectRatio, data.imageSize, data.numberOfImages]);
  const [progress, setProgress] = useState(0);
  const [details, setDetails] = useState<any>(data.details || null);
  const [showDetails, setShowDetails] = useState(false);
  
  const [model, setModel] = useState(data.model || 'global');
  const [aspectRatio, setAspectRatio] = useState(data.aspectRatio || 'global');
  const [imageSize, setImageSize] = useState(data.imageSize || 'global');
  const [numberOfImages, setNumberOfImages] = useState(data.numberOfImages || 1);

  const { setNodes, getEdges, getNodes, setCenter } = useReactFlow();

  const lastLoadedImagesRef = useRef<string>('');

  useEffect(() => {
    if (isGenerating) return;

    const currentImagesStr = JSON.stringify(data.resultImages || []);
    const currentImageStr = data.resultImage || '';
    const currentKey = currentImagesStr + currentImageStr;

    if (lastLoadedImagesRef.current === currentKey) return;
    lastLoadedImagesRef.current = currentKey;

    if (data.resultImages && data.resultImages.length > 0) {
      console.log("Loading resultImages:", data.resultImages);
      Promise.all(data.resultImages.map((ref: string) => loadMedia(ref))).then(imgs => {
        console.log("Loaded images:", imgs.map(img => img ? img.substring(0, 50) + '...' : 'empty'));
        setResultImages(imgs);
      });
    } else if (data.resultImage) {
      console.log("Loading resultImage:", data.resultImage);
      loadMedia(data.resultImage).then(img => {
        console.log("Loaded image:", img ? img.substring(0, 50) + '...' : 'empty');
        setResultImage(img);
        setResultImages([img]);
      });
    }
  }, [data.resultImage, data.resultImages, isGenerating]);

  const [imageName, setImageName] = useState(data.imageName || 'AI 图片生成');

  useEffect(() => {
    if (data.imageName && data.imageName !== imageName) {
      setImageName(data.imageName);
    }
  }, [data.imageName]);

  const updateNodeData = useCallback((newData: any) => {
    setNodes((nds) =>
      nds.map((n) => {
        if (n.id === id) {
          const updatedData = { ...n.data, ...newData };
          // Save to Firebase (debounced)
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
    setProgress(0);
    const startTime = Date.now();

    const interval = setInterval(() => {
      setProgress(p => Math.min(p + Math.random() * 10, 90));
    }, 500);

    try {
      const finalPrompt = isIndependent 
        ? prompt 
        : `${globalSettings.startText} ${prompt} ${globalSettings.endText}`.trim();

      const imagesBase64: { base64: string, name: string }[] = [];
      const texts: string[] = [];
      const edges = getEdges();
      const incomingEdges = edges.filter(e => e.target === id);
      const nodes = getNodes();
      
      for (const edge of incomingEdges) {
        const sourceNode = nodes.find(n => n.id === edge.source);
        if (sourceNode) {
          if (sourceNode.data.resultImage) {
            imagesBase64.push({
              base64: await loadMedia(sourceNode.data.resultImage as string),
              name: (sourceNode.data.imageName as string) || (sourceNode.data.label as string) || 'Generated Image'
            });
          } else if (sourceNode.data.imageUrl) {
            imagesBase64.push({
              base64: await loadMedia(sourceNode.data.imageUrl as string),
              name: (sourceNode.data.imageName as string) || (sourceNode.data.label as string) || 'Image'
            });
          }
          if (sourceNode.data.text) {
            texts.push(sourceNode.data.text as string);
          }
          if (sourceNode.data.resultText) {
            texts.push(sourceNode.data.resultText as string);
          }
        }
      }

      const finalModel = model === 'global' ? globalSettings.imageModel : model;
      const finalAspectRatio = aspectRatio === 'global' ? globalSettings.aspectRatio : aspectRatio;
      const finalImageSize = imageSize === 'global' ? globalSettings.imageSize : imageSize;

      const promises = Array.from({ length: numberOfImages }).map(async () => {
        // Compress images for both official and proxy to save bandwidth and avoid payload limits
        const compressedImagesBase64 = await Promise.all(imagesBase64.map(async (img) => {
          const base64String = await ensureBase64(img.base64);
          const compressed = await compressImage(base64String);
          return { ...img, base64: compressed };
        }));

        if (finalModel.endsWith('-official')) {
          const actualModel = finalModel.replace('-official', '');
          const apiKey = process.env.USER_API_KEY || process.env.API_KEY || process.env.GEMINI_API_KEY;
          const ai = new GoogleGenAI({ apiKey: apiKey as string });
          
          const parts: any[] = [];
          for (const img of compressedImagesBase64) {
            const base64String = img.base64;
            const mimeType = base64String.startsWith('data:image/jpeg') ? 'image/jpeg' : 
                             base64String.startsWith('data:image/png') ? 'image/png' : 
                             base64String.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
            const base64Data = base64String.split(',')[1];
            if (base64Data) {
              parts.push({
                inlineData: {
                  data: base64Data,
                  mimeType
                }
              });
            }
          }
          for (const text of texts) {
            parts.push({ text: `Context: ${text}` });
          }
          parts.push({ text: finalPrompt });

          const config: any = {};
          if ((finalAspectRatio && finalAspectRatio !== 'default') || (finalImageSize && finalImageSize !== 'default')) {
            config.imageConfig = {};
            if (finalAspectRatio && finalAspectRatio !== 'default') {
              config.imageConfig.aspectRatio = finalAspectRatio;
            }
            if (finalImageSize && finalImageSize !== 'default') {
              config.imageConfig.imageSize = finalImageSize;
            }
          }

          const response = await ai.models.generateContent({
            model: actualModel,
            contents: { parts },
            config
          });

          let base64Image = null;
          if (response.candidates?.[0]?.content?.parts) {
            for (const part of response.candidates[0].content.parts) {
              if (part.inlineData) {
                base64Image = `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`;
                break;
              }
            }
          }

          if (!base64Image) {
            throw new Error('No image generated');
          }

          return { image: base64Image };
        }

        const response = await fetch('/api/generate-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: finalPrompt,
            aspectRatio: finalAspectRatio,
            imageSize: finalImageSize,
            model: finalModel,
            imagesBase64: compressedImagesBase64,
            texts,
          }),
        });

        if (!response.ok) {
          let errorMsg = 'Failed to generate image';
          try {
            const errData = await response.json();
            if (errData.error) errorMsg = errData.error;
          } catch (e) {}
          throw new Error(errorMsg);
        }

        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalImage = '';
        let isImageDone = false;

        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              if (line.startsWith('data: ')) {
                const dataStr = line.slice(6);
                if (dataStr === '[DONE]') continue;
                
                try {
                  const data = JSON.parse(dataStr);
                  if (data.error) throw new Error(data.error);
                  if (data.imageChunk) {
                    finalImage += data.imageChunk;
                  }
                  if (data.imageDone) {
                    isImageDone = true;
                  }
                  if (data.image) {
                    finalImage = data.image;
                    isImageDone = true;
                  }
                } catch (e: any) {
                  if (e.message !== 'Unexpected end of JSON input') {
                    console.warn('Failed to parse SSE data:', e.message);
                  }
                }
              }
            }
          }
        }

        if (!isImageDone || !finalImage) {
          throw new Error('No image generated or image transfer incomplete');
        }

        return { image: finalImage };
      });

      const results = await Promise.all(promises);
      const images = results.map(r => r.image);
      
      setResultImage(images[0]);
      setResultImages(images);
      
      const timeSpent = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
      const uploadedImageNames = imagesBase64.map(img => img.name).join(', ');
      const newDetails = { 
        prompt: finalPrompt, 
        incomingTexts: texts.length > 0 ? texts.join('\n\n') : undefined,
        model: finalModel, 
        timeSpent, 
        error: null,
        uploadedImages: uploadedImageNames || undefined
      };
      setDetails(newDetails);

      // Save media locally (fast) and update node data
      try {
        const mediaRefs = await Promise.all(images.map(img => saveMedia(img)));
        updateNodeData({ 
          prompt, 
          isIndependent, 
          details: newDetails,
          resultImage: mediaRefs[0], 
          resultImages: mediaRefs 
        });
      } catch (err) {
        console.error("Failed to save media:", err);
        updateNodeData({ prompt, isIndependent, details: newDetails });
      } finally {
        window.dispatchEvent(new CustomEvent('node-generation-complete', { detail: { nodeId: id } }));
      }

    } catch (err: any) {
      setError(err.message);
      const finalModel = model === 'global' ? globalSettings.imageModel : model;
      const finalPrompt = isIndependent ? prompt : `${globalSettings.startText} ${prompt} ${globalSettings.endText}`.trim();
      const timeSpent = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
      const newDetails = { prompt: finalPrompt, model: finalModel, timeSpent, error: err.message };
      setDetails(newDetails);
      updateNodeData({ details: newDetails });
      window.dispatchEvent(new CustomEvent('node-generation-error', { detail: { nodeId: id, error: err.message } }));
    } finally {
      clearInterval(interval);
      setProgress(100);
      setTimeout(() => setProgress(0), 1000);
      setIsGenerating(false);
    }
  };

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
      <Handle type="target" position={Position.Left} className="w-6 h-6 border-2 border-black bg-yellow-400 -ml-3" />
      
      <div className="bg-yellow-400 border-b-4 border-black p-2 flex justify-between items-center cursor-grab active:cursor-grabbing">
        <div className="font-black uppercase flex items-center gap-1 text-sm flex-1 mr-2">
          <ImageIcon className="w-4 h-4 shrink-0" />
          <input 
            value={imageName}
            onChange={(e) => setImageName(e.target.value)}
            onBlur={() => updateNodeData({ imageName })}
            className="bg-transparent border-none outline-none w-full font-black uppercase text-sm placeholder:text-black/50 nodrag"
            placeholder="AI 图片生成"
          />
        </div>
        <div className="flex items-center gap-1">
          <label className="flex items-center gap-1 text-xs font-bold cursor-pointer">
            <input 
              type="checkbox" 
              checked={isIndependent} 
              onChange={(e) => {
                setIsIndependent(e.target.checked);
                updateNodeData({ isIndependent: e.target.checked });
              }}
              className="accent-black w-4 h-4"
            />
            独立运行
          </label>
          <div className="flex gap-1 border-l-2 border-black pl-1">
            <Button variant="ghost" className="p-1 h-auto text-black hover:bg-yellow-500" onClick={(e) => { e.stopPropagation(); data.onDuplicate(); }} title="复制">
              <Copy className="w-3 h-3" />
            </Button>
            <Button variant="ghost" className="p-1 h-auto text-black hover:bg-red-500 hover:text-white" onClick={(e) => { e.stopPropagation(); data.onDelete(); }} title="删除">
              <Trash2 className="w-3 h-3" />
            </Button>
          </div>
        </div>
      </div>

      <div className="p-3 flex flex-col gap-2 nodrag">
        <div className="flex flex-col gap-1">
          <div className="flex justify-between items-center gap-2">
            <span className="text-[10px] font-bold uppercase w-10">模型</span>
            <select 
              className="flex-1 px-1 py-0.5 text-[10px] border-2 border-black bg-white focus:outline-none focus:ring-2 focus:ring-yellow-400"
              value={model}
              onChange={(e) => {
                setModel(e.target.value);
                updateNodeData({ model: e.target.value });
              }}
            >
              <option value="global">全局默认</option>
              <option value="gemini-3.1-flash-image-preview">Gemini 3.1 Flash Image</option>
              <option value="gemini-3.1-flash-image-preview-official">🔹 Gemini 3.1 Flash Image (官方)</option>
              <option value="gemini-3-pro-image-preview">Gemini 3 Pro Image</option>
              <option value="gemini-3-pro-image-preview-official">🔹 Gemini 3 Pro Image (官方)</option>
            </select>
          </div>
          <div className="flex justify-between items-center gap-2">
            <span className="text-[10px] font-bold uppercase w-10">尺寸</span>
            <select 
              className="flex-1 px-1 py-0.5 text-[10px] border-2 border-black bg-white focus:outline-none focus:ring-2 focus:ring-yellow-400"
              value={imageSize}
              onChange={(e) => {
                setImageSize(e.target.value);
                updateNodeData({ imageSize: e.target.value });
              }}
            >
              <option value="global">全局默认</option>
              <option value="512px">512px</option>
              <option value="1K">1K</option>
              <option value="2K">2K</option>
              <option value="4K">4K</option>
            </select>
          </div>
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
              <option value="default">默认</option>
              <option value="16:9">16:9</option>
              <option value="9:16">9:16</option>
              <option value="1:1">1:1</option>
              <option value="4:3">4:3</option>
            </select>
          </div>
          <div className="flex justify-between items-center gap-2">
            <span className="text-[10px] font-bold uppercase w-10">数量</span>
            <select 
              className="flex-1 px-1 py-0.5 text-[10px] border-2 border-black bg-white focus:outline-none focus:ring-2 focus:ring-yellow-400"
              value={numberOfImages}
              onChange={(e) => {
                setNumberOfImages(Number(e.target.value));
                updateNodeData({ numberOfImages: Number(e.target.value) });
              }}
            >
              <option value={1}>1张</option>
              <option value={2}>2张</option>
              <option value={3}>3张</option>
              <option value={4}>4张</option>
            </select>
          </div>
        </div>

        <Textarea
          placeholder="输入图片提示词..."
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
          {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : '生成图片'}
        </Button>

        {error && (
          <div className="text-red-500 text-xs font-bold border-2 border-red-500 p-2 bg-red-50 break-words">
            API Error: {error}
          </div>
        )}

        {resultImages.length > 0 && (
          <div className="mt-2 flex flex-col gap-2">
            {resultImages.map((img, idx) => (
              <div key={idx} className="border-2 border-black relative group">
                <img 
                  src={img ? (img.startsWith('http') ? `/api/proxy-image?url=${encodeURIComponent(img)}` : img) : undefined} 
                  alt={`Generated ${idx + 1}`} 
                  className="w-full h-auto block cursor-pointer nodrag" 
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', `image:${data.resultImages[idx]}`);
                  }}
                  onClick={() => window.dispatchEvent(new CustomEvent('open-image-editor', { detail: { imageUrl: img, nodeId: id } }))}
                  referrerPolicy="no-referrer"
                />
                <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity flex gap-2">
                  <Button variant="secondary" className="p-1 text-xs" title="拖拽至分镜表">
                    <Send className="w-4 h-4" />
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
                {(details as any).uploadedImages && (
                  <div className="whitespace-pre-wrap break-words"><span className="font-semibold">参考图:</span> {(details as any).uploadedImages}</div>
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
    </div>
  );
}
