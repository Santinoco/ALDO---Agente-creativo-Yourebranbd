"""core/notion.py contra un Notion falso en memoria: aislamiento, idempotencia, errores y límites de la API."""

from types import SimpleNamespace

import httpx
import pytest
from notion_client.errors import APIResponseError

from yourebrand.core import notion
from yourebrand.core.errors import NotionConfigurationError, NotionRequestError, TransientNotionError
from yourebrand.core.notion import MAX_TEXT_CHARS, IdeaRecord, get_idea_store
from yourebrand.core.tenancy import TenantContext

TAMBOR = TenantContext("tambor")
THOMY = TenantContext("thomyytripodi")


def api_error(status, code, headers=None):
    return APIResponseError(code=code, status=status, message="x", headers=httpx.Headers(headers or {}),
                            raw_body_text="{}")


def idea(idea_id="idea-1", **changes):
    fields = dict(idea_id=idea_id, title="Acolchado en 18 kg", content_type="ugc", format="reel",
                  pillar="Producto", description="Mostrar que entra.", rationale="Duda frecuente.")
    return IdeaRecord(**{**fields, **changes})


def test_save_and_list_round_trip(store):
    saved = store.save_idea(TAMBOR, idea(), run_id="r1")
    assert saved.created and saved.page_id == "page-1"
    assert store.list_ideas(TAMBOR, run_id="r2") == [idea()]


def test_every_query_filters_by_client_and_clients_do_not_see_each_other(store, fake):
    store.save_idea(TAMBOR, idea("idea-1"), run_id="r")
    store.save_idea(THOMY, idea("idea-2", title="Ranking de cafés"), run_id="r")

    assert [i.idea_id for i in store.list_ideas(TAMBOR, run_id="r")] == ["idea-1"]
    assert [i.idea_id for i in store.list_ideas(THOMY, run_id="r")] == ["idea-2"]
    by_client = {"property": "Cliente", "select": {"equals": "tambor"}}
    for query in fake.queries:
        conditions = query.get("and", [query])
        assert any(c.get("property") == "Cliente" for c in conditions)
    assert by_client in fake.queries  # el listado de tambor


def test_the_client_column_always_comes_from_the_tenant(store, fake):
    store.save_idea(THOMY, idea(), run_id="r")
    assert fake.pages[0]["properties"]["Cliente"]["select"]["name"] == "thomyytripodi"


def test_saving_the_same_idea_twice_creates_one_page(store, fake):
    first = store.save_idea(TAMBOR, idea(), run_id="r1")
    second = store.save_idea(TAMBOR, idea(), run_id="r2")
    assert fake.creates == 1
    assert first.created and not second.created and second.page_id == first.page_id


def test_the_same_idea_id_in_another_client_is_another_page(store, fake):
    store.save_idea(TAMBOR, idea(), run_id="r")
    assert store.save_idea(THOMY, idea(), run_id="r").created
    assert fake.creates == 2


def test_a_timeout_after_notion_wrote_does_not_duplicate(store, fake):
    fake.create_then_timeout = True
    saved = store.save_idea(TAMBOR, idea(), run_id="r")
    assert fake.creates == 1 and not saved.created  # el reintento la encontró


def test_rate_limit_is_retried_with_the_wait_notion_asks_for(store, fake):
    fake.fail["query"] = [api_error(429, "rate_limited", {"retry-after": "3"})]
    store.list_ideas(TAMBOR, run_id="r")
    assert fake.slept == [3.0]


def test_server_and_network_errors_are_transient_and_give_up_after_the_retries(store, fake):
    fake.fail["query"] = [api_error(503, "service_unavailable"), httpx.ConnectError("x"),
                          api_error(500, "internal_server_error")]
    with pytest.raises(TransientNotionError):
        store.list_ideas(TAMBOR, run_id="r")
    assert len(fake.slept) == 2


@pytest.mark.parametrize(("status", "code", "error"), [
    (401, "unauthorized", NotionConfigurationError),
    (404, "object_not_found", NotionConfigurationError),
    (400, "validation_error", NotionRequestError),
])
def test_permanent_errors_are_not_retried(store, fake, status, code, error):
    fake.fail["retrieve"] = [api_error(status, code)]
    with pytest.raises(error):
        store.list_ideas(TAMBOR, run_id="r")
    assert not fake.__dict__.get("slept")


def test_the_not_found_message_says_to_share_the_database(store, fake):
    fake.fail["retrieve"] = [api_error(404, "object_not_found")]
    with pytest.raises(NotionConfigurationError, match="compartida con la integración"):
        store.list_ideas(TAMBOR, run_id="r")


def test_a_database_with_several_data_sources_is_a_configuration_error(store, fake):
    fake.data_sources_of_the_database = [{"id": "a"}, {"id": "b"}]
    with pytest.raises(NotionConfigurationError, match="2 data sources"):
        store.list_ideas(TAMBOR, run_id="r")


def test_the_data_source_is_looked_up_once(store, fake):
    calls = []
    original = fake.databases.retrieve
    fake.databases.retrieve = lambda **kw: calls.append(1) or original(**kw)
    store.list_ideas(TAMBOR, run_id="r")
    store.save_idea(TAMBOR, idea(), run_id="r")
    assert len(calls) == 1


def test_long_text_is_split_in_blocks_and_read_back_whole(store, fake):
    long = "a" * (MAX_TEXT_CHARS * 2 + 10)
    store.save_idea(TAMBOR, idea(description=long), run_id="r")
    assert len(fake.pages[0]["properties"]["Descripción"]["rich_text"]) == 3
    assert store.list_ideas(TAMBOR, run_id="r")[0].description == long


def test_listing_follows_pagination(store, fake):
    for i in range(notion.PAGE_SIZE + 5):
        fake.pages.append({"id": f"p{i}", "properties": {
            "Cliente": {"type": "select", "select": {"name": "tambor"}},
            "Id de idea": {"type": "rich_text", "rich_text": [{"plain_text": f"idea-{i}"}]}}})
    assert len(store.list_ideas(TAMBOR, run_id="r")) == notion.PAGE_SIZE + 5


def test_a_page_of_another_client_never_leaves_the_module(store, fake):
    # Simula un filtro que no funcionó: Notion devuelve una página de otro cliente.
    fake.pages.append({"id": "p", "properties": {"Cliente": {"type": "select", "select": {"name": "thomyytripodi"}}}})
    fake.data_sources.query = lambda **kw: {"results": list(fake.pages), "has_more": False}
    assert store.list_ideas(TAMBOR, run_id="r") == []


def test_an_unknown_content_type_fails_before_calling_notion(store, fake):
    with pytest.raises(ValueError):
        store.save_idea(TAMBOR, idea(content_type="podcast"), run_id="r")
    assert fake.queries == []


def test_without_configuration_there_is_no_store(monkeypatch):
    # La función real: conftest reemplaza notion.get_idea_store en cada test.
    get_idea_store.cache_clear()
    monkeypatch.setattr(notion, "get_settings", lambda: SimpleNamespace(notion_enabled=False))
    try:
        assert get_idea_store() is None
    finally:
        get_idea_store.cache_clear()
