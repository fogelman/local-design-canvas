// Deep links for the CLI: the viewer's own viewer/js/links.js (a classic browser script), run here as a function, so
// `canvas link` and `canvas open --frame/--section` write exactly the links the viewer reads.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { LAYOUT, htmlFiles, pageDir, pages, readJSON } from "./store.mjs";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "viewer", "js", "links.js");
const NAMES = ["parseHash", "linkHash", "findFrame", "findSection", "sectionRect", "viewFor"];
const fns = vm.compileFunction(`${fs.readFileSync(FILE, "utf8")}\nreturn { ${NAMES.join(", ")} };`, [], { filename: FILE })();
export const { parseHash, linkHash, findFrame, findSection, sectionRect, viewFor } = fns;

// The page a --page value names: its folder (id) or its name, in any case.
export function findPage(dir, want) {
  if (!want) return "";
  const list = pages(dir), w = String(want).toLowerCase();
  const pg = list.find((p) => p.id === want) || list.find((p) => p.id.toLowerCase() === w || p.name.toLowerCase() === w);
  if (!pg) throw new Error(`no page "${want}" in ${dir} (pages: ${list.map((p) => p.id || `"" (${p.name})`).join(", ")})`);
  return pg.id;
}

// The hash for a frame or section of a page. `target` may be either (a frame first); `frame`/`section` say which.
// Throws, listing what there is, when nothing matches.
export function deepLink(dir, page, { target, frame, section }) {
  const pd = pageDir(dir, page);
  const sections = readJSON(path.join(pd, LAYOUT), {}).sections || [];
  const where = page ? `page "${page}"` : "the first page";
  if (frame || (target && !section)) {
    const file = findFrame(htmlFiles(pd), frame || target);
    if (file) return linkHash({ page, frame: file });
    if (frame) throw new Error(`no frame "${frame}" on ${where}`);
  }
  const i = findSection(sections, section || target);
  if (i >= 0) return linkHash({ page, section: sections[i].title });
  const titles = sections.map((s, j) => `  ${j + 1}. ${s.title}`).join("\n");
  throw new Error(`no ${section ? "section" : "frame or section"} "${section || target}" on ${where}${titles ? `\nsections:\n${titles}` : " (it has no sections)"}`);
}
