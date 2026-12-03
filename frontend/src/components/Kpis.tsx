// Tira de indicadores de la sesión, con números que se animan al cambiar.

import { animate, motion, useMotionValue, useTransform } from "framer-motion";
import { useEffect } from "react";
import { int, usd } from "../lib/format";
import { pricesVerifiedAt } from "../lib/pricing";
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
    <div className="relative overflow-hidden rounded-2xl border border-brand-line bg-white px-4 py-2.5 shadow-card" title={hint}>
      <div className="absolute inset-y-3 left-0 w-[3px] rounded-r" style={{ background: accent }} />
      <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-brand-muted">{label}</div>
      <div className="font-display text-[20px] font-extrabold leading-tight tracking-[-0.01em] text-brand-ink">{children}</div>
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
      <Kpi label="Turnos" accent="#272626"><Counter value={turns.length} format={(v) => int(Math.round(v))} /></Kpi>
      <Kpi label="Costo estimado" accent="#d30805" hint={unpriced.length ? `Sin precio para: ${unpriced.join(", ")}` : `Tokens reales × tabla de precios del backend (verificada el ${pricesVerifiedAt() ?? "?"})`}>
        <Counter value={cost} format={(v) => usd(v)} />
      </Kpi>
      <Kpi label="Tokens in / out" accent="#272626">
        <Counter value={input} format={(v) => int(Math.round(v))} />
        <span className="text-brand-muted"> / </span>
        <Counter value={output} format={(v) => int(Math.round(v))} />
      </Kpi>
      <Kpi label="Llamadas a modelos" accent="#d30805"><Counter value={calls} format={(v) => int(Math.round(v))} /></Kpi>
      <Kpi label="Tools ejecutadas" accent="#272626"><Counter value={toolCalls} format={(v) => int(Math.round(v))} /></Kpi>
      <Kpi label={liveMs !== null ? "Turno en curso" : "Latencia media"} accent={liveMs !== null ? "#d30805" : "#272626"}>
        {liveMs !== null ? <span className="text-brand-red">{ms(liveMs)}</span> : <Counter value={avg} format={(v) => ms(v)} />}
      </Kpi>
    </div>
  );
}
