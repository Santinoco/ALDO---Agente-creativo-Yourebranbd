import { motion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import ChatPanel from "./components/chat/ChatPanel";
import ErrorBoundary from "./components/ErrorBoundary";
import Kpis from "./components/Kpis";
import Observatory from "./components/Observatory";
import { useAgentSession } from "./hooks/useAgentSession";
import { formatWhen } from "./lib/format";
import { turnStats } from "./lib/trace";

/** Milisegundos desde que arrancó el turno en curso, actualizados en vivo. */
function useLiveMs(since: number | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (since === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(id);
  }, [since]);
  return since === null ? null : Math.max(0, now - since);
}

export default function App() {
  const s = useAgentSession();
  const stats = useMemo(() => s.turns.map(turnStats), [s.turns]);
  const liveMs = useLiveMs(s.busySince);
  const switching = s.busy || s.opening || !!s.upload;

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-ink-950 text-slate-200">
      <Backdrop />

      <header className="relative z-10 flex flex-wrap items-center gap-3 px-5 pb-2 pt-3">
        <div className="mr-auto flex items-center gap-3">
          <motion.div
            className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-model to-tool text-sm font-bold text-ink-950"
            animate={{ rotate: s.busy ? 360 : 0 }}
            transition={s.busy ? { repeat: Infinity, duration: 2.4, ease: "linear" } : { duration: 0.4 }}
          >
            Y
          </motion.div>
          <div>
            <h1 className="text-[15px] font-semibold leading-tight text-white">Observatorio del Agente Creativo</h1>
            <p className="text-[11px] text-slate-500">Yourebrand · chat, traza y grafo de cada turno</p>
          </div>
        </div>

        <select
          aria-label="Cliente"
          value={s.clientId}
          disabled={switching}
          onChange={(e) => s.openClient(e.target.value)}
          className="rounded-lg border border-ink-600 bg-ink-850 px-2.5 py-1.5 text-[12.5px] text-slate-200 outline-none focus:border-model disabled:opacity-50"
        >
          {s.clients.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select
          aria-label="Conversaciones anteriores"
          value=""
          disabled={switching}
          onChange={(e) => e.target.value && s.openSession(e.target.value)}
          className="max-w-[240px] rounded-lg border border-ink-600 bg-ink-850 px-2.5 py-1.5 text-[12.5px] text-slate-200 outline-none focus:border-model disabled:opacity-50"
        >
          <option value="">Conversaciones anteriores ({s.sessions.length})</option>
          {s.sessions.map((x) => (
            <option key={x.thread_id} value={x.thread_id}>
              {x.thread_id === s.threadId ? "● " : ""}{formatWhen(x.updated_at)} · {x.title ?? "sin título"}
            </option>
          ))}
        </select>
        <button
          disabled={switching || !s.clientId}
          onClick={s.newSession}
          className="rounded-lg border border-ink-600 px-3 py-1.5 text-[12.5px] text-slate-200 transition hover:border-model hover:text-white disabled:opacity-40"
        >
          Nueva conversación
        </button>
      </header>

      <div className="relative z-10 px-5 pb-3">
        <Kpis turns={s.turns} stats={stats} liveMs={liveMs} />
      </div>

      <main className="relative z-10 grid min-h-0 flex-1 grid-cols-1 gap-3 px-5 pb-5 lg:grid-cols-2">
        <ChatPanel s={s} stats={stats} liveMs={liveMs} />
        <ErrorBoundary resetKey={`${s.threadId}-${s.selectedTurn}`}>
          <Observatory s={s} stats={stats} liveMs={liveMs} />
        </ErrorBoundary>
      </main>
    </div>
  );
}

/** Fondo: grilla en perspectiva y dos luces que se mueven despacio. */
function Backdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <motion.div
        className="absolute -left-40 -top-40 h-[520px] w-[520px] rounded-full bg-model/20 blur-[120px]"
        animate={{ x: [0, 120, 0], y: [0, 60, 0] }}
        transition={{ duration: 22, repeat: Infinity, ease: "easeInOut" }}
      />
      <motion.div
        className="absolute -bottom-40 right-0 h-[480px] w-[480px] rounded-full bg-tool/10 blur-[120px]"
        animate={{ x: [0, -140, 0], y: [0, -50, 0] }}
        transition={{ duration: 26, repeat: Infinity, ease: "easeInOut" }}
      />
      <div className="grid-floor absolute inset-x-0 bottom-0 h-[55%] opacity-40" />
    </div>
  );
}
