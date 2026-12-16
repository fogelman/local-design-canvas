// Browser tests of the viewer against a copy of examples/demo. Needs Playwright, which the project doesn't depend on:
// CI installs it (`npm install --no-save playwright && npx playwright install chromium`); locally, point
// CANVAS_PLAYWRIGHT at any playwright or playwright-core install, or the tests skip.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT, canvas, startServer, sleep } from "../helpers.mjs";

let pw = null;
try { pw = await import(process.env.CANVAS_PLAYWRIGHT || "playwright"); } catch {}
const skip = pw ? false : "Playwright isn't installed (see the comment at the top of this file)";

let dir, server, browser, page, errors;
before(async () => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "canvas-e2e-"));
  fs.cpSync(path.join(ROOT, "examples", "demo"), dir, { recursive: true });
  server = await startServer(dir);
  const chromium = pw.chromium || pw.default?.chromium;
  browser = await chromium.launch({ executablePath: process.env.CANVAS_CHROME || undefined, args: ["--no-sandbox"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(server.url);
  await page.waitForFunction(() => document.querySelectorAll(".frame").length === 4);
  await page.evaluate(() => fitRect(frames.get("inbox.html"), 1));
  await page.waitForFunction(() => frames.get("inbox.html")?.el.classList.contains("loaded"));
});
after(async () => { await browser?.close(); server?.stop(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

const inbox = () => page.frameLocator(".frame[data-file='inbox.html'] iframe");
const composerFocused = () => page.waitForFunction(() => document.activeElement?.matches("#pop textarea")); // focus lands a frame later

test("the viewer boots with the example's screens and pins, without errors", { skip }, async () => {
  assert.deepEqual(await page.evaluate(() => [...frames.keys()].sort()), ["inbox-mobile.html", "inbox.html", "new-ticket.html", "ticket.html"]);
  assert.ok(await page.locator(".pin").count() >= 2);
  assert.equal(await page.textContent("#pageName"), "Helpdesk");
  assert.deepEqual(errors, []);
});

test("a comment sent from the browser reaches `canvas comments`", { skip }, async () => {
  await page.keyboard.press("c");
  const box = await inbox().locator("text=Filters").boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await composerFocused();
  await page.keyboard.type("Make Filters a dropdown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => threads.some((t) => t.msgs[0].body === "Make Filters a dropdown"));
  const out = canvas(["comments", "--dir", dir]).out;
  assert.match(out, /inbox\.html › ⟨atoms\/button#\d+⟩ "Filters"/, "Filters is a component, so the thread names it");
  assert.match(out, /@Claude: Make Filters a dropdown/);
  await page.keyboard.press("Escape");
});

test("text being typed survives Claude replying", { skip }, async () => {
  await page.click(".pin[data-id='c4']");
  await composerFocused();
  await page.keyboard.type("also add a badge");
  canvas(["reply", "c4", "Done, it's a dropdown now.", "--dir", dir]);
  await page.waitForFunction(() => document.querySelectorAll("#pop .msg").length === 2);
  assert.equal(await page.inputValue("#pop textarea"), "also add a badge");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
});

test("sending a reply: once per send, kept when the server refuses, never undone by a late answer", { skip }, async () => {
  const msgs = () => page.evaluate(() => threads.find((t) => t.id === "c4").msgs.map((m) => m.body));
  await page.click(".pin[data-id='c4']");
  await composerFocused();

  // a slow server: Enter pressed twice while the first send is on its way posts once
  let posts = 0;
  await page.route("**/_api/threads/c4/reply*", async (route) => { posts++; await sleep(400); await route.continue(); });
  await page.keyboard.type("one reply");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => threads.find((t) => t.id === "c4").msgs.at(-1).body === "one reply");
  assert.equal(posts, 1);
  assert.equal((await msgs()).filter((b) => b === "one reply").length, 1);
  assert.equal(await page.inputValue("#pop textarea"), "", "sent, so the box is empty");
  await page.unroute("**/_api/threads/c4/reply*");

  // the server refuses: the text stays in the box and the person is told
  await page.route("**/_api/threads/c4/reply*", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "disk full" }) }));
  await page.keyboard.type("not saved");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /disk full/.test(document.body.textContent));
  assert.equal(await page.inputValue("#pop textarea"), "not saved");
  assert.ok(!(await msgs()).includes("not saved"));
  await page.unroute("**/_api/threads/c4/reply*");

  // two loads of the comments overlap and the older answer arrives last: it must not replace the newer one
  let delivered;
  const late = new Promise((r) => (delivered = r));
  await page.route("**/_api/state*", async (route) => { // only the next request: the rest go through untouched
    const old = await route.fetch(); // the comments as they are now…
    await sleep(700); // …delivered after a newer load
    await route.fulfill({ response: old });
    delivered();
  }, { times: 1 });
  await page.evaluate(() => { window.__late = loadThreads(); });
  await sleep(150);
  canvas(["reply", "c4", "Claude answered meanwhile", "--dir", dir]);
  await page.evaluate(() => loadThreads());
  await late; // the old answer has arrived (whichever request it was)
  const after = await page.evaluate(async () => { await window.__late; await new Promise((r) => setTimeout(r, 50)); return threads.find((t) => t.id === "c4").msgs.map((m) => m.body); });
  assert.ok(after.includes("Claude answered meanwhile"), "the late, older answer didn't erase Claude's reply");
  assert.equal(await page.inputValue("#pop textarea"), "not saved", "and the text being typed is still there");
  await page.unroute("**/_api/state*");
  await page.fill("#pop textarea", "");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("reloads wait while the person is busy, and R applies them", { skip }, async () => {
  const mark = () => page.evaluate(() => { frames.get("inbox.html").iframe.contentWindow.__mark = 1; });
  const kept = () => page.evaluate(() => frames.get("inbox.html").iframe?.contentWindow?.__mark === 1);
  await page.keyboard.press("i"); // interact mode = busy
  await mark();
  fs.appendFileSync(path.join(dir, "inbox.html"), "\n<!-- edit -->");
  await page.waitForSelector("#staleBtn:not([hidden])");
  assert.ok(await kept(), "the screen was not reloaded under the person");
  assert.ok(await page.locator(".frame[data-file='inbox.html'].stale").count());
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  await page.waitForSelector("#staleBtn", { state: "hidden" });
  await sleep(300);
  assert.ok(!(await kept()), "R reloaded it");
  assert.deepEqual(errors, []);
});

test("replying in a resolved thread reopens it and the panel follows it to Open", { skip }, async () => {
  await page.click("#panelBtn");
  await page.click(".ptabs [data-f='resolved']");
  await page.click("#plist .pitem[data-id='c1']");
  await composerFocused();
  await page.keyboard.type("Make the badge grey instead");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => threads.find((t) => t.id === "c1")?.status === "open");
  assert.equal(await page.getAttribute(".ptabs .on", "data-f"), "open");
  assert.match(canvas(["comments", "--dir", dir]).out, /^c1 inbox\.html[\s\S]*Make the badge grey instead/m, "sent to Claude, so it's queued");
  assert.deepEqual(errors, []);
});

// Renders `file` live in an iframe and as its snapshot in an <img>, both at the frame's size, and returns
// the share of pixels that differ visibly (antialiasing at glyph edges stays under the threshold).
async function snapshotDiff(file) {
  const f = await page.evaluate((file) => { const f = frames.get(file); return { w: f.w, h: f.h, url: src(file) }; }, file);
  await page.setViewportSize({ width: f.w, height: f.h * 2 });
  const failed = await page.evaluate(async ({ w, h, url }) => {
    const box = document.createElement("div");
    box.id = "cmp";
    Object.assign(box.style, { position: "fixed", inset: 0, zIndex: 99, background: "#fff" });
    document.body.appendChild(box);
    const ifr = document.createElement("iframe");
    Object.assign(ifr.style, { width: `${w}px`, height: `${h}px`, border: 0, display: "block" });
    ifr.src = url;
    box.appendChild(ifr);
    await new Promise((r) => (ifr.onload = r));
    await new Promise((r) => setTimeout(r, 300));
    try {
      const img = new Image();
      img.src = (await render(capture(ifr.contentDocument, { w, h }))).url;
      await img.decode();
      Object.assign(img.style, { width: `${w}px`, height: `${h}px`, display: "block" });
      box.appendChild(img);
    } catch (e) { return String(e.message || e); }
  }, f);
  try {
    assert.equal(failed, undefined, `${file} could not be pictured`);
    const [live, shot] = [await page.locator("#cmp iframe").screenshot(), await page.locator("#cmp img").screenshot()];
    return await page.evaluate(async ([a, b]) => {
      const px = async (b64) => {
        const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode();
        const c = new OffscreenCanvas(i.width, i.height).getContext("2d"); c.drawImage(i, 0, 0);
        return c.getImageData(0, 0, i.width, i.height).data;
      };
      const [p, q] = await Promise.all([px(a), px(b)]);
      let n = 0;
      for (let k = 0; k < p.length; k += 4) if (Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2])) > 80) n++;
      return n / (p.length / 4);
    }, [live.toString("base64"), shot.toString("base64")]);
  } finally {
    await page.evaluate(() => document.getElementById("cmp")?.remove());
    await page.setViewportSize({ width: 1440, height: 900 });
  }
}

