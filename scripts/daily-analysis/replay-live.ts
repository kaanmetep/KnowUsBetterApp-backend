/**
 * Replays finished Daily Analysis games through the CURRENT prompt, for
 * prompt tuning. Inputs (pulled read-only from prod): games.json (rows),
 * prev.json ({gameId: previous chapters}), topics.json. Writes <out>.json and
 * <out>.md with the old (stored) and the new report side by side. Stores nothing.
 *
 * Usage: npx tsx --env-file=.env scripts/daily-analysis/replay-live.ts games.json prev.json topics.json out/run1 [id,id,...]
 */
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync } from "node:fs";
import {
  REPORT_SCHEMA,
  SYSTEM_PROMPT,
  buildUserMessage,
  parseReport,
} from "../../src/services/dailyAnalysis.js";

const [gamesPath, prevPath, topicsPath, out, idsArg] = process.argv.slice(2);
const model = process.env.DAILY_ANALYSIS_CLAUDE_MODEL || "claude-opus-5-5";
const all = JSON.parse(readFileSync(gamesPath, "utf8")) as any[];
const prev = JSON.parse(readFileSync(prevPath, "utf8")) as Record<string, any[]>;
const topics = JSON.parse(readFileSync(topicsPath, "utf8"));
const wanted = idsArg ? idsArg.split(",").map(Number) : all.map((_, i) => i + 1);
const games = wanted.map((n) => ({ n, g: all[n - 1] }));
const claude = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

async function one({ n, g }: { n: number; g: any }) {
  const message = buildUserMessage(g, topics, prev[g.id] ?? []);
  const names = g.players.map((p: any) => p.name);
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await claude.messages.create({
        model,
        max_tokens: 16000,
        output_config: { effort: "high", format: { type: "json_schema", schema: REPORT_SCHEMA } },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: message }],
      } as any);
      const text = r.content.map((b: any) => (b.type === "text" ? b.text : "")).join("");
      return { n, id: g.id, message, old: g.report, report: parseReport(text, names) };
    } catch (e) {
      if (attempt >= 3) return { n, id: g.id, message, old: g.report, error: String(e) };
      await new Promise((res) => setTimeout(res, 4000 * attempt));
    }
  }
}

const fmt = (r: any) =>
  r
    ? [
        `**Başlık:** ${r.headline}`,
        `**Hikaye:** ${r.story}`,
        ...r.reads.map((x: any) => `**${x.name}:** ${x.line}`),
        ...r.care.map((c: any) => `**${c.name} için:**\n${c.items.map((i: string) => `- ${i}`).join("\n")}`),
      ].join("\n\n")
    : "(yok)";

const results = await Promise.all(games.map(one));
writeFileSync(`${out}.json`, JSON.stringify(results, null, 2));
writeFileSync(
  `${out}.md`,
  results
    .map(
      (r: any) =>
        `## #${r.n}\n\n<details><summary>AI'ya giden mesaj</summary>\n\n\`\`\`\n${r.message}\n\`\`\`\n</details>\n\n### ESKİ\n\n${fmt(r.old)}\n\n### YENİ\n\n${r.error ?? fmt(r.report)}\n`,
    )
    .join("\n---\n\n"),
);
console.log(`wrote ${out}.md (${results.filter((r: any) => r.error).length} errors)`);
