export const usd = (value: number | null | undefined) => {
  if (value == null) return "—";
  if (value === 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(5)}`;
  return `$${value.toFixed(4)}`;
};

export const int = (value: number) => value.toLocaleString("es-AR");

export const secs = (msValue: number) => `${(msValue / 1000).toFixed(msValue < 10000 ? 2 : 1)} s`;

export const formatSize = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

export const formatDuration = (s?: number | null) =>
  s == null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

export const formatWhen = (iso: string) =>
  new Date(iso).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

let counter = 0;
export const uid = () => `${Date.now().toString(36)}-${(counter++).toString(36)}`;
