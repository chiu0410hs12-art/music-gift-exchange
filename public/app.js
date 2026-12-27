import { buildPlaylistText, formatTaipeiDate } from "./playlist-text.js";

const WRAP_LABELS = {
  crimson: "紅底金點",
  forest: "森林格紋",
  kraft: "牛皮紙麻繩",
  midnight: "星空藍",
  blush: "粉紅心意",
  cassette: "卡帶條紋",
};

const state = {
  view: "home",
  roomCode: null,
  hostToken: null,
  meToken: null,
  data: null,
  error: "",
  busy: false,
  unwrapPlaying: false,
  draft: emptyDraft(),
  pollTimer: null,
  archive: null,
};

function emptyDraft() {
  return {
    nickname: "",
    songUrl: "",
    songTitle: "",
    songArtist: "",
    listenTag: "晚上關燈戴耳機",
    customTag: "",
    wrapStyle: "kraft",
    note: "",
    anonymous: true,
    roomName: "",
    roomDesc: "",
    reaction: "",
    thankYou: "",
    publicArchive: true,
  };
}

const app = document.getElementById("app");
const toastEl = document.getElementById("toast");

function storageKey(kind, code) {
  return `music-gift:${kind}:${code}`;
}

function saveSession(code, { hostToken, meToken } = {}) {
  if (hostToken) localStorage.setItem(storageKey("host", code), hostToken);
  if (meToken) localStorage.setItem(storageKey("me", code), meToken);
  localStorage.setItem("music-gift:lastRoom", code);
}

function loadSession(code) {
  return {
    hostToken: localStorage.getItem(storageKey("host", code)),
    meToken: localStorage.getItem(storageKey("me", code)),
  };
}

function toast(message) {
  toastEl.hidden = false;
  toastEl.textContent = message;
  clearTimeout(toastEl._timer);
  toastEl._timer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2200);
}

function legacyCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.opacity = "0";
  document.body.appendChild(area);
  const selection = document.getSelection();
  const previous = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  if (previous && selection) {
    selection.removeAllRanges();
    selection.addRange(previous);
  }
  return ok;
}

/** 先用 Clipboard API，失敗（例如 LINE 內建瀏覽器）再退回隱藏 textarea。 */
async function writeClipboard(text) {
  if (navigator.clipboard && window.isSecureContext !== false) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 改用備援方式
    }
  }
  return legacyCopy(text);
}

async function copyText(text, successMessage = "已複製") {
  const ok = await writeClipboard(text);
  toast(ok ? successMessage : "複製失敗，請長按選取文字手動複製");
  return ok;
}

async function copyPlaylist() {
  if (!state.data || state.data.room?.status !== "revealed") return;
  const roomUrl = `${location.origin}/r/${state.data.room.code}`;
  const text = buildPlaylistText(state.data, roomUrl);
  await copyText(text, "已複製本場歌單，可以貼到 LINE 囉！");
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "出了點狀況，請再試一次");
  return data;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function qs() {
  return new URLSearchParams(location.search);
}

function roomPath(code, extra = {}) {
  const params = new URLSearchParams();
  if (extra.host) params.set("host", extra.host);
  if (extra.me) params.set("me", extra.me);
  const q = params.toString();
  return `/r/${code}${q ? `?${q}` : ""}`;
}

function navigate(path) {
  history.pushState({}, "", path);
  boot();
}

function stopPoll() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function startPoll() {
  stopPoll();
  state.pollTimer = setInterval(() => {
    if (state.roomCode && !state.busy && !state.unwrapPlaying) {
      refreshRoom({ quiet: true }).catch(() => {});
    }
  }, 2500);
}

async function refreshRoom({ quiet = false } = {}) {
  if (!state.roomCode) return;
  const params = new URLSearchParams();
  if (state.hostToken) params.set("host", state.hostToken);
  if (state.meToken) params.set("me", state.meToken);
  const data = await api(`/api/rooms/${state.roomCode}?${params}`);
  state.data = data;
  if (!quiet) state.error = "";
  if (quiet && document.getElementById("songUrl")) {
    readDraftFromForm();
    return;
  }
  const thankYou = document.getElementById("thankYou");
  if (quiet && thankYou) {
    state.draft.thankYou = thankYou.value;
    // Replacing #app while the reply box is focused drops iOS keyboard
    // focus and can wipe in-progress Zhuyin/IME composition.
    if (isEditingThankYou(thankYou)) return;
  }
  if (quiet && document.getElementById("roomName")) {
    state.draft.roomName = document.getElementById("roomName").value;
    state.draft.roomDesc = document.getElementById("roomDesc").value;
    state.draft.anonymous = document.getElementById("anonymous").checked;
    const archiveBox = document.getElementById("publicArchive");
    if (archiveBox) state.draft.publicArchive = archiveBox.checked;
    return;
  }
  render();
}

