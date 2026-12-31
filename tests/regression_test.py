"""Regression cases using two tabs with shared storage and the production editor."""
import json
import os
from playwright.sync_api import sync_playwright, expect
from ui_test import BASE, SHIM, ROOT


def check(browser):
    ctx = browser.new_context(viewport={"width": 1160, "height": 820})
    ctx.set_default_timeout(4000)
    errors = []
    def route(r):
        name = r.request.url.split("/")[-1]
        if name in {f.name for f in ROOT.iterdir()}:
            r.fulfill(path=ROOT/name)
        else:
            r.fulfill(content_type="text/html", body='<meta charset="utf-8"><title>示例</title><h1>同页新摘录</h1><p>第一段原文</p>')
    ctx.route("**/*", route)
    ctx.add_init_script(script=SHIM+(ROOT/'core.js').read_text()+(ROOT/'background.js').read_text())
    def tab(path):
        p=ctx.new_page()
        p.on('pageerror',lambda e: errors.append(str(e)))
        p.goto(BASE+path)
        return p
    def inject(p):
        for file in ['core.js','editor.js','panel.js']:
            p.add_script_tag(path=ROOT/file)
        expect(p.locator('.editor')).to_be_visible()
    def records(p,key):
        return p.evaluate("k=>JSON.parse(localStorage.getItem(k)||'[]')",key)
    def save(p):
        p.get_by_role('button',name='保存笔记',exact=True).click()
    def draft_tab():
        p=tab('library.html')
        p.locator('#nav button').filter(has_text='草稿箱').click()
        p.get_by_text('继续写',exact=True).click()
        return p

    a=tab("article")
    inject(a)
    a.locator('[name=body]').fill("一次录入只保存一条")
    expect(a.locator('.status')).to_have_text('草稿已保存')
    other=draft_tab()
    save(a)
    expect(a.locator('.alert')).to_have_text('已保存到知识库')
    save(other)
    expect(other.locator('dialog .status')).to_contain_text('草稿已在别处')
    assert len(records(a,'notes'))==1 and not records(a,'drafts')
    other.close()
    print('PASS A 同一草稿跨窗口保存两次只生成一条笔记')
    a.locator('.minus').first.click()
    a.evaluate("getSelection().selectAllChildren(document.querySelector('h1'))")
    a.locator('.tab').click()
    expect(a.locator('[name=quote]')).to_have_value("同页新摘录")
    expect(a.locator('.status')).to_have_text('草稿已保存')
    a.locator('.minus').first.click()
    a.evaluate("getSelection().selectAllChildren(document.querySelector('p'))")
    inject(a)
    expect(a.locator('[name=quote]')).to_have_value('同页新摘录')
    print('PASS B 收起时可重新摘录，未提交的草稿优先')
    other=draft_tab()
    a.locator('[name=body]').fill("窗口一")
    expect(a.locator('.status')).to_have_text("草稿已保存")
    other.locator('[name=body]').fill('窗口二')
    expect(other.locator('.status')).to_contain_text('单独保留')
    assert {d['body'] for d in records(a,'drafts')}=={'窗口一','窗口二'}
    save(other)
    expect(other.locator('dialog')).not_to_be_visible()
    save(a)
    expect(a.locator('.alert')).to_have_text('已保存到知识库')
    assert {n['body'] for n in records(a,'notes')}=={'一次录入只保存一条','窗口一','窗口二'}
    assert not records(a,'drafts')
    print('PASS C 两个窗口分别修改时，各自内容均保留')
    other.close()
    a.on('dialog',lambda d:d.accept("工作") if d.type=="prompt" else d.accept())
    a.get_by_role("button",name="新建",exact=True).click()
    a.locator('[name=body]').fill("旧内容")
    expect(a.locator('.status')).to_have_text('草稿已保存')
    original=records(a,'drafts')[0]['id']
    lib=tab('library.html')
    messages=[]
    def confirm(dialog):
        messages.append(dialog.message)
        dialog.accept()
    lib.on("dialog",confirm)
    lib.locator('#nav button').filter(has_text="工作").click()
    lib.get_by_role("button",name="移除收藏夹").click()
    expect(lib.locator('#title')).to_have_text("待整理")
    a.locator('[name=body]').fill("新内容")
    expect(a.locator('.status')).to_contain_text("已转入待整理")
    expect(a.locator('[name=folder]')).to_have_value("")
    assert [d['id'] for d in records(a,'drafts')]==[original]
    save(a)
    expect(a.locator('.alert')).to_have_text('已保存到知识库')
    assert not records(a,'drafts')
    a.reload()
    inject(a)
    expect(a.locator('[name=body]')).to_have_value("")
    assert any(n['body']=='新内容' and n['folder']=='' for n in records(a,'notes'))
    print("PASS D 移除收藏夹时保持原草稿身份，保存后旧内容不回流")

    a.evaluate("""() => {
        const write=chrome.storage.local.set;
        window.restoreWrites=()=>{chrome.storage.local.set=write};
        chrome.storage.local.set=async()=>{throw Error('模拟存储写入失败')};
    }""")
    a.locator('[name=body]').fill('先失败')
    expect(a.locator('.status')).to_contain_text('保存失败')
    a.get_by_label('关闭面板').click()
    expect(a.locator('.alert')).to_contain_text('模拟存储写入失败')
    a.evaluate('restoreWrites()')
    a.locator('[name=body]').fill('后恢复')
    expect(a.locator('.status')).to_have_text('草稿已保存')
    expect(a.locator('.alert')).to_be_empty()
    assert records(a,'drafts')[0]['body']=='后恢复'
    print("PASS E 存储写入失败时保留内容，重试成功后清理错误提示")

    lib.evaluate('localStorage.clear()')
    lib.reload()
    expect(lib.locator('#list .empty')).to_be_visible()
    def example(i):
        return dict(id='row-'+str(i),title='示例 '+str(i),body='批量整理',quote='',source='',
                    url='',tags=['匹配'] if i<121 else ['其他'],folder='',created=10000+i,updated=10000+i,trash=False)
    data=dict(format='pipebox-local',version=1,notes=[example(i) for i in range(327)],
              drafts=[],folders=[dict(id='study',name='学习')])
    file={'name':'backup.json','mimeType':'application/json','buffer':json.dumps(data).encode()}
    lib.locator('#upload').set_input_files(file)
    expect(lib.locator('#message')).to_contain_text('导入 327 条')
    assert '收藏夹新增 1 个' in messages[-1] and '学习' in messages[-1]
    before={n['id']:n for n in records(lib,'notes')}
    unaffected={k:v for k,v in before.items() if '匹配' not in v['tags']}
    assert len(before)==327 and len(unaffected)==206
    def check_batch(trashed):
        current={n['id']:n for n in records(lib,'notes')}
        assert current.keys()==before.keys()
        for key, note in current.items():
            if key in unaffected:
                assert note==unaffected[key]
            else:
                assert note['folder']=='study' and note['trash']==trashed
                for field in ('title','body','tags','created','quote','url','source'):
                    assert note[field]==before[key][field]
    lib.locator('#query').fill('#匹配')
    expect(lib.locator('article')).to_have_count(50)
    lib.check('#choose-all')
    expect(lib.locator('#bar')).to_contain_text('已选 121 条')
    lib.locator('#more').click()
    expect(lib.locator('article input:checked')).to_have_count(100)
    lib.locator('#bar select').select_option('study')
    lib.get_by_role('button',name='移动',exact=True).click()
    expect(lib.locator('#message')).to_contain_text('已处理 121 条')
    check_batch(False)
    lib.check('#choose-all')
    lib.get_by_role('button',name='移入回收站').click()
    expect(lib.locator('article')).to_have_count(0)
    check_batch(True)
    lib.locator('#nav button').filter(has_text='回收站').click()
    lib.check('#choose-all')
    lib.get_by_role('button',name='恢复所选').click()
    expect(lib.locator('article')).to_have_count(0)
    check_batch(False)
    print('PASS F 327 条记录中筛选 121 条，跨三页移动、回收和恢复，其他 206 条不受影响')

    lib.evaluate('localStorage.clear()')
    first=tab('fast-save')
    inject(first)
    first.locator('[name=body]').fill('双击只保存一次')
    expect(first.locator('.status')).to_have_text('草稿已保存')
    submit=first.get_by_role('button',name='保存笔记',exact=True)
    submit.dblclick(delay=75)
    expect(first.locator('.alert')).to_have_text('已保存到知识库')
    first.locator('[name=body]').press('Control+Enter')
    initial=records(first,'notes')
    first.locator('[name=body]').fill('下一条')
    save(first)
    expect(first.locator('[name=body]')).to_have_value('')
    final=records(first,'notes')
    assert (len(initial),len(final))==(1,2)
    assert {n['body'] for n in final}=={'双击只保存一次','下一条'}
    link=tab('url-only')
    inject(link)
    save(link)
    expect(link.locator('.alert')).to_have_text('已保存到知识库')
    assert len([n for n in records(link,'notes') if n['url']==link.url and not n['body']])==1
    print('PASS G 双击保存、连续按快捷键不产生额外记录，仍可录入下一条及单独存网址')

    lib.evaluate('localStorage.clear()')
    writer=tab('shared')
    writer.on('dialog',lambda d:d.accept('临时分类') if d.type=='prompt' else d.accept())
    inject(writer)
    writer.get_by_role('button',name='新建',exact=True).click()
    writer.locator('[name=body]').fill('两页共用同一个草稿')
    expect(writer.locator('.status')).to_have_text('草稿已保存')
    second=tab('shared')
    inject(second)
    expect(second.locator('.status')).to_have_text('草稿已恢复')
    second.get_by_label('收起').click()
    expect(second.locator('.tab')).to_be_visible()
    lib.reload()
    lib.locator('#nav button').filter(has_text='临时分类').click()
    lib.get_by_role('button',name='移除收藏夹').click()
    expect(lib.locator('#title')).to_have_text('待整理')
    save(writer)
    expect(writer.locator('.alert')).to_have_text('已保存到知识库')
    second.locator('.tab').click()
    expect(second.locator('[name=folder]')).to_have_value('')
    save(second)
    expect(second.locator('.status')).to_contain_text('草稿已在别处')
    shared=records(lib,'notes')
    assert len(shared)==1
    assert not records(lib,'drafts') and shared[0]['body']=='两页共用同一个草稿'
    expect(second.locator('[name=folder] option:checked')).to_have_text('待整理')
    print('PASS H 两页共享草稿时收起、移除收藏夹再提交，只有一条记录')

    lib.evaluate('localStorage.clear()')
    author=tab('restore')
    author.on('dialog',lambda d:d.accept())
    inject(author)
    author.locator('[name=body]').fill('初稿')
    expect(author.locator('.status')).to_have_text('草稿已保存')
    stale=tab('restore')
    inject(stale)
    expect(stale.locator('[name=body]')).to_have_value('初稿')
    author.locator('[name=body]').fill('重要更改')
    expect(author.locator('.status')).to_have_text('草稿已保存')
    lib.reload()
    with lib.expect_download() as downloaded:
        lib.locator('#backup').click()
    author.get_by_role('button',name='放弃',exact=True).click()
    expect(author.locator('.alert')).to_have_text('草稿已放弃')
    assert not records(lib,'drafts')
    lib.reload()
    expect(lib.locator('#list .empty')).to_be_visible()
    lib.locator('#upload').set_input_files(downloaded.value.path())
    expect(lib.locator('#message')).to_contain_text('导入 1 条')
    restored=records(lib,'drafts')[0]
    assert restored['body']=='重要更改'
    stale.locator('[name=body]').fill('旧窗口修改')
    expect(stale.locator('.status')).to_contain_text('单独保留')
    drafts=records(lib,'drafts')
    assert restored in drafts and len(drafts)==2
    assert {d['body'] for d in drafts}=={'重要更改','旧窗口修改'}
    print('PASS I 导出、放弃后重导草稿，旧窗口继续输入时保留两个版本')
    assert not errors, errors
    ctx.close()

if __name__ == '__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN') or None, headless=True, args=['--disable-gpu'])
        try:
            check(browser)
        finally:
            browser.close()
