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
window.__saved=[]; window.__scans=0; window.__auto={enabled:false,hidden:false,supported:true,portable:window.__portable||false}; window.__autoCalls=[]; window.__updCalls=[]; window.__updCb=null;
window.__upd=Object.assign({state:'idle',version:null,percent:null,message:null,supported:true,reason:null,currentVersion:'0.1.0',autoUpdate:true},window.__updInit||{});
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
 setAutostart: async r=>{ window.__autoCalls.push(r); if(window.__autoFail) throw new Error("Error invoking remote method 'set-autostart': Error: нет доступа"); if(window.__autoIgnore) return {...window.__auto}; if(window.__autoBlock){ window.__auto={...window.__auto,enabled:false,hidden:false,blockedBySystem:true}; return {...window.__auto}; } window.__auto={...window.__auto,enabled:r.enabled,hidden:r.enabled&&r.hidden&&!window.__hiddenFail}; return {...window.__auto}; },
 getUpdateState: async()=>({...window.__upd}),
 checkForUpdates: async()=>{ window.__updCalls.push('check'); if(window.__updFail) throw new Error("Error invoking remote method 'check-for-updates': Error: Запрос отклонён"); window.__upd={...window.__upd,state:'not-available',manual:true,message:window.__updMsg||null}; if(window.__updCb) window.__updCb({state:'not-available',version:null,percent:null,message:window.__updMsg||null,manual:true}); return {...window.__upd}; },
 installUpdate: async()=>{ window.__updCalls.push('install'); return true; },
 setAutoUpdate: async r=>{ window.__updCalls.push(['auto',r]); window.__upd={...window.__upd,autoUpdate:r.enabled}; return {...window.__upd}; },
 onUpdateStatus: cb=>{ window.__updCb=cb; },
 epicLogin:async()=>({}), epicLogout:async()=>({}), run: async(a)=>{window.__ran=(window.__ran||[]).concat([a]);return true}, openHelp:async()=>true,
 onLeaveFullScreen:()=>{}, setFullScreen:async()=>true, startInBigPicture:()=>false, onProgress:()=>{} };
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
    pg = await page(b, errs, [], pre='window.__auto0=1;')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    check(await pg.is_visible('#sAutostart') and not await pg.is_checked('#sAutostart'), 'переключатель должен быть выключен')
    check(await pg.is_disabled('#sAutostartHidden'), 'вложенный должен быть неактивен при выключенном автозапуске')
    check(await pg.is_hidden('#autostartPortable'), 'подсказка portable не нужна в установленной версии')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': True, 'hidden': False}, 'вкл: аргументы')
    check(await pg.is_enabled('#sAutostartHidden') and not await pg.is_checked('#sAutostartHidden'), 'вложенный должен стать активным')
    await pg.click('#sAutostartHidden'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': True, 'hidden': True}, 'свёрнутым: аргументы')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': False, 'hidden': False}, 'выкл: аргументы')
    check(await pg.is_disabled('#sAutostartHidden') and not await pg.is_checked('#sAutostartHidden'), 'вложенный снова неактивен и снят')
    # состояние берётся из системы при открытии настроек
    await pg.evaluate("window.__auto={enabled:true,hidden:true,supported:true,portable:false}")
    await pg.keyboard.press('Escape'); await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.is_checked('#sAutostart') and await pg.is_checked('#sAutostartHidden'), 'состояние из системы не подтянулось')

async def t_autostart_blocked_memory(b, errs):
    pg = await page(b, errs, [], pre='window.__auto0=1;')
    await pg.evaluate("window.__auto={enabled:false,hidden:false,supported:true,portable:false,blockedBySystem:true}")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(not await pg.is_checked('#sAutostart'), 'заблокированный системой автозапуск показывается выключенным')
    check('Диспетчере задач' in await pg.text_content('#autostartHint'), 'подсказка про Диспетчер задач')
    await pg.evaluate("window.__auto.blockedBySystem=false")
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    await pg.click('#sAutostartHidden'); await pg.wait_for_timeout(150)
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)   # выкл
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)   # снова вкл — подставляется последний выбор
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': True, 'hidden': True}, 'последний выбор «свёрнутым» должен подставиться')
    check('Диспетчере' not in await pg.text_content('#autostartHint'), 'подсказка исчезает')

