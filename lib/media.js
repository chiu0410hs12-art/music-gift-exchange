const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;

function hostnameOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

export function parseMediaUrl(raw) {
  const input = String(raw || "").trim();
  if (!input) return { kind: "empty" };

  let url;
  try {
    url = new URL(input);
  } catch {
    return { kind: "invalid" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { kind: "invalid" };
  }

  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  const href = url.toString();

  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0];
    if (YT_ID.test(id)) return youtubeResult(id, href);
  }

  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtube-nocookie.com"
  ) {
    const v = url.searchParams.get("v");
    if (v && YT_ID.test(v)) return youtubeResult(v, href);

    const parts = url.pathname.split("/").filter(Boolean);
    const marker = parts.findIndex((p) =>
      ["embed", "shorts", "live", "v"].includes(p)
    );
    if (marker >= 0 && parts[marker + 1] && YT_ID.test(parts[marker + 1])) {
      return youtubeResult(parts[marker + 1], href);
    }
  }

  if (host === "open.spotify.com" || host === "spotify.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    const trackAt = parts.findIndex((p) => p === "track");
    if (trackAt >= 0 && parts[trackAt + 1] && SPOTIFY_ID.test(parts[trackAt + 1])) {
      const id = parts[trackAt + 1];
      return {
        kind: "spotify",
        id,
        url: href,
        embedUrl: `https://open.spotify.com/embed/track/${id}?utm_source=generator`,
        watchUrl: `https://open.spotify.com/track/${id}`,
      };
    }
  }

  return {
    kind: "link",
    url: href,
    host: hostnameOf(href),
  };
}

function youtubeResult(id, href) {
  return {
    kind: "youtube",
    id,
    url: href,
    embedUrl: `https://www.youtube.com/embed/${id}`,
    watchUrl: `https://www.youtube.com/watch?v=${id}`,
    thumbUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
}

export async function resolveSpotifyShortLink(raw) {
  const parsed = parseMediaUrl(raw);
  if (parsed.kind !== "link") return parsed;
  const host = hostnameOf(raw);
  if (host !== "spotify.link" && host !== "spotify.app.link") return parsed;

  try {
    const res = await fetch(raw, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(5000),
    });
    return parseMediaUrl(res.url || raw);
  } catch {
    return parsed;
  }
}

async function fetchSpotifyArtist(watchUrl) {
  try {
    const res = await fetch(watchUrl, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return "";
    const html = await res.text();
    const og = html.match(/property="og:description" content="([^"]+)"/);
    if (og?.[1]) {
      const artist = og[1].split("·")[0].trim();
      if (artist) return artist.replace(/&amp;/g, "&");
    }
    const title = html.match(/<title>(.*?)<\/title>/);
    if (title?.[1]) {
      const match = title[1].match(/by ([^|]+)/i);
      if (match?.[1]) return match[1].trim();
    }
    return "";
  } catch {
    return "";
  }
}

export async function fetchOEmbed(media) {
  if (!media || (media.kind !== "youtube" && media.kind !== "spotify")) {
    return null;
  }
  const endpoint =
    media.kind === "youtube"
      ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(media.watchUrl)}`
      : `https://open.spotify.com/oembed?url=${encodeURIComponent(media.watchUrl)}`;
  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    let artist = data.author_name || "";
    if (!artist && media.kind === "spotify") {
      artist = await fetchSpotifyArtist(media.watchUrl);
    }
    return {
      title: data.title || "",
      artist,
      thumbUrl: data.thumbnail_url || media.thumbUrl || "",
    };
  } catch {
    return null;
  }
}
