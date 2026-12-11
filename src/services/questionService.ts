import {
  Question,
  Category,
  QuestionType,
  MIN_MATCH_WEIGHT,
  MAX_MATCH_WEIGHT,
} from "../types.js";
import { LANGS, QuestionAnswers, QuestionTexts } from "../languages.js";
import { AnswerKey, parseAnswerKey } from "../utils/trivia.js";
import { isRankable, RANK_IT_MAX_ITEMS, RANK_IT_MIN_ITEMS } from "../utils/rankIt.js";
import { isScaleQuestion } from "../utils/scale.js";
import { isOkNokCard } from "../utils/okNok.js";
import { isDrawWord } from "../utils/draw.js";

// Raw `correct_answer` per question id. Answer keys don't change during a game
// and must not ride along on the room (it's sent to clients), so they live here.
const ANSWER_KEY_CACHE_LIMIT = 5000;
const answerKeyCache = new Map<string, unknown>();

function cacheAnswerKey(id: string, raw: unknown) {
  if (answerKeyCache.size >= ANSWER_KEY_CACHE_LIMIT) {
    const oldest = answerKeyCache.keys().next().value;
    if (oldest !== undefined) answerKeyCache.delete(oldest);
  }
  answerKeyCache.set(id, raw);
}

/**
 * Reads `correct_answer` for these ids into the cache. Failures (e.g. the
 * column isn't migrated yet) leave every question as a regular one.
 */
async function loadAnswerKeys(ids: string[], supabaseAdmin: any): Promise<void> {
  if (!ids.length) return;
  try {
    const { data, error } = await supabaseAdmin
      .from("questions")
      .select("id, correct_answer")
      .in("id", ids);
    if (error) throw error;
    for (const row of data || []) cacheAnswerKey(row.id, row.correct_answer ?? null);
  } catch (error) {
    console.warn("⚠️ Could not read correct_answer, no trivia grading:", error);
  }
}

/** The answer key of a trivia question; fetched again if this process hasn't seen it. */
export async function getAnswerKey(
  question: Question,
  supabaseAdmin: any,
): Promise<AnswerKey | null> {
  if (!answerKeyCache.has(question.id) && supabaseAdmin) {
    await loadAnswerKeys([question.id], supabaseAdmin);
  }
  const key = parseAnswerKey(answerKeyCache.get(question.id), question);
  if (key) question.isTrivia = true;
  return key;
}

// Questions can be filtered out after the RPC (text questions for old clients,
// keyless questions in trivia categories), so it is asked for extra rows.
const OVERFETCH_FACTOR = 3;

const parseQuestionType = (value: unknown): QuestionType =>
  value === "text" ? "text" : "choice";

/**
 * The RPC may return a fixed column list that predates `question_type`; in that
 * case look the types up directly. Any failure (e.g. the column doesn't exist
 * yet) falls back to treating every question as "choice", i.e. the old behavior.
 */
async function resolveQuestionTypes(
  rows: any[],
  supabaseAdmin: any
): Promise<Map<string, QuestionType>> {
  const types = new Map<string, QuestionType>();
  const missing: string[] = [];

  for (const row of rows) {
    if (row && "question_type" in row) {
      types.set(row.id, parseQuestionType(row.question_type));
    } else if (row?.id) {
      missing.push(row.id);
    }
  }

  if (missing.length === 0) return types;

  try {
    const { data, error } = await supabaseAdmin
      .from("questions")
      .select("id, question_type")
      .in("id", missing);

    if (error) throw error;

    for (const row of data || []) {
      types.set(row.id, parseQuestionType(row.question_type));
    }
  } catch (error) {
    console.warn(
      "⚠️ Could not read question_type, treating questions as choice:",
      error
    );
  }

  return types;
}

const parseMatchWeight = (value: unknown): number | undefined =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= MIN_MATCH_WEIGHT &&
  value <= MAX_MATCH_WEIGHT
    ? value
    : undefined;

/**
 * Same fallback as resolveQuestionTypes: read `match_weight` from the RPC rows
 * or look it up. Any failure (e.g. the column isn't migrated yet) leaves every
 * question at the default weight, which scores like before.
 */
