import { Router, Request, Response } from "express";
import { SupabaseClient } from "@supabase/supabase-js";
import { byAppUserId, createRateLimiter } from "../middleware/rateLimiter.js";
import { getCategoryCatalog } from "../services/categoryService.js";
import { getReactions } from "../services/reactionService.js";
import { PUBLIC_RUNTIME_CONFIG } from "../services/publicConfigService.js";
import { requireAppUser } from "../services/appUserAuth.js";
import { LANGS } from "../languages.js";
import { modeReleased } from "../services/storeRelease.js";

// Per IP, and many players can share one carrier IP; the responses are cached.
const contentRateLimiter = createRateLimiter(
  parseInt(process.env.CONTENT_RATE_LIMIT_MAX || "600", 10),
  60_000,
);

const walletRateLimiter = createRateLimiter(
  parseInt(process.env.WALLET_RATE_LIMIT_MAX || "60", 10),
  60_000,
  undefined,
  byAppUserId((req) => req.params.appUserId),
);

/**
 * Announcements made from a push carry the languages the push went to. Apps
 * that ask with ?v=2 hide the other languages themselves; older apps would
 * fall back to another language's text, so they only get rows that cover
 * every language.
 */
const visibleToOldApps = (row: any): boolean =>
  !Array.isArray(row.languages) || LANGS.every((lang) => row.languages.includes(lang));

const isActiveNow = (row: any, now: number): boolean =>
  (!row.start_date || new Date(row.start_date).getTime() <= now) &&
  (!row.end_date || new Date(row.end_date).getTime() >= now);

/**
 * The catalog one app build gets. `include` lists what the build can show
 * ("coming_soon") and which newer modes it plays (daily_analysis, scale,
 * draw, scenario).
 */
export function visibleCatalog(
  categories: any[],
  groups: any[],
  includeParam: string,
  { scenarioReleased }: { scenarioReleased: boolean },
) {
  const include = includeParam.split(",");
  // Older builds can't show the "Soon" chip, so they never see these.
  const includeComingSoon = include.includes("coming_soon");
  // Nor the daily analysis, which they couldn't start.
  const includeDaily = include.includes("daily_analysis");
  // "Ne Yapardın?" (scenario) plays only on 1.1.0+. Older builds don't see it
  // while 1.1.0 is in review; once the App Store serves 1.1.0 they see it as
  // a normal category, and starting it asks them to update.
  const showScenario = include.includes("scenario") || scenarioReleased;
  // A new mode ships as a "Soon" teaser (coming_soon in the database)
  // until its app build is out. Builds that can play it name its mode
  // here, so they get it as a normal category; older ones see "Soon".
  const playsMode = (groupId: string | null) => !!groupId && include.includes(groupId);
  return {
    categories: categories
      .filter(
        (category) =>
          category.isListed &&
          (includeComingSoon || !category.comingSoon) &&
          (includeDaily || category.groupId !== "daily_analysis") &&
          (showScenario || category.groupId !== "scenario"),
      )
      .map(({ isListed, ...category }) => {
        if (!category.comingSoon) return category;
        if (playsMode(category.groupId)) return { ...category, comingSoon: false };
        // A teaser shows only its "Soon" chip: no "New", price or
        // "Intimacy"/"Hard" chips (the app draws those from these fields).
        return {
          ...category,
          recentlyAdded: false,
          isPremium: false,
          coinsRequired: 0,
          difficulty: null,
        };
      }),
    groups: groups.filter(
      (group) =>
        (includeDaily || group.id !== "daily_analysis") &&
        (showScenario || group.id !== "scenario"),
    ),
  };
}

/**
 * Everything the app used to read from Supabase directly: categories,
 * reactions, announcements and the player's wallet.
 */
