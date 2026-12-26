#!/usr/bin/env python3
"""UI-тест установки игр из лаунчера (docs/specs/install-games.md: IN-1, IN-4, IN-6, IN-7, IN-10, IN-11 на стороне renderer).
Playwright + Chrome, заглушка window.api. Запуск: python3 test/ui_install.py   (код возврата != 0 при падении)
Скриншоты: /tmp/qa/desktop.png, /tmp/qa/bp.png."""
import asyncio, json, os, sys, urllib.parse
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
SHOTS = '/tmp/qa'

NAMES = {'steam': 'Steam', 'epic': 'Epic Games', 'gog': 'GOG', 'ubisoft': 'Ubisoft Connect', 'ea': 'EA app', 'battlenet': 'Battle.net'}
CLIENTS = ('ubisoft', 'ea', 'battlenet')
DOWNLOADS = 'Открыть загрузки Steam'

def label(p):
    return f'Открыть {NAMES[p]} для установки' if p in CLIENTS else f'Установить в {NAMES[p]}'

def game(platform, gid, title, **kw):
    d = dict(platform=platform, id=str(gid), title=title, installed=False, owned=True)
    d['install'] = {'type': 'openClient'} if platform in CLIENTS else {'type': 'url', 'url': 'x'}
    d.update(kw)
    return d

def installed(platform, gid, title, **kw):
    g = game(platform, gid, title, installed=True, launch={'type': 'url', 'url': 'x'}, installPath=f'D:\\Games\\{title}')
    del g['install']
    g.update(kw)
    return g

def downloading(gid, title):
    return game('steam', gid, title, downloading=True, install={'type': 'url', 'url': 'steam://open/downloads'})

def lib():
    return [game(p, f'{p}-1', f'Проба {NAMES[p]}') for p in NAMES] + [
        downloading(70, 'Загружаемая игра'),
        game('ea', 'galaxy-7', 'Звёздный рубеж™'),
        installed('gog', 9, 'Старая крепость'),
    ]

MOCK = r"""
navigator.getGamepads=()=>[];
window.__lib=__GAMES__; window.__ran=[]; window.__runRes=null; window.__cb={}; window.__scanHook=null;
const pack=(games)=>({games,notes:[],scannedAt:Date.now()});
window.api={
 getState:async()=>({library:pack(window.__lib),settings:{steamApiKeySet:false,steamId:'',epicUser:null}}),
 scan:async()=>{ if(window.__scanHook) window.__scanHook(); return pack(window.__lib); },
 saveSettings:async s=>s, epicLogin:async()=>({}), epicLogout:async()=>({}),
 run:async a=>{window.__ran.push(a); return window.__runRes||{ok:true}},
 openHelp:async()=>true, setFullScreen:async()=>true, onLeaveFullScreen:()=>{},
 getAutostart:async()=>({enabled:false,supported:true}), setAutostart:async()=>({enabled:false,supported:true}),
 getAppInfo:async()=>({version:'1.0.0',portable:true}), getUnblockState:async()=>({supported:false}),
 onProgress:()=>{}, onGameState:()=>{}, onPadHotkey:()=>{},
 onLibraryUpdated:cb=>{window.__cb.lib=cb}, onGameInstalled:cb=>{window.__cb.installed=cb},
};
window.__update=(games)=>{window.__lib=games; window.__cb.lib(pack(games))};
"""

results = []

def check(cond, msg):
    if not cond:
        raise AssertionError(msg)

async def open_page(browser, games, errs, bp=False, **ctx):
    ctx.setdefault('viewport', {'width': 1280, 'height': 800})
    pg = await browser.new_page(**ctx)
    pg.set_default_timeout(4000)
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script(MOCK.replace('__GAMES__', json.dumps(games)))
    await pg.goto(URL)
    # старт приложения закончен: библиотека показана и стартовое фоновое сканирование завершилось
    await pg.wait_for_function("state.loaded && bp.active && !document.getElementById('btnScan').disabled && document.getElementById('progress').classList.contains('hidden')")
    if not bp:
        await pg.evaluate('bpExit()')
        await pg.wait_for_selector('#grid .card')
    return pg

