"""Offline regression for outlining a table with previously unseen headings."""
import os
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright


def unknown_form():
    program = """
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const require = createRequire(pathToFileURL(resolve('../../gateway/package.json')));
const Document = require('pdfkit');
const pdf = new Document({ size: [600, 440], margin: 0 });
pdf.pipe(process.stdout);
const rows = [
  ['Assay label', 'Baseline X', 'Visit Y', 'Magnitude', 'Band'],
  ['Synthetic A', '18', '24', 'mg/L', '15 - 29'],
  ['Synthetic B', '2', '3.5', 'g/L', '2.1 - 4.5'],
  ['Synthetic C', '24', '27', 'U/L', '20 - 31'],
];
rows.forEach((row, i) => row.forEach((value, j) =>
  pdf.fontSize(10).text(value, [30,210,310,400,480][j], 80 + i * 20, {lineBreak: false})));
pdf.end();
"""
    return subprocess.check_output(['node', '--input-type=module', '-e', program])


def outline(page, top, bottom):
    overlay = page.locator('#overlay')
    overlay.scroll_into_view_if_needed()
    box = overlay.bounding_box()
    def point(x, y):
        return box['x'] + x * box['width'] / 600, box['y'] + y * box['height'] / 440
    page.mouse.move(*point(24, top))
    page.mouse.down()
    page.mouse.move(*point(570, bottom), steps=7)
    page.mouse.up()


def check(page, pdf):
    page.locator('#file').set_input_files({'name': 'synthetic.pdf', 'mimeType': 'application/pdf', 'buffer': pdf})
    page.locator('#work').wait_for()
    page.get_by_role('button', name='Выделить таблицу в PDF').click()
    outline(page, 97, 156)
    picks = page.locator('#choices select')
    assert picks.count() == 4
    assert 'Visit Y · 24' in picks.first.locator('option[value="2"]').inner_text()
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    assert picks.evaluate_all("""controls => controls.every(control => {
        const label = control.parentElement.getBoundingClientRect();
        const field = control.getBoundingClientRect();
        return field.left >= label.left - 1 && field.right <= label.right + 1;
    })""")
    assert page.locator('#overlay .column-divider').count() == 4
    assert page.locator('#save').is_disabled()
    apply = page.get_by_role('button', name='Применить к области')
    assert apply.is_disabled()
    picks.nth(0).select_option('0')
    assert apply.is_disabled()
    picks.nth(1).select_option('2')
    assert apply.is_disabled()
    assert picks.nth(2).locator('option[value="2"]').is_disabled()
    picks.nth(2).select_option('3')
    picks.nth(3).select_option('4')
    assert page.locator('#draft .source-result').count() == 0
    apply.click()
    assert page.locator('#draft .source-result').all_text_contents() == ['24', '3.5', '27']
    page.get_by_role('button', name='Страница проверена').click()
    assert page.locator('#save').is_enabled()
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    # A single row gives no evidence that the gaps are repeated. Keep manual tools and require a decision.
    page.locator('#file').set_input_files({'name': 'again.pdf', 'mimeType': 'application/pdf', 'buffer': pdf})
    page.locator('#work').wait_for()
    page.get_by_role('button', name='Выделить таблицу в PDF').click()
    outline(page, 97, 116)
    assert page.locator('#overlay .column-divider').count() == 0
    assert page.locator('#save').is_disabled()
    page.get_by_role('button', name='Поправить границу колонок').click()
    for x in (186, 280, 380, 462):
        frame = page.locator('#overlay')
        frame.scroll_into_view_if_needed()
        box = frame.bounding_box()
        page.mouse.click(box['x'] + x * box['width'] / 600, box['y'] + 107 * box['height'] / 440)
    for i, index in enumerate(('0', '2', '3', '4')):
        page.locator('#choices select').nth(i).select_option(index)
    page.get_by_role('button', name='Применить к области').click()
    assert page.locator('#draft .source-result').all_text_contents() == ['24']


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('HITL_CHROME_PATH'))
        for width in (1440, 390):
            page = browser.new_page(offline=True, viewport={'width': width, 'height': 850})
            page.set_default_timeout(5000)
            page.goto(Path(os.environ.get('HITL_HTML', 'dist/MedControl-HITL.html')).resolve().as_uri())
            check(page, unknown_form())
            page.close()
            print(f'{width}px: unknown table, verified column assignment, single-row fallback')
        browser.close()
