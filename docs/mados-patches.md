# Independent Remastered patches

Launcher 1.2.39 checks each game package in `/downloads/mados/patches/` when
it refreshes status and again before Play. From 1.2.41 it reads all package
versions from one file, `versions.json`, instead of one `.version` per
package; the publisher keeps writing both, so older launchers still work. The first update checks the player's
installed files against the published hashes and reuses matches. Later
updates check the package versions and fetch changed ZIPs. Every player needs every package,
Eternity's `eternity` and `eternity-world` too, whatever the realm dropdown
says: the client opens them from `CenturionOptions/Realms/` and changes realms
while it runs. The dropdown only sets the realm the game starts on. At Play the
launcher still links the selected realm's packs into `Data` for clients older
than that. Launcher self-update still uses
`centurionlauncher.version` and `centurionlauncher.zip`.

## Publish a game change

Use the matching ZIPs from the Remastered patch directory as your starting
point. The legacy client has a separate UI and patch lineage. For a spell
change, check every MPQ that supplies Spell.dbc and patch each copy separately.
On the downloads server, stage the edited MPQs with their original filenames
and run the publisher once for all changed packages.

```sh
python3 ~/wow/tools/mados-release/publish-mados-patch.py \
  --mpq /tmp/stage/patch-enUS-A.MPQ \
  --mpq /tmp/stage/patch-enUS-B.MPQ \
  --mpq /tmp/stage/patch-W.MPQ
```

Add `--check-only` for a dry run. The publisher checks stock UI overrides,
MPQ tables and CharBaseInfo, packages each edited MPQ, writes its checksums
and increments its version last, then rewrites `versions.json`.
`--reindex` rewrites only `versions.json`. Each ZIP has a sibling `.sha256` file with
the package version, then one line each for the ZIP and every installed file.
Each line contains the SHA-256 digest, byte count and relative path separated
by spaces. The launcher checks these records and the ZIP entries against
the allowed destinations before installing them.

For a game executable or runtime change, prepare the game files with
`scripts/package-mados-release.py --client <client> --crt <crt> --output <empty-directory>`.
Upload the changed bundle and use the publisher with `--runtime /tmp/runtime.zip`
or `--extras /tmp/extras.zip`. The extras ZIP contains doublejump data and
the minimap add-on. Keep the existing filenames and package paths.
Game package updates do not change the launcher version.

## Change the launcher

List realm-specific MPQs in `REALMS[id].madosPacks` in `src/common/constants.ts`.
The installer stores them under `CenturionOptions/Realms/`. Edit
`src/main/modules/madosPatches.ts` for shared packages or installation paths. Test the installer with
`node scripts/test-mados-patches.cjs` and `node scripts/test-mados-cleanup.cjs`.
The Mados launcher uses `electron-builder.mados.release.yml` for its own
version. Package the portable executable as `CenturionLauncher.exe` at the
root of the launcher ZIP. Use the activation gate on the downloads server.

```sh
python3 ~/wow/tools/mados-release/activate-mados-release.py \
  --previous "$old" --release "$new" --launcher-zip "$zip" --launcher-sha256 "$sha256"
```

Leave the old versioned feeds in place for clients that have yet to upgrade.
