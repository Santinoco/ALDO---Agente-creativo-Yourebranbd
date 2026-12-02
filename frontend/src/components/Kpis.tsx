// Tira de indicadores de la sesión, con números que se animan al cambiar.

import { animate, motion, useMotionValue, useTransform } from "framer-motion";
import { useEffect } from "react";
import { int, usd } from "../lib/format";
import { ms, type TurnStats } from "../lib/trace";
import type { TurnRecord } from "../lib/types";

function Counter({ value, format }: { value: number; format: (v: number) => string }) {
  const mv = useMotionValue(value);
  const text = useTransform(mv, format);
  useEffect(() => {
    const controls = animate(mv, value, { duration: 0.8, ease: "easeOut" });
    return controls.stop;
  }, [value, mv]);
  return <motion.span>{text}</motion.span>;
}

function Kpi({ label, children, accent, hint }: { label: string; children: React.ReactNode; accent: string; hint?: string }) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-ink-700 bg-ink-850/80 px-3 py-2" title={hint}>
      <div className="absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg, transparent, ${accent}, transparent)` }} />
      <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
      <div className="font-mono text-[17px] leading-tight text-slate-100">{children}</div>
    </div>
  );
}

export default function Kpis({ turns, stats, liveMs }: { turns: TurnRecord[]; stats: TurnStats[]; liveMs: number | null }) {
  const input = stats.reduce((s, t) => s + t.inputTokens, 0);
  const output = stats.reduce((s, t) => s + t.outputTokens, 0);
  const cost = stats.reduce((s, t) => s + (t.cost ?? 0), 0);
  const calls = stats.reduce((s, t) => s + t.llmCalls.length, 0);
  const toolCalls = stats.reduce((s, t) => s + t.tools.length, 0);
  const avg = turns.length ? turns.reduce((s, t) => s + t.roundTripMs, 0) / turns.length : 0;
  const unpriced = [...new Set(stats.flatMap((s) => s.unpricedModels))];
  return (
    <div className="grid grid-cols-3 gap-2 lg:grid-cols-6">
      <Kpi label="Turnos" accent="#94a3b8"><Counter value={turns.length} format={(v) => int(Math.round(v))} /></Kpi>
      <Kpi label="Costo estimado" accent="#fbbf24" hint={unpriced.length ? `Sin precio para: ${unpriced.join(", ")}` : "Tokens reales × tabla de precios (src/lib/pricing.ts)"}>
        <Counter value={cost} format={(v) => usd(v)} />
      </Kpi>
      <Kpi label="Tokens in / out" accent="#8b7cff">
        <Counter value={input} format={(v) => int(Math.round(v))} />
        <span className="text-slate-500"> / </span>
        <Counter value={output} format={(v) => int(Math.round(v))} />
      </Kpi>
      <Kpi label="Llamadas a modelos" accent="#c4b5fd"><Counter value={calls} format={(v) => int(Math.round(v))} /></Kpi>
      <Kpi label="Tools ejecutadas" accent="#2dd4bf"><Counter value={toolCalls} format={(v) => int(Math.round(v))} /></Kpi>
      <Kpi label={liveMs !== null ? "Turno en curso" : "Latencia media"} accent={liveMs !== null ? "#4ade80" : "#7dd3fc"}>
        {liveMs !== null ? <span className="text-good">{ms(liveMs)}</span> : <Counter value={avg} format={(v) => ms(v)} />}
      </Kpi>
    </div>
  );
}
