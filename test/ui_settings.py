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
window.__saved=[]; window.__scans=0; window.__auto=Object.assign({enabled:false,supported:true,portable:window.__portable||false,blockedBySystem:false,retargeted:false},window.__autoInit||{}); window.__autoCalls=[];
window.__rel=0; window.__unblockCalls=0; window.__ub=Object.assign({supported:true,marked:true,zoneId:3},window.__ubInit||{});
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
 getAutostart: async()=>({...window.__auto}),
 setAutostart: async r=>{ window.__autoCalls.push(r); if(window.__autoFail) throw new Error("Error invoking remote method 'set-autostart': Error: нет доступа"); if(window.__autoIgnore) return {...window.__auto}; if(window.__autoBlock){ window.__auto={...window.__auto,enabled:false,blockedBySystem:true}; return {...window.__auto}; } window.__auto={...window.__auto,enabled:r.enabled,blockedBySystem:false}; return {...window.__auto}; },
 getAppInfo: async()=>({version:'0.2.0',portable:true}), openReleases: async()=>{ window.__rel++; if(window.__relFail) throw new Error("Error invoking remote method 'open-releases': Error: нет браузера"); return true; },
 getUnblockState: async()=>({...window.__ub}),
 unblockSelf: async()=>{ window.__unblockCalls++; if(window.__unblockThrow) throw new Error("Error invoking remote method 'unblock-self': Error: сбой"); if(window.__unblockRes) return window.__unblockRes; window.__ub={...window.__ub,marked:false,zoneId:null}; return {ok:true}; },
 openMessenger: async id=>{ (window.__msg=window.__msg||[]).push(id); return window.__msgRes||{ok:true,target:'app'}; },
 epicLogin:async()=>({}), epicLogout:async()=>({}), run: async(a)=>{window.__ran=(window.__ran||[]).concat([a]);return {ok:true}}, openHelp:async()=>true,
 onLeaveFullScreen:()=>{}, setFullScreen:async()=>true, onProgress:()=>{} };
