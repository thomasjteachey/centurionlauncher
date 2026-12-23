"""Check Mados MPQs before packaging or activating a client feed."""

import argparse
from contextlib import closing
from importlib.util import module_from_spec, spec_from_file_location
from hashlib import sha256
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import os
from pathlib import Path
import re
from struct import iter_unpack, unpack_from

REALM_PATCH = 'data/enus/patch-enus-a.mpq'
STOCK_ARCHIVES = {
    'data/common.mpq', 'data/common-2.mpq', 'data/expansion.mpq', 'data/lichking.mpq',
    'data/patch.mpq', 'data/patch-2.mpq', 'data/patch-3.mpq',
    'data/enus/base-enus.mpq', 'data/enus/locale-enus.mpq', 'data/enus/speech-enus.mpq',
    'data/enus/expansion-locale-enus.mpq', 'data/enus/expansion-speech-enus.mpq',
    'data/enus/lichking-locale-enus.mpq', 'data/enus/lichking-speech-enus.mpq',
    'data/enus/patch-enus.mpq', 'data/enus/patch-enus-2.mpq', 'data/enus/patch-enus-3.mpq',
}
STOCK_UI_ARCHIVES = {
    'data/enus/patch-enus.mpq', 'data/enus/patch-enus-2.mpq', 'data/enus/patch-enus-3.mpq',
    'data/enus/locale-enus.mpq',
}
UI_ROOTS = ('interface/framexml/', 'interface/gluexml/')
CHAR_BASE_INFO = 'DBFilesClient/CharBaseInfo.dbc'
PACKAGE_VERSION = r'\d+\.\d{5}'
CHUNK = 4 << 20
# The downloads server keeps the reader with Item Forge; a dev checkout has it in wow/tools.
MPQ_READERS = (Path.home() / 'itemforge/app/mpqpy/mpqread.py',
               Path(__file__).resolve().parents[2] / 'mpqpy/mpqread.py')


def configure_parser(parser):
    default = os.environ.get('CENTURION_MPQ_READER') or next((p for p in MPQ_READERS if p.is_file()), MPQ_READERS[0])
    parser.add_argument('--mpq-reader', type=Path, default=Path(default))


def copy_hashing(source, dest=None):
    """SHA-256 of a binary stream, copying it to `dest` on the way when given."""
    result = sha256()
    for chunk in iter(lambda: source.read(CHUNK), b''):
        result.update(chunk)
        if dest is not None:
            dest.write(chunk)
    return result.hexdigest()


def sha256_file(path):
    with path.open('rb') as stream:
        return copy_hashing(stream)


def archive_reader(path):
    spec = spec_from_file_location('mados_mpq_reader', path)
    if spec is None or spec.loader is None or not path.is_file():
        raise ValueError(f'MPQ reader unavailable at {path}. Set --mpq-reader to mpqpy/mpqread.py.')
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.MPQ


def ui_names(path, mpq):
    archive = mpq(path)
    with closing(archive.f):
        listing = archive.extract('(listfile)')
    if not listing:
        raise ValueError(f'{path}: the stock archive needs a listfile to verify the interface')
    files = listing.decode('ascii', errors='replace').replace(chr(92), '/').lower().splitlines()
    return {name for name in files if name.startswith(UI_ROOTS)}


