#!/usr/bin/env python3
"""UI-тест удаления игр и экрана «Память» (docs/specs/uninstall-storage.md), Playwright + Chrome, заглушка window.api.
Запуск: python3 test/ui_storage.py   (ONLY=1,2 - выборочно; SHOTS=папка - снимки; код возврата != 0 при падении)"""
import asyncio, json, os, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
GB = 1024 ** 3

def mk(platform, gid, title, size=0, drive='C', **kw):
    d = dict(platform=platform, id=gid, title=title, installed=True, owned=True, launch={'type': 'url', 'url': 'x'},
             installPath=f'{drive}:\\Games\\{title}', size=int(size * GB) or None)
    d.update(kw); return d

LIB = [
    mk('steam', '1', 'Alpha', 70), mk('epic', '2', 'Bravo', 40, 'D'), mk('pc', 'd1', 'Charlie', 10, 'D', pc={'manual': False}),
    mk('gog', '3', 'Delta'), mk('steam', '9', 'Zulu', installed=False, launch=None, installPath=None),
]

MOCK = r"""
window.__pad={buttons:Array.from({length:17},()=>({pressed:false,value:0})),axes:[0,0,0,0],id:'Xbox Controller',mapping:'standard',connected:true};
navigator.getGamepads=()=>[window.__pad]; document.hasFocus=()=>true;
window.__lib=__GAMES__; window.__calls=[];
window.__mode={planDelay:0, result:null, resultDelay:0, storage:'ok', drivesError:null, scanning:false, states:{}};
const lib=()=>({games:window.__lib.map(g=>({...g})),notes:[],scannedAt:Date.now()});
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const key=(g)=>g.platform+':'+g.id;
const GB=1024**3;
window.__state=()=>{
  const games=window.__lib.filter(g=>g.installed).map(g=>{ const s=window.__mode.states[key(g)]||{}; return {key:key(g),title:g.title,platform:g.platform,
    drive:(g.installPath||'').slice(0,2)||null, size:g.size||null, state:g.size?'known':'unknown', ...s}; })
    .sort((a,b)=>(b.size||0)-(a.size||0)||a.title.localeCompare(b.title,'ru'));
  const sum=(d)=>games.filter(x=>x.drive===d).reduce((s,x)=>s+(x.size||0),0);
  return {drives:window.__mode.drivesError?[]:[{id:'C:',label:'Windows',total:476*GB,free:88*GB,games:sum('C:'),other:388*GB-sum('C:')},
    {id:'D:',label:'Data',total:931*GB,free:402*GB,games:sum('D:'),other:529*GB-sum('D:')}],
    drivesError:window.__mode.drivesError, games, total:games.reduce((s,x)=>s+(x.size||0),0), scanning:window.__mode.scanning};
};
const PLAN={
 steam:t=>({method:'steam',title:'Удалить игру?',text:`Откроется Steam и попросит подтвердить удаление «${t}».`,confirm:'Удалить в Steam'}),
 epic:t=>({method:'epic',title:'Удалить игру через Epic?',text:`Лаунчер не может удалить игру Epic сам. Откроется библиотека Epic Games Launcher: найдите «${t}», нажмите «⋯» и выберите «Удалить».`,confirm:'Открыть Epic Games Launcher'}),
 gog:t=>({method:'installer',title:'Удалить игру?',text:`Запустится программа удаления «${t}». Windows может спросить разрешение.`,confirm:'Запустить удаление'}),
 pc:(t,p)=>({method:'trash',title:'Удалить игру?',text:`Папка «${p}» со всем содержимым, включая сохранения внутри неё, переместится в Корзину. Место на диске освободится, когда вы очистите Корзину.`,confirm:'Переместить в Корзину'}),
 manual:()=>({method:'unavailable',title:'Отсюда удалить нельзя',text:'Игра добавлена вручную, и лаунчер не знает, какие файлы к ней относятся. Удалите её сами через папку.',confirm:null}),
};
window.api={getState:async()=>({library:lib(),settings:{steamApiKeySet:false,steamId:'',epicUser:null,extraGameDirs:[]}}),
 scan:async()=>lib(), saveSettings:async s=>s, run:async(r)=>{window.__calls.push(['run',r.kind]);return {ok:true}}, onProgress:()=>{}, setFullScreen:async()=>true,
 onGameState:cb=>{window.__gs=cb}, onLibraryUpdated:cb=>{window.__cbLib=cb},
 getUninstallPlan:async({key:k})=>{ window.__calls.push(['plan',k]); await wait(window.__mode.planDelay); const g=window.__lib.find(x=>key(x)===k);
   if(window.__mode.planError) return {ok:false,code:'RUNNING',message:window.__mode.planError};
   const p=PLAN[g.pc&&g.pc.manual?'manual':g.platform](g.title,g.installPath); return {ok:true,...p,...(p.confirm?{token:'t'+window.__calls.length}:{})}; },
 uninstallGame:async({key:k,token})=>{ window.__calls.push(['uninstall',k,token]); await wait(window.__mode.resultDelay); return window.__mode.result||{ok:true,method:'trash',message:'Готово: '+k}; },
 getStorage:async()=>{ window.__calls.push(['storage']); if(window.__mode.storage==='hang') return new Promise(()=>{}); if(window.__mode.storage==='fail') throw new Error('x'); return window.__state(); },
 stopStorage:async()=>{window.__calls.push(['stop']);return true}, onStorage:cb=>{window.__cbSt=cb} };
"""

