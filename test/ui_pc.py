#!/usr/bin/env python3
"""UI-тест игр без лаунчера, платформа «ПК» (Playwright + Chrome). Заглушка window.api - по ADR 0004, раздел 12.
Запуск: python3 test/ui_pc.py   (ONLY=1,2 - выборочно; код возврата != 0 при падении)"""
import asyncio, json, os, re, sys, traceback
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'renderer', 'index.html')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

MOCK = r"""
window.__pad={buttons:Array.from({length:17},()=>({pressed:false,value:0})),axes:[0,0,0,0],id:'Xbox Controller',mapping:'standard',connected:true};
navigator.getGamepads=()=>[window.__pad]; document.hasFocus=()=>true;
window.__calls=[]; window.__res={}; window.__cb={};
const obj=q=>{if(!q||typeof q!=='object') throw new Error('ожидается объект')};
const log=(n,a)=>window.__calls.push(a===undefined?[n]:[n,a]);
const EXE={type:'exe',path:'D:\\Games\\x.exe',cwd:'D:\\Games'};
window.__lib=[
 {platform:'steam',id:'1',title:'Alpha Steam',installed:true,owned:true,size:5e9,playtime:100,launch:{type:'url',url:'x'}},
 {platform:'pc',id:'daaaaaaaaaaaaaaaa',title:'Hollow Knight',titleAuto:'Hollow Knight',installed:true,owned:true,size:null,installPath:'D:\\Games\\Hollow Knight',launch:EXE,pc:{root:'D:\\Games',manual:false,cands:2},icon:'__PNG__'},
 {platform:'pc',id:'mbbbbbbbbbbbbbbbb',title:'Old Game',titleAuto:'Old Game',installed:true,owned:true,size:null,installPath:'F:\\Old',launch:EXE,pc:{root:null,manual:true,cands:1},icon:'https://evil.example/x.png'},
];
window.__folders={folders:[
 {path:'D:\\Games',status:'ok',found:1},{path:'E:\\A',status:'scanning',found:0},{path:'E:\\B',status:'pending',found:0},
 {path:'G:\\C',status:'unavailable',found:0,reason:'timeout'},{path:'D:\\S\\steamapps',status:'skipped',found:0,reason:'steam-library'},{path:'D:\\Big <img src=x onerror=window.__xss=1>',status:'partial',found:500,reason:'limit-games'}],
 hidden:[{id:'dcccccccccccccccc',title:'Tool'}],
 manual:[{id:'mbbbbbbbbbbbbbbbb',key:'pc:mbbbbbbbbbbbbbbbb',title:'Old Game',path:'F:\\Old\\g.exe',status:'ok'},{id:'mdddddddddddddddd',key:'pc:mdddddddddddddddd',title:'Gone',path:'H:\\g.exe',status:'missing'}],
 scanning:true};
window.__cands=[{rel:'hk.exe',size:2000000,current:true,auto:true},{rel:'bin\\hk_dx9.exe',size:900,current:false,auto:false}];
const lib=()=>({games:window.__lib.map(g=>({...g})),notes:[],scannedAt:Date.now()});
const emit=()=>window.__cb.lib&&window.__cb.lib(lib());
const answer=(n,def)=>{const r=window.__res[n]; if(r&&r.throw) throw new Error("Error invoking remote method 'x': Error: "+r.throw); return r||def;};
window.api={getState:async()=>({library:lib(),settings:{steamApiKeySet:false,steamId:'',epicUser:null,extraGameDirs:[]}}),
 scan:async()=>lib(), saveSettings:async s=>s, run:async a=>{log('run',a);return {ok:true}}, onProgress:()=>{}, setFullScreen:async v=>{log('fs',v);return true},
 getPcFolders:async()=>JSON.parse(JSON.stringify(window.__folders)),
 addPcFolder:async()=>{log('addPcFolder'); const r=answer('addPcFolder'); if(r) return r; window.__folders.folders.push({path:'D:\\New',status:'pending',found:0}); return {ok:true,folders:window.__folders}},
 removePcFolder:async q=>{obj(q); log('removePcFolder',q); window.__folders.folders=window.__folders.folders.filter(f=>f.path!==q.path); return {ok:true,folders:window.__folders}},
 addPcExe:async()=>{log('addPcExe'); return answer('addPcExe',{ok:true,key:'pc:meeeeeeeeeeeeeeee'})},
 getPcCandidates:async q=>{obj(q); log('getPcCandidates',q); return answer('getPcCandidates',{ok:true,items:window.__cands.map(c=>({...c}))})},
 setPcExe:async q=>{obj(q); log('setPcExe',q); const r=answer('setPcExe'); if(r) return r; emit(); return {ok:true}},
 hidePcGame:async q=>{obj(q); log('hidePcGame',q); const r=answer('hidePcGame'); if(r) return r; window.__lib=window.__lib.filter(g=>'pc:'+g.id!==q.key); window.__folders.manual=window.__folders.manual.filter(m=>m.key!==q.key); emit(); return {ok:true}},
 unhidePcGame:async q=>{obj(q); log('unhidePcGame',q); window.__folders.hidden=[]; return {ok:true}},
 renamePcGame:async q=>{obj(q); log('renamePcGame',q); const r=answer('renamePcGame'); if(r) return r; const g=window.__lib.find(g=>'pc:'+g.id===q.key); g.title=q.title||g.titleAuto; emit(); return {ok:true,title:g.title}},
 onPcFolders:cb=>{window.__cb.folders=cb}, onLibraryUpdated:cb=>{window.__cb.lib=cb}, onGameIcons:cb=>{window.__cb.icons=cb} };
"""  # строковая константа: её читает ui_console_qa.py

