"""Publish independent Mados packages on the downloads server.

Usage: --mpq /tmp/patch-enUS-A.MPQ (repeatable), --runtime /tmp/runtime.zip, --extras /tmp/extras.zip
--reindex only rewrites versions.json from the published .version files.
--create CenturionOptions/Realms/eternity.MPQ with one --mpq publishes a package for the first
time, installed at that path. Publish it before releasing the launcher that names it: a launcher
stops at a package missing from versions.json, and older launchers ignore packages they do not know.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

from mados_archive_check import (PACKAGE_VERSION, REALM_PATCH, STOCK_UI_ARCHIVES, check_archives,
                                 configure_parser, copy_hashing, sha256_file)


DEFAULT_OUTPUT = Path('/var/www/html/downloads/mados/patches')
MPQ_PATH = r'(?:Data/(?:enUS/)?|CenturionOptions/(?:ModelProfiles|DisabledGraphics/Data|Realms)/)[\w-]+\.MPQ'
MINIMAP_FILES = {'Interface/AddOns/CENTURION_GMMinimapLayout/' + name
                 for name in ('MinimapLayout.lua', 'CENTURION_GMMinimapLayout.toc')}
RUNTIME_ROOT = {'WowClient64.exe', 'XvidDecoder.dll', 'msvcp140.dll', 'msvcp140_atomic_wait.dll',
                'vcruntime140.dll', 'vcruntime140_1.dll'}
RUNTIME_DIRS = {'Vulkan', 'HD', 'Cameras', 'CataWater', 'DLSS', 'forever_data', 'FSR', 'LICENSES'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def record(path, size, checksum):
    require(re.fullmatch('[0-9a-f]{64}', checksum) and size >= 0, f'Bad metadata for {path}')
    return f'{checksum} {size} {path}'


def describe(file):
    return record(file.name, file.stat().st_size, sha256_file(file))


def read_current(output, name):
    for suffix in ('.version', '.sha256', '.zip'):
        path = output / (name + suffix)
        require(path.is_file() and not path.is_symlink(), f'Missing or linked file: {path}')
    version = (output / (name + '.version')).read_text('ascii')
    lines = (output / (name + '.sha256')).read_text('ascii').splitlines()
    require(re.fullmatch(PACKAGE_VERSION, version) and len(lines) >= 3 and lines[0] == version
            and lines[1].endswith(f' {name}.zip'), f'Inconsistent published version for {name}')
    return version, lines[1:]


def installed_mpq(name, records):
    path = records[-1].split(' ', 2)[-1]
    require(len(records) == 2 and re.fullmatch(MPQ_PATH, path, re.I) and Path(path).stem == name,
            f'Unexpected MPQ destination for {name}')
    return path


def pack(zip_path, files, mpq=False):
    """Hash the exact bytes written. Stream ZIP64 archives without loading MPQs into memory."""
    records = []
    with ZipFile(zip_path, 'x', ZIP_STORED if mpq else ZIP_DEFLATED) as archive:
        for path, file in files.items():
            member = Path(path).name if mpq else path
            size = file.stat().st_size
            with file.open('rb') as src, archive.open(member, 'w', force_zip64=size >= 2**31 - 1) as dest:
                records.append(record(path, size, copy_hashing(src, dest)))
            require(archive.getinfo(member).file_size == size, f'{file} changed while packaging')
    return records


def runtime_records(bundle):
    seen, rows = set(), []
    with ZipFile(bundle) as archive:
        for info in archive.infolist():
            path = info.filename
            parts = path.split('/')
            require(path.lower() not in seen and (path in RUNTIME_ROOT or
                    (len(parts) > 1 and parts[0] in RUNTIME_DIRS and
                     all(re.fullmatch(r'[a-zA-Z0-9_-][a-zA-Z0-9_.-]*', part) and not part.endswith('.')
                         for part in parts))), f'Unexpected runtime member: {path}')
            seen.add(path.lower())
            with archive.open(info) as stream:
                rows.append(record(path, info.file_size, copy_hashing(stream)))
    require({s.lower() for s in RUNTIME_ROOT | {'forever_data/ar_world_light.txt'}} <= seen, 'Incomplete runtime ZIP')
    return rows


def validate_extras(paths):
    names = set(paths)
    require(len(names) == len(paths) and MINIMAP_FILES < names and
            all(re.fullmatch(r'doublejump/[0-9]+\.djs', name) for name in names - MINIMAP_FILES),
            'Expected both minimap add-on files and numeric doublejump/*.djs files exactly once')


def extras_records(bundle):
    rows = []
    with ZipFile(bundle) as archive:
        validate_extras(archive.namelist())
        for info in archive.infolist():
            with archive.open(info) as stream:
                rows.append(record(info.filename, info.file_size, copy_hashing(stream)))
    return rows


def check_mpqs(args, files, scratch):
    # The gate needs the stock UI and realm archives; take the published ones that are not being replaced.
    missing = {Path(path).stem for path in (STOCK_UI_ARCHIVES | {REALM_PATCH}) - {path.lower() for path in files}}
    for file in args.output.glob('*.sha256'):
        if file.stem.lower() not in missing:
            continue
        _, rows = read_current(args.output, file.stem)
        path = installed_mpq(file.stem, rows)
        zip_path = file.with_suffix('.zip')
        require(describe(zip_path) == rows[0], f'Bad published ZIP: {file.stem}')
        copy = scratch / Path(path).name
        with ZipFile(zip_path) as archive, archive.open(copy.name) as src, copy.open('xb') as dest:
            checksum = copy_hashing(src, dest)
        require(record(path, copy.stat().st_size, checksum) == rows[1], f'Bad published MPQ: {path}')
        files[path] = copy
    print(f'Checked {check_archives(files.items(), args.mpq_reader)} Mados MPQs', flush=True)


def updates(args, stage):
    mpqs = {}
    for file in args.mpq:
        require(re.fullmatch(r'[\w-]+\.MPQ', file.name, re.I), f'Invalid MPQ name: {file}')
        if args.create:
            path = args.create
            require(re.fullmatch(MPQ_PATH, path, re.I) and Path(path).stem == file.stem,
                    f'--create must be the installed path of {file.name}')
            require(not any((args.output / (file.stem + suffix)).exists() for suffix in ('.version', '.sha256', '.zip')),
                    f'{file.stem} is already published; drop --create')
        else:
            _, records = read_current(args.output, file.stem)
            path = installed_mpq(file.stem, records)
        require(path not in mpqs, f'Repeated package: {path}')
        # Check and package one private snapshot, even if the source is edited in parallel.
        copy = stage.parent / Path(path).name
        shutil.copyfile(file, copy)
        mpqs[path] = copy
    if mpqs:
        check_mpqs(args, mpqs.copy(), stage.parent)
        for path, file in mpqs.items():
            yield file.stem, pack(stage / (file.stem + '.zip'), {path: file}, mpq=True)
    for name, source, inspect in (('runtime', args.runtime, runtime_records), ('extras', args.extras, extras_records)):
        if source:
            bundle = stage / (name + '.zip')
            shutil.copyfile(source, bundle)
            yield name, inspect(bundle)


def next_version(previous):
    """1.00009 -> 1.00010; the five digits roll over into the major number."""
    number = int(previous.replace('.', '')) + 1
    return f'{number // 100000}.{number % 100000:05d}'


def write_index(output):
    """versions.json lets the launcher check every package with one request.
    Written last, after every ZIP, checksum and .version it names."""
    versions = {file.stem: file.read_text('ascii') for file in sorted(output.glob('*.version'))}
    require(all(re.fullmatch(PACKAGE_VERSION, version) for version in versions.values()), 'Bad .version file')
    staged = output / '.versions.json.tmp'
    staged.write_text(json.dumps(versions, indent=0, sort_keys=True) + '\n', 'ascii')
    staged.chmod(0o644)
    os.replace(staged, output / 'versions.json')


def publish(output, stage, names):
    # Hard links keep the previous versions until every replacement succeeds.
    replaced = []
    try:
        for suffix in ('.zip', '.sha256', '.version'):
            for name in names:
                target = output / (name + suffix)
                backup = stage.parent / target.name
                # A package published for the first time has nothing to keep.
                if target.exists():
                    os.link(target, backup)
                else:
                    backup = None
                os.replace(stage / target.name, target)
                replaced.append((backup, target))
    except BaseException:
        for backup, target in reversed(replaced):
            if backup:
                os.replace(backup, target)
            else:
                target.unlink()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument('--mpq', action='append', type=Path, default=[])
    parser.add_argument('--runtime', type=Path, help='Complete replacement runtime ZIP')
    parser.add_argument('--extras', type=Path, help='Complete replacement doublejump and minimap ZIP')
    parser.add_argument('--create', metavar='INSTALLED_PATH',
                        help='First publication of the one --mpq given, installed at this path')
    parser.add_argument('--check-only', action='store_true')
    parser.add_argument('--reindex', action='store_true', help='Only rewrite versions.json')
    configure_parser(parser)
    args = parser.parse_args()
    if not (args.reindex or args.mpq or args.runtime or args.extras):
        parser.error('Choose --reindex or any of --mpq, --runtime and --extras')
    if args.create and (len(args.mpq) != 1 or args.runtime or args.extras):
        parser.error('--create takes exactly one --mpq and nothing else')
    output = args.output.absolute()
    require(not output.is_symlink(), 'Refusing a linked output directory')
    with (output.parent / '.launcher-publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.reindex:
            write_index(output)
            print(f'Rewrote {output / "versions.json"}')
            return
        with TemporaryDirectory(prefix='.publish-patches-', dir=output.parent) as tmp:
            stage = Path(tmp) / 'packages'
            stage.mkdir()
            names = []
            for name, rows in updates(args, stage):
                version = '1.00001' if args.create else next_version(read_current(output, name)[0])
                package = describe(stage / (name + '.zip'))
                (stage / (name + '.sha256')).write_bytes(('\n'.join([version, package, *rows]) + '\n').encode('ascii'))
                (stage / (name + '.version')).write_bytes(version.encode('ascii'))
                names.append(name)
                print(f'Staged {name} {version} ({len(rows)} files)', flush=True)
            if args.check_only:
                return
            for file in stage.iterdir():
                file.chmod(0o644)
            publish(output, stage, names)
            write_index(output)
            print(f'Published {len(names)} packages to {output}')


if __name__ == '__main__':
    main()
