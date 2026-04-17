import React, { useCallback, useState, useEffect } from 'react';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { ImageIcon, Upload, Send, Copy, Trash2 } from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { Button } from '../ui';
import { saveMedia, loadMedia } from '../../utils/mediaStore';
import { handleFirestoreError, OperationType } from '../../utils/errorHandling';
import { debouncedUpdateNodeData } from '../../utils/dbUtils';

import { compressImage } from '../../utils/imageUtils';

export default function ImageNode({ data, id }: any) {
  const { setNodes, getNodes, getEdges } = useReactFlow();
  const [imageUrl, setImageUrl] = useState<string>('');
  const [imageName, setImageName] = useState(data.imageName || '图片');
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (data.imageName && data.imageName !== imageName) {
      setImageName(data.imageName);
    }
  }, [data.imageName]);

  useEffect(() => {
    if (data.imageUrl) {
      setIsLoading(true);
      loadMedia(data.imageUrl).then((url) => {
        setImageUrl(url);
        setIsLoading(false);
      });
    }
  }, [data.imageUrl]);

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
          if (sourceNode && sourceNode.data.resultImage) {
            loadMedia(sourceNode.data.resultImage as string).then(setImageUrl);
            updateNodeData({ imageUrl: sourceNode.data.resultImage });
          }
        }
      }
    };

    window.addEventListener('node-generation-complete', handleGenerationComplete as EventListener);
    return () => {
      window.removeEventListener('node-generation-complete', handleGenerationComplete as EventListener);
    };
  }, [id, getNodes, getEdges, updateNodeData]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = async () => {
        let base64String = reader.result as string;
        try {
          // Compress the image before uploading to avoid size limits
          base64String = await compressImage(base64String, 1024, 0.8);
          setImageUrl(base64String);
          const mediaRef = await saveMedia(base64String);
          updateNodeData({ imageUrl: mediaRef });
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
        <div className="font-black uppercase flex items-center gap-1 text-sm flex-1 mr-2">
          <ImageIcon className="w-4 h-4 shrink-0" />
          <input 
            value={imageName}
            onChange={(e) => setImageName(e.target.value)}
            onBlur={() => updateNodeData({ imageName })}
            className="bg-transparent border-none outline-none w-full font-black uppercase text-sm placeholder:text-black/50 nodrag"
            placeholder="图片"
          />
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
        ) : !imageUrl ? (
          <label className="border-2 border-dashed border-black p-8 flex flex-col items-center justify-center cursor-pointer hover:bg-gray-50 transition-colors">
            <Upload className="w-8 h-8 mb-2" />
            <span className="font-bold text-sm">上传图片</span>
            <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
          </label>
        ) : (
          <div className="relative group border-2 border-black">
            <img 
              src={imageUrl ? (imageUrl.startsWith('http') ? `/api/proxy-image?url=${encodeURIComponent(imageUrl)}` : imageUrl) : undefined} 
              alt="Node content" 
              className="w-full h-auto block cursor-pointer nodrag" 
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', `image:${data.imageUrl}`);
              }}
              onClick={() => window.dispatchEvent(new CustomEvent('open-image-editor', { detail: { imageUrl, nodeId: id } }))}
              referrerPolicy="no-referrer"
            />
            <div className="absolute top-2 right-2 flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              <Button variant="secondary" className="p-1 text-xs" title="拖拽至分镜表">
                <Send className="w-4 h-4" />
              </Button>
              <label className="cursor-pointer bg-white border-2 border-black p-1 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:bg-gray-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none">
                <Upload className="w-4 h-4" />
                <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
              </label>
            </div>
          </div>
        )}
      </div>

      <Handle type="source" position={Position.Right} className="w-6 h-6 border-2 border-black bg-gray-200 -mr-3" />
    </div>
  );
}
