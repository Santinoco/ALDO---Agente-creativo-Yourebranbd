// La pausa del grafo (human-in-the-loop): aprobar, aprobar modificando o
// rechazar con un comentario. Para guardar ideas, cada campo editable se puede
// corregir; solo viajan los campos que la persona cambió.

import { motion } from "framer-motion";
import { useState } from "react";
import { formatDuration } from "../../lib/format";
import type { ApprovalRequest } from "../../lib/types";

const IDEA_FIELDS: [string, string, "input" | "textarea"][] = [
  ["title", "Título", "input"],
  ["format", "Formato", "input"],
  ["pillar", "Pilar", "input"],
  ["description", "Descripción", "textarea"],
  ["rationale", "Por qué encaja", "textarea"],
];

interface Props {
  requests: ApprovalRequest[];
  resolved?: { approved: boolean; comment?: string; changed: number };
  busy: boolean;
  onResolve: (approved: boolean, comment: string, edits: Record<string, any> | null) => void;
}

export default function ApprovalCard({ requests, resolved, busy, onResolve }: Props) {
  const [comment, setComment] = useState("");
  // Valores editados: call_id → idea_id → campo → valor.
  const [values, setValues] = useState<Record<string, Record<string, Record<string, string>>>>({});
  const isRender = requests.every((r) => r.tool === "render_video");
  const isSave = requests.every((r) => r.tool === "save_ideas_to_notion");
  const title = isRender ? "Aprobá el plan de edición" : isSave ? "Aprobá qué se guarda en Notion" : "Aprobá lo que va a hacer el agente";

  const original = (callId: string, ideaId: string, field: string) =>
    String(requests.find((r) => r.call_id === callId)?.preview?.ideas?.find((i: any) => i.id === ideaId)?.[field] ?? "");

  const edits = () => {
    const out: Record<string, any> = {};
    for (const [callId, byIdea] of Object.entries(values))
      for (const [ideaId, fields] of Object.entries(byIdea))
        for (const [field, value] of Object.entries(fields))
          if (value.trim() !== original(callId, ideaId, field).trim()) ((out[callId] ??= {})[ideaId] ??= {})[field] = value.trim();
    return Object.keys(out).length ? out : null;
  };

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      className={`rounded-xl border p-3.5 ${resolved ? "border-ink-600 bg-ink-850" : "border-pause/60 bg-pause/5 shadow-[0_0_30px_rgba(251,191,36,.12)]"}`}
    >
      <div className="mb-1 flex items-center gap-2">
        <span className="text-pause">⏸</span>
        <h3 className="text-[14px] font-semibold text-white">{title}</h3>
      </div>
      <p className="mb-3 text-[12px] text-slate-400">
        El grafo está detenido en <code className="font-mono text-pause">await_approval</code>: nada se ejecuta hasta que decidas.
      </p>

      {requests.map((r) =>
        r.tool === "render_video" ? (
          <PlanPreview key={r.call_id} plan={r.preview ?? {}} />
        ) : r.tool === "save_ideas_to_notion" ? (
          <div key={r.call_id} className="space-y-3">
            {(r.preview?.ideas ?? []).map((idea: any) => {
              const editable = new Set<string>(r.preview?.editable_fields ?? []);
              return (
                <div key={idea.id} className="border-t border-ink-700 pt-2">
                  <div className="mb-1 font-mono text-[10.5px] text-slate-500">{idea.id} · {idea.content_type === "ugc" ? "UGC" : "Diseño"}</div>
                  {IDEA_FIELDS.filter(([f]) => editable.has(f)).map(([field, label, tag]) => {
                    const value = values[r.call_id]?.[idea.id]?.[field] ?? String(idea[field] ?? "");
                    const changed = value.trim() !== String(idea[field] ?? "").trim();
                    const set = (v: string) =>
                      setValues((prev) => ({ ...prev, [r.call_id]: { ...prev[r.call_id], [idea.id]: { ...prev[r.call_id]?.[idea.id], [field]: v } } }));
                    const cls = `w-full rounded-md border bg-ink-900 px-2 py-1 text-[12.5px] text-slate-200 outline-none focus:border-model ${changed ? "border-pause" : "border-ink-600"}`;
                    return (
                      <label key={field} className="mb-1.5 block">
                        <span className="text-[10.5px] text-slate-500">{label}</span>
                        {tag === "input" ? (
                          <input className={cls} value={value} disabled={!!resolved} onChange={(e) => set(e.target.value)} />
                        ) : (
                          <textarea className={`${cls} h-14 resize-none`} value={value} disabled={!!resolved} onChange={(e) => set(e.target.value)} />
                        )}
                      </label>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ) : (
          <div key={r.call_id} className="mb-2">
            <code className="font-mono text-[12px] text-tool">{r.tool}</code>
            <pre className="mt-1 max-h-48 overflow-auto rounded bg-black/40 p-2 font-mono text-[11px] text-slate-300">
              {JSON.stringify(r.preview ?? r.arguments, null, 2)}
            </pre>
          </div>
        ),
      )}

      {resolved ? (
        <p className={`mt-3 text-[12.5px] ${resolved.approved ? "text-good" : "text-bad"}`}>
          {resolved.approved ? "✓ Aprobado" : "✗ Rechazado"}
          {resolved.changed ? ` con cambios en ${resolved.changed} campo(s)` : ""}
          {resolved.comment ? `: «${resolved.comment}»` : ""}
        </p>
      ) : (
        <>
          <textarea
            className="mt-3 h-14 w-full resize-none rounded-md border border-ink-600 bg-ink-900 px-2 py-1.5 text-[12.5px] text-slate-200 outline-none focus:border-model"
            placeholder={isSave ? "Si lo rechazás, contale qué cambiar. Ej.: guardá solo la primera" : "Si lo rechazás, contale qué cambiar"}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="mt-2 flex gap-2">
            <button
              disabled={busy}
              onClick={() => onResolve(true, comment, edits())}
              className="rounded-lg bg-good/90 px-3 py-1.5 text-[12.5px] font-semibold text-ink-950 transition hover:bg-good disabled:opacity-40"
            >
              {isRender ? "Aprobar y renderizar" : isSave ? "Guardar en Notion" : "Aprobar"}
            </button>
            <button
              disabled={busy}
              onClick={() => onResolve(false, comment, null)}
              className="rounded-lg border border-bad/60 px-3 py-1.5 text-[12.5px] text-bad transition hover:bg-bad/10 disabled:opacity-40"
            >
              Rechazar
            </button>
          </div>
        </>
      )}
    </motion.div>
  );
}

function PlanPreview({ plan }: { plan: any }) {
  const row = (label: string, value: React.ReactNode) =>
    value ? (
      <>
        <dt className="text-slate-500">{label}</dt>
        <dd className="text-slate-200">{value}</dd>
      </>
    ) : null;
  return (
    <>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-[12.5px]">
        {row("Tipo", plan.tipo)}
        {row("Gancho", plan.gancho)}
        {row("Duración", plan.duracion_estimada_s != null ? formatDuration(plan.duracion_estimada_s) : null)}
        {row(
          "Tramos",
          plan.tramos?.length ? (
            <ol className="list-decimal pl-4">
              {plan.tramos.map((t: any, i: number) => (
                <li key={i}>
                  {Number(t.de_s).toFixed(1)} s → {Number(t.a_s).toFixed(1)} s · {t.para}
                  {t.b_roll ? ` · ${t.b_roll} b-roll` : ""}
                </li>
              ))}
            </ol>
          ) : null,
        )}
        {row("Subtítulos", plan.subtitulos === "palabra" ? "palabra por palabra" : plan.subtitulos)}
        {row("Textos", (plan.textos_en_pantalla ?? []).join(" · "))}
        {row("Música", plan.musica)}
        {row("Cierre", plan.cierre)}
        {row("Red", plan.red)}
      </dl>
      {plan.advertencias?.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-[12px] text-pause">
          {plan.advertencias.map((w: string, i: number) => <li key={i}>{w}</li>)}
        </ul>
      )}
    </>
  );
}
