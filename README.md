# Discord MPC Rich Presence

A Node.js script that shows **Media Player Classic** playback in Discord Rich Presence.

It can:
- detect the video title from FFprobe or the filename
- fetch posters and metadata from TMDb
- resolve Japanese anime season titles through AniList
- show local episode titles from `.txt` files
- rotate posters or custom images
- cache API results locally
- reload `config.json` and folder metadata without restarting the player

## RPC updates and performance (1.4.0)

MPC is still polled every five seconds, including while paused, stopped or offline. Discord receives the final activity on changes to media, playback, artwork, text, buttons or links. A drift of more than 1.5 seconds from the last successful update corrects the clock. Positive playback speed multipliers reported by the player scale the playing timestamps. Failed sends and clears can retry on the next poll. Closing MPC clears the activity once. Reconnecting to Discord starts a fresh session. Config and TXT watchers remain active during playback.

For two episodes in one file, the title and release date switch at the midpoint. For example, a 44-minute `[Kusonime] Korra Book 3 - 01-02.mkv` switches to episode 2 at 22:00 on the next poll. Seeking back selects episode 1. The progress bar covers the full file. Unknown duration and longer ranges retain the first episode. Equal halves are an estimate, independent of chapter boundaries. When automatic episode titles are enabled and no title is available, the episode number can still be shown.

Run `npm run benchmark:performance` to simulate two hours of steady playback followed by pause, resume, seeks, slideshow, idle, offline, failures and reconnect. The harness measures the local Node process with temporary JSON files and simulated MPC, metadata and Discord. Counts include failed attempts. Cache hits refer to ID reads. CPU time, peak RSS, event loop delay and read latency describe an accelerated run. They do not measure two hours of real desktop usage. To compare versions, run the same benchmark script in each checkout with the same Node version and dependencies.

## Filename parser and offline benchmark (1.2.0)

The parser combines explicit episode markers, release numbers, folder context, embedded FFprobe titles and TV/movie candidates from `@ctrl/video-filename-parser`. A season specified in `titles_sX.txt` takes precedence. Ranges such as `01-02` are recorded in the log. NCOP, NCED, trailers and other extras skip episode lookup.

Run `npm test` for the portable regression suite. Run `npm run benchmark:parser` for the local collection under `/mnt/External/Not Watched` and `/mnt/External/Videos`, or pass your own folders:

```sh
npm run benchmark:parser -- "/path/to/shows" "/path/to/movies" --verbose
```

The scan reads directory entries and parser configuration locally. It skips symlinks and hidden entries, does not open videos, run FFprobe, call APIs or write caches. Use `--unlabelled` to list files missing from the optional local reference. The Git-ignored `.parser-reference.json` maps the first 24 hex characters of SHA-256 of `folderBasename/filename` to arrays such as `["tv",2,1,2]` (season 2, episodes 1 and 2), `["movie"]`, `["extra"]` or `["unknown"]`. Without a reference the command reports counts only. Labels come from filename and folder conventions, not verified TMDb records. The command exits nonzero on mismatches, unreadable folders or an empty scan.

## Preview

### Playing

<img width="415" height="149" alt="image" src="https://github.com/user-attachments/assets/11bef610-d18a-45b5-86d4-bedc46b691a1" /> <img width="415" height="149" alt="image" src="https://github.com/user-attachments/assets/f07add1f-28a7-4461-81ef-0c6aff68bbcc" />

---
### Paused

<img width="415" height="149" alt="image" src="https://github.com/user-attachments/assets/20c238f8-1008-4165-973f-ba1bd2c7f625" />

---
### Idle

<table>
  <tr>
    <th align="left">MPC-HC</th>
    <th align="left">MPC-BE</th>
  </tr>
  <tr>
    <td>
      <img width="415" height="149" alt="image" src="https://github.com/user-attachments/assets/636b65c0-32c2-4533-8b5d-af70ac4e7db5" />
    </td>
    <td>
      <img width="415" height="149" alt="image" src="https://github.com/user-attachments/assets/fceb36f4-ed90-4590-ad0d-d6a46db8730d" />
    </td>
  </tr>
  <tr>
    <th align="left">MPC-QT (Linux)</th>
  </tr>
  <tr>
    <td>
      <img width="415" height="149" alt="image" src="https://github.com/user-attachments/assets/80c98ebc-501d-4028-9894-69ee085d52b5" />
    </td>
  </tr>
