// @ts-check
// Kino plugin: Torrentio — movies, series and anime from torrent sources.
// Debrid service configured → direct HTTPS streams via Torrentio.
// No debrid → magnet streams routed to Torcino (com.kino.torcino).
//
// Declared host: torrentio.strem.fun (all API calls go here).
// The TMDB catalog (home/search/browse) goes through kino.tmdb — no host entry needed.

// kino.meta and kino.tmdb are available from Kino 0.9.53; apiVersion 11 requires 0.9.66, so both are always present.
// Guard checks are here to satisfy the SDK validator.
if (typeof kino.meta !== "function") throw kino.error("unavailable", "kino.meta not available");
if (typeof kino.tmdb !== "function") throw kino.error("unavailable", "kino.tmdb not available");

const TORRENTIO = "https://torrentio.strem.fun";
const TMDB_IMG = "https://image.tmdb.org/t/p/";

// Torrentio URL param name per debrid provider key
const DEBRID_PARAM = {
  realdebrid: "RealDebrid",
  alldebrid: "AllDebrid",
  premiumize: "Premiumize",
  debridlink: "DebridLink",
  torbox: "TorBox",
  offcloud: "Offcloud",
};

const TRACKERS = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://9.rarbg.com:2810/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://explodie.org:6969/announce",
];

// ---- i18n ----

const STRINGS = {
  es: {
    unavailable: "El servicio no está disponible en este momento.",
    noStreams: "No se encontraron fuentes para este título.",
    noMeta: "No se encontró información de este título.",
    trendingMovies: "Películas populares",
    trendingSeries: "Series populares",
    cacheCleared: "Caché de IDs vaciada.",
  },
  en: {
    unavailable: "The service is not available right now.",
    noStreams: "No streams found for this title.",
    noMeta: "No metadata found for this title.",
    trendingMovies: "Trending movies",
    trendingSeries: "Trending series",
    cacheCleared: "ID cache cleared.",
  },
};

function t(key) {
  const lang = (kino.lang || "es").startsWith("en") ? "en" : "es";
  return (STRINGS[lang] || STRINGS.es)[key] || key;
}

// ---- Torrentio config string ----

function buildConfig() {
  const parts = [];
  const providers = String(kino.config.get("providers") || "").trim();
  if (providers) parts.push("providers=" + providers);
  const sort = String(kino.config.get("sort") || "qualitysize");
  parts.push("sort=" + sort);
  const qf = String(kino.config.get("qualityFilter") || "all");
  if (qf && qf !== "all") parts.push("qualityFilter=" + qf);
  const provider = String(kino.config.get("debridProvider") || "none");
  const apiKey = String(kino.config.get("debridApiKey") || "").trim();
  if (provider !== "none" && apiKey && DEBRID_PARAM[provider]) {
    parts.push("debridOptions=" + provider);
    parts.push(DEBRID_PARAM[provider] + "=" + encodeURIComponent(apiKey));
  }
  return parts.join("&");
}

// ---- Torrentio API ----

// type: "movie" | "series" | "anime"
// id: "tt1234567" | "tt1234567:1:5" (episode) | "kitsu:1376:5" (anime episode)
async function fetchStreams(type, id) {
  const config = buildConfig();
  const seg = config ? config + "/" : "";
  const url = `${TORRENTIO}/${seg}stream/${type}/${id}.json`;
  const r = await kino.fetch(url, { timeoutMs: 30000 });
  if (!r.ok) {
    throw kino.error("unavailable", `Torrentio answered ${r.status} for ${type}/${id}`, {
      userMessage: t("unavailable"),
    });
  }
  let body;
  try {
    body = r.json();
  } catch {
    throw kino.error("unavailable", "Torrentio returned invalid JSON", { userMessage: t("unavailable") });
  }
  return Array.isArray(body?.streams) ? body.streams : [];
}

