"""Offline smoke test for the built, single-file HITL application."""
import base64
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright


def fixtures():
    script = """
import { makeFixture } from './test/fixture.mjs';
const cases = [{}, {extra: true}, {swapped: true}, {ambiguous: true},
  {historyHeader: true}, {historyHeader: true, swapped: true, extra: true},
  {ambiguousSecondPage: true, notesPage: true}, {chartPage: 'plots'}];
const result = [];
for (const options of cases) {
  const { bytes, expected } = await makeFixture(options);
  result.push([bytes.toString('base64'), expected]);
}
console.log(JSON.stringify(result));
"""
    result = subprocess.check_output(['node', '--input-type=module', '-e', script])
    return [(base64.b64decode(content), expected) for content, expected in json.loads(result)]


def draft(page):
    return page.locator('#draft tr').evaluate_all("""rows => rows.filter(row => row.cells.length === 4)
      .map(row => Array.from(row.cells, cell => cell.textContent))""")


def open_details(page, element_id):
    details = page.locator('#' + element_id)
    if details.get_attribute('open') is None:
        details.locator('summary').click()


def check_filtered_export(page, expected):
    query = expected[-1][0]
    matches = [row for row in expected if query.casefold() in row[0].casefold()]
    page.locator('#filter').fill(query)
    assert 0 < len(matches) < len(expected)
    assert draft(page) == matches
    with page.expect_download() as downloaded:
        page.locator('#export-draft').click()
    payload = json.loads(Path(downloaded.value.path()).read_text())
    fields = ['test_name_raw', 'result_text', 'unit_raw', 'ref_text_raw']
    assert [[row[field] for field in fields] for row in payload['observations']] == expected
    assert payload['pages'][-1]['coverage'] == 'chart_only'
    page.locator('#filter').fill('')


def check_divider_repair(page, expected):
    open_details(page, 'editor')
    page.locator('#overlay .region-box.active').scroll_into_view_if_needed()
    # Drag the first divider into a sample test name.
    start, end = page.locator('#overlay .column-divider').first.evaluate("""line => {
      const point = x => new DOMPoint(x, line.y1.baseVal.value + 3).matrixTransform(line.getScreenCTM());
      return [point(line.x1.baseVal.value), point(46)].map(p => [p.x, p.y]);
    }""")
    page.mouse.move(*start)
    page.mouse.down()
    page.mouse.move(*end)
    page.mouse.up()
    page.get_by_role('button', name='Поправить границу колонок').click()
    assert page.locator('#overlay .result-highlight').is_visible()
    assert page.locator('#save').is_disabled()
    assert 0 < len(draft(page)) < len(expected)
    page.locator('#undo').click()
    assert draft(page) == expected
    assert page.locator('#save').is_enabled()


def run():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('HITL_CHROME_PATH'))
        page = browser.new_page(offline=True)
        page.set_default_timeout(6000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(Path('dist/MedControl-HITL.html').resolve().as_uri())
        for index, (content, expected) in enumerate(fixtures()):
            page.locator('#file').set_input_files({'name': 'sample.pdf', 'mimeType': 'application/pdf', 'buffer': content})
            page.locator('#work').wait_for()
            if index in (3, 6):
                assert page.get_by_role('heading', name='Где текущий результат?').count() == 1
                assert page.locator('#choices button').count() == 2
                assert page.locator('#draft .issue').count() == 0
                assert page.locator('#save').is_disabled()
            if index == 3:
                assert page.locator('#draft tr').count() == 0
                assert page.locator('#draft-table').is_hidden()
                assert not draft(page) and page.locator('#choices').is_visible()
                open_details(page, 'templates')
                page.locator('#apply').click()
                page.wait_for_function("!document.getElementById('apply').disabled")
                assert not draft(page)
                for _ in range(6):
                    page.locator('#choices button').nth(1).click()
            if index == 6:
                assert draft(page) == expected[:20]
                assert page.locator('#pages').input_value() == '1'
                page.get_by_role('button', name='Показать фрагмент в PDF').click()
                page.wait_for_function("document.getElementById('pages').value === '2'")
                assert page.locator('#overlay .region-box.active').count() == 1
                page.locator('#source-back').click()
                assert page.locator('#review-title').evaluate("el => el === document.activeElement")
                for _ in range(3):
                    page.locator('#choices button').nth(1).click()
                page.get_by_role('button', name='Открыть страницу').click()
                page.get_by_role('button', name='Страница проверена').click()
                assert page.locator('#pages').input_value() == '3'
            assert draft(page) == expected
            assert page.locator('#choices').is_hidden()
            assert page.locator('#editor').get_attribute('open') is None
            assert page.locator('#save').is_enabled()
            page.get_by_role('button', name='Посмотреть результаты').click()
            assert page.locator('#draft-panel').evaluate("el => el === document.activeElement")
            if index == 7:
                page.locator('#pages').select_option('3')
                page.wait_for_function("!document.getElementById('work').hasAttribute('aria-busy')")
                assert page.get_by_role('button', name='Посмотреть результаты').is_visible()
                assert page.locator('#review-location').inner_text() == ''
                assert draft(page) == expected
                check_filtered_export(page, expected)
            if index == 4:
                check_divider_repair(page, expected)
            if index == 0:
                open_details(page, 'templates')
                page.locator('#name').fill('Synthetic layout')
                page.locator('#save').click()
                assert page.locator('#saved option').count() == 1
            elif index in (1, 2):
                open_details(page, 'templates')
                page.locator('#apply').click()
                page.wait_for_function("document.getElementById('template-status').textContent.includes('заново')")
                assert draft(page) == expected
            page.locator('#draft .source-result').last.click()
            page.locator('.result-highlight').wait_for(state='attached')
            assert page.locator('#pages').input_value() == '2'
            page.locator('#source-back').click()
            assert page.locator('#draft .source-result').last.evaluate('el => el === document.activeElement')
            print(f'Case {index+1}: {len(expected)} exact rows, source cell on page 2')
        # On a narrow viewport the next decision stays above the full-height PDF.
        page.set_viewport_size({'width': 390, 'height': 844})
        content, _ = fixtures()[3]
        page.locator('#file').set_input_files({'name': 'small.pdf', 'mimeType': 'application/pdf', 'buffer': content})
        page.locator('#choices').wait_for()
        assert page.locator('#choices').bounding_box()['y'] < page.locator('#paper').bounding_box()['y']
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    run()
