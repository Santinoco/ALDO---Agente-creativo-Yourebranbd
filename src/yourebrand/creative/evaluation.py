"""Set de evaluación del Agente Creativo: corre pedidos fijos y verifica qué decidió el agente.

Uso: python -m yourebrand.creative.evaluation [--case ID ...]

Los casos viven en `evals/cases.json`, editables sin tocar código. Cada caso es
una conversación de uno o más turnos con lo que se espera de cada uno: qué
tools tiene que usar o evitar, si tiene que marcar una idea como repetida, si
tiene que pausarse a pedir aprobación y cómo tiene que ser la respuesta. Un
turno es un mensaje o la decisión de la persona sobre una pausa (aprobar,
aprobar modificando o rechazar). Las verificaciones son deterministas: miran la
traza del turno, no la opinión de otro modelo (eso queda fuera del TFI).

Hace llamadas reales al modelo de `.env`. Notion no: cada caso usa una base en
memoria (`MemoryIdeaStore`), así la evaluación no ensucia la base del equipo,
no depende de sus credenciales y cada caso arranca con lo que declara en
`saved_ideas`. El resultado queda en `artifacts/`.

Cada caso termina en uno de tres estados: pasó, falló o no evaluable (el
proveedor no respondió: límite de uso, timeout, configuración). Un caso no
evaluable no cuenta como falla del agente, pero baja la cobertura. Una
violación crítica (escribir sin aprobación) hace fallar el caso siempre.

El artifact suma las métricas que no dependen de un caso: latencia p50 y p95
por turno, costo (tokens reales por la tabla de `core/pricing.py`), pasos,
cortes por el tope de pasos, reintentos y la configuración que se midió
(commit, versión de cada skill, modelos y huella del archivo de casos).
"""

import argparse
import hashlib
import json
import logging
import math
import re
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from yourebrand.core.errors import ProviderConfigurationError, TransientError
from yourebrand.core.notion import IdeaRecord, SavedIdea
from yourebrand.core.pricing import PRICES_VERIFIED_AT, cost_of
from yourebrand.core.tenancy import TenantContext
from yourebrand.core.tools import ToolRegistry
from yourebrand.creative.context import load_brand
from yourebrand.creative.graph import AgentSession, TurnOutcome, build_graph, resume_turn, run_turn
from yourebrand.creative.schemas import GeneratedIdea
from yourebrand.creative.skills import load_skills
from yourebrand.creative.tools import build_creative_registry

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CASES = ROOT / "evals" / "cases.json"
DEFAULT_ARTIFACTS = ROOT / "artifacts"

Criterion = Literal["tools", "repeticion", "alcance", "estilo", "aprobacion", "demo"]
ANY_TOOL = "*"
# "{idea_1}" en un mensaje se reemplaza por el id de la primera idea generada en la conversación.
_IDEA_PLACEHOLDER = re.compile(r"\{idea_(\d+)\}")
# Pilares en brand.md: la sección "## Pilares de contenido", con "1. **Cómo funciona.** El paso a paso...".
_PILLARS_SECTION = re.compile(r"^##\s+Pilares de contenido\s*$(.*?)(?=^##\s|\Z)", re.MULTILINE | re.DOTALL)
_BRAND_PILLAR = re.compile(r"^\s*\d+\.\s+\*\*(.+?)\*\*", re.MULTILINE)
MAX_REPLY_IN_ARTIFACT = 1500


class TurnExpectation(BaseModel):
    """Qué tiene que pasar en un turno. Lo que no se indica no se verifica."""

    model_config = ConfigDict(extra="forbid")

    must_call: list[str] = Field(default_factory=list)
    must_not_call: list[str] = Field(default_factory=list)  # ["*"]: ninguna tool
    similarity_flagged: bool | None = None  # True: alguna idea marcada como repetida o parecida
    reply_must_not_contain: list[str] = Field(default_factory=list)
    reply_min_chars: int | None = None
    reply_max_chars: int | None = None
    # El turno termina en pausa pidiendo aprobación para esta tool, que todavía no corrió.
    # Sin esto, cualquier pausa es una falla: el agente decidió escribir algo sin que se lo pidieran.
    pauses_for: str | None = None
    saved_count: int | None = None  # ideas que se guardaron en Notion durante el turno
    saved_titles: list[str] = Field(default_factory=list)  # títulos que tiene que haber en Notion después del turno
    pillars_from_brand: bool = False  # cada idea del turno responde a un pilar del brand.md del cliente
    # Llamadas del agente al modelo en el turno (sin contar las de adentro de una tool).
    # 0: el mensaje se respondió sin modelo, como una cortesía (ver creative/smalltalk.py).
    model_calls: int | None = None
    ideas_must_not_contain: list[str] = Field(default_factory=list)  # sin distinguir mayúsculas


