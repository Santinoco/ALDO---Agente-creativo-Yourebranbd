import { motion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import ChatPanel from "./components/chat/ChatPanel";
import ClientPicker from "./components/ClientPicker";
import ErrorBoundary from "./components/ErrorBoundary";
import Kpis from "./components/Kpis";
import Observatory from "./components/Observatory";
import SessionSidebar from "./components/SessionSidebar";
import { useAgentSession } from "./hooks/useAgentSession";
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
  const [sidebarOpen, setSidebarOpen] = useState(true);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-brand-paper text-brand-ink">
      <header className="relative z-20 flex flex-wrap items-center gap-3 border-b border-brand-line bg-white/80 px-6 py-3 backdrop-blur">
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

        {/* El cliente se elige antes de escribir y fija la sesión: por eso va bien a la vista.
            Es un desplegable para que siga ordenado con muchos clientes. */}
        <ClientPicker clients={s.clients} value={s.clientId} disabled={switching} onChange={s.openClient} />
      </header>

      <div className="flex min-h-0 flex-1">
        <SessionSidebar
          sessions={s.sessions}
          activeThread={s.threadId}
          open={sidebarOpen}
          disabled={switching}
          onToggle={() => setSidebarOpen((o) => !o)}
          onOpen={s.openSession}
          onNew={s.newSession}
        />

        <div className="flex min-w-0 flex-1 flex-col">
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
      </div>
    </div>
  );
}
