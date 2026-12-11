import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const gatewayRequire = createRequire(new URL('../../gateway/package.json', import.meta.url));
const PDFDocument = gatewayRequire('pdfkit');
const pdfjs = pathToFileURL(dirname(gatewayRequire.resolve('pdfjs-dist/package.json')) + '/');
const output = new URL('./dist/', import.meta.url);

function demo() {
  const pdf = new PDFDocument({ size: [600, 440], margin: 0, info: { Title: 'Synthetic lab report' } });
  const chunks = [];
  const completed = new Promise((resolve, reject) => {
    pdf.on('data', chunk => chunks.push(chunk));
    pdf.on('error', reject);
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
  });

  function section(title, rows, y) {
    const edges = [30, 228, 312, 396, 462, 570];
    const labels = ['Test', 'Previous', 'Current', 'Units', 'Reference'];
    pdf.fillColor('#24433d').font('Helvetica-Bold').fontSize(13).text(title, 30, y, { lineBreak: false });
    y += 24;
    for (const [index, row] of [labels, ...rows].entries()) {
      if (!index) pdf.rect(edges[0], y, edges.at(-1) - edges[0], 24).fill('#e3eee9');
      pdf.lineWidth(0.5).strokeColor('#afc1ba');
      for (let column = 0; column < row.length; column++) {
        pdf.rect(edges[column], y, edges[column + 1] - edges[column], 24).stroke();
        pdf.fillColor('#233b39').font(index ? 'Helvetica' : 'Helvetica-Bold').fontSize(10)
          .text(row[column], edges[column] + 8, y + 7, { lineBreak: false });
      }
      y += 24;
    }
  }

  pdf.fillColor('#233b39').font('Helvetica-Bold').fontSize(19).text('Synthetic lab report', 30, 30);
  section('Blood counts', [
    ['Hemoglobin', '136', '143', 'g/L', '120 - 160'],
    ['Leukocytes', '5.4', '6.3', '10^9/L', '4.0 - 10.0'],
  ], 80);
  section('Platelets', [
    ['Platelets', '213', '236', '10^9/L', '150 - 400'],
    ['Platelet volume', '9.4', '10.2', 'fL', '7.5 - 12.0'],
  ], 220);
  pdf.addPage({ size: [600, 440], margin: 0 });
  section('Reticulocytes', [
    ['Reticulocytes', '0.8', '1.1', '%', '0.5 - 2.0'],
    ['Reticulocytes, absolute', '39', '53', '10^9/L', '25 - 90'],
  ], 80);
  pdf.end();
  return completed;
}

const source = name => readFile(new URL(name, import.meta.url), 'utf8');
const readLocale = async language => JSON.parse(await source('../../locales/' + language + '/hitl.json'));
const [html, css, app, layout, detector, charts, completion, ru, en, worker, engine, sample, license] = await Promise.all([
  source('index.html'), source('styles.css'), source('app.mjs'), source('layout.mjs'), source('detect.mjs'), source('charts.mjs'), source('completion.mjs'),
  readLocale('ru'), readLocale('en'),
  readFile(new URL('legacy/build/pdf.worker.min.mjs', pdfjs)),
  readFile(new URL('legacy/build/pdf.min.mjs', pdfjs)),
  demo(),
  readFile(new URL('LICENSE', pdfjs)),
]);

if (Object.keys(ru).sort().join() !== Object.keys(en).sort().join()) {
  throw new Error('HITL locale keys differ between ru and en');
}
const assets = JSON.stringify({
  pdfjs: engine.toString('base64'),
  worker: worker.toString('base64'),
  demo: sample.toString('base64'),
  locales: { ru, en },
}).replaceAll('<', '\\u003c');

const layoutUrl = 'data:text/javascript;base64,' + Buffer.from(layout).toString('base64');
const linkedDetector = detector.replace("'./layout.mjs'", JSON.stringify(layoutUrl));
const detectorUrl = 'data:text/javascript;base64,' + Buffer.from(linkedDetector).toString('base64');
const chartsUrl = 'data:text/javascript;base64,' + Buffer.from(charts).toString('base64');
const completionUrl = 'data:text/javascript;base64,' + Buffer.from(completion).toString('base64');
const inlineApp = app.replace("'./completion.mjs'", JSON.stringify(completionUrl)).replace("'./charts.mjs'", JSON.stringify(chartsUrl)).replace("'./layout.mjs'", JSON.stringify(layoutUrl))
  .replace("'./detect.mjs'", JSON.stringify(detectorUrl));
const singleFile = html
  .replace('/* HITL_STYLES */', () => css)
  .replace('/* HITL_ASSETS */', () => assets)
  .replace('/* HITL_APP */', () => inlineApp);

await mkdir(output, { recursive: true });
await Promise.all([
  writeFile(new URL('MedControl-HITL.html', output), singleFile),
  writeFile(new URL('sample.pdf', output), sample),
  writeFile(new URL('PDFjs-LICENSE.txt', output), license),
]);
