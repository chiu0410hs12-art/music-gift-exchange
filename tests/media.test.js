import test from "node:test";
import assert from "node:assert/strict";
import { parseMediaUrl } from "../lib/media.js";
import { derange, isDerangement } from "../lib/match.js";

test("parses YouTube watch, short, and music links", () => {
  assert.equal(parseMediaUrl("https://www.youtube.com/watch?v=YQHsXMglC9A").id, "YQHsXMglC9A");
  assert.equal(parseMediaUrl("https://youtu.be/hT_nvWreIhg").kind, "youtube");
  assert.equal(parseMediaUrl("https://music.youtube.com/watch?v=YQHsXMglC9A").kind, "youtube");
});

test("parses Spotify track links including locale paths", () => {
  const a = parseMediaUrl("https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b");
  const b = parseMediaUrl("https://open.spotify.com/intl-zh-TW/track/0VjIjW4GlUZAMYd2vXMi3b?si=abc");
  assert.equal(a.kind, "spotify");
  assert.equal(b.id, "0VjIjW4GlUZAMYd2vXMi3b");
  assert.match(a.embedUrl, /embed\/track\/0VjIjW4GlUZAMYd2vXMi3b/);
});

test("falls back to a link card for other URLs", () => {
  const parsed = parseMediaUrl("https://example.com/song");
  assert.equal(parsed.kind, "link");
});

test("derangement never assigns anyone their own gift", () => {
  for (let n = 2; n <= 8; n += 1) {
    const ids = Array.from({ length: n }, (_, i) => `p${i}`);
    for (let i = 0; i < 40; i += 1) {
      const assignment = derange(ids);
      assert.equal(isDerangement(assignment, ids), true);
    }
  }
});