function heroArt() {
  return `
    <svg class="hero-art" viewBox="0 0 168 132" aria-hidden="true">
      <ellipse cx="84" cy="118" rx="58" ry="8" fill="rgba(80,42,24,.12)"/>
      <circle cx="58" cy="62" r="34" fill="#2b2b2b"/>
      <circle cx="58" cy="62" r="22" fill="#3a291f"/>
      <circle cx="58" cy="62" r="8" fill="#c4a15a"/>
      <circle cx="58" cy="62" r="3" fill="#f4eadb"/>
      <rect x="86" y="48" width="58" height="46" rx="8" fill="#8b2942"/>
      <rect x="86" y="44" width="58" height="16" rx="5" fill="#c4a15a"/>
      <rect x="111" y="44" width="8" height="50" fill="#c23b4a"/>
      <circle cx="115" cy="40" r="8" fill="#c23b4a"/>
      <path d="M104 86c10 8 28 8 36-2" fill="none" stroke="#f4eadb" stroke-width="2"/>
    </svg>
  `;
}

function topbar(title = "音樂交換禮物") {
  return `
    <div class="topbar">
      <a class="brand" href="/" data-link>${escapeHtml(title)}</a>
      ${state.data?.room ? `<span class="pill">${escapeHtml(state.data.room.code)}</span>` : ""}
    </div>
  `;
}

function errorBox() {
  return state.error ? `<p class="error">${escapeHtml(state.error)}</p>` : "";
}

function giftBox(person, extraClass = "") {
  const style = person.wrapStyle || person.wrap_style || "kraft";
  const submitted = person.submitted !== false;
  return `
    <div class="gift-mini ${extraClass}">
      <div class="gift-paper wrap-${escapeHtml(style)}">
        <div class="ribbon"></div>
        <div class="bow"></div>
      </div>
      <div class="gift-caption">
        <strong>${escapeHtml(person.nickname || "神秘朋友")}</strong>
        <span>${submitted ? "已放進禮物堆" : "還在包裝中"}</span>
      </div>
    </div>
  `;
}

function renderHome() {
  app.innerHTML = `
    <section class="hero">
      ${heroArt()}
      <div class="kicker">朋友之間的交換禮物</div>
      <h1>音樂交換禮物</h1>
      <p class="lede">把最近循環的那首歌，包成一份禮物。抽籤之後，再慢慢拆開朋友送來的聲音。</p>
    </section>
    <div class="stack">
      <button class="btn btn-primary" data-go="/new">開新房間</button>
      <button class="btn btn-secondary" id="demoBtn">一鍵體驗範例房間</button>
      <button class="btn btn-secondary" data-go="/archive">交換紀念牆</button>
      <div class="card soft">
        <h2>怎麼玩</h2>
        <p>主持人開房間、把邀請連結丟到 LINE。每位朋友寫暱稱、貼上 YouTube 或 Spotify，選包裝紙，再夾一張小紙條。人到齊後抽籤，拆禮物、聽歌、回一封短信。</p>
      </div>
    </div>
    <p class="footer-note">不用註冊。房間狀態會存在伺服器上，換手機也能用專屬連結回來。</p>
  `;
}

function renderCreate() {
  app.innerHTML = `
    ${topbar()}
    <div class="card stack">
      <h2>開新房間</h2>
      <p class="muted">幫這次交換取一個主題，朋友一進來就知道要送什麼感覺的歌。</p>
      ${errorBox()}
      <label>房間名稱 / 音樂主題
        <input id="roomName" maxlength="40" placeholder="例如：最近無限循環的歌" value="${escapeHtml(state.draft.roomName)}" />
      </label>
      <label>想跟大家說的話（可略）
        <textarea id="roomDesc" maxlength="160" placeholder="例如：不用太認真，丟一首你這週真的有在聽的就好。">${escapeHtml(state.draft.roomDesc)}</textarea>
      </label>
      <label class="switch">
        <input id="anonymous" type="checkbox" ${state.draft.anonymous ? "checked" : ""} />
        <span>送禮人先保持神秘，等主持人按下「揭曉送禮人」再公開。</span>
      </label>
      <label class="switch">
        <input id="publicArchive" type="checkbox" ${state.draft.publicArchive ? "checked" : ""} />
        <span>結束後記進交換紀念牆（揭曉後，知道紀念牆的朋友可以回來看這場歌單）</span>
      </label>
      <button class="btn btn-primary" id="createBtn">建立房間</button>
      <button class="btn btn-ghost" data-go="/">回首頁</button>
    </div>
  `;
}

