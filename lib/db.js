import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * 雙模式儲存層：
 * - 有設定 DATABASE_URL → Postgres（kad.dev 等正式環境，重啟也不會清空）
 * - 沒有設定 → node:sqlite（本機開發與 npm test）
 * 兩邊共用同一套 schema 與查詢（查詢一律用 ? 佔位符，Postgres 會自動轉成 $1、$2…）。
 */

export const storageKind = process.env.DATABASE_URL ? "postgres" : "sqlite";

let sqlite = null;
let pool = null;

export function nowIso() {
  return new Date().toISOString();
}

/** 把 ? 佔位符轉成 Postgres 的 $1、$2…（單引號字串內的 ? 不轉換）。 */
export function toPgPlaceholders(sql) {
  let out = "";
  let index = 0;
  let inString = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      inString = !inString;
      out += ch;
    } else if (ch === "?" && !inString) {
      index += 1;
      out += "$" + index;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * 決定 Postgres 連線的 SSL 設定。
 * - 本機（localhost / 127.0.0.1 / ::1 / Unix socket）或 sslmode=disable → 不用 SSL
 * - sslmode=verify-ca / verify-full → 驗證憑證
 * - 其他情況（託管資料庫常見的 sslmode=require 等）→ 啟用 SSL 但不強制驗證憑證鏈，
 *   避免託管 Postgres 的自簽憑證讓連線失敗。可用 PGSSLMODE 覆寫。
 */
export function pgSslConfig(connectionString, env = process.env) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    url = null;
  }
  const host = (url?.hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  const queryMode = url?.searchParams.get("sslmode") || "";
  const socketHost = url?.searchParams.get("host") || "";
  const mode = (queryMode || env.PGSSLMODE || "").toLowerCase();
  const local =
    !host ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.startsWith("/") ||
    socketHost.startsWith("/");
  if (mode === "disable") return false;
  if (local && !mode) return false;
  if (mode === "verify-ca" || mode === "verify-full") return { rejectUnauthorized: true };
  return { rejectUnauthorized: false };
}

const ROOM_COLUMNS = `
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    anonymous INTEGER NOT NULL DEFAULT 1,
    host_token TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'lobby',
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    is_public_archive INTEGER NOT NULL DEFAULT 1,
    revealed_at TEXT`;

const PARTICIPANT_COLUMNS = `
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    nickname TEXT NOT NULL,
    token TEXT UNIQUE NOT NULL,
    song_url TEXT,
    song_title TEXT,
    song_artist TEXT,
    listen_tag TEXT,
    wrap_style TEXT,
    note TEXT,
    media_kind TEXT,
    embed_url TEXT,
    watch_url TEXT,
    thumb_url TEXT,
    submitted INTEGER NOT NULL DEFAULT 0,
    assigned_from_id TEXT,
    unwrapped INTEGER NOT NULL DEFAULT 0,
    reaction TEXT,
    thank_you TEXT,
    is_demo_bot INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY(room_id) REFERENCES rooms(id)`;

export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS rooms (${ROOM_COLUMNS})`,
  `CREATE TABLE IF NOT EXISTS participants (${PARTICIPANT_COLUMNS})`,
  "CREATE INDEX IF NOT EXISTS idx_participants_room ON participants(room_id)",
  "CREATE INDEX IF NOT EXISTS idx_participants_token ON participants(token)",
  "CREATE INDEX IF NOT EXISTS idx_rooms_status ON rooms(status)",
];

/** 舊資料庫升級時要補上的欄位。 */
export const MIGRATION_COLUMNS = [
  { table: "rooms", column: "is_public_archive", definition: "INTEGER NOT NULL DEFAULT 1" },
  { table: "rooms", column: "revealed_at", definition: "TEXT" },
];

function normalizeRow(row) {
  if (!row) return row;
  // Postgres 的 COUNT(*) 會回傳 bigint 字串，統一轉成數字。
  if (typeof row.gift_count === "string") row.gift_count = Number(row.gift_count);
  return row;
}

// ---------- SQLite ----------

function sqliteAll(sql, params) {
  return sqlite.prepare(sql).all(...params).map(normalizeRow);
}

function sqliteRun(sql, params) {
  const result = sqlite.prepare(sql).run(...params);
  return { changes: Number(result.changes) };
}

function initSqlite() {
  const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
  fs.mkdirSync(dataDir, { recursive: true });
  sqlite = new DatabaseSync(path.join(dataDir, "gifts.db"));
  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 4000;
  `);
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement);
  for (const m of MIGRATION_COLUMNS) {
    const cols = sqlite.prepare(`PRAGMA table_info(${m.table})`).all().map((c) => c.name);
    if (!cols.includes(m.column)) {
      sqlite.exec(`ALTER TABLE ${m.table} ADD COLUMN ${m.column} ${m.definition}`);
    }
  }
  // 舊資料若已揭曉但沒有揭曉時間，用建立時間補上，紀念牆排序才正確。
  sqlite.exec(
    "UPDATE rooms SET revealed_at = created_at WHERE status = 'revealed' AND revealed_at IS NULL"
  );
}

