/**
 * Adds (or updates) "Ne Yapardın?" scenarios in the database DATABASE_URL
 * points at (prod in the backend .env), and shows which evening each one
 * goes live. Safe to rerun: a scenario already there is updated in place.
 *
 *   npx tsx --env-file=.env scripts/scenarios/add.ts new.json            preview only
 *   npx tsx --env-file=.env scripts/scenarios/add.ts new.json --commit   write
 *
 * new.json: [{ "id": "snake_case_id", "title": { tr, en, ... },
 *              "situations": [{ tr, en, ... }, {...}, {...}] }]
 * read_hint is optional (English, internal, never shown): the hidden angle the
 * end-of-game read looks for. Needs migrations/20261207_scenario_read_hint.sql.
 * order_index is optional: new ones get the next free numbers, in file order,
 * and only decide which of several new scenarios goes out first. Days already
 * pinned in scenario_schedule never move; a new scenario takes the next free
 * day (see src/services/scenario.ts).
 */
import { readFileSync } from "node:fs";
import { getAdminPool } from "../../src/utils/adminDb.js";
import { LANGS } from "../../src/languages.js";
import {
  nextDay,
  pickScenarioForNewDay,
  SCENARIO_ROUNDS,
  utcDayKey,
  type ScenarioRecord,
  type ScheduledDay,
} from "../../src/services/scenario.js";

const file = process.argv[2];
const commit = process.argv.includes("--commit");
if (!file) throw new Error("Usage: add.ts <file.json> [--commit]");

const rows = JSON.parse(readFileSync(file, "utf8")) as any[];
const problems: string[] = [];
for (const row of rows) {
  if (!/^[a-z0-9_]+$/.test(row.id ?? "")) problems.push(`bad id: ${row.id}`);
  for (const l of LANGS) if (!row.title?.[l]?.trim()) problems.push(`${row.id}: title missing ${l}`);
  if (!Array.isArray(row.situations) || row.situations.length !== SCENARIO_ROUNDS) {
    problems.push(`${row.id}: needs exactly ${SCENARIO_ROUNDS} situations`);
  } else {
    row.situations.forEach((s: any, i: number) => {
      for (const l of LANGS) if (!s?.[l]?.trim()) problems.push(`${row.id}: situation ${i + 1} missing ${l}`);
    });
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const pool = getAdminPool();
const client = await pool.connect();
try {
  const hasSchedule = (await client.query(`SELECT to_regclass('public.scenario_schedule') AS t`)).rows[0].t;
  if (!hasSchedule) {
    console.error("scenario_schedule table is missing: run migrations/20261206_scenario_schedule.sql first.");
    process.exit(1);
  }
  await client.query("BEGIN");
  const existing = new Map<string, number>(
    (await client.query(`SELECT id, order_index FROM scenarios`)).rows.map((r) => [r.id, r.order_index]),
  );
  let next = Math.max(0, ...existing.values()) + 1;
  for (const row of rows) {
    const orderIndex = existing.get(row.id) ?? row.order_index ?? next++;
    console.log(`${existing.has(row.id) ? "update" : "add   "} ${row.id} (order ${orderIndex}): ${row.title.tr}`);
    await client.query(
      `INSERT INTO scenarios (id, order_index, title, situations, active)
       VALUES ($1, $2, $3, $4, true)
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, situations = EXCLUDED.situations`,
      [row.id, orderIndex, JSON.stringify(row.title), JSON.stringify(row.situations)],
    );
    if (row.read_hint !== undefined) {
      const hasHint = (
        await client.query(
          `SELECT 1 FROM information_schema.columns WHERE table_name = 'scenarios' AND column_name = 'read_hint'`,
        )
      ).rowCount;
      if (!hasHint) throw new Error("read_hint column is missing: run migrations/20261207_scenario_read_hint.sql first.");
      await client.query(`UPDATE scenarios SET read_hint = $2 WHERE id = $1`, [row.id, row.read_hint || null]);
      console.log(`       read_hint: ${row.read_hint || "(none)"}`);
    }
  }

  // Preview the next three weeks with the server's own pick.
  const list: ScenarioRecord[] = (
    await client.query(`SELECT id, order_index, title, situations FROM scenarios WHERE active ORDER BY order_index`)
  ).rows
    .map((r) => ({ id: r.id, orderIndex: r.order_index, title: r.title, situations: r.situations }))
    .filter((s) => s.situations.length >= SCENARIO_ROUNDS);
  const schedule: ScheduledDay[] = (
    await client.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, scenario_id FROM scenario_schedule`)
  ).rows.map((r) => ({ day: r.day, scenarioId: r.scenario_id }));
  const added = new Set(rows.map((r) => r.id));
  let day = utcDayKey(Date.now() - 2 * 24 * 60 * 60 * 1000);
  console.log("\nEvenings (21:00 local):");
  for (let i = 0; i < 21; i++) {
    const pinned = schedule.find((r) => r.day === day && list.some((s) => s.id === r.scenarioId));
    const id = pinned ? pinned.scenarioId : pickScenarioForNewDay(list, schedule, day)?.id;
    if (id && !pinned) schedule.push({ day, scenarioId: id });
    const title = list.find((s) => s.id === id)?.title.tr ?? "-";
    console.log(`  ${day}  ${title}${added.has(id ?? "") ? "   ← new" : ""}${pinned ? "" : "   (not pinned yet)"}`);
    day = nextDay(day);
  }

  if (commit) {
    await client.query("COMMIT");
    console.log(`\nSaved. The server picks it up within 5 minutes.`);
  } else {
    await client.query("ROLLBACK");
    console.log(`\nPreview only, nothing written. Add --commit to save.`);
  }
} catch (err) {
  await client.query("ROLLBACK").catch(() => undefined);
  throw err;
} finally {
  client.release();
  await pool.end();
}
process.exit(0);
