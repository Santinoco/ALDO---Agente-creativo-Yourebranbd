"""Precios de los modelos: la única tabla del proyecto.

Los proveedores no devuelven el costo de una llamada, solo los tokens. El costo
se calcula acá, con los tokens reales y esta tabla, y lo usan el set de
evaluación y el Observatorio (que la lee de la API, `GET /pricing`).

Los precios cambian seguido y no se pueden leer de una API: hay que
verificarlos a mano y actualizar `PRICES_VERIFIED_AT`. Para confirmar que la
tabla está bien, comparar el total calculado de un día con lo facturado en la
consola del proveedor.

Notas sobre los precios de abajo (verificados el 1/12/2026):
- Gemini 3.8 Flash: tarifa introductoria hasta el 31/12/2026; desde el 1/1/2027
  pasa a $1,50 / $7,50.
- El plan gratuito de Gemini no cobra: estos números son lo que costaría en el
  plan pago.
- Claude Haiku 5.5: precio para pedidos de hasta 100 mil tokens de entrada
  ($0,50 / $2,50 por encima). Ningún pedido del proyecto llega a eso.
- No hay tarifa de caché: el proyecto no usa caché de prompts. Si se activa,
  hay que sumar los tokens de caché, que se cobran distinto.
"""

from pydantic import BaseModel

PRICES_VERIFIED_AT = "2026-12-01"


class ModelPrice(BaseModel):
    """Dólares por millón de tokens."""

    input: float
    output: float
    label: str


# Se busca por prefijo: "gemini-3.8-flash-001" usa la fila de "gemini-3.8-flash".
PRICES: dict[str, ModelPrice] = {
    "gemini-3.8-flash": ModelPrice(input=0.75, output=3.75, label="Gemini 3.8 Flash"),
    "gemini-3.5-flash-lite": ModelPrice(input=0.3, output=2.5, label="Gemini 3.5 Flash-Lite"),
    "claude-opus-5-5": ModelPrice(input=4, output=20, label="Claude Opus 5.5"),
    "claude-sonnet-5-5": ModelPrice(input=2, output=10, label="Claude Sonnet 5.5"),
    "claude-haiku-5-5": ModelPrice(input=0.1, output=0.5, label="Claude Haiku 5.5"),
}


def price_for(model: str | None) -> ModelPrice | None:
    """El precio del modelo, o None si no está en la tabla.

    Gana el prefijo más largo: "gemini-3.5-flash-lite" antes que un
    hipotético "gemini-3.5-flash".
    """
    if not model:
        return None
    matches = [key for key in PRICES if model.startswith(key)]
    return PRICES[max(matches, key=len)] if matches else None


def cost_of(model: str | None, input_tokens: int, output_tokens: int) -> float | None:
    """Costo en dólares de una llamada, o None si el modelo no tiene precio.

    None y no 0: un costo desconocido no es gratis, y quien suma tiene que
    poder avisarlo.
    """
    price = price_for(model)
    if price is None:
        return None
    return (input_tokens * price.input + output_tokens * price.output) / 1_000_000