test("a screen's snapshot looks like the live screen: :root variables, stylesheets, components", { skip }, async () => {
  for (const file of ["inbox.html", "ticket.html", "inbox-mobile.html"]) {
    const diff = await snapshotDiff(file);
    assert.ok(diff < 0.005, `${file}: ${(diff * 100).toFixed(2)}% of pixels differ`); // a broken snapshot differs on tens of percent
  }
  assert.deepEqual(errors, []);
});

test("a screen scrolled inside keeps the stripes instead of a snapshot that differs", { skip }, async () => {
  const shown = await page.evaluate(async () => {
    const f = frames.get("inbox.html"), doc = f.iframe.contentDocument;
    const el = doc.createElement("div");
    Object.assign(el.style, { height: "40px", overflow: "auto" });
    el.innerHTML = '<div style="height:400px">tall</div>';
    doc.body.appendChild(el);
    el.scrollTop = 100;
    await snap(f, doc, false, f.key);
    const has = f.el.querySelector(".ph").classList.contains("has-img");
    el.remove();
    await snap(f, doc, false, f.key);
    return [has, f.el.querySelector(".ph").classList.contains("has-img")];
  });
  assert.deepEqual(shown, [false, true]);
  assert.deepEqual(errors, []);
});

test("comment mode outlines and anchors on a screen's picture, as on the live page, without loading it", { skip }, async () => {
  const expected = await page.evaluate(async () => {
    closePop(); select(null); setTool("comment"); // a clean start: no open thread keeping the screen live
    const f = frames.get("inbox.html"), doc = docOf(f), h1 = doc.querySelector("h1");
    await snap(f, doc, true, f.key); // picture + zones, as the page loads
    const r = h1.getBoundingClientRect();
    const want = { sel: cssPath(h1, doc), text: labelOf(h1), cx: f.x + r.left + r.width / 2, cy: f.y + r.top + r.height / 2, w: r.width };
    unmount(f, false);
    pan = { k: 0.4, x: 700 - want.cx * 0.4, y: 450 - want.cy * 0.4 }; // zoomed out: a screen with its picture stays a picture
    apply();
    return want;
  });
  await page.waitForFunction(() => !moving);
  await page.mouse.move(700, 450);
  await page.waitForSelector("#hover.on", { timeout: 3000 });
  const state = await page.evaluate(() => ({ live: !!frames.get("inbox.html").iframe, w: parseFloat(hoverEl.style.width) }));
  assert.equal(state.live, false, "the picture was enough");
  assert.ok(Math.abs(state.w - expected.w) < 1, "outlines the heading");
  await page.mouse.down(); await page.mouse.up();
  const d = await page.evaluate(() => draft && { sel: draft.sel, text: draft.text, frame: draft.frame });
  assert.deepEqual(d, { sel: expected.sel, text: expected.text, frame: "inbox.html" });
  await page.evaluate(() => { closePop(); setTool("move"); fitRect(frames.get("inbox.html"), 1); });
  assert.deepEqual(errors, []);
});