async def t_autostart_busy(b, errs):
    pg = await page(b, errs, [], pre='window.__auto0=1;')
    await pg.evaluate("const o=window.api.setAutostart; window.api.setAutostart=async q=>{await new Promise(f=>setTimeout(f,300)); return o(q)}; 0")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.click('#sAutostart'); await pg.wait_for_timeout(50)
    check(await pg.is_disabled('#sAutostart') and await pg.is_disabled('#sAutostartHidden'), 'переключатели блокируются на время вызова')
    await pg.wait_for_timeout(400)
    check(await pg.is_enabled('#sAutostart') and await pg.is_checked('#sAutostart'), 'после вызова разблокированы')
    check(await pg.evaluate('window.__autoCalls.length') == 1, 'один вызов')

async def t_autostart_portable_err(b, errs):
    pg = await page(b, errs, [], pre='window.__portable=true;')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    check(await pg.is_visible('#autostartPortable') and 'расположению' in await pg.text_content('#autostartPortable'), 'подсказка portable')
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


async def t_autostart_enable_flows(b, errs):
    pg = await page(b, errs, [], pre='window.__auto0=1;')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.click('#sAutostart'); await pg.wait_for_timeout(200)
    check(await pg.is_checked('#sAutostart'), 'включение: переключатель вкл')
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': True, 'hidden': False}, 'включение: аргументы')
    await pg.keyboard.press('Escape'); await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.is_checked('#sAutostart'), 'после переоткрытия переключатель держится')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(200)
    check(not await pg.is_checked('#sAutostart'), 'выключение: переключатель выкл')
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': False, 'hidden': False}, 'выключение: аргументы')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    await pg.click('#sAutostartHidden'); await pg.wait_for_timeout(200)
    check(await pg.is_checked('#sAutostart') and await pg.is_checked('#sAutostartHidden'), 'свёрнутым: оба вкл')
    check(await pg.evaluate('window.__autoCalls.at(-1)') == {'enabled': True, 'hidden': True}, 'свёрнутым: аргументы')
    # main ответил enabled:false -> переключатели выкл, выбор не запоминается
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    await pg.evaluate('window.__autoIgnore=true; localStorage.removeItem("autostartHidden")')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(200)
    check(not await pg.is_checked('#sAutostart') and await pg.is_disabled('#sAutostartHidden'), 'ответ enabled:false: переключатели выкл')
    check(await pg.evaluate('localStorage.getItem("autostartHidden")') is None, 'неприменённый выбор не запоминается')


async def t_autostart_blocked_response(b, errs):
    pg = await page(b, errs, [], pre='window.__auto0=1;')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.evaluate('window.__autoBlock=true')
    await pg.click('#sAutostart'); await pg.wait_for_timeout(200)
    check(not await pg.is_checked('#sAutostart'), 'blockedBySystem: переключатель выкл')
    check('Диспетчере задач' in await pg.text_content('#autostartHint'), 'blockedBySystem: подсказка')
    t = await pg.text_content('#toast'); cls = await pg.get_attribute('#toast', 'class')
    check('Диспетчере задач' in t and 'err' in cls, f'blockedBySystem: тост {t!r}')
    check('Не удалось включить' not in t, 'общий тост не перекрывает причину')


async def t_autostart_hidden_not_applied(b, errs):
    pg = await page(b, errs, [], pre='window.__auto0=1;')
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.click('#sAutostart'); await pg.wait_for_timeout(150)
    await pg.evaluate('window.__hiddenFail=true')
    await pg.click('#sAutostartHidden'); await pg.wait_for_timeout(200)
    check(await pg.is_checked('#sAutostart') and not await pg.is_checked('#sAutostartHidden'), 'hidden:false в ответе: «свёрнутым» не отмечен')
    t = await pg.text_content('#toast'); cls = await pg.get_attribute('#toast', 'class')
    check('свёрнутым' in t and 'err' in cls, f'тост о неудаче «свёрнутым»: {t!r}')
    # применилось — флажок держится после переоткрытия настроек (значение из main)
    await pg.evaluate('window.__hiddenFail=false')
    await pg.click('#sAutostartHidden'); await pg.wait_for_timeout(200)
    await pg.keyboard.press('Escape'); await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check(await pg.is_checked('#sAutostartHidden'), '«свёрнутым» держится после переоткрытия')