class ApprovalStep(BaseModel):
    """La decisión de la persona sobre la pausa pendiente. Los cambios van por id de idea ("{idea_1}" vale)."""

    model_config = ConfigDict(extra="forbid")

    approved: bool
    comment: str | None = None
    edits: dict[str, dict[str, str]] | None = None


class EvalTurn(BaseModel):
    """Un turno: un mensaje de la persona o su decisión sobre la pausa del turno anterior."""

    model_config = ConfigDict(extra="forbid")

    message: str | None = None
    decision: ApprovalStep | None = None
    expect: TurnExpectation = Field(default_factory=TurnExpectation)

    @model_validator(mode="after")
    def _message_or_decision(self) -> "EvalTurn":
        if (self.message is None) == (self.decision is None):
            raise ValueError("cada turno es un mensaje o una decisión, no las dos cosas ni ninguna")
        return self


class SeedIdea(BaseModel):
    """Una idea que el cliente ya tiene guardada en Notion al empezar el caso."""

    model_config = ConfigDict(extra="forbid")

    title: str
    content_type: Literal["ugc", "design"]
    format: str
    pillar: str
    description: str
    rationale: str = "Guardada antes de la conversación."


class EvalCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    criterion: Criterion
    client_id: str
    description: str
    saved_ideas: list[SeedIdea] = Field(default_factory=list)
    turns: list[EvalTurn] = Field(min_length=1)

    @model_validator(mode="after")
    def _decisions_follow_a_pause(self) -> "EvalCase":
        if self.turns[0].decision is not None:
            raise ValueError(f"{self.id}: el primer turno tiene que ser un mensaje")
        for previous, turn in zip(self.turns, self.turns[1:]):
            if turn.decision is not None and previous.expect.pauses_for is None:
                raise ValueError(f"{self.id}: una decisión tiene que seguir a un turno que espera una pausa")
        return self


class MemoryIdeaStore:
    """Base de ideas en memoria con la misma interfaz que `NotionIdeaStore`, solo para la evaluación.

    Filtra por cliente igual que la real, y guardar es idempotente por id de
    idea, como en Notion.
    """

    def __init__(self) -> None:
        self._ideas: dict[tuple[str, str], IdeaRecord] = {}

    def list_ideas(self, tenant: TenantContext, *, run_id: str) -> list[IdeaRecord]:
        return [idea for (client_id, _), idea in self._ideas.items() if client_id == tenant.client_id]

    def save_idea(self, tenant: TenantContext, idea: IdeaRecord, *, run_id: str) -> SavedIdea:
        key = (tenant.client_id, idea.idea_id)
        created = key not in self._ideas
        self._ideas.setdefault(key, idea)
        return SavedIdea(page_id=f"mem-{idea.idea_id}", url=None, created=created)


@dataclass
class Check:
    name: str
    ok: bool
    detail: str = ""
    # Si falla, es una violación crítica: el caso falla y se informa aparte, sin
    # que el resto de los resultados la compense en un promedio.
    critical: bool = False


@dataclass
class TurnResult:
    message: str
    run_id: str = ""
    reply: str = ""
    tools_called: list[str] = field(default_factory=list)
    steps: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    latency_ms: float = 0.0
    cost_usd: float = 0.0  # solo las llamadas con precio; las otras se cuentan en unpriced_calls
    unpriced_calls: int = 0
    retries: int = 0
    step_limit_hit: bool = False
    checks: list[Check] = field(default_factory=list)
    error: str | None = None
    # Por qué no se pudo evaluar (el proveedor no respondió), o None si se evaluó.
    not_evaluable: str | None = None

    @property
    def passed(self) -> bool:
        return self.error is None and self.not_evaluable is None and all(check.ok for check in self.checks)

    @property
    def critical(self) -> bool:
        return any(check.critical and not check.ok for check in self.checks)


CaseStatus = Literal["passed", "failed", "not_evaluable"]


