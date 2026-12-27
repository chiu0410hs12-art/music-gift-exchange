import crypto from "node:crypto";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyMatch,
  closeStorage,
  getParticipantById,
  getParticipantByToken,
  getRoomByCode,
  initStorage,
  insertParticipant as insertParticipantRow,
  insertRoom as insertRoomRow,
  listArchiveRooms,
  listParticipants,
  listRoomSongPreviews,
  markRevealed,
  markUnwrapped,
  nicknameTaken,
  nowIso,
  pingStorage,
  renameParticipant,
  saveDemoReply,
  saveGift as saveGiftRow,
  saveReaction,
  storageKind,
} from "./lib/db.js";
import { randomCode, randomId, randomToken } from "./lib/ids.js";
import { derange } from "./lib/match.js";
import { fetchOEmbed, parseMediaUrl, resolveSpotifyShortLink } from "./lib/media.js";
import {
  LISTEN_TAGS,
  REACTIONS,
  WRAP_STYLES,
  cleanMultiline,
  cleanText,
  httpError,
  requireNickname,
} from "./lib/validate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));

const PUBLIC_DIR = path.join(__dirname, "public");

function publicFile(name) {
  return path.join(PUBLIC_DIR, name);
}

function assetVersion(name) {
  return crypto.createHash("sha256").update(fs.readFileSync(publicFile(name))).digest("hex").slice(0, 12);
}

function setStaticCacheHeaders(res, filePath) {
  if (/\.(?:js|css)$/i.test(filePath)) {
    res.setHeader("Cache-Control", "no-store, max-age=0, must-revalidate");
    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Cloudflare-CDN-Cache-Control", "no-store");
    return;
  }
  res.setHeader("Cache-Control", "no-cache");
}

function sendApp(_req, res) {
  const html = fs
    .readFileSync(publicFile("index.html"), "utf8")
    .replace('href="/styles.css"', `href="/styles.css?v=${assetVersion("styles.css")}"`)
    .replace('src="/app.js"', `src="/app.js?v=${assetVersion("app.js")}"`);
  res.setHeader("Cache-Control", "no-cache");
  res.type("html").send(html);
}

function sendAppScript(_req, res) {
  const source = fs
    .readFileSync(publicFile("app.js"), "utf8")
    .replace(
      'from "./playlist-text.js"',
      `from "./playlist-text.js?v=${assetVersion("playlist-text.js")}"`
    );
  setStaticCacheHeaders(res, "app.js");
  res.type("application/javascript").send(source);
}

app.get(["/", "/index.html", "/r/:code", "/archive", "/new"], sendApp);
app.get("/app.js", sendAppScript);

app.use(
  express.static(PUBLIC_DIR, {
    etag: true,
    maxAge: 0,
    index: false,
    setHeaders: setStaticCacheHeaders,
  })
);

const DEMO_FRIENDS = [
  {
    nickname: "小雨",
    songUrl: "https://www.youtube.com/watch?v=YQHsXMglC9A",
    songTitle: "Hello",
    songArtist: "Adele",
    listenTag: "晚上關燈戴耳機",
    wrapStyle: "midnight",
    note: "這首適合把燈關掉，讓聲音慢慢靠近。",
  },
  {
    nickname: "阿哲",
    songUrl: "https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b",
    songTitle: "Blinding Lights",
    songArtist: "The Weeknd",
    listenTag: "通勤散步",
    wrapStyle: "crimson",
    note: "走路的時候把節奏踩進去，整條街都會亮起來。",
  },
  {
    nickname: "咪咪",
    songUrl: "https://www.youtube.com/watch?v=hT_nvWreIhg",
    songTitle: "Counting Stars",
    songArtist: "OneRepublic",
    listenTag: "微醺夜晚",
    wrapStyle: "blush",
    note: "今晚不想太清醒，就讓這首陪你數星星。",
  },
];

const DEMO_REACTIONS = [
  { reaction: "愛了", thankYou: "一打開就起雞皮疙瘩，謝謝你記得我喜歡這種聲音。" },
  { reaction: "正中紅心", thankYou: "完全是我會單曲循環的那種，已經加進歌單了。" },
  { reaction: "很有畫面感", thankYou: "聽的時候腦袋裡出現一整段畫面，好喜歡這份禮物。" },
];

/** 包住 async route，讓資料庫錯誤能交給錯誤處理 middleware。 */
function route(handler) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => handler(req, res, next))
      .catch(next);
  };
}

