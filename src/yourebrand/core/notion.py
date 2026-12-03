"""Ideas guardadas en Notion. Único módulo que importa el SDK de Notion.

Una sola base para todos los clientes, con la columna "Cliente". El aislamiento
vive acá: toda consulta lleva el filtro del cliente (`_client_filter`) y toda
escritura pone el cliente del `TenantContext`. Nadie más arma un filtro ni
recibe un `client_id` como texto.

Columnas que espera la base (nombre y tipo exactos):

    Título         Title
    Cliente        Select   el client_id
    Tipo           Select   UGC o Diseño
    Formato        Text
    Pilar          Text
    Descripción    Text
    Justificación  Text
    Id de idea     Text     evita guardar dos veces la misma idea
    Run id         Text     qué turno la guardó

Desde la API 2025-09-03 una base de datos contiene uno o más "data sources" y
las páginas viven en un data source, no en la base. Se configura el id de la
base y el data source se busca una vez.

Los reintentos del SDK están apagados: los hace `call_with_retry`, como con los
modelos. Guardar es idempotente (busca por "Id de idea" antes de crear), así que
reintentar después de un timeout no duplica la idea.
"""

import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

import httpx
from notion_client import Client
from notion_client.errors import HTTPResponseError, NotionClientErrorBase, RequestTimeoutError

from yourebrand.core.config import get_settings
from yourebrand.core.errors import (
    NotionConfigurationError,
    NotionError,
    NotionRequestError,
    TransientNotionError,
)
from yourebrand.core.reliability import RetryEvent, call_with_retry
from yourebrand.core.tenancy import TenantContext
from yourebrand.core.trace import emit

logger = logging.getLogger(__name__)

# Fija: una actualización del SDK no puede cambiarnos la versión de la API.
NOTION_VERSION = "2025-09-03"

PROP_TITLE = "Título"
PROP_CLIENT = "Cliente"
PROP_TYPE = "Tipo"
PROP_FORMAT = "Formato"
PROP_PILLAR = "Pilar"
PROP_DESCRIPTION = "Descripción"
PROP_RATIONALE = "Justificación"
PROP_IDEA_ID = "Id de idea"
PROP_RUN_ID = "Run id"

CONTENT_TYPE_LABELS = {"ugc": "UGC", "design": "Diseño"}
_CONTENT_TYPES_BY_LABEL = {label: content_type for content_type, label in CONTENT_TYPE_LABELS.items()}

# Límites de la API: cada bloque de texto admite 2000 caracteres y cada
# propiedad, 100 bloques. Una consulta devuelve hasta 100 páginas por vez.
MAX_TEXT_CHARS = 2000
MAX_TEXT_BLOCKS = 100
PAGE_SIZE = 100
# Tope de ideas guardadas que se leen por cliente (las más nuevas primero).
MAX_SAVED_IDEAS = 300


@dataclass(frozen=True)
class IdeaRecord:
    """Una idea tal como se guarda en Notion. No depende del Agente Creativo."""

    idea_id: str
    title: str
    content_type: str  # "ugc" | "design"
    format: str
    pillar: str
    description: str
    rationale: str


@dataclass(frozen=True)
class SavedIdea:
    page_id: str
    url: str | None
    created: bool  # False si ya estaba guardada y no se volvió a crear


def _client_filter(tenant: TenantContext, extra: Sequence[dict[str, Any]] = ()) -> dict[str, Any]:
    """Filtro de toda consulta: siempre por cliente, más las condiciones extra."""
    by_client = {"property": PROP_CLIENT, "select": {"equals": tenant.client_id}}
    return {"and": [by_client, *extra]} if extra else by_client


def _text(value: str) -> list[dict[str, Any]]:
    """Texto en bloques de hasta 2000 caracteres, como lo pide la API."""
    chunks = [value[i:i + MAX_TEXT_CHARS] for i in range(0, len(value), MAX_TEXT_CHARS)][:MAX_TEXT_BLOCKS]
    return [{"type": "text", "text": {"content": chunk}} for chunk in chunks]