async def t_update_block(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    check('0.1.0' in await pg.text_content('#uVersion'), 'текущая версия')
    check(await pg.is_checked('#sAutoUpdate'), 'автопроверка по умолчанию включена')
    check(await pg.is_visible('#btnCheckUpdate') and await pg.is_hidden('#btnInstallUpdate') and await pg.is_hidden('#uUnsupported'), 'кнопки в исходном состоянии')
    await pg.click('#btnCheckUpdate'); await pg.wait_for_timeout(150)
    check(await pg.evaluate('window.__updCalls.at(-1)') == 'check', 'checkForUpdates не вызван')
    check('последняя версия' in await pg.text_content('#uStatus'), f'статус: {await pg.text_content("#uStatus")!r}')
    check('последняя версия' in await pg.text_content('#toast'), 'ручная проверка — тост')
    await pg.click('#sAutoUpdate'); await pg.wait_for_timeout(100)
    check(await pg.evaluate('window.__updCalls.at(-1)') == ['auto', {'enabled': False}], 'setAutoUpdate(false)')
    check(not await pg.is_checked('#sAutoUpdate'), 'переключатель должен выключиться')

async def t_update_statuses(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    async def push(st):
        await pg.evaluate('(s)=>window.__updCb(s)', st); await pg.wait_for_timeout(60)
        return await pg.text_content('#uStatus')
    t = await push({'state': 'checking'}); check('Проверяю' in t, t)
    check(await pg.is_disabled('#btnCheckUpdate'), 'кнопка проверки заблокирована во время проверки')
    t = await push({'state': 'available', 'version': '0.2.0'}); check('0.2.0' in t and 'Доступна' in t, t)
    t = await push({'state': 'downloading', 'version': '0.2.0', 'percent': 37}); check('37%' in t and '0.2.0' in t, t)
    check(await pg.is_hidden('#btnInstallUpdate'), 'кнопка установки скрыта до загрузки')
    check(await pg.is_hidden('#btnUpdateBadge'), 'бейдж скрыт до загрузки')
    t = await push({'state': 'downloaded', 'version': '0.2.0', 'percent': 100}); check('0.2.0' in t and 'загружена' in t, t)
    check(await pg.is_visible('#btnInstallUpdate') and await pg.is_hidden('#btnCheckUpdate'), 'кнопка «Перезапустить и обновить»')
    check('0.2.0' in await pg.text_content('#toast') and 'готово' in await pg.text_content('#toast'), 'тост о готовом обновлении')
    check(await pg.is_visible('#btnUpdateBadge') and 'готово' in await pg.text_content('#btnUpdateBadge'), 'бейдж в боковой панели')
    await pg.click('#btnInstallUpdate'); await pg.wait_for_timeout(80)
    check(await pg.evaluate('window.__updCalls.at(-1)') == 'install', 'installUpdate не вызван (кнопка)')
    await pg.keyboard.press('Escape'); await pg.click('#btnUpdateBadge'); await pg.wait_for_timeout(80)
    check(await pg.evaluate('window.__updCalls.filter(x=>x=="install").length') == 2, 'installUpdate не вызван (бейдж)')

async def t_update_error_toast(b, errs):
    pg = await page(b, errs, [])
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.evaluate("document.getElementById('toast').className='toast hidden'")  # тост «Найдено игр» от стартового скана
    await pg.evaluate("window.__updCb({state:'error',message:'Нет связи с GitHub.',manual:false})"); await pg.wait_for_timeout(60)
    check('Нет связи' in await pg.text_content('#uStatus'), 'фоновая ошибка видна в строке статуса')
    check('hidden' in await pg.get_attribute('#toast', 'class'), 'фоновая ошибка не должна показывать тост')
    await pg.evaluate("window.__updCb({state:'error',message:'Нет связи с GitHub.',manual:true})"); await pg.wait_for_timeout(60)
    cls = await pg.get_attribute('#toast', 'class')
    check('err' in cls and 'hidden' not in cls and 'Нет связи' in await pg.text_content('#toast'), 'ручная ошибка — тост')
    # нет релизов: not-available с текстом — обычный тост (не err) при ручной, тихо в фоне
    await pg.evaluate("document.getElementById('toast').className='toast hidden'")
    await pg.evaluate("window.__updCb({state:'not-available',message:'Пока нет опубликованных версий',manual:false})"); await pg.wait_for_timeout(60)
    check('Пока нет опубликованных версий' in await pg.text_content('#uStatus'), f'статус «нет релизов»: {await pg.text_content("#uStatus")!r}')
    check('hidden' in await pg.get_attribute('#toast', 'class'), 'фон: тоста нет')
    await pg.evaluate("window.__updCb({state:'not-available',message:'Пока нет опубликованных версий',manual:true})"); await pg.wait_for_timeout(60)
    cls = await pg.get_attribute('#toast', 'class')
    check('err' not in cls.split() and 'hidden' not in cls and 'Пока нет опубликованных версий' in await pg.text_content('#toast'), f'ручная: обычный тост ({cls!r})')
    await pg.evaluate("window.__updFail=true"); await pg.click('#btnCheckUpdate'); await pg.wait_for_timeout(100)
    t = await pg.text_content('#toast'); check('Запрос отклонён' in t and 'Error invoking' not in t, f'тост IPC-ошибки: {t!r}')

async def t_update_no_releases(b, errs):
    NR = 'Пока нет опубликованных версий'
    pg = await page(b, errs, [], pre="window.__updMsg='%s';" % NR)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    await pg.evaluate("document.getElementById('toast').className='toast hidden'")
    # ручная проверка кнопкой: статус «нет версий», тост обычный (не err), кнопка снова доступна
    await pg.click('#btnCheckUpdate'); await pg.wait_for_timeout(150)
    cls = (await pg.get_attribute('#toast', 'class')).split()
    check(await pg.text_content('#uStatus') == NR, f'статус: {await pg.text_content("#uStatus")!r}')
    check('err' not in cls and 'hidden' not in cls and NR in await pg.text_content('#toast'), f'тост обычный: {cls}')
    check(await pg.is_enabled('#btnCheckUpdate') and await pg.is_visible('#btnCheckUpdate'), 'кнопка проверки доступна')
    check(await pg.is_hidden('#btnInstallUpdate') and await pg.is_hidden('#btnUpdateBadge'), 'кнопок установки нет')
    # красный тост нигде не появлялся в течение серии событий
    await pg.evaluate("document.getElementById('toast').className='toast hidden'")
    for manual in ('false', 'false', 'false'):
        await pg.evaluate("window.__updCb({state:'checking',manual:%s})" % manual)
        await pg.evaluate("window.__updCb({state:'not-available',message:'%s',manual:%s})" % (NR, manual)); await pg.wait_for_timeout(40)
    check('hidden' in await pg.get_attribute('#toast', 'class'), 'фон: серия «нет версий» — тоста нет')
    check(await pg.text_content('#uStatus') == NR, 'фон: статус остаётся')
    # релиз появился: статус переходит, старый текст не остаётся
    await pg.evaluate("window.__updCb({state:'available',version:'0.2.0'})"); await pg.wait_for_timeout(40)
    t = await pg.text_content('#uStatus'); check('0.2.0' in t and 'нет опубликованных' not in t, f'available: {t!r}')
    check(await pg.is_disabled('#btnCheckUpdate'), 'кнопка заблокирована на загрузке')
    await pg.evaluate("window.__updCb({state:'downloading',version:'0.2.0',percent:30})"); await pg.wait_for_timeout(40)
    check('30%' in await pg.text_content('#uStatus'), 'downloading')
    await pg.evaluate("window.__updCb({state:'downloaded',version:'0.2.0',percent:100})"); await pg.wait_for_timeout(40)
    check(await pg.is_visible('#btnInstallUpdate') and await pg.is_visible('#btnUpdateBadge'), 'кнопка и бейдж после загрузки')
    check('err' not in (await pg.get_attribute('#toast', 'class')).split(), 'тост о готовности не красный')
    # пустое/длинное/HTML-сообщение об ошибке не ломает вёрстку и не исполняется
    await pg.evaluate("window.__updCb({state:'error',message:'<img src=x onerror=window.__xss=1>'+'я'.repeat(500),manual:false})"); await pg.wait_for_timeout(60)
    check(await pg.evaluate('window.__xss') is None, 'HTML в статусе не исполняется')
    await pg.evaluate("window.__updCb({state:'error',message:null,manual:true})"); await pg.wait_for_timeout(60)
    check('Не удалось проверить обновления' in await pg.text_content('#uStatus'), 'error без message — русский текст по умолчанию')

async def t_update_unsupported(b, errs):
    for reason, word in (('portable', 'Портативная'), ('dev', 'разработки')):
        pg = await page(b, errs, [], pre="window.__updInit={state:'unsupported',supported:false,reason:'%s',message:'x'};" % reason)
        await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
        check(await pg.is_visible('#uUnsupported') and 'GameLauncher-Setup' in await pg.text_content('#uUnsupported'), 'пояснение про установщик')
        check(word in await pg.text_content('#uStatus'), f'{reason}: {await pg.text_content("#uStatus")!r}')
        check(await pg.is_hidden('#btnCheckUpdate') and await pg.is_hidden('#uAutoRow') and await pg.is_hidden('#btnInstallUpdate'), 'элементы управления скрыты')
        check('0.1.0' in await pg.text_content('#uVersion'), 'версия всё равно видна')
        await pg.close()

async def t_update_startup_downloaded(b, errs):
    pg = await page(b, errs, [], pre="window.__updInit={state:'downloaded',version:'0.3.0'};")
    check(await pg.is_visible('#btnUpdateBadge') and '0.3.0' in await pg.text_content('#btnUpdateBadge'), 'бейдж при старте с готовым обновлением')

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

TESTS = [('1', 'Загрузка списка папок в textarea', t_load), ('2', 'Пустой список сохраняется и запускает скан', t_empty),
 ('3', 'Сохранение: CRLF, кириллица, пробелы; повторное открытие', t_save_ok), ('4', 'Ошибка валидации: окно открыто, тост без префикса IPC, текст сохранён', t_reject),
 ('5', 'HTML в пути не исполняется', t_xss), ('6', '20 папок ок, 21 — отказ с сообщением', t_many), ('7', 'Вёрстка блока на узких окнах', t_layout),
 ('8', 'Установленная игра без launch: карточка есть, кнопки «Играть» нет', t_cards),
 ('9', 'Кнопка «Запустить напрямую (exe)» на экране игры', t_fallback),
 ('10', 'Автозапуск: переключатели, вложенный, аргументы setAutostart', t_autostart),
 ('11', 'Автозапуск: подсказка portable, откат при ошибке', t_autostart_portable_err),
 ('11b', 'Автозапуск: система не применила — тост', t_autostart_not_applied),
 ('11c', 'Автозапуск: вкл/выкл/свёрнутым/enabled:false', t_autostart_enable_flows),
 ('11d', 'Автозапуск: ответ blockedBySystem — подсказка и тост', t_autostart_blocked_response),
 ('11e', 'Автозапуск: «свёрнутым» не применилось — тост, держится после переоткрытия', t_autostart_hidden_not_applied),
 ('12', 'Автозапуск: блокировка системой, запоминание «свёрнутым»', t_autostart_blocked_memory),
 ('13', 'Автозапуск: блокировка переключателей на время вызова', t_autostart_busy),
 ('14', 'Обновления: версия, переключатель, ручная проверка', t_update_block),
 ('15', 'Обновления: статусы, кнопка и бейдж «Перезапустить и обновить»', t_update_statuses),
 ('16', 'Обновления: ошибки (тост только при ручной проверке)', t_update_error_toast),
 ('16b', 'Обновления: нет опубликованных версий — статус, без красного тоста, переход к available', t_update_no_releases),
 ('17', 'Обновления: portable/dev — пояснение, без кнопок', t_update_unsupported),
 ('18', 'Обновления: бейдж при старте с загруженным обновлением', t_update_startup_downloaded),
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
