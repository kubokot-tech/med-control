"""Generate Russian-language practice forms. All names and results are synthetic."""
from pathlib import Path
import sys

from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas


font = sys.argv[1]
output = Path(sys.argv[2])
output.mkdir(parents=True, exist_ok=True)
pdfmetrics.registerFont(TTFont('Report', font))
ink = HexColor('#183735')
muted = HexColor('#42645e')
edges = [24, 178, 272, 353, 470, 576]


def canvas(name, title):
    pdf = Canvas(str(output / name), pagesize=(600, 800), invariant=True)
    pdf.setTitle(title)
    pdf.setAuthor('MedControl synthetic fixtures')
    return pdf


def write(pdf, y, cells, xs, size=10, color=ink):
    pdf.setFillColor(color)
    pdf.setFont('Report', size)
    for x, text in zip(xs, cells):
        if text:
            pdf.drawString(x, 800 - y, text)


def heading(pdf, title):
    write(pdf, 44, ['ТЕСТОВЫЙ БЛАНК'], [30], 10, muted)
    write(pdf, 75, [title], [30], 20)


def table(pdf, layout, rows, y=130):
    xs = [x + 6 for x in edges[:-1]]
    for i, cells in enumerate([layout, *rows]):
        if i % 2 == 0:
            pdf.setFillColor(HexColor('#e8f1ee') if not i else HexColor('#f2f6f5'))
            pdf.rect(edges[0], 800 - y - 9, edges[-1] - edges[0], 22, fill=1, stroke=0)
        if isinstance(cells[0], tuple):
            name, *values = cells
            write(pdf, y - 5, [name[0]], xs)
            write(pdf, y + 6, [name[1]], xs)
            write(pdf, y, values, xs[1:])
        else:
            write(pdf, y, cells, xs, 9.5 if not i else 10)
        y += 24


base = [
    ('Показатель А', '7,4', '6,1', 'Ед/л', '5 - 10'),
    (('Средний объём', 'учебной клетки'), '84', '78', 'фл', '75 - 95'),
    ('Показатель В', '12', '14', '%', '10 - 18'),
]
cols = ('Наименование', 'Текущий', 'Прошлый', 'Ед. изм.', 'Референс')
for changed, name in [(False, '01-table.pdf'), (True, '02-table-changed.pdf')]:
    pdf = canvas(name, 'Учебная панель')
    heading(pdf, 'Учебная панель')
    if changed:
        rows = [base[0], ('Новый показатель', '4,2', '3,9', 'Ед/л', '3 - 6'), *base[1:]]
        table(pdf, (cols[0], cols[2], cols[1], *cols[3:]), [(a, b, c, u, r) for a, c, b, u, r in rows])
    else:
        table(pdf, cols, base)
    pdf.save()

pdf = canvas('03-dates-swapped.pdf', 'Учебная панель в динамике')
for i in range(2):
    heading(pdf, f'Учебная панель в динамике / {i + 1}')
    dates = ('03.12.2026', '09.12.2026')
    if i:
        dates = dates[::-1]
    write(pdf, 107, dates, [184, 278], 10, muted)
    values = [('Показатель Г', '32', '41'), ('Показатель Д', '39', '52'), ('Показатель Е', '46', '63')]
    if i:
        values = [('Показатель Ж', '71', '11'), ('Показатель З', '82', '22'), ('Показатель И', '93', '33')]
    table(pdf, ('Наименование', 'Результат', 'Результат', 'Ед. изм.', 'Референс'),
          [(n, a, b, 'Ед/л', '0 - 100') for n, a, b in values])
    pdf.showPage()
pdf.save()

pdf = canvas('04-single-card.pdf', 'Учебный белок З')
heading(pdf, 'Учебный белок З')
write(pdf, 103, ['Образец, № 123, валидация 09.12.2026'], [30])
write(pdf, 118, ['Метод и оборудование: учебный прибор'], [30])
write(pdf, 140, ['Название/показатель', 'Предыдущий результат', 'Результат', 'Референсные значения'], [30, 176, 322, 444], 9.5)
write(pdf, 161, ['Концентрация', '17 нг/мл', '<0,7 нг/мл', '<3'], [30, 176, 322, 444])
write(pdf, 178, ['от 03.12.2026'], [176])
pdf.save()
