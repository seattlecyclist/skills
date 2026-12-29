#!/usr/bin/env node
// capture.cjs: drives a web app through a storyboard, films it live, and stops for annotated callouts.
//
//   node capture.cjs storyboard.json --out /tmp/demos/pr-123 [--headed]
//
// Writes <out>/footage/*.jpg (live frames), <out>/cards/*.png (title cards, callouts, captions) and
// <out>/take.json (the timeline). compose.py turns them into the MP4 and the contact sheet.
// See SKILL.md for the storyboard format.
const fs = require("fs");
const path = require("path");
const { createRequire } = require("module");

const TYPE_MS = 45, TYPE_MAX_MS = 2000, GLIDE_MS = 550, SETTLE_MS = 700, FAST_WAIT_MS = 1500;
const now = () => Date.now();

function loadPlaywright() {
  const roots = [process.cwd(), ...(process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean),
    "/opt/node22/lib/node_modules", "/usr/local/lib/node_modules", "/opt/homebrew/lib/node_modules", "/usr/lib/node_modules"];
  for (const root of roots) {
    try { return createRequire(path.join(root, "noop.js"))("playwright"); } catch (_) {}
    try { return require(path.join(root, "playwright")); } catch (_) {}
  }
  throw new Error("Playwright not found. Install it (npm i playwright) or set NODE_PATH to a folder that has it.");
}

function args() {
  const a = process.argv.slice(2);
  const out = { storyboard: null, out: null, headed: false };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--out") out.out = a[++i];
    else if (a[i] === "--headed") out.headed = true;
    else if (!out.storyboard) out.storyboard = a[i];
  }
  if (!out.storyboard || !out.out) { console.error("usage: node capture.cjs storyboard.json --out dir [--headed]"); process.exit(2); }
  return out;
}

// Runs in every page and frame before the app's own code. Redaction happens in the page itself, so
// neither the footage nor a callout ever contains the hidden pixels.
function pageSetup(redact) {
  if (redact.length) {
    const all = redact.join(",");
    const css = `:is(${all}){background:#111318!important;color:transparent!important;-webkit-text-fill-color:transparent!important;` +
      `text-shadow:none!important;caret-color:transparent!important;object-position:-9999px 0!important;border-color:#111318!important}` +
      `:is(${all})::before,:is(${all})::after,:is(${all})::placeholder{visibility:hidden!important;color:transparent!important}` +
      `:is(${all}) *{visibility:hidden!important}`;
    const cover = root => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    };
    cover(document);
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (o) { const r = attach.call(this, o); cover(r); return r; };
  }
  addEventListener("pointerdown", e => { if (e.isTrusted) window.__dcPress?.(performance.timeOrigin + e.timeStamp); }, true);
}

