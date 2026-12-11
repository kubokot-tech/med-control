// Treat an analyzer channel name as a chart caption only when a graphic sits
// below it. RBC, PLT and RET can also be ordinary test names in a table.
const channel = /^(?:WDF|WNR|WPC|WBC|RBC|PLT(?:-F)?|RET|DIFF|BASO|IMI)$/i;
const chartTitle = /^(?:график|гистограмма|скаттерограмма|диаграмма рассеяния|histogram|scattergram|scatter plot|graph)(?:\s+[\p{L} ()-]+)?$/iu;
const caption = item => channel.test(item.text) || chartTitle.test(item.text);
const pagination = /^(?:стр(?:аница)?\.?\s*|page\s+)?\d+\s*(?:из|of|\/)\s*\d+$/iu;
const reportDate = /^(?:дата(?: и время)? выдачи (?:отч[её]та|результата)|report(?:ed)? date)\s*:/iu;
const specimen = /^(?:биоматериал|анализаторы?|specimen|analy[sz]ers?)\s*:/iu;
const signature = /^\p{Lu}[\p{Ll}-]+\s+\p{Lu}\.\s*\p{Lu}\.$/u;

function transformedBox(bounds, matrix, util) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  util.axialAlignedBoundingBox(bounds, matrix, box);
  return box;
}

// Read drawing geometry in the same viewport as HITL text without rendering
// another copy of the page. Unhandled image encodings keep the page in review.
async function graphicsOf(data, { OPS, Util }) {
  const ops = await data.page.getOperatorList();
  let matrix = data.page.getViewport({ scale: 1 }).transform;
  const stack = [];
  const graphics = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], args = ops.argsArray[i];
    switch (fn) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
        stack.push(matrix);
        if (fn === OPS.paintFormXObjectBegin && args[0]) matrix = Util.transform(matrix, args[0]);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        matrix = stack.pop();
        if (!matrix) return null;
        break;
      case OPS.transform:
        matrix = Util.transform(matrix, args);
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
        graphics.push({ id: fn === OPS.paintImageXObject ? args[0] : null, box: transformedBox([0, 0, 1, 1], matrix, Util) });
        break;
      case OPS.constructPath: {
        const [paint, paths, bounds] = args;
        // A data trace occupies two dimensions and has more segments than a
        // box or a table rule. It still needs a chart title and matching text.
        if (paint !== OPS.stroke || !bounds || !(paths[0]?.length >= 24)) break;
        const box = transformedBox(bounds, matrix, Util);
        if (box[2] - box[0] >= 50 && box[3] - box[1] >= 24) graphics.push({ trace: true, box });
        break;
      }
      case OPS.paintImageXObjectRepeat:
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageMaskXObjectGroup:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.beginGroup:
        return null;
    }
  }
  return graphics;
}

function adjacentPlot(label, { box: [left, top, right, bottom] }, page) {
  const mid = label.x + label.w / 2;
  if (right - left >= 0.8 * page.w && bottom - top >= 0.8 * page.h) return false;
  return right - left >= 50 && bottom - top >= 24 && mid >= left && mid <= right
    && top >= label.y - label.h * 0.3 && top - label.y <= label.h * 3;
}

function printedMargin(page, item) {
  return item.y < page.h * 0.20 || item.y > page.h * 0.88;
}

function samePosition(a, b) {
  return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1);
}

function tickBesideTrace(item, panels) {
  if (!/^[+−-]?\d+(?:[.,]\d+)?%?$/.test(item.text)) return false;
  return panels.some(({ trace, box: [l, t, r, b] }) => trace &&
    ((item.x + item.w <= l + item.h && item.x + item.w >= l - 3 * item.h && item.y >= t && item.y <= b)
      || (item.x >= l - item.h && item.x <= r && item.y >= b && item.y <= b + 2 * item.h)));
}

function chartOnly(page, graphics, references) {
  if (!graphics) return false;
  const captions = page.items.filter(caption);
  const panels = new Set();
  for (const label of captions) {
    const matched = graphics.filter(g => adjacentPlot(label, g, page));
    if (!matched.length) return false;
    matched.forEach(g => panels.add(g));
  }
  const explicit = captions.some(c => chartTitle.test(c.text) || /^(?:WDF|WNR|WPC|PLT-F)$/i.test(c.text));
  if (!explicit && (new Set(captions.map(c => c.text)).size < 2 || panels.size < 2)) return false;

  const bottom = Math.max(...Array.from(panels, g => g.box[3]));
  const signoff = page.items.find(i => i.y > bottom && reportDate.test(i.text));
  const signedBy = signoff && page.items.find(i => i.y > signoff.y && signature.test(i.text));
  const panelList = [...panels];
  const comparable = references.filter(ref => Math.abs(ref.page.w - page.w) < 1 && Math.abs(ref.page.h - page.h) < 1);
  for (const item of page.items) {
    if (captions.includes(item) || tickBesideTrace(item, panelList)) continue;
    if (printedMargin(page, item) && (pagination.test(item.text) || comparable.some(ref => ref.margin.some(other =>
      other.text === item.text && samePosition([item.x, item.y], [other.x, other.y]))))) continue;
    if (item === signedBy || (item.y > bottom && (reportDate.test(item.text) || specimen.test(item.text)))) continue;
    return false;
  }
  return graphics.every(g => {
    if (panels.has(g)) return true;
    const [l, t, r, b] = g.box;
    // A letterhead or watermark must be the same PDF image, not just another
    // image with the same dimensions (which could contain scanned results).
    const inMargin = b <= page.h * 0.2 || t >= page.h * 0.88;
    const background = r - l >= page.w * 0.85 && b - t >= page.h * 0.85;
    if (g.id && (inMargin || background) && comparable.some(ref =>
      ref.graphics?.some(other => other.id === g.id && samePosition(other.box, g.box)))) return true;
    // A signature and adjacent stamp can follow the dated reporting footer.
    return Boolean(signedBy && t > signoff.y && r - l < page.w * 0.2 && b - t < page.h * 0.12
      && Math.abs(b - signedBy.y) < signedBy.h * 1.5 && l <= signedBy.x + signedBy.w * 1.6 && r >= signedBy.x);
  });
}

export async function findChartPages(pages, { marks, review }, pdfjs) {
  const withResults = new Set(marks.map(mark => mark.page));
  const candidates = review.filter(n => !withResults.has(n) && pages[n - 1].items.some(caption));
  if (!candidates.length) return [];
  const charts = [];
  const references = [];
  // Document order also lets PDF.js reuse shared image objects across pages.
  const graphics = new Map();
  for (const n of [...new Set([...withResults, ...candidates])].sort((a, b) => a - b)) {
    const page = pages[n - 1];
    const drawing = await graphicsOf(page, pdfjs).catch(() => null);
    if (candidates.includes(n)) graphics.set(n, drawing);
    if (withResults.has(n)) {
      const blocks = marks.filter(mark => mark.page === n);
      const margin = page.items.filter(item => printedMargin(page, item) &&
        !blocks.some(({ box }) => item.y >= box[1] && item.y <= box[3]));
      references.push({ page, graphics: drawing, margin });
    }
  }
  for (const n of candidates) {
    if (chartOnly(pages[n - 1], graphics.get(n), references)) charts.push(n);
  }
  return charts;
}
