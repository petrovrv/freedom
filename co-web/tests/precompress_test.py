# SPDX-License-Identifier: AGPL-3.0-or-later
import gzip
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from precompress import precompress


class CompressionTests(unittest.TestCase):
    def test_roundtrip_and_threshold(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'main-example.js'
            data = b'const value = "roundtrip";\n' * 200
            path.write_bytes(data)
            (Path(root) / 'tiny.css').write_bytes(b' ' * 1024)
            (Path(root) / 'font.woff').write_bytes(b' ' * 2048)
            self.assertEqual(precompress(root), 1)
            self.assertEqual(gzip.decompress(Path(str(path) + '.gz').read_bytes()), data)
            try:
                import brotli
            except ImportError:
                pass
            else:
                self.assertEqual(brotli.decompress(Path(str(path) + '.br').read_bytes()), data)
            self.assertFalse((Path(root) / 'tiny.css.gz').exists())
            self.assertFalse((Path(root) / 'font.woff.gz').exists())
            path.write_bytes(b'small')
            precompress(root)
            self.assertFalse(Path(str(path) + '.gz').exists())
            self.assertFalse(Path(str(path) + '.br').exists())

    def test_without_brotli_removes_stale_variant(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(sys.modules, {'brotli': None}):
            path = Path(root) / 'app.js'
            path.write_bytes(b'a' * 2048)
            Path(str(path) + '.br').write_bytes(b'old')
            with self.assertWarns(UserWarning):
                precompress(root)
            self.assertFalse(Path(str(path) + '.br').exists())
            self.assertEqual(gzip.decompress(Path(str(path) + '.gz').read_bytes()), b'a' * 2048)


if __name__ == '__main__':
    unittest.main()
