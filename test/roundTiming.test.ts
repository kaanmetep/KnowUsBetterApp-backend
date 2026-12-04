import assert from "node:assert/strict";
import { DRAW_GUESS_SECONDS } from "../src/utils/draw.js";
import test from "node:test";
import {
  applyRoundTiming,
  FIRST_ROUND_EXTRA_SECONDS,
  isUntimedQuestion,
  roundSeconds,
  secondsUntil,
  startPartnerCountdown,
  timingPayload,
  UNTIMED_CAP_SECONDS,
} from "../src/roundTiming.js";
import { LOCAL_UNTIMED_FALLBACK_SECONDS, localRoundSeconds } from "../src/localPlay.js";
import type { GameMode, Player, Question, QuestionRound, Room } from "../src/types.js";

const player = (id: string, extra: Partial<Player> = {}): Player => ({
  id,
  name: id,
  avatar: "boy-1",
  isHost: id === "a",
  hasAnswered: false,
  ...extra,
});

const question = (extra: Partial<Question> = {}): Question =>
  ({
    id: "q1",
    texts: { en: "Short question?" },
    category: "just_friends",
    haveAnswers: false,
    answers: null,
    ...extra,
  }) as Question;

const room = (mode: GameMode, local = false): Room =>
  ({
    roomCode: "ABC123",
    createdAt: 0,
    status: "playing",
    players: local
      ? [player("a"), player("a#local", { localOf: "a" })]
      : [player("a"), player("b")],
    currentQuestionIndex: 0,
    questions: [],
    completedRounds: [],
    matchScore: 0,
    totalQuestionsAnswered: 0,
    currentRound: null,
    settings: {
      maxPlayers: 2,
      totalQuestions: 10,
      category: "just_friends",
      questionDuration: 15,
      resultDisplayDuration: 4,
      textQuestionDuration: 30,
      textResultDisplayDuration: 6,
      mode,
    },
  }) as unknown as Room;

const round = (r: Room, q: Question, startedAt = 1_000_000): QuestionRound => ({
  question: q,
  answers: Object.fromEntries(r.players.map((p) => [p.id, null])),
  isMatched: null,
  status: "waiting_answers",
  startedAt,
});

test("trivia and Draw It keep their clock, everything else is untimed", () => {
  const modes: GameMode[] = [
    "see_your_match",
    "know_each_other",
    "who_knows_better",
    "who_is_more_likely",
    "rank_it",
    "two_truths",
    "scale",
    "daily_analysis",
  ] as GameMode[];
  for (const mode of modes) {
    assert.equal(isUntimedQuestion({ mode }, question()), true, mode);
    // General knowledge stays timed in every mode it can show up in.
    assert.equal(isUntimedQuestion({ mode }, question({ isTrivia: true })), false, mode);
  }
  assert.equal(isUntimedQuestion({ mode: "draw" as GameMode }, question()), false);
  assert.equal(
    isUntimedQuestion(
      { mode: "see_your_match" as GameMode },
      question({ drawIt: { phase: "draw" } as Question["drawIt"] }),
    ),
    false,
  );
  assert.equal(isUntimedQuestion({ mode: "see_your_match" as GameMode }, null), false);
});

test("UNTIMED_ROUNDS=off brings every clock back", () => {
  process.env.UNTIMED_ROUNDS = "off";
  try {
    assert.equal(isUntimedQuestion({ mode: "see_your_match" as GameMode }, question()), false);
    const r = room("see_your_match" as GameMode);
    assert.equal(roundSeconds(r, question(), false), 15);
    assert.deepEqual(timingPayload(r, question()), {});
  } finally {
    delete process.env.UNTIMED_ROUNDS;
  }
});

test("round length: cap on two phones, long fallback on one, old timing for trivia", () => {
  const two = room("see_your_match" as GameMode);
  const one = room("see_your_match" as GameMode, true);
  assert.equal(roundSeconds(two, question(), false), UNTIMED_CAP_SECONDS);
  assert.equal(
    roundSeconds(two, question(), true),
    UNTIMED_CAP_SECONDS + FIRST_ROUND_EXTRA_SECONDS,
  );
  assert.equal(roundSeconds(one, question(), false), LOCAL_UNTIMED_FALLBACK_SECONDS);
  // Trivia: exactly what it was before.
  assert.equal(roundSeconds(two, question({ isTrivia: true }), false), 15);
  assert.equal(roundSeconds(one, question({ isTrivia: true }), false), localRoundSeconds(15));
  // Draw It: drawing timed on both, guessing untimed on one phone only.
  const draw = room("draw" as GameMode);
  const drawLocal = room("draw" as GameMode, true);
  const drawQ = question({ drawIt: { phase: "draw" } as Question["drawIt"] });
  const guessQ = question({ drawIt: { phase: "guess" } as Question["drawIt"] });
  assert.equal(roundSeconds(draw, drawQ, false), 80);
  assert.equal(roundSeconds(draw, guessQ, false), DRAW_GUESS_SECONDS);
  assert.equal(roundSeconds(drawLocal, guessQ, false), LOCAL_UNTIMED_FALLBACK_SECONDS);
  assert.equal(roundSeconds(drawLocal, drawQ, false), localRoundSeconds(80));
});

