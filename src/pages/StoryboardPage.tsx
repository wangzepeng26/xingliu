import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { db } from '../firebase';
import { collection, query, where, onSnapshot, doc, setDoc, writeBatch, deleteDoc } from 'firebase/firestore';
import { Button, Textarea } from '../components/ui';
import { ArrowLeft, Wand2, Image as ImageIcon, Video, Trash2, Upload, Trash } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import MediaPreview from '../components/MediaPreview';
import { handleFirestoreError, OperationType } from '../utils/errorHandling';
import { useStore } from '../store/useStore';
import ScorePopup from '../components/ScorePopup';

interface StoryboardItem {
  id: string;
  projectId: string;
  sequence: number;
  type: 'scene' | 'action' | 'dialogue' | 'transition';
  content: string;
  status: 'pending_image' | 'done_image' | 'pending_video' | 'done_video' | 'disabled';
  imageRef?: string;
  videoRef?: string;
  character?: string;
}

export default function StoryboardPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { score } = useStore();
  const [scriptText, setScriptText] = useState('');
  const [items, setItems] = useState<StoryboardItem[]>([]);
  const [modalType, setModalType] = useState<'parse' | 'import' | 'clear' | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [presetPrompt, setPresetPrompt] = useState(`请将以下剧本解析为分镜表，并返回 JSON 数组。
每个对象包含以下字段：
- type: "scene" | "action" | "dialogue" | "transition"
- content: 文本内容
- character: 角色名（仅当 type 为 dialogue 时需要）

格式要求：
1. 场景标题 (scene)：全大写，顶头写。结构：场号. 室内/室外(INT./EXT.) 地点 时间。
2. 动作与场景描写 (action)：左对齐，不需缩进，字型正常。描述镜头看到的画面、人物动作和声音。角色第一次出现时，名字通常用全大写。
3. 对话 (dialogue)：人物姓名居中，全大写；内容在名字下方，左侧有明确缩进；状态指示在括号内注明。
4. 转场 (transition)：全大写，靠右对齐（如：FADE IN:, CUT TO:, FADE OUT.）。

返回的 JSON 格式示例：
[
  { "type": "scene", "content": "1. INT. 咖啡馆 - 白天" },
  { "type": "action", "content": "约翰坐在桌前。" },
  { "type": "dialogue", "character": "约翰", "content": "(叹气)\\n我真不敢相信。" },
  { "type": "transition", "content": "CUT TO:" }
]`);

  useEffect(() => {
    if (!id) return;
    const projectRef = doc(db, 'projects', id);
    const unsubscribeProject = onSnapshot(projectRef, (docSnap) => {
      if (docSnap.exists() && docSnap.data().storyboardPrompt) {
        setPresetPrompt(docSnap.data().storyboardPrompt);
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, `projects/${id}`);
    });

    const q = query(collection(db, 'storyboards'), where('projectId', '==', id));
    const unsubscribeItems = onSnapshot(q, (snapshot) => {
      const loadedItems = snapshot.docs.map(doc => doc.data() as StoryboardItem);
      loadedItems.sort((a, b) => a.sequence - b.sequence);
      setItems(loadedItems);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'storyboards');
    });

    return () => {
      unsubscribeProject();
      unsubscribeItems();
    };
  }, [id]);

  const handleParseScript = async () => {
    if (!scriptText.trim() || !id) return;
    setIsParsing(true);
    try {
      // Save prompt to cloud
      try {
        await setDoc(doc(db, 'projects', id), { storyboardPrompt: presetPrompt }, { merge: true });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `projects/${id}`);
      }

      const response = await fetch('/api/generate-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: scriptText,
          systemInstruction: presetPrompt,
          model: 'gemini-3-flash-preview',
        })
      });

      if (!response.ok) {
        let errorMsg = 'Failed to parse script';
        try {
          const errData = await response.json();
          if (errData.error) errorMsg = errData.error;
        } catch (e) {}
        throw new Error(errorMsg);
      }

      const data = await response.json();
      let jsonStr = data.text;
      
      // Extract JSON array from markdown if necessary
      const match = jsonStr.match(/\[[\s\S]*\]/);
      if (match) {
        jsonStr = match[0];
      }

      let parsedItems;
      try {
        parsedItems = JSON.parse(jsonStr);
      } catch (e) {
        throw new Error('AI 返回的数据格式不正确，无法解析为 JSON。');
      }

      const batch = writeBatch(db);
      let seq = items.length > 0 ? Math.max(...items.map(i => i.sequence)) + 1 : 1;

      for (const item of parsedItems) {
        const newItemId = uuidv4();
        const type = ['scene', 'action', 'dialogue', 'transition'].includes(item.type) ? item.type : 'action';
        const content = String(item.content || '').substring(0, 9999);
        const itemData: any = {
          id: newItemId,
          projectId: id,
          sequence: seq++,
          type,
          content,
          status: 'pending_image',
        };
        if (item.character) {
          itemData.character = String(item.character).substring(0, 99);
        }
        batch.set(doc(db, 'storyboards', newItemId), itemData);
      }

      try {
        await batch.commit();
        import('../utils/scoreUtils').then(({ addScore }) => {
          addScore(20, 'AI 解析剧本');
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, 'storyboards');
      }
      setModalType(null);
      setScriptText('');
    } catch (error: any) {
      console.error('Error parsing script:', error);
      alert(`解析剧本失败: ${error.message || '未知错误'}`);
    } finally {
      setIsParsing(false);
    }
  };

  const handleImport = async () => {
    if (!scriptText.trim() || !id) return;
    const lines = scriptText.split('\n').map(line => line.trim()).filter(line => line.length > 0);
    const batch = writeBatch(db);
    let seq = items.length > 0 ? Math.max(...items.map(i => i.sequence)) + 1 : 1;

    lines.forEach(line => {
      const newItemId = uuidv4();
      batch.set(doc(db, 'storyboards', newItemId), {
        id: newItemId,
        projectId: id,
        sequence: seq++,
        type: 'action',
        content: line.substring(0, 9999),
        status: 'pending_image',
      });
    });

    try {
      await batch.commit();
      import('../utils/scoreUtils').then(({ addScore }) => {
        addScore(5, '导入分镜');
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'storyboards');
    }
    setModalType(null);
    setScriptText('');
  };

  const handleClear = async () => {
    const batch = writeBatch(db);
    items.forEach(item => {
      batch.delete(doc(db, 'storyboards', item.id));
    });
    try {
      await batch.commit();
      import('../utils/scoreUtils').then(({ addScore }) => {
        addScore(1, '清空分镜');
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'storyboards');
    }
    setModalType(null);
  };

  const deleteItem = async (itemId: string) => {
    try {
      await deleteDoc(doc(db, 'storyboards', itemId));
      import('../utils/scoreUtils').then(({ addScore }) => {
        addScore(1, '删除分镜');
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `storyboards/${itemId}`);
    }
  };

  const updateItemStatus = async (itemId: string, status: StoryboardItem['status']) => {
    try {
      await setDoc(doc(db, 'storyboards', itemId), { status }, { merge: true });
      import('../utils/scoreUtils').then(({ addScore }) => {
        addScore(2, '更新状态');
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `storyboards/${itemId}`);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'pending_image': return 'bg-yellow-200';
      case 'done_image': return 'bg-green-200';
      case 'pending_video': return 'bg-orange-200';
      case 'done_video': return 'bg-blue-200';
      case 'disabled': return 'bg-gray-200';
      default: return 'bg-white';
    }
  };

  return (
    <div className="min-h-screen bg-yellow-50 font-sans flex flex-col">
      <ScorePopup />
      <header className="h-16 border-b-4 border-black bg-white flex items-center justify-between px-4 shrink-0 z-10">
        <div className="flex items-center gap-4">
          <Button variant="ghost" className="p-2" onClick={() => navigate(`/project/${id}`)}>
            <ArrowLeft className="w-6 h-6" />
          </Button>
          <h1 className="text-2xl font-black uppercase tracking-tighter">分镜表</h1>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 bg-yellow-100 px-3 py-1 rounded-full border-2 border-black font-black text-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
            <span className="text-yellow-600">⭐</span> {score}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => setModalType('parse')} className="flex items-center gap-2">
              <Wand2 className="w-4 h-4" /> 智能解析剧本
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setModalType('import')} className="flex items-center gap-2">
              <Upload className="w-4 h-4" /> 批量导入
            </Button>
            <Button size="sm" variant="danger" onClick={() => setModalType('clear')} className="flex items-center gap-2">
              <Trash className="w-4 h-4" /> 清空分镜表
            </Button>
          </div>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        {/* Main Area - Storyboard Items */}
        <main className="flex-1 p-8 overflow-y-auto bg-gray-100">
          <div className="max-w-4xl mx-auto space-y-4">
            {items.map((item) => (
              <div 
                key={item.id} 
                className={`border-4 border-black p-4 flex gap-4 shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] ${getStatusColor(item.status)}`}
              >
                <div className="w-12 h-12 bg-black text-white font-black flex items-center justify-center text-xl shrink-0">
                  {item.sequence}
                </div>
                
                <div className="flex-1 flex flex-col gap-2">
                  <div className="flex justify-between items-start">
                    <span className="font-black uppercase text-xs px-2 py-1 border-2 border-black bg-white">
                      {item.type}
                    </span>
                    <div className="flex gap-2">
                      <select 
                        className="text-xs font-bold border-2 border-black p-1 focus:outline-none"
                        value={item.status}
                        onChange={(e) => updateItemStatus(item.id, e.target.value as any)}
                      >
                        <option value="pending_image">待生成图片</option>
                        <option value="done_image">已完成图片</option>
                        <option value="pending_video">待生成视频</option>
                        <option value="done_video">已完成视频</option>
                        <option value="disabled">已禁用</option>
                      </select>
                      <Button variant="danger" className="p-1" onClick={() => deleteItem(item.id)}>
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                  
                  {item.type === 'dialogue' && (
                    <div className="font-black text-lg text-center uppercase">{item.character}</div>
                  )}
                  <div className={`text-lg font-medium whitespace-pre-wrap
                    ${item.type === 'dialogue' ? 'pl-16' : ''}
                    ${item.type === 'transition' ? 'text-right uppercase font-black' : ''}
                    ${item.type === 'scene' ? 'uppercase font-black text-xl' : ''}
                  `}>
                    {item.content}
                  </div>
                </div>

                {/* Media Placeholder */}
                <div className="w-48 h-32 border-2 border-black bg-white flex flex-col items-center justify-center shrink-0 relative group">
                  {item.videoRef ? (
                    <MediaPreview mediaRef={item.videoRef} type="video" className="w-full h-full object-cover" />
                  ) : item.imageRef ? (
                    <MediaPreview mediaRef={item.imageRef} type="image" className="w-full h-full object-cover" />
                  ) : (
                    <>
                      {item.status.includes('video') ? <Video className="w-8 h-8 text-gray-300" /> : <ImageIcon className="w-8 h-8 text-gray-300" />}
                      <span className="text-xs font-bold text-gray-400 mt-2 uppercase">无媒体</span>
                    </>
                  )}
                </div>
              </div>
            ))}
            {items.length === 0 && (
              <div className="text-center text-gray-500 font-bold text-xl mt-20">
                暂无分镜项。请粘贴剧本以生成！
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Modals */}
      {modalType && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white border-4 border-black p-6 w-[600px] shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-2xl font-black uppercase">
              {modalType === 'parse' && '智能解析剧本'}
              {modalType === 'import' && '批量导入分镜'}
              {modalType === 'clear' && '清空分镜表'}
            </h2>
            
            {modalType === 'clear' ? (
              <p className="font-bold">确定要清空所有分镜吗？此操作不可撤销。</p>
            ) : (
              <>
                {modalType === 'parse' && (
                  <div className="flex flex-col gap-2">
                    <label className="font-bold text-sm">预设提示词 (可编辑，将保存至云端)</label>
                    <Textarea 
                      className="min-h-[150px] text-xs font-mono"
                      value={presetPrompt}
                      onChange={(e) => setPresetPrompt(e.target.value)}
                    />
                  </div>
                )}
                <div className="flex flex-col gap-2">
                  <label className="font-bold text-sm">{modalType === 'parse' ? '剧本内容' : '分镜内容 (每行一个)'}</label>
                  <Textarea 
                    className="min-h-[200px] text-sm"
                    placeholder={modalType === 'parse' ? "在此粘贴剧本..." : "每行一个分镜内容..."}
                    value={scriptText}
                    onChange={(e) => setScriptText(e.target.value)}
                  />
                </div>
              </>
            )}

            <div className="flex justify-end gap-2 mt-4">
              <Button variant="ghost" onClick={() => { setModalType(null); setScriptText(''); }}>取消</Button>
              <Button 
                variant={modalType === 'clear' ? 'danger' : 'primary'} 
                onClick={() => {
                  if (modalType === 'parse') handleParseScript();
                  else if (modalType === 'import') handleImport();
                  else if (modalType === 'clear') handleClear();
                }}
                disabled={isParsing}
              >
                {isParsing ? '处理中...' : '确定'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
