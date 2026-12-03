// Precios por millón de tokens, en dólares. Los proveedores no devuelven el
// costo de una llamada: el front lo estima con los tokens reales y la tabla
// de precios del backend (src/yourebrand/core/pricing.py), la única del
// proyecto. Se pide una vez al arrancar (GET /pricing), antes de dibujar.
//
// Si la API no responde, la tabla queda vacía: los costos se muestran como
// "sin precio" en vez de inventar un número.
import { API_BASE } from "./api";

export interface Price {
  input: number;
  output: number;
  label: string;
}

let PRICES: Record<string, Price> = {};
let verifiedAt: string | null = null;

/** Trae la tabla del backend. Nunca falla: sin tabla, los costos quedan sin precio. */
export async function loadPrices(): Promise<void> {
  try {
    const response = await fetch(`${API_BASE}/pricing`);
    if (!response.ok) return;
    const data = (await response.json()) as { verified_at: string; prices: Record<string, Price> };
    PRICES = data.prices;
    verifiedAt = data.verified_at;
  } catch {
    /* sin API: sin precios */
  }
}

/** Fecha en que se verificaron los precios, o null si no se pudo leer la tabla. */
export function pricesVerifiedAt(): string | null {
  return verifiedAt;
}

export function priceFor(model: string | undefined | null): Price | null {
  if (!model) return null;
  // El prefijo más largo gana: "gemini-3.5-flash-lite" antes que "gemini-3.5-flash".
  const key = Object.keys(PRICES)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? PRICES[key] : null;
}

/** Costo en dólares, o null si el modelo no está en la tabla. */
export function costOf(model: string | undefined | null, inputTokens: number, outputTokens: number): number | null {
  const price = priceFor(model);
  if (!price) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

export function modelLabel(model: string): string {
  return priceFor(model)?.label ?? model;
}
