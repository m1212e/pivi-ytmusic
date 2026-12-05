# YouTube Music

Browse and listen to YouTube Music on the TV. An app for [pivi](https://github.com/m1212e/pivi).

```sh
bun install
bun run dev        # run against a fake pivi host, type "help" for commands
bun run validate   # static checks
bun test
bun run image      # bundle the app and build its image with buildah (or podman)
```

See `AGENTS.md` for what each file does.

Install the published image in pivi with `ghcr.io/m1212e/pivi-ytmusic`. A version tag (`v*`)
publishes it from CI (`.github/workflows/publish.yml`).

To install your own build, publish it to any OCI registry and enter the printed reference on pivi's Apps
page:

```sh
bun run publish -- ghcr.io/<you>/pivi-ytmusic
```

The image is described by `Containerfile`: your `main.ts`, bundled with tsdown into one file, on
Node, for linux/amd64 and linux/arm64. It is built with buildah (or podman), so one of them
has to be installed. Add RUN steps to the Containerfile for anything else the app needs in the
image; building those for the other architecture needs QEMU (`qemu-user-static`).
