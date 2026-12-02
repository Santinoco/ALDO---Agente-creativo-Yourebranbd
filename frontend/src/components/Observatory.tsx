// Mitad derecha: tres vistas que se prenden y apagan a gusto (Grafo, Traza y
// Uso). Las que están prendidas se reparten el alto; con una sola, ocupa toda
// la mitad. La elección se recuerda en este navegador.

import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import type { AgentSession } from "../hooks/useAgentSession";
import { useReplay } from "../hooks/useReplay";
import { int, usd } from "../lib/format";
import { graphPath, ms, TONE_HEX, type TurnStats } from "../lib/trace";
import EventLog from "./EventLog";
import GraphView, { KNOWN_TOOLS } from "./GraphView";
import { ModelTable, TurnBars } from "./SessionCharts";
import Timeline from "./Timeline";

type View = "graph" | "trace" | "usage";

const VIEWS: { id: View; label: string; hint: string; color: string }[] = [
  { id: "graph", label: "Grafo", hint: "Recorrido del turno por el grafo del agente", color: "#8b7cff" },
  { id: "trace", label: "Traza", hint: "Cascada de tiempos y eventos del turno", color: "#2dd4bf" },
  { id: "usage", label: "Uso", hint: "Costo, tokens y latencia por turno y por modelo", color: "#fbbf24" },
];

const VIEWS_KEY = "observatorio.views";

function loadViews(): View[] {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "null");
    if (Array.isArray(saved) && saved.length && saved.every((v) => VIEWS.some((x) => x.id === v))) return saved;
  } catch {
    /* sin almacenamiento */
  }
  return ["graph", "trace"];
}

function Panel({ title, right, children, className = "" }: { title: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`flex min-h-0 flex-col rounded-2xl border border-ink-700 bg-ink-900/70 backdrop-blur ${className}`}>
      <div className="flex items-center justify-between gap-2 border-b border-ink-700 px-4 py-2">
        <h2 className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">{title}</h2>
        {right}
      </div>
      <div className="min-h-0 flex-1 p-3">{children}</div>
    </section>
  );
}

function SubTitle({ children }: { children: React.ReactNode }) {
  return <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-slate-500">{children}</div>;
}

