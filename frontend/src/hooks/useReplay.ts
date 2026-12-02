// Reproduce un turno paso a paso. La API devuelve la traza completa al final
// del turno; el front la "vuelve a correr" respetando el orden y, comprimidos,
// los tiempos reales (`at_ms`), así se ve cómo el agente fue pasando por el grafo.

import { useCallback, useEffect, useRef, useState } from "react";
import type { PathStep } from "../lib/trace";

const TARGET_TOTAL_MS = 4500; // cuánto dura una reproducción a velocidad 1x
const MIN_STEP_MS = 320;
const MAX_STEP_MS = 1400;

export function useReplay(path: PathStep[], key: string | number | null) {
  const [rawCursor, setCursor] = useState(path.length - 1);
  // Al cambiar de turno, el cursor del turno anterior puede pasarse del largo
  // del nuevo recorrido durante un render, hasta que el efecto lo reinicia.
  const cursor = Math.min(rawCursor, path.length - 1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const timer = useRef<number | null>(null);

  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  const play = useCallback(() => {
    stop();
    setCursor(0);
    setPlaying(true);
  }, []);

  // Un turno nuevo se reproduce solo apenas llega.
  useEffect(() => {
    if (path.length) play();
    else {
      setCursor(-1);
      setPlaying(false);
    }
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!playing) return;
    if (cursor >= path.length - 1) {
      setPlaying(false);
      return;
    }
    const total = Math.max(1, (path[path.length - 1]?.atMs ?? 0) - (path[0]?.atMs ?? 0));
    const delta = (path[cursor + 1]?.atMs ?? 0) - (path[cursor]?.atMs ?? 0);
    const delay = Math.min(MAX_STEP_MS, Math.max(MIN_STEP_MS, (delta / total) * TARGET_TOTAL_MS)) / speed;
    timer.current = window.setTimeout(() => setCursor((c) => c + 1), delay);
    return stop;
  }, [playing, cursor, path, speed]);

  const seek = (index: number) => {
    stop();
    setPlaying(false);
    setCursor(Math.max(0, Math.min(path.length - 1, index)));
  };

  return {
    cursor,
    playing,
    speed,
    setSpeed,
    play,
    seek,
    pause: () => { stop(); setPlaying(false); },
    /** Hasta qué momento del turno (ms) va la reproducción. */
    atMs: cursor >= 0 ? path[cursor]?.atMs ?? 0 : 0,
  };
}

export type Replay = ReturnType<typeof useReplay>;
