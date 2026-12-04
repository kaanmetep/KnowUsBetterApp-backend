import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanCampaign,
  clearRankingCache,
  getRanking,
  rankIn,
  rankPlayer,
  RATING_INVITE_TOP,
  type Ranking,
} from "../src/routes/player.js";

test("rankIn: 1 + counts strictly above, ties share a rank", () => {
  const counts = [50, 40, 30, 30, 20];
  assert.equal(rankIn(counts, 60), 1);
  assert.equal(rankIn(counts, 50), 1);
  assert.equal(rankIn(counts, 45), 2);
  assert.equal(rankIn(counts, 30), 3);
  assert.equal(rankIn(counts, 25), 5);
  assert.equal(rankIn(counts, 0), 6);
  assert.equal(rankIn([], 10), 1);
});

test("cleanCampaign keeps version strings only", () => {
  assert.equal(cleanCampaign("1.1.0"), "1.1.0");
  assert.equal(cleanCampaign("1.2"), "1.2");
  assert.equal(cleanCampaign("1.1.0; drop table"), "");
  assert.equal(cleanCampaign(""), "");
  assert.equal(cleanCampaign(undefined), "");
  assert.equal(cleanCampaign(["1.1.0"]), "");
  assert.equal(cleanCampaign("1234.1.0"), "");
});

const desc = (n: number, from = 1000) => Array.from({ length: n }, (_, i) => from - i);

test("rankPlayer invites veterans in the top of the players still to ask", () => {
  const all = desc(600);
  const ranking: Ranking = { all, eligible: all };
  const top = rankPlayer(ranking, 1000, true, false);
  assert.deepEqual(top, { rank: 1, players: 600, invited: true });
  const edge = rankPlayer(ranking, 1000 - (RATING_INVITE_TOP - 1), true, false);
  assert.equal(edge.rank, RATING_INVITE_TOP);
  assert.equal(edge.invited, true);
  const past = rankPlayer(ranking, 1000 - RATING_INVITE_TOP, true, false);
  assert.equal(past.rank, RATING_INVITE_TOP + 1);
  assert.equal(past.invited, false);
});

test("rankPlayer: players who tapped before drop out, so the next ones are invited", () => {
  const all = desc(600);
  // The 300 most active tapped "rate" in an earlier update.
  const ranking: Ranking = { all, eligible: all.slice(300) };
  const next = rankPlayer(ranking, 1000 - 300, true, false);
  // Shown with the true rank among everyone, invited among the rest.
  assert.equal(next.rank, 301);
  assert.equal(next.invited, true);
  const tapper = rankPlayer(ranking, 1000, true, true);
  assert.equal(tapper.rank, 1);
  assert.equal(tapper.invited, false);
});

test("rankPlayer never invites when unsure or not a veteran", () => {
  const ranking: Ranking = { all: [5, 4], eligible: [5, 4] };
  assert.equal(rankPlayer(ranking, 5, false, false).invited, false);
  assert.equal(rankPlayer(ranking, 5, true, null).invited, false);
  assert.equal(rankPlayer(ranking, 0, true, false).invited, false);
  assert.deepEqual(rankPlayer(null, 5, true, false), { rank: null, players: null, invited: false });
  assert.deepEqual(rankPlayer({ all: [], eligible: [] }, 5, true, false), {
    rank: null,
    players: null,
    invited: false,
  });
});

test("rankPlayer: a live count past the cached ranking stays within it", () => {
  const ranking: Ranking = { all: [50, 40], eligible: [50, 40] };
  assert.equal(rankPlayer(ranking, 0, true, false).rank, 2);
  assert.equal(rankPlayer(ranking, 99, true, false).rank, 1);
});

const fakeDb = (results: Array<{ data?: unknown; error?: unknown } | "hang">) => {
  let calls = 0;
  const db = {
    rpc: async () => {
      const next = results[Math.min(calls, results.length - 1)];
      calls += 1;
      if (next === "hang") await new Promise((r) => setTimeout(r, 30));
      return next === "hang" ? { data: [{ all_counts: [3], eligible_counts: [3] }], error: null } : next;
    },
  };
  return { db: db as any, calls: () => calls };
};

