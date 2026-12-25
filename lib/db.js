import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, "gifts.db");
export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 4000;

  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    anonymous INTEGER NOT NULL DEFAULT 1,
    host_token TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'lobby',
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS participants (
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
    FOREIGN KEY(room_id) REFERENCES rooms(id)
  );

  CREATE INDEX IF NOT EXISTS idx_participants_room ON participants(room_id);
  CREATE INDEX IF NOT EXISTS idx_participants_token ON participants(token);
`);

export function nowIso() {
  return new Date().toISOString();
}

export function getRoomByCode(code) {
  return db.prepare("SELECT * FROM rooms WHERE code = ?").get(String(code || "").toUpperCase());
}

export function getRoomById(id) {
  return db.prepare("SELECT * FROM rooms WHERE id = ?").get(id);
}

export function listParticipants(roomId) {
  return db
    .prepare("SELECT * FROM participants WHERE room_id = ? ORDER BY created_at ASC")
    .all(roomId);
}

export function getParticipantByToken(token) {
  if (!token) return null;
  return db.prepare("SELECT * FROM participants WHERE token = ?").get(token);
}

export function getParticipantById(id) {
  if (!id) return null;
  return db.prepare("SELECT * FROM participants WHERE id = ?").get(id);
}
