import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkScenarioAnswer,
  readScenarioMinWords,
  SCENARIO_MIN_WORDS,
  fallbackScenarioDay,
  isCompleteResult,
  isValidScenarioDay,
  nextDay,
  parseScenarioText,
  scenarioIndexForDay,
  wordCount,
  buildScenarioUserMessage,
  toScenarioRounds,
  SCENARIO_ROUNDS,
} from "../src/services/scenario.js";
import { isUntimedQuestion, roundSeconds, startPartnerCountdown, SCENARIO_CAP_SECONDS } from "../src/roundTiming.js";
import { getResultDisplayDuration, textAnswerMaxLength } from "../src/utils/helpers.js";

const at = (iso: string) => Date.parse(iso);

test("scenario day keys the app may send", () => {
  const now = at("2026-12-01T12:00:00Z");
  assert.equal(isValidScenarioDay("2026-12-01", now), true);
  assert.equal(isValidScenarioDay("2026-11-30", now), true);
  assert.equal(isValidScenarioDay("2026-11-29", now), true);
  assert.equal(isValidScenarioDay("2026-11-28", now), false);
  assert.equal(isValidScenarioDay("2026-12-02", now), false);
  assert.equal(isValidScenarioDay("garbage", now), false);
  assert.equal(isValidScenarioDay(undefined, now), false);
});

test("fallback day follows 21:00 Turkey time", () => {
  // 20:59 in Istanbul (17:59 UTC): still yesterday's scenario.
  assert.equal(fallbackScenarioDay(at("2026-12-01T17:59:00Z")), "2026-11-30");
  // 21:00 in Istanbul: today's.
  assert.equal(fallbackScenarioDay(at("2026-12-01T18:00:00Z")), "2026-12-01");
  // 02:00 next morning: still the same evening's scenario.
  assert.equal(fallbackScenarioDay(at("2026-12-01T23:00:00Z")), "2026-12-01");
});

test("day → scenario cycles deterministically", () => {
  assert.equal(scenarioIndexForDay("2026-12-01", 5), 0);
  assert.equal(scenarioIndexForDay("2026-12-02", 5), 1);
  assert.equal(scenarioIndexForDay("2026-12-06", 5), 0);
  assert.equal(scenarioIndexForDay("2026-11-30", 5), 4);
  assert.equal(scenarioIndexForDay("2026-12-01", 0), -1);
  assert.equal(nextDay("2026-12-31"), "2027-01-01");
});

test("answers must be 10-100 words by default", () => {
  assert.equal(SCENARIO_MIN_WORDS, 10);
  assert.equal(checkScenarioAnswer("çok kısa bir cevap"), "too_short");
  const nine = Array.from({ length: 9 }, (_, i) => `kelime${i}`).join(" ");
  assert.equal(checkScenarioAnswer(nine), "too_short");
  const ten = Array.from({ length: 10 }, (_, i) => `kelime${i}`).join(" ");
  assert.equal(checkScenarioAnswer(ten), "ok");
  const long = Array.from({ length: 140 }, () => "söz").join(" ");
  assert.equal(checkScenarioAnswer(long), "too_long");
  // Punctuation alone isn't a word.
  assert.equal(wordCount("a - - - b ..."), 2);
  // Japanese: ~2.5 characters per word.
  assert.equal(checkScenarioAnswer("落ち着いて話を聞く。"), "too_short");
  assert.ok(wordCount("まず落ち着いて話を聞くと思う。それから二人で決める。") >= 10);
});

test("the minimum is a remote knob with a safe default", () => {
  assert.equal(readScenarioMinWords(undefined), 10);
  assert.equal(readScenarioMinWords(""), 10);
  assert.equal(readScenarioMinWords("8"), 8);
  assert.equal(readScenarioMinWords("0"), 10);
  assert.equal(readScenarioMinWords("abc"), 10);
  assert.equal(readScenarioMinWords("7.5"), 10);
  assert.equal(readScenarioMinWords("500"), 10);
});

