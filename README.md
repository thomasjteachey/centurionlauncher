# centurion-launcher

An Electron application with React and TypeScript

## Recommended IDE Setup

- [VSCode](https://code.visualstudio.com/) + [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint) + [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode)

## Project Setup

### Install

```bash
$ npm install
```

### Development

```bash
$ npm run dev
```

### Production build

```bash
$ npm run dist
```

> The Windows build produces a standalone portable executable with automatic updates.

## Steam Deck and Linux through Proton

Steam Deck/Linux support uses the Windows portable launcher inside Proton or Wine. Put
`CenturionLauncher.exe` in the same directory as `WoW.exe`, add the launcher to Steam
as a non-Steam game, and force a Proton compatibility tool in the shortcut's
**Compatibility** settings. Set the shortcut's **Start In** directory to the same WoW
client directory.

The launcher starts `WoW.exe` inside the same compatibility environment. Launcher
self-updates are offered as a manual ZIP download under Proton/Wine; close the
launcher, extract `CenturionLauncher.exe`, and replace the existing executable. Game
patch downloads and verification continue to run in the launcher.

Wine and Proton are detected at startup and Chromium is switched to an unsandboxed,
software-rendered configuration, without which the launcher hangs with no window.
See [docs/linux-proton.md](docs/linux-proton.md) for the full setup, the manual
`--compat-mode` / `CENTURION_COMPAT_MODE` overrides, and troubleshooting steps.

For reliable support, publish the Proton versions tested with each launcher release.

## Launcher self-update hosting

See [docs/self-update.md](docs/self-update.md) for details on how to host the launcher
installer and generated update metadata so that in-app updates work correctly.

## Remastered release checks

The legacy Centurion locale patch and the Mados locale patch use the same
filename. Start Mados archive changes from the last verified Mados feed.
Keep the original stock interface archives in the client. Rebuild the
Mados archive if an in-place edit damages its file table.

The full packager validates the MPQs before producing a manifest. Set
`CENTURION_MPQ_READER` or pass `--mpq-reader` if the existing
`mpqpy/mpqread.py` is outside the normal path.

For a delta, stage a new immutable feed directory with the updated
archives and manifest. Pin that manifest in the portable launcher,
verify the staged files over HTTPS, then run
`scripts/activate-mados-release.py` on the downloads server. Pass
`--previous`, `--release`, `--manifest-sha256`, `--launcher-zip`,
`--launcher-sha256`, and the MPQ reader path. The activator validates
the staged MPQs before replacing the launcher ZIP and version marker.
Use `--check-only` to run the same checks without activating the feed.

Smoke-test a staged release through entering the world. The login screen
loads before the in-game FrameXML check.
