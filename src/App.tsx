/// <reference types="vite/client" />
import React, { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, useNavigate } from 'react-router-dom';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { auth, googleProvider, db } from './firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { useStore } from './store/useStore';
import { Button } from './components/ui';
import { handleFirestoreError, OperationType } from './utils/errorHandling';

import { Sparkles, Key } from 'lucide-react';

// Pages
import Home from './pages/Home';
import CanvasPage from './pages/CanvasPage';
import StoryboardPage from './pages/StoryboardPage';

// Declare window.aistudio
declare global {
  interface Window {
    aistudio?: {
      hasSelectedApiKey: () => Promise<boolean>;
      openSelectKey: () => Promise<void>;
    };
  }
}

function ApiKeyGuard({ children }: { children: React.ReactNode }) {
  const [hasKey, setHasKey] = useState<boolean | null>(null);

  useEffect(() => {
    const checkKey = async () => {
      if (window.aistudio && window.aistudio.hasSelectedApiKey) {
        try {
          const selected = await window.aistudio.hasSelectedApiKey();
          setHasKey(selected);
        } catch (e) {
          setHasKey(false);
        }
      } else {
        // If not in AI Studio environment, assume true
        setHasKey(true);
      }
    };
    checkKey();
  }, []);

  const handleSelectKey = async () => {
    if (window.aistudio && window.aistudio.openSelectKey) {
      try {
        await window.aistudio.openSelectKey();
        // Assume success to avoid race condition
        setHasKey(true);
      } catch (e) {
        console.error("Failed to open select key dialog", e);
      }
    }
  };

  if (hasKey === null) {
    return <div className="min-h-screen flex items-center justify-center bg-yellow-50 font-bold text-2xl">检查 API Key...</div>;
  }

  if (!hasKey) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-yellow-400">
        <div className="bg-white p-8 border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] max-w-md w-full text-center">
          <h1 className="text-3xl font-black mb-6 uppercase tracking-tighter flex items-center justify-center gap-4">
            <Key className="w-8 h-8" />
            需要 API Key
          </h1>
          <p className="mb-4 font-medium text-left">
            本项目使用了高级视频和图像生成模型 (Veo / Imagen / Pro)，需要您选择一个已启用结算的 Google Cloud 项目的 API Key。
          </p>
          <p className="mb-8 text-sm text-gray-600 text-left">
            如果您遇到 403 错误，通常是因为您的 GCP 项目未绑定信用卡（未启用结算）。请点击下方按钮选择或创建一个符合要求的 API Key。
          </p>
          <Button 
            className="w-full text-lg py-4"
            onClick={handleSelectKey}
          >
            选择 API Key
          </Button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

function AuthGuard({ children }: { children: React.ReactNode }) {
  const { user, setUser } = useStore();
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (currentUser) {
        // Check if email is allowed
        const allowedEmailsStr = import.meta.env.VITE_ALLOWED_EMAILS;
        if (allowedEmailsStr && currentUser.email) {
          const allowedEmails = allowedEmailsStr.split(',').map((e: string) => e.trim().toLowerCase());
          if (!allowedEmails.includes(currentUser.email.toLowerCase())) {
            await signOut(auth);
            setErrorMsg('您的账号没有权限访问此系统。');
            setUser(null);
            setLoading(false);
            return;
          }
        }

        try {
          const userDoc = await getDoc(doc(db, 'users', currentUser.uid));
          if (!userDoc.exists()) {
            await setDoc(doc(db, 'users', currentUser.uid), {
              uid: currentUser.uid,
              email: currentUser.email || '',
              name: currentUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : 'User'),
              role: 'user',
              createdAt: new Date(),
              score: 0,
            });
            useStore.getState().setScore(0);
          } else {
            const data = userDoc.data();
            useStore.getState().setScore(data.score || 0);
          }
          setErrorMsg(null);
          setUser(currentUser);
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, `users/${currentUser.uid}`);
        }
      } else {
        setUser(null);
      }
      setLoading(false);
    });
    return unsubscribe;
  }, [setUser]);

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center bg-yellow-50 font-bold text-2xl">加载中...</div>;
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-yellow-400">
        <div className="bg-white p-8 border-4 border-black shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] max-w-md w-full text-center">
          <h1 className="text-5xl font-black mb-6 uppercase tracking-tighter flex items-center justify-center gap-4">
            <Sparkles className="w-10 h-10 text-yellow-500 fill-yellow-500" />
            星流
          </h1>
          <p className="mb-8 font-medium">登录以访问您的项目并开始协作。</p>
          {errorMsg && (
            <div className="mb-6 p-4 bg-red-100 border-2 border-red-500 text-red-700 font-bold">
              {errorMsg}
            </div>
          )}
          <Button 
            className="w-full text-lg py-4"
            onClick={() => signInWithPopup(auth, googleProvider)}
          >
            使用 Google 账号登录
          </Button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <BrowserRouter>
      <ApiKeyGuard>
        <AuthGuard>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/project/:id" element={<CanvasPage />} />
            <Route path="/project/:id/storyboard" element={<StoryboardPage />} />
          </Routes>
        </AuthGuard>
      </ApiKeyGuard>
    </BrowserRouter>
  );
}
