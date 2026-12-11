/**
 * "OK mu, NOK mu?" (ok_nok): a fast deck of situations, both players tap OK
 * or NOK at once, the answers flash up together and the next card follows.
 *
 * Questions are plain yes/no rows ("yes" = OK, "no" = NOK), so a round scores
 * like see_your_match (same answer = match), unweighted. What's new is the
 * pace: a short reveal, no "next" button on one phone, and a short clock for
 * whoever is left once the partner has tapped.
 */

/** Cards in one game. */
export const OK_NOK_QUESTION_COUNT = 15;
/** Once the partner has tapped, whoever is left gets this long. */
export const OK_NOK_QUESTION_DURATION = 10;
/** The reveal flashes on the card, then the next card comes. */
export const OK_NOK_RESULT_DISPLAY_DURATION = 2.2;
/**
 * "x% of couples said OK" shows once this many answers were counted for the
 * card; with fewer the share is noise.
 */
export const OK_NOK_STAT_MIN_ANSWERS = 30;

/** A yes/no row; anything with options or typed answers can't be a card. */
export const isOkNokCard = (question: {
  haveAnswers?: boolean;
  questionType?: string;
}): boolean => !question.haveAnswers && (question.questionType ?? "choice") === "choice";