function renderCreated() {
  const room = state.data.room;
  const links = state.data.links;
  app.innerHTML = `
    ${topbar()}
    <div class="stack">
      <div class="card">
        <div class="kicker">房間準備好了</div>
        <h2>${escapeHtml(room.name)}</h2>
        <p class="muted">${escapeHtml(room.description || "把邀請連結傳給朋友，請他們來包裝音樂禮物。")}</p>
      </div>
      <div class="card stack">
        <h3>邀請朋友</h3>
        <div class="linkbox">
          <code id="inviteUrl">${escapeHtml(links.inviteUrl)}</code>
          <button class="btn btn-primary" data-copy="${escapeHtml(links.inviteUrl)}">一鍵複製邀請連結</button>
        </div>
        <div class="linkbox">
          <code>${escapeHtml(links.hostUrl)}</code>
          <button class="btn btn-secondary" data-copy="${escapeHtml(links.hostUrl)}">複製主持人連結</button>
        </div>
        <p class="muted">主持人連結請自己收好。換裝置時用它回來抽籤、揭曉。</p>
      </div>
      <button class="btn btn-forest" id="hostJoinBtn">我也要包一份禮物</button>
      <button class="btn btn-secondary" id="goLobbyBtn">先去等待大廳</button>
    </div>
  `;
}

function wrapForm({ submitLabel }) {
  const tags = state.data?.options?.listenTags || [
    "晚上關燈戴耳機",
    "通勤散步",
    "工作配樂",
    "微醺夜晚",
    "下雨天走路",
    "睡前慢慢聽",
  ];
  const styles = state.data?.options?.wrapStyles || Object.keys(WRAP_LABELS);
  const selectedTag = state.draft.listenTag;
  return `
    <div class="card stack">
      <h2>包裝我的音樂禮物</h2>
      <p class="muted">貼上歌曲連結。如果沒自動帶出歌名，也可以自己補上。</p>
      ${errorBox()}
      <label>你的暱稱
        <input id="nickname" maxlength="16" placeholder="朋友會看到的名字" value="${escapeHtml(state.draft.nickname)}" />
      </label>
      <label>歌曲連結
        <input id="songUrl" inputmode="url" placeholder="YouTube 或 Spotify 連結" value="${escapeHtml(state.draft.songUrl)}" />
      </label>
      <div class="btn-row">
        <button class="btn btn-secondary" id="previewBtn" type="button">試著讀取歌名</button>
      </div>
      <label>歌名（可略）
        <input id="songTitle" maxlength="80" value="${escapeHtml(state.draft.songTitle)}" />
      </label>
      <label>歌手（可略）
        <input id="songArtist" maxlength="80" value="${escapeHtml(state.draft.songArtist)}" />
      </label>
      <div>
        <p class="muted">建議聆聽時機</p>
        <div class="tags" id="tagList">
          ${tags
            .map(
              (tag) =>
                `<button type="button" class="tag ${selectedTag === tag ? "selected" : ""}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
            )
            .join("")}
        </div>
        <label style="margin-top:8px">或自己寫一個
          <input id="customTag" maxlength="24" placeholder="例如：週末賴床" value="${escapeHtml(state.draft.customTag)}" />
        </label>
      </div>
      <div>
        <p class="muted">包裝紙</p>
        <div class="styles">
          ${styles
            .map(
              (style) => `
            <button type="button" class="style-pick ${state.draft.wrapStyle === style ? "selected" : ""}" data-style="${style}">
              <span class="swatch wrap-${style}"></span>
              <span class="style-name">${WRAP_LABELS[style] || style}</span>
            </button>`
            )
            .join("")}
        </div>
      </div>
      <label>小紙條
        <textarea id="note" maxlength="180" placeholder="想跟收到的人說什麼？">${escapeHtml(state.draft.note)}</textarea>
      </label>
      <button class="btn btn-primary" id="submitGiftBtn">${submitLabel}</button>
    </div>
  `;
}

function renderJoin() {
  const room = state.data.room;
  app.innerHTML = `
    ${topbar()}
    <div class="stack">
      <div class="card">
        <div class="kicker">你被邀請了</div>
        <h2>${escapeHtml(room.name)}</h2>
        <p class="muted">${escapeHtml(room.description || "包一份你想送給朋友的歌。抽籤前都可以再改。")}</p>
      </div>
      ${wrapForm({ submitLabel: state.data.me?.submitted ? "更新我的禮物" : "把禮物放進堆裡" })}
      ${state.data.me?.submitted ? `<button class="btn btn-secondary" id="goLobbyBtn">回等待大廳</button>` : ""}
    </div>
  `;
}

function renderLobby() {
  const { room, pile, isHost, me, links } = state.data;
  const ready = room.submittedCount >= 2;
  app.innerHTML = `
    ${topbar()}
    <div class="stack">
      <div class="card">
        <div class="kicker">等待大廳</div>
        <h2>${escapeHtml(room.name)}</h2>
        <p class="muted">${escapeHtml(room.description || "禮物都先包得好好的，誰也不許偷看裡面是哪一首。")}</p>
        <p><strong>${room.submittedCount}</strong> 份禮物已放進堆裡</p>
      </div>
      <div class="pile">
        ${pile.map((person) => giftBox(person)).join("") || `<p class="muted">還沒有人把禮物放下來。</p>`}
      </div>
      ${
        me?.submitted
          ? `<div class="card stack">
              <h3>你的回房連結</h3>
              <p class="muted">換手機或關掉頁面後，用這條連結回來改禮物、拆禮物。</p>
              <div class="linkbox">
                <code>${escapeHtml(links.returnUrl || "")}</code>
                <button class="btn btn-secondary" data-copy="${escapeHtml(links.returnUrl || "")}">複製我的回房連結</button>
              </div>
              ${room.status === "lobby" ? `<button class="btn btn-ghost" id="editGiftBtn">修改我的禮物</button>` : ""}
            </div>`
          : `<button class="btn btn-primary" id="wrapNowBtn">包裝我的音樂禮物</button>`
      }
      ${
        isHost
          ? `<div class="card stack">
              <h3>主持人</h3>
              <div class="linkbox">
                <code>${escapeHtml(links.inviteUrl)}</code>
                <button class="btn btn-secondary" data-copy="${escapeHtml(links.inviteUrl)}">複製邀請連結</button>
              </div>
              <button class="btn btn-primary" id="matchBtn" ${ready ? "" : "disabled"}>開始抽籤交換</button>
              <p class="muted">${ready ? "抽籤後就不能再改禮物，而且不會有人抽到自己的歌。" : "至少兩份包好的禮物才能抽籤。"}</p>
            </div>`
          : `<p class="muted">等主持人開始抽籤。這一頁會自動更新。</p>`
      }
    </div>
  `;
}

function playerHtml(song) {
  if (!song) return "";
  if (song.kind === "youtube" && song.embedUrl) {
    return `<iframe class="player youtube" src="${escapeHtml(song.embedUrl)}" title="YouTube 播放器" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
  }
  if (song.kind === "spotify" && song.embedUrl) {
    return `<iframe class="player spotify" src="${escapeHtml(song.embedUrl)}" title="Spotify 播放器" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe>`;
  }
  return `
    <div class="card soft">
      <p>這個連結沒辦法直接嵌在卡片裡，點下面打開來聽。</p>
    </div>
  `;
}