// A picture is shown only for the version of the screen it was taken of. Waits until `file` shows a picture of its
// current version, with the screen not live (so the picture is what's on screen).
async function pictured(file) {
  await page.evaluate((file) => { const f = frames.get(file); if (f.iframe) unmount(f, false); }, file);
  await page.waitForFunction((file) => { const f = frames.get(file); return !f.iframe && f.snapUrl && f.snapKey === f.key && f.shownUrl === f.snapUrl; }, file, { timeout: 15000 });
}

test("when a shared file changes, a screen's old picture gives way to stripes at once, then to a picture of the new version", { skip }, async () => {
  await page.evaluate(() => { setTool("move"); fitRect(frames.get("new-ticket.html"), 0.3); });
  await pictured("new-ticket.html");
  // watch every frame from here on: once the new version is known, the old picture must never be on screen
  await page.evaluate(() => {
    const f = frames.get("new-ticket.html"), old = f.shownUrl, before = ASSETS;
    window.__seen = { oldAfterChange: 0, stripes: 0 };
    const watch = () => {
      if (ASSETS !== before) {
        const img = f.el.querySelector(".ph.has-img img");
        if (img?.src === old) window.__seen.oldAfterChange++;
        if (!img) window.__seen.stripes++;
      }
      if (!window.__stop) requestAnimationFrame(watch);
    };
    window.__old = old; window.__stop = false;
    requestAnimationFrame(watch);
  });
  fs.appendFileSync(path.join(dir, "_ds", "ds.css"), "\n/* changed */\n");
  await page.waitForFunction(() => { const f = frames.get("new-ticket.html"); return f.snapUrl && f.snapKey === f.key && f.shownUrl === f.snapUrl && f.snapUrl !== window.__old; }, null, { timeout: 15000 });
  const seen = await page.evaluate(() => { window.__stop = true; return window.__seen; });
  assert.equal(seen.oldAfterChange, 0, "the old picture was never shown for the new version");
  assert.ok(seen.stripes > 0, "stripes in between");
  assert.deepEqual(errors, []);
});

test("a picture follows the screen's size, and a page loaded before a change is never pictured as the new one", { skip }, async () => {
  await pictured("new-ticket.html");
  const r = await page.evaluate(async () => {
    const f = frames.get("new-ticket.html");
    f.w += 40; placeFrame(f); // resized: the picture was of the old size
    const resized = f.el.querySelector(".ph").classList.contains("has-img");
    f.w -= 40; placeFrame(f);
    // a live page whose files changed after it loaded (its key is from before): no picture of it is taken
    const g = frames.get("inbox.html");
    mount(g);
    await new Promise((res) => { const t = setInterval(() => { if (g.el.classList.contains("loaded")) { clearInterval(t); res(); } }, 50); });
    const url = g.snapUrl;
    await snap(g, g.iframe.contentDocument, true, "an older version");
    return { resized, untouched: g.snapUrl === url };
  });
  assert.equal(r.resized, false, "resizing drops the picture (stripes) rather than stretch it");
  assert.ok(r.untouched, "a page of an older version wasn't pictured");
  assert.deepEqual(errors, []);
});

test("a picture waits for the page to finish drawing, and a page that never settles keeps the stripes", { skip }, async () => {
  const shell = (title, script) => `<!doctype html><html><head><meta name="canvas:size" content="400x300"><title>${title}</title></head><body><p id="t">loading</p><script>${script}</script></body></html>`;
  fs.writeFileSync(path.join(dir, "late.html"), shell("Late", `setTimeout(() => { document.getElementById("t").textContent = "Loaded late"; }, 700);`));
  fs.writeFileSync(path.join(dir, "never.html"), shell("Never", `let n = 0; setInterval(() => { document.getElementById("t").textContent = "tick " + n++; }, 60);`));
  await page.waitForFunction(() => frames.has("late.html") && frames.has("never.html"));
  await page.waitForFunction(() => { const f = frames.get("late.html"); return f.snapUrl && f.snapKey === f.key && f.zones; }, null, { timeout: 15000 });
  const texts = await page.evaluate(() => frames.get("late.html").zones.map((z) => z.text).join(" | "));
  assert.match(texts, /Loaded late/, "pictured after the script filled it in");
  assert.doesNotMatch(texts, /\bloading\b/);
  await sleep(5500); // longer than a page may take to settle
  const never = await page.evaluate(() => { const f = frames.get("never.html"); return { live: !!f.iframe, saved: f.snapKey === f.key && !!f.snapUrl, shown: f.el.querySelector(".ph").classList.contains("has-img") }; });
  assert.equal(never.saved, false, "no saved picture of a page that never stops changing");
  if (!never.live) assert.equal(never.shown, false, "stripes");
  assert.deepEqual(errors, []);
});