ev = lambda pg, js, *a: pg.evaluate(js, *a)
toast = lambda pg: ev(pg, "(()=>{const t=document.getElementById('toast');return t.classList.contains('hidden')?'':t.textContent})()")
ran = lambda pg: ev(pg, "window.__ran")
reset = lambda pg: ev(pg, "window.__ran=[]; window.__runRes=null; document.getElementById('toast').classList.add('hidden'); document.getElementById('toast').textContent=''")
d_labels = lambda pg: ev(pg, "[...document.querySelectorAll('#dActions button')].map(b=>b.textContent)")
d_focus = lambda pg: ev(pg, "document.getElementById('dActions').contains(document.activeElement)?document.activeElement.textContent:(document.activeElement&&document.activeElement.tagName)")
b_labels = lambda pg: ev(pg, "[...document.querySelectorAll('.bp-d-actions .bp-btn')].map(b=>b.textContent)")
b_focused = lambda pg: ev(pg, "document.querySelector('.bp-d-actions .focused')?.textContent")
update = lambda pg, games: ev(pg, "g=>window.__update(g)", games)

async def open_detail(pg, key):
    await pg.click(f'#grid .card[data-key="{key}"] .name')
    await pg.wait_for_selector('#detail:not(.hidden)')

async def open_bp_detail(pg, key):
    await ev(pg, "k=>{bp.tab=bpTabs().findIndex(t=>t.id==='all'); bp.screen='library'; bpRender(); bp.focus=bp.list.findIndex(g=>keyOf(g)===k); bpUpdateFocus(false); bpOpenDetail(bp.list[bp.focus])}", key)

async def t_normal_buttons(b, errs):
    """IN-1, IN-4, IN-7: обычный режим, подпись, run с kind install, подсказка только для клиентов."""
    pg = await open_page(b, lib(), errs)
    cases = [(f'{p}:{p}-1', f'Проба {NAMES[p]}', p, label(p)) for p in NAMES]
    cases.append(('steam:70', 'Загружаемая игра', 'steam', DOWNLOADS))
    for key, title, p, want in cases:
        await reset(pg)
        await open_detail(pg, key)
        labels = await d_labels(pg)
        check(labels[0] == want, f'{key}: кнопка {labels[0]!r}, ожидалась {want!r}')
        await pg.click('#dActions [data-act="install"]')
        await pg.wait_for_function('window.__ran.length===1')
        check(await ran(pg) == [{'key': key, 'kind': 'install'}], f'{key}: run {await ran(pg)}')
        hint = f'Найдите «{title}» в {NAMES[p]} и нажмите «Установить»' if p in CLIENTS else ''
        check(await toast(pg) == hint, f'{key}: тост {await toast(pg)!r}, ожидался {hint!r}')
        await pg.keyboard.press('Escape')
        await pg.wait_for_selector('#detail', state='hidden')
    await pg.close()

async def t_bp_buttons(b, errs):
    """IN-1, IN-4, IN-7 в Big Picture."""
    pg = await open_page(b, lib(), errs, bp=True)
    cases = [(f'{p}:{p}-1', f'Проба {NAMES[p]}', p, label(p)) for p in NAMES]
    cases.append(('steam:70', 'Загружаемая игра', 'steam', DOWNLOADS))
    for key, title, p, want in cases:
        await reset(pg)
        await open_bp_detail(pg, key)
        labels = await b_labels(pg)
        check(labels[0] == want and await b_focused(pg) == want, f'{key}: {labels}, фокус {await b_focused(pg)!r}')
        await pg.keyboard.press('Enter')
        await pg.wait_for_function('window.__ran.length===1')
        check(await ran(pg) == [{'key': key, 'kind': 'install'}], f'{key}: run {await ran(pg)}')
        hint = f'Найдите «{title}» в {NAMES[p]} и нажмите «Установить»' if p in CLIENTS else ''
        check(await toast(pg) == hint, f'{key}: тост {await toast(pg)!r}')
        await pg.keyboard.press('Escape')
        await pg.wait_for_function("bp.screen==='library'")
    await pg.close()