export default function Observatory({ s, stats, liveMs }: { s: AgentSession; stats: TurnStats[]; liveMs: number | null }) {
  const [views, setViews] = useState<View[]>(loadViews);
  useEffect(() => {
    try { localStorage.setItem(VIEWS_KEY, JSON.stringify(views)); } catch { /* sin almacenamiento */ }
  }, [views]);

  // Clic: prende o apaga la vista (siempre queda al menos una).
  // Doble clic: deja solo esa.
  const toggle = (v: View) =>
    setViews((prev) => (prev.includes(v) ? (prev.length > 1 ? prev.filter((x) => x !== v) : prev) : VIEWS.map((x) => x.id).filter((x) => x === v || prev.includes(x))));
  const only = (v: View) => setViews([v]);

  const turn = s.selectedTurn !== null ? s.turns[s.selectedTurn] : null;
  const turnStats = s.selectedTurn !== null ? stats[s.selectedTurn] ?? null : null;
  const events = turn?.response.events ?? [];
  const path = useMemo(() => graphPath(events), [events]);
  const replay = useReplay(path, turn ? `${s.threadId}-${turn.index}` : null);
  const live = liveMs !== null;
  const extraTools = useMemo(() => [...new Set(stats.flatMap((t) => t.tools.map((x) => x.tool)))].filter((t) => !KNOWN_TOOLS.includes(t)), [stats]);
  const step = !live && replay.cursor >= 0 ? path[replay.cursor] : null;
  // Mientras se reproduce, la traza se "enciende" hasta el paso actual; quieta, se ve entera.
  const replayMs = replay.playing || replay.cursor < path.length - 1 ? replay.atMs : Infinity;

  const turnSelector = (
    <div className="flex max-w-[220px] gap-1 overflow-x-auto">
      {s.turns.map((t, i) => (
        <button
          key={i}
          onClick={() => s.setSelectedTurn(i)}
          className={`rounded-md px-1.5 py-0.5 font-mono text-[10.5px] transition ${s.selectedTurn === i ? "bg-model text-white" : "text-slate-500 hover:bg-white/5 hover:text-slate-200"}`}
          title={t.userText ?? ""}
        >
          T{i + 1}
        </button>
      ))}
    </div>
  );

  const panels: Record<View, React.ReactNode> = {
    graph: (
      <Panel
        title="Grafo del agente"
        right={
          <div className="flex items-center gap-2">
            {turnSelector}
            <button
              disabled={!path.length || live}
              onClick={replay.playing ? replay.pause : replay.play}
              className="rounded-md border border-ink-600 px-2 py-0.5 text-[11px] text-slate-200 transition hover:border-model disabled:opacity-40"
            >
              {replay.playing ? "❚❚ Pausa" : "▶ Reproducir"}
            </button>
            <button
              onClick={() => replay.setSpeed(replay.speed === 1 ? 2 : replay.speed === 2 ? 0.5 : 1)}
              className="w-10 rounded-md border border-ink-600 px-1 py-0.5 font-mono text-[11px] text-slate-400 hover:text-white"
              title="Velocidad de reproducción"
            >
              {replay.speed}x
            </button>
          </div>
        }
        className="h-full"
      >
        <div className="flex h-full flex-col">
          <div className="relative min-h-0 flex-1">
            <GraphView path={path} cursor={replay.cursor} live={live} extraTools={extraTools} />
            {!turn && !live && (
              <div className="pointer-events-none absolute inset-x-0 bottom-2 text-center text-[12px] text-slate-500">
                Cada turno se reproduce acá: qué nodo corrió, qué tool eligió el modelo y en qué orden.
              </div>
            )}
          </div>
          <div className="mt-2 flex items-center gap-3">
            <div className="flex flex-1 items-center gap-1 overflow-x-auto py-1">
              {path.map((p, i) => (
                <button key={i} onClick={() => replay.seek(i)} className="flex shrink-0 items-center gap-1" title={`${p.node} · ${p.label} · +${ms(p.atMs)}`}>
                  <motion.span
                    className="block h-2.5 w-2.5 rounded-full"
                    animate={{ scale: i === replay.cursor ? 1.5 : 1, opacity: i <= replay.cursor ? 1 : 0.3 }}
                    style={{ background: TONE_HEX[p.tone], boxShadow: i === replay.cursor ? `0 0 10px ${TONE_HEX[p.tone]}` : undefined }}
                  />
                  {i < path.length - 1 && <span className={`block h-px w-3 ${i < replay.cursor ? "bg-slate-500" : "bg-ink-600"}`} />}
                </button>
              ))}
            </div>
            <div className="w-[50%] truncate text-right text-[11.5px]">
              {live ? (
                <span className="text-model">Esperando a la API… {ms(liveMs!)}</span>
              ) : step ? (
                <>
                  <span className="font-mono text-slate-500">+{ms(step.atMs)} </span>
                  <span className="font-mono" style={{ color: TONE_HEX[step.tone] }}>{step.node.replace("tool:", "")}</span>
                  <span className="text-slate-400"> · {step.label}</span>
                </>
              ) : null}
            </div>
          </div>
        </div>
      </Panel>
    ),
    trace: (
      <Panel
        title={`Traza${turn ? ` · T${turn.index + 1}` : ""}`}
        right={
          <div className="flex items-center gap-3">
            {turnStats && !live && (
              <div className="hidden gap-3 font-mono text-[10.5px] text-slate-400 xl:flex">
                <span>servidor {ms(turnStats.serverMs)}</span>
                <span>ida y vuelta {ms(turn!.roundTripMs)}</span>
                <span>{int(turnStats.inputTokens)}→{int(turnStats.outputTokens)} tok</span>
                <span className="text-pause">{usd(turnStats.cost)}</span>
              </div>
            )}
            {!views.includes("graph") && turnSelector}
          </div>
        }
        className="h-full"
      >
        <div className="grid h-full grid-rows-[minmax(110px,2fr)_minmax(120px,3fr)] gap-3">
          <div className="flex min-h-0 flex-col">
            <SubTitle>Cascada de tiempos</SubTitle>
            <div className="min-h-0 flex-1">
              <Timeline stats={live ? null : turnStats} replayMs={replayMs} liveMs={liveMs} />
            </div>
          </div>
          <div className="flex min-h-0 flex-col border-t border-ink-700 pt-2">
            <SubTitle>Eventos</SubTitle>
            <div className="min-h-0 flex-1">
              <EventLog events={events} replayMs={replayMs} />
            </div>
          </div>
        </div>
      </Panel>
    ),
    usage: (
      <Panel title="Uso de la sesión" right={<span className="text-[10.5px] text-slate-500">clic en un turno para verlo</span>} className="h-full">
        <div className="grid h-full grid-cols-1 gap-4 md:grid-cols-[1fr_1.3fr]">
          <div className="flex min-h-0 flex-col">
            <SubTitle>Latencia y costo por turno</SubTitle>
            <div className="min-h-0 flex-1">
              <TurnBars turns={s.turns} stats={stats} selected={s.selectedTurn} onSelect={s.setSelectedTurn} />
            </div>
          </div>
          <div className="flex min-h-0 flex-col">
            <SubTitle>Por modelo</SubTitle>
            <div className="min-h-0 flex-1">
              <ModelTable stats={stats} />
            </div>
          </div>
        </div>
      </Panel>
    ),
  };

  // Peso de cada vista en el alto: el grafo y la traza necesitan más lugar que el uso.
  const weight: Record<View, number> = { graph: 1.3, trace: 1.2, usage: 0.8 };

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Ver</span>
        <div className="flex gap-1 rounded-xl border border-ink-700 bg-ink-900/70 p-1">
          {VIEWS.map((v) => {
            const on = views.includes(v.id);
            return (
              <button
                key={v.id}
                onClick={() => toggle(v.id)}
                onDoubleClick={() => only(v.id)}
                title={`${v.hint}. Doble clic: ver solo esta.`}
                className={`relative flex items-center gap-1.5 rounded-lg px-3 py-1 text-[12.5px] transition ${on ? "text-white" : "text-slate-500 hover:text-slate-200"}`}
              >
                {on && <motion.span layoutId={`view-bg-${v.id}`} className="absolute inset-0 rounded-lg" style={{ background: `${v.color}26`, boxShadow: `inset 0 0 0 1px ${v.color}66` }} />}
                <span className="relative h-2 w-2 rounded-full" style={{ background: on ? v.color : "#3b4360" }} />
                <span className="relative">{v.label}</span>
              </button>
            );
          })}
        </div>
        <span className="ml-auto hidden text-[10.5px] text-slate-600 xl:block">clic: mostrar u ocultar · doble clic: solo esa vista</span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <AnimatePresence initial={false} mode="popLayout">
          {VIEWS.filter((v) => views.includes(v.id)).map((v) => (
            <motion.div
              key={v.id}
              layout
              initial={{ opacity: 0, y: 16, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={{ type: "spring", stiffness: 260, damping: 28 }}
              className="min-h-0"
              style={{ flex: `${weight[v.id]} 1 0%` }}
            >
              {panels[v.id]}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
