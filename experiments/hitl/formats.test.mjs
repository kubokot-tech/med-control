import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { canFinish, createReviewedDraft } from './completion.mjs';
import { inspectPdf } from './test/fixture.mjs';

const require = createRequire(new URL('../../gateway/package.json', import.meta.url));
const PDFDocument = require('pdfkit');
const font = require.resolve('pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf');

// Independent PDFs, so a preceding page cannot provide a missing heading.
// Draw by column to exercise documents whose text stream is not row-major.
async function report(order, lines, { centered = false, size = 10, step = 38, title } = {}) {
  const pdf = new PDFDocument({ size: [720, 440], margin: 0 });
  const chunks = [];
  const output = new Promise((resolve, reject) => {
    pdf.on('data', chunk => chunks.push(chunk));
    pdf.on('error', reject);
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
  });
  pdf.font(font).fontSize(size);
  const width = 680 / order.length;
  if (title) pdf.text(title, 20, 20, { lineBreak: false });
  for (const [i, key] of order.entries()) {
    for (const [j, row] of lines.entries()) {
      if (!row[key]) continue;
      const fragments = row[key].split('\n');
      for (const [line, fragment] of fragments.entries()) {
        const offset = centered ? (width - pdf.widthOfString(fragment)) / 2 : 0;
        const y = 55 + j * step + (line - (fragments.length - 1) / 2) * size * 1.1;
        pdf.text(fragment, 20 + i * width + offset, y, { lineBreak: false });
      }
    }
  }
  pdf.end();
  const result = await inspectPdf(await output);
  const groups = result.marks.map((mark, i) => ({ mark, parsed: result.parsed[i] }));
  const source = { pdf: { numPages: 1 }, data: new Map([[1, result.pages[0]]]),
    checkedPages: new Set(), chartPages: result.charts, auto: result };
  return { ...result, groups, draft: createReviewedDraft(source, groups) };
}

function checkRows(result, expected) {
  assert.deepEqual(result.review, []);
  assert.deepEqual(result.parsed.map(block => block.issue), [null]);
  assert.deepEqual(result.draft.observations.map(row => [
    row.test_name_raw, row.result_text, row.unit_raw ?? '', row.ref_text_raw ?? '',
  ]), expected);
}

function* permutations(keys) {
  if (!keys.length) yield [];
  for (const key of keys) {
    for (const rest of permutations(keys.filter(k => k !== key))) yield [key, ...rest];
  }
}

const headers = {
  ru: { name: 'Наименование', current: 'Результат', old: 'История результата', unit: 'Ед. изм.', ref: 'Референсное значение' },
  en: { name: 'Test name', current: 'Current value', old: 'Previous value', unit: 'Units', ref: 'Reference range' },
  de: { name: 'Untersuchung', current: 'Ergebnis', old: 'Vorwert', unit: 'Einheit', ref: 'Referenzbereich' },
};
const order = Object.keys(headers.ru);
const permutations5 = [...permutations(order)];

for (const [lang, heading] of Object.entries(headers)) {
  test(lang + ' — all 120 column orders preserve current cells, multiline labels and units', async () => {
    assert.equal(permutations5.length, 120);
    const rows = [
      { name: 'Alpha', current: '5,25', old: '4,85', unit: 'ммоль/л', ref: '4,0 – 6,0' },
      { name: 'Beta\nvolume', current: '84', old: '92', unit: 'fL', ref: '80 - 95' },
      { name: 'Gamma', current: '≤0.7', old: '0.9', unit: 'μg/L', ref: '<1.0' },
    ];
    const extra = { name: 'Delta', current: '0', old: '16', unit: '%', ref: '0 - 20' };
    for (const [index, columns] of permutations5.entries()) {
      const printed = index % 2 ? [rows[0], extra, ...rows.slice(1)] : rows;
      const parsed = await report(columns, [heading, ...printed], { centered: index % 3 === 0, size: [8, 9, 10][index % 3] });
      try {
        checkRows(parsed, printed.map(r => [r.name.replace('\n', ' '), r.current, r.unit, r.ref]));
        for (const [i, row] of printed.entries()) {
          const [l, t, r, b] = parsed.draft.observations[i].source_location.result_box;
          const cells = parsed.pages[0].items.filter(c => l <= c.x && c.x + c.w <= r && t <= c.y && c.y <= b);
          assert.deepEqual(cells.map(cell => cell.text), [row.current]);
        }
      } catch (error) {
        throw new Error(lang + ' ' + columns.join(' / ') + ' #' + index, { cause: error });
      }
    }
  });
}

