// La API no guarda la traza de los turnos: si se retoma una conversación, solo
// vuelven los mensajes. Este navegador guarda los turnos que vio, por
// conversación, para no perder las métricas al recargar. Es una comodidad: si
// el almacenamiento falla o está lleno, la pantalla sigue andando sin él.

import type { TurnRecord } from "./types";

const TURNS_KEY = (threadId: string) => `observatorio.turns.${threadId}`;
const LAST_KEY = (clientId: string) => `observatorio.last.${clientId}`;

export function loadTurns(threadId: string): TurnRecord[] {
  try {
    const raw = localStorage.getItem(TURNS_KEY(threadId));
    return raw ? (JSON.parse(raw) as TurnRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveTurns(threadId: string, turns: TurnRecord[]) {
  try {
    localStorage.setItem(TURNS_KEY(threadId), JSON.stringify(turns));
  } catch {
    /* sin almacenamiento */
  }
}

export function rememberSession(clientId: string, threadId: string) {
  try { localStorage.setItem(LAST_KEY(clientId), threadId); } catch { /* sin almacenamiento */ }
}

export function rememberedSession(clientId: string): string | null {
  try { return localStorage.getItem(LAST_KEY(clientId)); } catch { return null; }
}