def _properties(tenant: TenantContext, idea: IdeaRecord, run_id: str) -> dict[str, Any]:
    label = CONTENT_TYPE_LABELS.get(idea.content_type)
    if label is None:
        raise ValueError(f"tipo de contenido desconocido: {idea.content_type}")
    return {
        PROP_TITLE: {"title": _text(idea.title)},
        PROP_CLIENT: {"select": {"name": tenant.client_id}},  # siempre del tenant
        PROP_TYPE: {"select": {"name": label}},
        PROP_FORMAT: {"rich_text": _text(idea.format)},
        PROP_PILLAR: {"rich_text": _text(idea.pillar)},
        PROP_DESCRIPTION: {"rich_text": _text(idea.description)},
        PROP_RATIONALE: {"rich_text": _text(idea.rationale)},
        PROP_IDEA_ID: {"rich_text": _text(idea.idea_id)},
        PROP_RUN_ID: {"rich_text": _text(run_id)},
    }


def _plain(page: dict[str, Any], name: str) -> str:
    prop = page.get("properties", {}).get(name) or {}
    kind = prop.get("type")
    if kind in ("title", "rich_text"):
        return "".join(block.get("plain_text", "") for block in prop.get(kind) or [])
    if kind == "select":
        return (prop.get("select") or {}).get("name", "")
    return ""


def _record(page: dict[str, Any]) -> IdeaRecord:
    label = _plain(page, PROP_TYPE)
    return IdeaRecord(
        idea_id=_plain(page, PROP_IDEA_ID),
        title=_plain(page, PROP_TITLE),
        content_type=_CONTENT_TYPES_BY_LABEL.get(label, label.lower()),
        format=_plain(page, PROP_FORMAT),
        pillar=_plain(page, PROP_PILLAR),
        description=_plain(page, PROP_DESCRIPTION),
        rationale=_plain(page, PROP_RATIONALE),
    )


def _retry_after(error: HTTPResponseError) -> float | None:
    try:
        return float(error.headers.get("retry-after"))
    except (TypeError, ValueError):
        return None


def _translate(error: Exception) -> NotionError:
    """Error del SDK o de la red → error propio. El mensaje no lleva el cuerpo de la respuesta."""
    if isinstance(error, RequestTimeoutError | httpx.TimeoutException):
        return TransientNotionError("notion: se superó el tiempo de espera")
    if isinstance(error, httpx.TransportError):
        return TransientNotionError(f"notion: no se pudo conectar ({type(error).__name__})")
    if isinstance(error, HTTPResponseError):
        detail = f"HTTP {error.status}, {getattr(error.code, 'value', error.code)}"
        if error.status in (401, 403):
            return NotionConfigurationError(f"notion: la clave no es válida o no tiene permiso ({detail})")
        if error.status == 404:
            return NotionConfigurationError(
                f"notion: no se encontró la base; revisá NOTION_DATABASE_ID y que esté compartida "
                f"con la integración ({detail})"
            )
        if error.status == 429:
            return TransientNotionError(f"notion: límite de uso ({detail})", retry_after_seconds=_retry_after(error))
        if error.status == 409 or error.status >= 500:
            return TransientNotionError(f"notion: falla temporal ({detail})")
        return NotionRequestError(f"notion: pedido rechazado; revisá los nombres y tipos de las columnas ({detail})")
    return NotionRequestError(f"notion: error del cliente ({type(error).__name__})")


_SDK_ERRORS = (NotionClientErrorBase, httpx.HTTPError)