// Parse one Torrentio stream object into useful fields
function parseStream(s) {
  // name format: "Torrentio\n4K HEVC" or "[RD+] Torrentio\n1080p HEVC"
  const nameLines = String(s.name || "").split("\n");
  const quality = (nameLines[1] || nameLines[0] || "").trim();

  // description format: "[YTS] Movie.Title...\n👤 1500 💾 55 GB ⚙️ torrentio"
  const descLines = String(s.description || "").split("\n");
  const infoLine = descLines[1] || "";
  const seeds = /👤\s*(\d+)/.exec(infoLine)?.[1] ?? "";
  const size = /💾\s*([\d.]+ (?:GB|MB))/.exec(infoLine)?.[1] ?? "";
  const providerTag = /⚙️\s*(\S+)/.exec(infoLine)?.[1] ?? "";

  const isHttp = typeof s.url === "string" && /^https?:\/\//.test(s.url);
  const infoHash = typeof s.infoHash === "string" && /^[0-9a-fA-F]{40}$/.test(s.infoHash)
    ? s.infoHash.toLowerCase()
    : null;
  const fileIdx = typeof s.fileIdx === "number" ? s.fileIdx : 0;
  const filename = typeof s.behaviorHints?.filename === "string" ? s.behaviorHints.filename : null;

  // Build a short readable label for the Kino server menu
  const parts = [];
  if (providerTag) parts.push(providerTag[0].toUpperCase() + providerTag.slice(1));
  if (quality) parts.push(quality);
  if (size) parts.push(size);
  if (seeds && !isHttp) parts.push(seeds + " seeds");
  const label = parts.join(" · ").slice(0, 48) || "Stream";

  return { isHttp, infoHash, fileIdx, filename, url: isHttp ? s.url : null, label, quality };
}

function buildMagnet(infoHash, filename, fileIdx) {
  let m = "magnet:?xt=urn:btih:" + infoHash;
  if (filename) m += "&dn=" + encodeURIComponent(filename);
  if (fileIdx > 0) m += "&so=" + fileIdx;
  for (const tr of TRACKERS) m += "&tr=" + encodeURIComponent(tr);
  return m;
}

// ---- TMDB catalog helpers ----

function itemFromTmdb(raw, kind) {
  const isMovie = kind === "movie";
  const tmdbId = raw.id;
  return {
    id: (isMovie ? "m" : "s") + tmdbId,
    ref: (isMovie ? "m:" : "s:") + tmdbId,
    title: String(raw.title || raw.name || ""),
    kind: isMovie ? "movie" : "series",
    year: (raw.release_date || raw.first_air_date || "").slice(0, 4) || undefined,
    poster: raw.poster_path ? TMDB_IMG + "w500" + raw.poster_path : undefined,
    backdrop: raw.backdrop_path ? TMDB_IMG + "w1280" + raw.backdrop_path : undefined,
    overview: raw.overview || undefined,
    rating: raw.vote_average > 0 ? Math.round(raw.vote_average * 10) / 10 : undefined,
    ids: { tmdb: tmdbId },
  };
}

// Resolve a TMDB ID to an IMDB ID, cached 30 days in storage
async function imdbFor(tmdbId, type) {
  const key = "imdb:" + type + ":" + tmdbId;
  const hit = kino.storage.get(key);
  if (hit) return hit;
  const meta = await kino.meta({ type, ids: { tmdb: Number(tmdbId) } });
  const imdb = meta?.ids?.imdb ?? null;
  if (imdb) kino.storage.set(key, imdb, { ttlMs: 30 * 24 * 60 * 60 * 1000 });
  return imdb;
}

// ---- home ----

export async function home() {
  const [movies, tv] = await Promise.all([
    kino.tmdb("/trending/movie/week"),
    kino.tmdb("/trending/tv/week"),
  ]);
  return [
    {
      id: "trending-movies",
      title: t("trendingMovies"),
      genre: "peliculas",
      ref: "popular:movie",
      items: (movies?.results || []).slice(0, 20).map((r) => itemFromTmdb(r, "movie")),
    },
    {
      id: "trending-series",
      title: t("trendingSeries"),
      genre: "series",
      ref: "popular:tv",
      items: (tv?.results || []).slice(0, 20).map((r) => itemFromTmdb(r, "tv")),
    },
  ];
}

// ---- search ----