HK, OLD = 'pc:daaaaaaaaaaaaaaaa', 'pc:mbbbbbbbbbbbbbbbb'
A, B, X, START, UP, DOWN = 0, 1, 2, 9, 12, 13

def check(c, m):
    if not c: raise AssertionError(m)

async def page(b, errs, bp=False, vp=(1280, 800), pre=''):
    pg = await b.new_page(viewport={'width': vp[0], 'height': vp[1]})
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script(MOCK.replace('__PNG__', PNG) + pre)
    await pg.goto(URL); await pg.wait_for_timeout(500)
    if not bp: await pg.evaluate('bpExit(); window.__calls=[]')
    return pg

async def pad(pg, i):
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=true'); await pg.wait_for_timeout(60)
    await pg.evaluate(f'window.__pad.buttons[{i}].pressed=false'); await pg.wait_for_timeout(60)

calls = lambda pg, n: pg.evaluate(f"window.__calls.filter(c=>c[0]=='{n}').map(c=>c[1]??null)")
texts = lambda pg, sel: pg.evaluate(f"[...document.querySelectorAll({json.dumps(sel)})].map(e=>e.textContent.trim().replace(/\\s+/g,' '))")
focused = lambda pg: pg.evaluate("document.activeElement.textContent.trim().replace(/\\s+/g,' ')")
card = lambda key: f'#grid .card[data-key="{key}"]'
bpfocus = lambda pg: pg.evaluate("(document.querySelector('#bpPcList .focused span')||{}).textContent")

async def t_contract(b, errs):  # заглушка = реальный preload.js; проверка аргумента-объекта как там
    src = open(os.path.join(ROOT, 'preload.js'), encoding='utf-8').read()
    names = re.findall(r'^\s+(\w*Pc\w*|onLibraryUpdated|onGameIcons):', src, re.M)
    pg = await page(b, errs)
    mine = await pg.evaluate("Object.keys(window.api).filter(k=>/Pc|onLibraryUpdated|onGameIcons/.test(k))")
    check(len(names) == 12 and sorted(mine) == sorted(names), f'preload: {sorted(names)}; заглушка: {sorted(mine)}')

