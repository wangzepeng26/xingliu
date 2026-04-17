import React, { useState, useCallback, useRef, useEffect } from 'react';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { Button, Textarea } from '../ui';
import { Type, Loader2, Send, Copy, Trash2, Info, Image as ImageIcon, X } from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { handleFirestoreError, OperationType } from '../../utils/errorHandling';
import { debouncedUpdateNodeData } from '../../utils/dbUtils';
import { loadMedia, saveMedia } from '../../utils/mediaStore';
import { GoogleGenAI } from "@google/genai";
import { useStore } from '../../store/useStore';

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

export default function AITextGeneratorNode({ data, id }: any) {
  const [prompt, setPrompt] = useState(data.prompt || '');
  const [systemInstruction, setSystemInstruction] = useState(data.systemInstruction || '');
  const [model, setModel] = useState(data.model || 'global');
  const [localImageRef, setLocalImageRef] = useState<string | null>(data.localImage || null);
  const [localImageDisplay, setLocalImageDisplay] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [resultText, setResultText] = useState(data.resultText || '');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [details, setDetails] = useState<any>(data.details || null);
  const [showDetails, setShowDetails] = useState(false);
  const { setNodes, getNodes, getEdges } = useReactFlow();
  const { globalSettings } = useStore();
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (data.prompt !== undefined && data.prompt !== prompt) setPrompt(data.prompt);
    if (data.systemInstruction !== undefined && data.systemInstruction !== systemInstruction) setSystemInstruction(data.systemInstruction);
    if (data.model !== undefined && data.model !== model) setModel(data.model);
  }, [data.prompt, data.systemInstruction, data.model]);

  useEffect(() => {
    if (localImageRef) {
      loadMedia(localImageRef).then(setLocalImageDisplay).catch(console.error);
    } else {
      setLocalImageDisplay(null);
    }
  }, [localImageRef]);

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

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const base64 = event.target?.result as string;
      try {
        const mediaRef = await saveMedia(base64);
        setLocalImageRef(mediaRef);
        updateNodeData({ localImage: mediaRef });
      } catch (err) {
        console.error('Failed to save uploaded image:', err);
      }
    };
    reader.readAsDataURL(file);
  };

  const removeLocalImage = () => {
    setLocalImageRef(null);
    updateNodeData({ localImage: null });
  };

  const handleGenerate = async () => {
    if (isGenerating) return;
    setIsGenerating(true);
    setError(null);
    setProgress(0);
    const startTime = Date.now();

    const interval = setInterval(() => {
      setProgress(p => Math.min(p + Math.random() * 15, 90));
    }, 500);

    try {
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

      if (localImageRef) {
        imagesBase64.push({
          base64: await loadMedia(localImageRef),
          name: 'Uploaded Image'
        });
      }

      // Compress images for both official and proxy to save bandwidth and avoid payload limits
      const compressedImagesBase64 = await Promise.all(imagesBase64.map(async (img) => {
        const base64String = await ensureBase64(img.base64);
        const compressed = await compressImage(base64String);
        return { ...img, base64: compressed };
      }));

      const finalModel = model === 'global' ? globalSettings.textModel : model;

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
        parts.push({ text: prompt });

        const responseStream = await ai.models.generateContentStream({
          model: actualModel,
          contents: { parts },
          config: {
            systemInstruction: systemInstruction || undefined,
          }
        });

        let fullText = '';
        for await (const chunk of responseStream) {
          if (chunk.text) {
            fullText += chunk.text;
            setResultText(fullText);
          }
        }
        
        updateNodeData({ resultText: fullText });
        window.dispatchEvent(new CustomEvent('node-generation-complete', { detail: { nodeId: id } }));
        setIsGenerating(false);
        return;
      }

      const response = await fetch('/api/generate-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          systemInstruction,
          model: finalModel,
          imagesBase64: compressedImagesBase64,
          texts,
        }),
      });

      if (!response.ok) {
        let errorMsg = 'Failed to generate text';
        try {
          const errData = await response.json();
          if (errData.error) errorMsg = errData.error;
        } catch (e) {
          errorMsg = await response.text();
        }
        throw new Error(errorMsg);
      }

      if (!response.body) throw new Error('No response body');
      
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let fullText = '';
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        
        // Keep the last incomplete line in the buffer
        buffer = lines.pop() || '';
        
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const dataStr = line.slice(6);
            if (dataStr === '[DONE]') break;
            
            let data;
            try {
              data = JSON.parse(dataStr);
            } catch (e) {
              console.error('Failed to parse SSE chunk:', e, dataStr);
              continue;
            }
            
            if (data.error) throw new Error(data.error);
            if (data.text) {
              fullText += data.text;
              setResultText(fullText);
            }
          }
        }
      }
      
      if (buffer.startsWith('data: ')) {
        const dataStr = buffer.slice(6);
        if (dataStr !== '[DONE]') {
          let data;
          try {
            data = JSON.parse(dataStr);
          } catch (e) {}
          
          if (data) {
            if (data.error) throw new Error(data.error);
            if (data.text) {
              fullText += data.text;
              setResultText(fullText);
            }
          }
        }
      }
      
      const timeSpent = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
      const newDetails = { 
        prompt, 
        incomingTexts: texts.length > 0 ? texts.join('\n\n') : undefined,
        model: finalModel, 
        timeSpent, 
        error: null 
      };
      setDetails(newDetails);
      updateNodeData({ prompt, systemInstruction, model, resultText: fullText, details: newDetails });
      window.dispatchEvent(new CustomEvent('node-generation-complete', { detail: { nodeId: id } }));
    } catch (err: any) {
      setError(err.message);
      const timeSpent = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
      const finalModel = model === 'global' ? globalSettings.textModel : model;
      const newDetails = { prompt, model: finalModel, timeSpent, error: err.message };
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
        <div className="font-black uppercase flex items-center gap-1 text-sm">
          <Type className="w-4 h-4" /> AI 文本生成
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
          <option value="gemini-3-flash-preview">Gemini 3 Flash (快速)</option>
          <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro (高级)</option>
          <option value="gemini-3.1-flash-lite-preview">Gemini 3.1 Flash Lite (轻量)</option>
          <option value="gemini-3-flash-preview-official">🔹 Gemini 3 Flash (官方)</option>
          <option value="gemini-3.1-pro-preview-official">🔹 Gemini 3.1 Pro (官方)</option>
          <option value="gemini-3.1-flash-lite-preview-official">🔹 Gemini 3.1 Flash Lite (官方)</option>
        </select>

        <Textarea
          placeholder="系统指令 (可选)..."
          value={systemInstruction}
          onChange={(e) => setSystemInstruction(e.target.value)}
          onBlur={() => updateNodeData({ systemInstruction })}
          className="text-[10px] min-h-[40px] bg-gray-50 p-1"
        />
        <Textarea
          placeholder="输入提示词..."
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onBlur={() => updateNodeData({ prompt })}
          className="text-xs min-h-[60px] p-2"
        />

        {localImageDisplay && (
          <div className="relative border-2 border-black p-1 bg-gray-100">
            <img src={localImageDisplay.startsWith('http') ? `/api/proxy-image?url=${encodeURIComponent(localImageDisplay)}` : localImageDisplay} alt="Uploaded" className="w-full h-20 object-cover" referrerPolicy="no-referrer" />
            <button 
              onClick={removeLocalImage}
              className="absolute top-1 right-1 bg-black text-white p-1 rounded-full hover:bg-red-500"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        <div className="flex gap-2">
          <input 
            type="file" 
            accept="image/*" 
            className="hidden" 
            ref={fileInputRef}
            onChange={handleImageUpload}
          />
          <Button 
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
            className="flex-1 flex justify-center items-center gap-1 py-1 text-xs"
            title="上传图片"
          >
            <ImageIcon className="w-4 h-4" /> 图片
          </Button>
          <Button 
            onClick={handleGenerate} 
            disabled={isGenerating || !prompt.trim()}
            className="flex-[2] flex justify-center items-center gap-2 py-1 text-xs"
          >
            {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : '生成文本'}
          </Button>
        </div>

        {error && (
          <div className="text-red-500 text-xs font-bold border-2 border-red-500 p-2 bg-red-50 break-words select-text cursor-text relative group">
            <div className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 transition-opacity">
              <button 
                onClick={() => navigator.clipboard.writeText(error)}
                className="bg-red-200 p-1 rounded hover:bg-red-300 text-red-800"
                title="复制错误信息"
              >
                <Copy className="w-3 h-3" />
              </button>
            </div>
            API Error: {error}
          </div>
        )}

        {resultText && (
          <div className="mt-2 border-2 border-black p-2 bg-gray-50 text-xs whitespace-pre-wrap max-h-40 overflow-y-auto select-text cursor-text">
            {resultText}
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
              <div className="p-2 border-t-2 border-blue-200 flex flex-col gap-1 select-text cursor-text relative group">
                <div className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button 
                    onClick={() => navigator.clipboard.writeText(JSON.stringify(details, null, 2))}
                    className="bg-blue-200 p-1 rounded hover:bg-blue-300 text-blue-800"
                    title="复制详情"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                </div>
                <div><span className="font-semibold">模型:</span> {details.model}</div>
                <div><span className="font-semibold">耗时:</span> {details.timeSpent}</div>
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
