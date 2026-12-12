// Panel de conversación con el agente. Cada respuesta lleva una etiqueta con
// las métricas de su turno; al hacer clic, el observatorio muestra ese turno.

import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { AgentSession } from "../../hooks/useAgentSession";
import { clientLabel, formatDuration, formatSize, usd } from "../../lib/format";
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
    <section className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-brand-line bg-white shadow-card">
      <div className="flex items-center justify-between border-b border-brand-line px-5 py-3">
        <div className="flex items-center gap-2.5">
          <h2 className="eyebrow text-brand-ink">Conversación con</h2>
          {s.clientId && (
            <span className="rounded-full bg-brand-red px-3 py-0.5 text-[13px] font-bold text-white">{clientLabel(s.clientId)}</span>
          )}
        </div>
        <span className="font-mono text-[10.5px] text-brand-muted">{s.threadId?.slice(0, 12) ?? "—"}</span>
      </div>

      <div ref={scroller} className="flex-1 space-y-3 overflow-y-auto px-5 py-5">
        {!s.items.length && !s.busy && (
          <div className="mx-auto mt-10 max-w-md text-center">
            <h3 className="mb-2 font-display text-[26px] font-black leading-tight tracking-[-0.02em]">
              Probá un pedido y mirá <span className="text-brand-red">cómo decide</span> el agente
            </h3>
            <p className="mb-5 text-[13.5px] text-brand-muted">
              Conversación nueva con <span className="font-semibold text-brand-ink">{s.clientId ? clientLabel(s.clientId) : "…"}</span>.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((sug) => (
                <button key={sug} onClick={() => setText(sug)} className="btn-outline py-1.5 text-[12.5px]">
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
                <div className="ml-auto w-fit max-w-[85%] rounded-3xl rounded-br-md bg-brand-ink px-4 py-2.5 text-[13.5px] text-white">
                  {item.text}
                  {item.videos?.map((v) => (
                    <div key={v.id} className="mt-1 text-[11.5px] text-white/60">▶ {v.filename} · {formatDuration(v.duration_s)} · {formatSize(v.size_bytes)}</div>
                  ))}
                </div>
              )}
              {item.kind === "agent" && (
                <div className="max-w-[92%]">
                  <div className="rounded-3xl rounded-bl-md bg-brand-soft px-4 py-3 text-[13.5px] leading-relaxed text-brand-ink">
                    <Markdown text={item.text} />
                  </div>
                  {item.turn !== undefined && stats[item.turn] && (
                    <TurnTag index={item.turn} stats={stats[item.turn]} roundTrip={s.turns[item.turn]?.roundTripMs} active={s.selectedTurn === item.turn} onClick={() => s.setSelectedTurn(item.turn!)} />
                  )}
                </div>
              )}
              {item.kind === "ideas" && <IdeaCards ideas={item.ideas} />}
              {item.kind === "notice" && (
                <div className="mx-auto w-fit rounded-full border border-dashed border-brand-ink/25 px-3.5 py-1 text-center text-[12px] text-brand-muted">{item.text}</div>
              )}
              {item.kind === "error" && (
                <div className="rounded-2xl border border-brand-red/30 bg-brand-red/5 px-4 py-2.5 text-[12.5px] text-brand-red">{item.text}</div>
              )}
              {item.kind === "approval" && (
                <ApprovalCard requests={item.requests} resolved={item.resolved} busy={s.busy} onResolve={(a, c, e) => s.resolveApproval(item.id, a, c, e)} />
              )}
              {item.kind === "render" && s.threadId && <RenderCard threadId={s.threadId} initial={item.render} />}
            </motion.div>
          ))}
        </AnimatePresence>

        {s.busy && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex items-center gap-2 text-[12.5px] text-brand-muted">
            <span className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <motion.i key={i} className="h-1.5 w-1.5 rounded-full bg-brand-red" animate={{ y: [0, -4, 0] }} transition={{ duration: 0.7, repeat: Infinity, delay: i * 0.12 }} />
              ))}
            </span>
            El agente está trabajando… <span className="font-mono text-brand-red">{liveMs !== null ? ms(liveMs) : ""}</span>
          </motion.div>
        )}
      </div>

      {(s.pendingVideos.length > 0 || s.upload) && (
        <div className="flex flex-wrap gap-2 border-t border-brand-line px-5 pt-2.5">
          {s.pendingVideos.map((v, i) => (
            <span key={v.id} className="flex items-center gap-2 rounded-full border border-brand-line bg-brand-paper px-3 py-1 text-[11.5px]">
              ▶ {v.filename} <span className="font-mono text-brand-muted">{formatSize(v.size_bytes)}</span>
              <button onClick={() => s.removeVideo(i)} className="text-brand-muted hover:text-brand-red">✕</button>
            </span>
          ))}
          {s.upload && (
            <span className="flex items-center gap-2 rounded-full border border-brand-line bg-brand-paper px-3 py-1 text-[11.5px]">
              ⏳ {s.upload.name}
              <span className="h-1 w-20 overflow-hidden rounded-full bg-brand-line"><span className="block h-full bg-brand-red" style={{ width: `${s.upload.percent}%` }} /></span>
              {s.upload.percent}%
            </span>
          )}
        </div>
      )}

      <form
        className="flex items-end gap-2 border-t border-brand-line p-3"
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
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-brand-ink/15 text-lg text-brand-muted transition hover:border-brand-red hover:text-brand-red disabled:opacity-40"
        >
          +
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
          className="max-h-40 min-h-11 flex-1 resize-none rounded-3xl border border-brand-ink/15 bg-brand-paper px-4 py-3 text-[13.5px] text-brand-ink outline-none transition placeholder:text-brand-muted/70 focus:border-brand-red focus:bg-white disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={blocked || !!s.upload || (!text.trim() && !s.pendingVideos.length)}
          className="btn-primary h-11 shrink-0 text-[13px]"
        >
          Enviar →
        </button>
      </form>
    </section>
  );
}

function TurnTag({ index, stats, roundTrip, active, onClick }: { index: number; stats: TurnStats; roundTrip?: number; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-full px-2.5 py-0.5 font-mono text-[10.5px] transition ${active ? "bg-brand-ink text-white" : "text-brand-muted hover:bg-brand-soft hover:text-brand-ink"}`}
    >
      <span className={`font-semibold ${active ? "text-white" : "text-brand-red"}`}>T{index + 1}</span>
      <span>{ms(roundTrip ?? stats.serverMs)}</span>
      <span className="font-semibold">{usd(stats.cost)}</span>
      <span>{stats.inputTokens}→{stats.outputTokens} tok</span>
      {stats.models.map((m) => <span key={m}>{modelLabel(m)}</span>)}
      {stats.tools.length > 0 && <span className={active ? "text-white/70" : ""}>{stats.tools.map((t) => t.tool).join(" · ")}</span>}
    </button>
  );
}
