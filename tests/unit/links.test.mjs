// Deep links (viewer/js/links.js, shared with the CLI through src/links.mjs): the address format, which frame or
// section a link names, and the view it opens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHash, linkHash, findFrame, findSection, sectionRect, viewFor } from "../../src/links.mjs";

test("parseHash reads page, frame and section, decoded; anything else is ignored", () => {
  assert.deepEqual(parseHash(""), { page: "", frame: "", section: "" });
  assert.deepEqual(parseHash("#page=02b-logistica"), { page: "02b-logistica", frame: "", section: "" });
  assert.deepEqual(parseHash("#page=02b-logistica&frame=log-r1-rotas.html"), { page: "02b-logistica", frame: "log-r1-rotas.html", section: "" });
  assert.deepEqual(parseHash("page=a&section=Rotas%3A%20as%20rotas%20do%20dia&x=1&live"), { page: "a", frame: "", section: "Rotas: as rotas do dia" });
  assert.equal(parseHash("#section=100%").section, "100%", "a stray % (hand-typed) is kept as is");
  assert.equal(parseHash("#frame=a.html&frame=b.html").frame, "b.html");
});

test("linkHash writes what parseHash reads, and nothing for the first page with no target", () => {
  assert.equal(linkHash({}), "");
  assert.equal(linkHash({ page: "" }), "");
  assert.equal(linkHash({ page: "m" }), "#page=m");
  assert.equal(linkHash({ frame: "a.html" }), "#frame=a.html");
  assert.equal(linkHash({ page: "02b", section: "Rotas: as rotas & dia" }), "#page=02b&section=Rotas%3A%20as%20rotas%20%26%20dia");
  for (const to of [{ page: "p q", frame: "x+y.html", section: "" }, { page: "", frame: "", section: "A & B = C #1" }]) {
    assert.deepEqual(parseHash(linkHash(to)), to);
  }
});

test("findFrame: the exact file, or the name without .html, in any case", () => {
  const files = ["inbox.html", "log-r1-rotas.html", "Ticket.html"];
  assert.equal(findFrame(files, "log-r1-rotas.html"), "log-r1-rotas.html");
  assert.equal(findFrame(files, "log-r1-rotas"), "log-r1-rotas.html");
  assert.equal(findFrame(files, "ticket"), "Ticket.html");
  assert.equal(findFrame(files, "INBOX.HTML"), "inbox.html");
  assert.equal(findFrame(files, "log-r"), null, "no partial names: only a whole short id (up to a dash)");
  assert.equal(findFrame(files, ""), null);
});

test("findSection: exact title in any case first, then a number (1-based), then a prefix", () => {
  const sections = [{ title: "Rotas: planejar e publicar" }, { title: "Rotas" }, { title: "Rotas: as rotas do dia" }, { title: "2024" }];
  assert.equal(findSection(sections, "rotas"), 1, "an exact title beats titles that start with it");
  assert.equal(findSection(sections, "ROTAS: AS ROTAS DO DIA"), 2);
  assert.equal(findSection(sections, "  Rotas: as  "), 2, "a prefix, trimmed");
  assert.equal(findSection(sections, "Rotas:"), 0, "the first title that starts with it");
  assert.equal(findSection(sections, "1"), 0);
  assert.equal(findSection(sections, "3"), 2);
  assert.equal(findSection(sections, "2024"), 3, "a title that is a number matches as a title first");
  assert.equal(findSection(sections, "9"), -1);
  assert.equal(findSection(sections, "0"), -1);
  assert.equal(findSection(sections, "Escala"), -1);
  assert.equal(findSection(sections, ""), -1);
  assert.equal(findSection([], "x"), -1);
});

test("sectionRect: the title and its row's frames, down to the next title; titles side by side split the band", () => {
  const sections = [{ title: "A", x: 0, y: 0 }, { title: "B", x: 0, y: 1000, sub: "sub" }, { title: "C", x: 3000, y: 1000 }];
  const frames = [
    { x: 0, y: 110, w: 1280, h: 800 }, { x: 1400, y: 110, w: 390, h: 844 }, // row A
    { x: 0, y: 1110, w: 1280, h: 800 }, { x: 1400, y: 1110, w: 1280, h: 800 }, // row B
    { x: 3000, y: 1110, w: 390, h: 844 }, // row C, beside B
  ];
  assert.deepEqual(sectionRect(sections, 0, frames), { x: 0, y: -100, w: 1790, h: 1054 });
  assert.deepEqual(sectionRect(sections, 1, frames), { x: 0, y: 860, w: 2680, h: 1050 }, "a subtitle makes the title block taller");
  assert.deepEqual(sectionRect(sections, 2, frames), { x: 3000, y: 900, w: 1200, h: 1054 }, "an empty-looking right edge is at least a title wide");
  assert.deepEqual(sectionRect([{ title: "Empty", x: 50, y: 50 }], 0, []), { x: 50, y: -50, w: 1200, h: 400 });
});

test("viewFor: centred at the largest zoom that fits, capped; too big for the minimum zoom, its start stays in view", () => {
  // 1280 × 800 in a 1440 × 900 window: fits at 0.9, centred
  assert.deepEqual(viewFor({ x: 0, y: 0, w: 1280, h: 800 }, 1440, 900, 0.5, 1), { x: 144, y: 100, k: 0.9 });
  // small: never zoomed past max
  assert.equal(viewFor({ x: 0, y: 0, w: 100, h: 100 }, 1440, 900, 0.5, 1).k, 1);
  // a row far wider than the window: held at the minimum, its left edge (the title) 80px in, vertically centred
  const wide = viewFor({ x: 0, y: -100, w: 14000, h: 1000 }, 1440, 900, 0.2, 1);
  assert.equal(wide.k, 0.2);
  assert.equal(wide.x, 80);
  assert.equal(wide.y, (900 - 200) / 2 + 20 + 10);
  // a tall screen: held at the minimum, its top under the toolbar
  const tall = viewFor({ x: 100, y: 500, w: 390, h: 4000 }, 1440, 900, 0.5, 1);
  assert.deepEqual(tall, { x: (1440 - 195) / 2 - 50, y: 90 - 250, k: 0.5 });
});

test("findFrame: a frame by its short id, the start of its name up to a dash, when it is the only one", () => {
  const files = ["log-r1-rotas.html", "log-r1b-rotas-vazias.html", "nav-g1-calendario-dia.html", "nav-g1-x.html"];
  assert.equal(findFrame(files, "log-r1"), "log-r1-rotas.html");
  assert.equal(findFrame(files, "LOG-R1B"), "log-r1b-rotas-vazias.html");
  assert.equal(findFrame(files, "nav-g1"), null); // two frames start with nav-g1-
  assert.equal(findFrame(files, "log-r"), null); // not a whole id
});
