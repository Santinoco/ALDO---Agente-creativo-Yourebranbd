// Convierte los eventos crudos de un turno (`events` de la API) en lo que
// muestra la pantalla: llamadas a modelos, tramos de tools, el recorrido por el
// grafo y una descripción en palabras de cada evento.

import { costOf } from "./pricing";
import type { TraceEvent, TurnRecord } from "./types";

export interface LlmCall {
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  startMs: number;
  endMs: number;
  depth: number;
  cost: number | null;
  /** "agente" si la hizo el loop principal; si no, la tool desde la que se llamó. */
  source: string;
  attempts: number;
  toolsRequested: string[];
}

export interface ToolSpan {
  tool: string;
  startMs: number;
  endMs: number;
  ok: boolean | null;
  errorType: string | null;
  args: Record<string, any> | undefined;
}

export interface TurnStats {
  llmCalls: LlmCall[];
  tools: ToolSpan[];
  cost: number | null; // null si ningún modelo tiene precio conocido
  unpricedModels: string[];
  inputTokens: number;
  outputTokens: number;
  serverMs: number;
  models: string[];
}

export function toolSpans(events: TraceEvent[]): ToolSpan[] {
  const spans: ToolSpan[] = [];
  const open = new Map<string, ToolSpan[]>();
  for (const e of events) {
    if (e.event === "tool_start") {
      const span: ToolSpan = { tool: e.fields.tool, startMs: e.at_ms, endMs: e.at_ms, ok: null, errorType: null, args: e.private?.arguments };
      spans.push(span);
      open.set(span.tool, [...(open.get(span.tool) ?? []), span]);
    } else if (e.event === "tool_call" || e.event === "tool_skipped") {
      const queue = open.get(e.fields.tool) ?? [];
      const span = queue.shift();
      const ok = e.event === "tool_call" ? Boolean(e.fields.ok) : false;
      if (span) {
        span.endMs = e.at_ms;
        span.ok = ok;
        span.errorType = e.fields.error_type ?? null;
      } else {
        // Una tool que no pasó por tool_start (por ejemplo, salteada): tramo de largo cero.
        const latency = Number(e.fields.latency_ms ?? 0);
        spans.push({ tool: e.fields.tool, startMs: e.at_ms - latency, endMs: e.at_ms, ok, errorType: e.fields.error_type ?? null, args: undefined });
      }
    }
  }
  return spans;
}

export function llmCalls(events: TraceEvent[], tools: ToolSpan[] = toolSpans(events)): LlmCall[] {
  return events
    .filter((e) => e.event === "llm_turn" || e.event === "llm_call")
    .map((e) => {
      const f = e.fields;
      const latency = Number(f.latency_ms ?? 0);
      const input = Number(f.input_tokens ?? 0);
      const output = Number(f.output_tokens ?? 0);
      const owner = e.depth > 0 ? tools.find((t) => t.startMs <= e.at_ms && e.at_ms <= t.endMs + 1) : undefined;
      return {
        model: String(f.model ?? "?"),
        provider: String(f.provider ?? "?"),
        inputTokens: input,
        outputTokens: output,
        latencyMs: latency,
        startMs: Math.max(0, e.at_ms - latency),
        endMs: e.at_ms,
        depth: e.depth,
        cost: costOf(f.model, input, output),
        source: e.depth === 0 ? "agente" : owner?.tool ?? "tool",
        attempts: Number(f.attempts ?? 1),
        toolsRequested: (e.private?.tool_calls ?? []).map((c: any) => c.tool),
      };
    });
}

export function turnStats(turn: TurnRecord): TurnStats {
  const events = turn.response.events;
  const tools = toolSpans(events);
  const calls = llmCalls(events, tools);
  const priced = calls.filter((c) => c.cost !== null);
  const unpriced = [...new Set(calls.filter((c) => c.cost === null).map((c) => c.model))];
  return {
    llmCalls: calls,
    tools,
    cost: priced.length ? priced.reduce((sum, c) => sum + (c.cost ?? 0), 0) : null,
    unpricedModels: unpriced,
    inputTokens: turn.response.input_tokens,
    outputTokens: turn.response.output_tokens,
    serverMs: events.length ? Math.max(...events.map((e) => e.at_ms)) : 0,
    models: [...new Set(calls.map((c) => c.model))],
  };
}

