#!/usr/bin/env python3
"""UI-тест «Избранного» и «Скрытых» (docs/specs/favorites-hidden.md), Playwright + Chrome, заглушка window.api.
Запуск: python3 test/ui_marks.py   (ONLY=1,2 - выборочно; код возврата != 0 при падении)"""
import asyncio, json, os, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

def mk(platform, gid, title, **kw):
    d = dict(platform=platform, id=gid, title=title, installed=True, owned=True, launch={'type': 'url', 'url': 'x'})
    d.update(kw); return d

LIB = [
    mk('steam', '1', 'Alpha', genres=['rpg'], lastPlayed=1_700_000_000_000),
    mk('steam', '2', 'Bravo', genres=['action']),
    mk('steam', '3', 'Charlie', installed=False, launch=None),
    mk('epic', '4', 'Delta', genres=['rpg']),
    mk('pc', 'd1', 'Echo', pc={'manual': False}),
]

MOCK = r"""
window.__pad={buttons:Array.from({length:17},()=>({pressed:false,value:0})),axes:[0,0,0,0],id:'Xbox Controller',mapping:'standard',connected:true};
navigator.getGamepads=()=>[window.__pad]; document.hasFocus=()=>true;
window.__lib=__GAMES__;
const lib=()=>({games:window.__lib.map(g=>({...g})),notes:[],scannedAt:Date.now()});
window.api={getState:async()=>({library:lib(),settings:{steamApiKeySet:false,steamId:'',epicUser:null,extraGameDirs:[]}}),
 scan:async()=>lib(), saveSettings:async s=>s, run:async()=>({ok:true}), onProgress:()=>{}, setFullScreen:async()=>true,
 onGameState:cb=>{window.__gs=cb}, onLibraryUpdated:cb=>{window.__cbLib=cb} };
"""

def check(c, m):
    if not c: raise AssertionError(m)

async def page(b, errs, bp=False, games=LIB, vp=(1280, 800), marks=None, pre=''):
    pg = await b.new_page(viewport={'width': vp[0], 'height': vp[1]})
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script(MOCK.replace('__GAMES__', json.dumps(games)) + pre)
    await pg.goto(URL)
    if marks is not None:  # один раз, не в init-скрипте: иначе перезагрузка страницы может вернуть исходные отметки
        await pg.evaluate("m => localStorage.setItem('marks', m)", marks); await pg.reload()
    await pg.wait_for_timeout(500)
    if not bp: await pg.evaluate('bpExit()')
    return pg

A, B, X, Y, DOWN, LEFT = 0, 1, 2, 3, 13, 14

async def pad(pg, i):
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=true'); await pg.wait_for_timeout(60)
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=false'); await pg.wait_for_timeout(60)

texts = lambda pg, sel: pg.evaluate(f"[...document.querySelectorAll({json.dumps(sel)})].map(e=>e.textContent.trim().replace(/\\s+/g,' '))")
names = lambda pg: texts(pg, '#grid .name')
card = lambda key: f'#grid .card[data-key="{key}"]'
toast = lambda pg: pg.evaluate("document.querySelector('#toast').classList.contains('hidden') ? '' : document.querySelector('#toast').textContent")
focused = lambda pg: pg.evaluate("document.activeElement.textContent.trim().replace(/\\s+/g,' ')")
stored = lambda pg: pg.evaluate("JSON.parse(localStorage.getItem('marks')||'null')")
bpstate = lambda pg: pg.evaluate("({screen:bp.screen, tab:bpTabs()[bp.tab].id, list:bp.list.map(g=>g.title), at:bp.list[bp.focus]?bp.list[bp.focus].title:null})")
bptabs = lambda pg: pg.evaluate("bpTabs().map(t=>t.id)")
bpbtn = lambda pg: pg.evaluate("(document.querySelector('.bp-d-actions .focused')||{}).textContent")

async def nav(pg, status):
    await pg.click(f'#statusFilters [data-status={status}]'); await pg.wait_for_timeout(50)

