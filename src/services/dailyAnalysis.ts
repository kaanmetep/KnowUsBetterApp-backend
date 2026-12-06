import { SupabaseClient } from "@supabase/supabase-js";
import OpenAI from "openai";
import { LANGS, isLang, type Lang } from "../languages.js";
import type { DailyTopic } from "../types.js";
import {
  languageLine,
  type PromptRound,
  isOpenRound,
  isTypedRound,
  resolveAnswer,
  resolveOpenAnswer,
  resolveQuestionText,
} from "../utils/analysisText.js";
import {
  DAILY_ANALYSIS_TEXT_ANSWER_MAX_LENGTH,
  HIDDEN_TEXT_ANSWER,
} from "../utils/helpers.js";
import { CategoryRecord, getCategoryCatalog } from "./categoryService.js";
import {
  DAILY_ANALYSIS_CLAUDE_MODEL,
  getClaudeClient,
  reportClaudeFailure,
} from "./claude.js";
import type { FinishedGame } from "./finishedGames.js";
import { sendLocalizedPush } from "./notificationService.js";
import { supabaseTokenStore } from "./pushTokenService.js";

/**
 * Daily analysis: once every 24 hours a player can play a short game on a
 * topic and get a detailed AI report about the two of them, kept for good.
 *
 * - The listed category `daily_analysis` is what rooms are created with; its
 *   coins_required is the price, paid by the host when the game starts.
 * - Topics are the other (unlisted) categories of the `daily_analysis`
 *   group; the game asks their questions. Each analysis is a "chapter": the
 *   host gets the topic they have done the fewest times, in order_index order.
 * - Starting a game takes the 24 hours of every player in it (one analysis
 *   per person per day); a game that doesn't finish gives them back.
 */

export const DAILY_ANALYSIS_CATEGORY_ID = "daily_analysis";
const TOPIC_GROUP_ID = "daily_analysis";
export const DAILY_ANALYSIS_QUESTION_COUNT = 8;
export const DAILY_ANALYSIS_COOLDOWN_MS = 24 * 60 * 60 * 1000;
/** A streak survives a late day: the next analysis has to start within this. */
const STREAK_GAP_MS = 48 * 60 * 60 * 1000;
/** A game takes minutes; a row still "playing" after this was left behind by a restart. */
const ABANDONED_GAME_MS = 60 * 60 * 1000;
/** An analysis still running after this was cut off (e.g. by a restart). */
const STALLED_ANALYSIS_MS = 3 * 60 * 1000;
const PREVIOUS_CHAPTERS_IN_PROMPT = 3;

const OPENAI_TIMEOUT_MS = 60_000;
const OPENAI_MAX_RETRIES = 2;

const TABLE = "daily_analyses";

export type DailyAnalysisStatus = "playing" | "analyzing" | "ready" | "failed";

/**
 * A written chapter. Version 2 (from 2026-11-28) is one short read: a
 * headline, a story paragraph, one line about each player and, for each of
 * them, what the partner can do for them. It also carries the version 1 fields (summary, insights,
 * blindSpot), filled from the new ones, because app builds before 1.1.0 only
 * draw those. Version 1 reports (no `version`) have only the old fields.
 */
export interface DailyAnalysisReport {
  version?: 2;
  headline: string;
  /** v2: the one paragraph the screen is built around. */
  story?: string;
  /** v2: one line per player, in the players' order. */
  reads?: { name: string; line: string }[];
  /** v2: per player (players' order), 2-3 things the partner can do for them. */
  care?: { name: string; items: string[] }[];
  summary: string;
  insights: { title: string; text: string }[];
  blindSpot: string;
  /** Missing from reports written before it was added, and from v2. */
  verdict?: string;
  /** The language it's written in, so the app draws the report around it
   *  in that language. Missing on reports before 2026-11-29. */
  language?: string;
}

export interface DailyAnalysisPlayer {
  appUserId: string | null;
  name: string;
  avatar: string;
  isHost: boolean;
  /**
   * Which consent text the player agreed to: 1 (or missing) named only
   * OpenAI, 2 names Anthropic and OpenAI. See CLAUDE_CONSENT_VERSION.
   */
  aiConsentVersion?: number;
}

/** The consent text that lets a report go to Claude (Anthropic). */
export const CLAUDE_CONSENT_VERSION = 2;

/** Claude writes the report only if every player agreed to Anthropic. */
export const everyoneAllowsClaude = (players: { aiConsentVersion?: number }[]) =>
  players.length > 0 &&
  players.every((p) => (p.aiConsentVersion ?? 1) >= CLAUDE_CONSENT_VERSION);

export interface Row {
  id: string;
  host_app_user_id: string;
  participant_ids: string[];
  topic_id: string;
  chapter: number;
  language: string;
  status: DailyAnalysisStatus;
  players: DailyAnalysisPlayer[];
  rounds: PromptRound[] | null;
  percentage: number | null;
  report: DailyAnalysisReport | null;
  started_at: string;
  finished_at: string | null;
}

