# YTM Ungoogled Recap

A Firefox extension that keeps your own YouTube Music listening statistics, locally.
It works even if you regularly wipe your Google activity history. It never sends
anything anywhere: no network requests, no analytics. The only permissions are
`storage` and access to `music.youtube.com`.

## How it records

- A content script listens for media events (`playing`, `pause`, `ended`, …) in
  the capture phase. It uses no polling and no DOM observers. While paused it does
  nothing; while playing it saves a checkpoint once a minute.
- The track ID comes from the YouTube player API (`getVideoData`), with the `?v=`
  URL parameter as a fallback. Title, artist and album come from `navigator.mediaSession`.
- Listening time is wall-clock time while the media is actually playing.
- A play **counts** if you listened to half the track or 4 minutes, whichever is
  less (the Last.fm rule). Anything shorter is a **skip**. Skips are stored too.
- Ads (`#movie_player.ad-showing`) are ignored.

Storage (`browser.storage.local`):

| key | value |
|---|---|
| `p:<start>-<tab>` | `{ s: startEpochMs, id, d: durationSec, l: listenedSec }` |
| `t:<videoId>` | `{ t: title, a: artist, al: album, art: artworkUrl }` |

## Reports

Toolbar button → **Open recap**. Pick a year or "All time" to see and download
`report.json`, which contains:
- totals (hours, plays, skips, unique tracks, artists and albums, active days);
- highlights (longest streak, biggest day, most-repeated track, peak hour and weekday);
- top tracks, artists and albums;
- discoveries (artists first heard in the period) and the most-skipped tracks;
- a timeline by month and day, plus an hour × weekday heatmap.

**Back up your data.** Uninstalling the extension deletes its data. Use
*Export raw data* and *Import raw data*. Import merges into what is already stored.

## Install (development)

`about:debugging#/runtime/this-firefox` → *Load Temporary Add-on…* → pick `manifest.json`.
For a permanent install, sign the extension (unlisted) on addons.mozilla.org, or use
Firefox Developer Edition or Nightly with `xpinstall.signatures.required = false`.

## Known limits

- Artists are stored as YouTube Music shows them, so `A & B` is one artist.
- Plays from YouTube Music on other devices are not seen.

## License

[GNU General Public License v3.0](LICENSE).
