import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkScenarioAnswer,
  readScenarioMinWords,
  SCENARIO_MIN_WORDS,
  fallbackScenarioDay,
  isCompleteResult,
  isValidScenarioDay,
  nextDay,
  parseScenarioText,
  scenarioIndexForDay,
  pickScenarioForNewDay,
  scenarioForDay,
  getScenarioStatus,
  resetScenarioCacheForTests,
  resetScenarioScheduleForTests,
  type ScenarioRecord,
  type ScheduledDay,
  wordCount,
  buildScenarioUserMessage,
  toScenarioRounds,
  SCENARIO_ROUNDS,
} from "../src/services/scenario.js";
import { isUntimedQuestion, roundSeconds, startPartnerCountdown, SCENARIO_CAP_SECONDS } from "../src/roundTiming.js";
import { getResultDisplayDuration, textAnswerMaxLength } from "../src/utils/helpers.js";

const at = (iso: string) => Date.parse(iso);

test("scenario day keys the app may send", () => {
  const now = at("2026-12-01T12:00:00Z");
  assert.equal(isValidScenarioDay("2026-12-01", now), true);
  assert.equal(isValidScenarioDay("2026-11-30", now), true);
  assert.equal(isValidScenarioDay("2026-11-29", now), true);
  assert.equal(isValidScenarioDay("2026-11-28", now), false);
  assert.equal(isValidScenarioDay("2026-12-02", now), false);
  assert.equal(isValidScenarioDay("garbage", now), false);
  assert.equal(isValidScenarioDay(undefined, now), false);
});

test("fallback day follows 21:00 Turkey time", () => {
  // 20:59 in Istanbul (17:59 UTC): still yesterday's scenario.
  assert.equal(fallbackScenarioDay(at("2026-12-01T17:59:00Z")), "2026-11-30");
  // 21:00 in Istanbul: today's.
  assert.equal(fallbackScenarioDay(at("2026-12-01T18:00:00Z")), "2026-12-01");
  // 02:00 next morning: still the same evening's scenario.
  assert.equal(fallbackScenarioDay(at("2026-12-01T23:00:00Z")), "2026-12-01");
});

test("day → scenario cycles deterministically", () => {
  assert.equal(scenarioIndexForDay("2026-12-01", 5), 0);
  assert.equal(scenarioIndexForDay("2026-12-02", 5), 1);
  assert.equal(scenarioIndexForDay("2026-12-06", 5), 0);
  assert.equal(scenarioIndexForDay("2026-11-30", 5), 4);
  assert.equal(scenarioIndexForDay("2026-12-01", 0), -1);
  assert.equal(nextDay("2026-12-31"), "2027-01-01");
});

const fakeScenario = (id: string, orderIndex: number): ScenarioRecord => ({
  id,
  orderIndex,
  title: { en: id },
  situations: [{ en: "a" }, { en: "b" }, { en: "c" }],
});

/** Pins days one by one from `from`, like the server does as players ask. */
function simulate(list: ScenarioRecord[], schedule: ScheduledDay[], from: string, days: number): string[] {
  const picked: string[] = [];
  let day = from;
  for (let i = 0; i < days; i++) {
    const pinned = schedule.find((r) => r.day === day);
    const id = pinned ? pinned.scenarioId : pickScenarioForNewDay(list, schedule, day)!.id;
    if (!pinned) schedule.push({ day, scenarioId: id });
    picked.push(id);
    day = nextDay(day);
  }
  return picked;
}

const PROD_ORDER = ["overnight_fame", "couples_show", "viral_fight", "own_place", "another_city", "old_friend"];
const PROD_BACKFILL: ScheduledDay[] = [
  { day: "2026-12-04", scenarioId: "own_place" },
  { day: "2026-12-05", scenarioId: "another_city" },
  { day: "2026-12-06", scenarioId: "old_friend" },
  { day: "2026-12-07", scenarioId: "overnight_fame" },
  { day: "2026-12-08", scenarioId: "couples_show" },
  { day: "2026-12-09", scenarioId: "viral_fight" },
];

