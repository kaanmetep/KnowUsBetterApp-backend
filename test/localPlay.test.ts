import assert from "node:assert/strict";
import test from "node:test";
import {
  actingPlayerId,
  advancesManually,
  applyPlayerFeatures,
  deviceOf,
  isLocalRoom,
  localPartnerId,
  localRoundSeconds,
  makeLocalPartner,
} from "../src/localPlay.js";
import type { Player } from "../src/types.js";

const host: Player = {
  id: "hostSocket",
  name: "Kaan",
  avatar: "boy-1",
  isHost: true,
  hasAnswered: false,
  supportsTextQuestions: true,
  supportsServerCoins: true,
  supportsWhoIsMoreLikely: true,
  supportsReactions: true,
  supportsRankIt: true,
  supportsDailyAnalysis: true,
  supportsTwoTruths: true,
};

const remote: Player = { ...host, id: "otherSocket", name: "Ece", isHost: false };

test("the local partner plays on the host's socket with the host's features", () => {
  const partner = makeLocalPartner(host, "Ayşe", "girl-2");
  assert.equal(partner.id, localPartnerId(host.id));
  assert.equal(partner.localOf, host.id);
  assert.equal(partner.isHost, false);
  assert.equal(partner.supportsTwoTruths, true);
  assert.equal(partner.supportsDailyAnalysis, true);
  // Reactions go to a partner's own phone; there is none.
  assert.equal(partner.supportsReactions, false);
  assert.equal(deviceOf(partner), host.id);
  assert.equal(deviceOf(host), host.id);
});

test("a room is local only with a partner on the host's phone", () => {
  assert.equal(isLocalRoom({ players: [host] }), false);
  assert.equal(isLocalRoom({ players: [host, remote] }), false);
  assert.equal(isLocalRoom({ players: [host, makeLocalPartner(host, "A", "b")] }), true);
});

test("a socket answers for itself, or for the partner on its phone", () => {
  const partner = makeLocalPartner(host, "Ayşe", "girl-2");
  const local = { players: [host, partner] };
  assert.equal(actingPlayerId(local, host.id, undefined), host.id);
  assert.equal(actingPlayerId(local, host.id, host.id), host.id);
  assert.equal(actingPlayerId(local, host.id, partner.id), partner.id);
  assert.equal(actingPlayerId(local, host.id, "nobody"), null);
  assert.equal(actingPlayerId(local, host.id, 42), null);
});

test("nobody can answer for a player on another phone", () => {
  const online = { players: [host, remote] };
  assert.equal(actingPlayerId(online, host.id, remote.id), null);
  assert.equal(actingPlayerId(online, remote.id, host.id), null);
  assert.equal(actingPlayerId(online, remote.id, undefined), remote.id);
  // A partner on the host's phone isn't the remote player's to answer for.
  const partner = makeLocalPartner(host, "Ayşe", "girl-2");
  assert.equal(actingPlayerId({ players: [host, partner] }, remote.id, partner.id), null);
});

test("a local round leaves time for both turns and the handoff", () => {
  assert.ok(localRoundSeconds(15) >= 30 + 60);
  assert.ok(localRoundSeconds(30) > localRoundSeconds(15));
});

test("only a partner seated by an app with the next button waits for it", () => {
  const withButton = makeLocalPartner(host, "Ece", "girl-1", true);
  const oldApp = makeLocalPartner(host, "Ece", "girl-1");
  assert.equal(withButton.manualAdvance, true);
  assert.equal("manualAdvance" in oldApp, false);
  assert.equal(advancesManually({ players: [host, withButton] }), true);
  assert.equal(advancesManually({ players: [host, oldApp] }), false);
  // Two phones never wait for a button, whatever a player sends.
  assert.equal(
    advancesManually({ players: [host, { ...remote, manualAdvance: true }] }),
    false,
  );
});

const oldApp = {
  supportsTextQuestions: true,
  supportsServerCoins: true,
  supportsWhoIsMoreLikely: true,
  supportsReactions: true,
  supportsRankIt: true,
  supportsDailyAnalysis: true,
  supportsTwoTruths: true,
  supportsScale: true,
  supportsDraw: false,
  supportsScenario: false,
};
const newApp = { ...oldApp, supportsDraw: true, supportsScenario: true };

test("a seat taken back gets the features of the app that's here now", () => {
  const me: Player = { ...host, id: "newSocket", ...oldApp };
  const other: Player = { ...remote, ...oldApp };
  const room = { players: [me, other] };
  applyPlayerFeatures(room, "newSocket", newApp);
  assert.equal(me.supportsScenario, true);
  assert.equal(me.supportsDraw, true);
  assert.equal(me.supportsReactions, true);
  // The other player's app hasn't changed.
  assert.equal(other.supportsScenario, false);
  assert.equal(other.supportsDraw, false);
  // Nothing else on the seat moves.
  assert.equal(me.name, "Kaan");
  assert.equal(me.isHost, true);
});

test("the partner on the same phone follows the phone's new app, without reactions", () => {
  const me: Player = { ...host, id: "newSocket", ...oldApp };
  const partner = makeLocalPartner(me, "Ece", "girl-1", true);
  const room = { players: [me, partner] };
  applyPlayerFeatures(room, "newSocket", newApp);
  assert.equal(partner.supportsScenario, true);
  assert.equal(partner.supportsDraw, true);
  assert.equal(partner.supportsReactions, false);
  assert.equal(partner.localOf, "newSocket");
  assert.equal(partner.manualAdvance, true);
});

test("an older app taking the seat back loses what it can't play", () => {
  const me: Player = { ...host, id: "newSocket", ...newApp };
  const room = { players: [me] };
  applyPlayerFeatures(room, "newSocket", oldApp);
  assert.equal(me.supportsScenario, false);
});
