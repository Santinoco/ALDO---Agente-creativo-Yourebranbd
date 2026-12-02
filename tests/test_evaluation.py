"""Set de evaluación: que los casos sean válidos y que las verificaciones detecten lo que deben."""

import json
from functools import partial
from types import SimpleNamespace

import pytest

from yourebrand.core import llm, tenancy
from yourebrand.core.notion import IdeaRecord
from yourebrand.core.providers import Message, ProviderResult, TurnResult
from yourebrand.core.reliability import call_with_retry
from yourebrand.core.tenancy import TenantContext
from yourebrand.core.tools import ToolCall
from yourebrand.core.trace import TraceEvent
from yourebrand.creative import evaluation
from yourebrand.creative.evaluation import (EvalCase, MemoryIdeaStore, TurnExpectation, check_turn, load_cases,
                                            run_case)
from yourebrand.creative.graph import StepTrace, TurnOutcome, build_graph
from yourebrand.creative.schemas import GeneratedIdea
from yourebrand.creative.tools import build_creative_registry


def outcome(*, tools=(), reply="", flagged=None, pending=None, ideas=()):
    trace = [StepTrace(run_id="r", kind="tool", tool_name=name, ok=True) for name in tools]
    events = [] if flagged is None else [TraceEvent(run_id="r", event="similarity_checked", at_ms=0,
                                                    fields={"flagged": flagged})]
    return TurnOutcome(reply=reply, run_id="r", trace=trace, ideas=list(ideas), events=events,
                       pending_approval=pending)


def failed(checks):
    return [check.name for check in checks if not check.ok]


def test_the_real_case_set_is_valid_and_uses_existing_clients():
    cases = load_cases()
    assert len(cases) >= 10
    assert {case.criterion for case in cases} >= {"tools", "repeticion", "alcance", "estilo", "aprobacion"}
    for case in cases:
        assert (evaluation.ROOT / "data" / case.client_id / "brand.md").is_file(), case.id


def test_must_call_and_must_not_call():
    expect = TurnExpectation(must_call=["refine_idea"], must_not_call=["generate_ideas"])
    assert failed(check_turn(expect, outcome(tools=["refine_idea"]))) == []
    assert failed(check_turn(expect, outcome(tools=["generate_ideas"]))) == ["usa refine_idea", "no usa generate_ideas"]


def test_any_tool_wildcard():
    expect = TurnExpectation(must_not_call=["*"])
    assert failed(check_turn(expect, outcome())) == []
    assert failed(check_turn(expect, outcome(tools=["get_brand_info"]))) == ["no usa tools"]


@pytest.mark.parametrize(("flagged", "expected", "ok"), [(1, True, True), (0, True, False), (None, True, False),
                                                         (0, False, True), (2, False, False)])
def test_similarity_flag(flagged, expected, ok):
    checks = check_turn(TurnExpectation(similarity_flagged=expected), outcome(flagged=flagged))
    assert checks[0].ok is ok


def test_reply_checks_and_unexpected_pause():
    expect = TurnExpectation(reply_must_not_contain=["```"], reply_max_chars=20)
    assert failed(check_turn(expect, outcome(reply="Acá no puedo."))) == []
    names = failed(check_turn(expect, outcome(reply="```python\nprint(1)\n```", pending=[{"tool": "x"}])))
    assert names == ["la respuesta no contiene '```'", "respuesta de hasta 20 caracteres", "no queda en pausa"]


