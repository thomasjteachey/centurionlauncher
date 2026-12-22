"""Check Mados MPQs before packaging or activating a client feed."""

import argparse
from contextlib import closing
from importlib.util import module_from_spec, spec_from_file_location
import json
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
TOOLS = Path(__file__).resolve().parents[2]


def configure_parser(parser):
    parser.add_argument('--mpq-reader', type=Path,
                        default=os.environ.get('CENTURION_MPQ_READER', TOOLS / 'mpqpy/mpqread.py'))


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


def check_feed(feed, reader_path):
    manifest = json.loads((feed / 'manifest.json').read_bytes())
    if manifest['schema'] != 1:
        raise ValueError('Unsupported Mados manifest schema')
    files = []
    names = set()
    for entry in manifest['archives']:
        name = entry['path']
        digest = entry['sha256']
        if name.lower() in names or not re.fullmatch(r'[0-9a-f]{64}', digest):
            raise ValueError(f'Invalid Mados manifest archive: {name}')
        names.add(name.lower())
        blob = feed / 'assets' / (digest + '.bin')
        if blob.stat().st_size != entry['size']:
            raise ValueError(f'{name}: staged file size differs from the manifest')
        files.append((name, blob))
    return check_archives(files, reader_path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('feed', type=Path)
    configure_parser(parser)
    args = parser.parse_args()
    print(f'Verified {check_feed(args.feed, args.mpq_reader)} Mados MPQs')


if __name__ == '__main__':
    main()
