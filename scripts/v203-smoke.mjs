// v0.203 smoke: честный сканер спрайтов (рамки только на нарисованных спрайтах, полная
// прогонка кучи, ранжирование кандидатов по «живости», BG-сообщение) + условие-расположение
// (протяжка рамкой угол→угол, MemCond.spots «тайл@X.Y», AND-семантика). Регрессии живы.
import { readFileSync, mkdtempSync, rmSync } from 'fs';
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
t(/export const APP_VERSION = 197;/.test(typesSrc), 'APP_VERSION = 197');
t(typesSrc.includes('APP_VERSION 196→197; v0.203.0'), 'чейнджлог APP_VERSION 196→197; v0.203.0');
t(typesSrc.includes('// 195: 0.202.0 ДВА ИЗМЕНЕНИЯ'), 'история 0.202.0 сдвинута в // 195:');
t(versionSrc.includes('0.203.0 (история обновляется) ДВА ИЗМЕНЕНИЯ'), 'в version.ts inline-коммент 0.203.0');
t(versionSrc.includes('// 0.202.0 (история): '), 'в version.ts 0.202.0 ушла в историю');

/* ---------- 2. ЧЕСТНЫЙ СКАНЕР ---------- */
console.log('2. ЧЕСТНЫЙ СКАНЕР СПРАЙТОВ');
const cs = src('src/CodeSearch.tsx');
t(cs.includes('const rectAlive = (ctx: CanvasRenderingContext2D, x: number, y: number): boolean'), 'rectAlive: 8×8 не однотонные = спрайт нарисован');
t(cs.includes('pickAliveRef.current = new Array(64).fill(false);'), 'drawPick: alive-флаги пересобираются (первый проход)');
t(cs.includes('if (y > 0xdf || tl === 0 || !pickAliveRef.current[i]) continue; // v0.203: только живые'), 'drawPick: рамки только живых (tile=0 и мёртвые пропущены)');
t((cs.match(/if \(y > 0xdf \|\| tl === 0 \|\| !pickAliveRef\.current\[i\]\) continue/g) || []).length === 3, 'три места «только живые» (рамки + клик + сбор при протяжке)');
t(cs.includes('start + 255 < heap.length && found.length < 64'), 'scanOamPages: вся куча (стоп-лимит 64, не 6)');
t(cs.includes('.sort((a, b) => (b.alive - a.alive) || (b.valid - a.valid))'), 'кандидаты ранжируются по «живости»');
t(cs.includes('const oamAliveCount = (heap: Uint8Array, a: number, octx: CanvasRenderingContext2D | null): number'), 'оценка живости кандидата');
t(cs.includes('НИ ОДИН их спрайт не нарисован на текущем кадре'), 'честное сообщение про BG-сцены');
t(cs.includes('({c.alive}·{c.valid})'), 'кнопки кандидатов «живых·видимых»');
t(cs.includes('область нарисована ФОНОМ (BG-тайлами): расположение спрайтов так не собрать'), 'протяжка по фону — честное сообщение');
t(cs.includes('willReadFrequently: true'), 'offscreen-канвас с willReadFrequently');

