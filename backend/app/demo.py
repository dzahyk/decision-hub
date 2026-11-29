"""Public-demo guards: per-visitor Claude quota, data reset and sample requests.

Only active when DH_PUBLIC_DEMO=true (the hosted portfolio demo). Local runs and tests are
unaffected. Everything here exists because strangers share one database and one API budget:
  - the admin persona is not offered, so nobody can publish a rate card for everyone;
  - each visitor (by client IP) gets a few Claude extractions a day, then the labelled
    rule-based extractor; the global daily budget still applies on top;
  - the data is reset on start and every DH_DEMO_RESET_HOURS, back to a few sample requests.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import deque

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.llm.base import get_provider
from app.models import User
from app.seed import seed
from app.services import approvals as appr
from app.services import briefs as svc
from app.services import outbox

log = logging.getLogger(__name__)

DAY_S = 24 * 60 * 60

# ------------------------------------------------------------------ per-visitor Claude quota

_lock = threading.Lock()
_calls: dict[str, deque[float]] = {}


def claude_left(visitor: str, *, now: float | None = None) -> int:
    """Claude extractions this visitor may still run in the last 24 hours."""
    cap = get_settings().demo_claude_per_visitor
    now = now if now is not None else time.time()
    with _lock:
        q = _calls.get(visitor)
        if q:
            while q and q[0] <= now - DAY_S:
                q.popleft()
        return max(cap - (len(q) if q else 0), 0)


def take_claude(visitor: str, *, now: float | None = None) -> bool:
    """Reserve one Claude extraction for this visitor. False when the quota is used up."""
    now = now if now is not None else time.time()
    if claude_left(visitor, now=now) <= 0:
        return False
    with _lock:
        _calls.setdefault(visitor, deque()).append(now)
    return True


def reset_quota() -> None:  # tests
    with _lock:
        _calls.clear()


# ------------------------------------------------------------------ data reset + samples

SAMPLES = {
    "northwind": (
        "Northwind Cloud — Q1 demand gen",
        (
            "Client is a mid-market SaaS company running a demand gen program. "
            "Target audience: IT directors and CISOs at 500-5,000 employee companies. "
            "Regions: North America and EMEA. We need 1,500 content syndication leads and "
            "300 MQLs. Budget is $120k. Campaign runs 2026-12-01 to 2027-02-28."
        ),
    ),
    "fintech": (
        "Klien fintech — lead gen APAC",
        (
            "Klien fintech di Indonesia ingin lead gen. Sasaran: manajer keuangan perusahaan "
            "menengah. Butuh 2.000 content syndication leads dan 40 janji temu. "
            "Anggaran USD 95,000. Selesai akhir Q1 2027."
        ),
    ),
    "webinar": (
        "Cybersecurity webinar push",
        (
            "Quick one from the call today: the cybersecurity client wants around 800 webinar "
            "registrations for their launch event. They also asked whether we can produce "
            "2 explainer videos."
        ),
    ),
    "helio": (
        "Helio Payments — EMEA pipeline",
        (
            "Helio Payments is a fintech company. Target audience: CFOs and finance directors "
            "at banks. Regions: EMEA. We need 600 MQLs. Budget is $60k. "
            "Campaign runs 2027-01-04 to 2027-03-31."
        ),
    ),
    "atlas": (
        "Atlas Robotics — NA lead gen",
        (
            "Atlas Robotics is a manufacturing company running a lead gen program. Target "
            "audience: plant and operations managers. Regions: North America. We need 1,000 "
            "content syndication leads. Budget is $50k. Campaign runs 2027-01-11 to 2027-03-12."
        ),
    ),
}


def _user(db: Session, uid: str) -> User:
    user = db.get(User, uid)
    assert user is not None, uid
    return user


def seed_samples(db: Session) -> None:
    """Requests in different states, built through the same services the API uses, so their
    audit trails are real: one to process from scratch, one bilingual, one incomplete, one
    flagged quote awaiting the manager, and one finalized proposal."""
    sales, analyst = _user(db, "ana.sales"), _user(db, "budi.analyst")
    manager = _user(db, "citra.manager")
    rules = get_provider("mock")

    def brief(key: str):
        title, raw = SAMPLES[key]
        b, _ = svc.create_brief(db, user=sales, title=title, raw_text=raw, source="form",
                                idempotency_key=f"demo-sample-{key}")
        return b

    brief("northwind")  # received: the visitor runs extraction on this one
    for key in ("fintech", "webinar"):
        svc.run_extraction(db, user=analyst, brief=brief(key), provider=rules)

    helio = brief("helio")
    svc.run_extraction(db, user=analyst, brief=helio, provider=rules)
    svc.create_quote(db, user=analyst, brief=helio, discount_pct="12")  # flagged, awaits manager

    atlas = brief("atlas")
    rev = svc.run_extraction(db, user=analyst, brief=atlas, provider=rules)
    inferred = {f: rev.fields[f]["value"] for f in svc.unconfirmed_inferred_fields(rev)}
    if inferred:
        svc.edit_requirements(db, user=analyst, brief=atlas, changes=inferred)
    quote = svc.create_quote(db, user=analyst, brief=atlas, discount_pct="5")
    appr.decide(db, user=manager, quote_id=quote.id, decision="approve", reason=None,
                expected_revision=quote.revision)
    appr.finalize(db, user=analyst, quote_id=quote.id, idempotency_key="demo-sample-atlas-final")
    outbox.dispatch(db)


def reset_demo(db: Session) -> None:
    """Back to a clean demo: empty workflow tables, seeded personas and rate card, samples."""
    db.execute(
        text(
            "TRUNCATE notifications, final_proposals, approvals, feasibility_notes, "
            "audit_events, quotes, requirement_revisions, llm_calls, briefs, rate_cards "
            "RESTART IDENTITY CASCADE"
        )
    )
    db.commit()
    seed(db)
    seed_samples(db)
    db.commit()
    reset_quota()


def start_reset_loop(session_factory) -> threading.Thread | None:
    """Reset the demo every DH_DEMO_RESET_HOURS in a daemon thread (0 = only on start)."""
    hours = get_settings().demo_reset_hours
    if hours <= 0:
        return None

    def loop() -> None:
        while True:
            time.sleep(hours * 3600)
            try:
                with session_factory() as s:
                    reset_demo(s)
                log.info("demo data reset")
            except Exception:  # keep the app up; the next cycle tries again
                log.exception("demo reset failed")

    t = threading.Thread(target=loop, name="demo-reset", daemon=True)
    t.start()
    return t
