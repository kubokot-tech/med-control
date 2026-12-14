import { canFinish, collectionDate, createReviewedDraft, downloadReviewedDraft, pendingReviewPages } from './completion.mjs';
import { findChartPages } from './charts.mjs';
import { detectTables } from './detect.mjs';
import { containsPoint, extractRegion, fitsPage, isLegacyTemplate, isRegion, isTemplate,
  overlaps, role, scaleRegion, sortRegions } from './layout.mjs';

const element = id => document.getElementById(id);
const assets = JSON.parse(element('assets').textContent);
// Only the app's same-origin review window receives a host from the selected upload.
const host = assets.embedded ? window.frameElement.mcLabReview : null;
async function sha256(bytes) {
  if (!crypto.subtle && host) return host.hash(bytes);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

const decode = encoded => Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
const moduleUrl = encoded => URL.createObjectURL(new Blob([decode(encoded)], { type: 'text/javascript' }));
const pdfjs = await import(host ? '/lab-review/pdf.min.mjs' : moduleUrl(assets.pdfjs));
if (host) {
  pdfjs.GlobalWorkerOptions.workerPort = new Worker(new URL('/lab-review/pdf.worker.min.mjs', document.baseURI), { type: 'module' });
} else {
  pdfjs.GlobalWorkerOptions.workerSrc = moduleUrl(assets.worker);
}

const overlay = element('overlay');
const svgNamespace = 'http://www.w3.org/2000/svg';
const roleNames = ['skip', 'name', 'result', 'unit', 'reference', 'absolute', 'absoluteRef', 'percent', 'percentRef'];
const modeHints = { area: 'addHelp', columns: 'columnsHelp', rows: 'rowsHelp' };
const templateKey = 'mc-manual-layout-2';
const legacyKey = 'mc-manual-layout-1';
const statuses = new Map();

let locale = host?.language === 'en' ? 'en' : 'ru';
let source;
let loadingTask;
let documentRequest = 0;
let pageRequest = 0;
let openingPage = 1;
let pageNumber = 1;
let view;
let marks = [];
let nextId = 0;
let activeId;
let highlighted;
let sourceOrigin;
let resultFilter = '';
let zoomPercent = 100;
let history = [];
let editVersion = 0;
let mode = 'area';
let drag;
let applying = false;
let readyToSave = false;
let checkpointKey;

function saveCheckpoint() {
  if (!host || !source || !view) return;
  const date = element('report-date').value;
  const lab = element('report-lab').value;
  const key = JSON.stringify([source.digest, editVersion, pageNumber, activeId, date, lab]);
  if (checkpointKey === key) return;
  checkpointKey = key;
  void host.checkpoint({ version: 1, digest: source.digest, page: pageNumber, activeId,
    marks: structuredClone(marks), checkedPages: [...source.checkedPages],
    scans: [...source.scans], corrections: [...source.corrections], date, lab })
    .catch(() => {
      checkpointKey = undefined;
      status('checkpoint-status', 'checkpointFailed');
    });
}
const savedTemplates = readTemplates(templateKey, isTemplate);
const legacyTemplates = readTemplates(legacyKey, isLegacyTemplate);

function t(key, values = {}) {
  return (host?.messages || assets.locales[locale])[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
}

function readTemplates(key, validate) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(saved) ? saved.filter(validate) : [];
  } catch {
    return [];
  }
}

function status(id, key, values = {}) {
  if (key) statuses.set(id, { key, values });
  else statuses.delete(id);
  element(id).textContent = key ? t(key, values) : '';
}

function localize() {
  document.documentElement.lang = locale;
  document.title = t('title');
  for (const node of document.querySelectorAll('[data-text]')) node.textContent = t(node.dataset.text);
  for (const node of document.querySelectorAll('[data-label]')) node.setAttribute('aria-label', t(node.dataset.label));
  for (const node of document.querySelectorAll('[data-placeholder]')) node.placeholder = t(node.dataset.placeholder);
  for (const [id, message] of statuses) status(id, message.key, message.values);
  refreshTemplates();
  if (view) render();
}

function pageMarks() {
  return sortRegions(marks.filter(mark => mark.page === pageNumber));
}

function activeMark() {
  return marks.find(mark => mark.id === activeId && mark.page === pageNumber);
}

function remember(changedPages = [pageNumber]) {
  sourceOrigin = undefined;
  highlighted = undefined;
  history.push({ marks: structuredClone(marks), activeId, page: pageNumber,
    checkedPages: new Set(source.checkedPages), corrections: new Map(source.corrections) });
  for (const page of changedPages) source.checkedPages.delete(page);
  status('export-status', null);
  if (history.length > 60) history.shift();
  editVersion++;
  status('template-status', null);
}

function setMode(next) {
  mode = next;
  for (const key of Object.keys(modeHints)) element(key).setAttribute('aria-pressed', String(mode === key));
  element('hint').textContent = t(modeHints[mode]);
}

function shape(tag, attributes) {
  const shape = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
  overlay.append(shape);
  return shape;
}

function rectangle(box, classes) {
  const [left, top, right, bottom] = box;
  return shape('rect', { x: left, y: top, width: right - left, height: bottom - top, class: classes });
}

function draw(preview) {
  overlay.replaceChildren();
  for (const mark of pageMarks()) {
    const [left, top, right, bottom] = mark.box;
    const active = mark.id === activeId;
    const modifier = active ? '' : ' inactive-divider';
    rectangle(mark.box, active ? 'region-box active' : 'region-box');
    for (const x of mark.xs) shape('line', { x1: x, y1: top, x2: x, y2: bottom, class: 'column-divider' + modifier });
    for (const y of mark.ys) shape('line', { x1: left, y1: y, x2: right, y2: y, class: 'row-divider' + modifier });
  }
  if (preview) rectangle(preview, 'region-box preview');
  if (view?.slope) for (const shape of overlay.children) shape.setAttribute('transform', `matrix(1 ${view.slope} 0 1 0 0)`);
  if (highlighted && highlighted.markId === activeId) rectangle(highlighted.box, 'result-highlight');
}

