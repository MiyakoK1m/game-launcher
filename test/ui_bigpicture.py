#!/usr/bin/env python3
"""UI-тест режима Big Picture (Playwright + Chrome, заглушки window.api и геймпада).
Запуск: python3 test/ui_bigpicture.py   (код возврата != 0 при падении)"""
import asyncio, json, os, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

def mk(n, **kw):
    d = dict(platform='steam', id=str(n), title=f'Game {n:02d}', installed=False, owned=True)
    d.update(kw); return d

def lib_default():
    return [
      mk(1, title='Dota 2', installed=True, playtime=12000, installPath='C:\\Steam\\dota', store='https://store.steampowered.com/app/570', launch={'type': 'url', 'url': 'steam://rungameid/570'}),
      mk(2, title='Cyberpunk 2077', playtime=3000, install={'type': 'url', 'url': 'steam://install/1'}),
      mk(3, platform='epic', title='Fortnite', installed=True, launch={'type': 'url', 'url': 'x'}),
      mk(4, platform='epic', title='Alan Wake 2', install={'type': 'url', 'url': 'x'}),
      mk(5, platform='gog', title='The Witcher 3', installed=True, launch={'type': 'exe', 'path': 'x'}),
      mk(6, platform='gog', title='Disco Elysium'),
    ]

MOCK = r"""
window.__pad={buttons:Array.from({length:17},()=>({pressed:false,value:0})),axes:[0,0,0,0],id:'Xbox Controller',mapping:'standard',connected:true};
navigator.getGamepads=()=>[window.__pad];
window.__focus=true; document.hasFocus=()=>window.__focus;
window.__fs=[]; window.__ran=[]; window.__start=false; window.__helps=[]; window.__leaveFs=null; window.__auto={enabled:false,hidden:false,supported:true,portable:false}; window.__autoCalls=[]; window.__hiddenStart=false; window.__shownCb=null; window.__visible=true; window.__updCalls=[]; window.__updCb=null; window.__upd={state:'idle',version:null,supported:true,currentVersion:'0.1.0',autoUpdate:true};
const games = __GAMES__;
window.api = { getState: async()=>({library:{games,notes:[],scannedAt:Date.now()},settings:{steamApiKeySet:false,steamId:'',epicUser:null}}),
 scan: async()=>{window.__scans=(window.__scans||0)+1; return {games,notes:[],scannedAt:Date.now()}}, saveSettings:async s=>s, epicLogin:async()=>({}), epicLogout:async()=>({}),
 run: async(a)=>{window.__ran.push(a);return true}, openHelp: async(k)=>{window.__helps.push(k);return true}, onLeaveFullScreen:(cb)=>{window.__leaveFs=cb}, setFullScreen: async(v)=>{window.__fs.push(v);return true}, startInBigPicture:()=>window.__start, startHidden:()=>window.__hiddenStart, onWindowShown:(cb)=>{window.__shownCb=cb}, isWindowVisible: async()=>window.__visible,
 getAutostart: async()=>({...window.__auto}), setAutostart: async r=>{window.__autoCalls.push(r); window.__auto={...window.__auto,enabled:r.enabled,hidden:r.hidden}; return {...window.__auto}}, onProgress:()=>{},
 getUpdateState: async()=>({...window.__upd}), checkForUpdates: async()=>({...window.__upd}), installUpdate: async()=>{window.__updCalls.push('install');return true}, setAutoUpdate: async r=>({...window.__upd,autoUpdate:r.enabled}), onUpdateStatus: cb=>{window.__updCb=cb} };
"""

results = []  # (id, name, status, detail)
bugs = []

async def new_page(browser, games, errs, pre=''):
    pg = await browser.new_page(viewport={'width': 1280, 'height': 800})
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script(MOCK.replace('__GAMES__', json.dumps(games)) + pre)
    await pg.goto(URL); await pg.wait_for_timeout(500)
    return pg

async def pad(pg, i, hold=60):
    await pg.evaluate(f"window.__pad.buttons[{i}].pressed=true"); await pg.wait_for_timeout(hold)
    await pg.evaluate(f"window.__pad.buttons[{i}].pressed=false"); await pg.wait_for_timeout(60)

async def key(pg, k):
    await pg.keyboard.press(k); await pg.wait_for_timeout(80)

A, B, X, Y, LB, RB, LT, RT, BACK, START, UP, DOWN, LEFT, RIGHT, HOME = 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 14, 15, 16

ev = lambda pg, js: pg.evaluate(js)
active = lambda pg: ev(pg, "bp.active")
focus = lambda pg: ev(pg, "bp.focus")
screen = lambda pg: ev(pg, "bp.screen")
tabname = lambda pg: ev(pg, "document.querySelector('#bpTabs .active').textContent")
fsl = lambda pg: ev(pg, "window.__fs")

def check(cond, msg):
    if not cond: raise AssertionError(msg)

