"""Run UI in Chromium with real extension scripts and a test adapter for chrome.*.
The adapter binds each page to a localStorage copy, without a public server.
"""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1] / 'extension'
BASE = 'https://pipebox.test/'
SHIM = """
let handleMessage;
const urlFor = file => 'chrome-extension://local/' + file;
const simulated = {
  storage:{local:{
    setAccessLevel:async()=>{},
    get:async defaults=>Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,JSON.parse(localStorage.getItem(k)??'null')??v])),
    set:async input=>{for(const [k,v] of Object.entries(input)) localStorage.setItem(k,JSON.stringify(v))}
  }},
  action:{onClicked:{addListener:fn=>window.triggerAction=fn}},
  commands:{onCommand:{addListener(){}}},
  runtime:{
    getURL:urlFor,id:'local',onMessage:{addListener:fn=>handleMessage=fn},
    sendMessage:cmd=>new Promise(done=>handleMessage(structuredClone(cmd),{
      id:'local',url:location.pathname==='/library.html'?urlFor('library.html'):location.href
    },done))
  },
  tabs:{create:async options=>window.openedURL=options.url}
};
Object.defineProperty(window,'chrome',{value:simulated});
const importScripts = ()=>{};
const originalAttach=Element.prototype.attachShadow;
Element.prototype.attachShadow=function(options){return originalAttach.call(this,{...options,mode:'open'})};
"""
def run():
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN') or None,headless=True,
                                   args=['--disable-gpu'])
        ctx=browser.new_context(viewport={'width':1260,'height':840},locale='zh-CN',accept_downloads=True)
        def route(req):
            name=req.request.url.split('/')[-1]
            if name in {f.name for f in ROOT.iterdir()}:
                req.fulfill(path=ROOT/name)
            else:
                req.fulfill(content_type='text/html',body='<meta charset="utf-8"><title>摘录测试</title><h1>阅读页面</h1><p>前脚掌够宽能让脚趾自然张开</p>')
        ctx.route('**/*',route)
        ctx.add_init_script(script=SHIM+(ROOT/'core.js').read_text()+(ROOT/'background.js').read_text())
        page=ctx.new_page()
        page.set_default_timeout(4000)
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.on('dialog',lambda dialog:dialog.accept('生活健康') if dialog.type=='prompt' else dialog.accept())
        def inject():
            for f in ['core.js','editor.js','panel.js']:
                page.add_script_tag(path=ROOT/f)
            expect(page.locator('.editor')).to_be_visible()
        def click(label):
            page.get_by_role('button',name=label,exact=True).first.click()
        def shot(file):
            if os.getenv('TEST_SHOTS'):
                page.screenshot(path=str(Path(os.environ['TEST_SHOTS'])/(file+'.png')))
        try:
            page.goto(BASE+'article')
            page.evaluate('window.getSelection().selectAllChildren(document.querySelector("p"))')
            inject()
            expect(page.locator('[name=quote]')).to_have_value('前脚掌够宽能让脚趾自然张开')
            page.locator('[name=body]').fill('试鞋时注意脚趾 #root #1')
            page.locator('[name=tagText]').fill('选鞋，AI ai')
            click('新建')
            expect(page.locator('.status')).to_have_text('草稿已保存')
            print('PASS 1 选文、输入、创建收藏夹和自动保存')
            edge=page.locator('.edge').first.bounding_box()
            page.mouse.move(edge['x']+4,350);page.mouse.down()
            page.mouse.move(edge['x']-80,350,steps=6);page.mouse.up()
            assert page.locator('.box').bounding_box()['width']>455
            page.locator('.head select').select_option('left')
            assert page.locator('.box').bounding_box()['x']==0
            head=page.locator('.head b').bounding_box()
            page.mouse.move(head['x']+8,head['y']+6);page.mouse.down()
            page.mouse.move(380,135,steps=6);page.mouse.up()
            expect(page.locator('.box.float')).to_be_visible()
            assert page.locator('.box').bounding_box()['x']>200
            click('收起');expect(page.locator('.tab')).to_be_visible()
            click('笔记');expect(page.locator('.box')).to_be_visible()
            print('PASS 2 拖宽、左停靠、拖出悬浮、收起与还原')
            click('关闭面板')
            expect(page.locator('[data-pipebox]')).to_have_count(0)
            page.reload()
            inject()
            expect(page.locator('.box.float')).to_be_visible()
            expect(page.locator('.status')).to_have_text('草稿已恢复')
            expect(page.locator('[name=body]')).to_have_value('试鞋时注意脚趾 #root #1')
            shot('panel')
            page.set_viewport_size({'width':350,'height':500})
            expect(page.locator('.box')).to_have_css('width','350px')
            box=page.locator('.box').bounding_box()
            assert box['x']+box['width']<=350 and box['y']+box['height']<=500
            page.set_viewport_size({'width':1260,'height':840})
            click('保存笔记')
            expect(page.locator('.alert')).to_have_text('已保存到知识库')
            click('知识库')
            page.wait_for_function("window.openedURL?.endsWith('library.html')")
            print('PASS 3 刷新恢复草稿与布局、窄屏限制、提交')
            page.goto(BASE+'library.html')
            expect(page.locator('article')).to_have_count(1)
            expect(page.locator('article .meta button')).to_have_count(2)
            expect(page.locator('article .meta')).not_to_contain_text('root')
            click('新建笔记')
            page.locator('[name=title]').fill('Python 入门')
            page.locator('[name=body]').fill('示例 <img src=x onerror=alert(1)>')
            click('保存笔记')
            expect(page.locator('dialog')).not_to_be_visible()
            page.locator('#nav button').first.click()
            expect(page.locator('article')).to_have_count(2)
            assert page.locator('article img').count()==0
            page.locator('#query').fill('脚趾 #AI site:pipebox.test')
            expect(page.locator('article')).to_have_count(1)
            expect(page.locator('mark').first).to_have_text('脚趾')
            page.locator('#query').fill('')
            print('PASS 4 新建、特殊字符安全显示、全文及标签与来源组合查询')
            page.check('#choose-all')
            page.locator('#bar select').select_option(label='生活健康')
            click('移动')
            expect(page.locator('article .meta span').first).to_have_text('生活健康')
            page.check('#choose-all')
            page.locator('#bar input[type=text]').fill('阅读')
            click('加标签')
            expect(page.locator('article .meta').filter(has_text='#阅读')).to_have_count(2)
            shot('library')
            page.check('#choose-all');click('移入回收站')
            expect(page.locator('article')).to_have_count(0)
            page.locator('#nav button').filter(has_text='回收站').click()
            page.check('#choose-all');click('恢复所选')
            expect(page.locator('article')).to_have_count(0)
            page.locator('#nav button').first.click()
            expect(page.locator('article')).to_have_count(2)
            print('PASS 5 全选、批量移动、加标签、回收站和恢复')
            click('编辑')
            page.locator('[name=title]').fill('已经更新')
            click('关闭')
            page.reload();page.locator('#nav button').filter(has_text='草稿箱').click()
            click('继续写')
            expect(page.locator('[name=title]')).to_have_value('已经更新')
            click('保存修改')
            expect(page.locator('article h3').filter(has_text='已经更新')).to_have_count(1)
            print('PASS 6 编辑草稿在重载后恢复并正确更新原笔记')
            with page.expect_download() as pending:
                click('导出备份')
            data=pending.value.path().read_bytes()
            assert len(json.loads(data)['notes'])==2
            page.evaluate('localStorage.clear()')
            page.reload()
            def upload(raw):
                page.locator('#upload').set_input_files({'name':'test.json','mimeType':'application/json','buffer':raw})
            upload(data)
            expect(page.locator('article')).to_have_count(2)
            upload(data)
            expect(page.locator('#message')).to_contain_text('跳过 2')
            upload(b'{"format":"bad"}')
            expect(page.locator('#message')).to_contain_text('未导入')
            expect(page.locator('article')).to_have_count(2)
            print('PASS 7 下载备份、清空测试存储后还原、重复导入与异常导入')
            page.set_viewport_size({'width':360,'height':720})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            shot('narrow')
            page.set_viewport_size({'width':1260,'height':840})
            page.locator('#nav button').filter(has_text='# 阅读').click()
            click('改名或合并')
            expect(page.locator('#message')).to_contain_text('已更新 2 条笔记')
            click('移除标签')
            expect(page.locator('article')).to_have_count(2)
            expect(page.locator('article .meta').filter(has_text='#生活健康')).to_have_count(0)
            print('PASS 8 标签批量改名及移除不影响正文')
            assert not errors,errors
            print('PASS 9 窄屏知识库及页面脚本错误检查')
        except Exception:
            print(errors)
            shot('error')
            raise
        finally:
            browser.close()

if __name__=='__main__':
    run()