async def t_no_client(b, errs):
    """IN-4: NO_CLIENT - сообщение об ошибке и никакой подсказки, в обоих режимах."""
    msg = 'Не найден клиент Ubisoft Connect. Установите его и попробуйте снова.'
    res = {'ok': False, 'code': 'NO_CLIENT', 'message': msg}
    pg = await open_page(b, lib(), errs)
    await open_detail(pg, 'ubisoft:ubisoft-1')
    await ev(pg, "r=>{window.__runRes=r}", res)
    await pg.click('#dActions [data-act="install"]')
    await pg.wait_for_function("!document.getElementById('toast').classList.contains('hidden')")
    check(await toast(pg) == msg, f'тост: {await toast(pg)!r}')
    check(await ev(pg, "document.getElementById('toast').classList.contains('err')"), 'тост ошибки не выделен')
    await pg.keyboard.press('Escape')
    await ev(pg, 'bpEnter()')
    await reset(pg)
    await open_bp_detail(pg, 'ubisoft:ubisoft-1')
    await ev(pg, "r=>{window.__runRes=r}", res)
    await pg.keyboard.press('Enter')
    await pg.wait_for_selector('#bpLaunch:not(.hidden)')
    check(await pg.text_content('#bpLaunchMsg') == msg, f'BP: {await pg.text_content("#bpLaunchMsg")!r}')
    check(await pg.text_content('#bpLaunchTitle') == 'Не удалось выполнить действие', 'заголовок ошибки')
    check(await toast(pg) == '', f'BP: лишний тост {await toast(pg)!r}')
    await pg.keyboard.press('Escape')
    await pg.wait_for_selector('#bpLaunch', state='hidden')
    await pg.close()

async def t_downloading_status(b, errs):
    """IN-6: «Скачивается» в сетке, списке, карточке и Big Picture, без процентов, фильтр «Не установленные»."""
    pg = await open_page(b, lib(), errs)
    card = '#grid .card[data-key="steam:70"]'
    check(await pg.text_content(card + ' .dbadge') == 'Скачивается', 'метка на карточке')
    check('скачивается' in await pg.text_content(card + ' .sub'), 'подпись карточки')
    check('скачивается' in await pg.get_attribute(card, 'aria-label'), 'aria-label')
    check('%' not in await pg.text_content(card), 'процентов быть не должно')
    await pg.click('[data-status="notinstalled"]')
    await pg.wait_for_selector('#grid .card[data-key="gog:9"]', state='detached')
    check(await pg.locator(card).count() == 1, 'нет в «Не установленных»')
    await pg.click('[data-status="installed"]')
    await pg.wait_for_selector('#grid .card[data-key="gog:9"]')
    check(await pg.locator(card).count() == 0, 'попала в «Установленные»')
    await pg.click('[data-status="all"]')
    await pg.click('#viewList')
    await pg.wait_for_selector('#grid.list .card')
    check(await pg.is_visible(card + ' .sub') and 'скачивается' in await pg.text_content(card + ' .sub'), 'статус в режиме списка не виден')
    await pg.click('#viewGrid')
    await open_detail(pg, 'steam:70')
    check(await pg.text_content('#dBadges .tag.busy') == 'Скачивается', 'тег в карточке')
    await pg.keyboard.press('Escape')
    await ev(pg, 'bpEnter()')
    await ev(pg, "bp.tab=bpTabs().findIndex(t=>t.id==='notinstalled'); bpRender(); bp.focus=bp.list.findIndex(g=>g.id==='70'); bpUpdateFocus(false)")
    check(await pg.text_content('#bpGrid .bp-card.focused .bp-dl') == 'Скачивается', 'метка BP')
    check('скачивается' in await pg.text_content('#bpInfo'), 'строка под сеткой BP')
    await open_bp_detail(pg, 'steam:70')
    check('Скачивается' in await pg.text_content('.bp-d-meta'), 'экран игры BP')
    # поиск Big Picture: та же метка
    await pg.keyboard.press('Escape')
    await pg.keyboard.press('/')
    # keyboard.type для кириллицы не порождает keydown (в отличие от настоящей клавиатуры), поэтому события шлём сами
    await ev(pg, "for (const key of 'Загр') document.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}))")
    await pg.wait_for_selector('#bpSGrid .bp-card .bp-dl')
    await pg.close()

