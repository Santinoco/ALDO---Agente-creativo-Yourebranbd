import { motion } from "framer-motion";
import type { GeneratedIdea } from "../../lib/types";

export default function IdeaCards({ ideas }: { ideas: GeneratedIdea[] }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {ideas.map((idea, i) => (
        <motion.article
          key={idea.id}
          initial={{ opacity: 0, y: 12, rotateX: -12 }}
          animate={{ opacity: 1, y: 0, rotateX: 0 }}
          transition={{ delay: i * 0.08, type: "spring", stiffness: 200, damping: 20 }}
          whileHover={{ y: -3 }}
          className="rounded-xl border border-ink-600 bg-gradient-to-b from-ink-800 to-ink-850 p-3 [transform-style:preserve-3d]"
        >
          <h4 className="mb-1.5 text-[13.5px] font-semibold text-white">{idea.title}</h4>
          <div className="mb-2 flex flex-wrap gap-1">
            <Chip tone={idea.content_type === "ugc" ? "#2dd4bf" : "#8b7cff"}>{idea.content_type === "ugc" ? "UGC" : "Diseño"}</Chip>
            <Chip>{idea.format}</Chip>
            <Chip>{idea.pillar}</Chip>
            {idea.refined_from && <Chip tone="#fbbf24">ajuste de {idea.refined_from}</Chip>}
          </div>
          <p className="mb-1.5 text-[12.5px] text-slate-300">{idea.description}</p>
          <p className="text-[11.5px] text-slate-500">{idea.rationale}</p>
          <div className="mt-2 font-mono text-[10px] text-slate-600">{idea.id}</div>
        </motion.article>
      ))}
    </div>
  );
}

export function Chip({ children, tone }: { children: React.ReactNode; tone?: string }) {
  return (
    <span
      className="rounded-full px-2 py-px text-[10.5px]"
      style={{ background: tone ? `${tone}22` : "rgba(148,163,184,.12)", color: tone ?? "#94a3b8" }}
    >
      {children}
    </span>
  );
}
