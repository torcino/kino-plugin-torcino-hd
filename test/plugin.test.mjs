// node --test test/plugin.test.mjs
// Offline: a fake Torrentio and a stub of the `kino` object. Checks what the plugin hands to Torcino and how it asks Torrentio.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateManifest } from "../sdk/contract.mjs";

const calls = [];
let config = {};
let respond = () => ({ streams: [] });
globalThis.kino = {
  lang: "es",
  config: { get: (k) => config[k] },
  fetch: async (url) => { calls.push(url); const body = respond(url); return { ok: true, status: 200, json: () => body }; },
  storage: { get: () => null, set() {}, keys: () => [], remove() {} },
  tmdb: async () => ({}), meta: async () => null, rank: {},
  error: (code, message, opts = {}) => Object.assign(new Error(message), { code, ...opts }),
};
const plugin = await import("../plugin.js");

beforeEach(() => { calls.length = 0; config = {}; respond = () => ({ streams: [] }); });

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
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].includes("KEY") && !calls[1].includes("realdebrid="));
  assert.equal(a.external.protocol, "magnet");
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
