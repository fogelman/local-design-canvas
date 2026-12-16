// Claude's questions (`canvas ask`): the card on the element, the "Claude has N questions" pill, the Questions tab,
// the sidebar in present mode, and links straight to a question (?id=q4 or ?external-id=…).
// A question waits for the person until it's answered; the answer goes to Claude through the comment queue, and
// once Claude has it the question is closed and leaves the canvas.
const isQ = (t) => t?.kind === "question";
const sentQ = (t) => isQ(t) && t.status === "open" && !!t.msgs.at(-1)?.claude; // answered, Claude doesn't have it yet
const unanswered = (t) => isQ(t) && t.status === "open" && !t.msgs.at(-1)?.claude;
const qnum = (t) => +String(t.id).slice(1) || 0;
const pageQuestions = () => threads.filter(unanswered).sort((a, b) => qnum(a) - qnum(b));

// What the person picked and hasn't sent yet, per question: { options: [indexes], note }. Kept per page in the browser, so a
// pick survives closing the card, leaving present mode or a reload.
let picks = null, picksKey = "";
function pickMap() {
  const key = `canvas-picks:${CANVAS_ID}/${PAGE}`;
  if (picksKey !== key) { picksKey = key; try { picks = new Map(JSON.parse(localStorage.getItem(key)) || []); } catch { picks = new Map(); } }
  return picks;
}
function savePicks() {
  const m = pickMap();
  for (const id of m.keys()) if (!threads.some((t) => t.id === id && unanswered(t))) m.delete(id); // sent or gone
  localStorage.setItem(picksKey, JSON.stringify([...m]));
}
function pickOf(id) {
  const p = pickMap().get(id) || {};
  return p.option != null && !p.options ? { ...p, options: [p.option] } : p; // kept by an older version
}
const hasPick = (id) => { const p = pickOf(id); return !!p.options?.length || !!p.note?.trim(); };
function setPick(id, change) {
  const m = pickMap(), p = { ...pickOf(id), ...change };
  delete p.option;
  if (!p.options?.length && !p.note) m.delete(id); else m.set(id, p);
  savePicks();
}
// Clicking an option picks it; clicking it again unpicks it. A one-answer question keeps one pick, a multiple-choice
// one (--multi) any number.
function togglePick(t, i) {
  if (!t?.options?.[i]) return;
  const now = pickOf(t.id).options || [], on = now.includes(i);
  setPick(t.id, { options: on ? now.filter((x) => x !== i) : t.multi ? [...now, i].sort((a, b) => a - b) : [i] });
}
// the options of an answer already sent (older answers carry one option)
const sentOptions = (m) => m?.answer ? (m.answer.options || [m.answer.option]) : [];

// ---------- the question, as the card and the sidebar both show it ----------
function questionHTML(t, { numbers = true } = {}) {
  const p = pickOf(t.id), sent = sentQ(t) ? t.msgs.at(-1) : null;
  const chosen = p.options || (p.note != null ? [] : sentOptions(sent));
  const opts = (t.options || []).map((o, i) => `<button type="button" class="opt${t.multi ? " multi" : ""}${chosen.includes(i) ? " on" : ""}" data-o="${i}" aria-pressed="${chosen.includes(i)}">
      <span class="r"></span><span class="ot"><span class="ol">${esc(o.label)}${t.recommend === i ? `<span class="rec">Recommended</span>` : ""}</span>
      ${o.desc ? `<span class="od">${esc(o.desc)}</span>` : ""}</span>${numbers && i < 9 ? `<kbd>${i + 1}</kbd>` : ""}</button>`).join("");
  const note = p.note ?? (p.options ? "" : sent?.body) ?? "";
  return `<div class="qtext">${esc(t.msgs[0]?.body)}</div>${t.multi && opts ? `<div class="qhint">Pick any</div>` : ""}${opts ? `<div class="opts">${opts}</div>` : ""}
    <textarea class="qnote" rows="1" placeholder="${t.options?.length ? "Other, or a note for Claude…" : "Your answer…"}">${esc(note)}</textarea>
    ${sent ? `<div class="qsent">Sent to Claude${queueState(t) === "working" ? " · Claude has it" : ""}. Pick again to change it.</div>` : ""}`;
}
const growNote = (ta) => { if (ta) { ta.style.height = "auto"; ta.style.height = `${ta.scrollHeight}px`; } };

