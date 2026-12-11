"""Smoke-test the built MedControl upload page, its API and a private in-memory database."""
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
from urllib.request import urlopen

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[3]
CHROME = os.environ.get('HITL_CHROME_PATH')


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def wait_http(url, proc):
    for _ in range(150):
        if proc.poll() is not None:
            raise RuntimeError(f'Server exited with {proc.returncode}')
        try:
            with urlopen(url, timeout=1):
                return
        except OSError:
            time.sleep(.2)
    raise RuntimeError(f'Server did not start at {url}')


def wait_for_checkpoint(page, count, filename, date='', lab='', partial=False):
    page.wait_for_function("""({ fileCount, fileName, date, lab, partial }) => new Promise(resolve => {
          const open = indexedDB.open('medcontrol-lab-review');
          open.onsuccess = () => {
            const db = open.result;
            const store = db.transaction('review').objectStore('review');
            const records = store.getAll();
            records.onsuccess = () => {
              const queue = records.result.find(value => value.files);
              const draft = records.result.find(value => value.marks && value.digest === queue?.files[0]?.sha256);
              const activeMatches = queue?.files.some(file => file.id === queue.active && file.file.name === fileName);
              resolve(queue?.files.length === fileCount && activeMatches
                && (partial ? draft?.marks.some(mark => mark.choices?.length && mark.roles.includes(2))
                            : draft?.date === date && draft?.lab === lab));
              db.close();
            };
          };
        })""", arg={
        'fileCount': count, 'fileName': filename, 'date': date, 'lab': lab, 'partial': partial,
    })


