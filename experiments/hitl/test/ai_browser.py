"""Loopback-only test of the actual AI preview, cancellation and draft. No provider key."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread


def check_ai(browser, url, gateway, token, unknown):
    calls = []

    class LocalModel(BaseHTTPRequestHandler):
        def do_POST(self):
            assert self.path == '/v1/chat/completions'
            calls.append(json.loads(self.rfile.read(int(self.headers['content-length']))))
            response = {'lab_name': 'Preview Lab', 'doc_date': '2026-03-05', 'warnings': [], 'observations': [
                {'test_name_raw': 'CRP', 'result_text': '<0.6', 'result_num': 0.6, 'unit_raw': 'mg/L',
                 'ref_low': 0, 'ref_high': 5, 'ref_text_raw': '0-5', 'category': 'blood'}]}
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'choices': [{'message': {'content': json.dumps(response)}, 'finish_reason': 'stop'}]}).encode())

    context = browser.new_context(locale='ru-RU', viewport={'width': 390, 'height': 844})
    context.add_init_script("localStorage.setItem('dtc_token', " + json.dumps(token) + ")")
    headers = {'Authorization': 'Bearer ' + token}
    with HTTPServer(('127.0.0.1', 0), LocalModel) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        endpoint = 'http://127.0.0.1:' + str(server.server_port) + '/v1'
        def configure(body):
            r = context.request.put(gateway + '/ai/settings', headers=headers, data=body)
            assert r.ok, r.text()
            return r.json()['enabled']
        try:
            assert configure({'provider': 'custom', 'model': 'synthetic', 'baseUrl': endpoint, 'aiConsent': True})
            page = context.new_page()
            page.set_default_timeout(12000)
            page.goto(url + '/labs/upload')
            page.locator('input[type=file][multiple]:enabled').first.set_input_files(unknown)
            page.get_by_role('button', name='Загрузить 1 файл').click()
            review = page.locator('dialog.lab-layout-dialog[open]')
            ai = review.get_by_role('button', name='Распознать с ИИ')
            ai.click()
            preview = page.locator('dialog.lab-ai-preview[open]')
            preview.locator('textarea').wait_for()
            assert endpoint in preview.inner_text()
            assert preview.evaluate('el => el.scrollWidth <= el.clientWidth')
            assert preview.locator('textarea').input_value().strip()
            preview.get_by_text('Вернуться без отправки').click()
            assert not calls
            ai.click()
            preview.locator('textarea').fill('CRP <0.6 mg/L 0-5')
            preview.get_by_text('Отправить текст в ИИ').click()
            page.locator('input[value="Preview Lab"]').wait_for()
            assert page.locator('input[value="<0.6"]').count() == 1
            assert len(calls) == 1
            payload = json.dumps(calls[0])
            assert 'CRP <0.6 mg/L 0-5' in payload and 'file_data' not in payload and unknown.name not in payload
            assert not context.request.get(gateway + '/labs/documents', headers=headers).json()['documents']
            print('AI: cancelled preview sent nothing. One reviewed text sent to loopback, draft only.')
        finally:
            server.shutdown()
            configure({'aiConsent': False})
            context.close()
