"""Annotate and verify the locally generated chart's two input values."""
import io
import sys
from zipfile import ZipFile, ZIP_DEFLATED

from openpyxl import load_workbook
from openpyxl.styles import Font

path, family = sys.argv[1:]
with ZipFile(path) as deck:
    files = {name: deck.read(name) for name in deck.namelist()}
key, = [name for name in files if name.endswith('.xlsx')]
book = load_workbook(io.BytesIO(files[key]))
sheet = book.active
assert [sheet['B2'].value, sheet['B3'].value] == [60/240, 45/300]
sheet['A1'] = '统计周与跨馆归还总量'
sheet['A5'] = 'Source: 两馆签字汇总表 K2。按每册首次登记计算人工补录率。'
sheet.column_dimensions['A'].width = 75
sheet.column_dimensions['B'].width = 26
for row in sheet:
    for cell in row:
        if cell.value is not None:
            cell.font = Font(name=family, size=12)
for keycell in ('B2', 'B3'):
    sheet[keycell].number_format = '0%'
buffer = io.BytesIO()
book.save(buffer)
files[key] = buffer.getvalue()
with ZipFile(path, 'w', compression=ZIP_DEFLATED) as deck:
    for name, content in files.items():
        deck.writestr(name, content)
