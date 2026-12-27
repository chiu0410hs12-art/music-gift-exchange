import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const port = 3471;
const debugPort = 9341;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "music-gift-reply-"));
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

function chromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes("/") && fs.existsSync(candidate)) return candidate;
  }
  return candidates.find((candidate) => !candidate.includes("/")) || null;
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (!msg.id || !this.pending.has(msg.id)) return;
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  async eval(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `${result.exceptionDetails.text} ${JSON.stringify(result.exceptionDetails.exception || {})}`
      );
    }
    return result.result.value;
  }
}

async function waitForDebug() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await wait(100);
  }
  throw new Error("chrome debug port not ready");
}

async function openRoomPage(url) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-reply-"));
  const chrome = spawn(
    chromeBinary(),
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userData}`,
      "--window-size=390,844",
      "about:blank",
    ],
    { stdio: "pipe" }
  );

  await waitForDebug();
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = targets.find((item) => item.type === "page") || targets[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });
  const cdp = new Cdp(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
  });
  await cdp.send("Page.navigate", { url });
  await wait(800);
  return { chrome, ws, cdp };
}

test("reply textarea keeps focus and draft across quiet room polls", async (t) => {
  if (!chromeBinary()) {
    t.skip("Chrome is not available for the reply-focus regression test");
    return;
  }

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
      name: "回信鍵盤",
      description: "測試",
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
      hostToken,
    }),
  });
  const bob = await json(`/api/rooms/${code}/gift`, {
    method: "POST",
    body: JSON.stringify({
      nickname: "Bob",
      songUrl: "https://www.youtube.com/watch?v=hT_nvWreIhg",
      songTitle: "Song",
      songArtist: "Artist",
      listenTag: "通勤散步",
      wrapStyle: "crimson",
      note: "走路聽",
    }),
  });
  assert.equal(alice.res.status, 200);
  assert.equal(bob.res.status, 200);

  const matched = await json(`/api/rooms/${code}/match`, {
    method: "POST",
    body: JSON.stringify({ hostToken, participantToken: alice.data.participantToken }),
  });
  assert.equal(matched.res.status, 200);

  const opened = await json(`/api/rooms/${code}/unwrap`, {
    method: "POST",
    body: JSON.stringify({
      participantToken: alice.data.participantToken,
      hostToken,
    }),
  });
  assert.equal(opened.res.status, 200);

  const pageUrl = `${base}/r/${code}?host=${hostToken}&me=${alice.data.participantToken}`;
  const session = await openRoomPage(pageUrl);
  t.after(() => {
    session.ws.close();
    session.chrome.kill("SIGTERM");
  });

  const before = await session.cdp.eval(`
    (() => {
      const el = document.getElementById("thankYou");
      if (!el) return { found: false, text: document.getElementById("app")?.innerText?.slice(0, 300) };
      el.focus();
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "ㄎ" }));
      el.value = "ㄎ";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dataset.marker = "keep-me";
      window.__thankYouNode = el;
      return {
        found: true,
        focused: document.activeElement === el,
        value: el.value,
        composing: el.dataset.composing || "",
      };
    })()
  `);
  assert.equal(before.found, true, before.text || "reply textarea missing");
  assert.equal(before.focused, true);
  assert.equal(before.value, "ㄎ");

  await wait(3200);

  const after = await session.cdp.eval(`
    (() => {
      const el = document.getElementById("thankYou");
      return {
        found: Boolean(el),
        sameNode: el === window.__thankYouNode,
        focused: document.activeElement === el,
        value: el ? el.value : null,
        marker: el ? el.dataset.marker || null : null,
        composing: el ? el.dataset.composing || "" : "",
      };
    })()
  `);

  assert.equal(after.found, true);
  assert.equal(after.sameNode, true);
  assert.equal(after.focused, true);
  assert.equal(after.value, "ㄎ");
  assert.equal(after.marker, "keep-me");
  assert.equal(after.composing, "1");

  const blurred = await session.cdp.eval(`
    (() => {
      const el = document.getElementById("thankYou");
      el.dataset.composing = "";
      el.blur();
      el.value = "ㄌ";
      window.__thankYouNode = el;
      return {
        focused: document.activeElement === el,
        value: el.value,
      };
    })()
  `);
  assert.equal(blurred.focused, false);
  assert.equal(blurred.value, "ㄌ");

  await wait(3200);

  const afterBlur = await session.cdp.eval(`
    (() => {
      const el = document.getElementById("thankYou");
      return {
        found: Boolean(el),
        sameNode: el === window.__thankYouNode,
        value: el ? el.value : null,
        marker: el ? el.dataset.marker || null : null,
      };
    })()
  `);
  assert.equal(afterBlur.found, true);
  assert.equal(afterBlur.sameNode, true);
  assert.equal(afterBlur.value, "ㄌ");
  assert.equal(afterBlur.marker, "keep-me");
});

test("HTML cache-busts app.js and styles.css", async (t) => {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.resolve("."),
    env: { ...process.env, DATABASE_URL: "", PORT: "3472", DATA_DIR: dataDir },
    stdio: "pipe",
  });
  t.after(() => {
    child.kill("SIGTERM");
  });

  const cacheBase = "http://127.0.0.1:3472";
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${cacheBase}/api/health`);
      if (res.ok) break;
    } catch {
      // retry
    }
    await wait(100);
    if (i === 39) throw new Error("server did not start");
  }

  const home = await fetch(`${cacheBase}/`);
  const html = await home.text();
  assert.equal(home.status, 200);
  assert.match(html, /\/app\.js\?v=[a-f0-9]{12}/);
  assert.match(html, /\/styles\.css\?v=[a-f0-9]{12}/);
  assert.doesNotMatch(html, /src="\/app\.js"/);
  assert.doesNotMatch(html, /href="\/styles\.css"/);

  const roomPage = await fetch(`${cacheBase}/r/ABCDEF`);
  assert.match(await roomPage.text(), /\/app\.js\?v=[a-f0-9]{12}/);

  const script = await fetch(`${cacheBase}/app.js`);
  const scriptText = await script.text();
  assert.match(script.headers.get("cache-control") || "", /no-store/);
  assert.match(scriptText, /from "\.\/playlist-text\.js\?v=[a-f0-9]{12}"/);

  const css = await fetch(`${cacheBase}/styles.css`);
  assert.match(css.headers.get("cache-control") || "", /no-store/);
});
