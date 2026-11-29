# Decision Hub — B2B AI Decision & Automation Hub (MVP)

**Product page:** https://dzahyk.github.io/decision-hub/ (static, GitHub Pages) · the full app runs locally with `docker compose up`.

Deal Desk workflow: a free-text campaign brief becomes validated structured requirements,
a deterministic, policy-flagged quote, and an audit trail. AI suggests fields; code decides prices;
humans decide outcomes. Built against my own written spec (*Project 01 Master Specification, Draft v1.1*, not
published). Requirement IDs such as A-FR-15 or UAT-A01 come from that spec; [docs/TRACEABILITY.md](docs/TRACEABILITY.md)
maps each one to code and tests.

**Status: the MVP is built across all six planned phases, CI on GitHub Actions is green, and the first live Claude
evaluation ran on 2026-11-23 (see [Evaluation](#evaluation-a-fr-15)). It is not hosted yet; the full app runs locally.**

Flow: intake → extraction → validation → correction → pricing → operations feasibility → manager approval →
exactly-once final proposal → mock email/CRM → audit. Phase 3 added the Claude extraction adapter, PII redaction,
cost guards and a 60-case evaluation set. Phase 5 added the Overview dashboard, workflow monitor, Playwright E2E +
accessibility tests, CI and a single-container Docker image. Phase 6 added the public product page at `/welcome`
and real-UI screenshots. Build history: [docs/PLAN.md](docs/PLAN.md).

**Demo video (1:56, captions, no audio):** [watch it on the case study](https://dzahyk.github.io/case-decision-hub.html#demo-video).
An intro, then one request in six steps (Sales submits, Analyst extracts with one live Claude call, checks the fields,
code prices it, Manager approves, Analyst finalizes), recorded from the app running locally in public-demo mode.
See [Recorded demo](#recorded-demo).

All data is synthetic. Rate card numbers are portfolio fixtures, not real prices.

## What it does, and how

A sales team receives a campaign brief as free text. Decision Hub turns it into a priced, approved, auditable
proposal. **AI suggests fields, code decides the price, a person decides the outcome.**

<table>
<tr>
<td width="50%"><img src="docs/screenshots/workspace.webp" alt="Request workspace: original brief, structured requirements with source quotes, pricing and review"><br><sub><b>Request workspace.</b> The brief on the left, the extracted fields in the middle (each quotes its source sentence), pricing and the review flag on the right.</sub></td>
<td width="50%"><img src="docs/screenshots/approvals.webp" alt="Approvals queue showing whose turn it is"><br><sub><b>Approvals.</b> The manager's queue: price, margin, review flags and whose turn it is.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/proposal.webp" alt="Final proposal with requirements, price and decision"><br><sub><b>Final proposal.</b> Requirements, the deterministic price, policy review and the recorded decision.</sub></td>
<td width="50%"><img src="docs/screenshots/overview.webp" alt="Overview dashboard computed from the audit trail"><br><sub><b>Overview.</b> Metrics computed from the audit trail, plus the latest extraction evaluation (96.7% field match, 20.8% pricing mismatch for the rule-based baseline).</sub></td>
</tr>
</table>

| Feature | What it does | How it works |
|---|---|---|
| **Brief intake** | Sales pastes a brief; it becomes a tracked request. | `POST /v1/briefs` with an `Idempotency-Key`, so a repeat returns the same request. Stored in PostgreSQL. |
| **Structured extraction with sources** | Reads the brief into seven requirement fields: sector, objective, audience, regions, deliverables, budget, timeline. Every value quotes its source sentence; guesses are labelled "Inferred, check" and missing values stay missing. | An extractor interface with two providers: a labelled rule-based mock (default) and a Claude adapter, evaluated live on the 60-case set (see Evaluation). The model output has no price or approval field. Emails, phone numbers, ID numbers and names given as a contact ("PIC: Budi") are replaced with placeholders before any model call; a name with no such cue is not detected (a documented limit). |
| **Correction as new revisions** | An analyst fixes or confirms fields. | Each correction creates a new `requirement_revisions` row; nothing is overwritten. |
| **Deterministic pricing and policy flags** | Prices the quote and flags what needs a person, e.g. a discount above 10%, or a field the extractor inferred that no analyst has confirmed yet, needs manager review. | Plain code over a versioned rate card (regional rates, volume, discount, delivery cost, margin). The same input always gives the same price. |
| **Operations feasibility** | Operations confirms whether off-catalog work can be delivered. | Flagged quotes go to operations before they reach approval. |
| **Role-based approval** | A manager approves or rejects one exact quote revision, with a reason when a flag applies. | Five workflow roles (sales, analyst, operations, manager, auditor), plus an admin persona for rate cards and notification delivery that the public demo does not offer, with server-signed HttpOnly sessions. Whoever created a request cannot approve it. |
| **Final proposal and audit trail** | Issues the proposal once, sends a mock email and CRM update, and records every step. | Exactly-once finalization; every state change is written to `audit_events`, which the Overview and the workflow monitor read from. |

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (layers, rules the code enforces, pricing formula),
[docs/TRACEABILITY.md](docs/TRACEABILITY.md) (requirement → code → test), [docs/PLAN.md](docs/PLAN.md).

## Run locally

Needs Python 3.12 + `uv`, Node 20+ (CI uses 22) with pnpm (CI uses 11.25.0), PostgreSQL running locally.

```bash
createdb decision_hub && createdb decision_hub_test
cd backend && uv sync && uv run alembic upgrade head && uv run python -m app.seed
uv run uvicorn app.main:app --port 8010
```

```bash
cd frontend && pnpm install && pnpm dev   # http://localhost:5173 (proxies /v1 to :8010)
```

Pick a demo persona in the sidebar: Sales creates briefs; Analyst extracts, corrects, prices and
finalizes; Operations checks feasibility; Manager approves or rejects. Personas sign in through a
server-signed HttpOnly session cookie. Demo mode (password-less persona sign-in) is on by default —
set `DH_DEMO_MODE=false` and `DH_SESSION_SECRET` for anything holding real data.

## Configuration (`backend/.env`, prefix `DH_`)

| Variable | Default | Notes |
|---|---|---|
| `DH_DATABASE_URL` | `postgresql+psycopg:///decision_hub` | |
| `DH_DEMO_MODE` | `true` | Password-less persona sign-in for the demo |
| `DH_SESSION_SECRET` | random per process | Set it, or sessions end on every restart |
| `DH_STATIC_DIR` | empty | Path to the built frontend to serve from the API (set in the Docker image) |
| `DH_COOKIE_SECURE` | `false` | `true` behind HTTPS (Docker image default) |
| `DH_LLM_PROVIDER` | `mock` | `mock` (labelled regex parser, free) or `anthropic` (Claude). |
| `ANTHROPIC_API_KEY` | — | Read by the Anthropic SDK only; never stored in this repo or the database. |
| `DH_LLM_MODEL` | `claude-opus-5-5` | |
| `DH_LLM_EFFORT` | `medium` | `low`…`max`; tune with the eval set |
| `DH_LLM_MAX_TOKENS` / `DH_LLM_TIMEOUT_S` | `16000` / `90` | Per-call output cap and timeout |
| `DH_LLM_DAILY_BUDGET_USD` | `5.0` | Paid extraction stops for the day at this spend (0 = off) |
| `DH_PUBLIC_DEMO` | `false` | Hosted demo shared by strangers: see [Public demo](#public-demo) |
| `DH_DEMO_CLAUDE_PER_VISITOR` | `3` | Public demo: Claude extractions per visitor (client IP) per 24 h, then the rule-based extractor |
| `DH_DEMO_RESET_HOURS` | `12` | Public demo: reset the data to the sample requests this often (0 = only on start) |

## Tests

Run from the repo root. Backend tests use the `decision_hub_test` database from "Run locally"
(override with `DH_TEST_DATABASE_URL`).

```bash
(cd backend && uv run pytest && uv run ruff check app tests)
(cd frontend && pnpm typecheck)
```

110 backend tests: pricing oracle (hand-computed), validation, extractor, sessions, approvals,
concurrent finalize, outbox fault injection and rate card replay — named after the spec's UAT IDs,
run against a real Postgres test DB through the real migrations.

## End-to-end tests

```bash
createdb decision_hub_e2e          # once
cd frontend && npx playwright install chromium   # once (Playwright 1.62.1)
npx playwright test                # builds, resets the e2e DB, serves on :8031, runs desktop + mobile
```

Covers the full journey (brief → extraction → quote → approval → final proposal), the incomplete-brief block,
role restrictions, the dashboard, axe WCAG 2.2 AA checks and phone-width overflow.

## Product page & screenshots

`/welcome` is the public product page (no sign-in): a hero showing the sample Northwind brief beside the quote the
pricing engine builds from it (the highlight and rise animations stop under `prefers-reduced-motion`), the five-step
mechanism shown with real UI, guardrails, and measured evidence.

```bash
cd frontend && npx playwright test -c playwright.capture.config.ts   # real-UI screenshots -> shots/ and public/landing/shots/
```

The capture builds its scenario through the real API on the isolated e2e database and encodes WebP in Chromium.

## Deploy

The product page is published to GitHub Pages by `.github/workflows/pages.yml` (`pnpm run build:pages`).
The full app needs a server and Postgres: run it locally with Docker, or use `render.yaml` on Render.

### One container

```bash
docker compose up --build          # app + Postgres on http://localhost:8000
```

The image builds the frontend, serves it from FastAPI, runs migrations and the idempotent demo seed on start,
and runs as a non-root user. On a host, set `DH_DATABASE_URL`, a long random `DH_SESSION_SECRET`, and keep
`DH_COOKIE_SECURE=true` (the image default). Leave `DH_DEMO_MODE=true` only for the public portfolio demo.

## Public demo

With `DH_PUBLIC_DEMO=true` (set in `render.yaml`) the app assumes strangers share one database and one API budget:

- The admin persona is not offered and admin endpoints are closed, so no visitor can publish a rate card for everyone.
- Each visitor gets a few Claude extractions a day; after that, or once the global daily budget is spent, extraction
  falls back to the rule-based extractor, and the revision is labelled "mock rules (not an LLM)".
- The data is reset on start and every `DH_DEMO_RESET_HOURS` to five sample requests in different states (one to
  process from scratch, a bilingual one, an incomplete one, a flagged quote awaiting the manager, and a final proposal),
  built through the same services as the API so their audit trails are real.
- A first-time visitor is shown the product page before the inbox.

Tests: `backend/tests/test_public_demo.py`.

## Recorded demo

`frontend/scripts/record-demo.mjs` drives the real UI with Playwright and records the captioned intro + how-to video. It reads the
screen at every step and words each caption from what is there; it stops if the extraction was not answered by
Claude, so the video cannot claim a Claude call that did not happen. Run it against a fresh public-demo instance
with the Claude provider:

```bash
cd frontend && node scripts/record-demo.mjs ../demo-out   # app on http://localhost:8000 (DEMO_URL to change)
```

Output: a WebM video, one screenshot per step, a screenshot every 3 s, and `run.json` with the measured values.

## Evaluation (A-FR-15)

```bash
cd backend
uv run python -m app.eval.run                                # free, mock provider
uv run python -m app.eval.run --provider anthropic           # prints a cost estimate, then stops
uv run python -m app.eval.run --provider anthropic --yes     # real run (measured $1.56 for 60 cases; the ~$3 estimate is an upper bound)
```

60 synthetic, labelled briefs in `backend/eval/cases.jsonl` (regenerate with `eval/make_cases.py`).
Reports go to `backend/eval/reports/` with model, prompt version, effort, commit, per-field precision/recall,
pricing mismatch rate, PII leak count, latency, tokens, cost and an error list.

### Results (60 synthetic briefs, same set for both providers)

| Measure | Rule-based baseline | Claude Opus 5.5 (effort medium) |
|---|---|---|
| Field-level exact match (target ≥ 90%) | 96.7% | **99.8%** |
| Validation status agreement | 85.0% | **100%** |
| Valid briefs that would be priced differently | 20.8% | **0.0%** |
| Personal data sent to the provider | 0 | 0 |
| Values without a verified source quote | 0 | 0 |
| Invented values | 1 | 1 (an audience the brief never named, `gen-028`) |
| Latency per brief, median | 0.2 ms | 6.6 s |
| Cost for all 60 briefs | $0 | $1.56 |

Reports: [`mock-rules-v1`](backend/eval/reports/20261108T034755Z_mock_mock-rules-v1.md) ·
[`claude-opus-5-5`](backend/eval/reports/20261123T135925Z_anthropic_claude-opus-5-5.md).

**What the first live run found.** The first attempt failed on all 60 briefs before the model answered: the output schema
had 22 nullable fields and the API accepts at most 16. Its [failed-run report](backend/eval/reports/20261123T135052Z_anthropic_claude-opus-5-5.md)
shows 60 × `bad_request` and 0 tokens. The [fix (commit `1ebfd6a`)](https://github.com/dzahyk/decision-hub/commit/1ebfd6a)
makes `source_quote` and `note` plain strings (empty means none), which leaves 8; a test keeps the schema under the limit.
Both live reports are stamped `de61a68`, the last commit at the time: the successful run used the fix before it was
committed, so the code it ran is in commit `1ebfd6a`.

**Limits of these numbers.** One run on one synthetic set that I wrote and labelled myself, with no held-out split and
no second labeller. The one invented value is why analyst review stays mandatory even at 99.8%.

## Contributors

| Contributor | Role | Responsibility |
|---|---|---|
| **Daffa Zahy Khairy** ([@dzahyk](https://github.com/dzahyk)) | Author, product owner, reviewer | The concept and the requirements; the rule that *the model proposes, code prices and a person decides*; the seven requirement fields; the pricing and approval policy and the five roles; the design of the 60-case evaluation and its pass targets; reviewing and verifying every result. |
| **Claude** (Anthropic), used through Claude Code | Implementation and review assistant | Turning specifications I wrote into FastAPI and React code, drafting tests and documentation for my review, and looking for defects in my changes. It decides nothing about scope, business rules or what counts as passing. |

**How AI is used here.** I use an AI coding assistant to speed up execution, so that my time goes to the parts that need
judgement: what to build, where the model must stop, and how to measure it. Decisions stay with me and are checked by
evidence rather than trust. The model has no price or approval field by design; the 110 backend tests, 5 browser journeys
and the 60-case evaluation decide whether a change is accepted.

## Docs
- `docs/PLAN.md` — phases, environment constraints, exit gates
- `docs/ARCHITECTURE.md` — layers, rules the code enforces, pricing formula
- `docs/TRACEABILITY.md` — requirement → code → test, plus decisions and known limits
