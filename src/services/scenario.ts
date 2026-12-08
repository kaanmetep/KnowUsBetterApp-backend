import { SupabaseClient } from "@supabase/supabase-js";
import crypto from "node:crypto";
import { isLang, LANGS, type Lang } from "../languages.js";
import type { ScenarioRound } from "../types.js";
import { languageLine } from "../utils/analysisText.js";
import { DAILY_ANALYSIS_CLAUDE_MODEL, getClaudeClient, reportClaudeFailure } from "./claude.js";

/**
 * "Ne Yapardın?" (What Would You Do?), mode `scenario`.
 *
 * A new scenario opens every evening at 21:00 local time. Both players write
 * what they would do; Claude reads the two answers and the result streams
 * to both phones as it is written. Built like the daily analysis
 * (dailyAnalysis.ts): starting claims the scenario day of everyone in the
 * room, an unfinished game or a failed read gives it back.
 *
 * Scenario day = the date of the host's last local 21:00, sent by the app
 * ("YYYY-MM-DD"). Day → scenario: the scenario_schedule table pins each
 * day to one scenario the first time anyone asks for it (today and
 * tomorrow are asked together, so tomorrow's teaser is pinned too). A new
 * day gets the active scenario shown longest ago; one never shown goes
 * first (lowest order_index first). So adding scenarios never moves a day
 * that is already pinned: a new one just takes the next free day. Turning a
 * scenario off (active = false) frees its pinned days for another pick.
 * Without the table (or in the memory store) the old rotation applies:
 * active scenarios in order_index order, cycling from SCENARIO_EPOCH.
 */

export const SCENARIO_CATEGORY_ID = "scenario";
export const SCENARIO_EPOCH = "2026-12-01";
/** Remote knob: SCENARIO_MIN_WORDS on the server; 1.1.0 builds still ask 15 themselves. */
export const DEFAULT_SCENARIO_MIN_WORDS = 10;
export function readScenarioMinWords(raw: string | undefined): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= 50 ? value : DEFAULT_SCENARIO_MIN_WORDS;
}
export const SCENARIO_MIN_WORDS = readScenarioMinWords(process.env.SCENARIO_MIN_WORDS);
export const SCENARIO_MAX_WORDS = 100;
/** Characters kept of a typed answer: 100 words with room to spare. */
export const SCENARIO_ANSWER_MAX_LENGTH = 900;
/** Hour (local) a new scenario opens. */
export const SCENARIO_OPEN_HOUR = 21;
/** A "playing" row older than this was left behind by a restart. */
const ABANDONED_GAME_MS = 60 * 60 * 1000;

/**
 * Test-only: SCENARIO_STORE=memory keeps scenarios (from
 * scripts/scenarios/starter.json) and games in this process instead of the
 * database, for E2E runs against a database without the migration. Never
 * set in production.
 */
const memoryStore = () => process.env.SCENARIO_STORE === "memory";
type MemoryGame = {
  id: string;
  scenario_day: string;
  scenario_id: string;
  host_app_user_id: string;
  participant_ids: string[];
  language: string;
  status: GameStatus;
  players: ScenarioPlayer[];
  result: ScenarioResult | null;
  started_at: string;
};
const memoryGames = new Map<string, MemoryGame>();
let memoryScenarios: ScenarioRecord[] | null = null;
async function loadMemoryScenarios(): Promise<ScenarioRecord[]> {
  if (memoryScenarios) return memoryScenarios;
  const { readFile } = await import("node:fs/promises");
  const path = new URL("../../scripts/scenarios/starter.json", import.meta.url);
  const rows = JSON.parse(await readFile(path, "utf8")) as any[];
  memoryScenarios = rows
    .map((r) => ({
      id: r.id,
      orderIndex: r.order_index,
      title: r.title,
      situations: r.situations,
      readHint: r.read_hint ?? null,
    }))
    .sort((a, b) => a.orderIndex - b.orderIndex);
  return memoryScenarios;
}
/** Test-only: what the memory store holds. */
export const memoryScenarioGamesForTests = () => memoryGames;

const SCENARIOS_TABLE = "scenarios";
const GAMES_TABLE = "scenario_games";
const DAY_MS = 24 * 60 * 60 * 1000;

