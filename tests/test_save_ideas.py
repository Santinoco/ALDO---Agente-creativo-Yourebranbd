"""save_ideas_to_notion: la tool, la pausa (aprobar, modificar, rechazar) y el recorrido principal completo.

Notion es el falso de conftest.py, detrás del NotionIdeaStore real.
"""

import json
from functools import partial
from types import SimpleNamespace

import httpx
import pytest
from notion_client.errors import APIResponseError

from yourebrand.core import llm, tenancy
from yourebrand.core.providers import Message, ProviderResult, TurnResult
from yourebrand.core.reliability import call_with_retry
from yourebrand.core.tenancy import TenantContext
from yourebrand.core.tools import ExecutionContext, ToolCall
from yourebrand.creative.graph import (
    AgentSession,
    InvalidApprovalError,
    build_graph,
    pending_approval,
    resume_turn,
    run_turn,
    session_history,
    sqlite_checkpointer,
)
from yourebrand.creative.schemas import GeneratedIdea
from yourebrand.creative.tools import build_creative_registry

IDEA = {"title": "Acolchado en 18 kg", "format": "reel", "pillar": "Producto",
        "description": "Mostrar que un acolchado entra.", "rationale": "Es la duda más frecuente."}
SESSION_IDEA = GeneratedIdea(id="idea-aaaaaa", content_type="ugc", **IDEA)


class StubProvider:
    name = "stub"

    def __init__(self):
        self.turns = []
        self.outputs = []

    def generate(self, **kwargs):
        return ProviderResult(text=json.dumps(self.outputs.pop(0)), model=kwargs["model"], input_tokens=10,
                              output_tokens=5, stop_reason="end_turn", truncated=False)

    def generate_turn(self, **kwargs):
        return self.turns.pop(0)


def turn(text=None, calls=()):
    return TurnResult(message=Message(role="model", text=text, tool_calls=list(calls)), model="m",
                      input_tokens=1, output_tokens=1, stop_reason="stop", truncated=False)


def save_call(*idea_ids, call_id="s"):
    return ToolCall(id=call_id, tool_name="save_ideas_to_notion", arguments={"idea_ids": list(idea_ids)})


@pytest.fixture
def provider(tmp_path, monkeypatch):
    for client in ("tambor", "thomyytripodi"):
        (tmp_path / client).mkdir()
        (tmp_path / client / "brand.md").write_text(f"Marca {client}.", encoding="utf-8")
    monkeypatch.setattr(tenancy, "get_settings", lambda: SimpleNamespace(data_dir=tmp_path))
    stub = StubProvider()
    monkeypatch.setattr(llm, "get_provider", lambda *args: stub)
    monkeypatch.setattr(llm, "get_settings", lambda: SimpleNamespace(
        model_generation="g", model_fast="f", llm_timeout_seconds=30, llm_max_retries=0))
    monkeypatch.setattr(llm, "call_with_retry", partial(call_with_retry, sleep=lambda seconds: None))
    return stub


def registry_with(store):
    return build_creative_registry(generation_timeout_s=5, video_edit=False, idea_store=store)


def run_save(store, idea_ids, *, edits=None, approved=True, ideas=(SESSION_IDEA,)):
    context = ExecutionContext(tenant=TenantContext("tambor"), run_id="run-1", session_ideas=tuple(ideas),
                               approved=approved, approval_edits=edits)
    return registry_with(store).run(save_call(*idea_ids), context, {"external_effect"})


# --- La tool --------------------------------------------------------------------


def test_the_tool_is_registered_only_with_notion_configured(store):
    assert "save_ideas_to_notion" in registry_with(store).tools
    assert "save_ideas_to_notion" not in registry_with(None).tools


def test_without_approval_nothing_is_written(store, fake):
    result = run_save(store, ["idea-aaaaaa"], approved=False)
    assert result.metadata["error_type"] == "approval_required"
    assert fake.creates == 0


def test_approved_ideas_are_saved_with_the_session_text(store, fake):
    result = run_save(store, ["idea-aaaaaa"])
    assert result.ok and result.metadata["saved"] == 1
    saved = store.list_ideas(TenantContext("tambor"), run_id="r")
    assert saved[0].title == IDEA["title"] and saved[0].idea_id == "idea-aaaaaa"
    assert json.loads(result.content)["resultado"][0]["estado"] == "guardada"


