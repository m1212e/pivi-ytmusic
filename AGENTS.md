# YouTube Music, a pivi app

This is an app for pivi, a TV box. It is a small program that the pivi host runs in a sandbox and
talks to over JSON-RPC on stdin/stdout. It sends data (home cards, screens as a tree of nodes)
and answers requests. The host renders everything.

**Read `node_modules/@pivi/sdk/skills/pivi-app/SKILL.md` first.** It is the guide to building a
pivi app, and `node_modules/@pivi/sdk/skills/pivi-app/references/protocol.md` is the exact
protocol. The comments in `node_modules/@pivi/sdk/src/*.ts` are the specification of every field.

## Files

- `manifest.json`: what the app is, which features it implements, and which hosts it may reach
  (`network.domains`). Every host the app contacts must be listed, or it fails silently in pivi.
  `music.youtube.com` is InnerTube's music API, `www.youtube.com` is what stream.ts plays from,
  `*.googlevideo.com` serves the streams, `i.ytimg.com` / `*.ggpht.com` / `*.googleusercontent.com`
  the thumbnails.
- `main.ts`: connects the app to pivi with `defineApp`: the sidebar sections (Home with its mood
  chips, Explore, New releases, Charts, Recently played), pages opened inside the screen
  (albums, playlists, artists, podcasts, mixes, "Show all") behind a Back button, search with
  suggestions, live results, filters and recent searches, the dashboard, and playback.
- `musicClient.ts`: the shared YouTube Music session (youtubei.js, client `YTMUSIC`) and the raw
  InnerTube calls: browse, search, suggestions, the watch-next queue. Language and country come
  from the host's locale (`de-DE` gives German pages and German charts).
- `parse.ts`: reads the raw responses into items, shelves, pages, search results and queues. It
  walks the JSON itself rather than using youtubei.js's parser classes (they throw on unknown
  renderers and lose ids and artists). `fixtures/` holds recorded responses for its tests.
- `queue.ts`: what plays next. A card's `context` names its queue (`l:` a page's tracks,
  `s:` shuffled, `m:` a YouTube Music mix, `r:` a radio of one track); the host hands it back on
  every `resolveNext`. A list carries on with a radio of its last track when it ends.
- `history.ts`: recently played tracks and recent searches, in the cache volume.
- `texts.ts`: the app's own words in English and German.
- `stream.ts`: resolves a video id to a playable stream via yt-dlp, the same engine pivi's
  YouTube app plays with (copied from it and adapted: no subtitle tracks, music videos capped at
  1080p unless the viewer picks a height). The binary is part of the app's image, see
  `Containerfile`.

## What is implemented

Everything YouTube Music shows without an account: home (mood chips), explore, new releases,
charts, podcasts, albums, playlists, artists, mixes, search, and playback that continues through
the album or playlist and then as a radio, as YouTube Music's autoplay does.

Not implemented: sign-in and the account features (likes, library, history on YouTube's side),
lyrics. Search and the watch-next queue are blocked by YouTube for some datacenter IPs (403
"automated queries"); browse pages still work there, so test those against `fixtures/`.

## Commands

- `bun install`
- `bun run dev`: run the app against a fake pivi host. Try `status`, `dashboard`, `screen main`,
  `domains`, `problems`. `bun run dev -- --exec "domains"` runs commands once and exits non-zero
  when the host would reject something. Streams need the yt-dlp binary in the image on the TV;
  locally set `PIVI_YTDLP_BINARY` to one.
- `bun run validate`: static checks. `bun test`, `bun run typecheck`.
- `bun run image`: bundle the app and build its image from `Containerfile` with buildah
  (or podman).
- `bun run publish -- <registry>/<repository>`: build and push to any OCI registry, tagged with
  the manifest version and `latest`.

## Tools for agents

`pivi-app mcp` serves the dev harness as MCP tools (validate, start, status, screen, event,
stream, domains, problems, logs, build), registered for Claude Code in `.mcp.json`.
`bun run dev -- --preview` also shows the screens in a browser.

## Rules

- The app is bundled into one file with tsdown and runs on Node (`Containerfile`), and
  `bun run dev` runs that same bundle on Node. Use web standards and `node:` built-ins: no
  `Bun.*`, no `Deno.*`. Bun is the package manager and test runner, not an API.
- Never write to stdout: it is the protocol channel. Use `app.log` or `console.error`.
- Declare a feature for every handler you add, and add every contacted host to `network.domains`.
- Run `bun run dev` and check `problems` and `domains` after every change that touches the network
  or what the app publishes.
