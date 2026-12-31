"""Run the unmodified MV3 package with real Chrome APIs, synthetic data and no user profile.
Only set PIPEBOX_HEADED=1 on a dedicated Xvfb display, as in the CI workflow.
"""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect

EXTENSION = Path(__file__).resolve().parents[1] / 'extension'
HEADED = os.getenv('PIPEBOX_HEADED') == '1'
SOURCE = 'https://pipebox.test/read'
QUOTE = '阅读测试原文'
BODY = '原生扩展笔记 #root'


def launch(pw, profile):
    binary=os.getenv('CHROME_BIN') or pw.chromium.executable_path
    print('Chromium binary:',binary,flush=True)
    return pw.chromium.launch_persistent_context(
        profile, channel='chromium', executable_path=binary,
        headless=not HEADED, locale='zh-CN',
        ignore_default_args=['--disable-extensions'],
        args=[f'--disable-extensions-except={EXTENSION}', f'--load-extension={EXTENSION}'])


def library_url(context):
    # A fresh profile can finish registering the worker before Playwright
    # attaches. Verify the installed extension, then wake it via the UI.
    manager=context.new_page()
    manager.goto('chrome://extensions/')
    item=manager.locator('extensions-item').filter(has_text='Pipebox')
    try:
        expect(item).to_have_count(1,timeout=15000)
        extension_id=item.get_attribute('id')
        assert extension_id
        print('Installed Pipebox:',extension_id,flush=True)
        return f'chrome-extension://{extension_id}/library.html'
    finally:
        manager.close()


def library_check(page):
    assert page.evaluate('chrome.runtime.getManifest().manifest_version') == 3
    print('Browser:', page.evaluate('navigator.userAgent'), flush=True)
    commands={item['name']:item['shortcut'] for item in page.evaluate('chrome.commands.getAll()')}
    print('Extension commands:', commands, flush=True)
    if HEADED:
        assert commands['_execute_action']=='Alt+Shift+N',commands
        assert commands['library']=='Alt+Shift+L',commands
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
    print('PASS native MV3 worker, library, draft recovery and chrome.storage.local', flush=True)


def key(page, letter):
    # The dedicated display is created by xvfb-run. Browser-level shortcuts
    # need OS input; dispatching a DOM KeyboardEvent cannot grant activeTab.
    page.bring_to_front()
    subprocess.run(['xdotool','search','--onlyvisible','--class','[Cc]hromium',
                    'windowfocus','--sync','%1'],check=True)
    subprocess.run(['xdotool','key','--clearmodifiers','--delay','90','alt+shift+'+letter],check=True)


def article(context):
    page=context.new_page()
    page.route(SOURCE,lambda r:r.fulfill(content_type='text/html; charset=utf-8',
        body=f'<meta charset="utf-8"><title>Pipebox fixture</title><p>{QUOTE}</p>'))
    page.goto(SOURCE)
    page.evaluate('getSelection().selectAllChildren(document.querySelector("p"))')
    key(page,'n')
    expect(page.locator('[data-pipebox]')).to_have_count(1, timeout=10000)
    page.wait_for_function('document.activeElement?.hasAttribute("data-pipebox")')
    return page


def action_check(context, library, url):
    a=article(context)
    a.keyboard.insert_text(BODY)
    library.wait_for_function("""async body=>{
        const {drafts}=await chrome.storage.local.get('drafts');
        return drafts?.length===1 && drafts[0].body===body;
    }""",arg=BODY)
    draft=library.evaluate("chrome.storage.local.get('drafts')")['drafts'][0]
    assert draft['quote']==QUOTE and draft['url']==SOURCE
    b=article(context)
    a.bring_to_front()
    a.keyboard.press('Control+Enter')
    library.wait_for_function("""async ()=>{
        const {notes,drafts}=await chrome.storage.local.get(['notes','drafts']);
        return notes.length===2 && !drafts.length;
    }""")
    b.bring_to_front()
    b.keyboard.press('Control+Enter')
    # A read sent after commit must see exactly one note for the shared draft.
    b.wait_for_timeout(500)
    data=library.evaluate("chrome.runtime.sendMessage({type:'read'})")['value']
    assert len(data['notes'])==2 and not data['drafts']
    assert len([n for n in data['notes'] if n['body']==BODY and n['quote']==QUOTE])==1
    print('PASS real extension action, activeTab, selection, Ctrl+Enter and shared draft', flush=True)
    with context.expect_page(timeout=10000) as opened:
        key(a,'l')
    expect(opened.value).to_have_url(url)
    restricted=context.new_page()
    restricted.goto('chrome://version/')
    with context.expect_page(timeout=10000) as fallback:
        key(restricted,'n')
    expect(fallback.value).to_have_url(url)
    print('PASS library shortcut and fallback on restricted browser page', flush=True)


def run():
    with TemporaryDirectory() as profile, sync_playwright() as pw:
        context=launch(pw,profile)
        try:
            url=library_url(context)
            library=context.new_page()
            library.on('pageerror',lambda error:print('Library error:',error,flush=True))
            library.goto(url)
            library_check(library)
            assert any(w.url==url.replace('library.html','background.js') for w in context.service_workers)
            if HEADED:
                action_check(context,library,url)
        finally:
            context.close()
        context=launch(pw,profile)
        try:
            page=context.new_page()
            page.goto(url)
            expect(page.locator('article')).to_have_count(2 if HEADED else 1)
            assert any(n['body']=='重载时保留 #1' for n in page.evaluate("chrome.storage.local.get('notes')")['notes'])
            print('PASS native profile persistence across browser restarts', flush=True)
        finally:
            context.close()


if __name__=='__main__':
    run()
