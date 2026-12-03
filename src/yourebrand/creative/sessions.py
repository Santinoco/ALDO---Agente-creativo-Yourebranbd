"""Índice de las sesiones del Agente Creativo: de qué cliente es cada una, su título y cuándo se usó.

El checkpointer guarda el estado de cada conversación, pero no sabe listarlas
por cliente: para eso está este índice, una tabla propia en el mismo archivo
SQLite. No reemplaza al estado: si alguna vez no coincidieran, manda el cliente
guardado en el estado (`_checked_snapshot` en graph.py lo controla).
"""

import sqlite3
import threading
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from yourebrand.core.tenancy import TenantContext
from yourebrand.creative.graph import AgentSession

# Lo que se muestra en la lista: el comienzo del primer pedido.
MAX_TITLE_CHARS = 80
DEFAULT_LIST_LIMIT = 20

_SCHEMA = """
CREATE TABLE IF NOT EXISTS agent_sessions (
    thread_id  TEXT PRIMARY KEY,
    client_id  TEXT NOT NULL,
    title      TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_sessions_by_client ON agent_sessions (client_id, updated_at);
"""


@dataclass(frozen=True)
class SessionSummary:
    thread_id: str
    title: str | None  # None hasta el primer mensaje
    created_at: str
    updated_at: str


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _title(text: str) -> str:
    line = " ".join(text.split())
    return line if len(line) <= MAX_TITLE_CHARS else line[:MAX_TITLE_CHARS - 1].rstrip() + "…"


class SessionIndex:
    """Sesiones por cliente, en SQLite. `":memory:"` sirve para los tests."""

    def __init__(self, path: Path | str) -> None:
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        # check_same_thread=False: FastAPI atiende cada petición en un hilo
        # distinto. El lock ordena el acceso a la conexión compartida.
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._lock = threading.Lock()
        with self._lock, self._conn:
            self._conn.executescript(_SCHEMA)

    def add(self, session: AgentSession) -> None:
        now = _now()
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT OR IGNORE INTO agent_sessions (thread_id, client_id, created_at, updated_at) "
                "VALUES (?, ?, ?, ?)", (session.thread_id, session.client_id, now, now),
            )

    def touch(self, thread_id: str, user_text: str | None = None) -> None:
        """Marca la sesión como usada ahora. El primer mensaje le da el título."""
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE agent_sessions SET updated_at = ?, title = COALESCE(title, ?) WHERE thread_id = ?",
                (_now(), _title(user_text) if user_text else None, thread_id),
            )

    def get(self, thread_id: str) -> AgentSession | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT client_id FROM agent_sessions WHERE thread_id = ?", (thread_id,)).fetchone()
        return AgentSession(thread_id=thread_id, client_id=row[0]) if row else None

    def list_for(self, tenant: TenantContext, *, limit: int = DEFAULT_LIST_LIMIT) -> list[SessionSummary]:
        """Sesiones del cliente con al menos un mensaje, de la más reciente a la más vieja."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT thread_id, title, created_at, updated_at FROM agent_sessions "
                "WHERE client_id = ? AND title IS NOT NULL ORDER BY updated_at DESC LIMIT ?",
                (tenant.client_id, limit),
            ).fetchall()
        return [SessionSummary(*row) for row in rows]

    def close(self) -> None:
        with self._lock:
            self._conn.close()
