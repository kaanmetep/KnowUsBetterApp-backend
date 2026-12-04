import { Router, Request, Response } from "express";
import { SupabaseClient } from "@supabase/supabase-js";
import { byAppUserId, createRateLimiter } from "../middleware/rateLimiter.js";
import { isValidAppUserId, requireAppUser } from "../services/appUserAuth.js";

const readRateLimiter = createRateLimiter(
  10,
  60_000,
  undefined,
  byAppUserId((req) => req.params.appUserId),
);
const writeRateLimiter = createRateLimiter(
  10,
  60_000,
  undefined,
  byAppUserId((req) => req.params.appUserId),
);

const appUserIdOf = (req: Request) => String(req.params.appUserId ?? "").trim();

/**
 * A long-time player: 100+ different questions over 5+ separate days. On
 * 2026-12-02 that was 181 of the 1,763 people with any play (top ~10%).
 * Days are what separate players (one sitting is often 50+ questions).
 */
export const VETERAN_MIN_QUESTIONS = 100;
export const VETERAN_MIN_DAYS = 5;
/**
 * After every big update (What's New), the app asks for a rating. This many
 * of the most active veterans get a personal note with their rank, counted
 * among the players who never tapped "rate" in an earlier update, so each
 * update reaches the next ones.
 */
export const RATING_INVITE_TOP = 250;
/** Rows read to count play days (PostgREST returns at most 1000 anyway). */
const ROW_CAP = 1000;
/** The ranking is a full scan of seen_questions (seconds), so it's cached. */
const RANKING_TTL_MS = 60 * 60 * 1000;
/** A failed ranking (e.g. migration not applied yet) is retried this much later. */
const RANKING_RETRY_MS = 10 * 60 * 1000;
const RANKING_CACHE_MAX = 8;

export type PlayerHistory = {
  questionsSeen: number;
  playDays: number;
  /** ISO time of the oldest seen_questions row (rows exist since 2026-10-24). */
  firstPlayedAt: string | null;
  veteran: boolean;
  /** Rank by questions seen among everyone with any play (1 = most); null when unknown. */
  rank: number | null;
  /** Everyone with any play; null when unknown. */
  players: number | null;
  /** Gets the personal rating note with the rank in this campaign. */
  invited: boolean;
};

/** "1.1.0": the What's New version a rating ask belongs to. Anything else is "". */
export const cleanCampaign = (value: unknown): string =>
  typeof value === "string" && /^\d{1,3}\.\d{1,3}(\.\d{1,3})?$/.test(value) ? value : "";

/** 1 + how many counts in `sortedDesc` beat `mine` (ties share a rank). */
export function rankIn(sortedDesc: readonly number[], mine: number): number {
  let lo = 0;
  let hi = sortedDesc.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedDesc[mid] > mine) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}

export type Ranking = { all: number[]; eligible: number[] };
type CacheEntry = {
  at: number;
  ttl: number;
  value: Ranking | null;
  pending?: Promise<Ranking | null>;
};
const rankingCache = new Map<string, CacheEntry>();

/** For tests. */
export const clearRankingCache = () => rankingCache.clear();

async function loadRanking(supabaseAdmin: SupabaseClient, campaign: string): Promise<Ranking | null> {
  const { data, error } = await supabaseAdmin.rpc("player_question_counts", { p_campaign: campaign });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  const all = row?.all_counts;
  const eligible = row?.eligible_counts;
  if (!Array.isArray(all) || !Array.isArray(eligible)) return null;
  return { all: all.map(Number), eligible: eligible.map(Number) };
}

/**
 * Counts of every player (and of the ones still to ask), most first. Served
 * from the cache while it's fresh; one load at a time per campaign. Null
 * when the database can't say: the player then just isn't ranked.
 */
export async function getRanking(
  supabaseAdmin: SupabaseClient,
  campaign: string,
  now = Date.now(),
): Promise<Ranking | null> {
  const cached = rankingCache.get(campaign);
  if (cached?.pending) return cached.pending;
  if (cached && now - cached.at < cached.ttl) return cached.value;
  if (!cached && rankingCache.size >= RANKING_CACHE_MAX) {
    const oldest = [...rankingCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) rankingCache.delete(oldest[0]);
  }
  const pending = loadRanking(supabaseAdmin, campaign)
    .then((value) => {
      rankingCache.set(campaign, {
        at: Date.now(),
        ttl: value ? RANKING_TTL_MS : RANKING_RETRY_MS,
        value,
      });
      return value;
    })
    .catch((error) => {
      console.error("❌ Player ranking failed:", error?.message ?? error);
      // Keep serving the last good ranking if there was one.
      const value = cached?.value ?? null;
      rankingCache.set(campaign, { at: Date.now(), ttl: RANKING_RETRY_MS, value });
      return value;
    });
  rankingCache.set(campaign, { at: cached?.at ?? 0, ttl: 0, value: cached?.value ?? null, pending });
  return pending;
}

/** Whether the player tapped "rate" in a campaign other than this one. Null when unknown. */
async function tappedBefore(
  supabaseAdmin: SupabaseClient,
  appUserId: string,
  campaign: string,
): Promise<boolean | null> {
  const { data, error } = await supabaseAdmin
    .from("rating_prompts")
    .select("campaign")
    .eq("app_user_id", appUserId)
    .neq("campaign", campaign)
    .not("tapped_at", "is", null)
    .limit(1);
  if (error) return null;
  return (data ?? []).length > 0;
}