function refreshTemplates() {
  const select = element('saved');
  const current = select.value;
  select.replaceChildren();
  savedTemplates.forEach((template, index) => select.add(new Option(template.name, 'new:' + index)));
  legacyTemplates.forEach((template, index) => select.add(new Option(t('legacyTemplate', { name: template.name }), 'old:' + index)));
  if (Array.from(select.options).some(option => option.value === current)) select.value = current;
  select.disabled = applying || !select.length;
  element('apply').disabled = select.disabled;
  element('saved-tools').hidden = !select.length;
  element('save').disabled = applying || !readyToSave;
  element('export-draft').disabled = applying || !readyToSave;
}

function renderMapping(mark, parsed) {
  const list = element('regions');
  const current = pageMarks();
  list.replaceChildren();
  current.forEach((area, index) => list.add(new Option(t('regionNumber', { number: index + 1 }), area.id)));
  list.disabled = !current.length;
  if (mark) list.value = mark.id;
  element('remove').disabled = !mark;
  element('mapping').hidden = !mark;
  const table = element('map');
  const focusedColumn = table.contains(document.activeElement) ? document.activeElement.dataset.column : null;
  table.replaceChildren();
  if (!mark) return;
  mark.roles.forEach((assignedRole, index) => {
    const row = table.insertRow();
    row.insertCell().textContent = String(index + 1);
    row.insertCell().textContent = parsed.cells.find(cells => cells[index])?.[index] ?? '—';
    const select = document.createElement('select');
    select.dataset.column = String(index);
    select.setAttribute('aria-label', t('columnNumber', { number: index + 1 }));
    roleNames.forEach((name, value) => select.add(new Option(t(name), value)));
    select.value = assignedRole;
    select.onchange = () => {
      remember();
      mark.roles[index] = Number(select.value);
      render();
    };
    row.insertCell().append(select);
    if (select.dataset.column === focusedColumn) select.focus();
  });
}

function setPane(pane) {
  element('work').dataset.pane = pane;
  for (const name of ['draft', 'original']) element('nav-' + name).setAttribute('aria-pressed', String(pane === name));
}

function focusAt(target) {
  if (element('panels').contains(target)) setPane('draft');
  if (element('original').contains(target)) setPane('original');
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'center', inline: 'nearest' });
}

async function goToFragment(page, mark) {
  const state = source;
  if (pageNumber !== page || openingPage !== page) await showPage(page, mark?.id);
  if (state !== source || pageNumber !== page || openingPage !== page || (mark && !marks.includes(mark))) return false;
  setPane('original');
  if (mark && activeMark() !== mark) {
    selectMark(mark.id);
    render();
  }
  return true;
}

function reviewButton(parent, text, action, primary = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.classList.toggle('primary', primary);
  button.onclick = action;
  parent.append(button);
}

function renderSourceTrail() {
  const hasRow = sourceOrigin?.kind === 'result';
  element('source-trail').hidden = !sourceOrigin;
  element('source-caption').textContent = hasRow ? sourceOrigin.caption : '';
  element('source-back').textContent = t(hasRow ? 'backToRow' : 'backToReview');
  element('original').classList.toggle('locating', Boolean(sourceOrigin));
  const correction = element('ocr-correction');
  correction.hidden = !sourceOrigin?.correction;
  if (!correction.hidden) {
    for (const [index, edit] of [...correction.querySelectorAll('input')].entries()) {
      edit.value = sourceOrigin.values[index];
      edit.onfocus = () => {
        if (!sourceOrigin?.boxes?.[index]) return;
        highlighted = { markId: activeId, box: sourceOrigin.boxes[index] };
        draw();
        overlay.querySelector('.result-highlight')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      };
    }
  }
}

function returnFromSource() {
  if (sourceOrigin?.kind === 'result') {
    const row = element('draft').querySelector('[data-source="' + sourceOrigin.key + '"]');
    focusAt(row ?? element('draft-panel'));
  } else {
    focusAt(element('review-title'));
  }
}

function showFragment(issueBox, origin = { kind: 'review' }) {
  setPane('original');
  sourceOrigin = origin;
  highlighted = issueBox ? { markId: activeId, box: issueBox } : undefined;
  draw();
  renderSourceTrail();
  element('draft').querySelector('.selected-row')?.classList.remove('selected-row');
  if (origin.key) element('draft').querySelector('[data-source="' + origin.key + '"]')?.closest('tr').classList.add('selected-row');
  const box = overlay.querySelector('.result-highlight') ?? overlay.querySelector('.region-box.active') ?? element('paper');
  box.setAttribute('tabindex', '-1');
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', origin.caption ?? t('fragmentOnPage', { page: pageNumber }));
  box.focus({ preventScroll: true });
  box.scrollIntoView({ block: 'center', inline: 'nearest' });
}

function columnProblem(mark) {
  if (mark.roles.length === 1) return 'splitColumns';
  if (!mark.roles.includes(role.name)) return 'pickName';
  if (mark.roles.some(field => field >= role.absolute)) return 'pairFields';
  if (!mark.roles.includes(role.result)) return 'pickResult';
  return 'duplicateField';
}

function renderColumnChoices(mark, parsed, location) {
  const hasHeader = mark.labels.some(Boolean);
  const sample = parsed.cells.find(row => mark.choices.some(index => row[index])) ?? [];
  const name = sample[mark.roles.indexOf(role.name)];
  const choices = element('choices');
  choices.hidden = false;
  for (const index of mark.choices) {
    const label = mark.labels[index];
    const unique = label && mark.labels.filter(value => value === label).length === 1;
    const caption = [unique ? label : t('columnNumber', { number: index + 1 }), sample[index]].filter(Boolean).join(' · ');
    reviewButton(choices, caption, () => {
      const affected = marks.filter(other => (other === mark || (mark.datedChoice && other.datedChoice && other.signature === mark.signature))
        && !other.roles.includes(role.result));
      remember(affected.map(other => other.page));
      for (const other of affected) other.roles[index] = role.result;
      render();
      element('review-title').focus({ preventScroll: true });
    });
  }
  reviewButton(element('review-actions'), t('showFragment'), async () => {
    if (await goToFragment(mark.page, mark)) showFragment();
  });
  return { title: 'chooseResult', help: mark.datedChoice ? 'applyDatedHeader' : hasHeader ? 'chooseThisRegion' : 'chooseContinuation',
    location: name ? location + ' · ' + name : location };
}

