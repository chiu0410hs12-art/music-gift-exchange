import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const port = 3456;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "music-gift-"));
const base = `http://127.0.0.1:${port}`;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await wait(100);
  }
  throw new Error("server did not start");
}

async function json(pathname, options) {
  const res = await fetch(`${base}${pathname}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await res.json();
  return { res, data };
}

test("full room flow with derangement, unwrap, reply, and reveal", async (t) => {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.resolve("."),
    env: { ...process.env, DATABASE_URL: "", PORT: String(port), DATA_DIR: dataDir },
    stdio: "pipe",
  });
  t.after(() => {
    child.kill("SIGTERM");
  });

  await waitForHealth();

  const created = await json("/api/rooms", {
    method: "POST",
    body: JSON.stringify({
      name: "下雨天走路聽",
      description: "交換一首散步歌",
      anonymous: true,
    }),
  });
  assert.equal(created.res.status, 200);
  const { code } = created.data.room;
  const hostToken = created.data.hostToken;

  const alice = await json(`/api/rooms/${code}/gift`, {
    method: "POST",
    body: JSON.stringify({
      nickname: "Alice",
      songUrl: "https://www.youtube.com/watch?v=YQHsXMglC9A",
      songTitle: "Hello",
      songArtist: "Adele",
      listenTag: "晚上關燈戴耳機",
      wrapStyle: "midnight",
      note: "關燈聽",
    }),
  });
  const bob = await json(`/api/rooms/${code}/gift`, {
    method: "POST",
    body: JSON.stringify({
      nickname: "Bob",
      songUrl: "https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b",
      songTitle: "Blinding Lights",
      songArtist: "The Weeknd",
      listenTag: "通勤散步",
      wrapStyle: "crimson",
      note: "走路聽",
    }),
  });
  assert.equal(alice.res.status, 200);
  assert.equal(bob.res.status, 200);

  const lobby = await json(`/api/rooms/${code}?host=${hostToken}`);
  assert.equal(lobby.data.room.submittedCount, 2);
  assert.equal(lobby.data.pile[0].song, undefined);
  assert.equal(JSON.stringify(lobby.data).includes("YQHsXMglC9A"), false);

  const matched = await json(`/api/rooms/${code}/match`, {
    method: "POST",
    body: JSON.stringify({ hostToken }),
  });
  assert.equal(matched.data.room.status, "matched");

  const aliceView = await json(
    `/api/rooms/${code}?me=${alice.data.participantToken}`
  );
  const bobView = await json(`/api/rooms/${code}?me=${bob.data.participantToken}`);
  assert.equal(aliceView.data.myGift.unwrapped, false);
  assert.equal(aliceView.data.myGift.song, null);
  assert.equal(aliceView.data.myGift.giverNickname, null);
  assert.notEqual(aliceView.data.myGift.note, "關燈聽");
  assert.notEqual(bobView.data.myGift.note, "走路聽");

  const aliceOpen = await json(`/api/rooms/${code}/unwrap`, {
    method: "POST",
    body: JSON.stringify({ participantToken: alice.data.participantToken }),
  });
  assert.equal(aliceOpen.data.myGift.unwrapped, true);
  assert.ok(aliceOpen.data.myGift.song.embedUrl);
  assert.equal(aliceOpen.data.myGift.song.title, "Blinding Lights");

  const bobOpen = await json(`/api/rooms/${code}/unwrap`, {
    method: "POST",
    body: JSON.stringify({ participantToken: bob.data.participantToken }),
  });
  assert.equal(bobOpen.data.myGift.song.kind, "youtube");

  await json(`/api/rooms/${code}/react`, {
    method: "POST",
    body: JSON.stringify({
      participantToken: alice.data.participantToken,
      reaction: "愛了",
      thankYou: "這首太適合走路了",
    }),
  });

  const bobAfter = await json(`/api/rooms/${code}?me=${bob.data.participantToken}`);
  assert.equal(bobAfter.data.giftReply.reaction, "愛了");

  const revealed = await json(`/api/rooms/${code}/reveal`, {
    method: "POST",
    body: JSON.stringify({ hostToken }),
  });
  assert.equal(revealed.data.room.status, "revealed");
  assert.equal(revealed.data.playlist.length, 2);
  assert.equal(revealed.data.reveal.length, 2);

  const aliceReveal = await json(
    `/api/rooms/${code}?me=${alice.data.participantToken}`
  );
  assert.ok(aliceReveal.data.myGift.giverNickname);
});