async def t_game_installed(b, errs):
    """IN-10 (renderer): сообщение, в том числе для нескольких игр; итог сканирования его не затирает."""
    pg = await open_page(b, lib(), errs)
    await ev(pg, "window.__cb.installed({titles:['Звёздный рубеж']})")
    check(await toast(pg) == 'Игра «Звёздный рубеж» установлена', f'{await toast(pg)!r}')
    await ev(pg, "window.__cb.installed({titles:['А','Б']})")
    check(await toast(pg) == 'Игра «А» установлена\nИгра «Б» установлена', f'{await toast(pg)!r}')
    await reset(pg)
    for bad in ('null', '{}', "{titles:'x'}", '{titles:[]}'):
        await ev(pg, f'window.__cb.installed({bad})')
    check(await toast(pg) == '', 'мусорные события не должны показывать тост')
    await ev(pg, "window.__scanHook=()=>window.__cb.installed({titles:['Х']})")
    await ev(pg, 'scan()')
    check(await toast(pg) == 'Игра «Х» установлена', f'итог сканирования затёр сообщение: {await toast(pg)!r}')
    await ev(pg, 'bpEnter()')
    await reset(pg)
    await ev(pg, "window.__cb.installed({titles:['Х']})")
    check(await pg.is_visible('#toast'), 'в Big Picture тост не виден')
    await pg.close()

def with_installed(games, old_key, new):
    return [new if f"{g['platform']}:{g['id']}" == old_key else g for g in games]

async def t_update_normal(b, errs):
    """IN-11, обычный режим: фокус карточки, фильтр, открытая карточка, смена id galaxy-… на настоящий."""
    new = installed('ea', '{reg-1}', 'Звёздный рубеж')
    pg = await open_page(b, lib(), errs)
    await pg.click('[data-status="notinstalled"]')
    await pg.wait_for_selector('#grid .card[data-key="gog:9"]', state='detached')
    await pg.focus('#grid .card[data-key="steam:steam-1"]')
    await update(pg, lib())
    check(await ev(pg, "document.activeElement.dataset.key") == 'steam:steam-1', 'фокус карточки потерян')
    check(await ev(pg, "state.filters.status") == 'notinstalled', 'фильтр сброшен')
    # игра под фокусом установилась и ушла из выдачи: фокус на соседней
    await pg.focus('#grid .card[data-key="ea:galaxy-7"]')
    await update(pg, with_installed(lib(), 'ea:galaxy-7', new))
    check(await ev(pg, "!!document.activeElement.closest('#grid .card')"), 'фокус не на карточке')
    check(await ev(pg, "state.filters.status") == 'notinstalled', 'фильтр сброшен')
    # смена id под фильтром «Все игры»: фокус остаётся на той же игре
    await update(pg, lib())
    await pg.click('[data-status="all"]')
    await pg.focus('#grid .card[data-key="ea:galaxy-7"]')
    await update(pg, with_installed(lib(), 'ea:galaxy-7', new))
    check(await ev(pg, "document.activeElement.dataset.key") == 'ea:{reg-1}', f'фокус: {await ev(pg, "document.activeElement.dataset.key")}')
    # открытая карточка: кнопки обновляются, фокус внутри, после закрытия фокус на карточке с новым id
    await update(pg, lib())
    await open_detail(pg, 'ea:galaxy-7')
    await pg.focus('#dActions [data-act="install"]')
    await update(pg, with_installed(lib(), 'ea:galaxy-7', new))
    labels = await d_labels(pg)
    check(await pg.is_visible('#detail') and labels[0] == '▶ Играть', f'кнопки: {labels}')
    check(await d_focus(pg) == '▶ Играть', f'фокус: {await d_focus(pg)!r}')
    check(await ev(pg, "document.getElementById('detail').dataset.key") == 'ea:{reg-1}', 'ключ карточки')
    await reset(pg)
    await pg.keyboard.press('Enter')
    await pg.wait_for_function('window.__ran.length===1')
    check(await ran(pg) == [{'key': 'ea:{reg-1}', 'kind': 'launch'}], f'{await ran(pg)}')
    await pg.keyboard.press('Escape')
    await pg.wait_for_selector('#detail', state='hidden')
    check(await ev(pg, "document.activeElement.dataset.key") == 'ea:{reg-1}', 'фокус после закрытия')
    # фокус на другой кнопке остаётся на ней; началась загрузка -> кнопка меняется
    await open_detail(pg, 'steam:steam-1')
    await pg.focus('#dActions [data-act="fav"]')
    await update(pg, with_installed(lib(), 'steam:steam-1', downloading('steam-1', 'Проба Steam')))
    check((await d_labels(pg))[0] == DOWNLOADS, f'{await d_labels(pg)}')
    check(await ev(pg, "document.activeElement.dataset.act") == 'fav', f'фокус ушёл с «В избранное»: {await d_focus(pg)!r}')
    await pg.close()

