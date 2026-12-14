// Deep links for the CLI: the viewer's own viewer/js/links.js (a classic browser script), run here as a function, so
// `canvas link` and `canvas open --frame/--section` write exactly the links the viewer reads.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { LAYOUT, htmlFiles, pageDir, pages, readJSON, threadsOf } from "./store.mjs";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "viewer", "js", "links.js");
const NAMES = ["parseHash", "threadRef", "linkHash", "findFrame", "findSection", "sectionRect", "viewFor", "dsRef", "dsMatches"];
const fns = vm.compileFunction(`${fs.readFileSync(FILE, "utf8")}\nreturn { ${NAMES.join(", ")} };`, [], { filename: FILE })();
export const { parseHash, threadRef, linkHash, findFrame, findSection, sectionRect, viewFor, dsRef, dsMatches } = fns;

// The page a --page value names: its folder (id) or its name, in any case.
export function findPage(dir, want) {
  if (!want) return "";
  const list = pages(dir), w = String(want).toLowerCase();
  const pg = list.find((p) => p.id === want) || list.find((p) => p.id.toLowerCase() === w || p.name.toLowerCase() === w);
  if (!pg) throw new Error(`no page "${want}" in ${dir} (pages: ${list.map((p) => p.id || `"" (${p.name})`).join(", ")})`);
  return pg.id;
}

// The hash for a thread, a frame (and an element in it) or a section of a page. `target` may be any of them: a thread
// id ("c12", "m/c2") when there's such a thread, else a frame, else a section; `thread`/`frame`/`section` say which.
// `el` is an element of the frame: a comment anchor (data-cid, checked in the file), a component path, an id or a
// selector. Throws, listing what there is, when nothing matches.
export function deepLink(dir, page, { target, frame, section, thread, el }) {
  const ref = thread || (!frame && !section && !el && /^(?:[^/]+\/)?c\d+$/.test(target || "") ? target : "");
  if (ref) {
    const t = threadRef(ref), pg = t.page ? findPage(dir, t.page) : page;
    if (threadsOf(pageDir(dir, pg)).threads.some((x) => x.id === t.id)) return linkHash({ page: pg, thread: t.id });
    if (thread) throw new Error(`no thread "${thread}" on ${pg ? `page "${pg}"` : "the first page"}`);
  }
  const pd = pageDir(dir, page);
  const sections = readJSON(path.join(pd, LAYOUT), {}).sections || [];
  const where = page ? `page "${page}"` : "the first page";
  if (frame || el || (target && !section)) {
    const file = findFrame(htmlFiles(pd), frame || target);
    if (file && el && /^[ce]\d+$/.test(el) && !fs.readFileSync(path.join(pd, file), "utf8").includes(`data-cid="${el}"`)) throw new Error(`no element "${el}" in ${file} (no data-cid="${el}" in the file)`);
    if (file) return linkHash({ page, frame: file, el });
    if (frame || el) throw new Error(`no frame "${frame || target}" on ${where}`);
  }
  const i = findSection(sections, section || target);
  if (i >= 0) return linkHash({ page, section: sections[i].title });
  const titles = sections.map((s, j) => `  ${j + 1}. ${s.title}`).join("\n");
  throw new Error(`no ${section ? "section" : "frame or section"} "${section || target}" on ${where}${titles ? `\nsections:\n${titles}` : " (it has no sections)"}`);
}
