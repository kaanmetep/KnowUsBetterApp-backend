import type { DrawItRound, DrawItReveal } from "./utils/draw.js";
import type { Lang, QuestionAnswers, QuestionTexts } from "./languages.js";

export type RoomStatus = "waiting" | "playing" | "finished";

// Category ids come from public.categories; a new row there is enough.
export type Category = string;

// "choice" = yes/no or multiple choice (decided by haveAnswers),
// "text" = both players type a free-form answer, matched by meaning (utils/textMatch).
export type QuestionType = "choice" | "text";

export const CLIENT_FEATURE_TEXT_QUESTIONS = "text_questions";
// The app leaves coin spending to the server (game start, AI analysis). Older
// builds spend from the client, so the server only charges hosts that send it.
export const CLIENT_FEATURE_SERVER_COINS = "server_coins";
// Builds that can show the who_is_more_likely picker; older ones would show yes/no.
export const CLIENT_FEATURE_WHO_IS_MORE_LIKELY = "who_is_more_likely";
// Builds that show reactions; nobody pays for one their partner can't see.
export const CLIENT_FEATURE_REACTIONS = "reactions";
// Builds that can show the rank_it drag-to-order list; older ones would show multiple choice.
export const CLIENT_FEATURE_RANK_IT = "rank_it";
// Builds that show the daily analysis report at the end of the game.
export const CLIENT_FEATURE_DAILY_ANALYSIS = "daily_analysis";
// Builds that can write and guess two_truths statements; older ones would show yes/no.
export const CLIENT_FEATURE_TWO_TRUTHS = "two_truths";
// Builds that can show the scale slider; older ones would show two options.
export const CLIENT_FEATURE_SCALE = "scale";
// Builds with the drawing pad; older ones would show a text box.
export const CLIENT_FEATURE_DRAW = "draw";
// Builds with the "Ne Yapardın?" scenario screens (write, AI read, answers).
export const CLIENT_FEATURE_SCENARIO = "scenario";
// Builds with the "OK mu, NOK mu?" card deck (both tap at once, fast reveal).
export const CLIENT_FEATURE_OK_NOK = "ok_nok";

export type GameMode =
  | "see_your_match"
  | "know_each_other"
  | "who_knows_better"
  | "who_is_more_likely"
  | "rank_it"
  | "daily_analysis"
  | "two_truths"
  | "scale"
  | "draw"
  | "scenario"
  | "ok_nok";

/**
 * two_truths: every turn is a write round followed by a guess round (see
 * utils/twoTruths). `statements` are filled in when the guess round starts,
 * keyed by author; null for a player who didn't write in time.
 */
export type TwoTruthsRound =
  | { phase: "write"; turn: number }
  | {
      phase: "guess";
      turn: number;
      writeId: string;
      statements?: Record<string, string[] | null>;
    };

/** Weight of a see_your_match question with no `match_weight` set (range 1-10). */
export const DEFAULT_MATCH_WEIGHT = 5;
export const MIN_MATCH_WEIGHT = 1;
export const MAX_MATCH_WEIGHT = 10;

export interface Question {
  id: string; // UUID from Supabase
  // Rooms stored in Redis before a language was added lack its key; read
  // through a fallback to English.
  texts: QuestionTexts;
  category: Category;
  haveAnswers: boolean; // true = has answers, false = only yes/no answers
  answers: QuestionAnswers | null; // answers with translations (JSONB) or null for yes/no
  // Optional so rooms already stored in Redis before this field existed still parse.
  questionType?: QuestionType;
  // General knowledge question: answers are graded against an answer key that
  // stays on the server (see utils/trivia) until the round is over.
  isTrivia?: boolean;
  /** see_your_match only: how much this question counts toward the percentage. */
  matchWeight?: number;
  twoTruths?: TwoTruthsRound;
  /** draw only: which half of a turn this round is (see utils/draw). */
  drawIt?: DrawItRound;
  /** scenario only: the evening's situation both players write about (see services/scenario). */
  scenario?: ScenarioRound;
}

/** One round of a scenario game: one of the night's situations. Texts per language. */
export interface ScenarioRound {
  id: string;
  /** The scenario day ("YYYY-MM-DD", date of the host's last local 21:00). */
  day: string;
  /** The night's topic. */
  title: Record<string, string>;
  situation: Record<string, string>;
  /** 0-based position of this situation, and how many the night has. */
  index: number;
  total: number;
}

/** What clients get as `question.correctAnswer` once a trivia round is over. */
export type RevealedAnswer = string | MultiLanguageAnswer;

// Multi-language answer object (for questions with haveAnswers = true)
export type MultiLanguageAnswer = Record<Lang, string>;

export interface QuestionRound {
  question: Question;
  answers: {
    [playerId: string]: string | MultiLanguageAnswer | null; // Each player's answer (null if not answered yet, string for yes/no, MultiLanguageAnswer for multi-choice)
  };
  isMatched: boolean | null; // null = not completed, true/false = match result
  // false = excluded from matchScore and the percentage (text rounds played before they were scored).
  isScored?: boolean;
  // Trivia only, filled in when the round completes.
  correct?: { [playerId: string]: boolean };
  correctAnswer?: RevealedAnswer;
  /**
   * rank_it: how close the two orders were, 0-100 (see utils/rankIt).
   * scale: how close the guess landed to the subject's own spot, 0-100 (see utils/scale).
   */
  similarity?: number;
  /** two_truths guess rounds only: index of each author's lie, revealed once the round is over. */
  lies?: { [playerId: string]: number };
  /** draw guess rounds only, once completed: the answers and each guesser's points (see utils/draw). */
  drawReveal?: DrawItReveal;
  status: "waiting_answers" | "completed";
  /** ok_nok only: share of all players who said OK to this card (once there are enough answers). */
  okNokStat?: { okPercent: number; answers: number };
  /** Server time the round was sent out; tells apart rounds of the same question in replays. */
  startedAt?: number;
  /**
   * No clock until the partner has answered (see roundTiming). Unset on
   * timed rounds (trivia, Draw It) and on rounds stored before it existed.
   */
  untimed?: boolean;
  /** Server time the round closes with blanks for whoever hasn't answered (before the grace). */
  closesAt?: number;
}

