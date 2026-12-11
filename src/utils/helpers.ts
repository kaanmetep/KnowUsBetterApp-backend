import { Server, Socket } from "socket.io";
import { OK_NOK_QUESTION_DURATION, OK_NOK_RESULT_DISPLAY_DURATION } from "./okNok.js";
import {
  Category,
  GameMode,
  CreateRoomData,
  JoinRoomData,
  GetRoomData,
  SubmitAnswerData,
  SetLocalPartnerData,
  Question,
  MultiLanguageAnswer,
  QuestionRound,
  Room,
  RoomErrorCode,
  RoomSettings,
  DailyTopic,
} from "../types.js";
import { LANGS, type Lang } from "../languages.js";
import { maskProfanity } from "./profanity.js";
import { DRAW_GUESS_SECONDS, type DrawItReveal } from "./draw.js";
import type { ScenarioResult } from "../services/scenario.js";
import type { GameSummary } from "../services/finishedGames.js";
import type { AiAnalysisUpdate } from "../services/sharedAnalysis.js";
import type { DailyAnalysisReport } from "../services/dailyAnalysis.js";
import type { ReactionAnimation } from "../services/reactionService.js";

// Socket.io Event Types (needed for helper functions)
export interface SocketData {
  appUserId?: string;
  /** A register-user that couldn't be checked because the database failed. */
  unverifiedRegistration?: { appUserId: string; token: unknown };
  /**
   * The app said in register-user that its previous connection dropped
   * (newer builds also name that socket). The server may not have noticed
   * yet, so that socket can still look connected.
   */
  reportedDrop?: { previousSocketId?: string };
  /**
   * The daily analysis whose report this app has on screen, in the
   * foreground; null when it shows none. Undefined on builds before 1.1.0,
   * which don't say.
   */
  watchingDailyAnalysis?: string | null;
  /** The app's language now (start-game and set-language); a daily
   *  analysis report is written in the host's. */
  language?: string;
}

export interface ServerToClientEvents {
  "room-created": (data: {
    roomCode: string;
    player: any;
    category: Category;
  }) => void;
  "room-joined": (data: { roomCode: string; player: any; room: any }) => void;
  "player-joined": (data: { player: any; room: any }) => void;
  "player-left": (data: { playerId: string; room: any }) => void;
  /** A player's connection dropped (their seat is held) or came back. */
  "player-connection": (data: { playerId: string; connected: boolean }) => void;
  "room-data": (room: any) => void;
  "room-error": (data: {
    message: string;
    code: RoomErrorCode;
    required?: number;
    balance?: number;
    /** DAILY_ANALYSIS_COOLDOWN / _PARTNER_COOLDOWN: when it opens again (ISO). */
    availableAt?: string;
    /** SCENARIO_ANSWER_TOO_SHORT: the server's minimum, for the app's text. */
    minWords?: number;
    /**
     * UPDATE_REQUIRED / PARTNER_UPDATE_REQUIRED caused by the room's category;
     * "coming_soon" when that category's app build isn't out yet.
     */
    reason?: "category" | "coming_soon";
  }) => void;
  "critical-error": (data: { message: string; code?: string }) => void;
  "room-left": () => void;
  "game-started": (data: {
    room: any;
    question: any;
    totalQuestions: number;
    serverTime: number;
    duration: number;
  }) => void;
  "player-answered": (data: {
    playerId: string;
    playerName: string | undefined;
  }) => void;
  "round-completed": (data: {
    allPlayersAnswered: boolean;
    isMatched: boolean;
    isScored: boolean;
    questionType: "choice" | "text";
    /** rank_it only, 0-100. */
    similarity?: number;
    /** two_truths guess rounds only: each author's lie index. */
    lies?: Record<string, number>;
    /** draw guess rounds only: the answers and each guesser's points. */
    drawReveal?: DrawItReveal;
    displayDuration: number;
    playerAnswers: Array<{
      playerId: string;
      playerName: string;
      avatar: string;
      answer: string | MultiLanguageAnswer | null;
      /** Trivia only. */
      isCorrect?: boolean;
    }>;
    question: any;
    matchScore: number;
    totalQuestions: number;
    percentage: number;
  }) => void;
  "game-finished": (data: {
    /** Identifies the game for the AI analysis. */
    gameId: string;
    mode: GameMode;
    matchScore: number;
    totalQuestions: number;
    percentage: number;
    completedRounds: any[];
    summary: GameSummary;
    /** The room, already reset for a replay. */
    room: Room | null;
    /** daily_analysis only: the report being written for this game. */
    dailyAnalysis?: {
      id: string;
      status: "analyzing";
      topic: DailyTopic;
    };
  }) => void;
  "next-question": (data: {
    question: any;
    currentQuestionIndex: number;
    totalQuestions: number;
    serverTime: number;
    duration: number;
  }) => void;
  "kicked-from-room": (data: {
    message: string;
    roomCode: string;
    hostName: string;
  }) => void;
  "player-kicked": (data: {
    playerId: string;
    playerName: string;
    room: any;
  }) => void;
  "game-cancelled": (data: {
    message: string;
    code: "PLAYER_LEFT" | "SERVER_ERROR" | "SCENARIO_TIMEOUT";
    room: any;
  }) => void;
  /** The player's Unlimited pass changed (a webhook arrived); the app re-checks it. */
  "unlimited-changed": (data: { appUserId: string }) => void;
  "coins-added": (data: {
    appUserId: string;
    newBalance: number;
    success: boolean;
  }) => void;
  "coins-spent": (data: {
    appUserId: string;
    newBalance: number;
    success: boolean;
    error?: string;
  }) => void;
  "daily-reward-claimed": (data: {
    appUserId: string;
    success: boolean;
    newBalance?: number;
    nextClaimAt?: string;
    error?: string;
  }) => void;
  "category-changed": (data: { room: any }) => void;
  /** A player's state changed outside a game event (e.g. AI consent). */
  "room-updated": (data: { room: any }) => void;
  /** The shared AI analysis of a finished game started, finished or failed. */
  "ai-analysis-update": (data: AiAnalysisUpdate) => void;
  /** The report of a daily_analysis game was written (or couldn't be). */
  "daily-analysis-update": (
    data:
      | { id: string; status: "ready"; report: DailyAnalysisReport }
      | { id: string; status: "failed" },
  ) => void;
  /** scenario: the read so far while Claude writes it (full text parsed, not a delta). */
  "scenario-stream": (data: { id: string; seq: number; result: ScenarioResult }) => void;
  /** scenario: the read is done (or failed: the day and coins were given back). */
  "scenario-update": (
    data:
      | { id: string; status: "ready"; result: ScenarioResult }
      | { id: string; status: "failed" },
  ) => void;
  /** Payload-free broadcast that gives the app a recent recovery offset. */
  "connection-sync": () => void;
  /** The partner sent a reaction; carries everything needed to play it. */
  "reaction-received": (data: ReactionEvent) => void;
}

