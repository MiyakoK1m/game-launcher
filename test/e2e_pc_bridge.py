#!/usr/bin/env python3
"""Сквозной тест игр «ПК»: renderer + настоящий preload.js (Chrome) <-> настоящий main.js (Node, test/helpers/pc-bridge.js).
Рукописной заглушки window.api нет. Запуск: python3 test/e2e_pc_bridge.py (ONLY=1,2 - выборочно).
XFAIL - известный дефект из docs/qa/folder-scan.md: не роняет прогон, но если тест вдруг прошёл - это падение (снять пометку)."""
import asyncio, json, os, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
A, B, X, START, UP, DOWN = 0, 1, 2, 9, 12, 13

SHIM = r"""
window.__pad={buttons:Array.from({length:17},()=>({pressed:false,value:0})),axes:[0,0,0,0],id:'Xbox Controller',mapping:'standard',connected:true};
navigator.getGamepads=()=>[window.__pad]; document.hasFocus=()=>true;
window.__ls={};
window.__emit=(list)=>{for(const e of list) for(const cb of (window.__ls[e.channel]||[])) cb({}, e.payload)};
window.require=()=>({
  contextBridge:{exposeInMainWorld:(n,api)=>{window[n]=api}},
  ipcRenderer:{
    on:(ch,cb)=>{(window.__ls[ch]=window.__ls[ch]||[]).push(cb)},
    invoke:async(ch,...args)=>{const r=JSON.parse(await window.__bridge(ch,JSON.stringify(args))); window.__emit(r.events);
      if(r.error!==undefined) throw new Error(`Error invoking remote method '${ch}': Error: ${r.error}`); return r.result;},
  },
});
(function(){const require=window.require;
__PRELOAD__
})();
"""

def check(c, m):
    if not c: raise AssertionError(m)

class Bridge:
    async def start(self):
        self.p = await asyncio.create_subprocess_exec('node', os.path.join(ROOT, 'test', 'helpers', 'pc-bridge.js'),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, limit=1 << 24)
        self.lock = asyncio.Lock()
    async def call(self, channel, args='[]'):
        async with self.lock:
            self.p.stdin.write((json.dumps({'channel': channel, 'args': json.loads(args)}) + '\n').encode())
            await self.p.stdin.drain()
            return (await asyncio.wait_for(self.p.stdout.readline(), 10)).decode()
    async def ctl(self, pg, cmd, arg=None):
        r = json.loads(await self.call(cmd, json.dumps([arg])))
        await pg.evaluate('e=>window.__emit(e)', r['events'])
        return r.get('result')
    async def stop(self):
        self.p.stdin.close()
        await asyncio.wait_for(self.p.wait(), 10)

async def settle(pg, br, ms=300):  # даём пройти фоновому обходу и значкам
    for _ in range(3):
        await pg.wait_for_timeout(ms // 3)
        await br.ctl(pg, '__poll')

async def pad(pg, i):
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=true'); await pg.wait_for_timeout(60)
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=false'); await pg.wait_for_timeout(60)

texts = lambda pg, sel: pg.evaluate(f"[...document.querySelectorAll({json.dumps(sel)})].map(e=>e.textContent.trim().replace(/\\s+/g,' '))")
names = lambda pg: texts(pg, '#grid .name')
card = lambda pg, t: pg.click(f'#grid .card:has(.name:text-is("{t}"))')
toast = lambda pg: pg.text_content('#toast')

async def normal(pg):
    await pg.evaluate('bpExit()'); await pg.wait_for_timeout(50)

async def t_start(pg, br):  # FS-21, FS-22, FS-44: игры приходят событием library-updated, значки - game-icons
    await normal(pg)
    n = await names(pg)
    check(sorted(n) == ['Alpha Steam', 'Hollow Knight', 'Игра Ёж'], f'библиотека: {n}')
    await settle(pg, br)
    check(len(await pg.query_selector_all('#grid img.gicon')) == 2, 'значки из настоящего onGameIcons')

async def t_settings(pg, br):  # FS-1, FS-2, FS-4, FS-5, FS-35
    await normal(pg)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await texts(pg, '#pcFolders .pc-status') == ['найдено игр: 2'], f"{await texts(pg, '#pcFolders .pc-status')}")
    for chosen, want in (('D:\\', 'диск целиком'), ('D:\\Games', 'уже в списке'), ('\\\\nas\\games', 'Сетевые папки'), (None, None)):
        await br.ctl(pg, '__chosen', chosen); await pg.evaluate("$('#toast').textContent=''")
        await pg.click('#btnPcAddFolder'); await pg.wait_for_timeout(100)
        t = await toast(pg)
        check((want in t) if want else t == '', f'{chosen}: {t!r}')
    await br.ctl(pg, '__chosen', 'E:\\More'); await pg.click('#btnPcAddFolder'); await settle(pg, br)
    check(await texts(pg, '#pcFolders .pc-status') == ['найдено игр: 2', 'найдено игр: 1'], f"{await texts(pg, '#pcFolders .pc-status')}")
    check('Celeste' in await names(pg), 'новая игра без перезапуска')
    await pg.click('#pcFolders [data-i="1"]'); await settle(pg, br)
    check('Celeste' not in await names(pg) and len(await texts(pg, '#pcFolders li')) == 1, 'удаление папки')