function originOf(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
  const local = host.startsWith("localhost") || host.startsWith("127.0.0.1");
  const proto = forwardedProto || (local ? req.protocol : "https");
  return `${proto}://${host}`;
}

function linksFor(req, room, extras = {}) {
  const origin = originOf(req);
  return {
    inviteUrl: `${origin}/r/${room.code}`,
    hostUrl: `${origin}/r/${room.code}?host=${room.host_token}`,
    returnUrl: extras.participantToken
      ? `${origin}/r/${room.code}?me=${extras.participantToken}`
      : undefined,
  };
}

async function uniqueCode() {
  for (let i = 0; i < 12; i += 1) {
    const code = randomCode();
    if (!(await getRoomByCode(code))) return code;
  }
  throw httpError(500, "房間代碼產生失敗，請再試一次");
}

function isUniqueViolation(err) {
  return err?.code === "23505" || /UNIQUE constraint failed/i.test(String(err?.message || ""));
}

async function insertRoom({ name, description, anonymous, isDemo = false, publicArchive = true }) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const room = {
      id: randomId(),
      code: await uniqueCode(),
      name,
      description,
      anonymous: anonymous ? 1 : 0,
      host_token: randomToken(),
      status: "lobby",
      is_demo: isDemo ? 1 : 0,
      created_at: nowIso(),
      is_public_archive: publicArchive ? 1 : 0,
    };
    try {
      await insertRoomRow(room);
      return room;
    } catch (err) {
      // 同時建立房間時若代碼剛好撞到，換一個代碼再試。
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw httpError(500, "房間代碼產生失敗，請再試一次");
}

async function insertParticipant(roomId, { nickname, isDemoBot = false }) {
  const person = {
    id: randomId(),
    room_id: roomId,
    nickname,
    token: randomToken(),
    created_at: nowIso(),
    is_demo_bot: isDemoBot ? 1 : 0,
  };
  await insertParticipantRow(person);
  return getParticipantById(person.id);
}

async function hydrateGift(body) {
  const songUrl = cleanText(body.songUrl, 500);
  if (!songUrl) throw httpError(400, "請貼上歌曲連結");

  let media = parseMediaUrl(songUrl);
  if (media.kind === "invalid" || media.kind === "empty") {
    throw httpError(400, "這個連結看起來不完整，請再確認一次");
  }
  if (media.kind === "link") {
    media = await resolveSpotifyShortLink(songUrl);
  }

  const meta = await fetchOEmbed(media);
  const songTitle =
    cleanText(body.songTitle, 80) || meta?.title || (media.kind === "link" ? media.host : "");
  const songArtist = cleanText(body.songArtist, 80) || meta?.artist || "";
  const wrapStyle = WRAP_STYLES.includes(body.wrapStyle) ? body.wrapStyle : "kraft";
  const listenTag = cleanText(body.listenTag, 24);
  const note = cleanMultiline(body.note, 180);

  return {
    song_url: media.watchUrl || media.url || songUrl,
    song_title: songTitle,
    song_artist: songArtist,
    listen_tag: listenTag,
    wrap_style: wrapStyle,
    note,
    media_kind: media.kind,
    embed_url: media.embedUrl || "",
    watch_url: media.watchUrl || media.url || songUrl,
    thumb_url: meta?.thumbUrl || media.thumbUrl || "",
  };
}

async function saveGift(participantId, gift) {
  await saveGiftRow(participantId, gift);
}

async function maybeAdvanceDemo(room) {
  if (!room.is_demo || room.status === "lobby") return;
  const people = await listParticipants(room.id);
  const bots = people.filter((p) => p.is_demo_bot);
  const stamp = Date.now();

  for (const bot of bots) {
    if (!bot.assigned_from_id) continue;
    if (!bot.unwrapped) {
      await markUnwrapped(bot.id);
    }
    if (!bot.reaction) {
      const pick = DEMO_REACTIONS[stamp % DEMO_REACTIONS.length];
      await saveDemoReply(bot.id, pick.reaction, pick.thankYou);
    }
  }
}

function publicGiftCard(person) {
  return {
    nickname: person.nickname,
    wrapStyle: person.wrap_style || "kraft",
    submitted: Boolean(person.submitted),
    unwrapped: Boolean(person.unwrapped),
    isDemoBot: Boolean(person.is_demo_bot),
  };
}

