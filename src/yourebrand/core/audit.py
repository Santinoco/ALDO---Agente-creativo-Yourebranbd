"""Registro de auditoría: quién aprobó qué acción, qué versión exacta y qué pasó después.

No es la traza. La traza sirve para diagnosticar y se pierde al terminar el
turno; la auditoría es la evidencia de cada acción que escribe afuera
(guardar en Notion, renderizar un video) y no se borra.

Por cada acción con aprobación quedan dos eventos:
- `decision`: lo que decidió la persona, antes de ejecutar nada. Si no se puede
  registrar, la acción no corre (lo hace cumplir el grafo).
- `result`: cómo terminó la acción y qué produjo. Se registra lo mejor posible:
  si falla, se avisa en el log, pero lo ya escrito en Notion no se deshace.
  Una decisión aprobada sin su resultado indica que algo se cortó en el medio.

No guarda contenido de clientes: ni el texto de las ideas ni el comentario de
la persona. Guarda ids y una huella (`approved_hash`) de los datos aprobados,
ya con los cambios de la persona: con eso se reconstruye todo desde Notion y
se puede comprobar si lo ejecutado es lo que se aprobó.

Vive en SQLite, en un archivo aparte de los checkpoints. El SQL es estándar
para poder pasar este módulo a Postgres (Supabase) cuando la app corra en un
servidor, sin tocar el resto. Todo en una sola tabla con `client_id`: las
lecturas de la app siempre filtran por cliente, desde acá.
"""

import hashlib
import json
import logging
import sqlite3
import threading
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

from yourebrand.core.config import get_settings
from yourebrand.core.tenancy import TenantContext
from yourebrand.core.trace import emit

logger = logging.getLogger(__name__)

Decision = Literal["approved", "approved_with_edits", "rejected"]

_SCHEMA = """
CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    client_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('decision', 'result')),
    decision TEXT CHECK (decision IN ('approved', 'approved_with_edits', 'rejected')),
    has_comment INTEGER,
    target_ids TEXT,
    approved_hash TEXT,
    actor TEXT,
    ok INTEGER,
    error TEXT,
    output_ids TEXT,
    UNIQUE (run_id, call_id, kind)
);
CREATE INDEX IF NOT EXISTS audit_events_client_at ON audit_events (client_id, at);
CREATE INDEX IF NOT EXISTS audit_events_thread ON audit_events (thread_id);
"""

_COLUMNS = ("at", "client_id", "thread_id", "run_id", "call_id", "tool", "kind", "decision", "has_comment",
            "target_ids", "approved_hash", "actor", "ok", "error", "output_ids")


class AuditError(Exception):
    """No se pudo escribir o leer la auditoría."""


class AuditEvent(BaseModel):
    """Una fila de la auditoría, ya leída."""

    at: str
    client_id: str
    thread_id: str
    run_id: str
    call_id: str
    tool: str
    kind: Literal["decision", "result"]
    decision: Decision | None = None
    has_comment: bool | None = None
    target_ids: list[str] = []
    approved_hash: str | None = None
    actor: str | None = None  # quién decidió; vacío hasta que la app tenga usuarios
    ok: bool | None = None
    error: str | None = None
    output_ids: list[str] = []


