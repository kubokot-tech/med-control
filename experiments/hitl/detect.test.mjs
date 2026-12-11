import assert from 'node:assert/strict';
import test from 'node:test';
import { lib } from '../../gateway/src/lib/pdfText.js';
import { makeFixture } from './test/fixture.mjs';
import { findChartPages } from './charts.mjs';
import { detectTables } from './detect.mjs';
import { extractRegion } from './layout.mjs';

async function inspect(options) {
  const { bytes, expected } = await makeFixture(options);
  const pdfjs = await lib();
  const task = pdfjs.getDocument({ data: Uint8Array.from(bytes), useSystemFonts: true });
  const pdf = await task.promise;
  const pages = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const view = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      pages.push({
        page, w: view.width, h: view.height,
        items: items.filter(item => item.str?.trim()).map(item => {
          const [x, base] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
          return { x, y: base - item.height * 0.35, w: item.width, h: item.height, text: item.str.trim() };
        }),
      });
    }
    const detection = detectTables(pages);
    const charts = await findChartPages(pages, detection, pdfjs);
    const parsed = detection.marks.map(mark => extractRegion(mark, pages[mark.page - 1].items));
    return { ...detection, parsed, expected, charts };
  } finally {
    await task.destroy();
  }
}

for (const [name, options, count] of [
  ['original layout', {}, 39],
  ['Russian result, singular reference value and result history', { historyHeader: true }, 39],
  ['Russian result history before current and an extra row', { historyHeader: true, swapped: true, extra: true }, 40],
  ['a row added before the next section', { extra: true }, 40],
  ['current and previous columns swapped', { swapped: true }, 39],
]) {
  test(name, async () => {
    const { parsed, review, expected } = await inspect(options);
    assert.deepEqual(review, []);
    assert.equal(parsed.length, 6);
    assert.equal(expected.length, count);
    assert.ok(parsed.every(block => block.issue === null));
    assert.deepEqual(parsed.flatMap(block => block.draft), expected);
  });
}

test('ambiguous result columns require a choice; continued pages cannot guess a numeric column', async () => {
  const { parsed } = await inspect({ ambiguous: true });
  assert.equal(parsed.length, 6);
  assert.ok(parsed.every(block => block.issue === 'assignRequired' && !block.draft.length));
  const continued = await inspect({ headerless: true });
  assert.equal(continued.marks.length, 6);
  assert.ok(continued.parsed.slice(3).every(block => block.issue === 'assignRequired'));
});

test('scanned and unknown pages are identified for manual review', () => {
  assert.deepEqual(detectTables([{ w: 600, h: 800, items: [] }]), { marks: [], review: [1] });
});

function cardPage({ swapped = false, previousOnly = false, withTitle = true } = {}) {
  const items = [];
  function line(y, cells) {
    for (const [x, text] of cells) items.push({ x, y, h: 9, w: text.length * 4, text });
  }
  if (withTitle) line(45, [[25, 'Учебный показатель 2']]);
  line(58, [[25, 'Образец, № 123, валидация 01.01.2000']]);
  line(70, [[25, 'Метод и оборудование: учебный прибор']]);
  const current = swapped ? 315 : 175;
  const previous = swapped ? 175 : 315;
  line(85, [[25, 'Название/показатель'], [current, 'Результат'], [previous, 'Предыдущий результат'],
    [445, 'Референсные значения **']]);
  const cells = [[25, 'Концентрация'], [previous, '17 нг/мл'], [445, '<3']];
  if (!previousOnly) cells.push([current, '▼'], [current + 8, '<0,7 нг/мл']);
  line(100, cells);
  line(115, [[previous, 'от 01.01.2000']]);
  line(145, [[25, 'Комментарий: формула перевода единиц содержит число 20']]);
  return { w: 600, h: 800, items };
}

for (const swapped of [false, true]) {
  test('card title, unit and current result with previous column on the ' + (swapped ? 'left' : 'right'), () => {
    const page = cardPage({ swapped });
    const { marks } = detectTables([page]);
    assert.equal(marks.length, 1);
    const parsed = extractRegion(marks[0], page.items);
    assert.equal(parsed.issue, null);
    assert.deepEqual(parsed.draft, [['Учебный показатель 2', '<0,7', 'нг/мл', '<3']]);
    // The highlight follows the selected column, including after a swap.
    assert.equal(parsed.locations[0][0], (swapped ? 315 : 175) - 2);
  });
}