export async function search(query) {
  if (!String(query.q || "").trim()) return [];
  const type = query.type;

  if (type === "series") {
    const res = await kino.tmdb("/search/tv", { query: query.q });
    const items = (res?.results || []).map((r) => itemFromTmdb(r, "tv"));
    return kino.rank.filterRelevant(items, [query.q, query.originalTitle, ...query.altTitles].filter(Boolean));
  }

  if (type === "movie" || type === "anime") {
    const res = await kino.tmdb("/search/movie", { query: query.q });
    const items = (res?.results || []).map((r) => itemFromTmdb(r, "movie"));
    return kino.rank.filterRelevant(items, [query.q, query.originalTitle, ...query.altTitles].filter(Boolean));
  }

  // type === "any" or "music"/"podcast" (ignore audio): search both
  const [movies, tv] = await Promise.all([
    kino.tmdb("/search/movie", { query: query.q }),
    kino.tmdb("/search/tv", { query: query.q }),
  ]);
  const all = [
    ...(movies?.results || []).map((r) => itemFromTmdb(r, "movie")),
    ...(tv?.results || []).map((r) => itemFromTmdb(r, "tv")),
  ];
  const queries = [query.q, query.originalTitle, ...query.altTitles].filter(Boolean);
  return kino.rank.sortBySimilarity(all, queries);
}

// ---- browse ----

export async function browse(ref, cursor) {
  const page = cursor ? Number(cursor) : 1;
  let res, kind;

  if (ref.startsWith("popular:")) {
    kind = ref.slice(8); // "movie" or "tv"
    res = await kino.tmdb(kind === "tv" ? "/tv/popular" : "/movie/popular", { page });
  } else if (ref.startsWith("genre:")) {
    const parts = ref.split(":");
    kind = parts[1]; // "movie" or "tv"
    const genreId = parts[2];
    res = await kino.tmdb(kind === "tv" ? "/discover/tv" : "/discover/movie", {
      with_genres: genreId,
      sort_by: "popularity.desc",
      page,
    });
  } else {
    return { items: [] };
  }

  const items = (res?.results || []).map((r) => itemFromTmdb(r, kind));
  const next = res?.page < res?.total_pages ? String(page + 1) : undefined;
  return { items, next };
}

// ---- categories ----

export async function categories() {
  const [mg, tg] = await Promise.all([
    kino.tmdb("/genre/movie/list"),
    kino.tmdb("/genre/tv/list"),
  ]);
  const cats = [];
  for (const g of (mg?.genres || []).slice(0, 12)) {
    cats.push({ id: "gm" + g.id, title: g.name, ref: "genre:movie:" + g.id });
  }
  for (const g of (tg?.genres || []).slice(0, 8)) {
    cats.push({ id: "gt" + g.id, title: g.name + " (series)", ref: "genre:tv:" + g.id });
  }
  return cats.slice(0, 24);
}

// ---- episodes ----

export async function episodes(ref) {
  // ref: "s:{tmdbId}"
  const tmdbId = ref.startsWith("s:") ? ref.slice(2) : ref;
  const meta = await kino.meta({ type: "series", ids: { tmdb: Number(tmdbId) } });
  if (!meta) throw kino.error("not_found", "series not found: tmdb " + tmdbId, { userMessage: t("noMeta") });

  const imdbId = meta.ids?.imdb;
  if (!imdbId) throw kino.error("not_found", "no IMDB id for series tmdb:" + tmdbId, { userMessage: t("noMeta") });

  // Cache IMDB ID for fast resolve later
  kino.storage.set("imdb:series:" + tmdbId, imdbId, { ttlMs: 30 * 24 * 60 * 60 * 1000 });

  return {
    series: {
      title: meta.title,
      poster: meta.poster,
      backdrop: meta.backdrop,
      overview: meta.overview,
      genres: meta.genres,
      year: meta.year,
      ids: meta.ids,
      runtimeMinutes: meta.runtimeMinutes,
    },
    episodes: (meta.episodes || []).map((ep) => ({
      season: ep.season,
      number: ep.number,
      // Embed IMDB ID in the ref so resolve() doesn't need kino.meta again
      ref: "ep:" + imdbId + ":" + ep.season + ":" + ep.number,
      title: ep.title,
      still: ep.still,
      overview: ep.overview,
      airDate: ep.airDate,
    })),
  };
}