// --- Recorrido por el grafo ---------------------------------------------------

/** Nodos del grafo de LangGraph (creative/graph.py) más una por cada tool. */
export type GraphNodeId = "start" | "smalltalk" | "call_model" | "run_tools" | "await_approval" | "step_limit" | "end" | `tool:${string}`;

export interface PathStep {
  node: GraphNodeId;
  atMs: number;
  label: string;
  tone: Tone;
}

const ROUTE_TO_NODE: Record<string, GraphNodeId> = {
  run_tools: "run_tools",
  await_approval: "await_approval",
  step_limit: "step_limit",
  smalltalk: "smalltalk",
  __end__: "end",
};

/** El orden en que el turno pasó por los nodos, para animarlo. */
export function graphPath(events: TraceEvent[]): PathStep[] {
  const steps: PathStep[] = [];
  const push = (node: GraphNodeId, atMs: number, label: string, tone: Tone) => {
    const last = steps[steps.length - 1];
    if (last && last.node === node) {
      last.label = label;
      last.tone = tone;
      return;
    }
    steps.push({ node, atMs, label, tone });
  };
  for (const e of events) {
    if (e.depth > 0) continue;
    const f = e.fields;
    switch (e.event) {
      case "turn_start":
        push("start", e.at_ms, "Mensaje de la persona", "neutral");
        break;
      case "turn_resumed":
        push("await_approval", e.at_ms, f.approved ? "La persona aprobó" : "La persona rechazó", f.approved ? "good" : "bad");
        break;
      case "llm_turn": {
        const calls = (e.private?.tool_calls ?? []).map((c: any) => c.tool);
        push("call_model", e.at_ms, calls.length ? `Decide: ${calls.join(", ")}` : "Responde con texto", "model");
        break;
      }
      case "llm_call_failed":
      case "model_error":
        push("call_model", e.at_ms, `Falló: ${errorLabel(f.error)}`, "bad");
        break;
      case "route": {
        const node = ROUTE_TO_NODE[f.to];
        if (node && node !== "end") push(node, e.at_ms, String(f.reason ?? ""), node === "await_approval" ? "pause" : node === "step_limit" ? "bad" : node === "smalltalk" ? "good" : "tool");
        break;
      }
      case "tool_start":
        push(`tool:${f.tool}`, e.at_ms, `Ejecuta ${f.tool}`, "tool");
        break;
      case "tool_call":
        push(`tool:${f.tool}`, e.at_ms, f.ok ? `${f.tool} ✓` : `${f.tool} ✗ ${f.error_type ?? ""}`, f.ok ? "good" : "bad");
        break;
      case "approval_requested":
      case "turn_paused":
        push("await_approval", e.at_ms, "En pausa: espera aprobación", "pause");
        break;
      case "turn_end":
        push("end", e.at_ms, "Fin del turno", "neutral");
        break;
    }
  }
  return steps;
}

// --- Descripción de eventos ----------------------------------------------------

export type Tone = "model" | "tool" | "pause" | "good" | "bad" | "neutral" | "data";

export interface EventDescription {
  icon: string;
  title: string;
  detail: string;
  tone: Tone;
}

const ERROR_LABELS: Record<string, string> = {
  RateLimitError: "Límite de uso del proveedor",
  TransientProviderError: "Falla temporal del proveedor",
  ProviderTimeoutError: "El proveedor tardó demasiado",
  ProviderConfigurationError: "Clave, permiso o modelo inválido",
  InvalidRequestError: "El proveedor rechazó el pedido",
  RefusedOutputError: "El modelo se negó a responder",
  TruncatedOutputError: "Respuesta cortada por el límite de tokens",
  InvalidOutputError: "La salida del modelo no tiene la forma esperada",
  NotEnoughIdeasError: "El modelo devolvió menos ideas de las pedidas",
  missing_brand: "La marca no tiene información cargada",
  validation_error: "Argumentos inválidos",
  unknown_tool: "El modelo pidió una tool que no existe",
  timeout: "La tool superó su tiempo máximo",
  rejected_by_user: "La persona lo rechazó",
  approval_required: "Faltaba la aprobación de una persona",
  invalid_approval_request: "Pedido inválido: no había nada que aprobar",
  invalid_edits: "Los cambios no son válidos: no se guardó nada",
  unknown_idea: "Esa idea no existe en esta conversación",
  NotionConfigurationError: "Notion mal configurado",
  NotionRequestError: "Notion rechazó el pedido",
  TransientNotionError: "Falla temporal de Notion",
  unknown_plan: "El plan pedido no existe",
};
export const errorLabel = (type?: string | null) => (type ? ERROR_LABELS[type] ?? type : "error desconocido");

