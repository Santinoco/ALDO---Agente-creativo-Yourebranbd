// Selector del cliente con el que se trabaja: un botón bien visible con el cliente
// activo que despliega la lista. Con muchos clientes aparece un buscador.
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { clientColor, clientLabel } from "../lib/format";

const SEARCH_FROM = 6; // a partir de cuántos clientes se muestra el buscador

interface Props {
  clients: string[];
  value: string;
  disabled: boolean;
  onChange: (client: string) => void;
}

export default function ClientPicker({ clients, value, disabled, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);

  // Se cierra con un clic afuera o con Escape.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const shown = clients.filter((c) => clientLabel(c).toLowerCase().includes(query.trim().toLowerCase()));
  const pick = (client: string) => {
    setOpen(false);
    if (client !== value) onChange(client);
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Cliente: ${value ? clientLabel(value) : "ninguno"}. Cambiar de cliente`}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2.5 rounded-full border border-brand-ink/15 bg-white py-1 pl-4 pr-1.5 transition hover:border-brand-ink/40 disabled:opacity-50"
      >
        <span className="eyebrow text-brand-ink/70">Cliente</span>
        <span className="flex items-center gap-2 rounded-full bg-brand-red px-3.5 py-1.5 text-[13px] font-semibold text-white">
          {value ? clientLabel(value) : "Elegir…"}
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className={`transition ${open ? "rotate-180" : ""}`}>
            <path d="M1 3l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.12 }}
            className="absolute right-0 z-30 mt-2 w-64 overflow-hidden rounded-2xl border border-brand-line bg-white shadow-card"
          >
            {clients.length >= SEARCH_FROM && (
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar cliente…"
                className="w-full border-b border-brand-line px-4 py-2.5 text-[13px] outline-none"
              />
            )}
            <ul role="listbox" aria-label="Clientes" className="max-h-72 overflow-y-auto py-1.5">
              {shown.map((c) => (
                <li key={c}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={c === value}
                    onClick={() => pick(c)}
                    className={`flex w-full items-center gap-2.5 px-4 py-2 text-left text-[13px] transition hover:bg-brand-ink/5 ${
                      c === value ? "font-semibold" : ""
                    }`}
                  >
                    <span className="h-2.5 w-2.5 rounded-full border" style={clientColor(c)} />
                    <span className="flex-1">{clientLabel(c)}</span>
                    {c === value && <span className="text-brand-red">✓</span>}
                  </button>
                </li>
              ))}
              {!shown.length && <li className="px-4 py-2 text-[12.5px] text-brand-muted">Ningún cliente coincide.</li>}
            </ul>
            <p className="border-t border-brand-line px-4 py-2 text-[11px] text-brand-muted">
              Cambiar de cliente abre su última conversación.
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
