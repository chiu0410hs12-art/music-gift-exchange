import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pgSslConfig, toPgPlaceholders, SCHEMA_STATEMENTS, MIGRATION_COLUMNS } from "../lib/db.js";
import { buildPlaylistText, formatTaipeiDate } from "../public/playlist-text.js";

const PG_URL = process.env.TEST_DATABASE_URL || "";

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startServer(t, port, env) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.resolve("."),
    env: { ...process.env, DATABASE_URL: "", PORT: String(port), ...env },
    stdio: "pipe",
  });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d));
  child.stderr.on("data", (d) => (logs += d));
  t.after(() => child.kill("SIGTERM"));
  const base = `http://127.0.0.1:${port}`;
  const ready = (async () => {
    for (let i = 0; i < 60; i += 1) {
      if (child.exitCode !== null) throw new Error("server exited: " + logs);
      try {
        const res = await fetch(`${base}/api/health`);
        if (res.ok) return;
      } catch {
        // retry
      }
      await wait(100);
    }
    throw new Error("server did not start: " + logs);
  })();
  async function json(pathname, options) {
    const res = await fetch(base + pathname, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }
  return { child, base, ready, json, logs: () => logs };
}

async function playToReveal(json, { name, publicArchive }) {
  const body = { name, description: "測試用", anonymous: true };
  if (publicArchive !== undefined) body.publicArchive = publicArchive;
  const created = await json("/api/rooms", { method: "POST", body: JSON.stringify(body) });
  assert.equal(created.res.status, 200);
  const code = created.data.room.code;
  const hostToken = created.data.hostToken;
  const people = [];
  for (const [nickname, title] of [["小安", `${name}-歌A`], ["小柏", `${name}-歌B`]]) {
    const gift = await json(`/api/rooms/${code}/gift`, {
      method: "POST",
      body: JSON.stringify({
        nickname,
        songUrl: "https://www.youtube.com/watch?v=YQHsXMglC9A",
        songTitle: title,
        songArtist: "測試歌手",
        note: `${nickname}的紙條`,
      }),
    });
    assert.equal(gift.res.status, 200);
    people.push(gift.data.participantToken);
  }
  return { code, hostToken, people, room: created.data.room };
}

async function finishReveal(json, room) {
  const matched = await json(`/api/rooms/${room.code}/match`, {
    method: "POST",
    body: JSON.stringify({ hostToken: room.hostToken }),
  });
  assert.equal(matched.data.room.status, "matched");
  for (const token of room.people) {
    await json(`/api/rooms/${room.code}/unwrap`, {
      method: "POST",
      body: JSON.stringify({ participantToken: token }),
    });
  }
  await json(`/api/rooms/${room.code}/react`, {
    method: "POST",
    body: JSON.stringify({ participantToken: room.people[0], reaction: "愛了", thankYou: "謝謝你" }),
  });
  const revealed = await json(`/api/rooms/${room.code}/reveal`, {
    method: "POST",
    body: JSON.stringify({ hostToken: room.hostToken }),
  });
  assert.equal(revealed.data.room.status, "revealed");
  return revealed.data;
}

// ---------- 單元／合約測試 ----------

test("toPgPlaceholders converts ? to $1..$n and skips quoted question marks", () => {
  assert.equal(toPgPlaceholders("SELECT * FROM rooms WHERE code = ? AND id <> ?"), "SELECT * FROM rooms WHERE code = $1 AND id <> $2");
  assert.equal(toPgPlaceholders("SELECT '?' , ?"), "SELECT '?' , $1");
  assert.equal(toPgPlaceholders("UPDATE rooms SET status = 'revealed'"), "UPDATE rooms SET status = 'revealed'");
});

test("pg schema uses portable types and idempotent DDL", () => {
  const ddl = SCHEMA_STATEMENTS.join("\n");
  assert.match(ddl, /CREATE TABLE IF NOT EXISTS rooms/);
  assert.match(ddl, /CREATE TABLE IF NOT EXISTS participants/);
  assert.match(ddl, /is_public_archive INTEGER NOT NULL DEFAULT 1/);
  assert.doesNotMatch(ddl, /AUTOINCREMENT|BOOLEAN|SERIAL/i);
  assert.ok(MIGRATION_COLUMNS.some((m) => m.column === "is_public_archive"));
  assert.ok(MIGRATION_COLUMNS.some((m) => m.column === "revealed_at"));
});

test("pgSslConfig handles local, disabled, and managed connection strings", () => {
  assert.equal(pgSslConfig("postgres://u:p@localhost:5432/db", {}), false);
  assert.equal(pgSslConfig("postgres://u:p@127.0.0.1:5432/db", {}), false);
  assert.equal(pgSslConfig("postgres://u:p@db.example.com:5432/db?sslmode=disable", {}), false);
  assert.equal(pgSslConfig("postgres://u:p@db.example.com:5432/db", { PGSSLMODE: "disable" }), false);
  assert.deepEqual(pgSslConfig("postgres://u:p@db.example.com:5432/db", {}), { rejectUnauthorized: false });
  assert.deepEqual(pgSslConfig("postgresql://u:p@host.eu.example.com/db?sslmode=require", {}), {
    rejectUnauthorized: false,
  });
  assert.deepEqual(pgSslConfig("postgres://u:p@host.example.com/db?sslmode=verify-full", {}), {
    rejectUnauthorized: true,
  });
  assert.equal(pgSslConfig("not a url", {}), false);
});

