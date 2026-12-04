import { SupabaseClient } from "@supabase/supabase-js";
import { LANGS } from "../languages.js";

/**
 * Emails from Android visitors of the bio-link page who want to hear when the
 * app reaches Google Play. Only the address, the link's source and the page
 * language are kept; nothing that ties the address to a device.
 */

const TABLE = "android_waitlist";
const MAX_EMAIL_LENGTH = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface WaitlistInput {
  email: string;
  source: string | null;
  language: string | null;
  /** The hidden "website" field was filled in: a bot. Answer as usual, keep nothing. */
  isBot: boolean;
}

export class WaitlistValidationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function parseWaitlistRequest(body: unknown): WaitlistInput {
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(email)) {
    throw new WaitlistValidationError("INVALID_EMAIL", "That email address doesn't look right");
  }

  const source =
    typeof raw.source === "string"
      ? raw.source.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30) || null
      : null;
  const language =
    typeof raw.language === "string" && (LANGS as readonly string[]).includes(raw.language)
      ? raw.language
      : null;
  const isBot = typeof raw.website === "string" && raw.website.trim() !== "";

  return { email, source, language, isBot };
}

export type WaitlistSaveResult = { ok: true } | { ok: false; reason: "unavailable" | "error" };

const isMissingTable = (code?: string) => code === "42P01" || code === "PGRST205";

/** Signing up twice is fine: the first row stays as it was. */
export async function saveWaitlistEmail(
  supabaseAdmin: SupabaseClient,
  input: WaitlistInput,
): Promise<WaitlistSaveResult> {
  if (input.isBot) return { ok: true };
  const { error } = await supabaseAdmin
    .from(TABLE)
    .upsert(
      { email: input.email, source: input.source, language: input.language },
      { onConflict: "email", ignoreDuplicates: true },
    );
  if (error) {
    if (isMissingTable(error.code)) return { ok: false, reason: "unavailable" };
    console.error("❌ Error saving waitlist email:", error);
    return { ok: false, reason: "error" };
  }
  return { ok: true };
}