def check(url, gateway):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME)
        context = browser.new_context(locale='ru-RU', viewport={'width': 1380, 'height': 850})
        # The gateway belongs to this test process and the synthetic account lives only in memory.
        setup = context.request.post(gateway + '/setup', data={'password': secrets.token_urlsafe(32), 'language': 'ru'})
        assert setup.ok, setup.status
        token = setup.json()['token']
        context.add_init_script("localStorage.setItem('dtc_token', " + json.dumps(token) + ")")
        page = context.new_page()
        page.set_default_timeout(12000)
        failures = []
        page.on('pageerror', lambda error: failures.append(str(error)))
        page.goto(url + '/labs/upload')
        known = ROOT / 'ingestion/tests/fixtures/pdf/rows.pdf'
        unknown = ROOT / 'experiments/hitl/dist/sample.pdf'
        picker = page.locator('input[type=file][multiple]:enabled').first
        extra = subprocess.check_output(['node', '--input-type=module', '-e', '''
import { makeFixture } from './experiments/hitl/test/fixture.mjs';
process.stdout.write((await makeFixture({ datedHeaders: 'above', chartPage: 'plots' })).bytes);
'''], cwd=ROOT)
        batch = [(unknown.name, unknown.read_bytes()), (known.name, known.read_bytes()),
                 ('duplicate.pdf', known.read_bytes()), ('next.pdf', extra)]
        picker.set_input_files([{'name': name, 'mimeType': 'application/pdf', 'buffer': content}
                                for name, content in batch])
        page.get_by_role('button', name='Загрузить 4 файла').click()
        frame = page.frame_locator('dialog[open] iframe')
        frame.locator('#draft-table').wait_for()
        assert frame.locator('#draft .source-result').count() == 6
        expected = frame.locator('#draft tr').evaluate_all("rows => rows.filter(r => r.cells.length === 4).map(r => Array.from(r.cells, c => c.textContent))")
        api = url + '/api/gateway/labs/documents'
        headers = {'Authorization': 'Bearer ' + token}

        def documents():
            response = context.request.get(api, headers=headers)
            assert response.ok
            return response.json()['documents']

        before = documents()
        assert len(before) == 1 and before[0]['source'] == 'helix_pdf_v1'
        assert int(before[0]['obs_count']) == 3
        frame.get_by_role('button', name='Сохранить в МедКонтроль').click()
        assert not frame.locator('#report-date').evaluate('el => el.checkValidity()')
        assert len(documents()) == 1
        frame.locator('#report-date').fill('2026-03-05')
        frame.locator('#report-lab').fill('Example Lab')
        page.get_by_role('button', name='К списку файлов').click()
        page.get_by_role('button', name='Убрать завершённые').click()
        assert page.get_by_role('button', name='Сверить с PDF').count() == 2
        assert page.get_by_text(known.name, exact=True).count() == 0
        page.set_viewport_size({'width': 390, 'height': 844})
        wait_for_checkpoint(page, 2, unknown.name, date='2026-03-05', lab='Example Lab')
        page.reload()
        frame.get_by_role('heading', name=unknown.name, exact=True).wait_for()
        assert frame.locator('#report-date').input_value() == '2026-03-05'
        assert frame.locator('#report-lab').input_value() == 'Example Lab'
        assert frame.locator('body').evaluate('b => b.scrollWidth <= b.clientWidth')
        with page.expect_response(lambda r: r.url.endswith('/labs/commit-layout')) as saved:
            frame.get_by_role('button', name='Сохранить в МедКонтроль').click()
        assert saved.value.ok, saved.value.status
        result = saved.value.json()
        assert result['inserted'] == 6
        detail = context.request.get(api + '/' + result['documentId'], headers=headers).json()
        doc = detail['document']
        attachment = context.request.get(url + '/api/gateway/attachments/' + doc['sha256'], headers=headers)
        assert attachment.ok and attachment.body() == unknown.read_bytes()
        assert doc['source'] == 'layout_pdf_v1' and doc['doc_date'] == '2026-03-05' and doc['lab_name'] == 'Example Lab'
        raw = detail['observations']
        fields = ['test_name_raw', 'result_text', 'unit_raw', 'ref_text_raw']
        assert sorted([[r[k] for k in fields] for r in raw]) == sorted(expected)
        assert {r['source_location']['page'] for r in raw} == {1, 2}
        # Known and duplicate PDFs between these files do not interrupt the queue.
        frame.get_by_role('heading', name='next.pdf', exact=True).wait_for()
        frame.locator('#choices button').filter(has_text='09.12.2026').click()
        assert frame.locator('#draft .source-result').count() == 20
        assert frame.locator('#report-date').input_value() == ''
        assert len(documents()) == 2
        wait_for_checkpoint(page, 1, 'next.pdf', partial=True)
        page.close()
        page = context.new_page()
        page.on('pageerror', lambda error: failures.append(str(error)))
        page.goto(url + '/labs/upload')
        frame = page.frame_locator('dialog[open] iframe')
        frame.get_by_role('heading', name='next.pdf', exact=True).wait_for()
        assert frame.locator('#draft .source-result').count() == 20
        assert len(documents()) == 2
        frame.locator('#choices button').filter(has_text='09.12.2026').click()
        assert frame.locator('#draft .source-result').count() == 39
        frame.locator('#report-date').fill('2026-03-06')
        with page.expect_response(lambda r: r.url.endswith('/labs/commit-layout')) as next_saved:
            frame.get_by_role('button', name='Сохранить в МедКонтроль').click()
        assert next_saved.value.ok, next_saved.value.status
        assert next_saved.value.json()['inserted'] == 39
        page.locator('dialog[open]').wait_for(state='hidden')
        page.reload()
        picker = page.locator('input[type=file][multiple]:enabled').first
        picker.wait_for(state='attached')
        assert page.get_by_role('button', name='Сверить с PDF').count() == 0
        picker.set_input_files(unknown)
        page.get_by_role('button', name='Загрузить 1 файл').click()
        page.get_by_text('Уже загружен ранее', exact=False).wait_for()
        assert len(documents()) == 3
        bad_file = {'name': 'broken.pdf', 'mimeType': 'application/pdf', 'buffer': b'invalid PDF'}
        picker.set_input_files(bad_file)
        page.get_by_role('button', name='Загрузить 1 файл').click()
        retry = page.get_by_role('button', name='Повторить')
        retry.wait_for()
        page.get_by_role('button', name='Убрать завершённые').click()
        assert retry.is_visible()
        page.wait_for_function("""() => new Promise(resolve => {
          const open = indexedDB.open('medcontrol-lab-review');
          open.onsuccess = () => {
            const db = open.result;
            const request = db.transaction('review').objectStore('review').get('queue');
            request.onsuccess = () => {
              resolve(request.result?.files.some(file => file.file.name === 'broken.pdf' && file.status === 'error'));
              db.close();
            };
          };
        })""")
        page.reload()
        retry.wait_for()
        page.get_by_role('button', name='Убрать из загрузки broken.pdf').click()
        page.get_by_text('broken.pdf', exact=True).wait_for(state='hidden')
        picker.set_input_files(unknown)
        page.get_by_role('button', name='Загрузить 1 файл').click()
        page.get_by_role('link', name='Открыть документ').click()
        page.get_by_text('Сверено по PDF').wait_for()
        assert page.get_by_text('Страница 2', exact=True).count() == 2
        assert not failures, failures
        print('Helix: 3 rows. Unknown PDF: 6 reviewed rows, 24 raw fields, original, date, pages and lab saved. Automatic review queue, checkpoint across tabs, duplicate and narrow viewport passed.')
        browser.close()


def run():
    data = ROOT / 'data'
    data.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='hitl-test-', dir=data) as tmp:
        gw_port, fe_port = free_port(), free_port()
        gateway = f'http://127.0.0.1:{gw_port}'
        url = f'http://127.0.0.1:{fe_port}'
        env = {k: os.environ[k] for k in ['PATH', 'HOME', 'TMPDIR'] if k in os.environ}
        services = []
        with open(Path(tmp) / 'servers.log', 'wb') as log:
            try:
                gw = subprocess.Popen(['node', 'src/server.js'], cwd=ROOT / 'gateway', stdout=log, stderr=log,
                    env={**env, 'DTC_EDITION': 'desktop', 'DTC_DATA_DIR': tmp, 'GATEWAY_PORT': str(gw_port),
                         'PGLITE_DIR': 'memory://', 'APP_URL': url})
                services.append(gw)
                wait_http(gateway + '/health', gw)
                fe = subprocess.Popen(['node', 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', str(fe_port)],
                    cwd=ROOT / 'frontend', stdout=log, stderr=log,
                    env={**env, 'GATEWAY_INTERNAL_URL': gateway, 'NEXT_TELEMETRY_DISABLED': '1'})
                services.append(fe)
                wait_http(url + '/login', fe)
                check(url, gateway)
            finally:
                for proc in reversed(services):
                    proc.terminate()
                    proc.wait(timeout=15)


if __name__ == '__main__':
    run()
