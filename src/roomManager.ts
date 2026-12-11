import { Room, Player, JoinRoomResult, Category, GameMode } from "./types.js";
import { redis, withLock } from "./utils/redis.js";
import { generateRoomCode, moveSeat } from "./roomCodes.js";
import { uniquePlayerName } from "./utils/helpers.js";
import { applyPlayerFeatures, PlayerFeatures } from "./localPlay.js";

// Redis key patterns
const ROOM_KEY_PREFIX = "room:";
const PLAYER_ROOM_KEY_PREFIX = "playerRoom:";
// Socket ids and appUserIds the host removed; kept apart from the room, which
// is sent to clients.
const ROOM_BLOCKED_KEY_PREFIX = "roomBlocked:";
// appUserId -> socket id of each seat, so a player who comes back on a new
// socket can take their seat again. Not under "room:", which getAllRooms scans.
const ROOM_SEATS_KEY_PREFIX = "roomSeats:";
// Set when a room is deleted, so a failed join can tell a closed room from a
// mistyped code.
const ROOM_CLOSED_KEY_PREFIX = "roomClosed:";
const ROOM_CLOSED_TTL = 6 * 3600;

// Room TTL (Time To Live) - 3 hours (10800 seconds)
const ROOM_TTL = 10800;
// A room mapping is extended at most this often, see saveRoom. It lives that
// much longer than its room, so a mapping last extended up to MAPPING_REFRESH_MS
// before the room's latest save still outlives the room.
const MAPPING_REFRESH_MS = 30 * 60 * 1000;
const MAPPING_TTL = ROOM_TTL + MAPPING_REFRESH_MS / 1000;
const MAPPING_PRUNE_AT = 20_000;

export class RoomManager {
  constructor() {
    // Redis client is already initialized in utils/redis.ts
  }

  private getRoomKey(roomCode: string): string {
    return `${ROOM_KEY_PREFIX}${roomCode}`;
  }

  /**
   * Every read-modify-write of a room runs inside this, so concurrent events
   * (join, leave, answers, timers) can't overwrite each other's changes.
   * Not reentrant: don't call it again from inside `fn`.
   */
  withRoomLock<T>(roomCode: string, fn: () => Promise<T>): Promise<T> {
    return withLock(`lock:room:${roomCode}`, fn);
  }

  private getPlayerRoomKey(socketId: string): string {
    return `${PLAYER_ROOM_KEY_PREFIX}${socketId}`;
  }