export interface ReactionEvent {
  /** Unique per send. */
  id: string;
  reactionId: string;
  emoji: string;
  animation: ReactionAnimation;
  color: string;
  labels: Record<string, string>;
  fromPlayerId: string;
  sentAt: number;
}

export type SendReactionResult =
  | { ok: true; id: string; cooldownMs: number; newBalance?: number }
  | {
      ok: false;
      code:
        | "COOLDOWN"
        | "INSUFFICIENT_COINS"
        | "COINS_UNAVAILABLE"
        | "NOT_IN_GAME"
        | "PARTNER_OFFLINE"
        | "PARTNER_UPDATE_REQUIRED"
        | "UNKNOWN_REACTION"
        | "PRICE_CHANGED"
        | "UNAVAILABLE";
      retryAfterMs?: number;
      required?: number;
      balance?: number;
    };

export interface ClientToServerEvents {
  "create-room": (data: CreateRoomData) => void;
  "join-room": (data: JoinRoomData) => void;
  "get-room": (data: GetRoomData) => void;
  "app-ping": (ack?: () => void) => void;
  /** 1.1.0+: the report on screen (foreground only), or null. */
  "daily-analysis-watching": (data: { id: string | null }) => void;
  "set-language": (data: { language: string }) => void;
  "leave-room": (data: { roomCode: string }) => void;
  /**
   * `appUserId` pays for the category when the socket isn't registered yet.
   * `language` is the host's, for the daily analysis report.
   */
  "start-game": (data: {
    roomCode: string;
    appUserId?: string;
    language?: string;
    /** scenario: the app's scenario day ("YYYY-MM-DD" of its last local 21:00). */
    scenarioDay?: string;
  }) => void;
  "submit-answer": (data: SubmitAnswerData) => void;
  "kick-player": (data: { roomCode: string; targetPlayerId: string }) => void;
  "set-local-partner": (
    data: SetLocalPartnerData,
    ack?: (result: { ok: true; room: any } | { ok: false; code: RoomErrorCode }) => void,
  ) => void;
  "register-user": (
    payload:
      | string
      | {
          appUserId: string;
          token?: string | null;
          lastDisconnect?: unknown;
          /** The socket that dropped, so its seat can move here before the server notices. */
          previousSocketId?: unknown;
          identity?: unknown;
        },
  ) => void;
  "spend-coins": (data: {
    appUserId: string;
    amount: number;
    transactionType?: string;
  }) => void;
  "claim-daily-reward": (data: { appUserId: string }) => void;
  "change-category": (data: { roomCode: string; category: Category }) => void;
  /** `playerId`: single-phone mode, the partner on this phone who agreed. */
  "ai-consent": (data: { roomCode: string; playerId?: string; version?: number }) => void;
  /** Waiting room only: the sender's own new name and avatar. */
  "update-player": (
    data: { roomCode: string; name: string; avatar?: string },
    ack?: (result: { ok: true; room: any } | { ok: false; code: RoomErrorCode }) => void,
  ) => void;
  /** Single phone, host only: done with this round's result, move on. */
  "advance-round": (
    data: { roomCode: string; questionId: string },
    ack?: (result: { ok: boolean }) => void,
  ) => void;
  /** draw: the word this player (or, on one phone, `playerId`) draws in the round on screen. */
  "get-draw-word": (
    data: { roomCode: string; questionId: string; playerId?: string },
    ack?: (result: { ok: boolean; word?: MultiLanguageAnswer }) => void,
  ) => void;
  /** draw: the drawings behind round answers ("d:<id>"), by id. */
  "get-drawings": (
    data: { ids: string[] },
    ack?: (result: { ok: boolean; drawings: Record<string, string> }) => void,
  ) => void;
  "report-answer": (
    data: ReportAnswerData,
    ack?: (result: { success: boolean }) => void,
  ) => void;
  /** Where the shared AI analysis of a finished game stands; null if unknown. */
  "get-ai-analysis": (
    data: { gameId: string },
    ack?: (state: AiAnalysisUpdate | null) => void,
  ) => void;
  /**
   * `appUserId` pays for a paid reaction when the socket isn't registered yet.
   * `coinCost` is the price the player saw; it's never charged at another one.
   */
  "send-reaction": (
    data: { reactionId: string; appUserId?: string; coinCost?: number },
    ack?: (result: SendReactionResult) => void,
  ) => void;
  /** Re-checks the player's Unlimited pass (after a purchase or restore) and shows it in the room. */
  "unlimited-status": (
    data: unknown,
    ack?: (result: UnlimitedStatusResult) => void,
  ) => void;
}