(async () => {
  const opt = args();
  const sbPath = path.resolve(opt.storyboard), dir = path.dirname(sbPath);
  const sb = JSON.parse(fs.readFileSync(sbPath, "utf8"));
  const W = sb.viewport?.width || 1440, H = sb.viewport?.height || 900;
  const readJson = p => JSON.parse(fs.readFileSync(p, "utf8"));
  const theme = Object.assign({}, readJson(path.join(__dirname, "../assets/theme.json")),
    sb.theme_file ? readJson(path.resolve(dir, sb.theme_file)) : {}, sb.theme || {});
  const redact = sb.redact || [], steps = sb.steps || [];
  checkStoryboard(steps);

  const out = path.resolve(opt.out), footage = path.join(out, "footage"), cards = path.join(out, "cards");
  for (const d of [footage, cards]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
  fs.rmSync(path.join(out, "take.json"), { force: true });

  const { chromium } = loadPlaywright();
  const exe = process.env.CHROMIUM_PATH || (fs.existsSync("/opt/pw-browsers/chromium") && !process.env.PLAYWRIGHT_BROWSERS_PATH ? "/opt/pw-browsers/chromium" : undefined);
  // Without the flag the screencast ignores deviceScaleFactor, and zoomed footage comes out soft.
  const scale = sb.scale || 2;
  const browser = await chromium.launch({ headless: !opt.headed, executablePath: exe, args: [`--force-device-scale-factor=${scale}`] });
  const context = await browser.newContext({
    viewport: { width: W, height: H }, deviceScaleFactor: scale, ignoreHTTPSErrors: true,
    locale: sb.locale || "en-US", timezoneId: sb.timezone || "UTC", colorScheme: sb.color_scheme || "light",
    ...(sb.storage_state ? { storageState: path.resolve(dir, sb.storage_state) } : {})
  });
  const annotate = fs.readFileSync(path.join(__dirname, "annotate.js"), "utf8");
  const page = await context.newPage();
  let press = null;                       // the live segment's events, while one is being filmed
  await page.exposeBinding("__dcPress", (_, t) => { press?.push({ t, x: cursor.x, y: cursor.y }); });
  await page.addInitScript(pageSetup, redact);

  // ── the camera ─────────────────────────────────────────────────────────
  // The screencast runs throughout, but a frame is kept only while a live segment is being filmed, so
  // off-camera steps (sign-in, seeding) and half-drawn overlays never reach the disk.
  const frames = [], cursor = { x: W / 2, y: H * 0.6 };
  let filming = null;
  const save = (t, data) => { const file = `${String(frames.length).padStart(6, "0")}.jpg`; fs.writeFileSync(path.join(footage, file), data); frames.push({ t, file }); };
  const cdp = await context.newCDPSession(page);
  cdp.on("Page.screencastFrame", f => {
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    const t = f.metadata.timestamp * 1000;
    if (filming && t > filming.t0) save(t, Buffer.from(f.data, "base64"));
  });
  const still = () => page.screenshot({ type: "jpeg", quality: 92, caret: "initial" });
  const startFilm = async () => { const img = await still(), t0 = now(); save(t0, img); filming = { t0, path: [{ t: t0, ...cursor }], presses: [], waits: [], targets: [] }; press = filming.presses; };
  const stopFilm = async () => { const f = filming, img = await still(); f.t1 = now(); filming = press = null; save(f.t1, img); return f; };

  // ── helpers ────────────────────────────────────────────────────────────
  const base = () => sb.base_url || page.url();
  const url = u => new URL(u, base()).toString();
  function locate(s) {
    if (s.selector) return page.locator(s.selector).first();
    if (s.role) return page.getByRole(s.role, s.name ? { name: s.name, exact: !!s.exact } : {}).first();
    if (s.label) return page.getByLabel(s.label, { exact: !!s.exact }).first();
    if (s.placeholder) return page.getByPlaceholder(s.placeholder).first();
    if (s.text) return page.getByText(s.text, { exact: !!s.exact }).first();
    throw new Error(`needs selector, text, role, label or placeholder: ${JSON.stringify(s)}`);
  }
  async function gotoSafe(u) {
    for (let i = 0; ; i++) {
      try {
        await page.goto(u, { waitUntil: "load" });
        return await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});   // polling apps never go idle
      } catch (e) { if (i >= 3 || !/ERR_ABORTED|interrupted by another navigation/.test(e.message)) throw e; await page.waitForTimeout(300); }
    }
  }
  async function live(text) {
    if (!text || !text.includes("{{")) return text;
    let res = text;
    for (const [whole, sel] of text.matchAll(/\{\{\s*(.+?)\s*\}\}/g)) {
      const el = page.locator(sel).first();
      let value;
      try { value = await el.innerText({ timeout: 5000 }); }
      catch (e) { throw new Error(`live value {{ ${sel} }} not found on ${page.url()}`); }
      if (redact.length && await el.evaluate((n, r) => !!n.closest(r) || !!n.querySelector(r), redact.join(",")))
        throw new Error(`live value {{ ${sel} }} would print a redacted element in a caption`);
      res = res.replace(whole, () => value.trim().replace(/\s+/g, " "));
    }
    return res;
  }
  // Scrolls smoothly, only when needed, and waits for the element to stop moving.
  async function reveal(loc) {
    await loc.waitFor({ state: "visible", timeout: 30000 });
    await loc.evaluate(async (el, H) => {
      const r = el.getBoundingClientRect();
      if (r.top < 24 || r.bottom > H - 24) el.scrollIntoView({ block: r.height > H - 48 ? "start" : "center", behavior: "smooth" });
      let last = NaN, same = 0;
      for (let i = 0; i < 120 && same < 6; i++) {
        await new Promise(requestAnimationFrame);
        const t = el.getBoundingClientRect().top;
        same = Math.abs(t - last) < 0.5 ? same + 1 : 0; last = t;
      }
    }, H);
    return loc.boundingBox();
  }
  async function glide(x, y) {
    const from = { ...cursor }, t0 = now(), ms = filming ? GLIDE_MS : 0;
    for (;;) {
      const k = ms ? Math.min(1, (now() - t0) / ms) : 1, e = k < .5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
      cursor.x = from.x + (x - from.x) * e; cursor.y = from.y + (y - from.y) * e;
      await page.mouse.move(cursor.x, cursor.y);
      filming?.path.push({ t: now(), ...cursor });
      if (k >= 1) return;
      await page.waitForTimeout(12);
    }
  }
  async function approach(s) {
    const loc = locate(s), box = await reveal(loc);
    if (box) { filming?.targets.push(box); await glide(box.x + box.width / 2, box.y + box.height / 2); }
    return loc;
  }
  async function type(loc, value, instant) {
    const typed = !instant && filming && await loc.evaluate(el => el.isContentEditable || el.tagName === "TEXTAREA" ||
      (el.tagName === "INPUT" && /^(text|search|email|url|tel|password|number)$/.test(el.type)));
    if (!typed) return loc.fill(value);
    await loc.click();
    await loc.fill("");
    await loc.pressSequentially(value, { delay: Math.min(TYPE_MS, TYPE_MAX_MS / Math.max(1, value.length)) });
  }
  function secret(s) {
    if (!s.value_env) return String(s.value);
    if (!process.env[s.value_env]) throw new Error(`environment variable ${s.value_env} is not set`);
    return process.env[s.value_env];
  }

  async function act(s) {
    const t0 = now();
    switch (s.action) {
      case "goto": await gotoSafe(url(s.url)); break;
      case "click": await (await approach(s)).click(); break;
      case "dblclick": await (await approach(s)).dblclick(); break;
      case "hover": await (await approach(s)).hover(); break;
      case "check": await (await approach(s)).check(); break;
      case "uncheck": await (await approach(s)).uncheck(); break;
      case "fill": await type(await approach(s), secret(s), s.instant); break;
      case "select": await (await approach(s)).selectOption(s.value); break;
      case "drag": {
        await approach(s);
        await page.mouse.down();
        const to = await locate(s.to).boundingBox();
        if (!to) throw new Error("drag target is not visible");
        await glide(to.x + to.width / 2, to.y + to.height / 2);
        await page.mouse.up(); break;
      }
      case "scroll_to": await reveal(locate(s)); break;
      case "upload": await locate(s).setInputFiles([].concat(s.files).map(f => path.resolve(dir, f))); break;
      case "press": await page.keyboard.press(s.key); break;
      case "wait_for": await (s.text ? page.getByText(s.text, { exact: !!s.exact }) : page.locator(s.selector)).first().waitFor({ state: s.state || "visible", timeout: s.timeout || 30000 }); break;
      case "wait_url": await page.waitForURL(s.url.includes("*") ? s.url : url(s.url)); break;
      case "wait_ms": await page.waitForTimeout(s.ms); break;
      case "eval": await page.evaluate(s.js); break;
      default: throw new Error(`unknown action ${s.action}`);
    }
    if (filming && /^(goto|wait_)/.test(s.action) && !s.keep_time && now() - t0 > FAST_WAIT_MS) filming.waits.push({ t0, t1: now() });
  }

  // The claim check: the take fails here if the app doesn't do what the caption says.
  async function expect(e) {
    const loc = locate(e), t = e.timeout || 5000;
    if (e.absent) return loc.waitFor({ state: "hidden", timeout: t }).catch(() => { throw new Error(`expected ${JSON.stringify(e)} to be absent`); });
    await loc.waitFor({ state: "visible", timeout: t }).catch(() => { throw new Error(`expected ${JSON.stringify(e)} to be visible`); });
    if (e.equals == null && e.contains == null) return;
    let got;
    for (const end = now() + t; ;) {
      got = (await loc.evaluate(n => "value" in n && n.tagName !== "BUTTON" && n.tagName !== "LI" ? n.value : n.innerText)).trim().replace(/\s+/g, " ");
      if (e.equals != null ? got === e.equals : got.includes(e.contains)) return;
      if (now() > end) throw new Error(`expected ${e.equals != null ? "exactly" : "text containing"} "${e.equals ?? e.contains}", page shows "${got}"`);
      await page.waitForTimeout(100);
    }
  }
  const masked = new Set();
  async function checkRedaction() {
    for (const sel of redact) for (const frame of page.frames()) {
      const states = await frame.locator(sel).evaluateAll(ns => ns.map(n => getComputedStyle(n).webkitTextFillColor)).catch(() => []);
      if (states.length) masked.add(sel);
      if (states.some(c => c !== "rgba(0, 0, 0, 0)")) throw new Error(`redaction of ${sel} is not applied on ${page.url()}`);
    }
  }

  // ── the take ───────────────────────────────────────────────────────────
  const total = steps.filter(s => s.shot && !s.shot.type).length;
  const pr = sb.pr ? `PR #${sb.pr.number}${sb.pr.sha ? ` · ${sb.pr.sha.slice(0, 7)}` : ""}` : "";
  const take = { title: sb.title, pr: sb.pr || null, viewport: { width: W, height: H }, theme, clips: [] };
  let n = 0, chapter = "";
  if (sb.base_url) await gotoSafe(sb.base_url);
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 1 });

  for (const [i, step] of steps.entries()) {
    try {
      const shot = step.shot;
      if (shot?.chapter) chapter = shot.chapter;
      let film = null;
      if (step.do) {
        if (!step.off_camera) await startFilm();
        const say = filming ? await live(step.say) : "";
        for (const a of step.do) await act(a);
        if (filming) {
          await page.waitForTimeout(SETTLE_MS);
          await checkRedaction();
          if (shot && !shot.type) filming.targetEnd = await reveal(page.locator(shot.target || shot.selector).first());
          film = await stopFilm();
          take.clips.push({ kind: "live", step: i, id: step.id, say: say || "", zoom: step.zoom || 1, ...film });
        }
      }
      for (const e of [].concat(step.expect || [])) await expect(e);
      await checkRedaction();
      if (!shot) { console.log(`step ${i + 1}  ${step.off_camera ? "off camera" : "live"}  ${step.say || ""}`); continue; }

      const text = { title: await live(shot.title), body: await live(shot.body) || "" };
      if (shot.type === "title") {
        take.clips.push({ kind: "title", step: i, kicker: shot.kicker ?? ([pr, sb.kicker].filter(Boolean).join(" · ")), ...text });
      } else if (shot.type === "compare") {
        take.clips.push({ kind: "compare", step: i, before: shot.before, after: shot.after, labels: shot.labels || ["Before", "After"], full: !!shot.full, ...text });
      } else {
        n += 1;
        const box = await reveal(page.locator(shot.target || shot.selector).first());
        const clean = `clean-${i}.jpg`;
        fs.writeFileSync(path.join(cards, clean), await still());
        await page.evaluate(t => { window.__wtTheme = t; }, theme);
        await page.evaluate(annotate);
        const count = [chapter, `${n} / ${total}`].filter(Boolean).join("  ·  ");
        const res = await page.evaluate(async o => { const r = __wt.frame(o); await __wt.ready(); return r; },
          { selector: shot.selector, target: shot.target, ...text, count, side: shot.side });
        if (res.covered) console.warn(`  ! step ${i + 1}: the card covers part of the highlight; ring a smaller target`);
        const card = `callout-${i}.png`;
        await page.screenshot({ path: path.join(cards, card), caret: "hide" });
        await page.evaluate(() => __wt.clear());
        take.clips.push({ kind: "callout", step: i, id: step.id, card, clean, box, ...text });
      }
      console.log(`step ${i + 1}  ${shot.type || "callout"}  ${text.title}`);
    } catch (e) {
      filming = press = null;
      await page.screenshot({ path: path.join(out, "failed-step.png") }).catch(() => {});
      console.error(`step ${i + 1} failed: ${e.message}\n(see ${path.join(out, "failed-step.png")})`);
      await browser.close();
      process.exit(1);
    }
  }
  await cdp.send("Page.stopScreencast").catch(() => {});
  const never = redact.filter(s => !masked.has(s));
  if (never.length) {
    console.error(`redact selector matched nothing on any filmed screen, so check it for typos: ${never.join(", ")}`);
    await browser.close();
    process.exit(1);
  }

  await drawCards(browser, take, cards, annotate, { W, H, theme });
  await browser.close();
  // Timestamps can arrive out of order around a screenshot.
  take.frames = frames.sort((a, b) => a.t - b.t);
  fs.writeFileSync(path.join(out, "take.json"), JSON.stringify(take, null, 1));
  console.log(`${take.clips.length} clips, ${frames.length} live frames -> ${out}`);
})().catch(e => { console.error(e.message); process.exit(1); });