async def t_write_errors(b, errs):  # pc-games.json недоступен: правки отклоняются исключением
    pg = await page(b, errs)
    lock = 'Не удалось сохранить: файл pc-games.json недоступен. Перезапустите лаунчер.'
    fail = {n: {'throw': lock} for n in ('addPcFolder', 'addPcExe', 'setPcExe', 'hidePcGame', 'renamePcGame')}
    await pg.evaluate(f'window.__res={json.dumps(fail)}')
    for n in ('removePcFolder', 'unhidePcGame'):
        await pg.evaluate(f"window.api.{n}=async()=>{{throw new Error(\"Error invoking remote method 'x': Error: EPERM: operation not permitted\")}}; 0")
    async def toast_is(want, what):
        await pg.wait_for_timeout(80)
        t = await pg.text_content('#toast'); check(t == want, f'{what}: {t!r}')
        check('err' in await pg.get_attribute('#toast', 'class'), f'{what}: тост ошибки')
        await pg.evaluate("$('#toast').textContent=''")
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    raw = 'Не удалось сохранить изменения: EPERM: operation not permitted'
    for sel, want in (('#btnPcAddFolder', lock), ('#btnPcAddExe', lock), ('#pcFolders [data-i="0"]', raw), ('#pcExcluded button', raw), ('#pcManual [data-i="0"]', lock)):
        await pg.click(sel); await toast_is(want, sel)
    await pg.keyboard.press('Escape'); await pg.click(card(HK))
    await pg.click('#dActions [data-act=exe]'); await pg.wait_for_timeout(80); await pg.click('.pc-cands button >> nth=1'); await toast_is(lock, 'setPcExe')
    await pg.keyboard.press('Escape'); await pg.click('#dActions [data-act=rename]'); await pg.fill('#pcTitleInput', 'X'); await pg.keyboard.press('Enter'); await toast_is(lock, 'rename')
    check(await pg.is_visible('#pcDialog'), 'окно остаётся для повтора')
    await pg.keyboard.press('Escape'); await pg.click('#dActions [data-act=hide]'); await pg.click('#pcDialog [data-yes]'); await toast_is(lock, 'hide')
    await pg.evaluate(f"bpEnter(); bpOpenDetail(state.games.find(g=>keyOf(g)==='{HK}')); bpPcOpenCands(bp.game)"); await pg.wait_for_timeout(100)
    await pad(pg, A); await toast_is(lock, 'BP setPcExe')
    check(await pg.is_visible('#bpPc') and not await pg.evaluate('bp.pc.busy'), 'BP: можно повторить или выйти')
    await pad(pg, B); await pg.evaluate('bpPcOpenConfirm(bp.game)'); await pad(pg, DOWN); await pad(pg, A); await toast_is(lock, 'BP hide')

async def t_exe_codes(b, errs):  # addPcExe: сеть -> FORBIDDEN, пропавший файл/ссылка -> NOT_EXE
    pg = await page(b, errs)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(100)
    for code, msg, want in (('FORBIDDEN', 'Сетевые папки не поддерживаются', 'Сетевые папки не поддерживаются'), ('NOT_EXE', 'Файл не найден или недоступен', 'Файл не найден или недоступен'),
                            ('FORBIDDEN', '', 'Этот путь добавить нельзя.'), ('NOT_EXE', '', 'Нужен обычный файл программы (.exe), который есть на диске.')):
        await pg.evaluate(f"window.__res.addPcExe={json.dumps({'ok': False, 'code': code, 'message': msg})}")
        await pg.click('#btnPcAddExe'); await pg.wait_for_timeout(60)
        t = await pg.text_content('#toast'); check(t == want, f'{code}: {t!r}')

