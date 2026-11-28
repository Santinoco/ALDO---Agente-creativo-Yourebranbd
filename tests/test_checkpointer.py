"""Las sesiones sobreviven a un reinicio: el estado queda en SQLite."""

from yourebrand.api.app import SessionStore
from yourebrand.core.providers import Message
from yourebrand.core.tools import ToolRegistry
from yourebrand.creative.graph import AgentSession, build_graph, load_session, sqlite_checkpointer

THREAD = "a" * 32


def _graph(checkpointer):
    return build_graph(ToolRegistry(), system_prompt="x", checkpointer=checkpointer)


def test_a_session_survives_a_restart(tmp_path):
    path = tmp_path / "checkpoints.sqlite"
    first = sqlite_checkpointer(path)
    # Como si call_model acabara de responder sin pedir tools: el ruteo lo manda a END.
    state = {"client_id": "tambor", "run_id": "r", "steps": 1,
             "messages": [Message(role="user", text="hola"), Message(role="model", text="¿En qué te ayudo?")]}
    _graph(first).update_state({"configurable": {"thread_id": THREAD}}, state, as_node="call_model")
    first.conn.close()

    second = sqlite_checkpointer(path)  # "reinicio": otra conexión, otro grafo
    graph = _graph(second)
    try:
        assert load_session(graph, THREAD) == AgentSession(thread_id=THREAD, client_id="tambor")
        assert graph.get_state({"configurable": {"thread_id": THREAD}}).values["messages"][0].text == "hola"
    finally:
        second.conn.close()


def test_unknown_or_malformed_threads_are_not_sessions(tmp_path):
    checkpointer = sqlite_checkpointer(tmp_path / "c.sqlite")
    graph = _graph(checkpointer)
    try:
        assert load_session(graph, "b" * 32) is None  # no existe
        assert load_session(graph, "../../etc") is None  # no es un thread_id
        assert load_session(graph, "A" * 32) is None  # uuid4().hex siempre es minúscula
    finally:
        checkpointer.conn.close()


def test_the_store_reopens_from_the_checkpointer_once_and_remembers_it():
    loaded = []

    def load(thread_id):
        loaded.append(thread_id)
        return AgentSession(thread_id=thread_id, client_id="tambor") if thread_id == THREAD else None

    store = SessionStore(load)
    assert store.get(THREAD).client_id == "tambor"
    assert store.get(THREAD).client_id == "tambor"
    assert store.get("c" * 32) is None
    assert loaded == [THREAD, "c" * 32]  # la segunda vez salió de memoria
