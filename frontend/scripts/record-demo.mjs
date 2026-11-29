// Records a captioned walkthrough of the running app (no audio) with Playwright.
//
//   node scripts/record-demo.mjs <out-dir>        (app at DEMO_URL, default http://localhost:8000)
//
// The app must run in public-demo mode with the Claude provider and fresh sample data. The script
// reads the screen at every step and words its captions from what is actually there (including the
// measured latency, tokens and cost of the Claude call); it aborts if the extraction was not answered
// by Claude, because the Claude captions would then be false.
// Outputs: <out-dir>/decision-hub-demo.webm, <out-dir>/frames/*.png (one per step),
// <out-dir>/timeline/*.png (every 3 s), <out-dir>/run.json.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.DEMO_URL ?? "http://localhost:8000";
const OUT = path.resolve(process.argv[2] ?? "demo-out");
const W = 1280, H = 720;
const run = { base: BASE, steps: [] };
for (const d of ["frames", "timeline"]) fs.mkdirSync(path.join(OUT, d), { recursive: true });

// Caption bar (one line, over the main column only), title/end card, a ring cursor and a role tag,
// re-created on every page load. Demo-only CSS: nothing here changes the app's own source.
const OVERLAY = () => {
  const css = `
    #demo-cap{position:fixed;left:256px;right:24px;bottom:18px;margin:0 auto;width:fit-content;max-width:1000px;
      z-index:2147483646;background:rgba(17,24,39,.93);color:#fff;font:500 20px/1.35 Inter,system-ui,sans-serif;
      padding:11px 20px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.25);text-align:center}
    #demo-cap:empty{display:none}
    #demo-who{position:fixed;top:300px;left:22px;z-index:2147483646;background:#111827;color:#fff;border-radius:999px;
      font:600 15px/1 Inter,system-ui,sans-serif;padding:9px 14px;box-shadow:0 4px 14px rgba(0,0,0,.2)}
    #demo-who:empty{display:none}
    #demo-card{position:fixed;inset:0;z-index:2147483647;display:none;align-items:center;justify-content:center;
      flex-direction:column;background:#0f1220;color:#fff;font-family:Inter,system-ui,sans-serif;
      text-align:center;padding:0 120px}
    #demo-card h1{font-size:38px;line-height:1.25;margin:0 0 18px;font-weight:700;max-width:1000px}
    #demo-card p{font-size:21px;line-height:1.5;margin:0;color:#c7cbe0;max-width:980px}
    #demo-cursor{position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;
      border:3px solid rgba(79,70,229,.95);background:rgba(79,70,229,.12);box-shadow:0 0 0 2px #fff;
      z-index:2147483645;pointer-events:none;transition:transform .12s}
    #demo-cursor.down{transform:scale(.7)}
    .main{padding-bottom:150px !important}
    .table td.num,.table td .hint,.card-head .btn{white-space:nowrap}`;
  const mount = () => {
    if (document.getElementById("demo-cap")) return;
    const s = document.createElement("style"); s.textContent = css; document.head.appendChild(s);
    for (const id of ["demo-cap", "demo-who", "demo-card", "demo-cursor"]) {
      const el = document.createElement("div"); el.id = id; document.body.appendChild(el);
    }
    const cur = document.getElementById("demo-cursor");
    const at = JSON.parse(sessionStorage.getItem("demo-cursor") || "[640,360]");
    cur.style.left = at[0] + "px"; cur.style.top = at[1] + "px";
    document.getElementById("demo-cap").textContent = sessionStorage.getItem("demo-cap") || "";
    document.getElementById("demo-who").textContent = sessionStorage.getItem("demo-who") || "";
    addEventListener("mousemove", (e) => {
      cur.style.left = e.clientX + "px"; cur.style.top = e.clientY + "px";
      sessionStorage.setItem("demo-cursor", JSON.stringify([e.clientX, e.clientY]));
    }, true);
    addEventListener("mousedown", () => cur.classList.add("down"), true);
    addEventListener("mouseup", () => cur.classList.remove("down"), true);
  };
  const setText = (id, key, t) => { sessionStorage.setItem(key, t); const el = document.getElementById(id); if (el) el.textContent = t; };
  window.__cap = (t) => setText("demo-cap", "demo-cap", t);
  window.__who = (t) => setText("demo-who", "demo-who", t);
  window.__card = (title, sub) => {
    const c = document.getElementById("demo-card"); if (!c) return;
    if (!title) { c.style.display = "none"; return; }
    c.innerHTML = ""; const h = document.createElement("h1"); h.textContent = title; c.appendChild(h);
    if (sub) { const p = document.createElement("p"); p.textContent = sub; c.appendChild(p); }
    c.style.display = "flex";
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", mount); else mount();
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readMs = (text) => Math.max(2200, text.length * 60); // ~16 characters per second

// A caption starts with the action and is held only for whatever reading time is left after it.
async function capStart(page, text) {
  await page.evaluate((t) => window.__cap(t), text);
  run.captions = [...(run.captions ?? []), text];
  return Date.now() + readMs(text);
}
async function capHold(until, min = 0) { await sleep(Math.max(until - Date.now(), min)); }
async function card(page, title, sub, ms) {
  await page.evaluate(([t, s]) => window.__card(t, s), [title, sub]);
  await sleep(ms);
}
async function inView(loc) {
  return loc.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 60 && r.bottom <= innerHeight - 110; });
}
// Scroll only when needed; park the cursor next to the target (or inside a field row, which keeps the
// brief highlight on) so it never covers the words being discussed.
async function glide(page, loc, { block = "center", park = "beside", scroll = true } = {}) {
  if (scroll && !(await inView(loc))) {
    await loc.evaluate((el, b) => el.scrollIntoView({ behavior: "smooth", block: b }), block);
    await sleep(500);
  }
  const b = await loc.boundingBox();
  if (b) {
    const [x, y] = park === "inside" ? [b.x + b.width - 28, b.y + b.height - 14]
      : park === "on" ? [b.x + Math.min(b.width / 2, 60), b.y + b.height / 2]
      : [Math.max(b.x - 16, 240), b.y + b.height / 2];
    await page.mouse.move(x, y, { steps: 18 });
  }
  await sleep(150);
}
async function click(page, loc) { await glide(page, loc, { park: "on" }); await loc.click(); }
async function snap(page, id, extra = {}) {
  await page.screenshot({ path: path.join(OUT, "frames", `${id}.png`) });
  run.steps.push({ id, at_s: Math.round((Date.now() - run.t0) / 100) / 10, ...extra });
}
async function settled(page) {
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 30000 });
  await sleep(350);
}
const PEOPLE = { "budi.analyst": "Analyst · Budi", "citra.manager": "Manager · Citra" };
async function asPersona(page, id) {
  const y = await page.evaluate(() => scrollY);
  // The select lives in the fixed sidebar: never scroll for it (scrolling moved the whole viewport).
  const sel = page.getByLabel("Demo persona (signed session)");
  await glide(page, sel, { park: "on", scroll: false });
  await sel.selectOption(id);
  await settled(page);
  await page.evaluate((t) => window.__who(t), PEOPLE[id] ?? id);
  await page.evaluate((v) => scrollTo({ top: v, behavior: "instant" }), y);
  await sleep(250);
}
const row = (page, label) => page.locator(".frow", { has: page.locator(".label", { hasText: label }) });
const section = (page, heading) => page.getByRole("heading", { name: heading }).locator("xpath=..");
async function rowsWithChip(page, chip) {
  const out = [];
  for (const label of ["Client sector", "Campaign objective", "Audience", "Regions", "Deliverables", "Budget", "Timeline"]) {
    if (await row(page, label).locator(".chip", { hasText: chip }).count()) out.push(label);
  }
  return out;
}
const lower = (l) => l.toLowerCase();

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } } });
await context.addInitScript(OVERLAY);
const page = await context.newPage();
page.setDefaultTimeout(30000);
run.t0 = Date.now();
let tick = 0;
const timeline = setInterval(() => {
  const n = String(tick++).padStart(3, "0");
  page.screenshot({ path: path.join(OUT, "timeline", `t${n}.png`) }).catch(() => {});
}, 3000);

