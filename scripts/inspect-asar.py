#!/usr/bin/env python3
"""Read ASAR metadata and application symbols without executing bundled JavaScript.

Usage: python3 scripts/inspect-asar.py /path/to/resources/app.asar
Extract the ASAR first with: 7z x installer.exe resources/app.asar -o/tmp/analysis
"""
import hashlib
import json
import re
import struct
import sys
from pathlib import Path


def inspect(filename):
    path = Path(filename)
    with path.open('rb') as source:
        raw = source.read(16)
        if len(raw) != 16:
            raise ValueError('Invalid ASAR header')
        _, header_size, _, json_size = struct.unpack('<4I', raw)
        if not (0 < json_size <= 32 * 1024 * 1024 and json_size <= header_size <= path.stat().st_size):
            raise ValueError('Invalid ASAR header size')
        header = json.loads(source.read(json_size))
        base = 8 + header_size
        files = {}

        def walk(entries, prefix=''):
            for name, entry in entries.items():
                relative = prefix + name
                if 'files' in entry:
                    walk(entry['files'], relative + '/')
                else:
                    files[relative] = entry

        walk(header['files'])

        def text_file(name):
            entry = files.get(name, {})
            if 'offset' not in entry or entry.get('size', 0) > 8_000_000:
                return ''
            offset, size = base + int(entry['offset']), entry['size']
            if offset < base or offset + size > path.stat().st_size:
                raise ValueError('Invalid ASAR file offset')
            source.seek(offset)
            return source.read(size).decode('utf-8')

        main = text_file('out/main/index.js')
        preload = text_file('out/preload/index.js')
        result = {
            'asar_sha256': hashlib.file_digest(path.open('rb'), 'sha256').hexdigest(),
            'package': json.loads(text_file('package.json') or '{}'),
            'application_files': {name: entry.get('size') for name, entry in files.items() if not name.startswith('node_modules/')},
            'main_classes': re.findall(r'\bclass\s+([A-Za-z]\w*)', main),
            'main_functions': re.findall(r'^(?:async )?function ([A-Za-z]\w*)', main, re.M),
            'bridge_property_names': sorted(set(re.findall(r'"([A-Za-z][A-Za-z0-9]*)":', preload))),
            'main_contains_obfuscation': '_0x' in main,
        }
        return result


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    print(json.dumps(inspect(sys.argv[1]), ensure_ascii=False, indent=2))
