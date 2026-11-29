// Room saves against a real Redis: the room key and the players' room
// mappings keep their TTLs, while saves stop re-extending fresh mappings.
// Opt-in, since it needs a Redis it may flush: REDIS_TEST_URL=redis://localhost:6390
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

const url = process.env.REDIS_TEST_URL;
const ROOM_TTL = 10800;

if (!url) {
  test("roomManager saves (skipped: set REDIS_TEST_URL)", { skip: true }, () => {});
} else {
  process.env.REDIS_URL = url;
  const { redis } = await import("../src/utils/redis.js");
  const { RoomManager } = await import("../src/roomManager.js");
  const rm = new RoomManager();
  const realNow = Date.now;

  before(async () => {
    if (redis.status !== "ready") await new Promise((r) => redis.once("ready", r));
  });
  after(async () => {
    Date.now = realNow;
    await redis.quit();
  });

  const ttl = (key: string) => redis.ttl(key);
  const near = (value: number, expected: number) => value <= expected && value >= expected - 5;

  async function roomOfTwo(host: string, guest: string) {
    const room = await rm.createRoom(host, "Host", "boy_avatar_1", "just_friends" as never);
    const joined = await rm.joinRoom(room.roomCode, guest, "Guest", "girl_avatar_2" as never);
    assert.equal(joined.success, true);
    return room.roomCode;
  }

  test("create and join give the room and both mappings the full TTL", async () => {
    const code = await roomOfTwo("sockA1", "sockB1");
    assert.ok(near(await ttl(`room:${code}`), ROOM_TTL));
    assert.equal(await redis.get("playerRoom:sockA1"), code);
    assert.equal(await redis.get("playerRoom:sockB1"), code);
    assert.ok(near(await ttl("playerRoom:sockA1"), ROOM_TTL));
    assert.ok(near(await ttl("playerRoom:sockB1"), ROOM_TTL));
  });

  test("saves write the room every time but skip fresh mappings, then refresh after 30 min", async () => {
    const code = await roomOfTwo("sockA2", "sockB2");
    // Pretend the mappings are about to expire.
    await redis.expire("playerRoom:sockA2", 100);
    await redis.expire("playerRoom:sockB2", 100);
    for (let i = 0; i < 20; i++) {
      const room = (await rm.getRoom(code))!;
      (room as any).currentQuestionIndex = i;
      await redis.expire(`room:${code}`, 50);
      await rm.updateRoom(room);
      assert.ok(near(await ttl(`room:${code}`), ROOM_TTL), "room TTL reset on every save");
    }
    assert.equal(((await rm.getRoom(code)) as any).currentQuestionIndex, 19, "last write wins");
    assert.ok((await ttl("playerRoom:sockA2")) <= 100, "fresh mapping not re-extended");
    assert.ok((await ttl("playerRoom:sockB2")) <= 100);

    Date.now = () => realNow() + 31 * 60 * 1000;
    await rm.updateRoom((await rm.getRoom(code))!);
    Date.now = realNow;
    assert.ok(near(await ttl("playerRoom:sockA2"), ROOM_TTL), "extended after the interval");
    assert.ok(near(await ttl("playerRoom:sockB2"), ROOM_TTL));
  });

  test("after a save fails, the next one extends the mappings again", async () => {
    const code = await roomOfTwo("sockA6", "sockB6");
    await redis.expire("playerRoom:sockA6", 100);
    const realPipeline = redis.pipeline.bind(redis);
    (redis as any).pipeline = () => {
      const p = realPipeline();
      p.exec = () => Promise.reject(new Error("connection lost")) as any;
      return p;
    };
    Date.now = () => realNow() + 31 * 60 * 1000; // due for a refresh
    await assert.rejects(rm.updateRoom((await rm.getRoom(code))!), /connection lost/);
    (redis as any).pipeline = realPipeline;
    assert.ok((await ttl("playerRoom:sockA6")) <= 100, "the failed save extended nothing");
    await rm.updateRoom((await rm.getRoom(code))!);
    Date.now = realNow;
    assert.ok(near(await ttl("playerRoom:sockA6"), ROOM_TTL), "the next save did");
  });

  test("a save doesn't bring back a mapping that was deleted", async () => {
    const code = await roomOfTwo("sockA3", "sockB3");
    await redis.del("playerRoom:sockB3");
    Date.now = () => realNow() + 31 * 60 * 1000;
    await rm.updateRoom((await rm.getRoom(code))!);
    Date.now = realNow;
    assert.equal(await redis.exists("playerRoom:sockB3"), 0);
  });

  test("reclaiming a seat moves the mapping with the full TTL", async () => {
    const code = await roomOfTwo("sockA4", "sockB4");
    await rm.setSeatOwner(code, "user-b4", "sockB4");
    const moved = await rm.reclaimSeat(code, "user-b4", "sockB4", "sockB4new");
    assert.ok(moved);
    assert.equal(await redis.exists("playerRoom:sockB4"), 0);
    assert.equal(await redis.get("playerRoom:sockB4new"), code);
    assert.ok(near(await ttl("playerRoom:sockB4new"), ROOM_TTL));
    assert.ok(moved!.room.players.some((p) => p.id === "sockB4new"));
    assert.equal(await rm.getPlayerRoom("sockB4new"), code);
  });

  test("leaving and deleting still clean up", async () => {
    const code = await roomOfTwo("sockA5", "sockB5");
    assert.equal(await rm.removePlayer("sockB5"), code);
    assert.equal(await redis.exists("playerRoom:sockB5"), 0);
    await rm.deleteRoom(code);
    assert.equal(await redis.exists(`room:${code}`), 0);
    assert.equal(await redis.exists("playerRoom:sockA5"), 0);
  });
}
