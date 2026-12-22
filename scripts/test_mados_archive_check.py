"""Regression tests for the archive issues blocked by the Mados release gate."""

from io import BytesIO
from pathlib import Path
from struct import pack
from unittest import TestCase, main
from unittest.mock import Mock

from mados_archive_check import CHAR_BASE_INFO, REALM_PATCH, check_layout_and_contents

STOCK_TOC = 'interface/framexml/framexml.toc'


class MadosArchiveCheckTest(TestCase):
    def setUp(self):
        self.mpq = Mock()
        self.archive = self.mpq.return_value
        self.archive.f = BytesIO()
        self.archive.ht_size = self.archive.bt_size = 1
        self.archive.ht = pack('<IIII', 0, 0, 0, 0)
        self.archive.bt = bytes(16)
        self.archive.find.return_value = None
        self.archive.extract.return_value = pack('<4sIIII', b'WDBC', 1, 2, 2, 1) + bytes(3)

    def check(self):
        check_layout_and_contents(REALM_PATCH, Path('realm.MPQ'), self.mpq, {STOCK_TOC})

    def test_accepts_clean_realm_patch(self):
        self.check()
        self.archive.extract.assert_called_once_with(CHAR_BASE_INFO)

    def test_rejects_entry_past_the_file_table(self):
        self.archive.ht = pack('<IIII', 0, 0, 0, 1)
        with self.assertRaisesRegex(ValueError, 'outside the block table'):
            self.check()
        self.archive.extract.assert_not_called()

    def test_rejects_a_stock_ui_override_even_without_a_listfile(self):
        self.archive.find.return_value = 0
        with self.assertRaisesRegex(ValueError, 'stock UI overrides'):
            self.check()
        self.archive.find.assert_called_once_with(STOCK_TOC)

    def test_rejects_unreadable_char_base_info(self):
        self.archive.extract.return_value = None
        with self.assertRaisesRegex(ValueError, 'CharBaseInfo.dbc is missing or unreadable'):
            self.check()


if __name__ == '__main__':
    main()
