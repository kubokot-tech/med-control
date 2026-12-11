"""Run real local OCR through the MedControl upload UI against two synthetic scans."""
import json
import secrets

from playwright.sync_api import sync_playwright

import medcontrol_browser as harness

def check(url, gateway):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=harness.CHROME)
        context = browser.new_context(locale='ru-RU')
        setup = context.request.post(gateway + '/setup', data={'password': secrets.token_urlsafe(32), 'language': 'ru'})
        assert setup.ok
        token = setup.json()['token']
        context.add_init_script("localStorage.setItem('dtc_token', " + json.dumps(token) + ")")
        page = context.new_page()
        page.set_default_timeout(25000)
        page.goto(url + '/labs/upload')
        requested = []
        page.on('response', lambda response: requested.append(response) if response.url.endswith('/labs/recognize-page') else None)
        files = [harness.ROOT / 'output/pdf' / name for name in ['06-scan-clean.pdf', '07-scan-tilted.pdf']]
        page.locator('input[type=file][multiple]:enabled').first.set_input_files(files)
        page.get_by_role('button', name='Загрузить 2 файла').click()
        frame = page.frame_locator('dialog[open] iframe')
        candidates = frame.locator('#draft .source-result')

        for index, file in enumerate(files):
            frame.get_by_role('heading', name=file.name, exact=True).wait_for()
            assert candidates.all_inner_texts() == ['7,4', '4,2', '84', '12']
            assert frame.locator('#export-draft').is_disabled()
            if index:
                row = frame.locator('#draft tr').filter(has_text='Средний объём учебной клетки')
                print('Tilted recognition before correction:', row.inner_text().strip())
                assert frame.get_by_text('Проверьте распознавание', exact=True).count() >= 1
                row.locator('.source-result').click()
                assert frame.locator('.result-highlight').is_visible()
                frame.locator('#ocr-correction input').nth(2).fill('фл')
                frame.locator('#ocr-correction input').nth(3).fill('75 - 95')
                frame.get_by_role('button', name='Применить правки').click()
                assert row.locator('td').last.inner_text() == '75 - 95'
                page.wait_for_function("""() => new Promise(resolve => {
                  const open = indexedDB.open('medcontrol-lab-review');
                  open.onsuccess = () => {
                    const db = open.result;
                    const rows = db.transaction('review').objectStore('review').getAll();
                    rows.onsuccess = () => {
                      resolve(rows.result.some(draft => draft.corrections?.some(([, row]) => row[3] === '75 - 95')));
                      db.close();
                    };
                  };
                })""")
                page.reload()
                frame.get_by_role('heading', name=file.name, exact=True).wait_for()
                assert row.locator('td').last.inner_text() == '75 - 95'
                assert frame.locator('#export-draft').is_disabled()

            frame.get_by_role('button', name='Подтвердить сверку страницы').click()
            frame.locator('#report-date').fill('2026-12-09')
            with page.expect_response(lambda response: response.url.endswith('/labs/commit-layout')) as saved:
                frame.get_by_role('button', name='Сохранить в МедКонтроль').click()
            assert saved.value.ok, saved.value.status
            document_id = saved.value.json()['documentId']
            response = context.request.get(url + '/api/gateway/labs/documents/' + document_id, headers={'Authorization': 'Bearer ' + token})
            assert response.ok
            report = response.json()
            assert report['document']['review_pages'] == [{'page': 1, 'coverage': 'rows', 'checked_separately': True, 'ocr': True}]
            stored = {row['test_name_raw']: row['result_text'] for row in report['observations']}
            assert stored == {'Показатель А': '7,4', 'Новый показатель': '4,2', 'Средний объём учебной клетки': '84', 'Показатель В': '12'}
            if index:
                corrected = next(row for row in report['observations'] if row['result_text'] == '84')
                assert corrected['ref_text_raw'] == '75 - 95' and corrected['unit_raw'] == 'фл'
            else:
                assert [
                    (row['unit_raw'], row['ref_text_raw'].replace(' ', ''))
                    for row in sorted(report['observations'], key=lambda row: ['7,4', '4,2', '84', '12'].index(row['result_text']))
                ] == [('Ед/л', '5-10'), ('Ед/л', '3-6'), ('фл', '75-95'), ('%', '10-18')]
        assert len(requested) == 2 and all(response.ok for response in requested)
        print('Two real OCR calls, 4/4 current values each, edited range restored and saved.')
        browser.close()


if __name__ == '__main__':
    harness.check = check
    harness.run()
