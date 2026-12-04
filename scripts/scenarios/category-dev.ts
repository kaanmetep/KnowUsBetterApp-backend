/** Adds the "scenario" category group + category to the DEV Supabase (same rows as migrations/20261201_scenario.sql). */
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL ?? "";
if (!url.includes("awjqovqxzasotlimsqwd")) throw new Error(`Not the dev project: ${url}`);
const supabase = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const label = {
  category_en: "What Would You Do?", category_tr: "Ne Yapardın?", category_es: "¿Qué harías?",
  category_pt: "O que você faria?", category_de: "Was würdest du tun?", category_it: "Cosa faresti?",
  category_pl: "Co wtedy robisz?", category_fr: "Tu ferais quoi ?", category_ja: "どうする？",
  category_nl: "Wat zou jij doen?",
};
const short = {
  short_en: "Scenario", short_tr: "Senaryo", short_es: "Escenario", short_pt: "Cenário",
  short_de: "Szenario", short_it: "Scenario", short_pl: "Scenariusz", short_fr: "Scénario",
  short_ja: "シナリオ", short_nl: "Scenario",
};
let r = await supabase.from("category_groups").upsert({
  id: "scenario", labels: label, order_index: 1, icon_name: "clapperboard", icon_type: "FontAwesome6",
});
if (r.error) throw r.error;
r = await supabase.from("categories").upsert({
  id: "scenario", labels: { ...label, ...short }, group_id: "scenario", color: "#FBE3D3",
  icon_name: "clapperboard", icon_type: "FontAwesome6", coins_required: 2, is_premium: false,
  recently_added: true, difficulty: null, order_index: 1, is_listed: true, coming_soon: false,
});
if (r.error) throw r.error;
console.log("scenario category upserted on dev");
process.exit(0);
