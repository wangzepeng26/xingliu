import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Button } from './ui';
import { X, Undo, Save, PenTool, Eraser, Trash2 } from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { saveMedia } from '../utils/mediaStore';
import { handleFirestoreError, OperationType } from '../utils/errorHandling';

export default function ImageEditor() {
  const [isOpen, setIsOpen] = useState(false);
  const [imageUrl, setImageUrl] = useState('');
  const [nodeId, setNodeId] = useState('');
  const [mode, setMode] = useState<'draw' | 'erase'>('draw');
  const [color, setColor] = useState('#ff0000');
  const [brushSize, setBrushSize] = useState(5);
  const [history, setHistory] = useState<ImageData[]>([]);
  const [historyStep, setHistoryStep] = useState(-1);
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [scale, setScale] = useState(1);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const isDrawing = useRef(false);

  useEffect(() => {
    const handleOpen = (e: Event) => {
      const customEvent = e as CustomEvent;
      setImageUrl(customEvent.detail.imageUrl);
      setNodeId(customEvent.detail.nodeId);
      setIsOpen(true);
      setHistory([]);
      setHistoryStep(-1);
      setIsLoading(true);
      setScale(1);
    };

    window.addEventListener('open-image-editor', handleOpen);
    return () => window.removeEventListener('open-image-editor', handleOpen);
  }, []);

  const saveState = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const newHistory = history.slice(0, historyStep + 1);
    newHistory.push(imageData);
    setHistory(newHistory);
    setHistoryStep(newHistory.length - 1);
  }, [history, historyStep]);

  useEffect(() => {
    if (isOpen && imageUrl) {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;

      const img = new Image();
      img.onload = () => {
        // Calculate dimensions to fit container while maintaining aspect ratio
        const container = containerRef.current;
        if (!container) return;
        
        const maxWidth = Math.max(100, container.clientWidth - 40);
        const maxHeight = Math.max(100, container.clientHeight - 40);
        
        let initialScale = 1;
        if (img.width > maxWidth || img.height > maxHeight) {
          initialScale = Math.min(maxWidth / img.width, maxHeight / img.height);
        }

        canvas.width = img.width;
        canvas.height = img.height;
        setCanvasSize({ width: img.width, height: img.height });
        setScale(initialScale);
        ctx.drawImage(img, 0, 0, img.width, img.height);
        
        // Initial state
        setHistory([]);
        setHistoryStep(-1);
        setTimeout(saveState, 0);
        setIsLoading(false);
      };
      
      img.onerror = () => {
        console.error('Failed to load image in editor');
        setIsLoading(false);
      };
      
      const loadImage = async () => {
        try {
          const { loadMedia } = await import('../utils/mediaStore');
          let srcToLoad = await loadMedia(imageUrl);
          
          if (srcToLoad.startsWith('http')) {
            srcToLoad = `/api/proxy-image?url=${encodeURIComponent(srcToLoad)}`;
          }
          img.src = srcToLoad;
        } catch (err) {
          console.error('Failed to load media in editor:', err);
          setIsLoading(false);
        }
      };
      
      loadImage();
    }
  }, [isOpen, imageUrl]);

  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    isDrawing.current = true;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const rect = canvas.getBoundingClientRect();
    let clientX, clientY;

    if ('touches' in e) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = (e as React.MouseEvent).clientX;
      clientY = (e as React.MouseEvent).clientY;
    }

    const x = (clientX - rect.left) / scale;
    const y = (clientY - rect.top) / scale;

    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const stopDrawing = () => {
    if (isDrawing.current) {
      isDrawing.current = false;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (ctx) ctx.beginPath();
      saveState();
    }
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawing.current) return;
    
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    e.preventDefault();

    const rect = canvas.getBoundingClientRect();
    let clientX, clientY;

    if ('touches' in e) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = (e as React.MouseEvent).clientX;
      clientY = (e as React.MouseEvent).clientY;
    }

    const x = (clientX - rect.left) / scale;
    const y = (clientY - rect.top) / scale;

    ctx.lineWidth = brushSize;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    
    if (mode === 'erase') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = color;
    }

    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handleUndo = () => {
    if (historyStep > 0) {
      const newStep = historyStep - 1;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx && history[newStep]) {
        ctx.putImageData(history[newStep], 0, 0);
        setHistoryStep(newStep);
      }
    }
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    setIsLoading(true);
    const img = new Image();
    img.onload = () => {
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      saveState();
      setIsLoading(false);
    };
    
    img.onerror = () => {
      console.error('Failed to load image in editor during clear');
      setIsLoading(false);
    };
    
    const loadImage = async () => {
      try {
        const { loadMedia } = await import('../utils/mediaStore');
        let srcToLoad = await loadMedia(imageUrl);
        
        if (srcToLoad.startsWith('http')) {
          srcToLoad = `/api/proxy-image?url=${encodeURIComponent(srcToLoad)}`;
        }
        img.src = srcToLoad;
      } catch (err) {
        console.error('Failed to load media in editor during clear:', err);
        setIsLoading(false);
      }
    };
    
    loadImage();
  };

  const handleSave = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !nodeId) return;

    setIsSaving(true);
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const mediaRef = await saveMedia(dataUrl);
      
      // Update the node in Firestore
      // We need to fetch the current node data first to merge properly, 
      // but since we only update resultImage/imageUrl, we can just merge.
      // Wait, we don't know if it's an AIImageGeneratorNode (resultImage) or ImageNode (imageUrl).
      // We will update both just in case, or we can dispatch an event to the node.
      // Dispatching an event is cleaner.
      window.dispatchEvent(new CustomEvent('image-editor-save', { 
        detail: { nodeId, mediaRef } 
      }));
      
      setIsOpen(false);
    } catch (error) {
      console.error('Failed to save image:', error);
      alert('保存失败');
    } finally {
      setIsSaving(false);
    }
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !isOpen) return;

    const handleNativeWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setScale(s => Math.max(0.1, Math.min(s - e.deltaY * 0.005, 10)));
      }
    };

    container.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleNativeWheel);
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4 font-sans">
      <div className="bg-white border-4 border-black shadow-[12px_12px_0px_0px_rgba(0,0,0,1)] flex flex-col w-full max-w-5xl max-h-[90vh]">
        
        {/* Header */}
        <div className="bg-yellow-400 border-b-4 border-black p-3 flex justify-between items-center shrink-0">
          <h2 className="font-black text-xl uppercase tracking-tighter">图片编辑器</h2>
          <Button variant="ghost" className="p-1 hover:bg-yellow-500" onClick={() => setIsOpen(false)}>
            <X className="w-6 h-6" />
          </Button>
        </div>

        {/* Toolbar */}
        <div className="p-3 border-b-4 border-black bg-gray-100 flex flex-wrap gap-4 items-center shrink-0">
          <div className="flex items-center gap-2 border-2 border-black bg-white p-1">
            <Button 
              variant={mode === 'draw' ? 'primary' : 'ghost'} 
              className="p-2"
              onClick={() => setMode('draw')}
              title="画笔"
            >
              <PenTool className="w-5 h-5" />
            </Button>
            <Button 
              variant={mode === 'erase' ? 'primary' : 'ghost'} 
              className="p-2"
              onClick={() => setMode('erase')}
              title="橡皮擦"
            >
              <Eraser className="w-5 h-5" />
            </Button>
          </div>

          <div className="flex items-center gap-2 border-2 border-black bg-white p-2">
            <span className="text-xs font-bold uppercase">颜色</span>
            <input 
              type="color" 
              value={color} 
              onChange={(e) => setColor(e.target.value)}
              disabled={mode === 'erase'}
              className="w-8 h-8 cursor-pointer border-2 border-black p-0"
            />
          </div>

          <div className="flex items-center gap-2 border-2 border-black bg-white p-2">
            <span className="text-xs font-bold uppercase">粗细</span>
            <input 
              type="range" 
              min="1" 
              max="200" 
              value={brushSize} 
              onChange={(e) => setBrushSize(parseInt(e.target.value))}
              className="w-24 accent-black"
            />
            <span className="text-xs font-bold w-4">{brushSize}</span>
          </div>

          <div className="flex items-center gap-2 border-2 border-black bg-white p-2" title="按住 Ctrl 或 Cmd 键并滚动鼠标滚轮可缩放图片">
            <span className="text-xs font-bold uppercase">缩放</span>
            <Button variant="ghost" className="p-1 h-auto" onClick={() => setScale(s => Math.max(0.1, s - 0.1))} title="缩小">
              <span className="font-bold text-lg leading-none">-</span>
            </Button>
            <span className="text-xs font-bold w-12 text-center">{Math.round(scale * 100)}%</span>
            <Button variant="ghost" className="p-1 h-auto" onClick={() => setScale(s => Math.min(10, s + 0.1))} title="放大">
              <span className="font-bold text-lg leading-none">+</span>
            </Button>
            <Button variant="ghost" className="p-1 h-auto" onClick={() => setScale(1)} title="重置缩放">
              <Undo className="w-3 h-3" />
            </Button>
          </div>

          <div className="flex-1"></div>

          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={handleUndo} disabled={historyStep <= 0} className="flex items-center gap-2">
              <Undo className="w-4 h-4" /> 撤销
            </Button>
            <Button variant="danger" onClick={handleClear} className="flex items-center gap-2">
              <Trash2 className="w-4 h-4" /> 清空涂鸦
            </Button>
            <Button variant="primary" onClick={handleSave} disabled={isSaving} className="flex items-center gap-2">
              <Save className="w-4 h-4" /> {isSaving ? '保存中...' : '保存修改'}
            </Button>
          </div>
        </div>

        {/* Canvas Area */}
        <div 
          ref={containerRef}
          className="flex-1 overflow-auto bg-gray-300 relative min-h-[400px] sm:min-h-[500px]"
        >
          {isLoading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-gray-300/80 z-10">
              <div className="w-12 h-12 border-4 border-black border-t-yellow-400 rounded-full animate-spin mb-4"></div>
              <span className="font-bold text-lg uppercase tracking-widest">加载图片中...</span>
            </div>
          )}
          <div className="min-w-full min-h-full flex items-center justify-center p-4">
            <div 
              style={{ 
                width: canvasSize.width * scale, 
                height: canvasSize.height * scale,
                position: 'relative'
              }} 
              className="border-4 border-black bg-white shadow-[8px_8px_0px_0px_rgba(0,0,0,0.5)] box-content"
            >
              <canvas
                ref={canvasRef}
                onMouseDown={startDrawing}
                onMouseUp={stopDrawing}
                onMouseOut={stopDrawing}
                onMouseMove={draw}
                onTouchStart={startDrawing}
                onTouchEnd={stopDrawing}
                onTouchMove={draw}
                style={{ 
                  transform: `scale(${scale})`, 
                  transformOrigin: 'top left',
                  position: 'absolute',
                  top: 0,
                  left: 0
                }}
                className="cursor-crosshair touch-none"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
