export type CoinPackageConfig = {
  /** Store product id, as configured in RevenueCat. */
  productId: string;
  coins: number;
  badge: "bestValue" | "mostPopular" | null;
};

export type MatchTierConfig = {
  /** Lowest match percentage that lands in this tier. */
  min: number;
  /** Translation key under gameFinished.tiers / gameFinished.tierLines. */
  key: string;
  celebrate: boolean;
};

export type PublicRuntimeConfig = {
  economy: {
    aiAnalysis: {
      enabled: boolean;
      coinCost: number;
    };
    dailyReward: {
      amount: number;
      intervalMs: number;
      claimTimeoutMs: number;
    };
    balanceSync: {
      maxRetries: number;
      retryDelaysMs: number[];
    };
    coinPackages: CoinPackageConfig[];
  };
  gameplay: {
    room: {
      minPlayersToStart: number;
      defaultCategoryId: string;
    };
    defaults: {
      questionDurationSec: number;
    };
    textAnswers: {
      maxLength: number;
      /** Daily Analysis rounds; app builds before 1.1.0 ignore it and cap at maxLength. */
      dailyAnalysisMaxLength: number;
      /** "Ne Yapardın?" answers; builds before 1.1.1 ignore it and ask 15. */
      scenarioMinWords: number;
    };
    results: {
      /** Highest `min` first. */
      matchTiers: MatchTierConfig[];
    };
    reactions: {
      enabled: boolean;
      /** Wait after a sent reaction before the same player can send another. */
      cooldownMs: number;
    };
  };
  network: {
    socket: {
      connectTimeoutMs: number;
      reconnectAttempts: number;
      reconnectDelayMs: number;
    };
    rpcTimeoutMs: {
      default: number;
      startGame: number;
      reportAnswer: number;
    };
  };
  content: {
    categories: {
      cacheTtlMs: number;
    };
    announcements: {
      cacheTtlMs: number;
      staleWhileRevalidateMs: number;
    };
  };
  growth: {
    storeReview: {
      /** Read by app <= 1.0.17 only. */
      triggerGames: number[];
      minMatchPercent: number;
      promptDelayMs: number;
      minPlayDays: number;
      minDaysBetweenAsks: number;
      maxAutoAsksPerYear: number;
    };
    whatsNew: {
      enabled: boolean;
      reviewStepEnabled: boolean;
    };
  };
};
