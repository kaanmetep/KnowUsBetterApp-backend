import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  boardWord,
  buildLetterBoard,
  decodeLetterBoard,
  encodeLetterBoard,
  guessLetters,
  LETTER_LANGS,
  letterCheck,
  letterGuessIsRight,
  letterSalt,
  MAX_TILES,
  MIN_TILES,
  parseLetterGuess,
} from "../src/utils/drawLetters.ts";
import {
  buildDrawRounds,
  guessIsRight,
  guessOption,
  parseDrawGuess,
  scoreGuessRound,
} from "../src/utils/draw.ts";
import type { MultiLanguageAnswer, Question } from "../src/types.ts";
import { LANGS } from "../src/languages.ts";

/** A seeded random, so boards come out the same every run. */
function seeded(seed = 42) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const sorted = (letters: string[]) => [...letters].sort().join("");

test("boardWord: shape keeps spaces, hyphens and apostrophes", () => {
  assert.deepEqual(boardWord("kedi", "en"), { shape: "____", letters: ["K", "E", "D", "I"] });
  assert.deepEqual(boardWord("sahanda yumurta", "tr")?.shape, "_______ _______");
  assert.equal(boardWord("chauve-souris", "fr")?.shape, "______-______");
  assert.equal(boardWord("limão-siciliano", "pt")?.letters.length, 14);
  assert.equal(boardWord("pomme d'amour", "fr")?.shape, "_____ _'_____");
  // Runs of spaces fold into one; the ends are trimmed.
  assert.equal(boardWord("  cup   of coffee ", "en")?.shape, "___ __ ______");
});

test("boardWord: upper case follows the language", () => {
  assert.deepEqual(boardWord("kedi", "tr")?.letters, ["K", "E", "D", "İ"]);
  assert.deepEqual(boardWord("ılık", "tr")?.letters, ["I", "L", "I", "K"]);
  assert.deepEqual(boardWord("kedi", "en")?.letters, ["K", "E", "D", "I"]);
  // ß has no upper-case letter of its own: it becomes SS, on the board too.
  assert.equal(boardWord("Fußball", "de")?.letters.join(""), "FUSSBALL");
  assert.equal(boardWord("Fußball", "de")?.shape, "________");
  // Composed and decomposed accents end up the same.
  assert.deepEqual(boardWord("café", "fr"), boardWord("café", "fr"));
  assert.deepEqual(boardWord("łódź", "pl")?.letters, ["Ł", "Ó", "D", "Ź"]);
});

test("boardWord: no board for Japanese or words that don't fit", () => {
  assert.equal(boardWord("ネコ", "ja"), null);
  assert.equal(boardWord("鍵", "ja"), null);
  assert.equal(boardWord("", "en"), null);
  assert.equal(boardWord(null, "en"), null);
  assert.equal(boardWord("a", "en"), null);
  assert.equal(boardWord("R2D2", "en"), null);
  assert.equal(boardWord("pizza!", "en"), null);
  assert.equal(boardWord("a|b", "en"), null);
  assert.equal(boardWord("abcdefghijklmnopqr", "en")?.letters.length, 18);
  assert.equal(boardWord("abcdefghijklmnopqrs", "en"), null);
});

test("buildLetterBoard: all of the word's letters, decoys, the right size", () => {
  const random = seeded();
  for (const [word, lookAlikes, lang] of [
    ["fil", ["at", "zürafa", "gergedan"], "tr"],
    ["pizza", ["cookie", "pie", "pancake"], "en"],
    ["Vorhängeschloss", ["Schlüssel", "Tresor", "Kette"], "de"],
    ["fotoğraf makinesi", ["dürbün", "telefon", "kamera"], "tr"],
    ["cepillo de dientes", ["peine", "cuchara", "pincel"], "es"],
  ] as const) {
    const board = buildLetterBoard(word, [...lookAlikes], lang, "salt", random)!;
    const { letters, shape } = boardWord(word, lang)!;
    assert.equal(board.shape, shape);
    assert.ok(board.tiles.length >= MIN_TILES && board.tiles.length <= MAX_TILES, word);
    assert.ok(board.tiles.length >= letters.length + 2, `${word}: some decoys`);
    // Every letter of the word is there, as often as the word has it.
    const pool = [...board.tiles];
    for (const letter of letters) {
      const at = pool.indexOf(letter);
      assert.ok(at >= 0, `${word}: ${letter}`);
      pool.splice(at, 1);
    }
    for (const tile of board.tiles) assert.equal(Array.from(tile).length, 1);
    assert.equal(board.check, letterCheck("salt", letters.join("")));
    assert.notEqual(board.tiles.slice(0, letters.length).join(""), letters.join(""));
  }
});

