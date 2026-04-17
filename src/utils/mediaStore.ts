import { get, set, del } from 'idb-keyval';
import { v4 as uuidv4 } from 'uuid';
import { ref, uploadString, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { storage } from '../firebase';

let firebaseStorageEnabled = true;

export const saveMedia = async (data: string | Blob, isVideo = false): Promise<string> => {
  if (!data) return '';
  
  if (typeof data === 'string') {
    if (data.startsWith('http')) return data;
    
    if (data.startsWith('data:')) {
      const type = data.startsWith('data:video') ? 'video' : 'image';
      const uniqueId = uuidv4();
      const extension = type === 'video' ? 'mp4' : 'jpeg';
      const path = `media/${type}-${uniqueId}.${extension}`;
      
      const saveToIDB = async () => {
        const localRef = `local://${uniqueId}`;
        await set(localRef, { data: data, createdAt: Date.now() });
        return localRef;
      };

      if (!firebaseStorageEnabled) return saveToIDB();

      const storageRef = ref(storage, path);
      
      try {
        const uploadPromise = uploadString(storageRef, data, 'data_url');
        const timeoutPromise = new Promise((_, reject) => 
          setTimeout(() => reject(new Error('Firebase Storage upload timeout')), 3000)
        );
        await Promise.race([uploadPromise, timeoutPromise]);
        const downloadURL = await getDownloadURL(storageRef);
        await set(downloadURL, { data: data, createdAt: Date.now() });
        return downloadURL;
      } catch (error: any) {
        console.warn('Firebase Storage upload failed, falling back to local IDB:', error);
        if (error.message?.includes('timeout') || error.message?.includes('retry-limit-exceeded') || error.message?.includes('unauthorized')) {
          firebaseStorageEnabled = false;
        }
        return saveToIDB();
      }
    }
    return data;
  } else {
    // Handle Blob
    const type = isVideo ? 'video' : 'image';
    const uniqueId = uuidv4();
    const extension = isVideo ? 'mp4' : 'jpeg';
    const path = `media/${type}-${uniqueId}.${extension}`;
    
    const saveToIDB = async () => {
      const localRef = `local://${uniqueId}`;
      await set(localRef, { data: data, isBlob: true, createdAt: Date.now() });
      return localRef;
    };

    if (!firebaseStorageEnabled) return saveToIDB();

    const storageRef = ref(storage, path);
    
    try {
      const uploadPromise = uploadBytes(storageRef, data);
      const timeoutPromise = new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Firebase Storage upload timeout')), 3000)
      );
      await Promise.race([uploadPromise, timeoutPromise]);
      const downloadURL = await getDownloadURL(storageRef);
      
      // Cache Blob directly in IDB
      await set(downloadURL, { data: data, isBlob: true, createdAt: Date.now() });
      
      return downloadURL;
    } catch (error: any) {
      console.warn('Firebase Storage blob upload failed, falling back to local IDB:', error);
      if (error.message?.includes('timeout') || error.message?.includes('retry-limit-exceeded') || error.message?.includes('unauthorized')) {
        firebaseStorageEnabled = false;
      }
      return saveToIDB();
    }
  }
};

export const loadMedia = async (reference: string): Promise<string> => {
  if (!reference) return '';
  
  if (reference.startsWith('http')) {
    // Try to load from IDB cache first
    try {
      const idbData: any = await get(reference);
      if (idbData && idbData.data) {
        if (idbData.isBlob || idbData.data instanceof Blob) {
          return URL.createObjectURL(idbData.data);
        }
        return idbData.data;
      }
      
      // If not in cache and it's a Firebase Storage URL, fetch and cache it
      if (reference.includes('firebasestorage.googleapis.com')) {
        let response;
        try {
          response = await fetch(reference);
        } catch (fetchError) {
          console.warn('Direct fetch failed, trying proxy...', fetchError);
          const isVideo = reference.includes('%2Fvideo-') || reference.includes('.mp4');
          const proxyUrl = isVideo ? `/api/video-proxy?b64url=${btoa(reference)}` : `/api/proxy-image?url=${encodeURIComponent(reference)}`;
          response = await fetch(proxyUrl);
        }
        
        if (response && response.ok) {
          const blob = await response.blob();
          
          // Cache Blob directly in IDB for future use
          await set(reference, { data: blob, isBlob: true, createdAt: Date.now() });
          return URL.createObjectURL(blob);
        }
      }
    } catch (e) {
      console.warn('Failed to load or cache media from IDB:', e);
    }
    return reference;
  }
  
  // Fallback for old local:// references
  if (reference.startsWith('local://')) {
    try {
      const idbData: any = await get(reference);
      if (idbData && idbData.data) {
        if (idbData.isBlob || idbData.data instanceof Blob) {
          return URL.createObjectURL(idbData.data);
        }
        return idbData.data;
      }
    } catch (e) {
      console.warn('Failed to load local reference from IDB:', e);
    }
  }
  
  return reference;
};

export const deleteMedia = async (reference: string): Promise<void> => {
  if (!reference) return;
  
  // Delete from IDB cache
  await del(reference);
  
  if (reference.startsWith('http') && reference.includes('firebasestorage.googleapis.com')) {
    try {
      const storageRef = ref(storage, reference);
      await deleteObject(storageRef);
    } catch (e) {
      console.warn('Error deleting media from Firebase Storage:', e);
    }
  }
};
