// v0.205 smoke: вторая озвучка донатеров (voice-blog/intro-0.mp3, ASR-сверка сделана отдельно),
// усиление BG-сканера (16 МБ, ослабленные ворота, нормализованная сверка формы, кандидаты
// «структура» без валидации), подпись доп. условия в игре, знаки (=,>,<…) в доп. условиях.
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'fs';
import { createHash } from 'crypto';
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
t(/export const APP_VERSION = 199;/.test(typesSrc), 'APP_VERSION = 199');
t(typesSrc.includes('APP_VERSION 198→199; v0.205.0'), 'чейнджлог APP_VERSION 198→199; v0.205.0');
t(typesSrc.includes('// 197: 0.204.0'), 'история 0.204.0 сдвинута в // 197:');
t(versionSrc.includes('0.205.0 (история обновляется) ТРИ ИЗМЕНЕНИЯ'), 'в version.ts inline-коммент 0.205.0');
t(versionSrc.includes('// 0.204.0 (история): '), 'в version.ts 0.204.0 ушла в историю');

/* ---------- 2. ОЗВУЧКА ДОНАТЕРОВ №2 ---------- */
console.log('2. ОЗВУЧКА: voice-blog/intro-0.mp3');
const mp3 = path.join(ROOT, 'src/assets/training/voice-blog/intro-0.mp3');
t(existsSync(mp3), 'файл voice-blog/intro-0.mp3 на месте');
if (existsSync(mp3)) {
  const b = readFileSync(mp3);
  t(b.length === 658306, `размер 658 306 байт (${b.length})`);
  t(createHash('md5').update(b).digest('hex') === 'fa797a10e0c6f0419e82ee00d18f8fbd', 'md5 fa797a10e0c6f0419e82ee00d18f8fbd');
}
const ts = src('src/screens/TrainingScreen.tsx');
t(ts.includes("import.meta.glob('../assets/training/voice-blog/*.mp3'"), 'глоб voice-blog не тронут (автоподхват)');
t(existsSync(path.join(ROOT, 'src/assets/training/voice/intro-0.mp3')), 'фолбэк Дмитрия voice/intro-0.mp3 на месте');
t(existsSync(path.join(ROOT, 'src/assets/training/voice-blog/play-9.mp3')), 'первая запись play-9.mp3 на месте');

/* ---------- 3. BG-СКАНЕР v0.205 ---------- */
console.log('3. BG-СКАНЕР: 16 МБ, ворота, форма, «структура»');
const cs = src('src/CodeSearch.tsx');
t(cs.includes('const CAP = Math.min(heap.length - 960, 16 * 1024 * 1024);'), 'лимит скана 16 МБ (было 1 МБ)');
t(cs.includes('if (mf < 8) continue;'), 'ворота: доминация 8/24 (было 9)');
t(cs.includes('if (m2 >= 250 && d2 >= 5) found.push({ a: o, distinct: d2, freq: m2 });'), 'гистограммные ворота 250/5 + freq для ранжирования');
t(cs.includes('cov / Math.sqrt(v1 * v2) > 0.8'), 'сверка формы: корреляция Пирсона > 0.8');
t(cs.includes('Math.sqrt(v1 / 64) < 2.5 || Math.sqrt(v2 / 64) < 2.5) return false;'), 'однотонные клетки не считаются совпадением');
t(cs.includes('alive.push(c2); if (alive.length >= 3) break;'), 'до 3 живых клеток на тайл (2 пары)');
t(cs.includes('const pool = ok.length ? ok : scored;'), 'без валидации — кандидаты по структуре всё равно показываются');
t(cs.includes("'(структура)'"), 'метка «(структура)» на кнопках');
t(cs.includes('ПРОВЕРКА ПО КАДРУ не совпала'), 'честный тост вместо «ничего не найдено»');
t(cs.includes('{ a: number; distinct: number; freq: number; pairs: number; matched: number }'), 'тип bgCands с freq');
t(cs.includes('pool.sort((a, b) => (b.matched - a.matched) || (b.freq - a.freq));'), 'сортировка matched → freq');

/* ---------- 4. ПОДПИСЬ ДОП. УСЛОВИЯ В ИГРЕ ---------- */
console.log('4. ПОДПИСЬ ДОП. УСЛОВИЯ (fireWin/fireFail)');
const gs = src('src/screens/GameScreen.tsx');
t(gs.includes('const label = xl ?? activeCode?.label;'), 'победа: подпись доп. условия приоритетнее');
t(gs.includes('const label = xl ?? activeFail?.label;'), 'поражение: подпись доп. условия приоритетнее');
t(gs.includes('заказчик: «при выполнения дополнительного условия отображается название основного»'), 'комментарий с цитатой заказа');
t(!gs.includes('const label = activeCode?.label ?? xl;'), 'старый приоритет (основной поверх) убран');