// Show nearby printed headings as context only when the entire preceding line
// fits the same columns. No roles are derived from these examples.
function manualColumnHeadings(mark) {
  const [left, top, right] = mark.box;
  const candidates = source.data.get(mark.page).items.filter(item =>
    item.x >= left && item.x + item.w <= right && item.y < top && top - item.y <= 3 * item.h);
  if (!candidates.length) return [];
  const nearest = candidates.reduce((a, b) => a.y > b.y ? a : b);
  const items = candidates.filter(item => nearest.y - item.y <= Math.max(2, nearest.h * 0.32));
  const parsed = extractRegion({ ...mark, box: [left, nearest.y - nearest.h, right, top],
    ys: [], roles: mark.roles.map(() => role.skip) }, items);
  const headings = parsed.cells[0];
  return parsed.issue !== 'crossing' && parsed.cells.length === 1 && headings.every(text => /^\p{L}/u.test(text))
    ? headings : [];
}

// Only choose a field when the reader explicitly identifies its source column.
function renderManualFields(mark, parsed, location) {
  const panel = element('choices');
  panel.hidden = false;
  const headings = manualColumnHeadings(mark);
  const fields = [role.name, role.result, role.unit, role.reference];
  const picks = [];
  const actions = element('review-actions');
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'primary';
  apply.textContent = t('confirmFields');
  function validate() {
    const chosen = picks.map(select => select.value).filter(value => value && value !== 'skip');
    const unresolved = chosen.length < mark.roles.length && picks.some(select => !select.value);
    apply.disabled = !picks[0].value || !picks[1].value || unresolved || new Set(chosen).size !== chosen.length;
    for (const select of picks) {
      for (const option of select.options) {
        option.disabled = Boolean(option.value && chosen.includes(option.value) && option.value !== select.value);
      }
    }
  }
  for (const field of fields) {
    const label = document.createElement('label');
    label.append(t(roleNames[field]), ' ');
    const select = document.createElement('select');
    const required = field === role.name || field === role.result;
    select.add(new Option(t('chooseColumn'), ''));
    if (!required) select.add(new Option(t('noSeparateColumn'), 'skip'));
    for (let i = 0; i < mark.roles.length; i++) {
      const sample = parsed.cells.find(row => row[i])?.[i];
      const number = t('columnNumber', { number: i + 1 });
      select.add(new Option([number, headings[i], sample].filter(Boolean).join(' · '), i));
    }
    const existing = mark.roles.indexOf(field);
    if (existing >= 0) select.value = String(existing);
    select.onchange = validate;
    picks.push(select);
    label.append(select);
    panel.append(label);
  }
  validate();
  apply.onclick = () => {
    remember([mark.page]);
    mark.roles = mark.roles.map(() => role.skip);
    picks.forEach((select, i) => {
      if (select.value !== '' && select.value !== 'skip') mark.roles[Number(select.value)] = fields[i];
    });
    render();
    focusAt(element('review-title'));
  };
  actions.append(apply);
  reviewButton(actions, t('editMarkup'), async () => {
    if (!await goToFragment(mark.page, mark)) return;
    setPane('original');
    element('editor').open = true;
    focusAt(element('map').querySelector('select'));
  });
  return { title: 'identifyFields', help: 'identifyFieldsHelp', location };
}

function renderRegionReview({ mark, parsed }, location) {
  if (parsed.issue === 'scanMissing') {
    reviewButton(element('review-actions'), t('viewDraft'), () => focusAt(element('draft-panel')), true);
    return { title: 'scanMissing', help: 'scanMissingHelp', location };
  }
  if (parsed.issue === 'assignRequired' && mark.manual && mark.roles.length > 1
      && mark.roles.every(value => value < role.absolute)) {
    return renderManualFields(mark, parsed, location);
  }
  if (parsed.issue === 'assignRequired' && mark.choices?.length && !mark.roles.includes(role.result)) {
    return renderColumnChoices(mark, parsed, location);
  }
  const problem = parsed.issue === 'assignRequired' ? columnProblem(mark) : parsed.issue;
  const tool = {
    crossing: 'columns', splitColumns: 'columns', missingRows: 'rows',
    noText: 'remove', cardTitleMissing: 'remove',
  }[problem] ?? 'mapping';
  const action = { columns: 'editDividers', rows: 'editRows', remove: 'inspectRegion', mapping: 'editFields' }[tool];
  reviewButton(element('review-actions'), t(action), async () => {
    if (!await goToFragment(mark.page, mark)) return;
    setPane('original');
    element('editor').open = true;
    if (tool === 'columns' || tool === 'rows') {
      setMode(tool);
      element(tool).focus({ preventScroll: true });
      showFragment(parsed.issueBox);
    } else {
      focusAt(tool === 'remove' ? element('remove') : element('map').querySelector('select'));
    }
  }, true);
  const help = problem === 'missingRows' && mark.ys.length ? 'joinLineHelp'
    : { crossing: 'moveLineHelp', cardTitleMissing: 'skipCardHelp' }[problem];
  return { title: problem, help, location, values: { count: parsed.missing } };
}

function startMarking() {
  setPane('original');
  element('editor').open = true;
  setMode('area');
  focusAt(element('area'));
}

function addPageAction(scanned) {
  const openFile = () => element('file').click();
  if (!scanned || !host) reviewButton(element('review-actions'), t(scanned ? 'openTextPdf' : 'markTable'), scanned ? openFile : startMarking, true);
}

function renderPageReview(page) {
  const data = source.data.get(page);
  const scanned = data?.items.length === 0;
  const hasTable = marks.some(mark => mark.page === page);
  const reviewScan = data?.ocr && hasTable;
  const actions = element('review-actions');
  const finishPage = () => {
    remember([]);
    source.checkedPages.add(page);
    render();
    element('review-title').focus({ preventScroll: true });
  };
  if (!data) {
    addPageAction(true);
    reviewButton(actions, t('skipPage'), finishPage);
    return { title: 'unreadablePage', help: 'skipPageHelp', location: t('pageNumber', { number: page }) };
  }
  if (pageNumber !== page || openingPage !== page) {
    reviewButton(actions, t('showPage'), async () => {
      if (await goToFragment(page)) focusAt(element('review-title'));
    }, true);
  } else {
    if (reviewScan) {
      reviewButton(actions, t('viewDraft'), () => focusAt(element('draft-panel')), true);
      reviewButton(actions, t('scanChecked'), finishPage);
    } else {
      addPageAction(scanned);
      reviewButton(actions, t(scanned ? 'skipPage' : 'pageChecked'), finishPage);
    }
  }
  return { title: reviewScan ? 'reviewScanTitle' : scanned ? 'scanTitle' : hasTable ? 'checkPage' : 'noTable',
    help: reviewScan ? 'reviewScanHelp' : scanned && host ? 'scanUnavailable' : scanned ? 'scanHelp' : hasTable ? 'checkPageHelp' : 'drawTableHelp',
    location: t('pageNumber', { number: page }) };
}