def check_layout_and_contents(name, path, mpq, stock_ui_names):
    archive = mpq(path)
    with closing(archive.f):
        if len(archive.ht) != archive.ht_size * 16 or len(archive.bt) != archive.bt_size * 16:
            raise ValueError(f'{name}: truncated MPQ file tables')
        invalid = sum(archive.bt_size <= entry[-1] < 0xfffffffe for entry in iter_unpack('<IIII', archive.ht))
        if invalid:
            raise ValueError(f'{name}: {invalid} MPQ file references are outside the block table')
        if name not in STOCK_ARCHIVES:
            # Test the stock paths directly, including in archives without a listfile.
            # A standalone Lua file that no stock TOC loads cannot shadow the stock UI.
            overrides = {member for member in stock_ui_names if archive.find(member) is not None}
            if overrides:
                raise ValueError(f'{name}: {len(overrides)} stock UI overrides, including {min(overrides)}')
        if name == REALM_PATCH:
            data = archive.extract(CHAR_BASE_INFO)
            if data is None or len(data) < 20:
                raise ValueError(f'{name}: {CHAR_BASE_INFO} is missing or unreadable')
            magic, records, fields, record_size, string_size = unpack_from('<4sIIII', data)
            if (magic != b'WDBC' or not records or fields != 2 or record_size != 2
                    or len(data) != 20 + records * record_size + string_size):
                raise ValueError(f'{name}: {CHAR_BASE_INFO} has an invalid DBC header')


def check_archives(archives, reader_path):
    mpq = archive_reader(reader_path)
    files = {name.lower(): path for name, path in archives if Path(name).suffix.lower() == '.mpq'}
    required = STOCK_UI_ARCHIVES | {REALM_PATCH}
    if missing := required - files.keys():
        raise ValueError(f'Missing required Mados archives: {", ".join(sorted(missing))}')
    stock_ui_names = set()
    for name in sorted(STOCK_UI_ARCHIVES):
        stock_ui_names.update(ui_names(files[name], mpq))
    for toc in ('interface/framexml/framexml.toc', 'interface/gluexml/gluexml.toc'):
        if toc not in stock_ui_names:
            raise ValueError(f'Stock UI file absent from the base archives: {toc}')
    # Catch the realm patch first so a broken release fails before scanning other archives.
    for name in (REALM_PATCH, *sorted(files.keys() - {REALM_PATCH})):
        check_layout_and_contents(name, files[name], mpq, stock_ui_names)
    return len(files)


def check_packages(feed, reader_path):
    # The launcher never needs a release-wide file list. Check the published
    # ZIPs directly, including their installed MPQ names and extracted hashes.
    archives = []
    required = {'runtime', 'extras', 'patch-enUS-A', 'patch-enUS-B', 'patch-W'}
    with TemporaryDirectory(dir=feed.parent) as work:
        for version_file in sorted(feed.glob('*.version')):
            name = version_file.stem
            required.discard(name)
            version = version_file.read_text('ascii')
            stamp, package, *records = version_file.with_suffix('.sha256').read_text('ascii').splitlines()
            if stamp != version or not re.fullmatch(PACKAGE_VERSION, version):
                raise ValueError(f'Inconsistent version for {name}')
            archive = version_file.with_suffix('.zip')
            if package != f'{sha256_file(archive)} {archive.stat().st_size} {archive.name}':
                raise ValueError(f'Invalid ZIP for {name}')
            if name in ('runtime', 'extras'):
                continue
            if not re.fullmatch(r'[A-Za-z0-9_-]+', name) or len(records) != 1:
                raise ValueError(f'Invalid MPQ package {name}')
            digest, size, target = records[0].split(' ', 2)
            dest = Path(work) / (name + '.MPQ')
            with ZipFile(archive) as bundle:
                if bundle.namelist() != [dest.name] or Path(target).name != dest.name:
                    raise ValueError(f'Unexpected payload for {name}')
                with bundle.open(dest.name) as src, dest.open('xb') as out:
                    checksum = copy_hashing(src, out)
            if checksum != digest or dest.stat().st_size != int(size):
                raise ValueError(f'Invalid MPQ payload for {name}')
            archives.append((target, dest))
        if required:
            raise ValueError(f'Missing Mados packages: {sorted(required)}')
        return check_archives(archives, reader_path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('feed', type=Path)
    configure_parser(parser)
    args = parser.parse_args()
    print(f'Verified {check_packages(args.feed, args.mpq_reader)} Mados MPQs')


if __name__ == '__main__':
    main()
