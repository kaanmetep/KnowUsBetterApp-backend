import { Router, Request, Response } from "express";
import { SupabaseClient } from "@supabase/supabase-js";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import {
  parseWaitlistRequest,
  saveWaitlistEmail,
  WaitlistValidationError,
} from "../services/androidWaitlist.js";

// Per IP: one person signs up once, maybe fixes a typo.
const perIpLimiter = createRateLimiter(
  parseInt(process.env.WAITLIST_RATE_LIMIT_MAX || "5", 10),
  10 * 60_000,
  "Too many tries. Please try again a bit later.",
);

// Across everyone: bounds what a flood from many IPs can write.
const globalLimiter = createRateLimiter(
  parseInt(process.env.WAITLIST_GLOBAL_MAX_PER_HOUR || "300", 10),
  60 * 60_000,
  "Please try again a bit later.",
  () => "all",
);

export function createWaitlistRouter(supabaseAdmin: SupabaseClient): Router {
  const router = Router();

  // POST /api/waitlist — { email, source?, language? } from knowusbetter.app/tt.
  // The answer is the same whether the address is new or already listed, so
  // the endpoint can't be used to check who signed up.
  router.post("/", perIpLimiter, globalLimiter, async (req: Request, res: Response) => {
    let input;
    try {
      input = parseWaitlistRequest(req.body);
    } catch (error) {
      if (error instanceof WaitlistValidationError) {
        res.status(400).json({ error: error.message, code: error.code });
        return;
      }
      throw error;
    }

    try {
      const result = await saveWaitlistEmail(supabaseAdmin, input);
      if (!result.ok) {
        res.status(503).json({ error: "Please try again later.", code: "WAITLIST_UNAVAILABLE" });
        return;
      }
      if (!input.isBot) console.log(`🤖 Android waitlist signup (source ${input.source ?? "-"})`);
      res.status(200).json({ ok: true });
    } catch (error) {
      console.error("❌ Error handling waitlist signup:", error);
      res.status(500).json({ error: "Please try again later.", code: "WAITLIST_FAILED" });
    }
  });

  return router;
}
