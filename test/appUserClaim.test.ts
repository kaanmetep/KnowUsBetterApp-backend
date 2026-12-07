import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAppUser, claimAppUser } from "../src/services/appUserAuth.js";

/** app_user_credentials as Postgres would enforce it: app_user_id is the primary key. */
function fakeSupabase() {
  const rows: any[] = [];
  const query = () => {
    const filters: Array<(row: any) => boolean> = [];
    let patch: any = null;
    const matching = () => rows.filter((row) => filters.every((f) => f(row)));
    const builder: any = {
      eq: (col: string, value: unknown) => (filters.push((r) => r[col] === value), builder),
      is: (col: string, value: unknown) => (filters.push((r) => (r[col] ?? null) === value), builder),
      maybeSingle: () => Promise.resolve({ data: matching()[0] ?? null, error: null }),
      select: () => {
        if (!patch) return builder;
        const hit = matching();
        hit.forEach((row) => Object.assign(row, patch));
        return Promise.resolve({ data: hit, error: null });
      },
      then: (resolve: any) => {
        if (patch) matching().forEach((row) => Object.assign(row, patch));
        return Promise.resolve({ error: null }).then(resolve);
      },
      setPatch: (value: any) => ((patch = value), builder),
    };
    return builder;
  };
  const client = {
    from: () => ({
      insert: (row: any) => {
        if (rows.some((r) => r.app_user_id === row.app_user_id)) {
          return Promise.resolve({ error: { code: "23505" } });
        }
        rows.push({ confirmed_at: null, created_at: new Date().toISOString(), ...row });
        return Promise.resolve({ error: null });
      },
      select: () => query(),
      update: (patch: any) => query().setPatch(patch),
    }),
  } as any;
  return { client, rows };
}

test("a token whose claim response was lost is issued again, even days later", async () => {
  const { client, rows } = fakeSupabase();
  const id = "anon-lost-response";
  const first = await claimAppUser(client, id);
  assert.equal(first.ok, true);
  // The response never reached the phone, and two days pass.
  rows[0].created_at = new Date(Date.now() - 2 * 24 * 3600_000).toISOString();

  const second = await claimAppUser(client, id);
  assert.equal(second.ok, true);
  assert.ok(second.ok && first.ok && second.token !== first.token);
  assert.equal(await checkAppUser(client, id, second.ok ? second.token : ""), "verified");
  assert.equal(await checkAppUser(client, `${id}-x`, "nope"), "unclaimed");
});

test("a token that has been used is never issued again", async () => {
  const { client } = fakeSupabase();
  const id = "anon-used-token";
  const first = await claimAppUser(client, id);
  assert.ok(first.ok);
  assert.equal(await checkAppUser(client, id, first.token), "verified");

  const second = await claimAppUser(client, id);
  assert.deepEqual(second, { ok: false, reason: "claimed" });
  assert.equal(await checkAppUser(client, id, first.token), "verified");
  assert.equal(await checkAppUser(client, id, "wrong"), "invalid");
});
