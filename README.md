# YTM Fast

High-performance, Windows-focused YouTube Music desktop client built with Electron, TypeScript, and Vite.

YTM Fast is an independent standalone derivative based on [Pear Desktop](https://github.com/pear-devs/pear-desktop). It strips unused cross-platform layers, localization tables, and heavy UI frameworks to focus on fast cold launch, smooth 144Hz scrolling and hover responsiveness on deep playlists, high-resolution artwork, and word-by-word synced lyrics on Windows.

## Attribution and Credits

- Upstream project: [pear-devs/pear-desktop](https://github.com/pear-devs/pear-desktop) by `th-ch` and the Pear Desktop contributors (MIT License).
- Word-by-word lyrics architecture, `LyricClock`, and provider race design inspired by [BitChord](https://github.com/bitchord).
- Verified synced lyrics providers: `lrc.red`, `BiniLyrics`, `BetterLyrics`, `LyricsPlus` (`binimum.org`), `Unison`, `QQ Karaoke`, direct YouTube Music timed lyrics, and `LRCLIB`.

## Disclaimer

This project is not affiliated with, authorized by, endorsed by, or officially connected with Google LLC or YouTube. "YouTube Music" and related marks belong to their respective owners. This software is provided as-is under the MIT License.

## Highlights

- **Fast Windows Startup**: Synchronous zero-dependency `FastJsonStore`, 1.6 KB preload script, static main plugin bundling, V8 bytecode caching, and deferred Windows shell registration.
- **Native Dark Windows Chrome**: Frameless `titleBarOverlay` integrated into the top navigation bar with a quick settings button (`Alt+M`) and thin dark scrollbars.
- **Deep-Playlist 144Hz Performance**: Scoped `-webkit-app-region: no-drag` strictly to the navbar to prevent Electron `SkRegion` hit-test freezes on long playlists, `content-visibility: auto` and paint containment per song row, telemetry blocking, and gzip-aware SWR navigation caching with category chip pre-warming.
- **HD Artwork Engine**: Native 1200px Google cover upgrades for official album releases with album-aware iTunes and Deezer fallback for low-resolution video thumbnails, plus enlarged player artwork.
- **Seamless Album Color Theme**: Extracts dominant album colors with precomputed RGB variables; preserves Home top gradients while bleeding header and sidebar into the center player canvas and keeping the player bar subtly elevated.
- **Word-by-Word Synced Lyrics**: Syllable- and word-level timing, background vocals, duet alignment, instrumental break dots, click-to-seek, isolated scroll container, provider switcher bar, 12-hour cache, and boundary validation that rejects HTML, Cloudflare blocks, credit spam, and obfuscated responses.
- **Zero-Bloat Built-in Adblocker**: 4-layer blocking (Chromium `webRequest` ad-domain blocking, `JSON.parse`/`Response.json` pruning of `adPlacements`/`playerAds`/`adSlots`, cosmetic Premium upsell hiding, and an auto-skip failsafe) with zero external filter-list dependencies.
- **Focused Built-in Plugins**: Adblocker, Album Color Theme, Audio Compressor, Clock, Exponential Volume, Navigation, Performance Improvement, Precise Volume, Scrobbler (Last.fm / ListenBrainz), and Synced Lyrics.

## Development and Build

Requires Node 22+ and [Bun](https://bun.sh/).

```bash
bun install
bun run check      # oxlint + oxfmt + TypeScript typecheck
bun run build      # Build main, preload, and renderer bundles
bun run start      # Launch Electron app
bun run dist:win   # Build unpacked Windows x64 directory in pack/win-unpacked/
```

## License

Licensed under the [MIT License](./LICENSE), preserving the original copyright and permission notice of [pear-devs/pear-desktop](https://github.com/pear-devs/pear-desktop).
