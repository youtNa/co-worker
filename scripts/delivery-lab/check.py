"""Compare local slide text, notes and actual raster previews, then test restoration."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from lxml import etree
from openpyxl import load_workbook
from PIL import Image


def page_text(deck, i, notes=False):
    name = f'notesSlides/notesSlide{i}' if notes else f'slides/slide{i}'
    xml = etree.fromstring(deck.read('ppt/'+name+'.xml'))
    text = xml.xpath('//*[local-name()="t"]/text()')
    assert len(text) >= 2
    if notes:
        assert text[0] == 'Notes' and text[2] == 'Sources'
        assert len(xml.xpath('//*[local-name()="rPr" and @b="1"]')) == 2
        assert len(xml.xpath('//*[local-name()="buChar"]')) == 2
    return text


def inspect(folder):
    data = []
    with ZipFile(folder/'library.pptx') as deck:
        workbook, = [name for name in deck.namelist() if name.endswith('.xlsx')]
        chart, = [name for name in deck.namelist() if name.endswith('chart1.xml')]
        sheet = load_workbook(BytesIO(deck.read(workbook))).active
        categories = [sheet[f'A{i}'].value for i in (2, 3)]
        values = [sheet[f'B{i}'].value for i in (2, 3)]
        assert values == [60/240, 45/300]
        assert 'K2' in sheet['A5'].value
        xml = etree.fromstring(deck.read(chart))
        assert categories == xml.xpath('//*[local-name()="cat"]//*[local-name()="v"]/text()')
        assert values == list(map(float, xml.xpath('//*[local-name()="val"]//*[local-name()="v"]/text()')))
        for i in range(1, 5):
            image = Image.open(folder/f'page-{i}.png').convert('RGB')
            data.append((page_text(deck, i), page_text(deck, i, True), sha256(image.tobytes()).hexdigest()))
    return data


if __name__ == '__main__':
    first, second = map(Path, sys.argv[1:3])
    expected = list(map(int, sys.argv[3:]))
    for folder in [first, second]:
        print(folder.name, sha256((folder/'library.pptx').read_bytes()).hexdigest())
    before, after = inspect(first), inspect(second)
    with ZipFile(first/'library.pptx') as old, ZipFile(second/'library.pptx') as new:
        assert set(old.namelist()) == set(new.namelist())
        modified = sorted(name for name in old.namelist() if old.read(name) != new.read(name))
        print('Modified package parts', modified)
        assert modified == [f'ppt/slides/slide{i}.xml' for i in expected]
    for col, field in enumerate(('text', 'notes', 'pixels')):
        changes = [i+1 for i in range(4) if before[i][col] != after[i][col]]
        print(field, changes)
        if col == 1:
            assert set(changes).issubset(expected)
        else:
            assert changes == expected
    with TemporaryDirectory() as tmp:
        current = Path(tmp)/'current'
        shutil.copytree(second, current)
        shutil.copytree(first, current, dirs_exist_ok=True)
        assert (first/'library.pptx').read_bytes() == (current/'library.pptx').read_bytes()
        assert inspect(current) == before
        print('Restored the original file and previews in a temporary copy.')
