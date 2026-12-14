export const role = Object.freeze({ skip: 0, name: 1, result: 2, unit: 3, reference: 4, absolute: 5, absoluteRef: 6, percent: 7, percentRef: 8 });
const differentialFields = [
  { value: role.absolute, reference: role.absoluteRef, suffix: ', абс.', unit: '10^9/л' },
  { value: role.percent, reference: role.percentRef, suffix: ', %', unit: '%' },
];

export function resultText(text) {
  return text.replace(/^[↑↓▲▼]\s*(?=(?:[<>]=?|[≤≥])?\s*[+−-]?[\d.,])/, '')
    .replace(/(?<=\d)\s*[↑↓▲▼*]$/, '');
}

export function unitText(text) {
  const powers = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  const unit = text.replace(/10([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/gu, (_, power) =>
    '10^' + Array.from(power, digit => powers.indexOf(digit)).join(''));
  const count = /^(?:[*×]10\s*\^?\s*|10(?:\s*\^\s*|\s+))(\d{1,2})\s*(?:кл)?\s*\/\s*(л|мл|мкл)$/iu.exec(unit);
  return count ? '10^' + count[1] + '/' + count[2].toLowerCase() : text;
}

export function containsPoint([left, top, right, bottom], x, y) {
  return left <= x && x <= right && top <= y && y <= bottom;
}

export function overlaps([left, top, right, bottom], other) {
  return left < other[2] && other[0] < right && top < other[3] && other[1] < bottom;
}

export function sortRegions(regions) {
  return Array.from(regions).sort((a, b) => a.page - b.page || a.box[1] - b.box[1] || a.box[0] - b.box[0]);
}

function bandIndex(separators, position) {
  const following = separators.findIndex(separator => position <= separator);
  return following === -1 ? separators.length : following;
}

// In a single-analyte card these labels describe the measurement, not the analyte.
export function isMeasurementLabel(text) {
  return /^(?:активность|концентрация|время|расч[её]т|результат|activity|concentration|result)$/iu.test(text.trim());
}

// A value followed by a unit inside the same PDF cell. Require an identifiable
// unit so a date, reference interval or another numeric result cannot be split as one.
const inlineQuantity = /^[▲▼↑↓]?\s*((?:[<>]=?|[≤≥])?\s*[+−-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))\s*((?:(?:[\p{L}µμ]+|[×*]?10(?:\^[-+]?\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+)(?:\s*кл)?)\s*\/\s*[\p{L}µμ]+|[%‰]|fL|pg|пг|фл|сек|мс))\s*[▲▼↑↓*]?$/iu;

export function splitMeasuredValue(text) {
  const match = inlineQuantity.exec(text.trim());
  return match && { value: match[1].replace(/\s/g, ''), unit: match[2] };
}

function textBounds(items) {
  if (items.every(item => item.sourceBox)) {
    const boxes = items.map(item => item.sourceBox);
    return [Math.min(...boxes.map(box => box[0])), Math.min(...boxes.map(box => box[1])),
      Math.max(...boxes.map(box => box[2])), Math.max(...boxes.map(box => box[3]))];
  }
  return [
    Math.min(...items.map(item => item.x)) - 2, Math.min(...items.map(item => item.y - item.h * 0.7)) - 1,
    Math.max(...items.map(item => item.x + item.w)) + 2, Math.max(...items.map(item => item.y + item.h * 0.4)) + 1,
  ];
}

export function extractRegion(region, items, scan) {
  const inside = items
    .filter(item => containsPoint(region.box, item.x + item.w / 2, item.y))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const groups = region.ys.map(() => []);
  const splitRows = region.ys.length > 0 || region.singleRow === true;
  let crossing;
  let incompleteRow;

  if (splitRows) groups.push([]);
  for (const item of inside) {
    if (!crossing && region.xs.some(x => item.x + 1 < x && x < item.x + item.w - 1)) crossing = item;
    if (splitRows) {
      groups[bandIndex(region.ys, item.y)].push(item);
      continue;
    }
    const last = groups.at(-1);
    if (!last || item.y - last[0].y > Math.max(2, item.h * 0.32)) groups.push([]);
    groups.at(-1).push(item);
  }

  const nonempty = groups.filter(group => group.length);
  const cells = nonempty.map(group => {
    const columns = region.roles.map(() => []);
    for (const item of group) columns[bandIndex(region.xs, item.x + item.w / 2)].push(item);
    return columns.map(column => column
      .sort((a, b) => Math.abs(a.y - b.y) < 2 ? a.x - b.x : a.y - b.y)
      .map(item => item.text)
      .join(' '));
  });

  const column = field => region.roles.indexOf(field);
  const paired = region.roles.some(field => field >= role.absolute);
  const fields = paired ? differentialFields : [{ value: role.result, reference: role.reference, suffix: '' }];
  const assigned = region.roles.filter(field => field !== role.skip);
  const validRoles = column(role.name) >= 0 && new Set(assigned).size === assigned.length
    && fields.every(field => column(field.value) >= 0 && (!paired || column(field.reference) >= 0))
    && (!paired || [role.result, role.unit, role.reference].every(field => column(field) < 0));
  const draft = [];
  const locations = [];
  const uncertain = [];
  const fieldLocations = [];
  const gaps = [];
  let missing = 0;
  let missingTitle = false;
  let unitConflict = false;
  if (validRoles) {
    for (const [i, row] of cells.entries()) {
      let name = row[column(role.name)];
      if (region.cardTitleBox !== undefined && isMeasurementLabel(name)) {
        const heading = region.cardTitleBox && items
          .filter(item => containsPoint(region.cardTitleBox, item.x + item.w / 2, item.y))
          .sort((a, b) => a.x - b.x).map(item => item.text).join(' ');
        if (!heading || cells.length !== 1) {
          missingTitle = true;
          continue;
        }
        name = heading;
      }
      for (const field of fields) {
        const valueColumn = column(field.value);
        let value = resultText(row[valueColumn]);
        let unit = field.unit ?? unitText(row[column(role.unit)] ?? '');
        const reference = row[column(field.reference)] ?? '';
        const scanGap = scan && !paired && (name || value) && (!name || !value)
          && row.filter(Boolean).length >= 2;
        if ((!name || !value || (paired && (!reference || !/^(?:[<>]=?|[≤≥])?\s*[+−-]?\d+(?:[.,]\d+)?$/.test(value)))) && !scanGap) {
          incompleteRow ??= nonempty[i];
          missing++;
          continue;
        }
        const measured = splitMeasuredValue(value);
        if (measured) {
          if (unit && unit !== unitText(measured.unit)) {
            unitConflict = true;
            continue;
          }
          value = measured.value;
          unit = unitText(measured.unit);
        }
        draft.push([name + field.suffix, value, unit, reference]);
        const relevant = [column(role.name), valueColumn, column(role.unit), column(field.reference)];
        const at = index => nonempty[i].filter(item => bandIndex(region.xs, item.x + item.w / 2) === index);
        const result = at(valueColumn);
        if (scan) {
          const fieldBoxes = relevant.map(index => {
            if (index < 0) return null;
            const inColumn = at(index);
            if (inColumn.length) return textBounds(inColumn);
            const left = region.xs[index - 1] ?? region.box[0];
            const right = region.xs[index] ?? region.box[2];
            const rowY = Math.min(...nonempty[i].map(item => item.y));
            const offset = (left + right) / 2 * scan.slope;
            return [left, Math.max(0, rowY + offset - 8), right, Math.min(scan.h, rowY + offset + 5)];
          });
          fieldLocations.push(fieldBoxes);
          gaps.push(Boolean(scanGap));
          locations.push(fieldBoxes[1]);
        } else {
          locations.push(textBounds(result));
        }
        uncertain.push(Boolean(scanGap) || nonempty[i].some(item => item.confidence < 85 &&
          relevant.includes(bandIndex(region.xs, item.x + item.w / 2))));
      }
    }
  }

  let issue = null;
  if (crossing) issue = 'crossing';
  else if (!cells.length) issue = 'noText';
  else if (!validRoles) issue = 'assignRequired';
  else if (missingTitle) issue = 'cardTitleMissing';
  else if (unitConflict) issue = 'unitConflict';
  else if (missing) issue = 'missingRows';
  const issueBox = crossing ? textBounds([crossing]) : issue === 'missingRows' ? textBounds(incompleteRow) : null;
  return { cells, draft, locations, fieldLocations, gaps, uncertain, issue, issueBox, missing };
}

function isSize(size) {
  return Number.isFinite(size?.w) && size.w > 0 && Number.isFinite(size.h) && size.h > 0;
}

function isSeparators(values, lo, hi) {
  return Array.isArray(values) && values.every((value, i) => Number.isFinite(value)
    && value > (i === 0 ? lo : values[i - 1]) && value < hi);
}

export function isRegion(region) {
  const box = region?.box;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)
      || box[0] >= box[2] || box[1] >= box[3]) return false;
  if (region.singleRow !== undefined && region.singleRow !== true) return false;
  return isSeparators(region.xs, box[0], box[2]) && isSeparators(region.ys, box[1], box[3])
    && Array.isArray(region.roles) && region.roles.length === region.xs.length + 1
    && region.roles.every(value => Number.isInteger(value) && value >= role.skip && value <= role.percentRef);
}

