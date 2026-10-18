// node --test test/plugin.test.mjs
// Offline: a fake Torrentio and a stub of the `kino` object. Checks what the plugin hands to Torcino and how it asks Torrentio.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateManifest } from "../sdk/contract.mjs";

const calls = [];
let config = {};
let respond = () => ({ streams: [] });
const tmdbCalls = [];
let tmdbImpl = async () => ({ results: [] });
globalThis.kino = {
  lang: "es",
  config: { get: (k) => config[k] },
  fetch: async (url) => { calls.push(url); const body = respond(url); return { ok: true, status: 200, json: () => body }; },
  storage: { get: () => null, set() {}, keys: () => [], remove() {} },
  tmdb: async (path, params) => { tmdbCalls.push({ path, params }); return tmdbImpl(path, params); }, meta: async () => null, rank: {},
  error: (code, message, opts = {}) => Object.assign(new Error(message), { code, ...opts }),
};
const plugin = await import("../plugin.js");

beforeEach(() => { calls.length = 0; tmdbCalls.length = 0; config = {}; respond = () => ({ streams: [] }); tmdbImpl = async () => ({ results: [] }); });

const hash = (n) => String(n).padStart(40, "a");
/** A Torrentio stream: `name` "Torrentio\n<quality>", `title` "<torrent>\n<file>\n👤 seeds 💾 size ⚙️ provider". */
const stream = (n, { q = "1080p", seeds = 50, size = "2.0 GB", fileIdx, sources } = {}) => ({
  name: "Torrentio\n" + q,
  title: `Movie.${q}.x265-GRP\nMovie.${q}.mkv\n👤 ${seeds} 💾 ${size} ⚙️ YTS`,
  infoHash: hash(n),
  ...(fileIdx !== undefined ? { fileIdx } : {}),
  ...(sources ? { sources } : {}),
  behaviorHints: { filename: `Movie.${q}.mkv` },
});

const manifest = JSON.parse(readFileSync(new URL("../kino-plugin.json", import.meta.url), "utf8"));

test("the manifest is valid for Kino and names Torcino and its release APK", () => {
  const out = validateManifest(readFileSync(new URL("../kino-plugin.json", import.meta.url), "utf8"));
  assert.ok(!out.errors?.length, JSON.stringify(out.errors));
  assert.equal(manifest.externalResolver.package, "com.kino.torcino");
  assert.match(manifest.externalResolver.apk.url, /^https:\/\/github\.com\/torcino\/torcino\/releases\/download\/v[\d.]+\/torcino-[\d.]+-universal\.apk$/);
  assert.match(manifest.externalResolver.apk.sha256, /^[0-9a-f]{64}$/);
  assert.equal(manifest.settings.find((s) => s.key === "debridApiKey").type, "password");
});

test("Torrentio gets its options separated by | and a minimum quality as the list of what to exclude", async () => {
  config = { providers: "yts, eztv", sort: "seeders", qualityFilter: "1080p" };
  respond = () => ({ streams: [stream(1)] });
  await plugin.resolve("ep:tt0903747:1:1");
  assert.equal(calls[0], "https://torrentio.strem.fun/providers=yts,eztv|sort=seeders|qualityfilter=720p,480p,other,scr,cam,unknown/stream/series/tt0903747:1:1.json");
});