test('a previous measurement and its date cannot fill an empty current cell', () => {
  const result = detectTables([cardPage({ previousOnly: true })]);
  assert.deepEqual(result, { marks: [], review: [1] });
});

test('a card without a heading needs review and cannot borrow a heading from another page', () => {
  const first = cardPage(), second = cardPage({ withTitle: false });
  const { marks } = detectTables([first, second]);
  assert.equal(marks.length, 2);
  const parsed = extractRegion(marks[1], second.items);
  assert.equal(parsed.issue, 'cardTitleMissing');
  assert.deepEqual(parsed.draft, []);
});

test('changing the PDF supplies the new card title and values even at identical coordinates', () => {
  const first = cardPage(), next = cardPage();
  next.items.find(item => item.y === 45).text = 'Новый учебный показатель';
  next.items.find(item => item.text === '<0,7 нг/мл').text = '3,2 мкг/л';
  const mark = detectTables([first]).marks[0];
  const parsed = extractRegion(mark, next.items);
  assert.deepEqual(parsed.draft, [['Новый учебный показатель', '3,2', 'мкг/л', '<3']]);
});

test('a centered result joins adjacent name fragments without changing the current column', () => {
  const items = [];
  function line(y, values) {
    values.forEach((text, i) => {
      if (text) items.push({ x: [20, 180, 260, 340, 480][i], y, h: 10, w: text.length * 4, text });
    });
  }
  line(40, ['Наименование', 'Результат', 'Ед. изм.', 'Референсное значение', 'История результата']);
  line(58, ['Первый', '12', '%', '0 - 20', '14']);
  line(77, ['Средний объём']);
  line(83, ['', '17', '%', '0 - 20', '11']);
  line(89, ['клетки']);
  line(108, ['Последний', '13', '%', '0 - 20', '18']);
  const { marks } = detectTables([{ w: 600, h: 800, items }]);
  assert.equal(marks.length, 1);
  const mark = marks[0];
  const initial = extractRegion(mark, items);
  assert.equal(initial.issue, null);
  assert.equal(mark.choices.length, 1);
  assert.equal(mark.ys.length, 2);
  assert.equal(initial.draft.length, 3);
  assert.deepEqual(initial.draft[1], ['Средний объём клетки', '17', '%', '0 - 20']);
});

function differentialPage({ reverse, historyFirst, missing, otherDate, unit = '10⁹ кл/л' } = {}) {
  const page = { w: 600, h: 800, items: [] };
  const labels = ['Наименование', 'Абс. содержание,', 'Референсный', 'Относ.', 'Референсный', 'История результата'];
  const order = [0, ...(historyFirst ? [5] : []), ...(reverse ? [3, 4, 1, 2] : [1, 2, 3, 4]), ...(!historyFirst ? [5] : [])];
  function put(row, column, text) {
    if (!text) return;
    const w = text.length * 3.2;
    const x = 56 + 96 * order.indexOf(column) - w / 2;
    page.items.push({ x, y: row, w, h: 9, text });
  }
  labels.forEach((text, i) => put(i === 5 ? 35 : 40, i, text));
  ['', unit, 'интервал', 'содержание, %', 'интервал', '#'].forEach((text, i) => put(49, i, text));
  put(58, 1, '01.02.2000'); put(58, 3, otherDate ? '01.01.2000' : '01.02.2000');
  ['Клетки А', '0,32', '0,1 - 1,1', '12,5', '7 - 14', '19'].forEach((text, i) => put(74, i, text));
  ['Клетки Б', missing ? '' : '↑ 1,8', '0,2 - 1,2', '15', '8 - 19', '23'].forEach((text, i) => put(92, i, text));
  return page;
}