test("getRanking caches for an hour and loads once for parallel calls", async () => {
  clearRankingCache();
  const { db, calls } = fakeDb(["hang"]);
  const now = Date.now();
  const [a, b] = await Promise.all([getRanking(db, "1.1.0", now), getRanking(db, "1.1.0", now)]);
  assert.deepEqual(a, { all: [3], eligible: [3] });
  assert.deepEqual(b, a);
  assert.equal(calls(), 1);
  await getRanking(db, "1.1.0", Date.now() + 30 * 60 * 1000);
  assert.equal(calls(), 1);
  await getRanking(db, "1.1.0", Date.now() + 61 * 60 * 1000);
  assert.equal(calls(), 2);
});

test("getRanking: a failure gives null (or the last good one) and retries later", async () => {
  clearRankingCache();
  const { db, calls } = fakeDb([
    { data: null, error: { message: "function player_question_counts does not exist" } },
  ]);
  assert.equal(await getRanking(db, "1.1.0"), null);
  assert.equal(await getRanking(db, "1.1.0"), null);
  assert.equal(calls(), 1);
  await getRanking(db, "1.1.0", Date.now() + 11 * 60 * 1000);
  assert.equal(calls(), 2);

  clearRankingCache();
  const flaky = fakeDb([
    { data: [{ all_counts: [9, 8], eligible_counts: [8] }], error: null },
    { data: null, error: { message: "timeout" } },
  ]);
  const good = await getRanking(flaky.db, "1.2.0");
  const later = await getRanking(flaky.db, "1.2.0", Date.now() + 61 * 60 * 1000);
  assert.deepEqual(later, good);
});

test("getRanking keeps campaigns apart and the cache small", async () => {
  clearRankingCache();
  const { db, calls } = fakeDb([{ data: [{ all_counts: [1], eligible_counts: [1] }], error: null }]);
  for (let i = 0; i < 20; i++) await getRanking(db, `1.${i}.0`);
  assert.equal(calls(), 20);
  await getRanking(db, "1.19.0");
  assert.equal(calls(), 20);
});

/** Just enough of the supabase-js chain for rating_prompts. */
const promptsDb = () => {
  const rows = new Map<string, Record<string, unknown>>();
  const key = (r: any) => `${r.app_user_id}|${r.campaign}`;
  const db = {
    from: () => {
      const filters: Record<string, string> = {};
      const chain: any = {
        select: () => chain,
        eq: (col: string, value: string) => ((filters[col] = value), chain),
        maybeSingle: async () => ({ data: rows.get(`${filters.app_user_id}|${filters.campaign}`) ?? null, error: null }),
        upsert: async (row: any) => (rows.set(key(row), { ...row }), { error: null }),
      };
      return chain;
    },
  };
  return { db: db as any, rows };
};

test("recordRatingPrompt keeps the first shown and tapped times", async () => {
  const { recordRatingPrompt } = await import("../src/routes/player.js");
  const { db, rows } = promptsDb();
  await recordRatingPrompt(db, "anon-1", "1.1.0", "shown", 37);
  const first = { ...rows.get("anon-1|1.1.0") };
  assert.equal(first.rank, 37);
  assert.ok(first.shown_at);
  assert.equal(first.tapped_at, null);
  await new Promise((r) => setTimeout(r, 5));
  await recordRatingPrompt(db, "anon-1", "1.1.0", "shown", 12);
  await recordRatingPrompt(db, "anon-1", "1.1.0", "tapped", null);
  const after = rows.get("anon-1|1.1.0")!;
  assert.equal(after.rank, 37);
  assert.equal(after.shown_at, first.shown_at);
  assert.ok(after.tapped_at);
  const tappedAt = after.tapped_at;
  await new Promise((r) => setTimeout(r, 5));
  await recordRatingPrompt(db, "anon-1", "1.1.0", "tapped", null);
  assert.equal(rows.get("anon-1|1.1.0")!.tapped_at, tappedAt);
  // A tap without the note (not invited) is still kept.
  await recordRatingPrompt(db, "anon-2", "1.1.0", "tapped", null);
  assert.equal(rows.get("anon-2|1.1.0")!.shown_at, null);
  assert.ok(rows.get("anon-2|1.1.0")!.tapped_at);
});