function renderReview(groups) {
  element('choices').replaceChildren();
  element('choices').hidden = true;
  element('review-actions').replaceChildren();
  const problems = groups.filter(group => group.parsed.issue);
  const next = problems.find(group => group.mark.id === activeId) ?? problems[0];
  const pendingPages = pendingReviewPages(source, marks);
  const pendingPage = pendingPages.includes(pageNumber) ? pageNumber : pendingPages[0];
  const pending = Boolean(next || pendingPage);
  element('back-review').hidden = !pending;
  element('review').classList.toggle('pending', pending);
  let message;
  if (next) {
    const page = next.mark.page;
    const area = groups.filter(group => group.mark.page === page).indexOf(next) + 1;
    message = renderRegionReview(next, t('draftSource', { page, area }));
  } else if (pendingPage) {
    message = renderPageReview(pendingPage);
  } else if (groups.length) {
    message = { title: 'reviewReady', help: source.scans.size ? 'scanDraftCheck' : 'draftCheck' };
    reviewButton(element('review-actions'), t('viewDraft'), () => focusAt(element('draft-panel')), true);
  } else if (source.chartPages.length === source.pdf.numPages) {
    message = { title: 'onlyCharts' };
  } else {
    message = { title: 'emptyDraftTitle' };
    addPageAction(!view.items.length);
  }
  const coverage = element('review-progress');
  if (pending) {
    coverage.textContent = t('reviewRemaining', {
      count: element('count').textContent,
      pages: new Set([...problems.map(group => group.mark.page), ...pendingPages]).size,
    });
  } else {
    const excluded = [...source.checkedPages].filter(page => !marks.some(mark => mark.page === page));
    coverage.textContent = excluded.length ? t('reviewExcluded', { pages: excluded.join(', ') }) : '';
  }
  element('review-location').textContent = message.location ?? '';
  element('review-title').textContent = t(message.title, message.values);
  element('review-help').textContent = message.help ? t(message.help) : '';
}

function renderDraft(groups) {
  const query = resultFilter.trim().toLocaleLowerCase().replaceAll('ё', 'е');
  let count = 0;
  let visible = 0;
  let lastPage;
  const table = element('draft');
  table.replaceChildren();
  for (const { mark, parsed } of groups) {
    if (!parsed.draft.length || parsed.issue === 'crossing') continue;
    for (const [index, values] of parsed.draft.entries()) {
      count++;
      if (query && !values[0].toLocaleLowerCase().replaceAll('ё', 'е').includes(query)) continue;
      visible++;
      if (lastPage !== mark.page) {
        const heading = document.createElement('th');
        heading.colSpan = 4;
        heading.textContent = t('pageNumber', { number: mark.page });
        table.insertRow().append(heading);
        lastPage = mark.page;
      }
      const row = table.insertRow();
      row.insertCell().textContent = values[0];
      const link = document.createElement('button');
      link.className = 'source-result';
      link.textContent = values[1] || t('scanEmptyValue');
      link.title = t('showSource');
      const key = mark.id + '-' + index;
      const caption = [values[0], [values[1], values[2]].filter(Boolean).join(' '), t('pageNumber', { number: mark.page })].join(' · ');
      link.dataset.source = key;
      link.setAttribute('aria-label', t('showSource') + ' · ' + caption);
      row.classList.toggle('selected-row', sourceOrigin?.key === key);
      link.onclick = async () => {
        if (await goToFragment(mark.page, mark)) showFragment(parsed.locations[index], {
          kind: 'result', key, caption, values, page: mark.page, correction: parsed.correctionKeys?.[index], boxes: parsed.fieldLocations?.[index],
        });
      };
      row.insertCell().append(link);
      if (parsed.correctionKeys?.[index] && parsed.uncertain[index] && !source.corrections.has(parsed.correctionKeys[index])) {
        const flag = document.createElement('small');
        flag.className = 'ocr-uncertain';
        flag.textContent = t('scanUncertain');
        link.after(flag);
      }
      row.insertCell().textContent = values[2] || '—';
      row.insertCell().textContent = values[3] || '—';
    }
  }
  element('count').textContent = t('draftCount', { count });
  element('draft-table').hidden = !visible;
  element('filter').hidden = count < 10 && !resultFilter;
  element('filter-status').textContent = query ? t(visible ? 'searchCount' : 'searchEmpty', { visible, count }) : '';
  element('draft-panel').hidden = !count;
  element('awaiting-rows').hidden = Boolean(count) || source.chartPages.length === source.pdf.numPages;
  readyToSave = canFinish(groups, pendingReviewPages(source, marks));
  element('templates').hidden = !readyToSave && !element('saved').length;
  element('save').disabled = applying || !readyToSave;
  element('export-draft').disabled = applying || !readyToSave;
}

function currentGroups() {
  return sortRegions(marks).map(mark => {
    const data = source.data.get(mark.page);
    const parsed = extractRegion(mark, data.items, data.ocr ? data : null);
    if (data.ocr) {
      parsed.correctionKeys = parsed.draft.map((row, i) => JSON.stringify([mark.page, parsed.locations[i], row]));
      parsed.draft = parsed.draft.map((row, i) => source.corrections.get(parsed.correctionKeys[i]) ?? row);
      if (!parsed.issue && parsed.gaps.some((gap, i) => gap && (!parsed.draft[i][0] || !parsed.draft[i][1]))) parsed.issue = 'scanMissing';
    }
    return { mark, parsed };
  });
}

function render() {
  const mark = activeMark();
  draw();
  setMode(mode);
  element('columns').disabled = !mark;
  element('rows').disabled = !mark;
  element('undo').disabled = !history.length;
  const groups = currentGroups();
  renderMapping(mark, groups.find(group => group.mark === mark)?.parsed);
  renderDraft(groups);
  renderReview(groups);
  renderSourceTrail();
  element('document-name').textContent = source.fileName ?? t('demoName');
  element('document-pages').textContent = t('documentPages', { count: source.pdf.numPages });
  saveCheckpoint();
}

