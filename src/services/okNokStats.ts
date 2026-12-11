import { redis } from "../utils/redis.js";
import { OK_NOK_STAT_MIN_ANSWERS } from "../utils/okNok.js";

/**
 * "OK mu, NOK mu?": how every player so far answered each card, kept as two
 * counters per card in Redis (a few hundred cards, a few bytes each). The
 * app shows "x% said OK" under the reveal once a card has enough answers.
 */
const statKey = (questionId: string) => `okNokStat:${questionId}`;

export interface OkNokStat {
  /** Share of answers that were OK, 0-100, this round included. */
  okPercent: number;
  /** Answers counted. */
  answers: number;
}

/**
 * Counts this round's answers ("yes" = OK, "no" = NOK; blanks don't count)
 * and returns the card's share once it has enough answers. Never throws: a
 * missing stat only hides the line.
 */
export async function recordOkNokAnswers(
  questionId: string,
  answers: unknown[],
): Promise<OkNokStat | null> {
  try {
    const ok = answers.filter((a) => a === "yes").length;
    const counted = answers.filter((a) => a === "yes" || a === "no").length;
    const key = statKey(questionId);
    const results = await redis
      .multi()
      .hincrby(key, "ok", ok)
      .hincrby(key, "n", counted)
      .exec();
    const total = Number(results?.[1]?.[1] ?? 0);
    const okTotal = Number(results?.[0]?.[1] ?? 0);
    if (!Number.isFinite(total) || total < OK_NOK_STAT_MIN_ANSWERS) return null;
    return { okPercent: Math.round((okTotal / total) * 100), answers: total };
  } catch (error) {
    console.error("⚠️ ok_nok stat failed:", error);
    return null;
  }
}
