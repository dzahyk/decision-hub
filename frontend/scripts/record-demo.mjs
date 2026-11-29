// Records a captioned intro + how-to walkthrough of the running app (no audio) with Playwright.
//
//   node scripts/record-demo.mjs <out-dir>        (app at DEMO_URL, default http://localhost:8000)
//
// The app must run in public-demo mode with the Claude provider and fresh sample data. The script
// reads the screen at every step and words its captions from what is actually there; it aborts if the
// extraction was not answered by Claude, because the Claude captions would then be false.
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

// Caption bar (one line, over the main column), step and role tags in the empty part of the sidebar,
// title/end cards and a ring cursor, re-created on every page load. Demo-only CSS.
const OVERLAY = () => {
  const css = `
    #demo-cap{position:fixed;left:256px;right:24px;bottom:18px;margin:0 auto;width:fit-content;max-width:1000px;
      z-index:2147483646;background:rgba(17,24,39,.93);color:#fff;font:500 20px/1.35 Inter,system-ui,sans-serif;
      padding:11px 20px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.25);text-align:center}
    #demo-cap:empty,#demo-step:empty,#demo-who:empty{display:none}
    #demo-step{position:fixed;top:290px;left:22px;z-index:2147483646;background:#4f46e5;color:#fff;border-radius:8px;
      font:700 13px/1.35 Inter,system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;padding:8px 12px;max-width:188px}
    #demo-who{position:fixed;top:352px;left:22px;z-index:2147483646;background:#111827;color:#fff;border-radius:999px;
      font:600 15px/1 Inter,system-ui,sans-serif;padding:9px 14px;box-shadow:0 4px 14px rgba(0,0,0,.2)}
    #demo-card{position:fixed;inset:0;z-index:2147483647;display:none;align-items:center;justify-content:center;
      flex-direction:column;background:#0f1220;color:#fff;font-family:Inter,system-ui,sans-serif;text-align:center;padding:0 120px}
    #demo-card h1{font-size:38px;line-height:1.25;margin:0 0 18px;font-weight:700;max-width:1000px}
    #demo-card p{font-size:21px;line-height:1.5;margin:0;color:#c7cbe0;max-width:980px}
    #demo-cursor{position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;
      border:3px solid rgba(79,70,229,.95);background:rgba(79,70,229,.12);box-shadow:0 0 0 2px #fff;
      z-index:2147483645;pointer-events:none;transition:transform .12s}
    #demo-cursor.down{transform:scale(.7)}
    .main{padding-bottom:150px !important}
    body:not(:has(.nav)) #demo-cap{left:24px}
    body:not(:has(.nav)) #demo-step,body:not(:has(.nav)) #demo-who{display:none}
    .nav-foot select{font-size:12.5px}
    .table td.num,.table td .hint,.card-head .btn{white-space:nowrap}`;
  const mount = () => {
    if (document.getElementById("demo-cap")) return;
    const s = document.createElement("style"); s.textContent = css; (document.head || document.documentElement).appendChild(s);
    for (const id of ["demo-cap", "demo-step", "demo-who", "demo-card", "demo-cursor"]) {
      const el = document.createElement("div"); el.id = id; document.body.appendChild(el);
    }
    const cur = document.getElementById("demo-cursor");
    const at = JSON.parse(sessionStorage.getItem("demo-cursor") || "[640,360]");
    cur.style.left = at[0] + "px"; cur.style.top = at[1] + "px";
    for (const k of ["cap", "step", "who"]) document.getElementById("demo-" + k).textContent = sessionStorage.getItem("demo-" + k) || "";
    addEventListener("mousemove", (e) => {
      cur.style.left = e.clientX + "px"; cur.style.top = e.clientY + "px";
      sessionStorage.setItem("demo-cursor", JSON.stringify([e.clientX, e.clientY]));
    }, true);
    addEventListener("mousedown", () => cur.classList.add("down"), true);
    addEventListener("mouseup", () => cur.classList.remove("down"), true);
  };
  const setText = (k, t) => { sessionStorage.setItem("demo-" + k, t); const el = document.getElementById("demo-" + k); if (el) el.textContent = t; };
  window.__cap = (t) => setText("cap", t);
  window.__step = (t) => setText("step", t);
  window.__who = (t) => setText("who", t);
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
async function step(page, n, label) { await page.evaluate((t) => window.__step(t), `Step ${n} of 6 · ${label}`); }
async function clearCap(page) { await page.evaluate(() => window.__cap("")); }
async function inView(loc) {
  return loc.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 60 && r.bottom <= innerHeight - 110; });
}
async function glide(page, loc, { block = "center", park = "beside", scroll = true } = {}) {
  if (scroll && !(await inView(loc))) {
    await loc.evaluate((el, b) => el.scrollIntoView({ behavior: "smooth", block: b }), block);
    await sleep(500);
  }
  const b = await loc.boundingBox();
  if (b) {
    const [x, y] = park === "inside" ? [b.x + b.width - 28, b.y + b.height - 14]
      : park === "on" ? [b.x + Math.min(b.width / 2, 60), b.y + b.height / 2]
      : [Math.max(b.x - 26, 20), b.y + b.height / 2];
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
const PEOPLE = { "ana.sales": "Sales · Ana", "budi.analyst": "Analyst · Budi", "citra.manager": "Manager · Citra" };
async function asPersona(page, id) {
  const y = await page.evaluate(() => scrollY);
  const sel = page.getByLabel("Demo persona (signed session)");
  await glide(page, sel, { park: "on", scroll: false }); // the select is in the fixed sidebar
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

const browser = await chromium.launch();
// bypassCSP: the final proposal page has a strict CSP that would block the caption styles.
const context = await browser.newContext({
  viewport: { width: W, height: H }, bypassCSP: true, recordVideo: { dir: OUT, size: { width: W, height: H } },
});
await context.addInitScript(OVERLAY);
const page = await context.newPage();
page.setDefaultTimeout(30000);
run.t0 = Date.now();
let tick = 0;
const timeline = setInterval(() => {
  page.screenshot({ path: path.join(OUT, "timeline", `t${String(tick++).padStart(3, "0")}.png`) }).catch(() => {});
}, 3000);

try {
  // ---------------------------------------------------------------- intro (product page)
  await page.goto(BASE + "/");
  await page.waitForURL("**/welcome");
  await sleep(300);
  await card(page, "Decision Hub", "How a client brief becomes an approved, priced quote. Live app, synthetic data.", 3800);
  await snap(page, "i0-title");
  await page.evaluate(() => window.__card(null));
  let until = await capStart(page, "B2B agency: briefs arrive as free text, quotes are priced by hand, approvals get lost in chat.");
  await glide(page, page.getByText("Brief, as received", { exact: false }).first());
  await capHold(until);
  until = await capStart(page, "Decision Hub: Claude reads the brief, code sets the price, and a person approves.");
  await glide(page, page.getByText("Net price").first());
  await capHold(until);
  await snap(page, "i1-intro");
  until = await capStart(page, "Three roles, six steps: Sales, Analyst and Manager take one request to a final proposal.");
  await glide(page, page.getByRole("link", { name: "Open the live demo" }).first(), { park: "on" });
  await capHold(until);
  await page.getByRole("link", { name: "Open the live demo" }).first().click();
  await settled(page);
  await page.getByRole("heading", { name: "Requests" }).waitFor();

  // ---------------------------------------------------------------- 1 sales submits the brief
  await asPersona(page, "ana.sales");
  await step(page, 1, "Sales submits");
  until = await capStart(page, "Sales pastes the client's brief exactly as it arrived (here, a sample).");
  await click(page, page.getByRole("button", { name: "New request" }).first());
  await click(page, page.getByRole("button", { name: "Complete brief (EN)" }));
  const title = page.getByPlaceholder("Client — campaign");
  await glide(page, title, { park: "on" });
  await title.fill("");
  await title.pressSequentially("Northwind Cloud — Q1 lead gen", { delay: 30 });
  const tb = await title.boundingBox();
  if (tb) await page.mouse.move(tb.x + tb.width - 30, tb.y + tb.height + 34, { steps: 8 });
  await capHold(until);
  await snap(page, "s1-brief");
  await click(page, page.getByRole("button", { name: "Create request" }));
  await page.getByRole("heading", { level: 1, name: "Northwind Cloud — Q1 lead gen" }).waitFor();
  await settled(page);
  until = await capStart(page, "The brief is stored read-only; every later change is a new revision, so nothing is overwritten.");
  await glide(page, page.locator(".chip", { hasText: "Read-only" }).first());
  await capHold(until);

  // ---------------------------------------------------------------- 2 analyst runs extraction
  await clearCap(page);
  await asPersona(page, "budi.analyst");
  await step(page, 2, "Analyst extracts");
  const runBtn = page.getByRole("button", { name: "Run extraction", exact: true });
  until = await capStart(page, "The analyst runs extraction: Claude reads the brief into seven requirement fields.");
  await glide(page, runBtn, { park: "on" });
  await capHold(until);
  const rb = await runBtn.boundingBox();
  const t0 = Date.now();
  await runBtn.click();
  if (rb) await page.mouse.move(rb.x - 26, rb.y + rb.height / 2, { steps: 8 });
  const done = page.getByRole("button", { name: "Re-run extraction" });
  let snappedWait = false;
  while (!(await done.isVisible())) {
    const s = ((Date.now() - t0) / 1000).toFixed(1);
    await page.evaluate((t) => window.__cap(t), `Live Claude API call on this brief… ${s} s`);
    if (Number(s) >= 3 && !snappedWait) { await snap(page, "s2-waiting"); snappedWait = true; }
    await sleep(200);
    if (Date.now() - t0 > 120000) throw new Error("extraction did not finish in 120 s");
  }
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  const badge = page.locator('section[aria-labelledby="fields-h"] .provider-badge');
  const badgeText = ((await badge.textContent()) ?? "").trim();
  if (!/^By (?!mock)/.test(badgeText)) throw new Error(`ABORT: extraction was not answered by Claude: "${badgeText}"`);
  run.claude = { seconds, badge: badgeText };
  until = await capStart(page, `Done in ${seconds} s. The badge records which model and prompt version produced these fields.`);
  await glide(page, badge);
  await capHold(until);
  await snap(page, "s2-extracted");

  // ---------------------------------------------------------------- 3 analyst checks the fields
  await step(page, 3, "Analyst checks");
  const found = await rowsWithChip(page, "Found in brief");
  const shown = ["Regions", "Deliverables", "Audience"].find((l) => found.includes(l));
  if (shown) {
    until = await capStart(page, "Found values quote the brief: hovering a field highlights its source in the original.");
    await glide(page, row(page, shown), { park: "inside" });
    await capHold(until);
    await snap(page, "s3-found");
  }
  const inferred = await rowsWithChip(page, "Inferred — check");
  run.inferred = inferred;
  if (inferred.length) {
    until = await capStart(page, "Inferred values rest on an assumption; until the analyst checks them, the quote is flagged.");
    await glide(page, row(page, inferred[0]), { park: "inside" });
    await capHold(until, 1000);
    for (const l of inferred) {
      await click(page, row(page, l).getByRole("button", { name: "Correct" }));
      await click(page, page.getByRole("button", { name: "Save as new revision" }));
      await row(page, l).locator(".chip", { hasText: "Edited by analyst" }).waitFor();
    }
    const revs = inferred.map((_, i) => `r${i + 2}`).join(" and ");
    until = await capStart(page, inferred.length > 1
      ? `The analyst keeps both values and saves them as revisions ${revs}; the original stays.`
      : `The analyst keeps the value and saves it as revision ${revs}; the original stays.`);
    await glide(page, page.locator(".rev-tabs").first());
    await capHold(until);
    await snap(page, "s3-confirmed");
  }

  // ---------------------------------------------------------------- 4 code prices it
  await step(page, 4, "Code prices");
  const pricing = section(page, "Deterministic pricing");
  await page.mouse.move(244, 360, { steps: 8 });
  await pricing.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "start" }));
  await sleep(450);
  until = await capStart(page, "Code prices it from the rate card. The analyst offers 12%; above 10% needs a manager.");
  const discount = page.getByLabel("Discount %");
  await glide(page, discount, { park: "on" });
  await discount.fill("");
  await discount.pressSequentially("12", { delay: 120 });
  await click(page, page.getByRole("button", { name: "Calculate quote" }));
  await page.locator("ul.flags").first().waitFor();
  await capHold(until);
  run.flags = await page.locator("ul.flags li").allInnerTexts();
  until = await capStart(page, run.flags.length > 1
    ? "Policy flags: discount and margin need a manager's decision, with a reason."
    : "Policy flag: this quote needs a manager's decision, with a reason.");
  await glide(page, page.locator("ul.flags").first(), { block: "nearest" });
  await capHold(until);
  await snap(page, "s4-priced");

  // ---------------------------------------------------------------- 5 manager approves
  await clearCap(page);
  await asPersona(page, "citra.manager");
  await step(page, 5, "Manager approves");
  until = await capStart(page, "The manager approves with a reason. The approval binds this exact quote; any change voids it.");
  const reason = page.locator("aside textarea");
  await glide(page, reason);
  await reason.pressSequentially("Strategic account: 12% approved for Q1, margin accepted.", { delay: 22 });
  await snap(page, "s5-reason");
  await click(page, page.getByRole("button", { name: "Approve" }));
  const approved = page.getByText(/Approved by citra\.manager/);
  await approved.waitFor();
  await glide(page, approved);
  await capHold(until, 1200);
  await snap(page, "s5-approved");

  // ---------------------------------------------------------------- 6 analyst finalizes
  await clearCap(page);
  await asPersona(page, "budi.analyst");
  await step(page, 6, "Analyst finalizes");
  until = await capStart(page, "Finalized exactly once and fingerprinted with sha256. Email and CRM updates are mocks.");
  await click(page, page.getByRole("button", { name: "Finalize proposal" }));
  const issued = page.getByText(/Final proposal issued by budi\.analyst/);
  await issued.waitFor();
  await glide(page, issued);
  await capHold(until, 1500);
  await snap(page, "s6-final");
  const href = await page.getByRole("link", { name: /Open final proposal/ }).getAttribute("href");
  until = await capStart(page, "The final proposal: requirements, the code-computed price, the flags and the manager's decision.");
  // The link opens a new tab (target=_blank); point at it, then open the same document in this tab.
  await glide(page, page.getByRole("link", { name: /Open final proposal/ }).first(), { park: "on" });
  await sleep(400);
  await page.goto(new URL(href, BASE).toString());
  await page.getByText(/FINAL · issued/).waitFor();
  await sleep(1800);
  await page.mouse.move(640, 300, { steps: 10 });
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 110); await sleep(420); }
  await capHold(until, 1500);
  await snap(page, "s6-proposal");

  // ---------------------------------------------------------------- closing
  await page.evaluate(() => { window.__cap(""); window.__step(""); window.__who(""); });
  await card(page, "Claude suggests. Code prices. A person decides.",
    "Claude Opus 5.5 on 60 synthetic briefs I wrote and labelled: 99.8% of fields exact (rule baseline 96.7%) and 1 invented value, so every quote still needs a manager's approval.",
    8500);
  await snap(page, "c1-close");
  await card(page, "Synthetic data, no real clients. The app runs locally; extraction calls the Claude API.",
    "Product page: dzahyk.github.io/decision-hub · Code, tests and evaluation: github.com/dzahyk/decision-hub", 6000);
  await snap(page, "c2-limits");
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
