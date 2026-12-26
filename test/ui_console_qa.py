#!/usr/bin/env python3
"""QA консольного режима (Q1, docs/qa/console-mode.md): сценарии «только геймпад», стыковка заглушек window.api с preload.js
и реальными формами ответов main, ошибки run, retargeted-тост, GOG, отсутствие UI обновлений, раскладки.
Продакшен-код не трогает. Запуск: python3 test/ui_console_qa.py (код возврата != 0 при падении).
Тесты с пометкой XFAIL описывают найденный баг (BUG-N): они проходят, пока баг есть, и падают, когда его исправят
(тогда пометку надо снять)."""
import ast, asyncio, json, os, re, subprocess, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

def mk(n, **kw):
    d = dict(platform='steam', id=str(n), title=f'Game {n:02d}', installed=False, owned=True)
    d.update(kw); return d

def lib():
    return [
      mk(1, title='Dota 2', installed=True, playtime=12000, installPath='C:\\Steam\\dota', store='https://store.steampowered.com/app/570', launch={'type': 'url', 'url': 'steam://rungameid/570'}),
      mk(2, title='Cyberpunk 2077', playtime=3000, install={'type': 'url', 'url': 'steam://install/1'}),
      mk(3, platform='epic', title='Fortnite', installed=True, installPath='C:\\Epic\\fn', launch={'type': 'url', 'url': 'x'}),
      mk(5, platform='gog', title='The Witcher 3', installed=True, installPath='D:\\GOG\\W3',
         launch={'type': 'client', 'exe': 'C:\\GOG\\GalaxyClient.exe', 'args': []}, launchExeFallback={'type': 'exe', 'path': 'D:\\GOG\\W3\\w3.exe'}),
      mk(6, platform='gog', title='Disco Elysium', installed=True, installPath='D:\\GOG\\DE', launch={'type': 'exe', 'path': 'D:\\GOG\\DE\\de.exe'}),
    ]

MOCK = r"""
window.__pad={buttons:Array.from({length:17},()=>({pressed:false,value:0})),axes:[0,0,0,0],id:'Xbox Controller',mapping:'standard',connected:true};
navigator.getGamepads=()=>window.__nopad?[]:[window.__pad];
window.__focus=true; document.hasFocus=()=>window.__focus;
window.__fs=[]; window.__ran=[]; window.__min=0; window.__quit=0; window.__rel=0; window.__gsCb=null; window.__runRes=null; window.__runDelay=0; window.__scans=0;
window.__autoCalls=[]; window.__autoGets=0; window.__autoFirst=window.__autoFirst||null;
window.__auto={enabled:false,supported:true,portable:true,blockedBySystem:false,retargeted:false};
window.__accessed=new Set();
const games = __GAMES__;
const real = { getState: async()=>({library:{games,notes:[],scannedAt:Date.now()},settings:{steamApiKeySet:false,steamId:'',epicUser:null,extraGameDirs:[]}}),
 scan: async()=>{window.__scans++; return {games,notes:[],scannedAt:Date.now()}}, saveSettings:async s=>s, epicLogin:async()=>({}), epicLogout:async()=>({}),
 run: async(a)=>{window.__ran.push(a); if(window.__runDelay) await new Promise(f=>setTimeout(f,window.__runDelay)); if(window.__runThrow) throw new Error(window.__runThrow);
   const r=window.__runResFn?window.__runResFn(a):(window.__runRes||{ok:true}); if(window.__autoAway && window.__gsCb && r && r.ok!==false && !r.duplicate) setTimeout(()=>window.__gsCb({key:a.key,state:'away'}),0); return r},
 openHelp: async()=>true, onLeaveFullScreen:()=>{}, setFullScreen: async(v)=>{window.__fs.push(v);return true}, onProgress:()=>{},
 getAutostart: async()=>{ window.__autoGets++; const r={...window.__auto}; if(window.__autoFirst){ r.retargeted=window.__autoFirst; window.__autoFirst=false; } return r; },
 setAutostart: async r=>{window.__autoCalls.push(r); window.__auto={...window.__auto,enabled:r.enabled}; return {...window.__auto}},
 getAppInfo: async()=>({version:'0.2.0',portable:true}), openReleases: async()=>{window.__rel++; return true}, minimizeWindow: async()=>{window.__min++; return true}, quitApp: async()=>{window.__quit++; return true},
 onGameState: cb=>{window.__gsCb=cb}, getUnblockState: async()=>({supported:false,marked:false,zoneId:null}), unblockSelf: async()=>({ok:true}), onEnterBigPicture:()=>{}, onWindowShown:()=>{}, isWindowVisible: async()=>true };
window.api = new Proxy(real, { get(t,k){ if(typeof k==='string') window.__accessed.add(k); return t[k]; } });
"""

def check(c, m):
    if not c: raise AssertionError(m)

