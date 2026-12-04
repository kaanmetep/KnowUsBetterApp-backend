import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { parseWaitlistRequest, WaitlistValidationError } from "../src/services/androidWaitlist.js";
import { createWaitlistRouter } from "../src/routes/waitlist.js";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof WaitlistValidationError) return error.code;
    throw error;
  }
  return null;
};

test("email must look like one and is lower-cased", () => {
  assert.equal(parseWaitlistRequest({ email: "  Ayse@Mail.COM " }).email, "ayse@mail.com");
  for (const email of ["", "nope", "a@b", "a@b.c", "a b@c.com", 42, "x".repeat(250) + "@a.com"]) {
    assert.equal(code(() => parseWaitlistRequest({ email })), "INVALID_EMAIL", String(email));
  }
});

test("source is cleaned, unknown languages dropped, honeypot flags bots", () => {
  const input = parseWaitlistRequest({ email: "a@b.co", source: "CiftSorulari<script>", language: "tr" });
  assert.equal(input.source, "ciftsorulariscript");
  assert.equal(input.language, "tr");
  assert.equal(input.isBot, false);
  assert.equal(parseWaitlistRequest({ email: "a@b.co", language: "xx" }).language, null);
  assert.equal(parseWaitlistRequest({ email: "a@b.co", website: "http://spam" }).isBot, true);
});

function fakeSupabase() {
  const rows = new Map<string, Record<string, unknown>>();
  const client = {
    from: () => ({
      upsert: async (row: Record<string, unknown>, opts: { ignoreDuplicates?: boolean }) => {
        if (!(opts.ignoreDuplicates && rows.has(row.email as string))) rows.set(row.email as string, row);
        return { error: null };
      },
    }),
  };
  return { rows, client: client as never };
}

async function withServer(fn: (post: (body: unknown, ip?: string) => Promise<Response>) => Promise<void>) {
  const { rows, client } = fakeSupabase();
  const app = express();
  app.use(express.json());
  app.use("/api/waitlist", createWaitlistRouter(client));
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const post = (body: unknown, ip = "1.1.1.1") =>
    fetch(`http://127.0.0.1:${port}/api/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify(body),
    });
  try {
    await fn(post);
  } finally {
    server.close();
  }
  return rows;
}

test("signup saves once, repeats answer the same, bots are not saved", async () => {
  const rows = await withServer(async (post) => {
    const first = await post({ email: "A@b.co", source: "ciftsorulari", language: "tr" });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true });
    const again = await post({ email: "a@b.co", source: "other" });
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), { ok: true });
    assert.equal((await post({ email: "bot@b.co", website: "x" })).status, 200);
    assert.equal((await post({ email: "bad" })).status, 400);
  });
  assert.deepEqual([...rows.keys()], ["a@b.co"]);
  assert.equal(rows.get("a@b.co")!.source, "ciftsorulari");
});

test("per-IP limit kicks in after 5 tries", async () => {
  await withServer(async (post) => {
    for (let i = 0; i < 5; i++) assert.notEqual((await post({ email: `p${i}@b.co` }, "9.9.9.9")).status, 429);
    assert.equal((await post({ email: "p6@b.co" }, "9.9.9.9")).status, 429);
    assert.equal((await post({ email: "q@b.co" }, "8.8.8.8")).status, 200);
  });
});