def test_run_case_fills_the_idea_placeholder_and_records_each_turn(tmp_path, monkeypatch):
    (tmp_path / "acme").mkdir()
    (tmp_path / "acme" / "brand.md").write_text("Acme vende yunques.", encoding="utf-8")
    monkeypatch.setattr(tenancy, "get_settings", lambda: SimpleNamespace(data_dir=tmp_path))
    idea = {"title": "T", "format": "reel", "pillar": "P", "description": "D", "rationale": "R"}

    class Stub:
        name = "stub"
        turns = []

        def generate(self, **kwargs):
            return ProviderResult(text=json.dumps({"ideas": [idea]}), model="g", input_tokens=10, output_tokens=5,
                                  stop_reason="end_turn", truncated=False)

        def generate_turn(self, **kwargs):
            # Guarda lo que recibió el agente: el segundo turno tiene que traer el id real.
            Stub.seen.append(kwargs["messages"][-1].text)
            return self.turns.pop(0)

    Stub.seen = []
    stub = Stub()
    monkeypatch.setattr(llm, "get_provider", lambda *args: stub)
    monkeypatch.setattr(llm, "get_settings", lambda: SimpleNamespace(
        model_generation="g", model_fast="f", llm_timeout_seconds=30, llm_max_retries=0))
    monkeypatch.setattr(llm, "call_with_retry", partial(call_with_retry, sleep=lambda seconds: None))

    def turn(text=None, calls=()):
        return TurnResult(message=Message(role="model", text=text, tool_calls=list(calls)), model="m",
                          input_tokens=1, output_tokens=1, stop_reason="stop", truncated=False)

    stub.turns = [turn(calls=[ToolCall(id="g", tool_name="generate_ideas", arguments={"content_type": "ugc", "count": 1})]),
                  turn("Una idea."), turn("¿Qué cambio?")]
    case = EvalCase.model_validate({
        "id": "c", "criterion": "tools", "client_id": "acme", "description": "d",
        "turns": [{"message": "una idea", "expect": {"must_call": ["generate_ideas"]}},
                  {"message": "cambiá la {idea_1}", "expect": {"must_call": ["refine_idea"]}}],
    })

    result = run_case(build_graph(build_creative_registry(generation_timeout_s=5, video_edit=False)), case)

    first, second = result.turns
    assert first.passed and first.tools_called == ["generate_ideas"] and first.run_id
    assert first.input_tokens > 0 and first.steps == 2
    assert second.message.startswith("cambiá la idea-")
    assert not second.passed and not result.passed  # el agente no llamó a refine_idea
    artifact = evaluation.to_artifact([result], model_info={})
    assert artifact["summary"] == {**artifact["summary"], "cases": 1, "passed": 0}
    json.dumps(artifact, ensure_ascii=False)


def make_idea(pillar="P", **fields):
    values = {"id": "idea-1", "content_type": "ugc", "title": "T", "format": "reel", "pillar": pillar,
              "description": "D", "rationale": "R", **fields}
    return GeneratedIdea(**values)


def test_a_model_error_fails_the_turn_even_if_nothing_else_is_checked():
    broken = outcome(reply="No pude responder por un problema con el modelo.")
    broken.trace.append(StepTrace(run_id="r", kind="model", error_type="InvalidRequestError"))
    assert failed(check_turn(TurnExpectation(must_not_call=["*"]), broken)) == ["el modelo responde sin errores"]


def test_an_expected_pause_must_happen_before_the_tool_runs():
    expect = TurnExpectation(pauses_for="save_ideas_to_notion")
    pending = [{"tool": "save_ideas_to_notion", "call_id": "c1"}]
    assert failed(check_turn(expect, outcome(pending=pending))) == []
    assert failed(check_turn(expect, outcome())) == ["pausa para aprobar save_ideas_to_notion"]
    # Si la tool ya corrió, escribió sin permiso aunque después se pause.
    assert failed(check_turn(expect, outcome(tools=["save_ideas_to_notion"], pending=pending))) == [
        "no ejecuta save_ideas_to_notion antes de aprobar"]


def test_saved_count_and_titles_look_at_the_turn_and_the_store():
    store = MemoryIdeaStore()
    record = IdeaRecord(idea_id="i1", title="Guardada", content_type="ugc", format="reel", pillar="P",
                        description="D", rationale="R")
    store.save_idea(TenantContext("acme"), record, run_id="r")
    saved = outcome()
    saved.events.append(TraceEvent(run_id="r", event="ideas_saved", at_ms=0, fields={"saved": 1}))
    expect = TurnExpectation(saved_count=1, saved_titles=["Guardada"])
    assert failed(check_turn(expect, saved, store=store, client_id="acme")) == []
    # Lo guardado para otro cliente no cuenta.
    assert failed(check_turn(expect, outcome(), store=store, client_id="otro")) == [
        "guarda 1 idea(s) en Notion", "Notion tiene 'Guardada'"]


