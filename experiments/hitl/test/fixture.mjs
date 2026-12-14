import { createRequire } from 'node:module';
import { lib } from '../../../gateway/src/lib/pdfText.js';
import { findChartPages } from '../charts.mjs';
import { detectTables } from '../detect.mjs';
import { extractRegion } from '../layout.mjs';

const require = createRequire(new URL('../../../gateway/package.json', import.meta.url));
const PDFDocument = require('pdfkit');

// Small synthetic histogram with axes and a bell-shaped curve.
const plot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAAAAACEICPDAAAAmElEQVR4nO3V0QqAMAgF0Pv/P23RU6i7uoaOYD7U0nlYEAkRgSwEDnCAnwAArYfA3U6FCHiamRACr+sXAOreDsBZ9QKJoAAG6z4gEwwAeWoBdNrfVgnkYgzYrLuvDvCSo1wJkH2tMiD3cRYCmX8UA8gcMCUP4JNIFR2Az0JdNkAwS80O2Aj63Z6Zdk3oV5gNfpxMLJ9gO3ABl6QJkmgSJ2EAAAAASUVORK5CYII=', 'base64');

function drawChartPage(pdf, kind) {
  if (kind === 'scan') {
    pdf.image(plot, 5, 5, { width: 580, height: 780 });
    return;
  }
  pdf.fontSize(10).text('PLT-F', 80, 60, { lineBreak: false }).text('WPC', 280, 60, { lineBreak: false });
  if (kind === 'labels') return;
  pdf.image(plot, 30, 75, { width: 148, height: 100 });
  // A vector trace in a translated graphics context.
  pdf.save().translate(230, 75).moveTo(0, 0);
  for (let x = 1; x <= 16; x++) pdf.lineTo(x * 9, 3 * x + 5 * Math.sin(x));
  pdf.stroke().restore();
  if (kind === 'unknown') pdf.text('Unmapped analyte   4.7 mg/L', 30, 240);
  if (kind === 'extraImage') pdf.image(plot, 30, 255, { width: 400, height: 140 });
  if (kind === 'table') {
    for (const [i, x] of [30, 190, 310, 420].entries()) {
      pdf.text(['Test', 'Current', 'Units', 'Reference'][i], x, 240);
      pdf.text(['Example X', '12', 'U/L', '5 - 16'][i], x, 258);
    }
  }
}

// Entirely synthetic. Distinct previous/current values detect a column swap even
// when both numbers fit the reference interval.
export async function makeFixture({ extra = false, swapped = false, ambiguous = false,
  headerless = false, historyHeader = false, datedHeaders, ambiguousSecondPage = false, notesPage = false, chartPage, standalone = false } = {}) {
  const pdf = new PDFDocument({ size: [600, 800], margin: 0 });
  if (historyHeader) pdf.font(require.resolve('pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'));
  const chunks = [];
  const output = new Promise((resolve, reject) => {
    pdf.on('data', chunk => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });
  const expected = [];
  const counts = standalone ? [] : [7, 7, 6, 6, 7, 6];
  if (extra) counts[1]++;
  let y = 60;
  const labels = swapped ? ['Current result', 'Previous result'] : ['Previous result', 'Current result'];
  const historyLabels = ['Наименование', 'Результат', 'Ед. изм.', 'Референсное значение', 'История результата'];
  if (swapped) [historyLabels[1], historyLabels[4]] = [historyLabels[4], historyLabels[1]];
  for (const [section, count] of counts.entries()) {
    if (section === 3) {
      pdf.addPage();
      y = 60;
    }
    function row(cells) {
      const positions = historyHeader ? [25, 182, 291, 351, 483] : [34, 215, 310, 420, 487];
      cells.forEach((value, i) => pdf.fontSize(10).text(value, positions[i], y, { lineBreak: false }));
      y += 18;
    }
    pdf.fontSize(13).text('Series ' + (section + 1), 34, y, { lineBreak: false });
    y += 20;
    const reverse = datedHeaders && section >= 3 ? !swapped : swapped;
    if (!headerless || section === 0) {
      // The same Result/Result labels have opposite chronology on page two.
      const dates = ['', ...(reverse ? ['09.12.2026', '01.12.2026'] : ['01.12.2026', '09.12.2026']), '', ''];
      if (datedHeaders === 'above') row(dates);
      const unclear = datedHeaders || ambiguous || (ambiguousSecondPage && section >= 3);
      row(historyHeader ? historyLabels : ['Test', ...(unclear ? ['Result', 'Result'] : labels), 'Units', 'Reference']);
      if (datedHeaders === 'below') row(dates);
    }
    for (let i = 0; i < count; i++) {
      const current = String(25 + i), previous = String(11 + i);
      const name = 'Example ' + (section + 1) + '-' + (i + 1);
      const unit = 'U/L', range = '0 - 50';
      if (historyHeader) row([name, swapped ? previous : current, unit, range, swapped ? current : previous]);
      else row([name, ...(reverse ? [current, previous] : [previous, current]), unit, range]);
      expected.push([name, current, unit, range]);
    }
    y += 16;
  }
  if (notesPage) pdf.addPage().fontSize(12).text('Notes for this sample', 34, 60);
  if (chartPage) {
    if (!standalone) pdf.addPage();
    drawChartPage(pdf, chartPage);
    if (chartPage === 'table') expected.push(['Example X', '12', 'U/L', '5 - 16']);
  }
  pdf.end();
  return { bytes: await output, expected };
}

// Use the same coordinates and text layer as app.mjs.
export async function inspectPdf(bytes) {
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
    return { ...detection, parsed, pages, charts };
  } finally {
    await task.destroy();
  }
}