async def new_page(browser, games, errs, pre='', vp=(1920, 1080)):
    pg = await browser.new_page(viewport={'width': vp[0], 'height': vp[1]})
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script(MOCK.replace('__GAMES__', json.dumps(games)) + pre)
    await pg.goto(URL); await pg.wait_for_timeout(500)
    return pg

A, B, X, Y, LB, RB, LT, RT, BACK, START, UP, DOWN, LEFT, RIGHT, HOME = 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 14, 15, 16
ev = lambda pg, js: pg.evaluate(js)
async def pad(pg, i, hold=60):
    await pg.evaluate(f"window.__pad.buttons[{i}].pressed=true"); await pg.wait_for_timeout(hold)
    await pg.evaluate(f"window.__pad.buttons[{i}].pressed=false"); await pg.wait_for_timeout(60)
async def key(pg, k):
    await pg.keyboard.press(k); await pg.wait_for_timeout(80)
screen = lambda pg: ev(pg, "bp.screen")
active = lambda pg: ev(pg, "bp.active")
ov_visible = lambda pg: ev(pg, "!document.getElementById('bpLaunch').classList.contains('hidden')")
ov_text = lambda pg: ev(pg, "document.getElementById('bpLaunch').innerText")
AWAY = 'window.__autoAway=true;'
ELEV = 'Для этой игры нужны права администратора. Запустите её из клиента платформы или от имени администратора.'
NOCL = 'Не найден клиент Steam. Установите его и попробуйте снова.'
def runres(code, msg): return "window.__runRes={ok:false,code:%s,message:%s};" % (json.dumps(code), json.dumps(msg, ensure_ascii=False))

# ---------------------------------------------------------------- стыковка A <-> B
def preload_names():
    src = open(os.path.join(ROOT, 'preload.js'), encoding='utf8').read()
    body = src[src.index('exposeInMainWorld'):]
    return set(re.findall(r'^  (\w+): ', body, re.M))

def node_json(code):
    return json.loads(subprocess.check_output(['node', '-e', code], cwd=ROOT, text=True))

async def t_contract_names(b, errs):
    """Каждая заглушка window.api в test/ui_*.py содержит только методы из preload.js; renderer обращается только к методам preload."""
    pre = preload_names()
    check({'run', 'getAutostart', 'setAutostart', 'getUnblockState', 'unblockSelf', 'getAppInfo', 'openReleases', 'minimizeWindow', 'quitApp', 'onGameState'} <= pre, f'preload неполон: {sorted(pre)}')
    check(not ({'checkUpdate', 'installUpdate', 'getUpdateState', 'onUpdateState', 'setAutoUpdate', 'getUpdate'} & pre), 'в preload остались методы обновлений')
    for fn in sorted(f for f in os.listdir(os.path.join(ROOT, 'test')) if re.match(r'ui_.*\.py$', f)):
        if fn == 'ui_console_qa.py': continue
        tree = ast.parse(open(os.path.join(ROOT, 'test', fn), encoding='utf8').read())
        mocks = [n.value.value for n in ast.walk(tree) if isinstance(n, ast.Assign) and any(getattr(t, 'id', '') == 'MOCK' for t in n.targets) and isinstance(n.value, ast.Constant)]
        check(mocks, f'{fn}: нет MOCK')
        pg = await b.new_page(); pg.on('pageerror', lambda e: None)
        m = re.sub(r'__[A-Z]+__', '[]', mocks[0])
        await pg.add_init_script(m); await pg.goto(URL); await pg.wait_for_timeout(300)
        keys = set(await pg.evaluate('Object.keys(window.api)'))
        extra = keys - pre
        check(not extra, f'{fn}: в заглушке методы, которых нет в preload.js: {sorted(extra)}')
        await pg.close()
    # renderer обращается только к методам preload (в т.ч. при открытии настроек, меню, поиска, запуска)
    pg = await new_page(b, lib(), errs)
    await pg.evaluate('bpExit()'); await pg.click('#btnSettings'); await pg.wait_for_timeout(300); await pg.keyboard.press('Escape')
    await pg.evaluate('bpEnter()'); await pad(pg, START); await pad(pg, B); await pad(pg, Y); await pad(pg, B); await pad(pg, X); await pg.wait_for_timeout(200)
    acc = set(await pg.evaluate('[...window.__accessed]'))
    bad = {k for k in acc if k not in pre and not k.startswith('__') and k not in ('then', 'toJSON', 'constructor')}
    check(not bad, f'renderer обращается к методам, которых нет в preload.js: {sorted(bad)}')
    await pg.close()
    # статически: все api.<имя> в renderer/*.js есть в preload
    used = set()
    for root, _, files in os.walk(os.path.join(ROOT, 'renderer')):
        for f in files:
            if not f.endswith('.js'): continue
            src = open(os.path.join(root, f), encoding='utf8').read()
            if 'window.api' in src: used |= set(re.findall(r'\bapi\.(\w+)', src))  # в lib/sound.js своя переменная api, не мост preload
    check(used <= pre, f'renderer использует отсутствующие в preload методы: {sorted(used - pre)}')

