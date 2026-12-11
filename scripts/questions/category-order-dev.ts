/**
 * Category group order on the DEV Supabase (2026-12-10, from 30 days of
 * PostHog replay data: couples who came back to a mode on another day).
 * Scenario and Daily Analysis keep their own slots at the top.
 *   npx tsx --env-file=.env scripts/questions/category-order-dev.ts
 * Refuses to run against anything but the dev project.
 */
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL ?? "";
if (!url.includes("awjqovqxzasotlimsqwd")) throw new Error(`Not the dev project: ${url}`);
const supabase = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export const GROUP_ORDER: Record<string, number> = {
  daily_analysis: 0,
  scenario: 1,
  see_your_match: 2,
  know_each_other: 3,
  ok_nok: 4,
  who_knows_better: 5,
  who_is_more_likely: 6,
  scale: 7,
  rank_it: 8,
  two_truths: 9,
  this_or_that: 10,
  draw: 11,
};

for (const [id, order_index] of Object.entries(GROUP_ORDER)) {
  const { data, error } = await supabase
    .from("category_groups")
    .update({ order_index })
    .eq("id", id)
    .select("id");
  if (error) throw error;
  console.log(id, order_index, data?.length ? "ok" : "MISSING");
}