def test_edits_of_the_person_are_what_gets_saved(store):
    result = run_save(store, ["idea-aaaaaa"], edits={"idea-aaaaaa": {"title": "  Entra todo  "}})
    assert result.ok
    assert store.list_ideas(TenantContext("tambor"), run_id="r")[0].title == "Entra todo"
    assert json.loads(result.content)["resultado"][0]["cambios_de_la_persona"] == ["title"]


@pytest.mark.parametrize("edits", [
    {"idea-aaaaaa": {"title": ""}},  # vacío
    {"idea-aaaaaa": {"content_type": "design"}},  # campo que no se puede cambiar
    {"idea-aaaaaa": {"description": "a\x00b"}},  # caracteres de control
    {"idea-otra": {"title": "X"}},  # idea que no se está guardando
])
def test_invalid_edits_save_nothing(store, fake, edits):
    result = run_save(store, ["idea-aaaaaa"], edits=edits)
    assert result.metadata["error_type"] == "invalid_edits"
    assert fake.creates == 0


def test_an_unknown_idea_saves_nothing(store, fake):
    result = run_save(store, ["idea-zzzzzz"])
    assert result.metadata["error_type"] == "unknown_idea" and "idea-aaaaaa" in result.content
    assert fake.creates == 0


def test_a_notion_failure_reports_what_was_saved_and_what_not(store, fake, provider):
    other = GeneratedIdea(id="idea-bbbbbb", content_type="design", **IDEA)
    real_create = fake.pages_api.create
    calls = []

    def create(**kwargs):
        calls.append(1)
        if len(calls) == 2:
            raise APIResponseError(code="validation_error", status=400, message="x", headers=httpx.Headers(),
                                   raw_body_text="{}")
        return real_create(**kwargs)

    fake.pages_api.create = create
    result = run_save(store, ["idea-aaaaaa", "idea-bbbbbb"], ideas=(SESSION_IDEA, other))
    assert not result.ok and result.metadata == {**result.metadata, "saved": 1, "error_type": "NotionRequestError"}
    states = [item["estado"] for item in json.loads(result.content)["resultado"]]
    assert states == ["guardada", "no se guardó"]


# --- La pausa en el grafo ---------------------------------------------------------


def test_the_preview_shows_the_real_ideas_and_says_they_are_editable(provider, store, fake):
    graph = build_graph(registry_with(store))
    session = AgentSession(thread_id="h", client_id="tambor")
    provider.outputs = [{"ideas": [IDEA]}]
    provider.turns = [turn(calls=[ToolCall(id="g", tool_name="generate_ideas",
                                           arguments={"content_type": "ugc", "count": 1})]), turn("Una idea.")]
    idea_id = run_turn(graph, session, "una idea UGC").ideas[0].id

    provider.turns = [turn("Te las muestro para aprobar.", calls=[save_call(idea_id)])]
    outcome = run_turn(graph, session, "guardala")

    [request] = outcome.pending_approval
    assert request["tool"] == "save_ideas_to_notion" and request["editable"] is True
    assert request["preview"]["ideas"][0] | {"id": idea_id} == request["preview"]["ideas"][0]
    assert request["preview"]["ideas"][0]["title"] == IDEA["title"]
    assert fake.creates == 0  # en pausa no se escribió nada


def test_asking_to_save_an_unknown_idea_does_not_pause(provider, store):
    graph = build_graph(registry_with(store))
    session = AgentSession(thread_id="h", client_id="tambor")
    provider.turns = [turn(calls=[save_call("idea-inventada")]), turn("No encontré esa idea.")]
    outcome = run_turn(graph, session, "guardá la idea-inventada")
    assert outcome.pending_approval is None and outcome.reply == "No encontré esa idea."


def test_rejecting_saves_nothing_and_the_agent_gets_the_comment(provider, store, fake):
    graph, session, idea_id = _paused_on_save(provider, store)
    provider.turns = [turn("¿Qué querés cambiar?")]
    outcome = resume_turn(graph, session, approved=False, comment="todavía no")
    assert fake.creates == 0 and outcome.reply == "¿Qué querés cambiar?"
    rejection = graph.get_state({"configurable": {"thread_id": session.thread_id}}).values["messages"][-2]
    assert rejection.role == "tool" and "todavía no" in rejection.result.content


