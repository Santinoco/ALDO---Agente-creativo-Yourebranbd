"""Tool save_ideas_to_notion: guarda en Notion ideas de la sesión, siempre con aprobación.

El modelo elige qué ideas guardar por su id, nunca reescribe su texto. Antes de
ejecutarse, el grafo pausa y le muestra a la persona las ideas reales de la
sesión (la vista previa), y la persona aprueba, aprueba modificando o rechaza.
Los cambios llegan en `context.approval_edits` y se validan acá: son texto de
una persona y van a un sistema externo.
"""

import json
import logging
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, field_validator

from yourebrand.core.errors import NotionConfigurationError, NotionError
from yourebrand.core.notion import IdeaRecord, NotionIdeaStore
from yourebrand.core.reliability import validate_user_text
from yourebrand.core.tools import ApprovalPreviewError, ExecutionContext, ToolResult
from yourebrand.core.trace import emit
from yourebrand.creative.schemas import GeneratedIdea

logger = logging.getLogger(__name__)

# Se guardan pocas ideas por vez: es una elección de la persona, no un volcado.
MAX_IDEAS_TO_SAVE = 10
# Campos que la persona puede cambiar en la pausa. El tipo de contenido no: es
# el que generó la idea, y cambiarlo pediría otra idea.
EDITABLE_FIELDS = ("title", "format", "pillar", "description", "rationale")


class SaveIdeasArgs(BaseModel):
    """Ids y no texto: se guarda la idea real de la sesión, no una versión reescrita por el modelo."""

    idea_ids: list[str] = Field(
        min_length=1, max_length=MAX_IDEAS_TO_SAVE,
        description="Ids de las ideas de esta conversación que la persona quiere guardar.",
    )


class IdeaEdit(BaseModel):
    """Lo que la persona cambió de una idea en la pausa. Solo vienen los campos que cambió."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, max_length=200)
    format: str | None = Field(default=None, max_length=100)
    pillar: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    rationale: str | None = Field(default=None, max_length=1000)

    @field_validator("*")
    @classmethod
    def _user_text(cls, value: str | None) -> str | None:
        # Como todo texto de una persona: forma válida, sin vacíos ni caracteres de control.
        return None if value is None else validate_user_text(value, max_len=2000)


_EDITS = TypeAdapter(dict[str, IdeaEdit])


def _session_ideas(ctx: ExecutionContext, idea_ids: list[str]) -> tuple[list[GeneratedIdea], list[str], list[str]]:
    """Las ideas pedidas (sin repetir, en orden), los ids que no existen y los que sí."""
    known = {idea.id: idea for idea in ctx.session_ideas}
    wanted = list(dict.fromkeys(idea_ids))
    missing = [idea_id for idea_id in wanted if idea_id not in known]
    return [known[idea_id] for idea_id in wanted if idea_id in known], missing, list(known)


def save_ideas_preview(args: dict[str, Any], ctx: ExecutionContext) -> dict[str, Any]:
    """Lo que ve la persona antes de decidir: las ideas tal como están en la sesión."""
    ideas, missing, known = _session_ideas(ctx, args["idea_ids"])
    if missing:
        # Sin pausa: no tiene sentido pedir aprobación para algo que no existe.
        raise ApprovalPreviewError(f"no existen en esta conversación: {', '.join(missing)}. "
                                   f"Ideas disponibles: {', '.join(known) or 'ninguna'}")
    return {
        "destino": "Notion",
        "editable_fields": list(EDITABLE_FIELDS),
        "ideas": [idea.model_dump(include={"id", "content_type", "refined_from", *EDITABLE_FIELDS})
                  for idea in ideas],
    }


def _record(idea: GeneratedIdea) -> IdeaRecord:
    return IdeaRecord(idea_id=idea.id, title=idea.title, content_type=idea.content_type, format=idea.format,
                      pillar=idea.pillar, description=idea.description, rationale=idea.rationale)


def save_ideas_tool(args: dict[str, Any], ctx: ExecutionContext, *, store: NotionIdeaStore) -> ToolResult:
    """Guarda las ideas aprobadas, con los cambios de la persona si los hubo."""
    ideas, missing, known = _session_ideas(ctx, args["idea_ids"])
    if missing:
        return ToolResult(ok=False, content=f"No existen en esta conversación: {', '.join(missing)}. "
                          f"Ideas disponibles: {', '.join(known) or 'ninguna'}.",
                          metadata={"error_type": "unknown_idea"})
    try:
        edits = _EDITS.validate_python(ctx.approval_edits or {})
    except ValidationError as exc:
        fields = sorted({".".join(str(part) for part in error["loc"]) for error in exc.errors()})
        return ToolResult(ok=False, content="Los cambios de la persona no son válidos y no se guardó nada. "
                          f"Pedile que revise: {', '.join(fields)}.",
                          metadata={"error_type": "invalid_edits", "fields": fields})
    foreign = sorted(set(edits) - {idea.id for idea in ideas})
    if foreign:
        return ToolResult(ok=False, content=f"Hay cambios para ideas que no se estaban guardando: "
                          f"{', '.join(foreign)}. No se guardó nada.", metadata={"error_type": "invalid_edits"})

    results: list[dict[str, Any]] = []
    page_ids: list[str] = []  # para la auditoría: qué páginas de Notion quedaron con esta aprobación
    failure: NotionError | None = None
    for idea in ideas:
        if failure is not None:
            results.append({"idea_id": idea.id, "estado": "no se guardó"})
            continue
        changes = edits[idea.id].model_dump(exclude_none=True) if idea.id in edits else {}
        changed = sorted(field for field, value in changes.items() if getattr(idea, field) != value)
        final = idea.model_copy(update=changes)
        try:
            saved = store.save_idea(ctx.tenant, _record(final), run_id=ctx.run_id)
        except NotionError as exc:
            # Se corta en la primera falla: con Notion caído o mal configurado,
            # las demás fallarían igual. Lo ya guardado queda guardado.
            failure = exc
            results.append({"idea_id": idea.id, "estado": "no se guardó"})
            continue
        page_ids.append(saved.page_id)
        results.append({
            "idea_id": idea.id,
            "titulo": final.title,
            "estado": "guardada" if saved.created else "ya estaba guardada (no se duplicó)",
            "cambios_de_la_persona": changed,
            "url": saved.url,
        })

    saved_count = sum(1 for result in results if result["estado"] != "no se guardó")
    emit(logger, "ideas_saved", run_id=ctx.run_id, client_id=ctx.tenant.client_id, requested=len(ideas),
         saved=saved_count, edited=sum(1 for result in results if result.get("cambios_de_la_persona")),
         error_type=type(failure).__name__ if failure else None)
    content: dict[str, Any] = {"resultado": results}
    if failure is not None:
        # El mensaje de los errores de Notion no trae datos del cliente: dice qué revisar.
        content["error"] = str(failure)
        content["que_hacer"] = (
            "Avisale a la persona qué se guardó y qué no. Es un problema de configuración: no reintentes."
            if isinstance(failure, NotionConfigurationError)
            else "Avisale a la persona qué se guardó y qué no; puede volver a pedirlo en un rato."
        )
    return ToolResult(
        ok=failure is None,
        content=json.dumps(content, ensure_ascii=False),
        metadata={"saved": saved_count, "requested": len(ideas), "page_ids": page_ids,
                  **({"error_type": type(failure).__name__} if failure else {})},
    )