async def t_enter(b, errs):
    pg = await new_page(b, lib_default(), errs)
    await pg.click('#btnBigPicture'); await pg.wait_for_timeout(100)
    check(await active(pg), 'кнопка не включила режим')
    check(await fsl(pg) == [True], f'setFullScreen: {await fsl(pg)}')
    await pg.close()
    # Start
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    check(await active(pg), 'Start не включил'); check(await screen(pg) == 'library', 'после входа должен быть library, а не меню')
    await pg.close()
    # Guide
    pg = await new_page(b, lib_default(), errs); await pad(pg, HOME)
    check(await active(pg), 'Guide не включил'); await pg.close()
    # F11
    pg = await new_page(b, lib_default(), errs); await key(pg, 'F11')
    check(await active(pg), 'F11 не включил'); check(await fsl(pg) == [True], 'fs'); await pg.close()

async def t_nav(b, errs):
    games = [mk(i, title=f'Game {i:02d}', installed=True) for i in range(1, 41)]
    pg = await new_page(b, games, errs); await pad(pg, START)
    await ev(pg, "bp.tab=2; bpRender()")
    cols = await ev(pg, "bpColumns()"); check(cols > 2, f'cols={cols}')
    await pad(pg, RIGHT); check(await focus(pg) == 1, 'right')
    await pad(pg, RIGHT); await pad(pg, LEFT); check(await focus(pg) == 1, 'left')
    await pad(pg, DOWN); check(await focus(pg) == 1 + cols, 'down != +cols')
    await pad(pg, UP); check(await focus(pg) == 1, 'up')
    await pad(pg, UP); check(await focus(pg) == 1, 'up на верхнем ряду должен остаться')
    await pad(pg, LEFT); await pad(pg, LEFT); check(await focus(pg) == 0, 'left на 0 не должен уходить в минус')
    # стик
    await ev(pg, "window.__pad.axes[0]=1"); await pg.wait_for_timeout(120); await ev(pg, "window.__pad.axes[0]=0"); await pg.wait_for_timeout(100)
    check(await focus(pg) == 1, f'стик вправо: {await focus(pg)}')
    await ev(pg, "window.__pad.axes[1]=1"); await pg.wait_for_timeout(120); await ev(pg, "window.__pad.axes[1]=0"); await pg.wait_for_timeout(100)
    check(await focus(pg) == 1 + cols, 'стик вниз')
    # авто-повтор
    await ev(pg, "bp.focus=0; bpUpdateFocus(false)")
    await ev(pg, "window.__pad.buttons[15].pressed=true"); await pg.wait_for_timeout(900)
    await ev(pg, "window.__pad.buttons[15].pressed=false"); await pg.wait_for_timeout(80)
    f = await focus(pg); check(3 <= f <= 9, f'автоповтор: сдвиг {f} (ожидалось ~5-6 за 900мс)')
    # короткое нажатие -> ровно 1
    await ev(pg, "bp.focus=0; bpUpdateFocus(false)"); await pad(pg, RIGHT, 100); check(await focus(pg) == 1, 'короткое нажатие дало >1 шага')
    # LT/RT
    await ev(pg, "bp.focus=0"); await pad(pg, RT); check(await focus(pg) == cols * 3, f'RT: {await focus(pg)}')
    await pad(pg, LT); check(await focus(pg) == 0, 'LT')
    # клавиатура
    await key(pg, 'ArrowRight'); check(await focus(pg) == 1, 'ArrowRight')
    await key(pg, 'ArrowDown'); check(await focus(pg) == 1 + cols, 'ArrowDown')
    await key(pg, 'PageDown'); check(await focus(pg) == 1 + cols * 4, 'PageDown')
    await key(pg, 'PageUp'); check(await focus(pg) == 1 + cols, 'PageUp')
    await key(pg, 'ArrowUp'); await key(pg, 'ArrowLeft'); check(await focus(pg) == 0, 'ArrowUp/Left')
    # низ: down на последнем ряду -> последняя
    # (п.10 ТЗ) в последнем ряду «вниз» не прыгает на последний элемент; из предпоследнего ряда без карточки снизу — прыгает
    last_row = (39 // cols) * cols
    await ev(pg, f"bp.focus={last_row}"); await pad(pg, DOWN); check(await focus(pg) == last_row, f'down в последнем ряду сдвинул фокус: {await focus(pg)}')
    if 39 % cols != 0:
        await ev(pg, f"bp.focus={last_row - cols + (cols - 1)}"); await pad(pg, DOWN); check(await focus(pg) == 39, 'down из ряда выше, где снизу нет карточки → последняя')
    await pg.close()

async def t_detail(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    await ev(pg, "bp.tab=1; bpRender()")  # installed: Dota, Fortnite, Witcher (sorted)
    await pad(pg, A); check(await screen(pg) == 'detail', 'A не открыл экран игры')
    labels = await ev(pg, "[...document.querySelectorAll('.bp-d-actions .bp-btn')].map(b=>b.textContent)")
    check(labels == ['▶ Играть', 'Открыть папку', 'Страница в магазине', 'Назад'] or labels[0] == '▶ Играть', f'кнопки: {labels}')
    await ev(pg, "bp.focus=bp.list.findIndex(g=>g.title=='Dota 2'); bp.game=null; bpOpenDetail(bp.list[bp.focus])")
    labels = await ev(pg, "[...document.querySelectorAll('.bp-d-actions .bp-btn')].map(b=>b.textContent)")
    check(labels == ['▶ Играть', 'Открыть папку', 'Страница в магазине', 'Назад'], f'кнопки Dota: {labels}')
    await pad(pg, DOWN); check(await ev(pg, "bp.detailFocus") == 1, 'down')
    await pad(pg, RIGHT); check(await ev(pg, "bp.detailFocus") == 2, 'right')
    await pad(pg, UP); await pad(pg, LEFT); check(await ev(pg, "bp.detailFocus") == 0, 'up/left')
    await pad(pg, UP); check(await ev(pg, "bp.detailFocus") == 3, 'цикл вверх с 0 на Назад')
    await pad(pg, A); check(await screen(pg) == 'library', 'A на «Назад»')
    await ev(pg, "bpOpenDetail(bp.list[bp.focus])")
    await pad(pg, B); check(await screen(pg) == 'library' and await active(pg), 'B на экране игры')
    await ev(pg, "bpOpenDetail(bp.list[bp.focus])"); await key(pg, 'Escape'); check(await screen(pg) == 'library', 'Esc на экране игры')
    await key(pg, 'Enter'); check(await screen(pg) == 'detail', 'Enter')
    await pad(pg, A); check(await ev(pg, "window.__ran.length") == 1 and (await ev(pg, "window.__ran[0]")) == {'key': 'steam:1', 'kind': 'launch'}, f'A на «Играть»: {await ev(pg, "window.__ran")}')
    # не установленная: Установить
    await key(pg, 'Escape'); await ev(pg, "bp.tab=3; bpRender()")
    await pad(pg, A); labels = await ev(pg, "[...document.querySelectorAll('.bp-d-actions .bp-btn')].map(b=>b.textContent)")
    check(labels[0].startswith('Установить'), f'нет «Установить»: {labels}')
    await pad(pg, A); check((await ev(pg, "window.__ran.at(-1).kind")) == 'install', 'установка')
    await pg.close()

async def t_x(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    g = await ev(pg, "bp.list[0].title"); check(g == 'Dota 2', g)
    await pad(pg, X); r = await ev(pg, "window.__ran"); check(r == [{'key': 'steam:1', 'kind': 'launch'}], f'X запуск: {r}')
    check(await screen(pg) == 'library', 'X не должен открывать detail')
    await ev(pg, "window.__ran.length=0"); await key(pg, ' '); check(await ev(pg, "window.__ran.length") == 1, 'Пробел')
    # X на не установленной -> detail, ничего не запущено
    await ev(pg, "window.__ran.length=0; bp.tab=3; bpRender()"); await pad(pg, X)
    check(await ev(pg, "window.__ran.length") == 0 and await screen(pg) == 'detail', 'X на неустановленной')
    await pad(pg, B)
    # X на экране игры -> запуск
    await ev(pg, "bp.tab=1; bpRender(); bpOpenDetail(bp.list[0]); window.__ran.length=0; bp.detailFocus=2; bpDetailFocus()")
    await pad(pg, X); r = await ev(pg, "window.__ran"); check(r == [{'key': 'steam:1', 'kind': 'launch'}], f'X в detail: {r}')
    await pg.close()
    # Установлена, но нет launch: X в detail должен не открывать папку
    games = [mk(1, title='NoLaunch', installed=True, installPath='C:\\g')]
    pg = await new_page(b, games, errs); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, X); check(await screen(pg) == 'detail', 'X без launch → detail')
    await pad(pg, X); r = await ev(pg, "window.__ran")
    check(r == [], f'X на экране игры без launch что-то запустил: {r}')
    await pg.close()

async def t_tabs(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    exp = ['Недавние', 'Установленные', 'Вся библиотека', 'Не установленные']
    plat = await ev(pg, "bpTabs().slice(4).map(t=>t.label)"); check(len(plat) == 3, f'платформы: {plat}')
    seq = [await tabname(pg)]
    for _ in range(3): await pad(pg, RB); seq.append(await tabname(pg))
    check(seq == exp, f'RB: {seq}')
    await pad(pg, RB); check(await tabname(pg) == plat[0], 'RB → платформа')
    await pad(pg, LB); await pad(pg, LB); check(await tabname(pg) == 'Вся библиотека', 'LB')
    await ev(pg, "bp.tab=0; bpRender()"); await pad(pg, LB); check(await tabname(pg) == plat[-1], 'LB с 0 → последний (цикл)')
    await pad(pg, RB); check(await tabname(pg) == 'Недавние', 'цикл вперёд')
    await key(pg, 'e'); check(await tabname(pg) == 'Установленные', 'E'); await key(pg, 'q'); check(await tabname(pg) == 'Недавние', 'Q')
    await key(pg, 'Tab'); check(await tabname(pg) == 'Установленные', 'Tab'); await key(pg, 'Shift+Tab'); check(await tabname(pg) == 'Недавние', 'Shift+Tab')
    # фильтры
    await ev(pg, "bp.tab=1; bpRender()"); check(await ev(pg, "bp.list.every(g=>g.installed) && bp.list.length==3"), 'Установленные')
    await ev(pg, "bp.tab=3; bpRender()"); check(await ev(pg, "bp.list.every(g=>!g.installed) && bp.list.length==3"), 'Не установленные')
    await ev(pg, "bp.tab=2; bpRender()"); check(await ev(pg, "bp.list.length")== 6, 'Вся')
    await ev(pg, "bp.focus=3"); await pad(pg, RB); check(await focus(pg) == 0, 'при смене раздела фокус сброшен')
    await pg.close()

async def t_menu(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    await pad(pg, START); check(await screen(pg) == 'menu', 'Start → меню')
    items = await ev(pg, "[...document.querySelectorAll('.bp-menu-list .bp-btn')].map(b=>b.textContent)")
    check(items == ['Обновить библиотеку', 'Обычный режим', 'Big Picture при запуске: выкл', 'Запуск с Windows: выкл', 'Закрыть лаунчер'], f'{items}')
    await pad(pg, START); check(await screen(pg) == 'library', 'Start закрывает меню')
    await key(pg, 'm'); check(await screen(pg) == 'menu', 'M')
    await pad(pg, B); check(await screen(pg) == 'library' and await active(pg), 'B закрывает меню')
    await pg.wait_for_timeout(300); n0 = await ev(pg, "window.__scans||0")
    await key(pg, 'm'); await pad(pg, A); await pg.wait_for_timeout(200)
    check(await ev(pg, "window.__scans") == n0 + 1 and await screen(pg) == 'library', 'Обновить библиотеку')
    check('Найдено' in await ev(pg, "document.getElementById('toast').textContent"), 'тост результата сканирования')
    await key(pg, 'm'); await pad(pg, DOWN); await pad(pg, DOWN); await pad(pg, A)
    check(await ev(pg, "localStorage.getItem('bpOnStart')") == '1', 'toggle вкл')
    check('вкл' in await ev(pg, "document.querySelectorAll('.bp-menu-list .bp-btn')[2].textContent"), 'надпись вкл')
    await pad(pg, A); check(await ev(pg, "localStorage.getItem('bpOnStart')") == '0', 'toggle выкл')
    await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__autoCalls.at(-1)") == {'enabled': True, 'hidden': False}, 'Запуск с Windows: вкл')
    check('Запуск с Windows: вкл' == await ev(pg, "document.querySelectorAll('.bp-menu-list .bp-btn')[3].textContent"), 'надпись автозапуска вкл')
    await pad(pg, A); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__autoCalls.at(-1)") == {'enabled': False, 'hidden': False}, 'Запуск с Windows: выкл')
    await pad(pg, UP)
    await pad(pg, UP); await pad(pg, A)  # Обычный режим
    check(not await active(pg) and (await fsl(pg))[-1] is False, 'Обычный режим')
    await pg.close()
    # bpOnStart при запуске
    pg = await new_page(b, lib_default(), errs, "localStorage.setItem('bpOnStart','1');")
    await pg.reload(); await pg.wait_for_timeout(500)
    check(await active(pg), 'bpOnStart=1 не включил режим при старте'); await pg.close()
    pg = await new_page(b, lib_default(), errs, "window.__start=true;"); await pg.wait_for_timeout(300)
    check(await active(pg), '--bigpicture не включил режим'); await pg.close()
    # автозапуск свёрнутым: окно скрыто — Big Picture не открываем, пока его не покажут
    pre = "localStorage.setItem('bpOnStart','1'); window.__hiddenStart=true; window.__visible=false;"
    pg = await new_page(b, lib_default(), errs, pre); await pg.wait_for_timeout(300)
    check(not await active(pg), 'при скрытом окне Big Picture не должен открываться')
    check((await fsl(pg)) == [], 'setFullScreen не должен вызываться для скрытого окна')
    await ev(pg, "window.__shownCb()"); await pg.wait_for_timeout(200)  # событие window-shown от main
    check(await active(pg), 'после показа окна Big Picture должен открыться'); await pg.close()
    # окно уже было показано до загрузки renderer (гонка): isWindowVisible() == true
    pre = "localStorage.setItem('bpOnStart','1'); window.__hiddenStart=true; window.__visible=true;"
    pg = await new_page(b, lib_default(), errs, pre); await pg.wait_for_timeout(300)
    check(await active(pg), 'окно уже видно — Big Picture должен открыться'); await pg.close()

async def t_menu_update(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    await pad(pg, START); check(await screen(pg) == 'menu', 'меню')
    items = await ev(pg, "[...document.querySelectorAll('.bp-menu-list .bp-btn')].map(b=>b.textContent)")
    check(not any('Обновить до' in i for i in items), f'пункта обновления быть не должно: {items}')
    # обновление загрузилось, пока меню открыто: пункт появляется без перезахода
    await ev(pg, "window.__updCb({state:'downloaded',version:'0.2.0',percent:100})"); await pg.wait_for_timeout(100)
    items = await ev(pg, "[...document.querySelectorAll('.bp-menu-list .bp-btn')].map(b=>b.textContent)")
    check(items[0] == 'Обновить до 0.2.0' and items[-1] == 'Закрыть лаунчер', f'{items}')
    await pg.close()
    pg = await new_page(b, lib_default(), errs); await pad(pg, START); await pad(pg, START)
    await ev(pg, "window.__updCb({state:'downloaded',version:'0.2.0',percent:100})"); await pg.wait_for_timeout(100)
    await ev(pg, "bp.menuFocus=0; bpMenuRender()")
    check(await ev(pg, "document.querySelector('.bp-menu-list .focused').textContent") == 'Обновить до 0.2.0', 'фокус на пункте обновления')
    await pad(pg, A); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__updCalls") == ['install'], 'installUpdate должен вызываться по A')
    await pg.close()
    # пункт появился, пока фокус стоял на «Обычный режим»: фокус остаётся на нём (по метке), а не сползает на новый первый пункт
    pg = await new_page(b, lib_default(), errs); await pad(pg, START); await pad(pg, START)
    await pad(pg, DOWN)
    foc = lambda: ev(pg, "document.querySelector('.bp-menu-list .focused').textContent")
    before = await foc()
    await ev(pg, "window.__updCb({state:'downloaded',version:'0.2.0',percent:100})"); await pg.wait_for_timeout(100)
    check(await foc() == before, f'фокус должен остаться на «{before}», а не {await foc()}')
    await ev(pg, "window.__updCb({state:'checking'})"); await pg.wait_for_timeout(100)
    check(await foc() == before, 'фокус сохраняется и при исчезновении пункта')
    await pg.close()

async def t_exit(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    await pad(pg, BACK); check(not await active(pg) and (await fsl(pg)) == [True, False], 'Back')
    check(await ev(pg, "document.getElementById('bp').classList.contains('hidden')"), 'bp скрыт')
    await key(pg, 'F11'); check(await active(pg), 'F11 вход'); await key(pg, 'F11'); check(not await active(pg), 'F11 выход')
    await key(pg, 'F11'); await pad(pg, B); check(not await active(pg), 'B на главном')
    await pad(pg, START); await pad(pg, BACK)
    await pad(pg, START); await ev(pg, "bp.tab=1;bpRender()"); await pad(pg, A); await pad(pg, BACK); check(not await active(pg), 'Back из detail')
    await pad(pg, START); check(await screen(pg) == 'library', 'повторный вход чистый')
    await key(pg, 'Escape'); check(not await active(pg), 'Esc на главном')
    await key(pg, 'F11'); await key(pg, 'm'); await key(pg, 'F11'); check(not await active(pg), 'F11 из меню')
    await key(pg, 'F11'); await pad(pg, HOME); check(await screen(pg) == 'menu', 'Guide в режиме = меню')
    await pg.close()

async def t_focus(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    await ev(pg, "window.__focus=false"); await pad(pg, RB); await pad(pg, RIGHT); await pad(pg, A)
    check(await tabname(pg) == 'Недавние' and await focus(pg) == 0 and await screen(pg) == 'library', 'ввод при !hasFocus не игнорирован')
    await pad(pg, BACK); check(await active(pg), 'Back при !hasFocus вышел')
    # после возврата фокуса первый кадр опроса только фиксирует зажатые кнопки (п.5) — даём ему пройти до нажатия
    await ev(pg, "window.__focus=true"); await pg.wait_for_timeout(80)
    await pad(pg, RB); check(await tabname(pg) == 'Установленные', 'после возврата фокуса не работает')
    await pg.close()
    pg = await new_page(b, lib_default(), errs); await ev(pg, "window.__focus=false"); await pad(pg, START)
    check(not await active(pg), 'Start при !hasFocus вошёл')
    # удержанная кнопка при потере фокуса
    await ev(pg, "window.__focus=true"); await pg.close()

async def t_edge(b, errs):
    # пустая библиотека
    pg = await new_page(b, [], errs); await pad(pg, START)
    check('пока пусто' in await ev(pg, "document.getElementById('bpGrid').textContent"), 'пустое сообщение')
    for k in (RIGHT, DOWN, UP, LEFT, A, X, RT, LT, RB, LB, RB): await pad(pg, k)
    check(await screen(pg) == 'library' and await active(pg), 'пустая: состояние')
    await pad(pg, START); await pad(pg, A); await pg.wait_for_timeout(200)
    await pad(pg, B); check(not await active(pg), 'пустая: выход')
    await pg.close()
    # длинные названия, кириллица, спецсимволы, нет обложки, битая обложка
    long = 'Очень длинное название игры ' * 8
    games = [mk(1, title=long, installed=True, launch={'type': 'url', 'url': 'x'}, playtime=70000, size=5e10),
             mk(2, title='Ведьмак 3: Дикая Охота — Издание «Игра года»', installed=True, platform='gog', launch={'type': 'url', 'url': 'x'}),
             mk(3, title='<img src=x onerror=window.__xss=1>"\'&', cover='file:///nonexistent.jpg'),
             mk(4, title='Без обложки', platform='unknownplat'),
             mk(5, title='Cover', cover='https://invalid.invalid/x.jpg', coverFallback='https://invalid.invalid/y.jpg')]
    pg = await new_page(b, games, errs); await pad(pg, START); await ev(pg, "bp.tab=2; bpRender()"); await pg.wait_for_timeout(500)
    for i in range(5):
        await ev(pg, f"bp.focus={i}; bpUpdateFocus(false)")
        await pad(pg, A); check(await screen(pg) == 'detail', f'detail {i}')
        ov = await ev(pg, """(()=>{const r=document.querySelector('.bp-d-title').getBoundingClientRect();return [r.right<=innerWidth+1, document.documentElement.scrollWidth<=innerWidth]})()""")
        check(all(ov), f'переполнение detail {i}: {ov}')
        await pad(pg, B)
    info = await ev(pg, "(()=>{const r=document.getElementById('bpInfo').getBoundingClientRect();return [r.right<=innerWidth+1, document.documentElement.scrollWidth<=innerWidth]})()")
    check(all(info), f'bpInfo переполнен: {info}')
    check(await ev(pg, "window.__xss") is None, 'XSS через title')
    await pg.screenshot(path='/tmp/bp_edge.png')
    await pg.close()
    # 2000 игр
    games = [mk(i, title=f'Игра {i}', installed=i % 2 == 0) for i in range(2000)]
    pg = await new_page(b, games, errs); await pad(pg, START); await ev(pg, "bp.tab=2; bpRender()")
    await pad(pg, RT); await pad(pg, DOWN); check(await focus(pg) > 0, '2000 игр')
    await pg.close()

async def t_mouse(b, errs):
    pg = await new_page(b, lib_default(), errs); await pg.click('#btnBigPicture')
    await pg.click('#bpTabs .bp-tab >> nth=1'); check(await tabname(pg) == 'Установленные', 'клик по вкладке')
    await pg.click('.bp-card >> nth=0'); check(await screen(pg) == 'detail', 'клик по карточке')
    await pg.click('.bp-d-actions .bp-btn >> nth=0'); await pg.wait_for_timeout(100); check(await ev(pg, "window.__ran.length") == 1, 'клик Играть')
    await pg.keyboard.press('Escape'); await pg.click('#bpExitBtn'); check(not await active(pg), '✕')
    await pg.close()

async def t_cyr(b, errs):
    """Русская раскладка: e.key = 'й/у/ь', физическая клавиша та же (e.code)."""
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    async def fire(k, code):
        await pg.evaluate("([k,c])=>document.dispatchEvent(new KeyboardEvent('keydown',{key:k,code:c,bubbles:true,cancelable:true}))", [k, code])
        await pg.wait_for_timeout(80)
    await fire('у', 'KeyE'); check(await tabname(pg) == 'Установленные', 'E при русской раскладке не переключает раздел (нужен e.code)')
    await fire('й', 'KeyQ'); check(await tabname(pg) == 'Недавние', 'Q при русской раскладке')
    await fire('ь', 'KeyM'); check(await screen(pg) == 'menu', 'M при русской раскладке')
    await pg.close()

async def t_caps(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    await key(pg, 'Shift+E'); check(await tabname(pg) == 'Установленные', 'E с Caps/Shift (e.key="E") не работает')
    await key(pg, 'Shift+M'); check(await screen(pg) == 'menu', 'M с Caps/Shift')
    await pg.close()

async def t_toast(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, X); await pg.wait_for_timeout(200)
    vis = await ev(pg, """(()=>{const t=document.getElementById('toast');if(t.classList.contains('hidden'))return 'hidden';
      const r=t.getBoundingClientRect();const el=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return t.contains(el)?'top':'covered by '+(el&&(el.id||el.className))})()""")
    check(vis == 'top', f'тост «Запускаю…» не виден поверх Big Picture: {vis}')
    await pg.close()

async def t_menu_detail(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, A); await pad(pg, START); check(await screen(pg) == 'menu', 'меню из detail')
    await pad(pg, B); check(await screen(pg) == 'detail', 'после закрытия меню должен вернуться detail')
    check(await ev(pg, "!document.querySelector('.bp-detail').classList.contains('hidden')"), 'detail скрыт')
    await pad(pg, START); await pad(pg, DOWN); await pad(pg, A)  # обычный режим из меню поверх detail
    check(not await active(pg), 'обычный режим'); await pad(pg, START)
    check(await screen(pg) == 'library' and await ev(pg, "document.querySelector('.bp-detail').classList.contains('hidden')"), 'повторный вход после выхода из detail')
    await pg.close()

async def t_longtitle(b, errs):
    # реалистичное длинное (~90 симв.) и экстремальное (224 симв.) названия
    for n, title in (('90', 'The Elder Scrolls V: Skyrim Special Edition — Anniversary Upgrade (Расширенное издание) '), ('224', 'Очень длинное название игры ' * 8)):
        games = [mk(1, title=title, installed=True, launch={'type': 'url', 'url': 'x'}, installPath='C:\\x', store='http://s')]
        pg = await new_page(b, games, errs); await pad(pg, START); await ev(pg, "bp.tab=2; bpRender()"); await pad(pg, A); await pg.wait_for_timeout(300)
        r = await ev(pg, "(()=>{const q=s=>document.querySelector(s).getBoundingClientRect();const a=[...document.querySelectorAll('.bp-d-actions .bp-btn')].map(b=>b.getBoundingClientRect().bottom);return [Math.max(...a), q('.bp-hints').top, innerHeight]})()")
        check(r[0] <= r[1], f'название {n} симв.: кнопки действий уходят за экран/под подсказки (низ кнопок {r[0]:.0f}px, подсказки с {r[1]:.0f}px)')
        await pg.close()

async def t_leavefs(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    check(await ev(pg, "typeof window.__leaveFs") == 'function', 'renderer не подписался на onLeaveFullScreen')
    await ev(pg, "window.__leaveFs()"); check(not await active(pg), 'выход из полноэкранного режима не закрыл Big Picture')
    await ev(pg, "window.__leaveFs()")  # повторно в обычном режиме — без ошибок
    await pg.close()

async def t_blur_held(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START); await ev(pg, "bp.tab=2; bpRender()")
    await ev(pg, "window.__focus=false"); await pg.wait_for_timeout(80)
    await ev(pg, "window.__pad.buttons[15].pressed=true"); await pg.wait_for_timeout(80)   # зажали RIGHT без фокуса
    await ev(pg, "window.__focus=true"); await pg.wait_for_timeout(700)                     # вернули фокус, кнопка всё ещё зажата
    check(await focus(pg) == 0, f'зажатая при возврате фокуса кнопка сработала как нажатие: focus={await focus(pg)}')
    await ev(pg, "window.__pad.buttons[15].pressed=false"); await pg.wait_for_timeout(80)
    await pad(pg, RIGHT); check(await focus(pg) == 1, 'после отпускания кнопка снова работает')
    await pg.close()

async def t_nonstandard(b, errs):
    pg = await new_page(b, lib_default(), errs, "window.__pad.mapping='';")
    await pad(pg, START); check(not await active(pg), 'геймпад с нестандартной раскладкой не должен учитываться')
    await pg.close()

async def t_poll_loop(b, errs):
    pg = await new_page(b, lib_default(), errs)
    check(await ev(pg, "polling") is True, 'цикл опроса не запущен при наличии геймпада')
    await ev(pg, "navigator.getGamepads=()=>[null,null,null,null]"); await pg.wait_for_timeout(100)
    check(await ev(pg, "polling") is False, 'цикл опроса не остановился без геймпадов')
    await ev(pg, "navigator.getGamepads=()=>[window.__pad]; window.dispatchEvent(Object.assign(new Event('gamepadconnected'),{gamepad:window.__pad}))")
    await pg.wait_for_timeout(100); check(await ev(pg, "polling") is True, 'gamepadconnected не перезапустил опрос')
    await pad(pg, START); check(await active(pg), 'после перезапуска опроса Start не работает')
    await pg.close()

async def t_kbd_misc(b, errs):
    pg = await new_page(b, lib_default(), errs)
    await pg.focus('#search'); await pad(pg, START)
    check(await ev(pg, "document.activeElement.id") != 'search', 'при входе в режим фокус остался в поле поиска')
    await pg.keyboard.press('Control+f'); await pg.keyboard.press('/')
    check(await ev(pg, "document.activeElement.id") != 'search', 'Ctrl+F или «/» сфокусировали поле поиска')
    # Ctrl/Alt/Meta + Q/E/M игнорируются
    await ev(pg, "bp.tab=0; bpRender()")
    await pg.keyboard.press('Control+e'); await pg.keyboard.press('Alt+m')
    check(await tabname(pg) == 'Недавние' and await screen(pg) == 'library', 'Ctrl/Alt + буква не должны срабатывать')
    # автоповтор: направления — да, остальное — нет
    games = [mk(i, installed=True) for i in range(1, 31)]
    await pg.close()
    pg = await new_page(b, games, errs); await pad(pg, START); await ev(pg, "bp.tab=2; bpRender()")
    await pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',repeat:true,bubbles:true,cancelable:true}))")
    check(await focus(pg) == 1, 'автоповтор стрелки должен работать')
    await pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'e',code:'KeyE',repeat:true,bubbles:true,cancelable:true}))")
    t0 = await tabname(pg)
    await pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',repeat:true,bubbles:true,cancelable:true}))")
    check(await screen(pg) == 'library', 'Enter с repeat не должен открывать экран игры')
    check(t0 == await tabname(pg), 'E с repeat переключил раздел')
    await pg.close()

async def t_rescan_restore(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    await ev(pg, "bp.tab=bpTabs().findIndex(t=>t.id=='p:gog'); bpRender()")
    await ev(pg, "bp.focus=bp.list.findIndex(g=>g.title=='Disco Elysium'); bpUpdateFocus(false)")
    # после пересканирования появилась новая платформа в списке вкладок и порядок игр изменился
    await ev(pg, "applyLibrary({games:[{platform:'amazon',id:'z',title:'Aaa',installed:true,owned:true},...state.games.filter(g=>g.platform!='steam')],notes:[],scannedAt:1})")
    check(await ev(pg, "bpTabs()[bp.tab].id") == 'p:gog', 'вкладка не восстановлена по id после пересканирования')
    check(await ev(pg, "keyOf(bp.list[bp.focus])") == 'gog:6', 'фокус не восстановлен по игре после пересканирования')
    await pg.close()

async def t_exe_fallback(b, errs):
    fb = {'type': 'exe', 'path': 'C:\\EGS\\GTAV\\PlayGTAV.exe', 'cwd': 'C:\\EGS\\GTAV'}
    games = [mk(1, platform='epic', id='gta', title='GTA V', installed=True, installPath='C:\\EGS\\GTAV', launch={'type': 'url', 'url': 'x'}, launchExeFallback=fb),
             mk(2, platform='epic', id='exe', title='Exe Game', installed=True, launch={'type': 'exe', 'path': 'x'}, launchExeFallback=fb),
             mk(3, platform='epic', id='nofb', title='No Fallback', installed=True, launch={'type': 'url', 'url': 'x'})]
    pg = await new_page(b, games, errs); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    labels = lambda: ev(pg, "[...document.querySelectorAll('.bp-d-actions .bp-btn')].map(b=>b.textContent)")
    await ev(pg, "bpOpenDetail(bp.list.find(g=>g.id=='gta'))")
    l = await labels(); check(l[:2] == ['▶ Играть', 'Запустить напрямую (exe)'], f'кнопки GTA: {l}')
    await pad(pg, DOWN); await pad(pg, A)
    check((await ev(pg, "window.__ran.at(-1)")) == {'key': 'epic:gta', 'kind': 'launchExe'}, 'A на «Запустить напрямую»')
    await ev(pg, "bpOpenDetail(bp.list.find(g=>g.id=='exe'))")
    l = await labels(); check('Запустить напрямую (exe)' not in l, f'кнопка при launch=exe: {l}')
    await ev(pg, "bpOpenDetail(bp.list.find(g=>g.id=='nofb'))")
    l = await labels(); check('Запустить напрямую (exe)' not in l, f'кнопка без запасного: {l}')
    await pg.close()

TESTS = [
 ('1', 'Вход: кнопка / Start / Guide / F11 + setFullScreen(true)', t_enter),
 ('2', 'Навигация, автоповтор, LT/RT, PageUp/PageDown', t_nav),
 ('3', 'Экран игры: кнопки, навигация, A/B/Esc', t_detail),
 ('4', 'X / Пробел — запуск', t_x),
 ('5', 'Разделы LB/RB, Q/E, Tab/Shift+Tab', t_tabs),
 ('6', 'Меню Start/M, bpOnStart, --bigpicture', t_menu),
 ('7', 'Выход: Back, F11, B, Esc', t_exit),
 ('8', 'Игнор ввода без фокуса окна', t_focus),
 ('9', 'Краевые: пусто, длинные/кириллица/XSS/без обложки, 2000 игр', t_edge),
 ('+', 'Мышь в режиме', t_mouse),
 ('10', 'Русская раскладка: Q/E/M по e.code', t_cyr),
 ('11', 'Q/E/M при Caps Lock/Shift', t_caps),
 ('12', 'Тост «Запускаю…» виден в режиме', t_toast),
 ('13', 'Меню поверх экрана игры, повторный вход', t_menu_detail),
 ('14', 'Длинное название на экране игры', t_longtitle),
 ('15', 'Выход из полноэкранного режима закрывает Big Picture', t_leavefs),
 ('16', 'Кнопка, зажатая при возврате фокуса, не срабатывает', t_blur_held),
 ('17', 'Геймпады не со standard-раскладкой игнорируются', t_nonstandard),
 ('18', 'Цикл опроса стартует/останавливается по наличию геймпада', t_poll_loop),
 ('19', 'Клавиатура: blur при входе, Ctrl+F и «/», Ctrl/Alt, e.repeat', t_kbd_misc),
 ('20', 'После пересканирования вкладка и фокус восстанавливаются', t_rescan_restore),
 ('21', 'Кнопка «Запустить напрямую (exe)» только при URL-запуске и запасном exe', t_exe_fallback),
 ('22', 'Меню: пункт «Обновить до X» при готовом обновлении', t_menu_update),
]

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
                tbs = traceback.extract_tb(e.__traceback__); tb = tbs[-2] if len(tbs) > 1 else tbs[-1]
                print(f'FAIL [{tid}] {name}\n     {e}  (test/ui_bigpicture.py:{tb.lineno})')
        await b.close()
    print(f'\n{len(TESTS)-fails}/{len(TESTS)} passed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
