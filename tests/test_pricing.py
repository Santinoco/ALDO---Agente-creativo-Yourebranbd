import pytest

from yourebrand.core.pricing import PRICES, cost_of, price_for


def test_the_longest_prefix_wins():
    assert price_for("gemini-3.5-flash-lite-001").label == "Gemini 3.5 Flash-Lite"
    assert price_for("gemini-3.8-flash-002").label == "Gemini 3.8 Flash"


def test_cost_uses_the_price_per_million_tokens():
    opus = PRICES["claude-opus-5-5"]
    assert cost_of("claude-opus-5-5", 1_000_000, 0) == pytest.approx(opus.input)
    assert cost_of("claude-opus-5-5", 50_000, 10_000) == pytest.approx((50_000 * opus.input + 10_000 * opus.output) / 1e6)


@pytest.mark.parametrize("model", [None, "", "modelo-desconocido"])
def test_an_unknown_model_has_no_cost_rather_than_zero(model):
    assert price_for(model) is None
    assert cost_of(model, 1000, 1000) is None