class NotionIdeaStore:
    """Lee y guarda ideas de un cliente en la base de Notion.

    El cliente del SDK entra como parámetro para que los tests usen uno falso.
    """

    def __init__(self, client: Any, database_id: str, *, max_retries: int = 2,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        self._client = client
        self._database_id = database_id
        self._max_retries = max_retries
        self._sleep = sleep
        self._data_source_id: str | None = None

    def list_ideas(self, tenant: TenantContext, *, run_id: str) -> list[IdeaRecord]:
        """Ideas guardadas del cliente, de la más nueva a la más vieja (hasta MAX_SAVED_IDEAS)."""
        pages = self._with_retry("list_ideas", lambda: self._query(tenant, run_id, limit=MAX_SAVED_IDEAS),
                                 tenant=tenant, run_id=run_id)
        return [_record(page) for page in pages]

    def save_idea(self, tenant: TenantContext, idea: IdeaRecord, *, run_id: str) -> SavedIdea:
        """Guarda la idea si no estaba. Llamarla dos veces deja una sola página."""
        properties = _properties(tenant, idea, run_id)  # valida antes de tocar la red

        def find_or_create() -> SavedIdea:
            # Todo junto dentro del reintento: si un timeout cortó después de
            # que Notion creó la página, el reintento la encuentra y no duplica.
            existing = self._query(tenant, run_id, extra=[{"property": PROP_IDEA_ID,
                                                           "rich_text": {"equals": idea.idea_id}}], limit=1)
            if existing:
                return SavedIdea(page_id=existing[0]["id"], url=existing[0].get("url"), created=False)
            data_source_id = self._get_data_source_id(tenant, run_id)
            page = self._request("create_page", lambda: self._client.pages.create(
                parent={"type": "data_source_id", "data_source_id": data_source_id}, properties=properties,
            ), tenant=tenant, run_id=run_id)
            return SavedIdea(page_id=page["id"], url=page.get("url"), created=True)

        saved = self._with_retry("save_idea", find_or_create, tenant=tenant, run_id=run_id)
        emit(logger, "notion_idea_saved", run_id=run_id, client_id=tenant.client_id, created=saved.created)
        return saved

    def _query(self, tenant: TenantContext, run_id: str, *, extra: Sequence[dict[str, Any]] = (),
               limit: int) -> list[dict[str, Any]]:
        data_source_id = self._get_data_source_id(tenant, run_id)
        body: dict[str, Any] = {
            "filter": _client_filter(tenant, extra),
            "sorts": [{"timestamp": "created_time", "direction": "descending"}],
            "page_size": min(PAGE_SIZE, limit),
        }
        pages: list[dict[str, Any]] = []
        while True:
            response = self._request("query", lambda: self._client.data_sources.query(
                data_source_id=data_source_id, **body), tenant=tenant, run_id=run_id)
            pages.extend(response.get("results", []))
            if not response.get("has_more") or len(pages) >= limit:
                break
            body["start_cursor"] = response["next_cursor"]
        # Segunda defensa: si el filtro no hubiera funcionado (por ejemplo, la
        # columna cambió de tipo), una página de otro cliente no sale de acá.
        own = [page for page in pages if _plain(page, PROP_CLIENT) == tenant.client_id]
        if len(own) != len(pages):
            emit(logger, "notion_foreign_pages_dropped", level=logging.WARNING, run_id=run_id,
                 client_id=tenant.client_id, dropped=len(pages) - len(own))
        return own[:limit]

    def _get_data_source_id(self, tenant: TenantContext, run_id: str) -> str:
        if self._data_source_id is None:
            database = self._request("retrieve_database", lambda: self._client.databases.retrieve(
                database_id=self._database_id), tenant=tenant, run_id=run_id)
            sources = database.get("data_sources") or []
            if len(sources) != 1:
                raise NotionConfigurationError(
                    f"notion: la base tiene {len(sources)} data sources y se espera uno solo"
                )
            self._data_source_id = sources[0]["id"]
        return self._data_source_id

    def _request(self, operation: str, fn: Callable[[], Any], *, tenant: TenantContext, run_id: str) -> Any:
        """Una llamada a la API: traduce los errores y la registra. No reintenta."""
        started = time.perf_counter()
        try:
            result = fn()
        except _SDK_ERRORS as exc:
            error = _translate(exc)
            emit(logger, "notion_call_failed", level=logging.WARNING, run_id=run_id, client_id=tenant.client_id,
                 operation=operation, error_type=type(error).__name__,
                 latency_ms=round((time.perf_counter() - started) * 1000, 1))
            raise error from exc
        emit(logger, "notion_call", run_id=run_id, client_id=tenant.client_id, operation=operation,
             latency_ms=round((time.perf_counter() - started) * 1000, 1))
        return result

    def _with_retry[T](self, operation: str, fn: Callable[[], T], *, tenant: TenantContext, run_id: str) -> T:
        def log_retry(event: RetryEvent) -> None:
            emit(logger, "notion_retry", level=logging.WARNING, run_id=run_id, client_id=tenant.client_id,
                 operation=operation, attempt=event.attempt, error=event.error_type,
                 delay_s=round(event.delay_seconds, 2))

        result, _attempts = call_with_retry(fn, max_retries=self._max_retries, on_retry=log_retry, sleep=self._sleep)
        return result


@lru_cache(maxsize=1)
def get_idea_store() -> NotionIdeaStore | None:
    """La base de ideas configurada en `.env`, o None si Notion no está configurado."""
    settings = get_settings()
    if not settings.notion_enabled:
        return None
    client = Client(
        auth=settings.notion_api_key.get_secret_value(),
        notion_version=NOTION_VERSION,
        timeout_ms=int(settings.notion_timeout_seconds * 1000),
        retry=False,  # los reintentos los hace call_with_retry
        logger=logging.getLogger("notion_client"),
    )
    return NotionIdeaStore(client, settings.notion_database_id, max_retries=settings.notion_max_retries)