const FULL = `[[P1]]
- Plan bozulunca ilk iş sorunu çözmeye koşuyorsun.
- Deniz'in ne hissettiğini sonra soruyorsun.
[[P2]]
- Senin için önce birlikte durup konuşmak geliyor.
[[SPLIT]]
Burada ayrışırsınız: Ali hemen harekete geçiyor, Deniz önce konuşmak istiyor.
[[VERDICT talk]]
Kimin hızına uyacağınızı konuşmanız lazım.`;

test("parses the marker format", () => {
  const r = parseScenarioText(FULL, ["Ali", "Deniz"], "tr");
  assert.equal(r.players[0].name, "Ali");
  assert.equal(r.players[0].insights.length, 2);
  assert.equal(r.players[1].insights.length, 1);
  assert.match(r.conflict, /^Burada ayrışırsınız/);
  assert.deepEqual(r.verdict, { kind: "talk", line: "Kimin hızına uyacağınızı konuşmanız lazım." });
  assert.equal(isCompleteResult(r), true);
});

test("a partial stream hides a marker still arriving", () => {
  const cut = FULL.slice(0, FULL.indexOf("[[SPLIT]]") + 4);
  const r = parseScenarioText(cut, ["Ali", "Deniz"], "tr", { partial: true });
  assert.equal(r.conflict, "");
  assert.equal(r.players[1].insights.length, 1);
  assert.equal(isCompleteResult(r), false);
  const half = parseScenarioText("[[P1]]\n- Plan bozulunca ilk", ["Ali", "Deniz"], "tr", { partial: true });
  assert.deepEqual(half.players[0].insights, ["Plan bozulunca ilk"]);
});

test("scenario rounds have no clock and finish at once", () => {
  const question: any = {
    id: "scenario:2026-12-01:x",
    texts: {},
    questionType: "text",
    scenario: { id: "x", day: "2026-12-01", title: {}, situation: {}, index: 0, total: 2 },
  };
  const room: any = { settings: { mode: "scenario" }, players: [{ id: "a" }, { id: "b" }] };
  assert.equal(isUntimedQuestion(room.settings, question), true);
  assert.equal(roundSeconds(room, question, false), SCENARIO_CAP_SECONDS);
  const round: any = {
    question,
    answers: { a: "yazdım", b: null },
    untimed: true,
    status: "waiting_answers",
    closesAt: Date.now() + 1000 * SCENARIO_CAP_SECONDS,
  };
  assert.equal(startPartnerCountdown(room, round), null);
  assert.equal(getResultDisplayDuration(room.settings, question), 0);
  assert.ok(textAnswerMaxLength("scenario") >= 700);
});

test("a night is three situations, read together", () => {
  const record = {
    id: "t",
    orderIndex: 1,
    title: { en: "Topic" },
    situations: [{ en: "First" }, { en: "Second" }, { en: "Third" }],
  };
  const rounds = toScenarioRounds(record, "2026-12-01");
  assert.equal(SCENARIO_ROUNDS, 3);
  assert.equal(rounds.length, SCENARIO_ROUNDS);
  assert.deepEqual(rounds.map((r) => [r.index, r.total, r.situation.en]), [
    [0, 3, "First"],
    [1, 3, "Second"],
    [2, 3, "Third"],
  ]);
  const msg = buildScenarioUserMessage(
    { title: "Topic", situations: ["First", "Second", "Third"] },
    [{ name: "Ali", answers: ["a1", "a2", "a3"] }, { name: "Deniz", answers: ["d1", "d2", "d3"] }],
    "en",
  );
  assert.match(msg, /Situation 1: First[\s\S]*Ali \(P1\) would: """a1"""[\s\S]*Deniz \(P2\) would: """d1"""/);
  assert.match(msg, /Situation 3: Third[\s\S]*"""a3"""[\s\S]*"""d3"""/);
  assert.match(msg, /Situation 2: Second[\s\S]*"""a2"""[\s\S]*"""d2"""/);
});