// ---------- the card (in the comment popover) ----------
function renderQuestionCard(t) {
  const key = `q:${t.id}`, same = !pop.hidden && pop.dataset.for === key;
  const ta0 = pop.querySelector(".qnote"), keep = same && ta0 && document.activeElement === ta0 ? { start: ta0.selectionStart, end: ta0.selectionEnd } : null;
  const all = pageQuestions(), i = all.findIndex((x) => x.id === t.id);
  pop.dataset.for = key; pop.dataset.kind = "question";
  pop.innerHTML = `<div class="qcard">
    <div class="by">${avatar("Claude")}<b>Claude</b><span class="at">asks${i >= 0 && all.length > 1 ? ` · ${i + 1} of ${all.length}` : ""}</span>
      <span class="acts"><button type="button" class="qpres" data-q="present" title="Answer in present mode">
        <svg viewBox="0 0 24 24"><path d="M8 5.5v13l10-6.5z"/></svg>Present${all.length > 1 ? " all" : ""}</button>
      <button type="button" data-q="close" title="Close (Esc)"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span></div>
    ${questionHTML(t)}
    <div class="qfoot"><span class="grow"></span><button type="button" class="btn2" data-q="later">Later</button>
      <button type="button" class="qsend" data-q="send" ${hasPick(t.id) ? "" : "disabled"}>Answer</button></div></div>`;
  pop.hidden = false;
  const ta = pop.querySelector(".qnote");
  growNote(ta);
  if (keep) { ta.focus(); ta.setSelectionRange(keep.start, keep.end); }
  placePop();
}
pop.addEventListener("click", (e) => {
  if (pop.dataset.kind !== "question") return;
  const id = openThread, o = e.target.closest("[data-o]"), a = e.target.closest("[data-q]")?.dataset.q;
  if (o) { togglePick(threads.find((x) => x.id === id), +o.dataset.o); return renderPop(); }
  if (a === "close" || a === "later") return closePop();
  if (a === "present") { closePop(); return presentQuestions(id); }
  if (a === "send") sendAnswers([id]);
});
pop.addEventListener("input", (e) => {
  if (pop.dataset.kind !== "question" || !e.target.matches(".qnote")) return;
  setPick(openThread, { note: e.target.value });
  growNote(e.target);
  pop.querySelector("[data-q='send']").disabled = !hasPick(openThread);
});
// the card's keys (comments.js hands them over): 1–9 pick, Enter sends, Esc closes
function questionCardKey(e) {
  const typing = e.target.matches?.(".qnote");
  if (e.key === "Escape") return closePop();
  if (e.key === "Enter" && !e.shiftKey && (typing || !e.target.closest("button"))) { e.preventDefault(); if (hasPick(openThread)) sendAnswers([openThread]); return; }
  if (!typing && /^[1-9]$/.test(e.key)) {
    const t = threads.find((x) => x.id === openThread);
    if (t?.options?.[+e.key - 1]) { togglePick(t, +e.key - 1); renderPop(); }
  }
}

// ---------- sending ----------
let sendingAnswers = false;
async function sendAnswers(ids, skipped = false) {
  // skipped: the ones without an answer go as skipped (Claude decides); otherwise only the answered ones are sent
  const skip = skipped ? ids.filter((id) => !hasPick(id)) : [];
  ids = ids.filter(hasPick);
  if ((!ids.length && !skip.length) || sendingAnswers) return false;
  sendingAnswers = true;
  try {
    await api("/_api/answers", { by: ME, answers: [...ids.map((id) => ({ id, options: pickOf(id).options || [], note: pickOf(id).note || "" })), ...skip.map((id) => ({ id, skipped: true }))] });
    for (const id of ids) pickMap().delete(id);
    Pill.toast(!ids.length ? "Sent to Claude: you skipped, Claude decides" : ids.length === 1 ? "Answer sent to Claude" : `${ids.length} answers sent to Claude`);
    if (ids.includes(openThread)) closePop();
    await loadThreads();
    return true;
  } catch (err) {
    Pill.toast(`Couldn't send: ${err.message}`); // the picks stay, so nothing is lost
    return false;
  } finally {
    sendingAnswers = false;
    savePicks();
    renderPresentChrome();
  }
}