export interface Player {
  id: string;
  name: string;
  avatar: string;
  isHost: boolean;
  hasAnswered: boolean; // Has answered current question
  // Older app builds can't render text questions, so they only get them
  // when every player in the room supports them.
  supportsTextQuestions?: boolean;
  supportsServerCoins?: boolean;
  supportsWhoIsMoreLikely?: boolean;
  supportsReactions?: boolean;
  supportsRankIt?: boolean;
  supportsDailyAnalysis?: boolean;
  supportsTwoTruths?: boolean;
  supportsScale?: boolean;
  supportsDraw?: boolean;
  supportsScenario?: boolean;
  supportsOkNok?: boolean;
  /** Agreed (on their device) to their answers going to an AI provider for a daily analysis. */
  aiConsent?: boolean;
  /** Which consent text: 1 (or missing) named only OpenAI, 2 names Anthropic and OpenAI. */
  aiConsentVersion?: number;
  /**
   * Set on a partner who plays on the host's phone (single-phone mode): the
   * host's socket id. Such a player has no socket of their own; the host's
   * socket answers for them.
   */
  localOf?: string;
  /**
   * On a partner seated by single-phone mode: the host's app has a "next
   * question" button, so the server waits for it after each result instead of
   * moving on after a few seconds. Older apps don't send it.
   */
  manualAdvance?: boolean;
  /**
   * Has a running Unlimited pass (checked by the server). A room with one
   * starts paid categories without spending coins.
   */
  hasUnlimited?: boolean;
}

/** The topic a daily_analysis game is played on, decided when it starts. */
export interface DailyTopic {
  id: string;
  labels: Record<string, string>;
  chapter: number;
}

export interface RoomSettings {
  maxPlayers: number;
  totalQuestions: number;
  category: Category;
  questionDuration: number; // Time to answer each question (seconds)
  resultDisplayDuration: number; // Time to show results before next question (seconds)
  textQuestionDuration?: number;
  textResultDisplayDuration?: number;
  /** Set from the category; missing on rooms stored before it existed. */
  mode?: GameMode;
  /** daily_analysis only, set when the game starts. */
  dailyTopic?: DailyTopic;
}

export interface Room {
  roomCode: string;
  createdAt: number;
  status: RoomStatus;
  players: Player[];
  questions: Question[]; // All questions for this game (fetched once at start)
  currentQuestionIndex: number;
  currentRound: QuestionRound | null; // Current active question round
  completedRounds: QuestionRound[]; // History of completed rounds
  matchScore: number; // Number of matched answers
  totalQuestionsAnswered: number; // Total questions answered
  settings: RoomSettings;
}

export interface JoinRoomSuccess {
  success: true;
  player: Player;
  room: Room;
}

/**
 * Stable id of a room-error. `message` stays in English for older builds that
 * display it as is; current builds show their own translation for the code.
 */
export type RoomErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "GAME_IN_PROGRESS"
  | "NOT_HOST"
  | "NEED_PARTNER"
  | "PARTNER_DISCONNECTED"
  | "PLAYER_NOT_FOUND"
  | "CANNOT_KICK_SELF"
  | "UPDATE_REQUIRED"
  | "PARTNER_UPDATE_REQUIRED"
  | "QUESTIONS_UNAVAILABLE"
  | "INSUFFICIENT_COINS"
  | "COINS_UNAVAILABLE"
  | "AI_UNAVAILABLE"
  | "USER_BANNED"
  | "DAILY_ANALYSIS_COOLDOWN"
  | "DAILY_ANALYSIS_PARTNER_COOLDOWN"
  | "AI_CONSENT_REQUIRED"
  | "SCENARIO_PLAYED"
  | "SCENARIO_PARTNER_PLAYED"
  | "SCENARIO_UNAVAILABLE"
  | "SCENARIO_ANSWER_TOO_SHORT"
  | "SCENARIO_ANSWER_TOO_LONG"
  | "SCENARIO_ANSWER_REJECTED"
  | "REQUEST_FAILED";

export interface JoinRoomError {
  success: false;
  error: string;
  code: RoomErrorCode;
}

export type JoinRoomResult = JoinRoomSuccess | JoinRoomError;

export interface CreateRoomData {
  playerName: string;
  avatar: string;
  category: Category;
  clientFeatures?: string[];
}

export interface JoinRoomData {
  roomCode: string;
  playerName: string;
  avatar: string;
  clientFeatures?: string[];
}

export interface GetRoomData {
  roomCode: string;
}

// Game Event Types
export interface SubmitAnswerData {
  questionId: string; // UUID from Supabase
  answer: string; // Answer text (e.g., "yes", "no", or custom answer)
  /** Single-phone mode: the player on this phone the answer is for. */
  playerId?: string;
}

/** A partner who plays on the host's phone, or null to go back to two phones. */
export interface SetLocalPartnerData {
  roomCode: string;
  partner: { name: string; avatar: string } | null;
  /** The app moves past each result itself (see Player.manualAdvance). */
  manualAdvance?: boolean;
}