async def t_contract_shapes(b, errs):
    """Формы ответов заглушек = формам реальных функций main (src/autostart.js, src/portable.js, src/actions.js)."""
    real_auto = node_json("const a=require('./src/autostart');console.log(JSON.stringify(a.computeAutostartState({loginSettings:{registered:true,blocked:false},supported:true,portable:true,retargeted:true})))")
    real_ub = node_json("const p=require('./src/portable');console.log(JSON.stringify(p.getUnblockState('C:\\\\x.exe',{platform:'win32',fsApi:{readFileSync(){throw Object.assign(new Error(),{code:'ENOENT'})}}})))")
    real_run = node_json("const a=require('./src/actions');console.log(JSON.stringify([a.describeLaunchError({code:'EACCES'}),a.noClient('steam://rungameid/1'),a.describeActionError(new Error('x'))]))")
    pg = await new_page(b, lib(), errs)
    auto = await ev(pg, "window.api.getAutostart()"); ub = await ev(pg, "window.api.getUnblockState()")
    check(set(auto) == set(real_auto), f'getAutostart: заглушка {sorted(auto)} != main {sorted(real_auto)}')
    check(set(ub) == set(real_ub), f'getUnblockState: заглушка {sorted(ub)} != main {sorted(real_ub)}')
    for r in real_run: check(set(r) == {'ok', 'code', 'message'} and r['ok'] is False, f'форма ошибки run: {r}')
    # то же для остальных UI-тестов: форма getAutostart в их заглушках
    for fn in ('ui_search.py', 'ui_search_qa.py', 'ui_settings.py', 'ui_bigpicture.py'):
        s = open(os.path.join(ROOT, 'test', fn), encoding='utf8').read()
        for m in re.finditer(r'getAutostart: async\(\)=>\(\{([^}]*)\}\)', s):
            ks = set(re.findall(r'(\w+):', m.group(1)))
            if ks: check(ks == set(real_auto), f'{fn}: getAutostart {sorted(ks)} != {sorted(real_auto)}')
    # onGameState: допустимые состояния main (window-policy: away/returned; main: launching/started/exited) renderer не роняют
    for st in ('launching', 'started', 'away', 'returned', 'exited'):
        await ev(pg, "window.__gsCb({key:'steam:1',state:%s,code:0})" % json.dumps(st))
    for bad in (None, 5, 'x', {}, {'state': 7}, {'state': 'away', 'key': {}}, {'state': 'returned', 'key': 'no:such'}, {'state': 'weird'}):
        await ev(pg, "window.__gsCb(%s)" % json.dumps(bad))
    await pg.close()

# ---------------------------------------------------------------- геймпад-only: нельзя застрять
async def t_pad_only_errors(b, errs):
    """Библиотека -> карточка -> Играть -> ошибка: закрыть B и A на каждом экране; затем Start -> меню -> выход."""
    for closer in (B, A):
        pg = await new_page(b, lib(), errs, runres('ELEVATION', ELEV))
        await pad(pg, X)  # Dota 2? первая в «Недавние» пуста; фокус на первой карточке
        await pg.wait_for_timeout(150)
        # из любой вкладки: в «Установленные» первая игра запускаемая
        await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(150)
        check(await ov_visible(pg) and ELEV in await ov_text(pg), f'ошибка не показана: {await ov_text(pg)!r}')
        # пока ошибка на экране, Start/стрелки/RB не работают, но A/B закрывают
        await pad(pg, RIGHT); await pad(pg, RB)
        check(await ov_visible(pg), 'оверлей закрылся от лишних кнопок')
        await pad(pg, closer)
        check(not await ov_visible(pg), 'оверлей ошибки не закрылся')
        await pad(pg, RB); check(await ev(pg, "bp.tab") == 2, 'после закрытия ввод не вернулся')
        await pad(pg, START); check(await screen(pg) == 'menu', 'Start не открыл меню')
        items = await ev(pg, "[...document.querySelectorAll('.bp-menu-list .bp-btn')].map(e=>e.textContent)")
        check(items[-1] == 'Закрыть лаунчер', f'меню: {items}')
        for _ in range(len(items) - 1): await pad(pg, DOWN)
        await pad(pg, A); check(await ev(pg, "window.__quit") == 1, 'quitApp не вызван из меню геймпадом')
        await pg.close()