// ---------- on the canvas: the pill, the tab title, the Questions tab ----------
function renderQuestions() {
  const n = pageQuestions().length;
  document.title = n ? `(${n}) Claude asks · ${BASE_TITLE}` : BASE_TITLE;
  const asks = $("#asks");
  asks.hidden = !n || presenting >= 0;
  asks.querySelector(".t").textContent = n === 1 ? "Claude has a question" : `Claude has ${n} questions`;
  const open = threads.filter((t) => isQ(t) && t.status === "open").length;
  $("#qTab").hidden = !open;
  $("#qCount").textContent = n || "";
  if (!open && panelFilter === "questions") { panelFilter = "open"; document.querySelectorAll(".ptabs button").forEach((x) => x.classList.toggle("on", x.dataset.f === "open")); renderPanel(); }
  renderPresentChrome();
}
$("#asks").addEventListener("click", (e) => {
  const a = e.target.closest("[data-a]")?.dataset.a, first = pageQuestions()[0];
  if (!first) return;
  if (a === "show") first.frame ? openThreadById(first.id, true) : presentQuestions(first.id);
  if (a === "present") presentQuestions(first.id);
});
function renderQuestionList() {
  const list = threads.filter((t) => isQ(t) && t.status === "open").sort((a, b) => qnum(a) - qnum(b));
  $("#plist").innerHTML = list.length ? list.map((t) => `<div class="pitem${openThread === t.id ? " on" : ""}" data-id="${t.id}">
      <div class="where">${esc([t.frame && frames.get(t.frame)?.title || t.frame, t.ext].filter(Boolean).join(" · ") || "Canvas")}</div>
      <div class="first">${unanswered(t) ? `<span class="qdot"></span>` : ""}${esc(t.msgs[0]?.body)}</div>
      ${sentQ(t) ? `<div class="n"><span class="mention ${queueState(t)}">Sent to Claude</span></div>` : ""}</div>`).join("")
    : `<div class="empty">No questions from Claude</div>`;
}