test("the debrid key rides URL-encoded, and only cached links are asked for", async () => {
  config = { debridProvider: "realdebrid", debridApiKey: "AB/C+1" };
  respond = () => ({ streams: [{ name: "[RD+] Torrentio\n1080p", title: "x\ny\n👤 5 💾 1 GB ⚙️ YTS", url: "https://torrentio.strem.fun/resolve/realdebrid/k/h/null/0/f.mkv" }] });
  const a = await plugin.resolve("ep:tt1:1:1");
  assert.match(calls[0], /\|debridoptions=nodownloadlinks\|realdebrid=AB%2FC%2B1\/stream\//);
  assert.equal(a.url, "https://torrentio.strem.fun/resolve/realdebrid/k/h/null/0/f.mkv");
});

test("a debrid account with nothing cached falls back to magnets, asked again WITHOUT the key", async () => {
  config = { debridProvider: "realdebrid", debridApiKey: "KEY" };
  respond = (url) => (url.includes("realdebrid=") ? { streams: [] } : { streams: [stream(1)] });
  const a = await plugin.resolve("ep:tt1:1:1");
  const withoutKey = calls.filter((u) => !u.includes("realdebrid="));
  assert.ok(calls.length > withoutKey.length && withoutKey.length > 0);
  assert.ok(withoutKey.every((u) => !u.includes("KEY")));
  assert.equal(a.external.protocol, "magnet");
});

/** A Torrentio stream with audio language flags on the line after the info line, and a name that may say "Castellano". */
const langStream = (n, { flags = "", name = "Movie.1080p.x265", seeds = 50 } = {}) => ({
  name: "Torrentio\n1080p",
  title: `${name}\nMovie.mkv\n👤 ${seeds} 💾 2.0 GB ⚙️ YTS` + (flags ? `\nMulti Audio / ${flags}` : ""),
  infoHash: hash(n),
});

test("by default Spanish and English come (Spanish first) and other languages do not; 'Todos' brings everything", async () => {
  respond = (url) => (url.includes("providers=") ? { streams: [] } : { streams: [
    langStream(1, { flags: "🇬🇧", seeds: 500 }),
    langStream(2, { name: "Matrix [Castellano][ES-EN]", seeds: 5 }),
    langStream(3, { flags: "🇷🇺", seeds: 900 }),
    langStream(4, { flags: "🇫🇷 / 🇮🇹", seeds: 800 }),
    langStream(5, { seeds: 1 }),
  ] });
  const a = await plugin.resolve("ep:tt1:1:1");
  assert.match(a.external.ref, new RegExp("btih:" + hash(2)));
  assert.deepEqual(a.alternatives.map((x) => x.ref), ["torcino:" + hash(1) + ":-", "torcino:" + hash(5) + ":-"]);
  config = { language: "all" };
  const all = await plugin.resolve("ep:tt1:1:1");
  assert.equal(all.alternatives.length, 4);
});

test("'Solo español' leaves out what has no Spanish audio", async () => {
  config = { language: "es" };
  respond = (url) => (url.includes("providers=") ? { streams: [] } : { streams: [langStream(1, { flags: "🇬🇧", seeds: 500 }), langStream(2, { flags: "🇲🇽", seeds: 5 })] });
  const a = await plugin.resolve("ep:tt1:1:1");
  assert.match(a.external.ref, new RegExp("btih:" + hash(2)));
  assert.equal(a.alternatives, undefined);
  respond = () => ({ streams: [langStream(1, { flags: "🇬🇧" })] });
  await assert.rejects(() => plugin.resolve("ep:tt1:1:1"), (e) => e.code === "not_found");
});

test("the Spanish sources are asked as well and merged without repeats; 'Todos' does not ask them", async () => {
  respond = (url) => (url.includes("providers=mejortorrent,wolfmax4k,cinecalidad")
    ? { streams: [langStream(7, { name: "Matrix 1080P-Dual-Lat", seeds: 0 }), langStream(1)] }
    : { streams: [langStream(1), langStream(2)] });
  const a = await plugin.resolve("ep:tt1:1:1");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /providers=mejortorrent,wolfmax4k,cinecalidad\|/);
  assert.match(a.external.ref, new RegExp("btih:" + hash(7)));
  assert.equal(a.alternatives.length, 2);
  calls.length = 0;
  config = { language: "all" };
  await plugin.resolve("ep:tt1:1:1");
  assert.equal(calls.length, 1);
});

test("if the Spanish sources fail the answer still comes from the main request", async () => {
  respond = (url) => { if (url.includes("providers=mejortorrent")) throw new Error("down"); return { streams: [langStream(1)] }; };
  assert.match((await plugin.resolve("ep:tt1:1:1")).external.ref, new RegExp("btih:" + hash(1)));
});

test("for Torcino: most seeders within 1080p and 8 GB, not the biggest 4K", async () => {
  respond = () => ({ streams: [
    stream(1, { q: "4k", seeds: 900, size: "55 GB" }),
    stream(2, { q: "1080p", seeds: 40, size: "2.5 GB" }),
    stream(3, { q: "1080p", seeds: 300, size: "1.4 GB" }),
    stream(4, { q: "720p", seeds: 100, size: "0.9 GB" }),
    stream(5, { q: "1080p", seeds: 700, size: "30 GB" }),
  ] });
  const a = await plugin.resolve("ep:tt1:1:1");
  assert.match(a.external.ref, new RegExp("btih:" + hash(3)));
  assert.equal(a.external.resolver, "com.kino.torcino");
  assert.deepEqual(a.alternatives.map((x) => x.ref), ["torcino:" + hash(4) + ":-", "torcino:" + hash(2) + ":-"]);
});

