// node run.mts <tag> [keys...]: writes reports with the live code path, saves nothing.
import { readFileSync, writeFileSync } from "fs";
import { generateReport } from "../../../src/services/dailyAnalysis.ts";
import { games } from "./games.mts";
const { topics } = JSON.parse(readFileSync(new URL("./topics3.json", import.meta.url), "utf8"));
const [tag, ...keys] = process.argv.slice(2);
const picked = Object.entries(games).filter(([k]) => !keys.length || keys.includes(k));
const results = await Promise.all(picked.map(async ([key, row]) => {
  try { return { key, report: await generateReport(row, topics, []) }; } catch (e: any) { return { key, error: e.message }; }
}));
writeFileSync(new URL(`./run_${tag}.json`, import.meta.url), JSON.stringify(results, null, 1));
for (const r of results as any[]) {
  console.log(`\n=== ${r.key} ${r.error ?? ""}`);
  if (r.report) { const x = r.report; console.log(`H: ${x.headline}\nS: ${x.story}\n${x.reads.map((q: any) => `R ${q.name}: ${q.line}`).join("\n")}\n${x.care.map((c: any) => `C ${c.name}:\n  - ${c.items.join("\n  - ")}`).join("\n")}`); }
}
process.exit(0);