// ---- resolve ----

export async function resolve(ref) {
  // Lazy magnet alternative: "torcino:{infoHash}:{fileIdx}"
  // Called when the user picks a magnet alternative from the server menu.
  if (ref.startsWith("torcino:")) {
    const parts = ref.split(":");
    const infoHash = parts[1];
    const fileIdx = parseInt(parts[2] || "0", 10);
    if (!/^[0-9a-f]{40}$/.test(infoHash)) throw kino.error("not_found", "invalid torcino ref");
    const magnet = buildMagnet(infoHash, undefined, fileIdx);
    return { external: { protocol: "magnet", ref: magnet, resolver: "com.kino.torcino" } };
  }

  // Determine the Torrentio stream type and id
  let torType, torId;

  if (ref.startsWith("ep:")) {
    // ep:{imdbId}:{season}:{episode}
    const [, imdbId, season, episode] = ref.split(":");
    torType = "series";
    torId = imdbId + ":" + season + ":" + episode;
  } else if (ref.startsWith("m:")) {
    // m:{tmdbId} — movie
    const tmdbId = ref.slice(2);
    const imdbId = await imdbFor(tmdbId, "movie");
    if (!imdbId) throw kino.error("not_found", "no IMDB id for movie tmdb:" + tmdbId, { userMessage: t("noMeta") });
    torType = "movie";
    torId = imdbId;
  } else if (ref.startsWith("s:")) {
    // s:{tmdbId} — series root (resolve without episodes, rare)
    const tmdbId = ref.slice(2);
    const imdbId = await imdbFor(tmdbId, "series");
    if (!imdbId) throw kino.error("not_found", "no IMDB id for series tmdb:" + tmdbId, { userMessage: t("noMeta") });
    torType = "series";
    torId = imdbId;
  } else {
    throw kino.error("not_found", "unknown ref: " + ref.slice(0, 40));
  }

  const rawStreams = await fetchStreams(torType, torId);
  if (!rawStreams.length) {
    throw kino.error("not_found", "Torrentio returned 0 streams for " + torType + "/" + torId, {
      userMessage: t("noStreams"),
    });
  }

  const streams = rawStreams.map(parseStream);
  const httpStreams = streams.filter((s) => s.isHttp);
  const magnetStreams = streams.filter((s) => s.infoHash);

  // Prefer direct HTTP streams (debrid-resolved)
  if (httpStreams.length) {
    const [main, ...rest] = httpStreams;
    const alts = [
      // Other debrid streams as direct alternatives
      ...rest.slice(0, 5).map((s) => ({ url: s.url, label: s.label })),
      // Top magnet streams as lazy alternatives routed to Torcino
      ...magnetStreams.slice(0, 2).map((s) => ({
        ref: "torcino:" + s.infoHash + ":" + s.fileIdx,
        label: "Torcino · " + (s.quality || "Torrent"),
      })),
    ].slice(0, 8);

    return {
      url: main.url,
      label: main.label,
      ...(alts.length ? { alternatives: alts } : {}),
    };
  }

  // No direct URLs — route best magnet to Torcino
  if (magnetStreams.length) {
    const best = magnetStreams[0];
    const magnet = buildMagnet(best.infoHash, best.filename, best.fileIdx);
    return {
      external: { protocol: "magnet", ref: magnet, resolver: "com.kino.torcino" },
    };
  }

  throw kino.error("not_found", "no playable streams for " + torType + "/" + torId, {
    userMessage: t("noStreams"),
  });
}

// ---- settings actions ----

export async function action(key) {
  if (key === "clearCache") {
    for (const k of kino.storage.keys()) {
      if (k.startsWith("imdb:")) kino.storage.remove(k);
    }
    return { message: t("cacheCleared") };
  }
}

// ---- settings validation ----

export async function validateSettings(values) {
  const provider = String(values.debridProvider || "none");
  const apiKey = String(values.debridApiKey || "").trim();
  if (provider !== "none" && !apiKey) {
    return { debridApiKey: "Ingresa la clave de API de tu proveedor debrid." };
  }
  return null;
}
