// Deep links: #page=<page>&frame=<file>[&el=<anchor>], #page=<page>&section=<title or n>, or #page=<page>&thread=<id>.
// Pure functions, shared by the viewer (a classic script, loaded before core.js) and by the CLI and tests (src/links.mjs
// runs this same file), so both read and write links the same way.

// "#page=a&frame=b.html" → { page, frame, el, section, thread } ("" for what's missing). Unknown keys are ignored.
// A thread may carry its page as comments print it ("m/c2"), and a bare number is a thread's ("166" → "c166").
function parseHash(hash) {
  const out = { page: "", frame: "", el: "", section: "", thread: "" };
  for (const part of String(hash || "").replace(/^#/, "").split("&")) {
    const i = part.indexOf("="), key = part.slice(0, i);
    if (i < 0 || !Object.hasOwn(out, key)) continue;
    const v = part.slice(i + 1);
    try { out[key] = decodeURIComponent(v); } catch { out[key] = v; } // a stray % in a hand-typed link
  }
  if (out.thread) { const t = threadRef(out.thread); out.thread = t.id; if (t.page) out.page = t.page; }
  return out;
}
// "m/c2" → { page: "m", id: "c2" }; "c2" and "2" → { page: "", id: "c2" }
function threadRef(s) {
  const v = String(s ?? "").trim(), i = v.lastIndexOf("/"), id = v.slice(i + 1);
  return { page: i < 0 ? "" : v.slice(0, i), id: /^\d+$/.test(id) ? `c${id}` : id };
}
// { page, frame, el, section, thread } → "#page=…&frame=…" ("" when there's nothing to say: the first page, nowhere in it)
function linkHash({ page = "", frame = "", el = "", section = "", thread = "" } = {}) {
  const parts = Object.entries({ page, frame, el, section, thread }).filter(([, v]) => v !== "" && v != null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return parts.length ? `#${parts.join("&")}` : "";
}

// The frame file a link names: exact, or without ".html", in any case, or by its short id, the start of the name up to
// a "-" ("log-r1" for log-r1-rotas.html) when only one file starts so. null when there's none.
function findFrame(files, name) {
  const want = String(name || "").trim();
  if (!want) return null;
  const full = /\.html$/i.test(want) ? want : `${want}.html`;
  const named = files.find((f) => f === want || f === full) || files.find((f) => f.toLowerCase() === full.toLowerCase());
  if (named) return named;
  const id = `${want.replace(/\.html$/i, "").toLowerCase()}-`;
  const byId = files.filter((f) => f.toLowerCase().startsWith(id));
  return byId.length === 1 ? byId[0] : null;
}

// The section a link names, as its index in the sections list, or -1: its title (case-insensitive), then its number
// (1 = the first in canvas.json), then the first title that starts with it.
function findSection(sections, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return -1;
  const titles = sections.map((s) => String(s.title || "").trim().toLowerCase());
  const exact = titles.indexOf(q);
  if (exact >= 0) return exact;
  if (/^\d+$/.test(q)) return +q >= 1 && +q <= sections.length ? +q - 1 : -1;
  return titles.findIndex((t) => t.startsWith(q));
}

// The area of section i: its title and the frames of its row, as { x, y, w, h } in canvas units. A row's frames sit
// below its title (y is the title's bottom edge) and above the next title down; titles side by side on the same y
// split that band at the next title to the right.
function sectionRect(sections, i, frames) {
  const s = sections[i];
  const bottom = Math.min(Infinity, ...sections.filter((o) => o.y > s.y).map((o) => o.y));
  const end = Math.min(Infinity, ...sections.filter((o) => o !== s && Math.abs(o.y - s.y) < 1 && o.x > s.x).map((o) => o.x));
  const row = frames.filter((f) => f.y >= s.y && f.y < bottom && f.x < end && f.x + f.w > s.x);
  const top = s.y - (s.sub ? 140 : 100); // the title block grows upward from y
  const x = Math.min(s.x, ...row.map((f) => f.x));
  const right = Math.max(s.x + 1200, ...row.map((f) => f.x + f.w)); // an empty row: about a title's width
  const low = Math.max(s.y + 300, ...row.map((f) => f.y + f.h));
  return { x, y: top, w: right - x, h: low - top };
}

// The view { x, y, k } that shows rect r in a vw × vh window at a zoom between min and max: centred when it fits,
// otherwise its start (left, top) kept in view, clear of the toolbars.
function viewFor(r, vw, vh, min = 0.03, max = 1) {
  const room = { w: vw - 160, h: vh - 180 };
  const k = Math.min(max, Math.max(min, Math.min(room.w / r.w, room.h / r.h)));
  const x = r.w * k <= room.w ? (vw - r.w * k) / 2 - r.x * k : 80 - r.x * k;
  const y = r.h * k <= room.h ? (vh - r.h * k) / 2 - r.y * k + 10 : 90 - r.y * k;
  return { x, y, k };
}

// A component as comments print it, "organisms/modal-shell › molecules/dropzone#1" (outermost first; # = which use
// of the innermost in the page, 1 when left out) → { chain, nth }, or null when it isn't one ("c12", "#id", "div > p").
function dsRef(s) {
  const steps = String(s ?? "").split("›").map((x) => x.trim());
  const m = steps.pop().match(/^(.*?)(?:#(\d+))?$/);
  const chain = [...steps, m[1]];
  return chain.every((c) => /^[\w-]+(\/[\w-]+)+$/.test(c)) && +(m[2] || 1) >= 1 ? { chain, nth: +(m[2] || 1) } : null;
}
// Does a component's full path (as dsPath() gives it) match what a link names: the same use of the same innermost
// component, inside at least the components the link lists? "molecules/dropzone#1" matches
// "organisms/modal-shell › molecules/dropzone#1".
function dsMatches(path, want) {
  const p = dsRef(path), w = dsRef(want);
  if (!p || !w || p.nth !== w.nth || w.chain.length > p.chain.length) return false;
  return w.chain.every((c, i) => c === p.chain[p.chain.length - w.chain.length + i]);
}
