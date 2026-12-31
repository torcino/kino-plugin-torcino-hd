# Torrentio — a Kino plugin

Movies and series in HD and 4K from torrent sources (through [Torrentio](https://torrentio.strem.fun)), with the catalog from
TMDB. It needs Kino 0.9.66 or newer.

- **With a debrid service** (Real-Debrid, AllDebrid, Premiumize, DebridLink, TorBox, Offcloud): Torrentio returns direct links
  and Kino plays them. Only what the service already has cached is offered.
- **Without debrid, or when nothing is cached:** the plugin hands a magnet link to the **Torcino** app, which plays the torrent
  while it downloads (and converts what the device cannot open).

## You need the Torcino app for the torrent option

Download it here: **<https://github.com/torcino/torcino/releases/latest>**

| File | For |
| --- | --- |
| `torcino-<version>-arm64-v8a.apk` (~20 MB) | almost every phone and current TV |
| `torcino-<version>-armeabi-v7a.apk` (~31 MB) | older 32-bit TV boxes |
| `torcino-<version>-universal.apk` (~84 MB) | when you do not know the CPU |

Kino can also offer to download it for you: the first time you play a torrent, Kino asks to install Torcino (it downloads
the universal APK from that release and checks its sha256 before handing it to Android's installer). On a TV you can also
sideload any of the files above.

The sha256 of each file is published next to it in the release (`.sha256`). The one pinned in this plugin's manifest is for
`torcino-0.1.1-universal.apk`.

## Install the plugin in Kino

Plugins → **+** → type the repository address (`owner/repo`) → accept. Then, in the plugin's settings:

| Setting | What it does |
| --- | --- |
| Servicio debrid / Proveedor / Clave de API | Your debrid service. The key is stored encrypted on the device. |
| Ordenar por, Calidad mínima, Fuentes de torrents | How Torrentio sorts and filters (a minimum quality removes what is below it). |
| **Con Torcino**: Calidad máxima, Tamaño máximo | A torrent plays while it downloads, so Torcino gets a light one with many seeders: within these limits (1080p and 8 GB by default), most seeders first. If nothing fits, the smallest is offered. |

## The Home

Fourteen rows from TMDB, each with one of Kino's genres so they also line up in the **Categorías** tab with other plugins' rows, and
each browsable with "Ver más": trending movies, in theaters now, coming soon, top rated, trending series, series on the air, top rated
series, and movies by genre (action, comedy, science fiction, horror, drama), kids and documentaries. A row that fails or has no posters
is left out; the rest of the Home is still shown.

## How it picks for Torcino

1. Torrents within the quality and size limits, most seeders first, then the better picture, then the smaller file.
2. The best one is handed to Torcino; the next four are offered as copies in Kino's copies menu.
3. A season pack keeps the right file (`so=<index>` in the magnet, including 0), and the trackers are the ones Torrentio gives.

## Develop

```
node --test test/plugin.test.mjs    # offline: a fake Torrentio, no network
node sdk/validate.mjs .             # the manifest, as Kino checks it
```

`sdk/` is the Kino SDK kit at apiVersion 44 (44 needs Kino 1.2.0 or later, not released yet). Developer mode pushes this plugin to a device over adb: `node sdk/dev.mjs push .` (add `--watch` to push on every save). An SDK MCP server for AI assistants is in `sdk/mcp/README.md`.

`sdk/` and `contract.json` are Kino's open test kit (Apache-2.0). Use this plugin with content you have the right to watch.