async def t_platform(b, errs):  # FS-22, FS-23, FS-25
    pg = await page(b, errs)
    check(any(t.startswith('ПК') for t in await texts(pg, '#platformFilters button')), 'ПК в фильтре платформ')
    await pg.click('#platformFilters [data-platform=pc]')
    check(await texts(pg, '#grid .name') == ['Hollow Knight', 'Old Game'], 'фильтр ПК')
    await pg.click('#platformFilters [data-platform=pc]')
    check(await pg.get_attribute(card(HK) + ' img.gicon', 'src') == PNG, 'значок на карточке')
    check(await pg.query_selector(card(OLD) + ' img') is None, 'icon с чужим префиксом игнорируется')
    box = await pg.evaluate(f"(()=>{{const r=document.querySelector('{card(HK)} img.gicon').getBoundingClientRect();return [r.width,r.height]}})()")
    check(box[0] <= 48 and box[1] <= 48, f'значок не растянут: {box}')
    for s in ('size', 'playtime'):
        await pg.select_option('#sort', s)
        check((await texts(pg, '#grid .name'))[0] == 'Alpha Steam', f'{s}: игры со значением раньше')
    await pg.evaluate(f"window.__cb.icons([{{key:'{OLD}',icon:'{PNG}'}},{{key:'{HK}',icon:'javascript:1'}}])")
    check(await pg.get_attribute(card(OLD) + ' img.gicon', 'src') == PNG, 'onGameIcons обновил карточку')
    check(await pg.get_attribute(card(HK) + ' img.gicon', 'src') == PNG, 'плохой icon не принят')
    await pg.evaluate(f"window.__cb.icons([{{key:'{OLD}',icon:null}}])")
    check(await pg.query_selector(card(OLD) + ' img') is None and await pg.text_content(card(OLD) + ' .ph') == 'ПК', 'icon null: обычная заглушка с меткой платформы')
    check(await pg.get_attribute(card(OLD) + ' .ph', 'class') == 'ph', 'без has-icon')
    await pg.evaluate(f"window.__cb.icons([{{key:'{OLD}',icon:'{PNG}'}}])")
    await pg.evaluate('bpEnter()')
    check('ПК' in await texts(pg, '.bp-tab'), 'вкладка BP')
    check(len(await pg.query_selector_all('#bpGrid img.gicon')) == 2, 'значки в BP')
    await pg.evaluate('bpSearchOpen(); bpSChipActivate("platform")')
    check(any('ПК' in t for t in await texts(pg, '#bpFlist .bp-fitem')), 'ПК в чипах поиска')

async def t_library_updated(b, errs):  # FS-44
    pg = await page(b, errs, bp=True)
    await pg.evaluate("bp.tab=bpTabs().findIndex(t=>t.id==='p:pc'); bp.focus=1; bpRender()")
    await pg.evaluate("window.__lib.push({platform:'pc',id:'dffffffffffffffff',title:'AAA',installed:true,owned:true,pc:{manual:false}}); window.__cb.lib({games:window.__lib.map(g=>({...g})),notes:[],scannedAt:1})")
    r = await pg.evaluate("[bpTabs()[bp.tab].id, bp.list[bp.focus].title, bp.screen]")
    check(r == ['p:pc', 'Old Game', 'library'], f'вкладка и фокус: {r}')