const cardOrder = ['name', 'current', 'old', 'ref'];
for (const columns of [cardOrder, ['name', 'old', 'current', 'ref']]) {
  for (const [quantity, value, unit] of [
    ['<0,1 нг/мл', '<0,1', 'нг/мл'],
    ['≥ 1.2 mg/L', '≥1.2', 'mg/L'],
    ['<= 0.6 mg/dL', '<=0.6', 'mg/dL'],
    ['>= 5 %', '>=5', '%'],
    ['2,4 ×10^9 кл/л', '2,4', '10^9/л'],
    ['3,4 10^9/л', '3,4', '10^9/л'],
    ['4.3 10^9/L', '4.3', '10^9/L'],
    ['12.1 pg ↑', '12.1', 'pg'],
    ['45 мкмоль/л *', '45', 'мкмоль/л'],
  ]) {
    test('card ' + columns[1] + ' first, ' + quantity, async () => {
      const row = { name: 'Концентрация', old: '11 нг/мл', current: quantity, ref: '0 – 15' };
      const result = await report(columns, [headers.ru, row], { title: 'Пробный белок' });
      checkRows(result, [['Пробный белок', value, unit, row.ref]]);
    });
  }
}

for (const [previous, current] of [['2026-03-01', '2026-03-02'], ['02.11.2026', '09.11.2026']]) {
  for (const position of ['above', 'below']) {
    test('ambiguous ' + previous + ' and ' + current + ' ' + position + ' the headings', async () => {
      const heading = { ...headers.en, old: 'Result', current: 'Result' };
      const signatures = new Set();
      for (const columns of [order, ['name', 'old', 'current', 'unit', 'ref']]) {
        const dateLine = { old: previous, current };
        const first = position === 'above' ? [dateLine, heading] : [heading, dateLine];
        const result = await report(columns, [...first, { name: 'Alpha', current: '5', old: '9', unit: '%', ref: '0 - 20' }], { step: 20 });
        assert.equal(result.draft, null);
        assert.equal(result.parsed[0].issue, 'assignRequired');
        assert.equal(result.marks[0].datedChoice, true);
        signatures.add(result.marks[0].signature);
      }
      assert.equal(signatures.size, 2);
    });
  }
}

for (const value of ['03.12.2026', '13:45', '3 - 10', 'pending', '']) {
  test('unreadable result cannot silently disappear between valid rows: ' + JSON.stringify(value), async () => {
    const columns = ['name', 'current'];
    const result = await report(columns, [headers.en, { name: 'Alpha', current: '5' },
      { name: 'Beta', current: value }, { name: 'Gamma', current: '7' }]);
    assert.equal(canFinish(result.groups, result.review), false);
    assert.deepEqual(result.parsed.flatMap(block => block.draft.map(row => row[0])), ['Alpha', 'Gamma']);
  });
}

for (const reversed of [false, true]) {
  const absolute = ['count', 'countRef'];
  const percent = ['ratio', 'ratioRef'];
  for (const historyFirst of [false, true]) {
    const pairs = reversed ? [...percent, ...absolute] : [...absolute, ...percent];
    const columns = historyFirst ? ['name', 'old', ...pairs] : ['name', ...pairs, 'old'];
    test('differential counts with separate ranges, ' + columns.join(' / '), async () => {
      const heading = { name: 'Показатель', count: 'Абс., 10^9/л', countRef: 'Референсный',
        ratio: 'Относ., %', ratioRef: 'Референсный', old: 'История результата' };
      const row = { name: 'Клетки А', count: '<=0,3', countRef: '0,1 – 0,7', ratio: '8', ratioRef: '5 – 9', old: '14' };
      const result = await report(columns, [heading, row], { centered: true, size: 9 });
      checkRows(result, [
        ['Клетки А, абс.', '<=0,3', '10^9/л', '0,1 – 0,7'],
        ['Клетки А, %', '8', '%', '5 – 9'],
      ]);
    });
  }
}

for (const columns of [order, ['name', 'old', 'current', 'unit', 'ref']]) {
  for (const [current, unit] of [['', 'mg/L'], ['15 mg/L', 'mg/dL'], ['4.3 10^9/л', '10^12/л']]) {
    test('manual check for a blank or conflicting units, ' + columns[1] + ' first, ' + current, async () => {
      const row = { name: 'Beta', current, unit, old: '123', ref: '1 - 20' };
      const result = await report(columns, [headers.en, { ...row, name: 'Alpha', current: '5' }, row]);
      assert.equal(result.draft, null);
      assert.deepEqual(result.parsed.flatMap(block => block.draft.map(r => r[1])), ['5']);
    });
  }
}

test('flags next to a numeric value do not remove comparison signs or become part of the number', async () => {
  const result = await report(order, [headers.en,
    { name: 'Alpha', current: '↑ >=0.6', old: '0.5', unit: 'mg/L', ref: '<0.5' },
    { name: 'Beta', current: '10*', old: '4', unit: 'mg/dL', ref: '<8' }]);
  checkRows(result, [['Alpha', '>=0.6', 'mg/L', '<0.5'], ['Beta', '10', 'mg/dL', '<8']]);
});