function selectMark(id) {
  sourceOrigin = undefined;
  highlighted = undefined;
  activeId = id;
  setMode(id === undefined ? 'area' : 'columns');
}

function point(event) {
  const bounds = overlay.getBoundingClientRect();
  const x = (event.clientX - bounds.left) * view.w / bounds.width;
  const y = (event.clientY - bounds.top) * view.h / bounds.height;
  return [Math.max(0, Math.min(view.w, x)), Math.max(0, Math.min(view.h, y - x * (view.slope || 0)))];
}

function boxBetween([x, y], [otherX, otherY]) {
  return [Math.min(x, otherX), Math.min(y, otherY), Math.max(x, otherX), Math.max(y, otherY)];
}

function dividerAt(dividers, position, axis) {
  const bounds = overlay.getBoundingClientRect();
  const pdfUnitsPerPixel = axis === 0 ? view.w / bounds.width : view.h / bounds.height;
  return dividers.findIndex(divider => Math.abs(divider - position) < 5 * pdfUnitsPerPixel);
}

// A manually selected block may have unknown headers. Suggest only the geometry
// of gutters shared by every row. Meanings, including current vs previous, stay unset.
function manualDividers(box, items) {
  const inside = items.filter(item => containsPoint(box, item.x + item.w / 2, item.y))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const item of inside) {
    const last = rows.at(-1);
    if (!last || item.y - last[0].y > Math.max(2, item.h * 0.32)) rows.push([]);
    rows.at(-1).push(item);
  }
  if (rows.length < 2) return [];
  let bands;
  let gap = 0;
  for (const row of rows) {
    const cells = [];
    for (const item of row.sort((a, b) => a.x - b.x)) {
      gap = Math.max(gap, item.h);
      const last = cells.at(-1);
      if (last && item.x - last.right < Math.max(8, item.h * 1.3)) {
        last.right = Math.max(last.right, item.x + item.w);
      } else {
        cells.push({ left: item.x, right: item.x + item.w });
      }
    }
    if (!bands) bands = cells;
    if (cells.length < 2 || cells.length !== bands.length) return [];
    for (const [i, cell] of cells.entries()) {
      bands[i].left = Math.min(bands[i].left, cell.left);
      bands[i].right = Math.max(bands[i].right, cell.right);
    }
  }
  const dividers = [];
  for (let i = 1; i < bands.length; i++) {
    if (bands[i].left - bands[i - 1].right < Math.max(8, gap)) return [];
    dividers.push((bands[i].left + bands[i - 1].right) / 2);
  }
  return dividers;
}

function addMark(box) {
  const [left, top, right, bottom] = box;
  if (right - left < 12 || bottom - top < 6) {
    draw();
    return;
  }
  if (pageMarks().some(mark => overlaps(box, mark.box))) {
    status('page-status', 'overlap');
    draw();
    return;
  }
  status('page-status', null);
  remember();
  const xs = manualDividers(box, view.items);
  const mark = { id: ++nextId, page: pageNumber, box, xs, ys: [], roles: Array(xs.length + 1).fill(role.skip), manual: true };
  marks.push(mark);
  selectMark(mark.id);
  render();
  if (xs.length) focusAt(element('review-title'));
}

function updateDivider(action, position) {
  const { mark, dividers, axis, index, start } = action;
  if (index >= 0 && Math.abs(position - start[axis]) < 1) return;
  const min = index > 0 ? dividers[index - 1] : mark.box[axis];
  const max = index >= 0 && index < dividers.length - 1 ? dividers[index + 1] : mark.box[axis + 2];
  if (position <= min + 1 || position >= max - 1) return;
  remember();
  if (index >= 0) {
    dividers[index] = position;
  } else {
    dividers.push(position);
    dividers.sort((a, b) => a - b);
    if (axis === 0) {
      mark.roles.splice(dividers.indexOf(position), 1, role.skip, role.skip);
      delete mark.choices;
      delete mark.signature;
      delete mark.labels;
    }
  }
  render();
}

overlay.onpointerdown = event => {
  if (!element('editor').open || !view || event.button !== 0 || drag || element('work').hasAttribute('aria-busy')) return;
  const start = point(event);
  if (mode === 'area') {
    drag = { start, pointer: event.pointerId };
  } else {
    const mark = activeMark();
    if (!mark || !containsPoint(mark.box, ...start)) return;
    const axis = mode === 'columns' ? 0 : 1;
    const dividers = axis === 0 ? mark.xs : mark.ys;
    drag = { start, pointer: event.pointerId, mark, axis, dividers, index: dividerAt(dividers, start[axis], axis) };
  }
  overlay.setPointerCapture(event.pointerId);
};

overlay.onpointermove = event => {
  if (drag?.pointer === event.pointerId && !drag.mark) draw(boxBetween(drag.start, point(event)));
};

overlay.onpointerup = event => {
  if (drag?.pointer !== event.pointerId) return;
  const action = drag;
  drag = undefined;
  const end = point(event);
  if (action.mark) updateDivider(action, end[action.axis]);
  else addMark(boxBetween(action.start, end));
};

overlay.onpointercancel = event => {
  if (drag?.pointer !== event.pointerId) return;
  drag = undefined;
  draw();
};

overlay.ondblclick = event => {
  if (!element('editor').open || !view || element('work').hasAttribute('aria-busy')) return;
  const mark = activeMark();
  const position = point(event);
  if (!mark || mode === 'area' || !containsPoint(mark.box, ...position)) return;
  const axis = mode === 'columns' ? 0 : 1;
  const dividers = axis === 0 ? mark.xs : mark.ys;
  const index = dividerAt(dividers, position[axis], axis);
  if (index < 0) return;
  remember();
  dividers.splice(index, 1);
  if (axis === 1 && dividers.length === 0) mark.singleRow = true;
  if (axis === 0) {
    mark.roles.splice(index, 2, role.skip);
    delete mark.choices;
    delete mark.signature;
    delete mark.labels;
  }
  render();
};

async function pageTextItems(page) {
  // Older WKWebView supports stream readers but not the async iteration used by PDF.js.
  if (page.isPureXfa || typeof ReadableStream.prototype[Symbol.asyncIterator] === 'function') {
    return (await page.getTextContent()).items;
  }
  const reader = page.streamTextContent().getReader();
  const items = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return items;
      items.push(...value.items);
    }
  } finally {
    reader.releaseLock();
  }
}

