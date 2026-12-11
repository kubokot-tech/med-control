"""Regression for a user choice shared across visually identical, differently dated columns."""
import base64
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright


def fixtures():
    code = """
import { makeFixture } from './test/fixture.mjs';
const cases = [{datedHeaders: 'above'}, {datedHeaders: 'below', swapped: true}, {ambiguous: true}];
const results = [];
for (const options of cases) {
  const { bytes, expected } = await makeFixture(options);
  results.push([bytes.toString('base64'), expected]);
}
console.log(JSON.stringify(results));
"""
    result = subprocess.check_output(['node', '--input-type=module', '-e', code])
    return [(base64.b64decode(content), expected) for content, expected in json.loads(result)]


def draft(page):
    return page.locator('#draft tr').evaluate_all(
        'rows => rows.filter(row => row.cells.length === 4).map(row => '
        'Array.from(row.cells, cell => cell.textContent))')


def upload(page, content):
    page.locator('#file').set_input_files({'name': 'synthetic.pdf', 'mimeType': 'application/pdf', 'buffer': content})
    page.locator('#work').wait_for()


def open_templates(page):
    details = page.locator('#templates')
    if details.get_attribute('open') is None:
        details.locator('summary').click()


def run():
    above, below, undated = fixtures()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('HITL_CHROME_PATH'))
        page = browser.new_page(offline=True)
        page.goto(Path('dist/MedControl-HITL.html').resolve().as_uri())
        upload(page, above[0])
        latest = page.locator('#choices button').filter(has_text='09.12.2026')
        latest.click()
        assert draft(page) == above[1][:20]
        assert page.locator('#save').is_disabled()
        latest.click()
        assert draft(page) == above[1]
        open_templates(page)
        page.locator('#name').fill('Dated synthetic')
        page.locator('#save').click()

        # Same dates, placed below the labels, on the other sides of both tables.
        upload(page, below[0])
        open_templates(page)
        page.locator('#apply').click()
        page.wait_for_function("!document.getElementById('apply').disabled")
        assert draft(page) == below[1]

        # A template with no dated evidence may not map an undated Result/Result.
        upload(page, undated[0])
        open_templates(page)
        page.locator('#apply').click()
        page.wait_for_function("!document.getElementById('apply').disabled")
        assert not draft(page)
        page.locator('#choices button').nth(1).click()
        assert draft(page) == undated[1][:7]
        assert page.locator('#save').is_disabled()

        # Simulate the saved choice from an earlier build on the exact same PDF.
        page.evaluate("""() => {
          const key = 'mc-manual-layout-2', old = JSON.parse(localStorage.getItem(key));
          delete old[0].choiceVersion;
          for (const sheet of old[0].pages) for (const region of sheet.regions) region.roles = [1, 0, 2, 3, 4];
          localStorage.setItem(key, JSON.stringify(old));
        }""")
        page.reload()
        upload(page, above[0])
        open_templates(page)
        page.locator('#apply').click()
        page.wait_for_function("!document.getElementById('apply').disabled")
        assert not draft(page)
        assert page.locator('#choices button').filter(has_text='09.12.2026').count() == 1
        browser.close()


if __name__ == '__main__':
    run()