test("pinned schedule continues the old rotation exactly", () => {
  const list = PROD_ORDER.map((id, i) => fakeScenario(id, i + 1));
  const picked = simulate(list, [...PROD_BACKFILL], "2026-12-04", 40);
  let day = "2026-12-04";
  for (const id of picked) {
    assert.equal(id, list[scenarioIndexForDay(day, list.length)].id, day);
    day = nextDay(day);
  }
});

test("a new scenario takes the next free day and moves nothing pinned", () => {
  const list = PROD_ORDER.map((id, i) => fakeScenario(id, i + 1));
  const schedule = [...PROD_BACKFILL];
  simulate(list, schedule, "2026-12-04", 8); // pinned through 12-11
  const before = schedule.map((r) => ({ ...r }));
  list.push(fakeScenario("brand_new", 7));
  const picked = simulate(list, schedule, "2026-12-04", 15);
  // Every day already pinned keeps its scenario.
  for (const row of before) assert.equal(schedule.find((r) => r.day === row.day)!.scenarioId, row.scenarioId);
  // The new one is the very next free day, then every scenario comes once before any repeats.
  assert.equal(picked[8], "brand_new");
  assert.equal(new Set(picked.slice(8, 15)).size, 7);
});

test("several new scenarios go out in order_index order", () => {
  const list = [fakeScenario("a", 1), fakeScenario("b", 2)];
  const schedule: ScheduledDay[] = [];
  simulate(list, schedule, "2027-01-01", 2);
  list.push(fakeScenario("d", 4), fakeScenario("c", 3));
  list.sort((x, y) => x.orderIndex - y.orderIndex);
  assert.deepEqual(simulate(list, schedule, "2027-01-01", 6), ["a", "b", "c", "d", "a", "b"]);
});

test("a day pinned ahead (tomorrow's teaser) is never picked twice", () => {
  const list = [fakeScenario("a", 1), fakeScenario("b", 2), fakeScenario("c", 3)];
  // Tomorrow was pinned to "a" before today was asked for.
  const schedule: ScheduledDay[] = [{ day: "2027-01-02", scenarioId: "a" }];
  assert.equal(pickScenarioForNewDay(list, schedule, "2027-01-01")!.id, "b");
  assert.equal(pickScenarioForNewDay([], schedule, "2027-01-01"), null);
});

/** Just enough of the Supabase client for scenarios + scenario_schedule (+ an empty scenario_games). */
function fakeSupabase(scenarios: any[], schedule: { day: string; scenario_id: string }[] | null) {
  const calls = { scheduleReads: 0 };
  const from = (table: string) => {
    const q: any = { filters: [] as [string, any][], _order: null, _limit: null };
    const rows = () => {
      if (table === "scenarios") return scenarios.filter((r) => q.filters.every(([k, v]: any) => r[k] === v));
      if (table === "scenario_games") return [];
      if (!schedule) throw { message: 'relation "scenario_schedule" does not exist' };
      calls.scheduleReads++;
      let out = schedule.filter((r) => q.filters.every(([k, v]: any) => (r as any)[k] === v));
      if (q._order) out = [...out].sort((a, b) => (a.day < b.day ? 1 : -1));
      return out;
    };
    const done = (single: boolean) => {
      try {
        const r = rows();
        return Promise.resolve({ data: single ? r[0] ?? null : r, error: null });
      } catch (error) {
        return Promise.resolve({ data: null, error });
      }
    };
    Object.assign(q, {
      select: () => q,
      eq: (k: string, v: any) => (q.filters.push([k, v]), q),
      neq: () => q,
      contains: () => q,
      order: (k: string) => ((q._order = k), q),
      limit: () => done(false),
      maybeSingle: () => done(true),
      then: (res: any, rej: any) => done(false).then(res, rej),
      upsert: (row: any) => {
        if (!schedule!.some((r) => r.day === row.day)) schedule!.push({ ...row });
        return Promise.resolve({ error: null });
      },
      update: (patch: any) => {
        const u: any = { f: [] as [string, any][] };
        u.eq = (k: string, v: any) => {
          u.f.push([k, v]);
          if (u.f.length === 2) {
            for (const r of schedule!) if (u.f.every(([kk, vv]: any) => (r as any)[kk] === vv)) Object.assign(r, patch);
            return Promise.resolve({ error: null });
          }
          return u;
        };
        return u;
      },
    });
    return q;
  };
  return { client: { from } as any, calls };
}

