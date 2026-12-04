/**
 * Upserts scenarios into the DEV Supabase (SUPABASE_URL in .env). Refuses
 * any other project. Usage: npx tsx --env-file=.env scripts/scenarios/upsert-dev.ts scripts/scenarios/starter.json
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

const DEV_REF = "awjqovqxzasotlimsqwd";
const url = process.env.SUPABASE_URL ?? "";
if (!url.includes(DEV_REF)) throw new Error(`Not the dev project: ${url}`);
const supabase = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const rows = JSON.parse(readFileSync(process.argv[2], "utf8"));
const LANGS = ["tr", "en", "es", "pt", "de", "it", "pl", "fr", "ja", "nl"];
for (const row of rows) {
  for (const l of LANGS) {
    if (!row.title[l]) throw new Error(`${row.id} title missing ${l}`);
    if (!Array.isArray(row.situations) || row.situations.length < 3) throw new Error(`${row.id} needs 3 situations`);
    row.situations.forEach((s: any, i: number) => {
      if (!s[l]) throw new Error(`${row.id} situation ${i + 1} missing ${l}`);
    });
  }
}
const { error } = await supabase.from("scenarios").upsert(rows.map((r: any) => ({ ...r, active: true })));
if (error) throw error;
console.log(`upserted ${rows.length} scenarios into dev`);
process.exit(0);