test("an image pasted into a comment uploads, shows as a thumbnail, sends with the message, and Claude gets its path", { skip }, async () => {
  await page.evaluate(() => { closePop(); setTool("move"); openThreadById("c1"); });
  await composerFocused();
  const paste = (name) => page.evaluate(async (name) => {
    const c = document.createElement("canvas"); c.width = 40; c.height = 30;
    const x = c.getContext("2d"); x.fillStyle = name === "keep" ? "#e33" : "#3a3"; x.fillRect(0, 0, 40, 30);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    const dt = new DataTransfer(); dt.items.add(new File([blob], `${name}.png`, { type: "image/png" }));
    document.querySelector("#pop textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, name);
  await paste("keep");
  await paste("remove");
  await page.waitForFunction(() => document.querySelectorAll("#pop .att .it:not(.up)").length === 2);
  await page.click("#pop .att .it[data-i='1'] .x"); // changed my mind about the second one
  assert.equal(await page.locator("#pop .att .it").count(), 1);
  assert.equal(await page.isDisabled("#pop form .go"), false, "an image alone can be sent");
  await page.click("#pop textarea");
  await page.keyboard.type("like this red");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => threads.find((t) => t.id === "c1").msgs.at(-1).images?.length === 1);
  await page.waitForFunction(() => { const img = [...document.querySelectorAll("#pop .msg .imgs img")].at(-1); return img?.complete && img.naturalWidth === 40; });
  assert.equal(await page.locator("#pop .att .it").count(), 0, "sent: the thumbnails are cleared");
  const rel = await page.evaluate(() => threads.find((t) => t.id === "c1").msgs.at(-1).images[0]);
  assert.ok(fs.existsSync(path.join(dir, rel)));
  assert.ok(canvas(["comments", "--dir", dir]).out.includes(`image: ${path.join(dir, rel)}`), "Claude is given the file to Read");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the comment box: options only while in use, Claude's progress in the thread, and a note when it's slow", { skip }, async () => {
  await page.evaluate(() => { closePop(); setTool("move"); openThreadById("c2", true); });
  await composerFocused();
  const optionsShown = () => page.isVisible("#pop .field .send");
  assert.ok(await optionsShown(), "focused: Send to Claude, image and send");
  await page.evaluate(() => document.activeElement.blur());
  assert.ok(!(await optionsShown()), "idle and empty: just the field");
  await page.click("#pop textarea");
  await page.keyboard.type("Tighter spacing please");
  await page.evaluate(() => document.activeElement.blur());
  assert.ok(await optionsShown(), "holding text: the options stay");
  await page.click("#pop textarea");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => threads.find((t) => t.id === "c2").msgs.at(-1).body === "Tighter spacing please");
  await page.waitForSelector("#pop .wait.queued", { timeout: 5000 });
  assert.equal(await page.textContent("#pop .wait .body"), "Queued");
  // (just sent: not slow yet)
  // Claude picked it up 3 minutes ago and hasn't replied: the thread says so
  await page.evaluate(() => { const t = threads.find((x) => x.id === "c2"); t.working = new Date(Date.now() - 3 * 60000).toISOString(); renderPop(); });
  assert.equal(await page.textContent("#pop .wait .body"), "This is taking a while. Claude hasn't replied yet.", "one line, in place of Working…");
  await page.evaluate(() => { const t = threads.find((x) => x.id === "c2"); t.working = new Date().toISOString(); renderPop(); });
  assert.equal(await page.textContent("#pop .wait .body"), "Working…");
  await page.evaluate(() => { const t = threads.find((x) => x.id === "c2"); t.working = new Date(Date.now() - 3 * 60000).toISOString(); renderPop(); });
  assert.equal(await page.textContent("#pop .wait .at"), "3m");
  // resolve, close and delete are on the first message; delete is in the ⋯ menu
  await page.click("#pop [data-act='more']");
  assert.ok(await page.isVisible("#pop .more [data-act='delete']"));
  await page.click("#pop .msgs");
  assert.ok(await page.isHidden("#pop .more"), "a click elsewhere closes the menu");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("Send to Claude can be turned off before typing: a reply that's a note for people", { skip }, async () => {
  await page.evaluate(() => { closePop(); setTool("move"); toClaude = true; openThreadById("c2", true); });
  await composerFocused();
  const indent = () => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector("#pop textarea")).textIndent));
  assert.ok(await indent() > 30, "the text starts after @Claude on its first line, and wraps under it");
  await page.click("#pop .ck"); // the box is still empty
  assert.equal(await indent(), 0, "no @Claude: the text starts at the edge");
  assert.equal(await page.isChecked("#pop .ck input"), false, "unchecked");
  assert.ok(await page.isHidden("#pop .chip"), "no @Claude");
  assert.ok(await page.evaluate(() => document.activeElement?.matches("#pop textarea")), "still typing in the box");
  await page.keyboard.type("A note for the team");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => threads.find((t) => t.id === "c2").msgs.at(-1).body === "A note for the team");
  const last = await page.evaluate(() => threads.find((t) => t.id === "c2").msgs.at(-1));
  assert.ok(!last.claude, "not sent to Claude");
  assert.ok(!/A note for the team/.test(canvas(["comments", "--dir", dir]).out), "nothing queued for Claude");
  await page.click("#pop .ck"); // back on for the next tests
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("every zoom keeps the point under the mouse in place: wheel, keys, inside a live screen, over the panels", { skip }, async () => {
  const at = [500, 400];
  const world = () => page.evaluate(([x, y]) => ({ ...toWorld(x, y), k: pan.k }), at);
  const stays = async (label, act) => {
    await page.mouse.move(at[0] + 2, at[1]); await page.mouse.move(...at);
    const w0 = await world();
    await act();
    await page.waitForFunction((k) => pan.k !== k, w0.k);
    const w1 = await world();
    assert.ok(Math.abs(w1.x - w0.x) < 2 && Math.abs(w1.y - w0.y) < 2, `${label}: the point under the mouse stays put: ${JSON.stringify([w0, w1])}`);
    return w1.k;
  };
  const wheel = async (dy, n) => { await page.keyboard.down("Control"); for (let i = 0; i < n; i++) await page.mouse.wheel(0, dy); await page.keyboard.up("Control"); };
  await page.evaluate(() => { closePop(); setTool("move"); fitRect(frames.get("inbox.html"), 0.5); });
  await page.mouse.click(5, 895); // empty canvas: the page has the keyboard

  const k0 = await page.evaluate(() => pan.k);
  await stays("wheel in", () => wheel(-100, 3));
  const back = await stays("wheel out", () => wheel(100, 3));
  assert.ok(Math.abs(back - k0) < 1e-9, "a mouse wheel's notches in and out mirror each other");
  await stays("+ key", () => page.keyboard.press("Equal"));
  await stays("- key", () => page.keyboard.press("Minus"));

  // a screen that takes the focus by itself doesn't take the canvas's keys
  await page.evaluate(() => docOf(frames.get("inbox.html")).querySelector("button, input, a")?.focus());
  await stays("- key after a screen took the focus", () => page.keyboard.press("Minus"));

  // interact mode: the wheel goes to the screen's own page
  await page.evaluate(() => setTool("interact"));
  await stays("wheel inside a live screen", () => wheel(-100, 2));
  await page.evaluate(() => setTool("move"));

  // over the comments panel, outside the canvas: the canvas zooms, not the browser tab
  await page.click("#panelBtn");
  const p = await page.evaluate(() => { const r = $("#panel").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await page.mouse.move(...p);
  const w0 = await page.evaluate(([x, y]) => ({ ...toWorld(x, y), k: pan.k }), p);
  await wheel(-100, 2);
  const w1 = await page.evaluate(([x, y]) => ({ ...toWorld(x, y), k: pan.k }), p);
  assert.ok(w1.k > w0.k && Math.abs(w1.x - w0.x) < 2 && Math.abs(w1.y - w0.y) < 2, `over the panel: ${JSON.stringify([w0, w1])}`);
  await page.click("#panelBtn");
  assert.deepEqual(errors, []);
});

test("a scroll from inside a screen never shifts the canvas (Firefox scrolls the view to reveal a focused field)", { skip }, async () => {
  await page.evaluate(() => { closePop(); setTool("move"); fitRect(frames.get("inbox.html"), 0.5); });
  await page.waitForFunction(() => frames.get("inbox.html")?.el.classList.contains("loaded"));
  await page.evaluate(() => { view.scrollTop = 500; view.scrollLeft = 200; }); // what Firefox does from inside a screen
  await page.waitForFunction(() => view.scrollTop === 0 && view.scrollLeft === 0);
  assert.deepEqual(errors, []);
});

test("a link to a frame or section moves the open viewer there; an unknown one says so and leaves the view", { skip }, async () => {
  await page.evaluate(() => { closePop(); setTool("move"); select(null); fitRect(frames.get("inbox.html"), 0.5); });
  const inView = (file) => page.evaluate((file) => { const r = frames.get(file).el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }, file);

  // a frame, without ".html": centred at a readable zoom, selected and live; the address keeps only the page
  await page.evaluate(() => { location.hash = "#frame=new-ticket"; });
  await page.waitForFunction(() => selected === "new-ticket.html" && location.hash === "");
  const c = await page.evaluate(() => { const r = frames.get("new-ticket.html").el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, k: pan.k }; });
  assert.ok(Math.abs(c.x - 720) < 2 && Math.abs(c.y - 450) < 30 && c.k >= 0.5 && c.k <= 1, JSON.stringify(c));
  await page.waitForFunction(() => frames.get("new-ticket.html").iframe);

  // a section by the start of its title (any case): its title and the whole row in the window
  await page.evaluate(() => { location.hash = "#section=helpdesk"; });
  await page.waitForFunction(() => location.hash === "" && pan.k < 0.5);
  for (const f of ["inbox.html", "ticket.html", "new-ticket.html", "inbox-mobile.html"]) assert.ok(await inView(f), f);
  const title = await page.evaluate(() => { const r = $(".section .st").getBoundingClientRect(); return r.top >= 0 && r.left >= 0; });
  assert.ok(title, "the section title shows");

  // unknown: a red toast, the view as it was
  const before = await page.evaluate(() => ({ ...pan }));
  await page.evaluate(() => { location.hash = "#frame=nope"; });
  await page.waitForSelector(".spill.failed");
  assert.match(await page.textContent(".spill"), /No frame "nope"/);
  assert.deepEqual(await page.evaluate(() => ({ ...pan })), before);
  await page.evaluate(() => Pill.dismiss());
  assert.deepEqual(errors, []);
});

test("Copy link: on a selected frame's label, and in a section title's menu", { skip }, async () => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url.replace(/\/$/, "") });
  const clip = () => page.evaluate(() => navigator.clipboard.readText());
  await page.evaluate(() => { location.hash = "#section=1"; });
  await page.waitForFunction(() => location.hash === "");

  await page.click(".section .st");
  await page.waitForSelector("#sectionCtx:not([hidden])");
  await page.click("#sectionCtx [data-act='link']");
  await page.waitForFunction(() => $("#sectionCtx").hidden);
  assert.equal(await clip(), `${server.url}#section=Helpdesk%20%C2%B7%20example%20canvas`);

  await page.evaluate(() => select("ticket.html"));
  await page.click(".frame[data-file='ticket.html'] .label .link");
  await page.waitForFunction(() => document.querySelector(".spill")?.textContent.includes("Link copied"));
  assert.equal(await clip(), `${server.url}#frame=ticket.html`);
  assert.equal(await page.evaluate(() => selected), "ticket.html", "the click doesn't start a drag or change the selection");
  await page.evaluate(() => { Pill.dismiss(); select(null); fitRect(frames.get("inbox.html"), 1); });
  assert.deepEqual(errors, []);
});

