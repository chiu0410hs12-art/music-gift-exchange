import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  db,
  getParticipantById,
  getParticipantByToken,
  getRoomByCode,
  listParticipants,
  nowIso,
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
app.use(
  express.static(path.join(__dirname, "public"), {
    etag: true,
    maxAge: 0,
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-cache");
    },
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

function uniqueCode() {
  for (let i = 0; i < 12; i += 1) {
    const code = randomCode();
    if (!getRoomByCode(code)) return code;
  }
  throw httpError(500, "房間代碼產生失敗，請再試一次");
}

function insertRoom({ name, description, anonymous, isDemo = false }) {
  const room = {
    id: randomId(),
    code: uniqueCode(),
    name,
    description,
    anonymous: anonymous ? 1 : 0,
    host_token: randomToken(),
    status: "lobby",
    is_demo: isDemo ? 1 : 0,
    created_at: nowIso(),
  };
  db.prepare(
    `INSERT INTO rooms (id, code, name, description, anonymous, host_token, status, is_demo, created_at)
     VALUES (@id, @code, @name, @description, @anonymous, @host_token, @status, @is_demo, @created_at)`
  ).run(room);
  return room;
}

function insertParticipant(roomId, { nickname, isDemoBot = false }) {
  const person = {
    id: randomId(),
    room_id: roomId,
    nickname,
    token: randomToken(),
    created_at: nowIso(),
    is_demo_bot: isDemoBot ? 1 : 0,
  };
  db.prepare(
    `INSERT INTO participants (id, room_id, nickname, token, is_demo_bot, created_at)
     VALUES (@id, @room_id, @nickname, @token, @is_demo_bot, @created_at)`
  ).run(person);
  return getParticipantById(person.id);
}

function nicknameTaken(roomId, nickname, exceptId = null) {
  const row = db
    .prepare(
      "SELECT id FROM participants WHERE room_id = ? AND nickname = ? AND id != ?"
    )
    .get(roomId, nickname, exceptId || "");
  return Boolean(row);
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

function saveGift(participantId, gift) {
  db.prepare(
    `UPDATE participants SET
      song_url = @song_url,
      song_title = @song_title,
      song_artist = @song_artist,
      listen_tag = @listen_tag,
      wrap_style = @wrap_style,
      note = @note,
      media_kind = @media_kind,
      embed_url = @embed_url,
      watch_url = @watch_url,
      thumb_url = @thumb_url,
      submitted = 1
     WHERE id = @id`
  ).run({ ...gift, id: participantId });
}

function maybeAdvanceDemo(room) {
  if (!room.is_demo || room.status === "lobby") return;
  const people = listParticipants(room.id);
  const bots = people.filter((p) => p.is_demo_bot);
  const stamp = Date.now();

  for (const bot of bots) {
    if (!bot.assigned_from_id) continue;
    if (!bot.unwrapped) {
      db.prepare("UPDATE participants SET unwrapped = 1 WHERE id = ?").run(bot.id);
    }
    if (!bot.reaction) {
      const pick = DEMO_REACTIONS[stamp % DEMO_REACTIONS.length];
      db.prepare(
        "UPDATE participants SET reaction = ?, thank_you = ? WHERE id = ?"
      ).run(pick.reaction, pick.thankYou, bot.id);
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

function roomState(req, room, { hostToken, meToken }) {
  maybeAdvanceDemo(room);
  const freshRoom = getRoomByCode(room.code);
  const people = listParticipants(freshRoom.id);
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

function loadRoom(req) {
  const room = getRoomByCode(req.params.code);
  if (!room) throw httpError(404, "找不到這個房間，邀請連結可能失效了");
  return room;
}

function requireHost(room, token) {
  if (!token || token !== room.host_token) {
    throw httpError(403, "只有主持人可以做這件事");
  }
}

function requireMe(room, token) {
  const me = getParticipantByToken(token);
  if (!me || me.room_id !== room.id) {
    throw httpError(403, "請用你的專屬回房連結，或重新加入這個房間");
  }
  return me;
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/rooms", (req, res, next) => {
  try {
    const name = cleanText(req.body?.name, 40);
    if (!name) throw httpError(400, "請幫這個房間取個名字或主題");
    const description = cleanMultiline(req.body?.description, 160);
    const anonymous = req.body?.anonymous !== false;
    const room = insertRoom({ name, description, anonymous });
    res.json({
      room: {
        code: room.code,
        name: room.name,
        description: room.description,
        anonymous: Boolean(room.anonymous),
        status: room.status,
      },
      hostToken: room.host_token,
      links: linksFor(req, room),
    });
  } catch (err) {
    next(err);
  }
});

app.post("/api/demo", (req, res, next) => {
  try {
    const room = insertRoom({
      name: "範例房間・交換一首最近循環的歌",
      description: "這是一鍵體驗用的房間。三位朋友已經把禮物放進堆裡，等你包好自己的那一份。",
      anonymous: true,
      isDemo: true,
    });
    for (const friend of DEMO_FRIENDS) {
      const bot = insertParticipant(room.id, {
        nickname: friend.nickname,
        isDemoBot: true,
      });
      const media = parseMediaUrl(friend.songUrl);
      saveGift(bot.id, {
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
        code: room.code,
        name: room.name,
        description: room.description,
        anonymous: true,
        status: room.status,
        isDemo: true,
      },
      hostToken: room.host_token,
      links: linksFor(req, room),
    });
  } catch (err) {
    next(err);
  }
});

app.get("/api/rooms/:code", (req, res, next) => {
  try {
    const room = loadRoom(req);
    res.json(
      roomState(req, room, {
        hostToken: req.query.host,
        meToken: req.query.me,
      })
    );
  } catch (err) {
    next(err);
  }
});

app.post("/api/rooms/:code/join", (req, res, next) => {
  try {
    const room = loadRoom(req);
    if (room.status !== "lobby") {
      throw httpError(409, "這個房間已經開始交換，不能再加入新朋友了");
    }
    const nickname = requireNickname(req.body?.nickname);
    if (nicknameTaken(room.id, nickname)) {
      throw httpError(409, "這個暱稱已經有人用了，換一個吧");
    }
    const me = insertParticipant(room.id, { nickname });
    res.json({
      participantToken: me.token,
      nickname: me.nickname,
      links: linksFor(req, room, { participantToken: me.token }),
    });
  } catch (err) {
    next(err);
  }
});

app.post("/api/rooms/:code/gift", async (req, res, next) => {
  try {
    const room = loadRoom(req);
    if (room.status !== "lobby") {
      throw httpError(409, "已經抽籤了，禮物不能再改");
    }

    let me = req.body?.participantToken
      ? getParticipantByToken(req.body.participantToken)
      : null;
    if (me && me.room_id !== room.id) me = null;

    const nickname = req.body?.nickname ? requireNickname(req.body.nickname) : me?.nickname;
    if (!me) {
      if (!nickname) throw httpError(400, "請先寫下你的暱稱");
      if (nicknameTaken(room.id, nickname)) {
        throw httpError(409, "這個暱稱已經有人用了，換一個吧");
      }
      me = insertParticipant(room.id, { nickname });
    } else if (nickname && nickname !== me.nickname) {
      if (nicknameTaken(room.id, nickname, me.id)) {
        throw httpError(409, "這個暱稱已經有人用了，換一個吧");
      }
      db.prepare("UPDATE participants SET nickname = ? WHERE id = ?").run(nickname, me.id);
    }

    const gift = await hydrateGift(req.body || {});
    saveGift(me.id, gift);
    const fresh = getParticipantByToken(me.token);
    res.json({
      participantToken: fresh.token,
      state: roomState(req, room, {
        hostToken: req.body?.hostToken,
        meToken: fresh.token,
      }),
    });
  } catch (err) {
    next(err);
  }
});

app.post("/api/rooms/:code/match", (req, res, next) => {
  try {
    const room = loadRoom(req);
    requireHost(room, req.body?.hostToken);
    if (room.status !== "lobby") throw httpError(409, "這個房間已經抽過籤了");

    const submitted = listParticipants(room.id).filter((p) => p.submitted);
    if (submitted.length < 2) {
      throw httpError(400, "至少要有兩份包好的禮物，才能開始抽籤");
    }

    const assignment = derange(submitted.map((p) => p.id));
    const update = db.prepare(
      "UPDATE participants SET assigned_from_id = ? WHERE id = ?"
    );
    db.exec("BEGIN");
    try {
      for (const receiver of submitted) {
        update.run(assignment.get(receiver.id), receiver.id);
      }
      db.prepare("UPDATE rooms SET status = 'matched' WHERE id = ?").run(room.id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    res.json(
      roomState(req, getRoomByCode(room.code), {
        hostToken: req.body.hostToken,
        meToken: req.body.participantToken,
      })
    );
  } catch (err) {
    next(err);
  }
});

app.post("/api/rooms/:code/unwrap", (req, res, next) => {
  try {
    const room = loadRoom(req);
    if (room.status === "lobby") throw httpError(409, "還沒抽籤，禮物還不能拆");
    const me = requireMe(room, req.body?.participantToken);
    if (!me.submitted || !me.assigned_from_id) {
      throw httpError(400, "你還沒有收到禮物");
    }
    db.prepare("UPDATE participants SET unwrapped = 1 WHERE id = ?").run(me.id);
    res.json(
      roomState(req, room, {
        hostToken: req.body?.hostToken,
        meToken: me.token,
      })
    );
  } catch (err) {
    next(err);
  }
});

app.post("/api/rooms/:code/react", (req, res, next) => {
  try {
    const room = loadRoom(req);
    if (room.status === "lobby") throw httpError(409, "還沒拆禮物，不能回信");
    const me = requireMe(room, req.body?.participantToken);
    if (!me.unwrapped) throw httpError(400, "先拆開禮物，再寫回信吧");
    const reaction = REACTIONS.includes(req.body?.reaction)
      ? req.body.reaction
      : cleanText(req.body?.reaction, 12);
    const thankYou = cleanMultiline(req.body?.thankYou, 160);
    if (!reaction && !thankYou) throw httpError(400, "選一個心情，或寫一句謝謝");
    db.prepare(
      "UPDATE participants SET reaction = ?, thank_you = ? WHERE id = ?"
    ).run(reaction, thankYou, me.id);
    res.json(
      roomState(req, room, {
        hostToken: req.body?.hostToken,
        meToken: me.token,
      })
    );
  } catch (err) {
    next(err);
  }
});

app.post("/api/rooms/:code/reveal", (req, res, next) => {
  try {
    const room = loadRoom(req);
    requireHost(room, req.body?.hostToken);
    if (room.status === "lobby") throw httpError(409, "還沒抽籤，現在還不能揭曉");
    db.prepare("UPDATE rooms SET status = 'revealed' WHERE id = ?").run(room.id);
    res.json(
      roomState(req, getRoomByCode(room.code), {
        hostToken: req.body.hostToken,
        meToken: req.body.participantToken,
      })
    );
  } catch (err) {
    next(err);
  }
});

app.post("/api/preview", async (req, res, next) => {
  try {
    const songUrl = cleanText(req.body?.songUrl, 500);
    let media = parseMediaUrl(songUrl);
    if (media.kind === "link") media = await resolveSpotifyShortLink(songUrl);
    const meta = await fetchOEmbed(media);
    res.json({ media, meta });
  } catch (err) {
    next(err);
  }
});

app.get("/r/:code", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  res.status(status).json({
    error: status === 500 ? "伺服器忙線中，請稍後再試" : err.message,
  });
});

const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`音樂交換禮物 running on http://0.0.0.0:${PORT}`);
  });
}

export { app };
