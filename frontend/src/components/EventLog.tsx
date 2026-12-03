// Todos los eventos del turno en orden, como los emite core/trace.py. Lo que
// pasó adentro de una tool va con sangría. Los eventos se van "encendiendo" a
// medida que avanza la reproducción.

import { AnimatePresence, motion } from "framer-motion";
import { useState } from "react";
import { describeEvent, ms, TONE_TEXT } from "../lib/trace";
import type { TraceEvent } from "../lib/types";

export default function EventLog({ events, replayMs }: { events: TraceEvent[]; replayMs: number }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!events.length) return <div className="grid h-full place-items-center text-sm text-slate-500">Sin eventos todavía.</div>;
  return (
    <div className="h-full overflow-y-auto pr-1">
      <AnimatePresence initial={false}>
        {events.map((e, i) => {
          const d = describeEvent(e);
          const reached = e.at_ms <= replayMs + 1;
          return (
            <motion.div
              key={`${e.run_id}-${i}`}
              layout
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: reached ? 1 : 0.35, x: 0 }}
              transition={{ delay: Math.min(i * 0.02, 0.4) }}
              className="cursor-pointer rounded-md px-2 py-1 hover:bg-white/5"
              style={{ paddingLeft: 8 + e.depth * 18 }}
              onClick={() => setOpen(open === i ? null : i)}
            >
              <div className="flex items-start gap-2">
                <span className={`w-4 shrink-0 text-center text-xs ${TONE_TEXT[d.tone]}`}>{d.icon}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] text-slate-200">{d.title}</div>
                  {d.detail && <div className="truncate font-mono text-[10.5px] text-slate-500">{d.detail}</div>}
                </div>
                <span className="shrink-0 font-mono text-[10.5px] text-slate-500">+{ms(e.at_ms)}</span>
              </div>
              {open === i && (
                <pre className="mt-1 max-h-48 overflow-auto rounded bg-black/40 p-2 font-mono text-[10.5px] text-slate-300">
                  {JSON.stringify({ event: e.event, depth: e.depth, fields: e.fields, private: e.private }, null, 2)}
                </pre>
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