test("a link to an element or a thread fits its frame, marks the element and opens the thread; Copy link on both", { skip }, async () => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url.replace(/\/$/, "") });
  const clip = () => page.evaluate(() => navigator.clipboard.readText());
  const fits = (file) => page.evaluate((file) => { const r = frames.get(file).el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }, file);
  const marked = (find) => page.evaluate((find) => { // the outline sits on the element
    const f = frames.get(find.file), doc = docOf(f), el = new Function("doc", `return ${find.js}`)(doc);
    const m = $("#mark").getBoundingClientRect(), b = f.el.querySelector(".box").getBoundingClientRect(), r = el.getBoundingClientRect();
    return $("#mark").classList.contains("on") && Math.abs(m.left - (b.left + r.left * pan.k)) < 2 && Math.abs(m.top - (b.top + r.top * pan.k)) < 2;
  }, find);
  await page.evaluate(() => { closePop(); setTool("move"); select(null); fitRect(frames.get("ticket.html"), 0.5); });

  // a component, by the last step of its path as comments print it: the whole frame fitted, live, the element marked
  await page.evaluate(() => { location.hash = "#frame=inbox&el=atoms%2Fbutton%232"; });
  await page.waitForFunction(() => $("#mark").classList.contains("on"));
  assert.ok(await fits("inbox.html"));
  assert.equal(await page.evaluate(() => selected), "inbox.html");
  assert.ok(await marked({ file: "inbox.html", js: `doc.querySelectorAll('[data-ds="atoms/button"]')[1]` }));
  await page.mouse.click(5, 895); // the next click clears it
  assert.equal(await page.evaluate(() => $("#mark").classList.contains("on")), false);

  // an unknown element: the frame anyway, and the toast
  await page.evaluate(() => { location.hash = "#frame=new-ticket&el=e99"; });
  await page.waitForSelector(".spill.failed");
  assert.match(await page.textContent(".spill"), /No element "e99" in new-ticket\.html/);
  assert.ok(await fits("new-ticket.html"));
  await page.evaluate(() => Pill.dismiss());

  // a thread: its frame, its element, and the thread open; the popover's … menu copies its link
  await page.evaluate(() => { location.hash = "#thread=c2"; });
  await page.waitForFunction(() => openThread === "c2" && !pop.hidden && $("#mark").classList.contains("on"));
  assert.ok(await fits("ticket.html"));
  assert.ok(await marked({ file: "ticket.html", js: `threadEl(doc, threads.find((t) => t.id === "c2"))` }));
  await page.click("#pop [data-act='more']");
  await page.click("#pop [data-act='link']");
  await page.waitForFunction(() => document.querySelector(".spill")?.textContent.includes("Link copied"));
  assert.equal(await clip(), `${server.url}#thread=c2`);
  await page.evaluate(() => { closePop(); Pill.dismiss(); });

  // comment mode: "Copy link to element" anchors the element as a comment would (data-cid in the source), and the
  // link it copies brings it back
  await page.evaluate(() => { location.hash = "#frame=inbox&el=nothing-here"; });
  await page.waitForSelector(".spill.failed");
  await page.evaluate(() => Pill.dismiss());
  await page.waitForFunction(() => frames.get("inbox.html")?.el.classList.contains("loaded"));
  await page.keyboard.press("c");
  const h1 = await inbox().locator("h1").boundingBox();
  await page.mouse.click(h1.x + h1.width / 2, h1.y + h1.height / 2);
  await composerFocused();
  await page.click("#pop [data-act='elink']");
  await page.waitForFunction(() => pop.hidden && document.querySelector(".spill")?.textContent.includes("Link copied"));
  const copied = await clip(), el = decodeURIComponent(copied.match(/&el=(.*)$/)?.[1] || "");
  assert.match(copied, new RegExp(`^${server.url}#frame=inbox\\.html&el=`));
  assert.match(el, /^[ce]\d+$/, `the anchor form: ${copied}`);
  assert.match(fs.readFileSync(path.join(dir, "inbox.html"), "utf8"), new RegExp(`<h1 data-cid="${el}">Inbox`));
  assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, "comments.json"))).threads.some((t) => t.id === el), "no thread is made");
  await page.keyboard.press("v");
  await page.evaluate(() => { fitRect(frames.get("ticket.html"), 0.5); Pill.dismiss(); });
  await page.waitForFunction((el) => docOf(frames.get("inbox.html"))?.querySelector(`[data-cid="${el}"]`) || !frames.get("inbox.html").iframe, el); // reloaded with the tag, or released
  await page.evaluate((h) => { location.hash = h; }, copied.slice(copied.indexOf("#")));
  await page.waitForFunction(() => $("#mark").classList.contains("on"));
  assert.ok(await marked({ file: "inbox.html", js: `doc.querySelector("h1")` }));
  await page.evaluate(() => { select(null); unmark(); fitRect(frames.get("inbox.html"), 1); });
  assert.deepEqual(errors, []);
});