function pageData(state, number) {
  if (!state.pending.has(number)) {
    const pending = state.pdf.getPage(number).then(async page => {
      const viewport = page.getViewport({ scale: 1 });
      const items = await pageTextItems(page);
      const data = {
        page, w: viewport.width, h: viewport.height,
        items: items.filter(item => item.str?.trim()).map(item => {
          const [x, baseline] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
          return { x, y: baseline - item.height * 0.35, h: item.height, w: item.width, text: item.str.trim() };
        }),
      };
      state.data.set(number, data);
      return data;
    });
    state.pending.set(number, pending);
    pending.catch(() => state.pending.delete(number));
  }
  return state.pending.get(number);
}

function scanItems(lines, scale) {
  const slopes = lines.flatMap(({ baseline: b }) => b && b.x1 - b.x0 > 25 * scale
    ? [(b.y1 - b.y0) / (b.x1 - b.x0)] : []).sort((a, b) => a - b);
  const slope = slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0;
  const skew = Math.abs(slope) < 0.18 ? slope : 0;
  const items = lines.flatMap(({ words }) => {
    const row = words.map(({ text, confidence, box }) => {
      const [left, top, right, bottom] = box.map(value => value / scale);
      const h = bottom - top;
      return { x: left, y: bottom - h * 0.35 - skew * (left + right) / 2,
        w: right - left, h, text, confidence, sourceBox: [left, top, right, bottom] };
    });
    // Isolated signs have short glyphs and do not share the text baseline.
    for (const [i, word] of row.entries()) {
      if (/^[-–—<>≤≥%]$/.test(word.text)) word.y = (row[i - 1] ?? row[i + 1] ?? word).y;
    }
    return row;
  });
  return { items, slope: skew };
}

async function recognizePage(data, cached) {
  if (cached) return cached;
  const scale = Math.min(3, Math.sqrt(11_000_000 / (data.w * data.h)));
  const viewport = data.page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    await data.page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!image) throw new Error('Empty image');
    const { lines } = await host.recognize(image);
    return scanItems(lines, scale);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function showPage(number, selectedId) {
  const state = source;
  const request = ++pageRequest;
  openingPage = number;
  drag = undefined;
  element('work').setAttribute('aria-busy', 'true');
  try {
    const data = await pageData(state, number);
    if (state !== source || request !== pageRequest) return;
    const viewport = data.page.getViewport({ scale: 1.6 });
    const canvas = document.createElement('canvas');
    canvas.id = 'paper';
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await data.page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    if (state !== source || request !== pageRequest) return;
    view = data;
    pageNumber = number;
    element('paper').replaceWith(canvas);
    overlay.setAttribute('viewBox', '0 0 ' + data.w + ' ' + data.h);
    overlay.setAttribute('preserveAspectRatio', 'none');
    element('pages').value = number;
    selectMark(selectedId ?? pageMarks()[0]?.id);
    status('notice', null);
    status('page-status', data.items.length ? null : 'noTextLayer');
    render();
    element('welcome').hidden = true;
    element('work').hidden = false;
  } catch (error) {
    if (state === source && request === pageRequest) {
      element('pages').value = pageNumber;
      status('notice', 'pageError', { message: error.message });
    }
  } finally {
    if (state === source && request === pageRequest) element('work').removeAttribute('aria-busy');
  }
}

async function openPdf(readBytes, fileName) {
  const request = ++documentRequest;
  const previous = loadingTask;
  loadingTask = undefined;
  source = undefined;
  view = undefined;
  marks = [];
  activeId = undefined;
  history = [];
  applying = false;
  readyToSave = false;
  element('work').hidden = true;
  element('editor').open = false;
  element('templates').open = false;
  element('welcome').hidden = !!host;
  sourceOrigin = undefined;
  resultFilter = '';
  changeZoom(100);
  element('filter').value = '';
  setPane('draft');
  status('notice', 'opening');
  status('export-status', null);
  status('template-status', null);
  status('page-status', null);
  refreshTemplates();
  try {
    await previous?.destroy();
    const data = await readBytes();
    if (request !== documentRequest) return;
    const digest = await sha256(data);
    if (request !== documentRequest) return;
    loadingTask = pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: true });
    const pdf = await loadingTask.promise;
    if (request !== documentRequest) return;
    const state = { pdf, fileName, pending: new Map(), data: new Map(), checkedPages: new Set(),
      scans: new Map(), corrections: new Map(), digest };
    const saved = host && await host.restore().catch(() => { status('checkpoint-status', 'checkpointFailed'); });
    if (request !== documentRequest) return;
    const checkpoint = saved?.version === 1 && saved.digest === digest ? saved : undefined;
    const cachedScans = new Map(checkpoint?.scans ?? []);
    state.corrections = new Map(checkpoint?.corrections ?? []);
    source = state;
    status('notice', 'detecting');
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      if (request !== documentRequest) return;
      try {
        const data = await pageData(state, number);
        if (host && !data.items.length) {
          status('notice', 'recognizingPage', { number, total: pdf.numPages });
          try {
            const scan = await recognizePage(data, cachedScans.get(number));
            if (scan.items.length) {
              state.scans.set(number, scan);
              Object.assign(data, scan, { ocr: true });
            }
          } catch {
            // The original stays available even if local recognition fails.
          }
        }
        pages.push(data);
      } catch {
        // Other readable pages can still contribute rows to the draft.
        pages.push({ w: 0, h: 0, items: [] });
      }
    }
    if (request !== documentRequest) return;
    state.auto = detectTables(pages);
    state.chartPages = await findChartPages(pages, state.auto, pdfjs);
    if (request !== documentRequest) return;
    state.auto.review = [...new Set([...state.auto.review, ...state.scans.keys()])]
      .filter(number => !state.chartPages.includes(number));
    const signatures = new Set(state.auto.marks.map(mark => mark.signature));
    state.keys = new Map(await Promise.all(Array.from(signatures, async signature =>
      [signature, await sha256(new TextEncoder().encode(signature))])));
    if (request !== documentRequest) return;
    marks = structuredClone(state.auto.marks).map(mark => ({ ...mark, id: ++nextId }));
    element('pages').replaceChildren(...Array.from({ length: pdf.numPages }, (_, index) => new Option(index + 1, index + 1)));
    const firstReadable = pages.findIndex(page => page.w > 0);
    if (checkpoint && Array.isArray(checkpoint.marks) && checkpoint.marks.every(mark => isRegion(mark) && state.data.has(mark.page))
        && Array.isArray(checkpoint.checkedPages)) {
      marks = checkpoint.marks;
      nextId = marks.reduce((max, mark) => Math.max(max, mark.id), nextId);
      state.checkedPages = new Set(checkpoint.checkedPages);
      element('report-date').value = checkpoint.date;
      element('report-lab').value = checkpoint.lab;
    }
    const resumePage = checkpoint?.digest === digest && state.data.has(checkpoint.page) ? checkpoint.page : Math.max(1, firstReadable + 1);
    await showPage(resumePage, checkpoint?.activeId);
    if (source === state && element('draft-panel').hidden) setPane('original');
  } catch (error) {
    if (request === documentRequest) status('notice', 'openError', { message: error.message });
  }
}

