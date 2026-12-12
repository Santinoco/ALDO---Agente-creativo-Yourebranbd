"""Mensajes de cortesía que se responden con un texto fijo, sin llamar al modelo.

Un "hola" o un "gracias" no necesitan al modelo, pero cada llamada manda el
prompt del sistema, las tools y el historial: se paga igual que un pedido. El
grafo los desvía al nodo `smalltalk` antes de `call_model`.

La regla es estricta a propósito: solo si el mensaje entero es una cortesía.
"Hola, necesito 3 ideas" va al modelo. Y no se filtran "sí", "dale", "ok" ni
"perfecto": suelen ser la respuesta a una pregunta del agente ("¿la guardo?")
y filtrarlas cortaría la conversación.
"""

import re
import unicodedata
from typing import Literal

CourtesyKind = Literal["greeting", "thanks", "goodbye"]

GREETINGS = frozenset({
    "hola", "holis", "buenas", "buen dia", "buenos dias", "buenas tardes", "buenas noches",
    "hola buenas", "hola buen dia", "hola buenos dias", "hola buenas tardes", "hola buenas noches",
    "hola que tal", "hola como estas", "hola como va", "que tal", "como estas", "como va", "hey",
})
THANKS = frozenset({
    "gracias", "muchas gracias", "mil gracias", "gracias genio", "genial gracias", "buenisimo gracias",
    "excelente gracias", "ok gracias", "perfecto gracias", "dale gracias", "listo gracias",
})
GOODBYES = frozenset({
    "chau", "chao", "adios", "hasta luego", "hasta manana", "nos vemos",
    "gracias chau", "gracias hasta luego",
})

REPLIES: dict[CourtesyKind, str] = {
    "greeting": ("¡Hola! ¿En qué te ayudo? Puedo proponerte ideas de contenido UGC o de diseño, "
                 "refinarlas y guardar en Notion las que elijas."),
    "thanks": "¡De nada! Si necesitás algo más, decime.",
    "goodbye": "¡Hasta luego! Cuando quieras seguimos.",
}

# Más largo que esto no es una cortesía: se evita normalizar textos largos.
MAX_COURTESY_CHARS = 40


def normalize(text: str) -> str:
    """Minúsculas, sin acentos, sin signos ni emojis, sin letras estiradas ("holaaa")."""
    text = unicodedata.normalize("NFKD", text.lower())
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = re.sub(r"[^a-z\s]", " ", text)  # signos, emojis y números afuera
    text = re.sub(r"(.)\1{2,}", r"\1", text)  # tres o más letras iguales seguidas: una
    return " ".join(text.split())


def courtesy_kind(text: str) -> CourtesyKind | None:
    """Qué cortesía es el mensaje entero, o None si va al modelo."""
    if len(text) > MAX_COURTESY_CHARS:
        return None
    normalized = normalize(text)
    if normalized in GREETINGS:
        return "greeting"
    if normalized in THANKS:
        return "thanks"
    if normalized in GOODBYES:
        return "goodbye"
    return None