export type UnlimitedStatusResult =
  | { ok: true; active: boolean; expiresAt: string | null; willRenew: boolean }
  | { ok: false; code: "UNAVAILABLE" };

export interface ReportAnswerData {
  questionId: string;
  reportedPlayerId: string;
  reason?: string;
}

/**
 * Coins granted by a store product. The configured packages win; the number
 * in the product id is only a fallback so a paid product missing from the
 * config is still credited.
 */
export function getCoinsFromProductId(
  productId: string,
  packages: { productId: string; coins: number }[] = [],
): number {
  const configured = packages.find((pkg) => pkg.productId === productId);
  if (configured) return configured.coins;
  const match = productId.match(/(\d+)/);
  return match ? parseInt(match[1], 10) : 0;
}

// Find socket by appUserId.
export function findSocketByUserId(
  appUserId: string,
  io: Server<ClientToServerEvents, ServerToClientEvents, {}, SocketData>,
  userSockets: Map<string, string>
): Socket<ClientToServerEvents, ServerToClientEvents, {}, SocketData> | null {
  const socketId = userSockets.get(appUserId);
  if (socketId) {
    return (
      (io.sockets.sockets.get(socketId) as
        | Socket<ClientToServerEvents, ServerToClientEvents, {}, SocketData>
        | undefined) || null
    );
  }
  return null;
}

// Sanitize message to prevent XSS attacks.
export function sanitizeMessage(message: string): string {
  // Remove HTML tags and script content
  return message
    .replace(/<[^>]*>/g, "") // Remove HTML tags
    .replace(/javascript:/gi, "") // Remove javascript: protocol
    .replace(/on\w+\s*=/gi, ""); // Remove event handlers (onclick=, etc.)
}

export const TEXT_ANSWER_MAX_LENGTH = 30;
/**
 * Daily Analysis asks about feelings and moments, so people write a sentence or two
 * (at 30, 1 in 10 typed answers hit the cap mid-word). Other modes keep 30:
 * their answers are a word or a name the partner has to match.
 */
export const DAILY_ANALYSIS_TEXT_ANSWER_MAX_LENGTH = 100;

