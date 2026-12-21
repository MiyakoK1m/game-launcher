#!/usr/bin/env python3
"""QA-тесты поиска, фильтров и жанров, дополняющие ui_search.py / ui_bigpicture.py (Playwright + Chrome, заглушка window.api).
Что здесь: гонки ввода, устаревшие сохранённые фильтры, DPI, юникод, замеры производительности на 2000/5000 играх
в обычном режиме и в Big Picture, сквозная цепочка жанров (настоящий main.js + сканер Galaxy + очередь Steam -> UI).
Известные (ещё не исправленные) дефекты помечаются XFAIL (код возврата 0, пока дефект есть; если дефект исправлен - XPASS и код 1: снимите метку).
Запуск: python3 test/ui_search_qa.py   (нужен node и npm ci: цепочка берёт данные у test/helpers/chain-fixture.js)"""
import asyncio, json, os, subprocess, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

CANON = [['action', 'Экшен'], ['shooter', 'Шутеры'], ['rpg', 'Ролевые'], ['adventure', 'Приключения'], ['strategy', 'Стратегии'], ['simulation', 'Симуляторы'],
         ['racing', 'Гонки'], ['sports', 'Спорт'], ['platformer', 'Платформеры'], ['puzzle', 'Головоломки'], ['fighting', 'Файтинги'], ['horror', 'Ужасы'],
         ['casual', 'Казуальные'], ['indie', 'Инди'], ['mmo', 'Онлайн (MMO)'], ['other', 'Другое']]
FEATS = [['single', 'Одиночная'], ['coop', 'Кооператив'], ['multi', 'Мультиплеер'], ['controller', 'Геймпад']]

MOCK = r"""
window.__ran = []; window.__progCb = null; window.__updCb = null; window.__gstate = window.__gstate || null;
window.__pad = {buttons:Array.from({length:17},()=>({pressed:false,value:0})),axes:[0,0,0,0],id:'Xbox Controller',mapping:'standard',connected:true};
navigator.getGamepads = () => [window.__pad];
document.hasFocus = () => true;
const games = __GAMES__;
const gstate = () => window.__gstate || ({enabled:true, canon:__CANON__, features:__FEATS__, progress:{state:'idle',done:0,total:0}, cache:{count:0,bytes:0}, cached:0, total:0});
window.api = { getState: async()=>({library:{games,notes:[],scannedAt:Date.now()},settings:{steamApiKeySet:false,steamId:'',epicUser:null}}),
 scan: async()=>({games,notes:[],scannedAt:Date.now()}), saveSettings: async s=>s, epicLogin:async()=>({}), epicLogout:async()=>({}),
 run: async(a)=>{window.__ran.push(a);return {ok:true}}, openHelp: async()=>true, onLeaveFullScreen:()=>{}, setFullScreen: async()=>true, onProgress:()=>{},
 getAutostart: async()=>({enabled:false,supported:true,portable:false,blockedBySystem:false,retargeted:false}),
 getGenresState: async()=>gstate(), setGenreFetch: async r=>({...gstate(), enabled:r.enabled}), clearGenreCache: async()=>gstate(),
 onGenresProgress: cb=>{window.__progCb=cb}, onGenresUpdated: cb=>{window.__updCb=cb} };
"""

def check(c, m):
    if not c: raise AssertionError(m)
ev = lambda pg, js, arg=None: pg.evaluate(js, arg)

async def page(b, errs, games, vp=(1280, 800), pre='', scale=1, gstate=None):
    ctx = await b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=scale)
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    gs = ('window.__gstate=' + json.dumps(gstate) + ';') if gstate else ''
    await pg.add_init_script(pre + gs + MOCK.replace('__GAMES__', json.dumps(games)).replace('__CANON__', json.dumps([{'id': i, 'label': l} for i, l in CANON])).replace('__FEATS__', json.dumps([{'id': i, 'label': l} for i, l in FEATS])))
    await pg.goto(URL); await pg.wait_for_timeout(500)
    await pg.evaluate('bpExit()')  # приложение всегда стартует в Big Picture; тесты начинают с обычного режима
    return pg

def mkgame(i, title, **kw):
    d = dict(platform='steam', id=str(i), title=title, installed=False, owned=True, genres=[], features=[])
    d.update(kw)
    if d['installed'] and 'launch' not in d: d['launch'] = {'type': 'exe', 'path': 'C:\\G\\%s.exe' % i}
    return d

SMALL = [mkgame(1, 'Alpha Zero', installed=True, genres=['action']), mkgame(2, 'Beta Game', installed=True, genres=['rpg']),
         mkgame(3, 'Gamma Game', platform='gog', installed=True)]

WORDS = ['Dark', 'Light', 'Shadow', 'Dragon', 'Quest', 'Legend', 'Hero', 'Space', 'Star', 'War', 'Craft', 'City', 'Kingdom', 'Blade', 'Storm', 'Frozen',
         'Cyber', 'Neon', 'Ghost', 'Rogue', 'Ведьмак', 'Дикая', 'Охота', 'Мир', 'Война']
def synth(n):
    x = [7]
    def rnd():
        x[0] = (x[0] * 1103515245 + 12345) & 0x7fffffff; return x[0] / 0x7fffffff
    out = []
    for i in range(n):
        k = 1 + int(rnd() * 4); w = [WORDS[int(rnd() * len(WORDS))] for _ in range(k)] + [str(i)]
        out.append(mkgame('s%d' % i, ' '.join(w), platform=['steam', 'epic', 'gog', 'ubisoft'][i % 4], installed=i % 4 == 0, genres=[['action', 'rpg', 'strategy', 'racing', 'sports'][i % 5]], features=['single']))
    return out