// ---------- present mode: the sidebar ----------
// One question at a time. Back returns to the one before (its answer kept). Skip leaves it unanswered (for later) and goes on; Next goes on with the answer; on the last
// question Submit sends every answer at once (skipping the last one submits too). Questions skipped stay waiting.
// The sidebar never closes by itself: only its ✕ (or Q) closes it.
let currentQ = null; // id of the question the sidebar shows
const sideList = () => pageQuestions();
function presentQuestions(id) {
  const list = sideList();
  if (!list.length) return;
  currentQ = list.some((t) => t.id === id) ? id : list[0].id;
  startPresent();
  setSide(true);
  showQuestion();
}
// A question about screens shows them: the ones Claude named (--show), else its own. Others keep the slide that's
// showing, or start on the screen nearest the middle of the view: a slide is never empty.
function showQuestion() {
  const t = currentQ === REVIEW ? null : threads.find((x) => x.id === currentQ);
  const files = (t?.show?.length ? t.show : t?.frame ? [t.frame] : []).filter((f) => frames.has(f));
  if (files.length && files.join("|") !== PV.files.join("|")) presentFiles(files);
  else if (!PV.files.length) present(presenting);
  renderPresentChrome();
}
// With two questions or more, the last step is a review: every question with its answer (or "Skipped"), to check and
// go back to before sending; it's the only place that sends. With one question, Submit is on the question. Submit always
// works: what's skipped goes to Claude as skipped (no answer, Claude decides), so nothing is left hanging.
const REVIEW = "review";
const hasReview = () => sideList().length > 1;
function stepQuestion(d) {
  const list = sideList();
  if (!list.length) return;
  const i = currentQ === REVIEW ? list.length : list.findIndex((t) => t.id === currentQ), j = i + d;
  currentQ = j >= list.length && hasReview() ? REVIEW : list[Math.min(list.length - 1, Math.max(0, j))].id;
  showQuestion();
}
const isLastQ = () => sideList().at(-1)?.id === currentQ;
const answeredCount = () => sideList().filter((x) => hasPick(x.id)).length;
function skipQuestion() {
  if (!currentQ || currentQ === REVIEW) return;
  setPick(currentQ, { options: [], note: "" });
  if (!isLastQ() || hasReview()) return stepQuestion(1);
  renderPresentChrome(); // the only question: it stays, with Submit to send it as skipped
}
function nextQuestion() {
  if (currentQ === REVIEW || (isLastQ() && !hasReview())) return submitAnswers();
  if (hasPick(currentQ)) stepQuestion(1);
}
async function submitAnswers() {
  if (await sendAnswers(sideList().map((t) => t.id), true)) { currentQ = null; showQuestion(); } // what's left (skipped) starts over
}
// the answer as the review shows it
function answerText(t) {
  const p = pickOf(t.id), labels = (p.options || []).map((i) => t.options?.[i]?.label).filter(Boolean);
  return [labels.join(", "), p.note?.trim()].filter(Boolean).join(" · ");
}
function reviewHTML() {
  return `<div class="qtext">Review your answers</div><div class="qrev">${sideList().map((t, i) => {
    const a = answerText(t);
    return `<button type="button" class="qri" data-go="${t.id}"><span class="qrn">${i + 1}</span><span class="ot"><span class="ol">${esc(t.msgs[0]?.body)}</span>
      <span class="od${a ? "" : " skipped"}">${a ? esc(a) : "Skipped"}</span></span></button>`;
  }).join("")}</div>`;
}
// The sidebar, the button that opens it (with a dot while questions wait) and the footer. Runs whenever questions or
// picks change.
function renderPresentChrome() {
  const side = presentEl.querySelector(".pside"), list = sideList(), btn = presentEl.querySelector(".bar [data-p='side']");
  presentEl.classList.toggle("has-q", list.length > 0 || PV.side);
  btn.classList.toggle("on", PV.side);
  btn.classList.toggle("waiting", !PV.side && list.length > 0);
  side.hidden = !PV.side || presenting < 0;
  presentEl.classList.toggle("side-open", !side.hidden);
  if (side.hidden) return;
  if (currentQ === REVIEW ? !hasReview() : !list.some((t) => t.id === currentQ)) currentQ = list[0]?.id ?? null;
  const review = currentQ === REVIEW, t = review ? null : threads.find((x) => x.id === currentQ), i = list.indexOf(t);
  side.querySelector(".pcount").textContent = review ? "" : list.length > 1 ? `${i + 1} of ${list.length}` : "";
  const box = side.querySelector(".pq"), ta0 = box.querySelector(".qnote");
  const keep = ta0 && document.activeElement === ta0 && box.dataset.for === currentQ ? { start: ta0.selectionStart, end: ta0.selectionEnd } : null;
  box.dataset.for = currentQ || "";
  box.innerHTML = review ? reviewHTML() : t ? questionHTML(t) : `<div class="empty">No questions waiting. Claude has your answers.</div>`;
  const ta = box.querySelector(".qnote");
  growNote(ta);
  if (keep && ta) { ta.focus(); ta.setSelectionRange(keep.start, keep.end); }
  renderSideFoot();
}
function renderSideFoot() {
  const foot = presentEl.querySelector(".pside footer"), next = foot.querySelector("[data-p='qnext']");
  const review = currentQ === REVIEW, last = isLastQ(), n = answeredCount();
  foot.hidden = !currentQ;
  next.textContent = last && !hasReview() ? (n ? "Submit" : "Submit skipped") : review ? "Submit" : last ? "Review" : "Next";
  next.classList.toggle("qsend", review || (last && !hasReview()));
  next.disabled = review || (last && !hasReview()) ? sendingAnswers : !hasPick(currentQ);
  foot.querySelector("[data-p='qskip']").hidden = review;
  foot.querySelector("[data-p='qback']").hidden = sideList()[0]?.id === currentQ; // the first has nothing before it
}
presentEl.querySelector(".pside .pq").addEventListener("click", (e) => {
  const go = e.target.closest("[data-go]");
  if (go) { currentQ = go.dataset.go; return showQuestion(); }
  const o = e.target.closest("[data-o]");
  if (!o) return;
  togglePick(threads.find((x) => x.id === currentQ), +o.dataset.o);
  renderPresentChrome();
});
presentEl.querySelector(".pside .pq").addEventListener("input", (e) => {
  if (!e.target.matches(".qnote") || !currentQ) return;
  setPick(currentQ, { note: e.target.value });
  growNote(e.target);
  renderSideFoot();
});
// present-mode buttons the canvas doesn't handle (ui.js passes them on)
function questionAction(a) {
  if (a === "side") { if (PV.side) { setSide(false); renderPresentChrome(); } else presentQuestions(currentQ); }
  if (a === "qback") stepQuestion(-1);
  if (a === "qskip") skipQuestion();
  if (a === "qnext") nextQuestion();
}
// present-mode keys (ui.js asks first): Q opens or closes the questions; with them open, 1–9 pick (again: unpick),
// ← → go back and forth, Enter is Next (Review, Submit). Ctrl/⌘+Enter is Next too, also while typing the note
// (where Enter is a new line) or with a button focused.
function questionKeys(e) {
  const k = e.key.toLowerCase();
  if (k === "enter" && (e.ctrlKey || e.metaKey)) { if (!PV.side || !currentQ) return false; nextQuestion(); return true; }
  if (k === "q" && sideList().length + (PV.side ? 1 : 0)) { questionAction("side"); return true; }
  if (!PV.side || !currentQ) return false;
  if (/^[1-9]$/.test(k)) { togglePick(threads.find((x) => x.id === currentQ), +k - 1); renderPresentChrome(); return true; }
  if (k === "arrowright") { stepQuestion(1); return true; }
  if (k === "arrowleft") { stepQuestion(-1); return true; }
  if (k === "enter" && !e.target.closest?.("button")) { nextQuestion(); return true; }
  return false;
}

