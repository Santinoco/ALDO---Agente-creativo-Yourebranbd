// Métricas de toda la conversación: latencia y costo por turno (clic para ver
// ese turno) y el desglose por modelo.

import { motion } from "framer-motion";
import { int, usd } from "../lib/format";
import { modelLabel } from "../lib/pricing";
import { ms, type TurnStats } from "../lib/trace";
import type { TurnRecord } from "../lib/types";

interface Props {
  turns: TurnRecord[];
  stats: TurnStats[];
  selected: number | null;
  onSelect: (index: number) => void;
}

export function TurnBars({ turns, stats, selected, onSelect }: Props) {
  if (!turns.length) return <div className="grid h-full place-items-center text-sm text-slate-500">Sin turnos todavía.</div>;
  const maxMs = Math.max(...turns.map((t) => t.roundTripMs), 1);
  const maxCost = Math.max(...stats.map((s) => s.cost ?? 0), 1e-9);
  return (
    <div className="flex h-full flex-col">
      <div className="mb-1 flex gap-3 text-[10px] text-slate-500">
        <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-sm bg-model" /> latencia</span>
        <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-sm bg-pause" /> costo</span>
      </div>
      <div className="flex flex-1 items-end gap-1.5 overflow-x-auto pb-1">
        {turns.map((t, i) => {
          const s = stats[i];
          const active = selected === i;
          return (
            <button
              key={i}
              onClick={() => onSelect(i)}
              title={`Turno ${i + 1} · ${ms(t.roundTripMs)} · ${usd(s.cost)}`}
              className={`group flex h-full min-w-[34px] max-w-[64px] flex-1 flex-col items-center justify-end gap-1 rounded-md px-1 pt-1 transition ${active ? "bg-white/10" : "hover:bg-white/5"}`}
            >
              <div className="flex h-full w-full items-end justify-center gap-0.5">
                <motion.div
                  className="w-2.5 rounded-t bg-model"
                  initial={{ height: 0 }}
                  animate={{ height: `${(t.roundTripMs / maxMs) * 100}%` }}
                  transition={{ type: "spring", stiffness: 140, damping: 18, delay: i * 0.03 }}
                  style={{ boxShadow: active ? "0 0 10px #ef3b36" : undefined }}
                />
                <motion.div
                  className="w-2.5 rounded-t bg-pause"
                  initial={{ height: 0 }}
                  animate={{ height: `${((s.cost ?? 0) / maxCost) * 100}%` }}
                  transition={{ type: "spring", stiffness: 140, damping: 18, delay: i * 0.03 + 0.05 }}
                />
              </div>
              <span className={`font-mono text-[10px] ${active ? "text-white" : "text-slate-500"}`}>
                {t.kind === "approval" ? "⏵" : ""}T{i + 1}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ModelTable({ stats }: { stats: TurnStats[] }) {
  const byModel = new Map<string, { calls: number; input: number; output: number; cost: number | null; latency: number; sources: Set<string> }>();
  for (const s of stats) {
    for (const c of s.llmCalls) {
      const row = byModel.get(c.model) ?? { calls: 0, input: 0, output: 0, cost: null, latency: 0, sources: new Set<string>() };
      row.calls += 1;
      row.input += c.inputTokens;
      row.output += c.outputTokens;
      row.latency += c.latencyMs;
      row.sources.add(c.source);
      if (c.cost !== null) row.cost = (row.cost ?? 0) + c.cost;
      byModel.set(c.model, row);
    }
  }
  const rows = [...byModel.entries()].sort((a, b) => (b[1].cost ?? 0) - (a[1].cost ?? 0));
  const totalCost = rows.reduce((sum, [, r]) => sum + (r.cost ?? 0), 0) || 1;
  if (!rows.length) return <div className="grid h-full place-items-center text-sm text-slate-500">Sin llamadas a modelos.</div>;
  return (
    <div className="h-full overflow-y-auto">
      <table className="w-full text-left text-[11.5px]">
        <thead className="text-[10px] uppercase tracking-wider text-slate-500">
          <tr>
            <th className="pb-1 font-medium">Modelo</th>
            <th className="pb-1 text-right font-medium">Llamadas</th>
            <th className="pb-1 text-right font-medium">Tokens</th>
            <th className="pb-1 text-right font-medium">Lat. media</th>
            <th className="pb-1 text-right font-medium">Costo</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([model, r]) => (
            <tr key={model} className="border-t border-ink-700/70">
              <td className="py-1.5">
                <div className="text-slate-200">{modelLabel(model)}</div>
                <div className="font-mono text-[10px] text-slate-500">{[...r.sources].join(", ")}</div>
                <div className="mt-1 h-1 rounded-full bg-ink-700">
                  <motion.div className="h-1 rounded-full bg-pause" initial={{ width: 0 }} animate={{ width: `${((r.cost ?? 0) / totalCost) * 100}%` }} />
                </div>
              </td>
              <td className="text-right font-mono text-slate-300">{r.calls}</td>
              <td className="text-right font-mono text-slate-300">
                {int(r.input)}
                <span className="text-slate-500"> / {int(r.output)}</span>
              </td>
              <td className="text-right font-mono text-slate-300">{ms(r.latency / r.calls)}</td>
              <td className="text-right font-mono text-pause">{usd(r.cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