function saveTemplate() {
  if (!readyToSave || applying) return;
  const name = element('name').value.trim();
  if (!name) {
    status('template-status', 'enterTemplateName');
    element('name').focus();
    return;
  }
  if ([...savedTemplates, ...legacyTemplates].some(template => template.name === name)) {
    status('template-status', 'duplicateTemplate');
    return;
  }

  const pages = new Map();
  for (const { page, box, xs, ys, roles, singleRow, signature, labels, choices, datedChoice } of sortRegions(marks)) {
    if (!pages.has(page)) {
      const { w, h } = source.data.get(page);
      pages.set(page, { number: page, w, h, regions: [] });
    }
    const region = structuredClone({ box, xs, ys, roles });
    if (singleRow) region.singleRow = true;
    if (!(choices?.length > 1 && !datedChoice) && labels?.every(Boolean)
        && new Set(labels.map(label => label.toLowerCase())).size === labels.length) {
      region.headerKey = source.keys.get(signature);
    }
    pages.get(page).regions.push(region);
  }
  savedTemplates.push({ name, choiceVersion: 1, digest: source.digest, pageCount: source.pdf.numPages, pages: Array.from(pages.values()) });
  try {
    localStorage.setItem(templateKey, JSON.stringify(savedTemplates));
    status('template-status', 'templateSaved');
  } catch {
    status('template-status', 'templateTemporary');
  }
  refreshTemplates();
  element('saved').value = 'new:' + (savedTemplates.length - 1);
}

async function applyTemplate() {
  if (!source || applying || !element('saved').value) return;
  const [kind, index] = element('saved').value.split(':');
  const legacy = kind === 'old';
  const template = (legacy ? legacyTemplates : savedTemplates)[index];
  if (!template) return;
  const state = source;
  const version = editVersion;
  const selectedPage = pageNumber;
  const sameFile = template.digest === state.digest;
  const fresh = state.auto.marks.filter(mark => !legacy || mark.page === pageNumber);
  if (!legacy && !fresh.length && template.pageCount !== state.pdf.numPages) {
    status('template-status', 'templatePageCount');
    return;
  }

  applying = true;
  refreshTemplates();
  status('template-status', 'templateApplying');
  try {
    const plan = legacy
      ? [{ number: pageNumber, w: template.w, h: template.h, regions: [template.layout] }]
      : template.pages.filter(page => page.number <= state.pdf.numPages);
    const pages = await Promise.all(plan.map(async page => ({ page, data: await pageData(state, page.number) })));
    if (source !== state) return;
    if (editVersion !== version) {
      status('template-status', 'templateChanged');
      return;
    }
    const rebuild = !sameFile && fresh.length > 0;
    const geometricPages = rebuild
      ? pages.filter(({ page }) => !fresh.some(mark => mark.page === page.number))
      : pages;
    const mismatch = geometricPages.find(({ page, data }) => !data.items.length || !fitsPage(page, data));
    if (mismatch) {
      status('template-status', 'templatePageMismatch', { number: mismatch.page.number });
      return;
    }
    const projected = geometricPages.flatMap(({ page, data }) => page.regions.map(region => {
      const geometry = scaleRegion(region, page, data);
      const match = sameFile && fresh.find(mark => mark.page === page.number
        && mark.box.every((v, i) => v === geometry.box[i]));
      const sameColumns = match && match.xs.length === geometry.xs.length && match.xs.every((v, i) => v === geometry.xs[i]);
      const metadata = sameColumns ? match : match?.cardTitleBox !== undefined ? { cardTitleBox: match.cardTitleBox } : {};
      // Earlier builds could apply one ambiguous choice to unrelated tables in
      // the same PDF. Keep geometry, but ask again for affected measurements.
      if (sameFile && template.choiceVersion !== 1 && fresh.some(mark => mark.page === page.number
          && mark.choices?.length > 1 && !mark.roles.includes(role.result) && overlaps(geometry.box, mark.box))) {
        geometry.roles = geometry.roles.map(value => value === role.result ? role.skip : value);
      }
      return { ...metadata, ...geometry, page: page.number };
    }));
    // A coordinate-only template from another document cannot establish which
    // column is current, or where the table ends. Require explicit review.
    if (!sameFile) {
      for (const region of projected) region.roles = region.roles.map(value => [role.result, role.absolute, role.percent].includes(value) ? role.skip : value);
    }
    const staged = [...projected];
    if (rebuild) {
      const bindings = plan.flatMap(page => page.regions).filter(region => region.headerKey);
      for (const mark of structuredClone(fresh)) {
        const reusable = mark.choices?.length <= 1 || (mark.datedChoice && template.choiceVersion === 1);
        const matching = reusable ? bindings.filter(region => region.headerKey === state.keys.get(mark.signature)) : [];
        // A saved exception is reusable only for the same ordered headings and a
        // consistent mapping across all blocks. A reordered header gets fresh roles.
        const first = matching[0]?.roles;
        if (first?.length === mark.roles.length && matching.every(region =>
          region.roles.every((value, i) => value === first[i]))) mark.roles = [...first];
        staged.push(mark);
      }
    }
    if (legacy && !rebuild && marks.some(mark => mark.page === staged[0].page && overlaps(mark.box, staged[0].box))) {
      status('template-status', 'overlap');
      return;
    }

    remember(legacy ? [selectedPage] : [...marks, ...staged].map(mark => mark.page));
    const added = staged.map(region => ({ ...region, id: ++nextId }));
    if (legacy) {
      const kept = rebuild ? marks.filter(mark => mark.page !== selectedPage) : marks;
      marks = [...kept, ...added];
    } else {
      marks = added;
    }
    const selected = added.find(mark => mark.page === pageNumber) ?? added[0];
    if (selected.page !== pageNumber || openingPage !== pageNumber) {
      await showPage(selected.page, selected.id);
    } else {
      selectMark(selected.id);
      render();
    }
    if (source === state) {
      const message = sameFile ? 'templateApplied' : projected.length ? 'geometryReview' : 'freshTemplate';
      status('template-status', message);
    }
  } catch (error) {
    if (source === state) status('template-status', 'templateError', { message: error.message });
  } finally {
    if (source === state) {
      applying = false;
      refreshTemplates();
    }
  }
}