test("applyRoundTiming marks untimed rounds and sets closesAt", () => {
  const two = room("see_your_match" as GameMode);
  const r = round(two, question());
  applyRoundTiming(two, r, false);
  assert.equal(r.untimed, true);
  assert.equal(r.closesAt, 1_000_000 + UNTIMED_CAP_SECONDS * 1000);

  const trivia = round(two, question({ isTrivia: true }));
  applyRoundTiming(two, trivia, true);
  // Left out (not false) so stored rooms stay as small as before.
  assert.equal(trivia.untimed, undefined);
  assert.equal(trivia.closesAt, 1_000_000 + (15 + FIRST_ROUND_EXTRA_SECONDS) * 1000);
});

test("first answer on two phones starts the partner's countdown", () => {
  const two = room("see_your_match" as GameMode);
  const r = round(two, question());
  applyRoundTiming(two, r, false);
  r.answers.a = "yes";
  const now = 1_000_000 + 4_000;
  const end = startPartnerCountdown(two, r, now);
  assert.deepEqual(end, { closesAt: now + 15_000, moved: true });
  assert.equal(r.closesAt, now + 15_000);
  // A second call (e.g. a retried submit) never pushes it later.
  assert.deepEqual(startPartnerCountdown(two, r, now + 5_000), {
    closesAt: now + 15_000,
    moved: false,
  });
  assert.equal(r.closesAt, now + 15_000);
});

test("countdown uses the question's own time (text, rank, long, two truths)", () => {
  const two = room("know_each_other" as GameMode);
  const text = round(two, question({ questionType: "text" }));
  applyRoundTiming(two, text, false);
  text.answers.a = "pizza";
  assert.equal(startPartnerCountdown(two, text, 1_010_000)?.closesAt, 1_010_000 + 30_000);

  const rank = room("rank_it" as GameMode);
  const rr = round(rank, question());
  applyRoundTiming(rank, rr, false);
  rr.answers.b = "0,1,2";
  assert.equal(startPartnerCountdown(rank, rr, 1_010_000)?.closesAt, 1_010_000 + 30_000);

  const long = round(two, question({ texts: { en: "x".repeat(140 + 15 * 6) } as Question["texts"] }));
  applyRoundTiming(two, long, false);
  long.answers.a = "yes";
  assert.equal(startPartnerCountdown(two, long, 1_010_000)?.closesAt, 1_010_000 + 21_000);

  const tt = room("two_truths" as GameMode);
  const write = round(tt, question({ twoTruths: { phase: "write", writeId: "w" } as Question["twoTruths"] }));
  applyRoundTiming(tt, write, false);
  write.answers.a = "x";
  assert.equal(startPartnerCountdown(tt, write, 1_010_000)?.closesAt, 1_010_000 + 90_000);
});

test("countdown never extends past the cap", () => {
  const two = room("see_your_match" as GameMode);
  const r = round(two, question());
  applyRoundTiming(two, r, false);
  r.answers.a = "yes";
  // Answered 110 s in: 10 s left on the cap, less than a full countdown.
  // The partner still gets a clock: what's left of the cap.
  const now = 1_000_000 + 110_000;
  assert.deepEqual(startPartnerCountdown(two, r, now), {
    closesAt: 1_000_000 + UNTIMED_CAP_SECONDS * 1000,
    moved: false,
  });
  assert.equal(r.closesAt, 1_000_000 + UNTIMED_CAP_SECONDS * 1000);
});

test("no countdown on one phone, on timed rounds, once everyone answered, or after close", () => {
  const one = room("see_your_match" as GameMode, true);
  const local = round(one, question());
  applyRoundTiming(one, local, false);
  local.answers.a = "yes";
  assert.equal(startPartnerCountdown(one, local, 1_005_000), null);

  const two = room("see_your_match" as GameMode);
  const trivia = round(two, question({ isTrivia: true }));
  applyRoundTiming(two, trivia, false);
  trivia.answers.a = "x";
  const before = trivia.closesAt;
  assert.equal(startPartnerCountdown(two, trivia, 1_001_000), null);
  assert.equal(trivia.closesAt, before);

  const both = round(two, question());
  applyRoundTiming(two, both, false);
  both.answers.a = "yes";
  both.answers.b = "no";
  assert.equal(startPartnerCountdown(two, both, 1_001_000), null);

  const done = round(two, question());
  applyRoundTiming(two, done, false);
  done.answers.a = "yes";
  done.status = "completed";
  assert.equal(startPartnerCountdown(two, done, 1_001_000), null);

  // A round stored before this change (no `untimed`) behaves as before.
  const old = round(two, question());
  old.answers.a = "yes";
  assert.equal(startPartnerCountdown(two, old, 1_001_000), null);
});

test("timingPayload: cap only on two phones, nothing for timed rounds", () => {
  assert.deepEqual(timingPayload(room("see_your_match" as GameMode), question()), {
    untimed: true,
    capSeconds: UNTIMED_CAP_SECONDS,
  });
  assert.deepEqual(timingPayload(room("see_your_match" as GameMode, true), question()), {
    untimed: true,
  });
  assert.deepEqual(timingPayload(room("see_your_match" as GameMode), question({ isTrivia: true })), {});
  assert.deepEqual(timingPayload(room("draw" as GameMode), question()), {});
});

test("secondsUntil rounds up and never goes negative", () => {
  assert.equal(secondsUntil(10_000, 0), 10);
  assert.equal(secondsUntil(10_001, 0), 11);
  assert.equal(secondsUntil(5_000, 9_000), 0);
});
