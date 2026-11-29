import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import "./landing.css";

// Same page in two places: inside the running app (/welcome) and as a static GitHub Pages site,
// where there is no server, so demo buttons point to the source and local run instructions.
const STATIC = import.meta.env.MODE === "pages";
const BASE = import.meta.env.BASE_URL; // "/" in the app, "/decision-hub/" on Pages
const REPO = "https://github.com/dzahyk/decision-hub";
// URL of the hosted app, set at build time for the Pages copy (empty = not hosted).
const DEMO_URL = import.meta.env.VITE_DEMO_URL as string | undefined;

function DemoLink({ className, children }: { className: string; children: ReactNode }) {
  if (!STATIC) return <Link className={className} to="/">{children}</Link>;
  return DEMO_URL
    ? <a className={className} href={DEMO_URL}>{children}</a>
    : <a className={className} href={REPO}>View the source</a>;
}

// Public product page: a hero with the sample brief beside its real quote, then the mechanism
// shown with real UI. Every number here is a measured result recorded in the repo.

const STEPS = [
  {
    n: "01",
    title: "Paste the brief as it arrived",
    body: "Email, chat or call notes, in English or Bahasa Indonesia. The original text is stored untouched; everything after it is a separate, versioned revision.",
    shot: "workspace",
    alt: "Decision Hub workspace: the original brief on the left, structured requirements in the middle, decision inspector on the right",
  },
  {
    n: "02",
    title: "AI suggests fields — and has to show its source",
    body: "Each value carries the exact sentence it came from. A quote that isn't in the brief is downgraded to “verify”. Emails, phone numbers, ID numbers and names given as a contact (“PIC: Budi”) are replaced before anything reaches a model.",
    shot: "fields",
    alt: "Structured fields, each with a status chip and the quoted sentence from the brief highlighted",
  },
  {
    n: "03",
    title: "Rules price it. Not the model.",
    body: "A deterministic engine on a versioned rate card computes price, cost and margin, and flags discounts above 10%, margins under the floor, capacity gaps and off-catalog items.",
    shot: "pricing",
    alt: "Deterministic pricing panel with line items, net price, margin and review flags",
  },
  {
    n: "04",
    title: "A person decides, on one exact revision",
    body: "Operations confirms feasibility, a manager approves or rejects with a reason, and no one can approve their own request. Any later change voids the approval.",
    shot: "approvals",
    alt: "Approvals queue showing which role must act next on each quote",
  },
  {
    n: "05",
    title: "One final proposal, fully traceable",
    body: "Finalizing is exactly-once, the document is hashed, notifications retry safely, and the audit trail reconstructs who did what, when, and why.",
    shot: "overview",
    alt: "Overview dashboard computed from the audit trail: lead times, rejection rate, extraction cost and notifications",
  },
];

const NEVER = [
  ["Set or change a price", "Pricing is code on a versioned rate card. The model's output schema has no price field."],
  ["Approve anything", "Decisions are manager-only, tied to one revision, and blocked for the requester."],
  ["Invent a source", "Every “found” value must quote text that exists in the brief, checked twice."],
  ["See contact details", "Emails, phone numbers, ID numbers and names given as a contact (“PIC: Budi”) are replaced before any call. A name with no such cue can still get through; that gap is documented."],
];

const EVIDENCE = [
  ["110", "backend tests, incl. a hand-checked pricing oracle"],
  ["5 / 5", "browser journeys passing, with WCAG 2.2 AA scans"],
  ["60", "labelled synthetic briefs in the evaluation set"],
  ["99.8%", "fields exactly right with Claude Opus 5.5 on those 60 briefs (rule baseline 96.7%); one set, labelled by the author"],
  ["0.014 ms", "p95 pricing time over 1,000 quotes"],
  ["100", "Lighthouse accessibility, desktop and mobile"],
];

