// 揭曉後「一鍵複製本場歌單」用的純文字整理。
// 這個檔案同時給瀏覽器（public/app.js）與測試（tests/）使用，不能碰 DOM。

export function formatTaipeiDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  return `${get("year")}/${get("month")}/${get("day")}`;
}

/**
 * 產生可以貼到 LINE 的本場歌單文字。
 * data: /api/rooms/:code 回傳的內容（需要 room、reveal）。
 * roomUrl: 房間網址（不要帶主持人或個人 token）。
 */
export function buildPlaylistText(data, roomUrl = "") {
  const room = data?.room || {};
  const rows = Array.isArray(data?.reveal) ? data.reveal : [];
  const lines = [`🎁 音樂交換禮物｜${room.name || "本場交換"}`];
  const date = formatTaipeiDate(room.revealedAt);
  if (date) lines.push(`揭曉日期：${date}`);
  if (roomUrl) lines.push(`房間連結：${roomUrl}`);
  lines.push("");

  rows.forEach((row, index) => {
    const song = row.song || {};
    lines.push(`${index + 1}. ${row.giver || "神秘朋友"} → ${row.receiver || ""}`);
    const title = song.title || "未命名的歌";
    lines.push(`　🎵 ${title}${song.artist ? ` － ${song.artist}` : ""}`);
    if (song.url) lines.push(`　🔗 ${song.url}`);
    if (song.note) lines.push(`　💌 小紙條：${song.note}`);
    const reply = [row.reaction, row.thankYou].filter(Boolean).join("｜");
    if (reply) lines.push(`　💬 回信：${reply}`);
    lines.push("");
  });

  lines.push(`共 ${rows.length} 首歌，謝謝大家一起交換 🎶`);
  return lines.join("\n");
}