function songPayload(person) {
  return {
    url: person.watch_url || person.song_url,
    title: person.song_title || "未命名的歌",
    artist: person.song_artist || "",
    kind: person.media_kind || "link",
    embedUrl: person.embed_url || "",
    thumbUrl: person.thumb_url || "",
    listenTag: person.listen_tag || "",
    note: person.note || "",
    wrapStyle: person.wrap_style || "kraft",
  };
}

async function roomState(req, room, { hostToken, meToken }) {
  await maybeAdvanceDemo(room);
  const freshRoom = await getRoomByCode(room.code);
  const people = await listParticipants(freshRoom.id);
  const isHost = Boolean(hostToken && hostToken === freshRoom.host_token);
  const me = meToken ? people.find((p) => p.token === meToken) : null;
  const submitted = people.filter((p) => p.submitted);

  const payload = {
    room: {
      code: freshRoom.code,
      name: freshRoom.name,
      description: freshRoom.description,
      anonymous: Boolean(freshRoom.anonymous),
      status: freshRoom.status,
      isDemo: Boolean(freshRoom.is_demo),
      isPublicArchive: freshRoom.is_public_archive !== 0,
      revealedAt: freshRoom.status === "revealed" ? freshRoom.revealed_at || null : null,
      submittedCount: submitted.length,
      participantCount: people.length,
    },
    pile: people.map(publicGiftCard),
    isHost,
    me: me
      ? {
          nickname: me.nickname,
          submitted: Boolean(me.submitted),
          unwrapped: Boolean(me.unwrapped),
          wrapStyle: me.wrap_style || "kraft",
          listenTag: me.listen_tag || "",
          note: me.note || "",
          songUrl: me.song_url || "",
          songTitle: me.song_title || "",
          songArtist: me.song_artist || "",
          reaction: me.reaction || "",
          thankYou: me.thank_you || "",
        }
      : null,
    links: linksFor(req, freshRoom, { participantToken: me?.token }),
    options: {
      wrapStyles: WRAP_STYLES,
      listenTags: LISTEN_TAGS,
      reactions: REACTIONS,
    },
  };

  if (isHost) {
    payload.links.hostUrl = linksFor(req, freshRoom).hostUrl;
  }

  if (me && freshRoom.status !== "lobby" && me.assigned_from_id) {
    const giver = people.find((p) => p.id === me.assigned_from_id);
    if (giver) {
      const hideGiver = Boolean(freshRoom.anonymous) && freshRoom.status !== "revealed";
      payload.myGift = {
        wrapStyle: giver.wrap_style || "kraft",
        listenTag: giver.listen_tag || "",
        note: giver.note || "",
        giverNickname: hideGiver ? null : giver.nickname,
        unwrapped: Boolean(me.unwrapped),
        song: me.unwrapped ? songPayload(giver) : null,
      };
    }

    const receiver = people.find((p) => p.assigned_from_id === me.id);
    if (receiver && receiver.unwrapped && (receiver.reaction || receiver.thank_you)) {
      payload.giftReply = {
        receiverNickname: receiver.nickname,
        reaction: receiver.reaction || "",
        thankYou: receiver.thank_you || "",
      };
    }
  }

  if (freshRoom.status === "revealed") {
    payload.reveal = submitted
      .filter((p) => p.assigned_from_id)
      .map((receiver) => {
        const giver = people.find((p) => p.id === receiver.assigned_from_id);
        return {
          giver: giver?.nickname || "",
          receiver: receiver.nickname,
          song: giver ? songPayload(giver) : null,
          reaction: receiver.reaction || "",
          thankYou: receiver.thank_you || "",
        };
      });
    payload.playlist = submitted.map((giver) => {
      const receiver = people.find((p) => p.assigned_from_id === giver.id);
      return {
        ...songPayload(giver),
        giver: giver.nickname,
        receiver: receiver?.nickname || "",
      };
    });
  }

  return payload;
}

async function loadRoom(req) {
  const room = await getRoomByCode(req.params.code);
  if (!room) throw httpError(404, "找不到這個房間，邀請連結可能失效了");
  return room;
}

function requireHost(room, token) {
  if (!token || token !== room.host_token) {
    throw httpError(403, "只有主持人可以做這件事");
  }
}

async function requireMe(room, token) {
  const me = await getParticipantByToken(token);
  if (!me || me.room_id !== room.id) {
    throw httpError(403, "請用你的專屬回房連結，或重新加入這個房間");
  }
  return me;
}

function roomSummary(room) {
  return {
    code: room.code,
    name: room.name,
    description: room.description,
    anonymous: Boolean(room.anonymous),
    status: room.status,
    isPublicArchive: room.is_public_archive !== 0,
  };
}

