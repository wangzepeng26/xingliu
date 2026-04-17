import { doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { handleFirestoreError, OperationType } from './errorHandling';

const debounceTimers: Record<string, NodeJS.Timeout> = {};

export const debouncedUpdateNodeData = (nodeId: string, updatedData: any) => {
  if (debounceTimers[nodeId]) {
    clearTimeout(debounceTimers[nodeId]);
  }
  
  debounceTimers[nodeId] = setTimeout(() => {
    setDoc(doc(db, 'nodes', nodeId), { data: JSON.stringify(updatedData) }, { merge: true })
      .catch(error => handleFirestoreError(error, OperationType.UPDATE, `nodes/${nodeId}`));
    delete debounceTimers[nodeId];
  }, 1000); // 1 second debounce
};

export const debouncedUpdateNodePosition = (nodeId: string, positionX: number, positionY: number) => {
  const timerKey = `pos_${nodeId}`;
  if (debounceTimers[timerKey]) {
    clearTimeout(debounceTimers[timerKey]);
  }
  
  debounceTimers[timerKey] = setTimeout(() => {
    setDoc(doc(db, 'nodes', nodeId), { positionX, positionY }, { merge: true })
      .catch(error => handleFirestoreError(error, OperationType.UPDATE, `nodes/${nodeId}`));
    delete debounceTimers[timerKey];
  }, 500); // 500ms debounce for position
};
