import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';

interface ScoreEvent {
  id: string;
  points: number;
  reason: string;
  x: number;
  y: number;
}

export default function ScorePopup() {
  const [events, setEvents] = useState<ScoreEvent[]>([]);

  useEffect(() => {
    const handleScoreAdded = (e: CustomEvent) => {
      const { points, reason, x, y } = e.detail;
      
      // If x and y are not provided, use center of screen
      const posX = x !== undefined ? x : window.innerWidth / 2;
      const posY = y !== undefined ? y : window.innerHeight / 2;

      const newEvent: ScoreEvent = {
        id: Math.random().toString(36).substring(7),
        points,
        reason,
        x: posX,
        y: posY,
      };

      setEvents((prev) => [...prev, newEvent]);

      // Remove after animation completes
      setTimeout(() => {
        setEvents((prev) => prev.filter((ev) => ev.id !== newEvent.id));
      }, 2000);
    };

    window.addEventListener('score-added', handleScoreAdded as EventListener);
    return () => window.removeEventListener('score-added', handleScoreAdded as EventListener);
  }, []);

  return (
    <div className="pointer-events-none fixed inset-0 z-[9999]">
      <AnimatePresence>
        {events.map((ev) => (
          <motion.div
            key={ev.id}
            initial={{ opacity: 0, y: 0, scale: 0.5 }}
            animate={{ opacity: 1, y: -100, scale: 1.2 }}
            exit={{ opacity: 0, scale: 0.8 }}
            transition={{ duration: 1.5, ease: 'easeOut' }}
            className="absolute flex flex-col items-center justify-center"
            style={{ left: ev.x, top: ev.y, transform: 'translate(-50%, -50%)' }}
          >
            <div className="text-4xl font-black text-yellow-400 drop-shadow-[0_4px_4px_rgba(0,0,0,0.8)]" style={{ WebkitTextStroke: '2px black' }}>
              +{ev.points}
            </div>
            <div className="text-sm font-bold text-white bg-black px-2 py-1 rounded-full mt-1 shadow-lg border-2 border-yellow-400">
              {ev.reason}
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