def check(c, m):
    if not c: raise AssertionError(m)

async def page(b, errs, bp=False, games=LIB, vp=(1280, 800), pre='', scale=1):
    pg = await b.new_page(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=scale)
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script(MOCK.replace('__GAMES__', json.dumps(games)) + pre)
    await pg.goto(URL)
    await pg.wait_for_timeout(500)
    if not bp: await pg.evaluate('bpExit()')
    return pg

A, B, START, UP, DOWN, LT, RT = 0, 1, 9, 12, 13, 6, 7

async def pad(pg, i):
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=true'); await pg.wait_for_timeout(60)
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=false'); await pg.wait_for_timeout(60)

texts = lambda pg, sel: pg.evaluate(f"[...document.querySelectorAll({json.dumps(sel)})].map(e=>e.textContent.trim().replace(/\\s+/g,' '))")
card = lambda key: f'#grid .card[data-key="{key}"]'
toast = lambda pg: pg.evaluate("(t=>t.classList.contains('hidden')?['',false]:[t.textContent,t.classList.contains('err')])(document.querySelector('#toast'))")
focused = lambda pg: pg.evaluate("document.activeElement.textContent.trim().replace(/\\s+/g,' ')")
row = lambda pg: pg.evaluate("(document.activeElement.closest('#stList li')||{dataset:{}}).dataset.key || document.activeElement.className")
calls = lambda pg, n: pg.evaluate(f"window.__calls.filter(c=>c[0]==='{n}').length")
bpfoc = lambda pg: pg.evaluate("[...document.querySelectorAll('#bpPc .focused')].map(e=>e.dataset.id||e.textContent.trim())")
bptext = lambda pg: pg.evaluate("document.querySelector('#bpPcText').textContent")
setlib = lambda pg, expr: pg.evaluate(f"(()=>{{window.__lib={expr}; window.__cbLib({{games:window.__lib.map(g=>({{...g}})),notes:[],scannedAt:2}})}})()")
hints = lambda pg: texts(pg, '#bpHints .bp-hint')

async def bp_detail(pg, key):
    await pg.evaluate(f"bp.tab=bpTabs().findIndex(t=>t.id==='all'); bpRender(); bpOpenDetail(state.games.find(g=>keyOf(g)==='{key}'))")

async def bp_to_action(pg, label):
    for _ in range(10):
        if await pg.text_content('.bp-d-actions .focused') == label: return
        await pad(pg, DOWN)
    raise AssertionError(f'нет кнопки {label}')

async def bp_storage(pg):
    await pad(pg, START)
    for _ in range(12):
        if (await pg.text_content('.bp-menu-list .focused')) == 'Память': break
        await pad(pg, DOWN)
    await pad(pg, A)

async def t_buttons(b, errs):  # AC-1
    pg = await page(b, errs)
    await pg.click(card('steam:1'))
    t = await texts(pg, '#dActions button')
    check(t[-1] == 'Удалить игру' and t[-2] == 'Скрыть' and await focused(pg) == '▶ Играть', f'обычный: {t}')
    check(await pg.locator('#dActions .act-sep + [data-act=uninstall]').count() == 1, 'нет разделителя')
    await pg.keyboard.press('Escape'); await pg.click(card('steam:9'))
    check('Удалить игру' not in await texts(pg, '#dActions button'), 'у неустановленной есть кнопка')
    await pg.context.close()
    pg = await page(b, errs, bp=True)
    await bp_detail(pg, 'steam:1')
    check((await texts(pg, '.bp-d-actions button'))[-2:] == ['Удалить игру', 'Назад'], 'BP: порядок')
    await bp_detail(pg, 'steam:9')
    check('Удалить игру' not in await texts(pg, '.bp-d-actions button'), 'BP: у неустановленной есть кнопка')

