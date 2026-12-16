"""Transfer only the edited text from an Artifact Tool draft to a copy of v1.

Unrelated parts, including the chart, workbook and IDs, stay byte-identical.
Only valid for this fixture's one plain text run per placeholder.
"""
from pathlib import Path
import sys
from xml.sax.saxutils import escape
from zipfile import ZipFile, ZIP_DEFLATED

from check import page_text

original, draft = map(Path, sys.argv[1:3])
targets = list(map(int, sys.argv[3:]))
assert original != draft
with ZipFile(original) as base, ZipFile(draft) as edited:
    parts = {part: base.read(part) for part in base.namelist()}
    for i in targets:
        name = f'ppt/slides/slide{i}.xml'
        old, new = page_text(base, i), page_text(edited, i)
        assert old != new
        for before, after in zip(old, new, strict=True):
            if before == after:
                continue
            source, replacement = (f'<a:t>{escape(text)}</a:t>'.encode() for text in (before, after))
            assert parts[name].count(source) == 1
            parts[name] = parts[name].replace(source, replacement)
with ZipFile(draft, 'w', compression=ZIP_DEFLATED) as z:
    for name, content in parts.items():
        z.writestr(name, content)