const dbScenario = (id: string, order_index: number, active = true) => ({
  id,
  order_index,
  active,
  title: { en: id, tr: id },
  situations: [{ en: "a" }, { en: "b" }, { en: "c" }],
});

test("scenarioForDay pins days in the table and keeps them", async () => {
  resetScenarioCacheForTests();
  resetScenarioScheduleForTests();
  const scenarios = [dbScenario("a", 1), dbScenario("b", 2), dbScenario("c", 3)];
  const schedule = [{ day: "2027-01-01", scenario_id: "b" }];
  const { client } = fakeSupabase(scenarios, schedule);
  assert.equal((await scenarioForDay(client, "2027-01-01"))!.id, "b"); // already pinned
  const status = await getScenarioStatus(client, "user", "2027-01-02", "en");
  assert.equal(status.today!.id, "a"); // never shown, lowest order_index
  assert.equal(status.tomorrow!.title, "c"); // pinned too, never the same as today
  assert.deepEqual(schedule.map((r) => r.day).sort(), ["2027-01-01", "2027-01-02", "2027-01-03"]);
  // A new scenario later moves nothing already pinned.
  scenarios.push(dbScenario("new", 4));
  resetScenarioCacheForTests();
  resetScenarioScheduleForTests();
  assert.equal((await scenarioForDay(client, "2027-01-02"))!.id, "a");
  assert.equal((await scenarioForDay(client, "2027-01-03"))!.id, "c");
  assert.equal((await scenarioForDay(client, "2027-01-04"))!.id, "new");
});

test("a day pinned to a scenario turned off gets a new one", async () => {
  resetScenarioCacheForTests();
  resetScenarioScheduleForTests();
  const scenarios = [dbScenario("a", 1, false), dbScenario("b", 2), dbScenario("c", 3)];
  const schedule = [
    { day: "2027-01-01", scenario_id: "b" },
    { day: "2027-01-02", scenario_id: "a" },
  ];
  const { client } = fakeSupabase(scenarios, schedule);
  assert.equal((await scenarioForDay(client, "2027-01-02"))!.id, "c");
  assert.equal(schedule[1].scenario_id, "c");
});

test("without the schedule table the old rotation still works", async () => {
  resetScenarioCacheForTests();
  resetScenarioScheduleForTests();
  const scenarios = [dbScenario("a", 1), dbScenario("b", 2)];
  const { client } = fakeSupabase(scenarios, null);
  assert.equal((await scenarioForDay(client, "2026-12-02"))!.id, "b");
});

test("answers must be 10-100 words by default", () => {
  assert.equal(SCENARIO_MIN_WORDS, 10);
  assert.equal(checkScenarioAnswer("çok kısa bir cevap"), "too_short");
  const nine = Array.from({ length: 9 }, (_, i) => `kelime${i}`).join(" ");
  assert.equal(checkScenarioAnswer(nine), "too_short");
  const ten = Array.from({ length: 10 }, (_, i) => `kelime${i}`).join(" ");
  assert.equal(checkScenarioAnswer(ten), "ok");
  const long = Array.from({ length: 140 }, () => "söz").join(" ");
  assert.equal(checkScenarioAnswer(long), "too_long");
  // Punctuation alone isn't a word.
  assert.equal(wordCount("a - - - b ..."), 2);
  // Japanese: ~2.5 characters per word.
  assert.equal(checkScenarioAnswer("落ち着いて話を聞く。"), "too_short");
  assert.ok(wordCount("まず落ち着いて話を聞くと思う。それから二人で決める。") >= 10);
});

test("the minimum is a remote knob with a safe default", () => {
  assert.equal(readScenarioMinWords(undefined), 10);
  assert.equal(readScenarioMinWords(""), 10);
  assert.equal(readScenarioMinWords("8"), 8);
  assert.equal(readScenarioMinWords("0"), 10);
  assert.equal(readScenarioMinWords("abc"), 10);
  assert.equal(readScenarioMinWords("7.5"), 10);
  assert.equal(readScenarioMinWords("500"), 10);
});

