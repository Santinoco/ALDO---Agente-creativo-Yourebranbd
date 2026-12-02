// El render corre en segundo plano en el backend: la tarjeta consulta su estado
// cada 2 segundos hasta que termina.

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { formatDuration } from "../../lib/format";
import type { RenderStatus } from "../../lib/types";

const POLL_MS = 2000;

export default function RenderCard({ threadId, initial }: { threadId: string; initial: RenderStatus }) {
  const [status, setStatus] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (status.state === "done" || status.state === "failed") return;
    const started = Date.now();
    let cancelled = false;
    const tick = window.setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    const poll = async () => {
      try {
        const next = await api.renderStatus(threadId, initial.render_id);
        if (cancelled) return;
        setStatus(next);
        if (next.state === "queued" || next.state === "running") window.setTimeout(poll, POLL_MS);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    };
    const first = window.setTimeout(poll, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(tick);
      window.clearTimeout(first);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, initial.render_id]);

  const url = api.renderVideoUrl(threadId, status.render_id);
  return (
    <div className="rounded-xl border border-ink-600 bg-ink-850 p-3.5">
      {error ? (
        <p className="text-[12.5px] text-bad">No se pudo consultar el render. {error}</p>
      ) : status.state === "done" ? (
        <>
          <h3 className="text-[14px] font-semibold text-white">Video editado</h3>
          <p className="mb-2 font-mono text-[11px] text-slate-500">{status.render_id} · {formatDuration(status.duration_s)}</p>
          <video controls playsInline src={url} className="max-h-[60vh] w-full max-w-xs rounded-lg bg-black" />
          <a href={url} download={`${status.render_id}.mp4`} className="mt-2 inline-block rounded-lg border border-ink-600 px-3 py-1 text-[12px] text-slate-200 hover:bg-white/5">
            Descargar
          </a>
        </>
      ) : status.state === "failed" ? (
        <>
          <h3 className="text-[14px] font-semibold text-bad">El render falló</h3>
          <p className="text-[12.5px] text-slate-300">{status.error ?? "sin detalle"}</p>
        </>
      ) : (
        <>
          <h3 className="text-[14px] font-semibold text-white">Renderizando el video…</h3>
          <p className="text-[12px] text-slate-400">
            {status.render_id} · {status.state === "queued" ? "en cola" : "en curso"} · {elapsed} s. Podés seguir conversando.
          </p>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-ink-700">
            <div className="h-full w-1/3 animate-[shimmer_1.4s_ease-in-out_infinite] rounded-full bg-tool" />
          </div>
        </>
      )}
      {status.warnings?.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-[12px] text-pause">
          {status.warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}
    </div>
  );
}