</table>

---
## Requirements

Install these before running the script:

- **[Node.js](https://nodejs.org/en/download) v18+ with npm**
- **Media Player Classic**: [MPC-HC](https://github.com/clsid2/mpc-hc), [MPC-BE](https://github.com/Aleksoid1978/MPC-BE), or [MPC-QT](https://github.com/mpc-qt/mpc-qt)
- **FFprobe** from [FFmpeg](https://www.ffmpeg.org), available in `PATH`
- **Discord**
- **Internet access** for TMDb and AniList lookups

Install the Node.js packages with:

```bash
npm install
```

Main packages:

- `@xhayper/discord-rpc`
- `axios`
- `@ctrl/video-filename-parser`
- `pm2`

AniList uses its GraphQL API through the existing HTTP client, so it does not need a separate npm package.

## Installation

### Windows

```bat
git clone https://github.com/butterbot6283/Discord-MPC-Rich-Presence.git
cd Discord-MPC-Rich-Presence
npm install
```

Start the menu by double-clicking:

```text
menu-windows.vbs
```

The VBS launcher opens the Windows Forms menu without an extra Node.js console window.

### Linux

```bash
git clone https://github.com/butterbot6283/Discord-MPC-Rich-Presence.git
cd Discord-MPC-Rich-Presence
npm install
```

On KDE Plasma, run or double-click:

```bash
./menu-linux-kde.sh
```

The launcher opens the KDE dialog menu through `kdialog`.

## First Setup

### 1. Enable the MPC Web Interface

Open:

**MPC-HC/BE/QT → View → Options → Player → Web Interface**

Enable the Web Interface and allow localhost access.

Default port:

```text
13579
```

### 2. Check FFprobe

```bash
ffprobe -version
```

If the command fails, install FFmpeg and make sure its `bin` directory is in `PATH`.

### 3. Start the script

You can use the graphical menu or run:

```bash
node menu.js
```

The terminal version uses a readline menu.

## Menu

`menu.js` provides the same functions across the available interfaces:

| Platform | Launcher | Interface |
|---|---|---|
| Windows | `menu-windows.vbs` | Windows Forms |
| Linux KDE | `menu-linux-kde.sh` | KDialog |
| Any platform | `node menu.js` | Terminal |

Use the menu to:

- start or stop the PM2 process
- view live logs
- edit configuration
- edit switches
- edit custom images and slideshow settings
- edit filename-cleaning rules

## TMDb Setup

For online lookups, create a Bearer token in [TMDb API settings](https://www.themoviedb.org/settings/api).
Set the `TMDB_TOKEN` environment variable or save the token alone in `.tmdb-token` beside `index.js`. This file is ignored by Git. Restrict it to your user account and restart the process after changing it.

The existing menu and `personal_tmdb_token` in `config.json` still take priority over the environment and file. Keep personal tokens out of commits because `config.json` is tracked. Without a token the player, local titles and existing cache still work.

Run `npm test` for offline regression tests.

## How Metadata Lookup Works

The script checks metadata in this order:

1. Folder files such as `tmdb.txt` and `group.txt`
2. `tmdb_id` in `config.json`
3. Automatic search from the filename

FFprobe can provide an embedded title and episode markers, but never a TMDb or MAL ID.

When the script cannot find a title tag, it uses the filename.

### Filename Search

### Smart Metadata Resolver (1.3.0)

When no explicit ID or usable cache entry is available, the resolver ranks TMDb candidates by normalized title, original title, aliases, release year, media type and available season information. The score is a heuristic, not a probability. Candidates below 76 points or less than five points ahead of another result are skipped for that search. The resolver retries eligible title variants and can leave the result unresolved instead of storing an uncertain ID.

With `romajiTitle` enabled, unresolved searches can send the parsed title to AniList to try English, romaji, native and synonym aliases. Search results are reused in memory, including a short cooldown after rate limiting. No new API key is needed.

### Metadata benchmark

- `npm run benchmark:metadata` runs offline ranking and title-selection checks against fixed cases.
- `npm run benchmark:metadata -- --live` contacts TMDb and AniList for five public test cases only, checks IDs and repeat lookups, and removes its temporary cache. It uses the configured TMDb token and requires network access. Online results may change.
- `npm run benchmark:metadata -- --library` audits existing local caches read-only under the parser benchmark roots. Append quoted folder paths to use different roots. It reports missing IDs, rejected alternatives and conflicts for titles with known references. Other IDs are counted, not certified as correct.

## Anime Titles with AniList

TMDb and AniList organize anime seasons differently.

A TMDb TV show can contain several seasons, while AniList can store each sequel as its own entry. For example:

```text
TMDb: Monogatari Series
├─ Season 1 → Bakemonogatari
├─ Season 2 → Nisemonogatari
└─ Season 3 → ...
```

Enable:

```json
"romajiTitle": true
```

For Japanese anime, the script then uses AniList to find the entry that matches the TMDb season.

### How the match works

Without `mal.txt`, the script compares:

- TMDb season first episode date
- AniList `startDate`
- AniList media format

The resolver prefers exact premiere dates. A one-day difference is accepted only with strong title agreement and a compatible format. Ambiguous entries are skipped. The resolver retries the standard and native titles when available and can shorten a long filename query.

Movies use MOVIE. Season 0 accepts OVA, ONA and specials. Regular seasons accept TV, TV_SHORT and ONA. A Japanese transliteration or Japanese animation origin can also identify an anime whose TMDb language is English.

If AniList cannot resolve the entry, TMDb romaji alternatives containing diacritics are ignored, including previously cached alternatives. The standard title stays available. Cached MAL mappings are scoped to the selected season. Only a real `mal.txt` is treated as a manual override.

### `mal.txt`

For a difficult franchise, put the MAL ID of the exact anime entry in the video folder:

```text
30831
```

The script uses that ID directly with AniList.

This avoids filename and premiere-date matching and works well for sequels with different titles.

When the AniList title resolves successfully, the RPC link uses the MAL URL.

## Episode Titles

The script supports local episode title files.

### `titles.txt`

Use:

```text
episode_number|title|release_date
```

Example:

```text
1|Pilot|2008-01-20
2|Episode Two|2008-01-27
```

The RPC shows:

```text
Episode 01: Pilot
Episode 02: Episode Two
```

### `titles_sX.txt`

Use a season-specific file such as:

```text
titles_s2.txt
```

Example:

```text
1|Seven Thirty-Seven|2009-03-08
2|Down|2009-03-15
```

The RPC shows:

```text
S02E01: Seven Thirty-Seven
S02E02: Down
```

The season in `titles_sX.txt` takes priority over the season parsed from the filename.

Keep only one titles file in a folder. Multiple title files make the folder ambiguous, so the script skips them.

### TMDb Episode Titles

When `autoEpisode` is enabled, TMDb episode formatting follows the season:

| Season | Format |
|---|---|
| 0 | `Special Episode X: Title` |
| 1 | `Episode X: Title` |
| 2+ | `S0XE0X: Title` |

The local `titles.txt` and `titles_sX.txt` formats stay unchanged.

## Folder Metadata Files

Put these files next to the videos.

### `tmdb.txt`

Contains one TMDb ID:

```text
65844
```

<img width="1038" height="453" alt="image" src="https://github.com/user-attachments/assets/359501f0-ba9f-413c-9756-ca24a412990b" />

### `group.txt`

Contains a TMDb Episode Group ID for alternate episode ordering:

```text
69afde2c03e49b16d980f4d7
```

<img width="1038" height="453" alt="image" src="https://github.com/user-attachments/assets/4d51fcf5-a824-4cb7-b083-025eb8b93a73" />

### `mal.txt`

Contains one MyAnimeList ID for AniList resolution:

```text
30831
```

<img width="1038" height="453" alt="image" src="https://github.com/user-attachments/assets/efddfa54-fe87-45be-8874-ec5e26bcd6f9" />

### `titles.txt`

Generic episode list:

```text
1|Episode One|2026-01-01
2|Episode Two|2026-01-08
```

### `titles_sX.txt`

Season-specific episode list:

```text
1|Episode One|2026-01-01
2|Episode Two|2026-01-08
```

Use the filename `titles_s2.txt`, `titles_s3.txt`, and so on for the target season.

## Configuration

The main configuration file is `config.json`.

Example:

```json
{
    "personal_tmdb_token": "",
    "tmdb_id": "",
    "customText": "",
    "customBigText": "",
    "autoPoster": false,
    "autoEpisode": false,
    "autoDate": false,
    "cleanFilename": true,
    "romajiTitle": false,
    "randomPoster": false,
    "portraitPoster": false,
    "slideshowInterval": 0,
    "dont": "okay",
    "customImage": [
        ""
    ],
    "cleanRegex": [
        "\\b(2160p|1080p|1080i|720p|480p|360p|4K|8K|UHD|FHD|HD)\\b",
        "\\b(BluRay|Blu-Ray|BRRip|BDRip|BDR|WEBRip|WEB-DL|WEB-HD|WEBDL|HDRip|HDTV|PDTV|DVDRip|DVDScr|CAM|TS|TC|VODRip)\\b",
        "\\b(x264|x265|H\\.?264|H\\.?265|HEVC|AVC|DivX|XviD|10-?bit|8-?bit|12-?bit|HDR(?:10)?|DV|Dolby\\s*Vision|SDR)\\b",
        "\\b(AAC|AC3|EAC3|DTS(?:-HD)?|FLAC|TrueHD|Atmos|DD\\.?5\\.1|DD\\.?7\\.1|Dual[- ]Audio|Opus|MP3|2CH|6CH)\\b",
        "\\b\\d+(?:\\.\\d+)?(?:MB|GB)\\b",
        "-?(Pahe\\.(in|ph)|PSA|YTS\\.[a-zA-Z]{2}|YIFY)",
        "[\\.\\-\\s]+(?=\\.(mkv|mp4|avi|flv)$)"
    ]
}
```

### Options

| Key | Type | Default | Description |
|---|---|---|---|
| `personal_tmdb_token` | string | `""` | Your TMDb Bearer token. |
| `tmdb_id` | string | `""` | Global TMDb ID override. |
| `customText` | string | `""` | Custom Discord `details` text. |
| `customBigText` | string | `""` | Overrides large image tooltip text. |
| `autoPoster` | bool | `false` | Enables automatic TMDb poster and metadata handling. |
| `autoEpisode` | bool | `false` | Fetches episode titles from TMDb. |
| `autoDate` | bool | `false` | Shows release dates from TMDb or local metadata. |
| `cleanFilename` | bool | `true` | Cleans filenames before searching. |
| `romajiTitle` | bool | `false` | Enables AniList anime title resolution. |
| `portraitPoster` | bool | `false` | Fits automatic TMDb posters into a transparent square using wsrv.nl. |
| `randomPoster` | bool | `false` | Randomizes poster or slideshow selection. |
| `slideshowInterval` | number | `0` | Slideshow interval in seconds. `0` disables it. |
| `dont` | string | `okay` | Internal option. |
| `customImage` | array | `[""]` | Custom image URLs. |
| `cleanRegex` | array | config | Extra filename-cleaning regex rules. |

## Posters and Slideshow

The script fetches and caches TMDb posters for each video.

### Portrait Poster (optional, v1.2.1)

Open **Edit Switches** and choose **6** in the terminal or **Portrait Poster via wsrv.nl** in Windows Forms or KDE. You can also set `"portraitPoster": true` in `config.json`. After loading v1.2.1, toggling this setting refreshes the current activity without restarting or fetching metadata again.

- **OFF** (default) sends the original TMDb artwork directly and keeps the existing playback icon and tooltip.
- **ON** sends the public TMDb image URL to [wsrv.nl](https://wsrv.nl/docs/fit#contain) to fit the full poster inside a transparent 1024 × 1024 PNG. Discord receives the transformed URL. The small playback icon and tooltip are omitted only when this mode succeeds.
- Custom images, player logos and idle activity bypass the proxy. Poster selection, language preferences and slideshow order work as before.

The app checks the proxy with a header-only request (3.5 second timeout). If the request fails or the response is not a valid PNG content type, it uses the direct original URL and restores the regular playback icon. Successful checks are reused for one hour and failures for five minutes, with up to 128 entries in memory. Discord fetches the image independently, so failures on Discord's side after a successful check cannot be detected locally.

New metadata stores direct TMDb original URLs. Existing `w500` cache entries are upgraded at display time. No cache deletion, image downloads to disk, new packages or hosting account are required.

### Poster selection

`randomPoster` controls which poster the script selects when a new video starts:

```json
"randomPoster": true
```

Selects a random poster.

```json
"randomPoster": false
```

Uses the first poster in the cached list.

This also works when the slideshow is disabled. `randomPoster` does **not** enable or disable the slideshow.

### Slideshow

`slideshowInterval` controls how often the current image changes. The value is in **seconds**.

```json
"slideshowInterval": 10
```

Changes the image every 10 seconds.

Set it to `0` to disable the slideshow:

```json
"slideshowInterval": 0
```

When the slideshow is disabled and `randomPoster` is true, the poster still changes when you play a different video.

### Custom images

You can use your own image URLs instead of TMDb posters:

```json
"customImage": [
    "https://example.com/image1.png",
    "https://example.com/image2.png"
]
```

With multiple custom images, the same `randomPoster` setting controls random or sequential rotation.

For Japanese anime with `romajiTitle` enabled, the script can also include Japanese-language TMDb posters in the cached poster list.

## Movie Display

When a movie has a TMDb tagline and `customBigText` is empty, the RPC uses:

```text
Large image text: tagline
Small image text: release date
```

Example:

```text
Large: One. Last. Ride.
Small: (Jun 25, 2026)
```

Without a tagline, the release date stays in the large image text.

## Live Reload

The script watches `config.json` and the metadata files in the current video's folder.

It watches:

```text
tmdb.txt
group.txt
titles.txt
titles_sX.txt
mal.txt
```

Save a change and the script reloads it while the video keeps playing or remains paused.

Display settings such as custom text, custom images, slideshow interval, and random poster selection can change without rebuilding cached API data.

Settings that change metadata lookup can trigger a fresh lookup.

## Cache

The script stores fetched metadata in:

```text
rpc_cache.json
```

It keeps the file next to the video when possible. If the video folder is not writable, it uses the project folder.

Cached data lets the script reuse previous TMDb and AniList results when display settings change.

## Discord Connection

`index.js` reconnects to Discord when the Discord client disconnects.

The script keeps trying until Discord becomes available again.

## Rich Presence

### Playing

| Field | Source |
|---|---|
| `name` | Resolved show title |
| `details` | Custom text, show title, or filename |
| `state` | Local episode title, TMDb title, or filename |
| `largeImageKey` | Custom image, TMDb poster, or default MPC image |
| `largeImageText` | Custom text, movie tagline/date, or episode/date |
| `detailsUrl` | TMDb URL, or MAL URL after AniList resolution |

### Paused

The presence refreshes about every 5 seconds while paused. This keeps slideshow changes, config changes, and folder metadata changes visible.

### Idle

When MPC stops playing, the RPC switches to an idle state with the default MPC image.

## Troubleshooting

### Wrong poster or show

Check the terminal log for the selected TMDb ID and search path.

You can force the correct media with:

```text
tmdb.txt
```

Remove the relevant `rpc_cache.json` when you need a fresh lookup.

### Wrong anime title

Check the AniList resolution details in the terminal log.

The resolver uses the TMDb season premiere date, AniList `startDate`, media format, and Japanese-language check.

For franchises with many separate entries, use `mal.txt`.

### Episode title does not appear

Check these items:

- `autoEpisode` is enabled for TMDb titles
- the local file uses `episode_number|title|release_date`
- only one titles file exists in the folder
- the filename contains an episode number when the script needs to parse it

### MPC is not detected

Enable the Web Interface and check the port.

Default:

```text
13579
```

### FFprobe fails

Run:

```bash
ffprobe -version
```

Make sure FFprobe is installed and available in `PATH`.

A timeout does not stop playback detection. The script falls back to filename parsing.

### View live logs

```bash
npx pm2 logs index
```

You can also open the logs from the menu.

## Credits

Vibecoded with AI assistance through testing and prompting by [butterbot6283](https://github.com/butterbot6283).

Libraries and services:

- [@xhayper/discord-rpc](https://github.com/xhayper/discord-rpc)
- [axios](https://axios-http.com/)
- [@ctrl/video-filename-parser](https://github.com/ctrl/video-filename-parser)
- [pm2](https://pm2.keymetrics.io/)
- [TMDb API](https://developer.themoviedb.org/)
- [AniList GraphQL API](https://anilist.gitbook.io/anilist-apiv2-docs/)

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