async def act(pg, key, name):
    await pg.click(card(key)); await pg.click(f'#dActions [data-act={name}]'); await pg.wait_for_timeout(80)

async def bp_to(pg, tab, title):
    await pg.evaluate(f"bp.tab=bpTabs().findIndex(t=>t.id==='{tab}'); bp.list=bpList(bpTabs()[bp.tab]); bp.focus=bp.list.findIndex(g=>g.title==='{title}'); bpRender()")

async def bp_press(pg, label):
    for _ in range(10):
        if await bpbtn(pg) == label: break
        await pad(pg, DOWN)
    check(await bpbtn(pg) == label, f'нет кнопки {label}: {await texts(pg, ".bp-d-actions button")}')
    await pad(pg, A); await pg.wait_for_timeout(80)

async def t_favorite(b, errs):  # AC-6, AC-7, AC-9, AC-10
    pg = await page(b, errs)
    check(await pg.is_hidden('#navHid') and await pg.text_content('#cFav') == '0', 'начальное состояние панели')
    await nav(pg, 'fav')
    check('В избранном пока пусто' in await pg.text_content('#empty') and '☆ В избранное' in await pg.text_content('#empty'), 'пустое избранное')
    await nav(pg, 'all')
    await pg.click(card('steam:2'))
    check(await texts(pg, '#dActions button') == ['▶ Играть', '☆ В избранное', 'Скрыть'], f"{await texts(pg, '#dActions button')}")
    await pg.focus('#dActions [data-act=fav]'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(80)
    check(await pg.is_visible('#detail') and await focused(pg) == '★ Убрать из избранного', f'фокус на кнопке: {await focused(pg)}')
    await pg.keyboard.press('Escape')
    check(await pg.query_selector(card('steam:2') + ' .fbadge') is not None, 'значок на обложке')
    check((await pg.get_attribute(card('steam:2'), 'aria-label')).endswith(', в избранном'), 'aria-label')
    check(await pg.query_selector(card('steam:1') + ' .fbadge') is None, 'у остальных значка нет')
    check(await pg.text_content('#cFav') == '1', 'счётчик')
    await nav(pg, 'fav')
    check(await names(pg) == ['Bravo'], f'{await names(pg)}')
    await act(pg, 'steam:2', 'fav'); await pg.keyboard.press('Escape')
    check(await names(pg) == [] and 'пока пусто' in await pg.text_content('#empty'), 'снято в разделе')
    await nav(pg, 'all')
    lab = await pg.get_attribute(card('steam:2'), 'aria-label')
    check(await pg.query_selector(card('steam:2') + ' .fbadge') is None and 'избранном' not in lab, f'значок убран: {lab}')
    await pg.click(card('pc:d1'))
    check(await texts(pg, '#dActions button') == ['▶ Играть', '☆ В избранное'], '«ПК»: избранное есть, «Скрыть» нет')

async def t_hide(b, errs):  # AC-1, AC-2, AC-6, AC-8, AC-10
    pg = await page(b, errs)
    await act(pg, 'epic:4', 'fav'); await pg.keyboard.press('Escape')
    await act(pg, 'epic:4', 'mark-hide')
    check(await pg.is_hidden('#detail') and await toast(pg) == 'Игра скрыта. Вернуть: раздел „Скрытые“', f'тост: {await toast(pg)}')
    check(await names(pg) == ['Alpha', 'Bravo', 'Charlie', 'Echo'], f'{await names(pg)}')
    check(await pg.evaluate("document.activeElement.dataset.key") == 'pc:d1', 'фокус на соседней карточке')
    counts = await pg.evaluate("['cAll','cInstalled','cNot','cFav','cHid'].map(i=>document.getElementById(i).textContent)")
    check(counts == ['4', '3', '1', '0', '1'], f'счётчики: {counts}')
    check(await pg.query_selector('#platformFilters [data-platform=epic]') is None, 'платформа без видимых игр пропала')
    chips = await texts(pg, '#filterBar .chip[data-group=genre]')
    check('Ролевые 1' in chips, f'жанры без скрытой: {chips}')
    await pg.fill('#search', 'delta'); await pg.wait_for_timeout(80)
    check(await names(pg) == [] and (await pg.text_content('#resultCount')).endswith('из 4'), f"{await pg.text_content('#resultCount')}")
    check(await pg.text_content('#cHid') == '1' and await pg.text_content('#cAll') == '0', 'счётчики учитывают запрос')
    await nav(pg, 'hidden')
    check(await names(pg) == ['Delta'] and (await pg.text_content('#resultCount')).endswith('из 1'), 'поиск в «Скрытых»')
    await pg.fill('#search', ''); await pg.wait_for_timeout(80)
    check(await texts(pg, '#platformFilters .nav-item') == ['Epic Games 1'], f"{await texts(pg, '#platformFilters .nav-item')}")
    await pg.click('#platformFilters [data-platform=epic]')
    check(await names(pg) == ['Delta'], 'платформа в «Скрытых»')
    await nav(pg, 'fav')
    check(await names(pg) == [], 'скрытая избранная не видна в «Избранном»')
    await pg.click('#btnResetFilters'); await nav(pg, 'hidden')
    check(await pg.query_selector(card('epic:4') + ' .fbadge') is not None, 'избранное не снято')
    await pg.click(card('epic:4'))
    check(await texts(pg, '#dActions button') == ['▶ Играть', '★ Убрать из избранного', 'Вернуть в библиотеку'], 'кнопки скрытой')
    await pg.click('#dActions [data-act=mark-hide]'); await pg.wait_for_timeout(80)
    check(await pg.is_hidden('#detail') and 'Скрытых игр нет' in await pg.text_content('#empty') and await pg.is_visible('#navHid'), 'открытый пустой раздел')
    await nav(pg, 'fav')
    check(await names(pg) == ['Delta'] and await pg.is_hidden('#navHid'), 'вернулась в «Избранное», раздел «Скрытые» спрятан')
    await pg.click('#btnScan'); await pg.wait_for_timeout(100)
    check(await toast(pg) == 'Найдено игр: 5, установлено: 4', f'тост скана: {await toast(pg)}')

async def t_persist(b, errs):  # AC-3, AC-4
    seed = json.dumps({'v': 1, 'fav': {'steam:galaxy-1': 'Bravo', 'gog:77': 'Gone'}, 'hid': {'steam:galaxy-2': 'CHARLIE™'}, 'x': 1})
    pg = await page(b, errs, marks=seed)
    check(await names(pg) == ['Alpha', 'Bravo', 'Delta', 'Echo'], f'скрыта по названию: {await names(pg)}')
    check(await pg.text_content('#cFav') == '1', 'избранное по названию')
    await act(pg, 'steam:2', 'fav'); await pg.keyboard.press('Escape')
    check((await stored(pg))['fav'] == {'gog:77': 'Gone'}, f'снято полностью, пропавшая цела: {await stored(pg)}')
    await act(pg, 'steam:1', 'fav'); await pg.keyboard.press('Escape')
    await pg.reload(); await pg.wait_for_timeout(500); await pg.evaluate('bpExit()')
    check(await pg.text_content('#cFav') == '1' and await pg.text_content('#cHid') == '1', 'после перезапуска')
    await pg.evaluate("window.__lib=window.__lib.filter(g=>g.id!=='1')"); await pg.click('#btnScan')
    await pg.wait_for_function("state.games.length === window.__lib.length && !document.querySelector('#btnScan').disabled")
    check(await pg.text_content('#cFav') == '0' and 'steam:1' in (await stored(pg))['fav'], 'отметка пропавшей не удалена')

async def t_broken(b, errs):  # формат, AC-5
    pg = await page(b, errs, marks='{"v":1,"fav":[', pre="")
    check(len(await names(pg)) == 5, 'повреждённое значение не мешает')
    await pg.evaluate("const s=Storage.prototype.setItem; Storage.prototype.setItem=function(k,v){if(k==='marks') throw new Error('QuotaExceededError'); return s.call(this,k,v)}; 0")
    await act(pg, 'steam:2', 'mark-hide')
    check('не удалось сохранить' in (await toast(pg)).lower() and 'err' in await pg.get_attribute('#toast', 'class'), f'тост ошибки: {await toast(pg)}')
    check('Bravo' not in await names(pg), 'отметка действует до закрытия')

async def t_bp_tabs(b, errs):  # AC-11, AC-12, AC-13, AC-14
    pg = await page(b, errs, bp=True)
    check(await bptabs(pg) == ['recent', 'installed', 'all', 'notinstalled', 'p:steam', 'p:epic', 'p:pc'], f'{await bptabs(pg)}')
    await bp_to(pg, 'all', 'Bravo'); await pad(pg, A)
    check(await texts(pg, '.bp-d-actions button') == ['▶ Играть', '☆ В избранное', 'Скрыть', 'Назад'], f"{await texts(pg, '.bp-d-actions button')}")
    await bp_press(pg, '☆ В избранное')
    s = await bpstate(pg)
    check(s['screen'] == 'detail' and s['tab'] == 'all' and await bpbtn(pg) == '★ Убрать из избранного', f'{s} {await bpbtn(pg)}')
    check((await bptabs(pg))[1] == 'fav', 'вкладка «Избранное» вторая')
    check(await pg.text_content('#bpTabs .active') == 'Вся библиотека', 'активная вкладка та же')
    await pad(pg, B)
    check((await bpstate(pg))['at'] == 'Bravo', 'фокус на игре')
    await pad(pg, A); await bp_press(pg, 'Скрыть')
    s = await bpstate(pg)
    check(s['screen'] == 'library' and s['tab'] == 'all' and s['at'] == 'Charlie' and 'Bravo' not in s['list'], f'соседняя игра: {s}')
    tabs = await bptabs(pg)
    check('fav' not in tabs and tabs[-1] == 'hidden', f'вкладки: {tabs}')
    await bp_to(pg, 'hidden', 'Bravo'); await pad(pg, A)
    check(await texts(pg, '.bp-d-actions button') == ['▶ Играть', '★ Убрать из избранного', 'Вернуть в библиотеку', 'Назад'], 'кнопки скрытой')
    await bp_press(pg, 'Вернуть в библиотеку')
    s = await bpstate(pg)
    check(s['screen'] == 'library' and s['tab'] == 'recent' and (await bptabs(pg))[1] == 'fav', f'вкладка исчезла: «Недавние»: {s}')
    # снять избранное на вкладке «Избранное» и вернуть: вкладка под экраном игры восстанавливается
    await bp_to(pg, 'fav', 'Bravo'); await pad(pg, A); await bp_press(pg, '★ Убрать из избранного')
    s = await bpstate(pg)
    check(s['screen'] == 'detail' and s['tab'] == 'recent', f'{s}')
    await pad(pg, A)
    check((await bpstate(pg))['tab'] == 'fav', 'вернули отметку - вкладка на месте')
    await pad(pg, A); await pad(pg, B)
    s = await bpstate(pg)
    check(s['screen'] == 'library' and s['tab'] == 'recent', f'после «Назад»: {s}')
    check(await texts(pg, '#bpTabs .active') == ['Недавние'], 'подсветка вкладки')

async def t_bp_search(b, errs):  # AC-1, AC-13
    pg = await page(b, errs, bp=True)
    await pad(pg, Y); await pg.keyboard.type('a'); await pg.wait_for_timeout(100)
    await pg.keyboard.press('Enter'); await pg.wait_for_timeout(80)
    before = await pg.evaluate("bp.search.list.map(g=>g.title)")
    check(len(before) > 2, f'выдача: {before}')
    await pad(pg, A); await bp_press(pg, 'Скрыть')
    r = await pg.evaluate("[bp.screen, bp.search.zone, bp.search.list.map(g=>g.title), bp.search.list[bp.search.resFocus].title]")
    check(r[0] == 'search' and r[1] == 'results' and r[2] == before[1:] and r[3] == before[1], f'после скрытия: {r}, было {before}')
    check((await pg.text_content('#bpSCount')).endswith('из 4'), f"{await pg.text_content('#bpSCount')}")
    await pad(pg, B)
    check(await pg.evaluate('bp.screen') == 'library' and before[0] not in (await bpstate(pg))['list'], 'после закрытия поиска')
    # «недавние» поиска
    await pg.evaluate(f"bpOpenDetail(state.games.find(g=>g.title==='{before[0]}'))"); await bp_press(pg, 'Вернуть в библиотеку')
    await pg.evaluate("bpOpenDetail(state.games.find(g=>g.title==='Alpha'))"); await bp_press(pg, 'Скрыть')
    await pad(pg, Y)
    check(await pg.evaluate("[bp.search.mode, bp.search.list.length]") == ['recent', 0], 'скрытой нет в «недавних»')
    check('Всего игр: 4' in await pg.text_content('#bpSGrid'), 'счётчик без скрытой')

async def t_modes(b, errs):  # AC-14, AC-15
    pg = await page(b, errs, bp=True)
    await bp_to(pg, 'p:steam', 'Charlie')
    await pg.evaluate('bpExit()')
    await act(pg, 'epic:4', 'fav'); await pg.keyboard.press('Escape')
    await act(pg, 'steam:2', 'mark-hide')
    await pg.evaluate('bpEnter()'); await pg.wait_for_timeout(100)
    s = await bpstate(pg)
    check(s['tab'] == 'p:steam' and s['at'] == 'Charlie' and 'Bravo' not in s['list'], f'вкладка по id: {s}')
    check((await bptabs(pg))[1] == 'fav' and (await bptabs(pg))[-1] == 'hidden', 'отметки видны в Big Picture')
    await bp_to(pg, 'fav', 'Delta'); await pad(pg, A); await bp_press(pg, '★ Убрать из избранного'); await pad(pg, B)
    await pg.evaluate('bpExit()')
    check(await pg.text_content('#cFav') == '0' and await pg.query_selector(card('epic:4') + ' .fbadge') is None, 'и обратно')
    # пересканирование не переключает вкладку
    await pg.evaluate('bpEnter()'); await bp_to(pg, 'all', 'Delta')
    await pg.evaluate("window.__cbLib && 0; applyLibrary({games:window.__lib.map(g=>({...g})),notes:[],scannedAt:1})")
    s = await bpstate(pg)
    check(s['tab'] == 'all' and s['at'] == 'Delta' and 'Bravo' not in s['list'], f'после скана: {s}')

async def t_all_hidden(b, errs):
    games = [mk('steam', '1', 'Alpha')]
    pg = await page(b, errs, games=games)
    await act(pg, 'steam:1', 'mark-hide')
    check('Все игры скрыты' in await pg.text_content('#empty'), 'обычный режим')
    await pg.evaluate('bpEnter()'); await pg.wait_for_timeout(80)
    check('Все игры скрыты' in await pg.text_content('#bpGrid') and (await bptabs(pg))[-1] == 'hidden', 'Big Picture')

async def t_layout(b, errs):  # AC-12: максимум кнопок помещается над подсказками
    games = [mk('steam', '1', 'Очень длинное название игры которое займёт целых три строки на экране ' * 2, installPath='D:\\g', store='https://x', launchExeFallback={'type': 'exe', 'path': 'x'})]
    for vp in ((1280, 720), (1920, 1080)):
        pg = await page(b, errs, bp=True, games=games, vp=vp)
        await pg.evaluate('bpOpenDetail(state.games[0])'); await pg.wait_for_timeout(200)
        r = await pg.evaluate("(()=>{const bs=[...document.querySelectorAll('.bp-d-actions .bp-btn')]; const h=document.querySelector('#bpHints .bp-hint').getBoundingClientRect(); return [bs.length, bs[bs.length-1].getBoundingClientRect().bottom, h.top, document.querySelector('.bp-d-title').getBoundingClientRect().top]})()")
        check(r[0] == 7 and r[1] <= r[2] and r[3] >= 0, f'{vp}: {r}')
        await pg.close()

async def t_neighbours_bp(b, errs):  # AC-13: соседняя игра, конец списка, вкладка «Скрытые» остаётся
    pg = await page(b, errs, bp=True)
    await bp_to(pg, 'all', 'Delta'); await pad(pg, A); await bp_press(pg, 'Скрыть')
    check((await bpstate(pg))['at'] == 'Echo', f'следующая: {await bpstate(pg)}')
    await bp_to(pg, 'p:steam', 'Charlie'); await pad(pg, A); await bp_press(pg, 'Скрыть')
    s = await bpstate(pg)
    check(s['tab'] == 'p:steam' and s['at'] == 'Bravo', f'последняя в списке: предыдущая: {s}')
    await bp_to(pg, 'hidden', 'Charlie'); await pad(pg, A); await bp_press(pg, 'Вернуть в библиотеку')
    s = await bpstate(pg)
    check(s['tab'] == 'hidden' and s['at'] == 'Delta', f'вкладка «Скрытые» осталась: {s}')
    await bp_to(pg, 'p:steam', 'Alpha')
    for title in ('Alpha', 'Bravo', 'Charlie'):
        await bp_to(pg, 'p:steam', title); await pad(pg, A); await bp_press(pg, 'Скрыть')
    s = await bpstate(pg)
    check(s['tab'] == 'recent' and 'p:steam' not in await bptabs(pg) and s['screen'] == 'library', f'последняя игра платформы: {s}')

async def t_combined(b, errs):  # AC-1, AC-6: разделы с платформой, жанром и поиском; пустые наборы
    pg = await page(b, errs)
    await act(pg, 'steam:1', 'fav'); await pg.keyboard.press('Escape')
    await act(pg, 'epic:4', 'fav'); await pg.keyboard.press('Escape')
    await nav(pg, 'fav'); await pg.click('#filterBar .chip[data-id=rpg]')
    check(await names(pg) == ['Alpha', 'Delta'], f'{await names(pg)}')
    await pg.click('#platformFilters [data-platform=epic]')
    check(await names(pg) == ['Delta'], 'платформа')
    await pg.fill('#search', 'alp'); await pg.wait_for_timeout(80)
    check(await names(pg) == [], 'поиск')
    await pg.click('#btnResetFilters'); await pg.click('#platformFilters [data-platform=epic]')
    await act(pg, 'epic:4', 'mark-hide')
    check(await names(pg) == [] and await texts(pg, '#platformFilters [data-platform=epic]') == ['Epic Games 0'], 'выбранную платформу можно снять')
    check('Сбросить всё' in await pg.text_content('#empty'), 'пустое состояние')
    check(await pg.evaluate("document.activeElement.id") == 'search', 'фокус не потерян')
    await pg.click('#platformFilters [data-platform=epic]')
    check(len(await names(pg)) == 4, 'фильтр снят')

async def t_search_facets(b, errs):  # AC-1: меню платформ и жанров поиска Big Picture
    games = [mk('steam', '1', 'Alpha', genres=['action']), mk('epic', '4', 'Delta', genres=['rpg'])]
    pg = await page(b, errs, bp=True, games=games, marks=json.dumps({'v': 1, 'fav': {}, 'hid': {'epic:4': 'Delta'}}))
    await pad(pg, Y)
    for kind, expect in (('platform', ['steam']), ('genre', ['action', 'none'])):
        ids = await pg.evaluate(f"(()=>{{bp.search.fmenu={{kind:'{kind}',focus:0}}; bpSFmenuItems(); const r=bp.search.fmenu.items.map(i=>i.id); bp.search.fmenu=null; return r}})()")
        check(ids == expect, f'{kind}: {ids}')

async def t_update_open(b, errs):  # AC-4: library-updated при открытой карточке скрытой игры, смена id
    moved = json.dumps([dict(g, id='999') if g['id'] == '2' else g for g in LIB])
    seed = json.dumps({'v': 1, 'fav': {}, 'hid': {'steam:2': 'Bravo'}})
    pg = await page(b, errs, marks=seed)
    await nav(pg, 'hidden'); await pg.click(card('steam:2'))
    await pg.evaluate(f"window.__cbLib({{games:{moved},notes:[],scannedAt:1}})"); await pg.wait_for_timeout(80)
    await pg.click('#dActions [data-act=mark-hide]'); await pg.wait_for_timeout(80)
    check(await pg.is_hidden('#detail') and (await stored(pg))['hid'] == {}, f'снято целиком: {await stored(pg)}')
    await pg.context.close()
    pg = await page(b, errs, bp=True, marks=seed)
    await bp_to(pg, 'hidden', 'Bravo'); await pad(pg, A)
    await pg.evaluate("window.__cbLib({games:window.__lib.map(g=>({...g})),notes:[],scannedAt:1})"); await pg.wait_for_timeout(80)
    s = await bpstate(pg)
    check(s['screen'] == 'detail' and s['tab'] == 'hidden' and await texts(pg, '.bp-d-actions button') == ['▶ Играть', '☆ В избранное', 'Вернуть в библиотеку', 'Назад'], f'тот же id: {s}')
    await pg.evaluate(f"window.__cbLib({{games:{moved},notes:[],scannedAt:2}})"); await pg.wait_for_timeout(80)
    s = await bpstate(pg)
    check(s['screen'] == 'library' and s['tab'] == 'hidden' and s['list'] == ['Bravo'], f'новый id: {s}')

async def t_layout_max(b, errs):  # AC-12: все кнопки, длинное название и полная строка сведений на 1366x768 и 1366x768 при 125%
    games = [mk('steam', '1', 'Очень длинное название игры для проверки трёх строк на узком экране телевизора', installPath='D:\\g', store='https://x',
                launchExeFallback={'type': 'exe', 'path': 'x'}, size=5 * 1024 ** 3, playtime=300, lastPlayed=1_700_000_000_000)]
    bad = []
    for vp in ((1366, 768), (1093, 614), (1280, 720), (1280, 721), (1280, 860), (1280, 861)):
        pg = await page(b, errs, bp=True, games=games, vp=vp)
        await pg.evaluate('bpOpenDetail(state.games[0])'); await pg.wait_for_timeout(200)
        over, top = await pg.evaluate("[Math.round(document.querySelector('.bp-d-actions .bp-btn:last-child').getBoundingClientRect().bottom - document.querySelector('#bpHints .bp-hint').getBoundingClientRect().top), Math.round(document.querySelector('.bp-d-title').getBoundingClientRect().top)]")
        if over > 0 or top < 0: bad.append(f'{vp}: «Назад» заходит под подсказки на {over} px, верх названия {top} px')
        await pg.close()
    check(not bad, '; '.join(bad))

TESTS = [('1', 'Избранное: кнопка, значок, раздел', t_favorite), ('2', 'Скрытые: списки, счётчики, поиск, возврат', t_hide),
    ('3', 'Перезапуск, пересканирование, смена id', t_persist), ('4', 'Повреждённое значение и ошибка записи', t_broken),
    ('5', 'Big Picture: вкладки и фокус', t_bp_tabs), ('6', 'Big Picture: поиск', t_bp_search), ('7', 'Отметки между режимами', t_modes),
    ('8', 'Все игры скрыты', t_all_hidden), ('9', 'Вёрстка экрана игры 720p/1080p', t_layout),
    ('10', 'Big Picture: соседняя игра и исчезающие вкладки', t_neighbours_bp), ('11', 'Разделы вместе с фильтрами и поиском', t_combined),
    ('12', 'Поиск Big Picture: меню без скрытых', t_search_facets), ('13', 'library-updated при открытой скрытой игре', t_update_open),
    ('14', 'Вёрстка экрана игры: максимум содержимого', t_layout_max)]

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
                print(f'FAIL [{tid}] {name}\n     {e}  (test/ui_marks.py:{tb[-1].lineno if tb else 0})')
            for c in b.contexts: await c.close()
        await b.close()
    print(f'\n{len(run)-fails}/{len(run)} passed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