def approved_hash(tool: str, arguments: dict[str, Any], edits: dict[str, Any] | None) -> str:
    """Huella de lo que se aprobó: la tool, sus argumentos y los cambios de la persona.

    `sort_keys` hace que el mismo contenido dé siempre la misma huella, sin
    importar el orden en que llegaron las claves.
    """
    payload = json.dumps({"tool": tool, "arguments": arguments, "edits": edits},
                         sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def target_ids(arguments: dict[str, Any]) -> list[str]:
    """Los ids sobre los que actúa el pedido: argumentos terminados en `_id` o `_ids`."""
    ids: list[str] = []
    for key in sorted(arguments):
        value = arguments[key]
        if key.endswith("_ids") and isinstance(value, list):
            ids += [str(item) for item in value]
        elif key.endswith("_id") and isinstance(value, str):
            ids.append(value)
    return ids


class AuditLog:
    """La tabla de auditoría. Solo agrega filas: no hay forma de editar ni borrar."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        # check_same_thread=False: FastAPI atiende cada petición en un hilo y las
        # tools corren en hilos aparte. El lock ordena el acceso.
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._lock = threading.Lock()
        with self._lock, self._conn:
            self._conn.executescript(_SCHEMA)

    def _insert(self, row: dict[str, Any]) -> bool:
        """Agrega una fila. Devuelve False si ya estaba (mismo turno, pedido y tipo)."""
        values = [row.get(column) for column in _COLUMNS]
        placeholders = ", ".join("?" for _ in _COLUMNS)
        # ON CONFLICT DO NOTHING: si el grafo repite un nodo al reanudar, la
        # base descarta el duplicado sola. Es SQL estándar (Postgres lo acepta igual).
        sql = (f"INSERT INTO audit_events ({', '.join(_COLUMNS)}) VALUES ({placeholders}) "
               "ON CONFLICT (run_id, call_id, kind) DO NOTHING")
        try:
            with self._lock, self._conn:
                return self._conn.execute(sql, values).rowcount == 1
        except sqlite3.Error as exc:
            raise AuditError(f"auditoría: no se pudo registrar ({type(exc).__name__})") from exc

    def record_decision(self, tenant: TenantContext, *, thread_id: str, run_id: str, call_id: str, tool: str,
                        decision: Decision, has_comment: bool, arguments: dict[str, Any],
                        edits: dict[str, Any] | None, actor: str | None = None) -> None:
        """Registra lo que decidió la persona. Lanza AuditError si no pudo."""
        inserted = self._insert({
            "at": _now(), "client_id": tenant.client_id, "thread_id": thread_id, "run_id": run_id,
            "call_id": call_id, "tool": tool, "kind": "decision", "decision": decision,
            "has_comment": int(has_comment), "target_ids": json.dumps(target_ids(arguments)),
            "approved_hash": approved_hash(tool, arguments, edits), "actor": actor,
        })
        emit(logger, "audit_decision", run_id=run_id, client_id=tenant.client_id, tool=tool, decision=decision,
             duplicate=not inserted)

    def record_result(self, tenant: TenantContext, *, thread_id: str, run_id: str, call_id: str, tool: str,
                      ok: bool, error: str | None, output_ids: list[str]) -> None:
        """Registra cómo terminó una acción aprobada. Lanza AuditError si no pudo."""
        inserted = self._insert({
            "at": _now(), "client_id": tenant.client_id, "thread_id": thread_id, "run_id": run_id,
            "call_id": call_id, "tool": tool, "kind": "result", "ok": int(ok), "error": error,
            "output_ids": json.dumps(output_ids),
        })
        emit(logger, "audit_result", run_id=run_id, client_id=tenant.client_id, tool=tool, ok=ok,
             duplicate=not inserted)

    def events(self, tenant: TenantContext, *, thread_id: str | None = None) -> list[AuditEvent]:
        """Los eventos de un cliente, del más viejo al más nuevo. Nunca los de otro."""
        sql = f"SELECT {', '.join(_COLUMNS)} FROM audit_events WHERE client_id = ?"
        params: list[Any] = [tenant.client_id]
        if thread_id is not None:
            sql += " AND thread_id = ?"
            params.append(thread_id)
        try:
            with self._lock:
                rows = self._conn.execute(sql + " ORDER BY id", params).fetchall()
        except sqlite3.Error as exc:
            raise AuditError(f"auditoría: no se pudo leer ({type(exc).__name__})") from exc
        return [_to_event(dict(zip(_COLUMNS, row, strict=True))) for row in rows]


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


def _to_event(row: dict[str, Any]) -> AuditEvent:
    for key in ("has_comment", "ok"):
        if row[key] is not None:
            row[key] = bool(row[key])
    for key in ("target_ids", "output_ids"):
        row[key] = json.loads(row[key]) if row[key] else []
    return AuditEvent(**row)


@lru_cache
def _audit_log_at(path: Path) -> AuditLog:
    return AuditLog(path)


def get_audit_log() -> AuditLog:
    """La auditoría de la app, en `AUDIT_PATH` (por defecto, storage/audit.sqlite)."""
    return _audit_log_at(get_settings().audit_path)