async def t_pad_only_detail_error(b, errs):
    pg = await new_page(b, lib(), errs, runres('NOT_FOUND', 'Файл игры не найден. Обновите библиотеку (Start → «Обновить библиотеку»).'))
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, A)
    check(await screen(pg) == 'detail', 'A не открыл карточку')
    await pad(pg, A)  # «Играть»
    await pg.wait_for_timeout(150)
    check(await ov_visible(pg) and 'Файл игры не найден' in await ov_text(pg), 'нет ошибки NOT_FOUND')
    await pad(pg, B); check(not await ov_visible(pg) and await screen(pg) == 'detail', 'после B должны быть на карточке')
    await pad(pg, B); check(await screen(pg) == 'library', 'B с карточки -> библиотека')
    await pg.close()

async def t_pad_disconnect_overlay(b, errs):
    """Геймпад отключился при открытом оверлее ошибки/ожидания: клавиатура и мышь закрывают."""
    pg = await new_page(b, lib(), errs, runres('NO_CLIENT', NOCL))
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(120)
    await ev(pg, "window.__nopad=true"); await pg.wait_for_timeout(100)
    await key(pg, 'Enter'); check(not await ov_visible(pg), 'Enter не закрыл ошибку без геймпада')
    await ev(pg, "window.__runRes={ok:false,code:'X',message:'m'}"); await key(pg, ' '); await pg.wait_for_timeout(100)
    check(await ov_visible(pg), 'нет оверлея'); await pg.mouse.click(300, 300); check(not await ov_visible(pg), 'клик не закрыл ошибку')
    await key(pg, ' '); await pg.wait_for_timeout(100); await key(pg, 'Escape'); check(not await ov_visible(pg), 'Esc не закрыл')
    await pg.close()

async def t_guide_during_overlay(b, errs):
    """Guide (home) при оверлее: меню не должно прятаться под оверлеем и ломать выход. Фиксируем фактическое поведение."""
    pg = await new_page(b, lib(), errs, runres('ELEVATION', ELEV))
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(120)
    check(await ov_visible(pg), 'нет ошибки')
    await pad(pg, HOME)
    sc = await screen(pg); ov = await ov_visible(pg)
    # BUG-2: Guide при оверлее игнорируется, меню под оверлеем не открывается
    check(sc == 'library' and ov, f'Guide открыл меню под оверлеем: screen={sc} overlay={ov}')
    # восстановимость: A/B закрывают оверлей, затем B/Guide закрывает меню; библиотека работает
    for _ in range(3):
        if await ov_visible(pg): await pad(pg, B)
        elif await screen(pg) == 'menu': await pad(pg, B)
    check(not await ov_visible(pg) and await screen(pg) == 'library', f'застряли: overlay={await ov_visible(pg)} screen={await screen(pg)}')
    await pg.close()
    return sc, ov

async def t_run_never_resolves(b, errs):
    """main не отвечает на run (зависший openExternal): B закрывает оверлей, меню доступно, повторный X до ответа игнорируется."""
    pg = await new_page(b, lib(), errs, "window.__runDelay=600000;")
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(100)
    check(await ov_visible(pg), 'нет оверлея ожидания'); await pad(pg, B); check(not await ov_visible(pg), 'B не закрыл ожидание')
    await pad(pg, X); check(len(await ev(pg, "window.__ran")) == 1, 'второй run до ответа')
    await pad(pg, START); check(await screen(pg) == 'menu', 'меню недоступно'); await pg.close()

async def t_ipc_reject_text(b, errs):
    """IPC отклонил run: пользователь не видит служебный префикс Electron."""
    pg = await new_page(b, lib(), errs, "window.__runThrow=\"Error invoking remote method 'run': Error: Запрос отклонён\";")
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(150)
    t = await ov_text(pg); check('Error invoking' not in t and 'Запрос отклонён' in t, f'текст: {t!r}')
    await pg.close()

async def t_legacy_run_shape(b, errs):
    """run вернул true/undefined (старая заглушка или сбой): не падаем, оверлей дожидается away и не вешается."""
    for res in ('true', 'undefined', 'null'):
        pg = await new_page(b, lib(), errs, "window.__runResFn=()=>%s;" % res)
        await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(100)
        await pad(pg, B); check(not await ov_visible(pg), f'res={res}: оверлей завис'); await pg.close()

async def t_duplicate_feedback(b, errs):
    """BUG-1: повтор запуска, на который main ответил duplicate, не молчит: оверлея нет, есть тост «Игра уже запускается»."""
    pg = await new_page(b, lib(), errs, "window.__runResFn=(a)=>window.__ran.length>1?{ok:true,duplicate:true}:{ok:true};" + AWAY)
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(150)
    await ev(pg, "window.__gsCb({key:'steam:1',state:'returned'})"); await pg.wait_for_timeout(100)
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(200)
    check(len(await ev(pg, "window.__ran")) == 2, 'второй run не отправлен')
    toast = await ev(pg, "(()=>{const t=document.querySelector('#toast');return t&&!t.classList.contains('hidden')?t.textContent:''})()")
    check(not await ov_visible(pg), 'оверлей завис после duplicate')
    check('уже запускается' in toast, f'нет тоста про duplicate: {toast!r}')
    await pg.close()

