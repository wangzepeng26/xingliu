import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useNodesState,
  useEdgesState,
  Controls,
  Background,
  Connection,
  Edge,
  Node,
  MiniMap,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { v4 as uuidv4 } from 'uuid';
import { db, auth } from '../firebase';
import { doc, onSnapshot, setDoc, deleteDoc, collection, query, where, writeBatch, serverTimestamp, orderBy } from 'firebase/firestore';
import { Button, Input, Textarea } from '../components/ui';
import { Settings, Image as ImageIcon, Type, Video, LayoutDashboard, ArrowLeft, ChevronDown, ChevronUp, Bot } from 'lucide-react';
import { handleFirestoreError, OperationType } from '../utils/errorHandling';
import { debouncedUpdateNodePosition, debouncedUpdateNodeData } from '../utils/dbUtils';
import { useStore } from '../store/useStore';
import { saveMedia } from '../utils/mediaStore';
import MediaPreview from '../components/MediaPreview';
import ImageEditor from '../components/ImageEditor';

// Custom Nodes
import TextNode from '../components/nodes/TextNode';
import ImageNode from '../components/nodes/ImageNode';
import VideoNode from '../components/nodes/VideoNode';
import AITextGeneratorNode from '../components/nodes/AITextGeneratorNode';
import AIImageGeneratorNode from '../components/nodes/AIImageGeneratorNode';
import AIVideoGeneratorNode from '../components/nodes/AIVideoGeneratorNode';
import PresetGroupNode from '../components/nodes/PresetGroupNode';
import AgentNode from '../components/nodes/AgentNode';
import ScorePopup from '../components/ScorePopup';

const nodeTypes = {
  textDisplay: TextNode,
  imageDisplay: ImageNode,
  videoDisplay: VideoNode,
  aiTextGen: AITextGeneratorNode,
  aiImageGen: AIImageGeneratorNode,
  aiVideoGen: AIVideoGeneratorNode,
  presetGroup: PresetGroupNode,
  agentNode: AgentNode,
};

