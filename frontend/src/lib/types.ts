// Formas que devuelve la API de FastAPI (src/yourebrand/api/app.py).
// Se copian a mano: si el backend cambia un campo, hay que actualizarlo acá.

export interface TraceEvent {
  run_id: string;
  event: string;
  at_ms: number;
  depth: number;
  fields: Record<string, any>;
  private: Record<string, any>;
}

export interface StepTrace {
  run_id: string;
  kind: "model" | "tool" | "step_limit" | "approval" | "smalltalk";
  tools_requested: string[];
  tool_name: string | null;
  ok: boolean | null;
  error_type: string | null;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
}

export interface GeneratedIdea {
  id: string;
  title: string;
  format: string;
  pillar: string;
  description: string;
  rationale: string;
  content_type: "ugc" | "design" | string;
  refined_from?: string | null;
}

export interface RenderStatus {
  render_id: string;
  plan_id: string;
  video_id: string;
  run_id: string;
  state: "queued" | "running" | "done" | "failed";
  error?: string | null;
  warnings: string[];
  duration_s?: number | null;
}

export interface ApprovalRequest {
  call_id: string;
  tool: string;
  arguments?: Record<string, any>;
  preview?: any;
}

export interface TurnResponse {
  reply: string;
  run_id: string;
  tools_called: string[];
  input_tokens: number;
  output_tokens: number;
  trace: StepTrace[];
  events: TraceEvent[];
  ideas: GeneratedIdea[];
  pending_approval: ApprovalRequest[] | null;
  renders: RenderStatus[];
}

export interface SessionSummary {
  thread_id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

/** Una conversación de la barra lateral: la API la lista por cliente y el front anota de cuál es. */
export interface SessionListItem extends SessionSummary {
  client_id: string;
}

export interface HistoryEntry {
  kind: "user" | "agent" | "ideas";
  text?: string | null;
  ideas: GeneratedIdea[];
}

export interface SessionHistory {
  thread_id: string;
  client_id: string;
  entries: HistoryEntry[];
  pending_approval: ApprovalRequest[] | null;
}

export interface VideoRef {
  id: string;
  filename: string;
  container: string;
  size_bytes: number;
  duration_s?: number | null;
}

// --- Del lado del front -------------------------------------------------------

/** Un turno ya medido: la respuesta de la API más lo que mide el navegador. */
export interface TurnRecord {
  index: number;
  kind: "message" | "approval";
  userText: string | null;
  startedAt: number; // epoch ms
  roundTripMs: number; // lo que esperó la persona, red incluida
  response: TurnResponse;
}

export type ChatItem =
  | { id: string; kind: "user"; text: string; videos?: VideoRef[] }
  | { id: string; kind: "agent"; text: string; turn?: number }
  | { id: string; kind: "ideas"; ideas: GeneratedIdea[]; turn?: number }
  | { id: string; kind: "notice"; text: string }
  | { id: string; kind: "error"; text: string }
  | { id: string; kind: "approval"; requests: ApprovalRequest[]; resolved?: { approved: boolean; comment?: string; changed: number } }
  | { id: string; kind: "render"; render: RenderStatus };
