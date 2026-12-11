import assert from 'node:assert/strict';
import test from 'node:test';
import { extractRegion, fitsPage, isLegacyTemplate, isTemplate,
  overlaps, role, scaleRegion, sortRegions } from './layout.mjs';

const region = {
  box: [20, 40, 560, 85],
  xs: [220, 310, 400, 460],
  ys: [],
  roles: [role.name, role.skip, role.result, role.unit, role.reference],
};

function item(text, x, y, w = 30) {
  return { text, x, y, w, h: 10 };
}

const sample = [
  item('Test A', 30, 50),
  item('42', 235, 50),
  item('<0.6', 330, 50),
  item('10^9/L', 412, 50),
  item('0 – 5', 475, 50),
];

test('extracts the assigned current value and preserves comparison signs and units', () => {
  const result = extractRegion(region, sample);
  assert.equal(result.issue, null);
  assert.deepEqual(result.draft, [['Test A', '<0.6', '10^9/L', '0 – 5']]);
});

test('a current cell missed by OCR stays editable without taking an archived value', () => {
  const skew = 0.07;
  const scanned = sample.filter(entry => entry.text !== '<0.6').map(entry => ({
    ...entry,
    confidence: 95,
    sourceBox: [entry.x, entry.y, entry.x + entry.w, entry.y + entry.h],
  }));
  const result = extractRegion(region, scanned, { slope: skew, h: 800 });
  assert.deepEqual(result.draft, [['Test A', '', '10^9/L', '0 – 5']]);
  assert.deepEqual(result.gaps, [true]);
  assert.deepEqual(result.uncertain, [true]);
  assert.deepEqual(result.locations[0].filter((_, i) => i % 2 === 0), [310, 400]);
  assert.deepEqual(result.fieldLocations[0][0], [30, 50, 60, 60]);
});

test('allows disjoint blocks and flags a heading that crosses a column divider', () => {
  const heading = item('Second section', 190, 98, 80);
  const second = sample.map(entry => ({ ...entry, text: entry.text === 'Test A' ? 'Test B' : entry.text, y: 120 }));
  const items = [...sample, heading, ...second];
  const laterRegion = { ...region, page: 1, box: [20, 108, 560, 140] };
  const earlierRegion = { ...region, page: 1 };
  const nextPage = { ...region, page: 2 };
  assert.equal(extractRegion({ ...region, box: [20, 40, 560, 140] }, items).issue, 'crossing');
  assert.equal(overlaps(earlierRegion.box, laterRegion.box), false);
  assert.equal(overlaps(earlierRegion.box, [30, 80, 320, 95]), true);
  assert.equal(extractRegion(earlierRegion, items).issue, null);
  assert.equal(extractRegion(laterRegion, items).issue, null);
  assert.deepEqual(sortRegions([nextPage, laterRegion, earlierRegion]), [earlierRegion, laterRegion, nextPage]);
});

test('can join a wrapped name without treating it as a new result', () => {
  const followup = sample.map(entry => ({ ...entry, y: 77 }));
  const items = [...sample, item('continued', 30, 61), ...followup];
  assert.equal(extractRegion(region, items).issue, 'missingRows');
  const result = extractRegion({ ...region, ys: [70] }, items);
  assert.equal(result.issue, null);
  assert.equal(result.draft[0][0], 'Test A continued');
  assert.equal(result.draft.length, 2);
});

test('requires a single role for each field other than Skip', () => {
  const duplicatedResult = { ...region, roles: [role.name, role.result, role.result, role.unit, role.reference] };
  assert.equal(extractRegion(duplicatedResult, sample).issue, 'assignRequired');
});

test('validates multi-page and legacy templates without changing stored geometry', () => {
  const first = { number: 1, w: 600, h: 440, regions: [region, { ...region, box: [20, 110, 560, 140] }] };
  const second = { number: 2, w: 600, h: 440, regions: [region] };
  const template = { name: 'Example', pageCount: 2, pages: [first, second] };
  assert.equal(isTemplate(template), true);
  assert.equal(isTemplate({ ...template, pages: [first, first] }), false);
  assert.equal(isTemplate({ ...template, pages: [second, { ...first, regions: [region, region] }] }), false);
  assert.equal(isLegacyTemplate({ name: 'Old', w: 600, h: 440, layout: region }), true);
  assert.equal(fitsPage(first, { w: 300, h: 220 }), true);
  assert.equal(fitsPage(first, { w: 440, h: 600 }), false);
  assert.deepEqual(scaleRegion(region, first, { w: 300, h: 220 }), {
    box: [10, 20, 280, 42.5], xs: [110, 155, 200, 230], ys: [], roles: region.roles,
  });
  assert.deepEqual(region.box, [20, 40, 560, 85]);
});

test('removing the final row divider can join one wrapped result and survive template scaling', () => {
  const joined = { ...region, singleRow: true };
  const pageSize = { w: 600, h: 440 };
  const restored = scaleRegion(joined, pageSize, pageSize);
  assert.deepEqual(restored, joined);
  const items = [...sample, item('continued', 30, 61)];
  assert.deepEqual(extractRegion(restored, items).draft, [['Test A continued', '<0.6', '10^9/L', '0 – 5']]);
});