export default function Landing() {
  return (
    <div className="lp">
      <a className="skip-link" href="#lp-main">Skip to content</a>
      <header className="lp-nav">
        <a className="lp-brand" href="#top"><span className="brand-mark" aria-hidden />Decision Hub</a>
        <nav aria-label="Product">
          <a href="#how">How it works</a>
          <a href="#guardrails">Guardrails</a>
          <a href="#evidence">Evidence</a>
        </nav>
        <DemoLink className="btn btn-primary btn-sm">Open the demo</DemoLink>
      </header>

      <main id="lp-main">
        <section className="lp-hero" id="top" aria-labelledby="lp-title">
          <div className="lp-hero-copy">
            <span className="lp-kicker">B2B Deal Desk · AI with human oversight</span>
            <h1 id="lp-title">The model has no price field.</h1>
            <p className="lp-lede">
              Decision Hub reads a campaign brief, proves where every field came from, prices it with
              rules instead of AI, and routes it to the right person, with an audit trail for every step.
            </p>
            <div className="lp-cta">
              <DemoLink className="btn btn-primary">Open the live demo</DemoLink>
              <a className="btn" href="#how">See how it works</a>
            </div>
            <p className="lp-note">
              {STATIC
                ? <>Portfolio project on synthetic data. The full app runs locally with <code>docker compose up</code>.</>
                : "Portfolio project on synthetic data. Pick any persona — no sign-up."}
            </p>
          </div>

          <figure className="lp-proof">
            <div className="lp-card lp-brief">
              <div className="lp-card-head"><span>Brief, as received</span><span>Northwind Cloud</span></div>
              <p>
                Client is a <mark data-n="1">mid-market SaaS company</mark> running a demand gen program.
                Target audience: IT directors and CISOs at 500-5,000 employee companies.{" "}
                <mark data-n="2">Regions: North America and EMEA.</mark>{" "}
                <mark data-n="3">We need 1,500 content syndication leads and 300 MQLs.</mark>{" "}
                <mark data-n="4">Budget is $120k.</mark> Campaign runs 2026-12-01 to 2027-02-28.
              </p>
            </div>
            <div className="lp-card lp-quote">
              <div className="lp-card-head"><span>Quote, rate card 2026.11-v1</span><span>USD</span></div>
              <table>
                <tbody>
                  <tr><th scope="row"><i>3</i>Content syndication lead<small>1,500 × $45.00 × 1.10 <i>2</i>EMEA</small></th><td>$74,250.00</td></tr>
                  <tr><th scope="row"><i>3</i>Marketing qualified lead<small>300 × $85.00 × 1.10 <i>2</i>EMEA</small></th><td>$28,050.00</td></tr>
                  <tr className="lp-quote-total"><th scope="row">Net price</th><td>$102,300.00</td></tr>
                  <tr><th scope="row">Margin<small>floor 35.00%</small></th><td>41.54%</td></tr>
                  <tr><th scope="row"><i>4</i>Client budget</th><td>$120,000.00</td></tr>
                </tbody>
              </table>
              <p className="lp-quote-note"><i>1</i>Sector “technology” is inferred, not stated. Until an analyst confirms it, the quote carries a manager review flag.</p>
            </div>
            <figcaption>
              Real output of the app’s rule-based extractor and pricing engine on its own sample brief.
              Numbers mark where each value was quoted from. Synthetic data.
            </figcaption>
          </figure>
        </section>

        <section className="lp-flow" id="how" aria-labelledby="how-title">
          <div className="lp-section-head">
            <span className="lp-kicker">How it works</span>
            <h2 id="how-title">Five steps. Each one checkable.</h2>
          </div>
          <ol className="lp-steps">
            {STEPS.map((s, i) => (
              <li key={s.n} className={`lp-step ${i % 2 ? "is-flipped" : ""}`}>
                <div className="lp-step-copy">
                  <span className="lp-step-n">{s.n}</span>
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                </div>
                <figure className="lp-shot">
                  <img src={`${BASE}landing/shots/${s.shot}.webp`} width="1600" height="1000" alt={s.alt} loading="lazy" decoding="async" />
                </figure>
              </li>
            ))}
          </ol>
        </section>

        <section className="lp-never" id="guardrails" aria-labelledby="never-title">
          <div className="lp-section-head">
            <span className="lp-kicker">Guardrails</span>
            <h2 id="never-title">What the AI is never allowed to do.</h2>
          </div>
          <ul className="lp-never-grid">
            {NEVER.map(([t, d]) => (
              <li key={t} className="lp-never-card">
                <span className="lp-never-x" aria-hidden>×</span>
                <h3>{t}</h3>
                <p>{d}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="lp-evidence" id="evidence" aria-labelledby="evidence-title">
          <div className="lp-section-head">
            <span className="lp-kicker">Evidence</span>
            <h2 id="evidence-title">Measured, not claimed.</h2>
            <p>Results from the repository's own tests and tools. No client, users or business impact is claimed.</p>
          </div>
          <dl className="lp-evidence-grid">
            {EVIDENCE.map(([v, l]) => (
              <div key={l}><dt>{l}</dt><dd>{v}</dd></div>
            ))}
          </dl>
        </section>

        <section className="lp-final" aria-labelledby="final-title">
          <h2 id="final-title">Try the whole journey in two minutes.</h2>
          <p>
            Submit a brief as Sales, extract and price it as an Analyst, approve it as a Manager.
            {STATIC && <> Clone the repo and run <code>docker compose up</code> to open it on your machine.</>}
          </p>
          <DemoLink className="btn btn-primary">Open the live demo</DemoLink>
        </section>
      </main>

      <footer className="lp-footer">
        <span>Decision Hub — portfolio project by Daffa Zahy Khairy · <a href="https://dzahyk.github.io/case-decision-hub.html">Read the case study</a> · <a href="https://dzahyk.github.io/">More work</a></span>
        <span>Synthetic data · not affiliated with any company</span>
      </footer>
    </div>
  );
}
