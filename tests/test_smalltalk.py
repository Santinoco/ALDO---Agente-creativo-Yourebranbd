"""Cortesías ("hola", "gracias"): la regla de smalltalk.py y el desvío del grafo sin llamar al modelo."""

import pytest

from yourebrand.creative import smalltalk
from yourebrand.creative.graph import AgentSession, build_graph, run_turn
from yourebrand.creative.smalltalk import courtesy_kind, normalize

from test_creative_graph import provider, registry, seen_clients, text_turn  # noqa: F401  (fixtures)

SESSION = AgentSession(thread_id="hilo-cortesia", client_id="acme")


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("hola", "greeting"),
        ("Hola!!", "greeting"),
        ("holaaa", "greeting"),
        ("Buenos días 😊", "greeting"),
        ("  hola, ¿cómo estás?  ", "greeting"),
        ("GRACIAS", "thanks"),
        ("muchas gracias!", "thanks"),
        ("Genial, gracias 🙌", "thanks"),
        ("chau", "goodbye"),
        ("Hasta mañana", "goodbye"),
    ],
)
def test_whole_message_courtesies_are_detected(text, kind):
    assert courtesy_kind(text) == kind


@pytest.mark.parametrize(
    "text",
    [
        # Un pedido que empieza con un saludo va al modelo: si no, se perdería el pedido.
        "hola, dame 3 ideas UGC",
        "gracias, ahora refiná la primera",
        # Respuestas a preguntas del agente ("¿la guardo?"): nunca se filtran.
        "sí",
        "dale",
        "ok",
        "perfecto",
        "UGC",
        "",
        "hola " * 20,
    ],
)
def test_requests_and_answers_go_to_the_model(text):
    assert courtesy_kind(text) is None


def test_normalize_drops_accents_signs_and_stretched_letters():
    assert normalize("¡¡Holaaaa, BUENOS días!! 👋") == "hola buenos dias"


def test_courtesy_is_answered_without_calling_the_model(provider, registry):
    outcome = run_turn(build_graph(registry), SESSION, "¡Hola!")

    assert provider.calls == []
    assert outcome.reply == smalltalk.REPLIES["greeting"]
    assert [step.kind for step in outcome.trace] == ["smalltalk"]
    assert outcome.input_tokens == outcome.output_tokens == 0
    assert [event.event for event in outcome.events if event.event in ("route", "smalltalk")] == [
        "route", "smalltalk"]


def test_courtesy_stays_in_history_for_the_next_turn(provider, registry):
    graph = build_graph(registry)
    run_turn(graph, SESSION, "hola")
    provider.script = [text_turn("¿UGC o diseño?")]
    run_turn(graph, SESSION, "quiero ideas")

    texts = [message.text for message in provider.calls[0]["messages"]]
    assert texts == ["hola", smalltalk.REPLIES["greeting"], "quiero ideas"]


def test_request_with_greeting_goes_to_the_model(provider, registry):
    provider.script = [text_turn("¿UGC o diseño?")]
    outcome = run_turn(build_graph(registry), SESSION, "Hola, quiero ideas")

    assert len(provider.calls) == 1
    assert [step.kind for step in outcome.trace] == ["model"]
