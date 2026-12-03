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

const selectClass =
  "rounded-full border border-brand-ink/15 bg-white px-3.5 py-1.5 text-[12.5px] text-brand-ink outline-none transition hover:border-brand-ink/40 focus:border-brand-red disabled:opacity-50";

export default function App() {
  const s = useAgentSession();
  const stats = useMemo(() => s.turns.map(turnStats), [s.turns]);
  const liveMs = useLiveMs(s.busySince);
  const switching = s.busy || s.opening || !!s.upload;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-brand-paper text-brand-ink">
      <header className="flex flex-wrap items-center gap-3 border-b border-brand-line bg-white/80 px-6 py-3 backdrop-blur">
        <div className="mr-auto flex items-center gap-5">
          <div className="font-display text-[22px] font-black leading-none tracking-[-0.02em]">
            Yourebrand
            <motion.span
              className="text-brand-red"
              animate={s.busy ? { opacity: [1, 0.2, 1] } : { opacity: 1 }}
              transition={s.busy ? { repeat: Infinity, duration: 1 } : undefined}
            >
              .
            </motion.span>
          </div>
          <div className="hidden h-6 w-px bg-brand-line sm:block" />
          <div className="hidden sm:block">
            <div className="eyebrow text-brand-ink/70">Observatorio del Agente Creativo</div>
            <p className="mt-0.5 text-[11.5px] text-brand-muted">Chat, traza y grafo de cada turno</p>
          </div>
        </div>

        <select aria-label="Cliente" value={s.clientId} disabled={switching} onChange={(e) => s.openClient(e.target.value)} className={selectClass}>
          {s.clients.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select
          aria-label="Conversaciones anteriores"
          value=""
          disabled={switching}
          onChange={(e) => e.target.value && s.openSession(e.target.value)}
          className={`${selectClass} max-w-[240px]`}
        >
          <option value="">Conversaciones anteriores ({s.sessions.length})</option>
          {s.sessions.map((x) => (
            <option key={x.thread_id} value={x.thread_id}>
              {x.thread_id === s.threadId ? "● " : ""}{formatWhen(x.updated_at)} · {x.title ?? "sin título"}
            </option>
          ))}
        </select>
        <button disabled={switching || !s.clientId} onClick={s.newSession} className="btn-primary py-2 text-[13px]">
          Nueva conversación
        </button>
      </header>

      <div className="px-6 pb-3 pt-4">
        <Kpis turns={s.turns} stats={stats} liveMs={liveMs} />
      </div>

      <main className="grid min-h-0 flex-1 grid-cols-1 gap-4 px-6 pb-5 lg:grid-cols-2">
        <ChatPanel s={s} stats={stats} liveMs={liveMs} />
        <ErrorBoundary resetKey={`${s.threadId}-${s.selectedTurn}`}>
          <Observatory s={s} stats={stats} liveMs={liveMs} />
        </ErrorBoundary>
      </main>
    </div>
  );
}
