import { motion } from "framer-motion";
import type { GeneratedIdea } from "../../lib/types";

export default function IdeaCards({ ideas }: { ideas: GeneratedIdea[] }) {
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {ideas.map((idea, i) => (
        <motion.article
          key={idea.id}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: i * 0.08, type: "spring", stiffness: 200, damping: 20 }}
          whileHover={{ y: -3 }}
          className="rounded-2xl border border-brand-line bg-white p-4 shadow-card"
        >
          <h4 className="mb-2 font-display text-[15px] font-extrabold leading-snug tracking-[-0.01em]">{idea.title}</h4>
          <div className="mb-2.5 flex flex-wrap gap-1">
            <Chip strong>{idea.content_type === "ugc" ? "UGC" : "Diseño"}</Chip>
            <Chip>{idea.format}</Chip>
            <Chip>{idea.pillar}</Chip>
            {idea.refined_from && <Chip>ajuste de {idea.refined_from}</Chip>}
          </div>
          <p className="mb-1.5 text-[12.5px] leading-relaxed text-brand-ink/90">{idea.description}</p>
          <p className="text-[11.5px] leading-relaxed text-brand-muted">{idea.rationale}</p>
          <div className="mt-2.5 font-mono text-[10px] text-brand-muted/70">{idea.id}</div>
        </motion.article>
      ))}
    </div>
  );
}

/** Pastilla con tilde roja, como las de servicios del sitio. */
export function Chip({ children, strong }: { children: React.ReactNode; strong?: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${
        strong ? "bg-brand-ink text-white" : "border border-brand-line bg-brand-paper text-brand-ink/80"
      }`}
    >
      <span className="text-brand-red">✓</span>
      {children}
    </span>
  );
}