// ---------- Claude's questions ----------
const commentsJson = () => JSON.parse(fs.readFileSync(path.join(dir, "comments.json"), "utf8"));
const question = (id) => commentsJson().threads.find((t) => t.id === id);

test("a question from `canvas ask`: ? pin, the pill, the card; the answer reaches Claude and closes it", { skip }, async () => {
  await page.evaluate(() => { closePop(); setTool("move"); fitRect(frames.get("inbox.html"), 1); });
  const r = canvas(["ask", "Which badge colour for Urgent?", "--id", "badge-colour", "--on", "inbox.html", "--option", "Red | As today", "--option", "Orange | Softer", "--recommend", "1", "--dir", dir]);
  assert.match(r.out, /^(q\d+) asked on inbox\.html \(external id: badge-colour\)$/m);
  assert.match(r.out, /http:\/\/localhost:\d+\/\?id=q\d+&external-id=badge-colour/, "the served canvas gives a link");
  const id = r.out.match(/^(q\d+)/)[1];
  await page.waitForSelector(`.pin.q[data-id="${id}"]`);
  assert.equal(await page.textContent(`.pin.q[data-id="${id}"]`), "?");
  await page.waitForSelector("#asks:not([hidden])");
  assert.match(await page.textContent("#asks .t"), /Claude has a question/);
  assert.match(await page.title(), /^\(1\) Claude asks/);

  await page.click("#asks [data-a='show']");
  await page.waitForSelector("#pop[data-kind='question']");
  assert.match(await page.textContent("#pop .qtext"), /Which badge colour/);
  assert.equal(await page.locator("#pop .opt").count(), 2);
  assert.match(await page.textContent("#pop .opt:first-child"), /Recommended/);
  assert.ok(await page.isDisabled("#pop [data-q='send']"), "nothing picked: nothing to send");
  await page.keyboard.press("2");
  await page.waitForSelector("#pop .opt.on[data-o='1']");
  await page.keyboard.press("2"); // again: unpicked
  await page.waitForSelector("#pop .opt.on", { state: "detached" });
  assert.ok(await page.isDisabled("#pop [data-q='send']"));
  await page.click("#pop .opt[data-o='1']");
  await page.fill("#pop .qnote", "and lighter");
  await page.click("#pop [data-q='send']");
  await page.waitForFunction((id) => !document.querySelector(`#pop[data-kind='question']:not([hidden])`) && threads.find((t) => t.id === id)?.msgs.at(-1)?.claude, id);
  assert.deepEqual(question(id).msgs.at(-1).answer, { options: [1], labels: ["Orange"] });
  assert.equal(question(id).msgs.at(-1).body, "and lighter");
  await page.waitForSelector("#asks", { state: "hidden" });

  const out = canvas(["comments", "--dir", dir]).out; // Claude reads it…
  assert.match(out, new RegExp(`^${id} · badge-colour answered on inbox\\.html: Orange$`, "m"));
  await page.waitForSelector(`.pin.q[data-id="${id}"]`, { state: "detached" }); // …and it leaves the canvas
  assert.equal(question(id).status, "resolved");
  assert.deepEqual(errors, []);
});

