"""Publish independent Mados packages on the downloads server.

Once: --bootstrap /var/www/html/downloads/mados/1.2.37 --manifest-sha256 <trusted digest>
Later: --mpq /tmp/patch-enUS-A.MPQ, --runtime /tmp/runtime.zip or --extras /tmp/extras.zip
Pass --mpq-reader ~/itemforge/app/mpqpy/mpqread.py when checking MPQs.
"""
import argparse
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED


DEFAULT_OUTPUT = Path('/var/www/html/downloads/mados/patches')
MPQ_PATH = r'(?:Data/(?:enUS/)?|CenturionOptions/(?:ModelProfiles|DisabledGraphics/Data)/)[\w-]+\.MPQ'
MINIMAP_FILES = {'Interface/AddOns/CENTURION_GMMinimapLayout/' + name
                 for name in ('MinimapLayout.lua', 'CENTURION_GMMinimapLayout.toc')}
RUNTIME_ROOT = {'WowClient64.exe', 'XvidDecoder.dll', 'msvcp140.dll', 'msvcp140_atomic_wait.dll',
                'vcruntime140.dll', 'vcruntime140_1.dll'}
RUNTIME_DIRS = {'Vulkan', 'HD', 'Cameras', 'CataWater', 'DLSS', 'forever_data', 'FSR', 'LICENSES'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(stream, output=None):
    result = sha256()
    for chunk in iter(lambda: stream.read(4 << 20), b''):
        result.update(chunk)
        if output is not None:
            output.write(chunk)
    return result.hexdigest()


def record(path, size, checksum):
    require(re.fullmatch('[0-9a-f]{64}', checksum) and size >= 0, f'Bad metadata for {path}')
    return f'{checksum} {size} {path}'


def describe(file):
    with file.open('rb') as stream:
        return record(file.name, file.stat().st_size, digest(stream))


def metadata(entry):
    return record(entry['path'], entry['size'], entry['sha256'])


def read_current(output, name):
    for suffix in ('.version', '.sha256', '.zip'):
        path = output / (name + suffix)
        require(path.is_file() and not path.is_symlink(), f'Missing or linked file: {path}')
    version = (output / (name + '.version')).read_text('ascii')
    lines = (output / (name + '.sha256')).read_text('ascii').splitlines()
    require(re.fullmatch(r'\d+\.\d{5}', version) and len(lines) >= 3 and lines[0] == version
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
                records.append(record(path, size, digest(src, dest)))
            require(archive.getinfo(member).file_size == size, f'{file} changed while packaging')
    return records


def runtime_records(bundle, trusted=None):
    """Only reuse the original file hashes if the whole ZIP matched a pinned release."""
    expected = {entry['path']: entry for entry in trusted or []}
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
            if trusted is not None:
                entry = expected.pop(path, None)
                require(entry and info.file_size == entry['size'], f'Unexpected runtime file: {path}')
                rows.append(metadata(entry))
            else:
                with archive.open(info) as stream:
                    rows.append(record(path, info.file_size, digest(stream)))
    require(not expected and {s.lower() for s in RUNTIME_ROOT | {'forever_data/ar_world_light.txt'}} <= seen,
            'Incomplete runtime ZIP')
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
                rows.append(record(info.filename, info.file_size, digest(stream)))
    return rows


def check_mpqs(args, files, scratch):
    sys.path.append(str(Path.home() / 'wow/tools/mados-release'))
    from mados_archive_check import check_archives, REALM_PATCH, STOCK_UI_ARCHIVES

    # The installed sidecars and ZIPs supply the gate's stock UI and realm inputs after migration.
    if not args.bootstrap:
        missing = (STOCK_UI_ARCHIVES | {REALM_PATCH}) - {path.lower() for path in files}
        for file in args.output.glob('*.sha256'):
            if file.stem.lower() not in {Path(path).stem for path in missing}:
                continue
            _, rows = read_current(args.output, file.stem)
            path = installed_mpq(file.stem, rows)
            zip_path = file.with_suffix('.zip')
            require(describe(zip_path) == rows[0], f'Bad published ZIP: {file.stem}')
            copy = scratch / Path(path).name
            with ZipFile(zip_path) as archive, archive.open(copy.name) as src, copy.open('xb') as dest:
                checksum = digest(src, dest)
            require(record(path, copy.stat().st_size, checksum) == rows[1], f'Bad published MPQ: {path}')
            files[path] = copy
    print(f'Checked {check_archives(files.items(), args.mpq_reader)} Mados MPQs', flush=True)


def bootstrap(args, stage):
    feed = args.bootstrap
    data = (feed / 'manifest.json').read_bytes()
    if args.manifest_sha256:
        require(sha256(data).hexdigest() == args.manifest_sha256, 'Wrong bootstrap digest')
    old = json.loads(data)
    require(old['schema'] == 1, 'Unsupported bootstrap format')
    mpqs, extras, expected = {}, {}, {}
    names = {'runtime', 'extras'}
    for entry in old['archives']:
        path = entry['path']
        expected[path] = metadata(entry)
        blob = feed / 'assets' / (entry['sha256'] + '.bin')
        require(blob.stat().st_size == entry['size'], f'Incorrect asset size: {path}')
        if re.fullmatch(MPQ_PATH, path, re.I):
            name = Path(path).stem.lower()
            require(name not in names, f'Duplicate MPQ basename: {name}')
            names.add(name)
            mpqs[path] = blob
        else:
            require(path not in extras, f'Duplicate extra: {path}')
            extras[path] = blob
    validate_extras(extras)
    check_mpqs(args, mpqs, stage.parent)
    for path, blob in mpqs.items():
        name = Path(path).stem
        rows = pack(stage / (name + '.zip'), {path: blob}, mpq=True)
        require(rows == [expected[path]], f'Asset hash mismatch: {path}')
        yield name, rows
    rows = pack(stage / 'extras.zip', extras)
    require(rows == [expected[path] for path in extras], 'Incorrect extras')
    yield 'extras', rows
    bundle = stage / 'runtime.zip'
    shutil.copyfile(feed / bundle.name, bundle)
    require(describe(bundle) == metadata(old['bundle']), 'Runtime ZIP hash mismatch')
    yield 'runtime', runtime_records(bundle, old['runtime'] if args.manifest_sha256 else None)


def updates(args, stage):
    mpqs = {}
    for file in args.mpq:
        require(re.fullmatch(r'[\w-]+\.MPQ', file.name, re.I), f'Invalid MPQ name: {file}')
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


def publish(output, stage, names):
    # Hard links keep the previous versions until every replacement succeeds.
    replaced = []
    try:
        for suffix in ('.zip', '.sha256', '.version'):
            for name in names:
                target = output / (name + suffix)
                backup = stage.parent / target.name
                os.link(target, backup)
                os.replace(stage / target.name, target)
                replaced.append((backup, target))
    except BaseException:
        for backup, target in reversed(replaced):
            os.replace(backup, target)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument('--bootstrap', type=Path)
    parser.add_argument('--manifest-sha256', help='Trusted digest of the old bootstrap metadata')
    parser.add_argument('--mpq', action='append', type=Path, default=[])
    parser.add_argument('--runtime', type=Path, help='Complete replacement runtime ZIP')
    parser.add_argument('--extras', type=Path, help='Complete replacement doublejump and minimap ZIP')
    parser.add_argument('--mpq-reader', type=Path, default=Path.home() / 'itemforge/app/mpqpy/mpqread.py')
    parser.add_argument('--check-only', action='store_true')
    args = parser.parse_args()
    if bool(args.bootstrap) == bool(args.mpq or args.runtime or args.extras) or (args.manifest_sha256 and not args.bootstrap):
        parser.error('Choose --bootstrap [--manifest-sha256 HASH] or a combination of --mpq, --runtime and --extras')
    output = args.output.absolute()
    require(not output.is_symlink(), 'Refusing a linked output directory')
    with (output.parent / '.launcher-publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(not args.bootstrap or not output.exists() or not any(output.iterdir()),
                'Bootstrap requires a new or empty output directory')
        with TemporaryDirectory(prefix='.publish-patches-', dir=output.parent) as tmp:
            stage = Path(tmp) / 'packages'
            stage.mkdir()
            names = []
            for name, rows in (bootstrap if args.bootstrap else updates)(args, stage):
                version = '1.00001'
                if not args.bootstrap:
                    previous, _ = read_current(output, name)
                    next_number = int(previous.replace('.', '')) + 1
                    version = f'{next_number // 100000}.{next_number % 100000:05d}'
                package = describe(stage / (name + '.zip'))
                (stage / (name + '.sha256')).write_bytes(('\n'.join([version, package, *rows]) + '\n').encode('ascii'))
                (stage / (name + '.version')).write_bytes(version.encode('ascii'))
                names.append(name)
                print(f'Staged {name} {version} ({len(rows)} files)', flush=True)
            if args.check_only:
                return
            for file in stage.iterdir():
                file.chmod(0o644)
            if args.bootstrap:
                stage.chmod(0o755)
                stage.rename(output)
            else:
                publish(output, stage, names)
            print(f'Published {len(names)} packages to {output}')


if __name__ == '__main__':
    main()
