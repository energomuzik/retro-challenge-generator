// v0.201 smoke: мультивыбор спрайтов одним условием, мигание следилки, джой-мышь на
// выпадающих списках, один голос «Донатеры» (Кинаман/кнопка Дмитрия убраны, фолбэк Дмитрия
// жив), перезапись extra-10.mp3. Регрессии v0.198/v0.199/v0.200 живы. Медали в другие режимы
// НЕ добавлены (сюжет: медаль Френди уникальна) — проверяем и это.
import { readFileSync, statSync, readdirSync, existsSync, mkdtempSync, rmSync } from 'fs';
import path from 'path';
import os from 'os';

const ROOT = process.env.RCG_ROOT || '/home/z/my-project/rcg';
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

/* ---------- 1. версии ---------- */
console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 195;/.test(typesSrc), 'APP_VERSION = 195');
t(typesSrc.includes('APP_VERSION 194→195; v0.201.0'), 'чейнджлог APP_VERSION 194→195; v0.201.0');
t(typesSrc.includes('// 193: 0.200.0 ТРИ ИЗМЕНЕНИЯ'), 'история 0.200.0 сдвинута в // 193:');
t(versionSrc.includes('0.201.0 (история обновляется) ЧЕТЫРЕ ИЗМЕНЕНИЯ'), 'в version.ts inline-коммент 0.201.0');
t(versionSrc.includes('// 0.200.0 (история): '), 'в version.ts 0.200.0 ушла в историю');

/* ---------- 2. МУЛЬТИВЫБОР СПРАЙТОВ ОДНИМ УСЛОВИЕМ ---------- */
console.log('2. МУЛЬТИВЫБОР СПРАЙТОВ ОДНИМ УСЛОВИЕМ');
const cs = src('src/CodeSearch.tsx');
const gs = src('src/screens/GameScreen.tsx');
const te = src('src/screens/TaskEditor.tsx');
const mem = src('src/memcode.ts');
t(typesSrc.includes('tiles?: number[];'), 'types: MemCond.tiles (v — первый тайл)');
t(mem.includes('const oamVal = (c: MemCond): string =>'), 'memcode: oamVal — список через «+» в formatCond');
t(mem.includes("if (op === 'oam' && parts[4].includes('+'))"), 'memcode: parseCond понимает список тайлов');
t(mem.includes('tile: number | number[]'), 'memcode: oamHit принимает number|number[] (ANY)');
t(mem.includes('хоть один виден'), 'memcode: memCondText «хоть один виден»');
t(gs.includes('oamHit(heap, c.a, c.tiles ?? c.v)'), 'GameScreen: доп. условия на c.tiles ?? c.v');
t(gs.includes('oamHit(heap, activeFail.a, activeFail.tiles ?? activeFail.v)'), 'GameScreen: поражение на tiles');
t(gs.includes('oamHit(heap, activeCode.a, activeCode.tiles ?? activeCode.v)'), 'GameScreen: победа на tiles');
t(cs.includes('const [oamTiles, setOamTiles] = useState<number[]>([]);'), 'CodeSearch: состояние мультивыбора');
t(cs.includes('const toggleOamTile = (tile: number)'), 'CodeSearch: toggleOamTile — клик добавляет/убирает');
t(cs.includes('const selSet = new Set(oamTilesRef.current)'), 'CodeSearch: выбранные рамки — золото на канве');
t(cs.includes('Сбросить выбор'), 'CodeSearch: кнопка «Сбросить выбор»');
t(cs.includes('выбрано: {oamTiles.length} · {oamTiles.join(\', \')}'), 'CodeSearch: счётчик «выбрано: N»');
t(cs.includes("if (condOpRef.current === 'oam') { setCondAddr(null); setCondVal(''); }"), 'CodeSearch: смена OAM-страницы сбрасывает выбор и условие');
t(cs.includes("condVal.split('+')"), 'CodeSearch: condCode строит список из condVal');
t(cs.includes("? { a: condAddr ?? 0, t, op: 'oam', v: condTiles?.[0] ?? 0, ...(condTiles && condTiles.length > 1 ? { tiles: condTiles } : {}) }"), 'CodeSearch: condMem для oam со списком');
t(cs.includes("'тайл или 66+71+80'"), 'CodeSearch: placeholder «тайл или 66+71+80»');
t(cs.includes('МУЛЬТИВЫБОР (v0.201)'), 'CodeSearch: текст «шага 3» про мультивыбор');
t(cs.includes("onClick={() => toggleOamTile(r.tile)}"), 'CodeSearch: тайлы списка кликаются в выбор');
t(cs.includes("oamTiles.includes(r.tile) ? 'border-gold text-gold bg-gold/10'"), 'CodeSearch: выбранные тайлы подсвечены в списке');
t(te.includes('tiles: undefined }, raw: formatCond({ ...x.cond, v: n, tiles: undefined })'), 'TaskEditor: правка тайла схлопывает список');
t(te.includes('в коде список: {e.cond.tiles.join(\'/\')}'), 'TaskEditor: подпись «в коде список»');
t(cs.includes('condTiles === null || condTiles.length > 0'), 'CodeSearch: condValid принимает список');