export function argsText(args: Record<string, any> | undefined): string {
  const entries = Object.entries(args ?? {});
  if (!entries.length) return "sin argumentos";
  return entries.map(([k, v]) => `${k}=${typeof v === "string" ? `"${v}"` : JSON.stringify(v)}`).join(", ");
}

export const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`);

export function describeEvent(e: TraceEvent): EventDescription {
  const f = e.fields;
  const p = e.private ?? {};
  const tokens = `${f.input_tokens} → ${f.output_tokens} tok`;
  const msg = p.message ? ` · ${p.message}` : "";
  switch (e.event) {
    case "turn_start":
      return { icon: "▸", title: "Turno iniciado", detail: `${f.message_chars} caracteres · historial: ${f.history_messages} mensajes`, tone: "neutral" };
    case "llm_turn": {
      const calls = p.tool_calls ?? [];
      const title = f.malformed_tool_call
        ? "Pedido de tool mal armado"
        : calls.length
          ? `Decide usar ${calls.map((c: any) => c.tool).join(", ")}`
          : "Responde con texto";
      return { icon: "◆", title, detail: `${f.model} · ${tokens} · ${ms(f.latency_ms)} · ${f.attempts} intento(s) · ${f.stop_reason ?? "-"}`, tone: f.malformed_tool_call ? "bad" : "model" };
    }
    case "llm_call":
      return { icon: "◇", title: `Llamada a ${f.model}`, detail: `${tokens} · ${ms(f.latency_ms)} · ${f.attempts} intento(s) · ${f.stop_reason ?? "-"}`, tone: "model" };
    case "llm_retry":
      return { icon: "↻", title: `Reintento ${f.attempt}: ${errorLabel(f.error)}`, detail: `espera ${Number(f.delay_s).toFixed(1)} s${msg}`, tone: "pause" };
    case "llm_call_failed":
      return { icon: "✗", title: `Falló el modelo: ${errorLabel(f.error)}`, detail: `se agotaron los reintentos${msg}`, tone: "bad" };
    case "model_error":
      return { icon: "✗", title: "Respuesta de error fija", detail: `${errorLabel(f.error)}${msg}`, tone: "bad" };
    case "malformed_tool_call":
      return { icon: "!", title: "Pedido de tool mal armado", detail: f.will_retry ? "otra oportunidad al modelo" : "sin más intentos", tone: "bad" };
    case "route": {
      const where: Record<string, string> = { run_tools: "ejecutar tools", await_approval: "pausa de aprobación", step_limit: "tope de pasos", __end__: "fin" };
      return { icon: "→", title: `Grafo → ${where[f.to] ?? f.to}`, detail: `${f.reason} · paso ${f.step}/${f.max_steps}`, tone: "neutral" };
    }
    case "tool_start":
      return { icon: "⚙", title: `Ejecuta ${f.tool}`, detail: argsText(p.arguments), tone: "tool" };
    case "tool_call":
      return f.ok
        ? { icon: "✓", title: `${f.tool} terminó bien`, detail: ms(f.latency_ms), tone: "good" }
        : { icon: "✗", title: `${f.tool} falló: ${errorLabel(f.error_type)}`, detail: `${ms(f.latency_ms)}${p.error_message ? ` · ${p.error_message}` : ""}`, tone: "bad" };
    case "tool_skipped":
      return { icon: "✗", title: `${f.tool} no se ejecutó`, detail: errorLabel(f.error_type), tone: "bad" };
    case "brand_loaded":
      return { icon: "▤", title: "Cargó la marca", detail: `${f.chars} caracteres`, tone: "data" };
    case "posts_loaded":
      return { icon: "▤", title: "Cargó los posts anteriores", detail: f.has_posts ? `${f.chars} caracteres` : "sin posts", tone: "data" };
    case "client_context":
      return { icon: "▤", title: "Cargó el material del cliente", detail: `marca ${f.brand_chars} car. · posts ${f.has_posts ? `${f.posts_chars} car.` : "no hay"}`, tone: "data" };
    case "skill_loaded":
      return { icon: "✦", title: `Skill ${f.skill}`, detail: `v${f.version} · ${f.chars} caracteres`, tone: "data" };
    case "similarity_checked":
      return { icon: "≈", title: "Verificó similitud", detail: Object.entries(f).filter(([k]) => !["run_id", "client_id"].includes(k)).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(" "), tone: "data" };
    case "ideas_added":
      return { icon: "+", title: `${f.count} idea(s) nuevas`, detail: (f.ids ?? []).join(", "), tone: "good" };
    case "video_attached":
      return { icon: "▶", title: `Video adjunto ${f.video_id}`, detail: `${String(f.container).toUpperCase()} · ${f.duration_s ?? "?"} s`, tone: "data" };
    case "plan_stored":
      return { icon: "✎", title: `Plan ${f.plan_id}`, detail: `${f.segments} tramo(s)`, tone: "data" };
    case "approval_requested":
      return { icon: "⏸", title: `Pausa: aprobar ${(f.tools ?? []).join(", ")}`, detail: "nada corre sin la decisión de la persona", tone: "pause" };
    case "turn_paused":
      return { icon: "⏸", title: "Turno en pausa", detail: `${f.steps} paso(s) hasta acá`, tone: "pause" };
    case "turn_resumed":
      return { icon: "▸", title: "Turno retomado", detail: f.approved ? "aprobado" : `rechazado${f.has_comment ? " con comentario" : ""}`, tone: f.approved ? "good" : "bad" };
    case "approval_resolved":
      return { icon: f.approved ? "✓" : "✗", title: `${f.approved ? "Aprobado" : "Rechazado"}: ${(f.tools ?? []).join(", ")}`, detail: f.has_comment ? "con comentario" : "", tone: f.approved ? "good" : "bad" };
    case "smalltalk":
      return { icon: "☺", title: "Cortesía: respuesta fija", detail: `${f.kind ?? ""} · sin llamar al modelo (0 tokens)`, tone: "good" };
    case "step_limit":
      return { icon: "■", title: "Tope de pasos", detail: `${f.steps}/${f.max_steps}`, tone: "bad" };
    case "render_queued":
      return { icon: "▶", title: `Render en cola ${f.render_id}`, detail: `${f.segments} tramo(s)`, tone: "tool" };
    case "notion_call":
      return { icon: "N", title: `Notion: ${f.operation}`, detail: f.latency_ms != null ? ms(f.latency_ms) : "", tone: "data" };
    case "turn_end":
      return { icon: "■", title: "Fin del turno", detail: `${f.steps} paso(s) · tools: ${(f.tools_called ?? []).join(", ") || "ninguna"}`, tone: "neutral" };
    default: {
      const shown = Object.entries(f).filter(([k]) => k !== "run_id" && k !== "client_id");
      return { icon: "·", title: e.event, detail: shown.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(" "), tone: "neutral" };
    }
  }
}

export const TONE_TEXT: Record<Tone, string> = {
  model: "text-model",
  tool: "text-tool",
  pause: "text-pause",
  good: "text-good",
  bad: "text-bad",
  neutral: "text-stone-400",
  data: "text-stone-300",
};

// Mismos valores que tailwind.config.js: el rojo de marca es el modelo.
export const TONE_HEX: Record<Tone, string> = {
  model: "#ef3b36",
  tool: "#f2efe9",
  pause: "#f5b82e",
  good: "#3ecf7a",
  bad: "#fb8a4c",
  neutral: "#9c9896",
  data: "#c9c3bb",
};