test("present mode is the canvas without its toolbars: the wheel pans over a screen, questions in a sidebar with Skip, Next and Submit", { skip }, async () => {
  const ask = (...a) => canvas(["ask", ...a, "--dir", dir]).out.match(/^q\d+/m)[0];
  const a = ask("Which inbox for phones?", "--show", "inbox.html,inbox-mobile.html", "--option", "Desktop layout", "--option", "Mobile layout | One column");
  const b = ask("Which columns?", "--multi", "--option", "Status", "--option", "Owner", "--option", "Due");
  const c = ask("Call it Inbox or Tickets?", "--on", "ticket.html", "--option", "Inbox", "--option", "Tickets");
  await page.waitForFunction((c) => threads.some((t) => t.id === c), c);
  await page.waitForSelector(`.pin.q[data-id="${c}"]`);
  assert.equal(await page.locator(`.pin[data-id="${b}"]`).count(), 0, "a question about no screen has no pin");

  // P presents the screen: the canvas, live, without its toolbars; the questions wait behind a dot
  await page.evaluate(() => { closePop(); setTool("move"); select("ticket.html"); });
  const before = await page.evaluate(() => ({ ...pan }));
  await page.keyboard.press("p");
  await page.waitForSelector("body.presenting #present:not([hidden])");
  await page.waitForFunction(() => frames.get("ticket.html").el.classList.contains("loaded"));
  assert.ok(await page.isHidden("#left") && await page.isHidden("#right") && await page.isHidden(`.pin[data-id="${c}"]`));
  assert.ok(await page.isHidden('.frame[data-file="inbox.html"]') && await page.isHidden("#sections"), "a slide: only the screen presented");
  assert.ok(await page.isHidden("#present .pside"));
  assert.ok(await page.isVisible("#present .bar [data-p='side'].waiting"), "a dot: questions are waiting");

  // the wheel over a screen that doesn't scroll pans the canvas; Ctrl+wheel zooms
  const box = await page.locator('.frame[data-file="ticket.html"] .box').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const y0 = await page.evaluate(() => pan.y);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction((y0) => pan.y < y0 - 50, y0);

  await page.keyboard.press("q");
  await page.waitForSelector("#present .pside:not([hidden])");
  assert.match(await page.textContent("#present .pcount"), /^1 of 3$/);
  assert.match(await page.textContent("#present .pq .qtext"), /Which inbox for phones/);
  assert.deepEqual(await page.evaluate(() => PV.files), ["inbox.html", "inbox-mobile.html"], "the screens it shows, fitted");
  assert.ok(await page.isHidden('.frame[data-file="ticket.html"]'));
  const [l, r] = await Promise.all(["inbox.html", "inbox-mobile.html"].map((f) => page.locator(`.frame[data-file="${f}"] .box`).boundingBox()));
  assert.ok(Math.abs(l.y - r.y) < 1 && r.x > l.x + l.width, `side by side: ${JSON.stringify([l, r])}`);
  const next = "#present [data-p='qnext']";
  assert.equal(await page.textContent(next), "Next");
  assert.ok(await page.isDisabled(next), "no answer yet: Skip, not Next");
  assert.ok(await page.isHidden("#present [data-p='qback']"), "nothing before the first");
  await page.keyboard.press("2");
  await page.waitForSelector("#present .opt.on[data-o='1']");
  await page.click("#present .opt[data-o='1']"); // again: unpicked
  await page.waitForSelector("#present .opt.on", { state: "detached" });
  await page.keyboard.press("2");
  await page.click("#present .qnote"); // typing the note: Enter is a new line, Ctrl+Enter goes on
  await page.keyboard.press("Control+Enter");

  // multiple choice
  assert.match(await page.textContent("#present .pq .qtext"), /Which columns/);
  assert.match(await page.textContent("#present .qhint"), /Pick any/);
  await page.click("#present .opt[data-o='2']");
  await page.click("#present .opt[data-o='0']");
  assert.equal(await page.locator("#present .opt.on").count(), 2);
  await page.click("#present [data-p='qback']"); // back: the answer there is kept
  assert.match(await page.textContent("#present .pq .qtext"), /Which inbox for phones/);
  await page.waitForSelector("#present .opt.on[data-o='1']");
  await page.click(next);
  await page.click(next);

  // the last leads to a review: every answer, the skipped one marked, and the only Submit
  assert.match(await page.textContent("#present .pq .qtext"), /Call it Inbox or Tickets/);
  assert.equal(await page.textContent(next), "Review");
  await page.click("#present [data-p='qskip']");
  await page.waitForSelector("#present .qrev");
  assert.equal(await page.locator("#present .qri").count(), 3);
  assert.match(await page.textContent(`#present .qri[data-go="${b}"] .od`), /^Status, Due$/);
  assert.match(await page.textContent(`#present .qri[data-go="${c}"] .od`), /^Skipped$/);
  assert.ok(await page.isHidden("#present [data-p='qskip']"));
  await page.click(`#present .qri[data-go="${a}"]`); // back to one, and to the review again
  assert.match(await page.textContent("#present .pq .qtext"), /Which inbox for phones/);
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
  await page.waitForSelector("#present .qrev");
  assert.equal(await page.textContent(next), "Submit");
  assert.equal(question(a).msgs.length, 1, "nothing is sent before Submit");
  await page.click(next);
  await page.waitForFunction(([a, b]) => [a, b].every((id) => threads.find((t) => t.id === id)?.msgs.at(-1)?.claude), [a, b]);
  assert.deepEqual(question(a).msgs.at(-1).answer, { options: [1], labels: ["Mobile layout"] });
  assert.deepEqual(question(b).msgs.at(-1).answer, { options: [0, 2], labels: ["Status", "Due"] });
  assert.equal(question(c).msgs.at(-1).skipped, true, "skipped: Claude decides");
  await page.waitForSelector("#present .pq .empty"); // the sidebar stays open (only ✕ closes it)
  assert.ok(await page.isVisible("#present .pside"));

  // Exit: the canvas comes back as it was
  await page.click("#present .pexit");
  await page.waitForSelector("#present", { state: "hidden" });
  assert.ok(!(await page.evaluate(() => document.body.classList.contains("presenting"))));
  assert.deepEqual(await page.evaluate(() => ({ ...pan })), before);
  assert.ok(await page.isVisible('.frame[data-file="inbox.html"]') && !(await page.evaluate(() => frames.get("inbox-mobile.html").el.style.transform)), "the canvas as it was");
  assert.equal(await page.evaluate(() => tool), "move");
  const out = canvas(["comments", "--dir", dir]).out;
  assert.match(out, new RegExp(`^${a} answered: Mobile layout$`, "m"));
  assert.match(out, new RegExp(`^${b} answered: Status, Due$`, "m"));
  assert.match(out, new RegExp(`^${c} skipped on ticket\\.html: no answer, decide yourself$`, "m"));
  assert.deepEqual(errors, []);
});