async function resolveMatchWeights(
  rows: any[],
  supabaseAdmin: any
): Promise<Map<string, number>> {
  const weights = new Map<string, number>();
  const missing: string[] = [];

  for (const row of rows) {
    if (row && "match_weight" in row) {
      const weight = parseMatchWeight(row.match_weight);
      if (weight !== undefined) weights.set(row.id, weight);
    } else if (row?.id) {
      missing.push(row.id);
    }
  }

  if (missing.length === 0) return weights;

  try {
    const { data, error } = await supabaseAdmin
      .from("questions")
      .select("id, match_weight")
      .in("id", missing);

    if (error) throw error;

    for (const row of data || []) {
      const weight = parseMatchWeight(row.match_weight);
      if (weight !== undefined) weights.set(row.id, weight);
    }
  } catch (error) {
    console.warn("⚠️ Could not read match_weight, using the default weight:", error);
  }

  return weights;
}

/**
 * Candidate rows, unseen by `appUserIds` first (migrations/20261023_seen_questions.sql).
 * Without players, or when that RPC fails (e.g. not migrated yet), plain random.
 */
async function fetchCandidateRows(
  category: Category,
  limit: number,
  appUserIds: string[],
  supabaseAdmin: any
): Promise<{ data: any[] | null; error: unknown }> {
  if (appUserIds.length > 0) {
    const fresh = await supabaseAdmin.rpc("get_fresh_questions", {
      p_category_id: category,
      p_count: limit,
      p_app_user_ids: appUserIds,
    });
    if (!fresh.error) return fresh;
    console.warn(
      "⚠️ get_fresh_questions failed, picking without play history:",
      fresh.error
    );
  }
  return supabaseAdmin.rpc("get_random_questions", {
    p_category_id: category,
    p_count: limit,
  });
}

/**
 * Remembers that these players have played these questions. Never throws:
 * a game must not fail over its history.
 */
export async function markQuestionsSeen(
  appUserIds: string[],
  questionIds: string[],
  supabaseAdmin: any
): Promise<void> {
  if (!supabaseAdmin || appUserIds.length === 0 || questionIds.length === 0) {
    return;
  }
  try {
    const { error } = await supabaseAdmin.rpc("mark_questions_seen", {
      p_app_user_ids: appUserIds,
      p_question_ids: questionIds,
    });
    if (error) throw error;
  } catch (error) {
    console.warn("⚠️ Could not save seen questions:", error);
  }
}

/**
 * Fetch random questions from Supabase using RPC function
 * Randomization is done at database level using PostgreSQL's RANDOM() function
 * @param category - Question category (category_id in database)
 * @param count - Number of questions to fetch (default: 10)
 * @param supabaseAdmin - Supabase admin client (with service role key)
 * @param options.includeText - false drops free-text questions (some player's app can't show them)
 * @param options.appUserIds - the players; questions none of them has seen come first
 * @param options.rankable - keep only questions with RANK_IT_MIN_ITEMS-RANK_IT_MAX_ITEMS options (rank_it)
 * @param options.scalable - keep only questions with exactly two options, the slider's ends (scale)
 * @param options.drawable - keep only words with their three look-alikes (draw)
 * @returns Array of questions
 */