function checkStoryboard(steps) {
  const ids = new Set();
  steps.forEach((s, i) => {
    const bad = m => { console.error(`step ${i + 1}: ${m}`); process.exit(2); };
    if (!s.do && !s.shot && !s.expect) bad("needs do, shot or expect");
    if (s.off_camera && s.say) bad("say has nothing to caption on an off_camera step");
    if (s.shot && !s.shot.title) bad("shot needs a title");
    if (s.shot && !s.shot.type && !s.shot.selector) bad("shot needs a selector");
    if (s.shot?.type === "compare") for (const k of ["before", "after"]) if (!ids.has(s.shot[k])) bad(`compare.${k} must be the id of an earlier step with a callout`);
    if (s.id && s.shot && !s.shot.type) ids.add(s.id);
  });
}

// Everything that isn't drawn over the app itself: title cards, live captions, fast-forward badges and
// the before/after board. Drawn on a blank page so it uses the same type as the callouts.
async function drawCards(browser, take, cards, annotate, { W, H, theme }) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.setContent("<!doctype html><body style='margin:0'>");
  await p.evaluate(t => { window.__wtTheme = t; }, theme);
  await p.evaluate(annotate);
  await p.evaluate(() => __wt.ready());
  const pill = async (file, text, css) => {
    await p.evaluate(({ text, css, W }) => {
      document.body.innerHTML = "";
      const d = document.createElement("div");
      d.id = "pill"; d.textContent = text;
      d.style.cssText = `display:inline-block;box-sizing:border-box;max-width:${Math.round(W * .72)}px;${css}`;
      document.body.appendChild(d);
    }, { text, css, W });
    await p.locator("#pill").screenshot({ path: path.join(cards, file), omitBackground: true });
    return file;
  };
  for (const c of take.clips) {
    if (c.kind === "title") {
      await p.evaluate(o => __wt.titleCard(o), { kicker: c.kicker, title: c.title, body: c.body, height: H });
      c.card = `title-${c.step}.png`;
      await p.screenshot({ path: path.join(cards, c.card) });
      await p.evaluate(() => __wt.clear());
    } else if (c.kind === "live") {
      if (c.say) c.say_card = await pill(`say-${c.step}.png`, c.say, `font:600 22px/1.35 ${theme.body_font};color:${theme.card_text};background:${theme.card_bg};padding:13px 24px;border-radius:16px;text-align:center`);
      for (const [k, w] of c.waits.entries()) {
        w.badge = await pill(`wait-${c.step}-${k}.png`, `» fast-forward · ${((w.t1 - w.t0) / 1000).toFixed(1)}s wait`, `font:500 15px/1 ${theme.mono_font};color:${theme.card_text};background:${theme.accent};padding:11px 16px;border-radius:999px`);
      }
    } else if (c.kind === "compare") {
      const m = 40, gap = 24, pw = Math.floor((W - 2 * m - gap) / 2);
      const res = await p.evaluate(({ c, T, m, gap, pw, H }) => {
        document.body.innerHTML = "";
        const root = document.createElement("div");
        root.style.cssText = `position:relative;height:${H}px;box-sizing:border-box;padding:${m}px;background:${T.title_bg};color:${T.card_text}`;
        const add = (parent, css, text) => { const d = document.createElement("div"); d.style.cssText = css; d.textContent = text; parent.appendChild(d); return d; };
        add(root, `font:700 38px/1.1 ${T.display_font};letter-spacing:-.02em`, c.title);
        if (c.body) add(root, `font:400 20px/1.4 ${T.body_font};color:${T.card_body};margin-top:10px;max-width:60em`, c.body);
        const row = add(root, `display:flex;gap:${gap}px;margin-top:26px`, "");
        c.labels.forEach((l, i) => { const d = add(row, `width:${pw}px;font:500 15px/1 ${T.mono_font};letter-spacing:.12em;text-transform:uppercase`, ""); add(d, `display:inline-block;padding:9px 14px;border-radius:999px;background:${i ? "#1F9D61" : "#D64550"}`, l); });
        document.body.appendChild(root);
        return row.getBoundingClientRect().bottom + 14;
      }, { c, T: theme, m, gap, pw, H });
      const top = Math.round(res), ph = H - top - m;
      c.panes = [[m, top, pw, ph], [m + pw + gap, top, pw, ph]];
      c.card = `compare-${c.step}.png`;
      await p.screenshot({ path: path.join(cards, c.card) });
    }
  }
  await ctx.close();
}