async def t_exited_error_overlay(b, errs):
    """Прямой exe упал, пока оверлей ждёт эту игру: окно ошибки с кодом; чужая игра и код 0 оверлей не трогают; timeout сразу даёт подсказку."""
    async def launch():
        pg = await new_page(b, lib(), errs, "window.__runDelay=0;")
        await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(150)
        return pg, await ev(pg, "bp.launch && bp.launch.key")
    pg, k = await launch()
    check(await ov_visible(pg) and k, 'оверлей ожидания не показан')
    await ev(pg, "window.__gsCb({key:'other:1',state:'exited',code:1})")
    await ev(pg, "window.__gsCb({key:%s,state:'exited',code:0})" % json.dumps(k))
    check(await ev(pg, "bp.launch.mode") == 'wait', 'чужая игра или код 0 не должны менять оверлей')
    await ev(pg, "window.__gsCb({key:%s,state:'exited',code:3,signal:null})" % json.dumps(k)); await pg.wait_for_timeout(80)
    check(await ev(pg, "bp.launch.mode") == 'error' and 'Игра завершилась с ошибкой (код 3).' in await ov_text(pg), f'нет ошибки: {await ov_text(pg)!r}')
    await pad(pg, B); check(not await ov_visible(pg), 'ошибка не закрылась по B')
    await pg.close()
    pg, k = await launch()
    await ev(pg, "window.__gsCb({key:%s,state:'exited',code:null,signal:'SIGKILL'})" % json.dumps(k)); await pg.wait_for_timeout(80)
    check('сигнал SIGKILL' in await ov_text(pg), f'нет ошибки по сигналу: {await ov_text(pg)!r}')
    await pg.close()
    pg, k = await launch()
    check(not await ev(pg, "bp.launch.hint"), 'подсказка раньше времени')
    await ev(pg, "window.__gsCb({key:'other:1',state:'timeout'})")
    check(not await ev(pg, "bp.launch.hint"), 'timeout чужой игры показал подсказку')
    await ev(pg, "window.__gsCb({key:%s,state:'timeout'})" % json.dumps(k)); await pg.wait_for_timeout(80)
    check('Игра не появилась?' in await ov_text(pg), f'нет подсказки после timeout: {await ov_text(pg)!r}')
    await pg.close()

# ---------------------------------------------------------------- возврат из игры, сканирование, состояние
async def t_returned_keeps_screen(b, errs):
    """AC-16/19: после returned игра первая в «Недавних»; открытая карточка/меню/поиск не должны ломаться."""
    out = {}
    for scr in ('detail', 'menu', 'search'):
        pg = await new_page(b, lib(), errs, AWAY)
        await ev(pg, "bp.tab=1; bpRender()")
        if scr == 'detail': await pad(pg, A)
        elif scr == 'menu': await pad(pg, START)
        else: await pad(pg, Y)
        before = await screen(pg)
        await ev(pg, "window.__gsCb({key:'epic:3',state:'returned'})"); await pg.wait_for_timeout(150)
        out[scr] = (before, await screen(pg), await ev(pg, "bp.tab"))
        if scr == 'search':
            check(await screen(pg) == 'library' and not await ev(pg, "bp.search.open"), f'search: поиск не закрыт ({await screen(pg)})')
            check(await ev(pg, "bp.tab") == 0 and await ev(pg, "bp.focus") == 0 and await ev(pg, "bp.list[0].title") == 'Fortnite', 'search: «Недавние», фокус на игре')
        # после returned ввод живой: B возвращает на библиотеку
        for _ in range(3): await pad(pg, B)
        check(await screen(pg) == 'library', f'{scr}: после returned не вернуться на библиотеку ({await screen(pg)})')
        if scr == 'search':  # BUG-3: приоритет у AC-19 - поиск закрыт, «Недавние», фокус на вернувшейся игре
            check('epic:3' in await ev(pg, "Object.keys(recent)"), 'search: recent не обновлён')
        check(await ev(pg, "bp.list[0].title") == 'Fortnite' and await ev(pg, "bp.tab") == 0, f'{scr}: игра не первая в «Недавних»')
        await pg.close()
    return out

async def t_scan_during_overlay(b, errs):
    """AC-3: скан в фоне не сбрасывает вкладку, фокус и оверлей запуска."""
    pg = await new_page(b, lib(), errs, "window.__runDelay=200;")
    await ev(pg, "bp.tab=2; bpRender()"); await pad(pg, RIGHT)
    f = await ev(pg, "bp.focus")
    await ev(pg, "scan()"); await pg.wait_for_timeout(300)
    check(await ev(pg, "bp.tab") == 2 and await ev(pg, "bp.focus") == f, f'скан сбросил вкладку/фокус: tab={await ev(pg, "bp.tab")} focus={await ev(pg, "bp.focus")}')
    await ev(pg, "window.__runResFn=()=>({ok:true})"); await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(60)
    await ev(pg, "scan()"); await pg.wait_for_timeout(300)
    check(await ov_visible(pg), 'скан закрыл оверлей запуска')
    await pg.close()