async def t_settings(b, errs):  # FS-1, FS-2, FS-4, FS-5, FS-8, FS-28, FS-50, FS-51, FS-54
    pg = await page(b, errs)
    await pg.click('#btnSettings'); await pg.wait_for_timeout(150)
    st = await texts(pg, '#pcFolders .pc-status')
    check(st == ['найдено игр: 1', 'идёт поиск', 'идёт поиск', 'недоступна: диск не отвечает', 'не проверяется: это библиотека Steam',
                 'проверена не полностью: слишком много игр, найдено игр: 500'], f'статусы: {st}')
    check(await pg.evaluate('window.__xss') is None and await pg.query_selector('#pcFolders img') is None, 'путь экранирован')
    check(await pg.is_hidden('#pcEmpty'), 'объяснение не нужно при непустом списке')
    m = await texts(pg, '#pcManual .pc-status')
    check(m[0].startswith('в библиотеке') and m[1].startswith('файл не найден'), f'ручные: {m}')
    for code in ('FORBIDDEN', 'NETWORK', 'DUPLICATE', 'LIMIT', 'CANCELED'):
        for name, btn in (('addPcFolder', '#btnPcAddFolder'), ('addPcExe', '#btnPcAddExe')):
            await pg.evaluate(f"$('#toast').textContent=''; window.__res.{name}={{ok:false,code:'{code}',message:'отказ {code}'}}")
            await pg.click(btn); await pg.wait_for_timeout(50)
            t = await pg.text_content('#toast')
            check(t == ('' if code == 'CANCELED' else f'отказ {code}'), f'{name} {code}: {t!r}')
    await pg.evaluate('window.__res={}; window.__calls=[]')
    await pg.click('#btnPcAddFolder'); await pg.wait_for_timeout(80)
    check('D:\\New' in await texts(pg, '#pcFolders .pc-name') and await calls(pg, 'addPcFolder') == [None], 'папка добавлена, путь не передаётся')
    await pg.click('#pcFolders [data-i="1"]'); await pg.wait_for_timeout(80)
    check(await calls(pg, 'removePcFolder') == [{'path': 'E:\\A'}], 'удаление: ровно строка из списка')
    await pg.click('#pcManual [data-i="1"]'); await pg.wait_for_timeout(80)
    check(await calls(pg, 'hidePcGame') == [{'key': 'pc:mdddddddddddddddd'}] and len(await texts(pg, '#pcManual li')) == 1, 'ручная убрана')
    await pg.click('#pcExcluded button'); await pg.wait_for_timeout(80)
    check(await calls(pg, 'unhidePcGame') == [{'id': 'dcccccccccccccccc'}] and await pg.is_hidden('#pcExcludedWrap'), 'вернуть скрытую')
    await pg.evaluate("window.__cb.folders({folders:[],hidden:[],manual:[],scanning:false})")
    check(await pg.is_visible('#pcEmpty') and 'Одна подпапка — одна игра' in await pg.text_content('#pcEmpty'), 'объяснение FS-8')

