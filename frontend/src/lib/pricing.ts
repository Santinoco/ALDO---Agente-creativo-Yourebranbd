// Precios por millón de tokens, en dólares. La API no calcula costo: el front
// lo estima con los tokens reales de cada llamada y esta tabla.
//
// Verificados el 1/12/2026. Los precios cambian seguido: revisarlos antes de
// mostrar números en la entrega.
//  - Gemini 3.8 Flash: tarifa introductoria hasta el 31/12/2026; desde el
//    1/1/2027 pasa a $1.50 / $7.50.
//  - El plan gratuito de Gemini no cobra: estos números son lo que costaría
//    en el plan pago.
// Se busca por prefijo: "gemini-3.8-flash-001" usa la fila de "gemini-3.8-flash".
export interface Price {
  input: number;
  output: number;
  label: string;
}

export const PRICES: Record<string, Price> = {
  "gemini-3.8-flash": { input: 0.75, output: 3.75, label: "Gemini 3.8 Flash" },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, label: "Gemini 3.5 Flash-Lite" },
  "claude-opus-5-5": { input: 4, output: 20, label: "Claude Opus 5.5" },
  "claude-sonnet-5-5": { input: 2, output: 10, label: "Claude Sonnet 5.5" },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, label: "Claude Haiku 5.5" },
};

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
