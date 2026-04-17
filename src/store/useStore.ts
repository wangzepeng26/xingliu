import { create } from 'zustand';
import { Node, Edge } from '@xyflow/react';

interface AppState {
  user: any | null;
  setUser: (user: any | null) => void;
  score: number;
  setScore: (score: number) => void;
  currentProjectId: string | null;
  setCurrentProjectId: (id: string | null) => void;
  
  // Local state for canvas before syncing to Firebase
  nodes: Node[];
  edges: Edge[];
  setNodes: (nodes: Node[]) => void;
  setEdges: (edges: Edge[]) => void;
  
  // Global settings
  globalSettings: {
    startText: string;
    endText: string;
    textModel: string;
    imageModel: string;
    videoModel: string;
    aspectRatio: string;
    imageSize: string;
  };
  setGlobalSettings: (settings: Partial<AppState['globalSettings']>) => void;
}

export const useStore = create<AppState>((set) => ({
  user: null,
  setUser: (user) => set({ user }),
  score: 0,
  setScore: (score) => set({ score }),
  currentProjectId: null,
  setCurrentProjectId: (id) => set({ currentProjectId: id }),
  
  nodes: [],
  edges: [],
  setNodes: (nodes) => set({ nodes }),
  setEdges: (edges) => set({ edges }),
  
  globalSettings: {
    startText: '',
    endText: '',
    textModel: 'gemini-3.1-pro-preview',
    imageModel: 'gemini-3.1-flash-image-preview',
    videoModel: 'doubao-seedance-2-0-fast-260128',
    aspectRatio: '16:9',
    imageSize: '1K',
  },
  setGlobalSettings: (settings) => set((state) => ({
    globalSettings: { ...state.globalSettings, ...settings }
  })),
}));
