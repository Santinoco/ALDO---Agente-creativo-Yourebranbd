"""Configuración común de los tests, y un Notion falso en memoria para los que lo usan."""

from types import SimpleNamespace

import pytest
from notion_client.errors import RequestTimeoutError

from yourebrand.core import notion
from yourebrand.core.notion import NotionIdeaStore


@pytest.fixture(autouse=True)
def no_real_notion(monkeypatch):
    """Ningún test usa la base de Notion del .env: el que la necesita pasa una falsa."""
    monkeypatch.setattr(notion, "get_idea_store", lambda: None)


def _matches(page, condition):
    if "and" in condition:
        return all(_matches(page, c) for c in condition["and"])
    prop = page["properties"][condition["property"]]
    if "select" in condition:
        return prop.get("select", {}).get("name") == condition["select"]["equals"]
    text = "".join(block["plain_text"] for block in prop.get("rich_text", []))
    return text == condition["rich_text"]["equals"]


class FakeNotion:
    """Imita las tres llamadas que usa el módulo y guarda lo que recibió."""

    def __init__(self, data_sources=({"id": "ds-1", "name": "Ideas"},)):
        self.pages = []
        self.queries = []
        self.creates = 0
        self.fail = {}  # operación -> lista de errores a lanzar antes de responder
        self.create_then_timeout = False
        self.data_sources_of_the_database = list(data_sources)
        self.databases = SimpleNamespace(retrieve=self._retrieve)
        self.data_sources = SimpleNamespace(query=self._query)
        # self.pages es la lista de páginas; lo que el SDK llama client.pages es esto.
        self.pages_api = SimpleNamespace(create=self._create)

    def _maybe_fail(self, operation):
        errors = self.fail.get(operation)
        if errors:
            raise errors.pop(0)

    def _retrieve(self, database_id):
        self._maybe_fail("retrieve")
        return {"id": database_id, "data_sources": self.data_sources_of_the_database}

    def _query(self, data_source_id, filter, sorts, page_size, start_cursor=None):
        self._maybe_fail("query")
        self.queries.append(filter)
        matched = [page for page in reversed(self.pages) if _matches(page, filter)]
        start = int(start_cursor or 0)
        chunk = matched[start:start + page_size]
        more = start + page_size < len(matched)
        return {"results": chunk, "has_more": more, "next_cursor": str(start + page_size) if more else None}

    def _create(self, parent, properties):
        self._maybe_fail("create")
        assert parent == {"type": "data_source_id", "data_source_id": "ds-1"}
        stored = {}
        for name, value in properties.items():
            kind = next(iter(value))
            if kind == "select":
                stored[name] = {"type": "select", "select": value["select"]}
            else:
                stored[name] = {"type": kind, kind: [{"plain_text": b["text"]["content"]} for b in value[kind]]}
        page = {"id": f"page-{len(self.pages) + 1}", "url": "https://notion.so/x", "properties": stored}
        self.pages.append(page)
        self.creates += 1
        if self.create_then_timeout:
            self.create_then_timeout = False
            raise RequestTimeoutError()  # Notion escribió, pero la respuesta no llegó
        return page


@pytest.fixture
def fake():
    return FakeNotion()


@pytest.fixture
def store(fake):
    """El NotionIdeaStore real sobre el Notion falso. Las esperas entre reintentos se anotan en fake.slept."""
    client = SimpleNamespace(databases=fake.databases, data_sources=fake.data_sources, pages=fake.pages_api)
    return NotionIdeaStore(client, "db-1", max_retries=2,
                           sleep=lambda seconds: fake.__dict__.setdefault("slept", []).append(seconds))




@pytest.fixture(autouse=True)
def audit_log(tmp_path, monkeypatch):
    """Ningún test escribe en la auditoría de la app: cada uno tiene la suya, en un archivo temporal."""
    from yourebrand.core import audit

    log = audit.AuditLog(tmp_path / "audit.sqlite")
    monkeypatch.setattr(audit, "get_audit_log", lambda: log)
    return log