/** One night's topic: a title and SCENARIO_ROUNDS short situations on it. */
export interface ScenarioRecord {
  id: string;
  orderIndex: number;
  title: Record<string, string>;
  situations: Record<string, string>[];
  /**
   * Internal, English, never shown to players: the hidden angle the end-of-game
   * read should look for (e.g. how much each trusts the partner), used only
   * when their answers actually show it.
   */
  readHint?: string | null;
}

/** Situations per night; each is one untimed written round. */
export const SCENARIO_ROUNDS = 3;

export type ScenarioVerdictKind = "same_team" | "talk";

export interface ScenarioResult {
  /** One entry per player, in seat order. */
  players: { name: string; insights: string[] }[];
  conflict: string;
  verdict: { kind: ScenarioVerdictKind; line: string } | null;
  language: string;
}

export interface ScenarioPlayer {
  appUserId: string | null;
  name: string;
  avatar: string;
  /** One per situation, in order. */
  answers: string[];
  aiConsentVersion?: number;
}

// ============================================
// DAYS
// ============================================

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const dayToUtc = (day: string) => Date.parse(`${day}T00:00:00Z`);

export const utcDayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * A day key the app may send right now. The last 21:00 is at most two UTC
 * dates back (UTC-12 in the afternoon) and never ahead of today's UTC date
 * (UTC+14 runs 14 h ahead, so its 21:00 is still "today" in UTC).
 */
export function isValidScenarioDay(day: unknown, now = Date.now()): day is string {
  if (typeof day !== "string" || !DAY_RE.test(day)) return false;
  const at = dayToUtc(day);
  if (Number.isNaN(at)) return false;
  const today = dayToUtc(utcDayKey(now));
  return at <= today && at >= today - 2 * DAY_MS;
}

/** Server-side guess for a client that didn't send its day: Turkey time (UTC+3). */
export function fallbackScenarioDay(now = Date.now()): string {
  const local = now + 3 * 60 * 60 * 1000;
  const shifted = local - SCENARIO_OPEN_HOUR * 60 * 60 * 1000;
  return utcDayKey(shifted);
}

export const nextDay = (day: string) => utcDayKey(dayToUtc(day) + DAY_MS);

/** Which of `count` scenarios a day gets. */
export function scenarioIndexForDay(day: string, count: number): number {
  if (count <= 0) return -1;
  const days = Math.round((dayToUtc(day) - dayToUtc(SCENARIO_EPOCH)) / DAY_MS);
  return ((days % count) + count) % count;
}

// ============================================
// CONTENT
// ============================================

let cache: { at: number; list: ScenarioRecord[] } | null = null;
const CACHE_MS = 5 * 60 * 1000;

export function resetScenarioCacheForTests(): void {
  cache = null;
}

export async function listScenarios(supabase: SupabaseClient): Promise<ScenarioRecord[]> {
  if (memoryStore()) return loadMemoryScenarios();
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.list;
  const { data, error } = await supabase
    .from(SCENARIOS_TABLE)
    // "*" so the read_hint column may be added after this code is deployed.
    .select("*")
    .eq("active", true)
    .order("order_index", { ascending: true });
  if (error) throw error;
  const list = (data ?? []).map((row: any) => ({
    id: row.id as string,
    orderIndex: row.order_index as number,
    title: (row.title ?? {}) as Record<string, string>,
    situations: (Array.isArray(row.situations) ? row.situations : []) as Record<string, string>[],
    readHint: typeof row.read_hint === "string" && row.read_hint.trim() ? row.read_hint.trim() : null,
  }))
    // A topic needs all of its situations to be playable.
    .filter((s) => s.situations.length >= SCENARIO_ROUNDS);
  cache = { at: Date.now(), list };
  return list;
}

export interface ScheduledDay {
  day: string;
  scenarioId: string;
}

/**
 * The scenario a day with nothing pinned gets: of the active ones (in
 * order_index order), the one whose latest pinned day is the oldest; one
 * never pinned beats them all, the lowest order_index first. Pure.
 */
export function pickScenarioForNewDay(
  list: ScenarioRecord[],
  schedule: ScheduledDay[],
  day: string,
): ScenarioRecord | null {
  const latest = new Map<string, string>();
  for (const row of schedule) {
    if (row.day === day) continue;
    const seen = latest.get(row.scenarioId);
    if (!seen || row.day > seen) latest.set(row.scenarioId, row.day);
  }
  let best: ScenarioRecord | null = null;
  let bestDay = "";
  for (const scenario of list) {
    const shown = latest.get(scenario.id) ?? "";
    if (!best || shown < bestDay) {
      best = scenario;
      bestDay = shown;
    }
  }
  return best;
}