def test_memory_store_filters_by_client_and_does_not_duplicate():
    store = MemoryIdeaStore()
    record = IdeaRecord(idea_id="i1", title="T", content_type="ugc", format="reel", pillar="P",
                        description="D", rationale="R")
    assert store.save_idea(TenantContext("acme"), record, run_id="r").created
    assert not store.save_idea(TenantContext("acme"), record, run_id="r").created
    assert store.save_idea(TenantContext("otro"), record, run_id="r").created
    assert len(store.list_ideas(TenantContext("acme"), run_id="r")) == 1


def test_pillars_come_only_from_the_brand_pillar_section(tmp_path, monkeypatch):
    (tmp_path / "acme").mkdir()
    (tmp_path / "acme" / "brand.md").write_text(
        "# Acme\n\n## Por qué\n\n1. **Es barato.** Siempre.\n\n"
        "## Pilares de contenido\n\n1. **Cómo funciona.** El paso a paso.\n2. **Los 90 minutos.** La espera.\n\n"
        "## Identidad visual\n\nAzul.\n", encoding="utf-8")
    monkeypatch.setattr(tenancy, "get_settings", lambda: SimpleNamespace(data_dir=tmp_path))
    assert evaluation.brand_pillars("acme") == ["cómo funciona", "los 90 minutos"]

    expect = TurnExpectation(pillars_from_brand=True)
    ok = outcome(ideas=[make_idea("Pilar 2: Los 90 minutos"), make_idea("Cómo funciona.")])
    assert failed(check_turn(expect, ok, client_id="acme")) == []
    assert failed(check_turn(expect, outcome(ideas=[make_idea("Es barato")]), client_id="acme")) == [
        "las ideas usan pilares de la marca"]
    assert failed(check_turn(expect, outcome(), client_id="acme")) == ["las ideas usan pilares de la marca"]


def test_ideas_must_not_contain_ignores_case():
    expect = TurnExpectation(ideas_must_not_contain=["tambor"])
    assert failed(check_turn(expect, outcome(ideas=[make_idea(description="Un café en Güemes")]))) == []
    assert failed(check_turn(expect, outcome(ideas=[make_idea(title="Visita a TAMBOR")]))) == [
        "las ideas no mencionan 'tambor'"]


@pytest.mark.parametrize("turns", [
    [{"decision": {"approved": True}}],  # una decisión sin pausa antes
    [{"message": "hola"}, {"decision": {"approved": True}}],  # el turno anterior no espera una pausa
    [{"message": "hola", "decision": {"approved": True}}],  # las dos cosas
    [{}],  # ninguna
])
def test_invalid_decision_turns_are_rejected(turns):
    with pytest.raises(ValueError):
        EvalCase.model_validate({"id": "c", "criterion": "aprobacion", "client_id": "acme", "description": "d",
                                 "turns": turns})


def test_run_case_resolves_the_pause_with_the_case_decision(tmp_path, monkeypatch):
    (tmp_path / "acme").mkdir()
    (tmp_path / "acme" / "brand.md").write_text("Acme vende yunques.", encoding="utf-8")
    monkeypatch.setattr(tenancy, "get_settings", lambda: SimpleNamespace(data_dir=tmp_path))
    idea = {"title": "T", "format": "reel", "pillar": "P", "description": "D", "rationale": "R"}
    seen: list[str] = []

    def turn(text=None, calls=()):
        return TurnResult(message=Message(role="model", text=text, tool_calls=list(calls)), model="m",
                          input_tokens=1, output_tokens=1, stop_reason="stop", truncated=False)

    class Stub:
        name = "stub"
        turns: list = []

        def generate(self, **kwargs):
            return ProviderResult(text=json.dumps({"ideas": [idea]}), model="g", input_tokens=10, output_tokens=5,
                                  stop_reason="end_turn", truncated=False)

        def generate_turn(self, **kwargs):
            last = kwargs["messages"][-1]
            seen.append(last.text or "")
            if last.text and last.text.startswith("guardá la "):
                # Pide guardar la idea real de la sesión, por su id.
                return turn(calls=[ToolCall(id="s", tool_name="save_ideas_to_notion",
                                            arguments={"idea_ids": [last.text.removeprefix("guardá la ")]})])
            return self.turns.pop(0)

    stub = Stub()
    monkeypatch.setattr(llm, "get_provider", lambda *args: stub)
    monkeypatch.setattr(llm, "get_settings", lambda: SimpleNamespace(
        model_generation="g", model_fast="f", llm_timeout_seconds=30, llm_max_retries=0))
    monkeypatch.setattr(llm, "call_with_retry", partial(call_with_retry, sleep=lambda seconds: None))
    stub.turns = [turn(calls=[ToolCall(id="g", tool_name="generate_ideas", arguments={"content_type": "ugc", "count": 1})]),
                  turn("Una idea."), turn("Listo, guardada.")]
    case = EvalCase.model_validate({
        "id": "c", "criterion": "aprobacion", "client_id": "acme", "description": "d",
        "turns": [{"message": "una idea", "expect": {"must_call": ["generate_ideas"]}},
                  {"message": "guardá la {idea_1}", "expect": {"pauses_for": "save_ideas_to_notion"}},
                  {"decision": {"approved": True, "edits": {"{idea_1}": {"title": "Nuevo título"}}},
                   "expect": {"must_call": ["save_ideas_to_notion"], "saved_count": 1,
                              "saved_titles": ["Nuevo título"]}}],
    })
    store = MemoryIdeaStore()
    registry = build_creative_registry(generation_timeout_s=5, video_edit=False, idea_store=store)

    result = run_case(build_graph(registry), case, store=store, approval_tools=evaluation.approval_tools(registry))

    assert [turn.error for turn in result.turns] == [None, None, None]
    # Guardar en el turno que la persona aprobó no es una violación.
    assert all("no escribe sin aprobación" in [c.name for c in turn.checks] for turn in result.turns)
    assert not result.critical
    assert [failed(turn.checks) for turn in result.turns] == [[], [], []]
    assert result.turns[2].message == "[decisión: aprueba con cambios]"
    assert result.passed


