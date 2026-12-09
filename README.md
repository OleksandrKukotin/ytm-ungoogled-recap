<div align="center">

<img src="icon.svg" width="96" alt="">

# YTM Ungoogled Recap

**Your own YouTube Music Recap, kept on your machine.**

[![License: GPL v3](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)
![Firefox 140+](https://img.shields.io/badge/Firefox-140%2B-FF7139?logo=firefoxbrowser&logoColor=white)
![Manifest V3](https://img.shields.io/badge/manifest-v3-555)
![Dependencies: none](https://img.shields.io/badge/dependencies-none-brightgreen)
![Network requests: album covers only](https://img.shields.io/badge/network%20requests-album%20covers%20only-brightgreen)

</div>

YouTube Music Recap only works if Google keeps your listening history. If you
wipe that history regularly, you get no recap at all. This Firefox extension
keeps its own record of what you play on `music.youtube.com`, stores it in your
browser, and builds a yearly report from it whenever you ask.

- 🔒 **Private.** No analytics, and nothing about you is sent anywhere. The only
  network request: while you listen, a small copy of each new album cover, the
  same image YouTube Music is showing, is fetched from Google's image server,
  without cookies or referrer, so the recap can show it offline. The only
  permissions are `storage` and access to `music.youtube.com`.
- 🔋 **Light.** No polling and no DOM observers. It does nothing while paused and
  saves once a minute while playing.
- 🪶 **Small.** Plain JavaScript: no build step, no dependencies, a few hundred lines.
- 💾 **Yours.** Export and import your raw data as JSON at any time.
- 🌍 **In your language.** English, Ukrainian and French; it follows Firefox, or pick one on the recap page.

## Install

Download the `.xpi` from the [releases](../../releases) and open it in Firefox.
Releases are signed by Mozilla through the unlisted channel, so they install
permanently but do not appear in the add-ons catalogue. From 0.0.3 on, Firefox
updates the extension by itself through [`updates.json`](updates.json).

**For development:** open `about:debugging#/runtime/this-firefox`, click *Load
Temporary Add-on…* and pick `manifest.json`. Firefox removes it on restart.

**Translations** live in `_locales/<lang>/messages.json`. Plural forms use the
suffixes `_one`, `_few`, `_many` and `_other` (as the language needs, see
`i18n.js`). `test/i18n.test.mjs` checks every language has every key.

**Tests:** `node --test 'test/*.test.mjs'`. No dependencies are needed. `stats.test.mjs`
covers the report. `playback.test.mjs` runs `content.js` against a simulated
player: autoplay, mute, loops, turning up, updates mid-track and the player bar.
CI runs them on every push and before signing.

**Releasing:** bump `version` in `manifest.json` and push a matching `vX.Y.Z` tag.
[`sign.yml`](.github/workflows/sign.yml) lints and signs the extension, then
attaches it to the release, then adds the version to `updates.json` on `main`
(so `git pull` afterwards). It needs the `WEB_EXT_API_KEY` and
`WEB_EXT_API_SECRET` repository secrets (AMO API credentials).

## Usage

Listen to music on YouTube Music as usual. Click the toolbar button to see a
quick summary of the current year, then **Open recap** for the full report.
Pick a year or *All time*, then download `report.json`.

| Section | What's inside |
|---|---|
| `totals` | hours, plays, skips, skip rate, unique tracks, artists and albums, active days, new artists |
| `highlights` | longest daily streak, biggest day, the track you had on repeat, peak hour and weekday |
| `topTracks` · `topArtists` · `topAlbums` | ranked by plays, with minutes; artists also ranked by minutes |
| `discoveries` | artists you first heard in this period |
| `mostSkipped` | the tracks you kept skipping |
| `timeline` | minutes by month and by day, plus a weekday × hour heatmap |

> [!IMPORTANT]
> Uninstalling the extension deletes its data. Use **Export raw data** now and
> then to keep a backup. **Import raw data** merges a backup into what is already
> stored.

## How it works

- The content script listens for media events (`playing`, `pause`, `ended`, …)
  in the capture phase on `document`. This catches the player without watching
  the page.
- The track ID comes from the YouTube player API (`getVideoData`), with the `?v=`
  URL parameter as a fallback. Title, artist and album come from `navigator.mediaSession`.
- Listening time is wall-clock time while the media is actually playing **and
  audible**. Time muted or at volume 0 is not counted.
- **Turned up.** Raising the YouTube Music volume slider during a track marks
  that play (`u: 1`). The slider value comes from the player API, so YouTube's
  own loudness normalization doesn't count. Changes in the first 3 seconds of a
  track and unmuting from 0 don't count either.
- **Loops.** When repeat-one jumps back to the start of a track that already
  counts, a new play begins, even without a pause. In the recap, *On loop*
  counts the same track played back to back, with nothing else in between and
  no break over 30 minutes.
- **Like status** (`lk`) is read from the player bar's like button and
  re-read when you click it. The recap shows the share of plays that were
  liked tracks, tracks you play a lot but never liked, and disliked tracks you
  still play.
- **Updates mid-track.** When the extension updates while music plays, the new
  script picks up the current track from its real start. If the old script had
  already saved part of that playback, the report merges the two records.
- A play **counts** once you have heard half the track or 4 minutes, whichever is
  less (the Last.fm rule). Anything shorter is a **skip**. Skips are stored too.
  Both numbers can be changed in **Settings**; the change applies to the whole history.
- Ads (`#movie_player.ad-showing`) are ignored.
- **Artists.** The exact list (`as`) comes from the player bar, where every
  artist links to their own channel. Older records without it fall back to
  splitting `"A, B & C"` (also the localized joiners `і` and `и`). Names that
  an exact list has shown to be a single artist, like `Simon & Garfunkel`, are
  kept whole. A play counts in full for every artist on the track.

Data lives in `browser.storage.local`:

| Key | Value |
|---|---|
| `p:<start>-<tab>` | `{ s: startEpochMs, id, d: durationSec, l: listenedSec, u?: 1 }` (`u`: turned up) |
| `t:<videoId>` | `{ t: title, a: artist string, as: [artists], al: album, art: artworkUrl, lk: 'liked' \| 'disliked' \| 'unrated' }` |
| `d:<start>-<tab>` | `{ at: deletedEpochMs }`: the play with the same key was deleted. It stays deleted when an old export is imported. |
| `c:<image URL>` | A 96×96 WebP cover as a data URL. A cache: left out of the raw export. |
| `settings` | `{ countPercent: 50, countMinutes: 4, exportEveryDays: 30 }` (the defaults) |
| `lastExport` | epoch ms of the last **Export raw data** |
| `l:<start>-<id>` | A debug log, one per tab or page: `{ src, v: version, e: [[ms, level, message, data?]] }`. Up to 500 entries each, kept 7 days, track IDs and numbers only. Left out of the raw export. |

### Debugging

Every part of the extension writes a short log: when a play starts and ends,
track switches and loops, pauses, sound off and on, covers, and any error. It
stays on your device. To report a bug, click **Download debug log** in *Your
data* and attach the text file, after reading it if you like. The same lines
appear in the browser console (*Debug* level) with the prefix `[ytm-recap]`:
the YouTube Music tab's console for playback, `about:debugging` → *Inspect* for
the background page.

## Known limits

- A band whose name contains `&` or `,` can be split wrongly in old records,
  until it is seen once in the player bar.
- Only plays in this Firefox profile are seen. Phones and other devices are not
  (see the roadmap).

## Roadmap

These rules apply to everything below:
- **Local-first.** Every device works fully offline. Sync is optional and off by default.
- **No paid cloud.** Nothing here depends on AWS or a similar service. Sync runs
  over storage you already have or a tiny server you host yourself.
- **Your data stays readable.** It is plain JSON in the same format everywhere,
  and export always works.

### 0.1: Polish the extension
- [x] A visual recap page (dashboard; Wrapped-style story slides later).
- [x] Split multi-artist strings (`&`, `,`, localized joiners like `і`) into separate artists.
- [x] Don't count time with the sound off; record when you turn a track up ("Turned up" in the recap).
- [x] Count repeat-one loops as separate plays.
- [x] **Like status** (*Liked*, *Disliked*, *Unrated*): the share of liked plays, tracks played a lot but never liked, and disliked tracks still played.
- [x] **On loop.** The longest run of the same track back to back, and the tracks you loop most.
- [x] View and delete individual plays (with undo), with album covers cached locally.
- [x] Settings: what counts as a play, and an optional reminder to export (a "!" on the toolbar icon).
- [x] A local debug log, downloadable for bug reports.

### 0.2: Multi-device sync
Plays are append-only and have unique keys, so merging devices is a set union:
no conflicts and no central authority. Deletions are stored as small tombstones
so they propagate too.

- [ ] Define a versioned sync format: one append-only file per device per month,
      for example `plays/<device>/<yyyy-mm>.json`, plus a shared track index.
- [ ] **End-to-end encryption.** A key derived from a passphrase on your devices
      encrypts the files. The storage only ever sees ciphertext.
- [ ] Sync backends, in order:
  1. **Folder sync.** Export to and import from a folder that
     [Syncthing](https://syncthing.net/) keeps in sync across devices.
     No server, no accounts.
  2. **WebDAV.** Works with Nextcloud, a NAS, or any WebDAV host, including
     free tiers. The extension asks for network access to that host only, when
     you enable it.
  3. **A tiny self-hosted server** (optional): a single small binary that stores
     encrypted blobs. It runs on a Raspberry Pi, an old laptop or a free VPS tier.
- [ ] Automatic background sync with low energy use: on start, after N new
      plays, and at most once every few hours.

### 0.3: Android micro-app
A small companion app for plays from the YouTube Music Android app.

- [ ] Detect playback with a notification listener reading the active
      `MediaSession` (title, artist, album, duration, position). No root, and
      no changes to YouTube Music.
- [ ] Use the same counting rules as the extension, stored locally in SQLite.
- [ ] Sync through the same backends and encrypted format as the extension.
- [ ] **System volume and output device.** Android exposes the media volume
      (`AudioManager`) and where the sound goes: headphones, speaker or
      Bluetooth. Recap ideas: "73% of your music in headphones", average volume
      by hour, and turned up as on desktop.
- [ ] Like status, where the YouTube Music notification exposes it.
- [ ] Show a minimal recap on the phone; the full report stays on desktop.
- [ ] Battery: event-driven only, no wake locks, sync batched with
      Android's WorkManager. Distributed as an APK in GitHub releases, and later on F-Droid.

### Later
- [ ] Optional ListenBrainz export, for those who want a public open profile.
- [ ] Shareable recap cards (PNG) generated locally.

## License

[GNU General Public License v3.0](LICENSE).
