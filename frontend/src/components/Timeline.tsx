// Cascada del turno: cada llamada a un modelo y cada tool como una barra en el
// tiempo real del servidor. Las llamadas que hace una tool por dentro aparecen
// debajo de su tool. La línea vertical sigue a la reproducción del grafo.

import { motion } from "framer-motion";
import { useState } from "react";
import { usd, int } from "../lib/format";
import { modelLabel } from "../lib/pricing";
import { ms, TONE_HEX, type TurnStats } from "../lib/trace";

interface Row {
  key: string;
  label: string;
  sub: string;
  start: number;
  end: number;
  color: string;
  depth: number;
  tip: string;
}

export default function Timeline({ stats, replayMs, liveMs }: { stats: TurnStats | null; replayMs: number; liveMs: number | null }) {
  const [hover, setHover] = useState<string | null>(null);

  if (liveMs !== null) {
    return (
      <div className="flex h-full flex-col justify-center gap-3 px-4">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>Turno en curso · la API devuelve la traza completa al terminar</span>
          <span className="font-mono text-model">{ms(liveMs)}</span>
        </div>
        <div className="relative h-3 overflow-hidden rounded-full bg-ink-700">
          <motion.div
            className="absolute inset-y-0 w-1/3 rounded-full"
            style={{ background: "linear-gradient(90deg, transparent, #8b7cff, transparent)" }}
            animate={{ x: ["-100%", "300%"] }}
            transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
          />
        </div>
      </div>
    );
  }
  if (!stats) return <Empty />;

  const total = Math.max(stats.serverMs, 1);
  const rows: Row[] = [];
  const agentCalls = stats.llmCalls.filter((c) => c.depth === 0);
  const nested = stats.llmCalls.filter((c) => c.depth > 0);
  const items: { start: number; row: Row }[] = [];
  agentCalls.forEach((c, i) =>
    items.push({
      start: c.startMs,
      row: {
        key: `m${i}`,
        label: "call_model",
        sub: modelLabel(c.model),
        start: c.startMs,
        end: c.endMs,
        color: TONE_HEX.model,
        depth: 0,
        tip: `${c.model} · ${int(c.inputTokens)} → ${int(c.outputTokens)} tok · ${ms(c.latencyMs)} · ${usd(c.cost)}${c.toolsRequested.length ? ` · pidió ${c.toolsRequested.join(", ")}` : ""}`,
      },
    }),
  );
  stats.tools.forEach((t, i) =>
    items.push({
      start: t.startMs,
      row: {
        key: `t${i}`,
        label: t.tool,
        sub: t.ok === false ? "falló" : "tool",
        start: t.startMs,
        end: t.endMs,
        color: t.ok === false ? TONE_HEX.bad : TONE_HEX.tool,
        depth: 0,
        tip: `${t.tool} · ${ms(t.endMs - t.startMs)}${t.errorType ? ` · ${t.errorType}` : ""}`,
      },
    }),
  );
  items.sort((a, b) => a.start - b.start);
  for (const { row } of items) {
    rows.push(row);
    if (row.key.startsWith("t")) {
      nested
        .filter((c) => c.startMs >= row.start - 5 && c.endMs <= row.end + 5)
        .forEach((c, j) =>
          rows.push({
            key: `${row.key}-n${j}`,
            label: `↳ ${modelLabel(c.model)}`,
            sub: "dentro de la tool",
            start: c.startMs,
            end: c.endMs,
            color: "#c4b5fd",
            depth: 1,
            tip: `${c.model} · ${int(c.inputTokens)} → ${int(c.outputTokens)} tok · ${ms(c.latencyMs)} · ${usd(c.cost)}`,
          }),
        );
    }
  }

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div className="flex h-full flex-col">
      <div className="relative ml-[168px] mr-3 h-5 border-b border-ink-700">
        {ticks.map((t) => (
          <span key={t} className="absolute -translate-x-1/2 font-mono text-[10px] text-slate-500" style={{ left: `${t * 100}%` }}>
            {ms(total * t)}
          </span>
        ))}
      </div>
      <div className="relative flex-1 overflow-y-auto pr-3 pt-1">
        <div className="pointer-events-none absolute inset-y-0 left-[168px] right-3">
          <motion.div
            className="absolute inset-y-0 w-px bg-white/60"
            animate={{ left: `${Math.min(100, (replayMs / total) * 100)}%` }}
            transition={{ type: "spring", stiffness: 120, damping: 20 }}
          />
        </div>
        {rows.map((r, i) => {
          const left = (r.start / total) * 100;
          const width = Math.max(0.6, ((r.end - r.start) / total) * 100);
          return (
            <div key={r.key} className="group relative flex h-7 items-center" onMouseEnter={() => setHover(r.key)} onMouseLeave={() => setHover(null)}>
              <div className={`w-[168px] shrink-0 truncate pr-2 ${r.depth ? "pl-4" : ""}`}>
                <span className="font-mono text-[11px] text-slate-200">{r.label}</span>
                <span className="ml-1.5 text-[10px] text-slate-500">{r.sub}</span>
              </div>
              <div className="relative h-full flex-1">
                <motion.div
                  className="absolute top-1/2 h-3 -translate-y-1/2 rounded"
                  style={{ left: `${left}%`, background: r.color, boxShadow: hover === r.key ? `0 0 12px ${r.color}` : undefined }}
                  initial={{ width: 0, opacity: 0 }}
                  animate={{ width: `${width}%`, opacity: r.start <= replayMs + 1 ? 1 : 0.25 }}
                  transition={{ delay: i * 0.05, duration: 0.5, ease: "easeOut" }}
                />
                <span
                  className="absolute top-1/2 -translate-y-1/2 pl-1 font-mono text-[10px] text-slate-400"
                  style={{ left: `${Math.min(88, left + width)}%` }}
                >
                  {ms(r.end - r.start)}
                </span>
              </div>
              {hover === r.key && (
                <div className="absolute left-[168px] top-7 z-20 rounded-md border border-ink-600 bg-ink-900/95 px-2 py-1 font-mono text-[11px] text-slate-200 shadow-xl">
                  {r.tip}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Empty() {
  return <div className="grid h-full place-items-center text-sm text-slate-500">Mandale un mensaje al agente para ver la cascada del turno.</div>;
}
