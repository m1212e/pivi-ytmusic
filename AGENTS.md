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
- `main.ts`: connects the app to pivi with `defineApp`: the Explore shelves, search, and the
  playback session (a card's sessionId is the track's video id, which `resolveStream` maps to
  real streams).
- `musicClient.ts`: the shared YouTube Music session, browsed through youtubei.js's Music client
  (InnerTube's music API), which answers the Explore shelves and search anonymously, in the
  host's language.
- `stream.ts`: resolves a video id to a playable stream via yt-dlp, the same engine pivi's
  YouTube app plays with (copied from it and adapted: a track is music, so a pre-muxed format at
  a TV height is preferred and no subtitle tracks ride along). The binary is part of the app's
  image, see `Containerfile`.

## What is implemented

The Explore page's playable tracks, search (over whatever the music API returns: songs,
videos, playlists — only items with a plain video id can be played), and playback through
yt-dlp, anonymously. No sign-in: YouTube Music's account features (likes, library, history)
have no anonymous equivalent.

Not implemented: albums and playlists as their own pages (they browse in the music app),
queue building beyond what the player itself queues from a card, lyrics.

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