export default function CanvasPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [reactFlowInstance, setReactFlowInstance] = useState<any>(null);
  const { globalSettings, setGlobalSettings, score } = useStore();
  const [showSettings, setShowSettings] = useState(true);
  const [showStoryboard, setShowStoryboard] = useState(false);
  const [storyboardItems, setStoryboardItems] = useState<any[]>([]);
  const [presets, setPresets] = useState<any[]>([]);
  const [presetName, setPresetName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;

    const handleNodeGenerationComplete = (e: CustomEvent) => {
      import('../utils/scoreUtils').then(({ addScore }) => {
        addScore(10, 'AI 生成完成');
      });
    };
    window.addEventListener('node-generation-complete', handleNodeGenerationComplete as EventListener);

    // Load nodes
    const qNodes = query(collection(db, 'nodes'), where('projectId', '==', id));
    const unsubNodes = onSnapshot(qNodes, (snapshot) => {
      const loadedNodes = snapshot.docs.map(document => {
        const data = JSON.parse(document.data().data || '{}');
        const node: any = {
          id: document.id,
          type: document.data().type,
          position: { x: document.data().positionX, y: document.data().positionY },
          data: {
            ...data,
            onDelete: () => {
              deleteDoc(doc(db, 'nodes', document.id)).catch(error => handleFirestoreError(error, OperationType.DELETE, `nodes/${document.id}`));
            },
            onDuplicate: () => {
              const newNodeId = uuidv4();
              setDoc(doc(db, 'nodes', newNodeId), {
                id: newNodeId,
                projectId: id,
                type: document.data().type,
                positionX: document.data().positionX + 50,
                positionY: document.data().positionY + 50,
                data: JSON.stringify(data),
                createdAt: serverTimestamp()
              }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${newNodeId}`));
            }
          },
          _createdAt: document.data().createdAt?.toMillis() || 0, // Store timestamp for sorting
        };
        if (data.parentId) node.parentId = data.parentId;
        if (data.hidden !== undefined) node.hidden = data.hidden;
        if (data.style) node.style = data.style;
        if (data.extent && data.extent !== 'parent') node.extent = data.extent;
        return node;
      }) as (Node & { _createdAt: number })[];
      
      // Sort nodes by createdAt to maintain correct z-index/layering
      loadedNodes.sort((a, b) => a._createdAt - b._createdAt);
      
      // Sort nodes so that parent nodes come before their children
      loadedNodes.sort((a, b) => {
        if (a.parentId && !b.parentId) return 1;
        if (!a.parentId && b.parentId) return -1;
        return 0;
      });
      
      // Remove the temporary _createdAt property
      loadedNodes.forEach(n => delete (n as any)._createdAt);
      
      setNodes(loadedNodes as Node[]);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'nodes'));

    // Load edges
    const qEdges = query(collection(db, 'edges'), where('projectId', '==', id));
    const unsubEdges = onSnapshot(qEdges, (snapshot) => {
      const loadedEdges = snapshot.docs.map(document => ({
        id: document.id,
        ...document.data(),
      })) as Edge[];
      setEdges(loadedEdges);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'edges'));

    // Load storyboard items
    const qStoryboard = query(collection(db, 'storyboards'), where('projectId', '==', id));
    const unsubStoryboard = onSnapshot(qStoryboard, (snapshot) => {
      const loadedItems = snapshot.docs.map(document => ({ id: document.id, ...document.data() }));
      loadedItems.sort((a: any, b: any) => a.sequence - b.sequence);
      setStoryboardItems(loadedItems);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'storyboards'));

    // Load project settings
    const unsubProject = onSnapshot(doc(db, 'projects', id), (docSnap) => {
      if (docSnap.exists() && docSnap.data().globalSettings) {
        const serverSettings = docSnap.data().globalSettings;
        setGlobalSettings(serverSettings);
      }
    }, (error) => handleFirestoreError(error, OperationType.GET, `projects/${id}`));

    // Load presets
    const qPresets = query(collection(db, 'presets'));
    const unsubPresets = onSnapshot(qPresets, (snapshot) => {
      const loadedPresets = snapshot.docs.map(document => ({ id: document.id, ...document.data() }));
      loadedPresets.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setPresets(loadedPresets);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'presets'));

    return () => {
      window.removeEventListener('node-generation-complete', handleNodeGenerationComplete as EventListener);
      unsubNodes();
      unsubEdges();
      unsubStoryboard();
      unsubProject();
      unsubPresets();
    };
  }, [id, setNodes, setEdges]); // Removed setGlobalSettings from deps to avoid loop if it changes often

  // Auto-save global settings
  useEffect(() => {
    if (!id) return;
    const timeoutId = setTimeout(() => {
      setDoc(doc(db, 'projects', id), { globalSettings }, { merge: true })
        .catch(error => handleFirestoreError(error, OperationType.UPDATE, `projects/${id}`));
    }, 1000);
    return () => clearTimeout(timeoutId);
  }, [id, globalSettings]);

  useEffect(() => {
    const handleImageEditorSave = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { nodeId, mediaRef } = customEvent.detail;
      
      setNodes((nds) =>
        nds.map((n) => {
          if (n.id === nodeId) {
            // Check node type to know which field to update
            const updateField = n.type === 'imageDisplay' ? 'imageUrl' : 'resultImage';
            const updatedData = { ...n.data, [updateField]: mediaRef };
            debouncedUpdateNodeData(nodeId, updatedData);
            return { ...n, data: updatedData };
          }
          return n;
        })
      );
    };

    window.addEventListener('image-editor-save', handleImageEditorSave);
    return () => window.removeEventListener('image-editor-save', handleImageEditorSave);
  }, [setNodes]);

  const getNextImageSequence = useCallback(() => {
    let maxNum = 0;
    reactFlowInstance?.getNodes().forEach(n => {
      const name = n.data?.imageName as string;
      if (name && name.startsWith('@图')) {
        const num = parseInt(name.substring(2), 10);
        if (!isNaN(num) && num > maxNum) {
          maxNum = num;
        }
      }
    });
    return maxNum;
  }, [reactFlowInstance]);

  useEffect(() => {
    const handleCreateImageNodes = async (e: Event) => {
      const customEvent = e as CustomEvent;
      const { images, sourceNodeId, position } = customEvent.detail;
      
      let currentMaxNum = getNextImageSequence();
      const newNodes: Node[] = [];
      const newEdges: Edge[] = [];
      
      for (let i = 0; i < images.length; i++) {
        const base64String = images[i];
        const { saveMedia } = await import('../utils/mediaStore');
        const mediaRef = await saveMedia(base64String);
        
        const newNodeId = uuidv4();
        currentMaxNum++;
        const imageName = `@图 ${currentMaxNum}`;
        
        const newNode: Node = {
          id: newNodeId,
          type: 'imageDisplay',
          position: { x: position.x + (i * 220), y: position.y },
          data: {
            label: imageName,
            imageName: imageName,
            imageUrl: mediaRef,
            onDelete: () => {
              deleteDoc(doc(db, 'nodes', newNodeId)).catch(error => handleFirestoreError(error, OperationType.DELETE, `nodes/${newNodeId}`));
            },
            onDuplicate: () => {
              const dupId = uuidv4();
              const dupNode = { ...newNode, id: dupId, position: { x: newNode.position.x + 50, y: newNode.position.y + 50 } };
              setDoc(doc(db, 'nodes', dupId), { 
                id: dupId,
                data: JSON.stringify(dupNode.data), 
                positionX: dupNode.position.x, 
                positionY: dupNode.position.y, 
                type: dupNode.type,
                projectId: id,
                createdAt: serverTimestamp()
              }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${dupId}`));
            }
          }
        };
        newNodes.push(newNode);
        
        setDoc(doc(db, 'nodes', newNodeId), {
          id: newNodeId,
          data: JSON.stringify(newNode.data),
          positionX: newNode.position.x,
          positionY: newNode.position.y,
          type: newNode.type,
          projectId: id,
          createdAt: serverTimestamp()
        }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${newNodeId}`));
        
        if (sourceNodeId) {
          const newEdge = {
            id: uuidv4(),
            source: sourceNodeId,
            target: newNodeId,
            projectId: id,
          };
          newEdges.push(newEdge);
          setDoc(doc(db, 'edges', newEdge.id), newEdge).catch(error => handleFirestoreError(error, OperationType.CREATE, `edges/${newEdge.id}`));
        }
      }
    };

    window.addEventListener('create-image-nodes', handleCreateImageNodes);
    return () => window.removeEventListener('create-image-nodes', handleCreateImageNodes);
  }, [id, setNodes, setEdges, getNextImageSequence]);

  const onNodesDelete = useCallback((deleted: Node[]) => {
    deleted.forEach(node => {
      deleteDoc(doc(db, 'nodes', node.id)).catch(error => handleFirestoreError(error, OperationType.DELETE, `nodes/${node.id}`));
    });
  }, []);

  const onEdgesDelete = useCallback((deleted: Edge[]) => {
    deleted.forEach(edge => {
      deleteDoc(doc(db, 'edges', edge.id)).catch(error => handleFirestoreError(error, OperationType.DELETE, `edges/${edge.id}`));
    });
  }, []);

  const onEdgeClick = useCallback((event: React.MouseEvent, edge: Edge) => {
    if (event.altKey) {
      deleteDoc(doc(db, 'edges', edge.id)).catch(error => handleFirestoreError(error, OperationType.DELETE, `edges/${edge.id}`));
    }
  }, [setEdges]);

  const onNodeClick = useCallback((event: React.MouseEvent, node: Node) => {
    if (event.shiftKey && reactFlowInstance) {
      const selectedNodes = reactFlowInstance.getNodes().filter((n: Node) => n.selected && n.id !== node.id);
      if (selectedNodes.length === 1) {
        const sourceNode = selectedNodes[0];
        const newEdge = {
          id: uuidv4(),
          source: sourceNode.id,
          target: node.id,
          projectId: id,
        };
        setDoc(doc(db, 'edges', newEdge.id), newEdge).catch(error => handleFirestoreError(error, OperationType.CREATE, `edges/${newEdge.id}`));
      }
    }
  }, [reactFlowInstance, id, setEdges]);

  const onConnect = useCallback(
    (params: Connection | Edge) => {
      const newEdge = { ...params, id: uuidv4(), projectId: id };
      
      const edgeData: any = {
        id: newEdge.id,
        projectId: id,
        source: newEdge.source,
        target: newEdge.target,
      };
      if (newEdge.sourceHandle) edgeData.sourceHandle = newEdge.sourceHandle;
      if (newEdge.targetHandle) edgeData.targetHandle = newEdge.targetHandle;

      setDoc(doc(db, 'edges', newEdge.id), edgeData).catch(error => handleFirestoreError(error, OperationType.CREATE, `edges/${newEdge.id}`));
    },
    [id, setEdges]
  );

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    if (event.dataTransfer.types.includes('Files')) {
      event.dataTransfer.dropEffect = 'copy';
    } else {
      event.dataTransfer.dropEffect = 'move';
    }
  }, []);

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();

      const type = event.dataTransfer.getData('application/reactflow');
      const plainText = event.dataTransfer.getData('text/plain');
      const files = event.dataTransfer.files;
      
      if (!reactFlowInstance) return;

      let position = reactFlowInstance.screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });

      // Handle dropping files from computer
      if (files && files.length > 0) {
        let currentMaxNum = getNextImageSequence();
        Array.from(files as FileList).forEach((file: File, index) => {
          if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
            const isVideo = file.type.startsWith('video/');
            const reader = new FileReader();
            reader.onloadend = async () => {
              const base64String = reader.result as string;
              // Save to media store
              const { saveMedia } = await import('../utils/mediaStore');
              const mediaRef = await saveMedia(base64String);
              
              const newNodeId = uuidv4();
              const offsetPosition = {
                x: position.x + (index * 20),
                y: position.y + (index * 20)
              };
              
              let imageName = '';
              if (!isVideo) {
                currentMaxNum++;
                imageName = `@图 ${currentMaxNum}`;
              }
              
              const newNode: Node = {
                id: newNodeId,
                type: isVideo ? 'videoDisplay' : 'imageDisplay',
                position: offsetPosition,
                data: { 
                  label: isVideo ? '视频展示' : (imageName || '图片展示'),
                  imageName: imageName,
                  [isVideo ? 'videoUrl' : 'imageUrl']: mediaRef,
                  onDelete: () => {
                    deleteDoc(doc(db, 'nodes', newNodeId)).catch(error => handleFirestoreError(error, OperationType.DELETE, `nodes/${newNodeId}`));
                  },
                  onDuplicate: () => {
                    const dupId = uuidv4();
                    const dupNode = { ...newNode, id: dupId, position: { x: offsetPosition.x + 50, y: offsetPosition.y + 50 } };
                    setDoc(doc(db, 'nodes', dupId), { 
                      id: dupId,
                      data: JSON.stringify(dupNode.data), 
                      positionX: dupNode.position.x, 
                      positionY: dupNode.position.y, 
                      type: dupNode.type,
                      projectId: id,
                      createdAt: serverTimestamp()
                    }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${dupId}`));
                  }
                },
              };

              setDoc(doc(db, 'nodes', newNodeId), {
                id: newNodeId,
                data: JSON.stringify(newNode.data),
                positionX: newNode.position.x,
                positionY: newNode.position.y,
                type: newNode.type,
                projectId: id,
                createdAt: serverTimestamp()
              }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${newNodeId}`));
            };
            reader.readAsDataURL(file);
          }
        });
        return;
      }

      const newNodeId = uuidv4();
      
      // Handle dropping an image or video directly onto the canvas
      if (plainText && (plainText.startsWith('image:') || plainText.startsWith('video:'))) {
        const isVideo = plainText.startsWith('video:');
        const mediaUrl = isVideo ? plainText.substring(6) : plainText.substring(6);
        
        let imageName = '';
        if (!isVideo) {
          const maxNum = getNextImageSequence();
          imageName = `@图 ${maxNum + 1}`;
        }
        
        const newNode: Node = {
          id: newNodeId,
          type: isVideo ? 'videoDisplay' : 'imageDisplay',
          position,
          data: { 
            label: isVideo ? '视频展示' : (imageName || '图片展示'),
            imageName: imageName,
            [isVideo ? 'videoUrl' : 'imageUrl']: mediaUrl,
            onDelete: () => {
              deleteDoc(doc(db, 'nodes', newNodeId)).catch(error => handleFirestoreError(error, OperationType.DELETE, `nodes/${newNodeId}`));
            },
            onDuplicate: () => {
              const dupId = uuidv4();
              const dupNode = { ...newNode, id: dupId, position: { x: position.x + 50, y: position.y + 50 } };
              setDoc(doc(db, 'nodes', dupId), { 
                id: dupId,
                data: JSON.stringify(dupNode.data), 
                positionX: dupNode.position.x, 
                positionY: dupNode.position.y, 
                type: dupNode.type,
                projectId: id,
                createdAt: serverTimestamp()
              }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${dupId}`));
            }
          },
        };

        setDoc(doc(db, 'nodes', newNodeId), {
          id: newNodeId,
          data: JSON.stringify(newNode.data),
          positionX: newNode.position.x,
          positionY: newNode.position.y,
          type: newNode.type,
          projectId: id,
          createdAt: serverTimestamp()
        }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${newNodeId}`));
        return;
      }

      if (typeof type === 'undefined' || !type) {
        return;
      }

      let imageName = '';
      if (type === 'imageDisplay' || type === 'aiImageGen') {
        const maxNum = getNextImageSequence();
        imageName = `@图 ${maxNum + 1}`;
      }

      // Check if dropped onto a presetGroup
      const allNodes = reactFlowInstance.getNodes();
      const groupNodes = allNodes.filter(n => n.type === 'presetGroup');
      
      const nodeCenterX = position.x + 100 / 2; // Approximate width
      const nodeCenterY = position.y + 50 / 2;  // Approximate height
      
      const targetGroup = groupNodes.find(group => {
        const groupX = group.position.x;
        const groupY = group.position.y;
        const groupWidth = group.width || group.style?.width || 0;
        const groupHeight = group.height || group.style?.height || 0;
        
        return (
          nodeCenterX >= groupX &&
          nodeCenterX <= groupX + (groupWidth as number) &&
          nodeCenterY >= groupY &&
          nodeCenterY <= groupY + (groupHeight as number)
        );
      });

      let parentId = undefined;
      if (targetGroup) {
        parentId = targetGroup.id;
        position = {
          x: position.x - targetGroup.position.x,
          y: position.y - targetGroup.position.y,
        };
      }

      const newNode = {
        id: newNodeId,
        type,
        position,
        data: { 
          label: imageName ? imageName : `${type} node`, 
          imageName: imageName,
          parentId 
        },
        parentId,
        extent: undefined,
        hidden: false,
        style: undefined
      };

      setDoc(doc(db, 'nodes', newNodeId), {
        id: newNodeId,
        projectId: id,
        type: newNode.type,
        positionX: newNode.position.x,
        positionY: newNode.position.y,
        data: JSON.stringify(newNode.data),
        createdAt: serverTimestamp()
      }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${newNodeId}`));
    },
    [reactFlowInstance, id, setNodes]
  );

  const onNodeDragStop = useCallback((event: any, node: Node) => {
    if (node.parentId && reactFlowInstance) {
      const parentNode = reactFlowInstance.getNode(node.parentId);
      if (parentNode) {
        const parentWidth = parentNode.width || parentNode.style?.width || 0;
        const parentHeight = parentNode.height || parentNode.style?.height || 0;
        
        // Check if node is outside parent bounds
        if (
          node.position.x < 0 || 
          node.position.y < 0 || 
          node.position.x > (parentWidth as number) || 
          node.position.y > (parentHeight as number)
        ) {
          // Detach node
          const absolutePosition = {
            x: parentNode.position.x + node.position.x,
            y: parentNode.position.y + node.position.y,
          };
          
          setNodes(nds => nds.map(n => {
            if (n.id === node.id) {
              const updatedData = { ...n.data };
              delete updatedData.parentId;
              delete updatedData.extent;
              
              debouncedUpdateNodePosition(n.id, absolutePosition.x, absolutePosition.y);
              debouncedUpdateNodeData(n.id, updatedData);
              
              return {
                ...n,
                position: absolutePosition,
                parentId: undefined,
                extent: undefined,
                data: updatedData
              };
            }
            return n;
          }));
          return;
        }
      }
    } else if (!node.parentId && node.type !== 'presetGroup' && reactFlowInstance) {
      // Check if node was dropped onto a presetGroup
      const allNodes = reactFlowInstance.getNodes();
      const groupNodes = allNodes.filter(n => n.type === 'presetGroup' && n.id !== node.id);
      
      const nodeCenterX = node.position.x + (node.width || 100) / 2;
      const nodeCenterY = node.position.y + (node.height || 50) / 2;
      
      const targetGroup = groupNodes.find(group => {
        const groupX = group.position.x;
        const groupY = group.position.y;
        const groupWidth = group.width || group.style?.width || 0;
        const groupHeight = group.height || group.style?.height || 0;
        
        return (
          nodeCenterX >= groupX &&
          nodeCenterX <= groupX + (groupWidth as number) &&
          nodeCenterY >= groupY &&
          nodeCenterY <= groupY + (groupHeight as number)
        );
      });
      
      if (targetGroup) {
        // Attach node to group
        const relativePosition = {
          x: node.position.x - targetGroup.position.x,
          y: node.position.y - targetGroup.position.y,
        };
        
        setNodes(nds => nds.map(n => {
          if (n.id === node.id) {
            const updatedData = { ...n.data, parentId: targetGroup.id };
            
            debouncedUpdateNodePosition(n.id, relativePosition.x, relativePosition.y);
            debouncedUpdateNodeData(n.id, updatedData);
            
            return {
              ...n,
              position: relativePosition,
              parentId: targetGroup.id,
              data: updatedData
            };
          }
          return n;
        }));
        return;
      }
    }

    debouncedUpdateNodePosition(node.id, node.position.x, node.position.y);
  }, [reactFlowInstance, setNodes]);

  const onAddNodeClick = useCallback((type: string) => {
    if (!reactFlowInstance) return;
    
    let position = reactFlowInstance.screenToFlowPosition({
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
    });

    const newNodeId = uuidv4();
    
    let imageName = '';
    if (type === 'imageDisplay' || type === 'aiImageGen') {
      const maxNum = getNextImageSequence();
      imageName = `@图 ${maxNum + 1}`;
    }

    // Check if added onto a presetGroup
    const allNodes = reactFlowInstance.getNodes();
    const groupNodes = allNodes.filter(n => n.type === 'presetGroup');
    
    const nodeCenterX = position.x + 100 / 2; // Approximate width
    const nodeCenterY = position.y + 50 / 2;  // Approximate height
    
    const targetGroup = groupNodes.find(group => {
      const groupX = group.position.x;
      const groupY = group.position.y;
      const groupWidth = group.width || group.style?.width || 0;
      const groupHeight = group.height || group.style?.height || 0;
      
      return (
        nodeCenterX >= groupX &&
        nodeCenterX <= groupX + (groupWidth as number) &&
        nodeCenterY >= groupY &&
        nodeCenterY <= groupY + (groupHeight as number)
      );
    });

    let parentId = undefined;
    if (targetGroup) {
      parentId = targetGroup.id;
      position = {
        x: position.x - targetGroup.position.x,
        y: position.y - targetGroup.position.y,
      };
    }

    const newNode = {
      id: newNodeId,
      type,
      position,
      data: { 
        label: imageName ? imageName : `${type} node`, 
        imageName: imageName,
        parentId 
      },
      parentId,
    };

    setDoc(doc(db, 'nodes', newNodeId), {
      id: newNodeId,
      projectId: id,
      type: newNode.type,
      positionX: newNode.position.x,
      positionY: newNode.position.y,
      data: JSON.stringify(newNode.data),
      createdAt: serverTimestamp()
    }).catch(error => handleFirestoreError(error, OperationType.CREATE, `nodes/${newNodeId}`));
  }, [reactFlowInstance, id, setNodes]);

  const selectedNodeIds = React.useMemo(() => nodes.filter(n => n.selected).map(n => n.id), [nodes]);

  const { connectedNodeIds, connectedEdgeIds } = React.useMemo(() => {
    const nodeIds = new Set<string>(selectedNodeIds);
    const edgeIds = new Set<string>();

    if (selectedNodeIds.length === 0) return { connectedNodeIds: nodeIds, connectedEdgeIds: edgeIds };

    // Traverse upstream (ancestors)
    let upstreamChanged = true;
    const upstreamNodes = new Set<string>(selectedNodeIds);
    while (upstreamChanged) {
      upstreamChanged = false;
      edges.forEach(edge => {
        if (upstreamNodes.has(edge.target)) {
          if (!upstreamNodes.has(edge.source)) {
            upstreamNodes.add(edge.source);
            upstreamChanged = true;
          }
          edgeIds.add(edge.id);
        }
      });
    }

    // Traverse downstream (descendants)
    let downstreamChanged = true;
    const downstreamNodes = new Set<string>(selectedNodeIds);
    while (downstreamChanged) {
      downstreamChanged = false;
      edges.forEach(edge => {
        if (downstreamNodes.has(edge.source)) {
          if (!downstreamNodes.has(edge.target)) {
            downstreamNodes.add(edge.target);
            downstreamChanged = true;
          }
          edgeIds.add(edge.id);
        }
      });
    }

    upstreamNodes.forEach(id => nodeIds.add(id));
    downstreamNodes.forEach(id => nodeIds.add(id));

    return { connectedNodeIds: nodeIds, connectedEdgeIds: edgeIds };
  }, [selectedNodeIds, edges]);

  const displayNodes = React.useMemo(() => {
    if (connectedNodeIds.size === 0) return nodes;
    return nodes.map(node => ({
      ...node,
      style: {
        ...node.style,
        opacity: connectedNodeIds.has(node.id) ? 1 : 0.3,
        boxShadow: connectedNodeIds.has(node.id) ? '0 0 0 4px rgba(234, 179, 8, 0.8)' : 'none',
        transition: 'all 0.2s ease',
      }
    }));
  }, [nodes, connectedNodeIds]);

  const displayEdges = React.useMemo(() => {
    const hiddenNodeIds = new Set(nodes.filter(n => n.hidden).map(n => n.id));
    const allNodeIds = new Set(nodes.map(n => n.id));
    
    return edges.filter(edge => allNodeIds.has(edge.source) && allNodeIds.has(edge.target)).map(edge => {
      const isHidden = hiddenNodeIds.has(edge.source) || hiddenNodeIds.has(edge.target);
      const isConnected = connectedEdgeIds.size === 0 || connectedEdgeIds.has(edge.id);
      
      return {
        ...edge,
        hidden: isHidden,
        style: {
          ...edge.style,
          opacity: isConnected ? 1 : 0.3,
          strokeWidth: isConnected ? 4 : 1,
          stroke: isConnected ? '#eab308' : '#b1b1b7',
          transition: 'all 0.2s ease',
        }
      };
    });
  }, [edges, connectedEdgeIds, nodes]);

  const handleSavePreset = async () => {
    if (!presetName.trim()) return;

    const presetNodes = nodes.filter(n => connectedNodeIds.has(n.id));
    const presetEdges = edges.filter(e => connectedEdgeIds.has(e.id));

    if (presetNodes.length === 0) return;

    const minX = Math.min(...presetNodes.map(n => n.position.x));
    const minY = Math.min(...presetNodes.map(n => n.position.y));

      const normalizedNodes = presetNodes.map(n => ({
        ...n,
        position: { x: n.position.x - minX, y: n.position.y - minY },
        width: n.width || n.measured?.width,
        height: n.height || n.measured?.height,
        selected: false,
      }));

    const presetId = uuidv4();
    const presetData = {
      id: presetId,
      name: presetName.trim(),
      nodes: JSON.stringify(normalizedNodes),
      edges: JSON.stringify(presetEdges),
      creatorId: auth.currentUser?.uid || 'anonymous',
      createdAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'presets', presetId), presetData);
      setPresetName(''); // Clear input after saving
      import('../utils/scoreUtils').then(({ addScore }) => {
        addScore(5, '保存预设');
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `presets/${presetId}`);
    }
  };

  const handleApplyPreset = async (preset: any) => {
    if (!reactFlowInstance) return;
    
    const position = reactFlowInstance.screenToFlowPosition({
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
    });

    const presetNodes = JSON.parse(preset.nodes);
    const presetEdges = JSON.parse(preset.edges);

    const idMap = new Map<string, string>();
    const groupId = uuidv4();
    
    let maxX = 0;
    let maxY = 0;

    const newNodes = presetNodes.map((n: any) => {
      const newId = uuidv4();
      idMap.set(n.id, newId);
      
      const nodeWidth = n.width || 200;
      const nodeHeight = n.height || 100;
      if (n.position.x + nodeWidth > maxX) maxX = n.position.x + nodeWidth;
      if (n.position.y + nodeHeight > maxY) maxY = n.position.y + nodeHeight;

      return {
        ...n,
        id: newId,
        position: {
          x: n.position.x + 20,
          y: n.position.y + 50,
        },
        parentId: groupId,
        selected: false,
      };
    });

    const groupNode = {
      id: groupId,
      type: 'presetGroup',
      position,
      data: { 
        label: preset.name,
        expandedWidth: maxX + 40,
        expandedHeight: maxY + 70,
      },
      style: { width: maxX + 40, height: maxY + 70 },
      selected: false,
    };

    const allNewNodes = [groupNode, ...newNodes];

    const newEdges = presetEdges.map((e: any) => ({
      ...e,
      id: uuidv4(),
      source: idMap.get(e.source) || e.source,
      target: idMap.get(e.target) || e.target,
      selected: false,
    }));

    const batch = writeBatch(db);
    allNewNodes.forEach((n: any) => {
      const nodeRef = doc(db, 'nodes', n.id);
      const nodeData: any = {
        id: n.id,
        projectId: id,
        type: n.type,
        positionX: n.position.x,
        positionY: n.position.y,
        data: JSON.stringify(n.data),
      };
      if (n.width) nodeData.width = n.width;
      if (n.height) nodeData.height = n.height;
      if (n.parentId) nodeData.data = JSON.stringify({ ...n.data, parentId: n.parentId, extent: n.extent });
      if (n.style) nodeData.data = JSON.stringify({ ...JSON.parse(nodeData.data), style: n.style });
      batch.set(nodeRef, nodeData);
    });
    newEdges.forEach((e: any) => {
      const edgeRef = doc(db, 'edges', e.id);
      const edgeData: any = {
        id: e.id,
        projectId: id,
        source: e.source,
        target: e.target,
      };
      if (e.sourceHandle) edgeData.sourceHandle = e.sourceHandle;
      if (e.targetHandle) edgeData.targetHandle = e.targetHandle;
      batch.set(edgeRef, edgeData);
    });

    try {
      await batch.commit();
      import('../utils/scoreUtils').then(({ addScore }) => {
        addScore(3, '应用预设');
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'batch_preset_apply');
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    try {
      await deleteDoc(doc(db, 'presets', presetId));
      setConfirmDeleteId(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `presets/${presetId}`);
    }
  };

  return (
    <div className="flex flex-col h-screen bg-yellow-50 font-sans">
      <ScorePopup />
      {/* Top Bar */}
      <header className="h-16 border-b-4 border-black bg-white flex items-center justify-between px-4 shrink-0 z-10">
        <div className="flex items-center gap-4">
          <Button variant="ghost" className="p-2" onClick={() => navigate('/')}>
            <ArrowLeft className="w-6 h-6" />
          </Button>
          <h1 className="text-2xl font-black uppercase tracking-tighter">画布</h1>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 bg-yellow-100 px-3 py-1 rounded-full border-2 border-black font-black text-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
            <span className="text-yellow-600">⭐</span> {score}
          </div>
          <Button 
            variant={showSettings ? 'primary' : 'secondary'} 
            onClick={() => setShowSettings(!showSettings)}
            className="flex items-center gap-2"
          >
            <Settings className="w-4 h-4" /> 全局设置
            {showSettings ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </Button>
          <Button 
            variant="secondary"
            onClick={() => navigate(`/project/${id}/storyboard`)}
            className="flex items-center gap-2"
          >
            <LayoutDashboard className="w-4 h-4" /> 分镜表
          </Button>
        </div>
      </header>

      {/* Global Settings Panel */}
      {showSettings && (
        <div className="bg-white border-b-4 border-black p-4 shrink-0 shadow-md z-10 flex flex-wrap gap-4 items-end">
          <div className="flex flex-col gap-1">
            <label className="text-sm font-bold uppercase">开头提示词</label>
            <Input 
              value={globalSettings.startText} 
              onChange={e => setGlobalSettings({ startText: e.target.value })} 
              placeholder="例如：电影级光影..."
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-bold uppercase">结尾提示词</label>
            <Input 
              value={globalSettings.endText} 
              onChange={e => setGlobalSettings({ endText: e.target.value })} 
              placeholder="例如：4k, 高清细节"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-bold uppercase">文本模型</label>
            <select 
              className="px-3 py-2 border-2 border-black bg-white text-black focus:outline-none focus:ring-2 focus:ring-yellow-400 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]"
              value={globalSettings.textModel}
              onChange={e => setGlobalSettings({ textModel: e.target.value })}
            >
              <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro</option>
              <option value="gemini-3-flash-preview">Gemini 3 Flash</option>
              <option value="gemini-3.1-flash-lite-preview">Gemini 3.1 Flash Lite</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-bold uppercase">图片模型</label>
            <select 
              className="px-3 py-2 border-2 border-black bg-white text-black focus:outline-none focus:ring-2 focus:ring-yellow-400 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]"
              value={globalSettings.imageModel}
              onChange={e => setGlobalSettings({ imageModel: e.target.value })}
            >
              <option value="gemini-3.1-flash-image-preview">Gemini 3.1 Flash Image</option>
              <option value="gemini-3.1-flash-image-preview-official">🔹 Gemini 3.1 Flash Image (官方)</option>
              <option value="gemini-3-pro-image-preview">Gemini 3 Pro Image</option>
              <option value="gemini-3-pro-image-preview-official">🔹 Gemini 3 Pro Image (官方)</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-bold uppercase">视频模型</label>
            <select 
              className="px-3 py-2 border-2 border-black bg-white text-black focus:outline-none focus:ring-2 focus:ring-yellow-400 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]"
              value={globalSettings.videoModel}
              onChange={e => setGlobalSettings({ videoModel: e.target.value })}
            >
              <option value="veo-3.1-fast-generate-preview">Veo 3.1 Fast Generate</option>
              <option value="veo-3.1-generate-preview">Veo 3.1 Generate (官方)</option>
              <option value="doubao-seedance-2-0-fast-260128">Seedance 2.0 Fast</option>
              <option value="doubao-seedance-2-0-260128">Seedance 2.0</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-bold uppercase">尺寸</label>
            <select 
              className="px-3 py-2 border-2 border-black bg-white text-black focus:outline-none focus:ring-2 focus:ring-yellow-400 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]"
              value={globalSettings.imageSize}
              onChange={e => setGlobalSettings({ imageSize: e.target.value })}
            >
              <option value="512px">512px</option>
              <option value="1K">1K</option>
              <option value="2K">2K</option>
              <option value="4K">4K</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-bold uppercase">宽高比</label>
            <select 
              className="px-3 py-2 border-2 border-black bg-white text-black focus:outline-none focus:ring-2 focus:ring-yellow-400 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]"
              value={globalSettings.aspectRatio}
              onChange={e => setGlobalSettings({ aspectRatio: e.target.value })}
            >
              <option value="default">默认</option>
              <option value="16:9">16:9</option>
              <option value="9:16">9:16</option>
              <option value="1:1">1:1</option>
              <option value="4:3">4:3</option>
            </select>
          </div>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* Left Sidebar - Node Palette */}
        <aside className="w-48 border-r-4 border-black bg-white p-4 flex flex-col gap-4 overflow-y-auto shrink-0 z-10">
          <h2 className="font-black text-xl uppercase tracking-tighter mb-2">节点</h2>
          
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div
                className="border-2 border-black p-1 text-[10px] bg-yellow-100 cursor-pointer hover:bg-yellow-200 transition-colors flex flex-col items-center justify-center gap-1 font-bold text-center h-12"
                onDragStart={(e) => e.dataTransfer.setData('application/reactflow', 'aiTextGen')}
                onClick={() => onAddNodeClick('aiTextGen')}
                draggable
              >
                <Type className="w-3 h-3" /> 文本AI
              </div>
              <div
                className="border-2 border-black p-1 text-[10px] bg-yellow-100 cursor-pointer hover:bg-yellow-200 transition-colors flex flex-col items-center justify-center gap-1 font-bold text-center h-12"
                onDragStart={(e) => e.dataTransfer.setData('application/reactflow', 'aiImageGen')}
                onClick={() => onAddNodeClick('aiImageGen')}
                draggable
              >
                <ImageIcon className="w-3 h-3" /> 图片AI
              </div>
              <div
                className="border-2 border-black p-1 text-[10px] bg-yellow-100 cursor-pointer hover:bg-yellow-200 transition-colors flex flex-col items-center justify-center gap-1 font-bold text-center h-12 col-span-2"
                onDragStart={(e) => e.dataTransfer.setData('application/reactflow', 'aiVideoGen')}
                onClick={() => onAddNodeClick('aiVideoGen')}
                draggable
              >
                <Video className="w-3 h-3" /> 视频AI
              </div>
              
              <div
                className="border-2 border-black p-1 text-[10px] bg-purple-200 cursor-pointer hover:bg-purple-300 transition-colors flex flex-col items-center justify-center gap-1 font-bold text-center h-12 col-span-2"
                onDragStart={(e) => e.dataTransfer.setData('application/reactflow', 'agentNode')}
                onClick={() => onAddNodeClick('agentNode')}
                draggable
              >
                <Bot className="w-3 h-3" /> Agent
              </div>
              
              <div
                className="border-2 border-black p-1 text-[10px] bg-gray-100 cursor-pointer hover:bg-gray-200 transition-colors flex flex-col items-center justify-center gap-1 font-bold text-center h-12"
                onDragStart={(e) => e.dataTransfer.setData('application/reactflow', 'textDisplay')}
                onClick={() => onAddNodeClick('textDisplay')}
                draggable
              >
                <Type className="w-3 h-3" /> 文本
              </div>
              <div
                className="border-2 border-black p-1 text-[10px] bg-gray-100 cursor-pointer hover:bg-gray-200 transition-colors flex flex-col items-center justify-center gap-1 font-bold text-center h-12"
                onDragStart={(e) => e.dataTransfer.setData('application/reactflow', 'imageDisplay')}
                onClick={() => onAddNodeClick('imageDisplay')}
                draggable
              >
                <ImageIcon className="w-3 h-3" /> 图片
              </div>
              <div
                className="border-2 border-black p-1 text-[10px] bg-gray-100 cursor-pointer hover:bg-gray-200 transition-colors flex flex-col items-center justify-center gap-1 font-bold text-center h-12 col-span-2"
                onDragStart={(e) => e.dataTransfer.setData('application/reactflow', 'videoDisplay')}
                onClick={() => onAddNodeClick('videoDisplay')}
                draggable
              >
                <Video className="w-3 h-3" /> 视频
              </div>
            </div>
          </div>

          <div className="space-y-2 mt-2 flex-1 overflow-y-auto flex flex-col">
            <h3 className="font-bold text-sm text-gray-500 uppercase sticky top-0 bg-white py-1 z-10">预设</h3>
            
            {connectedNodeIds.size > 0 && (
              <div className="mb-2 p-2 bg-yellow-100 border-2 border-black flex flex-col gap-2">
                <span className="text-xs font-bold">已选 {connectedNodeIds.size} 个节点</span>
                <Input 
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder="预设名称..."
                  className="text-xs p-1 h-7"
                />
                <Button 
                  onClick={handleSavePreset}
                  disabled={!presetName.trim()}
                  className="w-full text-xs h-7 py-0 bg-yellow-400 hover:bg-yellow-500 text-black border-2 border-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]"
                >
                  保存为预设
                </Button>
              </div>
            )}

            {presets.length === 0 ? (
              <div className="text-xs text-gray-400 font-bold">暂无预设</div>
            ) : (
              <div className="flex flex-col gap-2">
                {presets.map(preset => (
                  <div 
                    key={preset.id}
                    className="text-xs border-2 border-black p-2 bg-blue-50 hover:bg-blue-100 cursor-pointer font-bold flex justify-between items-center group"
                    onClick={() => handleApplyPreset(preset)}
                  >
                    <span className="truncate">{preset.name}</span>
                    {auth.currentUser?.uid === preset.creatorId && (
                      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        {confirmDeleteId === preset.id ? (
                          <>
                            <button 
                              className="text-red-500 font-bold hover:underline"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeletePreset(preset.id);
                              }}
                            >
                              确认
                            </button>
                            <button 
                              className="text-gray-500 hover:underline"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmDeleteId(null);
                              }}
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button 
                            className="text-red-500 hover:underline"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(preset.id);
                            }}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* Main Canvas Area */}
        <div className="flex-1 h-full relative" ref={reactFlowWrapper}>
          <ReactFlowProvider>
            <ReactFlow
              nodes={displayNodes}
              edges={displayEdges}
              elevateNodesOnSelect={false}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodesDelete={onNodesDelete}
              onEdgesDelete={onEdgesDelete}
              onEdgeClick={onEdgeClick}
              onNodeClick={onNodeClick}
              onConnect={onConnect}
              onInit={setReactFlowInstance}
              onDrop={onDrop}
              onDragOver={onDragOver}
              onNodeDragStop={onNodeDragStop}
              nodeTypes={nodeTypes}
              fitView
              minZoom={0.05}
              maxZoom={5}
              connectionRadius={50}
              connectOnClick={true}
              deleteKeyCode={['Backspace', 'Delete']}
              className="bg-yellow-50"
            >
              <Background color="#000" gap={16} size={2} />
              <Controls position="bottom-left" className="border-2 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] bg-white" />
              <MiniMap position="bottom-left" className="border-2 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] bg-white" nodeColor="#000" maskColor="rgba(0,0,0,0.1)" />
            </ReactFlow>
            
            {/* Storyboard Toggle Button */}
            <div className="absolute bottom-4 right-4 z-50">
              <Button 
                onClick={() => setShowStoryboard(!showStoryboard)}
                className="shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] flex items-center gap-2"
              >
                <LayoutDashboard className="w-5 h-5" />
                {showStoryboard ? '收起分镜表' : '展开分镜表'}
              </Button>
            </div>
          </ReactFlowProvider>
        </div>
        
        {/* Right Sidebar - Mini Storyboard */}
        {showStoryboard && (
          <aside className="w-72 border-l-4 border-black bg-white p-4 flex flex-col gap-4 overflow-y-auto shrink-0 z-10">
            <h2 className="font-black text-xl uppercase tracking-tighter mb-4">分镜表</h2>
            <p className="text-xs text-gray-500 font-medium border-b-2 border-black pb-2">
              从节点拖拽图片/视频并放置到分镜项上。
            </p>
          
          <div className="flex flex-col gap-4">
            {storyboardItems.map(item => (
              <div 
                key={item.id} 
                className="border-2 border-black p-2 bg-gray-50 hover:bg-yellow-100 transition-colors cursor-pointer"
                onClick={() => {
                  if (reactFlowInstance && item.viewportX !== undefined && item.viewportY !== undefined && item.viewportZoom !== undefined) {
                    reactFlowInstance.setViewport({ x: item.viewportX, y: item.viewportY, zoom: item.viewportZoom }, { duration: 800 });
                  }
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={async (e) => {
                  e.preventDefault();
                  const data = e.dataTransfer.getData('text/plain');
                  if (!data) return;

                  let type = '';
                  let url = data;

                  if (data.startsWith('image:')) {
                    type = 'image';
                    url = data.substring(6);
                  } else if (data.startsWith('video:')) {
                    type = 'video';
                    url = data.substring(6);
                  } else if (data.startsWith('data:image')) {
                    type = 'image';
                  } else if (data.startsWith('data:video')) {
                    type = 'video';
                  } else if (data.startsWith('local://video')) {
                    type = 'video';
                  } else if (data.startsWith('local://image')) {
                    type = 'image';
                  }

                  if (type === 'image') {
                    const mediaRef = await saveMedia(url);
                    setDoc(doc(db, 'storyboards', item.id), { imageRef: mediaRef, status: 'done_image' }, { merge: true }).catch(error => handleFirestoreError(error, OperationType.UPDATE, `storyboards/${item.id}`));
                  } else if (type === 'video') {
                    const mediaRef = await saveMedia(url);
                    setDoc(doc(db, 'storyboards', item.id), { videoRef: mediaRef, status: 'done_video' }, { merge: true }).catch(error => handleFirestoreError(error, OperationType.UPDATE, `storyboards/${item.id}`));
                  }
                }}
              >
                <div className="flex justify-between items-center mb-1">
                  <span className="font-black text-sm bg-black text-white px-1">{item.sequence}</span>
                  <span className="text-xs font-bold uppercase">{item.type}</span>
                </div>
                <p className="text-xs font-medium line-clamp-2 mb-2">{item.content}</p>
                
                {item.videoRef ? (
                  <MediaPreview mediaRef={item.videoRef} type="video" className="w-full h-20 object-cover border-2 border-black" />
                ) : item.imageRef ? (
                  <MediaPreview mediaRef={item.imageRef} type="image" className="w-full h-20 object-cover border-2 border-black" />
                ) : (
                  <div className="w-full h-20 border-2 border-dashed border-black flex items-center justify-center text-xs font-bold text-gray-400 uppercase">
                    拖放媒体
                  </div>
                )}
              </div>
            ))}
            {storyboardItems.length === 0 && (
              <div className="text-center text-xs font-bold text-gray-400 mt-4">
                暂无分镜项。请前往分镜表页面解析剧本。
              </div>
            )}
          </div>
        </aside>
        )}
      </div>
      <ImageEditor />
    </div>
  );
}
