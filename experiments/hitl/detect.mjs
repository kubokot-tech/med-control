import { isMeasurementLabel, resultText, role, splitMeasuredValue, unitText } from './layout.mjs';

// Header labels identify column meanings. Data values are copied only by extractRegion.
const headerPatterns = {
  name: /^(?:test(?: name)?|analyte|parameter|messgröße|messgrösse|untersuchung|показател[ьи]|наименование(?: (?:показателя|исследования|анализа))?|название(?: показателя)?|название\/показатель|исследование)$/,
  previous: /^(?:previous|prior|last|historical)(?: (?:result|value))?$|^(?:result history|history of results|vorwert|история (?:результата|результатов))$|^(?:предыдущ\p{L}*|прошл\p{L}*|архивн\p{L}*)(?: (?:результат|значение)\p{L}*)?$/u,
  result: /^(?:current(?: (?:result|value))?|this sample|result|value|aktuell|ergebnis|результат|значение|текущ(?:ий|ее)(?: (?:результат|значение))?)$/,
  unit: /^(?:units?|ед|ед изм|единиц[аы](?: измерения)?|einheit)$/,
  reference: /^(?:ref|reference(?: (?:values?|range|interval))?|normal range|референ[ст]\p{L}*(?: (?:значени[ея]|интервалы?|диапазоны?|пределы))?|норма|referenzbereich)$/u,
  flag: /^(?:flag|flags|флаг|отклонение|метка)$/,
};
const resultValue = /^(?:(?:[<>]=?|[≤≥~≈])?\s*[+−-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:\s*[%*↑↓])?|полож\p{L}*|отриц\p{L}*|не\s+(?:обнар|выяв)\p{L}*|обнаруж\p{L}*|следы|positive|negative|not detected)$/iu;

function normalized(label) {
  return label.toLowerCase().replaceAll('ё', 'е').replace(/[.:]/g, '').replace(/\s*[*†‡]+\s*$/u, '').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim();
}

function meaning(label) {
  const clean = normalized(label);
  return Object.keys(headerPatterns).find(key => headerPatterns[key].test(clean));
}

