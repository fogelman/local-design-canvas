// Deep links from the command line: `canvas link` (the running server's URL, on a frame or section) and
// `canvas open --frame/--section`.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { canvas, cleanup, makeCanvas, page, startServer } from "../helpers.mjs";

const layout = (sections) => ({ frames: { "a.html": { x: 0, y: 110 }, "b.html": { x: 1400, y: 110 } }, sections });
const files = () => ({
  "a.html": page("A", `<button data-cid="e1">Go</button>`), "b.html": page("B"),
  "comments.json": { threads: [{ id: "c1", frame: "a.html", sel: "button", status: "open", msgs: [{ by: "Ana", at: "", body: "x" }] }] },
  "m/comments.json": { threads: [{ id: "c2", frame: "c.html", sel: "p", status: "open", msgs: [{ by: "Ana", at: "", body: "y" }] }] },
  "canvas.json": layout([{ title: "Inbox flows", x: 0, y: 0 }, { title: "Settings", x: 0, y: 1100 }]),
  "m/c.html": page("C"), "m/canvas.json": { name: "Mobile", frames: {}, sections: [{ title: "Checkout: pay", x: 0, y: 0 }] },
});

test("link prints the running server's URL with the frame or section; open --frame/--section prints the same", async () => {
  const runtime = makeCanvas(), env = { XDG_RUNTIME_DIR: runtime }, dir = makeCanvas(files());
  let srv, opened;
  try {
    const idle = canvas(["link", "a", "--dir", dir], { env });
    assert.equal(idle.code, 1);
    assert.match(idle.err, /isn't being served[\s\S]*canvas open/);

    srv = await startServer(dir, { env });
    const link = (...args) => canvas(["link", ...args, "--dir", dir], { env });
    assert.equal(link("a").out, `${srv.url}#frame=a.html`);
    assert.equal(link("b.html").out, `${srv.url}#frame=b.html`);
    assert.equal(link("inbox").out, `${srv.url}#section=Inbox%20flows`, "a section by the start of its title");
    assert.equal(link("2").out, `${srv.url}#section=Settings`, "or by its number");
    assert.equal(link("c", "--page", "m").out, `${srv.url}#page=m&frame=c.html`);
    assert.equal(link("checkout", "--page", "Mobile").out, `${srv.url}#page=m&section=Checkout%3A%20pay`, "a page by its name");
    assert.equal(canvas(["link", "c", "--dir", path.join(dir, "m")], { env }).out, `${srv.url}#page=m&frame=c.html`, "--dir may be a page folder");

    assert.equal(link("c1").out, `${srv.url}#thread=c1`, "a thread");
    assert.equal(link("m/c2").out, `${srv.url}#page=m&thread=c2`, "a thread on another page, as comments print it");
    assert.equal(link("c2", "--page", "m").out, `${srv.url}#page=m&thread=c2`);
    assert.equal(link("a", "--el", "e1").out, `${srv.url}#frame=a.html&el=e1`, "an element by its anchor");
    assert.equal(link("a", "--el", "molecules/dropzone#1").out, `${srv.url}#frame=a.html&el=molecules%2Fdropzone%231`);
    assert.match(link("a", "--el", "e9").err, /no element "e9" in a\.html/, "an anchor that isn't in the file");
    assert.match(link("zz", "--el", "e1").err, /no frame "zz"/);

    const none = link("nope");
    assert.equal(none.code, 1);
    assert.match(none.err, /no frame or section "nope" on the first page\nsections:\n {2}1\. Inbox flows\n {2}2\. Settings/);
    assert.match(link("a", "--page", "zz").err, /no page "zz"/);
    assert.equal(canvas(["link", "--dir", dir], { env }).code, 1, "needs a target");

    opened = await startServer(dir, { env, args: ["--section", "settings"] });
    assert.match(opened.out, new RegExp(`${opened.url}#section=Settings\\n`), opened.out);
    const thread = await startServer(dir, { env, args: ["--thread", "m/c2"] });
    thread.stop();
    assert.match(thread.out, new RegExp(`${thread.url}#page=m&thread=c2\\n`), thread.out);
    assert.match(canvas(["open", dir, "--no-open", "--el", "e1"], { env }).err, /usage/, "--el goes with --frame");
    const bad = canvas(["open", dir, "--no-open", "--frame", "nope"], { env });
    assert.equal(bad.code, 1);
    assert.match(bad.err, /no frame "nope"/);
  } finally { srv?.stop(); opened?.stop(); for (const d of [runtime, dir]) cleanup(d); }
});
