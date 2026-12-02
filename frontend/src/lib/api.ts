import type { RenderStatus, SessionHistory, SessionSummary, TurnResponse, VideoRef } from "./types";

// Todas las rutas pasan por el proxy de Vite (vite.config.ts): /api/* → FastAPI.
export const API_BASE = "/api";

export class ApiError extends Error {
  constructor(message: string, public status: number, public detail: string | null = null) {
    super(message);
  }
}

function detailText(detail: unknown): string | null {
  if (Array.isArray(detail)) return detail.map((item: any) => item.msg).join("; ");
  return typeof detail === "string" ? detail : null;
}

function errorFor(status: number, detail: string | null): ApiError {
  let message: string;
  if (status === 0) message = "No se pudo conectar con la API. ¿Está levantado uvicorn? (el front la busca en API_URL, por defecto el puerto 8000)";
  else if (status === 404) message = `No se encontró lo pedido (404): ${detail ?? "sin detalle"}.`;
  else if (status === 409) message = `Conflicto (409): ${detail ?? "sin detalle"}.`;
  else if (status === 413) message = `El video es demasiado grande: ${detail ?? "supera el máximo"}.`;
  else if (status === 415) message = "Solo se pueden subir videos MP4 o MOV.";
  else if (status === 422) message = `La API rechazó el pedido (422): ${detail ?? "datos inválidos"}.`;
  else if (status >= 500) message = `Error interno de la API (${status}). Revisá la terminal de uvicorn.`;
  else message = `Error inesperado (${status})${detail ? `: ${detail}` : ""}.`;
  return new ApiError(message, status, detail);
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API_BASE + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw errorFor(0, null);
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data as T;
  // El proxy de Vite responde 500 sin cuerpo cuando la API está caída.
  if (response.status >= 500 && !("detail" in data)) throw errorFor(0, null);
  throw errorFor(response.status, detailText((data as any).detail));
}

const enc = encodeURIComponent;

export const api = {
  clients: () => request<string[]>("/clients"),
  createSession: (clientId: string) => request<{ thread_id: string; client_id: string }>("/sessions", { client_id: clientId }),
  listSessions: (clientId: string) => request<SessionSummary[]>(`/sessions?client_id=${enc(clientId)}`),
  getSession: (threadId: string) => request<SessionHistory>(`/sessions/${enc(threadId)}`),
  sendMessage: (threadId: string, text: string, videoIds: string[]) =>
    request<TurnResponse>(`/sessions/${enc(threadId)}/messages`, { text, video_ids: videoIds }),
  resolveApproval: (threadId: string, approved: boolean, comment: string | null, edits: Record<string, any> | null) =>
    request<TurnResponse>(`/sessions/${enc(threadId)}/approval`, { approved, comment, edits }),
  renderStatus: (threadId: string, renderId: string) =>
    request<RenderStatus>(`/sessions/${enc(threadId)}/renders/${enc(renderId)}`),
  renderVideoUrl: (threadId: string, renderId: string) => `${API_BASE}/sessions/${enc(threadId)}/renders/${enc(renderId)}/video`,

  /** XMLHttpRequest y no fetch: es la forma estándar de tener el progreso de subida. */
  uploadVideo(threadId: string, file: File, onProgress: (percent: number) => void): Promise<VideoRef> {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append("file", file);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${API_BASE}/sessions/${enc(threadId)}/videos`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
      xhr.onload = () => {
        let data: any = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* sin JSON */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(errorFor(xhr.status, detailText(data.detail)));
      };
      xhr.onerror = () => reject(errorFor(0, null));
      xhr.send(form);
    });
  },
};