  /**
   * Safely parse room data from Redis with validation
   * Returns null if parsing fails or data is invalid
   */
  private parseRoom(roomData: string): Room | null {
    try {
      const parsed = JSON.parse(roomData);

      // Validate required fields
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.roomCode !== "string" ||
        !Array.isArray(parsed.players) ||
        !parsed.settings ||
        typeof parsed.settings !== "object" ||
        typeof parsed.status !== "string" ||
        typeof parsed.createdAt !== "number"
      ) {
        console.error("❌ Invalid room structure:", {
          hasRoomCode: typeof parsed?.roomCode === "string",
          hasPlayers: Array.isArray(parsed?.players),
          hasSettings: typeof parsed?.settings === "object",
          hasStatus: typeof parsed?.status === "string",
          hasCreatedAt: typeof parsed?.createdAt === "number",
        });
        return null;
      }

      return parsed as Room;
    } catch (error) {
      console.error("❌ Failed to parse room data:", error);
      if (error instanceof SyntaxError) {
        console.error("   Invalid JSON format in Redis");
      }
      return null;
    }
  }

  generateRoomCode(): string {
    return generateRoomCode();
  }

  /**
   * Writes the room and keeps its players' room mappings from expiring before
   * it. A plain pipeline, not MULTI: the room and the mappings are separate
   * keys and nothing needs them written in one step, and MULTI/EXEC are two
   * more commands on every save, which Redis Cloud counts against the plan.
   *
   * The mappings get MAPPING_TTL (the room's TTL plus the refresh interval)
   * when they're created (create, join, reclaim), so they only need extending
   * once in a while, not on each of the many saves of a game: at most every
   * MAPPING_REFRESH_MS per mapping, from this process's memory. The extra TTL
   * keeps a mapping alive at least as long as its room. Another process or a
   * restart just refreshes again.
   */
  private async saveRoom(room: Room): Promise<void> {
    const now = Date.now();
    const pipeline = redis
      .pipeline()
      .setex(this.getRoomKey(room.roomCode), ROOM_TTL, JSON.stringify(room));
    for (const player of room.players) {
      const last = this.mappingRefreshedAt.get(player.id);
      if (last !== undefined && now - last < MAPPING_REFRESH_MS) continue;
      pipeline.expire(this.getPlayerRoomKey(player.id), MAPPING_TTL);
      this.markMappingFresh(player.id, now);
    }
    // A failed or interrupted save may not have extended them: forget the
    // marks so the next save tries again.
    const forget = () => {
      for (const player of room.players) this.mappingRefreshedAt.delete(player.id);
    };
    let results;
    try {
      results = await pipeline.exec();
    } catch (error) {
      forget();
      throw error;
    }
    const failed = results?.find(([error]) => error)?.[0];
    if (failed) {
      forget();
      throw failed;
    }
  }

  /** When this process last gave a socket's room mapping the full TTL. */
  private readonly mappingRefreshedAt = new Map<string, number>();
  private lastMappingPrune = 0;

  private markMappingFresh(socketId: string, now = Date.now()): void {
    this.mappingRefreshedAt.set(socketId, now);
    // Entries older than the refresh interval are useless; drop them now and
    // then (at most once a minute) so the map stays the size of the active players.
    if (this.mappingRefreshedAt.size > MAPPING_PRUNE_AT && now - this.lastMappingPrune > 60_000) {
      this.lastMappingPrune = now;
      for (const [id, at] of this.mappingRefreshedAt) {
        if (now - at >= MAPPING_REFRESH_MS) this.mappingRefreshedAt.delete(id);
      }
    }
  }

  // Create a new room
  async createRoom(
    socketId: string,
    playerName: string,
    avatar: string,
    category: Category,
    supportsTextQuestions = false,
    supportsServerCoins = false,
    supportsWhoIsMoreLikely = false,
    mode: GameMode = "see_your_match",
    supportsReactions = false,
    supportsRankIt = false,
    supportsDailyAnalysis = false,
    supportsTwoTruths = false,
    supportsScale = false,
    supportsDraw = false,
    supportsScenario = false,
    supportsOkNok = false
  ): Promise<Room> {
    const player: Player = {
      id: socketId,
      name: playerName,
      avatar: avatar,
      isHost: true,
      hasAnswered: false,
      supportsTextQuestions,
      supportsServerCoins,
      supportsWhoIsMoreLikely,
      supportsReactions,
      supportsRankIt,
      supportsDailyAnalysis,
      supportsTwoTruths,
      supportsScale,
      supportsDraw,
      supportsScenario,
      supportsOkNok,
    };

    const room: Room = {
      roomCode: "",
      createdAt: Date.now(),
      status: "waiting",
      players: [player],
      questions: [], // Will be populated when game starts
      currentQuestionIndex: 0,
      currentRound: null,
      completedRounds: [],
      matchScore: 0,
      totalQuestionsAnswered: 0,
      settings: {
        maxPlayers: 2,
        totalQuestions: 10,
        category: category,
        questionDuration: 15, // 15 seconds to answer
        resultDisplayDuration: 4, // 4 seconds to show results
        textQuestionDuration: 30, // typing takes longer than tapping
        textResultDisplayDuration: 6, // time to read two typed answers
        mode,
      },
    };

    // NX claims the code in the same step as the existence check, so two
    // rooms created at the same moment can't end up with the same code.
    const maxAttempts = 100;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      room.roomCode = this.generateRoomCode();
      const created = await redis.set(
        this.getRoomKey(room.roomCode),
        JSON.stringify(room),
        "EX",
        ROOM_TTL,
        "NX"
      );
      if (created === "OK") {
        await redis.setex(this.getPlayerRoomKey(socketId), MAPPING_TTL, room.roomCode);
        this.markMappingFresh(socketId);
        return room;
      }
    }
    throw new Error("Failed to generate unique room code after multiple attempts");
  }

  // Join room
  async joinRoom(
    roomCode: string,
    socketId: string,
    playerName: string,
    avatar: string,
    supportsTextQuestions = false,
    supportsServerCoins = false,
    supportsWhoIsMoreLikely = false,
    supportsReactions = false,
    supportsRankIt = false,
    supportsDailyAnalysis = false,
    supportsTwoTruths = false,
    supportsScale = false,
    supportsDraw = false,
    supportsScenario = false,
    supportsOkNok = false
  ): Promise<JoinRoomResult> {
    const roomKey = this.getRoomKey(roomCode);
    const roomData = await redis.get(roomKey);

    if (!roomData) {
      return { success: false, error: "Room not found", code: "ROOM_NOT_FOUND" };
    }

    const room = this.parseRoom(roomData);
    if (!room) {
      console.error(`❌ Corrupted room data for room: ${roomCode}`);
      return { success: false, error: "Room data is corrupted", code: "REQUEST_FAILED" };
    }

    const existing = room.players.find((p) => p.id === socketId);
    if (existing) {
      return { success: true, player: existing, room };
    }

    if (room.status !== "waiting") {
      return { success: false, error: "Game already started", code: "GAME_IN_PROGRESS" };
    }

    if (room.players.length >= room.settings.maxPlayers) {
      return { success: false, error: "Room is full", code: "ROOM_FULL" };
    }

    const player: Player = {
      id: socketId,
      name: uniquePlayerName(
        playerName,
        room.players.map((p) => p.name),
      ),
      avatar: avatar,
      isHost: false,
      hasAnswered: false,
      supportsTextQuestions,
      supportsServerCoins,
      supportsWhoIsMoreLikely,
      supportsReactions,
      supportsRankIt,
      supportsDailyAnalysis,
      supportsTwoTruths,
      supportsScale,
      supportsDraw,
      supportsScenario,
      supportsOkNok,
    };

    room.players.push(player);

    await redis.setex(this.getPlayerRoomKey(socketId), MAPPING_TTL, roomCode);
    this.markMappingFresh(socketId);
    await this.saveRoom(room);

    return { success: true, player, room };
  }

  // Get room info
  async getRoom(roomCode: string): Promise<Room | undefined> {
    const roomKey = this.getRoomKey(roomCode);
    const roomData = await redis.get(roomKey);

    if (!roomData) {
      return undefined;
    }

    const room = this.parseRoom(roomData);
    if (!room) {
      console.error(`❌ Corrupted room data for room: ${roomCode}`);
      return undefined;
    }

    return room;
  }

  // Get room code for a player (public method for accessing playerRooms)
  async getPlayerRoom(socketId: string): Promise<string | null> {
    const playerRoomKey = this.getPlayerRoomKey(socketId);
    const roomCode = await redis.get(playerRoomKey);
    return roomCode;
  }

  // Remove player
  async removePlayer(socketId: string): Promise<string | null> {
    const playerRoomKey = this.getPlayerRoomKey(socketId);
    const roomCode = await redis.get(playerRoomKey);

    if (!roomCode) return null;

    const roomKey = this.getRoomKey(roomCode);
    const roomData = await redis.get(roomKey);

    if (roomData) {
      const room = this.parseRoom(roomData);
      if (!room) {
        console.error(
          `❌ Corrupted room data when removing player: ${socketId}`
        );
        // Continue with cleanup even if room data is corrupted
      } else {
        // A partner on this player's phone leaves with them.
        room.players = room.players.filter(
          (p) => p.id !== socketId && p.localOf !== socketId,
        );

        // If host left, assign new host
        if (room.players.length > 0 && !room.players.some((p) => p.isHost)) {
          room.players[0].isHost = true;
        }

        await this.saveRoom(room);
      }
    }

    // Player mapping'ini sil
    await redis.del(playerRoomKey);

    return roomCode;
  }

  // Delete room
  async deleteRoom(roomCode: string): Promise<void> {
    const roomKey = this.getRoomKey(roomCode);
    const roomData = await redis.get(roomKey);

    if (roomData) {
      const room = this.parseRoom(roomData);
      if (!room) {
        console.error(`❌ Corrupted room data when deleting room: ${roomCode}`);
        // Delete the corrupted room key anyway
        await redis.del(roomKey);
        return;
      }

      // Tüm player mapping'lerini sil
      const deletePromises = room.players.map((player) => {
        const playerRoomKey = this.getPlayerRoomKey(player.id);
        return redis.del(playerRoomKey);
      });

      await Promise.all(deletePromises);

      // Room'u sil
      await redis
        .multi()
        .del(
          roomKey,
          `${ROOM_BLOCKED_KEY_PREFIX}${roomCode}`,
          `${ROOM_SEATS_KEY_PREFIX}${roomCode}`,
        )
        .setex(`${ROOM_CLOSED_KEY_PREFIX}${roomCode}`, ROOM_CLOSED_TTL, String(Date.now()))
        .exec();
    }
  }

  /** When the room with this code was deleted, if it was in the last few hours. */
  async getRoomClosedAt(roomCode: string): Promise<number | null> {
    const value = await redis.get(`${ROOM_CLOSED_KEY_PREFIX}${roomCode}`);
    return value ? Number(value) : null;
  }

  /** Remembers which socket holds this user's seat in the room. */
  async setSeatOwner(roomCode: string, appUserId: string, socketId: string): Promise<void> {
    const key = `${ROOM_SEATS_KEY_PREFIX}${roomCode}`;
    await redis.multi().hset(key, appUserId, socketId).expire(key, ROOM_TTL).exec();
  }

  /** The socket id holding this user's seat in the room, if any. */
  async getSeatOwner(roomCode: string, appUserId: string): Promise<string | null> {
    return redis.hget(`${ROOM_SEATS_KEY_PREFIX}${roomCode}`, appUserId);
  }

  /**
   * Moves a seat from a socket that's gone to the same user's new socket, in
   * the waiting room or mid-game. Call inside withRoomLock. Returns the
   * updated room and the player ids that changed, or null when there's no
   * such seat to take. `features` (sent by a join) replaces what the seat's
   * old app could play: the player may have updated the app in between.
   */
  async reclaimSeat(
    roomCode: string,
    appUserId: string,
    oldSocketId: string,
    newSocketId: string,
    features?: PlayerFeatures,
  ): Promise<{ room: Room; renames: Record<string, string> } | null> {
    const room = await this.getRoom(roomCode);
    if (!room) return null;
    const renames = moveSeat(room, oldSocketId, newSocketId);
    if (!renames) return null;
    if (features) applyPlayerFeatures(room, newSocketId, features);
    await redis
      .multi()
      .del(this.getPlayerRoomKey(oldSocketId))
      .setex(this.getPlayerRoomKey(newSocketId), MAPPING_TTL, roomCode)
      .exec();
    this.markMappingFresh(newSocketId);
    await this.saveRoom(room);
    await this.setSeatOwner(roomCode, appUserId, newSocketId);
    return { room, renames };
  }

  async blockFromRoom(roomCode: string, ids: (string | undefined)[]): Promise<void> {
    const members = ids.filter((id): id is string => !!id);
    if (members.length === 0) return;
    const key = `${ROOM_BLOCKED_KEY_PREFIX}${roomCode}`;
    await redis.multi().sadd(key, ...members).expire(key, ROOM_TTL).exec();
  }

  async isBlockedFromRoom(
    roomCode: string,
    ids: (string | undefined)[],
  ): Promise<boolean> {
    const members = ids.filter((id): id is string => !!id);
    if (members.length === 0) return false;
    const key = `${ROOM_BLOCKED_KEY_PREFIX}${roomCode}`;
    const pipeline = redis.pipeline();
    for (const member of members) pipeline.sismember(key, member);
    const results = (await pipeline.exec()) ?? [];
    return results.some(([error, hit]) => !error && hit === 1);
  }

  // Reset room for replay (after game finished)
  async resetRoom(roomCode: string): Promise<Room | null> {
    const roomKey = this.getRoomKey(roomCode);
    const roomData = await redis.get(roomKey);

    if (!roomData) return null;

    const room = this.parseRoom(roomData);
    if (!room) {
      console.error(`❌ Corrupted room data when resetting room: ${roomCode}`);
      return null;
    }

    // Reset game state
    room.status = "waiting";
    room.currentQuestionIndex = 0;
    room.currentRound = null;
    room.completedRounds = [];
    room.matchScore = 0;
    room.totalQuestionsAnswered = 0;
    room.questions = []; // Will be refilled on next game start

    // Reset all players' hasAnswered flag
    room.players.forEach((player) => {
      player.hasAnswered = false;
    });

    await this.saveRoom(room);

    console.log(`🔄 Room ${roomCode} has been reset for replay`);
    return room;
  }

  // Update room in Redis (helper method for index.ts)
  async updateRoom(room: Room): Promise<void> {
    await this.saveRoom(room);
  }

  // For debugging - list all rooms
  async getAllRooms(): Promise<Room[]> {
    // SCAN walks the keyspace in small steps; KEYS would block Redis (and
    // every game) while it lists everything.
    const keys = new Set<string>();
    for await (const batch of redis.scanStream({
      match: `${ROOM_KEY_PREFIX}*`,
      count: 500,
    })) {
      for (const key of batch as string[]) keys.add(key);
    }

    const roomsData: (string | null)[] = [];
    const keyList = [...keys];
    for (let i = 0; i < keyList.length; i += 500) {
      roomsData.push(...(await redis.mget(...keyList.slice(i, i + 500))));
    }

    const rooms: Room[] = [];
    for (const data of roomsData) {
      if (data === null) continue;

      const room = this.parseRoom(data);
      if (room) {
        rooms.push(room);
      } else {
        console.warn("⚠️ Skipping corrupted room data in getAllRooms");
      }
    }

    return rooms;
  }
}
