// Claude's questions: asking (ids, Claude's own id), answering, and how answers reach Claude and close the question.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addThread, askQuestion, answerQuestions, claim, queued, waiting, parseOption } from "../../src/threads.mjs";
import { threadsOf } from "../../src/store.mjs";
import { makeCanvas, cleanup, page } from "../helpers.mjs";

test("options are 'Label | description | variant.html', the last two optional", () => {
  assert.deepEqual(parseOption("In the … menu"), { label: "In the … menu" });
  assert.deepEqual(parseOption(" B · Stat cards | Big counts "), { label: "B · Stat cards", desc: "Big counts" });
});

test("askQuestion numbers questions q1, q2… apart from comments, and an open question's own id isn't asked twice", () => {
  const dir = makeCanvas({ "a.html": page("A") });
  try {
    addThread(dir, { frame: "a.html", body: "a comment" });
    const q = askQuestion(dir, { question: "Where should Assign go?", ext: "assign", frame: "a.html", sel: `[data-cid="c1"]`, options: ["Menu | Reply stays alone", "Next to Reply"], recommend: 0 });
    assert.equal(q.id, "q1");
    assert.equal(q.kind, "question");
    assert.deepEqual(q.options, [{ label: "Menu", desc: "Reply stays alone" }, { label: "Next to Reply" }]);
    assert.equal(q.msgs[0].by, "Claude");
    assert.ok(!waiting(q), "a question waits for the person, not for Claude");
    const again = askQuestion(dir, { question: "Where should Assign go?", ext: "assign" });
    assert.equal(again.id, "q1");
    assert.ok(again.existing);
    assert.equal(askQuestion(dir, { question: "Another" }).id, "q2");
    assert.equal(addThread(dir, { frame: "a.html", body: "next comment" }).id, "c2", "questions don't move comment numbers");
    assert.equal(threadsOf(dir).threads.length, 4);
    assert.throws(() => askQuestion(dir, { question: " " }), /empty question/);
    assert.throws(() => askQuestion(dir, { question: "Q", options: ["One"], recommend: 3 }), /no option 4/);
  } finally { cleanup(dir); }
});

test("answers go to Claude's queue; claiming them closes the question", () => {
  const dir = makeCanvas({ "a.html": page("A") });
  try {
    askQuestion(dir, { question: "Which header?", options: ["Tabs", "Cards"] });
    askQuestion(dir, { question: "Anything else?" });
    assert.throws(() => answerQuestions(dir, [{ id: "q1" }], "Ana"), /pick an option or write an answer/);
    assert.throws(() => answerQuestions(dir, [{ id: "q1", options: [5] }], "Ana"), /no option 6/);
    assert.throws(() => answerQuestions(dir, [{ id: "q1", options: [0, 1] }], "Ana"), /q1 takes one option/);
    assert.throws(() => answerQuestions(dir, [{ id: "q1", options: [] }], "Ana"), /pick an option or write an answer/, "everything unpicked is no answer");
    assert.throws(() => answerQuestions(dir, [{ id: "c9", note: "x" }], "Ana"), /no question c9/);
    askQuestion(dir, { question: "Skip me?" });
    answerQuestions(dir, [{ id: "q1", options: [1], note: "keep the tabs too" }, { id: "q2", note: "no" }], "Ana");
    assert.throws(() => answerQuestions(dir, [{ id: "q3", options: [] }], "Ana"), /pick an option/);
    answerQuestions(dir, [{ id: "q3", skipped: true }], "Ana");
    assert.equal(threadsOf(dir).threads[2].msgs.at(-1).skipped, true, "skipped goes to Claude: it decides");
    const [q1, q2] = threadsOf(dir).threads;
    assert.deepEqual(q1.msgs.at(-1), { ...q1.msgs.at(-1), by: "Ana", body: "keep the tabs too", answer: { options: [1], labels: ["Cards"] }, claude: true });
    assert.equal(q2.msgs.at(-1).body, "no");
    assert.deepEqual(queued(dir).map((t) => t.id), ["q1", "q2", "q3"], "the answers wait for Claude, as one batch");
    const got = claim(dir, queued(dir));
    assert.deepEqual(got.map((t) => t.id), ["q1", "q2", "q3"]);
    assert.deepEqual(threadsOf(dir).threads.map((t) => [t.status, t.working]), [["resolved", undefined], ["resolved", undefined], ["resolved", undefined]], "Claude has them: closed, not claimed");
    assert.throws(() => answerQuestions(dir, [{ id: "q1", options: [0] }], "Ana"), /already answered/);
  } finally { cleanup(dir); }
});

test("multiple choice: any number of options, in their order", () => {
  const dir = makeCanvas({ "a.html": page("A") });
  try {
    const q = askQuestion(dir, { question: "Which columns?", options: ["Status", "Owner", "Due"], multi: true });
    assert.equal(q.multi, true);
    assert.equal(askQuestion(dir, { question: "One?", options: ["A"] }).multi, undefined, "one answer is the default");
    answerQuestions(dir, [{ id: "q1", options: [2, 0, 2] }], "Ana");
    assert.deepEqual(threadsOf(dir).threads[0].msgs.at(-1).answer, { options: [0, 2], labels: ["Status", "Due"] });
  } finally { cleanup(dir); }
});