/**
 * Rank and invitation from the cached ranking and the player's live count.
 * `tapped`: whether they tapped "rate" in another campaign (null = unknown,
 * which never invites).
 */
export function rankPlayer(
  ranking: Ranking | null,
  questionsSeen: number,
  veteran: boolean,
  tapped: boolean | null,
): Pick<PlayerHistory, "rank" | "players" | "invited"> {
  if (!ranking || ranking.all.length === 0) return { rank: null, players: null, invited: false };
  // The live count can be ahead of the cached one, or the player new to it.
  const rank = Math.min(rankIn(ranking.all, questionsSeen), ranking.all.length);
  const invited =
    veteran &&
    tapped === false &&
    questionsSeen > 0 &&
    rankIn(ranking.eligible, questionsSeen) <= RATING_INVITE_TOP;
  return { rank, players: ranking.all.length, invited };
}

export async function getPlayerHistory(
  supabaseAdmin: SupabaseClient,
  appUserId: string,
  campaign = "",
): Promise<PlayerHistory> {
  const table = () => supabaseAdmin.from("seen_questions");
  const [total, sample] = await Promise.all([
    table().select("question_id", { count: "exact", head: true }).eq("app_user_id", appUserId),
    table()
      .select("seen_at")
      .eq("app_user_id", appUserId)
      .order("seen_at", { ascending: true })
      .limit(ROW_CAP),
  ]);
  if (total.error) throw total.error;
  if (sample.error) throw sample.error;
  const rows = sample.data ?? [];
  const questionsSeen = total.count ?? rows.length;
  // seen_at moves forward when a question is played again, so days are a floor.
  const days = new Set(rows.map((r) => String(r.seen_at).slice(0, 10)));
  const veteran = questionsSeen >= VETERAN_MIN_QUESTIONS && days.size >= VETERAN_MIN_DAYS;
  // Only veterans can be invited, so nobody else waits on the ranking.
  const [ranking, tapped] = veteran
    ? await Promise.all([
        getRanking(supabaseAdmin, campaign).catch(() => null),
        tappedBefore(supabaseAdmin, appUserId, campaign).catch(() => null),
      ])
    : [null, null];
  return {
    questionsSeen,
    playDays: days.size,
    firstPlayedAt: rows.length ? String(rows[0].seen_at) : null,
    veteran,
    ...rankPlayer(ranking, questionsSeen, veteran, tapped),
  };
}

/**
 * The note was shown ("shown", with the rank it showed) or "rate" was tapped
 * ("tapped", any player). The first time of each stays. A tap keeps the
 * player out of later campaigns.
 */
export async function recordRatingPrompt(
  supabaseAdmin: SupabaseClient,
  appUserId: string,
  campaign: string,
  event: "shown" | "tapped",
  rank: number | null,
): Promise<void> {
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from("rating_prompts")
    .select("shown_at, tapped_at, rank")
    .eq("app_user_id", appUserId)
    .eq("campaign", campaign)
    .maybeSingle();
  if (error) throw error;
  const saved = await supabaseAdmin.from("rating_prompts").upsert(
    {
      app_user_id: appUserId,
      campaign,
      shown_at: data?.shown_at ?? (event === "shown" ? now : null),
      tapped_at: data?.tapped_at ?? (event === "tapped" ? now : null),
      rank: data?.rank ?? (event === "shown" ? rank : null),
    },
    { onConflict: "app_user_id,campaign" },
  );
  if (saved.error) throw saved.error;
}

export function createPlayerRouter(supabaseAdmin: SupabaseClient): Router {
  const router = Router();
  const auth = requireAppUser(supabaseAdmin, appUserIdOf);

  router.get("/:appUserId/history", readRateLimiter, auth, (req: Request, res: Response) => {
    const appUserId = appUserIdOf(req);
    if (!isValidAppUserId(appUserId)) {
      res.status(400).json({ error: "Invalid player." });
      return;
    }
    getPlayerHistory(supabaseAdmin, appUserId, cleanCampaign(req.query.campaign))
      .then((history) => {
        res.setHeader("Cache-Control", "no-store");
        res.json(history);
      })
      .catch((error) => {
        console.error("❌ Player history request failed:", error);
        if (!res.headersSent) res.status(500).json({ error: "Something went wrong." });
      });
  });

  router.post("/:appUserId/rating-prompt", writeRateLimiter, auth, (req: Request, res: Response) => {
    const appUserId = appUserIdOf(req);
    const campaign = cleanCampaign(req.body?.campaign);
    const event = req.body?.event;
    const rawRank = req.body?.rank;
    const rank = Number.isInteger(rawRank) && rawRank > 0 && rawRank < 1e9 ? (rawRank as number) : null;
    if (!isValidAppUserId(appUserId) || !campaign || (event !== "shown" && event !== "tapped")) {
      res.status(400).json({ error: "Invalid request." });
      return;
    }
    recordRatingPrompt(supabaseAdmin, appUserId, campaign, event, rank)
      .then(() => res.json({ ok: true }))
      .catch((error) => {
        console.error("❌ Rating prompt record failed:", error?.message ?? error);
        if (!res.headersSent) res.status(500).json({ error: "Something went wrong." });
      });
  });

  return router;
}