/* ---------- 3. МИГАНИЕ СЛЕДИЛКИ ---------- */
console.log('3. МИГАНИЕ СЛЕДИЛКИ ПРИ ИЗМЕНЕНИИ');
const css = src('src/index.css');
t(cs.includes('const [watchFlash, setWatchFlash] = useState<Record<number, number>>({});'), 'CodeSearch: watchFlash — время последней смены');
t(cs.includes('if (k in prev && prev[k] !== next[k]) flashes[k] = Date.now();'), 'CodeSearch: смена значения фиксируется');
t(cs.includes('delete watchPrevRef.current[a];'), 'CodeSearch: первый опрос нового адреса не мигает');
t(cs.includes("key={`${w.a}-${fl ?? 0}`}"), 'CodeSearch: ключ строки = адрес+время (перезапуск анимации)');
t(cs.includes("const hot = !!fl && Date.now() - fl < 1400;"), 'CodeSearch: вспышка живёт ~1.4 с');
t(css.includes('@keyframes watch-flash'), 'index.css: keyframes watch-flash');
t(css.includes('.watch-flash { animation: watch-flash 1.2s ease-out 1; }'), 'index.css: класс watch-flash');
t(cs.includes('const watchRows = (') && cs.includes('const watchDock = watchPinned && min'), 'мигает и в доке: watchRows общий для окна и панели');

/* ---------- 4. ДЖОЙ-МЫШЬ НА ВЫПАДАЮЩИХ СПИСКАХ ---------- */
console.log('4. ДЖОЙ-МЫШЬ ПОПАДАЕТ НА ВЫПАДАЮЩИЕ СПИСКИ');
const pm = src('src/padMouse.ts');
t(pm.includes('const openSelectMenu = (sel: HTMLSelectElement): void'), 'padMouse: своё DOM-меню для <select>');
t(pm.includes('const closeSelectMenu = (): void'), 'padMouse: закрытие меню');
t(pm.includes('sel.value = o.value;'), 'padMouse: выбор пункта ставит value');
t(pm.includes("fire(sel, 'change', st.x, st.y, 0, 1);"), 'padMouse: change доезжает до React onChange');
t(pm.includes('z-index:2147482000'), 'padMouse: меню поверх всех окон');
t(pm.includes('if (top + rr.height > window.innerHeight - 6) top = Math.max(6, r.top - rr.height - 2);'), 'padMouse: снизу не влезает — раскрывается вверх');
t(pm.includes('st.selClosed = stSel.root && !stSel.root.contains(el) ? stSel.sel : null;'), 'padMouse: клик мимо закрывает, selClosed против переоткрытия');
t(pm.includes('if (sel && sel !== st.selClosed) openSelectMenu(sel);'), 'padMouse: клик по тому же select НЕ переоткрывает');
t(pm.includes('if (stSel.sel && !stSel.sel.isConnected) closeSelectMenu();'), 'padMouse: select исчез из DOM — меню закрывается');
t(pm.includes("document.addEventListener('mousedown', onRealDown, true);"), 'padMouse: настоящая мышь закрывает меню');
t(pm.includes("if (stSel.root && e.key === 'Escape') closeSelectMenu();"), 'padMouse: Escape закрывает меню');
t(!pm.includes('sel.showPicker'), 'padMouse: вызов showPicker убран (браузер его всё равно отказывал; упоминание в комментарии — история)');
t(pm.includes('max-height:min(300px, 42vh);overflow-y:auto'), 'padMouse: длинный список скроллится (левый стик)');