test("a link to a question opens it: ?id= or ?external-id=, &present=1 in present mode; an answered one says so", { skip }, async () => {
  const id = canvas(["ask", "Keep the stats row?", "--id", "stats-row", "--on", "inbox.html", "--option", "Yes", "--option", "No", "--dir", dir]).out.match(/^q\d+/m)[0];
  await page.goto(`${server.url}?external-id=stats-row`);
  await page.waitForSelector("#pop[data-kind='question']");
  assert.match(await page.textContent("#pop .qtext"), /Keep the stats row/);
  assert.ok(!(await page.evaluate(() => location.search)), "the link is used once: a reload doesn't reopen it");

  const free = canvas(["ask", "Anything else?", "--id", "free", "--dir", dir]).out.match(/^q\d+/m)[0];
  await page.goto(`${server.url}?id=${free}&present=1`);
  await page.waitForSelector("#present:not([hidden]) .pside:not([hidden])");
  assert.equal((await page.evaluate(() => PV.files)).length, 1, "a question about no screen: the nearest screen, not an empty slide");
  await page.waitForSelector(".frame.pres", { state: "visible" });
  await page.keyboard.press("Escape");
  canvas(["reply", free, "no", "--resolve", "--dir", dir]);
  await page.goto(`${server.url}?id=${id}&present=1`);
  await page.waitForSelector("#present:not([hidden]) .pside:not([hidden])");
  assert.deepEqual(await page.evaluate(() => PV.files), ["inbox.html"]);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#present", { state: "hidden" });

  await page.evaluate(() => closePop());
  canvas(["reply", id, "Answered in the terminal", "--resolve", "--dir", dir]);
  await page.goto(`${server.url}?id=${id}`);
  await page.waitForFunction(() => /already has the answer/.test(document.querySelector(".spill-host")?.textContent || ""));
  assert.deepEqual(errors, []);
});