test("buildLetterBoard: decoys come from the look-alikes first", () => {
  const board = buildLetterBoard("kedi", ["xyxyxy", "qwqwqw"], "en", "s", seeded(7))!;
  const decoys = [...board.tiles];
  for (const letter of ["K", "E", "D", "I"]) decoys.splice(decoys.indexOf(letter), 1);
  assert.equal(decoys.length, MIN_TILES - 4);
  // Two of each look-alike letter at most, so they run out and common letters fill in.
  for (const letter of new Set(decoys)) {
    assert.ok(decoys.filter((d) => d === letter).length <= 2, letter);
  }
  assert.ok(decoys.some((d) => "XYQW".includes(d)));
});

test("buildLetterBoard: no board where boardWord has none", () => {
  assert.equal(buildLetterBoard("ネコ", ["イヌ"], "ja", "s"), null);
  assert.equal(buildLetterBoard("x", [], "en", "s"), null);
});

test("encode/decode a board", () => {
  const board = buildLetterBoard("sahanda yumurta", ["omlet"], "tr", "s", seeded())!;
  const encoded = encodeLetterBoard(board);
  assert.equal(encoded.split("|").length, 3);
  assert.deepEqual(decodeLetterBoard(encoded), board);
  assert.equal(decodeLetterBoard("nope"), null);
  assert.equal(decodeLetterBoard(42), null);
});

test("letterCheck: FNV-1a, the same numbers the app computes", () => {
  // Pinned: app/(components)/game/modes/draw/drawLetters.ts checks against these.
  assert.equal(letterCheck("", ""), "f90c4a3b");
  assert.equal(letterCheck("draw:0:q1|1|tr", "KEDİ"), "ef0b3b26");
  assert.equal(letterCheck("draw:3:q9|0|de", "FUSSBALL"), "d6fa69af");
  assert.equal(letterCheck("draw:2:q5|1|fr", "CHAUVESOURIS"), "db43cacf");
  assert.equal(letterCheck("draw:0:abc|1|tr", "KEDİ"), letterCheck("draw:0:abc|1|tr", "KEDİ"));
  assert.notEqual(letterCheck("draw:0:abc|1|tr", "KEDİ"), letterCheck("draw:0:abc|1|tr", "KEDI"));
  assert.notEqual(letterCheck("draw:0:abc|0|tr", "KEDİ"), letterCheck("draw:0:abc|1|tr", "KEDİ"));
  assert.match(letterCheck("x", "ŞĞÜÖÇ"), /^[0-9a-f]{8}$/);
});

test("parseLetterGuess: what a guess may look like", () => {
  assert.deepEqual(parseLetterGuess("t:5400:2:tr:KEDİ"), {
    ms: 5400,
    tries: 2,
    lang: "tr",
    attempt: "KEDİ",
  });
  assert.equal(parseLetterGuess("t:0:0:en:")?.attempt, "");
  assert.equal(parseLetterGuess("t:10:0:tr:SAHANDA YUMURTA")?.attempt, "SAHANDA YUMURTA");
  assert.equal(parseLetterGuess("t:10:0:fr:CHAUVE-SOURIS")?.attempt, "CHAUVE-SOURIS");
  assert.equal(parseLetterGuess(" t:10:0:fr:POMME D'AMOUR ")?.attempt, "POMME D'AMOUR");
  for (const bad of [
    undefined,
    null,
    7,
    "",
    "t:",
    "t:1:1:xx:CAT",
    "t:1:1:EN:CAT",
    "t:-1:0:en:CAT",
    "t:1:1000:en:CAT",
    "t:1:1:en:CAT1",
    "t:1:1:en:<script>",
    "t:1:1:en:A:B",
    "t:1:1:en:A|B",
    `t:1:1:en:${"A".repeat(49)}`,
    "2:5400",
  ]) {
    assert.equal(parseLetterGuess(bad), null, String(bad));
  }
});

