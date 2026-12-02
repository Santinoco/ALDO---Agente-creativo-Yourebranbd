// Panel de conversación con el agente. Cada respuesta lleva una etiqueta con
// las métricas de su turno; al hacer clic, el observatorio muestra ese turno.

import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { AgentSession } from "../../hooks/useAgentSession";
import { formatDuration, formatSize, usd } from "../../lib/format";
import { modelLabel } from "../../lib/pricing";
import { ms, type TurnStats } from "../../lib/trace";
import ApprovalCard from "./ApprovalCard";
import IdeaCards from "./IdeaCards";
import Markdown from "./Markdown";
import RenderCard from "./RenderCard";

const SUGGESTIONS = [
  "Necesito 3 ideas UGC para el feed",
  "Dame ideas",
  "Refiná la primera idea: más corta y con humor",
  "Guardá en Notion la mejor idea",
];

export default function ChatPanel({ s, stats, liveMs }: { s: AgentSession; stats: TurnStats[]; liveMs: number | null }) {
  const [text, setText] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [s.items.length, s.busy]);

  const submit = async () => {
    const value = text;
    setText("");
    const ok = await s.send(value);
    if (!ok && value) setText(value);
  };

  const blocked = s.busy || s.paused || s.opening;
  return (
    <section className="flex min-h-0 flex-col rounded-2xl border border-ink-700 bg-ink-900/70 backdrop-blur">
      <div className="flex items-center justify-between border-b border-ink-700 px-4 py-2.5">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">Conversación</h2>
        <span className="font-mono text-[10.5px] text-slate-600">{s.threadId?.slice(0, 12) ?? "—"}</span>
      </div>

      <div ref={scroller} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {!s.items.length && !s.busy && (
          <div className="mx-auto mt-10 max-w-sm text-center">
            <p className="mb-4 text-sm text-slate-400">
              Conversación nueva con <span className="font-semibold text-white">{s.clientId || "…"}</span>. Probá un pedido y mirá cómo decide el agente.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((sug) => (
                <button key={sug} onClick={() => setText(sug)} className="rounded-full border border-ink-600 px-3 py-1 text-[12px] text-slate-300 transition hover:border-model hover:text-white">
                  {sug}
                </button>
              ))}
            </div>
          </div>
        )}

        <AnimatePresence initial={false}>
          {s.items.map((item) => (
            <motion.div key={item.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
              {item.kind === "user" && (
                <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-gradient-to-br from-model/30 to-model/10 px-3.5 py-2 text-[13.5px] text-slate-100 ring-1 ring-model/30">
                  {item.text}
                  {item.videos?.map((v) => (
                    <div key={v.id} className="mt-1 text-[11.5px] text-slate-400">▶ {v.filename} · {formatDuration(v.duration_s)} · {formatSize(v.size_bytes)}</div>
                  ))}
                </div>
              )}
              {item.kind === "agent" && (
                <div className="max-w-[92%]">
                  <div className="rounded-2xl rounded-bl-sm border border-ink-600 bg-ink-850 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-slate-200">
                    <Markdown text={item.text} />
                  </div>
                  {item.turn !== undefined && stats[item.turn] && (
                    <TurnTag index={item.turn} stats={stats[item.turn]} roundTrip={s.turns[item.turn]?.roundTripMs} active={s.selectedTurn === item.turn} onClick={() => s.setSelectedTurn(item.turn!)} />
                  )}
                </div>
              )}
              {item.kind === "ideas" && <IdeaCards ideas={item.ideas} />}
              {item.kind === "notice" && <div className="mx-auto w-fit rounded-full border border-dashed border-pause/50 px-3 py-1 text-center text-[12px] text-pause">{item.text}</div>}
              {item.kind === "error" && <div className="rounded-xl border border-bad/50 bg-bad/5 px-3 py-2 text-[12.5px] text-bad">{item.text}</div>}
              {item.kind === "approval" && (
                <ApprovalCard requests={item.requests} resolved={item.resolved} busy={s.busy} onResolve={(a, c, e) => s.resolveApproval(item.id, a, c, e)} />
              )}
              {item.kind === "render" && s.threadId && <RenderCard threadId={s.threadId} initial={item.render} />}
            </motion.div>
          ))}
        </AnimatePresence>

        {s.busy && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex items-center gap-2 text-[12.5px] text-slate-400">
            <span className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <motion.i key={i} className="h-1.5 w-1.5 rounded-full bg-model" animate={{ y: [0, -4, 0] }} transition={{ duration: 0.7, repeat: Infinity, delay: i * 0.12 }} />
              ))}
            </span>
            El agente está trabajando… <span className="font-mono text-model">{liveMs !== null ? ms(liveMs) : ""}</span>
          </motion.div>
        )}
      </div>

      {(s.pendingVideos.length > 0 || s.upload) && (
        <div className="flex flex-wrap gap-2 border-t border-ink-700 px-4 pt-2">
          {s.pendingVideos.map((v, i) => (
            <span key={v.id} className="flex items-center gap-2 rounded-lg border border-ink-600 bg-ink-850 px-2 py-1 text-[11.5px] text-slate-300">
              ▶ {v.filename} <span className="font-mono text-slate-500">{formatSize(v.size_bytes)}</span>
              <button onClick={() => s.removeVideo(i)} className="text-slate-500 hover:text-white">✕</button>
            </span>
          ))}
          {s.upload && (
            <span className="flex items-center gap-2 rounded-lg border border-ink-600 bg-ink-850 px-2 py-1 text-[11.5px] text-slate-300">
              ⏳ {s.upload.name}
              <span className="h-1 w-20 overflow-hidden rounded-full bg-ink-700"><span className="block h-full bg-tool" style={{ width: `${s.upload.percent}%` }} /></span>
              {s.upload.percent}%
            </span>
          )}
        </div>
      )}

      <form
        className="flex items-end gap-2 border-t border-ink-700 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input ref={fileInput} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) s.attachVideo(f); e.target.value = ""; }} />
        <button
          type="button"
          title="Adjuntar video (MP4 o MOV)"
          disabled={blocked || !!s.upload}
          onClick={() => fileInput.current?.click()}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-ink-600 text-slate-400 transition hover:border-tool hover:text-tool disabled:opacity-40"
        >
          ＋
        </button>
        <textarea
          value={text}
          disabled={blocked}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          placeholder={s.paused ? "Primero aprobá o rechazá la pausa de arriba…" : "Escribí tu pedido… (Enter envía, Shift+Enter salto de línea)"}
          className="max-h-40 min-h-10 flex-1 resize-none rounded-xl border border-ink-600 bg-ink-850 px-3 py-2.5 text-[13.5px] text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-model focus:shadow-glow disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={blocked || !!s.upload || (!text.trim() && !s.pendingVideos.length)}
          className="h-10 shrink-0 rounded-xl bg-gradient-to-r from-model to-[#6d5dfc] px-4 text-[13px] font-semibold text-white shadow-glow transition hover:brightness-110 disabled:opacity-40 disabled:shadow-none"
        >
          Enviar
        </button>
      </form>
    </section>
  );
}

function TurnTag({ index, stats, roundTrip, active, onClick }: { index: number; stats: TurnStats; roundTrip?: number; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] transition ${active ? "bg-model/15 text-slate-200" : "text-slate-500 hover:text-slate-300"}`}
    >
      <span className="text-model">T{index + 1}</span>
      <span>{ms(roundTrip ?? stats.serverMs)}</span>
      <span className="text-pause">{usd(stats.cost)}</span>
      <span>{stats.inputTokens}→{stats.outputTokens} tok</span>
      {stats.models.map((m) => <span key={m}>{modelLabel(m)}</span>)}
      {stats.tools.length > 0 && <span className="text-tool">{stats.tools.map((t) => t.tool).join(" · ")}</span>}
    </button>
  );
}