async def t_card(b, errs):  # FS-18, FS-24, FS-27, FS-29, FS-53
    pg = await page(b, errs)
    await pg.click(card(HK))
    check(await texts(pg, '#dActions button') == ['▶ Играть', 'Открыть папку', 'Выбрать файл запуска', 'Переименовать', 'Это не игра', '☆ В избранное'], f"{await texts(pg, '#dActions button')}")
    check('ID' not in await texts(pg, '#dMeta dt'), 'внутренний id не показываем')
    await pg.click('#dActions [data-act=exe]'); await pg.wait_for_timeout(80)
    c = await texts(pg, '.pc-cands button')
    check(len(c) == 2 and 'выбран' in c[0] and 'автовыбор' in c[0] and 'bin\\hk_dx9.exe' in c[1] and '1 КБ' in c[1], f'кандидаты: {c}')
    await pg.keyboard.press('Escape')
    check(await pg.is_visible('#detail') and await pg.is_hidden('#pcDialog'), 'Esc закрывает только верхнее окно')
    check(await focused(pg) == 'Выбрать файл запуска', 'фокус вернулся')
    await pg.click('#dActions [data-act=exe]'); await pg.wait_for_timeout(80)
    await pg.click('.pc-cands button >> nth=1'); await pg.wait_for_timeout(80)
    check(await calls(pg, 'setPcExe') == [{'key': HK, 'rel': 'bin\\hk_dx9.exe'}] and await pg.is_hidden('#pcDialog'), 'выбор exe')
    await pg.click('#dActions [data-act=exe]'); await pg.wait_for_timeout(80)
    await pg.click('#pcDialog [data-auto]'); await pg.wait_for_timeout(80)
    check((await calls(pg, 'setPcExe'))[-1] == {'key': HK, 'rel': None}, 'автовыбор = rel null')
    await pg.click('#dActions [data-act=rename]')
    await pg.fill('#pcTitleInput', 'Рыцарь'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(80)
    check(await pg.text_content('#dTitle') == 'Рыцарь' and await focused(pg) == 'Переименовать', 'имя обновилось на открытой карточке, фокус на месте')
    await pg.click('#dActions [data-act=rename]')
    await pg.fill('#pcTitleInput', ''); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(80)
    check((await calls(pg, 'renamePcGame')) == [{'key': HK, 'title': 'Рыцарь'}, {'key': HK, 'title': ''}], 'пустое = автоматическое')
    check(await pg.text_content('#dTitle') == 'Hollow Knight', 'сброс имени')
    await pg.click('#dActions [data-act=hide]')
    check(await focused(pg) == 'Отмена', 'по умолчанию «Отмена»')
    await pg.keyboard.press('Enter')
    check(await calls(pg, 'hidePcGame') == [] and await pg.is_visible('#detail'), 'отмена не скрывает')
    await pg.click('#dActions [data-act=hide]'); await pg.click('#pcDialog [data-yes]'); await pg.wait_for_timeout(100)
    check(await calls(pg, 'hidePcGame') == [{'key': HK}] and await pg.is_hidden('#detail') and await pg.query_selector(card(HK)) is None, 'скрытие')
    await pg.click(card(OLD))
    check(await texts(pg, '#dActions button') == ['▶ Играть', 'Открыть папку', 'Переименовать', 'Убрать из библиотеки', '☆ В избранное'], 'ручная игра')
    await pg.evaluate("window.__lib=window.__lib.filter(g=>g.platform!=='pc'); window.__cb.lib({games:window.__lib,notes:[],scannedAt:1})")
    check(await pg.is_hidden('#detail'), 'игра пропала из библиотеки: карточка закрыта')

async def t_bp_exe(b, errs):  # FS-18 (BP): только геймпад
    pg = await page(b, errs, bp=True)
    await pg.evaluate(f"bpOpenDetail(state.games.find(g=>keyOf(g)==='{HK}'))")
    check(await texts(pg, '.bp-d-actions button') == ['▶ Играть', 'Открыть папку', 'Выбрать файл запуска', 'Это не игра', '☆ В избранное', 'Назад'], f"{await texts(pg, '.bp-d-actions button')}")
    await pad(pg, DOWN); await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(100)
    check(await pg.is_visible('#bpPc') and await bpfocus(pg) == 'hk.exe', 'список, фокус на текущем')
    await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(100)
    check(await calls(pg, 'setPcExe') == [{'key': HK, 'rel': 'bin\\hk_dx9.exe'}] and await pg.is_hidden('#bpPc'), 'выбор с геймпада')
    check(await pg.evaluate('[bp.screen, bp.detailActions[bp.detailFocus].label]') == ['detail', 'Выбрать файл запуска'], 'фокус на карточке сохранён')
    await pad(pg, A); await pg.wait_for_timeout(100)
    await pad(pg, START)
    check(await pg.is_hidden('#bpPc') and await pg.evaluate('bp.screen') == 'detail', 'Start закрывает список')
    await pad(pg, A); await pg.wait_for_timeout(100); await pad(pg, X)
    check(await calls(pg, 'run') == [] and await pg.is_visible('#bpPc'), 'X под списком не запускает игру')
    await pad(pg, B)
    check(await pg.is_hidden('#bpPc') and await pg.evaluate('bp.screen') == 'detail', 'B - назад на карточку')
    await pg.evaluate("window.__res.getPcCandidates={ok:false,code:'INVALID',message:'нет игры'}")
    await pad(pg, A); await pg.wait_for_timeout(100)
    check(await pg.is_hidden('#bpPc') and await pg.text_content('#toast') == 'нет игры', 'отказ')

async def t_bp_hide(b, errs):  # FS-27, FS-53 (BP)
    pg = await page(b, errs, bp=True)
    await pg.evaluate(f"bp.tab=bpTabs().findIndex(t=>t.id==='p:pc'); bp.focus=0; bpRender()")
    await pad(pg, A)
    await pad(pg, DOWN); await pad(pg, DOWN); await pad(pg, DOWN); await pad(pg, A)
    check(await bpfocus(pg) == 'Отмена', 'по умолчанию «Отмена»')
    await pad(pg, A)
    check(await pg.is_hidden('#bpPc') and await calls(pg, 'hidePcGame') == [], 'двойной A не скрывает')
    await pad(pg, A); await pad(pg, DOWN); await pad(pg, A); await pg.wait_for_timeout(150)
    check(await calls(pg, 'hidePcGame') == [{'key': HK}], 'скрытие с геймпада')
    r = await pg.evaluate("[bp.screen, bpTabs()[bp.tab].id, bp.list.map(g=>g.title)]")
    check(r == ['library', 'p:pc', ['Old Game']], f'после скрытия: {r}')
    await pad(pg, A)
    check(await texts(pg, '.bp-d-actions button') == ['▶ Играть', 'Открыть папку', 'Убрать из библиотеки', '☆ В избранное', 'Назад'], 'ручная в BP')

async def t_bp_folders(b, errs):  # FS-6, FS-7, FS-8, FS-55
    for target, label in (('btnPcAddFolder', 'Добавить папку (нужна мышь)'), ('btnPcAddExe', 'Добавить игру (нужна мышь)')):
        pg = await page(b, errs, bp=True)
        await pad(pg, START)
        i = (await texts(pg, '.bp-menu-list button')).index('Игры без лаунчера')
        for _ in range(i): await pad(pg, DOWN)
        await pad(pg, A); await pg.wait_for_timeout(100)
        rows = await texts(pg, '#bpPcList button')
        check(rows[0] == 'D:\\Gamesнайдено игр: 1' and len(rows) == 9, f'список папок: {rows}')
        check(await bpfocus(pg) == 'Добавить папку (нужна мышь)', 'фокус по умолчанию')
        await pg.evaluate("window.__folders.folders[0].found=7; window.__cb.folders(window.__folders)")
        check('найдено игр: 7' in (await texts(pg, '#bpPcList button'))[0] and await bpfocus(pg) == 'Добавить папку (нужна мышь)', 'обновление не сбивает фокус')
        await pad(pg, A)
        check(await calls(pg, 'removePcFolder') == [], 'только чтение')
        if target == 'btnPcAddExe':
            await pg.evaluate('bpEnter()'); await pg.wait_for_timeout(50)
            await pad(pg, START)
            for _ in range(i): await pad(pg, DOWN)
            await pad(pg, A); await pg.wait_for_timeout(100); await pad(pg, DOWN); await pad(pg, A)
        await pg.wait_for_timeout(100)
        check(not await pg.evaluate('bp.active') and await pg.is_visible('#settings'), 'переход в обычный режим')
        check(await pg.evaluate('document.activeElement.id') == target, f"фокус: {await pg.evaluate('document.activeElement.id')}")
        check((await calls(pg, 'fs'))[-1] is False, 'вышли из полного экрана')
        check(await calls(pg, 'addPcFolder') == [] and await calls(pg, 'addPcExe') == [], 'диалог из BP не открывается')
        top = await pg.evaluate("document.querySelector('#pcBlock').getBoundingClientRect().top")
        check(0 <= top < 800, f'блок на экране: {top}')
        await pg.close()
    pg = await page(b, errs, bp=True, pre="window.__folders={folders:[],hidden:[],manual:[],scanning:false};")
    await pg.keyboard.press('m')
    await pg.click('.bp-menu-list >> text=Игры без лаунчера'); await pg.wait_for_timeout(100)
    check('Одна подпапка — одна игра' in await pg.text_content('#bpPcText'), 'объяснение FS-8')
    await pg.keyboard.press('Escape')
    check(await pg.is_hidden('#bpPc') and await pg.evaluate("bp.screen==='menu'"), 'Esc - назад в меню')
    # из меню, открытого поверх поиска, клавиатура управляет оверлеем, а не поиском
    await pg.keyboard.press('Escape'); await pg.keyboard.press('/'); await pg.keyboard.press('Tab')
    await pg.evaluate('bpOpenMenu(); menuItems().find(x=>x.need==="getPcFolders").fn()')
    await pg.keyboard.press('ArrowDown')
    check(await bpfocus(pg) == 'Добавить игру (нужна мышь)', 'стрелки в оверлее')

async def t_layout(b, errs):
    for vp in ((1920, 1080), (1280, 720)):
        pg = await page(b, errs, bp=True, vp=vp)
        await pg.evaluate("window.__cands=Array.from({length:40},(_,i)=>({rel:'very long folder name\\\\'.repeat(5)+i+'.exe',size:1e6,current:i===30,auto:false}))")
        await pg.evaluate(f"bpOpenDetail(state.games.find(g=>keyOf(g)==='{HK}')); bpPcOpenCands(bp.game)"); await pg.wait_for_timeout(200)
        r = await pg.evaluate("(()=>{const f=document.querySelector('#bpPcList .focused').getBoundingClientRect(), c=document.querySelector('.bp-pc-card').getBoundingClientRect(); return [f.top,f.bottom,c.top,c.bottom,c.left,c.right,innerWidth,innerHeight]})()")
        check(r[2] >= 0 and r[3] <= r[7] - 60 and r[4] >= 0 and r[5] <= r[6] and r[0] >= r[2] and r[1] <= r[3], f'{vp}: {r}')
        await pg.close()

async def t_no_api(b, errs):  # preload без новых методов
    pg = await page(b, errs, pre="for (const k of Object.keys(window.api)) if (/Pc|onLibraryUpdated|onGameIcons/.test(k)) delete window.api[k];")
    await pg.click('#btnSettings')
    check(await pg.is_hidden('#pcBlock'), 'блок скрыт')
    await pg.keyboard.press('Escape'); await pg.click(card(HK))
    check(await texts(pg, '#dActions button') == ['▶ Играть', 'Открыть папку', '☆ В избранное'], 'без лишних кнопок')
    await pg.evaluate('bpEnter(); bpOpenMenu()')
    check('Игры без лаунчера' not in await texts(pg, '.bp-menu-list button'), 'нет пункта меню')

TESTS = [('1', 'Платформа «ПК»: фильтры, вкладка, чипы, значки, сортировка', t_platform), ('2', 'library-updated не сбивает вкладку и фокус', t_library_updated),
 ('3', 'Настройки «Игры без лаунчера»', t_settings), ('4', 'Карточка: действия, выбор exe, переименование, скрытие', t_card),
 ('5', 'Big Picture: выбор файла запуска геймпадом', t_bp_exe), ('6', 'Big Picture: «Это не игра» / «Убрать»', t_bp_hide),
 ('7', 'Big Picture: меню «Игры без лаунчера», переход в обычный режим', t_bp_folders), ('8', 'Вёрстка списка 1080p/720p', t_layout),
 ('9', 'Без новых методов preload', t_no_api),
 ('10', 'Заглушка совпадает с preload.js', t_contract), ('11', 'Ошибки записи pc-games.json: тосты', t_write_errors), ('12', 'addPcExe: FORBIDDEN / NOT_EXE', t_exe_codes)]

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
                print(f'FAIL [{tid}] {name}\n     {e}  (test/ui_pc.py:{tb[-1].lineno if tb else 0})')
            for c in b.contexts: await c.close()
        await b.close()
    print(f'\n{len(run)-fails}/{len(run)} passed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