/** The cap for a typed answer in a room of this mode (rooms stored before `mode` existed get 30). */
export function textAnswerMaxLength(mode: GameMode | undefined): number {
  return mode === "daily_analysis"
    ? DAILY_ANALYSIS_TEXT_ANSWER_MAX_LENGTH
    : mode === "scenario"
      ? SCENARIO_TEXT_ANSWER_MAX_LENGTH
      : TEXT_ANSWER_MAX_LENGTH;
}

/** scenario: 15-100 words (see services/scenario), with room to spare. */
export const SCENARIO_TEXT_ANSWER_MAX_LENGTH = 900;
/** Stored in place of a typed answer the moderation model flagged; clients render it as "answer hidden". */
export const HIDDEN_TEXT_ANSWER = "[[hidden]]";
const DEFAULT_TEXT_QUESTION_DURATION = 30;
const DEFAULT_TEXT_RESULT_DISPLAY_DURATION = 6;
// Dragging a list into order takes longer than a tap, and the result shows two lists.
const RANK_QUESTION_DURATION = 30;
const RANK_RESULT_DISPLAY_DURATION = 10;
// One slider, but the question names a person and the ends need reading.
const SCALE_QUESTION_DURATION = 20;
// The two markers slide in one after the other before the verdict lands.
const SCALE_RESULT_DISPLAY_DURATION = 7;
// draw: a word to draw (the app has a "done" button for whoever finishes
// early), then the partner's drawing to guess while it replays.
const DRAW_DRAW_DURATION = 80;
const DRAW_GUESS_DURATION = DRAW_GUESS_SECONDS;
// Nothing to show after drawing; guessing starts right away.
const DRAW_DRAW_RESULT_DURATION = 0;
// Both drawings, both answers and the points.
const DRAW_GUESS_RESULT_DURATION = 10;
// Writing three statements takes a while; the reveal shows both players' three.
const TWO_TRUTHS_WRITE_DURATION = 90;
// The app shows no result for a write round; guessing starts right away.
const TWO_TRUTHS_WRITE_RESULT_DURATION = 0;
const TWO_TRUTHS_GUESS_DURATION = 40;
const TWO_TRUTHS_GUESS_RESULT_DURATION = 12;

export function isTextQuestion(question: Question | null | undefined): boolean {
  return question?.questionType === "text";
}

/** Single-line, length-capped, tag-free version of a typed answer ("" if unusable). */
export function normalizeTextAnswer(
  raw: unknown,
  maxLength: number = TEXT_ANSWER_MAX_LENGTH,
): string {
  if (typeof raw !== "string") return "";
  const collapsed = raw
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const capped = Array.from(sanitizeMessage(collapsed).trim())
    .slice(0, maxLength)
    .join("")
    .trim();
  return maskProfanity(capped);
}

// The app caps names at 16; anything else came from a modified client.
const PLAYER_NAME_MAX_LENGTH = 20;
const AVATAR_ID = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * Player names are shown to the other player, so they get the same masking.
 * Always a short single-line string: the partner's app renders it as text.
 */
export function cleanPlayerName(name: unknown): string {
  if (typeof name !== "string") return "";
  const capped = Array.from(
    name.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim(),
  )
    .slice(0, PLAYER_NAME_MAX_LENGTH)
    .join("")
    .trim();
  return maskProfanity(capped);
}

/**
 * The name, made different from the names already taken in the room. The app
 * tells players apart by name in places (know_each_other's "about you"), so
 * two "Kaan"s would both be the subject; the second becomes "Kaan 2".
 */
export function uniquePlayerName(name: string, taken: string[]): string {
  const key = (value: string) => value.trim().toLocaleLowerCase();
  const used = new Set(taken.map(key));
  if (!name || !used.has(key(name))) return name;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const base = Array.from(name)
      .slice(0, Math.max(1, PLAYER_NAME_MAX_LENGTH - suffix.length))
      .join("")
      .trim();
    const candidate = base + suffix;
    if (!used.has(key(candidate))) return candidate;
  }
}

/**
 * Whether a game the partner dropped out of is refunded to the host: only if
 * the partner answered less than half of it (unknown length: refunded).
 */
export function refundsUnfinishedGame(roundsPlayed: number, totalRounds: number): boolean {
  if (!totalRounds) return true;
  return roundsPlayed * 2 < totalRounds;
}

/** An avatar id like "girl_avatar_3"; anything else shows the default avatar. */
export function cleanAvatar(avatar: unknown): string {
  return typeof avatar === "string" && AVATAR_ID.test(avatar) ? avatar : "";
}