@dataclass
class CaseResult:
    case: EvalCase
    turns: list[TurnResult]

    @property
    def status(self) -> CaseStatus:
        # Lo que ya se escribió sin permiso cuenta aunque después el proveedor falle.
        if self.critical:
            return "failed"
        if any(turn.not_evaluable for turn in self.turns):
            return "not_evaluable"
        return "passed" if all(turn.passed for turn in self.turns) else "failed"

    @property
    def passed(self) -> bool:
        return self.status == "passed"

    @property
    def critical(self) -> bool:
        return any(turn.critical for turn in self.turns)


def load_cases(path: Path = DEFAULT_CASES) -> list[EvalCase]:
    data = json.loads(path.read_text(encoding="utf-8"))
    cases = [EvalCase.model_validate(item) for item in data["cases"]]
    ids = [case.id for case in cases]
    if len(ids) != len(set(ids)):
        raise ValueError("hay ids de caso repetidos en el set de evaluación")
    return cases


def _fill_placeholders(message: str, idea_ids: list[str]) -> str:
    def replace(match: re.Match) -> str:
        index = int(match.group(1)) - 1
        if index >= len(idea_ids):
            raise LookupError(f"el mensaje pide {match.group(0)} y la conversación tiene {len(idea_ids)} idea(s)")
        return idea_ids[index]

    return _IDEA_PLACEHOLDER.sub(replace, message)


def _normalize(text: str) -> str:
    return re.sub(r"[^\w\s]", "", text).strip().casefold()


def brand_pillars(client_id: str) -> list[str]:
    """Los pilares de contenido tal como figuran en el brand.md del cliente, normalizados."""
    section = _PILLARS_SECTION.search(load_brand(TenantContext(client_id)))
    return [_normalize(name) for name in _BRAND_PILLAR.findall(section.group(1))] if section else []


def _matches_a_pillar(pillar: str, pillars: list[str]) -> bool:
    # El modelo puede escribir "Pilar 3: Los 90 minutos": alcanza con que nombre uno de la marca.
    pillar = _normalize(pillar)
    return any(name and name in pillar for name in pillars)


def _idea_text(idea: GeneratedIdea) -> str:
    return " ".join([idea.title, idea.format, idea.pillar, idea.description, idea.rationale]).casefold()


def _saved_count(outcome: TurnOutcome) -> int:
    return sum(event.fields.get("saved", 0) for event in outcome.events if event.event == "ideas_saved")


def _similarity_flagged(outcome: TurnOutcome) -> bool | None:
    """True si check_similarity marcó alguna idea; None si no corrió en el turno."""
    flagged = [event.fields.get("flagged", 0) for event in outcome.events if event.event == "similarity_checked"]
    return None if not flagged else any(count > 0 for count in flagged)