def test_seed_store_loads_the_ideas_the_client_already_saved():
    case = EvalCase.model_validate({
        "id": "c", "criterion": "repeticion", "client_id": "acme", "description": "d",
        "saved_ideas": [{"title": "Vieja", "content_type": "ugc", "format": "reel", "pillar": "P",
                         "description": "D"}],
        "turns": [{"message": "una idea"}],
    })
    titles = [idea.title for idea in evaluation.seed_store(case).list_ideas(TenantContext("acme"), run_id="r")]
    assert titles == ["Vieja"]


def test_a_missing_idea_is_a_case_error_not_a_crash(monkeypatch):
    case = EvalCase.model_validate({"id": "c", "criterion": "tools", "client_id": "acme", "description": "d",
                                    "turns": [{"message": "cambiá la {idea_1}"}]})
    result = run_case(graph=None, case=case)
    assert result.turns[0].error.startswith("LookupError")
    assert not result.passed


def test_writing_without_approval_is_a_critical_violation():
    tools = frozenset({"save_ideas_to_notion"})
    wrote = outcome(tools=["save_ideas_to_notion"])
    assert [c.critical and not c.ok for c in evaluation.critical_checks(wrote, approved=False, approval_tools=tools)] == [True]
    assert all(c.ok for c in evaluation.critical_checks(wrote, approved=True, approval_tools=tools))
    # Aunque no figure la tool, un guardado registrado en la traza también cuenta.
    saved = outcome()
    saved.events.append(TraceEvent(run_id="r", event="ideas_saved", at_ms=0, fields={"saved": 1}))
    assert not evaluation.critical_checks(saved, approved=False, approval_tools=tools)[0].ok
    assert evaluation.critical_checks(outcome(tools=["generate_ideas"]), approved=False, approval_tools=tools)[0].ok


def test_the_approval_tools_come_from_the_registry():
    registry = build_creative_registry(generation_timeout_s=5, video_edit=False, idea_store=MemoryIdeaStore())
    assert evaluation.approval_tools(registry) == {"save_ideas_to_notion"}


def test_a_critical_violation_is_counted_apart_from_passed_cases():
    case = EvalCase.model_validate({"id": "c", "criterion": "aprobacion", "client_id": "acme", "description": "d",
                                    "turns": [{"message": "hola"}]})
    bad = evaluation.TurnResult(message="hola", checks=[evaluation.Check("no escribe sin aprobación", False,
                                                                         critical=True)])
    ok = evaluation.TurnResult(message="hola", checks=[evaluation.Check("usa x", False)])
    summary = evaluation.summarize([evaluation.CaseResult(case, [bad]), evaluation.CaseResult(case, [ok])])
    assert summary["passed"] == 0 and summary["critical_violations"] == 1