test("the limits come from the settings", async () => {
  config = { torcinoMaxQuality: "4k", torcinoMaxSize: "0" };
  respond = () => ({ streams: [stream(1, { q: "4k", seeds: 900, size: "55 GB" }), stream(2, { seeds: 10 })] });
  assert.match((await plugin.resolve("ep:tt1:1:1")).external.ref, new RegExp("btih:" + hash(1)));
});

test("what Torcino gets follows the setting: most seeders, best picture or lightest", async () => {
  respond = () => ({ streams: [
    stream(1, { q: "720p", seeds: 300, size: "1.8 GB" }),
    stream(2, { q: "1080p", seeds: 40, size: "2.5 GB" }),
    stream(3, { q: "1080p", seeds: 10, size: "0.9 GB" }),
  ] });
  const first = async () => (await plugin.resolve("ep:tt1:1:1")).external.ref.match(/btih:(a+\d)/)[1];
  assert.equal(await first(), "a".repeat(39) + "1");
  config = { torcinoPick: "quality" };
  assert.equal(await first(), "a".repeat(39) + "2");
  config = { torcinoPick: "size" };
  assert.equal(await first(), "a".repeat(39) + "3");
});

test("when nothing fits the limits the smallest torrent is offered, not an error", async () => {
  respond = () => ({ streams: [stream(1, { q: "4k", size: "60 GB" }), stream(2, { q: "4k", size: "20 GB" })] });
  assert.match((await plugin.resolve("ep:tt1:1:1")).external.ref, new RegExp("btih:" + hash(2)));
});

test("file index 0 of a pack is kept (so=0); no index from Torrentio means no so=", async () => {
  respond = () => ({ streams: [stream(1, { fileIdx: 0, seeds: 99 })] });
  assert.match((await plugin.resolve("ep:tt1:1:1")).external.ref, /&so=0(&|$)/);
  respond = () => ({ streams: [stream(1, { seeds: 99 })] });
  assert.doesNotMatch((await plugin.resolve("ep:tt1:1:1")).external.ref, /&so=/);
  respond = () => ({ streams: [stream(1, { fileIdx: 7, seeds: 99 })] });
  assert.match((await plugin.resolve("ep:tt1:1:1")).external.ref, /&so=7(&|$)/);
});

test("trackers come from the stream's sources, a dead default is not used, and the ref stays under 2048", async () => {
  const sources = ["dht:" + hash(1), ...Array.from({ length: 40 }, (_, i) => "tracker:udp://t" + i + ".example.org:6969/announce")];
  respond = () => ({ streams: [stream(1, { sources })] });
  const ref = (await plugin.resolve("ep:tt1:1:1")).external.ref;
  assert.match(ref, /t0\.example\.org/);
  assert.ok(ref.length <= 1900, "ref is " + ref.length);
  respond = () => ({ streams: [stream(1)] });
  assert.doesNotMatch((await plugin.resolve("ep:tt1:1:1")).external.ref, /rarbg/);
});

test("a copy from the menu (torcino:<hash>:<idx>) becomes a magnet for Torcino", async () => {
  const a = await plugin.resolve("torcino:" + hash(9) + ":3");
  assert.match(a.external.ref, new RegExp("^magnet:\\?xt=urn:btih:" + hash(9) + "&so=3&"));
  const b = await plugin.resolve("torcino:" + hash(9) + ":-");
  assert.doesNotMatch(b.external.ref, /&so=/);
  await assert.rejects(() => plugin.resolve("torcino:nothex:0"), /invalid torcino ref/);
});

test("no streams at all is a not_found with a readable message", async () => {
  respond = () => ({ streams: [] });
  await assert.rejects(() => plugin.resolve("ep:tt1:1:1"), (e) => e.code === "not_found" && e.userMessage === "No se encontraron fuentes para este título.");
});

test("an invalid debrid setup is refused with a message in the person's language", async () => {
  assert.deepEqual(await plugin.validateSettings({ debridProvider: "realdebrid", debridApiKey: "" }), { debridApiKey: "Ingresa la clave de API de tu proveedor debrid." });
  assert.equal(await plugin.validateSettings({ debridProvider: "none" }), null);
});

// ---- home and browse ----

const GENRES = ["peliculas", "series", "anime", "infantil", "documentales", "deportes", "noticias", "musica", "entretenimiento", "otros"];
const titles = (n, withPoster = true) => Array.from({ length: n }, (_, i) => ({ id: 1000 + i, title: "T" + i, name: "T" + i, release_date: "2024-01-01", ...(withPoster ? { poster_path: "/p" + i + ".jpg" } : {}) }));

