// Todo el estado de la pantalla y su conversación con la API, en un solo lugar.
// Los componentes solo leen el estado y llaman a estas acciones.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../lib/api";
import { clientLabel, uid } from "../lib/format";
import { loadTurns, rememberSession, rememberedSession, saveTurns } from "../lib/storage";
import type { ChatItem, SessionListItem, TurnRecord, TurnResponse, VideoRef } from "../lib/types";

export interface Upload {
  name: string;
  percent: number;
}

export function useAgentSession() {
  const [clients, setClients] = useState<string[]>([]);
  const [clientId, setClientId] = useState<string>("");
  const [threadId, setThreadId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [turns, setTurns] = useState<TurnRecord[]>([]);
  const [busySince, setBusySince] = useState<number | null>(null);
  const [opening, setOpening] = useState(false);
  const [paused, setPaused] = useState(false);
  const [pendingVideos, setPendingVideos] = useState<VideoRef[]>([]);
  const [upload, setUpload] = useState<Upload | null>(null);
  const [selectedTurn, setSelectedTurn] = useState<number | null>(null);
  const [pendingText, setPendingText] = useState<string | null>(null);

  // La conversación vigente, para descartar respuestas que llegan después de cambiarla.
  const threadRef = useRef<string | null>(null);
  const turnsRef = useRef<TurnRecord[]>([]);
  turnsRef.current = turns;

  const busy = busySince !== null;
  const push = (...newItems: ChatItem[]) => setItems((prev) => [...prev, ...newItems]);
  const notify = (kind: "notice" | "error", text: string) => push({ id: uid(), kind, text });

  // Todas las conversaciones, de todos los clientes, para la barra lateral. La API
  // las lista de a un cliente (el filtro vive en el backend) y acá se juntan.
  const clientsRef = useRef<string[]>([]);
  const refreshSessions = useCallback(async () => {
    const perClient = await Promise.all(
      clientsRef.current.map((client) =>
        api.listSessions(client).then(
          (list) => list.map((x) => ({ ...x, client_id: client })),
          () => [] as SessionListItem[], // la lista es una ayuda: si falla un cliente, se sigue igual
        ),
      ),
    );
    setSessions(perClient.flat().sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
  }, []);

  const adopt = (thread: string, client: string, restoredTurns: TurnRecord[]) => {
    threadRef.current = thread;
    setThreadId(thread);
    setClientId(client);
    setTurns(restoredTurns);
    setSelectedTurn(restoredTurns.length ? restoredTurns.length - 1 : null);
    setPendingVideos([]);
    setPaused(false);
    rememberSession(client, thread);
  };

  const newSession = useCallback(async (client: string) => {
    setOpening(true);
    try {
      const session = await api.createSession(client);
      adopt(session.thread_id, session.client_id, []);
      setItems([]);
      refreshSessions();
    } catch (e) {
      notify("error", (e as Error).message);
    } finally {
      setOpening(false);
    }
  }, [refreshSessions]);

  const openSession = useCallback(async (thread: string) => {
    setOpening(true);
    try {
      const data = await api.getSession(thread);
      const restored = loadTurns(data.thread_id);
      adopt(data.thread_id, data.client_id, restored);
      const restoredItems: ChatItem[] = [
        {
          id: uid(),
          kind: "notice",
          text: restored.length
            ? `Retomaste una conversación con ${clientLabel(data.client_id)}. Las métricas de ${restored.length} turno(s) vienen de este navegador.`
            : `Retomaste una conversación con ${clientLabel(data.client_id)}. La API no guarda la traza de los turnos anteriores.`,
        },
      ];
      for (const entry of data.entries) {
        if (entry.kind === "user") restoredItems.push({ id: uid(), kind: "user", text: entry.text ?? "" });
        else if (entry.kind === "agent") restoredItems.push({ id: uid(), kind: "agent", text: entry.text ?? "" });
        else if (entry.kind === "ideas") restoredItems.push({ id: uid(), kind: "ideas", ideas: entry.ideas });
      }
      if (data.pending_approval) {
        restoredItems.push({ id: uid(), kind: "approval", requests: data.pending_approval });
        setPaused(true);
      }
      setItems(restoredItems);
      refreshSessions();
      return true;
    } catch (e) {
      notify("error", (e as Error).message);
      return false;
    } finally {
      setOpening(false);
    }
  }, [refreshSessions]);

  const openClient = useCallback(async (client: string) => {
    setClientId(client);
    const last = rememberedSession(client);
    if (last && (await api.getSession(last).then(() => true, () => false))) {
      await openSession(last);
      return;
    }
    await newSession(client);
  }, [newSession, openSession]);

  // Arranque: lista de clientes y la última conversación del primero. Una sola
  // vez: en desarrollo, StrictMode corre los efectos dos veces y abría dos sesiones.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const list = await api.clients();
        setClients(list);
        clientsRef.current = list;
        if (list.length) await openClient(list[0]);
        else notify("error", "No hay clientes cargados en data/.");
      } catch (e) {
        notify("error", (e as Error).message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Corre un turno (mensaje o aprobación) y registra todo lo que devuelve. */
  const runTurn = async (kind: TurnRecord["kind"], userText: string | null, call: () => Promise<TurnResponse>) => {
    const thread = threadRef.current;
    const startedAt = Date.now();
    setBusySince(startedAt);
    setPendingText(userText);
    try {
      const response = await call();
      if (thread !== threadRef.current || !thread) return false;
      const record: TurnRecord = { index: turnsRef.current.length, kind, userText, startedAt, roundTripMs: Date.now() - startedAt, response };
      const nextTurns = [...turnsRef.current, record];
      setTurns(nextTurns);
      saveTurns(thread, nextTurns);
      setSelectedTurn(record.index);
      const newItems: ChatItem[] = [];
      if (response.reply.trim()) newItems.push({ id: uid(), kind: "agent", text: response.reply, turn: record.index });
      if (response.ideas.length) newItems.push({ id: uid(), kind: "ideas", ideas: response.ideas, turn: record.index });
      for (const render of response.renders) newItems.push({ id: uid(), kind: "render", render });
      if (response.pending_approval) newItems.push({ id: uid(), kind: "approval", requests: response.pending_approval });
      push(...newItems);
      setPaused(Boolean(response.pending_approval));
      refreshSessions();
      return true;
    } catch (e) {
      if (thread === threadRef.current) {
        const err = e as ApiError;
        notify("error", err.message);
      }
      return false;
    } finally {
      setBusySince(null);
      setPendingText(null);
    }
  };

  const send = async (rawText: string) => {
    const videos = pendingVideos;
    const text = rawText.trim() || (videos.length ? "Te adjunto un video." : "");
    if (!text || busy || paused || upload || !threadRef.current) return false;
    const thread = threadRef.current;
    push({ id: uid(), kind: "user", text, videos });
    setPendingVideos([]);
    const ok = await runTurn("message", text, () => api.sendMessage(thread, text, videos.map((v) => v.id)));
    if (!ok) setPendingVideos(videos);
    return ok;
  };

  const resolveApproval = async (itemId: string, approved: boolean, comment: string, edits: Record<string, any> | null) => {
    const thread = threadRef.current;
    if (!thread || busy) return;
    const label = approved ? "Aprobado" : `Rechazado${comment ? `: «${comment}»` : ""}`;
    const ok = await runTurn("approval", label, () => api.resolveApproval(thread, approved, comment || null, edits));
    if (!ok) return;
    const changed = edits ? Object.values(edits).reduce((n: number, byIdea: any) => n + Object.keys(byIdea).length, 0) : 0;
    setItems((prev) => prev.map((item) => (item.id === itemId && item.kind === "approval" ? { ...item, resolved: { approved, comment, changed } } : item)));
  };

  const attachVideo = async (file: File) => {
    const thread = threadRef.current;
    if (!thread) return;
    setUpload({ name: file.name, percent: 0 });
    try {
      const ref = await api.uploadVideo(thread, file, (percent) => setUpload({ name: file.name, percent }));
      setPendingVideos((prev) => [...prev, ref]);
    } catch (e) {
      notify("error", `No se pudo subir «${file.name}». ${(e as Error).message}`);
    } finally {
      setUpload(null);
    }
  };

  const removeVideo = (index: number) => setPendingVideos((prev) => prev.filter((_, i) => i !== index));

  return {
    clients, clientId, threadId, sessions, items, turns, busy, busySince, opening, paused,
    pendingVideos, upload, selectedTurn, pendingText,
    setSelectedTurn, openClient, openSession, newSession: () => newSession(clientId),
    send, resolveApproval, attachVideo, removeVideo,
  };
}

export type AgentSession = ReturnType<typeof useAgentSession>;