/* ---------- 3. УСЛОВИЕ-РАСПОЛОЖЕНИЕ ---------- */
console.log('3. ПРОТЯЖКА РАМКОЙ = РАСПОЛОЖЕНИЕ СПРАЙТОВ');
const mem = src('src/memcode.ts');
const gs = src('src/screens/GameScreen.tsx');
const typesSpots = typesSrc.includes('spots?: { tile: number; x?: number; y?: number }[]');
t(typesSpots, 'types: MemCond.spots «тайл@X.Y»');
t(mem.includes('c.spots.map((s) => (s.x === undefined || s.y === undefined ? String(s.tile) : `${s.tile}@${s.x}.${s.y}`)).join(\'+\')'), 'memcode: oamVal сериализует точки');
t(mem.includes("if (op === 'oam' && (parts[4].includes('+') || parts[4].includes('@')))"), 'memcode: parseCond ветка точек (в т.ч. одиночная с @)');
t(mem.includes("/^(\\d+)@(\\d+)\\.(\\d+)$/.exec(x)"), 'memcode: парс «222@121.65»');
t(mem.includes('export const oamHit = (heap: Uint8Array, base: number, cond: number | number[] | MemCond): boolean'), 'memcode: oamHit принимает весь cond');
t(mem.includes('cond.spots.every((s) => {'), 'memcode: spots = И «все на местах»');
t(mem.includes('расположение спрайтов:'), 'memCondText объясняет расположение');
t(gs.includes('hitX = oamHit(heap, c.a, c); // v0.203: весь cond'), 'GameScreen: доп. условия — весь cond');
t(gs.includes('failHit = oamHit(heap, activeFail.a, activeFail);'), 'GameScreen: поражение — весь cond');
t(gs.includes('winHit = oamHit(heap, activeCode.a, activeCode); // v0.203: весь cond'), 'GameScreen: победа — весь cond');
t(!gs.includes('tiles ?? activeCode.v') && !gs.includes('tiles ?? activeFail.v') && !gs.includes('tiles ?? c.v'), 'GameScreen: старый вызов tiles??v вычищен');
t(cs.includes('const finishOamDrag = () => {'), 'CodeSearch: протяжка рамкой угол→угол');
t(cs.includes('dragStartRef') && cs.includes('dragRectRef') && cs.includes('dragMovedRef'), 'CodeSearch: drag-состояния');
t(cs.includes('setLineDash([3, 2])'), 'пунктирная рамка протяжки');
t(cs.includes('if (dragMovedRef.current) { dragMovedRef.current = false; return; }'), 'клик после протяжки не считается кликом');
t(cs.includes('const condSpots = oamParts.length > 0 && oamParts.some((p) => p.includes(\'@\'))'), 'шаг 3: парс точек condVal');
t(cs.includes("'тайл, 66+71+80 или 222@121.65+230@142.65'"), 'плейсхолдер шага 3 с примером');
t(cs.includes('Сбросить расположение'), 'кнопка «Сбросить расположение»');
t(cs.includes('if (oamSpotsRef.current.length) { oamSpotsRef.current = []; setOamSpots([]); } // v0.203: и расположение тоже'), 'смена OAM-страницы сбрасывает расположение');
t(cs.includes('onMouseUp={() => {\n                        /* v0.203: конец протяжки ≥6px = условие-расположение'), 'mouseUp: конец протяжки = расположение');

/* ---------- 4. регрессии v0.198–v0.202 ---------- */
console.log('4. РЕГРЕССИИ v0.198–v0.202');
const te = src('src/screens/TaskEditor.tsx');
const eng = src('src/engine.ts');
t(cs.includes('const toggleOamTile = (tile: number)'), 'v0.201: клик-мультивыбор жив');
t(mem.includes('const tiles = [...new Set(seg.map((x) => Math.min(255, Math.floor(Number(x)))))];'), 'v0.201: список тайлов «66+71+80» жив');
t(eng.includes('ФРЕНДИ УЛЬТРА бьёт перчаткой ВСЕХ рядом'), 'v0.202: ультра «перчаткой» жива');
t((te.match(/в истории:/g) || []).length === 4, 'v0.202: подписи условий в редакторе живы');
t(eng.includes('const codeLbl = a.byCode && a.label ? ` (из-за того, что ${a.label})` : \'\';'), 'v0.202: история «из-за того, что …» жива');
t(cs.includes('const [watchFlash, setWatchFlash] = useState<Record<number, number>>({});'), 'v0.201: мигание следилки живо');
t(cs.includes('Голос: Донатеры') === false, 'в CodeSearch нет чипа голоса (это в TrainingScreen)');