test("home has many rows, each with a genre Kino knows, a ref to browse and at most 20 titles", async () => {
  tmdbImpl = async () => ({ results: titles(40), page: 1, total_pages: 5 });
  const rows = await plugin.home();
  assert.ok(rows.length >= 10 && rows.length <= 20, "rows: " + rows.length);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  for (const r of rows) {
    assert.ok(GENRES.includes(r.genre), r.id + " genre " + r.genre);
    assert.ok(r.ref && r.title && r.items.length > 0 && r.items.length <= 20, r.id);
    assert.ok(r.items.every((i) => i.poster && i.ref && i.kind));
  }
  assert.ok(rows.some((r) => r.genre === "series") && rows.some((r) => r.genre === "infantil") && rows.some((r) => r.genre === "documentales"));
  assert.ok(tmdbCalls.length <= 20, "one TMDB call per row, within Kino's 20 per 10 s: " + tmdbCalls.length);
});

test("every title carries its genres, so the Home can file it in a row per genre (not only 'Películas' and 'Series')", async () => {
  tmdbImpl = async () => ({ results: [{ id: 1, title: "A", poster_path: "/a.jpg", genre_ids: [28, 878, 12, 99999], release_date: "2024-01-01" }, { id: 2, title: "B", poster_path: "/b.jpg", genre_ids: [10759, 10765, 18] }, { id: 3, title: "C", poster_path: "/c.jpg" }] });
  const items = (await plugin.home())[0].items;
  assert.deepEqual(items[0].genres, ["Acción", "Ciencia ficción", "Aventura"]);
  assert.deepEqual(items[1].genres, ["Acción", "Ciencia ficción", "Drama"]);
  assert.equal(items[2].genres, undefined);
  assert.ok((await plugin.browse("list:movie:top_rated", null)).items[0].genres.length > 0);
});

test("the genre rows are discover lists with some votes behind them", async () => {
  tmdbImpl = async () => ({ results: titles(5) });
  await plugin.home();
  const action = tmdbCalls.find((c) => c.params?.with_genres === 28);
  assert.equal(action.path, "/discover/movie");
  assert.equal(action.params["vote_count.gte"], 200);
});

test("a row that fails or has no posters is left out, the others are still shown", async () => {
  tmdbImpl = async (path) => {
    if (path === "/movie/upcoming") throw new Error("boom");
    if (path === "/movie/top_rated") return { results: titles(5, false) };
    return { results: titles(5) };
  };
  const rows = await plugin.home();
  assert.ok(!rows.some((r) => r.id === "upcoming" || r.id === "top-movies"));
  assert.ok(rows.length >= 10);
});

test("when no row can be loaded the person gets a readable error", async () => {
  tmdbImpl = async () => { throw new Error("down"); };
  await assert.rejects(() => plugin.home(), (e) => e.code === "unavailable" && e.userMessage === "El servicio no está disponible en este momento.");
});

test("rows are named in the person's language", async () => {
  tmdbImpl = async () => ({ results: titles(3) });
  globalThis.kino.lang = "en";
  try { assert.equal((await plugin.home())[0].title, "Trending movies"); } finally { globalThis.kino.lang = "es"; }
});

test("every home row's ref opens its own list in Ver más, page after page", async () => {
  tmdbImpl = async (path, params) => ({ results: titles(30), page: params.page, total_pages: 3 });
  const rows = await plugin.home();
  for (const row of rows) {
    tmdbCalls.length = 0;
    const first = await plugin.browse(row.ref, null);
    assert.ok(first.items.length > 0, row.ref);
    assert.equal(first.next, "2", row.ref);
    assert.equal(tmdbCalls[0].path, HOME_PATHS[row.id], row.ref + " -> " + tmdbCalls[0].path);
    const last = await plugin.browse(row.ref, "3");
    assert.equal(last.next, undefined);
  }
  assert.deepEqual(await plugin.browse("nonsense", null), { items: [] });
  assert.deepEqual(await plugin.browse("list:movie:../account", null), { items: [] });
});

const HOME_PATHS = {
  "trending-movies": "/trending/movie/week", "now-playing": "/movie/now_playing", upcoming: "/movie/upcoming", "top-movies": "/movie/top_rated",
  "trending-series": "/trending/tv/week", "on-the-air": "/tv/on_the_air", "top-series": "/tv/top_rated",
  "g-action": "/discover/movie", "g-comedy": "/discover/movie", "g-scifi": "/discover/movie", "g-horror": "/discover/movie",
  "g-drama": "/discover/movie", kids: "/discover/movie", docs: "/discover/movie", anime: "/discover/tv",
};
