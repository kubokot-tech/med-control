import test from 'node:test';
import assert from 'node:assert/strict';
import { canFinish, collectionDate, createReviewedDraft, pendingReviewPages } from './completion.mjs';

function source() {
  return {
    digest: 'c'.repeat(64), pdf: { numPages: 3 }, checkedPages: new Set(),
    auto: { review: [2] }, chartPages: [3],
    data: new Map([[1, { items: ['text'] }], [2, { items: ['text'] }]]),
  };
}

function group(page, issue = null) {
  return {
    mark: { page },
    parsed: { issue, draft: [['Sample marker', '<0,7', 'mg/L', '≤1']], locations: [[32, 54, 60, 67]] },
  };
}

test('marks an unread page as pending and records an explicit omission', () => {
  const state = source();
  assert.equal(createReviewedDraft(state, [group(1)]), null);
  state.checkedPages.add(2);
  const draft = createReviewedDraft(state, [group(1)]);
  assert.deepEqual(draft.pages, [
    { page: 1, coverage: 'rows', checked_separately: false },
    { page: 2, coverage: 'reviewed_without_rows', checked_separately: true },
    { page: 3, coverage: 'chart_only', checked_separately: false },
  ]);
  assert.equal(draft.sha256, state.digest);
  assert.equal(draft.lab_name, null);
  assert.equal(draft.doc_date, null);
  assert.deepEqual(draft.observations, [{
    test_name_raw: 'Sample marker', result_text: '<0,7', unit_raw: 'mg/L', ref_text_raw: '≤1',
    source_location: { page: 1, result_box: [32, 54, 60, 67] },
  }]);
});

test('rejects empty documents and partial drafts even when some rows look valid', () => {
  const state = source();
  state.checkedPages.add(2);
  assert.equal(createReviewedDraft(state, [group(1), group(2, 'missingRows')]), null);
  assert.equal(createReviewedDraft(state, [group(1, 'assignRequired')]), null);
  assert.equal(canFinish([], []), false);
});

test('removing the last region reopens review of a previously detected page', () => {
  const state = source();
  state.checkedPages.add(2);
  assert.deepEqual(pendingReviewPages(state, [group(2).mark]), [1]);
  state.checkedPages.add(1);
  assert.deepEqual(pendingReviewPages(state, [group(2).mark]), []);
  assert.equal(createReviewedDraft(state, [group(2)]).pages[0].coverage, 'reviewed_without_rows');
});

test('keeps scan and unreadable-page exclusions visible without blocking usable pages', () => {
  const state = source();
  state.checkedPages.add(2);
  state.data.set(2, { items: [] });
  assert.equal(createReviewedDraft(state, [group(1)]).pages[1].coverage, 'excluded_no_text');
  state.data.delete(2);
  assert.equal(createReviewedDraft(state, [group(1)]).pages[1].coverage, 'excluded_unreadable');
});

test('collection dates use the explicit day, including restored ISO dates', () => {
  for (const date of ['09.12.2026', '09122026', '2026-12-09']) {
    assert.equal(collectionDate(date), '2026-12-09');
  }
  assert.equal(collectionDate('20261209', 'en'), '2026-12-09');
  assert.equal(collectionDate('29.02.2024'), '2024-02-29');
  for (const date of ['', '09', '09.12', '31.04.2026', '2026-02-29', '00.12.2026', '01.13.2026', '12/09/2026']) {
    assert.equal(collectionDate(date), null);
  }
});
