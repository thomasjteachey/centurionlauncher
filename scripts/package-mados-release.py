"""Create runtime.zip and extras.zip for independent publication with publish-mados-patch.py."""
from argparse import ArgumentParser
import os
from pathlib import Path
import re
from zipfile import ZipFile, ZIP_DEFLATED

CRT = ('msvcp140.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')
NATIVE_UI = 'Data/patch-R.MPQ'
RUNTIME_DIRS = ('Cameras', 'CataWater', 'DLSS', 'forever_data', 'FSR', 'LICENSES', 'Vulkan/lumen', 'Vulkan/optim-cata',
                'Vulkan/seyris', 'Vulkan/shaders')
RUNTIME_FILES = ('WowClient64.exe', 'XvidDecoder.dll', 'Vulkan/Vulkan.cfg')
MANAGED_ADDON = 'Interface/AddOns/CENTURION_GMMinimapLayout'
MANAGED_ADDON_FILES = ('MinimapLayout.lua', 'CENTURION_GMMinimapLayout.toc')


def package(path, files):
    with ZipFile(path, 'x', ZIP_DEFLATED, compresslevel=5, allowZip64=True) as archive:
        for name, file in sorted(files.items()):
            if not file.is_file() or file.is_symlink() or file.is_junction():
                raise ValueError(f'Missing or linked package file: {name}')
            archive.write(file, name)
    print(f'{path.name}: {len(files)} files, {path.stat().st_size:,} bytes', flush=True)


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
    parser.add_argument('--crt', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    client = args.client.resolve(strict=True)
    if not (client / 'CenturionOptions/LiveGraphics.enabled').is_file():
        raise ValueError('This client does not have the verified in-game pack build')
    if not (client / NATIVE_UI).is_file():
        raise ValueError('The native Centurion UI media archive is missing')
    if b'Centurion/SavedVariables.lua' not in (client / 'WowClient64.exe').read_bytes():
        raise ValueError('The game executable does not contain the native Centurion UI')
    output = args.output.absolute()
    output.mkdir(parents=True, exist_ok=True)
    if any((output / name).exists() for name in ('runtime.zip', 'extras.zip')):
        parser.error('Choose an output directory without existing package ZIPs')
    extras = {file.relative_to(client).as_posix(): file for file in walk(client / 'doublejump')
              if re.fullmatch(r'doublejump/[0-9]+\.djs', file.relative_to(client).as_posix())}
    if not extras:
        raise ValueError('Missing doublejump data')
    # Use the tracked minimap add-on, never the player's copy.
    repo_assets = Path(__file__).resolve().parents[1] / 'mados'
    for basename in MANAGED_ADDON_FILES:
        name = f'{MANAGED_ADDON}/{basename}'
        extras[name] = repo_assets / name

    runtime_paths = {name: client / name for name in RUNTIME_FILES}
    runtime_paths.update({name: args.crt / name for name in CRT})
    for folder in RUNTIME_DIRS:
        for file in walk(client / folder):
            runtime_paths[file.relative_to(client).as_posix()] = file
    if 'forever_data/ar_world_light.txt' not in runtime_paths:
        raise ValueError('Missing world lighting data')
    package(output / 'runtime.zip', runtime_paths)
    package(output / 'extras.zip', extras)


if __name__ == '__main__':
    main()