# ----------------------------------------------------------------- гонки ввода

async def t_enter_race(b, errs):
    """BUG-1: Enter в той же задаче/кадре, что и последний символ, запускает ПЕРВУЮ игру ПРЕДЫДУЩЕЙ выдачи."""
    pg = await page(b, errs, SMALL)
    await pg.fill('#search', 'alpha'); await pg.wait_for_timeout(200)
    r = await ev(pg, """()=>{ const inp=document.querySelector('#search'); inp.focus();
      inp.value='beta'; inp.dispatchEvent(new Event('input',{bubbles:true}));
      inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      return window.__ran.slice(); }""")
    check(r == [{'key': 'steam:2', 'kind': 'launch'}], f'на «beta»+Enter запущено {r}, ожидали steam:2 (Beta Game)')

async def t_arrowdown_race(b, errs):
    """BUG-1 (вариант): ↓ сразу после ввода фокусирует карточку со СТАРОЙ выдачей."""
    pg = await page(b, errs, SMALL)
    await pg.fill('#search', 'alpha'); await pg.wait_for_timeout(200)
    r = await ev(pg, """()=>{ const inp=document.querySelector('#search'); inp.focus();
      inp.value='beta'; inp.dispatchEvent(new Event('input',{bubbles:true}));
      inp.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
      return document.activeElement && document.activeElement.dataset.key; }""")
    await pg.wait_for_timeout(200)
    after = await ev(pg, "[...document.querySelectorAll('#grid .card .name')].map(n=>n.textContent)")
    check(after == ['Beta Game'], f'после перерисовки выдача {after}')
    check(r in (None, 'steam:2'), f'↓ сфокусировал {r!r} (карточка прошлой выдачи)')

async def t_enter_normal(b, errs):
    """Контроль к BUG-1: при нормальной паузе между вводом и Enter запускается правильная игра."""
    pg = await page(b, errs, SMALL)
    await pg.fill('#search', 'beta'); await pg.wait_for_timeout(120)
    await pg.press('#search', 'Enter'); await pg.wait_for_timeout(80)
    check(await ev(pg, 'window.__ran') == [{'key': 'steam:2', 'kind': 'launch'}], 'Enter после паузы')

# ----------------------------------------------------------------- сохранённые фильтры

async def t_stale_filters(b, errs):
    """Сохранённые фильтры ссылаются на площадку/жанры, которых нет в библиотеке: выдача пуста, но выход есть (✕, «Сбросить всё»)."""
    pre = "localStorage.setItem('filters', JSON.stringify({status:'installed',platforms:['epic'],genres:['shooter'],features:['coop']}));"
    g = [mkgame(1, 'Alpha Zero', installed=True, genres=['action']), mkgame(2, 'Beta', platform='gog', genres=['rpg'])]
    pg = await page(b, errs, g, pre=pre)
    check(await ev(pg, "document.querySelectorAll('#grid .card').length") == 0, 'выдача должна быть пуста')
    check(await ev(pg, "!document.querySelector('#empty').classList.contains('hidden')"), 'пустое состояние показано')
    chips = await ev(pg, "[...document.querySelectorAll('#empty .chip.removable')].map(c=>c.textContent)")
    check(len(chips) == 4 and any('Шутеры' in c for c in chips) and any('Epic' in c for c in chips), f'чипы активных фильтров: {chips}')
    await pg.click('#empty .chip.removable[data-rm="platform:epic"]'); await pg.wait_for_timeout(150)
    await pg.click('#emptyResetAll'); await pg.wait_for_timeout(150)
    check(await ev(pg, "document.querySelectorAll('#grid .card').length") == 2, 'после «Сбросить всё» видны все игры')
    check(await ev(pg, "JSON.parse(localStorage.getItem('filters')).platforms.length") == 0, 'сброс сохранён')
    # Сохранённые фильтры другого формата / мусор
    for raw in ['{"status":"x","platforms":"epic","genres":[1,2,{}],"features":null}', '[]', '"str"', 'null', '{"platforms":["' + 'a' * 500 + '"]}']:
        pg2 = await page(b, errs, g, pre="localStorage.setItem('filters', %s);" % json.dumps(raw))
        n = await ev(pg2, "document.querySelectorAll('#grid .card').length")
        check(n == 2, f'мусорный filters {raw[:30]}: {n} карточек')