app.get(
  "/api/health",
  route(async (_req, res) => {
    try {
      await pingStorage();
      res.json({ ok: true, storage: storageKind });
    } catch (err) {
      console.error("[health] 資料庫無法連線：", err.message);
      res.status(503).json({ ok: false, storage: storageKind });
    }
  })
);

app.get(
  "/api/archive",
  route(async (_req, res) => {
    const rooms = await listArchiveRooms(50);
    const items = [];
    for (const room of rooms) {
      const songs = await listRoomSongPreviews(room.code);
      items.push({
        code: room.code,
        title: room.name,
        description: room.description || "",
        revealedAt: room.revealed_at || room.created_at,
        giftCount: Number(room.gift_count) || 0,
        preview: songs.slice(0, 3).map((s) => ({
          title: s.song_title || "未命名的歌",
          artist: s.song_artist || "",
        })),
        url: `/r/${room.code}`,
      });
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ items });
  })
);

app.post(
  "/api/rooms",
  route(async (req, res) => {
    const name = cleanText(req.body?.name, 40);
    if (!name) throw httpError(400, "請幫這個房間取個名字或主題");
    const description = cleanMultiline(req.body?.description, 160);
    const anonymous = req.body?.anonymous !== false;
    const publicArchive = req.body?.publicArchive !== false;
    const room = await insertRoom({ name, description, anonymous, publicArchive });
    res.json({
      room: roomSummary(room),
      hostToken: room.host_token,
      links: linksFor(req, room),
    });
  })
);

app.post(
  "/api/demo",
  route(async (req, res) => {
    const room = await insertRoom({
      name: "範例房間・交換一首最近循環的歌",
      description: "這是一鍵體驗用的房間。三位朋友已經把禮物放進堆裡，等你包好自己的那一份。",
      anonymous: true,
      isDemo: true,
      publicArchive: false,
    });
    for (const friend of DEMO_FRIENDS) {
      const bot = await insertParticipant(room.id, {
        nickname: friend.nickname,
        isDemoBot: true,
      });
      const media = parseMediaUrl(friend.songUrl);
      await saveGift(bot.id, {
        song_url: media.watchUrl,
        song_title: friend.songTitle,
        song_artist: friend.songArtist,
        listen_tag: friend.listenTag,
        wrap_style: friend.wrapStyle,
        note: friend.note,
        media_kind: media.kind,
        embed_url: media.embedUrl || "",
        watch_url: media.watchUrl,
        thumb_url: media.thumbUrl || "",
      });
    }
    res.json({
      room: {
        ...roomSummary(room),
        anonymous: true,
        isDemo: true,
      },
      hostToken: room.host_token,
      links: linksFor(req, room),
    });
  })
);

app.get(
  "/api/rooms/:code",
  route(async (req, res) => {
    const room = await loadRoom(req);
    res.json(
      await roomState(req, room, {
        hostToken: req.query.host,
        meToken: req.query.me,
      })
    );
  })
);

app.post(
  "/api/rooms/:code/join",
  route(async (req, res) => {
    const room = await loadRoom(req);
    if (room.status !== "lobby") {
      throw httpError(409, "這個房間已經開始交換，不能再加入新朋友了");
    }
    const nickname = requireNickname(req.body?.nickname);
    if (await nicknameTaken(room.id, nickname)) {
      throw httpError(409, "這個暱稱已經有人用了，換一個吧");
    }
    const me = await insertParticipant(room.id, { nickname });
    res.json({
      participantToken: me.token,
      nickname: me.nickname,
      links: linksFor(req, room, { participantToken: me.token }),
    });
  })
);

app.post(
  "/api/rooms/:code/gift",
  route(async (req, res) => {
    const room = await loadRoom(req);
    if (room.status !== "lobby") {
      throw httpError(409, "已經抽籤了，禮物不能再改");
    }

    let me = req.body?.participantToken
      ? await getParticipantByToken(req.body.participantToken)
      : null;
    if (me && me.room_id !== room.id) me = null;

    const nickname = req.body?.nickname ? requireNickname(req.body.nickname) : me?.nickname;
    if (!me) {
      if (!nickname) throw httpError(400, "請先寫下你的暱稱");
      if (await nicknameTaken(room.id, nickname)) {
        throw httpError(409, "這個暱稱已經有人用了，換一個吧");
      }
      me = await insertParticipant(room.id, { nickname });
    } else if (nickname && nickname !== me.nickname) {
      if (await nicknameTaken(room.id, nickname, me.id)) {
        throw httpError(409, "這個暱稱已經有人用了，換一個吧");
      }
      await renameParticipant(me.id, nickname);
    }

    const gift = await hydrateGift(req.body || {});
    await saveGift(me.id, gift);
    const fresh = await getParticipantByToken(me.token);
    res.json({
      participantToken: fresh.token,
      state: await roomState(req, room, {
        hostToken: req.body?.hostToken,
        meToken: fresh.token,
      }),
    });
  })
);

