"""Assemble an immutable Mados update feed from the verified client, without user data."""
from argparse import ArgumentParser
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import shutil
from zipfile import ZipFile, ZIP_DEFLATED

CRT = ('msvcp140.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')
NATIVE_UI = 'Data/patch-R.MPQ'
RUNTIME_DIRS = ('Cameras', 'CataWater', 'DLSS', 'forever_data', 'FSR', 'LICENSES', 'Vulkan/lumen', 'Vulkan/optim-cata',
                'Vulkan/seyris', 'Vulkan/shaders')
RUNTIME_FILES = ('WowClient64.exe', 'XvidDecoder.dll', 'Vulkan/Vulkan.cfg')
ARCHIVE_DIRS = ('Data', 'CenturionOptions/ModelProfiles')
MANAGED_ADDON = 'Interface/AddOns/CENTURION_GMMinimapLayout'
MANAGED_ADDON_FILES = ('MinimapLayout.lua', 'CENTURION_GMMinimapLayout.toc')
ALT_WORLD = 'CenturionOptions/DisabledGraphics/Data/patch-Y.MPQ'
# Mados mounts the model profile in the patch-Z slot, parks Alt World,
# and no longer ships the HD Interface archive.
OMIT = {'data/patch-z.mpq', 'data/patch-y.mpq', 'data/patch-l.mpq'}


def record(name, file):
    if file.is_symlink() or file.is_junction():
        raise ValueError(f'Unexpected linked file: {name}')
    with file.open('rb') as stream:
        sha = file_digest(stream, 'sha256').hexdigest()
    return {'path': name, 'size': file.stat().st_size, 'sha256': sha}


def walk(root):
    if not root.is_dir() or root.is_symlink() or root.is_junction():
        raise ValueError(f'Required package directory is missing or linked: {root.name}')
    for base, directories, files in os.walk(root):
        base = Path(base)
        for directory in directories:
            full = base / directory
            if full.is_symlink() or full.is_junction():
                raise ValueError('A package directory was linked outside the release tree')
        for name in files:
            path = base / name
            if name.startswith('.') or path.suffix.lower() in {'.bak', '.old', '.log', '.tmp', '.pyc'}:
                continue
            yield path


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--client', type=Path, required=True)
    parser.add_argument('--alt-world', type=Path, required=True,
                        help='Original Alt World MPQ prepared for the current client lighting')
    parser.add_argument('--crt', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--version', required=True)
    args = parser.parse_args()
    if not re.fullmatch(r'\d+\.\d+\.\d+', args.version):
        raise ValueError('Use a dotted release version')
    client = args.client.resolve(strict=True)
    if not (client / 'CenturionOptions/LiveGraphics.enabled').is_file():
        raise ValueError('This client does not have the verified in-game pack build')
    if not (client / NATIVE_UI).is_file():
        raise ValueError('The native Centurion UI media archive is missing')
    if b'Centurion/SavedVariables.lua' not in (client / 'WowClient64.exe').read_bytes():
        raise ValueError('The game executable does not contain the native Centurion UI')
    # The test client can have a different terrain experiment parked in the same slot.
    alt_world = record(ALT_WORLD, args.alt_world)
    output = args.output.absolute()
    objects = output / 'assets'
    objects.mkdir(parents=True, exist_ok=False)
    archives = [alt_world]
    shutil.copyfile(args.alt_world, objects / (alt_world['sha256'] + '.bin'))
    for directory in ARCHIVE_DIRS:
        for file in sorted(walk(client / directory)):
            name = file.relative_to(client).as_posix()
            if file.suffix.lower() != '.mpq' or name.lower() in OMIT:
                continue
            entry = record(name, file)
            destination = objects / (entry['sha256'] + '.bin')
            if not destination.exists():
                try:
                    os.link(file, destination)
                except OSError:
                    shutil.copyfile(file, destination)
            archives.append(entry)
    for file in sorted(walk(client / 'doublejump')):
        if file.suffix.lower() != '.djs':
            continue
        name = file.relative_to(client).as_posix()
        entry = record(name, file)
        destination = objects / (entry['sha256'] + '.bin')
        if not destination.exists():
            try:
                os.link(file, destination)
            except OSError:
                shutil.copyfile(file, destination)
        archives.append(entry)
    # Send the add-on as individual assets so updates can reuse the runtime bundle.
    repo_assets = Path(__file__).resolve().parents[1] / 'mados'
    for basename in MANAGED_ADDON_FILES:
        name = f'{MANAGED_ADDON}/{basename}'
        source = repo_assets / name
        entry = record(name, source)
        shutil.copyfile(source, objects / (entry['sha256'] + '.bin'))
        archives.append(entry)
    print(f'Prepared {len(archives)} individually reusable files', flush=True)

    runtime_paths = {name: client / name for name in RUNTIME_FILES}
    runtime_paths.update({name: args.crt / name for name in CRT})
    for folder in RUNTIME_DIRS:
        for file in walk(client / folder):
            runtime_paths[file.relative_to(client).as_posix()] = file
    entries = []
    archive = output / 'runtime.zip'
    with ZipFile(archive, 'x', ZIP_DEFLATED, compresslevel=5, allowZip64=True) as packaged:
        for name, file in sorted(runtime_paths.items()):
            entries.append(record(name, file))
            packaged.write(file, name)
    bundle = record('runtime.zip', archive)
    manifest = {'schema': 1, 'release': args.version, 'archives': archives, 'runtime': entries, 'bundle': bundle}
    path = output / 'manifest.json'
    path.write_text(json.dumps(manifest, ensure_ascii=True, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f'{len(entries)} runtime files in a {bundle["size"]:,}-byte bundle', flush=True)
    print(f'Manifest SHA-256 {record("manifest.json", path)["sha256"]}', flush=True)


if __name__ == '__main__':
    main()