const SCHEDULE_TABLE = "scenario_schedule";
/** How many past days the pick looks back on: far more than there are scenarios. */
const SCHEDULE_LOOKBACK = 1000;
const pinnedDays = new Map<string, { id: string; at: number }>();
/** New days are pinned one at a time, so today and tomorrow never pick the same scenario. */
let pinning: Promise<unknown> = Promise.resolve();

export function resetScenarioScheduleForTests(): void {
  pinnedDays.clear();
}

async function pinnedScenarioId(supabase: SupabaseClient, day: string): Promise<string | null> {
  const { data, error } = await supabase
    .from(SCHEDULE_TABLE)
    .select("scenario_id")
    .eq("day", day)
    .maybeSingle();
  if (error) throw error;
  return (data?.scenario_id as string | undefined) ?? null;
}

async function pinDay(
  supabase: SupabaseClient,
  list: ScenarioRecord[],
  day: string,
): Promise<ScenarioRecord> {
  const byId = new Map(list.map((s) => [s.id, s]));
  const pinned = await pinnedScenarioId(supabase, day);
  if (pinned && byId.has(pinned)) return byId.get(pinned)!;

  const { data, error } = await supabase
    .from(SCHEDULE_TABLE)
    .select("day, scenario_id")
    .order("day", { ascending: false })
    .limit(SCHEDULE_LOOKBACK);
  if (error) throw error;
  const schedule = (data ?? []).map((row: any) => ({
    day: String(row.day).slice(0, 10),
    scenarioId: row.scenario_id as string,
  }));
  const pick = pickScenarioForNewDay(list, schedule, day)!;
  if (pinned) {
    // Pinned to a scenario that was turned off or removed: give the day a new one.
    const { error: updateError } = await supabase
      .from(SCHEDULE_TABLE)
      .update({ scenario_id: pick.id })
      .eq("day", day)
      .eq("scenario_id", pinned);
    if (updateError) throw updateError;
  } else {
    const { error: insertError } = await supabase
      .from(SCHEDULE_TABLE)
      .upsert({ day, scenario_id: pick.id }, { onConflict: "day", ignoreDuplicates: true });
    if (insertError) throw insertError;
  }
  // Another server may have pinned the day first: its pick wins.
  const winner = await pinnedScenarioId(supabase, day);
  return (winner && byId.get(winner)) || pick;
}

export async function scenarioForDay(
  supabase: SupabaseClient,
  day: string,
): Promise<ScenarioRecord | null> {
  const list = await listScenarios(supabase);
  if (list.length === 0) return null;
  const rotation = () => list[scenarioIndexForDay(day, list.length)];
  if (memoryStore()) return rotation();

  const cached = pinnedDays.get(day);
  const hit = cached && Date.now() - cached.at < CACHE_MS ? list.find((s) => s.id === cached.id) : undefined;
  if (hit) return hit;
  try {
    const run = pinning.then(() => pinDay(supabase, list, day));
    pinning = run.catch(() => undefined);
    const scenario = await run;
    pinnedDays.set(day, { id: scenario.id, at: Date.now() });
    return scenario;
  } catch (err: any) {
    // No schedule table yet (backend deployed before the migration) or the
    // database is down: the old rotation keeps the mode playable.
    console.error(`⚠️ Scenario schedule unavailable, using rotation: ${err?.message ?? err}`);
    return rotation();
  }
}

/** The hidden read angle of a scenario, or null. Never throws. */
export async function scenarioReadHint(supabase: SupabaseClient, id: string): Promise<string | null> {
  try {
    return (await listScenarios(supabase)).find((s) => s.id === id)?.readHint ?? null;
  } catch {
    return null;
  }
}

export const pickText = (texts: Record<string, string>, language: string) =>
  texts[language] || texts.en || texts.tr || Object.values(texts)[0] || "";

export function toScenarioRounds(scenario: ScenarioRecord, day: string): ScenarioRound[] {
  return scenario.situations.slice(0, SCENARIO_ROUNDS).map((situation, index) => ({
    id: scenario.id,
    day,
    title: scenario.title,
    situation,
    index,
    total: SCENARIO_ROUNDS,
  }));
}

// ============================================
// STATUS & CLAIMS
// ============================================

