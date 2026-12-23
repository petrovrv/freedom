# SPDX-License-Identifier: AGPL-3.0-or-later
"""vNEXT: deterministic static transfer variants, prepared before packaging dist."""
import gzip
from pathlib import Path
import warnings

EXTENSIONS = {'.js', '.css', '.html', '.svg', '.json', '.wasm', '.webmanifest'}


def precompress(dist):
    try:
        import brotli
    except ImportError:
        brotli = None
        warnings.warn('brotli is not installed; uploading gzip variants only', stacklevel=2)
    count = 0
    for path in Path(dist).rglob('*'):
        if not path.is_file() or path.suffix not in EXTENSIONS:
            continue
        data = path.read_bytes()
        # Remove variants of a previous build, including files that became small.
        for suffix in ('.gz', '.br'):
            path.with_name(path.name + suffix).unlink(missing_ok=True)
        if len(data) <= 1024:
            continue
        path.with_name(path.name + '.gz').write_bytes(gzip.compress(data, compresslevel=9, mtime=0))
        if brotli is not None:
            path.with_name(path.name + '.br').write_bytes(brotli.compress(data, quality=11))
        count += 1
    return count
