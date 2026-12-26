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
navigator.getGamepads=()=>window.__nopad?[]:[window.__pad];
window.__focus=true; document.hasFocus=()=>window.__focus;
window.__fs=[]; window.__ran=[]; window.__helps=[]; window.__leaveFs=null; window.__auto={enabled:false,supported:true,portable:false,blockedBySystem:false,retargeted:false}; window.__autoCalls=[];
window.__rel=0; window.__min=0; window.__quit=0; window.__gsCb=null; window.__runRes=null; window.__runDelay=0;
const games = __GAMES__;
window.api = { getState: async()=>({library:{games,notes:[],scannedAt:Date.now()},settings:{steamApiKeySet:false,steamId:'',epicUser:null}}),
 scan: async()=>{window.__scans=(window.__scans||0)+1; return {games,notes:[],scannedAt:Date.now()}}, saveSettings:async s=>s, epicLogin:async()=>({}), epicLogout:async()=>({}),
 run: async(a)=>{window.__ran.push(a); if(window.__runDelay) await new Promise(f=>setTimeout(f,window.__runDelay)); if(window.__runThrow) throw new Error("Error invoking remote method 'run': Error: плохой запрос"); const r=window.__runRes||{ok:true}; if(window.__autoAway!==false && window.__gsCb && r.ok!==false) setTimeout(()=>window.__gsCb({key:a.key,state:'away'}),0); return r}, openHelp: async(k)=>{window.__helps.push(k);return true}, onLeaveFullScreen:(cb)=>{window.__leaveFs=cb}, setFullScreen: async(v)=>{window.__fs.push(v);return true},
 getAutostart: async()=>({...window.__auto}), setAutostart: async r=>{window.__autoCalls.push(r); window.__auto={...window.__auto,enabled:r.enabled}; return {...window.__auto}}, onProgress:()=>{},
 openMessenger: async id=>{(window.__msg=window.__msg||[]).push(id); await new Promise(r=>setTimeout(r,window.__msgDelay||0)); if(window.__msgThrow) throw new Error("Error invoking remote method 'open-messenger': Error: сбой"); return window.__msgRes||{ok:true,target:'app'}},
 getAppInfo: async()=>({version:'0.2.0',portable:true}), openReleases: async()=>{window.__rel++; return true}, minimizeWindow: async()=>{window.__min++; return true}, quitApp: async()=>{window.__quit++; return true},
 onGameState: cb=>{window.__gsCb=cb}, onPadHotkey: cb=>{window.__padHotkey=cb}, getUnblockState: async()=>({supported:false,marked:false,zoneId:null}), unblockSelf: async()=>({ok:true}) };