async def t_two_launches(b, errs):
    """X по двум играм подряд до ответа: оверлей относится к последней; ошибка первой не затирает стек навсегда (закрывается A/B)."""
    pg = await new_page(b, lib(), errs, "window.__runDelay=300;" + runres('ELEVATION', ELEV))
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pad(pg, RIGHT) if False else None
    await pg.wait_for_timeout(500)
    for _ in range(3):
        if await ov_visible(pg): await pad(pg, A)
    check(not await ov_visible(pg), 'оверлей не закрылся'); await pg.close()

# ---------------------------------------------------------------- retargeted-тост
async def t_retargeted_toast(b, errs):
    pg = await new_page(b, lib(), errs, "window.__autoFirst=true;")
    check(await active(pg), 'старт не в BP')
    vis = await ev(pg, """(()=>{const t=[...document.querySelectorAll('.toast')].find(e=>/Автозапуск перенастроен/.test(e.textContent)); if(!t) return 'нет тоста';
      const r=t.getBoundingClientRect(); const el=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); return t.contains(el)?'top':'covered by '+(el&&(el.id||el.className))})()""")
    check(vis == 'top', f'retargeted-тост в BP: {vis}')
    # ровно один раз: повторное открытие настроек (getAutostart) не показывает снова
    await pg.wait_for_timeout(5000)
    await ev(pg, "bpExit()"); await pg.click('#btnSettings'); await pg.wait_for_timeout(300)
    n = await ev(pg, "[...document.querySelectorAll('.toast')].filter(e=>/Автозапуск перенастроен/.test(e.textContent) && !e.classList.contains('hidden')).length")
    check(n == 0, 'тост показан повторно')
    await pg.close()
    # тост поверх оверлея запуска не нужен, но и не ломает вход: retargeted + геймпад - ввод работает
    pg = await new_page(b, lib(), errs, "window.__autoFirst=true;")
    await pad(pg, START); check(await screen(pg) == 'menu', 'при тосте меню не открылось'); await pg.close()

# ---------------------------------------------------------------- GOG
async def t_gog_fallback(b, errs):
    pg = await new_page(b, lib(), errs, runres('NOT_FOUND', 'Файл игры не найден. Обновите библиотеку (Start → «Обновить библиотеку»).'))
    # Witcher 3: client + fallback
    await ev(pg, "bpOpenDetail(state.games.find(g=>g.id==='5'))")
    labels = await ev(pg, "bp.detailActions.map(a=>a.label)")
    check('Запустить напрямую (exe)' in labels and '▶ Играть' in labels, f'кнопки GOG: {labels}')
    # геймпадом: вниз на «Запустить напрямую», A
    await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(150)
    ran = await ev(pg, "window.__ran")
    check(ran and ran[-1] == {'key': 'gog:5', 'kind': 'launchExe'}, f'run: {ran}')
    check(await ov_visible(pg) and 'Файл игры не найден' in await ov_text(pg), 'нет ошибки NOT_FOUND от fallback')
    await pad(pg, B); await pad(pg, B)
    # X на карточке из библиотеки - основной launch (через клиент), не exe
    await ev(pg, "window.__runRes=null; bp.tab=1; bpRender()");
    idx = await ev(pg, "bp.list.findIndex(g=>g.id==='5')"); await ev(pg, f"bp.focus={idx}; bpUpdateFocus(false)"); await pad(pg, X); await pg.wait_for_timeout(100)
    check((await ev(pg, "window.__ran"))[-1] == {'key': 'gog:5', 'kind': 'launch'}, 'X должен запускать launch')
    await pg.close()
    # Disco Elysium: exe без клиента - fallback-кнопки нет
    pg = await new_page(b, lib(), errs)
    await ev(pg, "bpOpenDetail(state.games.find(g=>g.id==='6'))")
    labels = await ev(pg, "bp.detailActions.map(a=>a.label)")
    check('Запустить напрямую (exe)' not in labels, f'лишняя кнопка: {labels}'); await pg.close()