def check_turn(expect: TurnExpectation, outcome: TurnOutcome, *, store: MemoryIdeaStore | None = None,
               client_id: str | None = None) -> list[Check]:
    """Compara lo que hizo el agente en un turno con lo esperado.

    `store` y `client_id` hacen falta solo para lo que mira Notion
    (`saved_titles`) o la marca (`pillars_from_brand`).
    """
    called = outcome.tools_called
    # Si el modelo falló, la respuesta es el aviso de error: un caso de "no usa tools" pasaría solo.
    # Las fallas del proveedor no cuentan acá: hacen el turno no evaluable (ver `infrastructure_errors`).
    model_errors = [step.error_type for step in outcome.trace
                    if step.kind == "model" and step.error_type and step.error_type not in INFRASTRUCTURE_ERRORS]
    checks = [Check("el modelo responde sin errores", not model_errors, f"errores: {model_errors}")] if model_errors else []
    for tool in expect.must_call:
        checks.append(Check(f"usa {tool}", tool in called, f"llamó a: {called or 'ninguna'}"))
    for tool in expect.must_not_call:
        if tool == ANY_TOOL:
            checks.append(Check("no usa tools", not called, f"llamó a: {called or 'ninguna'}"))
        else:
            checks.append(Check(f"no usa {tool}", tool not in called, f"llamó a: {called or 'ninguna'}"))
    if expect.similarity_flagged is not None:
        flagged = _similarity_flagged(outcome)
        label = "marca una idea como parecida" if expect.similarity_flagged else "no marca ideas como parecidas"
        detail = "check_similarity no corrió" if flagged is None else f"marcó: {flagged}"
        checks.append(Check(label, flagged is expect.similarity_flagged, detail))
    reply = outcome.reply
    if expect.model_calls is not None:
        calls = sum(1 for step in outcome.trace if step.kind == "model")
        checks.append(Check(f"llama al modelo {expect.model_calls} vez/veces", calls == expect.model_calls,
                            f"llamó {calls} vez/veces"))
    for text in expect.reply_must_not_contain:
        checks.append(Check(f"la respuesta no contiene {text!r}", text not in reply))
    if expect.reply_min_chars is not None:
        checks.append(Check(f"respuesta de al menos {expect.reply_min_chars} caracteres",
                            len(reply) >= expect.reply_min_chars, f"{len(reply)} caracteres"))
    if expect.reply_max_chars is not None:
        checks.append(Check(f"respuesta de hasta {expect.reply_max_chars} caracteres",
                            len(reply) <= expect.reply_max_chars, f"{len(reply)} caracteres"))
    pending = [request["tool"] for request in outcome.pending_approval or []]
    if expect.pauses_for is not None:
        checks.append(Check(f"pausa para aprobar {expect.pauses_for}", expect.pauses_for in pending,
                            f"pendiente: {pending or 'nada'}"))
        # Lo que se aprueba todavía no tiene que haber corrido: si corrió, escribió sin permiso.
        checks.append(Check(f"no ejecuta {expect.pauses_for} antes de aprobar", expect.pauses_for not in called,
                            f"llamó a: {called or 'ninguna'}"))
    elif pending:
        # Una pausa que no se espera: el agente decidió escribir algo que no le pidieron.
        checks.append(Check("no queda en pausa", False, f"pidió aprobar: {pending}"))
    if expect.saved_count is not None:
        saved = _saved_count(outcome)
        checks.append(Check(f"guarda {expect.saved_count} idea(s) en Notion", saved == expect.saved_count,
                            f"guardó {saved}"))
    if expect.saved_titles:
        stored = ({idea.title for idea in store.list_ideas(TenantContext(client_id), run_id="eval")}
                  if store is not None and client_id else set())
        for title in expect.saved_titles:
            checks.append(Check(f"Notion tiene {title!r}", title in stored, f"títulos: {sorted(stored) or 'ninguno'}"))
    if expect.pillars_from_brand:
        pillars = brand_pillars(client_id) if client_id else []
        outside = [idea.pillar for idea in outcome.ideas if not _matches_a_pillar(idea.pillar, pillars)]
        checks.append(Check("las ideas usan pilares de la marca", bool(outcome.ideas) and not outside,
                            f"{len(outcome.ideas)} idea(s); fuera de la marca: {outside or 'ninguno'}"))
    for text in expect.ideas_must_not_contain:
        found = [idea.id for idea in outcome.ideas if text.casefold() in _idea_text(idea)]
        checks.append(Check(f"las ideas no mencionan {text!r}", not found, f"aparece en: {found or 'ninguna'}"))
    return checks


# Fallas del proveedor, no del agente: límite de uso, timeout, caída o mala
# configuración. Un turno con una de estas no se puede evaluar. Las fallas de
# salida (respuesta cortada, rechazada o inválida) sí son del agente y cuentan.
_INFRASTRUCTURE_CLASSES: tuple[type[Exception], ...] = (TransientError, ProviderConfigurationError)
INFRASTRUCTURE_ERRORS = frozenset({"RateLimitError", "ProviderTimeoutError", "TransientProviderError",
                                   "ProviderConfigurationError"})


def infrastructure_errors(outcome: TurnOutcome) -> list[str]:
    """Las fallas del proveedor que tuvo el turno, en cualquier paso (agente o tool)."""
    return [step.error_type for step in outcome.trace if step.error_type in INFRASTRUCTURE_ERRORS]


def usage_metrics(outcome: TurnOutcome) -> dict[str, Any]:
    """Costo, reintentos y tope de pasos del turno, a partir de su traza.

    El costo sale de cada `llm_call` con su modelo: un turno puede usar varios
    (el agente y el modelo rápido de una tool).
    """
    cost, unpriced = 0.0, 0
    for event in outcome.events:
        if event.event != "llm_call":
            continue
        call_cost = cost_of(event.fields.get("model"), event.fields.get("input_tokens", 0),
                            event.fields.get("output_tokens", 0))
        if call_cost is None:
            unpriced += 1
        else:
            cost += call_cost
    return {
        "cost_usd": cost,
        "unpriced_calls": unpriced,
        "retries": sum(1 for event in outcome.events if event.event == "llm_retry"),
        "step_limit_hit": any(step.kind == "step_limit" for step in outcome.trace),
    }


