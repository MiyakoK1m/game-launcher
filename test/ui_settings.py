#!/usr/bin/env python3
"""UI-тест блока «Папки с играми» в настройках (Playwright + Chrome, заглушка window.api).
Запуск: python3 test/ui_settings.py   (код возврата != 0 при падении)"""
import asyncio, json, os, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

# Заглушка повторяет контракт main.js: save-settings отклоняет плохие пути так же, как sanitizeGameDirs.
MOCK = r"""
window.__saved=[]; window.__scans=0;
const games=[{platform:'epic',id:'a',title:'Grand Theft Auto V',installed:true,owned:true,installPath:'C:\\EGS\\GTAV',launch:{type:'exe',path:'C:\\EGS\\GTAV\\PlayGTAV.exe'}},
             {platform:'epic',id:'b',title:'Папка без exe',installed:true,owned:true,installPath:'C:\\Игры\\Epic Games\\Без exe'}];
games.push(...(window.__extra||[]));
let dirs = __DIRS__;
window.api = { getState: async()=>({library:{games,notes:[],scannedAt:Date.now()},settings:{steamApiKeySet:false,steamId:'',epicUser:null,extraGameDirs:dirs}}),
 scan: async()=>{window.__scans++; return {games,notes:[],scannedAt:Date.now()}},
 saveSettings: async s=>{ window.__saved.push(s);
   if(s.extraGameDirs){ const out=[]; for(const r of s.extraGameDirs){ const p=r.trim(); if(!p) continue;
     if(!/^[A-Za-z]:[\\/]/.test(p)) throw new Error("Error invoking remote method 'save-settings': Error: Нужен абсолютный путь вида C:\\Games: "+p);
     if(!out.includes(p)) out.push(p);} if(out.length>20) throw new Error('Не больше 20 папок'); dirs=out; }
   return {steamApiKeySet:false,steamId:s.steamId||'',epicUser:null,extraGameDirs:dirs}; },
 epicLogin:async()=>({}), epicLogout:async()=>({}), run: async(a)=>{window.__ran=(window.__ran||[]).concat([a]);return true}, openHelp:async()=>true,
 onLeaveFullScreen:()=>{}, setFullScreen:async()=>true, startInBigPicture:()=>false, onProgress:()=>{} };
"""

def check(c, m):
    if not c: raise AssertionError(m)

async def page(b, errs, dirs=None, vp=(1280, 800), extra=None):
    pg = await b.new_page(viewport={'width': vp[0], 'height': vp[1]})
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script('window.__extra=' + json.dumps(extra or []) + ';')
    await pg.add_init_script(MOCK.replace('__DIRS__', json.dumps(dirs or [])))
    await pg.goto(URL); await pg.wait_for_timeout(400)
    return pg

async def t_load(b, errs):
    pg = await page(b, errs, ['C:\\EGS', 'C:\\Игры\\Epic Games'])
    await pg.click('#btnSettings')
    v = await pg.input_value('#sGameDirs')
    check(v == 'C:\\EGS\nC:\\Игры\\Epic Games', f'значение textarea: {v!r}')
    check(await pg.is_visible('#sGameDirs'), 'textarea не виден')

