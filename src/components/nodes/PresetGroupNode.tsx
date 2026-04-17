import React, { useState, useCallback, useEffect } from 'react';
import { useReactFlow, NodeResizer } from '@xyflow/react';
import { Button } from '../ui';
import { Box, Play, Loader2, Maximize2, Minimize2, Trash2, Edit2, Check, Save } from 'lucide-react';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db, auth } from '../../firebase';
import { useStore } from '../../store/useStore';
import { saveMedia, loadMedia } from '../../utils/mediaStore';
import MediaPreview from '../MediaPreview';
import { v4 as uuidv4 } from 'uuid';
import { handleFirestoreError, OperationType } from '../../utils/errorHandling';
import { debouncedUpdateNodeData } from '../../utils/dbUtils';

export default function PresetGroupNode({ data, id, selected }: any) {
  const { setNodes, getNodes, getEdges, setEdges, deleteElements } = useReactFlow();
  const { globalSettings } = useStore();
  const [isRunning, setIsRunning] = useState(false);
  const [currentTask, setCurrentTask] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runMode, setRunMode] = useState<'parallel' | 'sequential'>(data.runMode || 'parallel');

  useEffect(() => {
    if (data.runMode && data.runMode !== runMode) {
      setRunMode(data.runMode);
    }
  }, [data.runMode]);
  
  const [isEditingName, setIsEditingName] = useState(false);
  const [editName, setEditName] = useState(data.label || '预设组');
  const [isSavingPreset, setIsSavingPreset] = useState(false);

  const collapsed = data.collapsed || false;
  const isIndependent = data.isIndependent || false;

  const updateNodeData = useCallback((newData: any) => {
    setNodes((nds) =>
      nds.map((n) => {
        if (n.id === id) {
          const updatedData = { ...n.data, ...newData };
          debouncedUpdateNodeData(id, updatedData);
          const updatedNode = { ...n, data: updatedData };
          if (newData.style !== undefined) {
            updatedNode.style = newData.style;
          }
          return updatedNode;
        }
        return n;
      })
    );
  }, [id, setNodes]);

  const handleSaveName = (e?: React.MouseEvent | React.KeyboardEvent) => {
    if (e) e.stopPropagation();
    if (editName.trim()) {
      updateNodeData({ label: editName.trim() });
    } else {
      setEditName(data.label || '预设组');
    }
    setIsEditingName(false);
  };

  const handleSaveAsPreset = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsSavingPreset(true);
    try {
      const childNodes = getNodes().filter(n => n.parentId === id);
      const childNodeIds = new Set(childNodes.map(n => n.id));
      const internalEdges = getEdges().filter(edge => childNodeIds.has(edge.source) && childNodeIds.has(edge.target));

      if (childNodes.length === 0) {
        throw new Error("Cannot save an empty preset group.");
      }

      const minX = Math.min(...childNodes.map(n => n.position.x));
      const minY = Math.min(...childNodes.map(n => n.position.y));

      const normalizedNodes = childNodes.map(n => ({
        ...n,
        position: { x: n.position.x - minX, y: n.position.y - minY },
        width: n.width || n.measured?.width,
        height: n.height || n.measured?.height,
        selected: false,
        parentId: undefined // Remove parentId so it can be re-grouped when applied
      }));

      const presetId = uuidv4();
      const presetData = {
        id: presetId,
        name: data.label || '预设组',
        nodes: JSON.stringify(normalizedNodes),
        edges: JSON.stringify(internalEdges),
        creatorId: auth.currentUser?.uid || 'anonymous',
        createdAt: serverTimestamp(),
      };

      await setDoc(doc(db, 'presets', presetId), presetData);
      setCurrentTask('已保存为新预设!');
      setTimeout(() => setCurrentTask(null), 3000);
    } catch (err: any) {
      setError(err.message);
      setTimeout(() => setError(null), 3000);
    } finally {
      setIsSavingPreset(false);
    }
  };

  useEffect(() => {
    if (collapsed && data.style && 'height' in data.style) {
      const { height, ...restStyle } = data.style;
      updateNodeData({ style: { ...restStyle, width: 280 } });
    }
  }, [collapsed, data.style, updateNodeData]);

  const toggleCollapse = () => {
    const newCollapsed = !collapsed;
    
    setNodes((nds) =>
      nds.map((n) => {
        if (n.id === id) {
          const updatedData = newCollapsed 
            ? { ...n.data, collapsed: true, expandedWidth: n.data.expandedWidth || n.style?.width || 400, expandedHeight: n.data.expandedHeight || n.style?.height || 300, style: { width: 280 } }
            : { ...n.data, collapsed: false, style: { width: n.data.expandedWidth || 400, height: n.data.expandedHeight || 300 } };
          setDoc(doc(db, 'nodes', id), { data: JSON.stringify(updatedData) }, { merge: true });
          return { ...n, data: updatedData, style: updatedData.style };
        }
        if (n.parentId === id) {
          const updatedData = { ...n.data, hidden: newCollapsed };
          setDoc(doc(db, 'nodes', n.id), { data: JSON.stringify(updatedData) }, { merge: true });
          return { ...n, hidden: newCollapsed, data: updatedData };
        }
        return n;
      })
    );
  };

  const handleRun = async (mode: 'sequential' | 'parallel') => {
    let wasCollapsed = collapsed;
    let childIds: string[] = [];
    if (collapsed) {
      childIds = getNodes().filter(n => n.parentId === id).map(n => n.id);
      setNodes((nds) =>
        nds.map((n) => {
          if (n.parentId === id) {
            return { ...n, hidden: false, className: 'opacity-0 pointer-events-none' };
          }
          return n;
        })
      );
      setEdges((eds) =>
        eds.map((e) => {
          if (childIds.includes(e.source) || childIds.includes(e.target)) {
            return { ...e, hidden: true };
          }
          return e;
        })
      );
      await new Promise(resolve => setTimeout(resolve, 150));
    }

    setIsRunning(true);
    setError(null);
    updateNodeData({ lastRunMode: mode, runMode: mode });
    try {
      const childNodes = getNodes().filter(n => n.parentId === id);
      if (childNodes.length === 0) {
        setCurrentTask('没有可运行的节点');
        setTimeout(() => setCurrentTask(null), 3000);
        setIsRunning(false);
        return;
      }
      
      const executeNode = (nodeId: string) => {
        return new Promise<void>((resolve, reject) => {
          const node = getNodes().find(n => n.id === nodeId);
          if (!node) return resolve();
          
          // Only wait for generation events from AI nodes
          if (!['aiTextGen', 'aiImageGen', 'aiVideoGen'].includes(node.type || '')) {
            return resolve();
          }

          if (mode === 'sequential') {
            setCurrentTask(`运行: ${node.data.label || node.type}`);
          }

          const onComplete = (e: any) => {
            if (e.detail.nodeId === nodeId) {
              cleanup();
              resolve();
            }
          };

          const onError = (e: any) => {
            if (e.detail.nodeId === nodeId) {
              cleanup();
              reject(new Error(e.detail.error));
            }
          };

          const cleanup = () => {
            window.removeEventListener('node-generation-complete', onComplete);
            window.removeEventListener('node-generation-error', onError);
          };

          window.addEventListener('node-generation-complete', onComplete);
          window.addEventListener('node-generation-error', onError);

          window.dispatchEvent(new CustomEvent('run-node', { detail: { nodeId } }));
        });
      };

      if (mode === 'sequential') {
        const internalEdges = getEdges().filter(e => childNodes.some(n => n.id === e.source) && childNodes.some(n => n.id === e.target));
        
        // Topological sort
        const inDegree: Record<string, number> = {};
        const adj: Record<string, string[]> = {};
        childNodes.forEach(n => { inDegree[n.id] = 0; adj[n.id] = []; });
        internalEdges.forEach(e => {
          inDegree[e.target] = (inDegree[e.target] || 0) + 1;
          adj[e.source].push(e.target);
        });

        const queue = childNodes.filter(n => inDegree[n.id] === 0).map(n => n.id);
        const sortedIds: string[] = [];
        while(queue.length > 0) {
          const curr = queue.shift()!;
          sortedIds.push(curr);
          adj[curr].forEach(neighbor => {
            inDegree[neighbor]--;
            if (inDegree[neighbor] === 0) queue.push(neighbor);
          });
        }

        for (const nodeId of sortedIds) {
          await executeNode(nodeId);
          // Wait a bit for React state to update so the next node can read the correct data
          await new Promise(resolve => setTimeout(resolve, 300));
        }
      } else {
        setCurrentTask('正在同时运行所有节点...');
        await Promise.all(childNodes.map(n => executeNode(n.id)));
      }

      setCurrentTask('运行完成!');
      setTimeout(() => setCurrentTask(null), 3000);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsRunning(false);
      if (wasCollapsed) {
        setNodes((nds) =>
          nds.map((n) => {
            if (n.parentId === id) {
              return { ...n, hidden: true, className: '' };
            }
            return n;
          })
        );
        setEdges((eds) =>
          eds.map((e) => {
            if (childIds.includes(e.source) || childIds.includes(e.target)) {
              const { hidden, ...rest } = e;
              return rest as any;
            }
            return e;
          })
        );
      }
    }
  };

  const renderResults = () => {
    const childNodes = getNodes().filter(n => n.parentId === id);
    if (childNodes.length === 0) return <div className="text-xs text-gray-500 text-center">空预设</div>;

    let nodesToShow = childNodes;
    if (data.lastRunMode === 'sequential') {
      // Find the last node in the topological sort
      const internalEdges = getEdges().filter(e => childNodes.some(n => n.id === e.source) && childNodes.some(n => n.id === e.target));
      const inDegree: Record<string, number> = {};
      const adj: Record<string, string[]> = {};
      childNodes.forEach(n => { inDegree[n.id] = 0; adj[n.id] = []; });
      internalEdges.forEach(e => {
        inDegree[e.target] = (inDegree[e.target] || 0) + 1;
        adj[e.source].push(e.target);
      });

      const queue = childNodes.filter(n => inDegree[n.id] === 0).map(n => n.id);
      const sortedIds: string[] = [];
      while(queue.length > 0) {
        const curr = queue.shift()!;
        sortedIds.push(curr);
        adj[curr].forEach(neighbor => {
          inDegree[neighbor]--;
          if (inDegree[neighbor] === 0) queue.push(neighbor);
        });
      }
      if (sortedIds.length > 0) {
        const lastNodeId = sortedIds[sortedIds.length - 1];
        nodesToShow = childNodes.filter(n => n.id === lastNodeId);
      }
    }

    return nodesToShow.map(node => {
      const resultVideos = node.data.resultVideos as string[] | undefined;
      const hasResult = node.data.resultText || node.data.resultImage || (resultVideos && resultVideos.length > 0);
      if (!hasResult) return null;

      return (
        <div key={node.id} className="border-2 border-black p-2 bg-white flex flex-col gap-1 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
          <div className="text-[10px] font-bold bg-gray-200 px-1 uppercase self-start border border-black">{node.data.label || node.type}</div>
          {node.data.resultText && (
            <div className="text-xs whitespace-pre-wrap max-h-48 overflow-y-auto mt-1 leading-relaxed">{node.data.resultText as string}</div>
          )}
          {node.data.resultImage && (
            <MediaPreview 
              mediaRef={node.data.resultImage as string} 
              type="image" 
              className="w-full h-auto block cursor-grab active:cursor-grabbing nodrag mt-1" 
            />
          )}
          {resultVideos && resultVideos.length > 0 && (
            <div className="flex flex-col gap-1 mt-1">
              {resultVideos.map((vid: string, idx: number) => (
                <MediaPreview 
                  key={idx} 
                  mediaRef={vid} 
                  type="video" 
                  className="w-full h-auto block cursor-grab active:cursor-grabbing nodrag" 
                />
              ))}
            </div>
          )}
        </div>
      );
    });
  };

  return (
    <div className={`border-4 ${selected ? 'border-blue-500' : 'border-black'} bg-white/50 backdrop-blur-sm shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] font-sans flex flex-col relative transition-all w-full ${collapsed ? '' : 'h-full'}`}>
      {!collapsed && (
        <NodeResizer 
          color="#000" 
          isVisible={selected} 
          minWidth={200} 
          minHeight={150} 
          onResizeEnd={(_, params) => {
            setNodes((nds) =>
              nds.map((n) => {
                if (n.id === id) {
                  const updatedData = { 
                    ...n.data, 
                    expandedWidth: params.width, 
                    expandedHeight: params.height,
                    style: { width: params.width, height: params.height }
                  };
                  setDoc(doc(db, 'nodes', id), { data: JSON.stringify(updatedData) }, { merge: true });
                  return { ...n, data: updatedData, style: updatedData.style };
                }
                return n;
              })
            );
          }}
        />
      )}
      <div className="bg-blue-200 border-b-4 border-black p-2 flex flex-col gap-2 cursor-grab active:cursor-grabbing">
        <div className="flex justify-between items-center cursor-pointer" onClick={() => { if (!isRunning && !isEditingName) toggleCollapse(); }}>
          <div className="font-black uppercase flex items-center gap-1 text-sm flex-1 mr-2 min-w-0">
            <Box className="w-4 h-4 shrink-0" />
            {isEditingName ? (
              <div className="flex items-center gap-1 flex-1 min-w-0" onClick={e => e.stopPropagation()}>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveName(e);
                    if (e.key === 'Escape') {
                      setEditName(data.label || '预设组');
                      setIsEditingName(false);
                    }
                  }}
                  className="flex-1 min-w-0 px-1 py-0.5 text-xs border-2 border-black bg-white focus:outline-none nodrag"
                  autoFocus
                />
                <Button variant="ghost" className="p-1 h-auto text-green-600 hover:bg-green-100 shrink-0" onClick={handleSaveName}>
                  <Check className="w-3 h-3" />
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-1 group flex-1 min-w-0">
                <span className="truncate">{data.label || '预设组'}</span>
                <Button 
                  variant="ghost" 
                  className="p-1 h-auto opacity-0 group-hover:opacity-100 transition-opacity shrink-0" 
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsEditingName(true);
                  }}
                >
                  <Edit2 className="w-3 h-3" />
                </Button>
              </div>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {collapsed && (
              <label className="flex items-center gap-1 text-[10px] font-bold cursor-pointer mr-2" onClick={e => e.stopPropagation()}>
                <input 
                  type="checkbox" 
                  checked={isIndependent} 
                  onChange={(e) => updateNodeData({ isIndependent: e.target.checked })}
                  className="accent-black w-3 h-3"
                />
                独立运行
              </label>
            )}
            <Button 
              variant="ghost" 
              className="p-1 h-auto text-black hover:bg-yellow-400 disabled:opacity-50" 
              onClick={handleSaveAsPreset} 
              title="保存为预设" 
              disabled={isRunning || isSavingPreset}
            >
              <Save className="w-3 h-3" />
            </Button>
            <Button variant="ghost" className="p-1 h-auto text-black hover:bg-blue-300 disabled:opacity-50" onClick={(e) => { e.stopPropagation(); if (!isRunning) toggleCollapse(); }} title={collapsed ? "展开" : "收起"} disabled={isRunning}>
              {collapsed ? <Maximize2 className="w-3 h-3" /> : <Minimize2 className="w-3 h-3" />}
            </Button>
            <Button variant="ghost" className="p-1 h-auto text-black hover:bg-red-500 hover:text-white disabled:opacity-50" onClick={(e) => { 
              e.stopPropagation(); 
              const childNodes = getNodes().filter(n => n.parentId === id);
              deleteElements({ nodes: [{ id }, ...childNodes.map(n => ({ id: n.id }))] }); 
            }} title="删除" disabled={isRunning}>
              <Trash2 className="w-3 h-3" />
            </Button>
          </div>
        </div>
        <div className="flex gap-2 w-full">
          <select 
            className="w-24 px-1 py-1 text-xs border-2 border-black bg-white focus:outline-none"
            value={runMode}
            onChange={(e) => {
              setRunMode(e.target.value as 'parallel' | 'sequential');
              updateNodeData({ runMode: e.target.value });
            }}
            disabled={isRunning}
          >
            <option value="parallel">同时运行</option>
            <option value="sequential">顺序运行</option>
          </select>
          <Button 
            onClick={() => handleRun(runMode)} 
            disabled={isRunning}
            className="flex-1 flex justify-center items-center gap-1 py-1 text-xs bg-blue-500 hover:bg-blue-600 text-white h-7"
          >
            {isRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />} 运行
          </Button>
        </div>
        {currentTask && <div className="text-[10px] font-bold text-blue-600 truncate text-center">{currentTask}</div>}
        {error && <div className="text-[10px] font-bold text-red-600 truncate text-center" title={error}>错误: {error}</div>}
      </div>

      {collapsed && (
        <div className="p-3 flex flex-col gap-2 max-h-[600px] overflow-y-auto nodrag">
          {renderResults()}
        </div>
      )}
    </div>
  );
}