/**
 * playing -> analyzing -> ready. "unreadable": Claude found nonsense answers;
 * the row is kept (answers, for checking the call later) but holds no day.
 */
type GameStatus = "playing" | "analyzing" | "ready" | "unreadable";

type GameRow = {
  id: string;
  scenario_day: string;
  status: GameStatus;
  started_at: string;
  participant_ids: string[];
};

const holdsDay = (row: Pick<GameRow, "status" | "started_at">, now: number) =>
  row.status === "unreadable"
    ? false
    : row.status !== "playing" || now - new Date(row.started_at).getTime() < ABANDONED_GAME_MS;

/** The game (if any) that holds this player's scenario day. */
export async function gameOnDay(
  supabase: SupabaseClient,
  appUserId: string,
  day: string,
): Promise<GameRow | null> {
  if (memoryStore()) {
    const now = Date.now();
    return (
      [...memoryGames.values()].find(
        (g) => g.scenario_day === day && g.participant_ids.includes(appUserId) && holdsDay(g, now),
      ) ?? null
    );
  }
  const { data, error } = await supabase
    .from(GAMES_TABLE)
    .select("id, scenario_day, status, started_at, participant_ids")
    .contains("participant_ids", [appUserId])
    .eq("scenario_day", day)
    .neq("status", "unreadable")
    .order("started_at", { ascending: false })
    .limit(5);
  if (error) throw error;
  const now = Date.now();
  return ((data ?? []) as GameRow[]).find((row) => holdsDay(row, now)) ?? null;
}

export interface ScenarioStatusView {
  day: string;
  today: { id: string; title: string; situations: string[] } | null;
  tomorrow: { title: string } | null;
  played: boolean;
  /** The finished game of the day, to show its result again. */
  gameId: string | null;
}

export async function getScenarioStatus(
  supabase: SupabaseClient,
  appUserId: string,
  day: string,
  language: string,
): Promise<ScenarioStatusView> {
  const [today, tomorrow, game] = await Promise.all([
    scenarioForDay(supabase, day),
    scenarioForDay(supabase, nextDay(day)),
    gameOnDay(supabase, appUserId, day),
  ]);
  return {
    day,
    today: today
      ? {
          id: today.id,
          title: pickText(today.title, language),
          situations: today.situations.map((s) => pickText(s, language)),
        }
      : null,
    tomorrow: tomorrow && tomorrow.id !== today?.id ? { title: pickText(tomorrow.title, language) } : null,
    played: !!game,
    gameId: game && game.status === "ready" ? game.id : null,
  };
}