export function isTemplate(template) {
  if (typeof template?.name !== 'string' || !template.name.trim()) return false;
  if (!Number.isInteger(template.pageCount) || template.pageCount < 1
      || !Array.isArray(template.pages) || !template.pages.length) return false;
  const seenPages = new Set();
  for (const page of template.pages) {
    if (!isSize(page) || !Number.isInteger(page.number) || page.number < 1
        || page.number > template.pageCount || seenPages.has(page.number)
        || !Array.isArray(page.regions) || !page.regions.length || !page.regions.every(isRegion)) return false;
    seenPages.add(page.number);
    for (const [index, region] of page.regions.entries()) {
      if (page.regions.slice(0, index).some(other => overlaps(region.box, other.box))) return false;
    }
  }
  return true;
}

export function isLegacyTemplate(template) {
  return isSize(template) && typeof template.name === 'string' && template.name.trim() !== ''
    && isRegion(template.layout);
}

export function fitsPage(source, target) {
  return Math.abs((target.w / target.h) / (source.w / source.h) - 1) <= 0.02;
}

export function scaleRegion(region, source, target) {
  const sx = target.w / source.w;
  const sy = target.h / source.h;
  return {
    box: [region.box[0] * sx, region.box[1] * sy, region.box[2] * sx, region.box[3] * sy],
    xs: region.xs.map(x => x * sx),
    ys: region.ys.map(y => y * sy),
    ...(region.singleRow ? { singleRow: true } : {}),
    roles: region.roles.slice(),
  };
}
