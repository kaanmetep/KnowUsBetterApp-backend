/**
 * Replays finished "Ne Yapardın?" games through the CURRENT scenario prompt,
 * for prompt tuning. Input: a JSON array of games (scenario_games joined with
 * scenarios: players, language, title, situations), e.g. pulled read-only
 * from prod. Writes <out>.json and <out>.md. Nothing is stored anywhere.
 *
 * Usage: npx tsx --env-file=.env scripts/scenarios/replay-live.ts games.json out/run1 [limit]
 */
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync } from "node:fs";
import {
  SYSTEM_PROMPT,
  buildScenarioUserMessage,
  parseScenarioText,
} from "../../src/services/scenario.js";

type Game = {
  id: string;
  language: string;
  status: string;
  scenario_id: string;
  title: Record<string, string>;
  situations: Record<string, string>[];
  players: { name: string; answers: string[]; appUserId?: string | null }[];
};

const [input, out, limitArg] = process.argv.slice(2);
const model = process.env.SCENARIO_CLAUDE_MODEL || "claude-opus-5-5";
const effort = (process.env.SCENARIO_EFFORT as "low" | "medium" | "high") || "medium";
const games = (JSON.parse(readFileSync(input, "utf8")) as Game[])
  .filter((g) => g.status === "ready")
  .filter((g) => !g.players.some((p) => (p.appUserId ?? "").includes("bot")))
  .slice(0, limitArg ? Number(limitArg) : undefined);

const claude = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const pick = (m: Record<string, string>, l: string) => m[l] ?? m.en;

async function readOne(g: Game) {
  const scenario = { title: pick(g.title, g.language), situations: g.situations.map((s) => pick(s, g.language)) };
  const players = g.players.map((p) => ({ name: p.name, answers: p.answers }));
  for (let attempt = 1; ; attempt++) {
    try {
      const msg = await claude.messages.create({
        model,
        max_tokens: 4000,
        output_config: { effort },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: buildScenarioUserMessage(scenario, players, g.language) }],
      } as any);
      const text = msg.content.map((b: any) => (b.type === "text" ? b.text : "")).join("");
      const noread = /\[\[\s*NOREAD\s*\]\]/i.test(text);
      return { id: g.id, text, noread, result: noread ? null : parseScenarioText(text, players.map((p) => p.name), g.language) };
    } catch (e) {
      if (attempt >= 3) return { id: g.id, text: `ERROR ${e}`, noread: false, result: null };
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
}

const results: Awaited<ReturnType<typeof readOne>>[] = new Array(games.length);
let next = 0;
await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (next < games.length) {
      const i = next++;
      results[i] = await readOne(games[i]);
      process.stdout.write(".");
    }
  }),
);
writeFileSync(`${out}.json`, JSON.stringify(results, null, 2));

const md: string[] = [`# Replay ${model} effort=${effort}`, ""];
games.forEach((g, i) => {
  const r = results[i];
  md.push(`## #${i + 1} ${g.scenario_id} · ${g.language} · ${g.players.map((p) => p.name).join(" & ")}`);
  if (!r.result) {
    md.push(r.noread ? "[[NOREAD]]" : r.text, "");
    return;
  }
  for (const p of r.result.players) md.push(`- *${p.name}*`, ...p.insights.map((x) => `  - ${x}`));
  md.push(`- Split: ${r.result.conflict}`, `- Verdict (${r.result.verdict?.kind}): ${r.result.verdict?.line}`, "");
});
writeFileSync(`${out}.md`, md.join("\n"));
const kinds = results.map((r) => r.result?.verdict?.kind ?? (r.noread ? "noread" : "error"));
console.log("\n", Object.fromEntries([...new Set(kinds)].map((k) => [k, kinds.filter((x) => x === k).length])));
process.exit(0);