async def t_empty(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings')
    check(await pg.input_value('#sGameDirs') == '', 'пусто должно быть пусто')
    s0 = await pg.evaluate('window.__scans')
    await pg.click('#btnSaveSettings'); await pg.wait_for_timeout(200)
    saved = await pg.evaluate('window.__saved')
    check(saved[-1]['extraGameDirs'] == [''], f'ушло: {saved}')
    check(await pg.evaluate('window.__scans') == s0 + 1, 'после сохранения нет пересканирования')

async def t_save_ok(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings')
    await pg.fill('#sGameDirs', 'C:\\Игры\\Epic Games\r\nD:\\Game Pad\\Epic Games\n\n C:\\EGS ')
    await pg.click('#btnSaveSettings'); await pg.wait_for_timeout(300)
    saved = await pg.evaluate('window.__saved[window.__saved.length-1].extraGameDirs')
    check(saved == ['C:\\Игры\\Epic Games', 'D:\\Game Pad\\Epic Games', '', ' C:\\EGS '], f'CRLF/кириллица: {saved}')
    check(await pg.is_hidden('#settings'), 'окно настроек должно закрыться после успешного сохранения')
    await pg.click('#btnSettings')
    check(await pg.input_value('#sGameDirs') == 'C:\\Игры\\Epic Games\nD:\\Game Pad\\Epic Games\nC:\\EGS', 'после повторного открытия значение не восстановилось')

async def t_reject(b, errs):
    pg = await page(b, errs, ['C:\\EGS'])
    await pg.click('#btnSettings')
    await pg.fill('#sGameDirs', 'C:\\EGS\nигры\\relative')
    s0 = await pg.evaluate('window.__scans')
    await pg.click('#btnSaveSettings'); await pg.wait_for_timeout(300)
    check(await pg.is_visible('#settings'), 'при ошибке окно не должно закрываться')
    t = await pg.text_content('#toast'); cls = await pg.get_attribute('#toast', 'class')
    check('err' in cls and 'hidden' not in cls, f'тост ошибки не показан: {cls}')
    check('Нужен абсолютный путь' in t and 'Error invoking' not in t, f'текст ошибки: {t!r}')
    check(await pg.input_value('#sGameDirs') == 'C:\\EGS\nигры\\relative', 'введённый текст пропал после ошибки')
    check(await pg.evaluate('window.__scans') == s0, 'скан не должен запускаться при ошибке')

async def t_xss(b, errs):
    pg = await page(b, errs, ['C:\\<img src=x onerror=window.__x=1>'])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    check(await pg.evaluate('window.__x') is None, 'XSS через textarea')
    check(await pg.query_selector('#sGameDirs img') is None, 'HTML внутри textarea')

async def t_many(b, errs):
    dirs = [f'C:\\Игры\\Папка {i}' for i in range(20)]
    pg = await page(b, errs, dirs)
    await pg.click('#btnSettings')
    check((await pg.input_value('#sGameDirs')).count('\n') == 19, '20 строк')
    await pg.fill('#sGameDirs', '\n'.join(dirs + ['C:\\ещё']))
    await pg.click('#btnSaveSettings'); await pg.wait_for_timeout(300)
    check(await pg.is_visible('#settings'), '21 папка: окно должно остаться открытым')
    check('20' in await pg.text_content('#toast'), 'нет сообщения про лимит')

async def t_layout(b, errs):
    for vp in [(1280, 800), (800, 500), (480, 640)]:
        pg = await page(b, errs, [], vp)
        await pg.click('#btnSettings')
        await pg.fill('#sGameDirs', '\n'.join(f'C:\\{"Очень длинное имя папки " * 6}{i}' for i in range(5)))
        bx = await pg.evaluate("(()=>{const r=document.querySelector('#sGameDirs').getBoundingClientRect();return [r.left,r.right,innerWidth]})()")
        check(bx[0] >= 0 and bx[1] <= bx[2] + 1, f'textarea выходит за экран {vp}: {bx}')
        sh = await pg.evaluate("document.querySelector('#btnSaveSettings').getBoundingClientRect().width>0")
        check(sh, f'кнопка сохранения пропала на {vp}')
        await pg.close()

async def t_cards(b, errs):
    pg = await page(b, errs, [])
    txt = await pg.inner_text('body')
    check('Grand Theft Auto V' in txt and 'Папка без exe' in txt, 'карточки установленных игр не отрисованы')
    play = await pg.query_selector_all('[data-play]')
    check(len(play) == 1, f'кнопка «Играть» должна быть только у игры с launch: {len(play)}')

async def t_fallback(b, errs):
    extra = [{'platform': 'epic', 'id': 'c', 'title': 'Через лаунчер', 'installed': True, 'owned': True, 'installPath': 'C:\\EGS\\C',
              'launch': {'type': 'url', 'url': 'x'}, 'launchExeFallback': {'type': 'exe', 'path': 'C:\\EGS\\C\\c.exe'}}]
    pg = await page(b, errs, [], extra=extra)
    for title, want in (('Через лаунчер', True), ('Grand Theft Auto V', False)):
        await pg.click(f'text={title}'); await pg.wait_for_timeout(150)
        labels = await pg.evaluate("[...document.querySelectorAll('#dActions button')].map(b=>b.textContent)")
        check(('Запустить напрямую (exe)' in labels) == want, f'{title}: {labels}')
        if want:
            await pg.click('#dActions >> text=Запустить напрямую (exe)'); await pg.wait_for_timeout(100)
            check((await pg.evaluate('window.__ran.at(-1)')) == {'key': 'epic:c', 'kind': 'launchExe'}, 'kind launchExe не ушёл')
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100)

TESTS = [('1', 'Загрузка списка папок в textarea', t_load), ('2', 'Пустой список сохраняется и запускает скан', t_empty),
 ('3', 'Сохранение: CRLF, кириллица, пробелы; повторное открытие', t_save_ok), ('4', 'Ошибка валидации: окно открыто, тост без префикса IPC, текст сохранён', t_reject),
 ('5', 'HTML в пути не исполняется', t_xss), ('6', '20 папок ок, 21 — отказ с сообщением', t_many), ('7', 'Вёрстка блока на узких окнах', t_layout),
 ('8', 'Установленная игра без launch: карточка есть, кнопки «Играть» нет', t_cards),
 ('9', 'Кнопка «Запустить напрямую (exe)» на экране игры', t_fallback)]

async def main():
    fails = 0
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        for tid, name, fn in TESTS:
            errs = []
            try:
                await fn(b, errs)
                if errs: raise AssertionError('JS-ошибки: ' + '; '.join(errs[:3]))
                print(f'PASS [{tid}] {name}')
            except Exception as e:
                fails += 1
                tb = traceback.extract_tb(e.__traceback__)[-1]
                print(f'FAIL [{tid}] {name}\n     {e}  (test/ui_settings.py:{tb.lineno})')
        await b.close()
    print(f'\n{len(TESTS)-fails}/{len(TESTS)} passed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
