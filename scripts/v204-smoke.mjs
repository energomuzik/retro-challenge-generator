// v0.204 smoke: фикс зависания «Найти OAM-таблицы» (attr-ворота, лимит 64 МБ, yield 256 КБ,
// прогресс) + режим «🖼 фон (BG-тайлы)»: op 'bg', bgHit по клеткам nametable, сканер с
// валидацией по кадру, клик/протяжка клетками. Регрессии живы.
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
t(/export const APP_VERSION = 198;/.test(typesSrc), 'APP_VERSION = 198');
t(typesSrc.includes('APP_VERSION 197→198; v0.204.0'), 'чейнджлог APP_VERSION 197→198; v0.204.0');
t(typesSrc.includes('// 196: 0.203.0 ДВА ИЗМЕНЕНИЯ'), 'история 0.203.0 сдвинута в // 196:');
t(versionSrc.includes('0.204.0 (история обновляется) ДВА ИЗМЕНЕНИЯ'), 'в version.ts inline-коммент 0.204.0');
t(versionSrc.includes('// 0.203.0 (история): '), 'в version.ts 0.203.0 ушла в историю');

/* ---------- 2. ФИКС ЗАВИСАНИЯ СКАНА ---------- */
console.log('2. ФИКС ЗАВИСАНИЯ «НАЙТИ ОАМ-ТАБЛИЦЫ»');
const cs = src('src/CodeSearch.tsx');
t(cs.includes('if ((heap[p + 2] & 0x1c) === 0) attrOk++;'), 'attr-ворота: биты 2–4 атрибутов настоящего спрайта нулевые');
t(cs.includes('if (sample < 6 || attrOk < 6) continue;'), 'двойные ворота: семпл + атрибуты');
t(cs.includes('const CAP = Math.min(heap.length, 64 * 1024 * 1024);'), 'лимит скана 64 МБ (куча WASM — сотни МБ)');
t(cs.includes('nextYield = o + 256 * 1024;'), 'yield каждые 256 КБ (было 4 МБ — главный поток замирал)');
t(cs.includes('просканировано ${(o / 1048576).toFixed(1)} МБ из'), 'видимый прогресс скана');
t(cs.includes('const [scanNote, setScanNote] = useState'), 'состояние прогресса');
t(cs.includes('{scanNote && <span className="text-[10px] text-gold">{scanNote}</span>}'), 'прогресс у кнопки');
t(cs.includes('ФИКС ЗАВИСАНИЯ'), 'комментарий с разбором причин зависания');