function renderUnwrap() {
  const { room, myGift, me, giftReply, isHost } = state.data;
  if (!me?.submitted) {
    app.innerHTML = `
      ${topbar()}
      <div class="card stack">
        <h2>這輪你沒有放禮物</h2>
        <p class="muted">抽籤已經開始。如果你是主持人，可以揭曉或把歌單留給大家。</p>
        ${isHost ? hostRevealCard() : ""}
      </div>
    `;
    return;
  }
  if (!myGift) {
    app.innerHTML = `${topbar()}<div class="card"><p>正在把你的禮物找出來…</p></div>`;
    return;
  }

  const giver = myGift.giverNickname
    ? `來自 ${escapeHtml(myGift.giverNickname)}`
    : "來自一位還不願透露名字的朋友";

  if (!myGift.unwrapped) {
    app.innerHTML = `
      ${topbar()}
      <div class="stack">
        <div class="card">
          <div class="kicker">你的禮物到了</div>
          <h2>先看看包裝，再拆開</h2>
          <p class="muted">${giver}</p>
        </div>
        <div class="gift-stage wrap-${escapeHtml(myGift.wrapStyle)}" id="giftStage">
          <div class="ribbon"></div>
          <div class="bow"></div>
          <div class="stage-copy">
            <span>${escapeHtml(myGift.listenTag || "找個舒服的時候聽")}</span>
            <strong>一份還沒拆的音樂禮物</strong>
          </div>
        </div>
        ${myGift.note ? `<div class="card"><p class="muted">小紙條</p><p class="note">${escapeHtml(myGift.note)}</p></div>` : ""}
        <button class="btn btn-primary" id="unwrapBtn">拆開禮物</button>
      </div>
    `;
    return;
  }

  const song = myGift.song;
  app.innerHTML = `
    ${topbar()}
    <div class="stack">
      <div class="gift-stage wrap-${escapeHtml(myGift.wrapStyle)} open">
        <div class="ribbon"></div>
        <div class="stage-copy">
          <span>${giver}</span>
          <strong>禮物拆開了</strong>
        </div>
      </div>
      <div class="card stack">
        <p class="muted">${escapeHtml(song.listenTag || myGift.listenTag || "現在就可以聽")}</p>
        <h2 class="song-title">${escapeHtml(song.title)}</h2>
        <p>${escapeHtml(song.artist || "未知歌手")}</p>
        ${song.kind === "link" && song.thumbUrl ? `<img class="thumb" src="${escapeHtml(song.thumbUrl)}" alt="" />` : ""}
        ${playerHtml(song)}
        <a class="btn btn-secondary" href="${escapeHtml(song.url)}" target="_blank" rel="noopener">在原本的頁面打開</a>
      </div>
      ${
        me.reaction || me.thankYou
          ? `<div class="card"><p class="muted">你的回信已送出</p><p><strong>${escapeHtml(me.reaction || "")}</strong></p><p class="note">${escapeHtml(me.thankYou || "")}</p></div>`
          : `<div class="card stack">
              <h3>回一封短信</h3>
              <div class="reactions">
                ${(state.data.options.reactions || [])
                  .map(
                    (item) =>
                      `<button type="button" class="tag ${state.draft.reaction === item ? "selected" : ""}" data-reaction="${escapeHtml(item)}">${escapeHtml(item)}</button>`
                  )
                  .join("")}
              </div>
              <label>想跟送禮的人說
                <textarea id="thankYou" maxlength="160" placeholder="謝謝你把這首送給我。">${escapeHtml(state.draft.thankYou)}</textarea>
              </label>
              <button class="btn btn-primary" id="reactBtn">送出回信</button>
            </div>`
      }
      ${
        giftReply
          ? `<div class="card">
              <h3>你送出的禮物有回音了</h3>
              <p>${escapeHtml(giftReply.receiverNickname)} 說：<strong>${escapeHtml(giftReply.reaction || "謝謝")}</strong></p>
              <p class="note">${escapeHtml(giftReply.thankYou || "")}</p>
            </div>`
          : `<p class="muted">對方拆開並回信後，你會在這裡看到。</p>`
      }
      ${isHost ? hostRevealCard() : ""}
      ${room.status === "revealed" ? `<button class="btn btn-forest" id="goRevealBtn">看本場交換歌單</button>` : ""}
    </div>
  `;
}