test("buildPlaylistText makes a clean Traditional Chinese summary without tokens", () => {
  const text = buildPlaylistText(
    {
      room: { name: "下雨天走路聽", code: "ABC234", revealedAt: "2026-12-25T18:30:00.000Z" },
      reveal: [
        {
          giver: "Alice",
          receiver: "Bob",
          song: { title: "Blinding Lights", artist: "The Weeknd", url: "https://open.spotify.com/track/x", note: "走路聽" },
          reaction: "愛了",
          thankYou: "這首太適合走路了",
        },
        { giver: "Bob", receiver: "Alice", song: { title: "Hello", artist: "Adele", url: "https://youtu.be/y", note: "" } },
      ],
    },
    "https://example.test/r/ABC234"
  );
  assert.match(text, /音樂交換禮物｜下雨天走路聽/);
  assert.match(text, /揭曉日期：2026\/12\/26/); // 台灣時間已跨日
  assert.match(text, /房間連結：https:\/\/example\.test\/r\/ABC234/);
  assert.match(text, /1\. Alice → Bob/);
  assert.match(text, /Blinding Lights － The Weeknd/);
  assert.match(text, /小紙條：走路聽/);
  assert.match(text, /回信：愛了｜這首太適合走路了/);
  assert.match(text, /2\. Bob → Alice/);
  assert.match(text, /共 2 首歌/);
  assert.doesNotMatch(text, /host=|\?me=/);
  assert.equal(formatTaipeiDate(""), "");
  assert.equal(formatTaipeiDate("not a date"), "");
});

// ---------- SQLite 端對端 ----------

test("sqlite: health, archive privacy, opt-out, SPA fallback", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "music-gift-archive-"));
  const srv = startServer(t, 3461, { DATA_DIR: dataDir });
  await srv.ready;
  const { json, base } = srv;

  const health = await json("/api/health");
  assert.deepEqual(health.data, { ok: true, storage: "sqlite" });

  const empty = await json("/api/archive");
  assert.deepEqual(empty.data, { items: [] });

  for (const p of ["/archive", "/new"]) {
    const res = await fetch(base + p);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<div id="app"/);
  }

  const pub = await playToReveal(json, { name: "公開場" });
  assert.equal(pub.room.isPublicArchive, true);
  const priv = await playToReveal(json, { name: "私人場", publicArchive: false });
  assert.equal(priv.room.isPublicArchive, false);
  const pending = await playToReveal(json, { name: "還沒揭曉" });

  // 還沒揭曉的不會出現
  let archive = await json("/api/archive");
  assert.equal(archive.data.items.length, 0);

  await finishReveal(json, pub);
  await finishReveal(json, priv);
  await json(`/api/rooms/${pending.code}/match`, {
    method: "POST",
    body: JSON.stringify({ hostToken: pending.hostToken }),
  });

  archive = await json("/api/archive");
  assert.equal(archive.data.items.length, 1);
  const item = archive.data.items[0];
  assert.equal(item.code, pub.code);
  assert.equal(item.title, "公開場");
  assert.equal(item.giftCount, 2);
  assert.equal(item.url, `/r/${pub.code}`);
  assert.ok(item.revealedAt);
  assert.equal(item.preview.length, 2);

  const raw = JSON.stringify(archive.data);
  for (const secret of [pub.hostToken, priv.hostToken, pending.hostToken, ...pub.people, ...priv.people, priv.code, pending.code]) {
    assert.equal(raw.includes(secret), false, "archive leaked " + secret);
  }
  assert.doesNotMatch(raw, /token|host/i);

  // 重啟後資料仍在（SQLite 檔案）
  srv.child.kill("SIGTERM");
  await wait(300);
  const again = startServer(t, 3462, { DATA_DIR: dataDir });
  await again.ready;
  const persisted = await again.json(`/api/rooms/${pub.code}`);
  assert.equal(persisted.data.room.status, "revealed");
  assert.equal(persisted.data.playlist.length, 2);
});