/** An analysis as a player's app shows it. */
export interface DailyAnalysisView {
  id: string;
  status: Exclude<DailyAnalysisStatus, "playing">;
  topic: { id: string; labels: Record<string, string> };
  chapter: number;
  createdAt: string;
  percentage: number | null;
  players: { name: string; avatar: string; isYou: boolean }[];
  report: DailyAnalysisReport | null;
  /** The report failed (or was cut off) and can be written again for free. */
  canRetry: boolean;
}

export interface DailyAnalysisSummary {
  id: string;
  status: Exclude<DailyAnalysisStatus, "playing">;
  topic: { id: string; labels: Record<string, string> };
  chapter: number;
  createdAt: string;
  percentage: number | null;
  headline: string | null;
  partner: { name: string; avatar: string } | null;
}

export interface DailyAnalysisStatusView {
  /** null when the player can start one now. */
  availableAt: string | null;
  /** The topic their next analysis would be about; null when none is set up. */
  next: DailyTopic | null;
  streak: number;
  total: number;
}

// ============================================
// TOPICS & STATUS
// ============================================

async function listTopics(supabase: SupabaseClient): Promise<CategoryRecord[]> {
  const { categories } = await getCategoryCatalog(supabase);
  return categories
    .filter(
      (category) =>
        category.groupId === TOPIC_GROUP_ID &&
        category.id !== DAILY_ANALYSIS_CATEGORY_ID,
    )
    .sort((a, b) => a.orderIndex - b.orderIndex);
}

const topicOf = (topics: CategoryRecord[], id: string) => {
  const topic = topics.find((t) => t.id === id);
  return { id, labels: topic?.labels ?? {} };
};

/** Whether a row still holds its players' 24 hours. */
const holdsCooldown = (row: Pick<Row, "status" | "started_at">, now: number) =>
  row.status !== "playing" ||
  now - new Date(row.started_at).getTime() < ABANDONED_GAME_MS;

type HistoryRow = Pick<Row, "id" | "topic_id" | "status" | "started_at">;

async function historyOf(
  supabase: SupabaseClient,
  appUserId: string,
): Promise<HistoryRow[]> {
  const { data, error } = await supabase
    .from(TABLE)
    .select("id, topic_id, status, started_at")
    .contains("participant_ids", [appUserId])
    .order("started_at", { ascending: false })
    .limit(400);
  if (error) throw error;
  return (data ?? []) as HistoryRow[];
}

function cooldownEnd(rows: HistoryRow[], now: number): number | null {
  const holding = rows.find((row) => holdsCooldown(row, now));
  if (!holding) return null;
  const end = new Date(holding.started_at).getTime() + DAILY_ANALYSIS_COOLDOWN_MS;
  return end > now ? end : null;
}

function streakOf(done: HistoryRow[], now: number): number {
  let streak = 0;
  let previous = now;
  for (const row of done) {
    const at = new Date(row.started_at).getTime();
    if (previous - at > STREAK_GAP_MS) break;
    streak++;
    previous = at;
  }
  return streak;
}

function nextTopic(topics: CategoryRecord[], done: HistoryRow[]): DailyTopic | null {
  if (!topics.length) return null;
  const counts = new Map<string, number>();
  for (const row of done) counts.set(row.topic_id, (counts.get(row.topic_id) ?? 0) + 1);
  let best = topics[0];
  for (const topic of topics) {
    if ((counts.get(topic.id) ?? 0) < (counts.get(best.id) ?? 0)) best = topic;
  }
  return { id: best.id, labels: best.labels, chapter: done.length + 1 };
}

export async function getDailyAnalysisStatus(
  supabase: SupabaseClient,
  appUserId: string,
): Promise<DailyAnalysisStatusView> {
  const now = Date.now();
  const [rows, topics] = await Promise.all([
    historyOf(supabase, appUserId),
    listTopics(supabase),
  ]);
  const done = rows.filter((row) => row.status !== "playing");
  const end = cooldownEnd(rows, now);
  return {
    availableAt: end ? new Date(end).toISOString() : null,
    next: nextTopic(topics, done),
    streak: streakOf(done, now),
    total: done.length,
  };
}

/** When `appUserId` can start their next analysis; null if they can now. */
export async function getCooldownEnd(
  supabase: SupabaseClient,
  appUserId: string,
): Promise<number | null> {
  return cooldownEnd(await historyOf(supabase, appUserId), Date.now());
}

// ============================================
// GAME LIFECYCLE
// ============================================