/** Takes the scenario day of everyone in the game; `releaseScenarioGame` gives it back. */
export async function claimScenarioDay(
  supabase: SupabaseClient,
  claim: {
    day: string;
    scenarioId: string;
    hostAppUserId: string;
    participantIds: string[];
    language: Lang;
  },
): Promise<string> {
  if (memoryStore()) {
    const id = crypto.randomUUID();
    memoryGames.set(id, {
      id,
      scenario_day: claim.day,
      scenario_id: claim.scenarioId,
      host_app_user_id: claim.hostAppUserId,
      participant_ids: [...new Set(claim.participantIds)],
      language: claim.language,
      status: "playing",
      players: [],
      result: null,
      started_at: new Date().toISOString(),
    });
    return id;
  }
  const { data, error } = await supabase
    .from(GAMES_TABLE)
    .insert({
      scenario_day: claim.day,
      scenario_id: claim.scenarioId,
      host_app_user_id: claim.hostAppUserId,
      participant_ids: [...new Set(claim.participantIds)],
      language: claim.language,
      status: "playing",
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

/** Deletes an unfinished or failed game, giving its players their day back. */
export async function releaseScenarioGame(supabase: SupabaseClient, id: string): Promise<void> {
  if (memoryStore()) {
    if (memoryGames.get(id)?.status !== "ready") memoryGames.delete(id);
    return;
  }
  const { error } = await supabase
    .from(GAMES_TABLE)
    .delete()
    .eq("id", id)
    .in("status", ["playing", "analyzing"]);
  if (error) console.error(`❌ Couldn't release scenario game ${id}:`, error);
}

/**
 * A read that found nonsense answers: keeps the row and its answers (so the
 * call can be checked later) but gives everyone their day back. Falls back to
 * deleting the row if the status can't be written (e.g. migration not applied).
 */
export async function markScenarioUnreadable(supabase: SupabaseClient, id: string): Promise<void> {
  if (memoryStore()) {
    const game = memoryGames.get(id);
    if (game && game.status !== "ready") game.status = "unreadable";
    return;
  }
  const { error } = await supabase
    .from(GAMES_TABLE)
    .update({ status: "unreadable", ready_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", ["playing", "analyzing"]);
  if (error) {
    console.error(`❌ Couldn't mark scenario game ${id} unreadable, releasing it:`, error);
    await releaseScenarioGame(supabase, id);
  }
}

export async function saveScenarioAnswers(
  supabase: SupabaseClient,
  id: string,
  players: ScenarioPlayer[],
  language?: Lang,
): Promise<void> {
  if (memoryStore()) {
    const game = memoryGames.get(id);
    if (!game) throw new Error(`Scenario game ${id} is gone`);
    Object.assign(game, { status: "analyzing", players, ...(language ? { language } : {}) });
    return;
  }
  const { error } = await supabase
    .from(GAMES_TABLE)
    .update({
      ...(language ? { language } : {}),
      status: "analyzing",
      players: players.map(({ aiConsentVersion, ...p }) => p),
      finished_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw error;
}

export async function saveScenarioResult(
  supabase: SupabaseClient,
  id: string,
  result: ScenarioResult,
): Promise<void> {
  if (memoryStore()) {
    const game = memoryGames.get(id);
    if (game) Object.assign(game, { status: "ready", result });
    return;
  }
  const { error } = await supabase
    .from(GAMES_TABLE)
    .update({ status: "ready", result, ready_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

export interface ScenarioGameView {
  id: string;
  day: string;
  scenario: { id: string; title: string; situations: string[] } | null;
  players: { name: string; avatar: string; answers: string[]; isYou: boolean }[];
  result: ScenarioResult | null;
  status: "analyzing" | "ready";
}

export async function getScenarioGameFor(
  supabase: SupabaseClient,
  appUserId: string,
  id: string,
  language: string,
): Promise<ScenarioGameView | null> {
  let data: any;
  if (memoryStore()) {
    const game = memoryGames.get(id);
    data = game && game.participant_ids.includes(appUserId) ? game : null;
  } else {
    const response = await supabase
      .from(GAMES_TABLE)
      .select("*")
      .eq("id", id)
      .contains("participant_ids", [appUserId])
      .maybeSingle();
    if (response.error) throw response.error;
    data = response.data;
  }
  if (!data || data.status === "playing" || data.status === "unreadable") return null;
  const scenario = (await listScenarios(supabase)).find((s) => s.id === data.scenario_id);
  return {
    id: data.id,
    day: data.scenario_day,
    scenario: scenario
      ? {
          id: scenario.id,
          title: pickText(scenario.title, language),
          situations: scenario.situations.map((s) => pickText(s, language)),
        }
      : null,
    players: ((data.players ?? []) as ScenarioPlayer[]).map((p) => ({
      name: p.name,
      avatar: p.avatar,
      answers: Array.isArray(p.answers) ? p.answers : [],
      isYou: p.appUserId === appUserId,
    })),
    result: data.result ?? null,
    status: data.status,
  };
}

// ============================================
// ANSWERS
// ============================================

export const countWords = (text: string) =>
  text
    .trim()
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * Japanese has no spaces between words: count ~2.5 characters as a word so
 * the same word limits mean about the same amount of writing.
 */
export function wordCount(text: string): number {
  const cjk = (text.match(/[぀-ヿ㐀-鿿]/g) ?? []).length;
  if (cjk > text.length / 3) return Math.round(cjk / 2.5);
  return countWords(text);
}

export type ScenarioAnswerCheck = "ok" | "too_short" | "too_long";

export function checkScenarioAnswer(text: string): ScenarioAnswerCheck {
  const words = wordCount(text);
  if (words < SCENARIO_MIN_WORDS) return "too_short";
  // A little slack: the app counts too and stops at 100.
  if (words > SCENARIO_MAX_WORDS + 10) return "too_long";
  return "ok";
}

// ============================================
// THE READ (Claude, streamed)
// ============================================

export const SYSTEM_PROMPT = `You write the result screen of "What Would You Do?" in KnowUsBetter, a game for couples. Tonight's topic came with three short everyday situations, one after another. For each one, both of them wrote, without seeing the other's answer, what they would do. They now sit together and watch your text appear on their screen. They read it in under a minute.

YOUR JOB
Tell each of them something true about themselves that they did not say out loud, and show the two of them where they would really clash. The test of a good line: they look at each other and say "that's so you" or "how did it know that". A line that only repeats what they wrote, or what the situation said, is a failure.

HOW TO THINK (privately, before writing)
For each person, look at all their answers together and ask:
- What do they do first, and what does that protect: their peace, the partner's feelings, fairness, control, the relationship's image, their own space?
- What do they take for granted about the partner (that the partner will agree, handle it, stay calm, take their side)?
- What do they avoid, put off or leave out completely?
- What shows up in more than one answer? A pattern across the situations is the strongest insight.
Then compare the two people: where would their first moves collide in real life, and where do they simply want the same thing?

READ THE PERSON, NOT THE PREMISE
Each situation hands them a setup: the partner hasn't noticed something, money was spent in secret, they are unhappy somewhere. That setup is not a trait. Never describe someone by what the situation put them through (that they wait for the partner to notice, that they are lonely, that they gave something up). What they DO with the setup is the material, and only the part of it that sets them apart.
The test: imagine a hundred people answering the same situations. If your line would be true for most of them, throw it away and find what is different about this person: an odd priority, a word they chose, a thing they skipped that most people would mention, a joke that gives something away.

HOW TO WRITE
- The insight is about the PERSON, not the situation. Do not retell the scene or their answer. At most a two or three word hint of what you are reading it from, and only if needed.
  Bad (recap): "When the family shows up unannounced, you first stop and read the room."
  Bad (recap): "You would split the money fairly and tell your partner right away."
  Good: "You don't make a move until you know how everyone feels. Then you move fast."
  Good: "Fair matters more to you than generous, even with the person you love."
  Good: "You expect Deniz to back you up, but you never ask for it."
- Each insight is ONE sentence, at most 16 words, in plain everyday language, the way a sharp friend in their late twenties would say it. Specific to this person; it must not fit everyone.
- Exactly 2 insights per person. At least one of them is about how this person treats, expects or assumes things about the partner.
- In a person's own insights, "you" is that person. Their own name never appears there; only the partner's name can. Check this for every line.
- No metaphors, no poetic images, no slogans, no wordplay, no hedging ("maybe", "seems", "kind of", Turkish "gibi", "galiba"). Say it plainly and confidently.
- No exclamation marks, no emoji, no Markdown, no long dashes (—). Follow the language's own punctuation (French puts a space before ? ! : ;).
- Humour only when it comes from what they wrote: a light, warm tease, never mean.
- Think and write directly in the target language. Never a sentence that sounds translated.
- Turkish: "sen" in a person's own insights, "siz" for both. "Ayrılmak" means breaking up: never use it for disagreeing.

THE SPLIT
One or two sentences, at most 30 words total, naming the one concrete point where their first moves differ if this really happened. Use both names. A heading above it already says "Where you differ", so start with the substance. Say what each would feel only when the difference would really sting. If they mostly agree, name the small difference lightly and honestly; do not blow it up into hurt feelings.

THE VERDICT
Decide this from what they wrote, not from the fact that a split exists. Every couple differs somewhere; that alone is not a reason for "talk".
"same_team" when they want the same thing in the end, even if they would get there differently, or when one of them would clearly go along without paying for it later. Many couples are like this; say so when it is true.
"talk" only when, if this really happened, one of them would end up hurt or resentful and it would not settle by itself: they want opposite outcomes, or one would keep paying a price the other doesn't see.
The split and the verdict must agree: if your split says one of them would be hurt, feel unheard, left out or call it selfish, the verdict is "talk". A "same_team" split describes a difference they would laugh about or sort out on the spot.
Then one line, at most 12 words, why, specific to them. A same_team line names what they share; it is not a warning.

TONIGHT'S ANGLE
Some topics end with a line "Tonight's angle". It names the hidden question this topic was written to bring out, for example how much each of them trusts the partner. It is a lead for you, not a fact about them.
- For each person, decide from their own words whether they clearly show where they stand on it. Clear means you could point at the words that show it. A choice every player was pushed into does not count by itself; how they made it and what they said about it does.
- Clear for one or both: make it the sharpest line of the read. Give that person one insight about it, and when both show it and stand in different places, make that the split. This is the line they will remember.
- Clear for only one of them: it goes in that person's insights. Do not invent how the other would react to it, and it does not by itself make the verdict "talk"; decide the verdict from everything they wrote, as below.
- Only a hint of it: you may touch it in one insight, saying only what they actually did, plainly. Never stretch a hint into a judgment.
- Not there: ignore the angle completely, in the insights, the split and the verdict. Never guess it, never fill in what they did not say.
- Silence is not a stance. If someone never mentions it, you know nothing about where they stand: do not read trust, calm, jealousy or "it didn't even cross your mind" from what they left out.
- Name only what they showed. If they said they would be a little bothered, say that; do not upgrade it to jealousy, fear or distrust.
- Never say or suggest that there was an angle, a test or a hidden question.

ANSWERS YOU CAN'T READ
If either person's answers are mostly nonsense (random letters, keyboard mashing, the same word repeated, "test", "asdf", empty filler) so that there is nothing real to read about that person, write ONLY this and nothing else:
[[NOREAD]]
Never invent an insight from an answer that has no content. A short joke answer is NOT nonsense: read it as a joke and say something true and kind about what the joke shows.
Filler added only to reach a length (repeated letters or words, "nokta nokta", "a a a", complaints about the word limit, keyboard mashing at the end of a real answer) is not content: ignore it and read the rest. Never turn it into a trait.

FACTS
- Each read the situations as written to them ("you"). Where it says "your partner", each pictured the other person, so the same detail can mean different things for each (e.g. "your partner's family" is each one's in-laws).
- Use only what they wrote. Do not invent events, habits, history or quotes. Check twice who wrote what.
- You don't know their genders; couples can be any combination. Never use a gendered word (man, woman, husband, wife, boyfriend, girlfriend or equivalents), and never a gendered pronoun or possessive for a player in any language; use the name or rephrase.
- You never appear in the text: no "I", "me", "in my opinion".
- Never "one of you ... the other ..." (Turkish "biri ... diğeri ..."): always the names.
- No therapy words ("toxic", "attachment style", "love language", "boundaries", "red flag"), no advice, no filler ("communication is key", "every couple is different").
- No couple clichés: "you complete each other", "you balance each other", "two halves", "opposites attract" (Turkish: "birbirinizi tamamlıyorsunuz", "birbirinizi dengeliyorsunuz").
- Never mention the game, the question, the situations as such, answers, words, scores or how this works.

OUTPUT FORMAT (exactly this, plain text, nothing before or after)
[[P1]]
- first insight about the first player
- second insight
[[P2]]
- first insight about the second player
- second insight
[[SPLIT]]
the split sentence(s)
[[VERDICT same_team]] or [[VERDICT talk]]
the one verdict line

Or, only for unreadable answers, the single line [[NOREAD]].
The markers stay in English exactly as shown. Everything else is in the language named on the first line, with one exception: if BOTH players clearly wrote all their answers in another one of these languages (English, Turkish, Spanish, Portuguese, German, Italian, Polish, French, Japanese, Dutch), write in that language instead. A close dialect (for example Azerbaijani answers in a Turkish game) does not count: keep the named language.`;

export function buildScenarioUserMessage(
  scenario: { title: string; situations: string[]; readHint?: string | null },
  players: { name: string; answers: string[] }[],
  language: string,
): string {
  const [a, b] = players;
  const lines = [languageLine(language), `Topic: ${scenario.title}`];
  scenario.situations.forEach((situation, i) => {
    lines.push(
      "",
      `Situation ${i + 1}: ${situation}`,
      `${a?.name ?? "P1"} (P1) would: """${a?.answers[i] ?? ""}"""`,
      `${b?.name ?? "P2"} (P2) would: """${b?.answers[i] ?? ""}"""`,
    );
  });
  lines.push("", `First player (P1): ${a?.name ?? "Player 1"}`, `Second player (P2): ${b?.name ?? "Player 2"}`);
  if (scenario.readHint?.trim()) lines.push("", `Tonight's angle: ${scenario.readHint.trim()}`);
  return lines.join("\n");
}

const clean = (text: string) =>
  text
    .replace(/\*\*|__|`/g, "")
    .replace(/\s*—\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Reads the marker format. Works on a partial stream too: a line that is
 * still being written is kept as it is, an unfinished "[[" marker is hidden.
 */
export function parseScenarioText(
  text: string,
  playerNames: string[],
  language: string,
  { partial = false }: { partial?: boolean } = {},
): ScenarioResult {
  const result: ScenarioResult = {
    players: [
      { name: playerNames[0] ?? "", insights: [] },
      { name: playerNames[1] ?? "", insights: [] },
    ],
    conflict: "",
    verdict: null,
    language,
  };
  let section: "none" | "p1" | "p2" | "split" | "verdict" = "none";
  const conflict: string[] = [];
  const verdict: string[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const isLast = i === lines.length - 1;
    if (!line) return;
    const marker = line.match(/^\[\[\s*(P1|P2|SPLIT|VERDICT)(?:\s+(same_team|talk))?\s*\]\]\s*(.*)$/i);
    if (marker) {
      const name = marker[1].toUpperCase();
      section = name === "P1" ? "p1" : name === "P2" ? "p2" : name === "SPLIT" ? "split" : "verdict";
      if (section === "verdict") {
        const kind = (marker[2] ?? "").toLowerCase();
        result.verdict = {
          kind: kind === "same_team" ? "same_team" : "talk",
          line: "",
        };
      }
      if (marker[3]) {
        if (section === "split") conflict.push(marker[3]);
        if (section === "verdict") verdict.push(marker[3]);
      }
      return;
    }
    // A marker still arriving.
    if (partial && isLast && line.startsWith("[")) return;
    if (section === "p1" || section === "p2") {
      const seat = section === "p1" ? 0 : 1;
      const insight = clean(line.replace(/^[-•*]\s*/, ""));
      if (insight) result.players[seat].insights.push(insight);
    } else if (section === "split") {
      conflict.push(line);
    } else if (section === "verdict") {
      verdict.push(line);
    }
  });
  // The prompt asks for 2-3; a fourth is dropped rather than shown.
  for (const p of result.players) p.insights = p.insights.slice(0, 3);
  result.conflict = clean(conflict.join(" "));
  if (result.verdict) result.verdict.line = clean(verdict.join(" "));
  return result;
}

/** A finished read is usable: insights for both, a split and a verdict. */
export function isCompleteResult(result: ScenarioResult): boolean {
  return (
    result.players.every((p) => p.insights.length >= 1) &&
    !!result.conflict &&
    !!result.verdict?.line
  );
}

/**
 * Claude writes the read; `onText` gets the full text so far as it streams.
 * Throws when Claude fails or the text is unusable — the caller gives the
 * players their day (and coins) back.
 */
export async function streamScenarioRead(
  scenario: { title: string; situations: string[]; readHint?: string | null },
  players: { name: string; answers: string[] }[],
  language: string,
  onText: (textSoFar: string) => void,
): Promise<ScenarioResult> {
  const claude = getClaudeClient();
  if (!claude) throw new Error("ANTHROPIC_API_KEY is not set");
  const lang = isLang(language) ? language : "en";
  const names = players.map((p) => p.name);
  const startedAt = Date.now();
  let text = "";
  try {
    const stream = claude.messages.stream({
      model: process.env.SCENARIO_CLAUDE_MODEL || DAILY_ANALYSIS_CLAUDE_MODEL,
      max_tokens: 4000,
      output_config: { effort: (process.env.SCENARIO_EFFORT as "low" | "medium" | "high") || "medium" },
      system: SYSTEM_PROMPT,
      messages: [
        { role: "user", content: buildScenarioUserMessage(scenario, players, lang) },
      ],
    });
    stream.on("text", (delta: string) => {
      text += delta;
      onText(text);
    });
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") throw new Error("Claude declined the scenario read");
    if (message.stop_reason === "max_tokens") throw new Error("Scenario read was cut off");
    console.log(
      `🤖 Scenario read (${message.model}): ${message.usage.input_tokens} in / ` +
        `${message.usage.output_tokens} out, ${Date.now() - startedAt}ms`,
    );
  } catch (error) {
    await reportClaudeFailure(error);
    throw error;
  }
  if (/\[\[\s*NOREAD\s*\]\]/i.test(text)) throw new ScenarioUnreadableError();
  const result = parseScenarioText(text, names, lang);
  if (!isCompleteResult(result)) {
    throw new Error(`Scenario read is incomplete: ${text.slice(0, 200)}`);
  }
  return result;
}

/** Claude found nothing real in the answers (keyboard mashing, "test"). */
export class ScenarioUnreadableError extends Error {
  constructor() {
    super("Scenario answers are unreadable");
    this.name = "ScenarioUnreadableError";
  }
}

export const SCENARIO_LANGS: readonly Lang[] = LANGS;
