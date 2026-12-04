import { Router, Request, Response } from "express";
import { SupabaseClient } from "@supabase/supabase-js";
import { byAppUserId, createRateLimiter } from "../middleware/rateLimiter.js";
import { requireAppUser } from "../services/appUserAuth.js";
import { isClaudePaused } from "../services/claude.js";
import {
  fallbackScenarioDay,
  getScenarioGameFor,
  getScenarioStatus,
  isValidScenarioDay,
} from "../services/scenario.js";

const readRateLimiter = createRateLimiter(
  60,
  60_000,
  undefined,
  byAppUserId((req) => req.params.appUserId),
);

const catchErrors =
  (handler: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response): void => {
    handler(req, res).catch((error) => {
      console.error("❌ Scenario request failed:", error);
      if (!res.headersSent) res.status(500).json({ error: "Something went wrong." });
    });
  };

const appUserIdOf = (req: Request) => String(req.params.appUserId ?? "").trim();
const languageOf = (req: Request) => String(req.query.lang ?? "en").slice(0, 5);

/** "Ne Yapardın?": the evening's scenario for the main menu and the room sheet. */
export function createScenarioRouter(supabaseAdmin: SupabaseClient): Router {
  const router = Router();
  const auth = requireAppUser(supabaseAdmin, appUserIdOf);

  // ?day=YYYY-MM-DD (the app's last local 21:00) &lang=tr
  router.get(
    "/:appUserId/status",
    readRateLimiter,
    auth,
    catchErrors(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const day = isValidScenarioDay(req.query.day) ? req.query.day : fallbackScenarioDay();
      const [status, paused] = await Promise.all([
        getScenarioStatus(supabaseAdmin, appUserIdOf(req), day, languageOf(req)),
        isClaudePaused(),
      ]);
      res.json({ ...status, aiPaused: paused });
    }),
  );

  router.get(
    "/:appUserId/game/:id",
    readRateLimiter,
    auth,
    catchErrors(async (req, res) => {
      const game = await getScenarioGameFor(
        supabaseAdmin,
        appUserIdOf(req),
        String(req.params.id),
        languageOf(req),
      );
      if (!game) {
        res.status(404).json({ error: "Not found.", code: "NOT_FOUND" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json(game);
    }),
  );

  return router;
}