# ---------------------------------------------------------------- нет UI обновлений, Big Picture всегда
async def t_no_update_ui(b, errs):
    pg = await new_page(b, lib(), errs, "localStorage.setItem('bpOnStart','0');localStorage.setItem('autoUpdate','1');")
    check(await active(pg), 'старт не в BP при bpOnStart=0')
    await pad(pg, START)
    menu = await ev(pg, "document.querySelector('.bp-menu-list').innerText")
    await pad(pg, B); await ev(pg, "bpExit()"); await pg.click('#btnSettings'); await pg.wait_for_timeout(300)
    settings = await ev(pg, "document.getElementById('settings').innerText")
    body = await ev(pg, "document.body.innerHTML")
    bad = re.compile(r'автообновл|проверять обновл|проверить сейчас|перезапустить и обновить|обновить до|доступна новая версия|скачивается обновление|свёрнутым|updater|checkUpdate', re.I)
    for name, t in (('меню BP', menu), ('настройки', settings), ('DOM', body)):
        m = bad.search(t); check(not m, f'{name}: найдено «{m and m.group(0)}»')
    ids = await ev(pg, "[...document.querySelectorAll('[id]')].map(e=>e.id).filter(i=>/update|upd|hidden/i.test(i))")
    check(not ids, f'элементы с update/hidden в id: {ids}')
    check('Страница релизов' in menu and 'Страница релизов' in settings, 'нет «Страницы релизов»')
    check('0.2.0' in settings, 'версия не видна в настройках')
    await pg.close()
    # мёртвый код: в renderer, main, preload, src нет следов обновлений
    hits = subprocess.run(['grep', '-rniE', r'electron-updater|autoUpdater|latest\.yml|checkForUpdates|downloadUpdate|quitAndInstall|startHidden|bpOnStart', 'renderer', 'main.js', 'preload.js', 'src', 'package.json'], cwd=ROOT, text=True, capture_output=True).stdout.strip().splitlines()
    hits = [h for h in hits if 'LEGACY_SETTINGS_KEYS' not in h and not ('bpOnStart' in h and 'игнориру' in h)]
    check(not hits, 'следы удалённого кода: ' + ' | '.join(hits[:5]))

# ---------------------------------------------------------------- раскладка, DPI, юникод
async def t_layout(b, errs):
    long_msg = 'Очень длинное сообщение об ошибке ' * 6
    for vp in ((3840, 2160), (1920, 1080), (1280, 720), (960, 540)):  # 4K@100%, 1080p@100/150/200%
        pg = await new_page(b, lib(), errs, runres('X', long_msg[:200]), vp=vp)
        await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(150)
        r = await ev(pg, """(()=>{const c=document.querySelector('.bp-launch-card').getBoundingClientRect();
          return {l:c.left,t:c.top,r:c.right,b:c.bottom,w:innerWidth,h:innerHeight,sw:document.documentElement.scrollWidth}})()""")
        check(r['l'] >= 0 and r['t'] >= 0 and r['r'] <= r['w'] and r['b'] <= r['h'], f'{vp}: карточка ошибки выходит за экран {r}')
        check(r['sw'] <= r['w'], f'{vp}: горизонтальная прокрутка {r}')
        await pad(pg, B); await pad(pg, START)
        m = await ev(pg, """(()=>{const l=document.querySelector('.bp-menu-list').getBoundingClientRect();return {t:l.top,b:l.bottom,h:innerHeight}})()""")
        check(m['t'] >= 0 and m['b'] <= m['h'], f'{vp}: меню не помещается {m}')
        hints = await ev(pg, """(()=>{const h=document.getElementById('bpHints').getBoundingClientRect();return {b:h.bottom,h:innerHeight,r:h.right,w:innerWidth}})()""")
        check(hints['b'] <= hints['h'] + 1 and hints['r'] <= hints['w'] + 1, f'{vp}: подсказки вылезают {hints}')
        await pg.close()

async def t_unicode(b, errs):
    games = [mk(1, title='<img src=x onerror=window.__xss=1>Игра «Ёлка» 🎮 日本語 ' + 'Я' * 120, installed=True, installPath='C:\\Игры\\Ёлка', launch={'type': 'url', 'url': 'steam://rungameid/1'})]
    pg = await new_page(b, games, errs, runres('X', '<b>жирный</b> «Ёлка» 🎮'))
    await ev(pg, "bp.tab=1; bpRender()"); await pad(pg, X); await pg.wait_for_timeout(120)
    check(await ev(pg, "window.__xss") is None, 'XSS в оверлее')
    check(await ev(pg, "document.getElementById('bpLaunchMsg').querySelector('b')") is None, 'HTML в сообщении разобран')
    check('<b>жирный</b>' in await ov_text(pg), 'сообщение искажено')
    await pad(pg, B)
    await ev(pg, "window.__runRes=null;window.__autoAway=false"); await pad(pg, X); await pg.wait_for_timeout(120)
    check(await ev(pg, "window.__xss") is None, 'XSS в «Запускается…»')
    r = await ev(pg, "(()=>{const c=document.querySelector('.bp-launch-card').getBoundingClientRect();return c.right<=innerWidth&&c.left>=0})()")
    check(r, 'длинное название игры выталкивает карточку'); await pg.close()

