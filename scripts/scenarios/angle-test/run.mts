/**
 * Tries the "Tonight's angle" read hint on hand-written answer sets (none /
 * clear / middle) for prompt tuning. Nothing is stored anywhere.
 *   npx tsx --env-file=.env scripts/scenarios/angle-test/run.mts fixtures.json out/run1 [withHintRuns=2] [baselineRuns=1]
 */
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SYSTEM_PROMPT, buildScenarioUserMessage } from "../../../src/services/scenario.js";

const [input, out, hintRunsArg, baseRunsArg] = process.argv.slice(2);
const hintRuns = Number(hintRunsArg ?? 2);
const baseRuns = Number(baseRunsArg ?? 1);
const fx = JSON.parse(readFileSync(input, "utf8"));
const scen = JSON.parse(readFileSync(new URL(`../${fx.scenario}.json`, import.meta.url), "utf8"))[0];
const model = process.env.SCENARIO_CLAUDE_MODEL || "claude-opus-5-5";
const effort = process.env.SCENARIO_EFFORT || "medium";
const claude = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

type Job = { set: string; hint: boolean; n: number };
const jobs: Job[] = [];
for (const set of fx.sets) {
  for (let n = 1; n <= hintRuns; n++) jobs.push({ set: set.name, hint: true, n });
  for (let n = 1; n <= baseRuns; n++) jobs.push({ set: set.name, hint: false, n });
}
async function run(job: Job) {
  const set = fx.sets.find((s: any) => s.name === job.set);
  const lang = set.language ?? "tr";
  const scenario = {
    title: scen.title[lang],
    situations: scen.situations.map((s: any) => s[lang]),
    readHint: job.hint ? fx.readHint : null,
  };
  for (let attempt = 1; ; attempt++) {
    try {
      const msg = await claude.messages.create({
        model,
        max_tokens: 4000,
        output_config: { effort },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: buildScenarioUserMessage(scenario, set.players, lang) }],
      } as any);
      return msg.content.map((b: any) => (b.type === "text" ? b.text : "")).join("").trim();
    } catch (e) {
      if (attempt >= 3) return `ERROR ${e}`;
      await new Promise((r) => setTimeout(r, 4000 * attempt));
    }
  }
}
const texts = await Promise.all(jobs.map(run));
let md = `# Angle test (${model}, ${effort})\n\nHint: ${fx.readHint}\n`;
for (const set of fx.sets) {
  md += `\n## ${set.name}: ${set.note ?? ""}\n`;
  jobs.forEach((j, i) => {
    if (j.set !== set.name) return;
    md += `\n### ${j.hint ? "WITH hint" : "baseline (no hint)"} #${j.n}\n\n${texts[i]}\n`;
  });
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(`${out}.md`, md);
console.log(md);
process.exit(0);
