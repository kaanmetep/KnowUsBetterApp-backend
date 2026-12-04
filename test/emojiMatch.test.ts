import { test } from "node:test";
import assert from "node:assert/strict";

// No key: the model is off, so only the free comparison decides.
delete process.env.OPENAI_API_KEY;
const { textAnswersMatch, emojiForm, comparable } = await import("../src/utils/textMatch.js");

const HIDDEN = "•••";
const question = { texts: { text_en: "Which emoji does {{playerName}} use most?" } } as any;
const match = (x: string, y: string) => textAnswersMatch(question, x, y, HIDDEN);

test("the same emoji matches", async () => {
  assert.equal(await match("😂", "😂"), true);
  assert.equal(await match("😂 😂", "😂😂"), true);
  assert.equal(await match("❤️", "❤"), true);
  assert.equal(await match("👍🏽", "👍"), true);
  assert.equal(await match("👨‍👩‍👧", "👨‍👩‍👧"), true);
  assert.equal(await match("🇹🇷", "🇹🇷"), true);
});

test("different emoji or punctuation-only answers do not match without the model", async () => {
  assert.equal(await match("😂", "🥰"), false);
  assert.equal(await match(".", "."), false);
  assert.equal(await match("?!", "?!"), false);
  assert.equal(await match("😂", "."), false);
  assert.equal(await match("😂", "kahkaha"), false);
});

test("word answers behave as before", async () => {
  assert.equal(await match("Köpek!", "kopek"), true);
  assert.equal(await match("kedi", "köpek"), false);
  assert.equal(comparable("Çiğ  Köfte!"), "cig kofte");
  assert.equal(comparable("❤️ aşk"), comparable("❤ aşk"));
  assert.equal(emojiForm("..."), "");
});
