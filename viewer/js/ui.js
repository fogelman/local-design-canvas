// Toolbar, page and zoom menus, modals and present mode.
// ---------- tools ----------
function setTool(t) {
  tool = t;
  document.body.dataset.tool = t;
  document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
  if (t !== "comment") hoverEl.classList.remove("on");
  if (t === "interact") select(null);
  scheduleCull(); // interacting needs live screens even zoomed out
}
$("#left").addEventListener("click", (e) => { const b = e.target.closest("[data-tool]"); if (b) setTool(b.dataset.tool); });

// ---------- menus ----------
function closeMenus(except) { for (const m of document.querySelectorAll(".menu")) if (m !== except) m.hidden = true; }
function toggleMenu(m) { const open = m.hidden; closeMenus(); m.hidden = !open; return open; }
addEventListener("pointerdown", (e) => { if (!e.target.closest(".menu, #pageBtn, #zoomBtn")) closeMenus(); else if (!e.target.closest("#pageCtx, [data-more]")) $("#pageCtx").hidden = true; }, true);
// Puts a menu at (x, y) in the window, kept inside it.
function placeMenu(m, x, y) {
  Object.assign(m.style, { left: `${x}px`, top: `${y}px` });
  m.hidden = false;
  const r = m.getBoundingClientRect();
  if (r.right > innerWidth - 10) m.style.left = `${Math.max(10, innerWidth - 10 - r.width)}px`;
  if (r.bottom > innerHeight - 10) m.style.top = `${Math.max(10, y - 8 - r.height)}px`;
}

$("#zoomBtn").addEventListener("click", () => toggleMenu($("#zoomMenu")));
$("#zoomMenu").addEventListener("click", (e) => {
  const z = e.target.closest("[data-z]")?.dataset.z;
  if (!z) return;
  if (z === "in") zoomAt(pan.k * 1.25); else if (z === "out") zoomAt(pan.k / 1.25);
  else if (z === "fit") fitAll(); else if (z === "sel") { if (selected) fitRect(frames.get(selected), 2); }
  else zoomAt(+z);
  closeMenus();
});

const DOTS = `<svg viewBox="0 0 24 24" class="fill"><circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/></svg>`;
function renderPageMenu() {
  const m = $("#pageMenu");
  m.innerHTML = `<div class="pages">` + PAGES.map((pg) => `<div class="row" data-page="${esc(pg.id)}">
      <span class="nm">${esc(pg.name)}</span>
      ${pg.id === PAGE ? `<svg class="check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>` : ""}
      <button class="more" data-more="${esc(pg.id)}" title="More">${DOTS}</button></div>`).join("")
    + `</div><hr><button data-new>New page</button>`;
  const list = m.querySelector(".pages");
  list.onscroll = () => { $("#pageCtx").hidden = true; }; // its "…" menu is placed on the row, so it would float off it
  m.querySelector(".row .check")?.closest(".row").scrollIntoView({ block: "nearest" });
}
async function refreshPages() {
  PAGES = (await api("/_api/state")).pages;
  $("#pageName").textContent = (PAGES.find((x) => x.id === PAGE) || PAGES[0]).name;
  if (!$("#pageMenu").hidden) renderPageMenu();
}
const pageApi = (id, method, body) => fetch(`/_api/pages${id ? `?page=${encodeURIComponent(id)}` : ""}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) })
  .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.statusText); return j; });
$("#pageBtn").addEventListener("click", () => { if (toggleMenu($("#pageMenu"))) renderPageMenu(); });
$("#pageMenu").addEventListener("click", async (e) => {
  const more = e.target.closest("[data-more]");
  if (more) { e.stopPropagation(); return openPageActions(more); }
  if (e.target.closest("[data-new]")) {
    if (dirty.size) return Pill.shake();
    const { id } = await pageApi("", "POST", { name: `Page ${PAGES.length + 1}` });
    closeMenus(); return switchPage(id);
  }
  const row = e.target.closest("[data-page]");
  if (row) { closeMenus(); switchPage(row.dataset.page); }
});