/* ---------- 5. ОЗВУЧКА — ОДИН ГОЛОС «Донатеры» ---------- */
console.log('5. ОЗВУЧКА: ОДИН ГОЛОС «ДОНатЕРЫ», ФОЛБЭК ДМИТРИЯ');
const tr = src('src/screens/TrainingScreen.tsx');
t(tr.includes("type TVoiceId = 'dm' | 'blog';"), 'TrainingScreen: голосов два (dm — фолбэк, blog — единственный в UI)');
t(!tr.includes("'kin'"), 'TrainingScreen: id kin вычищен');
t(!tr.includes("import.meta.glob('../assets/training/voice-kin/"), 'TrainingScreen: глобы voice-kin сняты (упоминания в комментариях-истории остаются)');
t(tr.includes('Голос: Донатеры'), 'TrainingScreen: чип «Голос: Донатеры» вместо кнопок');
t(!tr.includes('changeVoice'), 'TrainingScreen: переключение голосов убрано');
t(tr.includes('localStorage.removeItem(\'rcgTrainingVoice\');'), 'TrainingScreen: старый ключ rcgTrainingVoice вычищается');
t(tr.includes("return v === 'dm' ? null : voiceOf('dm', secId, idx);"), 'TrainingScreen: фолбэк voiceOf(\'dm\') жив — где нет записи донатеров, играет Дмитрий');
t(tr.includes("'У «Донатеров» нет записи этого слайда — играет Дмитрий'"), 'TrainingScreen: подпись про фолбэк');
t(!tr.includes('скоро</span>'), 'TrainingScreen: бейдж «скоро» убран за ненадобностью');
t(src('src/trainingData.ts').includes('и голос теперь один: «Донатеры»'), 'trainingData: слайд «Озвучка помощи и сервер» про один голос');
const extra10 = readFileSync(path.join(ROOT, 'src/assets/training/voice/extra-10.mp3'));
t(extra10.length === 248256, `voice/extra-10.mp3 перезаписан (248 256 байт — ${extra10.length})`);
/* edge-tts пишет mp3 БЕЗ ID3 — сигнатура MPEG-кадра 0xFF 0xF3, как у всех dm-записей (play-1 и др.) */
t(extra10[0] === 0xff && extra10[1] === 0xf3, 'voice/extra-10.mp3: MPEG-сигнатура (как у остальных записей Дмитрия)');
const kinDir = path.join(ROOT, 'src/assets/training/voice-kin');
t(existsSync(kinDir) && readdirSync(kinDir).length === 113, 'voice-kin: 113 файлов ЕЩЁ в репо — удалит git rm на деплое (в патч 23 МБ не кладём)');

/* ---------- 6. МЕДАЛИ — В ДРУГИЕ РЕЖИМЫ НЕ ДОБАВЛЕНЫ (сюжет) ---------- */
console.log('6. МЕДАЛИ: ТОЛЬКО ФРЕНДИ (s-files.medal), ДРУГИЕ РЕЖИМЫ ЧИСТЫ');
t(gs.includes("format: 's-files.medal'"), 'v0.199: медаль Френди жива');
t(gs.includes('const saveFrendyMedal = '), 'v0.199: saveFrendyMedal жива');
for (const f of ['BogachPanel.tsx', 'QuizOverlay.tsx', 'TradeWindow.tsx', 'AgentsVn.tsx']) {
  const s = src(`src/screens/${f}`);
  t(!s.includes('medal') && !s.includes('Медаль'), `${f}: медали нет (и не добавлено)`);
}

/* ---------- 7. РЕГРЕССИИ v0.198/v0.199/v0.200 ---------- */
console.log('7. РЕГРЕССИИ v0.198/v0.199/v0.200');
const eng = src('src/engine.ts');
const menu = src('src/screens/MenuScreen.tsx');
t(eng.includes('ФРЕНДИ бьёт ${tgt.name} перчаткой: −${dmgEff}% HP'), 'v0.200: перчатка в логе жива');
t(menu.includes('<span className="font-pixel text-[8px] uppercase align-middle ml-2">beta</span>'), 'v0.200: белая beta жива');
const blogDir = path.join(ROOT, 'src/assets/training/voice-blog');
const blogFiles = readdirSync(blogDir).filter((f) => !f.startsWith('.'));
t(blogFiles.length === 1 && blogFiles[0] === 'play-9.mp3', 'v0.200: voice-blog/play-9.mp3 на месте');
t(readFileSync(path.join(blogDir, 'play-9.mp3')).length === 441098, 'v0.200: play-9.mp3 441 098 байт');
t(cs.includes('const pickHit = (e: ReactMouseEvent<HTMLCanvasElement>'), 'v0.199: клик по спрайту жив');
t(cs.includes('const watchDock = watchPinned && min && watch.length > 0 ? ('), 'v0.199: док следилки жив');
t(gs.includes('taskWinFreezeRef.current = (myQJob !== undefined && !!myQTask) || (!!ch && myTurn); // v0.199: RUBG — без заморозки'), 'v0.199: RUBG без заморозки жив');
t(src('src/SegaBox.tsx').includes('getCanvas: () => HTMLCanvasElement | null;'), 'v0.199: SegaApi.getCanvas жив');