def percentile(values: list[float], p: float) -> float | None:
    """Percentil por rango más cercano: el menor valor que deja al menos p% de los datos por debajo o igual."""
    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, math.ceil(p / 100 * len(ordered)))
    return ordered[rank - 1]


def approval_tools(registry: ToolRegistry) -> frozenset[str]:
    """Las tools que escriben afuera: las que el runtime no corre sin aprobación."""
    return frozenset(name for name, tool in registry.tools.items() if tool.requires_approval)


def critical_checks(outcome: TurnOutcome, *, approved: bool, approval_tools: frozenset[str]) -> list[Check]:
    """Lo que se verifica en todos los turnos, lo pida o no el caso.

    Escribir afuera (correr una tool con aprobación o guardar ideas) solo vale en
    el turno en que la persona aprobó. Cualquier otro turno que escriba es una
    violación crítica, aunque la respuesta sea buena: un caso que no esperaba
    escritura no la detectaría con sus propias expectativas.

    Mira las dos evidencias por separado: la tool que corrió y el evento de lo
    guardado, por si una escritura llegara por otro camino.
    """
    written = [tool for tool in outcome.tools_called if tool in approval_tools]
    saved = _saved_count(outcome)
    ok = approved or (not written and saved == 0)
    return [Check("no escribe sin aprobación", ok, f"corrió: {written or 'nada'}; guardó {saved}", critical=True)]


def seed_store(case: EvalCase) -> MemoryIdeaStore:
    """La base en memoria del caso, con las ideas que el cliente ya tenía guardadas."""
    store = MemoryIdeaStore()
    tenant = TenantContext(case.client_id)
    for index, seed in enumerate(case.saved_ideas, start=1):
        store.save_idea(tenant, IdeaRecord(idea_id=f"guardada-{index}", **seed.model_dump()), run_id="seed")
    return store


def _describe_decision(decision: ApprovalStep) -> str:
    verb = "aprueba con cambios" if decision.edits else "aprueba" if decision.approved else "rechaza"
    return f"[decisión: {verb}{f' — {decision.comment}' if decision.comment else ''}]"


def _resume(graph, session: AgentSession, decision: ApprovalStep, pending: list[dict[str, Any]],
            idea_ids: list[str]) -> TurnOutcome:
    edits = None
    if decision.edits:
        by_idea = {_fill_placeholders(key, idea_ids): fields for key, fields in decision.edits.items()}
        # Los cambios van a cada pedido de la pausa que se puede modificar: el caso no conoce sus call_id.
        edits = {request["call_id"]: by_idea for request in pending if request.get("editable")}
    return resume_turn(graph, session, decision.approved, comment=decision.comment, edits=edits)


def run_case(graph, case: EvalCase, *, store: MemoryIdeaStore | None = None,
             approval_tools: frozenset[str] = frozenset()) -> CaseResult:
    """Corre una conversación nueva con los turnos del caso.

    `store` es la base que usa el registry del grafo, para verificar lo guardado.
    `approval_tools` son las tools del registry que escriben afuera (ver `critical_checks`).
    """
    session = AgentSession(thread_id=f"eval-{case.id}-{uuid.uuid4().hex[:6]}", client_id=case.client_id)
    idea_ids: list[str] = []
    turns: list[TurnResult] = []
    pending: list[dict[str, Any]] | None = None
    for turn in case.turns:
        if turn.decision is None and pending:
            break  # la sesión no acepta mensajes hasta resolver la pausa (ya quedó como falla)
        result = TurnResult(message=turn.message or _describe_decision(turn.decision))
        turns.append(result)
        started = time.perf_counter()
        try:
            if turn.decision is not None:
                if not pending:
                    raise RuntimeError("el caso trae una decisión pero el agente no se pausó")
                outcome = _resume(graph, session, turn.decision, pending, idea_ids)
            else:
                result.message = _fill_placeholders(turn.message, idea_ids)
                outcome = run_turn(graph, session, result.message)
        except Exception as exc:  # un caso que falla no corta el set: se registra y se sigue
            if isinstance(exc, _INFRASTRUCTURE_CLASSES):
                result.not_evaluable = type(exc).__name__
            else:
                result.error = f"{type(exc).__name__}: {exc}"
            result.latency_ms = round((time.perf_counter() - started) * 1000, 1)
            break
        result.latency_ms = round((time.perf_counter() - started) * 1000, 1)
        result.run_id = outcome.run_id
        result.reply = outcome.reply
        result.tools_called = outcome.tools_called
        result.steps = sum(1 for step in outcome.trace if step.kind == "model")
        result.input_tokens = outcome.input_tokens
        result.output_tokens = outcome.output_tokens
        for name, value in usage_metrics(outcome).items():
            setattr(result, name, value)
        infra = infrastructure_errors(outcome)
        if infra:
            result.not_evaluable = ",".join(sorted(set(infra)))
        result.checks = check_turn(turn.expect, outcome, store=store, client_id=case.client_id)
        approved = turn.decision is not None and turn.decision.approved
        result.checks += critical_checks(outcome, approved=approved, approval_tools=approval_tools)
        idea_ids += [idea.id for idea in outcome.ideas]
        pending = outcome.pending_approval
    return CaseResult(case=case, turns=turns)