test("sqlite: migrates an old database without is_public_archive / revealed_at", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "music-gift-old-"));
  const old = new DatabaseSync(path.join(dataDir, "gifts.db"));
  old.exec(`
    CREATE TABLE rooms (
      id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', anonymous INTEGER NOT NULL DEFAULT 1,
      host_token TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'lobby',
      is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE TABLE participants (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL, nickname TEXT NOT NULL, token TEXT UNIQUE NOT NULL,
      song_url TEXT, song_title TEXT, song_artist TEXT, listen_tag TEXT, wrap_style TEXT, note TEXT,
      media_kind TEXT, embed_url TEXT, watch_url TEXT, thumb_url TEXT,
      submitted INTEGER NOT NULL DEFAULT 0, assigned_from_id TEXT, unwrapped INTEGER NOT NULL DEFAULT 0,
      reaction TEXT, thank_you TEXT, is_demo_bot INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    INSERT INTO rooms (id, code, name, host_token, status, created_at)
      VALUES ('r1', 'OLD234', '舊的揭曉場', 'host-secret', 'revealed', '2026-12-20T00:00:00.000Z');
    INSERT INTO rooms (id, code, name, host_token, status, created_at)
      VALUES ('r2', 'OLDLOB', '舊的大廳', 'host-secret2', 'lobby', '2026-12-21T00:00:00.000Z');
  `);
  old.close();

  const srv = startServer(t, 3463, { DATA_DIR: dataDir });
  await srv.ready;
  const archive = await srv.json("/api/archive");
  assert.equal(archive.data.items.length, 1);
  assert.equal(archive.data.items[0].code, "OLD234");
  assert.equal(archive.data.items[0].revealedAt, "2026-12-20T00:00:00.000Z");
  assert.equal(JSON.stringify(archive.data).includes("host-secret"), false);
});

// ---------- Postgres 端對端（有 TEST_DATABASE_URL 才跑） ----------

test("postgres: full flow, archive, persistence across restart", { skip: !PG_URL }, async (t) => {
  const pg = (await import("pg")).default;
  const admin = new pg.Client({ connectionString: PG_URL, ssl: pgSslConfig(PG_URL) });
  await admin.connect();
  await admin.query("DROP TABLE IF EXISTS participants");
  await admin.query("DROP TABLE IF EXISTS rooms");
  // 模擬舊版 Postgres schema，確認啟動時會自動補欄位
  await admin.query(`CREATE TABLE rooms (
    id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', anonymous INTEGER NOT NULL DEFAULT 1,
    host_token TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'lobby',
    is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`);
  await admin.end();

  let srv = startServer(t, 3464, { DATABASE_URL: PG_URL });
  await srv.ready;
  const health = await srv.json("/api/health");
  assert.deepEqual(health.data, { ok: true, storage: "postgres" });

  const room = await playToReveal(srv.json, { name: "PG 公開場" });
  const hidden = await playToReveal(srv.json, { name: "PG 私人場", publicArchive: false });
  const lobby = await srv.json(`/api/rooms/${room.code}?host=${room.hostToken}`);
  assert.equal(lobby.data.room.submittedCount, 2);
  assert.equal(lobby.data.pile[0].song, undefined);

  // 同時按兩次抽籤，只能成功一次
  const [m1, m2] = await Promise.all([
    srv.json(`/api/rooms/${room.code}/match`, { method: "POST", body: JSON.stringify({ hostToken: room.hostToken }) }),
    srv.json(`/api/rooms/${room.code}/match`, { method: "POST", body: JSON.stringify({ hostToken: room.hostToken }) }),
  ]);
  assert.deepEqual([m1.res.status, m2.res.status].sort(), [200, 409]);
  for (const token of room.people) {
    await srv.json(`/api/rooms/${room.code}/unwrap`, { method: "POST", body: JSON.stringify({ participantToken: token }) });
  }
  const revealed = await srv.json(`/api/rooms/${room.code}/reveal`, {
    method: "POST",
    body: JSON.stringify({ hostToken: room.hostToken }),
  });
  assert.equal(revealed.data.room.status, "revealed");
  assert.ok(revealed.data.room.revealedAt);
  assert.equal(revealed.data.reveal.length, 2);
  assert.notEqual(revealed.data.reveal[0].giver, revealed.data.reveal[0].receiver);
  await finishReveal(srv.json, hidden);

  const archive = await srv.json("/api/archive");
  assert.equal(archive.data.items.length, 1);
  assert.equal(archive.data.items[0].code, room.code);
  assert.equal(archive.data.items[0].giftCount, 2);
  assert.equal(typeof archive.data.items[0].giftCount, "number");
  const raw = JSON.stringify(archive.data);
  assert.equal(raw.includes(room.hostToken), false);
  assert.equal(raw.includes(hidden.code), false);

  // 重新啟動伺服器，資料仍在
  srv.child.kill("SIGTERM");
  await wait(400);
  srv = startServer(t, 3465, { DATABASE_URL: PG_URL });
  await srv.ready;
  const after = await srv.json(`/api/rooms/${room.code}`);
  assert.equal(after.data.room.status, "revealed");
  assert.equal(after.data.playlist.length, 2);
});

test("postgres: unreachable database exits with a clear error", { skip: !PG_URL }, async () => {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.resolve("."),
    env: { ...process.env, PORT: "3466", DATABASE_URL: "postgres://nobody:wrong@127.0.0.1:1/none" },
    stdio: "pipe",
  });
  let logs = "";
  child.stderr.on("data", (d) => (logs += d));
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 1);
  assert.match(logs, /資料庫初始化失敗/);
});