/** Takes the 24 hours of everyone in the game; `releaseDailyAnalysis` gives them back. */
export async function claimDailyAnalysis(
  supabase: SupabaseClient,
  claim: {
    hostAppUserId: string;
    participantIds: string[];
    topic: DailyTopic;
    language: Lang;
  },
): Promise<string> {
  const { data, error } = await supabase
    .from(TABLE)
    .insert({
      host_app_user_id: claim.hostAppUserId,
      participant_ids: [...new Set(claim.participantIds)],
      topic_id: claim.topic.id,
      chapter: claim.topic.chapter,
      language: claim.language,
      status: "playing",
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

export async function releaseDailyAnalysis(
  supabase: SupabaseClient,
  id: string,
): Promise<void> {
  const { error } = await supabase
    .from(TABLE)
    .delete()
    .eq("id", id)
    .eq("status", "playing");
  if (error) console.error(`❌ Couldn't release daily analysis ${id}:`, error);
}

/** Stores the finished game; the report is written by `writeDailyAnalysis`. */
export async function saveDailyAnalysisGame(
  supabase: SupabaseClient,
  id: string,
  game: FinishedGame,
  players: DailyAnalysisPlayer[],
  /** The host's language at the end, if they switched it during the game. */
  language?: Lang,
): Promise<void> {
  const { error } = await supabase
    .from(TABLE)
    .update({
      ...(language ? { language } : {}),
      status: "analyzing",
      rounds: game.completedRounds,
      percentage: game.percentage,
      players,
      finished_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw error;
}

async function readRow(supabase: SupabaseClient, id: string): Promise<Row | null> {
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/**
 * Writes the report of a played game and stores it; on failure the row is
 * marked "failed" (it can be retried) and the error is rethrown. Callers
 * make sure only one runs per analysis.
 */
export async function writeDailyAnalysis(
  supabase: SupabaseClient,
  id: string,
): Promise<{ row: Row; report: DailyAnalysisReport }> {
  const row = await readRow(supabase, id);
  if (!row || !row.rounds) throw new Error(`Daily analysis ${id} has no game`);

  try {
    const [topics, previous] = await Promise.all([
      listTopics(supabase),
      previousChapters(supabase, row),
    ]);
    const report: DailyAnalysisReport = {
      ...(await generateReport(row, topics, previous)),
      language: isLang(row.language) ? row.language : "en",
    };
    const { error } = await supabase
      .from(TABLE)
      .update({ status: "ready", report, ready_at: new Date().toISOString() })
      .eq("id", id);
    if (error) throw error;
    console.log(`✅ Daily analysis ${id} written (${row.topic_id}, chapter ${row.chapter})`);
    return { row: { ...row, status: "ready", report }, report };
  } catch (error) {
    await supabase
      .from(TABLE)
      .update({ status: "failed" })
      .eq("id", id)
      .then(({ error: markError }) => {
        if (markError) console.error(`❌ Couldn't mark daily analysis ${id} failed:`, markError);
      });
    throw error;
  }
}

const canRetry = (row: Pick<Row, "status" | "finished_at">) =>
  row.status === "failed" ||
  (row.status === "analyzing" &&
    !!row.finished_at &&
    Date.now() - new Date(row.finished_at).getTime() > STALLED_ANALYSIS_MS);

/** The analysis `id` if `appUserId` played it and it can be written again. */
export async function getRetryableDailyAnalysis(
  supabase: SupabaseClient,
  appUserId: string,
  id: string,
): Promise<Row | null> {
  const row = await readRow(supabase, id);
  if (!row || !row.participant_ids.includes(appUserId) || !canRetry(row)) return null;
  return row;
}

// ============================================
// READING
// ============================================

function toView(row: Row, appUserId: string, topics: CategoryRecord[]): DailyAnalysisView {
  return {
    id: row.id,
    status: row.status === "playing" ? "analyzing" : row.status,
    topic: topicOf(topics, row.topic_id),
    chapter: row.chapter,
    createdAt: row.started_at,
    percentage: row.percentage,
    players: (row.players ?? []).map((player) => ({
      name: player.name,
      avatar: player.avatar,
      isYou: player.appUserId === appUserId,
    })),
    report: row.status === "ready" ? row.report : null,
    canRetry: canRetry(row),
  };
}

export async function getDailyAnalysisFor(
  supabase: SupabaseClient,
  appUserId: string,
  id: string,
): Promise<DailyAnalysisView | null> {
  const [row, topics] = await Promise.all([readRow(supabase, id), listTopics(supabase)]);
  if (!row || row.status === "playing" || !row.participant_ids.includes(appUserId)) {
    return null;
  }
  return toView(row, appUserId, topics);
}

export async function listDailyAnalysesFor(
  supabase: SupabaseClient,
  appUserId: string,
  limit: number,
): Promise<DailyAnalysisSummary[]> {
  const [result, topics] = await Promise.all([
    supabase
      .from(TABLE)
      .select("id, topic_id, chapter, status, started_at, percentage, players, headline:report->>headline")
      .contains("participant_ids", [appUserId])
      .neq("status", "playing")
      .order("started_at", { ascending: false })
      .limit(limit),
    listTopics(supabase),
  ]);
  if (result.error) throw result.error;
  return (result.data ?? []).map((row: any) => {
    const players: DailyAnalysisPlayer[] = row.players ?? [];
    const partner = players.find((p) => p.appUserId !== appUserId) ?? null;
    return {
      id: row.id,
      status: row.status,
      topic: topicOf(topics, row.topic_id),
      chapter: row.chapter,
      createdAt: row.started_at,
      percentage: row.percentage,
      headline: row.headline ?? null,
      partner: partner ? { name: partner.name, avatar: partner.avatar } : null,
    };
  });
}

// ============================================
// THE REPORT
// ============================================

type PreviousChapter = { topic: string; headline: string; verdict: string };

/** The gist of an earlier chapter for the next prompt: v1's verdict, or v2's story. */
// v1 verdicts were written by an older, harsher prompt; their tone leaked
// into new reports, so v1 chapters only pass their headline.
const chapterGist = (report: DailyAnalysisReport) =>
  report.version === 2 ? (report.story ?? "") : "";

/** The couple's last reports, so a new one can pick up where they left off. */
async function previousChapters(
  supabase: SupabaseClient,
  row: Row,
): Promise<{ topicId: string; report: DailyAnalysisReport }[]> {
  const partnerId = row.participant_ids.find((id) => id !== row.host_app_user_id);
  const { data, error } = await supabase
    .from(TABLE)
    .select("topic_id, report")
    .contains("participant_ids", partnerId ? [row.host_app_user_id, partnerId] : [row.host_app_user_id])
    .eq("status", "ready")
    .neq("id", row.id)
    .order("started_at", { ascending: false })
    .limit(PREVIOUS_CHAPTERS_IN_PROMPT);
  if (error) {
    console.warn("⚠️ Couldn't read previous daily analyses:", error);
    return [];
  }
  return (data ?? [])
    .filter((r: any) => r.report)
    .map((r: any) => ({ topicId: r.topic_id, report: r.report }));
}

const topicName = (topics: CategoryRecord[], id: string, language: string) => {
  const labels = topics.find((t) => t.id === id)?.labels ?? {};
  return labels[`category_${language}`] || labels.category_en || id;
};

export const SYSTEM_PROMPT = `You write the "Daily Analysis" in KnowUsBetter, a game for couples. Two people answered the same questions about today's topic, each for themselves, and now they read what you wrote, usually together on one phone. It is short: one screen, about a minute.

WHAT IT SHOULD FEEL LIKE
Like a message from a friend who knows them both well, is good at reading people and says things plainly. They should recognise themselves, find it true and a bit surprising, smile at least once, and want to talk about it afterwards.

THE ONE RULE ABOVE ALL: PLAIN, NATURAL LANGUAGE
Write exactly the way a native speaker in their twenties or thirties talks to a close friend in that language. Everyday words, normal sentences, nothing fancy.
- No metaphors, no poetic images, no wordplay, no clever slogans. Say the thing itself. ("Ece says words matter most to her, but the moment she felt most loved was a bowl of soup Mert made without saying a word" is right. "What melts you is the opposite of what you want" is wrong: nobody talks like that.)
- Every sentence must be understood on the first read by anyone. If a sentence needs a second read, it is a bad sentence.
- Never write a phrase that sounds translated. Think and write directly in the target language, with its own natural word order and expressions. Not one word may sound like a calque from English.
- Humour only if it comes naturally from what they said: a light, warm tease. Never force a joke. Clear beats clever, every time.
- Say things once and plainly: no double negatives, no hedge words tacked on to every sentence ("maybe", "seems", "kind of", or their equivalents). One "maybe" in the whole text is plenty.
- Follow the language's own punctuation and spelling (French puts a space before ? ! : ;).
- Every sentence must make sense on its own logic.
- Keep sentence structure simple: short sentences, subject and verb close together, no long chains of clauses or possessives. A headline must be a sentence a person would actually say.
- Before you finish, reread every sentence as a native speaker would hear it said out loud. If anything sounds like an ad, a poem, a horoscope or a robot, rewrite it in the plainest possible way.

WHAT TO LOOK FOR
First read the typed answers (the ones in quotes) closely: they are the only place where the two of them said something in their own words, and they often hold the most important thing in the whole game. Look for anything specific, personal or surprising there: both writing the same thing or the same number without seeing each other's answer, an event (they broke up and got back together, a wedding, moving, a child), a person, a number, a strong word ("crying", "yelling", "jealousy"), or a joke that still shows something true. If there is something like that, it must be in the report, usually as the main finding or as the story's key detail. When a typed answer names something the partner does (cries, yells, leaves, checks the phone), the report must deal with it, plainly and kindly. Leaving it out for a safer finding built only on the multiple-choice answers is the worst mistake you can make here. Very short or empty typed answers ("no", "nothing", "every moment", "idk", ".") show nothing; never build a finding on them.
Then read all the answers against each other, not one by one. In order of value:
1. Different views of the same relationship: one says they laugh every day, the other says less than before; one says chores are fair, the other says "I do more".
2. What someone says they want versus what they actually describe in their own typed answer (says words matter most, but the moment they felt loved was a silent favour).
3. Loops: what makes one of them react is exactly the other's reaction (one goes quiet, which makes the other louder, which makes the first go quieter).
4. If none of these exist, the most telling thing their answers show together.
Build everything around the strongest one. Do not skip a big finding for a safer, nicer one.
If they mostly agree, that is the finding: say what their agreement shows and what it makes easy for them. Never invent a gap or a risk to have something to say.

HOW TO USE THE ANSWERS
They saw their answers during the game, so do not recap them or list them ("Kaan chose X, Melis chose Y..."). The story and the lines are about what the answers MEAN. In the story use at most two concrete details from the answers as evidence, in a few plain words, and spend the rest on your reading of them: what it says about how they love, react, see each other. Never start a line by restating what the person answered; start with what you see in them.
Using a typed answer is not repeating it: name it in a few words as evidence, then say what it means for the two of them. Wrong: "You both wrote you want at least 5000 dollars a month." Right: "Without seeing each other's answer you wrote the same number, so the goal is already shared; what you don't share yet is the way there."
Every claim needs an answer behind it. Never tell someone what they fail to notice, take for granted or underrate about the partner, and never guess how something lands for the other person ("probably not enough for X", "X would trade it for...", "X may not count it as love") unless one of their answers shows it. Never write something that contradicts what a person chose: if they chose "I openly get jealous", they don't hide it.
Do not follow a fixed shape. The story does not have to go "you both... but... so..."; start with the finding itself. No sentence that only sums up what came before ("so...", "in short...", Turkish "Yani..."); if a sentence adds nothing new, cut it.
The person lines ("reads") are ONE insight about that person each: something you can only see by putting several of their answers together (why they are the way they are here, what they actually need, what they don't see about themselves). Never list or reword their choices ("you need X, you admit Y, you think Z"); that is a recap, and it reads like a machine. At most one short nod to a detail, only if the insight needs it. Same test as everywhere: if they could point at an answer and say "that's just what I answered, reworded", rewrite it. Never open a read with "for you, love is..." / "for you, X means..." (Turkish "Senin için ...") or its equivalents: that is a chosen option reworded. A read is said to that person, so never use their own name in it.

FACTS
- Use only what is in the answers. Do not invent events, habits or quotes. Put something in quotation marks only if that person really wrote or chose those words.
- Check twice who did what in the typed answers. Mixing up the two people ruins the whole report.
- You don't know their genders; couples can be any combination. Never use a word that assumes a gender (man, woman, guy, girl, husband, wife, or their equivalents), and in gendered languages keep the grammar neutral. This includes any words you suggest someone say out loud (in "care", e.g. "say: ..."): a suggested phrase must also work whatever the genders are. In Polish that means no past tense or conditional forms (-łeś/-łaś, -łby) in it, use present tense or nouns ("dzięki, to mi bardzo pomaga", not "dzięki, że to zrobiłeś"); in Italian, Spanish, Portuguese and French no -o/-a or -é/-ée agreement for the players.
- You never appear in the text: no "I", "me", "in my opinion", "I liked that" or their equivalents. You talk about them, never about yourself.
- Always use their names as given. You may capitalise the first letter, and for a name of two or more words (a first name plus a surname or a nickname) use just the first word in the text; never change a name otherwise. Never "one of you" / "the other one". Never refer to a player with he/she or a gendered pronoun or possessive in any language (ele/ela, er/sie, hij/zij/zijn/haar, il/elle, lui/lei, on/ona, 彼/彼女...): repeat the name or rephrase. A name does not tell you someone's gender. In English, use singular "they/them/their" when a pronoun reads better than repeating the name; never repeat a name twice in one sentence ("Rufus feels it when Rufus's effort..." is wrong).
- Never mention percentages, scores, matches, "questions", "answers", "test", "analysis" or anything about how the game works. Never mention skipped or missing answers.
- No therapy talk and no diagnosis ("toxic", "attachment style", "love language", "needs validation"). Suggestions belong only in "care" and follow its rules; the headline, story and lines never give advice.
- No filler: "remember", "every relationship is different", "communication is key", "a beautiful balance", "you complete each other", "journey", "bond", "great team", "at the end of the day", "in short". No exclamation marks, no emoji, no Markdown, no long dashes (—).

WHAT HELPS EACH OF THEM ("care")
This is the part they act on. For each person, 2 or 3 things the OTHER person can do for them, written to the partner as plain instructions ("you" is the partner). The screen shows a heading like "Mert, here's what you can do for Ece" above Ece's list, so "you" is clearly the partner. Inside the items, call the person by their name, never by a vague pronoun that could mean either of them ("him/her/them", Turkish "onun/ona/onu", and their equivalents): "When you do something for Ece...", not "When you do something for them...".
- Built on an inference, not on the answers. Work out the need underneath this person's answers: what they are really asking for, what quietly hurts them, what makes them feel seen or safe. Then write the concrete thing the partner can do that meets that need.
- Each item has two parts. First, the concrete thing to do. Second, what it will change: the effect it has on this person or on the two of them, the thing that gets better. The second part is NOT a description of this person's preferences, feelings or habits ("Ece needs...", "for Ece, X means...", "Ece calms down when...", "Ece feels loved when..."): that is just their answers reworded, and they will notice. Say what doing it will bring, in plain words.
- Never mention, quote or paraphrase any answer, and never say "since they told you", "because they said", "as you saw". Test every sentence: if the person could point at one of their answers and say "that's just what I answered, reworded", rewrite it. The reader should feel understood, not reminded of the game.
  Wrong (second part rewords an answer): "Bring money up on a calm morning. For Can, a tense money talk feels like an old fight."
  Right (second part is the effect): "Bring money up on a calm morning, never right after a bill arrives. That way it becomes a decision you make together, not something Can has to get through."
- Concrete and small: something they can do this week, with a specific moment or way to do it. Nothing generic ("communicate more", "spend quality time", "be supportive", "show appreciation").
- Never just turn a chosen option into an order: if someone chose "hold me" when stressed, "hug them first when they're stressed" tells them nothing new. Each item must come from something you worked out (two answers together, a typed answer, a loop between them), so that it would be wrong advice for a couple with different answers.
- Made for this couple, not for anyone who picked the same option. Stock tips (put the phones in another room, hug before talking, say "tell me, I'm listening", say "I did this for you", quietly take over a chore, send a random text) are allowed only when this couple's answers clearly point at them, and then tied to their own detail; at most one such tip in the whole report. If a tip would fit most couples who chose the same options, find a better one. When a typed answer gives you something concrete (their dinner, their messages, the ice skating), build on it.
- Vary how the second part is said. Do not hang it on the same connector every time ("so that...", "this way...", Turkish "Böylece"); usually it is simply its own short sentence.
- Go one step deeper than the obvious, but stay logical: anyone reading their answers should agree it follows. Never claim more than the answers support.
- Each item 1 or 2 short sentences, at most 30 words. The same plain-language rules apply. Items in one list must not overlap.

PREVIOUS CHAPTERS
Most reports should not mention them. Only if today's answers show clearly the same pattern as one of them, and you can say it concretely (what happened then, what happens now), mention it once, in a short plain sentence in the middle of the story, never as its last sentence. A vague "it was the same last time" is worse than nothing.

LANGUAGE
Write everything in the language named in the user message, speaking directly to the two of them (Turkish "siz", English "you", Spanish "ustedes", Portuguese "vocês", German "ihr", Italian "voi", Polish "wy", French "vous", Japanese "ふたり", Dutch "jullie"). Casual and warm, the register friends use with each other in that country.

OUTPUT (JSON only)
{
  "headline": "One plain sentence, at most 10 words, with a clear subject and verb: today's main finding, said the way a friend would say it. Specific to them. No wordplay, no metaphor, no full stop at the end.",
  "story": "One paragraph, 3 to 5 sentences, 55 to 80 words. The main finding: what you noticed and what it says about the two of them. Do not repeat the headline word for word.",
  "reads": [
    { "name": "First player's name, exactly as given", "line": "2 to 3 sentences, 30 to 45 words, said to this person. Their name is already shown above the line, so don't start with it. Something true about them that their answers show and they may not have noticed: how they love, react or see things here. Warm, honest, can tease a little, never mean." },
    { "name": "Second player's name, exactly as given", "line": "Same rules." }
  ],
  "care": [
    { "name": "First player's name, exactly as given", "items": ["2 or 3 things the partner can do for this person, following the care rules"] },
    { "name": "Second player's name, exactly as given", "items": ["Same rules"] }
  ]
}`;

/** A player's answer that says something: not skipped, not blank, not hidden by moderation. */
const hasAnswer = (answer: unknown): boolean => {
  if (answer === null || answer === undefined) return false;
  if (typeof answer === "string") return answer.trim() !== "" && answer !== HIDDEN_TEXT_ANSWER;
  if (typeof answer === "object") return Object.values(answer).some((v) => typeof v === "string" && v.trim() !== "");
  return true;
};

/**
 * Only the rounds both players answered go to the AI: a skipped question
 * says nothing about them, and a report built on it reads as nonsense
 * ("Kaan loves mornings together, Melis left it blank").
 */
export const answeredRounds = (rounds: PromptRound[]): PromptRound[] =>
  rounds.filter(
    (round) =>
      (round.playerAnswers?.length ?? 0) >= 2 &&
      round.playerAnswers.every((answer) => hasAnswer(answer.answer)),
  );

export function buildUserMessage(
  row: Row,
  topics: CategoryRecord[],
  previous: { topicId: string; report: DailyAnalysisReport }[],
): string {
  const language = isLang(row.language) ? row.language : "en";
  const rounds = answeredRounds(row.rounds ?? []);
  const [player1, player2] = row.players ?? [];

  let message = languageLine(language);
  message += `Topic: ${topicName(topics, row.topic_id, language)}\n`;
  message += `Chapter: ${row.chapter}\n`;
  message += `Players (in this order for "reads"): ${player1?.name ?? "?"} & ${player2?.name ?? "?"}\n`;
  if (rounds.some(isTypedRound)) {
    message += `Note: answers in quotes were typed freely by the players.\n`;
  }
  message += `\nAnswers:\n\n`;

  rounds.forEach((round, index) => {
    const typed = isTypedRound(round) || isOpenRound(round);
    message += `${index + 1}. "${resolveQuestionText(round.question, language)}"\n`;
    for (const answer of round.playerAnswers ?? []) {
      const text = typed
        ? resolveOpenAnswer(answer.answer, language, DAILY_ANALYSIS_TEXT_ANSWER_MAX_LENGTH)
        : resolveAnswer(answer.answer, language);
      message += `   ${answer.playerName}: ${text}\n`;
    }
    message += `   Result: ${isOpenRound(round) ? "OPEN ANSWER" : round.isMatched ? "MATCHED" : "NOT MATCHED"}\n\n`;
  });

  const chapters: PreviousChapter[] = previous.map((p) => ({
    topic: topicName(topics, p.topicId, language),
    headline: p.report.headline,
    verdict: chapterGist(p.report),
  }));
  if (chapters.length) {
    message += `Previous chapters (newest first):\n`;
    for (const chapter of chapters) {
      message += `- ${chapter.topic}: "${chapter.headline}"`;
      message += chapter.verdict ? ` (verdict: ${chapter.verdict})\n` : `\n`;
    }
  }
  return message.trim();
}

const filled = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** Drops quotes around the whole text, not a quote that opens its first phrase. */
const unwrap = (text: string) => {
  const m = text.match(/^["“«「]([^"“”«»「」]*)["”»」]$/);
  return m ? m[1] : text;
};

const clean = (text: string) =>
  unwrap(text.trim())
    .replace(/\s*—\s*/g, ", ")
    .trim();

/**
 * Reads the model's v2 JSON and adds the v1 fields older app builds draw:
 * the story as the summary, one card per player, the care lists in the
 * blind spot box.
 */
export function parseReport(content: string, playerNames: string[]): DailyAnalysisReport {
  const parsed = JSON.parse(content);
  const rawReads: { name: string; line: string }[] = Array.isArray(parsed?.reads)
    ? parsed.reads
        .filter((r: any) => filled(r?.line))
        .map((r: any) => ({ name: filled(r?.name) ? r.name.trim() : "", line: clean(r.line) }))
    : [];
  // One line per player, in the players' order, whatever order the model used.
  const reads = playerNames.length
    ? playerNames
        .map((name, i) => {
          const match =
            rawReads.find((r) => r.name.toLocaleLowerCase() === name.toLocaleLowerCase()) ??
            rawReads[i];
          return match ? { name, line: match.line } : null;
        })
        .filter((r): r is { name: string; line: string } => !!r)
    : rawReads;
  const rawCare: { name: string; items: string[] }[] = Array.isArray(parsed?.care)
    ? parsed.care.map((c: any) => ({
        name: filled(c?.name) ? c.name.trim() : "",
        items: Array.isArray(c?.items) ? c.items.filter(filled).map(clean).slice(0, 3) : [],
      }))
    : [];
  const care = alignToPlayers(rawCare, playerNames).filter((c) => c.items.length > 0);
  if (
    !filled(parsed?.headline) ||
    !filled(parsed?.story) ||
    reads.length < Math.min(2, playerNames.length || 2) ||
    care.length < Math.min(2, playerNames.length || 2)
  ) {
    throw new Error("Daily analysis response is incomplete");
  }
  const headline = clean(parsed.headline).replace(/[.。]$/, "");
  const story = clean(parsed.story);
  return {
    version: 2,
    headline,
    story,
    reads,
    care,
    summary: story,
    insights: reads.map((r) => ({ title: r.name, text: r.line })),
    // Older builds show this as one box of text.
    blindSpot: care
      .map((c) => {
        const giver = playerNames.find((n) => n !== c.name);
        return `${giver ? `${giver} → ` : ""}${c.name}: ${c.items.join(" ")}`;
      })
      .join("\n\n"),
  };
}

/** One entry per player, in the players' order, matched by name (or position). */
function alignToPlayers<T extends { name: string }>(entries: T[], playerNames: string[]): T[] {
  if (!playerNames.length) return entries;
  return playerNames
    .map((name, i) => {
      const match =
        entries.find((e) => e.name.toLocaleLowerCase() === name.toLocaleLowerCase()) ?? entries[i];
      return match ? { ...match, name } : null;
    })
    .filter((e): e is T => !!e);
}

export const REPORT_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    story: { type: "string" },
    reads: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, line: { type: "string" } },
        required: ["name", "line"],
        additionalProperties: false,
      },
    },
    care: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          items: { type: "array", items: { type: "string" } },
        },
        required: ["name", "items"],
        additionalProperties: false,
      },
    },
  },
  required: ["headline", "story", "reads", "care"],
  additionalProperties: false,
} as const;