const FULL = `[[P1]]
- Plan bozulunca ilk iş sorunu çözmeye koşuyorsun.
- Deniz'in ne hissettiğini sonra soruyorsun.
[[P2]]
- Senin için önce birlikte durup konuşmak geliyor.
[[SPLIT]]
Burada ayrışırsınız: Ali hemen harekete geçiyor, Deniz önce konuşmak istiyor.
[[VERDICT talk]]
Kimin hızına uyacağınızı konuşmanız lazım.`;

test("parses the marker format", () => {
  const r = parseScenarioText(FULL, ["Ali", "Deniz"], "tr");
  assert.equal(r.players[0].name, "Ali");
  assert.equal(r.players[0].insights.length, 2);
  assert.equal(r.players[1].insights.length, 1);
  assert.match(r.conflict, /^Burada ayrışırsınız/);
  assert.deepEqual(r.verdict, { kind: "talk", line: "Kimin hızına uyacağınızı konuşmanız lazım." });
  assert.equal(isCompleteResult(r), true);
});

test("a partial stream hides a marker still arriving", () => {
  const cut = FULL.slice(0, FULL.indexOf("[[SPLIT]]") + 4);
  const r = parseScenarioText(cut, ["Ali", "Deniz"], "tr", { partial: true });
  assert.equal(r.conflict, "");
  assert.equal(r.players[1].insights.length, 1);
  assert.equal(isCompleteResult(r), false);
  const half = parseScenarioText("[[P1]]\n- Plan bozulunca ilk", ["Ali", "Deniz"], "tr", { partial: true });
  assert.deepEqual(half.players[0].insights, ["Plan bozulunca ilk"]);
});

test("scenario rounds have no clock and finish at once", () => {
  const question: any = {
    id: "scenario:2026-12-01:x",
    texts: {},
    questionType: "text",
    scenario: { id: "x", day: "2026-12-01", title: {}, situation: {}, index: 0, total: 2 },
  };
  const room: any = { settings: { mode: "scenario" }, players: [{ id: "a" }, { id: "b" }] };
  assert.equal(isUntimedQuestion(room.settings, question), true);
  assert.equal(roundSeconds(room, question, false), SCENARIO_CAP_SECONDS);
  const round: any = {
    question,
    answers: { a: "yazdım", b: null },
    untimed: true,
    status: "waiting_answers",
    closesAt: Date.now() + 1000 * SCENARIO_CAP_SECONDS,
  };
  assert.equal(startPartnerCountdown(room, round), null);
  assert.equal(getResultDisplayDuration(room.settings, question), 0);
  assert.ok(textAnswerMaxLength("scenario") >= 700);
});

test("a night is three situations, read together", () => {
  const record = {
    id: "t",
    orderIndex: 1,
    title: { en: "Topic" },
    situations: [{ en: "First" }, { en: "Second" }, { en: "Third" }],
  };
  const rounds = toScenarioRounds(record, "2026-12-01");
  assert.equal(SCENARIO_ROUNDS, 3);
  assert.equal(rounds.length, SCENARIO_ROUNDS);
  assert.deepEqual(rounds.map((r) => [r.index, r.total, r.situation.en]), [
    [0, 3, "First"],
    [1, 3, "Second"],
    [2, 3, "Third"],
  ]);
  const msg = buildScenarioUserMessage(
    { title: "Topic", situations: ["First", "Second", "Third"] },
    [{ name: "Ali", answers: ["a1", "a2", "a3"] }, { name: "Deniz", answers: ["d1", "d2", "d3"] }],
    "en",
  );
  assert.match(msg, /Situation 1: First[\s\S]*Ali \(P1\) would: """a1"""[\s\S]*Deniz \(P2\) would: """d1"""/);
  assert.match(msg, /Situation 3: Third[\s\S]*"""a3"""[\s\S]*"""d3"""/);
  assert.match(msg, /Situation 2: Second[\s\S]*"""a2"""[\s\S]*"""d2"""/);
});