// ---------- present mode survives a reload of the canvas app (an update) ----------
function keepPresent() {
  if (presenting >= 0) sessionStorage.setItem("canvas-present", JSON.stringify({ page: PAGE, files: PV.files, side: PV.side, q: currentQ }));
}
function restorePresent() {
  const s = JSON.parse(sessionStorage.getItem("canvas-present") || "null");
  sessionStorage.removeItem("canvas-present");
  if (!s || s.page !== PAGE) return;
  presentFiles(s.files);
  if (s.side && sideList().length) { currentQ = s.q; setSide(true); showQuestion(); }
}

// ---------- links: ?id=q4 · ?external-id=… · &present=1 ----------
function openFromLink() {
  const u = new URL(location.href), id = u.searchParams.get("id"), ext = u.searchParams.get("external-id"), pres = u.searchParams.get("present");
  if (!id && !ext) return;
  for (const k of ["id", "external-id", "present"]) u.searchParams.delete(k);
  history.replaceState(null, "", u.pathname + u.search + u.hash); // a reload doesn't open it again
  const t = threads.find((x) => isQ(x) && x.id === id) || threads.find((x) => isQ(x) && ext && x.ext === ext);
  if (!t) return Pill.toast("That question isn't on this page");
  if (t.status !== "open") return Pill.toast("Claude already has the answer to that question");
  if (pres || !t.frame) presentQuestions(t.id); else openThreadById(t.id, true);
}