async def t_confirm(b, errs):  # AC-2
    pg = await page(b, errs)
    for delay in (0, 300):
        await pg.evaluate(f'window.__mode.planDelay={delay}')
        await pg.click(card('pc:d1')); await pg.focus('#dActions [data-act=uninstall]')
        await pg.keyboard.press('Enter'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(400)
        check(await pg.is_hidden('#pcDialog') and await calls(pg, 'uninstall') == 0, 'Enter, Enter удалил игру')
        check(await focused(pg) == 'Удалить игру', f'фокус после отмены: {await focused(pg)}')
        await pg.keyboard.press('Escape')
    await pg.click(card('pc:d1')); await pg.click('#dActions [data-act=uninstall]')
    check(await pg.text_content('#stCText') == 'Проверяю, как удалить игру…' and await texts(pg, '#pcDBody button') == ['Отмена'], 'ожидание плана')
    await pg.evaluate("window.__no=document.querySelector('#pcDBody [data-no]')")
    await pg.wait_for_timeout(400)
    check(await texts(pg, '#pcDBody button') == ['Отмена', 'Переместить в Корзину'] and await pg.evaluate('document.activeElement===window.__no'), 'фокус должен остаться на том же узле «Отмена»')
    check('D:\\Games\\Charlie' in await pg.text_content('#stCText') and await pg.locator('#pcDBody .btn.danger').count() == 1, 'текст или красная кнопка')
    await pg.evaluate('window.__mode.resultDelay=300')
    await pg.click('#pcDBody [data-go]')
    check(await texts(pg, '#pcDBody button') == ['Закрыть'] and await focused(pg) == 'Закрыть' and await pg.text_content('#stCText') == 'Перемещаю в Корзину…', 'после подтверждения')
    await pg.wait_for_timeout(400)
    check(await pg.is_hidden('#pcDialog') and await calls(pg, 'uninstall') == 1 and (await toast(pg))[0] == 'Готово: pc:d1', 'успех')
    await pg.context.close()
    pg = await page(b, errs, bp=True)
    for delay in (0, 300):
        await pg.evaluate(f'window.__mode.planDelay={delay}')
        await bp_detail(pg, 'gog:3'); await bp_to_action(pg, 'Удалить игру')
        await pad(pg, A); await pad(pg, A); await pg.wait_for_timeout(400)
        check(await pg.is_hidden('#bpPc') and await calls(pg, 'uninstall') == 0, 'BP: двойное A удалило игру')
    await pg.evaluate('window.__mode.planDelay=0; window.__mode.resultDelay=800')
    await pad(pg, A)
    check(await texts(pg, '#bpPcList button') == ['Отмена', 'Запустить удаление'] and await bpfoc(pg) == ['Отмена'], f"BP: кнопки {await texts(pg, '#bpPcList button')} {await bpfoc(pg)}")
    check((await bptext(pg)).endswith('Дальше понадобится мышь.'), 'BP: нет фразы про мышь')
    await pad(pg, DOWN); await pad(pg, A)
    check(await texts(pg, '#bpPcList button') == ['Закрыть'] and await bptext(pg) == 'Открываю…', 'BP: после подтверждения')
    await pad(pg, A); await pg.wait_for_timeout(900)
    check(await pg.is_hidden('#bpPc') and await calls(pg, 'uninstall') == 1 and (await toast(pg))[0] == 'Готово: gog:3', 'BP: второй вызов или нет тоста')

async def t_after(b, errs):  # AC-6
    pg = await page(b, errs)
    await pg.click(card('epic:2'))
    # в магазине нажали «Отмена»: игра осталась установленной
    await pg.click('#dActions [data-act=uninstall]'); await pg.click('#pcDBody [data-go]'); await pg.wait_for_timeout(80)
    await setlib(pg, 'window.__lib'); await pg.wait_for_timeout(80)
    check('Удалить игру' in await texts(pg, '#dActions button'), 'кнопка пропала')
    await pg.focus('#dActions [data-act=uninstall]')
    gone = "window.__lib.map(g=>g.id==='2'?{...g,installed:false}:g)"
    await setlib(pg, gone); await pg.wait_for_timeout(80)
    check('Не установлена' in await pg.text_content('#dBadges') and 'Удалить игру' not in await texts(pg, '#dActions button'), 'карточка Epic не обновилась')
    check(await pg.evaluate("document.activeElement===document.querySelector('#dActions button')"), 'фокус не на первой кнопке')
    await pg.keyboard.press('Escape'); await pg.click(card('pc:d1'))
    await setlib(pg, "window.__lib.filter(g=>g.id!=='d1')"); await pg.wait_for_timeout(80)
    check(await pg.is_hidden('#detail') and await pg.evaluate("document.activeElement.classList.contains('card')"), 'карточка исчезнувшей игры')
    await pg.context.close()
    pg = await page(b, errs, bp=True)
    await bp_detail(pg, 'epic:2'); await bp_to_action(pg, 'Удалить игру'); await pad(pg, A)
    await setlib(pg, gone); await pg.wait_for_timeout(120)
    check(await pg.is_hidden('#bpPc') and await pg.text_content('.bp-d-actions .focused') == await pg.text_content('.bp-d-actions button'), 'BP: подтверждение и фокус')

async def t_errors(b, errs):  # AC-7, ошибки и «удалить нельзя»
    games = LIB + [mk('pc', 'm1', 'Manual', 1, pc={'manual': True})]
    pg = await page(b, errs, games=games)
    await pg.click(card('pc:d1'))
    await pg.evaluate("window.__mode.result={ok:false,code:'CANCELLED',message:'Удаление отменено'}")
    await pg.click('#dActions [data-act=uninstall]'); await pg.click('#pcDBody [data-go]'); await pg.wait_for_timeout(80)
    check(await pg.is_hidden('#pcDialog') and await toast(pg) == ['Удаление отменено', False], f'отказ UAC: {await toast(pg)}')
    await pg.evaluate("window.__mode.result={ok:false,code:'TRASH_FAILED',message:'Не вышло <b>'}")
    await pg.click('#dActions [data-act=uninstall]'); await pg.click('#pcDBody [data-go]'); await pg.wait_for_timeout(80)
    check(await pg.is_visible('#pcDialog') and await pg.text_content('#stCText') == 'Не вышло <b>' and await texts(pg, '#pcDBody button') == ['Закрыть'], 'ошибка в окне')
    await pg.keyboard.press('Escape')
    await pg.evaluate("window.__mode.planError='Сначала закройте игру.'")
    await pg.click('#dActions [data-act=uninstall]'); await pg.wait_for_timeout(80)
    check(await pg.text_content('#stCText') == 'Сначала закройте игру.' and await texts(pg, '#pcDBody button') == ['Закрыть'], 'ошибка плана')
    await pg.keyboard.press('Escape'); await pg.keyboard.press('Escape')
    await pg.evaluate("window.__mode.planError=null")
    await pg.click(card('pc:m1')); await pg.click('#dActions [data-act=uninstall]'); await pg.wait_for_timeout(80)
    check(await texts(pg, '#pcDBody button') == ['Закрыть', 'Открыть папку'] and await focused(pg) == 'Закрыть', 'unavailable')
    await pg.click('#pcDBody [data-go]')
    check(await pg.evaluate("window.__calls.some(c=>c[0]==='run'&&c[1]==='folder')"), 'папка не открыта')

async def t_screen(b, errs):  # AC-8, AC-9
    pg = await page(b, errs)
    await pg.click('#btnStorage'); await pg.wait_for_timeout(80)
    check(await pg.text_content('#stTitle') == 'Память: место на дисках' and await focused(pg) == '✕', 'вход')
    d = await texts(pg, '#stDrives .hint')
    check(len(d) == 2 and d[0] == 'Игры 70.0 ГБ · Остальное 318.0 ГБ · Свободно 88.0 ГБ из 476.0 ГБ', f'диски: {d}')
    check(await texts(pg, '#stList .pc-name') == ['Alpha', 'Bravo', 'Charlie', 'Delta'], 'порядок')
    check(await texts(pg, '#stList .st-size') == ['70.0 ГБ', '40.0 ГБ', '10.0 ГБ', 'размер неизвестен'], 'размеры')
    check(await pg.text_content('#stTotal') == 'Установлено игр: 4, занимают 120.0 ГБ' and 'Остальном' in await pg.text_content('#stNote'), 'итог')
    check(await pg.get_attribute('#stList button', 'aria-label') == 'Удалить игру: Alpha', 'aria-label')
    # удаление первой, средней, последней и единственной
    for key, nxt in (('steam:1', 'epic:2'), ('pc:d1', 'gog:3'), ('gog:3', 'epic:2'), ('epic:2', 'close')):
        await pg.click(f'#stList li[data-key="{key}"] button'); await pg.wait_for_timeout(80)
        check(await pg.is_visible('#pcDialog'), 'нет подтверждения')
        await pg.click('#pcDBody [data-go]'); await pg.wait_for_timeout(80)
        check(await row(pg) == key, f'фокус вернулся не на ту игру: {await row(pg)}')
        plat, gid = key.split(':')
        await setlib(pg, f"window.__lib.filter(g=>!(g.platform==='{plat}'&&g.id==='{gid}'))"); await pg.wait_for_timeout(120)
        check(await row(pg) == nxt, f'после {key} фокус: {await row(pg)}, ждали {nxt}')
    check(await pg.text_content('#stTotal') == 'Установленных игр нет.' and await pg.locator('#stDrives h3').count() == 2, 'пусто')

async def t_counting(b, errs):  # AC-10
    pg = await page(b, errs)
    await pg.evaluate("window.__mode.scanning=true; window.__mode.states={'gog:3':{state:'counting',size:null}}")
    await pg.click('#btnStorage'); await pg.wait_for_timeout(80)
    check((await texts(pg, '#stList .st-size'))[-1] == 'считаем размер…' and 'осталось: 1' in await pg.text_content('#stTotal'), 'считаем')
    check(await pg.text_content('#stLive') == 'Считаем размеры игр', 'статус')
    await pg.focus('#stList li[data-key="gog:3"] button')
    await pg.evaluate("window.__lib[3].size=200*1024**3; window.__mode.states={}; window.__cbSt(window.__state())")
    check(await texts(pg, '#stList .pc-name') == ['Alpha', 'Bravo', 'Charlie', 'Delta'] and await row(pg) == 'gog:3', 'строки переехали во время подсчёта')
    await pg.evaluate("window.__mode.scanning=false; window.__cbSt(window.__state())")
    check(await texts(pg, '#stList .pc-name') == ['Delta', 'Alpha', 'Bravo', 'Charlie'] and await row(pg) == 'gog:3', 'не пересортировано или потерян фокус')
    check(await pg.text_content('#stLive') == 'Размеры посчитаны', 'статус в конце')
    await pg.click('#stList li[data-key="gog:3"] button'); await pg.wait_for_timeout(80)
    check(await calls(pg, 'stop') == 0, 'подсчёт остановлен подтверждением')
    await pg.keyboard.press('Escape')
    check(await pg.is_visible('#storage') and await row(pg) == 'gog:3', 'Esc должен закрыть только подтверждение')
    await pg.keyboard.press('Escape')
    check(await pg.is_hidden('#storage') and await calls(pg, 'stop') == 1 and await pg.evaluate("document.activeElement.id") == 'btnStorage', 'закрытие')
    await pg.click('#btnStorage'); await pg.wait_for_timeout(80); await pg.evaluate('bpEnter()')
    check(await calls(pg, 'stop') == 2, 'переход в Big Picture не остановил подсчёт')
    await bp_storage(pg); await pg.wait_for_timeout(80); await pg.evaluate('bpExit()')
    check(await calls(pg, 'stop') == 3, 'выход из Big Picture не остановил подсчёт')

async def t_drives(b, errs):  # AC-12
    pg = await page(b, errs)
    await pg.evaluate("window.__mode.storage='hang'")
    await pg.click('#btnStorage')
    check('Читаю диски…' in await pg.text_content('#stDrives') and len(await texts(pg, '#stList li')) == 4, 'загрузка')
    await pg.keyboard.press('Escape')
    for mode in ("window.__mode.storage='fail'", "window.__mode.storage='ok'; window.__mode.drivesError='x'"):
        await pg.evaluate(mode); await pg.click('#btnStorage'); await pg.wait_for_timeout(80)
        check('Не удалось прочитать диски.' in await pg.text_content('#stDrives') and len(await texts(pg, '#stList li')) == 4, f'ошибка дисков: {mode}')
        await pg.keyboard.press('Escape')

async def t_keyboard(b, errs):  # AC-13: клавиатура
    pg = await page(b, errs)
    await pg.focus('#btnStorage'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(80)
    seq = []
    for k in ('ArrowDown', 'ArrowUp', 'ArrowDown', 'End', 'ArrowDown', 'Home'):
        await pg.keyboard.press(k); seq.append(await row(pg))
    check(seq == ['steam:1', 'steam:1', 'epic:2', 'gog:3', 'gog:3', 'steam:1'], f'стрелки: {seq}')
    await pg.keyboard.press(' '); await pg.wait_for_timeout(80)
    check(await pg.is_visible('#pcDialog') and await focused(pg) == 'Отмена', 'пробел')
    await pg.keyboard.press('Tab'); await pg.keyboard.press('Tab'); await pg.keyboard.press('Tab')
    check(await pg.evaluate("document.querySelector('#pcDialog').contains(document.activeElement)"), 'ловушка фокуса')

async def t_gamepad(b, errs):  # AC-13: геймпад
    games = [mk('pc', f'g{i}', f'Game {i:02}', 30 - i, pc={'manual': False}) for i in range(20)]
    pg = await page(b, errs, bp=True, games=games)
    await bp_storage(pg); await pg.wait_for_timeout(80)
    check(await bpfoc(pg) == ['g:pc:g0'] and await hints(pg) == ['A Удалить', 'LT', 'RT Листать', 'B Назад'], f'вход: {await bpfoc(pg)} {await hints(pg)}')
    await pad(pg, UP)
    check(await bpfoc(pg) == ['d:D:'] and 'A Удалить' not in await hints(pg), 'строка диска')
    await pad(pg, A)
    check(await pg.evaluate('bp.pc.kind') == 'storage', 'A на диске')
    await pad(pg, LT)
    check(await bpfoc(pg) == ['d:C:'], 'LT на краю')
    await pad(pg, UP)
    check(await bpfoc(pg) == ['back'] and (await hints(pg))[0] == 'A Выбрать', 'по кругу')
    await pad(pg, LT)
    check(await bpfoc(pg) == ['g:pc:g15'], f'LT на 5: {await bpfoc(pg)}')
    await pg.evaluate("window.__node=document.querySelector('#bpPc .focused')")
    scroll = await pg.evaluate("document.querySelector('#bpPcList').scrollTop")
    await pad(pg, A)
    check(await pg.evaluate('bp.pc.kind') == 'uninstall' and await bpfoc(pg) == ['Отмена'] and await calls(pg, 'stop') == 0, 'подтверждение')
    await pad(pg, B); await pg.wait_for_timeout(80)
    check(await bpfoc(pg) == ['g:pc:g15'] and await pg.evaluate("document.querySelector('#bpPcList').scrollTop") == scroll, 'возврат на игру и прокрутка')
    await pad(pg, A); await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(80)
    check(await bpfoc(pg) == ['g:pc:g15'], 'после успеха')
    await setlib(pg, "window.__lib.filter(g=>g.id!=='g15')"); await pg.wait_for_timeout(120)
    check(await bpfoc(pg) == ['g:pc:g16'], f'после удаления: {await bpfoc(pg)}')
    await pad(pg, A)
    await setlib(pg, "window.__lib.filter(g=>g.id!=='g16')"); await pg.wait_for_timeout(120)
    check(await pg.evaluate('bp.pc.kind') == 'storage' and await bpfoc(pg) == ['g:pc:g17'], f'исчезла при подтверждении: {await bpfoc(pg)}')
    await pad(pg, B)
    check(await pg.is_hidden('#bpPc') and await pg.text_content('.bp-menu-list .focused') == 'Память' and await calls(pg, 'stop') == 1, 'выход в меню')

async def t_many(b, errs):  # 400 игр и частые обновления: узлы и прокрутка на месте
    games = [mk('pc', f'g{i}', f'Game {i:03}', 500 - i, pc={'manual': False}) for i in range(400)]
    for bp in (False, True):
        pg = await page(b, errs, bp=bp, games=games)
        await pg.evaluate("window.__mode.scanning=true")
        if bp:
            await bp_storage(pg); await pg.wait_for_timeout(80)
            for _ in range(8): await pad(pg, RT)
            sel = '#bpPc .focused'; box = '#bpPcList'
        else:
            await pg.click('#btnStorage'); await pg.wait_for_timeout(80)
            await pg.focus('#stList li[data-key="pc:g40"] button'); sel = ':focus'; box = '#storage .modal-card'
        at = f"[document.querySelector('{box}').scrollTop, Math.round(document.querySelector('{sel}').getBoundingClientRect().top)]"
        await pg.wait_for_timeout(300); before = await pg.evaluate(at)
        await pg.evaluate(f"window.__n=document.querySelector('{sel}')")
        for _ in range(3): await pg.evaluate('window.__cbSt(window.__state())')
        check(await pg.evaluate(f"window.__n===document.querySelector('{sel}')") and await pg.evaluate(at) == before, f'bp={bp}: {before} -> {await pg.evaluate(at)}')
        if bp: check(len(await bpfoc(pg)) == 1, 'фокус должен быть один')
        await pg.context.close()

async def t_old_preload(b, errs):  # AC-13: старый preload
    pre = 'delete window.api.getUninstallPlan; delete window.api.uninstallGame; delete window.api.getStorage; delete window.api.onStorage; delete window.api.stopStorage;'
    pg = await page(b, errs, pre=pre)
    check(await pg.is_hidden('#btnStorage'), 'кнопка «Память»')
    await pg.click(card('steam:1'))
    check('Удалить игру' not in await texts(pg, '#dActions button') and await pg.locator('.act-sep').count() == 0, 'кнопка удаления')
    await pg.keyboard.press('Escape'); await pg.evaluate('bpEnter(); bpOpenMenu()')
    check('Память' not in await texts(pg, '.bp-menu-list button'), 'пункт меню')
    await pg.evaluate('bpCloseMenu()'); await bp_detail(pg, 'steam:1')
    check('Удалить игру' not in await texts(pg, '.bp-d-actions button'), 'BP: кнопка удаления')

async def t_layout(b, errs):  # 860x560 и 1280x720: длинное название и путь не обрезаются
    name = 'Очень длинное название игры ' * 3
    games = [mk('pc', 'd1', name[:80], 10, pc={'manual': False}, installPath='D:\\' + 'x' * 197)] + LIB
    bad = []
    wide = "[...document.querySelectorAll('#storage .modal-card, #pcDialog .modal-card, #bpPcList, .bp-pc-card')].filter(e=>e.offsetParent).filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className+e.id)"
    for vp in ((860, 560), (1280, 720)):
        for bp in (False, True):
            pg = await page(b, errs, bp=bp, games=games, vp=vp)
            if bp: await bp_storage(pg)
            else: await pg.click('#btnStorage')
            await pg.wait_for_timeout(100); over = await pg.evaluate(wide)
            if bp: await pg.evaluate("bpPcClose(); bpBackToLibrary()"); await bp_detail(pg, 'pc:d1'); await bp_to_action(pg, 'Удалить игру'); await pad(pg, A)
            else: await pg.click('#stList li[data-key="pc:d1"] button')
            await pg.wait_for_timeout(100); over += await pg.evaluate(wide)
            if over: bad.append(f'{vp} bp={bp}: {over}')
            await pg.context.close()
    check(not bad, '; '.join(bad))

async def t_dblclick(b, errs):  # AC-2: двойной щелчок мышью по «Удалить» не удаляет
    bad = []
    for bp in (False, True):
        for where in ('карточка', 'Память'):
            pg = await page(b, errs, bp=bp)
            if where == 'карточка':
                if bp: await bp_detail(pg, 'epic:2'); src = pg.locator('.bp-d-actions button', has_text='Удалить игру')
                else: await pg.click(card('epic:2')); src = pg.locator('#dActions [data-act=uninstall]')
            elif bp: await bp_storage(pg); src = pg.locator('#bpPcList [data-id="g:epic:2"]')
            else: await pg.click('#btnStorage'); src = pg.locator('#stList li[data-key="epic:2"] button')
            await pg.wait_for_timeout(100)
            s = await src.bounding_box()
            await src.click(); await pg.wait_for_timeout(100)
            c = await pg.locator('#bpPcList button' if bp else '#pcDBody button').nth(1).bounding_box()
            # точка, общая для исходной кнопки и кнопки подтверждения
            x0, x1 = max(s['x'], c['x']), min(s['x'] + s['width'], c['x'] + c['width'])
            y0, y1 = max(s['y'], c['y']), min(s['y'] + s['height'], c['y'] + c['height'])
            x, y = (x0 + x1) / 2, (y0 + y1) / 2
            await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100)
            if where == 'Память' and bp:
                # двойной щелчок по самой строке игры: второй щелчок пришёлся бы на подтверждение
                await src.click(); await pg.wait_for_timeout(100)
                c = await pg.locator('#bpPcList button').nth(1).bounding_box()
                await pg.evaluate(f"(()=>{{const el=document.querySelectorAll('#bpPcList button')[1]; el.dispatchEvent(new MouseEvent('click',{{bubbles:true,detail:2}}))}})()")
                await pg.wait_for_timeout(100)
                if await calls(pg, 'uninstall'): bad.append('Big Picture, Память: щелчок с detail=2')
                await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100)
                await pg.mouse.dblclick(s['x'] + s['width'] / 2, s['y'] + s['height'] / 2, delay=20)
                await pg.wait_for_timeout(100)
                if await pg.evaluate('bp.pc && bp.pc.kind') != 'uninstall' or await calls(pg, 'uninstall'): bad.append('Big Picture, Память: двойной щелчок по строке')
                await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100)
            if x0 < x1 and y0 < y1: await pg.mouse.dblclick(x, y, delay=20)
            await pg.wait_for_timeout(200)
            if await calls(pg, 'uninstall'): bad.append(f"{'Big Picture' if bp else 'обычный'}, {where}")
            await pg.context.close()
    check(not bad, 'двойной щелчок удалил игру без чтения подтверждения: ' + '; '.join(bad))