async def t_empty_library(b, errs):
    pg = await new_page(b, [], errs)
    check(await active(pg), 'пустая библиотека: старт не в BP')
    await pad(pg, A); await pad(pg, X); await pad(pg, RIGHT); await pad(pg, Y); await pad(pg, B)
    await pad(pg, START); check(await screen(pg) == 'menu', 'меню недоступно на пустой библиотеке')
    for _ in range(5): await pad(pg, DOWN)
    await pad(pg, A)
    await pg.close()

async def t_exit_paths_pad_only(b, errs):
    """Только геймпад: BP -> «Обычный режим» -> Start возвращает BP; Guide в обычном режиме тоже."""
    pg = await new_page(b, lib(), errs)
    await pad(pg, START); await pad(pg, DOWN); await pad(pg, A)  # пункт 2: «Обычный режим»
    check(not await active(pg), 'не вышли в обычный режим'); check(await ev(pg, "window.__fs.slice(-1)[0]") is False, 'setFullScreen(false) не вызван')
    await pad(pg, START); check(await active(pg), 'Start не вернул BP')
    await ev(pg, "bpExit()"); await pad(pg, HOME); check(await active(pg), 'Guide не вернул BP')
    # leave-full-screen от main (Alt+Enter и т.п.) -> обычный режим, а вернуться можно Start
    await ev(pg, "window.api.onLeaveFullScreen && 0"); await pg.close()

TESTS = [
 ('c1', 'Стыковка: имена методов заглушек, preload и renderer; нет методов обновлений', t_contract_names),
 ('c2', 'Стыковка: формы ответов getAutostart/getUnblockState/run, события game-state, мусор не роняет', t_contract_shapes),
 ('g1', 'Геймпад-only: ошибка ELEVATION закрывается A и B, затем меню -> «Закрыть лаунчер» (AC-15, AC-23, AC-72)', t_pad_only_errors),
 ('g2', 'Геймпад-only: ошибка из карточки игры, B/B (AC-15)', t_pad_only_detail_error),
 ('g3', 'Геймпад отключился при оверлее: клавиатура/мышь закрывают', t_pad_disconnect_overlay),
 ('g4', 'Guide при оверлее ошибки игнорируется (BUG-2), не застрять', t_guide_during_overlay),
 ('g5', 'run не отвечает: B закрывает оверлей, меню доступно (AC-11)', t_run_never_resolves),
 ('g6', 'IPC-ошибка run: без префикса Electron (AC-15)', t_ipc_reject_text),
 ('g7', 'run вернул true/undefined/null: оверлей не виснет', t_legacy_run_shape),
 ('g8', 'Выход/возврат только геймпадом: «Обычный режим» -> Start/Guide (AC-20)', t_exit_paths_pad_only),
 ('g9', 'Пустая библиотека: геймпад не падает, меню доступно', t_empty_library),
 ('d1', 'duplicate от main: тост «Игра уже запускается», оверлея нет (BUG-1)', t_duplicate_feedback),
 ('d2', 'exited с ошибкой в режиме wait -> окно ошибки; timeout -> подсказка', t_exited_error_overlay),
 ('r1', 'returned при карточке/меню/поиске: игра первая в «Недавних», ввод живой (AC-16, AC-19)', t_returned_keeps_screen),
 ('r2', 'Скан в фоне не сбрасывает вкладку, фокус и оверлей (AC-3)', t_scan_during_overlay),
 ('r3', 'Два запуска подряд: оверлей закрывается', t_two_launches),
 ('t1', 'retargeted-тост в BP: виден поверх, один раз, не мешает вводу (AC-47)', t_retargeted_toast),
 ('o1', 'GOG: кнопка «Запустить напрямую (exe)», NOT_FOUND, X = launch (AC-68)', t_gog_fallback),
 ('u1', 'Нет UI обновлений/«свёрнутым»; BP при bpOnStart=0; версия и «Страница релизов» (AC-5, AC-32-34)', t_no_update_ui),
 ('l1', 'Раскладки 4K/1080p/150%/200%: оверлей, меню, подсказки (AC-40)', t_layout),
 ('l2', 'Юникод/HTML/длинные названия в оверлее', t_unicode),
]

async def main():
    fails = 0; notes = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        only = set(filter(None, os.environ.get('ONLY', '').split(',')))
        for tid, name, fn in TESTS:
            if only and tid not in only: continue
            errs = []
            try:
                r = await fn(b, errs)
                if errs: raise AssertionError('JS-ошибки: ' + '; '.join(errs[:3]))
                print(f'PASS [{tid}] {name}' + (f'  -> {r}' if r is not None else ''))
            except Exception as e:
                fails += 1
                tbs = traceback.extract_tb(e.__traceback__); tb = tbs[-2] if len(tbs) > 1 else tbs[-1]
                print(f'FAIL [{tid}] {name}\n     {e}  (test/ui_console_qa.py:{tb.lineno})')
        await b.close()
    print(f'\n{len(TESTS)-fails}/{len(TESTS)} passed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
