import { isLocalRoom, LOCAL_UNTIMED_FALLBACK_SECONDS, localRoundSeconds } from "./localPlay.js";
import { Question, QuestionRound, Room, RoomSettings } from "./types.js";
import { getQuestionDuration } from "./utils/helpers.js";

/**
 * When a round closes.
 *
 * Trivia and Draw It keep their clock. Every other round is untimed: nobody
 * is rushed until their partner has answered, and from then on they get the
 * question's usual time (`getQuestionDuration`). On one phone there is no
 * clock at all. If nobody answers, the round still closes at a cap, so a
 * game can't hang on two phones that were put down.
 *
 * Older apps don't know any of this: they get `duration` as before, run their
 * own clock from the start and send a blank answer when it runs out. That
 * blank counts as their answer and starts the partner's countdown, so mixed
 * rooms keep working.
 */

/** Two phones, nobody answered yet: the round closes this long after it started. */
export const UNTIMED_CAP_SECONDS = parseInt(process.env.UNTIMED_CAP_SECONDS || "120", 10);

/**
 * scenario: no clock at all, on two phones or one; the partner gets no
 * countdown either. This only ends a game whose phones were put down.
 */
export const SCENARIO_CAP_SECONDS = parseInt(process.env.SCENARIO_CAP_SECONDS || "1200", 10);

/** Turned off without a code change: `UNTIMED_ROUNDS=off` brings every clock back. */
const untimedRoundsEnabled = () => process.env.UNTIMED_ROUNDS !== "off";

/** Whether this question waits for the players instead of running a clock from the start. */
export function isUntimedQuestion(
  settings: Pick<RoomSettings, "mode">,
  question: Question | null | undefined,
): boolean {
  if (!question) return false;
  // Writing a paragraph never had a clock, kill switch or not.
  if (question.scenario) return true;
  if (!untimedRoundsEnabled()) return false;
  // General knowledge: without a clock the answer is one search away.
  if (question.isTrivia) return false;
  // Drawing against the clock is part of the game.
  if (settings.mode === "draw" || question.drawIt) return false;
  return true;
}

/** Seconds from the round's start until it closes, if nobody shortens it. */
export function roundSeconds(room: Room, question: Question, isFirstRound: boolean): number {
  if (question.scenario) return SCENARIO_CAP_SECONDS + (isFirstRound ? FIRST_ROUND_EXTRA_SECONDS : 0);
  const questionSeconds = getQuestionDuration(room.settings, question);
  const local = isLocalRoom(room);
  // Draw It on one phone: guessing has no clock, this only catches a phone
  // that was put down mid-game.
  const localUntimedDraw = local && question.drawIt?.phase === "guess";
  const base = isUntimedQuestion(room.settings, question)
    ? local
      ? LOCAL_UNTIMED_FALLBACK_SECONDS
      : UNTIMED_CAP_SECONDS
    : localUntimedDraw
      ? LOCAL_UNTIMED_FALLBACK_SECONDS
      : local
        ? localRoundSeconds(questionSeconds)
        : questionSeconds;
  return base + (isFirstRound ? FIRST_ROUND_EXTRA_SECONDS : 0);
}

/** The first question appears after the app's start countdown. */
export const FIRST_ROUND_EXTRA_SECONDS = 5;

/** Sets `untimed` and `closesAt` on a round that was just created. */
export function applyRoundTiming(room: Room, round: QuestionRound, isFirstRound: boolean): void {
  const startedAt = round.startedAt ?? Date.now();
  round.untimed = isUntimedQuestion(room.settings, round.question) || undefined;
  round.closesAt = startedAt + roundSeconds(room, round.question, isFirstRound) * 1000;
}

/**
 * Someone answered an untimed round on two phones: the other player now has
 * the question's usual time, or what's left before the cap if that is less.
 * Returns when the round now closes (null: no clock for the partner here),
 * and whether that moved, so the round timer has to be set again.
 */
export function startPartnerCountdown(
  room: Room,
  round: QuestionRound,
  now = Date.now(),
): { closesAt: number; moved: boolean } | null {
  if (!round.untimed || isLocalRoom(room) || round.status !== "waiting_answers") return null;
  // scenario: the partner keeps writing at their own pace.
  if (round.question.scenario) return null;
  // Everyone in: the round completes now, nothing to count down.
  if (Object.values(round.answers).every((answer) => answer !== null)) return null;
  const countdownEnd = now + getQuestionDuration(room.settings, round.question) * 1000;
  if (round.closesAt !== undefined && round.closesAt <= countdownEnd) {
    return { closesAt: round.closesAt, moved: false };
  }
  round.closesAt = countdownEnd;
  return { closesAt: countdownEnd, moved: true };
}

/** Whole seconds left until `closesAt`, as the apps count them. */
export const secondsUntil = (closesAt: number, now = Date.now()): number =>
  Math.max(0, Math.ceil((closesAt - now) / 1000));

/**
 * Extra fields for "game-started" / "next-question" (and a manual-advance
 * `nextQuestion`). Newer apps read them; `duration` stays as it was for older ones.
 */
export function timingPayload(
  room: Room,
  question: Question,
): { untimed: true; capSeconds?: number } | Record<string, never> {
  if (!isUntimedQuestion(room.settings, question)) return {};
  if (question.scenario) return { untimed: true };
  // One phone has no cap the players should see.
  return isLocalRoom(room) ? { untimed: true } : { untimed: true, capSeconds: UNTIMED_CAP_SECONDS };
}