async def t_bp_keyboard(b, errs):  # AC-2, AC-13: клавиатура в Big Picture
    pg = await page(b, errs, bp=True)
    await bp_storage(pg); await pg.wait_for_timeout(80)
    await pg.keyboard.press('Enter'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(100)
    check(await pg.evaluate('bp.pc.kind') == 'storage' and await calls(pg, 'uninstall') == 0, 'Enter, Enter удалил игру')
    await pg.keyboard.press('Enter'); await pg.wait_for_timeout(80); await pg.keyboard.press('ArrowDown'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(100)
    check(await calls(pg, 'uninstall') == 1 and await pg.evaluate('bp.pc.kind') == 'storage', 'удаление с клавиатуры')
    await pg.keyboard.press('Escape')
    check(await pg.is_hidden('#bpPc') and await calls(pg, 'stop') == 1, 'Esc из «Памяти»')

async def t_plan_changed(b, errs):  # подтверждено одно, а план стал другим: показываем новый и ждём
    for bp in (False, True):
        pg = await page(b, errs, bp=bp)
        box = '#bpPcList button' if bp else '#pcDBody button'
        if bp:
            await bp_detail(pg, 'pc:d1'); await bp_to_action(pg, 'Удалить игру'); await pad(pg, A)
        else:
            await pg.click(card('pc:d1')); await pg.click('#dActions [data-act=uninstall]')
        await pg.wait_for_timeout(80)
        await pg.evaluate("window.__mode.result={ok:false,code:'PLAN_CHANGED',message:'Что-то изменилось.'}; window.__lib[2].installPath='E:\\\\New'")
        if bp: await pad(pg, DOWN); await pad(pg, A)
        else: await pg.click('#pcDBody [data-go]')
        await pg.wait_for_timeout(150)
        text = await bptext(pg) if bp else await pg.text_content('#stCText')
        check(text.startswith('Что-то изменилось. Папка «E:') and await texts(pg, box) == ['Отмена', 'Переместить в Корзину'], f'bp={bp}: {text}')
        check((await bpfoc(pg) == ['Отмена']) if bp else (await focused(pg) == 'Отмена'), f'bp={bp}: фокус не на «Отмена»')
        check(await calls(pg, 'uninstall') == 1 and await calls(pg, 'plan') == 2, f'bp={bp}: без подтверждения повторять нельзя')
        await pg.evaluate('window.__mode.result=null')
        if bp: await pad(pg, DOWN); await pad(pg, A)
        else: await pg.click('#pcDBody [data-go]')
        await pg.wait_for_timeout(100)
        t = await pg.evaluate("window.__calls.filter(c=>c[0]==='uninstall').map(c=>c[2])")
        check(len(t) == 2 and all(t) and t[0] != t[1], f'bp={bp}: token {t}')
        await pg.context.close()

async def t_same_title(b, errs):  # «ПК» после пересканирования не подменяется тёзкой
    games = LIB + [mk('pc', 'd2', 'Charlie', 1, 'E', pc={'manual': False}), mk('steam', '7', 'Echo', 1), mk('steam', '8', 'Echo', 1), mk('steam', '6', 'Echo', 1)]
    pg = await page(b, errs, games=games)
    for key in ('pc:d1', 'steam:7'):
        await pg.click(card(key))
        await setlib(pg, f"window.__lib.filter(g=>g.platform+':'+g.id!=='{key}')"); await pg.wait_for_timeout(80)
        check(await pg.is_hidden('#detail'), f'{key}: открылась карточка тёзки')
    await setlib(pg, "window.__lib.filter(g=>g.id!=='6')"); await pg.wait_for_timeout(80)
    await pg.click(card('steam:8'))
    await setlib(pg, "window.__lib.map(g=>g.id==='8'?{...g,id:'88'}:g)"); await pg.wait_for_timeout(80)
    check(await pg.is_visible('#detail') and await pg.evaluate("document.querySelector('#detail').dataset.key") == 'steam:88', 'единственное совпадение не найдено')

SPY = "Object.defineProperty(window,'GLSound',{configurable:true,get(){return window.__gl},set(v){window.__gl=v; v.onPlay=n=>window.__snd.push(n)}}); window.__snd=[];"

async def t_sounds(b, errs):  # docs/specs/sounds.md: по одному звуку на действие в обоих режимах
    async def expect(pg, want, what):
        await pg.wait_for_timeout(150)
        got = await pg.evaluate('window.__snd.splice(0)')
        check(got == want, f'{what}: ждали {want}, получили {got}')
    pg = await page(b, errs, pre=SPY)
    await pg.evaluate('window.__snd.splice(0)'); await pg.wait_for_timeout(150); await pg.evaluate('window.__snd.splice(0)')
    await pg.click('#btnStorage'); await expect(pg, ['open'], 'Память')
    await pg.keyboard.press('ArrowDown'); await expect(pg, ['move'], 'стрелка в списке')
    await pg.keyboard.press('Enter'); await expect(pg, ['open'], 'подтверждение')
    await pg.keyboard.press('Escape'); await expect(pg, ['back'], 'отмена')
    await pg.keyboard.press('Enter'); await expect(pg, ['open'], 'подтверждение снова')
    await pg.click('#pcDBody [data-go]'); await expect(pg, ['select', 'back'], 'удаление и итог')
    await pg.keyboard.press('Enter'); await pg.wait_for_timeout(150); await pg.evaluate('window.__snd.splice(0)')
    await setlib(pg, "window.__lib.filter(g=>g.id!=='1')"); await expect(pg, [], 'фоновое обновление')
    check(await pg.is_hidden('#pcDialog'), 'окно для пропавшей игры не закрыто')
    await pg.keyboard.press('Escape'); await expect(pg, ['back'], 'закрыть Память')
    # окно из карточки закрылось входом в Big Picture: состояние окна сброшено
    await pg.click(card('epic:2')); await pg.click('#dActions [data-act=uninstall]'); await pg.evaluate('bpEnter()')
    check(await pg.evaluate('stDlg === null'), 'stDlg не сброшен')
    await pg.context.close()
    pg = await page(b, errs, bp=True, pre=SPY)
    await pad(pg, START); await pg.wait_for_timeout(100)
    for _ in range(12):
        if (await pg.text_content('.bp-menu-list .focused')) == 'Память': break
        await pad(pg, DOWN)
    await pg.wait_for_timeout(150); await pg.evaluate('window.__snd.splice(0)')
    await pad(pg, A); await expect(pg, ['open'], 'BP: Память')
    await pad(pg, A); await expect(pg, ['open'], 'BP: подтверждение')
    await pad(pg, B); await expect(pg, ['back'], 'BP: назад в Память')
    await pad(pg, A); await expect(pg, ['open'], 'BP: подтверждение снова')
    await pad(pg, DOWN); await expect(pg, ['move'], 'BP: на кнопку удаления')
    await pg.evaluate('window.__mode.resultDelay=400')
    await pad(pg, A); await expect(pg, ['select'], 'BP: удаление')
    await pg.wait_for_timeout(300); await expect(pg, ['back'], 'BP: итог')
    await pad(pg, B); await expect(pg, ['back'], 'BP: из Памяти в меню')

TESTS = [('1', 'Кнопка «Удалить игру» в обоих режимах', t_buttons), ('2', 'Подтверждение и двойное нажатие', t_confirm),
    ('3', 'Обновление после удаления', t_after), ('4', 'Отказ UAC, ошибки, удалить нельзя', t_errors),
    ('5', '«Память»: диски, список, удаление и фокус', t_screen), ('6', 'Подсчёт размеров', t_counting), ('7', 'Диски не отвечают', t_drives),
    ('8', 'Клавиатура', t_keyboard), ('9', 'Геймпад', t_gamepad), ('10', '400 игр и частые обновления', t_many),
    ('11', 'Старый preload', t_old_preload), ('12', 'Вёрстка 860x560 и 1280x720', t_layout),
    ('13', 'Двойной щелчок мышью', t_dblclick), ('14', 'Клавиатура в Big Picture', t_bp_keyboard),
    ('15', 'План изменился: новое подтверждение', t_plan_changed), ('16', 'Тёзки после пересканирования', t_same_title),
    ('17', 'Звуки «Памяти» и подтверждения', t_sounds)]

async def main():
    fails = 0
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        only = set(filter(None, os.environ.get('ONLY', '').split(',')))
        run = [t for t in TESTS if not only or t[0] in only]
        for tid, name, fn in run:
            errs = []
            try:
                await fn(b, errs)
                if errs: raise AssertionError('JS-ошибки: ' + '; '.join(errs[:3]))
                print(f'PASS [{tid}] {name}')
            except Exception as e:
                fails += 1
                tb = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == __file__]
                print(f'FAIL [{tid}] {name}\n     {e}  (test/ui_storage.py:{tb[-1].lineno if tb else 0})')
            for c in b.contexts: await c.close()
        await b.close()
    print(f'\n{len(run)-fails}/{len(run)} passed')
    sys.exit(1 if fails else 0)

if __name__ == '__main__':
    asyncio.run(main())