async def t_persist_roundtrip(b, errs):
    """AC20 через настоящий перезапуск страницы: фильтры и сортировка возвращаются, текст — нет."""
    g = [mkgame(i, 'Game %02d' % i, platform=['steam', 'gog'][i % 2], installed=i % 3 == 0, genres=[['action', 'rpg'][i % 2]]) for i in range(1, 13)]
    ctx = await b.new_context(viewport={'width': 1280, 'height': 800})
    pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script(MOCK.replace('__GAMES__', json.dumps(g)).replace('__CANON__', json.dumps([{'id': i, 'label': l} for i, l in CANON])).replace('__FEATS__', json.dumps([{'id': i, 'label': l} for i, l in FEATS])))
    await pg.goto(URL); await pg.wait_for_timeout(400)
    await pg.evaluate('bpExit()')  # приложение всегда стартует в Big Picture; тесты начинают с обычного режима
    await pg.click('#statusFilters [data-status="installed"]'); await pg.click('#filterBar .chip[data-id="rpg"]')
    await pg.select_option('#sort', 'size'); await pg.fill('#search', 'game'); await pg.wait_for_timeout(200)
    await pg.reload(); await pg.wait_for_timeout(500); await pg.evaluate('bpExit()')
    check(await pg.input_value('#search') == '', 'поле поиска пусто после перезапуска')
    check(await pg.input_value('#sort') == 'size', 'сортировка сохранена')
    check(await ev(pg, "state.filters.status") == 'installed' and await ev(pg, "state.filters.genres") == ['rpg'], 'фильтры сохранены')
    await ctx.close()

# ----------------------------------------------------------------- DPI и размеры окна

async def t_dpi(b, errs):
    g = SMALL + [mkgame(10 + i, 'Игра с очень длинным названием номер %d которое не помещается в карточку' % i, genres=['rpg', 'adventure', 'indie', 'horror']) for i in range(30)]
    for scale, vp in [(1.25, (1280, 720)), (1.5, (1366, 768)), (2.0, (860, 560)), (3.0, (860, 560))]:
        pg = await page(b, errs, g, vp=vp, scale=scale)
        r = await ev(pg, """()=>({sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth,
          top:(()=>{const t=document.querySelector('.topbar').getBoundingClientRect(); return [t.left,t.right]})(),
          search:(()=>{const t=document.querySelector('#search').getBoundingClientRect(); return [t.width,t.height]})(),
          bar:document.querySelector('#filterBar').scrollWidth - document.querySelector('#filterBar').clientWidth})""")
        check(r['sw'] <= r['cw'], f'x{scale} {vp}: горизонтальная прокрутка {r}')
        check(r['top'][1] <= vp[0] + 1 and r['search'][0] >= 120, f'x{scale} {vp}: topbar/поиск {r}')
        check(r['bar'] <= 1, f'x{scale} {vp}: панель фильтров шире окна {r}')
        await pg.close()

async def t_resize(b, errs):
    """Изменение размера окна на лету не ломает панель, сворачивание жанров пересчитывается."""
    g = [mkgame(i, 'Game %02d' % i, genres=[c for c, _ in CANON[:15]][i % 15:i % 15 + 3]) for i in range(1, 40)]
    pg = await page(b, errs, g)
    for w, h in [(1280, 800), (860, 560), (1600, 900), (900, 600), (1280, 800)]:
        await pg.set_viewport_size({'width': w, 'height': h}); await pg.wait_for_timeout(250)
        r = await ev(pg, "({sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth, errs:0})")
        check(r['sw'] <= r['cw'], f'{w}x{h}: горизонтальная прокрутка {r}')
        more = await ev(pg, "(()=>{const m=document.querySelector('#filterBar .chip-more'); return m && !m.classList.contains('hidden')})()")
        check(more is not None, 'кнопка «Ещё» существует')

# ----------------------------------------------------------------- юникод в интерфейсе

async def t_unicode_ui(b, errs):
    g = [mkgame(1, '😀 Happy Game', installed=True), mkgame(2, 'لعبة Arabic Game'), mkgame(3, 'Ёжик в тумане: Путь домой'), mkgame(4, 'Pokémon'.encode().decode() + ' Legends'),
         mkgame(5, '<img src=x onerror=window.__xss=1>Hack'), mkgame(6, 'Zero\u200bWidth Game'), mkgame(7, 'A' * 3000), mkgame(8, 'Игра "кавычки" & <b>теги</b>')]
    pg = await page(b, errs, g)
    for q, want in [('happy', '😀 Happy Game'), ('arabic', 'لعبة Arabic Game'), ('ежик', 'Ёжик в тумане: Путь домой'), ('pokemon', 'Pokémon Legends'), ('hack', '<img src=x onerror=window.__xss=1>Hack'), ('теги', 'Игра "кавычки" & <b>теги</b>')]:
        await pg.fill('#search', q); await pg.wait_for_timeout(150)
        names = await ev(pg, "[...document.querySelectorAll('#grid .card .name')].map(n=>n.textContent)")
        check(want in names, f'«{q}» -> {names}')
    check(await ev(pg, "window.__xss") is None, 'XSS через название игры исполнился')
    check(await ev(pg, "document.querySelectorAll('#grid img[src=x]').length") == 0, 'в DOM появился тег из названия')
    await pg.fill('#search', '😀'); await pg.wait_for_timeout(150)
    await pg.fill('#search', 'a' * 60); await pg.wait_for_timeout(200)
    check(await ev(pg, "document.documentElement.scrollWidth <= document.documentElement.clientWidth"), 'длинное название/запрос вызвал горизонтальную прокрутку')
    # вставка огромного текста: maxlength не даёт
    await ev(pg, "(()=>{const i=document.querySelector('#search'); i.focus(); document.execCommand('insertText', false, 'x'.repeat(100000));})()")
    await pg.wait_for_timeout(200)
    check(len(await pg.input_value('#search')) <= 60, 'вставка 100000 символов не обрезана')

# ----------------------------------------------------------------- производительность (NF1/NF2)

PERF_NOTES = []

