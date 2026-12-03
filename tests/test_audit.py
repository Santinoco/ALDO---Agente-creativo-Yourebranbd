"""Registro de auditoría: la tabla (core/audit.py) y cómo la usa la pausa de aprobación del grafo."""

import sqlite3

import pytest

from yourebrand.core.audit import AuditError, AuditLog, approved_hash, target_ids
from yourebrand.core.tenancy import TenantContext
from yourebrand.creative.graph import AgentSession, build_graph, resume_turn, run_turn

from test_approval import provider, ran, registry, text_turn, tool_turn  # noqa: F401  (fixtures)

ACME, GLOBEX = TenantContext("acme"), TenantContext("globex")
SESSION = AgentSession(thread_id="hilo-audit", client_id="acme")


def decide(log, tenant=ACME, *, run_id="r1", call_id="c1", decision="approved", edits=None):
    log.record_decision(tenant, thread_id="t1", run_id=run_id, call_id=call_id, tool="publish",
                        decision=decision, has_comment=False, arguments={"idea_ids": ["i1", "i2"]}, edits=edits)


def test_events_are_read_per_client_only(tmp_path):
    log = AuditLog(tmp_path / "a.sqlite")
    decide(log, ACME)
    decide(log, GLOBEX, run_id="r2")
    assert [(e.client_id, e.run_id) for e in log.events(ACME)] == [("acme", "r1")]
    assert [(e.client_id, e.run_id) for e in log.events(GLOBEX)] == [("globex", "r2")]


def test_the_same_event_is_recorded_once(tmp_path):
    log = AuditLog(tmp_path / "a.sqlite")
    decide(log)
    decide(log)  # el grafo repite el nodo al reanudar
    assert len(log.events(ACME)) == 1


def test_a_decision_keeps_ids_and_a_hash_but_no_content(tmp_path):
    log = AuditLog(tmp_path / "a.sqlite")
    decide(log, decision="approved_with_edits", edits={"i1": {"title": "Nuevo"}})
    event = log.events(ACME)[0]
    assert event.target_ids == ["i1", "i2"] and event.actor is None
    assert event.approved_hash == approved_hash("publish", {"idea_ids": ["i1", "i2"]}, {"i1": {"title": "Nuevo"}})
    # Los cambios de la persona cambian la huella: es la versión exacta aprobada.
    assert event.approved_hash != approved_hash("publish", {"idea_ids": ["i1", "i2"]}, None)
    assert "Nuevo" not in str(sqlite3.connect(tmp_path / "a.sqlite").execute("SELECT * FROM audit_events").fetchall())


def test_the_hash_ignores_key_order():
    assert approved_hash("t", {"a": 1, "b": 2}, None) == approved_hash("t", {"b": 2, "a": 1}, None)


def test_target_ids_come_from_id_arguments():
    assert target_ids({"plan_id": "p1", "idea_ids": ["a", "b"], "count": 3, "title": "x"}) == ["a", "b", "p1"]


def test_a_write_failure_is_an_audit_error(tmp_path):
    log = AuditLog(tmp_path / "a.sqlite")
    log._conn.close()
    with pytest.raises(AuditError):
        decide(log)


def test_approving_records_the_decision_and_then_the_result(provider, registry, ran, audit_log):
    provider.script = [tool_turn(("publish", {"item": "plan-1"})), text_turn("Listo.")]
    graph = build_graph(registry)
    paused = run_turn(graph, SESSION, "publicalo")
    assert audit_log.events(ACME) == []  # pausar no es decidir

    resume_turn(graph, SESSION, approved=True)

    decision, result = audit_log.events(ACME)
    assert (decision.kind, decision.decision, decision.tool, decision.call_id) == ("decision", "approved", "publish",
                                                                                   "call-0")
    assert (decision.thread_id, decision.run_id) == ("hilo-audit", paused.run_id)
    assert decision.approved_hash == approved_hash("publish", {"item": "plan-1"}, None)
    assert (result.kind, result.ok, result.error) == ("result", True, None)


def test_rejecting_records_only_the_decision(provider, registry, ran, audit_log):
    provider.script = [tool_turn(("publish", {"item": "plan-1"})), text_turn("Ok.")]
    graph = build_graph(registry)
    run_turn(graph, SESSION, "publicalo")
    resume_turn(graph, SESSION, approved=False, comment="todavía no")

    [decision] = audit_log.events(ACME)
    assert (decision.decision, decision.has_comment) == ("rejected", True)
    assert ran == []


def test_without_audit_an_approval_does_not_run_the_tool(provider, registry, ran, audit_log):
    provider.script = [tool_turn(("publish", {"item": "plan-1"})), text_turn("No pude.")]
    graph = build_graph(registry)
    run_turn(graph, SESSION, "publicalo")
    audit_log._conn.close()  # la auditoría deja de andar

    outcome = resume_turn(graph, SESSION, approved=True)

    assert ran == []  # sin constancia, no se escribe afuera
    tool_step = [step for step in outcome.trace if step.kind == "tool"][0]
    assert (tool_step.ok, tool_step.error_type) == (False, "audit_unavailable")
