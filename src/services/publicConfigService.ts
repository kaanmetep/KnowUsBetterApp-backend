import {
  DAILY_ANALYSIS_TEXT_ANSWER_MAX_LENGTH,
  TEXT_ANSWER_MAX_LENGTH,
} from "../utils/helpers.js";
import { SCENARIO_MIN_WORDS } from "./scenario.js";
import { PublicRuntimeConfig } from "../types/publicConfig.js";

/** Served to the app at /api/config/public and read by the server itself. */
export const PUBLIC_RUNTIME_CONFIG: PublicRuntimeConfig = {
  economy: {
    aiAnalysis: {
      enabled: true,
      coinCost: 3,
    },
    dailyReward: {
      amount: 1,
      intervalMs: 14400000,
      claimTimeoutMs: 10000,
    },
    balanceSync: {
      maxRetries: 5,
      retryDelaysMs: [500, 1000, 2000, 3000, 5000],
    },
    coinPackages: [
      { productId: "coins_10", coins: 10, badge: null },
      { productId: "coins_30", coins: 30, badge: null },
      { productId: "coins_50", coins: 50, badge: "mostPopular" },
      { productId: "coins_100", coins: 100, badge: null },
    ],
  },
  gameplay: {
    room: {
      minPlayersToStart: 2,
      defaultCategoryId: "just_friends",
    },
    defaults: {
      questionDurationSec: 15,
    },
    textAnswers: {
      maxLength: TEXT_ANSWER_MAX_LENGTH,
      dailyAnalysisMaxLength: DAILY_ANALYSIS_TEXT_ANSWER_MAX_LENGTH,
      scenarioMinWords: SCENARIO_MIN_WORDS,
    },
    results: {
      matchTiers: [
        { min: 85, key: "soulmates", celebrate: true },
        { min: 70, key: "sameWave", celebrate: true },
        { min: 55, key: "inSync", celebrate: true },
        { min: 35, key: "exploring", celebrate: false },
        { min: 0, key: "opposites", celebrate: false },
      ],
    },
    reactions: {
      enabled: true,
      cooldownMs: 6000,
    },
  },
  network: {
    socket: {
      connectTimeoutMs: 10000,
      // The app never reconnects on its own once these run out, so a short
      // outage (elevator, tunnel) would leave it offline until relaunched.
      reconnectAttempts: 1000,
      reconnectDelayMs: 1000,
    },
    rpcTimeoutMs: {
      default: 5000,
      startGame: 10000,
      reportAnswer: 8000,
    },
  },
  content: {
    categories: {
      cacheTtlMs: 3600000,
    },
    announcements: {
      cacheTtlMs: 43200000,
      staleWhileRevalidateMs: 86400000,
    },
  },
  growth: {
    storeReview: {
      triggerGames: [2, 5, 8],
      minMatchPercent: 60,
      promptDelayMs: 1500,
      minPlayDays: 2,
      minDaysBetweenAsks: 28,
      maxAutoAsksPerYear: 2,
    },
    // Remote kill switch for the 1.1.0+ What's New sheet: WHATS_NEW=off.
    whatsNew: {
      enabled: process.env.WHATS_NEW !== "off",
      reviewStepEnabled: process.env.WHATS_NEW_REVIEW !== "off",
    },
  },
};