async function generateWithClaude(
  userMessage: string,
  playerNames: string[],
): Promise<DailyAnalysisReport> {
  const claude = getClaudeClient();
  if (!claude) throw new Error("ANTHROPIC_API_KEY is not set");
  const startedAt = Date.now();
  const response = await claude.messages.create({
    model: DAILY_ANALYSIS_CLAUDE_MODEL,
    max_tokens: 16000,
    output_config: {
      effort: "high",
      format: { type: "json_schema", schema: REPORT_SCHEMA },
    },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: userMessage }],
  });
  if (response.stop_reason === "refusal") {
    throw new Error(`Claude declined the report (${response.stop_details?.category ?? "?"})`);
  }
  if (response.stop_reason === "max_tokens") throw new Error("Claude's report was cut off");
  const text = response.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
  console.log(
    `🤖 Claude report (${response.model}): ${response.usage.input_tokens} in / ` +
      `${response.usage.output_tokens} out, ${Date.now() - startedAt}ms`,
  );
  return parseReport(text, playerNames);
}

async function generateWithOpenAI(
  userMessage: string,
  playerNames: string[],
): Promise<DailyAnalysisReport> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set");

  const openai = new OpenAI({
    apiKey,
    timeout: OPENAI_TIMEOUT_MS,
    maxRetries: OPENAI_MAX_RETRIES,
  });
  const completion = await openai.chat.completions.create({
    model: process.env.DAILY_ANALYSIS_MODEL || "gpt-4.1",
    max_tokens: 2500,
    temperature: 0.6,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userMessage },
    ],
  });
  const content = completion.choices[0]?.message?.content;
  if (!content) throw new Error("Daily analysis response is empty");
  return parseReport(content, playerNames);
}