async def t_update_bp(b, errs):
    """IN-11, Big Picture: вкладка, фокус, экран игры, меню поверх него, смена id."""
    new = installed('ea', '{reg-1}', 'Звёздный рубеж')
    after = with_installed(lib(), 'ea:galaxy-7', new)
    pg = await open_page(b, lib(), errs, bp=True)
    tab = lambda: ev(pg, "bpTabs()[bp.tab].id")
    focused = lambda: ev(pg, "keyOf(bp.list[bp.focus])")
    async def select(tab_id, key):
        await ev(pg, "([t,k])=>{bp.screen='library'; bp.tab=bpTabs().findIndex(x=>x.id===t); bpRender(); bp.focus=bp.list.findIndex(g=>keyOf(g)===k); bpUpdateFocus(false)}", [tab_id, key])
    await select('notinstalled', 'steam:70')
    await update(pg, lib())
    check(await tab() == 'notinstalled' and await focused() == 'steam:70', f'{await tab()} {await focused()}')
    await select('all', 'ea:galaxy-7')
    await update(pg, after)
    check(await tab() == 'all' and await focused() == 'ea:{reg-1}', f'смена id: {await tab()} {await focused()}')
    check('Звёздный рубеж' in await pg.text_content('#bpGrid .bp-card.focused'), 'подсветка не на той карточке')
    # экран игры
    await update(pg, lib())
    await open_bp_detail(pg, 'ea:galaxy-7')
    await update(pg, after)
    check(await ev(pg, "bp.screen") == 'detail' and (await b_labels(pg))[0] == '▶ Играть', f'{await b_labels(pg)}')
    check(await b_focused(pg) == '▶ Играть' and await tab() == 'all', f'фокус: {await b_focused(pg)!r}')
    await reset(pg)
    await pg.keyboard.press('Enter')
    await pg.wait_for_function('window.__ran.length===1')
    check(await ran(pg) == [{'key': 'ea:{reg-1}', 'kind': 'launch'}], f'{await ran(pg)}')
    await ev(pg, "bpLaunchHide()")
    # фокус на «Назад» остаётся на «Назад», хотя номер кнопки изменился
    await update(pg, lib())
    await open_bp_detail(pg, 'ea:galaxy-7')
    await ev(pg, "bp.detailFocus=bp.detailActions.findIndex(a=>a.back); bpDetailFocus()")
    await update(pg, after)
    check(await b_focused(pg) == 'Назад', f'фокус: {await b_focused(pg)!r}')
    # меню поверх экрана игры
    await update(pg, lib())
    await open_bp_detail(pg, 'ea:galaxy-7')
    await pg.keyboard.press('m')
    await pg.wait_for_function("bp.screen==='menu'")
    await update(pg, after)
    check(await ev(pg, "bp.screen") == 'menu', 'меню закрылось')
    await pg.keyboard.press('Escape')
    await pg.wait_for_function("bp.screen==='detail'")
    check((await b_labels(pg))[0] == '▶ Играть', f'под меню не обновилось: {await b_labels(pg)}')
    await pg.close()

async def t_update_bp_search(b, errs):
    """IN-11, поиск Big Picture: фокус результата остаётся на той же игре после смены id galaxy-… (дефект QA-1)."""
    games = lib() + [game('steam', 55, 'Рубеж')]
    pg = await open_page(b, games, errs, bp=True)
    await pg.keyboard.press('/')
    await ev(pg, "for (const key of 'рубеж') document.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}))")
    await pg.wait_for_function('bp.search.list.length===2')
    await ev(pg, "bp.search.zone='results'; bp.search.resFocus=bp.search.list.findIndex(g=>g.id==='galaxy-7'); bpSResFocus(false)")
    await update(pg, with_installed(games, 'ea:galaxy-7', installed('ea', '{reg-1}', 'Звёздный рубеж')))
    got = await ev(pg, "keyOf(bp.search.list[bp.search.resFocus])")
    check(got == 'ea:{reg-1}', f'фокус перешёл на {got}')
    await pg.close()

