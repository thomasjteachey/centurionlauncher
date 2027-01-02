# Launcher self-update hosting

The standalone launcher uses the same update-server setting as game patches. By default
it checks:

```text
https://centurionpvp.com/downloads/centurionlauncher.version
https://centurionpvp.com/downloads/centurionlauncher.zip
```

`centurionlauncher.version` contains only the published version number. The launcher
compares it with `.launcher/centurionlauncher.version`, which records the last server
version that was installed successfully. When the server number is newer, the launcher
downloads `centurionlauncher.zip`. The ZIP contains the standalone
`CenturionLauncher.exe`.

The executable's embedded package version does not need to change for an updater test.
You can increment only the server's `centurionlauncher.version` and continue serving the
same ZIP. After the replacement succeeds, the launcher records the new server number
locally and will not download it again.

When the player selects **Restart to update**, a hidden helper waits for the current
launcher process to exit, replaces the old portable executable, and reopens it. The
`.launcher` settings directory beside the executable is not replaced or removed.

## Publishing a release

1. Set the version in `electron-builder.mados.release.yml` and run
   `npm run dist:mados-release` on Windows.
2. Upload the generated `dist-mados-release/centurionlauncher.zip` to the downloads directory.
3. After the ZIP is in place, edit the server's `centurionlauncher.version` to the
   version number you want to publish. Changing this file announces the release to
   existing launchers.

The update server must serve both files directly over HTTPS. The generated ZIP must
contain `CenturionLauncher.exe` at its root. Code-signing the portable executable is
strongly recommended before public rollout.

LAN clients may configure the update server with a literal HTTPS address such as
`https://192.168.1.226/downloads/`. For direct-IP update requests, the launcher still
uses `centurionpvp.com` for TLS SNI and certificate verification, so the existing
public certificate remains valid without a hosts-file or local-DNS entry. Certificate
verification is not disabled.

## Proton and Wine

The PowerShell replacement helper is not used when the launcher detects Proton or
Wine. A newer launcher is shown as a manual ZIP download so the player can close the
launcher and replace `CenturionLauncher.exe`.

For a manual-update release, update the version in `package.json` to match the version
published in `centurionlauncher.version`. The Windows replacement helper records the
published server version automatically, but a manually replaced executable relies on
its embedded package version.

## Windows 7, 8 and 8.1

One launcher covers Windows 7 and newer. It stays on Electron 22, the last version that
starts on Windows 7, 8 and 8.1; from Electron 23 on the launcher fails there with "The
procedure entry point DiscardVirtualMemory could not be located".
`scripts/prepare-downlevel.cjs` stops the build if Electron is moved off 22, and packs the
two system libraries the game client can lack there.

The self-update scripts (`src/main/modules/launcherUpdateScript.ts`) must work in
PowerShell 2.0, which is what Windows 7 has. `scripts/test-launcher-update.cjs` runs them
under it. Both checks are part of `npm run dist:mados-release`.

Until 1.2.45 those systems had a launcher of their own, which updates itself from
`centurionlauncher-legacy.version` and `centurionlauncher-legacy.zip`. Keep both files on
the server: from 1.2.47 on they hold a copy of the main ZIP, so an old legacy launcher
replaces itself with the main one and follows the main files from then on. They need no
new copy with later releases.