test("letterGuessIsRight: compares the letters in the guesser's language", () => {
  const word = { en: "cat", tr: "kedi", de: "Fußball", fr: "chauve-souris" } as Partial<MultiLanguageAnswer>;
  const guess = (lang: string, attempt: string) => parseLetterGuess(`t:1:0:${lang}:${attempt}`)!;
  assert.ok(letterGuessIsRight(guess("tr", "KEDİ"), word));
  assert.ok(letterGuessIsRight(guess("tr", "kedi"), word));
  assert.ok(!letterGuessIsRight(guess("tr", "KEDI"), word));
  assert.ok(letterGuessIsRight(guess("en", "CAT"), word));
  assert.ok(!letterGuessIsRight(guess("tr", "CAT"), word));
  assert.ok(letterGuessIsRight(guess("de", "FUSSBALL"), word));
  assert.ok(letterGuessIsRight(guess("fr", "CHAUVE-SOURIS"), word));
  assert.ok(letterGuessIsRight(guess("fr", "CHAUVESOURIS"), word));
  // A language the word lacks falls back to English.
  assert.ok(letterGuessIsRight(guess("nl", "CAT"), word));
  assert.ok(!letterGuessIsRight(guess("tr", ""), word));
  assert.ok(!letterGuessIsRight(guess("tr", "KEDİ"), null));
  assert.ok(!letterGuessIsRight(guess("tr", "KED"), word));
  assert.ok(!letterGuessIsRight(guess("tr", "KEDİİ"), word));
});

test("guessLetters drops everything but letters", () => {
  assert.equal(guessLetters("sahanda yumurta", "tr"), "SAHANDAYUMURTA");
  assert.equal(guessLetters("pomme d'amour", "fr"), "POMMEDAMOUR");
});

const word = (id: string, en: string[], tr: string[]): Question =>
  ({
    id,
    categoryId: "draw",
    texts: {},
    questionType: "choice",
    haveAnswers: true,
    answers: Object.fromEntries(
      LANGS.map((lang) => [`answers_${lang}`, lang === "tr" ? tr : lang === "ja" ? ["ネコ", "イヌ", "鳥", "魚"] : en]),
    ),
  }) as unknown as Question;

test("buildDrawRounds: each guess round carries a board per drawer and language", () => {
  const words = [
    word("q1", ["cat", "dog", "fox", "owl"], ["kedi", "köpek", "tilki", "baykuş"]),
    word("q2", ["pizza", "cookie", "pie", "pancake"], ["pizza", "kurabiye", "turta", "pankek"]),
  ];
  const { rounds, secrets } = buildDrawRounds(words, seeded());
  const guess = rounds[1].drawIt!;
  assert.equal(guess.phase, "guess");
  if (guess.phase !== "guess") return;
  for (const seat of [0, 1] as const) {
    const boards = guess.letters![seat];
    assert.deepEqual(Object.keys(boards).sort(), [...LETTER_LANGS].sort());
    assert.equal(boards.ja, undefined);
    for (const lang of LETTER_LANGS) {
      const board = decodeLetterBoard(boards[lang])!;
      const target = guessLetters(lang === "tr" ? words[seat].answers!.answers_tr[0] : words[seat].answers!.answers_en[0], lang);
      assert.equal(board.check, letterCheck(letterSalt(guess.drawId, seat, lang), target), `${seat} ${lang}`);
      assert.equal(board.shape.replace(/[^_]/g, "").length, Array.from(target).length);
    }
  }
  // The secret word stays off the room; the id comes along for stats.
  assert.equal(secrets[0].wordId, "q1");
  assert.equal(secrets[1].wordId, "q2");
  assert.ok(!JSON.stringify(rounds).includes('"correct"'));
});