// ---------- Postgres ----------

async function pgAll(sql, params, client = pool) {
  const result = await client.query(toPgPlaceholders(sql), params);
  return result.rows.map(normalizeRow);
}

async function pgRun(sql, params, client = pool) {
  const result = await client.query(toPgPlaceholders(sql), params);
  return { changes: result.rowCount ?? 0 };
}

async function initPostgres() {
  const pg = await import("pg");
  const connectionString = process.env.DATABASE_URL;
  pool = new pg.default.Pool({
    connectionString,
    ssl: pgSslConfig(connectionString),
    max: 5,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
  });
  pool.on("error", (err) => {
    console.error("[db] Postgres 連線閒置時發生錯誤：", err.message);
  });
  // 多個實例同時啟動時，避免同時建表互相卡住。
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(727271)");
    for (const statement of SCHEMA_STATEMENTS) await client.query(statement);
    for (const m of MIGRATION_COLUMNS) {
      await client.query(
        `ALTER TABLE ${m.table} ADD COLUMN IF NOT EXISTS ${m.column} ${m.definition}`
      );
    }
    await client.query(
      "UPDATE rooms SET revealed_at = created_at WHERE status = 'revealed' AND revealed_at IS NULL"
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** 啟動時呼叫：連線並建立／升級資料表。失敗會丟出錯誤，由 server.js 記錄後結束。 */
export async function initStorage() {
  if (storageKind === "postgres") {
    await initPostgres();
  } else {
    initSqlite();
  }
  return storageKind;
}

export async function pingStorage() {
  if (storageKind === "postgres") {
    await pool.query("SELECT 1");
  } else {
    sqlite.prepare("SELECT 1").get();
  }
  return true;
}

export async function closeStorage() {
  if (pool) {
    await pool.end();
    pool = null;
  }
  if (sqlite) {
    sqlite.close();
    sqlite = null;
  }
}

// ---------- 查詢介面（全部 async） ----------

async function all(sql, params = []) {
  return storageKind === "postgres" ? pgAll(sql, params) : sqliteAll(sql, params);
}

async function run(sql, params = []) {
  return storageKind === "postgres" ? pgRun(sql, params) : sqliteRun(sql, params);
}

async function get(sql, params = []) {
  const rows = await all(sql, params);
  return rows[0];
}

export async function getRoomByCode(code) {
  return get("SELECT * FROM rooms WHERE code = ?", [String(code || "").toUpperCase()]);
}

export async function getRoomById(id) {
  return get("SELECT * FROM rooms WHERE id = ?", [id]);
}

export async function listParticipants(roomId) {
  return all("SELECT * FROM participants WHERE room_id = ? ORDER BY created_at ASC, id ASC", [
    roomId,
  ]);
}

export async function getParticipantByToken(token) {
  if (!token) return undefined;
  return get("SELECT * FROM participants WHERE token = ?", [String(token)]);
}

export async function getParticipantById(id) {
  if (!id) return undefined;
  return get("SELECT * FROM participants WHERE id = ?", [id]);
}

export async function insertRoom(room) {
  await run(
    `INSERT INTO rooms (id, code, name, description, anonymous, host_token, status, is_demo, created_at, is_public_archive)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      room.id,
      room.code,
      room.name,
      room.description,
      room.anonymous,
      room.host_token,
      room.status,
      room.is_demo,
      room.created_at,
      room.is_public_archive,
    ]
  );
}

export async function insertParticipant(person) {
  await run(
    `INSERT INTO participants (id, room_id, nickname, token, is_demo_bot, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [person.id, person.room_id, person.nickname, person.token, person.is_demo_bot, person.created_at]
  );
}

export async function nicknameTaken(roomId, nickname, exceptId = null) {
  const row = await get(
    "SELECT id FROM participants WHERE room_id = ? AND nickname = ? AND id <> ?",
    [roomId, nickname, exceptId || ""]
  );
  return Boolean(row);
}

export async function renameParticipant(id, nickname) {
  await run("UPDATE participants SET nickname = ? WHERE id = ?", [nickname, id]);
}

export async function saveGift(participantId, gift) {
  await run(
    `UPDATE participants SET
      song_url = ?, song_title = ?, song_artist = ?, listen_tag = ?, wrap_style = ?,
      note = ?, media_kind = ?, embed_url = ?, watch_url = ?, thumb_url = ?, submitted = 1
     WHERE id = ?`,
    [
      gift.song_url,
      gift.song_title,
      gift.song_artist,
      gift.listen_tag,
      gift.wrap_style,
      gift.note,
      gift.media_kind,
      gift.embed_url,
      gift.watch_url,
      gift.thumb_url,
      participantId,
    ]
  );
}

export async function markUnwrapped(participantId) {
  await run("UPDATE participants SET unwrapped = 1 WHERE id = ?", [participantId]);
}

export async function saveReaction(participantId, reaction, thankYou) {
  await run("UPDATE participants SET reaction = ?, thank_you = ? WHERE id = ?", [
    reaction,
    thankYou,
    participantId,
  ]);
}

export async function saveDemoReply(participantId, reaction, thankYou) {
  await run(
    "UPDATE participants SET unwrapped = 1, reaction = ?, thank_you = ? WHERE id = ?",
    [reaction, thankYou, participantId]
  );
}

/** 在交易中寫入抽籤結果；只有房間仍在 lobby 時才會成功（避免同時按兩次）。 */
export async function applyMatch(roomId, assignments) {
  const lockSql = "UPDATE rooms SET status = 'matched' WHERE id = ? AND status = 'lobby'";
  const assignSql = "UPDATE participants SET assigned_from_id = ? WHERE id = ?";
  if (storageKind === "postgres") {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await pgRun(lockSql, [roomId], client);
      if (!locked.changes) {
        await client.query("ROLLBACK");
        return false;
      }
      for (const [receiverId, giverId] of assignments) {
        await pgRun(assignSql, [giverId, receiverId], client);
      }
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    const locked = sqliteRun(lockSql, [roomId]);
    if (!locked.changes) {
      sqlite.exec("ROLLBACK");
      return false;
    }
    for (const [receiverId, giverId] of assignments) {
      sqliteRun(assignSql, [giverId, receiverId]);
    }
    sqlite.exec("COMMIT");
    return true;
  } catch (err) {
    sqlite.exec("ROLLBACK");
    throw err;
  }
}

export async function markRevealed(roomId, revealedAt) {
  await run(
    "UPDATE rooms SET status = 'revealed', revealed_at = COALESCE(revealed_at, ?) WHERE id = ?",
    [revealedAt, roomId]
  );
}

/** 交換紀念牆：只列出已揭曉且同意公開的房間（最新揭曉在前）。 */
export async function listArchiveRooms(limit = 50) {
  return all(
    `SELECT r.code, r.name, r.description, r.created_at, r.revealed_at,
            (SELECT COUNT(*) FROM participants p WHERE p.room_id = r.id AND p.submitted = 1) AS gift_count
       FROM rooms r
      WHERE r.status = 'revealed' AND r.is_public_archive = 1
      ORDER BY COALESCE(r.revealed_at, r.created_at) DESC, r.created_at DESC
      LIMIT ?`,
    [limit]
  );
}

/** 紀念牆預覽用：某房間已送出的歌曲（只取歌名與歌手）。 */
export async function listRoomSongPreviews(code) {
  return all(
    `SELECT p.song_title, p.song_artist
       FROM participants p JOIN rooms r ON r.id = p.room_id
      WHERE r.code = ? AND r.status = 'revealed' AND r.is_public_archive = 1 AND p.submitted = 1
      ORDER BY p.created_at ASC, p.id ASC`,
    [code]
  );
}