function linesOf(items) {
  const lines = [];
  for (const item of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = lines.at(-1);
    if (!last || item.y - last.y > Math.max(2, item.h * 0.32)) {
      lines.push({ y: item.y, items: [item] });
    } else {
      last.items.push(item);
    }
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

function readHeader(line, width) {
  const cells = [];
  for (const item of line.items) {
    const last = cells.at(-1);
    if (last && (item.x - last.end <= Math.max(3, item.h * 0.55)
        || (item.confidence !== undefined && normalized(last.text) === 'ед' && normalized(item.text) === 'изм'
          && item.x - last.end < 12))) {
      last.text += ' ' + item.text;
      last.end = Math.max(last.end, item.x + item.w);
    } else {
      cells.push({ text: item.text, x: item.x, end: item.x + item.w });
    }
  }
  const fields = cells.map(cell => meaning(cell.text));
  if (fields.filter(key => key === 'name').length !== 1 || fields.filter(Boolean).length < 2) return null;
  const possible = fields.flatMap((field, i) => !field || field === 'result' ? [i] : []);
  const certain = possible.length === 1 && fields[possible[0]] === 'result';
  const xs = cells.slice(1).map((cell, i) => (cells[i].end + cell.x) / 2);
  return {
    xs, width, fields, possible,
    labels: cells.map(cell => cell.text),
    roles: fields.map(field => field === 'result' && !certain ? 0 : role[field] ?? 0),
    signature: JSON.stringify([cells.map(cell => normalized(cell.text)), xs.map(x => Math.round(100 * x / width))]),
  };
}

// Carry a user's choice across ambiguous headers only when every candidate has
// a distinct printed date in that column. Compare literal dates; locale-dependent
// date parsing could change which sample a person selected.
const printedDate = /(?<!\d)(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})(?!\d)/g;

function bindDatedChoices(header, lines, index) {
  if (header.possible.length < 2) return;
  const dates = header.labels.map(label => new Set(label.match(printedDate) ?? []));
  const line = lines[index];
  for (const step of [-1, 1]) {
    const near = lines[index + step];
    if (!near || Math.abs(near.y - line.y) > 2.5 * lineHeight(line)) continue;
    // Reject partial date lines, patient metadata, data rows and dates sitting
    // across a divider instead of inferring their relationship to the header.
    const dated = near.items.map(item => ({ item, matches: item.text.trim().match(printedDate) ?? [] }));
    if (!dated.some(({ matches }) => matches.length)) continue;
    if (!dated.every(({ item, matches }) => matches.length === 1 && matches[0] === item.text.trim())) return;
    const columns = dated.map(({ item }) => columnAt(header.xs, item));
    if (new Set(columns).size !== dated.length || dated.length !== header.possible.length) return;
    for (const [i, { item, matches }] of dated.entries()) {
      const col = columns[i];
      if (!header.possible.includes(col) || header.xs.some(x => item.x < x && x < item.x + item.w)) return;
      dates[col].add(matches[0]);
    }
  }
  if (!header.possible.every(col => dates[col].size === 1)) return;
  const ordered = header.possible.map(col => [...dates[col]][0]);
  if (new Set(ordered).size !== ordered.length) return;
  for (const col of header.possible) {
    const [date] = dates[col];
    if (!header.labels[col].includes(date)) header.labels[col] += ' · ' + date;
  }
  header.signature = JSON.stringify(['dated-choice', header.signature, ordered]);
  header.datedChoice = true;
}

// A differential has two independently labelled measurements. Require both
// units and a reference immediately following each measurement in the header.
function differentialLabel(text) {
  const clean = normalized(text).replace(/[, ]+[*×]?10[\d\s^⁰¹²³⁴⁵⁶⁷⁸⁹]*(?:кл)?\/л$/u, '');
  if (/^(?:абс|абсолютное)(?: содержание| число)?[,]?$/.test(clean)) return 'absolute';
  if (/^(?:относ|относительное)(?: содержание)?(?:,? %)?[,]?$/.test(clean)) return 'percent';
  if (/^референ[ст]/u.test(clean)) return 'reference';
  return meaning(text);
}

function differentialHeader(lines, start, width) {
  const first = lines[start];
  if (!first.items.some(item => differentialLabel(item.text))) return null;
  const items = [];
  let end = start;
  for (; end < lines.length; end++) {
    const line = lines[end];
    if (line.y - first.y > first.items[0].h * 5) break;
    if (!line.items.every(({ text }) => differentialLabel(text) ||
      /^(?:интервал|содержание,?\s*%?|[#%]|[\d.]+|[*×]?10[\d^ ⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+|[*×]?10[\d^ ⁰¹²³⁴⁵⁶⁷⁸⁹]*(?:кл)?\/л|кл\/л)$/iu.test(text))) break;
    items.push(...line.items);
  }
  const columns = items.map(item => ({ field: differentialLabel(item.text), item }))
    .filter(col => col.field).sort((a, b) => a.item.x - b.item.x);
  const fields = columns.map(col => col.field);
  if (!['name', 'absolute', 'percent'].every(f => fields.filter(field => field === f).length === 1)
      || fields.filter(f => f === 'reference').length !== 2) return null;
  for (const [value, reference] of [['absolute', 'absoluteRef'], ['percent', 'percentRef']]) {
    const i = fields.indexOf(value);
    if (fields[i + 1] !== 'reference') return null;
    fields[i + 1] = reference;
  }
  const headingGaps = columns.slice(1).map((col, i) => (columns[i].item.x + columns[i].item.w + col.item.x) / 2);
  const xs = fitDividers([{ items }], { fields, xs: headingGaps });
  const textIn = field => items.filter(it => fields[columnAt(xs, it)] === field && !differentialLabel(it.text)
    && !/^\d{2}\.\d{2}\.\d{4}$/.test(it.text)).sort((a, b) => a.x - b.x).map(it => it.text).join(' ');
  const absoluteLabel = columns[fields.indexOf('absolute')].item.text;
  const inlineUnit = absoluteLabel.match(/[*×]?10.*$/u)?.[0] ?? '';
  if (![textIn('absolute'), inlineUnit].some(text => unitText(text) === '10^9/л')
      || ![textIn('percent'), columns[fields.indexOf('percent')].item.text].some(text => text.includes('%'))) return null;
  const dates = items.filter(it => /^\d{2}\.\d{2}\.\d{4}$/.test(it.text)
    && ['absolute', 'percent'].includes(fields[columnAt(xs, it)])).map(it => it.text);
  if (new Set(dates).size > 1 || fields.some(f => !['name', 'absolute', 'absoluteRef', 'percent', 'percentRef', 'previous'].includes(f))) return null;
  return { end: end - 1, header: { xs, width, fields, paired: true,
    labels: columns.map(col => col.item.text), possible: [fields.indexOf('absolute'), fields.indexOf('percent')],
    roles: fields.map(field => role[field] ?? role.skip), signature: JSON.stringify(['paired', fields, xs.map(x => Math.round(100 * x / width))]) } };
}

// Only skip lines explicitly identified as card metadata. Stop at a boundary
// instead of searching back through a preceding card for a missing title.
function findCardTitleBox(lines, headerIndex) {
  const header = lines[headerIndex];
  const anchor = header.items[0];
  for (let i = headerIndex - 1; i >= 0; i--) {
    const line = lines[i];
    if (header.y - line.y > 10 * anchor.h) break;
    const items = line.items;
    const text = items.map(item => item.text).join(' ');
    if (/^(?:метод(?:ика)?|оборудование|биоматериал|(?:method|instrument|specimen|sample)\s*:)/iu.test(text)
        || /(?:№.*валидаци|валидаци.*№)/iu.test(text)) continue;
    if (Math.abs(items[0].x - anchor.x) > 3 * anchor.h
        || !/^\p{L}/u.test(text) || /[:№]/u.test(text) || isMeasurementLabel(text)
        || /^(?:пациент|дата рождения|страница|комментарий|отч[её]т|patient|page\b|comment\b)/iu.test(text)
        || items.some((item, k) => k && item.x - items[k - 1].x - items[k - 1].w > item.h)) break;
    return [
      items[0].x - 1, Math.min(...items.map(item => item.y)) - 1,
      Math.max(...items.map(item => item.x + item.w)) + 1, Math.max(...items.map(item => item.y)) + 1,
    ];
  }
  return null;
}

function continuationOf(header) {
  if (header?.paired) return null;
  if (header?.titleBox) header = { ...header, titleBox: null };
  if (!header?.possible.length || (!header.fields.includes('previous') && header.possible.length <= 1)) return header;
  return { ...header,
    roles: header.roles.map(value => value === role.result ? 0 : value),
    possible: header.fields.flatMap((field, i) => !field || ['result', 'previous'].includes(field) ? [i] : []),
    signature: 'continuation:' + header.signature.replace(/^continuation:/, ''),
    labels: header.labels.map(() => ''), datedChoice: false,
  };
}

function columnAt(xs, item) {
  const i = xs.findIndex(x => item.x + item.w / 2 <= x);
  return i === -1 ? xs.length : i;
}

function cellsOf(line, header) {
  const cells = header.fields.map(() => []);
  for (const item of line.items) {
    cells[columnAt(header.xs, item)].push(item.text);
  }
  return cells.map(parts => parts.join(' '));
}

function looksTabular(line) {
  return line.items.length >= 3 && line.items.some(item => resultValue.test(item.text) || splitMeasuredValue(item.text))
    && line.items.some(item => /\p{L}/u.test(item.text));
}

function dataRow(line, header, continued) {
  const cells = cellsOf(line, header);
  if (!/\p{L}/u.test(cells[header.fields.indexOf('name')])) return false;
  if (!header.possible.some(i => resultValue.test(resultText(cells[i])) || splitMeasuredValue(cells[i]))) return false;
  if (!continued) return true;
  // A continuation without column labels also needs evidence in another mapped column.
  return header.fields.some((field, i) => ['unit', 'reference', 'previous'].includes(field) && cells[i] !== '');
}

// Unknown values (including dates or ranges) must not quietly disappear
// from a partially recognised page. A two-column report has no unit or
// reference cell that could otherwise identify it as a table.
function unparsedRow(line, header, betweenRows) {
  const cells = cellsOf(line, header);
  const name = header.fields.indexOf('name');
  if (!/\p{L}/u.test(cells[name])) return false;
  return betweenRows || header.possible.some(i => cells[i]) ||
    header.fields.some((field, i) => ['unit', 'reference', 'previous'].includes(field) && cells[i]);
}

function scanRowWithGap(line, header) {
  if (!line.items[0]?.sourceBox || !header.roles.includes(role.result)) return false;
  const cells = cellsOf(line, header);
  const label = cells[header.roles.indexOf(role.name)];
  const value = cells[header.roles.indexOf(role.result)];
  const previous = cells[header.fields.indexOf('previous')];
  const reference = cells[header.fields.indexOf('reference')];
  return Boolean(label || value) && (!label || !value)
    && (resultValue.test(previous ?? '') || /\d/.test(reference ?? ''));
}

// Detect printed rows from current-value baselines. Only join stacked name
// fragments when their vertical midpoint agrees with the value and each
// fragment has a unique nearest value. Otherwise retain editable dividers.
function rowStructure(block, header) {
  const parts = block.map(line => {
    const cells = cellsOf(line, header);
    return { line, cells, value: header.possible.some(i => resultValue.test(resultText(cells[i])) || splitMeasuredValue(cells[i])) };
  });
  const anchors = parts.flatMap((p, index) => p.value ? [index] : []);
  if (anchors.length === parts.length) return { ys: [] };
  let next = 0;
  const owners = parts.map((p, i) => {
    if (p.value) { next++; return i; }
    const before = anchors[next - 1], after = anchors[next];
    const above = before === undefined ? Infinity : p.line.y - block[before].y;
    const below = after === undefined ? Infinity : block[after].y - p.line.y;
    if (Math.abs(above - below) <= 2 || !anchors.length) return i;
    return above < below ? before : after;
  });
  const groups = new Map(anchors.map(i => [i, []]));
  owners.forEach((owner, i) => groups.get(owner)?.push(i));
  for (const [anchor, members] of groups) {
    if (members.length <= 1) continue;
    const labels = members.filter(i => parts[i].cells[header.fields.indexOf('name')]);
    const middle = labels.length && (block[labels[0]].y + block[labels.at(-1)].y) / 2;
    const continuous = members.every((i, j) => !j || (members[j - 1] === i - 1 && closeLines(block[i - 1], block[i])));
    if (!continuous || !labels.length || Math.abs(middle - block[anchor].y) > 0.4 * lineHeight(block[anchor])) {
      members.forEach(i => { owners[i] = i; });
    }
  }
  const ys = [];
  for (let i = 1; i < block.length; i++) {
    if (owners[i] !== owners[i - 1]) ys.push((Math.max(...block[i - 1].items.map(it => it.y)) + block[i].y) / 2);
  }
  return ys.length ? { ys } : { ys, singleRow: true };
}

const lineHeight = line => Math.max(...line.items.map(item => item.h));
const closeLines = (a, b) => Math.abs(a.y - b.y) <= 1.55 * Math.min(lineHeight(a), lineHeight(b));

function isSplitRow(lines, index, header) {
  const name = header.fields.indexOf('name');
  function part(line) {
    const cells = cellsOf(line, header);
    const label = cells[name];
    const value = header.possible.some(i => resultValue.test(resultText(cells[i])) || splitMeasuredValue(cells[i]));
    if (value) return label ? 'row' : 'value';
    if (label && cells.filter(Boolean).length === 1 && /\p{L}/u.test(label) && !meaning(label) && !label.includes(':')) return 'label';
  }
  const line = lines[index];
  const kind = part(line);
  if (kind !== 'label' && kind !== 'value') return false;
  for (const step of [-1, 1]) {
    for (let i = index + step; lines[i] && closeLines(lines[i - step], lines[i]); i += step) {
      const adjacent = part(lines[i]);
      if (kind === 'value') {
        if (adjacent === 'label') return true;
        break;
      }
      if (adjacent === 'value' || adjacent === 'row') return true;
      if (adjacent !== 'label' || Math.abs(lines[i].items[0].x - line.items[0].x) > lineHeight(line)) break;
    }
  }
  return false;
}

// Centred headings can be narrower than their data. Move a guessed divider
// into the whitespace only when the text extents of the two columns agree.
function fitDividers(block, header) {
  const bands = header.fields.map(() => ({ left: Infinity, right: -Infinity }));
  for (const { items } of block) for (const it of items) {
    const band = bands[columnAt(header.xs, it)];
    band.left = Math.min(band.left, it.x);
    band.right = Math.max(band.right, it.x + it.w);
  }
  return header.xs.map((x, i) => {
    const lo = bands[i].right, hi = bands[i + 1].left;
    return Number.isFinite(lo) && Number.isFinite(hi) && lo < hi && (x < lo || x > hi) ? (lo + hi) / 2 : x;
  });
}

export function detectTables(pages) {
  const marks = [];
  const review = [];
  let previous;
  for (const [index, page] of pages.entries()) {
    const number = index + 1;
    const start = marks.length;
    const sameWidth = previous && Math.abs(page.w / previous.width - 1) < 0.005;
    let header = sameWidth ? continuationOf(previous) : null;
    let continued = Boolean(header);
    let block = [];
    let uncertain = false;

    function finish() {
      if (!block.length) return;
      const first = block[0], last = block.at(-1);
      const top = Math.min(...first.items.map(item => item.y));
      const bottom = Math.max(...last.items.map(item => item.y));
      const margin = Math.min(3, first.items[0].h * 0.3);
      const nameColumn = header.fields.indexOf('name');
      const card = block.some(line => isMeasurementLabel(cellsOf(line, header)[nameColumn]));
      marks.push({
        ...(card ? { cardTitleBox: header.titleBox ?? null } : {}),
        page: number, box: [0, Math.max(0, top - margin), page.w, Math.min(page.h, bottom + margin)],
        xs: fitDividers(block, header), ...rowStructure(block, header), roles: header.roles.slice(),
        labels: header.labels.slice(), choices: header.paired ? [] : header.possible.slice(), signature: header.signature,
        datedChoice: Boolean(header.datedChoice),
      });
      block = [];
    }

    const lines = linesOf(page.items);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex];
      const differential = differentialHeader(lines, lineIndex, page.w);
      const startsPair = line.items.some(it => ['absolute', 'percent'].includes(differentialLabel(it.text)));
      const newHeader = differential?.header ?? (startsPair ? null : readHeader(line, page.w));
      if (newHeader) {
        finish();
        header = newHeader;
        if (differential) lineIndex = differential.end;
        else {
          bindDatedChoices(header, lines, lineIndex);
          header.titleBox = findCardTitleBox(lines, lineIndex);
        }
        if (!header.possible.length) uncertain = true;
        continued = false;
      } else if (startsPair) {
        finish();
        header = null;
        uncertain = true;
      } else if (header && (dataRow(line, header, continued) || scanRowWithGap(line, header) || (!continued && isSplitRow(lines, lineIndex, header)))) {
        const last = block.at(-1);
        if (last && line.y - last.y > Math.max(48, last.items[0].h * 5)) finish();
        block.push(line);
      } else {
        const next = lines[lineIndex + 1];
        const betweenRows = block.length > 0 && !continued && next && dataRow(next, header, false);
        if (header && !continued && unparsedRow(line, header, betweenRows)) uncertain = true;
        if (block.length) {
          finish();
          // Keep the surrounding rows in a two-column table with a gap.
          // With several result candidates a continuation still needs confirmation.
          if (!betweenRows || header.fields.length !== 2) {
            header = continuationOf(header);
            continued = true;
          }
        }
        if (looksTabular(line)) uncertain = true;
        // An unfamiliar column header must not inherit the previous table's assignments.
        if (line.items.filter(item => /\p{L}/u.test(item.text)).length >= 3 && !line.items.some(item => resultValue.test(item.text))) header = null;
      }
    }
    finish();
    previous = marks.length > start ? header : null;
    if (uncertain || marks.length === start) review.push(number);
  }
  return { marks, review };
}
