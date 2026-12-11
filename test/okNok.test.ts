import assert from "node:assert/strict";
import test from "node:test";
import {
  isOkNokCard,
  OK_NOK_QUESTION_DURATION,
  OK_NOK_RESULT_DISPLAY_DURATION,
} from "../src/utils/okNok.js";
import { getQuestionDuration, getResultDisplayDuration } from "../src/utils/helpers.js";
import { isUntimedQuestion } from "../src/roundTiming.js";
import { getGamePercentage, summarizeGame } from "../src/services/finishedGames.js";
import type { Question, QuestionRound, Room, RoomSettings } from "../src/types.js";

const settings = (mode: RoomSettings["mode"]): RoomSettings => ({
  maxPlayers: 2,
  totalQuestions: 10,
  category: "ok_nok_first",
  questionDuration: 15,
  resultDisplayDuration: 5,
  mode,
});

const card = (id: string): Question =>
  ({
    id,
    texts: { text_en: "Splitting the bill on a first date" },
    category: "ok_nok_first",
    haveAnswers: false,
    answers: null,
    questionType: "choice",
  }) as unknown as Question;

const round = (id: string, a: string, b: string, isScored?: boolean): QuestionRound => ({
  question: card(id),
  answers: { a, b },
  isMatched: a !== "" && a === b,
  ...(isScored === false && { isScored: false }),
  status: "completed",
});

test("only yes/no rows are cards", () => {
  assert.equal(isOkNokCard({ haveAnswers: false, questionType: "choice" }), true);
  assert.equal(isOkNokCard({ haveAnswers: false }), true);
  assert.equal(isOkNokCard({ haveAnswers: true, questionType: "choice" }), false);
  assert.equal(isOkNokCard({ haveAnswers: false, questionType: "text" }), false);
});

test("ok_nok keeps a short partner clock and a short reveal", () => {
  const s = settings("ok_nok");
  assert.equal(getQuestionDuration(s, card("q")), OK_NOK_QUESTION_DURATION);
  assert.equal(getResultDisplayDuration(s, card("q")), OK_NOK_RESULT_DISPLAY_DURATION);
  assert.ok(OK_NOK_RESULT_DISPLAY_DURATION < 3);
  // No clock until the partner has called.
  assert.equal(isUntimedQuestion(s, card("q")), true);
});

test("ok_nok percentage counts scored cards once each", () => {
  const room = {
    settings: settings("ok_nok"),
    players: [{ id: "a" }, { id: "b" }],
    completedRounds: [
      round("1", "yes", "yes"),
      round("2", "yes", "no"),
      round("3", "no", "no"),
      // Time ran out for one of them: not scored either way.
      round("4", "", "no", false),
    ],
  } as unknown as Room;
  assert.equal(getGamePercentage(room), 67);
  const summary = summarizeGame(room, "ok_nok", 67, [{ min: 0, key: "low", celebrate: false }, { min: 60, key: "good", celebrate: true }]);
  assert.equal(summary.mode, "ok_nok");
  assert.equal(summary.tier?.key, "good");
});
