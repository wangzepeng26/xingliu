import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, query, onSnapshot, serverTimestamp, deleteDoc, doc, setDoc } from 'firebase/firestore';
import { db, auth } from '../firebase';
import { Button, Input, Card } from '../components/ui';
import { Plus, Trash2, Film, Edit3, Sparkles } from 'lucide-react';
import { handleFirestoreError, OperationType } from '../utils/errorHandling';
import { useStore } from '../store/useStore';
import ScorePopup from '../components/ScorePopup';

export default function Home() {
  const [projects, setProjects] = useState<any[]>([]);
  const [newProjectName, setNewProjectName] = useState('');
  const navigate = useNavigate();
  const { score } = useStore();

  useEffect(() => {
    const q = query(collection(db, 'projects'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const projData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setProjects(projData);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'projects');
    });
    return unsubscribe;
  }, []);

  const createProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim() || !auth.currentUser) return;

    try {
      const newDocRef = doc(collection(db, 'projects'));
      await setDoc(newDocRef, {
        id: newDocRef.id,
        name: newProjectName,
        script: '',
        ownerId: auth.currentUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewProjectName('');
      navigate(`/project/${newDocRef.id}`);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'projects');
    }
  };

  const deleteProject = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'projects', id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `projects/${id}`);
    }
  };

  return (
    <div className="min-h-screen bg-yellow-50 p-8 font-sans flex flex-col">
      <ScorePopup />
      <div className="max-w-6xl mx-auto flex-1 w-full">
        <header className="flex justify-between items-center mb-12 border-b-4 border-black pb-6">
          <h1 className="text-5xl font-black uppercase tracking-tighter flex items-center gap-4">
            <Sparkles className="w-12 h-12 text-yellow-500 fill-yellow-500" />
            星流
          </h1>
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 bg-yellow-100 px-3 py-1 rounded-full border-2 border-black font-black text-lg shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
              <span className="text-yellow-600">⭐</span> {score}
            </div>
            <span className="font-bold border-2 border-black px-4 py-2 bg-white shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
              {auth.currentUser?.displayName}
            </span>
            <Button variant="danger" onClick={() => auth.signOut()}>退出登录</Button>
          </div>
        </header>

        <form onSubmit={createProject} className="flex gap-4 mb-12">
          <Input 
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            placeholder="新项目名称..."
            className="flex-1 text-xl py-4"
          />
          <Button type="submit" className="text-xl px-8 flex items-center gap-2">
            <Plus /> 创建
          </Button>
        </form>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
          {projects.map(project => (
            <Card key={project.id} className="flex flex-col justify-between group hover:-translate-y-2 transition-transform">
              <div>
                <h2 className="text-2xl font-bold mb-2 truncate">{project.name}</h2>
                <p className="text-gray-600 font-medium mb-6 text-sm">
                  创建时间：{project.createdAt?.toDate().toLocaleDateString()}
                </p>
              </div>
              <div className="flex gap-2">
                <Button 
                  className="flex-1 flex justify-center items-center gap-2"
                  onClick={() => navigate(`/project/${project.id}`)}
                >
                  <Edit3 className="w-4 h-4" /> 画布
                </Button>
                <Button 
                  variant="secondary"
                  className="flex-1 flex justify-center items-center gap-2"
                  onClick={() => navigate(`/project/${project.id}/storyboard`)}
                >
                  <Film className="w-4 h-4" /> 分镜表
                </Button>
                {project.ownerId === auth.currentUser?.uid && (
                  <Button variant="danger" onClick={() => deleteProject(project.id)}>
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      </div>

      <div className="mt-12 text-center text-gray-500 font-bold text-sm shrink-0">
        v0.16
      </div>
    </div>
  );
}