export function createContentRouter(
  supabaseAdmin: SupabaseClient,
  options: { devUnlimitedDailyReward: boolean },
): Router {
  const router = Router();

  router.get("/categories", contentRateLimiter, async (req, res: Response) => {
    try {
      const { categories, groups } = await getCategoryCatalog(supabaseAdmin);
      res.setHeader("Cache-Control", "public, max-age=60");
      res.json(
        visibleCatalog(categories, groups, String(req.query.include ?? ""), {
          scenarioReleased: modeReleased("scenario"),
        }),
      );
    } catch (error) {
      console.error("❌ Error loading categories:", error);
      res.status(500).json({ error: "Failed to load categories" });
    }
  });

  router.get("/reactions", contentRateLimiter, async (_req, res: Response) => {
    try {
      const { enabled, cooldownMs } = PUBLIC_RUNTIME_CONFIG.gameplay.reactions;
      res.setHeader("Cache-Control", "public, max-age=60");
      res.json({
        enabled,
        cooldownMs,
        reactions: enabled ? await getReactions(supabaseAdmin) : [],
      });
    } catch (error) {
      console.error("❌ Error loading reactions:", error);
      res.status(500).json({ error: "Failed to load reactions" });
    }
  });

  router.get(
    "/announcements",
    contentRateLimiter,
    async (req: Request, res: Response) => {
      try {
        const languageAware = req.query.v === "2";
        const { data, error } = await supabaseAdmin
          .from("announcements")
          .select("*")
          .eq("is_active", true)
          .order("priority", { ascending: false })
          .order("created_at", { ascending: false });
        if (error) throw error;

        const now = Date.now();
        res.setHeader("Cache-Control", "public, max-age=60");
        res.json({
          announcements: (data ?? [])
            .filter((row) => isActiveNow(row, now))
            .filter((row) => languageAware || visibleToOldApps(row))
            .map((row) => ({
              id: row.id,
              title: row.title ?? {},
              message: row.message ?? {},
              isActive: row.is_active,
              priority: row.priority ?? 0,
              startDate: row.start_date,
              endDate: row.end_date,
              actionUrl: row.action_url,
              languages: Array.isArray(row.languages) ? row.languages : null,
              createdAt: row.created_at,
              updatedAt: row.updated_at,
            })),
        });
      } catch (error) {
        console.error("❌ Error loading announcements:", error);
        res.status(500).json({ error: "Failed to load announcements" });
      }
    },
  );

  router.get(
    "/wallet/:appUserId",
    walletRateLimiter,
    requireAppUser(supabaseAdmin, (req) => String(req.params.appUserId ?? "").trim()),
    async (req: Request, res: Response) => {
      const appUserId = String(req.params.appUserId ?? "").trim();
      if (!appUserId || appUserId.length > 200) {
        res.status(400).json({ error: "Invalid appUserId" });
        return;
      }

      try {
        const { data, error } = await supabaseAdmin
          .from("coins")
          .select("balance, last_daily_reward_at")
          .eq("app_user_id", appUserId)
          .maybeSingle();
        if (error) throw error;

        const lastClaim = data?.last_daily_reward_at
          ? new Date(data.last_daily_reward_at).getTime()
          : null;
        const nextClaimAt =
          lastClaim !== null && !options.devUnlimitedDailyReward
            ? lastClaim + PUBLIC_RUNTIME_CONFIG.economy.dailyReward.intervalMs
            : null;
        const eligible = nextClaimAt === null || nextClaimAt <= Date.now();

        res.setHeader("Cache-Control", "no-store");
        res.json({
          appUserId,
          // null: no row yet (nothing bought or claimed so far).
          balance: data ? data.balance ?? 0 : null,
          dailyReward: {
            eligible,
            nextClaimAt:
              !eligible && nextClaimAt !== null
                ? new Date(nextClaimAt).toISOString()
                : null,
          },
        });
      } catch (error) {
        console.error("❌ Error loading wallet:", error);
        res.status(500).json({ error: "Failed to load wallet" });
      }
    },
  );

  return router;
}
