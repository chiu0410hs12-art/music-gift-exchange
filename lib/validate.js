export const WRAP_STYLES = [
  "crimson",
  "forest",
  "kraft",
  "midnight",
  "blush",
  "cassette",
];

export const LISTEN_TAGS = [
  "晚上關燈戴耳機",
  "通勤散步",
  "工作配樂",
  "微醺夜晚",
  "下雨天走路",
  "睡前慢慢聽",
];

export const REACTIONS = ["愛了", "正中紅心", "很有畫面感", "收藏進歌單"];

export function cleanText(value, max) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function cleanMultiline(value, max) {
  return String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim()
    .slice(0, max);
}

export function requireNickname(value) {
  const nickname = cleanText(value, 16);
  if (!nickname) {
    const err = new Error("請先寫下你的暱稱");
    err.status = 400;
    throw err;
  }
  return nickname;
}

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