async def t_perf_normal(b, errs):
    for n in (2000, 5000):
        pg = await page(b, errs, synth(n), vp=(1280, 800))
        await pg.wait_for_timeout(1200)
        r = await ev(pg, """async()=>{
          const inp=document.querySelector('#search'); inp.focus();
          const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          const out={}; const longs=[];
          new PerformanceObserver(l=>{for(const e of l.getEntries()) longs.push(Math.round(e.duration))}).observe({entryTypes:['longtask']});
          const typ=[]; for (const q of ['d','da','dar','dark','dark ','dark s','dark sh','dark sha']) { const t0=performance.now(); inp.value=q; inp.dispatchEvent(new Event('input',{bubbles:true})); await frame(); typ.push(Math.round(performance.now()-t0)); }
          out.typing=typ;
          const t1=performance.now(); inp.value=''; inp.dispatchEvent(new Event('input',{bubbles:true})); await frame(); out.clear=Math.round(performance.now()-t1);
          const t2=performance.now(); document.querySelector('#statusFilters [data-status=installed]').click(); await frame(); out.status=Math.round(performance.now()-t2);
          const t3=performance.now(); document.querySelector('#btnResetFilters').click(); await frame(); out.reset=Math.round(performance.now()-t3);
          const sync=[]; for (const q of ['ghost','ведьмак','ghst','zzzz','']) { state.query=q; const t=performance.now(); render(); sync.push(Math.round(performance.now()-t)); }
          out.syncRender=sync; out.longtasks=longs; out.cards=document.querySelectorAll('#grid .card').length;
          return out; }""")
        steady = sorted(r['typing'][1:])[len(r['typing'][1:]) // 2]
        msg = f"N={n}: 1-я клавиша {r['typing'][0]} мс, остальные {r['typing'][1:]} (медиана {steady}), очистка запроса {r['clear']} мс, фильтр «Установленные» {r['status']} мс, сброс {r['reset']} мс, render() {r['syncRender']}, самая длинная задача {max(r['longtasks'] or [0])} мс"
        print('     ' + msg); PERF_NOTES.append(msg)
        # Жёсткие границы выбраны с большим запасом (не flaky на медленных CI); цель спецификации NF2 (<100 мс) см. docs/qa/search.md.
        check(r['typing'][0] < 5000 and steady < 1000 and r['clear'] < 2500, f'ввод слишком медленный (потолок регрессии, не цель NF2): {r}')
        await pg.close()

async def t_perf_bp(b, errs):
    for n in (2000, 5000):
        pg = await page(b, errs, synth(n), vp=(1920, 1080))
        await pg.keyboard.press('F11'); await pg.wait_for_timeout(300)
        check(await ev(pg, 'bp.active'), 'Big Picture не включился')
        r = await ev(pg, """async()=>{
          const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          const out={};
          let t0=performance.now(); bpSearchOpen(); await frame(); out.open=Math.round(performance.now()-t0);
          const typ=[]; for (const ch of 'dark sh') { const t=performance.now(); document.dispatchEvent(new KeyboardEvent('keydown',{key:ch,code:'Key'+ch.toUpperCase(),bubbles:true})); await frame(); typ.push(Math.round(performance.now()-t)); }
          out.typed=bp.search.q; out.typing=typ; out.cards=document.querySelectorAll('#bpSGrid .bp-card').length;
          bp.search.q=''; bp.search.f.platforms=['steam','epic','gog','ubisoft']; const t4=performance.now(); bpSUpdate(true); await frame(); out.allPlatforms=Math.round(performance.now()-t4); out.cardsAll=document.querySelectorAll('#bpSGrid .bp-card').length;
          return out; }""")
        check(r['typed'] == 'dark sh', f'ввод с клавиатуры: {r["typed"]!r}')
        steady = sorted(r['typing'][1:])[len(r['typing'][1:]) // 2]
        msg = f"BP N={n}: открытие {r['open']} мс, 1-й символ {r['typing'][0]} мс, остальные {r['typing'][1:]} (медиана {steady}), фильтр «все платформы» ({r['cardsAll']} карточек в DOM) {r['allPlatforms']} мс"
        print('     ' + msg); PERF_NOTES.append(msg)
        check(r['typing'][0] < 5000 and steady < 1000 and r['allPlatforms'] < 4000, f'BP слишком медленный (потолок регрессии, не цель NF2): {r}')
        await pg.close()

# ----------------------------------------------------------------- сквозная цепочка жанров

def chain_fixture():
    env = dict(os.environ)
    p = subprocess.run(['node', os.path.join(ROOT, 'test', 'helpers', 'chain-fixture.js')], capture_output=True, text=True, env=env, timeout=120)
    if p.returncode != 0: raise AssertionError('chain-fixture.js: ' + p.stderr[-600:])
    return json.loads(p.stdout)

async def t_chain_normal(b, errs):
    """Galaxy meta -> rawGenres -> annotate -> чипы; затем Steam кеш -> annotate -> genres-updated -> чипы/счётчики/выдача (обычный режим)."""
    fx = chain_fixture()
    key = lambda g: g['platform'] + ':' + g['id']
    pg = await page(b, errs, fx['games'], gstate=fx['startState'])
    chips = lambda: ev(pg, "Object.fromEntries([...document.querySelectorAll('#filterBar .chip[data-group=genre]')].map(c=>[c.dataset.id, +c.querySelector('.chip-n').textContent]))")
    c0 = await chips()
    # до загрузки Steam: жанры только из Galaxy
    check(c0.get('shooter') == 2 and c0.get('horror') == 1 and c0.get('rpg') == 1 and c0.get('adventure') == 1, f'чипы до загрузки Steam: {c0}')
    check(c0.get('none', 0) >= 5 and 'indie' not in c0 and 'casual' not in c0, f'«Без жанра» и отсутствие steam-жанров до загрузки: {c0}')
    await pg.click('#filterBar .chip[data-id="shooter"]'); await pg.wait_for_timeout(150)
    names = await ev(pg, "[...document.querySelectorAll('#grid .card .name')].map(n=>n.textContent)")
    check(sorted(names) == ['Far Cry 6', 'Fortnite'], f'Шутеры (Galaxy: ubisoft и epic из Galaxy): {names}')
    # приходят патчи main (настоящие), прогресс
    await ev(pg, "(p)=>{ window.__progCb && window.__progCb(p) }", {'state': 'running', 'done': 1, 'total': 7})
    await pg.wait_for_timeout(100)
    check('Жанры: 1 из 7' in await ev(pg, "document.querySelector('#genreProgress').textContent"), 'индикатор прогресса')
    for batch in fx['patches']:
        await ev(pg, "(p)=>window.__updCb(p)", batch); await pg.wait_for_timeout(120)
    await ev(pg, "(p)=>{ window.__progCb && window.__progCb(p) }", fx['progress'][-1]); await pg.wait_for_timeout(100)
    # Фильтр «Шутеры» остался, выдача не изменилась (у Steam-игр шутеров нет: ограничение источника)
    names = await ev(pg, "[...document.querySelectorAll('#grid .card .name')].map(n=>n.textContent)")
    check(sorted(names) == ['Far Cry 6', 'Fortnite'], f'после патчей фильтр держится: {names}')
    await pg.click('#btnResetFilters'); await pg.wait_for_timeout(150)
    c1 = await chips()
    final = {key(g): g for g in fx['finalGames']}
    # состояние UI == состоянию main для каждой игры
    ui = await ev(pg, "Object.fromEntries(state.games.map(g=>[g.platform+':'+g.id, [g.genres, g.features]]))")
    for k, g in final.items():
        check(ui.get(k) == [g['genres'], g['features']], f'{k}: UI {ui.get(k)} != main {[g["genres"], g["features"]]}')
    exp = {}
    for g in fx['finalGames']:
        for x in (g['genres'] or ['none']): exp[x] = exp.get(x, 0) + 1
    check(c1 == exp, f'счётчики чипов {c1} != ожидаемые из данных main {exp}')
    check(c1.get('indie') == 1 and c1.get('simulation') == 1 and c1.get('strategy') == 1 and c1.get('action') == 5, f'чипы после загрузки: {c1}')
    # новый чип работает как фильтр
    await pg.click('#filterBar .chip[data-id="indie"]'); await pg.wait_for_timeout(150)
    check(await ev(pg, "[...document.querySelectorAll('#grid .card .name')].map(n=>n.textContent)") == ['Stardew Valley'], 'фильтр «Инди»')
    await pg.click('#btnResetFilters')
    # признаки (второй ряд чипов)
    feats = await ev(pg, "Object.fromEntries([...document.querySelectorAll('#filterBar .chip[data-group=feature]')].map(c=>[c.dataset.id, +c.querySelector('.chip-n').textContent]))")
    expf = {}
    for g in fx['finalGames']:
        for x in g['features']: expf[x] = expf.get(x, 0) + 1
    check(feats == expf and feats.get('coop') == 2 and feats.get('controller') == 2 and feats.get('single') == 4 and feats.get('multi') == 3, f'признаки {feats} != {expf}')
    # статус «done»
    await pg.wait_for_timeout(100)
    check(await ev(pg, "document.querySelector('#genreProgress').classList.contains('hidden') || /загружены/.test(document.querySelector('#genreProgress').textContent)"), 'индикатор в конце')

async def t_chain_bp(b, errs):
    """Та же цепочка в Big Picture: bpRefreshSearch после genres-updated, чип жанра появляется и фильтрует."""
    fx = chain_fixture()
    no_genre_games = [dict(g, genres=[], features=[]) for g in fx['games']]  # ни у одной игры нет жанров: чипа «Жанр» нет (AC22)
    pg = await page(b, errs, no_genre_games, vp=(1920, 1080), gstate=fx['startState'])
    await pg.keyboard.press('F11'); await pg.wait_for_timeout(200)
    await ev(pg, 'bpSearchOpen()'); await pg.wait_for_timeout(100)
    chips = lambda: ev(pg, "[...document.querySelectorAll('#bpSChips .bp-chip')].map(c=>c.textContent)")
    check(await chips() == ['Установленные', 'Платформа ▾'], f'без жанров чипа «Жанр» нет: {await chips()}')
    for batch in [[{'key': k, 'genres': g, 'features': []} for k, g in [('steam:570', ['action', 'strategy'])]]] + fx['patches']:
        await ev(pg, "(p)=>window.__updCb(p)", batch); await pg.wait_for_timeout(100)
    check('Жанр ▾' in await chips(), f'после патчей чип «Жанр» появился (bpRefreshSearch): {await chips()}')
    # меню жанров: счётчики (по всем играм, без запроса)
    await ev(pg, "bpSFmenuOpen('genre')")
    items = await ev(pg, "Object.fromEntries(bp.search.fmenu.items.map(i=>[i.id,i.count]))")
    check(items.get('indie') == 1 and items.get('strategy') == 1 and items.get('action') >= 4, f'жанры в меню BP: {items}')
    await ev(pg, "bp.search.f.genres=['indie']; bpSUpdate(true)")
    check(await ev(pg, "bp.search.list.map(g=>g.title)") == ['Stardew Valley'], f'фильтр жанра в BP: {await ev(pg, "bp.search.list.map(g=>g.title)")}')
    # патч приходит, пока открыт фильтр и фокус на результатах: выдача и фокус не ломаются
    await ev(pg, "bp.search.zone='results'; bp.search.resFocus=0; bpSUpdate(false)")
    await ev(pg, "(p)=>window.__updCb(p)", [{'key': 'steam:413150', 'genres': ['indie', 'casual'], 'features': ['single']}]); await pg.wait_for_timeout(100)
    check(await ev(pg, "bp.search.list.map(g=>g.title)") == ['Stardew Valley'] and await ev(pg, "bp.search.zone") == 'results', 'патч не сбил фокус/выдачу')
    await ev(pg, "(p)=>window.__updCb(p)", [{'key': 'steam:413150', 'genres': [], 'features': []}]); await pg.wait_for_timeout(100)
    check(await ev(pg, "bp.search.list.length") == 0 and await ev(pg, "bp.search.zone") == 'keys', 'жанр снят патчем: выдача пуста, фокус вернулся на клавиатуру, без зависания')
    check(not errs, f'ошибки JS: {errs[:2]}')

# ----------------------------------------------------------------- BP: физическая клавиатура и мусор

async def t_bp_keyboard_edge(b, errs):
    g = [mkgame(1, 'Dota 2', installed=True), mkgame(2, 'Ведьмак 3', installed=True, platform='gog'), mkgame(3, 'Pokémon Go')]
    pg = await page(b, errs, g, vp=(1920, 1080))
    await pg.keyboard.press('F11'); await pg.wait_for_timeout(200)
    await ev(pg, 'bpSearchOpen()')
    async def key(k, code=''):
        await ev(pg, "(o)=>document.dispatchEvent(new KeyboardEvent('keydown',{...o,bubbles:true,cancelable:true}))", {'key': k, 'code': code})
    for ch in 'ведьмак': await key(ch)       # физическая клавиатура в русской раскладке
    check(await ev(pg, 'bp.search.q') == 'ведьмак' and await ev(pg, 'bp.search.list.map(g=>g.title)') == ['Ведьмак 3'], 'печать кириллицей')
    for _ in range(10): await key('Backspace', 'Backspace')
    check(await ev(pg, 'bp.search.q') == '', 'Backspace на пустой строке не падает')
    for ch in 'pokémon': await key(ch)
    check(await ev(pg, 'bp.search.list.map(g=>g.title)') == ['Pokémon Go'], 'é вводится с физической клавиатуры')
    for ch in '<>"&;{}\\/%*': await key(ch)    # спецсимволы не вводятся
    check(await ev(pg, 'bp.search.q') == 'pokémon', 'спецсимволы отброшены: ' + await ev(pg, 'bp.search.q'))
    for _ in range(80): await key('a')
    check(len(await ev(pg, 'bp.search.q')) <= 60, 'длина строки ограничена 60')
    await ev(pg, "(()=>{const t=document.createElement('input'); t.id='x'; document.body.appendChild(t);})()")
    check(not errs, f'ошибки JS: {errs[:2]}')


async def t_typing_under_modal(b, errs):
    """BUG-2: при открытой карточке игры фокус остаётся на карточке ПОД окном; печатный символ уходит в строку поиска за окном."""
    pg = await page(b, errs, SMALL)
    await pg.click('#grid .card'); await pg.wait_for_timeout(200)
    check(await ev(pg, "[...document.querySelectorAll('.modal')].some(m=>!m.classList.contains('hidden'))"), 'карточка игры не открылась')
    await pg.keyboard.type('zz'); await pg.wait_for_timeout(200)
    q = await ev(pg, 'state.query')
    check(q == '', f'за открытой карточкой игры в поиск попал текст {q!r} (сетка за окном: {await ev(pg, "document.querySelectorAll('#grid .card').length")} карточек)')


async def t_migrate_platform(b, errs):
    """Обновление с прошлой версии: одиночный выбор платформы (ключ localStorage 'platform') переходит в мультивыбор."""
    g = [mkgame(1, 'Alpha', platform='steam'), mkgame(2, 'Beta', platform='gog'), mkgame(3, 'Gamma', platform='gog')]
    pg = await page(b, errs, g, pre="localStorage.setItem('platform','gog');")
    check(await ev(pg, 'state.filters.platforms') == ['gog'], f'миграция: {await ev(pg, "state.filters.platforms")}')
    check(await ev(pg, "[...document.querySelectorAll('#grid .card .name')].map(n=>n.textContent).sort()") == ['Beta', 'Gamma'], 'выдача только GOG')
    pg2 = await page(b, errs, g, pre="localStorage.setItem('platform','../../x<script>');")
    check(await ev(pg2, 'state.filters.platforms') == [], 'мусорное старое значение отброшено')

# ----------------------------------------------------------------- запуск

async def t_slash_and_cap(b, errs):
    """«/» на карточке: фокус в поле с выделением, символ не попадает в запрос; ввод с карточки не длиннее maxlength (60)."""
    pg = await page(b, errs, SMALL)
    await pg.fill('#search', 'game'); await pg.wait_for_timeout(100)
    await pg.press('#search', 'ArrowDown'); await pg.wait_for_timeout(50)
    check(await ev(pg, "document.activeElement.classList.contains('card')"), 'фокус не на карточке')
    await pg.keyboard.press('/'); await pg.wait_for_timeout(100)
    r = await ev(pg, "({q: state.query, v: document.querySelector('#search').value, id: document.activeElement.id, s: document.activeElement.selectionStart, e: document.activeElement.selectionEnd})")
    check(r == {'q': 'game', 'v': 'game', 'id': 'search', 's': 0, 'e': 4}, f'«/» с карточки: {r}')
    # длина: в поле уже 59 символов, фокус на карточке (значение выставлено без события input, сетка не менялась)
    await pg.fill('#search', ''); await pg.wait_for_timeout(100)
    await ev(pg, "document.querySelector('#search').value = 'a'.repeat(59); document.querySelector('#grid .card').focus()")
    await pg.keyboard.type('bc'); await pg.wait_for_timeout(100)
    r = await ev(pg, "({v: document.querySelector('#search').value.length, q: state.query.length})")
    check(r == {'v': 60, 'q': 60}, f'длина запроса при вводе с карточки: {r}')
    check(not errs, f'ошибки JS: {errs[:2]}')


async def t_modal_focus(b, errs):
    """Карточка игры: фокус внутри окна, Tab не уходит за окно, после закрытия фокус возвращается на карточку."""
    pg = await page(b, errs, SMALL)
    await ev(pg, "document.querySelector('#grid .card').focus()")
    key0 = await ev(pg, "document.activeElement.dataset.key")
    await pg.keyboard.press('Space'); await pg.wait_for_timeout(150)
    inside = "!!document.activeElement.closest('#detail')"
    check(await ev(pg, inside), 'после открытия фокус не внутри окна игры')
    check(await ev(pg, "document.querySelector('#detail').getAttribute('role')") == 'dialog', 'role=dialog')
    for i in range(7):
        await pg.keyboard.press('Tab')
        check(await ev(pg, inside), f'Tab #{i + 1} вывел фокус за окно: {await ev(pg, "document.activeElement.outerHTML.slice(0,80)")}')
    for i in range(7):
        await pg.keyboard.press('Shift+Tab')
        check(await ev(pg, inside), f'Shift+Tab #{i + 1} вывел фокус за окно')
    await pg.keyboard.type('zz'); await pg.wait_for_timeout(100)
    check(await ev(pg, 'state.query') == '', 'печать при открытом окне изменила запрос')
    await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100)
    check(await ev(pg, "document.activeElement.dataset.key") == key0, 'после закрытия фокус не на той же карточке')
    # окно, открытое из поля поиска (Enter на неустановленной игре): возврат в поле
    g = [mkgame(1, 'Alpha Zero', installed=False), mkgame(2, 'Beta Game', installed=False)]
    pg2 = await page(b, errs, g)
    await pg2.fill('#search', 'beta'); await pg2.wait_for_timeout(100); await pg2.press('#search', 'Enter'); await pg2.wait_for_timeout(150)
    check(await ev(pg2, "!!document.activeElement.closest('#detail')"), 'окно из Enter: фокус внутри')
    await pg2.keyboard.press('Escape'); await pg2.wait_for_timeout(100)
    check(await ev(pg2, "document.activeElement.id") == 'search', 'возврат в поле поиска после закрытия')
    # настройки: ловушка и возврат на кнопку
    await pg2.click('#btnSettings'); await pg2.wait_for_timeout(150)
    for i in range(40):
        await pg2.keyboard.press('Tab')
        if not await ev(pg2, "!!document.activeElement.closest('#settings')"): raise AssertionError(f'Tab #{i + 1} вышел из настроек')
    await pg2.keyboard.press('Escape'); await pg2.wait_for_timeout(100)
    check(await ev(pg2, "document.activeElement.id") == 'btnSettings', 'возврат на кнопку «Настройки»')


async def t_genre_patch_light(b, errs):
    """Патч жанров без активных фильтров по жанрам не перерисовывает сетку (только счётчики); с фильтром по жанру - перерисовывает."""
    games = [mkgame(i, 'Game %d' % i, genres=[]) for i in range(1, 30)]
    pg = await page(b, errs, games)
    await ev(pg, "window.__mut = 0; new MutationObserver(m => { window.__mut += m.length; }).observe(document.querySelector('#grid'), {childList: true});")
    await ev(pg, "applyGenresUpdated([{key:'steam:1', genres:['rpg']}, {key:'steam:2', genres:['rpg']}])"); await pg.wait_for_timeout(200)
    check(await ev(pg, 'window.__mut') == 0, f'сетка перерисована при патче без фильтров ({await ev(pg, "window.__mut")} мутаций)')
    cnt = await ev(pg, "document.querySelector('#filterBar .chip[data-id=rpg]') && document.querySelector('#filterBar .chip[data-id=rpg]').textContent")
    check(cnt and '2' in cnt, f'счётчик жанра обновился: {cnt!r}')
    await ev(pg, "state.filters.genres=['rpg']; render()"); await pg.wait_for_timeout(100)
    await ev(pg, "window.__mut = 0")
    await ev(pg, "applyGenresUpdated([{key:'steam:3', genres:['rpg']}])"); await pg.wait_for_timeout(200)
    check(await ev(pg, "document.querySelectorAll('#grid .card').length") == 3, 'с фильтром по жанру выдача обновилась')


async def t_bp_lazy(b, errs):
    """Big Picture: в поиске в DOM только первые карточки, остальные дорисовываются при навигации; фокус доходит до конца."""
    pg = await page(b, errs, synth(2000), vp=(1920, 1080))
    await pg.keyboard.press('F11'); await pg.wait_for_timeout(300)
    await ev(pg, "bpSearchOpen(); bp.search.f.platforms=['steam','epic','gog','ubisoft']; bpSUpdate(true)")
    n = await ev(pg, "document.querySelectorAll('#bpSGrid .bp-card').length")
    check(0 < n <= 150, f'в DOM {n} карточек (ожидали только видимые ряды с запасом)')
    await ev(pg, "bpSToResults(false)")
    for _ in range(30): await ev(pg, "bpSResultsInput('pagedown')")
    r = await ev(pg, "({f: bp.search.resFocus, n: document.querySelectorAll('#bpSGrid .bp-card').length, on: document.querySelector('#bpSGrid .bp-card.focused') && +document.querySelector('#bpSGrid .bp-card.focused').dataset.i})")
    check(r['on'] == r['f'] and r['n'] > r['f'], f'фокус на дорисованной карточке: {r}')
    for _ in range(20): await ev(pg, "bpSResultsInput('down')")
    check(await ev(pg, "bp.search.resFocus") >= 30 * 3, 'навигация продолжается')
    await ev(pg, "bp.search.resFocus = bp.search.list.length - 1; bpSResFocus(false)")
    check(await ev(pg, "!!document.querySelector('#bpSGrid .bp-card.focused')"), 'последняя карточка дорисована и в фокусе')
    check(not errs, f'ошибки JS: {errs[:2]}')


TESTS = [
    ('1', 'Enter сразу после последнего символа запускает верную игру (BUG-1)', t_enter_race, None),
    ('2', '↓ сразу после ввода не фокусирует карточку старой выдачи (BUG-1)', t_arrowdown_race, None),
    ('3', 'Enter после паузы запускает первую найденную (контроль)', t_enter_normal, None),
    ('4', 'Сохранённые фильтры отсутствующей площадки/жанра: выход из пустой выдачи, мусор в localStorage', t_stale_filters, None),
    ('5', 'Перезапуск страницы: фильтры и сортировка возвращаются, текст нет (AC20)', t_persist_roundtrip, None),
    ('6', 'DPI 125-300% и малые окна: нет горизонтальной прокрутки', t_dpi, None),
    ('7', 'Изменение размера окна на лету', t_resize, None),
    ('8', 'Юникод в названиях и запросах: эмодзи, RTL, XSS, 3000 символов, вставка 100000', t_unicode_ui, None),
    ('9', 'Производительность обычного режима на 2000/5000 играх (NF1/NF2)', t_perf_normal, None),
    ('10', 'Производительность Big Picture на 2000/5000 играх (NF1/NF2)', t_perf_bp, None),
    ('11', 'Цепочка: Galaxy meta -> annotate -> чипы; Steam кеш -> genres-updated -> UI (обычный режим)', t_chain_normal, None),
    ('12', 'Цепочка в Big Picture: bpRefreshSearch, чип «Жанр», фильтр, патч снимает жанр', t_chain_bp, None),
    ('13', 'Big Picture: физическая клавиатура (кириллица, é, спецсимволы, длина, Backspace)', t_bp_keyboard_edge, None),
    ('15', 'Миграция со старого одиночного фильтра платформы', t_migrate_platform, None),
    ('14', 'Печать при открытой карточке игры не меняет поиск за окном (BUG-2)', t_typing_under_modal, None),
    ('16', '«/» на карточке и ограничение длины при вводе с карточки', t_slash_and_cap, None),
    ('17', 'Карточка игры и настройки: фокус внутри окна, ловушка Tab, возврат фокуса', t_modal_focus, None),
    ('18', 'Патч жанров: без фильтров по жанрам сетка не перерисовывается', t_genre_patch_light, None),
    ('19', 'Big Picture: ленивая отрисовка результатов поиска', t_bp_lazy, None),
]

async def main():
    fails = xfails = 0
    only = set(sys.argv[1:])
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        for tid, name, fn, bug in TESTS:
            if only and tid not in only: continue
            errs = []
            try:
                await fn(b, errs)
                if errs: raise AssertionError('JS-ошибки: ' + '; '.join(errs[:3]))
                if bug:
                    fails += 1; print(f'XPASS [{tid}] {name}\n     дефект {bug} исправлен: снимите метку XFAIL у теста')
                else:
                    print(f'PASS [{tid}] {name}')
            except Exception as e:
                tb = traceback.extract_tb(e.__traceback__)[-1]
                if bug:
                    xfails += 1; print(f'XFAIL [{tid}] {name}\n     известный дефект {bug}: {e}')
                else:
                    fails += 1; print(f'FAIL [{tid}] {name}\n     {e}  (test/ui_search_qa.py:{tb.lineno})')
        await b.close()
    print(f'\nfails={fails}, известных дефектов (XFAIL)={xfails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
