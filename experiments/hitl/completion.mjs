// Keep the lab date a calendar day. A timezone conversion can change it.
export function collectionDate(value, locale = 'ru') {
  let text = value.trim();
  if (/^\d{8}$/.test(text)) {
    text = locale === 'en'
      ? text.replace(/^(....)(..)(..)$/, '$1-$2-$3')
      : text.replace(/^(..)(..)(....)$/, '$1.$2.$3');
  }
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  const iso = local ? `${local[3]}-${local[2]}-${local[1]}` : text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso.startsWith('0000-')) return null;
  const day = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === iso ? iso : null;
}

// A page that lost its last marked region needs an explicit decision, just
// like a page where detection could not find a table in the first place.
export function pendingReviewPages(source, marks) {
  const withRegions = new Set(marks.map(mark => mark.page));
  const pending = new Set(source.auto.review);
  for (let page = 1; page <= source.pdf.numPages; page++) {
    if (!withRegions.has(page) && !source.chartPages.includes(page)) pending.add(page);
  }
  return [...pending].filter(page => !source.checkedPages.has(page)).sort((a, b) => a - b);
}

export function canFinish(groups, pendingPages) {
  return pendingPages.length === 0 && groups.length > 0 && groups.every(({ parsed }) =>
    !parsed.issue && parsed.draft.length > 0 && parsed.draft.length === parsed.locations.length);
}

export function createReviewedDraft(source, groups) {
  const pending = pendingReviewPages(source, groups.map(group => group.mark));
  if (!canFinish(groups, pending)) return null;

  const observations = groups.flatMap(({ mark, parsed }) => parsed.draft.map((row, i) => ({
    test_name_raw: row[0],
    result_text: row[1],
    unit_raw: row[2] || null,
    ref_text_raw: row[3] || null,
    source_location: { page: mark.page, result_box: parsed.locations[i].slice() },
  })));
  const withRows = new Set(observations.map(row => row.source_location.page));
  const pages = Array.from({ length: source.pdf.numPages }, (_, index) => {
    const page = index + 1;
    let coverage = 'rows';
    if (!withRows.has(page)) {
      if (source.chartPages.includes(page)) coverage = 'chart_only';
      else if (!source.data.has(page)) coverage = 'excluded_unreadable';
      else if (!source.data.get(page).items.length) coverage = 'excluded_no_text';
      else coverage = 'reviewed_without_rows';
    }
    return { page, coverage, checked_separately: source.checkedPages.has(page), ...(source.scans?.has(page) && { ocr: true }) };
  });
  return {
    kind: 'medcontrol.lab-review-draft',
    version: 1,
    sha256: source.digest,
    lab_name: null,
    doc_date: null,
    pages,
    observations,
  };
}

export function downloadReviewedDraft(draft) {
  const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'MedControl-lab-draft.json';
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