function hostRevealCard() {
  return `
    <div class="card stack">
      <h3>主持人</h3>
      <p class="muted">大家都拆得差不多，就可以揭曉誰送了哪一首。</p>
      <button class="btn btn-forest" id="revealBtn">揭曉送禮人</button>
    </div>
  `;
}

function renderReveal() {
  const { room, reveal = [], playlist = [], isHost } = state.data;
  app.innerHTML = `
    ${topbar()}
    <div class="stack">
      <div class="card">
        <div class="kicker">揭曉時刻</div>
        <h2>${escapeHtml(room.name)}</h2>
        <p class="muted">原來這些歌，是這樣繞了一圈送到彼此手上。</p>
      </div>
      <div class="playlist">
        ${reveal
          .map(
            (row) => `
          <div class="track">
            <strong>${escapeHtml(row.giver)} → ${escapeHtml(row.receiver)}</strong>
            <span>${escapeHtml(row.song?.title || "")} ${row.song?.artist ? "・ " + escapeHtml(row.song.artist) : ""}</span>
            ${row.reaction ? `<span class="muted">回信：${escapeHtml(row.reaction)}</span>` : ""}
          </div>`
          )
          .join("")}
      </div>
      <div class="card">
        <h3>本場交換歌單</h3>
      </div>
      <div class="playlist">
        ${playlist
          .map(
            (song) => `
          <div class="track">
            <strong>${escapeHtml(song.title)}</strong>
            <span>${escapeHtml(song.artist || "未知歌手")}</span>
            <span class="muted">由 ${escapeHtml(song.giver)} 送出</span>
            <a href="${escapeHtml(song.url)}" target="_blank" rel="noopener">打開這首歌</a>
          </div>`
          )
          .join("")}
      </div>
      <div class="card stack copy-card">
        <h3>把這場交換留一份</h3>
        <p class="muted">一鍵複製整份歌單（誰送給誰、歌名、連結、小紙條和回信），就能貼到 LINE 記事本保存。</p>
        <button class="btn btn-primary" id="copyPlaylistBtn">一鍵複製本場歌單</button>
        ${room.isPublicArchive === false ? "" : `<button class="btn btn-secondary" data-go="/archive">到交換紀念牆看看</button>`}
      </div>
      ${isHost ? `<p class="muted">這份歌單也可以截圖，或把房間連結再傳一次。</p>` : ""}
      <button class="btn btn-secondary" id="backGiftBtn">回到我的禮物</button>
    </div>
  `;
}

