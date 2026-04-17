import React, { useCallback } from 'react';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { Textarea, Button } from '../ui';
import { Type, Copy, Trash2 } from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { handleFirestoreError, OperationType } from '../../utils/errorHandling';
import { debouncedUpdateNodeData } from '../../utils/dbUtils';

export default function TextNode({ data, id }: any) {
  const { setNodes, getNodes, getEdges } = useReactFlow();

  const [text, setText] = React.useState(data.text || '');

  React.useEffect(() => {
    setText(data.text || '');
  }, [data.text]);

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

  React.useEffect(() => {
    const handleGenerationComplete = (e: CustomEvent) => {
      const edges = getEdges();
      const incomingEdges = edges.filter(edge => edge.target === id);
      
      for (const edge of incomingEdges) {
        if (edge.source === e.detail.nodeId) {
          const sourceNode = getNodes().find(n => n.id === edge.source);
          if (sourceNode && sourceNode.data.resultText) {
            setText(sourceNode.data.resultText);
            updateNodeData({ text: sourceNode.data.resultText });
          }
        }
      }
    };

    window.addEventListener('node-generation-complete', handleGenerationComplete as EventListener);
    return () => {
      window.removeEventListener('node-generation-complete', handleGenerationComplete as EventListener);
    };
  }, [id, getNodes, getEdges, updateNodeData]);

  return (
    <div 
      className="border-4 border-black bg-white shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] w-56 font-sans flex flex-col transition-transform hover:scale-[1.02]"
    >
      <Handle type="target" position={Position.Left} className="w-6 h-6 border-2 border-black bg-gray-200 -ml-3" />
      
      <div className="bg-gray-200 border-b-4 border-black p-2 flex justify-between items-center cursor-grab active:cursor-grabbing">
        <div className="font-black uppercase flex items-center gap-1 text-sm">
          <Type className="w-4 h-4" /> 文本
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
        <Textarea
          placeholder="输入文本..."
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => updateNodeData({ text })}
          className="text-xs min-h-[80px] border-none shadow-none focus:ring-0 p-0 resize-none"
        />
      </div>

      <Handle type="source" position={Position.Right} className="w-6 h-6 border-2 border-black bg-gray-200 -mr-3" />
    </div>
  );
}