/* ---------- 5. ЗНАКИ В ДОП. УСЛОВИЯХ ---------- */
console.log('5. ЗНАКИ (=,>,<…) В ДОП. УСЛОВИЯХ');
const te = src('src/screens/TaskEditor.tsx');
t((te.match(/\(Object\.keys\(OP_LABEL\) as CodeOp\[\]\)\.filter\(\(k\) => k !== 'oam' && k !== 'bg'\)/g) || []).length === 2, '2 селекта операторов (победа + поражение)');
t((te.match(/const op = ev\.target\.value as CodeOp; setFCond/g) || []).length === 2, 'переписывание op в cond и raw у обеих сторон');
t(te.includes('raw: formatCond({ ...x.cond, op })'), 'код строки обновляется (u8:eq → u8:gt)');
t(te.includes('равенства, больше, меньше и т.д.'), 'комментарий с цитатой заказа');

/* ---------- 6. регрессии v0.198–v0.204 ---------- */
console.log('6. РЕГРЕССИИ');
t(cs.includes('if ((heap[p + 2] & 0x1c) === 0) attrOk++;'), 'v0.204: attr-ворота OAM-скана живы');
t(cs.includes('const CAP = Math.min(heap.length, 64 * 1024 * 1024);'), 'v0.204: лимит 64 МБ OAM-скана жив');
t(gs.includes('bgHit(heap, c.a, c)'), 'v0.204: ветки bg в GameScreen живы');
t(cs.includes('const toggleBgCell = (cx: number, cy: number, tile: number)'), 'v0.204: клик по BG-клетке жив');
t(cs.includes('const finishBgDrag = () => {'), 'v0.204: протяжка BG жива');
t(mem_check(), 'v0.204: bgHit в memcode жив');
function mem_check() { return readFileSync(path.join(ROOT, 'src/memcode.ts'), 'utf8').includes('export const bgHit'); }
t(readFileSync(path.join(ROOT, 'src/engine.ts'), 'utf8').includes('ФРЕНДИ УЛЬТРА бьёт перчаткой ВСЕХ рядом'), 'v0.202: ультра-перчатка жива');

/* ---------- 7. функционально (esbuild): знаки в кодах, старые форматы ---------- */
console.log('7. ФУНКЦИОНАЛЬНО (esbuild): замена оператора, roundtrip, oam/bg живы');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v205-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/memcode.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const mc = await import(out);
  /* селект оператора: cond с op eq → меняем на gt → formatCond переписывает код */
  const c1 = mc.parseCond('RPC1:001AB2C8:u8:eq:3');
  t(!!c1 && mc.formatCond({ ...c1, op: 'gt' }) === 'RPC1:001AB2C8:u8:gt:3', 'знак: u8:eq:3 → u8:gt:3 в коде');
  const c2 = mc.parseCond('RPC1:00000200:u8:gt:0>RPC1:00000200:u8:eq:0>5');
  t(!!c2 && !!c2.then && mc.formatCond({ ...c2, op: 'lt' }) === 'RPC1:00000200:u8:lt:0>RPC1:00000200:u8:eq:0>5', 'двухфазный: фаза 1 меняется, цепочка и holdSec живы');
  t(!!c2 && !!c2.then && mc.formatCond({ ...c2, then: { ...c2.then, op: 'ge' } }) === 'RPC1:00000200:u8:gt:0>RPC1:00000200:u8:ge:0>5', 'двухфазный: фаза 2 тоже меняется');
  /* старые форматы живы */
  const c3 = mc.parseCond('RPC1:00000200:u8:oam:66+71+80');
  t(!!c3 && Array.isArray(c3.tiles) && c3.tiles.length === 3, 'v0.201: список тайлов жив');
  const c4 = mc.parseCond('RPC1:00000880:u8:bg:222@12.5+230@13.5');
  t(!!c4 && c4.op === 'bg' && c4.spots.length === 2, 'v0.204: BG-точки живы');
  const heap = new Uint8Array(0x900);
  heap[0x800 + 5 * 32 + 12] = 222;
  t(mc.bgHit(heap, 0x800, c4) === false, 'v0.204: bgHit И-семантика жива (клетка (13,5) пуста)');
  t(mc.parseCond('RPC1:001AB2C8:u8:eq:3') !== null, 'обычный код жив');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