function archiveCard(item) {
  const date = formatTaipeiDate(item.revealedAt);
  const preview = (item.preview || [])
    .map(
      (song) =>
        `<li>🎵 ${escapeHtml(song.title)}${song.artist ? ` － ${escapeHtml(song.artist)}` : ""}</li>`
    )
    .join("");
  const more = item.giftCount > (item.preview || []).length
    ? `<li class="muted">…還有 ${item.giftCount - item.preview.length} 首</li>`
    : "";
  return `
    <a class="memory-card" href="${escapeHtml(item.url || `/r/${item.code}`)}" data-link>
      <div class="memory-head">
        <span class="kicker">${date ? `${escapeHtml(date)} 揭曉` : "已揭曉"}</span>
        <span class="pill">${Number(item.giftCount) || 0} 首歌</span>
      </div>
      <h3>${escapeHtml(item.title)}</h3>
      ${item.description ? `<p class="muted">${escapeHtml(item.description)}</p>` : ""}
      ${preview ? `<ul class="memory-songs">${preview}${more}</ul>` : ""}
      <span class="memory-link">回來看這場歌單 →</span>
    </a>
  `;
}

function renderArchive() {
  const items = state.archive;
  let body;
  if (items === null) {
    body = `<p class="boot">正在翻開紀念冊…</p>`;
  } else if (!items.length) {
    body = `
      <div class="card soft memory-empty">
        <div class="memory-empty-icon" aria-hidden="true">🎁</div>
        <h3>紀念牆還空空的</h3>
        <p class="muted">等第一場交換揭曉之後，歌單就會出現在這裡。現在就開一個房間，和朋友交換一首歌吧！</p>
        <button class="btn btn-primary" data-go="/new">開新房間</button>
      </div>`;
  } else {
    body = `<div class="memory-list">${items.map(archiveCard).join("")}</div>`;
  }
  app.innerHTML = `
    ${topbar()}
    <div class="stack">
      <div class="card">
        <div class="kicker">交換紀念牆</div>
        <h2>那些一起聽過的歌</h2>
        <p class="muted">每一場揭曉、而且選擇記進紀念牆的交換，都會留在這裡。點進去就能重新聽歌、看小紙條和回信。</p>
      </div>
      ${errorBox()}
      ${body}
      <button class="btn btn-ghost" data-go="/">回首頁</button>
    </div>
  `;
}

async function loadArchive() {
  try {
    const data = await api("/api/archive");
    state.archive = Array.isArray(data.items) ? data.items : [];
    state.error = "";
  } catch (err) {
    state.archive = [];
    state.error = err.message;
  }
  if (state.view === "archive") renderArchive();
}

function currentView() {
  if (!state.data) return state.view;
  const { room, me, isHost } = state.data;
  if (state.view === "created") return "created";
  if (state.view === "wrap") return "join";
  if (state.view === "reveal" && room.status === "revealed") return "reveal";
  if (room.status === "revealed" && state.view !== "gift") return "reveal";
  if (room.status !== "lobby") return "gift";
  if (!me && !isHost) return "join";
  if (me && !me.submitted) return "join";
  return "lobby";
}

function render() {
  const view = currentView();
  if (state.view === "home") return renderHome();
  if (state.view === "create") return renderCreate();
  if (state.view === "archive") return renderArchive();
  if (view === "created") return renderCreated();
  if (view === "join") return renderJoin();
  if (view === "lobby") return renderLobby();
  if (view === "reveal") return renderReveal();
  return renderUnwrap();
}

function isEditingThankYou(el = document.getElementById("thankYou")) {
  if (!el) return false;
  return document.activeElement === el || el.dataset.composing === "1";
}

function readDraftFromForm() {
  const nickname = document.getElementById("nickname");
  if (!nickname) return;
  state.draft.nickname = nickname.value;
  state.draft.songUrl = document.getElementById("songUrl")?.value || "";
  state.draft.songTitle = document.getElementById("songTitle")?.value || "";
  state.draft.songArtist = document.getElementById("songArtist")?.value || "";
  state.draft.customTag = document.getElementById("customTag")?.value || "";
  state.draft.note = document.getElementById("note")?.value || "";
}

function fillDraftFromMe() {
  const me = state.data?.me;
  if (!me) return;
  state.draft.nickname = me.nickname || state.draft.nickname;
  state.draft.songUrl = me.songUrl || state.draft.songUrl;
  state.draft.songTitle = me.songTitle || state.draft.songTitle;
  state.draft.songArtist = me.songArtist || state.draft.songArtist;
  state.draft.listenTag = me.listenTag || state.draft.listenTag;
  state.draft.wrapStyle = me.wrapStyle || state.draft.wrapStyle;
  state.draft.note = me.note || state.draft.note;
}