// "…" on a page row: Copy link to page · Rename (modal) · Delete (modal; the root page can't be deleted)
function openPageActions(btn) {
  const id = btn.dataset.more, pg = PAGES.find((x) => x.id === id), m = $("#pageCtx");
  m.innerHTML = `<button data-act="link">Copy link to page</button><button data-act="rename">Rename</button>
    <button data-act="delete" class="danger" ${id === "" ? "disabled title=\"The first page is the canvas folder itself\"" : ""}>Delete</button>`;
  const r = btn.getBoundingClientRect();
  Object.assign(m.style, { left: `${r.right - 8}px`, top: `${r.bottom + 4}px` });
  m.hidden = false;
  if (m.getBoundingClientRect().bottom > innerHeight - 10) m.style.top = `${Math.max(10, r.top - 4 - m.offsetHeight)}px`; // near the bottom: open above the row
  m.onclick = async (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    m.hidden = true;
    closeMenus();
    if (act === "link") copyLink({ page: id });
    if (act === "rename") { closeMenus(); renamePage(pg); }
    if (act === "delete") { closeMenus(); deletePage(pg); }
  };
}

// ---------- links: the address can name a frame or a section (viewer/js/links.js has the format) ----------
async function copyLink(to) {
  const url = `${location.origin}/${linkHash(to)}`;
  try { await navigator.clipboard.writeText(url); Pill.toast("Link copied"); } catch { Pill.toast("Could not copy link", "error"); }
}
const pageHash = () => linkHash({ page: PAGE }) || location.pathname;
// Moves the view to what the link names. A frame alone: centred at a readable zoom, selected and live. A frame with
// an element, or a thread: the whole frame fitted in the window, live, and the element outlined a moment (a thread
// also opens). A section: its title and row, the whole row when it fits at a zoom that keeps frame names.
// Unknown: says so, and the view stays (an unknown element still shows its frame).
function goTo(link) {
  if (link.thread) return goToThread(link.thread);
  if (link.frame) {
    const f = frames.get(findFrame([...frames.keys()], link.frame));
    if (!f) { Pill.toast(`No frame "${link.frame}" on this page`, "error"); return false; }
    if (link.el) fitFrame(f);
    else { pan = viewFor({ x: f.x, y: f.y - 30, w: f.w, h: f.h + 30 }, innerWidth, innerHeight, 0.5, 1); apply(); } // 30: its name above it
    select(f.file);
    if (link.el) markWhenLive(f, (doc) => findElement(doc, link.el), `No element "${link.el}" in ${f.file}`);
    return true;
  }
  if (link.el) { Pill.toast("A link to an element names its frame too (frame=…)", "error"); return false; }
  const i = findSection(SECTIONS, link.section);
  if (i < 0) { Pill.toast(`No section "${link.section}" on this page`, "error"); return false; }
  pan = viewFor(sectionRect(SECTIONS, i, [...frames.values()]), innerWidth, innerHeight, 0.2, 1); // 0.2: frame names still show
  apply();
  return true;
}
const fitFrame = (f) => { pan = viewFor({ x: f.x, y: f.y - 30, w: f.w, h: f.h + 30 }, innerWidth, innerHeight, 0.02, 1); apply(); };
function goToThread(id) {
  const t = threads.find((x) => x.id === id), f = t?.frame && frames.get(t.frame);
  if (!t) { Pill.toast(`No thread "${id}" on this page`, "error"); return false; }
  if (!f) { openThreadById(t.id, true); return true; } // a comment on the canvas itself
  fitFrame(f);
  focusFrame(f);
  openThreadById(t.id);
  markWhenLive(f, (doc) => threadEl(doc, t));
  return true;
}
// Once the frame's live page has loaded: its element, scrolled into the frame if it's outside, outlined like comment
// mode's hover for a couple of seconds or until the next click. `missing`: what to say when there's no such element.
let markT = null;
const READABLE = 0.4; // below this zoom a frame's text can't be read
async function markWhenLive(f, find, missing) {
  const doc = await whenLive(f), el = doc && find(doc);
  if (!el) { if (missing) Pill.toast(missing, "error"); return; }
  let r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.right < 0 || r.top > f.h || r.left > f.w) { el.scrollIntoView({ block: "center", inline: "nearest" }); r = el.getBoundingClientRect(); }
  // A frame too tall to read when fitted whole (a long table, a report): zoom to the element instead, the frame's width
  // across and the element with some of what's around it, so the link lands on something readable.
  if (pan.k < READABLE) {
    pan = viewFor({ x: f.x, y: f.y + r.top - 120, w: f.w, h: r.height + 240 }, innerWidth, innerHeight, READABLE, 1);
    apply();
  }
  const m = $("#mark");
  Object.assign(m.style, { left: `${f.x + r.left}px`, top: `${f.y + r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  m.dataset.ds = el.closest("[data-ds]")?.dataset.ds || "";
  m.classList.add("on");
  renderPins(); // a thread's pin moves onto the live element
  clearTimeout(markT);
  markT = setTimeout(unmark, 2500);
}
function unmark() { clearTimeout(markT); $("#mark").classList.remove("on"); }
addEventListener("pointerdown", unmark, true);
// The frame's live document once it has loaded and painted (it's mounted: selected or its thread open), or null.
function whenLive(f, ms = 10000) {
  const end = Date.now() + ms;
  return new Promise((resolve) => {
    const check = () => {
      if (frames.get(f.file) !== f) return resolve(null);
      const doc = f.el.classList.contains("loaded") && docOf(f);
      if (doc && doc.readyState === "complete") return resolve(doc);
      if (Date.now() > end) return resolve(null);
      setTimeout(check, 100);
    };
    check();
  });
}
// Follows the thread, frame or section in an address; true when the view moved. Then the address keeps only the page, so the
// same link followed again moves there again, and a reload comes back to where the person is rather than the link.
function followLink(link) {
  if (!link.frame && !link.section && !link.thread && !link.el) return false;
  const went = goTo(link);
  history.replaceState(null, "", pageHash());
  return went;
}
// An edited address or a followed link (from a comment, a frame, another tab's copy) moves the open viewer there.
addEventListener("hashchange", async () => {
  const link = parseHash(location.hash);
  if (link.page !== PAGE) {
    if (dirty.size) { history.replaceState(null, "", pageHash()); return Pill.shake(); } // unsaved layout: stay
    if (!PAGES.some((pg) => pg.id === link.page)) { history.replaceState(null, "", pageHash()); return Pill.toast(`No page "${link.page}"`, "error"); }
    await switchPage(link.page);
  }
  followLink(link);
});
framesEl.addEventListener("click", (e) => {
  const b = e.target.closest(".label .link");
  if (b) copyLink({ page: PAGE, frame: b.closest(".frame").dataset.file });
});
// A click on a section title: Copy link to section · Zoom to section
function openSectionActions(i, x, y) {
  const s = SECTIONS[i], m = $("#sectionCtx");
  if (!s) return;
  closeMenus();
  m.innerHTML = `<button data-act="link">Copy link to section</button><button data-act="zoom">Zoom to section</button>`;
  placeMenu(m, x + 4, y + 8);
  m.onclick = (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    m.hidden = true;
    if (act === "link") copyLink({ page: PAGE, section: s.title });
    if (act === "zoom") goTo({ section: s.title });
  };
}

// ---------- modal ----------
// openModal({ title, body, confirm, danger, init(el), onConfirm(el) → truthy to keep open })
function openModal({ title, body, confirm, danger, init, onConfirm }) {
  const ovl = $("#modal");
  ovl.innerHTML = `<div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header><h2>${esc(title)}</h2><button class="x" data-m="close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></header>
      <form><div class="dbody">${body}</div><div class="err" hidden></div>
      <footer><button type="button" class="btn2" data-m="close">Cancel</button><button type="submit" class="btn1${danger ? " danger" : ""}">${esc(confirm)}</button></footer></form></div>`;
  ovl.hidden = false;
  const close = () => { ovl.hidden = true; ovl.innerHTML = ""; removeEventListener("keydown", onKey, true); };
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  addEventListener("keydown", onKey, true);
  ovl.onpointerdown = (e) => { if (e.target === ovl) close(); };
  ovl.onclick = (e) => { if (e.target.closest("[data-m='close']")) close(); };
  ovl.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    const btn = ovl.querySelector(".btn1");
    btn.disabled = true;
    try { await onConfirm(ovl); close(); }
    catch (err) { const box = ovl.querySelector(".err"); box.textContent = err.message; box.hidden = false; btn.disabled = false; }
  };
  init?.(ovl);
  (ovl.querySelector("input") || ovl.querySelector(".btn1")).focus();
}
function renamePage(pg) {
  openModal({
    title: "Rename page", confirm: "Rename",
    body: `<input name="name" value="${esc(pg.name)}" spellcheck="false" autocomplete="off">`,
    init: (el) => el.querySelector("input").select(),
    onConfirm: async (el) => {
      const name = el.querySelector("input").value.trim();
      if (!name) throw new Error("Give the page a name");
      if (name !== pg.name) { await pageApi(pg.id, "PUT", { name }); await refreshPages(); }
    },
  });
}
function deletePage(pg) {
  openModal({
    title: "Delete page", confirm: "Delete", danger: true,
    body: `<p>Delete <b>${esc(pg.name)}</b>? Its folder moves to <code>.trash/</code> in the canvas, so you can still recover it.</p>`,
    onConfirm: async () => {
      if (pg.id === PAGE && dirty.size) throw new Error("Save or discard this page's layout changes first");
      await pageApi(pg.id, "DELETE");
      if (pg.id === PAGE) await switchPage("");
      await refreshPages();
      Pill.toast("Page deleted");
    },
  });
}

async function switchPage(id) {
  if (id === PAGE && frames.size) return;
  if (dirty.size) return Pill.shake(); // a blocked leave shakes the bar instead of asking
  closePop();
  for (const f of frames.values()) { if (f.snapUrl) URL.revokeObjectURL(f.snapUrl); f.el.remove(); }
  frames = new Map(); threads = []; selected = null;
  PAGE = id;
  history.replaceState(null, "", id ? `#page=${encodeURIComponent(id)}` : location.pathname);
  await loadState();
  restoreView();
}
function restoreView() {
  const saved = localStorage.getItem(`canvas-view:${NAME}/${PAGE}`);
  if (saved) { pan = JSON.parse(saved); apply(); } else if (frames.size) fitAll(); else { pan = { x: innerWidth / 2, y: innerHeight / 2, k: 1 }; apply(); }
}

// ---------- present ----------
// Present mode shows screens as slides: only the screen presented (or the screens a question shows, side by side) on a
// plain background, live and usable, the rest of the canvas hidden. It runs on the canvas itself, so zoom and pan work
// as there. ← → steps through the screens and a link to another screen goes there. Claude's questions open
// in a sidebar (questions.js). Esc or ✕ Exit puts the canvas back as it was.
let presenting = -1; // index in order() of the screen presented, −1 when not presenting
const PV = { files: [], side: false, was: null }; // was: the tool and the view to go back to
const presentEl = $("#present");
const SIDE_W = 380;
const order = () => [...frames.values()].sort((a, b) => (Math.abs(a.y - b.y) > 200 ? a.y - b.y : a.x - b.x));
// the screen to start from: the selected one, else the one nearest the middle of the view
function nearestScreen() {
  const list = order(), c = toWorld(innerWidth / 2, innerHeight / 2);
  if (!list.length) return -1;
  const i = selected ? list.findIndex((f) => f.file === selected) : -1;
  return i >= 0 ? i : list.map((f, j) => [Math.hypot(f.x + f.w / 2 - c.x, f.y + f.h / 2 - c.y), j]).sort((a, b) => a[0] - b[0])[0][1];
}
function present(i = nearestScreen()) {
  const list = order();
  if (!list.length) return startPresent();
  presentFiles([list[(i + list.length) % list.length].file]);
}
function startPresent() {
  if (presenting >= 0) return;
  PV.was = { tool, pan: { ...pan } };
  presenting = Math.max(0, nearestScreen());
  closePop(); closeMenus(); select(null);
  setTool("interact");
  document.body.classList.add("presenting");
  presentEl.hidden = false;
  renderPins();
  renderQuestions?.();
}
// Show these screens: the view fits them, beside the sidebar when it's open.
function presentFiles(files) {
  startPresent();
  files = files.filter((f) => frames.has(f));
  if (files.length) {
    const i = order().findIndex((f) => f.file === files[0]);
    if (i >= 0) presenting = i;
    PV.files = files;
    layoutSlides();
    fitPresent();
    for (const f of files) focusFrame(frames.get(f));
  }
  renderPresentChrome?.();
}
const presentW = () => innerWidth - (PV.side ? SIDE_W : 0);
// The slide: the screens shown get the class "pres" (everything else is hidden) and sit side by side from where the
// first one is, moved only on screen (a transform: the canvas layout doesn't change, and live pages don't reload).
const SLIDE_GAP = 80;
let slide = null; // { x, y, w, h } of the screens shown, in canvas units
function layoutSlides() {
  for (const f of frames.values()) { f.el.classList.remove("pres"); f.el.style.transform = ""; }
  const fs = presenting >= 0 ? PV.files.map((f) => frames.get(f)).filter(Boolean) : [];
  document.body.classList.toggle("present-multi", fs.length > 1);
  slide = null;
  if (!fs.length) return;
  const x0 = fs[0].x, y0 = fs[0].y;
  let x = x0;
  for (const f of fs) {
    f.el.classList.add("pres");
    f.el.style.transform = `translate(${x - f.x}px,${y0 - f.y}px)`;
    x += f.w + SLIDE_GAP;
  }
  slide = { x: x0, y: y0, w: x - SLIDE_GAP - x0, h: Math.max(...fs.map((f) => f.h)) };
}
function fitPresent() {
  if (slide) fitRect(slide, 1, PV.side ? SIDE_W : 0);
}
// the sidebar takes the right of the window: what's in view moves over so it stays in the middle of what's left
function setSide(open) {
  if (PV.side === open) return;
  PV.side = open;
  pan.x += open ? -SIDE_W / 2 : SIDE_W / 2;
  apply();
}
function stopPresent() {
  if (presenting < 0) return;
  presenting = -1;
  presentEl.hidden = true;
  document.body.classList.remove("presenting", "space");
  spaceDown = false;
  const was = PV.was;
  Object.assign(PV, { files: [], side: false, was: null });
  layoutSlides();
  setTool(was?.tool || "move");
  if (was) { pan = was.pan; apply(); }
  renderPins();
  renderPresentChrome?.();
  renderQuestions?.();
}
$("#presentBtn").addEventListener("click", () => present());
framesEl.addEventListener("click", (e) => {
  const b = e.target.closest(".label .play");
  if (!b) return;
  const f = frames.get(b.closest(".frame").dataset.file);
  present(order().indexOf(f));
});
presentEl.addEventListener("click", (e) => {
  const a = e.target.closest("[data-p]")?.dataset.p;
  if (a === "close") stopPresent();
  else if (a === "in") zoomAt(pan.k * 1.25, presentW() / 2, innerHeight / 2);
  else if (a === "out") zoomAt(pan.k / 1.25, presentW() / 2, innerHeight / 2);
  else if (a === "fit") fitPresent();
  else if (a) questionAction?.(a);
});
// a URL inside the canvas → the frame on this page it shows (or null)
function frameForHref(href) {
  if (!href) return null;
  try {
    const u = new URL(href, location.href);
    if (u.origin !== location.origin) return null;
    const p = decodeURIComponent(u.pathname).replace(/^\//, "");
    const file = PAGE ? (p.startsWith(`${PAGE}/`) ? p.slice(PAGE.length + 1) : null) : p;
    return (file && frames.get(file)) || null;
  } catch { return null; }
}
// Present-mode keys, from the window or from inside a screen. True when it used the key.
function presentKeys(e) {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && questionKeys?.(e)) { e.preventDefault(); return true; } // Next, even while typing a note
  if (e.target?.matches?.("textarea, input, select, [contenteditable], [contenteditable] *")) { // typing: only Esc, to stop typing
    if (e.key === "Escape") { e.target.blur(); e.preventDefault(); return true; }
    return false;
  }
  const k = e.key;
  if (e.code === "Space") { if (!spaceDown) { spaceDown = true; document.body.classList.add("space"); } }
  else if (k === "Escape") stopPresent();
  else if ((e.ctrlKey || e.metaKey) && (k === "=" || k === "+")) zoomAt(pan.k * 1.25);
  else if ((e.ctrlKey || e.metaKey) && k === "-") zoomAt(pan.k / 1.25);
  else if ((e.ctrlKey || e.metaKey) && k === "0") zoomAt(1);
  else if (e.ctrlKey || e.metaKey || e.altKey) return false;
  else if (e.shiftKey && e.code === "Digit1") fitPresent();
  else if (e.shiftKey && e.code === "Digit0") zoomAt(1);
  else if (k === "+" || k === "=") zoomAt(pan.k * 1.25);
  else if (k === "-") zoomAt(pan.k / 1.25);
  else if (questionKeys?.(e)) {}
  else if (k === "ArrowRight" || k === "PageDown") present(presenting + 1);
  else if (k === "ArrowLeft" || k === "PageUp") present(presenting - 1);
  else return false;
  e.preventDefault();
  return true;
}