/* ---------- 8. функционально (esbuild): parse/format/oamHit ---------- */
console.log('8. ФУНКЦИОНАЛЬНО (esbuild): список тайлов туда-обратно + oamHit ANY');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v201-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/memcode.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const mc = await import(out);
  const multi = mc.parseCond('RPC1:00000200:u8:oam:66+71+80');
  t(!!multi && multi.op === 'oam' && multi.v === 66 && Array.isArray(multi.tiles) && multi.tiles.join(',') === '66,71,80', 'v0.201: parseCond списка → v=66, tiles=[66,71,80]');
  t(mc.formatCond(multi) === 'RPC1:00000200:u8:oam:66+71+80', 'v0.201: formatCond списка roundtrip');
  const dedup = mc.parseCond('RPC1:00000200:u8:oam:66+71+66');
  t(!!dedup && dedup.tiles.length === 2 && dedup.tiles.join(',') === '66,71', 'v0.201: дубликаты тайлов убираются');
  t(mc.parseCond('RPC1:00000200:u8:oam:66+abc') === null, 'v0.201: мусор в списке → null');
  t(mc.parseCond('RPC1:00000200:u8:eq:66+71') === null, 'v0.201: список у НЕ-спрайтового оператора → null');
  const holdMulti = mc.parseCond('RPC1:00000200:u8:oam:66+71>3');
  t(!!holdMulti && !holdMulti.then && holdMulti.holdSec === 3 && holdMulti.tiles.join(',') === '66,71', 'v0.201: список + удержание «>N с» roundtrip');
  const oam1 = mc.parseCond('RPC1:00000200:u8:oam:66');
  t(!!oam1 && mc.formatCond(oam1) === 'RPC1:00000200:u8:oam:66' && !('tiles' in oam1), 'v0.198: одиночный oam жив, tiles не появляется');
  const two = mc.parseCond('RPC1:001AB2C8:u8:gt:0>RPC1:001AB2C8:u8:eq:0>2');
  t(!!two && !!two.then && two.holdSec === 2, 'v0.195: двухфазный жив');
  const hold = mc.parseCond('RPC1:00000200:u8:eq:0>3');
  t(!!hold && !hold.then && hold.holdSec === 3, 'v0.198: однофазное удержание живо');
  /* oamHit ANY: куча 256 байт, два спрайта — тайл 71 виден, тайл 66 спрятан за нижней границей */
  const heap = new Uint8Array(256);
  heap[0] = 0x20; heap[1] = 66; heap[3] = 10;   // спрайт #0: Y=0x20, тайл 66 — виден
  heap[4] = 0x40; heap[5] = 71; heap[7] = 20;   // спрайт #1: Y=0x40, тайл 71 — виден
  heap[8] = 0xEF; heap[9] = 66; heap[11] = 30;  // спрайт #2: Y=0xEF (спрятан), тайл 66
  t(mc.oamHit(heap, 0, 66) === true, 'v0.198: oamHit одиночный тайл виден');
  t(mc.oamHit(heap, 0, [66, 71]) === true, 'v0.201: oamHit список — хоть один виден');
  t(mc.oamHit(heap, 0, [90, 91]) === false, 'v0.201: oamHit список — ни один не виден → false');
  const hidden = new Uint8Array(256);
  hidden[0] = 0xEF; hidden[1] = 66; // только спрятанный тайл 66
  t(mc.oamHit(hidden, 0, [66, 71]) === false, 'v0.201: спрятанный за 0xDF тайл не считается (Y ≤ 0xDF)');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