async function createRoom() {
  state.draft.roomName = document.getElementById("roomName").value;
  state.draft.roomDesc = document.getElementById("roomDesc").value;
  state.draft.anonymous = document.getElementById("anonymous").checked;
  const archiveBox = document.getElementById("publicArchive");
  if (archiveBox) state.draft.publicArchive = archiveBox.checked;
  state.busy = true;
  try {
    const data = await api("/api/rooms", {
      method: "POST",
      body: JSON.stringify({
        name: state.draft.roomName,
        description: state.draft.roomDesc,
        anonymous: state.draft.anonymous,
        publicArchive: state.draft.publicArchive,
      }),
    });
    const roomName = state.draft.roomName;
    state.draft = emptyDraft();
    state.draft.roomName = roomName;
    state.roomCode = data.room.code;
    state.hostToken = data.hostToken;
    saveSession(data.room.code, { hostToken: data.hostToken });
    state.data = {
      room: data.room,
      links: data.links,
      pile: [],
      isHost: true,
    };
    state.view = "created";
    history.replaceState({}, "", roomPath(data.room.code, { host: data.hostToken }));
    render();
  } catch (err) {
    state.error = err.message;
    render();
  } finally {
    state.busy = false;
  }
}

async function startDemo() {
  state.busy = true;
  try {
    const data = await api("/api/demo", { method: "POST", body: "{}" });
    state.draft = emptyDraft();
    state.roomCode = data.room.code;
    state.hostToken = data.hostToken;
    saveSession(data.room.code, { hostToken: data.hostToken });
    history.replaceState({}, "", roomPath(data.room.code, { host: data.hostToken }));
    state.view = "room";
    await refreshRoom();
    startPoll();
  } catch (err) {
    state.error = err.message;
    renderHome();
    toast(err.message);
  } finally {
    state.busy = false;
  }
}

async function previewSong() {
  readDraftFromForm();
  try {
    const data = await api("/api/preview", {
      method: "POST",
      body: JSON.stringify({ songUrl: state.draft.songUrl }),
    });
    if (data.meta?.title) state.draft.songTitle = data.meta.title;
    if (data.meta?.artist) state.draft.songArtist = data.meta.artist;
    if (data.media?.kind === "link") toast("這個連結會用卡片顯示，建議補上歌名");
    else toast("已帶入歌曲資訊");
    render();
  } catch (err) {
    toast(err.message);
  }
}

async function submitGift() {
  readDraftFromForm();
  const listenTag = state.draft.customTag.trim() || state.draft.listenTag;
  state.busy = true;
  try {
    const data = await api(`/api/rooms/${state.roomCode}/gift`, {
      method: "POST",
      body: JSON.stringify({
        participantToken: state.meToken,
        hostToken: state.hostToken,
        nickname: state.draft.nickname,
        songUrl: state.draft.songUrl,
        songTitle: state.draft.songTitle,
        songArtist: state.draft.songArtist,
        listenTag,
        wrapStyle: state.draft.wrapStyle,
        note: state.draft.note,
      }),
    });
    state.meToken = data.participantToken;
    saveSession(state.roomCode, { meToken: state.meToken, hostToken: state.hostToken });
    state.data = data.state;
    state.view = "lobby";
    history.replaceState(
      {},
      "",
      roomPath(state.roomCode, { host: state.hostToken, me: state.meToken })
    );
    toast("禮物已放進堆裡");
    render();
  } catch (err) {
    state.error = err.message;
    render();
  } finally {
    state.busy = false;
  }
}

async function matchRoom() {
  state.busy = true;
  try {
    state.data = await api(`/api/rooms/${state.roomCode}/match`, {
      method: "POST",
      body: JSON.stringify({
        hostToken: state.hostToken,
        participantToken: state.meToken,
      }),
    });
    state.view = "gift";
    render();
  } catch (err) {
    toast(err.message);
  } finally {
    state.busy = false;
  }
}

async function unwrapGift() {
  const stage = document.getElementById("giftStage");
  state.unwrapPlaying = true;
  stage?.classList.add("shake");
  await new Promise((resolve) => setTimeout(resolve, 560));
  try {
    state.data = await api(`/api/rooms/${state.roomCode}/unwrap`, {
      method: "POST",
      body: JSON.stringify({
        participantToken: state.meToken,
        hostToken: state.hostToken,
      }),
    });
    state.view = "gift";
    render();
  } catch (err) {
    toast(err.message);
  } finally {
    state.unwrapPlaying = false;
  }
}

async function sendReaction() {
  state.draft.thankYou = document.getElementById("thankYou")?.value || "";
  state.busy = true;
  try {
    state.data = await api(`/api/rooms/${state.roomCode}/react`, {
      method: "POST",
      body: JSON.stringify({
        participantToken: state.meToken,
        hostToken: state.hostToken,
        reaction: state.draft.reaction,
        thankYou: state.draft.thankYou,
      }),
    });
    toast("回信送出了");
    render();
  } catch (err) {
    toast(err.message);
  } finally {
    state.busy = false;
  }
}