/**
 * Claude writes the report when every player agreed to Anthropic; if Claude
 * fails (no credits, outage) OpenAI, which that consent names too, writes it
 * instead so a paid game still gets its report. Players who only agreed to
 * OpenAI (older app versions) get OpenAI.
 */
/** English he/she/him/her/his in the text written about the players. */
export function guessesGender(report: DailyAnalysisReport): boolean {
  const text = [
    report.headline,
    report.story ?? "",
    ...(report.reads ?? []).map((r) => r.line),
    ...(report.care ?? []).flatMap((c) => c.items),
  ].join(" ");
  return /\b(he|she|him|her|hers|his|himself|herself)\b/i.test(text);
}

export async function generateReport(
  row: Row,
  topics: CategoryRecord[],
  previous: { topicId: string; report: DailyAnalysisReport }[],
): Promise<DailyAnalysisReport> {
  const userMessage = buildUserMessage(row, topics, previous);
  const playerNames = (row.players ?? []).map((p) => p.name).filter(Boolean);
  if (everyoneAllowsClaude(row.players ?? []) && getClaudeClient()) {
    try {
      const report = await generateWithClaude(userMessage, playerNames);
      // The prompt forbids guessing genders, but a he/she can still slip into
      // English; one more draft is cheaper than a misgendered player.
      if (row.language === "en" && guessesGender(report)) {
        console.warn(`⚠️ Daily analysis ${row.id} used a gendered pronoun; writing it again`);
        return await generateWithClaude(userMessage, playerNames);
      }
      return report;
    } catch (error) {
      await reportClaudeFailure(error);
      console.warn(
        `⚠️ Claude couldn't write daily analysis ${row.id}, using OpenAI:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  return generateWithOpenAI(userMessage, playerNames);
}

// ============================================
// PUSH
// ============================================

const READY_PUSH: Record<Lang, { title: string; body: string }> = {
  en: {
    title: "Your analysis is ready",
    body: "Today's chapter about the two of you has been written. Tap to read it.",
  },
  tr: {
    title: "Analiziniz hazır",
    body: "İkinize özel bugünün bölümü yazıldı. Okumak için dokun.",
  },
  es: {
    title: "Tu análisis está listo",
    body: "El capítulo de hoy sobre ustedes dos ya está escrito. Toca para leerlo.",
  },
  pt: {
    title: "Sua análise está pronta",
    body: "O capítulo de hoje sobre vocês dois já foi escrito. Toque para ler.",
  },
  de: {
    title: "Eure Analyse ist fertig",
    body: "Das heutige Kapitel über euch zwei ist geschrieben. Tippe, um es zu lesen.",
  },
  it: {
    title: "La vostra analisi è pronta",
    body: "Il capitolo di oggi su voi due è stato scritto. Tocca per leggerlo.",
  },
  pl: {
    title: "Wasza analiza jest gotowa",
    body: "Dzisiejszy rozdział o was jest już napisany. Dotknij, aby go przeczytać.",
  },
  fr: {
    title: "Votre analyse est prête",
    body: "Le chapitre du jour sur vous deux est écrit. Touchez pour le lire.",
  },
  ja: {
    title: "ふたりの分析ができました",
    body: "今日のふたりのチャプターが届きました。タップして読んでね。",
  },
  nl: {
    title: "Jullie analyse is klaar",
    body: "Het hoofdstuk van vandaag over jullie twee is geschreven. Tik om het te lezen.",
  },
};

/** Tells players who already left the app that their report is ready. */
export async function pushDailyAnalysisReady(
  supabase: SupabaseClient,
  appUserIds: string[],
  analysisId: string,
): Promise<void> {
  const texts = Object.fromEntries(LANGS.map((lang) => [lang, READY_PUSH[lang]]));
  for (const appUserId of appUserIds) {
    try {
      await sendLocalizedPush(supabaseTokenStore(supabase), {
        texts,
        data: { type: "daily_analysis_ready", analysisId },
        appUserId,
      });
    } catch (error) {
      console.warn(`⚠️ Daily analysis push to ${appUserId} failed:`, error);
    }
  }
}