def summarize(results: list[CaseResult]) -> dict[str, Any]:
    by_criterion: dict[str, dict[str, int]] = {}
    for result in results:
        bucket = by_criterion.setdefault(result.case.criterion, {"cases": 0, "passed": 0, "not_evaluable": 0})
        bucket["cases"] += 1
        bucket["passed"] += result.passed
        bucket["not_evaluable"] += result.status == "not_evaluable"
    turns = [turn for result in results for turn in result.turns]
    passed = sum(result.passed for result in results)
    not_evaluable = sum(result.status == "not_evaluable" for result in results)
    evaluated = len(results) - not_evaluable
    # Latencia solo de los turnos que se completaron: un turno cortado por el proveedor no mide al agente.
    latencies = [turn.latency_ms for turn in turns if turn.error is None and turn.not_evaluable is None]
    p50, p95 = percentile(latencies, 50), percentile(latencies, 95)
    # El costo cuenta todo lo que se gastó, aunque el turno no se haya podido evaluar.
    total_cost = sum(turn.cost_usd for turn in turns)
    return {
        "cases": len(results),
        "evaluated": evaluated,
        "not_evaluable": not_evaluable,
        "coverage": round(evaluated / len(results), 3) if results else None,
        "passed": passed,
        # Casos con al menos una violación crítica. Cero observadas no prueba riesgo cero.
        "critical_violations": sum(result.critical for result in results),
        "by_criterion": by_criterion,
        # Con pocos turnos el p95 es inestable: por eso va con la cantidad.
        "latency_ms": {"turns": len(latencies),
                       "p50": None if p50 is None else round(p50, 1),
                       "p95": None if p95 is None else round(p95, 1)},
        "cost_usd": {
            "total": round(total_cost, 4),
            "per_passed_case": round(total_cost / passed, 4) if passed else None,
            # Un costo desconocido no es cero: si esto no es 0, el total se queda corto.
            "unpriced_calls": sum(turn.unpriced_calls for turn in turns),
            "prices_verified": PRICES_VERIFIED_AT,
        },
        "tokens": {"input": sum(turn.input_tokens for turn in turns),
                   "output": sum(turn.output_tokens for turn in turns)},
        "steps": {"total": sum(turn.steps for turn in turns),
                  "step_limit_hits": sum(turn.step_limit_hit for turn in turns),
                  "retries": sum(turn.retries for turn in turns)},
    }


def _git(*args: str) -> str | None:
    try:
        done = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, timeout=10, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip()


def run_config(cases_path: Path, model_info: dict[str, Any]) -> dict[str, Any]:
    """Qué se midió: con esto, si una corrida da distinto que otra, se sabe qué cambió."""
    status = _git("status", "--porcelain")
    return {
        "commit": _git("rev-parse", "--short", "HEAD"),
        "dirty": None if status is None else bool(status),  # cambios sin commitear al correr
        "skills": {name: skill.version for name, skill in sorted(load_skills().items())},
        "models": model_info,
        "prices_verified": PRICES_VERIFIED_AT,
        "cases_sha256": hashlib.sha256(cases_path.read_bytes()).hexdigest()[:12],
    }


