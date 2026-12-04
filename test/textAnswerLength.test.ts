import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeTextAnswer,
  textAnswerMaxLength,
} from "../src/utils/helpers.ts";
import { resolveOpenAnswer } from "../src/utils/analysisText.ts";

// Exactly 100 characters.
const hundred =
  "Dün akşam yorgun geldiğimde hiç sormadan çay demleyip yanıma oturdu, telefonu bırakıp beni dinledi:)";

test("Daily Analysis keeps typed answers up to 100 characters, other modes 30", () => {
  assert.equal(Array.from(hundred).length, 100);
  assert.equal(textAnswerMaxLength("daily_analysis"), 100);
  assert.equal(textAnswerMaxLength("see_your_match"), 30);
  assert.equal(textAnswerMaxLength("know_each_other"), 30);
  assert.equal(textAnswerMaxLength(undefined), 30);

  const long = hundred + " Sonra da sarıldı.";
  assert.equal(Array.from(normalizeTextAnswer(long, 100)).length, 100);
  assert.equal(Array.from(normalizeTextAnswer(long)).length, 30);
});

test("the report prompt quotes the whole 100-character answer", () => {
  const answer = hundred;
  assert.equal(resolveOpenAnswer(answer, "tr", 100), `"${answer}"`);
  assert.equal(
    resolveOpenAnswer(answer, "tr"),
    `"${Array.from(answer).slice(0, 30).join("")}"`,
  );
});