test("an unreadable game keeps its answers but gives the day back (memory store)", async () => {
  const prev = process.env.SCENARIO_STORE;
  process.env.SCENARIO_STORE = "memory";
  try {
    const { claimScenarioDay, saveScenarioAnswers, markScenarioUnreadable, gameOnDay, getScenarioGameFor, getScenarioStatus, memoryScenarioGamesForTests } =
      await import("../src/services/scenario.js");
    const db = {} as any;
    const day = "2031-01-01";
    const id = await claimScenarioDay(db, { day, scenarioId: "x", hostAppUserId: "u1", participantIds: ["u1", "u2"], language: "tr" });
    assert.ok(await gameOnDay(db, "u1", day), "playing game holds the day");
    const players = [
      { appUserId: "u1", name: "A", avatar: "a", answers: ["asdf asdf"] },
      { appUserId: "u2", name: "B", avatar: "b", answers: ["qwe qwe"] },
    ] as any;
    await saveScenarioAnswers(db, id, players);
    await markScenarioUnreadable(db, id);
    const row = memoryScenarioGamesForTests().get(id)!;
    assert.equal(row.status, "unreadable");
    assert.deepEqual(row.players[0].answers, ["asdf asdf"], "answers kept");
    assert.equal(await gameOnDay(db, "u1", day), null, "day given back");
    assert.equal(await gameOnDay(db, "u2", day), null);
    assert.equal(await getScenarioGameFor(db, "u1", id, "tr"), null, "never shown as a result");
    assert.equal((await getScenarioStatus(db, "u1", day, "tr")).played, false);
    // They can play again the same day, and that game holds the day.
    const id2 = await claimScenarioDay(db, { day, scenarioId: "x", hostAppUserId: "u1", participantIds: ["u1", "u2"], language: "tr" });
    assert.equal((await gameOnDay(db, "u2", day))?.id, id2);
    // A ready game is never downgraded.
    await saveScenarioAnswers(db, id2, players);
    memoryScenarioGamesForTests().get(id2)!.status = "ready";
    await markScenarioUnreadable(db, id2);
    assert.equal(memoryScenarioGamesForTests().get(id2)!.status, "ready");
  } finally {
    if (prev === undefined) delete process.env.SCENARIO_STORE;
    else process.env.SCENARIO_STORE = prev;
  }
});

test("unreadable in the database: status update, or delete if the migration is missing", async () => {
  const { markScenarioUnreadable } = await import("../src/services/scenario.js");
  const make = (updateError: any) => {
    const log: string[] = [];
    const chain = (op: string, result: any) => {
      const c: any = { eq: () => c, in: (_k: string, v: string[]) => (log.push(`${op} in ${v.join(",")}`), Promise.resolve(result)) };
      return c;
    };
    const client: any = {
      from: (t: string) => ({
        update: (patch: any) => (log.push(`update ${t} ${patch.status}`), chain("update", { error: updateError })),
        delete: () => (log.push(`delete ${t}`), chain("delete", { error: null })),
      }),
    };
    return { client, log };
  };
  const ok = make(null);
  await markScenarioUnreadable(ok.client, "g1");
  assert.deepEqual(ok.log, ["update scenario_games unreadable", "update in playing,analyzing"]);

  const missing = make({ code: "23514", message: "violates check constraint" });
  const origError = console.error;
  console.error = () => {};
  try {
    await markScenarioUnreadable(missing.client, "g1");
  } finally {
    console.error = origError;
  }
  assert.deepEqual(missing.log, [
    "update scenario_games unreadable",
    "update in playing,analyzing",
    "delete scenario_games",
    "delete in playing,analyzing",
  ]);
});

test("the hidden read angle goes to Claude only when the scenario has one", () => {
  const players = [
    { name: "Ada", answers: ["a", "b", "c"] },
    { name: "Bo", answers: ["d", "e", "f"] },
  ];
  const base = { title: "T", situations: ["s1", "s2", "s3"] };
  assert.ok(!buildScenarioUserMessage(base, players, "en").includes("Tonight's angle"));
  assert.ok(!buildScenarioUserMessage({ ...base, readHint: "  " }, players, "en").includes("Tonight's angle"));
  const msg = buildScenarioUserMessage({ ...base, readHint: "How much each trusts the partner." }, players, "en");
  assert.ok(msg.trimEnd().endsWith("Tonight's angle: How much each trusts the partner."));
});