async def t_card(pg, br):  # FS-18, FS-19, FS-27, FS-28, FS-29
    await normal(pg)
    await card(pg, 'Hollow Knight'); await pg.click('#dActions [data-act=exe]'); await pg.wait_for_timeout(100)
    c = await texts(pg, '.pc-cands button')
    check(len(c) == 2 and any('Hollow Knight.exe' in x and 'выбран' in x for x in c), f'{c}')
    await pg.click('.pc-cands button:has-text("hk_dx9.exe")'); await pg.wait_for_timeout(100)
    check(await toast(pg) == 'Файл запуска изменён', await toast(pg))
    check(await pg.is_visible('#detail'), 'карточка осталась открытой')
    await pg.click('#dActions [data-act=rename]'); await pg.fill('#pcTitleInput', 'Рыцарь'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(150)
    check(await pg.text_content('#dTitle') == 'Рыцарь', 'имя')
    await pg.click('#dActions [data-act=hide]'); await pg.click('#pcDialog [data-yes]'); await pg.wait_for_timeout(200)
    check('Рыцарь' not in await names(pg) and await pg.is_hidden('#detail'), 'скрыто')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check('Рыцарь' in (await texts(pg, '#pcExcluded .pc-name'))[0], 'в списке скрытых')
    await pg.click('#pcExcluded button'); await pg.wait_for_timeout(200)
    await pg.keyboard.press('Escape')
    check('Рыцарь' in await names(pg), 'вернулась с именем')
    await br.ctl(pg, '__spawnError', None)
    await card(pg, 'Рыцарь'); await pg.click('#dActions [data-act=launch]'); await pg.wait_for_timeout(200)
    s = await br.ctl(pg, '__spawns')
    check(s == [['D:\\Games\\Hollow Knight\\hk_dx9.exe', [], 'D:\\Games\\Hollow Knight']], f'FS-40: выбранный exe, без параметров, cwd: {s}')

async def t_manual(pg, br):  # FS-50, FS-51, FS-53, FS-54
    await normal(pg)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    await br.ctl(pg, '__chosen', 'F:\\Old\\Retro\\retro.exe'); await pg.click('#btnPcAddExe'); await pg.wait_for_timeout(250)
    check('Retro' in await names(pg) and (await texts(pg, '#pcManual .pc-status'))[0].startswith('в библиотеке'), 'добавлена')
    await pg.click('#btnPcAddExe'); await pg.wait_for_timeout(100)
    check('уже добавлена' in await toast(pg), await toast(pg))
    await br.ctl(pg, '__delete', 'F:\\Old\\Retro\\retro.exe')
    await pg.keyboard.press('Escape'); await pg.click('#btnScan'); await settle(pg, br, 600)
    check('Retro' not in await names(pg), 'пропавший файл: нет в библиотеке')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    st = await texts(pg, '#pcManual .pc-status')
    check(st and st[0].startswith('файл не найден'), f'{st}')
    await pg.click('#pcManual button'); await pg.wait_for_timeout(200)
    check(await texts(pg, '#pcManual li') == [], 'убрана')

async def t_bp_pad(pg, br):  # только геймпад: выбор файла, «Это не игра», папки, переход в обычный режим и обратно
    await pg.evaluate("bp.tab=bpTabs().findIndex(t=>t.id==='p:pc'); bp.focus=0; bpRender()")
    await pad(pg, A); await pad(pg, DOWN); await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(100)
    check(await pg.is_visible('#bpPc'), 'список файлов')
    await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(200)
    check(await pg.is_hidden('#bpPc') and await pg.evaluate('bp.screen') == 'detail', 'выбор применён, остались на карточке')
    await pad(pg, B); await pad(pg, START)
    i = (await texts(pg, '.bp-menu-list button')).index('Игры без лаунчера')
    for _ in range(i): await pad(pg, DOWN)
    await pad(pg, A); await pg.wait_for_timeout(100)
    await pad(pg, B); check(await pg.evaluate('bp.screen') == 'menu' and await pg.is_hidden('#bpPc'), 'B из папок - в меню')
    await pad(pg, A); await pg.wait_for_timeout(100); await pad(pg, A); await pg.wait_for_timeout(200)
    check(not await pg.evaluate('bp.active') and await pg.is_visible('#settings'), '«нужна мышь» - обычный режим')
    check(await br.ctl(pg, '__spawns') == [], 'ничего не запущено')
    await pad(pg, START)
    check(await pg.evaluate('bp.active') and await pg.is_hidden('#settings'), 'Start возвращает в Big Picture')

async def t_bp_launch(pg, br):  # FS-40..43: ошибки запуска и «Недавние»
    await pg.evaluate("bp.tab=bpTabs().findIndex(t=>t.id==='p:pc'); bp.focus=0; bpRender()")
    for code, want in (('EACCES', 'администратор'), ('ENOENT', 'не найден'), ('EPERM', 'Windows не дал')):
        await br.ctl(pg, '__spawnError', code); await pad(pg, X); await pg.wait_for_timeout(200)
        t = await pg.evaluate("document.querySelector('#bp').innerText")
        check(await pg.evaluate("!!bp.launch && bp.launch.mode==='error'") and want.lower() in t.lower(), f'{code}: {t[-300:]!r}')
        await pad(pg, B)
        check(await pg.evaluate('!bp.launch && bp.screen') == 'library', f'{code}: B закрывает')
    check(await pg.evaluate("Object.keys(recent).filter(k=>k.startsWith('pc:')).length") == 0, 'неудачный запуск не попадает в «Недавние»')
    await br.ctl(pg, '__spawnError', None)
    title = await pg.evaluate('bp.list[bp.focus].title')
    await pad(pg, X); await pg.wait_for_timeout(200)
    check(await pg.evaluate("Object.keys(recent).some(k=>k.startsWith('pc:'))"), 'в «Недавних»')
    r = await pg.evaluate("bpList(bpTabs().find(t=>t.id==='recent')).map(g=>g.title)")
    check(r and r[0] == title, f'первая в «Недавних»: {r}')
    n = len(await br.ctl(pg, '__spawns'))
    await pg.evaluate('bpLaunchHide()'); await pad(pg, X); await pg.wait_for_timeout(200)
    check(len(await br.ctl(pg, '__spawns')) == n, 'второй экземпляр не создаётся')
    await br.ctl(pg, '__exit', 0); await settle(pg, br)
    check(await pg.evaluate('bp.active'), 'остаёмся в Big Picture после выхода')

async def t_bp_deleted(pg, br):  # FS-42: exe удалён после обхода
    await pg.evaluate("bp.tab=bpTabs().findIndex(t=>t.id==='p:pc'); bp.focus=bp.list.length; bpRender(); bp.focus=bpList(bpTabs()[bp.tab]).findIndex(g=>g.title==='Игра Ёж'); bpRender()")
    await br.ctl(pg, '__delete', 'D:\\Games\\Игра_Ёж [repack]\\bin\\ёж.exe')
    await pad(pg, X); await pg.wait_for_timeout(200)
    t = await pg.evaluate("document.querySelector('#bp').innerText")
    check('Файл игры не найден' in t and await br.ctl(pg, '__spawns') == [], f'{t[-300:]!r}')
    await pad(pg, B)
    check(await pg.evaluate('!bp.launch'), 'не застряли')

async def t_focus_normal_card(pg, br):  # FS-44: обычный режим, фокус на карточке переживает library-updated
    await normal(pg)
    await pg.focus('#grid .card:nth-child(2)')
    key = await pg.evaluate('document.activeElement.dataset.key')
    await br.ctl(pg, '__chosen', 'E:\\More'); await pg.evaluate('window.api.addPcFolder()'); await settle(pg, br)
    check('Celeste' in await names(pg), 'обновилось')
    check(await pg.evaluate('document.activeElement.dataset.key') == key, 'фокус на той же карточке')

async def t_focus_normal_filter(pg, br):  # FS-44: обычный режим, фокус на фильтре платформ
    await normal(pg)
    await pg.focus('#platformFilters [data-platform=pc]')
    await br.ctl(pg, '__chosen', 'E:\\More'); await pg.evaluate('window.api.addPcFolder()'); await settle(pg, br)
    a = await pg.evaluate("document.activeElement.dataset.platform || document.activeElement.tagName")
    check(a == 'pc', f'фокус после фонового обновления: {a}')

async def t_focus_bp(pg, br):  # FS-44/49: Big Picture - вкладка и фокус
    await pg.evaluate("bp.tab=bpTabs().findIndex(t=>t.id==='p:pc'); bp.focus=1; bpRender()")
    want = await pg.evaluate('[bpTabs()[bp.tab].id, bp.list[bp.focus].title]')
    await br.ctl(pg, '__chosen', 'E:\\More'); await pg.evaluate('window.api.addPcFolder()'); await settle(pg, br)
    check(await pg.evaluate('window.api.getPcFolders()') and (await br.ctl(pg, '__poll')) is None, 'мост жив')
    got = await pg.evaluate('[bpTabs()[bp.tab].id, bp.list[bp.focus].title]')
    check(got == want, f'{want} -> {got}')

async def t_layout(pg, br):  # 720p (ТВ с масштабом 150%): меню и карточка «ПК» с лишними кнопками помещаются
    await pg.set_viewport_size({'width': 1280, 'height': 720})
    async def inside(sel):
        r = await pg.evaluate(f"[...document.querySelectorAll({json.dumps(sel)})].map(e=>{{const r=e.getBoundingClientRect();return [r.top,r.bottom]}})")
        check(r and all(t >= 0 and b <= 720 for t, b in r), f'{sel}: {r}')
    await pad(pg, START); await inside('.bp-menu-list button'); await pad(pg, B)
    await pg.evaluate("bp.tab=bpTabs().findIndex(t=>t.id==='p:pc'); bp.focus=0; bpRender()")
    await pad(pg, A); await pg.wait_for_timeout(200); await inside('.bp-d-actions button')

# (id, название, функция, id дефекта для XFAIL)
TESTS = [('1', 'Старт: игры и значки из настоящих событий', t_start, None), ('2', 'Настройки: папки, отказы main', t_settings, None),
    ('3', 'Карточка: выбор exe, имя, скрытие, запуск', t_card, None), ('4', 'Ручное добавление exe', t_manual, None),
    ('5', 'Big Picture только геймпадом', t_bp_pad, None), ('6', 'Big Picture: ошибки запуска и «Недавние»', t_bp_launch, None),
    ('7', 'Big Picture: удалённый exe', t_bp_deleted, None), ('8', 'Фоновое обновление: фокус на карточке', t_focus_normal_card, None),
    ('9', 'Фоновое обновление: фокус на фильтре платформ', t_focus_normal_filter, None), ('10', 'Фоновое обновление: Big Picture', t_focus_bp, None),
    ('11', 'Big Picture 1280x720: меню и действия на экране', t_layout, None)]

async def main():
    fails = xfails = 0
    preload = open(os.path.join(ROOT, 'preload.js'), encoding='utf-8').read()
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        only = set(filter(None, os.environ.get('ONLY', '').split(',')))
        run = [t for t in TESTS if not only or t[0] in only]
        for tid, name, fn, bug in run:
            br, errs = Bridge(), []
            await br.start()
            pg = await b.new_page(viewport={'width': 1280, 'height': 800})
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.expose_function('__bridge', br.call)
            await pg.add_init_script(SHIM.replace('__PRELOAD__', preload))
            err = None
            try:
                await pg.goto(URL); await settle(pg, br, 900)
                await fn(pg, br)
                if errs: raise AssertionError('JS-ошибки: ' + '; '.join(errs[:3]))
            except Exception as e:
                tb = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == __file__]
                err = f'{str(e)[:600]}  (test/e2e_pc_bridge.py:{tb[-1].lineno if tb else 0})'
            if err and bug: xfails += 1; print(f'XFAIL [{tid}] {name} - дефект {bug}\n     {err}')
            elif err: fails += 1; print(f'FAIL [{tid}] {name}\n     {err}')
            elif bug: fails += 1; print(f'XPASS [{tid}] {name} - снимите пометку {bug}')
            else: print(f'PASS [{tid}] {name}')
            await pg.close(); await br.stop()
        await b.close()
    print(f'\n{len(run)-fails-xfails}/{len(run)} passed, xfail={xfails}, fails={fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