"""

results = []  # (id, name, status, detail)
bugs = []

async def new_page(browser, games, errs, pre='', vp=(1280, 800), start_bp=False):
    """Приложение всегда стартует в Big Picture. По умолчанию тесты начинают с обычного режима (bpExit + сброс журнала
    setFullScreen); start_bp=True оставляет состояние сразу после запуска."""
    pg = await browser.new_page(viewport={'width': vp[0], 'height': vp[1]})
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script(MOCK.replace('__GAMES__', json.dumps(games)) + pre)
    await pg.goto(URL); await pg.wait_for_timeout(500)
    if not start_bp: await pg.evaluate('bpExit(); window.__fs=[]')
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
    check(labels == ['▶ Играть', 'Открыть папку', 'Страница в магазине', '☆ В избранное', 'Скрыть', 'Назад'], f'кнопки Dota: {labels}')
    await pad(pg, DOWN); check(await ev(pg, "bp.detailFocus") == 1, 'down')
    await pad(pg, RIGHT); check(await ev(pg, "bp.detailFocus") == 2, 'right')
    await pad(pg, UP); await pad(pg, LEFT); check(await ev(pg, "bp.detailFocus") == 0, 'up/left')
    await pad(pg, UP); check(await ev(pg, "bp.detailFocus") == 5, 'цикл вверх с 0 на Назад')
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

MENU_ITEMS = ['Обновить библиотеку', 'Обычный режим', 'Discord', 'Telegram', 'WhatsApp', 'Запуск с Windows: выкл', 'Звуки: средне', 'Страница релизов', 'Свернуть лаунчер', 'Закрыть лаунчер']
menu_items = lambda pg: ev(pg, "[...document.querySelectorAll('.bp-menu-list .bp-btn')].map(b=>b.textContent)")

async def t_menu(b, errs):
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    await pad(pg, START); check(await screen(pg) == 'menu', 'Start → меню')
    items = await menu_items(pg)
    check(items == MENU_ITEMS, f'{items}')
    check(not any(('Big Picture при запуске' in i or 'Обновить до' in i) for i in items), 'старых пунктов быть не должно')
    await pad(pg, START); check(await screen(pg) == 'library', 'Start закрывает меню')
    await key(pg, 'm'); check(await screen(pg) == 'menu', 'M')
    await pad(pg, B); check(await screen(pg) == 'library' and await active(pg), 'B закрывает меню')
    await pg.wait_for_timeout(300); n0 = await ev(pg, "window.__scans||0")
    await key(pg, 'm'); await pad(pg, A); await pg.wait_for_timeout(200)
    check(await ev(pg, "window.__scans") == n0 + 1 and await screen(pg) == 'library', 'Обновить библиотеку')
    check('Найдено' in await ev(pg, "document.getElementById('toast').textContent"), 'тост результата сканирования')
    # Запуск с Windows: только enabled
    await key(pg, 'm'); await ev(pg, "bp.menuFocus=5; bpMenuRender()"); await pad(pg, A); await pg.wait_for_timeout(150)
    check(await ev(pg, "window.__autoCalls.at(-1)") == {'enabled': True}, 'Запуск с Windows: вкл')
    check('Запуск с Windows: вкл' == await ev(pg, "document.querySelectorAll('.bp-menu-list .bp-btn')[5].textContent"), 'надпись автозапуска вкл')
    await pad(pg, A); await pg.wait_for_timeout(150)
    check(await ev(pg, "window.__autoCalls.at(-1)") == {'enabled': False}, 'Запуск с Windows: выкл')
    check(await screen(pg) == 'menu', 'переключение автозапуска не закрывает меню')
    # Страница релизов: меню закрывается, вызывается openReleases
    await pad(pg, DOWN); await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__rel") == 1 and await screen(pg) == 'library', 'Страница релизов')
    # Свернуть лаунчер
    await key(pg, 'm'); await pad(pg, UP); await pad(pg, UP); await pad(pg, UP)  # цикл: с 0 вверх на «Закрыть», затем «Свернуть»
    await ev(pg, "bp.menuFocus=8; bpMenuRender()"); await pad(pg, A); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__min") == 1 and await screen(pg) == 'library', 'Свернуть лаунчер → minimizeWindow')
    # Закрыть лаунчер
    await key(pg, 'm'); await ev(pg, "bp.menuFocus=9; bpMenuRender()"); await pad(pg, A); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__quit") == 1, 'Закрыть лаунчер → quitApp')
    await pg.close()
    # Обычный режим
    pg = await new_page(b, lib_default(), errs); await pad(pg, START); await key(pg, 'm'); await pad(pg, DOWN); await pad(pg, A)
    check(not await active(pg) and (await fsl(pg))[-1] is False, 'Обычный режим')
    await pg.close()

async def t_messengers(b, errs):
    pg = await new_page(b, lib_default(), errs, start_bp=True)
    toast = lambda: ev(pg, "document.getElementById('toast').textContent")
    await pad(pg, START); await pad(pg, DOWN); await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__msg") == ['discord'] and await screen(pg) == 'library', 'Discord с геймпада, меню закрыто')
    await key(pg, 'm'); await pg.click('.bp-menu-list >> text=Telegram'); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__msg.at(-1)") == 'telegram' and await screen(pg) == 'library', 'Telegram мышью')
    await ev(pg, "window.__msgRes={ok:true,target:'web'}")
    await key(pg, 'm'); await ev(pg, "bp.menuFocus=4; bpMenuRender()"); await key(pg, 'Enter'); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__msg.at(-1)") == 'whatsapp' and await toast() == 'WhatsApp не установлен, открываю в браузере', await toast())
    await ev(pg, "window.__msgRes={ok:false,message:'Не удалось открыть Discord.'}; openMessenger('discord')"); await pg.wait_for_timeout(100)
    check(await toast() == 'Не удалось открыть Discord.' and await ev(pg, "document.getElementById('toast').classList.contains('err')"), await toast())
    await ev(pg, "window.__msgThrow=true; openMessenger('discord')"); await pg.wait_for_timeout(100)
    check(await toast() == 'сбой', await toast())
    await ev(pg, "window.__msgThrow=false; window.__msgRes=null; window.__msgDelay=200; window.__msg=[]; openMessenger('discord'); openMessenger('discord')"); await pg.wait_for_timeout(300)
    check(await ev(pg, "window.__msg") == ['discord'], 'двойное нажатие')
    await pg.close()
    # низкий экран: выбранный пункт всегда виден, увеличенный не обрезается, место под подсказки свободно
    for vp in ((1280, 720), (960, 540)):
        pg = await new_page(b, lib_default(), errs, start_bp=True, vp=vp)
        await key(pg, 'm')
        for i in [*range(len(await menu_items(pg))), 0]:
            await ev(pg, f"bp.menuFocus={i}; bpMenuRender()"); await pg.wait_for_timeout(150)
            r = await ev(pg, """(()=>{const q=s=>document.querySelector(s).getBoundingClientRect(); const f=q('.bp-menu-list .focused'),l=q('.bp-menu-list'),c=q('.bp-menu-card');
              return {ok: f.top>=l.top-1 && f.bottom<=l.bottom+1 && f.left>=l.left && f.right<=l.right && c.top>=0 && c.bottom<=innerHeight-70}})()""")
            check(r['ok'], f'{vp}: пункт {i} не виден целиком')
        await pg.close()
    # старый preload: пунктов и кнопок нет
    pg = await new_page(b, lib_default(), errs, "delete window.api.openMessenger;", start_bp=True)
    await key(pg, 'm'); check(not set(await menu_items(pg)) & {'Discord', 'Telegram', 'WhatsApp'}, 'пункты без openMessenger')
    check(await ev(pg, "document.getElementById('messengerBlock').classList.contains('hidden')"), 'раздел «Связь» без openMessenger')
    await pg.close()

async def t_menu_autostart_blocked(b, errs):  # AC-67 в меню BP
    pg = await new_page(b, lib_default(), errs, "window.__auto.blockedBySystem=true;", start_bp=True)
    await key(pg, 'm')
    check((await menu_items(pg))[5] == 'Запуск с Windows: отключён Windows', f'{await menu_items(pg)}')
    await ev(pg, "window.api.setAutostart=async r=>{window.__autoCalls.push(r); return {...window.__auto,enabled:false,blockedBySystem:true}}")
    await ev(pg, "bp.menuFocus=5; bpMenuRender()"); await pad(pg, A); await pg.wait_for_timeout(150)
    t = await ev(pg, "document.getElementById('toast').textContent")
    check('Windows отключила автозапуск' in t and 'Диспетчере задач' in t, f'тост: {t!r}')
    await pg.close()
    # тост про перенацеливание виден в Big Picture
    pg = await new_page(b, lib_default(), errs, "window.__auto.retargeted=true;", start_bp=True)
    check(await ev(pg, "document.getElementById('toast').textContent") == 'Автозапуск перенастроен на этот файл', 'тост retargeted в BP')
    await pg.close()

async def t_start_in_bp(b, errs):  # AC-3, AC-5, AC-21
    for pre in ('', "localStorage.setItem('bpOnStart','0');", "localStorage.setItem('bpOnStart','1');"):
        pg = await new_page(b, lib_default(), errs, pre, start_bp=True)
        check(await active(pg) and await screen(pg) == 'library', f'старт: сразу Big Picture ({pre!r})')
        check(await ev(pg, "document.body.classList.contains('bp-on') && !document.getElementById('bp').classList.contains('hidden')"), 'bp виден')
        await pg.close()
    # сразу видна сетка из кэша
    pg = await new_page(b, lib_default(), errs, start_bp=True)
    check(await ev(pg, "document.querySelectorAll('#bpGrid .bp-card').length") > 0, 'сетка из кэша видна сразу')
    # старый localStorage не влияет на выход: после «Обычный режим» и перезагрузки снова BP
    await ev(pg, "bpExit()"); await pg.reload(); await pg.wait_for_timeout(500)
    check(await active(pg), 'после перезагрузки снова Big Picture')
    await pg.close()
    # до прихода библиотеки не показываем «пусто»
    pg = await new_page(b, lib_default(), errs, "const o=window.api.getState; window.api.getState=()=>new Promise(r=>{window.__release=()=>o().then(r)});", start_bp=True)
    t = await ev(pg, "document.getElementById('bpGrid').textContent")
    check('пока пусто' not in t and 'Загрузка' in t, f'до загрузки библиотеки: {t!r}')
    await ev(pg, "window.__release()"); await pg.wait_for_timeout(200)
    check(await ev(pg, "document.querySelectorAll('#bpGrid .bp-card').length") == 3, 'после загрузки сетка (установленные во вкладке «Недавние»)')
    await pg.close()

async def t_focus_recent(b, errs):  # AC-8: выделена последняя играная карточка вкладки «Недавние»
    games = lib_default(); games[2]['lastPlayed'] = 2000; games[0]['lastPlayed'] = 1000
    pg = await new_page(b, games, errs, start_bp=True)
    check(await tabname(pg) == 'Недавние' and await focus(pg) == 0, 'старт: вкладка «Недавние», фокус 0')
    check(await ev(pg, "bp.list[0].title") == 'Fortnite', 'первой идёт последняя играная')
    check('focused' in await ev(pg, "document.querySelector('#bpGrid .bp-card').className"), 'карточка выделена')
    await pg.close()

async def t_pad_notice(b, errs):  # AC-7, AC-9, AC-35, AC-37
    notice = lambda pg: ev(pg, "(document.querySelector('.bp-notice')||{}).textContent||''")
    # геймпад не «разбужен»
    pg = await new_page(b, lib_default(), errs, "window.__nopad=true;", start_bp=True)
    check(await notice(pg) == 'Нажмите любую кнопку геймпада', f'подсказка: {await notice(pg)!r}')
    check(await ev(pg, "document.getElementById('bpPad').textContent") == '', 'значка геймпада нет')
    hints = await ev(pg, "document.getElementById('bpHints').textContent")
    check('Enter' in hints and 'Esc Меню' in hints and 'F11' in hints and 'Start' not in hints, f'подсказки клавиатуры без геймпада: {hints!r}')
    # первое нажатие: геймпад виден
    await ev(pg, "window.__nopad=false; window.dispatchEvent(Object.assign(new Event('gamepadconnected'),{gamepad:window.__pad}))"); await pg.wait_for_timeout(120)
    check(await notice(pg) == '', 'подсказка исчезла')
    check(await ev(pg, "document.getElementById('bpPad').textContent") == '🎮', 'значок геймпада')
    hints = await ev(pg, "document.getElementById('bpHints').textContent")
    check('Start' in hints and 'Enter' not in hints, f'подсказки геймпада после подключения: {hints!r}')
    # отключили: подсказки клавиатуры, значка нет, подсказка «нажмите» не возвращается
    await ev(pg, "window.__nopad=true; window.dispatchEvent(new Event('gamepaddisconnected'))"); await pg.wait_for_timeout(100)
    check(await ev(pg, "document.getElementById('bpPad').textContent") == '' and await notice(pg) == '', 'после отключения')
    check('Enter' in await ev(pg, "document.getElementById('bpHints').textContent"), 'после отключения - подсказки клавиатуры')
    await pg.close()
    # нажали клавишу/мышь: подсказка про геймпад скрывается
    pg = await new_page(b, lib_default(), errs, "window.__nopad=true;", start_bp=True)
    await key(pg, 'ArrowRight')
    check(await notice(pg) == '' and await focus(pg) == 1, 'клавиатура работает, подсказка скрыта')
    await pg.close()
    # нестандартная раскладка
    pg = await new_page(b, lib_default(), errs, "window.__pad.mapping='';", start_bp=True)
    n = await notice(pg)
    check(n == 'Геймпад не поддерживается: подключите Xbox-совместимый (XInput) или включите Steam Input', f'нестандартный: {n!r}')
    await pad(pg, RIGHT); check(await focus(pg) == 0, 'нестандартный геймпад не управляет')
    await key(pg, 'ArrowRight'); check(await focus(pg) == 1 and await notice(pg) == n, 'клавиатура работает, сообщение остаётся')
    await pg.close()
    # стандартный геймпад: сообщений нет, без ошибок
    pg = await new_page(b, lib_default(), errs, start_bp=True)
    check(await notice(pg) == '', 'при стандартном геймпаде сообщений нет'); await pg.close()
    # поиск: подсказка клавиатуры без геймпада (AC-35)
    pg = await new_page(b, lib_default(), errs, "window.__nopad=true;", start_bp=True)
    await key(pg, '/'); check(await screen(pg) == 'search', '/ открывает поиск')
    check('Клавиатура' in await ev(pg, "document.getElementById('bpHints').textContent"), 'подсказка клавиатуры в поиске')
    await pg.close()

async def t_exit(b, errs):  # AC-20, AC-22: с главного экрана B/Back/Backspace не выходят, Esc открывает меню; выход - меню, F11, ✕
    pg = await new_page(b, lib_default(), errs); await pad(pg, START)
    for name, act in (('Back', lambda: pad(pg, BACK)), ('B', lambda: pad(pg, B)), ('Backspace', lambda: key(pg, 'Backspace'))):
        await act(); check(await active(pg) and await screen(pg) == 'library', f'{name} на главном экране не должен выходить')
    # Esc: меню открывается и закрывается, из Big Picture не выходит; автоповтор удержания меню не переключает
    await key(pg, 'Escape'); check(await active(pg) and await screen(pg) == 'menu', 'Esc на главном экране открывает меню')
    await key(pg, 'Escape'); check(await active(pg) and await screen(pg) == 'library', 'второй Esc закрывает меню')
    await pg.keyboard.down('Escape'); await pg.keyboard.down('Escape'); await pg.keyboard.down('Escape')
    check(await screen(pg) == 'menu', 'удержание Esc не закрывает меню'); await pg.keyboard.up('Escape'); await key(pg, 'Escape')
    # из карточки игры Esc по-прежнему возвращает в библиотеку, меню не открывает
    await ev(pg, "bpOpenDetail(bp.list[bp.focus]||state.games[0])"); await key(pg, 'Escape'); check(await screen(pg) == 'library', 'Esc из карточки - библиотека')
    check(await fsl(pg) == [True], f'setFullScreen: {await fsl(pg)}')
    await key(pg, 'F11'); check(not await active(pg) and (await fsl(pg)) == [True, False], 'F11 выход')
    check(await ev(pg, "document.getElementById('bp').classList.contains('hidden')"), 'bp скрыт')
    await key(pg, 'F11'); check(await active(pg), 'F11 вход')
    await ev(pg, "bp.tab=1;bpRender()"); await pad(pg, A); check(await screen(pg) == 'detail', 'detail')
    await pad(pg, BACK); check(await active(pg) and await screen(pg) == 'detail', 'Back на экране игры не выходит')
    await pad(pg, B); check(await active(pg) and await screen(pg) == 'library', 'B с экрана игры - назад в библиотеку')
    await key(pg, 'm'); await key(pg, 'F11'); check(not await active(pg), 'F11 из меню')
    await key(pg, 'F11'); await pad(pg, HOME); check(await screen(pg) == 'menu', 'Guide в режиме = меню')
    await pad(pg, B); await pg.click('#bpExitBtn'); check(not await active(pg), 'кнопка ✕ мышью')
    await pad(pg, START); check(await active(pg) and await screen(pg) == 'library', 'повторный вход чистый')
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
    await pad(pg, B); check(await active(pg), 'пустая: B не выходит'); await ev(pg, 'bpExit()')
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

NOAWAY = 'window.__autoAway=false;'  # заглушка по умолчанию шлёт away сразу после run (игра «появилась»)
ov_visible = lambda pg: ev(pg, "!document.getElementById('bpLaunch').classList.contains('hidden')")
ov_text = lambda pg: ev(pg, "document.getElementById('bpLaunch').innerText")

async def t_toast(b, errs):  # AC-10: индикатор «Запускается…» виден поверх Big Picture
    pg = await new_page(b, lib_default(), errs, NOAWAY); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, X); await pg.wait_for_timeout(100)
    vis = await ev(pg, """(()=>{const t=document.getElementById('bpLaunch');if(t.classList.contains('hidden'))return 'hidden';
      const r=t.querySelector('.bp-launch-card').getBoundingClientRect();const el=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return t.contains(el)?'top':'covered by '+(el&&(el.id||el.className))})()""")
    check(vis == 'top', f'оверлей «Запускается…» не виден поверх Big Picture: {vis}')
    t = await ov_text(pg); check('Запускается' in t and 'Dota 2' in t, f'текст оверлея: {t!r}')
    await pg.close()

async def t_launch_overlay(b, errs):  # AC-10, AC-11, AC-18, AC-19
    pg = await new_page(b, lib_default(), errs, NOAWAY + "window.__runDelay=700;"); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    t0 = await ev(pg, "performance.now()")
    await pad(pg, X, 40)
    check(await ov_visible(pg), 'оверлей не показан до ответа main')
    check('B — скрыть это окно' in await ov_text(pg), f'подсказка про B сразу: {await ov_text(pg)!r}')
    check(await ev(pg, "getComputedStyle(document.getElementById('bpHints')).visibility") == 'hidden', 'подсказки экрана под оверлеем скрыты')
    # повторное A/X до ответа не шлёт второй run
    await pad(pg, X); await pad(pg, A); await key(pg, 'Enter'); await key(pg, ' ')
    check(await ev(pg, "window.__ran.length") == 1, f'повторный run до ответа: {await ev(pg, "window.__ran")}')
    await pg.wait_for_timeout(800)
    check(await ov_visible(pg), 'после ok оверлей остаётся до away')
    check('Игра не появилась' not in await ov_text(pg), 'подсказка про сворачивание раньше срока')
    # пока оверлей виден, ввод библиотеки заблокирован
    await pad(pg, RIGHT); await pad(pg, RB)
    check(await focus(pg) == 0 and await tabname(pg) == 'Установленные', 'ввод библиотеки при оверлее')
    await pad(pg, A)
    check(await ev(pg, "window.__min") == 0 and await ov_visible(pg), 'A до 15 с не сворачивает')
    # away: оверлей скрыт
    await ev(pg, "window.__gsCb({key:'steam:1',state:'away'})"); await pg.wait_for_timeout(80)
    check(not await ov_visible(pg), 'away не скрыл оверлей')
    # returned: игра первая в «Недавних», фокус на ней, зажатая кнопка не нажатие
    await ev(pg, "window.__pad.buttons[5].pressed=true"); await pg.wait_for_timeout(60)  # RB зажат
    await ev(pg, "window.__gsCb({key:'epic:3',state:'returned'})"); await pg.wait_for_timeout(120)
    check(await tabname(pg) == 'Недавние' and await ev(pg, "bp.list[0].title") == 'Fortnite' and await focus(pg) == 0, 'returned: Недавние, игра первая, фокус')
    await ev(pg, "window.__pad.buttons[5].pressed=false"); await pg.wait_for_timeout(100)
    check(await tabname(pg) == 'Недавние', 'зажатая при возврате RB не должна переключать вкладку')
    await pad(pg, RB); check(await tabname(pg) == 'Установленные', 'после отпускания кнопки работают')
    await pg.close()

async def t_status_hints(b, errs):  # метка «Не установлена», «Играть» только для запускаемой игры, B/Esc в оверлее
    games = [mk(1, title='Аврора', installed=True, launch={'type': 'url', 'url': 'x'}), mk(2, title='Буря', installed=False, launch=None), mk(3, title='Вектор', installed=True, launch=None)]
    badge = lambda pg, sel: ev(pg, "[...document.querySelectorAll('" + sel + " .bp-card')].map(c=>{const e=c.querySelector('.bp-inst');return [c.querySelector('.bp-name').textContent, e.textContent, getComputedStyle(e).opacity]})")
    hint = lambda pg: ev(pg, "document.getElementById('bpHints').textContent")
    pg = await new_page(b, games, errs, NOAWAY); await pad(pg, START)
    await ev(pg, "bp.tab=bpTabs().findIndex(t=>t.id==='all'); bp.focus=0; bpRender()"); await pg.wait_for_timeout(300)
    order = await ev(pg, "bp.list.map(g=>g.title)")
    for i, name in enumerate(order):
        await ev(pg, f"bp.focus={i}; bpUpdateFocus(false)"); await pg.wait_for_timeout(250)
        check(('Играть' in await hint(pg)) == (name == 'Аврора'), f'библиотека, {name}: {await hint(pg)!r}')
        for n, txt, op in await badge(pg, '#bpGrid'):
            want = ('Не установлена', '1') if n == 'Буря' else ('● Установлена', '1' if n == name else '0')
            check((txt, op) == want, f'метка {n} при фокусе на {name}: {txt} {op}')
    await pad(pg, Y); await ev(pg, "bp.search.f.platforms=['steam']; bpSUpdate(true); bpSZone('results')"); await pg.wait_for_timeout(300)
    check(await ev(pg, "bp.search.list.length") == 3, 'в выдаче все три игры')
    check(['Буря', 'Не установлена', '1'] in await badge(pg, '#bpSGrid'), 'метка в поиске')
    for i, name in enumerate(await ev(pg, "bp.search.list.map(g=>g.title)")):
        await ev(pg, f"bp.search.resFocus={i}; bpSResFocus(false)")
        check(('Играть' in await hint(pg)) == (name == 'Аврора'), f'поиск, {name}: {await hint(pg)!r}')
    await pad(pg, B); check(await screen(pg) == 'library', 'поиск закрыт')
    await ev(pg, "bp.focus=bp.list.findIndex(g=>g.title==='Аврора'); bpUpdateFocus(false)")
    await pad(pg, X); check(await ov_visible(pg), 'оверлей')
    # геймпад отключили: подпись сразу для клавиатуры
    await ev(pg, "window.__nopad=true; window.dispatchEvent(new Event('gamepaddisconnected'))"); await pg.wait_for_timeout(80)
    check('Esc — скрыть это окно' in await ov_text(pg), f'подсказка без геймпада: {await ov_text(pg)!r}')
    await key(pg, 'Escape'); check(not await ov_visible(pg), 'Esc скрыл оверлей')
    check(await ev(pg, "getComputedStyle(document.getElementById('bpHints')).visibility") == 'visible' and 'Пробел' in await hint(pg), 'подсказки вернулись')
    await pg.close()

async def t_launch_hint(b, errs):  # через 15 с без away - подсказка и A сворачивает
    pg = await new_page(b, lib_default(), errs, NOAWAY); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, X); await pg.wait_for_timeout(14400)
    check('Игра не появилась' not in await ov_text(pg), 'подсказка раньше 15 с')
    await pg.wait_for_timeout(1000)
    t = await ov_text(pg); check('Игра не появилась? A — свернуть лаунчер' in t, f'подсказка: {t!r}')
    await pad(pg, A); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__min") == 1 and not await ov_visible(pg), 'A: minimizeWindow и оверлей скрыт')
    await pg.close()

async def t_launch_errors(b, errs):  # AC-15, AC-72
    msgs = {'ELEVATION': 'Для этой игры нужны права администратора. Запустите её из клиента платформы или от имени администратора.',
            'NO_CLIENT': 'Не найден клиент Steam. Установите его и попробуйте снова.'}
    for code, msg in msgs.items():
        for closer in ('a', 'b', 'enter', 'esc'):
            pg = await new_page(b, lib_default(), errs, "window.__runRes={ok:false,code:'%s',message:%s};" % (code, json.dumps(msg, ensure_ascii=False)))
            await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
            await pad(pg, X); await pg.wait_for_timeout(120)
            t = await ov_text(pg)
            check(msg in t and 'Не удалось запустить игру' in t, f'{code}: текст {t!r}')
            check('Запускается' not in t, 'индикатор ожидания должен смениться ошибкой')
            await pad(pg, RIGHT); await pad(pg, DOWN); check(await focus(pg) == 0 and await ov_visible(pg), 'ввод при ошибке заблокирован')
            if closer == 'a': await pad(pg, A)
            elif closer == 'b': await pad(pg, B)
            elif closer == 'enter': await key(pg, 'Enter')
            else: await key(pg, 'Escape')
            check(not await ov_visible(pg), f'{code}: {closer} не закрыл окно ошибки')
            check(await active(pg) and await screen(pg) == 'library', 'лаунчер продолжает работать')
            await pad(pg, RIGHT); check(await focus(pg) == 1, 'после закрытия ввод работает')
            await pg.close()
    # исключение IPC: понятный текст без префикса
    pg = await new_page(b, lib_default(), errs, "window.__runThrow=true;"); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, X); await pg.wait_for_timeout(120); t = await ov_text(pg)
    check('плохой запрос' in t and 'Error invoking' not in t, f'исключение: {t!r}')
    await pg.close()
    # ошибка не-игрового действия из экрана игры
    pg = await new_page(b, lib_default(), errs, "window.__runRes={ok:false,code:'OPEN_FAILED',message:'Не удалось открыть клиент платформы.'};"); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, A); await ev(pg, "bp.detailFocus=2; bpDetailFocus()"); await pad(pg, A); await pg.wait_for_timeout(100)
    t = await ov_text(pg); check('Не удалось открыть клиент платформы.' in t and 'Не удалось выполнить действие' in t, f'store: {t!r}')
    await pg.close()
    # HTML в сообщении не исполняется
    pg = await new_page(b, lib_default(), errs, "window.__runRes={ok:false,code:'FAILED',message:'<img src=x onerror=window.__xss=1>'};"); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, X); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__xss") is None and await ev(pg, "document.querySelector('#bpLaunch img')") is None, 'XSS в message')
    await pg.close()

async def t_launch_duplicate(b, errs):  # main: duplicate - оверлей не остаётся
    pg = await new_page(b, lib_default(), errs, "window.__runRes={ok:true,duplicate:true};"); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, X); await pg.wait_for_timeout(150)
    check(not await ov_visible(pg) and await ev(pg, "window.__ran.length") == 1, 'duplicate: оверлея нет')
    check(await ev(pg, "recent['steam:1']") is None, 'duplicate не обновляет «Недавние»')
    toast = await ev(pg, "(()=>{const t=document.querySelector('#toast');return t&&!t.classList.contains('hidden')?t.textContent:''})()")
    check('уже запускается' in toast, f'duplicate: нет тоста {toast!r}')
    await pg.close()

async def t_launch_normal_mode(b, errs):  # обычный режим: тост с message, повтор до ответа блокируется
    pg = await new_page(b, lib_default(), errs, "window.__runRes={ok:false,code:'ELEVATION',message:'Для этой игры нужны права администратора.'}; window.__runDelay=300;")
    g = "state.games.find(g=>g.title=='Dota 2')"
    await ev(pg, f"run({g},'launch'); run({g},'launch')"); await pg.wait_for_timeout(500)
    check(await ev(pg, "window.__ran.length") == 1, 'второй run до ответа')
    t = await ev(pg, "document.getElementById('toast').textContent"); cls = await ev(pg, "document.getElementById('toast').className")
    check(t == 'Для этой игры нужны права администратора.' and 'err' in cls, f'тост: {t!r} {cls!r}')
    await ev(pg, "window.__runRes={ok:true}"); await ev(pg, f"run({g},'launch')"); await pg.wait_for_timeout(100)
    check('Запускаю' in await ev(pg, "document.getElementById('toast').textContent"), 'успех: тост')
    await pg.close()

async def t_launch_exit_hides(b, errs):
    pg = await new_page(b, lib_default(), errs, NOAWAY + "window.__runDelay=2000;"); await pad(pg, START); await ev(pg, "bp.tab=1; bpRender()")
    await pad(pg, X); check(await ov_visible(pg), 'оверлей'); await key(pg, 'F11')
    check(not await active(pg) and not await ov_visible(pg), 'выход в обычный режим скрывает оверлей')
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
    # с AC33 Ctrl+F и «/» открывают поиск Big Picture (раньше блокировались); закрываем и идём дальше
    check(await screen(pg) == 'search', 'Ctrl+F / «/» должны открыть экран поиска Big Picture')
    await key(pg, 'Escape'); check(await screen(pg) == 'library', 'Esc закрывает поиск')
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

async def t_pad_hotkey(b, errs):
    async def press(pg, v, ms=120):
        await pg.evaluate(f"window.__pad.buttons[{START}].pressed={v}"); await pg.wait_for_timeout(ms)
    async def summon(pg, start_visible):
        await ev(pg, "window.__focus=false"); await pg.wait_for_timeout(60)
        await ev(pg, f"window.__padHotkey(); window.__pad.buttons[{START}].pressed={start_visible}; window.__focus=true")
        await pg.wait_for_timeout(120)
    pg = await new_page(b, lib_default(), errs, start_bp=True)
    await summon(pg, 'true')
    await pg.wait_for_timeout(700)  # держим дольше времени ожидания
    check(await screen(pg) == 'library', 'удерживаемый Start открыл меню')
    await press(pg, 'false'); await press(pg, 'true')
    check(await screen(pg) == 'menu', 'после отпускания Start не открывает меню')
    await press(pg, 'false'); await press(pg, 'true'); await press(pg, 'false')
    check(await screen(pg) == 'library', 'меню не закрылось')
    # зажатая кнопка появилась в данных геймпада не с первого кадра с фокусом
    await summon(pg, 'false'); await press(pg, 'true')
    check(await screen(pg) == 'library', 'запоздавший в данных Start открыл меню')
    await press(pg, 'false')
    # отпустили раньше, чем лаунчер получил фокус: следующее нажатие обычное
    await summon(pg, 'false'); await pg.wait_for_timeout(700); await press(pg, 'true')
    check(await screen(pg) == 'menu', 'короткое нажатие после вызова потерялось')
    await press(pg, 'false'); await pg.close()
    # обычный режим: вход по enter-big-picture, удерживаемый Start меню не открывает
    pg = await new_page(b, lib_default(), errs)
    await ev(pg, "window.__focus=false"); await pg.wait_for_timeout(60)
    await ev(pg, f"window.__padHotkey(); bpEnter(); window.__pad.buttons[{START}].pressed=true; window.__focus=true")
    await pg.wait_for_timeout(200)
    check(await active(pg) and await screen(pg) == 'library', 'из обычного режима: меню открылось')
    await pg.close()

async def t_pad_hotkey_edges(b, errs):
    async def setb(pg, i, v, ms=120):
        await pg.evaluate(f"window.__pad.buttons[{i}].pressed={v}"); await pg.wait_for_timeout(ms)
    async def summon(pg, held='true'):
        await ev(pg, "window.__focus=false"); await pg.wait_for_timeout(60)
        await ev(pg, f"window.__padHotkey(); window.__pad.buttons[{START}].pressed={held}; window.__focus=true")
        await pg.wait_for_timeout(120)
    pg = await new_page(b, lib_default(), errs, start_bp=True)
    # другие кнопки при зажатом Start работают
    await summon(pg)
    t0 = await tabname(pg); await setb(pg, RB, 'true'); await setb(pg, RB, 'false')
    check(await tabname(pg) != t0, 'RB заблокирован, пока зажат Start')
    await setb(pg, START, 'false')
    # отпустил и нажал снова быстрее 500 мс: законное нажатие проходит
    await summon(pg); await setb(pg, START, 'false', 60); await setb(pg, START, 'true')
    check(await screen(pg) == 'menu', 'повторное нажатие сразу после отпускания потерялось')
    await setb(pg, START, 'false'); await setb(pg, START, 'true'); await setb(pg, START, 'false')
    # фокус не получен долго (окно админа), потом пользователь вернулся сам и нажал Start через 600 мс
    await ev(pg, "window.__focus=false; window.__padHotkey()"); await pg.wait_for_timeout(900)
    await ev(pg, "window.__focus=true"); await pg.wait_for_timeout(600); await setb(pg, START, 'true')
    check(await screen(pg) == 'menu', 'нажатие через 600 мс после фокуса проглочено')
    await setb(pg, START, 'false'); await setb(pg, START, 'true'); await setb(pg, START, 'false')
    # фокус потерян и вернулся, пока Start всё ещё зажат
    await summon(pg); await ev(pg, "window.__focus=false"); await pg.wait_for_timeout(700)
    await ev(pg, "window.__focus=true"); await pg.wait_for_timeout(700)
    check(await screen(pg) == 'library', 'после повторного фокуса удерживаемый Start открыл меню')
    await setb(pg, START, 'false'); await setb(pg, START, 'true')
    check(await screen(pg) == 'menu', 'после этого Start не работает')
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
    # GOG: запуск через Galaxy (type client) тоже даёт запасной exe без проверки источника
    await ev(pg, "state.games.push({platform:'gog',id:'77',title:'GOG Game',installed:true,owned:true,launch:{type:'client',exe:'C:\\\\G\\\\GalaxyClient.exe'},launchExeFallback:{type:'exe',path:'C:\\\\g.exe'}}); bpOpenDetail(state.games.at(-1))")
    l = await labels(); check(l[:2] == ['▶ Играть', 'Запустить напрямую (exe)'], f'GOG client: {l}')
    await pg.close()


# ---------------------------------------------------------------- поиск (C1, C2)

LAUNCH = {'type': 'url', 'url': 'x'}

def lib_search():
    """Игры с жанрами (канонические id) для экрана поиска."""
    return [
      mk(1, platform='gog', title='The Witcher 3: Wild Hunt', installed=True, launch=LAUNCH, genres=['rpg', 'action'], lastPlayed=3000),
      mk(2, title='The Witcher 2: Assassins of Kings', genres=['rpg']),
      mk(3, title='Dota 2', installed=True, launch=LAUNCH, genres=['strategy'], lastPlayed=2000),
      mk(4, title='Cyberpunk 2077', genres=['rpg', 'shooter']),
      mk(5, title='Counter-Strike 2', installed=True, launch=LAUNCH, genres=['shooter']),
      mk(6, platform='epic', title='Fortnite', installed=True, launch=LAUNCH, genres=['shooter'], lastPlayed=1000),
      mk(7, platform='epic', title='Alan Wake 2', genres=['horror', 'adventure']),
      mk(8, platform='gog', title='Disco Elysium', genres=['rpg']),
      mk(9, platform='ubisoft', title='Rayman Legends', installed=True, launch=LAUNCH, genres=[]),
      mk(10, platform='gog', title='Ведьмак 3: Дикая Охота', installed=True, launch=LAUNCH, genres=['rpg']),
      mk(11, title='Portal 2', installed=True, launch=LAUNCH, genres=['puzzle']),
      mk(12, title='Hades', installed=True, launch=LAUNCH, genres=['action']),
    ]

S = lambda pg, expr: ev(pg, f"bp.search.{expr}")

async def sopen(b, errs, games=None, pre='', vp=(1280, 800)):
    pg = await new_page(b, games if games is not None else lib_search(), errs, pre, vp)
    await pad(pg, START); await pad(pg, Y)
    check(await screen(pg) == 'search', 'Y не открыл поиск')
    return pg

async def goto_key(pg, ch):
    """Двигает фокус клавиатуры D-pad-командами до клавиши ch (без нажатия)."""
    for _ in range(60):
        cur = await ev(pg, "(()=>{const s=bp.search,m=s.keys[s.kf];return [m.k,m.row,m.x]})()")
        tgt = await ev(pg, "(c=>{const m=bp.search.keys.find(k=>k.k===c);return m?[m.k,m.row,m.x]:null})(%s)" % json.dumps(ch))
        check(tgt is not None, f'нет клавиши {ch!r} в раскладке')
        if cur[0] == tgt[0]: return
        cmd = 'down' if cur[1] < tgt[1] else 'up' if cur[1] > tgt[1] else ('right' if tgt[2] > cur[2] else 'left')
        await ev(pg, f"bpInput('{cmd}')")
    raise AssertionError(f'не дошли до {ch!r}')

async def typ(pg, text):
    for ch in text:
        await goto_key(pg, '@space' if ch == ' ' else ch)
        await ev(pg, "bpInput('a')")

text_of = lambda pg: ev(pg, "document.getElementById('bpSText').textContent")
zone = lambda pg: ev(pg, "bp.search.zone")
titles = lambda pg: ev(pg, "bp.search.list.map(g=>g.title)")
hints = lambda pg: ev(pg, "document.getElementById('bpHints').textContent")
count_txt = lambda pg: ev(pg, "(e=>e.style.visibility==='hidden'?'':e.textContent)(document.getElementById('bpSCount'))")
focused_key = lambda pg: ev(pg, "(e=>e&&e.dataset.k)(document.querySelector('#bpKb .bp-key.focused'))")
chips_txt = lambda pg: ev(pg, "[...document.querySelectorAll('#bpSChips .bp-chip')].map(c=>c.textContent)")

async def dkey(pg, key, code=None, **kw):
    """Физическая клавиша в произвольной раскладке: dispatch с заданными key/code."""
    opts = json.dumps({'key': key, 'code': code or '', 'bubbles': True, 'cancelable': True, **kw})
    await pg.evaluate("o=>document.dispatchEvent(new KeyboardEvent('keydown',o))", json.loads(opts))
    await pg.wait_for_timeout(30)

async def t_s_open(b, errs):
    pg = await new_page(b, lib_search(), errs); await pad(pg, START)
    h = await hints(pg); check('Поиск' in h and 'Y' in h, f'в подсказках библиотеки нет «Y Поиск»: {h}')
    await ev(pg, "bp.tab=1; bpRender(); bp.focus=2; bpUpdateFocus(false)")
    await pad(pg, Y)  # AC25
    check(await screen(pg) == 'search' and await zone(pg) == 'keys', 'Y: экран/зона')
    check(await ev(pg, "!document.getElementById('bpSearch').classList.contains('hidden') && document.getElementById('bpGrid').classList.contains('hidden')"), 'контейнеры')
    check(await focused_key(pg) == 'й', f'начальный фокус: {await focused_key(pg)}')
    check(await ev(pg, "document.querySelector('#bpKb').children.length") == 5, '5 рядов')
    check(await ev(pg, "document.getElementById('bpSPh').offsetParent!==null"), 'подсказка «Введите название игры»')
    check(await count_txt(pg) == '', 'счётчик при пустой строке скрыт')
    check(await ev(pg, "document.querySelector('.bp-s-section').textContent") == 'Недавно запущенные', 'раздел недавних')
    check(await titles(pg) == ['The Witcher 3: Wild Hunt', 'Dota 2', 'Fortnite'], f'недавние: {await titles(pg)}')
    h = await hints(pg); check('Язык' in h and 'Закрыть' in h, f'подсказки keys/пусто: {h}')
    await pad(pg, B); check(await screen(pg) == 'library' and await tabname(pg) == 'Установленные' and await focus(pg) == 2, 'B закрыл поиск и вернул вкладку/фокус')
    check(await ev(pg, "document.getElementById('bpGrid').classList.contains('hidden')") is False, 'сетка библиотеки видна')
    # Ctrl+F и «/» (AC33)
    await key(pg, 'Control+f'); check(await screen(pg) == 'search', 'Ctrl+F'); await key(pg, 'Escape'); check(await screen(pg) == 'library', 'Esc')
    await key(pg, '/'); check(await screen(pg) == 'search', '«/»')
    check(await text_of(pg) == '', '«/» не должен попасть в строку'); await key(pg, 'Escape')
    # в экране игры и в меню поиск не открывается
    await pad(pg, A); check(await screen(pg) == 'detail', 'detail')
    await key(pg, 'Control+f'); await key(pg, '/'); await pad(pg, Y)
    check(await screen(pg) == 'detail' and not await ev(pg, "bp.search.open"), 'в экране игры поиск открыться не должен')
    await pad(pg, B); await pad(pg, START); await key(pg, 'Control+f'); await pad(pg, Y)
    check(await screen(pg) == 'menu' and not await ev(pg, "bp.search.open"), 'в меню поиск не открывается')
    await pg.close()

async def t_s_type_pad(b, errs):
    pg = await sopen(b, errs)
    # реальные нажатия геймпада: вправо x4 -> «е», A; вниз -> ряд 3, A
    for _ in range(4): await pad(pg, RIGHT)
    check(await focused_key(pg) == 'е', f'фокус после 4x вправо: {await focused_key(pg)}')
    await pad(pg, A); check(await text_of(pg) == 'е', 'A ввёл символ')
    await pad(pg, DOWN); check(await ev(pg, "bp.search.keys[bp.search.kf].row") == 2, 'вниз -> ряд 3')
    await pad(pg, A); t = await text_of(pg); check(len(t) == 2, f'второй символ: {t!r}')
    await pad(pg, X); check(await text_of(pg) == 'е', 'X стирает символ')
    await pad(pg, Y); check(await text_of(pg) == 'е ', 'Y = пробел')
    check('Результаты' in await hints(pg) and 'Очистить' in await hints(pg), f'подсказки при непустой строке: {await hints(pg)}')
    await pad(pg, B); check(await text_of(pg) == '' and await screen(pg) == 'search' and await zone(pg) == 'keys', 'B очищает строку, поиск остаётся')
    await pad(pg, B); check(await screen(pg) == 'library', 'второй B закрывает поиск')
    await pg.close()
    # AC26/AC28: выдача обновляется после каждого символа; цифра, дефис, апостроф, очистить, стереть
    pg = await sopen(b, errs)
    await ev(pg, "bpInput('lb')"); check(await S(pg, 'lang') == 'en', 'LB: EN')
    for ch in 'witcher':
        await goto_key(pg, ch); await ev(pg, "bpInput('a')")
        same = await ev(pg, "(()=>{const s=bp.search; const exp=GLSearch.search(state.games,s.q).map(r=>keyOf(r.game)); return JSON.stringify(exp)===JSON.stringify(s.list.map(keyOf))})()")
        check(same, f'выдача после «{ch}» не совпала с GLSearch.search')
    check(await text_of(pg) == 'witcher', 'строка'); check((await titles(pg))[0] == 'The Witcher 3: Wild Hunt', f'первая: {await titles(pg)}')
    check(await count_txt(pg) == f"Найдено {len(await titles(pg))} из 12", f'счётчик: {await count_txt(pg)}')
    info = await ev(pg, "document.getElementById('bpSInfo').textContent"); check('Лучшее совпадение' in info and 'The Witcher 3' in info, f'инфо: {info}')
    await goto_key(pg, '1'); await ev(pg, "bpInput('a')"); await goto_key(pg, '-'); await ev(pg, "bpInput('a')"); await goto_key(pg, "'"); await ev(pg, "bpInput('a')")
    check(await text_of(pg) == "witcher1-'", 'цифра, дефис, апостроф')
    await goto_key(pg, '@bksp'); await ev(pg, "bpInput('a')"); check(await text_of(pg) == "witcher1-", '⌫')
    await goto_key(pg, '@space'); await ev(pg, "bpInput('a')"); check(await text_of(pg) == "witcher1- ", 'Пробел')
    await goto_key(pg, '@clear'); await ev(pg, "bpInput('a')"); check(await text_of(pg) == '', 'Очистить')
    check(await count_txt(pg) == '', 'пустая строка: счётчик скрыт')
    await pg.close()

async def t_s_lang(b, errs):
    pg = await sopen(b, errs)
    ru = await ev(pg, "[...document.querySelectorAll('#bpKb .bp-kb-row')].map(r=>[...r.querySelectorAll('.bp-key:not(.service)')].map(k=>k.textContent).join(''))")
    check(ru == ["1234567890-'", 'йцукенгшщзхъ', 'фывапролджэ:', 'ячсмитьбю', ''], f'RU: {ru}')
    check(await S(pg, "lang") == 'ru', 'по умолчанию RU')
    await goto_key(pg, 'п'); pos = await ev(pg, "(m=>[m.row,m.x])(bp.search.keys[bp.search.kf])")
    await pad(pg, LB)
    en = await ev(pg, "[...document.querySelectorAll('#bpKb .bp-kb-row')].map(r=>[...r.querySelectorAll('.bp-key:not(.service)')].map(k=>k.textContent).join(''))")
    check(en == ["1234567890-'", 'qwertyuiop', 'asdfghjkl', 'zxcvbnm:', ''], f'EN: {en}')
    check(await ev(pg, "localStorage.getItem('bpKbLang')") == 'en', 'раскладка не запомнена')
    check(await ev(pg, "bp.search.keys[bp.search.kf].row") == pos[0], 'при смене языка ряд фокуса сохраняется')
    check(await focused_key(pg) is not None, 'фокус есть после смены раскладки')
    await pad(pg, RB); check(await S(pg, 'lang') == 'ru', 'RB: обратно RU')
    await goto_key(pg, '@lang'); await pad(pg, A); check(await S(pg, 'lang') == 'en', 'клавиша RU/EN')
    check('[EN]' in await ev(pg, "document.querySelector('.bp-key[data-k=\"@lang\"]').textContent"), 'подпись клавиши языка')
    await pg.close()
    # запоминание между открытиями
    pg = await sopen(b, errs, pre="localStorage.setItem('bpKbLang','en');")
    check(await S(pg, 'lang') == 'en' and await focused_key(pg) == 'q', f'EN запомнен: {await focused_key(pg)}')
    await pad(pg, B); await pad(pg, Y); check(await S(pg, 'lang') == 'en', 'EN после повторного открытия')
    await pg.close()

async def t_s_results_nav(b, errs):
    pg = await sopen(b, errs)
    await ev(pg, "bpInput('lb')")
    for ch in 'witcher': await goto_key(pg, ch); await ev(pg, "bpInput('a')")
    n = len(await titles(pg)); check(n >= 2, f'результатов: {n}')
    await pad(pg, RT); check(await zone(pg) == 'results' and await S(pg, 'resFocus') == 0, 'RT -> результаты')  # AC29
    check(await ev(pg, "document.querySelectorAll('#bpSGrid .bp-card.focused').length") == 1, 'одна карточка в фокусе')
    h = await hints(pg); check('Подробнее' in h and 'Клавиатура' in h, f'подсказки results: {h}')
    info = await ev(pg, "document.getElementById('bpSInfo').textContent"); check('Лучшее совпадение' not in info, 'в зоне результатов нет «лучшего совпадения»')
    await pad(pg, RIGHT); check(await S(pg, 'resFocus') == 1, 'вправо по сетке')
    await pad(pg, LEFT); await pad(pg, LEFT); check(await zone(pg) == 'keys', '← от первой колонки -> клавиатура')
    await pad(pg, RT); await pad(pg, UP); check(await zone(pg) == 'keys', '↑ от верхнего ряда -> клавиатура (AC30)')
    await pad(pg, RT); await pad(pg, Y); check(await zone(pg) == 'keys', 'Y из результатов -> клавиатура')
    # «Готово»
    await goto_key(pg, '@done'); await pad(pg, A); check(await zone(pg) == 'results', '«Готово» -> результаты')
    await pad(pg, Y)
    # → от правого края клавиатуры
    await goto_key(pg, 'p'); await pad(pg, RIGHT); check(await zone(pg) == 'results', '→ от правого края -> результаты')
    # A -> экран игры, B -> обратно в поиск на ту же карточку
    await pad(pg, A); check(await screen(pg) == 'detail', 'A открыл экран игры')
    await pad(pg, B); check(await screen(pg) == 'search' and await zone(pg) == 'results' and await S(pg, 'resFocus') == 0 and await text_of(pg) == 'witcher', 'B из экрана игры вернул в поиск')
    # X: запуск, поиск остаётся открытым (AC37)
    await ev(pg, "window.__ran.length=0"); await pad(pg, X); await pg.wait_for_timeout(150)
    check(await ev(pg, "window.__ran") == [{'key': 'gog:1', 'kind': 'launch'}], f'запуск: {await ev(pg, "window.__ran")}')
    check(await screen(pg) == 'search' and await zone(pg) == 'results' and await text_of(pg) == 'witcher', 'после запуска поиск остаётся открытым')
    check(await screen(pg) == 'search', 'запуск из поиска: экран не меняется (оверлей закрывается событием away)')
    # X на неустановленной -> экран игры, не запуск
    await ev(pg, "window.__ran.length=0; bp.search.resFocus=bp.search.list.findIndex(g=>!g.installed); bpSResFocus(false)")
    await pad(pg, X); check(await screen(pg) == 'detail' and await ev(pg, "window.__ran.length") == 0, 'X на неустановленной -> экран игры')
    await pad(pg, B); await pad(pg, B); check(await screen(pg) == 'library', 'B из результатов закрыл поиск')
    await pg.close()
    # AC34: вкладка «Steam» активна, а игра GOG находится
    pg = await new_page(b, lib_search(), errs); await pad(pg, START)
    await ev(pg, "bp.tab=bpTabs().findIndex(t=>t.id=='p:steam'); bpRender()"); await pad(pg, Y)
    await ev(pg, "bpInput('lb')"); await typ(pg, 'disco')
    check(await titles(pg) == ['Disco Elysium'], f'поиск по всей библиотеке: {await titles(pg)}')
    await pg.close()
    # прокрутка LT/RT и нижний край
    games = [mk(i, title=f'Game {i:02d}', installed=True, launch=LAUNCH) for i in range(1, 61)]
    pg = await sopen(b, errs, games); await ev(pg, "bpInput('lb')")
    await typ(pg, 'game'); await pad(pg, RT); cols = await ev(pg, "bpSColumns()"); check(cols >= 2, f'cols={cols}')
    await pad(pg, RT); check(await S(pg, 'resFocus') == cols * 3, f'RT листает на 3 ряда: {await S(pg, "resFocus")}')
    await pad(pg, LT); check(await S(pg, 'resFocus') == 0, 'LT')
    await pad(pg, DOWN); check(await S(pg, 'resFocus') == cols, 'вниз')
    await key(pg, 'PageDown'); check(await S(pg, 'resFocus') == cols * 4, 'PageDown')
    await pg.close()

async def t_s_filters(b, errs):
    pg = await sopen(b, errs)
    check(await chips_txt(pg) == ['Установленные', 'Платформа ▾', 'Жанр ▾'], f'чипы: {await chips_txt(pg)}')
    await goto_key(pg, '1'); await pad(pg, UP)
    check(await zone(pg) == 'chips' and await S(pg, 'chip') == 'installed', '↑ от ряда 1 -> чипы')
    h = await hints(pg); check('Выбрать' in h and 'Клавиатура' in h, f'подсказки chips: {h}')
    await pad(pg, A)
    check((await chips_txt(pg))[0] == '✓ Установленные' and await ev(pg, "document.querySelector('[data-f=installed]').getAttribute('aria-pressed')") == 'true', 'чип включён')
    check('Сбросить (1)' in (await chips_txt(pg))[-1], f'чип сброса: {await chips_txt(pg)}')
    check(await ev(pg, "bp.search.list.every(g=>g.installed)") and len(await titles(pg)) == 8 and await count_txt(pg) == 'Найдено 8 из 12', f'только установленные: {await count_txt(pg)}')
    check(await ev(pg, "document.querySelector('[data-f=installed]').classList.contains('on')"), '.on')
    # платформа
    await pad(pg, RIGHT); check(await S(pg, 'chip') == 'platform', '→ на платформу'); await pad(pg, A)
    check(await ev(pg, "!document.getElementById('bpFmenu').classList.contains('hidden')"), 'список платформ открыт')
    items = await ev(pg, "bp.search.fmenu.items.map(i=>[i.label,i.count])")
    # фасетные счётчики: установленные по платформам
    check(items == [['Steam', 4], ['Epic Games', 1], ['GOG', 2], ['Ubisoft Connect', 1]], f'счётчики платформ: {items}')
    check('Отметить' in await hints(pg) and 'Готово' in await hints(pg), 'подсказки fmenu')
    await pad(pg, A)   # Steam
    check(await titles(pg) and await ev(pg, "bp.search.list.every(g=>g.installed&&g.platform=='steam')") and len(await titles(pg)) == 4, 'Steam + установленные')
    # счётчики других платформ не зависят от своей группы
    items = await ev(pg, "bp.search.fmenu.items.map(i=>[i.label,i.count])"); check(items[1][1] == 1 and items[2][1] == 2, f'фасет не учитывает свою группу: {items}')
    await pad(pg, DOWN); await pad(pg, A)   # + Epic
    check(len(await titles(pg)) == 5, 'Steam+Epic = 5')
    await pad(pg, X); check(await S(pg, 'f.platforms') == [] and len(await titles(pg)) == 8, 'X в списке сбрасывает группу')
    await pad(pg, A); await pad(pg, B)  # снова Epic (фокус на втором) -> закрыть
    check(await ev(pg, "document.getElementById('bpFmenu').classList.contains('hidden')") and await zone(pg) == 'chips', 'B закрыл список, фокус на чипе')
    check('Платформа: Epic Games' in (await chips_txt(pg))[1], f'подпись чипа: {await chips_txt(pg)}')
    # жанр
    await pad(pg, X); check(await ev(pg, "bpSFilterN()") == 0 and await chips_txt(pg) == ['Установленные', 'Платформа ▾', 'Жанр ▾'], 'X на чипах сбросил все фильтры')
    await pad(pg, A); await pad(pg, RIGHT); await pad(pg, RIGHT); check(await S(pg, 'chip') == 'genre', 'чип жанра'); await pad(pg, A)
    gi = await ev(pg, "bp.search.fmenu.items.map(i=>i.label)")
    check(gi == ['Экшен', 'Шутеры', 'Ролевые', 'Приключения', 'Стратегии', 'Головоломки', 'Ужасы', 'Без жанра'] or 'Шутеры' in gi, f'жанры: {gi}')
    check(await ev(pg, "document.getElementById('bpFlist').classList.contains('cols2')"), 'жанры в 2 колонки')
    await pad(pg, RIGHT); check(await ev(pg, "bp.search.fmenu.focus") == 1, '→ в списке: вторая колонка')
    await pad(pg, A)   # Шутеры (установленные)
    check(await S(pg, 'f.genres') == ['shooter'], 'выбран жанр')
    check(sorted(await titles(pg)) == ['Counter-Strike 2', 'Fortnite'], f'установленные шутеры (AC35): {await titles(pg)}')
    await pad(pg, START); check(await screen(pg) == 'search' and await ev(pg, "bp.search.fmenu") is None, 'Start в списке закрывает список, не открывает меню')
    check('Жанр: Шутеры' in (await chips_txt(pg))[2], f'подпись: {await chips_txt(pg)}')
    # «Без жанра»
    await pad(pg, A); await ev(pg, "bp.search.fmenu.focus=bp.search.fmenu.items.length-1; bpSRenderFmenu()"); await pad(pg, A)
    check(await S(pg, 'f.genres') == ['shooter', 'none'], 'без жанра добавлен'); check('Rayman Legends' in await titles(pg), 'Rayman без жанра в выдаче')
    check('Жанр: 2' in (await chips_txt(pg))[2], 'подпись для двух жанров')
    await pad(pg, B)
    # фасет с запросом: счётчики платформ при «witcher» + установленные
    await pad(pg, X); await pad(pg, B); await ev(pg, "bpInput('lb')"); await typ(pg, 'witcher')
    await goto_key(pg, '1'); await pad(pg, UP); await pad(pg, A)  # установленные
    await pad(pg, RIGHT); await pad(pg, A)
    items = await ev(pg, "bp.search.fmenu.items.map(i=>[i.id,i.count])")
    brute = await ev(pg, "Object.keys(PLATFORMS).filter(p=>state.games.some(g=>g.platform==p)).map(p=>[p,GLSearch.search(state.games,bp.search.q).map(r=>r.game).filter(g=>g.installed&&g.platform==p).length])")
    check(items == brute, f'фасетные счётчики с запросом: {items} != {brute}')
    await pad(pg, B)
    await pg.close()
    # нулевая выдача из-за фильтров (B11): «Ничего не найдено» + активные фильтры
    pg = await sopen(b, errs)
    await ev(pg, "bp.search.f={installed:true,platforms:['epic'],genres:['horror']}; bpSUpdate(true)")
    t = await ev(pg, "document.getElementById('bpSGrid').textContent")
    check('Ничего не найдено' in t and 'Фильтры: Установленные, Epic Games, Ужасы' in t and 'X' in t, f'пустая выдача с фильтрами: {t}')
    await pg.close()
    # данных жанров нет — чипа «Жанр» нет
    pg = await sopen(b, errs, [mk(i, title=f'G{i}', installed=True) for i in range(1, 4)])
    check(await chips_txt(pg) == ['Установленные', 'Платформа ▾'], f'без жанров: {await chips_txt(pg)}')
    await pg.close()

async def t_s_empty(b, errs):
    pg = await sopen(b, errs)
    await ev(pg, "bpInput('lb')"); await typ(pg, 'zzzq')
    t = await ev(pg, "document.getElementById('bpSGrid').textContent")
    check('Ничего не найдено' in t and 'раскладку' in t and 'Фильтры:' not in t, f'нет совпадений: {t}')
    check(await count_txt(pg) == 'Найдено 0 из 12', f'счётчик: {await count_txt(pg)}')
    check(await ev(pg, "document.getElementById('bpSInfo').textContent") == '', 'инфо скрыта')
    check(await ev(pg, "document.querySelector('.bp-key[data-k=\"@done\"]').getAttribute('aria-disabled')") == 'true', '«Готово» недоступна')
    await pad(pg, RT); check(await zone(pg) == 'keys', 'RT без результатов ничего не делает')
    await goto_key(pg, '@done'); await pad(pg, A); check(await zone(pg) == 'keys', '«Готово» без результатов ничего не делает')
    await key(pg, 'Enter'); check(await zone(pg) == 'keys', 'Enter без результатов')
    await pad(pg, B); check(await text_of(pg) == '', 'B очистил')
    await pg.close()
    # недавние: не более 12
    games = [mk(i, title=f'Игра {i:02d}', installed=True, launch=LAUNCH, lastPlayed=1000 + i) for i in range(1, 21)]
    pg = await sopen(b, errs, games)
    check(len(await titles(pg)) == 12 and (await titles(pg))[0] == 'Игра 20', f'до 12 недавних: {len(await titles(pg))}')
    await pg.close()
    # нет недавних
    pg = await sopen(b, errs, [mk(i, title=f'G{i}') for i in range(1, 7)])
    t = await ev(pg, "document.getElementById('bpSGrid').textContent")
    check('Начните вводить название' in t and 'Всего игр: 6' in t, f'нет недавних: {t}')
    check(await count_txt(pg) == '', 'счётчик скрыт')
    await pg.close()
    # пустая библиотека
    pg = await sopen(b, errs, [])
    check('Библиотека пока пуста' in await ev(pg, "document.getElementById('bpSGrid').textContent"), 'пустая библиотека')
    await goto_key(pg, 'я'); await pad(pg, A); await pad(pg, RT)
    check(await text_of(pg) == 'я' and await screen(pg) == 'search', 'пустая библиотека: ввод работает')
    await pg.close()
    # только фильтры, строка пуста: все подходящие игры, установленные выше
    pg = await sopen(b, errs)
    await ev(pg, "bp.search.f.platforms=['steam']; bpSUpdate(true)")
    check(len(await titles(pg)) == 6 and await count_txt(pg) == 'Найдено 6 из 12', f'только фильтр: {await count_txt(pg)}')
    check(await ev(pg, "bp.search.list.slice(0,4).every(g=>g.installed)"), 'установленные выше')
    await pg.close()

async def t_s_physical(b, errs):
    pg = await new_page(b, lib_search(), errs); await pad(pg, START); await key(pg, 'Control+f')
    check(await screen(pg) == 'search', 'открыт')
    for ch in 'witcher': await pg.keyboard.press(ch); await pg.wait_for_timeout(20)
    check(await text_of(pg) == 'witcher', f'печать: {await text_of(pg)}')
    await key(pg, 'Backspace'); check(await text_of(pg) == 'witche', 'Backspace')
    await key(pg, 'Control+Backspace'); check(await text_of(pg) == '', 'Ctrl+Backspace')
    for ch in 'qem': await pg.keyboard.press(ch)
    check(await text_of(pg) == 'qem' and await screen(pg) == 'search', 'Q/E/M — буквы, не LB/RB/Start')
    await key(pg, 'Delete'); check(await text_of(pg) == '', 'Delete очищает')
    # русская раскладка и регистр: e.key
    await dkey(pg, 'В', 'KeyD', shiftKey=True); await dkey(pg, 'е', 'KeyT'); await dkey(pg, 'д', 'KeyL'); await dkey(pg, 'ь', 'KeyM')
    check(await text_of(pg) == 'ведь', f'кириллица: {await text_of(pg)}')
    await dkey(pg, 'м', 'KeyV'); await dkey(pg, 'а', 'KeyF'); await dkey(pg, 'к', 'KeyR')
    check(await text_of(pg) == 'ведьмак' and 'Ведьмак 3: Дикая Охота' in await titles(pg), f'ведьмак: {await titles(pg)}')
    await key(pg, 'Control+Backspace')
    # недопустимые символы
    await pg.keyboard.press('/'); await dkey(pg, '<', 'Comma', shiftKey=True); await dkey(pg, '!', 'Digit1')
    check(await text_of(pg) == '' and await screen(pg) == 'search', 'недопустимые символы игнорируются')
    # Enter: к результатам только когда они есть; на клавише A не срабатывает
    await key(pg, 'Enter'); check(await zone(pg) == 'results' and await text_of(pg) == '', 'Enter при пустой строке: к недавним, символ не вводится')
    await ev(pg, "bpSZone('keys')")
    for ch in 'dota': await pg.keyboard.press(ch)
    await key(pg, 'Enter'); check(await zone(pg) == 'results' and await text_of(pg) == 'dota', 'Enter -> результаты (символ не введён)')
    # пробел в результатах = запуск
    await ev(pg, "window.__ran.length=0"); await key(pg, ' '); await pg.wait_for_timeout(100)
    check(await ev(pg, "window.__ran") == [{'key': 'steam:3', 'kind': 'launch'}] and await screen(pg) == 'search', f'пробел в результатах запускает: {await ev(pg, "window.__ran")}')
    # Enter в результатах = A (экран игры)
    await key(pg, 'Enter'); check(await screen(pg) == 'detail', 'Enter в результатах'); await key(pg, 'Escape'); check(await screen(pg) == 'search', 'Esc из экрана игры -> поиск')
    # печать из результатов возвращает на клавиатуру
    await pg.keyboard.press('x'); check(await zone(pg) == 'keys' and await text_of(pg) == 'dotax', 'печать из результатов -> keys')
    await key(pg, 'Backspace'); await key(pg, 'Enter'); await key(pg, 'Backspace')
    check(await zone(pg) == 'keys' and await text_of(pg) == 'dot', 'Backspace из результатов -> keys и стирает')
    # пробел в зоне keys — пробел
    await key(pg, ' '); check(await text_of(pg) == 'dot ', 'пробел в keys')
    # Tab / Shift+Tab
    await key(pg, 'Backspace'); await key(pg, 'Backspace'); await pg.keyboard.press('t')
    await key(pg, 'Tab'); z1 = await zone(pg); await key(pg, 'Tab'); z2 = await zone(pg); await key(pg, 'Tab'); z3 = await zone(pg)
    check([z1, z2, z3] == ['chips', 'results', 'keys'], f'Tab: {[z1, z2, z3]}')
    await key(pg, 'Shift+Tab'); check(await zone(pg) == 'results', 'Shift+Tab')
    # стрелки двигают по зонам
    await key(pg, 'ArrowLeft'); check(await zone(pg) == 'keys', '← из результатов')
    await key(pg, 'ArrowRight'); await key(pg, 'ArrowDown'); check(await focused_key(pg) is not None, 'стрелки по клавиатуре')
    # Esc закрывает (из любой зоны), Esc в fmenu закрывает только список
    await ev(pg, "bpSZone('chips'); bpSChipActivate('platform')")
    check(await ev(pg, "!!bp.search.fmenu"), 'fmenu открыт'); await key(pg, 'Escape')
    check(await screen(pg) == 'search' and await ev(pg, "bp.search.fmenu") is None, 'Esc в списке закрывает только список')
    await key(pg, 'Escape'); check(await screen(pg) == 'library', 'Esc закрывает поиск')
    await pg.close()
    # максимум 60 символов
    pg = await sopen(b, errs)
    for _ in range(64): await pg.keyboard.press('a')
    check(len(await text_of(pg)) == 60, f'макс. длина: {len(await text_of(pg))}')
    check('Максимум 60' in await ev(pg, "document.getElementById('bpSCount').textContent"), 'сообщение о максимуме')
    check(await ev(pg, "(v=>v.scrollLeft+v.clientWidth>=v.scrollWidth-1)(document.getElementById('bpSView'))"), 'виден конец строки')
    await pg.close()
    # автоповтор: стрелка и Backspace — да; буква — нет
    pg = await sopen(b, errs)
    await pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',repeat:true,bubbles:true,cancelable:true}))")
    check(await focused_key(pg) == 'ц', 'автоповтор стрелки')
    for ch in 'abc': await pg.keyboard.press(ch)
    await pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'z',repeat:true,bubbles:true,cancelable:true}))")
    check(await text_of(pg) == 'abc', 'автоповтор буквы игнорируется')
    await pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',repeat:true,bubbles:true,cancelable:true}))")
    check(await text_of(pg) == 'ab', 'автоповтор Backspace')
    await pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',repeat:true,bubbles:true,cancelable:true}))")
    check(await zone(pg) == 'keys', 'Enter с repeat')
    await key(pg, 'Control+e'); await key(pg, 'Alt+m'); check(await screen(pg) == 'search' and await text_of(pg) == 'ab', 'Ctrl/Alt + буква не печатают')
    await key(pg, 'F11'); check(not await active(pg), 'F11 выходит из Big Picture и из поиска'); check(not await ev(pg, "bp.search.open"), 'поиск сброшен')
    await pg.close()

async def t_s_close(b, errs):
    pg = await new_page(b, lib_search(), errs); await pad(pg, START)
    await ev(pg, "bp.tab=1; bpRender(); bp.focus=3; bpUpdateFocus(false)")
    key0 = await ev(pg, "keyOf(bp.list[bp.focus])")
    await pad(pg, Y); await ev(pg, "bpInput('lb')"); await typ(pg, 'dota')
    await ev(pg, "bp.search.f.installed=true; bpSUpdate(true)")
    await pad(pg, RT); await pad(pg, B)   # из результатов B закрывает сразу
    check(await screen(pg) == 'library' and await tabname(pg) == 'Установленные' and await ev(pg, "keyOf(bp.list[bp.focus])") == key0, 'возврат на вкладку и игру')
    check(await ev(pg, "bp.search.q") == '' and await ev(pg, "bpSFilterN()") == 0 and not await ev(pg, "bp.search.open"), 'строка и фильтры сброшены')
    await pad(pg, Y); check(await text_of(pg) == '' and await zone(pg) == 'keys' and await S(pg, 'lang') == 'en', 'повторное открытие: пусто, раскладка EN запомнена')
    check(await chips_txt(pg) == ['Установленные', 'Платформа ▾', 'Жанр ▾'], 'фильтры сброшены')
    # Esc из чипов
    await goto_key(pg, '1'); await pad(pg, UP); await key(pg, 'Escape'); check(await screen(pg) == 'library', 'Esc из чипов')
    # B из чипов -> клавиатура, не закрывает
    await pad(pg, Y); await goto_key(pg, '1'); await pad(pg, UP); await pad(pg, B)
    check(await screen(pg) == 'search' and await zone(pg) == 'keys', 'B из чипов -> клавиатура')
    # меню поверх поиска
    await typ(pg, 'ho'); await pad(pg, START); check(await screen(pg) == 'menu', 'меню из поиска')
    check(await ev(pg, "!document.getElementById('bpSearch').classList.contains('hidden')"), 'поиск виден под меню')
    await pad(pg, B); check(await screen(pg) == 'search' and await text_of(pg) == 'ho', 'после меню вернулись в поиск со строкой')
    await pad(pg, START); await pad(pg, DOWN); await pad(pg, A)    # «Обычный режим»
    check(not await active(pg) and not await ev(pg, "bp.search.open"), 'выход в обычный режим закрыл поиск')
    await pad(pg, START)
    check(await screen(pg) == 'library' and await ev(pg, "document.getElementById('bpSearch').classList.contains('hidden')") and await ev(pg, "!document.getElementById('bpGrid').classList.contains('hidden')"), 'повторный вход: чистая библиотека')
    check(await ev(pg, "document.getElementById('bp').classList.contains('search-on')") is False, 'search-on снят')
    await pg.close()

async def t_s_refresh(b, errs):
    games = [dict(g) for g in lib_search()]
    for g in games: g.pop('genres', None)
    pg = await sopen(b, errs, games)
    check(await chips_txt(pg) == ['Установленные', 'Платформа ▾'], 'нет жанров — нет чипа')
    await ev(pg, "bpInput('lb')"); await typ(pg, 'witcher'); await pad(pg, RT); await pad(pg, RIGHT)
    key1 = await ev(pg, "keyOf(bp.search.list[bp.search.resFocus])")
    # пришли жанры
    await ev(pg, "state.games.forEach(g=>{ if(g.title.includes('Witcher')) g.genres=['rpg']; }); window.bpRefreshSearch()")
    check(await chips_txt(pg) == ['Установленные', 'Платформа ▾', 'Жанр ▾'], f'чип «Жанр» появился: {await chips_txt(pg)}')
    check(await ev(pg, "keyOf(bp.search.list[bp.search.resFocus])") == key1 and await zone(pg) == 'results', 'фокус результата сохранён по игре')
    # библиотека обновилась (скан): новая игра, фокус остаётся
    await ev(pg, "applyLibrary({games:[{platform:'steam',id:'new',title:'Witcher Zero',installed:true,owned:true,launch:{type:'url',url:'x'}},...state.games],notes:[],scannedAt:2})")
    check(await screen(pg) == 'search' and await ev(pg, "keyOf(bp.search.list[bp.search.resFocus])") == key1, 'после applyLibrary фокус по игре')
    check('Witcher Zero' in await titles(pg), 'новая игра в выдаче')
    # открытый fmenu обновляет счётчики
    await ev(pg, "bpSZone('chips'); bpSFmenuOpen('genre')")
    before = await ev(pg, "bp.search.fmenu.items.find(i=>i.id=='rpg').count")
    await ev(pg, "state.games.find(g=>g.title=='Witcher Zero').genres=['rpg']; window.bpRefreshSearch()")
    check(await ev(pg, "bp.search.fmenu.items.find(i=>i.id=='rpg').count") == before + 1, 'счётчики в списке обновились')
    # вне поиска вызов безопасен
    await key(pg, 'Escape'); await key(pg, 'Escape'); await ev(pg, "window.bpRefreshSearch()")
    await pg.close()

async def t_s_pad_focus(b, errs):
    # AC38: кнопка зажата при потере фокуса окна — не вводит символ
    pg = await sopen(b, errs)
    await ev(pg, "window.__focus=false"); await pg.wait_for_timeout(80)
    await ev(pg, "window.__pad.buttons[0].pressed=true"); await pg.wait_for_timeout(80)
    await ev(pg, "window.__focus=true"); await pg.wait_for_timeout(700)
    check(await text_of(pg) == '', f'зажатая при возврате фокуса A ввела символ: {await text_of(pg)!r}')
    await ev(pg, "window.__pad.buttons[0].pressed=false"); await pg.wait_for_timeout(80)
    await pad(pg, A); check(await text_of(pg) == 'й', 'после отпускания A работает')
    # автоповтор стирания X
    await ev(pg, "bpInput('lb')")
    for ch in 'abcdefgh': await goto_key(pg, ch); await ev(pg, "bpInput('a')")
    n0 = len(await text_of(pg))
    await ev(pg, "window.__pad.buttons[2].pressed=true"); await pg.wait_for_timeout(1000); await ev(pg, "window.__pad.buttons[2].pressed=false"); await pg.wait_for_timeout(80)
    n1 = len(await text_of(pg)); check(n0 - n1 >= 3, f'автоповтор ⌫: {n0}->{n1}')
    await pg.close()
    # AC36: геймпад отключился — экран работает с клавиатурой и мышью
    pg = await sopen(b, errs)
    check('Клавиатура: печатайте' not in await hints(pg), 'с геймпадом строки про клавиатуру нет')
    await ev(pg, "navigator.getGamepads=()=>[null,null,null,null]; window.dispatchEvent(new Event('gamepaddisconnected'))"); await pg.wait_for_timeout(100)
    check('Клавиатура: печатайте' in await hints(pg), f'без геймпада нет подсказки для клавиатуры: {await hints(pg)}')
    await pg.keyboard.press('d'); await pg.keyboard.press('o'); check(await text_of(pg) == 'do', 'печать без геймпада')
    await pg.click('.bp-key[data-k="t"]') if await S(pg, 'lang') == 'en' else await pg.click('.bp-key[data-k="е"]')
    check(len(await text_of(pg)) == 3, 'мышь без геймпада')
    await pg.close()

async def t_s_safe(b, errs):
    games = [mk(1, title='<img src=x onerror=window.__xss=1>"\'&', installed=True, launch=LAUNCH, genres=['other']),
             mk(2, title='Normal', installed=True, launch=LAUNCH, genres=['other'], cover='https://invalid.invalid/c.jpg')]
    pg = await sopen(b, errs, games); await ev(pg, "bpInput('lb')")
    await typ(pg, 'img'); check(await titles(pg) and 'img' in (await titles(pg))[0], f'найдено: {await titles(pg)}')
    await pad(pg, RT)
    info = await ev(pg, "document.getElementById('bpSInfo').innerHTML")
    check('<img' not in info.replace('&lt;img', ''), f'название не экранировано: {info}')
    check(await ev(pg, "document.querySelectorAll('#bpSInfo img, #bpSGrid .ph img').length") == 0, 'в DOM нет внедрённых img')
    check(await ev(pg, "window.__xss") is None, 'XSS через название')
    await dkey(pg, '<', 'Comma', shiftKey=True); await dkey(pg, '"', 'Quote', shiftKey=True)
    check('<' not in await text_of(pg), 'спецсимволы не вводятся')
    await pg.close()

async def t_s_mouse(b, errs):
    pg = await sopen(b, errs)
    await pg.click('.bp-key[data-k="д"]'); await pg.click('.bp-key[data-k="о"]'); await pg.click('.bp-key[data-k="т"]')
    check(await text_of(pg) == 'дот', f'клик по клавишам: {await text_of(pg)}')
    await pg.click('.bp-key[data-k="@bksp"]'); check(await text_of(pg) == 'до', '⌫ мышью')
    await pg.click('.bp-key[data-k="@lang"]'); check(await S(pg, 'lang') == 'en', 'язык мышью')
    await pg.click('#bpSClear'); check(await text_of(pg) == '', '✕ в строке очищает')
    await pg.click('.bp-key[data-k="d"]'); await pg.click('.bp-key[data-k="o"]'); await pg.click('.bp-key[data-k="t"]'); await pg.click('.bp-key[data-k="@space"]')
    await pg.click('.bp-chip[data-f=installed]'); check(await S(pg, 'f.installed') is True, 'чип мышью')
    await pg.click('.bp-chip[data-f=platform]'); check(await ev(pg, "!!bp.search.fmenu"), 'список мышью')
    await pg.click('.bp-fitem >> nth=0'); check(await S(pg, 'f.platforms') == ['steam'], 'пункт мышью')
    await pg.click('#bpFmenu', position={'x': 10, 'y': 10}); check(await ev(pg, "bp.search.fmenu") is None, 'клик по затемнению закрывает')
    await pg.click('.bp-chip[data-f=reset]'); check(await ev(pg, "bpSFilterN()") == 0, 'сброс мышью')
    await pg.click('#bpSGrid .bp-card >> nth=0'); check(await screen(pg) == 'detail', 'клик по карточке открывает экран игры')
    await pg.keyboard.press('Escape'); check(await screen(pg) == 'search', 'Esc -> поиск')
    check(await ev(pg, "document.activeElement===document.body || document.activeElement.tagName!=='BUTTON'"), 'DOM-фокус не остался на кнопках')
    await pg.click('#bpExitBtn'); check(not await active(pg), '✕ выход из Big Picture')
    await pg.close()

async def t_s_layout(b, errs):
    for vp in ((1920, 1080), (1280, 720)):
        pg = await sopen(b, errs, vp=vp); await ev(pg, "bpInput('lb')"); await typ(pg, 'wit')
        r = await ev(pg, """(()=>{const q=s=>document.querySelector(s).getBoundingClientRect();
          const k=q('#bpKb .bp-key:not(.service)'), kb=q('#bpKb'), h=q('#bpHints'), g=q('#bpSGrid'), l=q('.bp-s-left'), inp=q('#bpSInput');
          return {kw:k.width,kh:k.height,kbBottom:kb.bottom,hTop:h.top,gridW:g.width,gridBottom:g.bottom,leftRight:l.right,vw:innerWidth,inpH:inp.height,
                  fs:parseFloat(getComputedStyle(document.querySelector('#bpKb .bp-key')).fontSize),
                  sw:document.documentElement.scrollWidth, sh:document.documentElement.scrollHeight, ih:innerHeight}})()""")
        check(r['kh'] >= 48 and r['kw'] >= 44, f'{vp}: клавиша мала {r["kw"]:.0f}x{r["kh"]:.0f}')
        check(r['fs'] >= 24, f'{vp}: шрифт клавиш {r["fs"]}')
        check(r['kbBottom'] <= r['hTop'] + 1, f'{vp}: клавиатура перекрыта подсказками {r}')
        check(r['sw'] <= r['vw'] and r['sh'] <= r['ih'], f'{vp}: переполнение страницы {r}')
        check(r['gridW'] >= 450, f'{vp}: узкая колонка результатов {r["gridW"]}')
        if vp[0] == 1920: check(r['kh'] >= 58 and r['kw'] >= 60, f'1080p: размер клавиши {r["kw"]:.0f}x{r["kh"]:.0f}')
        # минимальные размеры текста: подсказки, чипы
        fs = await ev(pg, "[...document.querySelectorAll('#bpSChips .bp-chip,#bpHints .bp-hint')].map(e=>parseFloat(getComputedStyle(e).fontSize))")
        check(min(fs) >= 18, f'{vp}: мелкий шрифт {min(fs)}')
        await pg.screenshot(path=f'/tmp/bp_search_{vp[0]}.png')
        await pad(pg, RT)
        await pg.screenshot(path=f'/tmp/bp_search_{vp[0]}_res.png')
        await pg.close()

async def t_s_a11y(b, errs):
    pg = await sopen(b, errs)
    check(await ev(pg, "(e=>[e.getAttribute('role'),e.getAttribute('aria-readonly'),e.getAttribute('aria-label')])(document.getElementById('bpSInput'))") == ['searchbox', 'true', 'Строка поиска'], 'строка ввода')
    check(await ev(pg, "document.querySelector('.bp-key[data-k=\"й\"]').getAttribute('aria-label')") == 'Буква й', 'aria-label клавиши')
    check(await ev(pg, "[...document.querySelectorAll('#bpKb .bp-key.service')].every(k=>k.getAttribute('aria-label').length>3)"), 'служебные клавиши с полными подписями')
    check(await ev(pg, "document.getElementById('bpSLive').getAttribute('aria-live')") == 'polite', 'live-region')
    await ev(pg, "bpInput('lb')"); await typ(pg, 'wit'); await pg.wait_for_timeout(500)
    check('Найдено' in await ev(pg, "document.getElementById('bpSLive').textContent"), 'live-region обновился')
    await pg.close()
    pg = await sopen(b, errs); await pg.emulate_media(reduced_motion='reduce')
    check(await ev(pg, "getComputedStyle(document.querySelector('.bp-s-caret')).animationName") == 'none', 'курсор не мигает при reduced motion')
    check(await ev(pg, "getComputedStyle(document.querySelector('.bp-key.focused')).transform") == 'none', 'нет масштаба при reduced motion')
    await pg.close()

async def t_no_shift(b, errs):
    # «Дизайн сдвигается влево»: фон выступает за края, и прокрутка к вкладке/карточке двигала весь #bp
    plats = ['steam', 'epic', 'gog', 'ubisoft', 'ea', 'battlenet', 'xbox', 'amazon', 'rockstar', 'pc']
    games = [mk(i, platform=p, id=f'{p}{i}', title=f'{p} {i:02d}', installed=i % 2 == 0) for p in plats for i in range(14)]
    pos = """(()=>{const l=s=>Math.round(document.querySelector(s).getBoundingClientRect().left);const bp=document.getElementById('bp');
      const t=document.querySelector('#bpTabs .active').getBoundingClientRect(), bar=document.getElementById('bpTabs').getBoundingClientRect();
      return {scroll:[document.scrollingElement.scrollLeft,document.scrollingElement.scrollTop,bp.scrollLeft,bp.scrollTop],
        left:[l('#bp'),l('.bp-logo'),l('#bpInfo'),l('#bpGrid')], tabVisible:t.left>=bar.left-1&&t.right<=bar.left+bar.width*0.92+1}})()"""
    for vp in ((1920, 1080), (1280, 720)):
        pg = await new_page(b, games, errs, vp=vp); await pad(pg, START)
        first = await ev(pg, pos)
        n = await ev(pg, 'bpTabs().length')
        check(n == 14, f'вкладок: {n}')
        for btn in [RB] * n + [LB] * n:
            await pad(pg, btn); await pg.wait_for_timeout(450)  # плавная прокрутка панели вкладок
            for d in (None, DOWN, RIGHT):
                if d: await pad(pg, d)
                r = await ev(pg, pos); name = await tabname(pg)
                check(r['scroll'] == [0, 0, 0, 0], f'{vp} {name}: прокрутка {r["scroll"]}')
                check(r['left'] == first['left'], f'{vp} {name}: смещение {r["left"]} != {first["left"]}')
            check(r['tabVisible'], f'{vp} {name}: активная вкладка не видна целиком')
        # поиск: прокрутка к результату тоже не двигает экран; после выхода вкладка на месте
        for _ in range(n - 1): await pad(pg, RB)
        await pad(pg, Y); await ev(pg, "bpInput('lb')"); await pg.keyboard.type('pc'); await pad(pg, RT); await pad(pg, DOWN)
        r = await ev(pg, pos.replace("l('#bpGrid')", "l('#bpSearch')"))
        check(r['scroll'] == [0, 0, 0, 0], f'{vp} поиск: прокрутка {r["scroll"]}')
        await ev(pg, 'bpSearchClose()'); await pg.wait_for_timeout(600)
        r = await ev(pg, pos)
        check(r['scroll'] == [0, 0, 0, 0] and r['tabVisible'], f'{vp} после поиска: {r}')
        await pg.close()

async def t_no_title_on_cover(b, errs):
    games = [mk(1, title='Без обложки', installed=True),
             mk(2, title='Битая', installed=True, cover='file:///nonexistent.jpg'),
             mk(3, platform='pc', title='Со значком', installed=True, icon='data:image/png;base64,iVBORw0KGgo=')]
    pg = await new_page(b, games, errs); await pad(pg, START); await ev(pg, "bp.tab=2; bpRender()"); await pg.wait_for_timeout(300)
    cards = """(sel)=>[...document.querySelectorAll(sel+' .bp-card')].map(c=>({cover:c.querySelector('.bp-cover .ph').textContent.trim(),
      name:c.querySelector('.bp-name').textContent, shown:c.querySelector('.bp-name').getBoundingClientRect().height>0}))"""
    async def verify(sel):
        got = await pg.evaluate(cards, sel)
        check(sorted(c['name'] for c in got) == ['Без обложки', 'Битая', 'Со значком'] and all(c['shown'] for c in got), f'{sel}: подписи {got}')
        check(all(c['cover'] in ('', 'STEAM', 'ПК') for c in got), f'{sel}: название на обложке {got}')
    await verify('#bpGrid')
    await pad(pg, A); check((await ev(pg, "document.querySelector('.bp-d-cover').textContent")).strip() in ('STEAM', 'ПК'), 'экран игры: название на обложке')
    await pad(pg, B); await pad(pg, Y); await ev(pg, "bpSChipActivate('installed')")
    await verify('#bpSGrid')
    await ev(pg, 'bpExit()')
    got = await ev(pg, "[...document.querySelectorAll('#grid .card')].map(c=>[c.querySelector('.cover .ph').textContent.trim(), c.querySelector('.name').textContent])")
    check(len(got) == 3 and all(p in ('', 'STEAM', 'ПК') and n for p, n in got), f'обычный режим: {got}')
    await pg.close()

async def t_cover_on_top(b, errs):
    img = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='300'%3E%3Crect width='200' height='300'/%3E%3C/svg%3E"
    pg = await new_page(b, [mk(1, title='С обложкой', installed=True, cover=img)], errs)
    top = """(sel)=>{const c=document.querySelector(sel);const r=c.getBoundingClientRect();
      const el=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return el===c.querySelector(':scope > img')}"""
    check(await pg.evaluate(top, '#grid .cover'), 'обычный режим: заглушка поверх обложки')
    await pg.click('#grid .card'); check(await pg.evaluate(top, '#dCover'), 'карточка игры: заглушка поверх обложки')
    await pg.keyboard.press('Escape'); await pad(pg, START); await pg.wait_for_timeout(300)
    check(await pg.evaluate(top, '#bpGrid .bp-cover'), 'Big Picture: заглушка поверх обложки')
    await pad(pg, A); check(await pg.evaluate(top, '.bp-d-cover'), 'Big Picture, экран игры: заглушка поверх обложки')
    await pg.close()

TESTS = [
 ('39', 'Заглушка не перекрывает картинку обложки', t_cover_on_top),
 ('37', 'Переключение вкладок и фокуса не сдвигает раскладку', t_no_shift),
 ('38', 'Названия нет на обложке, подпись под карточкой есть', t_no_title_on_cover),
 ('1', 'Вход: кнопка / Start / Guide / F11 + setFullScreen(true)', t_enter),
 ('2', 'Навигация, автоповтор, LT/RT, PageUp/PageDown', t_nav),
 ('3', 'Экран игры: кнопки, навигация, A/B/Esc', t_detail),
 ('4', 'X / Пробел — запуск', t_x),
 ('5', 'Разделы LB/RB, Q/E, Tab/Shift+Tab', t_tabs),
 ('6', 'Меню Start/M: пункты, автозапуск, релизы, свернуть, закрыть, обычный режим (AC-20, AC-23, AC-33, AC-34)', t_menu),
 ('6m', 'Меню: кнопки связи, прокрутка, старый preload', t_messengers),
 ('6b', 'Меню: автозапуск отключён Windows, тост перенастройки (AC-67)', t_menu_autostart_blocked),
 ('6c', 'Старт всегда в Big Picture, bpOnStart не влияет (AC-3, AC-5, AC-21)', t_start_in_bp),
 ('6d', 'Фокус на последней играной во вкладке «Недавние» (AC-8)', t_focus_recent),
 ('6e', 'Геймпад: «Нажмите любую кнопку», нестандартная раскладка, клавиатура (AC-7, AC-9, AC-35-37)', t_pad_notice),
 ('7', 'Выход только через меню/F11/✕; B/Back на библиотеке не выходят, Esc открывает меню (AC-20, AC-22)', t_exit),
 ('8', 'Игнор ввода без фокуса окна', t_focus),
 ('9', 'Краевые: пусто, длинные/кириллица/XSS/без обложки, 2000 игр', t_edge),
 ('+', 'Мышь в режиме', t_mouse),
 ('10', 'Русская раскладка: Q/E/M по e.code', t_cyr),
 ('11', 'Q/E/M при Caps Lock/Shift', t_caps),
 ('12', 'Оверлей «Запускается…» виден поверх Big Picture (AC-10)', t_toast),
 ('12b', 'Запуск: оверлей, повтор, away/returned, зажатая кнопка (AC-10, AC-11, AC-18, AC-19)', t_launch_overlay),
 ('12c', 'Запуск: через 15 с подсказка «свернуть лаунчер»', t_launch_hint),
 ('12s', 'Метка «Не установлена», «Играть» только для запускаемой игры, B/Esc в оверлее', t_status_hints),
 ('12d', 'Запуск: ELEVATION/NO_CLIENT/исключение, закрытие A/B (AC-15, AC-72)', t_launch_errors),
 ('12e', 'Запуск: duplicate', t_launch_duplicate),
 ('12f', 'Запуск: обычный режим - тост с message', t_launch_normal_mode),
 ('12g', 'Запуск: выход из BP скрывает оверлей', t_launch_exit_hides),
 ('13', 'Меню поверх экрана игры, повторный вход', t_menu_detail),
 ('14', 'Длинное название на экране игры', t_longtitle),
 ('15', 'Выход из полноэкранного режима закрывает Big Picture', t_leavefs),
 ('16', 'Кнопка, зажатая при возврате фокуса, не срабатывает', t_blur_held),
 ('17', 'Геймпады не со standard-раскладкой игнорируются', t_nonstandard),
 ('18', 'Цикл опроса стартует/останавливается по наличию геймпада', t_poll_loop),
 ('19', 'Клавиатура: blur при входе, Ctrl+F и «/», Ctrl/Alt, e.repeat', t_kbd_misc),
 ('40', 'Вызов удержанием Start: зажатая кнопка не открывает меню (ADR 0005 5.6)', t_pad_hotkey),
 ('40b', 'Вызов удержанием Start: другие кнопки, поздний фокус, повторный фокус', t_pad_hotkey_edges),
 ('20', 'После пересканирования вкладка и фокус восстанавливаются', t_rescan_restore),
 ('21', 'Кнопка «Запустить напрямую (exe)» только при URL-запуске и запасном exe', t_exe_fallback),
 ('23', 'Поиск: Y/Ctrl+F/«/» открывают (AC25, AC33), закрытие B', t_s_open),
 ('24', 'Поиск: ввод геймпадом A/X/Y/B, выдача на каждый символ (AC26, AC28)', t_s_type_pad),
 ('25', 'Поиск: раскладки RU/EN, запоминание (AC27)', t_s_lang),
 ('26', 'Поиск: клавиатура <-> результаты, A/X/B, запуск, вся библиотека (AC29-AC34, AC37)', t_s_results_nav),
 ('27', 'Поиск: чипы и списки платформы/жанра, фасетные счётчики (AC35)', t_s_filters),
 ('28', 'Поиск: пустые состояния, недавние, пустая библиотека (B11)', t_s_empty),
 ('29', 'Поиск: физическая клавиатура (AC32)', t_s_physical),
 ('30', 'Поиск: закрытие сбрасывает строку и фильтры, возврат, меню поверх', t_s_close),
 ('31', 'Поиск: bpRefreshSearch и обновление библиотеки', t_s_refresh),
 ('32', 'Поиск: фокус окна и геймпад (AC36, AC38), автоповтор ⌫', t_s_pad_focus),
 ('33', 'Поиск: данные игр экранируются, спецсимволы не вводятся', t_s_safe),
 ('34', 'Поиск: мышь', t_s_mouse),
 ('35', 'Поиск: размеры 1080p/720p, перекрытия, шрифты', t_s_layout),
 ('36', 'Поиск: aria и reduced motion', t_s_a11y),
]

async def main():
    fails = 0
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        only = set(filter(None, os.environ.get('ONLY', '').split(',')))
        for tid, name, fn in TESTS:
            if only and tid not in only: continue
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