app.post(
  "/api/rooms/:code/match",
  route(async (req, res) => {
    const room = await loadRoom(req);
    requireHost(room, req.body?.hostToken);
    if (room.status !== "lobby") throw httpError(409, "這個房間已經抽過籤了");

    const submitted = (await listParticipants(room.id)).filter((p) => p.submitted);
    if (submitted.length < 2) {
      throw httpError(400, "至少要有兩份包好的禮物，才能開始抽籤");
    }

    const assignment = derange(submitted.map((p) => p.id));
    const ok = await applyMatch(room.id, assignment);
    if (!ok) throw httpError(409, "這個房間已經抽過籤了");

    res.json(
      await roomState(req, await getRoomByCode(room.code), {
        hostToken: req.body.hostToken,
        meToken: req.body.participantToken,
      })
    );
  })
);

app.post(
  "/api/rooms/:code/unwrap",
  route(async (req, res) => {
    const room = await loadRoom(req);
    if (room.status === "lobby") throw httpError(409, "還沒抽籤，禮物還不能拆");
    const me = await requireMe(room, req.body?.participantToken);
    if (!me.submitted || !me.assigned_from_id) {
      throw httpError(400, "你還沒有收到禮物");
    }
    await markUnwrapped(me.id);
    res.json(
      await roomState(req, room, {
        hostToken: req.body?.hostToken,
        meToken: me.token,
      })
    );
  })
);

app.post(
  "/api/rooms/:code/react",
  route(async (req, res) => {
    const room = await loadRoom(req);
    if (room.status === "lobby") throw httpError(409, "還沒拆禮物，不能回信");
    const me = await requireMe(room, req.body?.participantToken);
    if (!me.unwrapped) throw httpError(400, "先拆開禮物，再寫回信吧");
    const reaction = REACTIONS.includes(req.body?.reaction)
      ? req.body.reaction
      : cleanText(req.body?.reaction, 12);
    const thankYou = cleanMultiline(req.body?.thankYou, 160);
    if (!reaction && !thankYou) throw httpError(400, "選一個心情，或寫一句謝謝");
    await saveReaction(me.id, reaction, thankYou);
    res.json(
      await roomState(req, room, {
        hostToken: req.body?.hostToken,
        meToken: me.token,
      })
    );
  })
);

app.post(
  "/api/rooms/:code/reveal",
  route(async (req, res) => {
    const room = await loadRoom(req);
    requireHost(room, req.body?.hostToken);
    if (room.status === "lobby") throw httpError(409, "還沒抽籤，現在還不能揭曉");
    await markRevealed(room.id, nowIso());
    res.json(
      await roomState(req, await getRoomByCode(room.code), {
        hostToken: req.body.hostToken,
        meToken: req.body.participantToken,
      })
    );
  })
);

app.post(
  "/api/preview",
  route(async (req, res) => {
    const songUrl = cleanText(req.body?.songUrl, 500);
    let media = parseMediaUrl(songUrl);
    if (media.kind === "link") media = await resolveSpotifyShortLink(songUrl);
    const meta = await fetchOEmbed(media);
    res.json({ media, meta });
  })
);

app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error("[server]", err);
  res.status(status).json({
    error: status === 500 ? "伺服器忙線中，請稍後再試" : err.message,
  });
});

const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  try {
    await initStorage();
    console.log(`資料庫已就緒（${storageKind === "postgres" ? "Postgres" : "SQLite"}）`);
  } catch (err) {
    console.error(
      `[db] 資料庫初始化失敗（${storageKind === "postgres" ? "Postgres，請確認 DATABASE_URL 是否正確、資料庫是否可連線" : "SQLite，請確認 DATA_DIR 可寫入"}）：`,
      err.message
    );
    process.exit(1);
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`音樂交換禮物 running on http://0.0.0.0:${PORT}`);
  });

  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      server.close(() => {
        closeStorage().finally(() => process.exit(0));
      });
      setTimeout(() => process.exit(0), 5000).unref();
    });
  }
}

export { app, initStorage };