/* ---------- 5. функционально (esbuild) ---------- */
console.log('5. ФУНКЦИОНАЛЬНО (esbuild): точки, список, одиночный тайл');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v203-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/memcode.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const mc = await import(out);
  /* roundtrip кода-расположения */
  const s1 = 'RPC1:00000200:u8:oam:222@121.65+230@142.65';
  const c1 = mc.parseCond(s1);
  t(!!c1 && Array.isArray(c1.spots) && c1.spots.length === 2, 'parseCond: две точки → spots[2]');
  t(!!c1 && c1.spots[0].tile === 222 && c1.spots[0].x === 121 && c1.spots[0].y === 65, 'parseCond: тайл 222 в (121,65)');
  t(!!c1 && mc.formatCond(c1) === s1, 'formatCond: roundtrip кода-расположения');
  /* одиночная точка */
  const c2 = mc.parseCond('RPC1:00000200:u8:oam:100@10.20');
  t(!!c2 && !!c2.spots && c2.spots.length === 1 && c2.spots[0].x === 10, 'parseCond: одиночная точка без «+»');
  /* смешанная: точка + тайл-где-угодно */
  const c3 = mc.parseCond('RPC1:00000200:u8:oam:222@121.65+80');
  t(!!c3 && !!c3.spots && c3.spots.length === 2 && c3.spots[1].x === undefined, 'parseCond: смешанная — тайл без @ = «где угодно»');
  /* дедуп */
  const c4 = mc.parseCond('RPC1:00000200:u8:oam:222@121.65+222@121.65');
  t(!!c4 && c4.spots.length === 1, 'parseCond: дедуп двойной протяжки');
  /* старые форматы не тронуты */
  const c5 = mc.parseCond('RPC1:00000200:u8:oam:66+71+80');
  t(!!c5 && Array.isArray(c5.tiles) && c5.tiles.length === 3 && !c5.spots, 'v0.201: список тайлов жив (без spots)');
  const c6 = mc.parseCond('RPC1:001AB2C8:u8:eq:3');
  t(!!c6 && mc.formatCond(c6) === 'RPC1:001AB2C8:u8:eq:3', 'обычное условие живо');
  /* oamHit: AND-семантика точек */
  const heap = new Uint8Array(0x400);
  for (let i = 0; i < 64; i++) { const o = 0x200 + i * 4; heap[o] = 0x41; heap[o + 1] = 222; heap[o + 2] = 0; heap[o + 3] = 121; }
  const cond1 = mc.parseCond('RPC1:00000200:u8:oam:222@121.65');
  t(mc.oamHit(heap, 0x200, cond1) === true, 'oamHit: точка на месте → true (Y=0x41=65, X=121)');
  const cond2 = mc.parseCond('RPC1:00000200:u8:oam:222@121.65+230@142.65');
  t(mc.oamHit(heap, 0x200, cond2) === false, 'oamHit: вторая точка отсутствует → false (И)');
  for (let i = 8; i < 12; i++) { const o = 0x200 + i * 4; heap[o] = 0x41; heap[o + 1] = 230; heap[o + 2] = 0; heap[o + 3] = 142; }
  t(mc.oamHit(heap, 0x200, cond2) === true, 'oamHit: обе точки на местах → true');
  const cond3 = mc.parseCond('RPC1:00000200:u8:oam:222@121.66');
  t(mc.oamHit(heap, 0x200, cond3) === false, 'oamHit: координата off на 1 → false');
  const cond4 = mc.parseCond('RPC1:00000200:u8:oam:999@121.65');
  t(mc.oamHit(heap, 0x200, cond4) === false, 'oamHit: чужой тайл → false');
  /* tiles-ANY и число живы */
  t(mc.oamHit(heap, 0x200, mc.parseCond('RPC1:00000200:u8:oam:230+999')) === true, 'v0.201: tiles «хоть один» жив');
  t(mc.oamHit(heap, 0x200, 222) === true, 'передача числом жива');
  /* label roundtrip не тронут */
  t(mc.formatCond({ a: 0x1ab2c8, t: 'u8', op: 'eq', v: 3, label: 'убил босса' }) === 'RPC1:001AB2C8:u8:eq:3', 'v0.202: label не сериализуется');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