for (const options of [{}, { reverse: true, historyFirst: true }]) {
  test('two current values retain their own units, ranges and source cells ' + JSON.stringify(options), () => {
    const page = differentialPage(options);
    const { marks, review } = detectTables([page]);
    assert.deepEqual(review, []);
    assert.equal(marks.length, 1);
    const parsed = extractRegion(marks[0], page.items);
    assert.equal(parsed.issue, null);
    assert.deepEqual(parsed.draft, [
      ['Клетки А, абс.', '0,32', '10^9/л', '0,1 - 1,1'], ['Клетки А, %', '12,5', '%', '7 - 14'],
      ['Клетки Б, абс.', '1,8', '10^9/л', '0,2 - 1,2'], ['Клетки Б, %', '15', '%', '8 - 19'],
    ]);
    for (const [i, text] of ['0,32', '12,5', '↑ 1,8', '15'].entries()) {
      assert.equal(parsed.locations[i][0], page.items.find(item => item.text === text).x - 2);
    }
  });
}

test('a missing absolute count stays open for review even with a percentage and a previous result', () => {
  const page = differentialPage({ missing: true });
  const parsed = extractRegion(detectTables([page]).marks[0], page.items);
  assert.equal(parsed.issue, 'missingRows');
  assert.equal(parsed.draft.length, 3);
  assert.deepEqual(parsed.draft.at(-1), ['Клетки Б, %', '15', '%', '8 - 19']);
});

test('incompatible dates or an unidentified count unit do not produce paired results', () => {
  for (const page of [differentialPage({ otherDate: true }), differentialPage({ unit: 'мг/л' })]) {
    const { marks, review } = detectTables([page]);
    assert.deepEqual(marks.flatMap(mark => extractRegion(mark, page.items).draft), []);
    assert.deepEqual(review, [1]);
  }
});

test('a four-line name can form a single observation, while a fragment equally close to two values needs review', () => {
  const page = { w: 450, h: 650, items: [] };
  const put = (y, x, text) => page.items.push({ y, x, text, h: 10, w: text.length * 4 });
  put(25, 20, 'Test'); put(25, 190, 'Current'); put(25, 320, 'Units');
  ['Alpha', 'count', 'per', 'sample'].forEach((word, i) => put(50 + i * 10, 20, word));
  put(65, 190, '42'); put(65, 320, '%');
  const read = () => extractRegion(detectTables([page]).marks[0], page.items);
  assert.deepEqual(read().draft, [['Alpha count per sample', '42', '%', '']]);
  page.items.splice(3);
  put(50, 20, 'Test A'); put(50, 190, '4'); put(60, 20, 'fragment'); put(70, 20, 'Test B'); put(70, 190, '8');
  const parsed = read();
  assert.equal(parsed.issue, 'missingRows');
  assert.deepEqual(parsed.draft.map(row => row[0]), ['Test A', 'Test B']);
});

test('raster and vector analyzer plots skip review and preserve the preceding results', async () => {
  const { charts, parsed, expected } = await inspect({ chartPage: 'plots' });
  assert.deepEqual(charts, [3]);
  assert.deepEqual(parsed.flatMap(region => region.draft), expected);
  assert.deepEqual((await inspect({ chartPage: 'plots', standalone: true })).charts, [1]);
});

for (const kind of ['unknown', 'extraImage', 'labels', 'scan', 'table']) {
  test('chart review preserves pages with ' + kind, async () => {
    const { charts, review, parsed, expected } = await inspect({ chartPage: kind, standalone: true });
    assert.deepEqual(charts, []);
    if (kind === 'table') assert.deepEqual(parsed.flatMap(region => region.draft), expected);
    else assert.deepEqual(review, [1]);
  });
}

test('ambiguous column choices need distinct dates on every candidate before they can be shared', () => {
  function mark(dates) {
    const items = [];
    function row(y, values) {
      values.forEach((text, i) => {
        if (text) items.push({ x: [20, 160, 275, 390][i], y, h: 10, w: text.length * 4, text });
      });
    }
    row(40, ['', ...dates, '']);
    row(55, ['Test', 'Result', 'Result', 'Units']);
    row(75, ['Sample', '11', '25', 'U/L']);
    return detectTables([{ w: 500, h: 700, items }]).marks[0];
  }
  for (const dates of [['', ''], ['01.12.2026', ''], ['01.12.2026', '01.12.2026']]) {
    const region = mark(dates);
    assert.deepEqual(region.choices, [1, 2]);
    assert.equal(region.datedChoice, false);
  }
  const dated = mark(['01.12.2026', '09.12.2026']);
  const reversed = mark(['09.12.2026', '01.12.2026']);
  assert.equal(dated.datedChoice, true);
  assert.notEqual(dated.signature, reversed.signature);
});
