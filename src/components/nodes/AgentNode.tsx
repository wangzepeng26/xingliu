import React, { useState, useCallback, useEffect } from 'react';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { Button, Textarea } from '../ui';
import { Bot, Loader2, Copy, Trash2 } from 'lucide-react';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../../firebase';
import { handleFirestoreError, OperationType } from '../../utils/errorHandling';
import { debouncedUpdateNodeData } from '../../utils/dbUtils';
import { v4 as uuidv4 } from 'uuid';
import { useParams } from 'react-router-dom';
import { useStore } from '../../store/useStore';

export default function AgentNode({ data, id }: any) {
  const [prompt, setPrompt] = useState(data.prompt || '');
  const [model, setModel] = useState(data.model || 'gemini-3.1-pro-preview');
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { setNodes, getNodes, getEdges } = useReactFlow();
  const { globalSettings } = useStore();
  const { id: projectId } = useParams<{ id: string }>();

  useEffect(() => {
    if (data.prompt !== undefined && data.prompt !== prompt) setPrompt(data.prompt);
    if (data.model !== undefined && data.model !== model) setModel(data.model);
  }, [data.prompt, data.model]);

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
    if (!projectId) return;
    setIsGenerating(true);
    setError(null);

    try {
      const currentNodes = getNodes();
      const currentEdges = getEdges();
      
      const res = await fetch('/api/agent-generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          prompt,
          model,
          globalSettings,
          currentCanvas: {
            nodes: currentNodes.map(n => ({ id: n.id, type: n.type, data: n.data })),
            edges: currentEdges.map(e => ({ source: e.source, target: e.target }))
          }
        }),
      });

      if (!res.ok) {
        let errorMsg = 'Failed to generate workflow';
        try {
          const errData = await res.json();
          if (errData.error) errorMsg = errData.error;
        } catch (e) {}
        throw new Error(errorMsg);
      }

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let result = null;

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
                if (!data.ping) {
                  result = data;
                }
              } catch (e: any) {
                if (e.message !== 'Unexpected end of JSON input') {
                  throw e;
                }
              }
            }
          }
        }
      }

      if (!result) {
        throw new Error('No response received from agent');
      }
      
      if (!result.nodes || !Array.isArray(result.nodes)) {
        throw new Error('Invalid JSON format returned from AI');
      }

      // Map old IDs to new UUIDs
      const idMap = new Map<string, string>();
      
      // Get current node position to place the new nodes nearby
      const currentNode = getNodes().find(n => n.id === id);
      const startX = (currentNode?.position.x || 0) + 350;
      const startY = (currentNode?.position.y || 0);

      // Calculate bounding box for the generated nodes
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const node of result.nodes) {
        const nx = node.position?.x || 0;
        const ny = node.position?.y || 0;
        if (nx < minX) minX = nx;
        if (ny < minY) minY = ny;
        if (nx > maxX) maxX = nx;
        if (ny > maxY) maxY = ny;
      }
      if (minX === Infinity) { minX = 0; minY = 0; maxX = 200; maxY = 200; }
      
      const groupWidth = Math.max(400, maxX - minX + 400);
      const groupHeight = Math.max(400, maxY - minY + 600);
      const groupId = uuidv4();

      // Create the PresetGroupNode
      const groupNodeData = {
        label: 'AI 生成工作流',
        expandedWidth: groupWidth,
        expandedHeight: groupHeight,
        style: { width: groupWidth, height: groupHeight },
        runMode: result.runMode || 'sequential'
      };

      await setDoc(doc(db, 'nodes', groupId), {
        id: groupId,
        projectId: projectId,
        type: 'presetGroup',
        positionX: startX,
        positionY: startY,
        width: groupWidth,
        height: groupHeight,
        data: JSON.stringify(groupNodeData),
        createdAt: serverTimestamp()
      }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${groupId}`));

      // Create new nodes
      for (const node of result.nodes) {
        const newNodeId = uuidv4();
        idMap.set(node.id, newNodeId);
        
        const relX = (node.position?.x || 0) - minX + 50;
        const relY = (node.position?.y || 0) - minY + 80;

        const nodeData = { 
          ...(node.data || {}), 
          parentId: groupId 
        };
        
        await setDoc(doc(db, 'nodes', newNodeId), {
          id: newNodeId,
          projectId: projectId,
          type: node.type,
          positionX: relX,
          positionY: relY,
          data: JSON.stringify(nodeData),
          createdAt: serverTimestamp()
        }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${newNodeId}`));
      }

      // Create new edges
      if (result.edges && Array.isArray(result.edges)) {
        for (const edge of result.edges) {
          const sourceId = idMap.get(edge.source);
          const targetId = idMap.get(edge.target);
          
          if (sourceId && targetId) {
            const newEdgeId = `e-${sourceId}-${targetId}`;
            const edgeData: any = {
              id: newEdgeId,
              projectId: projectId,
              source: sourceId,
              target: targetId
            };
            if (edge.sourceHandle) edgeData.sourceHandle = edge.sourceHandle;
            if (edge.targetHandle) edgeData.targetHandle = edge.targetHandle;
            
            await setDoc(doc(db, 'edges', newEdgeId), edgeData).catch(error => handleFirestoreError(error, OperationType.CREATE, `edges/${newEdgeId}`));
          }
        }
      }

      updateNodeData({ prompt, model });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="border-4 border-black bg-white shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] w-80 font-sans flex flex-col transition-transform hover:scale-[1.02]">
      <Handle type="target" position={Position.Left} className="w-6 h-6 border-2 border-black bg-purple-200 -ml-3" />
      
      <div className="bg-purple-200 border-b-4 border-black p-2 flex justify-between items-center cursor-grab active:cursor-grabbing">
        <div className="font-black uppercase flex items-center gap-1 text-sm">
          <Bot className="w-4 h-4" />
          AGENT NODE
        </div>
        <div className="flex gap-1">
          <Button variant="ghost" className="p-1 h-auto text-black hover:bg-purple-300" onClick={(e) => { e.stopPropagation(); data.onDuplicate(); }} title="复制">
            <Copy className="w-3 h-3" />
          </Button>
          <Button variant="ghost" className="p-1 h-auto text-black hover:bg-red-500 hover:text-white" onClick={(e) => { e.stopPropagation(); data.onDelete(); }} title="删除">
            <Trash2 className="w-3 h-3" />
          </Button>
        </div>
      </div>

      <div className="p-3 flex flex-col gap-3 nodrag">
        <select
          value={model}
          onChange={(e) => {
            setModel(e.target.value);
            updateNodeData({ model: e.target.value });
          }}
          className="w-full border-2 border-black p-1 text-xs font-bold bg-white"
        >
          <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro (高级推理)</option>
          <option value="gemini-3-flash-preview">Gemini 3 Flash (快速)</option>
          <option value="gemini-3.1-flash-lite-preview">Gemini 3.1 Flash Lite (轻量)</option>
        </select>

        <Textarea
          placeholder="描述你想要生成的工作流，例如：'创建一个文本节点，连接到一个AI图片生成节点，再连接到一个AI视频生成节点'"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onBlur={() => updateNodeData({ prompt })}
          className="text-xs min-h-[100px] p-2 border-2 border-black"
        />
        
        <Button 
          onClick={handleGenerate} 
          disabled={isGenerating || !prompt.trim()}
          className="w-full flex justify-center items-center gap-2 py-2 text-sm bg-purple-500 hover:bg-purple-600 text-white border-2 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] transition-all"
        >
          {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : '生成工作流'}
        </Button>

        {error && (
          <div className="text-red-500 text-xs font-bold border-2 border-red-500 p-2 bg-red-50 break-words">
            Error: {error}
          </div>
        )}
      </div>

      <Handle type="source" position={Position.Right} className="w-6 h-6 border-2 border-black bg-purple-200 -mr-3" />
    </div>
  );
}