try {
  // Title card over the product page (first visit to "/" lands on /welcome)
  await page.goto(BASE + "/");
  await page.waitForURL("**/welcome");
  await sleep(300);
  await card(page, "Decision Hub", "Claude reads the brief, code sets the price, a person approves. Live app, synthetic data.", 4200);
  await snap(page, "s00-title");
  await page.evaluate(() => window.__card(null));
  let until = await capStart(page, "The product page. Next: the app itself, running locally.");
  await glide(page, page.getByRole("link", { name: "Open the live demo" }).first(), { park: "on" });
  await capHold(until);
  await page.getByRole("link", { name: "Open the live demo" }).first().click();
  await settled(page);

  // 1 — inbox of sample requests
  await page.getByRole("heading", { name: "Requests" }).waitFor();
  await page.evaluate((t) => window.__who(t), PEOPLE["budi.analyst"]);
  until = await capStart(page, "Synthetic briefs. In demo mode each visitor gets 3 Claude runs a day, then mock rules.");
  await glide(page, page.locator(".nav .provider-badge"));
  await capHold(until);
  await snap(page, "s01-inbox");

  // 2 — one live Claude extraction (the real wait is shown, not cut)
  until = await capStart(page, "Analyst (Budi) opens a brief. The original text is stored as received, read-only.");
  await click(page, page.getByRole("link", { name: "Northwind Cloud — Q1 demand gen" }));
  await settled(page);
  const runBtn = page.getByRole("button", { name: "Run extraction" });
  await glide(page, runBtn, { park: "on" });
  await capHold(until);
  const t0 = Date.now();
  await runBtn.click();
  const rb = await runBtn.boundingBox();
  if (rb) await page.mouse.move(rb.x - 24, rb.y + rb.height / 2, { steps: 8 }); // off the button label
  const done = page.getByRole("button", { name: "Re-run extraction" });
  let snappedWait = false;
  while (!(await done.isVisible())) {
    const s = ((Date.now() - t0) / 1000).toFixed(1);
    await page.evaluate((t) => window.__cap(t), `Live Claude API call on this brief… ${s} s`);
    if (Number(s) >= 3 && !snappedWait) { await snap(page, "s02-waiting"); snappedWait = true; }
    await sleep(200);
    if (Date.now() - t0 > 120000) throw new Error("extraction did not finish in 120 s");
  }
  const claudeSeconds = Math.round((Date.now() - t0) / 100) / 10;
  const badge = page.locator('section[aria-labelledby="fields-h"] .provider-badge');
  const badgeText = ((await badge.textContent()) ?? "").trim();
  if (!/^By (?!mock)/.test(badgeText)) throw new Error(`ABORT: extraction was not answered by Claude: "${badgeText}"`);
  run.claude = { seconds: claudeSeconds, badge: badgeText };

  // 3 — provenance
  until = await capStart(page, `Fields on screen ${claudeSeconds} s after the click. Requirements r1 records provider, model, prompt.`);
  await glide(page, badge);
  await capHold(until);
  await snap(page, "s03-provenance");
  until = await capStart(page, "Claude's output schema has no price field: the price comes later, from code.");
  await glide(page, page.getByText("No quote yet"));
  await capHold(until);

  // 4 — what the model only implied, then one value it found
  const inferred = await rowsWithChip(page, "Inferred — check");
  run.inferred = inferred;
  if (inferred.length) {
    until = await capStart(page, "Implied, not stated: Claude marks it Inferred — check, with a note.");
    await glide(page, row(page, inferred[0]), { park: "inside" });
    await capHold(until);
    await snap(page, "s04-inferred");
  }
  const found = await rowsWithChip(page, "Found in brief");
  const showFound = ["Regions", "Deliverables", "Audience"].find((l) => found.includes(l));
  if (showFound) {
    until = await capStart(page, "Found values quote the brief; the server checks every quote against the text.");
    await glide(page, row(page, showFound), { park: "inside" });
    await capHold(until);
    await snap(page, "s05-found");
  }

  // 6 — the call log, with the measured numbers
  await click(page, page.getByRole("link", { name: "Workflow monitor" }));
  await settled(page);
  const callRow = page.locator("tbody tr", { hasText: "Northwind Cloud" }).filter({ hasNotText: "mock rules" }).first();
  const cells = (await callRow.locator("td").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  run.callRow = cells;
  const model = cells[2]?.split(" ").pop() ?? "Claude";
  const pii = cells[7] === "none" ? "no PII in this brief" : `PII redacted: ${cells[7]}`;
  const cost = cells[6] && cells[6] !== "—" ? ` · ${cells[6]}` : "";
  until = await capStart(page, `Logged: ${model} · ${cells[4]} API time · ${cells[5].replace(/\s/g, "")} tokens${cost} · ${pii}.`);
  await glide(page, callRow);
  await capHold(until, 1500);
  await snap(page, "s06-call-log");
  await page.evaluate(() => window.__cap(""));
  await page.goBack();
  await settled(page);

  // 7 — code prices it; flags
  const pricing = section(page, "Deterministic pricing");
  await pricing.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "start" }));
  await sleep(450);
  if (!inferred.length) { await page.getByLabel("Discount %").fill("12"); }
  until = await capStart(page, inferred.length
    ? "Code prices it from rate card 2026.11-v1. Unconfirmed inferences add a manager flag."
    : "Code prices it from rate card 2026.11-v1. A 12% discount adds manager flags.");
  await click(page, page.getByRole("button", { name: "Calculate quote" }));
  await page.locator("ul.flags").first().waitFor();
  await glide(page, page.locator("ul.flags").first(), { block: "nearest" });
  run.flags_r1 = await page.locator("ul.flags li").allInnerTexts();
  await capHold(until);
  await snap(page, "s07-priced");

  // 8 — manager approves with a reason
  await asPersona(page, "citra.manager");
  until = await capStart(page, "Manager (Citra): a flagged quote needs a reason. The decision applies to quote r1 only.");
  const reason = page.locator("aside textarea");
  await glide(page, reason);
  await reason.pressSequentially("Inferred values match the brief text; approving r1.", { delay: 25 });
  await snap(page, "s08a-reason");
  await click(page, page.getByRole("button", { name: "Approve" }));
  const approvedR1 = page.getByText(/Approved by citra\.manager/);
  await approvedR1.waitFor();
  await glide(page, approvedR1);
  await capHold(until);
  await snap(page, "s08-approved");

  // 9 — the analyst checks every inferred value (or edits a field) and saves new revisions
  await asPersona(page, "budi.analyst");
  const toEdit = inferred.length ? inferred : ["Audience"];
  const revs = toEdit.map((_, i) => `r${i + 2}`).join(" and ");
  const short = (l) => ({ "Client sector": "sector", "Campaign objective": "objective" }[l] ?? lower(l));
  until = await capStart(page, inferred.length
    ? `Budi confirms the inferred ${toEdit.map(short).join(" and ")}: saved as ${revs}, r1 kept.`
    : `Budi edits a field: saved as requirements ${revs}, r1 kept.`);
  for (const l of toEdit) {
    await click(page, row(page, l).getByRole("button", { name: "Correct" }));
    await click(page, page.getByRole("button", { name: "Save as new revision" }));
    await row(page, l).locator(".chip", { hasText: "Edited by analyst" }).waitFor();
    await glide(page, row(page, l), { park: "inside" });
  }
  await capHold(until);
  await snap(page, "s09-confirmed");

  // 10 — that edit voided the approval
  const review1 = section(page, /Review & decision · quote r1/);
  await page.mouse.move(244, 360, { steps: 10 }); // neutral gutter: no field row hovered while scrolling
  until = await capStart(page, "The new revision voided the approval: quote r1 is Superseded and can't be finalized.");
  await review1.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
  await sleep(450);
  await glide(page, review1.locator(".chip", { hasText: "Superseded" }).first());
  await capHold(until, 1500);
  await snap(page, "s10-voided");

  // 11 — re-price as quote r2
  await pricing.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "start" }));
  await sleep(450);
  if (!inferred.length) { await page.getByLabel("Discount %").fill("0"); }
  await click(page, page.getByRole("button", { name: "Recalculate" }));
  await page.getByText(/quote r2/).first().waitFor();
  const clean = await page.getByText("Within policy — no review flags").isVisible();
  run.flags_r2 = clean ? [] : await page.locator("ul.flags li").allInnerTexts();
  until = await capStart(page, clean
    ? "Re-priced as quote r2 with no flags. It still needs its own manager decision."
    : "Re-priced as quote r2. It still needs its own manager decision.");
  await glide(page, page.locator(".chip", { hasText: clean ? "Within policy" : "Awaiting approval" }).first());
  await capHold(until);
  await snap(page, "s11-repriced");

  // 12 — manager approves quote r2
  await asPersona(page, "citra.manager");
  until = await capStart(page, clean
    ? "Manager (Citra) approves quote r2. No flags, so no reason is required."
    : "Manager (Citra) approves quote r2, with a reason for its flags.");
  const approve = page.getByRole("button", { name: "Approve" });
  await glide(page, approve, { park: "on" });
  if (!clean) await page.locator("aside textarea").pressSequentially("Checked against the brief.", { delay: 25 });
  await approve.click();
  const approvedR2 = page.getByText(/Approved by citra\.manager/);
  await approvedR2.waitFor();
  await glide(page, approvedR2);
  await capHold(until);
  await snap(page, "s12-approved-r2");

  // 13 — finalize: the hash, and the mock notifications once delivered
  await asPersona(page, "budi.analyst");
  until = await capStart(page, "Finalized: the proposal gets a sha256 hash and can be issued only once. Email/CRM are mocks.");
  await click(page, page.getByRole("button", { name: "Finalize proposal" }));
  const issued = page.getByText(/Final proposal issued by budi\.analyst/);
  await issued.waitFor();
  const briefId = page.url().split("/briefs/")[1];
  let sent = 0;
  for (let i = 0; i < 20 && sent < 2; i++) {
    const r = await page.request.get(`${BASE}/v1/briefs/${briefId}/notifications`);
    sent = (await r.json()).filter((n) => n.status === "sent").length;
    if (sent < 2) await sleep(500);
  }
  run.notifications_sent = sent;
  // Give the page's own refresh a moment before falling back to a reload.
  for (let i = 0; i < 10 && (await page.locator("aside .chip", { hasText: "Sent" }).count()) < 2; i++) await sleep(300);
  run.reloaded = false;
  if (sent >= 2 && (await page.locator("aside .chip", { hasText: "Sent" }).count()) < 2) {
    run.reloaded = true;
    await page.reload(); await settled(page);
    await page.getByText(/Final proposal issued by budi\.analyst/).evaluate((el) => el.scrollIntoView({ behavior: "instant", block: "center" }));
  }
  await glide(page, issued);
  await capHold(until, 1500);
  await snap(page, "s13-final");

  // 14 — audit trail, top then bottom
  const auditList = section(page, "Audit trail");
  until = await capStart(page, "Audit trail: every step from brief to final proposal, with who did it and when.");
  await auditList.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "start" }));
  await sleep(2000);
  await auditList.locator("li").last().evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
  await capHold(until, 2500);
  await snap(page, "s14-audit");

  // End card: the evaluation result and its limits
  await page.evaluate(() => { window.__cap(""); window.__who(""); });
  await card(page, "Claude Opus 5.5 on 60 synthetic briefs: 99.8% of fields exact, 1 invented value.",
    "The invented value (an audience) still quoted real text, so quote checks alone can't catch it: an analyst always reviews.",
    7000);
  await snap(page, "s15-end");
  await card(page, "Limits",
    "One run, on briefs I wrote and labelled; rule-based baseline 96.7%. Synthetic data, runs locally, no real clients. Code and tests: github.com/dzahyk/decision-hub",
    7000);
  await snap(page, "s16-limits");
  run.ok = true;
} catch (e) {
  run.ok = false;
  run.error = String(e?.message ?? e);
  await page.screenshot({ path: path.join(OUT, "frames", "error.png") }).catch(() => {});
} finally {
  clearInterval(timeline);
  run.seconds = Math.round((Date.now() - run.t0) / 100) / 10;
  const video = page.video();
  await context.close();
  await browser.close();
  if (video) fs.renameSync(await video.path(), path.join(OUT, "decision-hub-demo.webm"));
  fs.writeFileSync(path.join(OUT, "run.json"), JSON.stringify(run, null, 2));
  console.log(run.ok ? `recorded (${run.seconds} s)` : `FAILED: ${run.error}`);
  process.exit(run.ok ? 0 : 1);
}