export async function fetchRandomQuestions(
  category: Category,
  count: number,
  supabaseAdmin: any,
  options: {
    includeText?: boolean;
    appUserIds?: string[];
    rankable?: boolean;
    scalable?: boolean;
    drawable?: boolean;
    /** ok_nok: only yes/no rows (a card is one situation, OK or NOK). */
    yesNoOnly?: boolean;
  } = {}
): Promise<Question[]> {
  if (!supabaseAdmin) {
    throw new Error("Supabase admin client is required");
  }

  const includeText = options.includeText ?? true;

  try {
    // Always overfetch: text questions may be dropped below, and in a trivia
    // category so are questions that have no answer key. The filters keep the
    // RPC's order, so unseen questions still come first.
    const { data, error } = await fetchCandidateRows(
      category,
      count * OVERFETCH_FACTOR,
      options.appUserIds ?? [],
      supabaseAdmin
    );

    if (error) {
      console.error("Error fetching questions from Supabase RPC:", error);
      throw new Error("Failed to fetch questions");
    }

    if (!data || data.length === 0) {
      console.error("No questions found for category:", category);
      throw new Error("No questions available");
    }

    const types = await resolveQuestionTypes(data, supabaseAdmin);

    // Map database results to Question interface
    const questions: Question[] = data.map((q: any) => {
      // Handle texts: ensure all language fields exist
      const rawTexts =
        q.texts && typeof q.texts === "object" && !Array.isArray(q.texts) ? q.texts : {};
      const texts = Object.fromEntries(
        // A language without its text (added before that language existed) shows English.
        LANGS.map((lang) => [`text_${lang}`, rawTexts[`text_${lang}`] || rawTexts.text_en || ""]),
      ) as QuestionTexts;

      const questionType = types.get(q.id) ?? "choice";

      // Handle answers: multi-language object or null
      let answers: Question["answers"] = null;

      if (
        questionType === "choice" &&
        q.answers !== null &&
        q.answers !== undefined &&
        typeof q.answers === "object" &&
        !Array.isArray(q.answers) &&
        LANGS.some((lang) => `answers_${lang}` in q.answers)
      ) {
        // Multi-language format: { answers_en: [], answers_tr: [], ... }. A
        // language without its list gets the English one, so every list has
        // the same options in the same order.
        const english: string[] = q.answers.answers_en || [];
        answers = Object.fromEntries(
          LANGS.map((lang) => {
            const list = q.answers[`answers_${lang}`];
            return [
              `answers_${lang}`,
              Array.isArray(list) && (list.length === english.length || !english.length)
                ? list
                : english,
            ];
          }),
        ) as QuestionAnswers;
      }
      // Otherwise keep as null (for yes/no questions or invalid data)

      return {
        id: q.id,
        texts: texts,
        category: q.category_id,
        haveAnswers: questionType === "choice" && (q.have_answers || false),
        answers: answers,
        questionType,
      };
    });

    const shown = includeText
      ? questions
      : questions.filter((q) => q.questionType !== "text");
    const candidates = options.rankable
      ? shown.filter(isRankable)
      : options.scalable
        ? shown.filter(isScaleQuestion)
        : options.drawable
          ? shown.filter(isDrawWord)
          : options.yesNoOnly
            ? shown.filter(isOkNokCard)
            : shown;
    if (options.rankable && candidates.length < shown.length) {
      console.warn(
        `⚠️ ${shown.length - candidates.length} question(s) in rank category ${category} don't have ${RANK_IT_MIN_ITEMS}-${RANK_IT_MAX_ITEMS} options and were skipped`
      );
    }
    if (options.scalable && candidates.length < shown.length) {
      console.warn(
        `⚠️ ${shown.length - candidates.length} question(s) in scale category ${category} don't have exactly 2 options and were skipped`
      );
    }

    await loadAnswerKeys(
      candidates.map((q) => q.id),
      supabaseAdmin
    );
    for (const q of candidates) {
      if (parseAnswerKey(answerKeyCache.get(q.id), q)) q.isTrivia = true;
    }

    // A trivia game can't grade a question without a key, so once any
    // question in the category has one, the ones without are left out.
    const keyed = candidates.filter((q) => q.isTrivia);
    if (keyed.length > 0 && keyed.length < candidates.length) {
      console.warn(
        `⚠️ ${candidates.length - keyed.length} question(s) in trivia category ${category} have no correct_answer and were skipped`
      );
    }
    const playable = (keyed.length > 0 ? keyed : candidates).slice(0, count);

    if (playable.length === 0) {
      console.error("No playable questions found for category:", category);
      throw new Error("No questions available");
    }

    if (playable.length < count) {
      console.warn(
        `⚠️ Only found ${playable.length} questions in category, requested ${count}`
      );
    }

    const playableIds = new Set(playable.map((q) => q.id));
    const weights = await resolveMatchWeights(
      data.filter((row: any) => playableIds.has(row?.id)),
      supabaseAdmin
    );
    for (const q of playable) {
      const weight = weights.get(q.id);
      if (weight !== undefined && !q.isTrivia) q.matchWeight = weight;
    }

    return playable;
  } catch (error) {
    console.error("Error in fetchRandomQuestions:", error);
    throw error;
  }
}
