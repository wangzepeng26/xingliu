import { doc, updateDoc, increment } from 'firebase/firestore';
import { db, auth } from '../firebase';
import { useStore } from '../store/useStore';
import { handleFirestoreError, OperationType } from './errorHandling';

export const addScore = async (points: number, reason: string, x?: number, y?: number) => {
  const user = auth.currentUser;
  if (!user) return;

  // Update local store
  const currentScore = useStore.getState().score;
  useStore.getState().setScore(currentScore + points);

  // Dispatch event for UI popup
  window.dispatchEvent(new CustomEvent('score-added', { 
    detail: { points, reason, x, y } 
  }));

  // Update Firestore
  try {
    const userRef = doc(db, 'users', user.uid);
    await updateDoc(userRef, {
      score: increment(points)
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${user.uid}`);
  }
};