def cover(title, c1, c2):
    words = title.split()
    text = ''.join(f'<text x="150" y="{300 + i * 38}" font-size="30">{w}</text>' for i, w in enumerate(words))
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
           f'<stop offset="0" stop-color="{c1}"/><stop offset="1" stop-color="{c2}"/></linearGradient></defs><rect width="300" height="450" fill="url(#g)"/>'
           f'<circle cx="210" cy="120" r="70" fill="#fff" opacity=".18"/><path d="M0 330 90 190l60 80 50-55 100 115v120H0z" fill="#000" opacity=".3"/>'
           f'<g fill="#fff" font-family="sans-serif" font-weight="700" text-anchor="middle">{text}</g></svg>')
    return 'data:image/svg+xml,' + urllib.parse.quote(svg)

def showcase():
    rows = [
        (downloading, ('2001', 'Алый предел'), ('#1d4e89', '#0b1d3a')),
        (lambda *a: game('ubisoft', *a), ('2002', 'Тени архипелага', ), ('#0f766e', '#052e2b')),
        (lambda *a: installed('steam', *a, playtime=2540, size=48_300_000_000), ('2003', 'Пепельный тракт'), ('#9a3412', '#2b0d05')),
        (lambda *a: game('ea', *a), ('2004', 'Ночной экспресс'), ('#6d28d9', '#1e0b45')),
        (lambda *a: game('battlenet', *a), ('2005', 'Осада маяка'), ('#1e40af', '#0a0f2e')),
        (lambda *a: game('epic', *a), ('2006', 'Бумажный лис'), ('#b45309', '#3a1a02')),
        (lambda *a: installed('gog', *a, playtime=610), ('2007', 'Соляные копи'), ('#475569', '#0f172a')),
        (lambda *a: game('steam', *a), ('2008', 'Дальняя орбита'), ('#be185d', '#3b0620')),
    ]
    return [dict(make(*args), cover=cover(args[1], *colors)) for make, args, colors in rows]

async def t_screenshots(b, errs):
    os.makedirs(SHOTS, exist_ok=True)
    pg = await open_page(b, showcase(), errs, device_scale_factor=2)
    await open_detail(pg, 'ubisoft:2002')
    await pg.wait_for_function("[...document.images].every(i=>i.complete)")
    check((await d_labels(pg))[0] == label('ubisoft'), 'кнопка на скриншоте')
    await pg.screenshot(path=f'{SHOTS}/desktop.png', animations='disabled')
    await pg.keyboard.press('Escape')
    await ev(pg, "bpEnter(); bp.tab=bpTabs().findIndex(t=>t.id==='all'); bpRender(); bp.focus=bp.list.findIndex(g=>g.downloading); bpUpdateFocus(false); document.getElementById('toast').classList.add('hidden')")
    await pg.wait_for_selector('#bpGrid .bp-card.focused .bp-dl')
    await pg.wait_for_function("[...document.images].every(i=>i.complete)")
    await pg.screenshot(path=f'{SHOTS}/bp.png', animations='disabled')
    await pg.close()

TESTS = [t_normal_buttons, t_bp_buttons, t_no_client, t_downloading_status, t_game_installed, t_update_normal, t_update_bp, t_update_bp_search, t_screenshots]

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        for t in TESTS:
            errs = []
            try:
                await asyncio.wait_for(t(b, errs), 30)
                check(not errs, f'ошибки страницы: {errs}')
                results.append((t.__name__, True, ''))
            except Exception as e:
                results.append((t.__name__, False, f'{type(e).__name__}: {e} {errs or ""}'))
        await b.close()
    for name, ok, detail in results:
        print('PASS' if ok else 'FAIL', name, detail)
    failed = sum(not ok for _, ok, _ in results)
    print(f'\n{len(results) - failed} passed, {failed} failed (ui_install.py)')
    sys.exit(1 if failed else 0)

asyncio.run(main())