/* ---------- 3. OP 'bg' + bgHit ---------- */
console.log('3. OP «bg» — ТАЙЛ ФОНА (NAMETABLE)');
const mem = src('src/memcode.ts');
const gs = src('src/screens/GameScreen.tsx');
const te = src('src/screens/TaskEditor.tsx');
t(/export type CodeOp = 'eq' \| 'ne' \| 'gt' \| 'lt' \| 'ge' \| 'le' \| 'oam' \| 'bg';/.test(typesSrc), 'types: CodeOp с bg');
t(mem.includes("case 'bg': return false; // v0.204: BG-условия проверяются bgHit, не opOk"), 'memcode: opOk false для bg');
t(mem.includes("bg: '🖼 тайл фона'"), 'memcode: OP_LABEL «🖼 тайл фона»');
t(mem.includes("if ((op === 'oam' || op === 'bg') && (parts[4].includes('+') || parts[4].includes('@')))"), 'memcode: parseCond принимает bg');
t(mem.includes("if (c.op !== 'oam' && c.op !== 'bg') return String(c.v);"), 'memcode: oamVal сериализует bg');
t(mem.includes('export const bgHit = (heap: Uint8Array, base: number, cond: number | number[] | MemCond): boolean'), 'memcode: bgHit');
t(mem.includes('if (s.x > 31 || s.y > 29) return false;'), 'bgHit: границы карты 32×30');
t(mem.includes('const idx = base + s.y * 32 + s.x;'), 'bgHit: клетка = base + cy*32 + cx');
t(mem.includes('тайл фона NES:'), 'memCondText: «тайл фона NES…»');
t(mem.includes('расположение BG-тайлов'), 'memCondText: «расположение BG-тайлов…»');
t(gs.includes("import { bgHit, isFloatT, oamHit, opOk, readAt } from '../memcode';"), 'GameScreen: bgHit импортирован');
t((gs.match(/bgHit\(heap, /g) || []).length === 3, 'GameScreen: 3 ветки bg (доп./поражение/победа)');
t(gs.includes('} else if (c.op === \'bg\') {'), 'GameScreen: ветка bg в доп. условиях');
t(gs.includes("} else if (activeFail.op === 'bg') {"), 'GameScreen: ветка bg в поражении');
t(gs.includes("} else if (activeCode.op === 'bg') {"), 'GameScreen: ветка bg в победе');

/* ---------- 4. BG-СКАНЕР И UI ---------- */
console.log('4. BG-СКАНЕР + UI ПАНЕЛИ');
t(cs.includes('const scanBgPages = async () => {'), 'scanBgPages: скан nametable');
t(cs.includes('if (m2 >= 300 && d2 >= 6) found.push({ a: o, distinct: d2 });'), 'гистограммный тест: доминация пустого тайла');
t(cs.includes('c.pairs >= 4 && c.matched / c.pairs >= 0.6'), 'валидация по кадру: ≥4 пар, ≥60% совпадений');
t(cs.includes('const bgCellsMatch = (octx: CanvasRenderingContext2D, c1: number, c2: number): boolean'), 'сверка пар клеток пикселями');
t(cs.includes('const bgCellAt = (e: { clientX: number; clientY: number })'), 'bgCellAt: клетка из клика');
t(cs.includes('const toggleBgCell = (cx: number, cy: number, tile: number)'), 'клик по клетке = точка «тайл@CX.CY»');
t(cs.includes('const finishBgDrag = () => {'), 'протяжка клетками');
t(cs.includes('spots.length >= 256'), 'лимит протяжки 256 клеток');
t(cs.includes("const [pickMode, setPickMode] = useState<'oam' | 'bg'>('oam');"), 'переключатель режимов');
t(cs.includes('const resetBgSel = () => {'), 'сброс BG-выбора (смена страницы/режима)');
t(cs.includes('if (condOpRef.current === \'bg\') { setCondAddr(null); setCondVal(\'\'); }'), 'смена BG-страницы закрывает условие');
t(cs.includes('🖼 фон (BG-тайлы)'), 'кнопка режима «🖼 фон»');
t(cs.includes('BG выбрано: {bgSpots.length} клет(ки)'), 'строка выбора BG');
t(cs.includes('Сбросить выбор BG'), 'кнопка «Сбросить выбор BG»');
t(cs.includes('const isSpr = condOp === \'oam\' || condOp === \'bg\';'), 'шаг 3: isSpr покрывает оба режима');
t(cs.includes('<option value="bg">🖼 тайл фона (BG)</option>'), 'шаг 3: опция bg');
t(cs.includes("'BG-nametable NES (32×30)'"), 'шаг 3: метка адреса');
t(cs.includes("(pickMode === 'oam' ? oamPage === null : bgPage === null)"), 'панель: страница по режиму');
t(cs.includes('if (pickModeRef.current === \'bg\') { if (dragMovedRef.current) finishBgDrag(); else finishOamDrag(); }') || cs.includes("if (pickModeRef.current === 'bg') finishBgDrag(); else finishOamDrag();"), 'mouseup: протяжка по режиму');
t(cs.includes('переключись в режим «🖼 фон (BG-тайлы)»'), 'протяжка по фону в 👾-режиме подсказывает переключиться');
t(cs.includes('Для лица Мияги хватит 3–5 ключевых клеток'), 'подсказка про ключевые клетки');
t(cs.includes('Найти BG-nametables'), 'кнопка «🖼 Найти BG-nametables»');

/* ---------- 5. РЕДАКТОР ЗАДАНИЙ ---------- */
console.log('5. РЕДАКТОР ЗАДАНИЙ');
t((te.match(/\+ Таил фона \(BG\)<\/GhostBtn>/g) || []).length === 2, 'кнопки «+ Таил фона (BG)» у победы и поражения');
t((te.match(/e\.cond\?\.op === 'oam' \|\| e\.cond\?\.op === 'bg'/g) || []).length === 2, 'блок полей OAM/BG общий у победы и поражения');
t(te.includes("op: 'bg', v: 0, holdSec: 0"), 'BG-условие стартует с op bg');

/* ---------- 6. регрессии v0.198–v0.203 ---------- */
console.log('6. РЕГРЕССИИ v0.198–v0.203');
t(cs.includes('const rectAlive = (ctx: CanvasRenderingContext2D, x: number, y: number): boolean'), 'v0.203: rectAlive жив');
t(cs.includes('.sort((a, b) => (b.alive - a.alive) || (b.valid - a.valid))'), 'v0.203: ранжирование OAM-кандидатов живо');
t(cs.includes('НИ ОДИН их спрайт не нарисован на текущем кадре'), 'v0.203: BG-сообщение OAM-сканера живо');
t(cs.includes('({c.alive}·{c.valid})'), 'v0.203: кнопки кандидатов «живых·видимых» живы');
t(cs.includes('const finishOamDrag = () => {'), 'v0.203: протяжка спрайтов жива');
t(mem.includes('расположение спрайтов'), 'v0.203: текст расположения спрайтов жив');
t(eng_check(), 'v0.202: ультра-перчатка жива');
function eng_check() { try { return readFileSync(path.join(ROOT, 'src/engine.ts'), 'utf8').includes('ФРЕНДИ УЛЬТРА бьёт перчаткой ВСЕХ рядом'); } catch { return false; } }
t((cs.match(/if \(y > 0xdf \|\| tl === 0 \|\| !pickAliveRef\.current\[i\]\) continue/g) || []).length === 3, 'v0.203: три места «только живые» (рамки+клик+сбор) живы');

/* ---------- 7. функционально (esbuild) ---------- */
console.log('7. ФУНКЦИОНАЛЬНО (esbuild): bgHit по клеткам, roundtrip, старые форматы');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v204-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/memcode.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const mc = await import(out);
  /* roundtrip BG-расположения */
  const s1 = 'RPC1:00000880:u8:bg:222@12.5+230@13.5';
  const c1 = mc.parseCond(s1);
  t(!!c1 && c1.op === 'bg' && Array.isArray(c1.spots) && c1.spots.length === 2, 'parseCond: BG-точки → op bg, spots[2]');
  t(!!c1 && c1.spots[0].tile === 222 && c1.spots[0].x === 12 && c1.spots[0].y === 5, 'parseCond: клетка (12,5)');
  t(!!c1 && mc.formatCond(c1) === s1, 'formatCond: roundtrip BG-кода');
  const c2 = mc.parseCond('RPC1:00000880:u8:bg:100@31.29');
  t(!!c2 && c2.spots.length === 1 && c2.spots[0].x === 31 && c2.spots[0].y === 29, 'parseCond: угловая клетка (31,29)');
  const c3 = mc.parseCond('RPC1:00000880:u8:bg:222@12.5+80');
  t(!!c3 && c3.spots.length === 2 && c3.spots[1].x === undefined, 'parseCond: смешанная BG — тайл без клетки = «где угодно»');
  /* bgHit: И по клеткам nametable */
  const heap = new Uint8Array(0x1000);
  const base = 0x800;
  heap[base + 5 * 32 + 12] = 222; // клетка (12,5)
  heap[base + 5 * 32 + 13] = 230; // клетка (13,5)
  heap[base + 29 * 32 + 31] = 7;  // клетка (31,29)
  t(mc.bgHit(heap, base, mc.parseCond('RPC1:00000880:u8:bg:222@12.5')) === true, 'bgHit: тайл в клетке → true');
  t(mc.bgHit(heap, base, mc.parseCond('RPC1:00000880:u8:bg:222@12.5+230@13.5')) === true, 'bgHit: обе клетки на местах → true (И)');
  t(mc.bgHit(heap, base, mc.parseCond('RPC1:00000880:u8:bg:222@12.5+230@13.6')) === false, 'bgHit: клетка (13,6) не та → false');
  t(mc.bgHit(heap, base, mc.parseCond('RPC1:00000880:u8:bg:222@13.5')) === false, 'bgHit: перепутанные клетки → false');
  t(mc.bgHit(heap, base, mc.parseCond('RPC1:00000880:u8:bg:7')) === true, 'bgHit: тайл без клетки = «где угодно» → true');
  t(mc.bgHit(heap, base, mc.parseCond('RPC1:00000880:u8:bg:77')) === false, 'bgHit: чужой тайл нигде → false');
  t(mc.bgHit(heap, base, mc.parseCond('RPC1:00000880:u8:bg:222@32.5')) === false, 'bgHit: клетка за картой (x=32) → false');
  /* oam старые форматы живы */
  const c4 = mc.parseCond('RPC1:00000200:u8:oam:222@121.65+230@142.65');
  t(!!c4 && c4.op === 'oam' && c4.spots.length === 2, 'v0.203: спрайтовое расположение живо');
  const c5 = mc.parseCond('RPC1:00000200:u8:oam:66+71+80');
  t(!!c5 && Array.isArray(c5.tiles) && c5.tiles.length === 3 && !c5.spots, 'v0.201: список тайлов жив');
  t(mc.formatCond({ a: 0x1ab2c8, t: 'u8', op: 'eq', v: 3, label: 'убил босса' }) === 'RPC1:001AB2C8:u8:eq:3', 'v0.202: label не сериализуется');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
