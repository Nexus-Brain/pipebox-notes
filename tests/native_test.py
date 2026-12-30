"""Smoke-test packaged MV3 registration and actual chrome.storage.local in a clean Chromium profile."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

extension = Path(__file__).resolve().parents[1] / 'extension'
with sync_playwright() as pw:
    context = pw.chromium.launch_persistent_context(
        '', channel='chromium', executable_path=os.getenv('CHROME_BIN') or None, headless=True,
        ignore_default_args=['--disable-extensions'],
        args=[f'--disable-extensions-except={extension}', f'--load-extension={extension}'])
    try:
        worker = (context.service_workers or [context.wait_for_event('serviceworker', timeout=12000)])[0]
        assert worker.url.startswith('chrome-extension://')
        page = context.new_page()
        page.goto(worker.url.replace('background.js', 'library.html'))
        assert page.evaluate('chrome.runtime.getManifest().manifest_version') == 3
        page.locator('#new').click()
        page.locator('[name=body]').fill('重载时保留 #1')
        expect(page.locator('.status')).to_have_text('草稿已保存')
        page.reload()
        page.locator('#nav button').filter(has_text='草稿箱').click()
        page.get_by_text('继续写', exact=True).click()
        expect(page.locator('[name=body]')).to_have_value('重载时保留 #1')
        page.get_by_text('保存笔记',exact=True).click()
        expect(page.locator('article')).to_have_count(1)
        data=page.evaluate("chrome.storage.local.get(['notes','drafts'])")
        assert len(data['notes'])==1 and not data['drafts'] and not data['notes'][0]['tags']
        print('PASS native MV3 worker, library, draft recovery and chrome.storage.local')
    finally:
        context.close()