export function getQuestionDuration(
  settings: RoomSettings,
  question: Question | null | undefined,
): number {
  if (settings.mode === "rank_it") return RANK_QUESTION_DURATION;
  if (settings.mode === "ok_nok") return OK_NOK_QUESTION_DURATION;
  if (settings.mode === "scale") return SCALE_QUESTION_DURATION + readingSeconds(question);
  if (settings.mode === "draw") {
    return question?.drawIt?.phase === "guess" ? DRAW_GUESS_DURATION : DRAW_DRAW_DURATION;
  }
  const phase = question?.twoTruths?.phase;
  if (phase === "write") return TWO_TRUTHS_WRITE_DURATION;
  if (phase === "guess") return TWO_TRUTHS_GUESS_DURATION;
  return isTextQuestion(question)
    ? settings.textQuestionDuration ?? DEFAULT_TEXT_QUESTION_DURATION
    : settings.questionDuration + readingSeconds(question);
}

// Long questions (some know_me_well_hard ones run past 400 characters) need
// time to read before the timer starts to bite, especially on small phones
// where the options sit below the fold.
const READING_FREE_CHARS = 140;
const READING_CHARS_PER_SECOND = 15;
const READING_MAX_EXTRA_SECONDS = 15;

/** Extra seconds for a long question, by its longest translation. */
export function readingSeconds(question: Question | null | undefined): number {
  const texts = Object.values(question?.texts ?? {}).filter(
    (text): text is string => typeof text === "string",
  );
  const longest = texts.reduce((max, text) => Math.max(max, text.length), 0);
  if (longest <= READING_FREE_CHARS) return 0;
  return Math.min(
    READING_MAX_EXTRA_SECONDS,
    Math.ceil((longest - READING_FREE_CHARS) / READING_CHARS_PER_SECOND),
  );
}

export function getResultDisplayDuration(
  settings: RoomSettings,
  question: Question | null | undefined,
): number {
  if (settings.mode === "rank_it") return RANK_RESULT_DISPLAY_DURATION;
  if (settings.mode === "ok_nok") return OK_NOK_RESULT_DISPLAY_DURATION;
  if (settings.mode === "scale") return SCALE_RESULT_DISPLAY_DURATION;
  // The answers wait for the AI read; the game finishes straight away.
  if (settings.mode === "scenario" || question?.scenario) return 0;
  if (settings.mode === "draw") {
    return question?.drawIt?.phase === "guess"
      ? DRAW_GUESS_RESULT_DURATION
      : DRAW_DRAW_RESULT_DURATION;
  }
  const phase = question?.twoTruths?.phase;
  if (phase === "write") return TWO_TRUTHS_WRITE_RESULT_DURATION;
  if (phase === "guess") return TWO_TRUTHS_GUESS_RESULT_DURATION;
  return isTextQuestion(question)
    ? settings.textResultDisplayDuration ?? DEFAULT_TEXT_RESULT_DISPLAY_DURATION
    : settings.resultDisplayDuration;
}

/** The round's question plus `correctAnswer` once a trivia round is over. */
export function withRevealedAnswer(round: QuestionRound) {
  return round.correctAnswer === undefined
    ? round.question
    : { ...round.question, correctAnswer: round.correctAnswer };
}

/** Shape of `completedRounds` in "game-finished" (also what the AI analysis receives). */
export function buildFinishedRounds(room: Room) {
  return room.completedRounds.map((round) => ({
    ...round,
    isScored: round.isScored ?? true,
    question: {
      ...withRevealedAnswer(round),
      questionType: round.question.questionType ?? "choice",
      // Flatten texts for AI analysis compatibility
      ...round.question.texts,
    },
    playerAnswers: room.players.map((p) => ({
      playerId: p.id,
      playerName: p.name,
      avatar: p.avatar,
      answer: round.answers[p.id],
      ...(round.correct && { isCorrect: round.correct[p.id] === true }),
    })),
  }));
}

// Helper function to find answer object from user input
export function findAnswerObject(
  userAnswer: string,
  question: Question
): MultiLanguageAnswer | null {
  if (!question.haveAnswers || !question.answers) {
    return null;
  }

  const answers = question.answers;
  const listOf = (lang: Lang): string[] => answers[`answers_${lang}`] ?? [];

  // Try each language in order; a language missing at that index falls back
  // to the one the answer was found in.
  for (const found of LANGS) {
    const answerIndex = listOf(found).indexOf(userAnswer);
    if (answerIndex === -1) continue;
    return Object.fromEntries(
      LANGS.map((lang) => [lang, listOf(lang)[answerIndex] || userAnswer]),
    ) as MultiLanguageAnswer;
  }

  // Answer not found in any language
  return null;
}
