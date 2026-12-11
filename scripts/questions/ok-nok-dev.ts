/**
 * "OK mu, NOK mu?" on the DEV Supabase: the group + 3 categories (same rows
 * as migrations/20261210_ok_nok.sql) and, with --cards, the starter cards from
 * ok-nok-starter.json (replaces the dev cards of these 3 categories).
 *   npx tsx --env-file=.env scripts/questions/ok-nok-dev.ts [--cards]
 * Refuses to run against anything but the dev project.
 */
import { readFileSync } from "fs";
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL ?? "";
if (!url.includes("awjqovqxzasotlimsqwd")) throw new Error(`Not the dev project: ${url}`);
const supabase = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const dir = new URL(".", import.meta.url).pathname;
const spec = JSON.parse(readFileSync(`${dir}ok-nok-categories.json`, "utf8"));

let r: any = await supabase.from("category_groups").upsert(spec.group);
if (r.error) throw r.error;
for (const c of spec.categories) {
  r = await supabase.from("categories").upsert({
    ...c,
    group_id: "ok_nok",
    icon_type: "FontAwesome6",
    recently_added: true,
    is_listed: true,
    coming_soon: true,
  });
  if (r.error) throw r.error;
}
console.log("ok_nok group + 3 categories upserted on dev");

if (process.argv.includes("--cards")) {
  const cards = JSON.parse(readFileSync(`${dir}ok-nok-starter.json`, "utf8"));
  const ids = spec.categories.map((c: any) => c.id);
  r = await supabase.from("questions").delete().in("category_id", ids);
  if (r.error) throw r.error;
  const order: Record<string, number> = {};
  const rows = cards.map((card: any) => {
    if (!ids.includes(card.category_id)) throw new Error(`bad category ${card.category_id}`);
    if (card.have_answers || card.question_type !== "choice") throw new Error("cards are yes/no");
    order[card.category_id] = (order[card.category_id] ?? 0) + 1;
    return {
      id: randomUUID(),
      category_id: card.category_id,
      texts: card.texts,
      have_answers: false,
      answers: null,
      question_type: "choice",
      order_index: order[card.category_id],
    };
  });
  r = await supabase.from("questions").insert(rows);
  if (r.error) throw r.error;
  console.log("cards on dev:", order);
}
process.exit(0);