for (const key of Object.keys(modeHints)) {
  element(key).onclick = () => {
    status('page-status', null);
    setMode(key);
  };
}
element('undo').onclick = () => {
  const snapshot = history.pop();
  if (!snapshot) return;
  editVersion++;
  marks = snapshot.marks;
  source.checkedPages = snapshot.checkedPages;
  source.corrections = snapshot.corrections;
  status('export-status', null);
  status('template-status', null);
  if (snapshot.page !== pageNumber || openingPage !== pageNumber) {
    void showPage(snapshot.page, snapshot.activeId);
  } else {
    selectMark(snapshot.activeId);
    render();
  }
};
element('regions').onchange = event => {
  selectMark(Number(event.target.value));
  render();
};
element('remove').onclick = () => {
  const mark = activeMark();
  if (!mark) return;
  remember();
  marks = marks.filter(area => area.id !== mark.id);
  selectMark(pageMarks()[0]?.id);
  render();
};
element('language').onchange = ({ target }) => {
  locale = target.value;
  localize();
};
element('pages').onchange = ({ target }) => void showPage(Number(target.value));
function openLocalFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    status('notice', 'needPdf');
    return;
  }
  void openPdf(async () => new Uint8Array(await file.arrayBuffer()), file.name);
}

element('open-file').onclick = element('replace-file').onclick = () => element('file').click();
element('file').onchange = ({ target }) => {
  const file = target.files[0];
  target.value = '';
  openLocalFile(file);
};
const dropzone = element('dropzone');
dropzone.ondragover = event => {
  event.preventDefault();
  dropzone.classList.add('dragging');
};
dropzone.ondragleave = event => {
  if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove('dragging');
};
dropzone.ondrop = event => {
  event.preventDefault();
  dropzone.classList.remove('dragging');
  openLocalFile(event.dataTransfer.files[0]);
};
function changeZoom(percent) {
  const scroller = element('original').querySelector('.sheet-scroll');
  const ratio = percent / zoomPercent;
  const x = (scroller.scrollLeft + scroller.clientWidth / 2) * ratio - scroller.clientWidth / 2;
  const y = (scroller.scrollTop + scroller.clientHeight / 2) * ratio - scroller.clientHeight / 2;
  zoomPercent = percent;
  scroller.style.setProperty('--sheet-width', percent + '%');
  element('zoom-value').textContent = percent + '%';
  element('zoom-out').disabled = percent <= 100;
  element('zoom-in').disabled = percent >= 250;
  scroller.scrollTo(Math.max(0, x), Math.max(0, y));
}

element('zoom-out').onclick = () => changeZoom(Math.max(100, zoomPercent - 50));
element('zoom-in').onclick = () => changeZoom(Math.min(250, zoomPercent + 50));
element('filter').oninput = ({ target }) => {
  resultFilter = target.value;
  renderDraft(currentGroups());
};
element('ocr-correction').onsubmit = event => {
  event.preventDefault();
  const origin = sourceOrigin;
  if (!origin?.correction) return;
  const values = [...event.currentTarget.querySelectorAll('input')].map(input => input.value.trim());
  if (!values[0] || !values[1]) return;
  remember([origin.page]);
  source.corrections.set(origin.correction, values);
  render();
  focusAt(element('draft').querySelector('[data-source="' + origin.key + '"]') ?? element('draft-panel'));
};
element('source-back').onclick = returnFromSource;
element('nav-original').onclick = () => setPane('original');
element('nav-draft').onclick = () => setPane('draft');
element('demo').onclick = () => void openPdf(() => decode(assets.demo));
element('back-review').onclick = () => focusAt(element('review-title'));
element('export-draft').onclick = async () => {
  if (!source || applying || !readyToSave) return;
  const draft = createReviewedDraft(source, currentGroups());
  if (!draft) return;
  if (host) {
    const input = element('report-date');
    const date = collectionDate(input.value, locale);
    if (!date) {
      input.setAttribute('aria-invalid', 'true');
      status('date-error', input.value.trim() ? 'dateInvalid' : 'dateMissing');
      input.focus();
      return;
    }
    draft.doc_date = date;
    draft.lab_name = element('report-lab').value.trim() || null;
    element('work').inert = true;
    status('export-status', 'savingReport');
    try {
      await host.save(draft);
    } catch (error) {
      status('export-status', 'saveFailed', { message: error.message });
    } finally {
      element('work').inert = false;
    }
    return;
  }
  downloadReviewedDraft(draft);
  status('export-status', 'exportStarted', { count: draft.observations.length });
};
element('save').onclick = saveTemplate;
element('apply').onclick = applyTemplate;

if (host) {
  element('welcome').hidden = true;
  element('replace-file').hidden = true;
  document.querySelector('.masthead').hidden = true;
  element('report-details').hidden = false;
  element('export-draft').dataset.text = 'saveReport';
  const date = element('report-date');
  date.oninput = () => {
    date.removeAttribute('aria-invalid');
    status('date-error', null);
    saveCheckpoint();
  };
  element('date-today').onclick = () => {
    const now = new Date();
    const parts = [now.getDate(), now.getMonth() + 1, now.getFullYear()].map(n => String(n).padStart(2, '0'));
    date.value = locale === 'ru' ? parts.join('.') : parts.reverse().join('-');
    date.dispatchEvent(new Event('input'));
  };
  element('report-lab').oninput = saveCheckpoint;
  element('report-details').onsubmit = event => { event.preventDefault(); element('export-draft').click(); };
}
status('notice', null);
localize();
if (host) openLocalFile(host.file);
