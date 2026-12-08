// Barra lateral con todas las conversaciones anteriores, de todos los clientes,
// la más reciente arriba. Cada una lleva una etiqueta con el color de su cliente.
// Se puede plegar para dejarle más lugar al chat y al Observatorio.
import { clientColor, clientLabel, formatWhen } from "../lib/format";
import type { SessionListItem } from "../lib/types";

interface Props {
  sessions: SessionListItem[];
  activeThread: string | null;
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  onOpen: (threadId: string) => void;
  onNew: () => void;
}

export default function SessionSidebar({ sessions, activeThread, open, disabled, onToggle, onOpen, onNew }: Props) {
  if (!open) {
    return (
      <aside className="flex w-12 shrink-0 flex-col items-center gap-3 border-r border-brand-line bg-white/60 py-3">
        <button type="button" onClick={onToggle} aria-label="Mostrar conversaciones" title="Mostrar conversaciones" className="rounded-lg p-2 text-brand-ink/70 transition hover:bg-brand-ink/5">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M2 3h12M2 8h12M2 13h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
        <button type="button" disabled={disabled} onClick={onNew} aria-label="Nueva conversación" title="Nueva conversación" className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-red text-[18px] font-semibold leading-none text-white transition hover:bg-brand-redHover disabled:opacity-40">
          +
        </button>
      </aside>
    );
  }

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-brand-line bg-white/60">
      <div className="flex items-center justify-between px-4 pb-2 pt-3">
        <span className="eyebrow text-brand-ink/70">Conversaciones</span>
        <button type="button" onClick={onToggle} aria-label="Ocultar conversaciones" title="Ocultar conversaciones" className="rounded-lg p-1.5 text-brand-ink/60 transition hover:bg-brand-ink/5">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M9 2L4 7l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
      <div className="px-3 pb-3">
        <button type="button" disabled={disabled} onClick={onNew} className="btn-primary w-full py-2 text-[13px]">
          + Nueva conversación
        </button>
      </div>

      <nav aria-label="Conversaciones anteriores" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {!sessions.length && <p className="px-3 py-2 text-[12.5px] text-brand-muted">Todavía no hay conversaciones.</p>}
        <ul className="space-y-0.5">
          {sessions.map((x) => {
            const active = x.thread_id === activeThread;
            return (
              <li key={x.thread_id}>
                <button
                  type="button"
                  disabled={disabled}
                  aria-current={active ? "true" : undefined}
                  onClick={() => !active && onOpen(x.thread_id)}
                  className={`w-full rounded-xl px-3 py-2 text-left transition disabled:opacity-60 ${
                    active ? "bg-brand-ink/[0.07]" : "hover:bg-brand-ink/[0.04]"
                  }`}
                >
                  <div className={`truncate text-[13px] ${active ? "font-semibold text-brand-ink" : "text-brand-ink/85"}`}>
                    {x.title ?? "Conversación sin mensajes"}
                  </div>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="rounded-md border px-1.5 py-px text-[10.5px] font-semibold" style={clientColor(x.client_id)}>
                      {clientLabel(x.client_id)}
                    </span>
                    <span className="text-[11px] text-brand-muted">{formatWhen(x.updated_at)}</span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </aside>
  );
}