test("every starter word gets a board in every letter language", () => {
  const starter = JSON.parse(
    readFileSync(new URL("../scripts/questions/draw-starter.json", import.meta.url), "utf8"),
  );
  const list: any[] = Array.isArray(starter) ? starter : starter.questions;
  let boards = 0;
  for (const q of list) {
    for (const lang of LETTER_LANGS) {
      const answers: string[] = q.answers[`answers_${lang}`];
      const board = buildLetterBoard(answers[0], answers.slice(1), lang, "s", seeded(boards));
      assert.ok(board, `${q.answers.answers_en[0]} (${lang}): ${answers[0]}`);
      boards++;
    }
  }
  assert.equal(boards, list.length * LETTER_LANGS.length);
});

test("parseDrawGuess takes both kinds of guess", () => {
  assert.equal(parseDrawGuess("2:5400"), "2:5400");
  assert.equal(parseDrawGuess("t:05400:01:tr:KEDİ"), "t:5400:1:tr:KEDİ");
  assert.equal(parseDrawGuess("t:1:0:tr:"), "t:1:0:tr:");
  assert.equal(parseDrawGuess("t:1:0:tr:KE:Dİ"), null);
  assert.equal(guessOption("t:1:0:tr:KEDİ"), null);
  assert.equal(guessOption("3:10"), 3);
});

test("scoring: letter guesses and options side by side", () => {
  const words: [MultiLanguageAnswer, MultiLanguageAnswer] = [
    { en: "cat", tr: "kedi" } as MultiLanguageAnswer,
    { en: "pizza", tr: "pizza" } as MultiLanguageAnswer,
  ];
  // Seat 0 spells seat 1's pizza; seat 1 picks seat 0's word from the options.
  const both = scoreGuessRound(["t:900:2:tr:PİZZA", "1:400"], [1, 2], [true, true], words);
  assert.deepEqual(both.right, [true, true]);
  assert.deepEqual(both.points, [100, 100]);
  // Wrong row, a pass, and a guess at a blank page.
  assert.deepEqual(scoreGuessRound(["t:1:3:tr:PİZAZ", "t:1:0:tr:"], [1, 2], [true, true], words).points, [0, 0]);
  assert.deepEqual(scoreGuessRound(["t:1:0:tr:PİZZA", "t:1:0:tr:KEDİ"], [1, 2], [true, false], words).points, [0, 100]);
  // No word known (secrets gone): nothing is right.
  assert.deepEqual(scoreGuessRound(["t:1:0:tr:PİZZA", "t:1:0:tr:KEDİ"], [null, null], [true, true]).points, [0, 0]);
  // Spelling the guesser's own word doesn't count.
  assert.equal(scoreGuessRound(["t:1:0:tr:KEDİ", ""], [1, 2], [true, true], words).right[0], false);
  assert.ok(guessIsRight("t:1:0:en:PIZZA", { correct: 0, word: words[1] }));
  assert.ok(!guessIsRight("t:1:0:en:PIZZA", null));
});

test("inserting a draw word refuses one that can't make a letter board", async () => {
  const { assertDrawLetterWord } = await import("../src/services/adminQuestionService.ts");
  const four = (word: string, decoys = ["cookie", "pie", "pancake"]) =>
    Object.fromEntries(
      ["en", "tr", "es", "pt", "de", "it", "pl", "fr", "ja", "nl"].map((l) => [`answers_${l}`, [word, ...decoys]]),
    ) as any;
  assert.doesNotThrow(() => assertDrawLetterWord({ answers: four("pizza") }));
  assert.doesNotThrow(() => assertDrawLetterWord({ answers: four("T-shirt") }));
  assert.throws(() => assertDrawLetterWord({ answers: four("3D glasses") }), /can't be spelled/);
  assert.throws(() => assertDrawLetterWord({ answers: four("a") }), /can't be spelled/);
  assert.throws(() => assertDrawLetterWord({ answers: four("supercalifragilisticexpialidocious") }), /can't be spelled/);
  assert.throws(() => assertDrawLetterWord({ answers: four("sofa", ["so-fa", "chair", "bed"]) }), /spells the same letters/);
  // Japanese keeps the options: its word isn't checked for a board.
  const ja = four("pizza");
  ja.answers_ja = ["ピザ!", "クッキー", "パイ", "パンケーキ"];
  assert.doesNotThrow(() => assertDrawLetterWord({ answers: ja }));
});