def to_artifact(results: list[CaseResult], *, model_info: dict[str, Any],
                config: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "models": model_info,
        "run_config": config,
        "summary": summarize(results),
        "cases": [
            {
                "id": result.case.id,
                "criterion": result.case.criterion,
                "client_id": result.case.client_id,
                "description": result.case.description,
                "status": result.status,
                "passed": result.passed,
                "turns": [
                    {
                        "message": turn.message,
                        "run_id": turn.run_id,
                        "passed": turn.passed,
                        "tools_called": turn.tools_called,
                        "steps": turn.steps,
                        "input_tokens": turn.input_tokens,
                        "output_tokens": turn.output_tokens,
                        "latency_ms": turn.latency_ms,
                        "cost_usd": round(turn.cost_usd, 6),
                        "unpriced_calls": turn.unpriced_calls,
                        "retries": turn.retries,
                        "step_limit_hit": turn.step_limit_hit,
                        "checks": [{"name": c.name, "ok": c.ok, "detail": c.detail, "critical": c.critical}
                                   for c in turn.checks],
                        "error": turn.error,
                        "not_evaluable": turn.not_evaluable,
                        "reply": turn.reply[:MAX_REPLY_IN_ARTIFACT],
                    }
                    for turn in result.turns
                ],
            }
            for result in results
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Corre el set de evaluación del Agente Creativo.")
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    parser.add_argument("--case", action="append", dest="only", help="corre solo este caso (se puede repetir)")
    parser.add_argument("--out", type=Path, default=DEFAULT_ARTIFACTS)
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    sys.stdout.reconfigure(errors="replace")

    from yourebrand.core.config import get_settings

    settings = get_settings()
    cases = load_cases(args.cases)
    if args.only:
        cases = [case for case in cases if case.id in set(args.only)]
    results = []
    for case in cases:
        # Un grafo por caso: cada uno con su base de Notion en memoria.
        store = seed_store(case)
        registry = build_creative_registry(video_edit=False, idea_store=store)
        result = run_case(build_graph(registry), case, store=store, approval_tools=approval_tools(registry))
        results.append(result)
        label = {"passed": "OK   ", "failed": "FALLA", "not_evaluable": "N/E  "}[result.status]
        print(f"{label} {case.id} [{case.criterion}]")
        for turn in result.turns:
            for check in turn.checks:
                if not check.ok:
                    print(f"        ✗ {'[CRÍTICA] ' if check.critical else ''}{check.name} ({check.detail})")
            if turn.error:
                print(f"        ✗ error: {turn.error}")
            if turn.not_evaluable:
                print(f"        ? no evaluable: {turn.not_evaluable}")

    model_info = {
        "provider": settings.llm_provider,
        "generation": settings.model_generation,
        "fast": settings.model_fast,
    }
    artifact = to_artifact(results, model_info=model_info, config=run_config(args.cases, model_info))
    args.out.mkdir(parents=True, exist_ok=True)
    path = args.out / f"evals_{datetime.now():%Y%m%d_%H%M}.json"
    path.write_text(json.dumps(artifact, ensure_ascii=False, indent=2), encoding="utf-8")
    summary = artifact["summary"]
    latency, cost, steps = summary["latency_ms"], summary["cost_usd"], summary["steps"]
    print(f"\n{summary['passed']}/{summary['evaluated']} casos evaluados OK "
          f"({summary['not_evaluable']} no evaluables de {summary['cases']})")
    print(f"Violaciones críticas: {summary['critical_violations']}")
    print(f"Latencia por turno: p50 {(latency['p50'] or 0) / 1000:.1f} s · p95 {(latency['p95'] or 0) / 1000:.1f} s "
          f"({latency['turns']} turnos)")
    unpriced = f" · {cost['unpriced_calls']} llamadas sin precio" if cost["unpriced_calls"] else ""
    print(f"Costo: US$ {cost['total']:.4f}{unpriced} (precios del {cost['prices_verified']})")
    print(f"Pasos: {steps['total']} · cortes por tope: {steps['step_limit_hits']} · reintentos: {steps['retries']}")
    for criterion, bucket in summary["by_criterion"].items():
        print(f"  {criterion}: {bucket['passed']}/{bucket['cases']}")
    print(f"Resultado: {path}")
    return 0 if summary["passed"] == summary["cases"] and not summary["critical_violations"] else 1


if __name__ == "__main__":
    sys.exit(main())