"""

def check(c, m):
    if not c: raise AssertionError(m)

async def page(b, errs, dirs=None, vp=(1280, 800), extra=None, pre=''):
    pg = await b.new_page(viewport={'width': vp[0], 'height': vp[1]})
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script('window.__extra=' + json.dumps(extra or []) + ';')
    await pg.add_init_script(pre)
    await pg.add_init_script(MOCK.replace('__DIRS__', json.dumps(dirs or [])))
    await pg.goto(URL); await pg.wait_for_timeout(400)
    await pg.evaluate('bpExit()')  # приложение всегда стартует в Big Picture; тесты настроек идут в обычном режиме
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

async def t_autostart(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    check(await pg.is_visible('#sAutostart') and not await pg.is_checked('#sAutostart'), 'переключатель должен быть выключен')
    check(await pg.query_selector('#sAutostartHidden') is None, 'опции «Запускать свёрнутым» быть не должно')
    check('свёрнут' not in (await pg.inner_text('#settings')).lower(), 'в настройках нет слов про «свёрнутым»')
    check(await pg.is_hidden('#autostartPortable'), 'подсказка portable не нужна без portable')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': True}, 'вкл: аргументы только enabled')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': False}, 'выкл: аргументы')
    # состояние берётся из системы при открытии настроек
    await pg.evaluate("window.__auto={enabled:true,supported:true,portable:false}")
    await pg.keyboard.press('Escape'); await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.is_checked('#sAutostart'), 'состояние из системы не подтянулось')

async def t_autostart_blocked_memory(b, errs):
    pg = await page(b, errs, [], pre='window.__autoInit={blockedBySystem:true};')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(not await pg.is_checked('#sAutostart'), 'заблокированный системой автозапуск показывается выключенным')
    h = await pg.text_content('#autostartHint')
    check('Windows отключила автозапуск' in h and 'Диспетчере задач' in h, f'подсказка: {h!r}')
    await pg.evaluate("window.__auto.blockedBySystem=false")
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': True}, 'повторное включение')
    check('Диспетчере' not in await pg.text_content('#autostartHint'), 'подсказка исчезает')

async def t_autostart_busy(b, errs):
    pg = await page(b, errs, [])
    await pg.evaluate("const o=window.api.setAutostart; window.api.setAutostart=async q=>{await new Promise(f=>setTimeout(f,300)); return o(q)}; 0")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.click('#sAutostart'); await pg.wait_for_timeout(50)
    check(await pg.is_disabled('#sAutostart'), 'переключатель блокируется на время вызова')
    await pg.wait_for_timeout(400)
    check(await pg.is_enabled('#sAutostart') and await pg.is_checked('#sAutostart'), 'после вызова разблокирован')
    check(await pg.evaluate('window.__autoCalls.length') == 1, 'один вызов')

async def t_autostart_portable_err(b, errs):
    pg = await page(b, errs, [], pre='window.__portable=true;')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    check(await pg.is_visible('#autostartPortable') and 'этот файл' in await pg.text_content('#autostartPortable'), 'подсказка portable')
    await pg.evaluate('window.__autoFail=true')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(200)
    check(not await pg.is_checked('#sAutostart'), 'при ошибке переключатель должен откатиться')
    t = await pg.text_content('#toast')
    check('нет доступа' in t and 'Error invoking' not in t, f'тост ошибки: {t!r}')

async def t_autostart_not_applied(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.evaluate('window.__autoIgnore=true')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(200)
    check(not await pg.is_checked('#sAutostart'), 'если система не включила — переключатель выключен')
    t = await pg.text_content('#toast'); cls = await pg.get_attribute('#toast', 'class')
    check('Не удалось включить автозапуск' in t and 'err' in cls, f'тост о неудаче: {t!r}')

async def t_autostart_blocked_response(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.evaluate('window.__autoBlock=true')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(200)
    check(not await pg.is_checked('#sAutostart'), 'blockedBySystem: переключатель выкл')
    check('Диспетчере задач' in await pg.text_content('#autostartHint'), 'blockedBySystem: подсказка')
    t = await pg.text_content('#toast'); cls = await pg.get_attribute('#toast', 'class')
    check('Windows отключила автозапуск' in t and 'Диспетчере задач' in t and 'err' in cls, f'blockedBySystem: тост {t!r}')
    check('Не удалось включить' not in t, 'общий тост не перекрывает причину')

async def t_autostart_retargeted(b, errs):
    pg = await page(b, errs, [], pre='window.__autoInit={enabled:true,retargeted:true};')
    t = await pg.text_content('#toast'); cls = await pg.get_attribute('#toast', 'class')
    check(t == 'Автозапуск перенастроен на этот файл' and 'hidden' not in cls, f'тост retargeted: {t!r} {cls!r}')
    await pg.evaluate("document.getElementById('toast').className='toast hidden'")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check('hidden' in await pg.get_attribute('#toast', 'class'), 'тост retargeted показывается один раз')

async def t_no_updates(b, errs):
    pg = await page(b, errs, [])
    ids = ['uVersion', 'sAutoUpdate', 'btnCheckUpdate', 'btnInstallUpdate', 'uStatus', 'uPrivacy', 'uUnsupported', 'updateBlock', 'btnUpdateBadge', 'sAutostartHidden']
    for i in ids:
        check(await pg.query_selector('#' + i) is None, f'элемент #{i} должен быть удалён')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    txt = (await pg.inner_text('body')).lower()
    for w in ('проверять обновления', 'проверить сейчас', 'перезапустить и обновить', 'свёрнутым', 'установщик'):
        check(w not in txt, f'в интерфейсе осталось «{w}»')
    check(await pg.evaluate("typeof window.api.getUpdateState") == 'undefined', 'заглушка не должна иметь API обновлений')

async def t_about(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check('0.2.0' in await pg.text_content('#aVersion'), 'версия приложения')
    check('О программе' in await pg.text_content('#aboutBlock h3'), 'заголовок блока')
    await pg.click('#btnReleases'); await pg.wait_for_timeout(100)
    check(await pg.evaluate('window.__rel') == 1, 'openReleases не вызван')
    await pg.evaluate('window.__relFail=true')
    await pg.click('#btnReleases'); await pg.wait_for_timeout(100)
    t = await pg.text_content('#toast'); check('нет браузера' in t and 'Error invoking' not in t, f'тост: {t!r}')

async def t_about_without_ipc(b, errs):  # реального preload с новыми методами может ещё не быть
    pg = await page(b, errs, [], pre="""Object.defineProperty(window,'api',{configurable:true,set(v){ delete v.openMessenger; delete v.getAppInfo; delete v.openReleases; delete v.getUnblockState; delete v.unblockSelf; Object.defineProperty(window,'api',{value:v,writable:true,configurable:true}); }});""")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.text_content('#aVersion') == '—', 'версия — прочерк')
    check(await pg.is_hidden('#btnReleases') and await pg.is_hidden('#unblockBlock'), 'без IPC кнопка релизов и блок пометки скрыты')

async def t_unblock(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.is_visible('#unblockBlock'), 'блок виден при supported')
    check(await pg.text_content('#unblockStatus') == 'Файл помечен как скачанный из интернета', await pg.text_content('#unblockStatus'))
    check(await pg.is_enabled('#btnUnblock') and await pg.text_content('#btnUnblock') == 'Снять пометку', 'кнопка')
    await pg.click('#btnUnblock'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__unblockCalls') == 1, 'unblockSelf не вызван')
    check(await pg.text_content('#unblockStatus') == 'Пометки нет', 'статус после снятия')
    check(await pg.is_disabled('#btnUnblock'), 'кнопка неактивна без пометки')
    r = await pg.text_content('#unblockResult'); check('Готово' in r and 'err' not in (await pg.get_attribute('#unblockResult', 'class')), f'результат: {r!r}')

async def t_unblock_errors(b, errs):
    pg = await page(b, errs, [], pre="window.__unblockRes={ok:false,message:'Нет доступа к файлу: переместите его в свою папку (например, Документы\\\\Games)'};")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    await pg.click('#btnUnblock'); await pg.wait_for_timeout(150)
    r = await pg.text_content('#unblockResult'); cls = await pg.get_attribute('#unblockResult', 'class')
    check('Нет доступа к файлу' in r and 'err' in cls and 'hidden' not in cls, f'ошибка unblockSelf: {r!r} {cls!r}')
    check(await pg.text_content('#unblockStatus') == 'Файл помечен как скачанный из интернета' and await pg.is_enabled('#btnUnblock'), 'пометка осталась, можно повторить')
    await pg.evaluate("window.__unblockRes=null; window.__unblockThrow=true")
    await pg.click('#btnUnblock'); await pg.wait_for_timeout(150)
    r = await pg.text_content('#unblockResult'); check('сбой' in r and 'Error invoking' not in r, f'исключение IPC: {r!r}')
    # HTML в сообщении не исполняется
    await pg.evaluate("window.__unblockThrow=false; window.__unblockRes={ok:false,message:'<img src=x onerror=window.__xss=1>'}")
    await pg.click('#btnUnblock'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__xss') is None and await pg.query_selector('#unblockResult img') is None, 'HTML в сообщении')

async def t_unblock_hidden(b, errs):
    pg = await page(b, errs, [], pre='window.__ubInit={supported:false,marked:false};')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.is_hidden('#unblockBlock'), 'не Windows/не portable: блок скрыт')
    pg = await page(b, errs, [], pre='window.__ubInit={marked:false,zoneId:null};')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.is_visible('#unblockBlock') and await pg.text_content('#unblockStatus') == 'Пометки нет' and await pg.is_disabled('#btnUnblock'), 'нет пометки: статус и кнопка неактивна')

async def t_search_field(b, errs):
    pg = await page(b, errs, [])
    check(await pg.get_attribute('#search', 'type') == 'text' and await pg.get_attribute('#search', 'role') == 'searchbox', 'поле поиска: type=text, role=searchbox')
    await pg.fill('#search', 'grand'); await pg.wait_for_timeout(150)
    check(await pg.evaluate("[...document.querySelectorAll('#grid .name')].map(n=>n.textContent)") == ['Grand Theft Auto V'], 'поиск в окне настроек-теста')
    check(await pg.evaluate("document.querySelectorAll('#grid .name mark.hl').length") == 1, 'подсветка')

async def t_genre_block_hidden_without_ipc(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    check(await pg.is_hidden('#genreBlock'), 'без IPC жанров блок «Жанры игр» скрыт')

async def t_genre_block_with_ipc(b, errs):
    pre = """window.__gs={enabled:true,canon:[{id:'action',label:'Экшен'}],features:[],progress:{state:'idle',done:0,total:0},cache:{count:0,bytes:0}};
    Object.defineProperty(window,'api',{configurable:true,set(v){ v.getGenresState=async()=>window.__gs; v.setGenreFetch=async r=>{window.__gs={...window.__gs,enabled:r.enabled};return window.__gs}; v.clearGenreCache=async()=>window.__gs; Object.defineProperty(window,'api',{value:v,writable:true,configurable:true}); }});"""
    pg = await page(b, errs, [], pre=pre)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.is_visible('#genreBlock') and await pg.is_checked('#sGenreFetch'), 'блок виден, выключатель включён')
    check(await pg.is_disabled('#btnClearGenres') and 'Кеш пуст' in await pg.text_content('#genreCache'), 'пустой кеш: кнопка заблокирована')
    await pg.uncheck('#sGenreFetch'); await pg.wait_for_timeout(100)
    check(not await pg.is_checked('#sGenreFetch'), 'выключатель выключился')

PAD_PRE = """window.__pad=Object.assign({enabled:true,available:true},window.__padInit||{}); window.__padCalls=[];
Object.defineProperty(window,'api',{configurable:true,set(v){ v.getPadHotkey=async()=>({...window.__pad});
  v.setPadHotkey=async r=>{ window.__padCalls.push(r); await new Promise(f=>setTimeout(f,window.__padDelay||0)); if(window.__padFail) throw new Error("Error invoking remote method 'set-pad-hotkey': Error: нет доступа"); window.__pad={...window.__pad,enabled:r.enabled}; return {...window.__pad}; };
  Object.defineProperty(window,'api',{value:v,writable:true,configurable:true}); }});"""

async def t_pad_hotkey(b, errs):
    pg = await page(b, errs, [], pre=PAD_PRE)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    check(await pg.is_visible('#sPadHotkey') and await pg.is_checked('#sPadHotkey') and not await pg.is_disabled('#sPadHotkey'), 'переключатель виден и включён')
    check('Открывать лаунчер удержанием Start на геймпаде (1,5 с)' in await pg.inner_text('#padHotkeyBlock'), 'подпись')
    hint = await pg.text_content('#padHotkeyHint')
    check('пока лаунчер запущен' in hint and 'трей' in hint and 'XInput' in hint, f'подсказка: {hint!r}')
    await pg.evaluate('window.__padDelay=300')
    await pg.click('#sPadHotkey'); await pg.wait_for_timeout(60)
    check(await pg.is_disabled('#sPadHotkey'), 'на время запроса заблокирован')
    await pg.wait_for_timeout(400)
    check(await pg.evaluate('window.__padCalls') == [{'enabled': False}], 'аргументы setPadHotkey')
    check(not await pg.is_checked('#sPadHotkey') and not await pg.is_disabled('#sPadHotkey'), 'выключен')
    check(await pg.evaluate('window.__saved') == [], 'save-settings не вызывается')
    await pg.evaluate('window.__padDelay=0; window.__padFail=true')
    await pg.click('#sPadHotkey'); await pg.wait_for_timeout(120)
    check(not await pg.is_checked('#sPadHotkey'), 'при ошибке состояние прежнее')
    t = await pg.text_content('#toast')
    check('нет доступа' in t and 'Error invoking' not in t, f'тост: {t!r}')

async def t_pad_hotkey_unavailable(b, errs):
    pg = await page(b, errs, [], pre='window.__padInit={available:false};' + PAD_PRE)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    check(await pg.is_disabled('#sPadHotkey') and not await pg.is_checked('#sPadHotkey'), 'недоступно: переключатель неактивен')
    check(await pg.text_content('#padHotkeyHint') == 'Недоступно на этом компьютере', 'текст недоступности')

async def t_pad_hotkey_without_ipc(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    check(await pg.is_hidden('#padHotkeyBlock'), 'без IPC переключатель скрыт')

async def t_pad_hotkey_null_and_save(b, errs):
    # выключено при старте: XInput ещё не загружали (available=null); после включения загрузка не удалась
    pg = await page(b, errs, [], pre='window.__padInit={enabled:false,available:null};' + PAD_PRE)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    check(not await pg.is_disabled('#sPadHotkey') and not await pg.is_checked('#sPadHotkey'), 'null: можно включить')
    await pg.click('#sPadHotkey'); await pg.wait_for_timeout(120)
    check(await pg.is_checked('#sPadHotkey'), 'включился')
    await pg.click('#btnSaveSettings'); await pg.wait_for_timeout(200)
    saved = await pg.evaluate('window.__saved')
    check(len(saved) == 1 and 'padHotkey' not in str(saved), f'save-settings без padHotkey: {saved}')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    check(await pg.is_checked('#sPadHotkey'), 'после «Сохранить» и повторного открытия включён')

async def t_pad_hotkey_becomes_unavailable(b, errs):
    pg = await page(b, errs, [], pre='window.__padInit={enabled:false,available:null};' + PAD_PRE)
    await pg.evaluate("void (window.api.setPadHotkey=async r=>({enabled:r.enabled,available:false}))")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    await pg.click('#sPadHotkey'); await pg.wait_for_timeout(120)
    check(await pg.is_disabled('#sPadHotkey') and not await pg.is_checked('#sPadHotkey'), 'стал неактивен')
    check(await pg.text_content('#padHotkeyHint') == 'Недоступно на этом компьютере', 'текст')

async def t_pad_hotkey_toast_and_get_fail(b, errs):
    pg = await page(b, errs, [], pre=PAD_PRE)
    await pg.evaluate("window.__padFail=true")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    await pg.click('#sPadHotkey'); await pg.wait_for_timeout(120)
    top = await pg.evaluate("(()=>{const t=document.querySelector('#toast'),r=t.getBoundingClientRect();t.style.pointerEvents='auto';return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===t})()")
    check(top, 'тост ошибки перекрыт диалогом')
    await pg.close()
    pg = await page(b, errs, [], pre=PAD_PRE)
    await pg.evaluate("void (window.api.getPadHotkey=async()=>{throw new Error('x')})")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(120)
    check(await pg.is_disabled('#sPadHotkey') and not await pg.is_checked('#sPadHotkey'), 'ошибка get: неактивен')

async def t_messengers(b, errs):
    plats = ['steam', 'gog', 'ubisoft', 'ea', 'battlenet', 'xbox', 'amazon', 'rockstar', 'pc']
    extra = [{'platform': p, 'id': 'm', 'title': p, 'installed': True, 'owned': True} for p in plats]
    for vp in [(1280, 820), (860, 560)]:
        pg = await page(b, errs, [], vp, extra=extra)
        names = await pg.evaluate("[...document.querySelectorAll('#messengers button')].map(b=>b.textContent)")
        check(names == ['Discord', 'Telegram', 'WhatsApp'], f'кнопки: {names}')
        for i, mid in enumerate(['discord', 'telegram', 'whatsapp']):
            await pg.focus(f'[data-messenger={mid}]'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(50)
            check(await pg.evaluate('window.__msg.at(-1)') == mid, f'клавиатура: {mid}')
        await pg.click('#btnSettings', trial=True)  # нижние кнопки достижимы (прокруткой)
        check(await pg.evaluate("[...document.querySelectorAll('.sidebar button')].filter(b=>b.offsetParent).every(b=>{b.scrollIntoView({block:'nearest'}); const r=b.getBoundingClientRect(); return r.height>20 && r.top>=0 && r.bottom<=innerHeight+1})"), f'{vp}: кнопка боковой панели недоступна')
        await pg.evaluate("window.__msgRes={ok:true,target:'web'}")
        await pg.click('[data-messenger=telegram]'); await pg.wait_for_timeout(100)
        check(await pg.text_content('#toast') == 'Telegram не установлен, открываю в браузере', await pg.text_content('#toast'))
        await pg.close()
    pg = await page(b, errs, [], (1280, 820))  # короткий список платформ: без пустоты и прокрутки
    check(await pg.evaluate("(()=>{const n=document.querySelector('#platformFilters'); return n.children.length<4 && getComputedStyle(n).overflowY==='visible' && getComputedStyle(n).minHeight!=='118px'})()"), 'короткий список платформ')
    await pg.close()

TESTS = [('24', 'Связь: три кнопки, клавиатура, сообщение о веб-версии, низкое окно', t_messengers),
 ('23', 'Start на геймпаде: available=null, «Сохранить» не сбрасывает', t_pad_hotkey_null_and_save),
 ('23b', 'Start на геймпаде: стал недоступен при включении', t_pad_hotkey_becomes_unavailable),
 ('23c', 'Start на геймпаде: тост виден поверх диалога, сбой get', t_pad_hotkey_toast_and_get_fail),
 ('22', 'Start на геймпаде: состояние, переключение, ошибка', t_pad_hotkey),
 ('22b', 'Start на геймпаде: недоступно на этом компьютере', t_pad_hotkey_unavailable),
 ('22c', 'Start на геймпаде: без методов preload блок скрыт', t_pad_hotkey_without_ipc),
 ('1', 'Загрузка списка папок в textarea', t_load), ('2', 'Пустой список сохраняется и запускает скан', t_empty),
 ('3', 'Сохранение: CRLF, кириллица, пробелы; повторное открытие', t_save_ok), ('4', 'Ошибка валидации: окно открыто, тост без префикса IPC, текст сохранён', t_reject),
 ('5', 'HTML в пути не исполняется', t_xss), ('6', '20 папок ок, 21 — отказ с сообщением', t_many), ('7', 'Вёрстка блока на узких окнах', t_layout),
 ('8', 'Установленная игра без launch: карточка есть, кнопки «Играть» нет', t_cards),
 ('9', 'Кнопка «Запустить напрямую (exe)» на экране игры', t_fallback),
 ('10', 'Автозапуск: один переключатель, аргументы setAutostart', t_autostart),
 ('11', 'Автозапуск: подсказка portable, откат при ошибке', t_autostart_portable_err),
 ('11b', 'Автозапуск: система не применила — тост', t_autostart_not_applied),
 ('11d', 'Автозапуск: ответ blockedBySystem — подсказка и тост', t_autostart_blocked_response),
 ('11e', 'Автозапуск: retargeted — тост один раз', t_autostart_retargeted),
 ('12', 'Автозапуск: блокировка системой (AC-67)', t_autostart_blocked_memory),
 ('13', 'Автозапуск: блокировка переключателя на время вызова', t_autostart_busy),
 ('14', 'Нет элементов обновлений и «свёрнутым» (AC-33)', t_no_updates),
 ('15', 'О программе: версия, «Страница релизов» (AC-34)', t_about),
 ('15b', 'О программе: без новых методов preload не падает', t_about_without_ipc),
 ('16', 'Пометка Windows: статус, «Снять пометку» (AC-56)', t_unblock),
 ('16b', 'Пометка Windows: ошибки, XSS, повтор', t_unblock_errors),
 ('17', 'Пометка Windows: блок скрыт при supported:false, статус «Пометки нет»', t_unblock_hidden),
 ('19', 'Поиск: поле type=text, подсветка', t_search_field),
 ('20', 'Жанры: без IPC блок настроек скрыт', t_genre_block_hidden_without_ipc),
 ('21', 'Жанры: блок настроек с IPC, выключатель, пустой кеш', t_genre_block_with_ipc)]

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