async function revealRoom() {
  state.busy = true;
  try {
    state.data = await api(`/api/rooms/${state.roomCode}/reveal`, {
      method: "POST",
      body: JSON.stringify({
        hostToken: state.hostToken,
        participantToken: state.meToken,
      }),
    });
    state.view = "reveal";
    render();
  } catch (err) {
    toast(err.message);
  } finally {
    state.busy = false;
  }
}

app.addEventListener("compositionstart", (event) => {
  if (event.target?.id === "thankYou") event.target.dataset.composing = "1";
});

app.addEventListener("compositionend", (event) => {
  if (event.target?.id !== "thankYou") return;
  delete event.target.dataset.composing;
  state.draft.thankYou = event.target.value;
});

app.addEventListener("input", (event) => {
  if (event.target?.id === "thankYou") state.draft.thankYou = event.target.value;
});

app.addEventListener("click", async (event) => {
  const link = event.target.closest("[data-link]");
  if (link) {
    event.preventDefault();
    navigate(link.getAttribute("href"));
    return;
  }
  const go = event.target.closest("[data-go]");
  if (go) {
    navigate(go.getAttribute("data-go"));
    return;
  }
  const copy = event.target.closest("[data-copy]");
  if (copy) {
    copyText(copy.getAttribute("data-copy"));
    return;
  }
  const tag = event.target.closest("[data-tag]");
  if (tag) {
    readDraftFromForm();
    state.draft.listenTag = tag.getAttribute("data-tag");
    state.draft.customTag = "";
    render();
    return;
  }
  const style = event.target.closest("[data-style]");
  if (style) {
    readDraftFromForm();
    state.draft.wrapStyle = style.getAttribute("data-style");
    render();
    return;
  }
  const reaction = event.target.closest("[data-reaction]");
  if (reaction) {
    state.draft.reaction = reaction.getAttribute("data-reaction");
    state.draft.thankYou = document.getElementById("thankYou")?.value || "";
    render();
    return;
  }

  const id = event.target.id;
  if (id === "demoBtn") startDemo();
  if (id === "createBtn") createRoom();
  if (id === "previewBtn") previewSong();
  if (id === "submitGiftBtn") submitGift();
  if (id === "matchBtn") matchRoom();
  if (id === "unwrapBtn") unwrapGift();
  if (id === "reactBtn") sendReaction();
  if (id === "revealBtn") revealRoom();
  if (id === "goLobbyBtn" || id === "backGiftBtn") {
    state.view = id === "backGiftBtn" ? "gift" : "lobby";
    if (state.roomCode) {
      await refreshRoom();
      startPoll();
    }
  }
  if (id === "hostJoinBtn" || id === "wrapNowBtn" || id === "editGiftBtn") {
    if (state.roomCode && !state.data?.room?.name) await refreshRoom();
    fillDraftFromMe();
    state.view = "wrap";
    render();
  }
  if (id === "goRevealBtn") {
    state.view = "reveal";
    render();
  }
  if (id === "copyPlaylistBtn") copyPlaylist();
});

window.addEventListener("popstate", boot);

async function boot() {
  stopPoll();
  state.error = "";
  const path = location.pathname;
  if (path === "/" || path === "") {
    state.view = "home";
    state.data = null;
    state.roomCode = null;
    state.draft = emptyDraft();
    render();
    return;
  }
  if (path === "/new") {
    state.view = "create";
    state.data = null;
    state.roomCode = null;
    render();
    return;
  }
  if (path === "/archive" || path === "/archive/") {
    state.view = "archive";
    state.data = null;
    state.roomCode = null;
    state.archive = null;
    renderArchive();
    await loadArchive();
    return;
  }
  const match = path.match(/^\/r\/([A-Za-z0-9]+)$/);
  if (!match) {
    navigate("/");
    return;
  }
  const code = match[1].toUpperCase();
  if (state.roomCode && state.roomCode !== code) {
    state.draft = emptyDraft();
  }
  const saved = loadSession(code);
  const query = qs();
  state.roomCode = code;
  state.hostToken = query.get("host") || saved.hostToken;
  state.meToken = query.get("me") || saved.meToken;
  if (state.hostToken || state.meToken) {
    saveSession(code, { hostToken: state.hostToken, meToken: state.meToken });
  }
  state.view = "room";
  try {
    await refreshRoom();
    fillDraftFromMe();
    startPoll();
  } catch (err) {
    app.innerHTML = `${topbar()}<div class="card"><p class="error">${escapeHtml(err.message)}</p><button class="btn btn-secondary" data-go="/">回首頁</button></div>`;
  }
}

boot();
