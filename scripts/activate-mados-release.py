"""Activate a staged Mados feed on the downloads server after archive validation."""

from argparse import ArgumentParser
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
from tempfile import mkdtemp
from zipfile import ZipFile

from mados_archive_check import check_feed, configure_parser


def digest(path):
    result = sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b''):
            result.update(chunk)
    return result.hexdigest()


def verify(path, expected):
    if digest(path) != expected:
        raise ValueError(f'SHA-256 mismatch for {path}')


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--downloads', type=Path, default=Path('/var/www/html/downloads'))
    parser.add_argument('--previous', required=True, help='Expected live launcher version')
    parser.add_argument('--release', required=True)
    parser.add_argument('--manifest-sha256', required=True, help='Digest embedded in the launcher')
    parser.add_argument('--launcher-zip', type=Path, required=True)
    parser.add_argument('--launcher-sha256', required=True)
    parser.add_argument('--check-only', action='store_true')
    configure_parser(parser)
    args = parser.parse_args()
    for version in (args.previous, args.release):
        if not re.fullmatch(r'\d+\.\d+\.\d+', version):
            parser.error('Expected dotted release versions')
    if tuple(map(int, args.release.split('.'))) <= tuple(map(int, args.previous.split('.'))):
        parser.error('The candidate release must be newer than the previous version')
    for value in (args.manifest_sha256, args.launcher_sha256):
        if not re.fullmatch(r'[0-9a-f]{64}', value):
            parser.error('Expected lowercase SHA-256 digests')

    downloads = args.downloads.resolve(strict=True)
    feeds = downloads / 'mados'
    current_version = downloads / 'centurionlauncher.version'
    current_zip = downloads / 'centurionlauncher.zip'
    candidate = feeds / args.release
    with (feeds / '.launcher-publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not args.check_only and current_version.read_text(encoding='ascii').strip() != args.previous:
            raise ValueError('Launcher version changed while the release was being prepared')
        manifest_path = candidate / 'manifest.json'
        verify(manifest_path, args.manifest_sha256)
        manifest = json.loads(manifest_path.read_bytes())
        if manifest['release'] != args.release:
            raise ValueError('Manifest and launcher release versions differ')

        count = check_feed(candidate, args.mpq_reader)
        print(f'Verified {count} Mados MPQs', flush=True)
        previous_path = feeds / args.previous / 'manifest.json'
        previous = json.loads(previous_path.read_bytes())
        previous_archives = {entry['path']: entry for entry in previous['archives']}
        for entry in manifest['archives']:
            if previous_archives.get(entry['path']) != entry:
                name = entry['sha256']
                verify(candidate / 'assets' / (name + '.bin'), name)
        bundle = manifest['bundle']
        runtime = candidate / 'runtime.zip'
        if runtime.stat().st_size != bundle['size']:
            raise ValueError('Runtime bundle size differs from the manifest')
        if bundle != previous['bundle']:
            verify(runtime, bundle['sha256'])
        verify(args.launcher_zip, args.launcher_sha256)
        with ZipFile(args.launcher_zip) as archive:
            if archive.namelist() != ['CenturionLauncher.exe'] or archive.testzip() is not None:
                raise ValueError('Invalid launcher ZIP')
        if args.check_only:
            print('Staged Mados release passed activation checks', flush=True)
            return

        stage = Path(mkdtemp(prefix=f'.publish-{args.release}-', dir=feeds))
        pending_zip = stage / 'centurionlauncher.zip'
        pending_version = stage / 'centurionlauncher.version'
        shutil.copyfile(args.launcher_zip, pending_zip)
        verify(pending_zip, args.launcher_sha256)
        pending_version.write_bytes(args.release.encode('ascii'))
        pending_zip.chmod(0o644)
        pending_version.chmod(0o644)
        backup_zip = stage / 'previous-launcher.zip'
        backup_version = stage / 'previous-launcher.version'
        os.link(current_zip, backup_zip)
        os.link(current_version, backup_version)
        try:
            os.replace(pending_zip, current_zip)
            os.replace(pending_version, current_version)
        except BaseException:
            os.replace(backup_zip, current_zip)
            os.replace(backup_version, current_version)
            raise
        print(f'Activated Mados {args.release}. Previous launcher saved in {stage}', flush=True)


if __name__ == '__main__':
    main()