@pytest.mark.parametrize(("approved", "edits"), [
    (False, {"s": {"idea-x": {"title": "X"}}}),  # cambios con un rechazo
    (True, {"otro-pedido": {"idea-x": {"title": "X"}}}),  # cambios para algo que no está pendiente
])
def test_inconsistent_decisions_are_refused_and_the_pause_stays(provider, store, approved, edits):
    graph, session, _ = _paused_on_save(provider, store)
    with pytest.raises(InvalidApprovalError):
        resume_turn(graph, session, approved=approved, edits=edits)
    assert pending_approval(graph, session) is not None


def _paused_on_save(provider, store, *, checkpointer=None):
    graph = build_graph(registry_with(store), checkpointer=checkpointer)
    session = AgentSession(thread_id="a" * 32, client_id="tambor")
    provider.outputs = [{"ideas": [IDEA, IDEA | {"title": "Segunda"}]}]
    provider.turns = [turn(calls=[ToolCall(id="g", tool_name="generate_ideas",
                                           arguments={"content_type": "ugc", "count": 2})]), turn("Dos ideas.")]
    ideas = run_turn(graph, session, "dos ideas UGC").ideas
    provider.turns = [turn(calls=[save_call(*(idea.id for idea in ideas))])]
    outcome = run_turn(graph, session, "guardá las dos")
    assert outcome.pending_approval
    return graph, session, ideas


def test_the_history_of_a_paused_session_has_the_ideas_and_the_pause(provider, store):
    graph, session, ideas = _paused_on_save(provider, store)
    history = session_history(graph, session)
    assert [entry["kind"] for entry in history["entries"]] == ["user", "ideas", "agent", "user"]
    assert [idea.id for idea in history["entries"][1]["ideas"]] == [idea.id for idea in ideas]
    assert history["pending_approval"][0]["tool"] == "save_ideas_to_notion"


# --- Recorrido principal ------------------------------------------------------------


def test_main_journey_survives_a_restart_and_saves_with_the_changes(provider, store, fake, tmp_path):
    """Pedido, tools, pausa, reinicio, aprobación modificando una idea y guardado en Notion."""
    path = tmp_path / "checkpoints.sqlite"
    first = sqlite_checkpointer(path)
    _, session, ideas = _paused_on_save(provider, store, checkpointer=first)
    first.conn.close()  # "se cierra el proceso"

    second = sqlite_checkpointer(path)
    graph = build_graph(registry_with(store), checkpointer=second)
    [request] = pending_approval(graph, session)  # la pausa sigue ahí después de reiniciar
    provider.turns = [turn("Listo, guardé las dos en Notion.")]
    outcome = resume_turn(graph, session, approved=True,
                          edits={request["call_id"]: {ideas[1].id: {"title": "Segunda, más corta"}}})
    second.conn.close()

    assert outcome.reply == "Listo, guardé las dos en Notion."
    assert outcome.tools_called == ["save_ideas_to_notion"]
    saved = store.list_ideas(TenantContext("tambor"), run_id="r")
    assert sorted(idea.title for idea in saved) == ["Acolchado en 18 kg", "Segunda, más corta"]
    assert store.list_ideas(TenantContext("thomyytripodi"), run_id="r") == []
    assert fake.creates == 2
    assert [step.kind for step in outcome.trace] == ["approval", "tool", "model"]


def test_the_audit_records_the_approved_edits_and_the_notion_pages(provider, store, fake, audit_log):
    graph, session, ideas = _paused_on_save(provider, store)
    provider.turns = [turn("Guardadas.")]
    resume_turn(graph, session, approved=True, edits={"s": {ideas[0].id: {"title": "Título final"}}})

    decision, result = audit_log.events(TenantContext("tambor"))
    assert decision.decision == "approved_with_edits" and decision.target_ids == [idea.id for idea in ideas]
    assert result.ok and result.output_ids == [page["id"] for page in fake.pages]
