"""Public-demo guards (DH_PUBLIC_DEMO=true): what strangers sharing one demo can and cannot do."""

import pytest
from sqlalchemy import select

from app import demo
from app.api import routes
from app.config import get_settings
from app.db import SessionLocal
from app.domain.pricing import RATE_CARD_V1
from app.llm.base import get_provider as real_get_provider
from app.models import Brief, Notification, Quote, RateCard
from app.services import approvals as appr
from app.services import briefs as svc
from tests.conftest import as_user
from tests.test_phase3 import EchoProvider
from tests.test_requirement_and_extractor import EN

SALES, ANALYST, ADMIN = as_user("ana.sales"), as_user("budi.analyst"), as_user("eko.admin")


@pytest.fixture
def public_demo(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "public_demo", True)
    monkeypatch.setattr(s, "llm_provider", "anthropic")
    monkeypatch.setattr(s, "demo_claude_per_visitor", 2)
    # "anthropic" is served by a fake that never leaves the process
    monkeypatch.setattr(
        routes, "get_provider",
        lambda name: EchoProvider() if name == "anthropic" else real_get_provider(name),
    )
    demo.reset_quota()
    yield s
    demo.reset_quota()


def _brief(client):
    r = client.post("/v1/briefs", json={"title": "Demo", "raw_text": EN}, headers=SALES)
    return r.json()["id"]


def _provider_of_latest(client, bid):
    return client.get(f"/v1/briefs/{bid}", headers=ANALYST).json()["latest_revision"]["provider"]


def test_admin_persona_is_not_offered_or_accepted(client, public_demo):
    roles = {u["role"] for u in client.get("/v1/users").json()}
    assert "admin" not in roles and {"sales", "analyst", "manager"} <= roles
    r = client.post("/v1/auth/demo-login", json={"user_id": "eko.admin"})
    assert r.status_code == 403 and r.json()["detail"]["code"] == "disabled_in_public_demo"


def test_rate_card_and_outbox_admin_are_closed_even_with_an_admin_token(client, public_demo):
    body = {k: RATE_CARD_V1[k] for k in ("floor_margin_pct", "discount_review_threshold_pct",
                                         "max_discount_pct", "geo_multipliers", "catalog")}
    body.update(version="2099.01-x", effective_from="2099-01-01")
    r = client.post("/v1/rate-cards", json=body, headers=ADMIN)
    assert r.status_code == 403 and r.json()["detail"]["code"] == "disabled_in_public_demo"
    assert client.post("/v1/admin/outbox/dispatch", headers=ADMIN).status_code == 403


def test_each_visitor_gets_a_few_claude_runs_then_the_labelled_rules(client, public_demo):
    bid = _brief(client)
    assert client.get("/v1/session").json()["claude_left"] == 2
    for _ in range(2):
        assert client.post(f"/v1/briefs/{bid}/extract", headers=ANALYST).status_code == 200
        assert _provider_of_latest(client, bid) == "anthropic"
    assert client.get("/v1/session").json()["claude_left"] == 0
    assert client.post(f"/v1/briefs/{bid}/extract", headers=ANALYST).status_code == 200
    assert _provider_of_latest(client, bid) == "mock"  # shown in the UI as "not an LLM"


def test_spent_daily_budget_falls_back_to_rules_instead_of_failing(client, public_demo, monkeypatch):
    def exhausted(db, provider):
        if provider.name != "mock":
            raise svc.WorkflowError("llm_budget_exhausted", "used up", http_status=429)

    monkeypatch.setattr(svc, "_check_daily_budget", exhausted)
    bid = _brief(client)
    assert client.post(f"/v1/briefs/{bid}/extract", headers=ANALYST).status_code == 200
    assert _provider_of_latest(client, bid) == "mock"


def test_provider_failure_is_audited_and_the_rules_answer(client, public_demo, monkeypatch):
    monkeypatch.setattr(
        routes, "get_provider",
        lambda name: EchoProvider(fail="timeout") if name == "anthropic" else real_get_provider(name),
    )
    bid = _brief(client)
    assert client.post(f"/v1/briefs/{bid}/extract", headers=ANALYST).status_code == 200
    assert _provider_of_latest(client, bid) == "mock"
    actions = [e["action"] for e in client.get(f"/v1/briefs/{bid}/audit", headers=ANALYST).json()]
    assert "extraction.failed" in actions and "requirements.extracted" in actions


def test_outside_the_public_demo_nothing_changes(client):
    assert get_settings().public_demo is False
    assert "admin" in {u["role"] for u in client.get("/v1/users").json()}
    assert client.post("/v1/auth/demo-login", json={"user_id": "eko.admin"}).status_code == 200


def test_reset_rebuilds_sample_requests_through_the_real_workflow(client):
    _brief(client)  # visitor data that the reset must remove
    with SessionLocal() as s:
        demo.reset_demo(s)
        briefs = s.scalars(select(Brief)).all()
        statuses = {b.title: b.status for b in briefs}
        assert len(briefs) == len(demo.SAMPLES)
        assert statuses["Northwind Cloud — Q1 demand gen"] == "received"
        assert statuses["Cybersecurity webinar push"] == "clarification_needed"
        assert statuses["Helio Payments — EMEA pipeline"] == "priced"
        assert statuses["Atlas Robotics — NA lead gen"] == "finalized"
        # the flagged sample really needs the manager; the finalized one replays exactly
        helio = s.scalar(select(Quote).join(Brief).where(Brief.title.like("Helio%")))
        assert helio.pricing["requires_manager_review"] is True
        atlas = s.scalar(select(Quote).join(Brief).where(Brief.title.like("Atlas%")))
        assert appr.replay_quote(s, atlas)["matches"] is True
        assert {n.status for n in s.scalars(select(Notification)).all()} == {"sent"}
        cards = s.scalars(select(RateCard)).all()
        assert [(c.version, c.is_active) for c in cards] == [("2026.11-v1", True)]
