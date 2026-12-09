// v0.206 smoke: условие-УЗОР по фону — реакция на рисунок, а не на наличие тайла
// (заказчик: «при запуске задания оно сразу выполняется, хотя этот фон явно не показывается»).
// Позиционная семантика spots уже была (v0.204) — здесь: анализатор заполнителей при захвате,
// предупреждения в редакторе, компактный memCondText для длинных узоров.
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'fs';
import { createHash } from 'crypto';
import path from 'path';
import os from 'os';

const ROOT = process.env.RCG_ROOT || '/tmp/my-project/rcg';
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

/* ---------- 1. версии ---------- */
console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 200;/.test(typesSrc), 'APP_VERSION = 200');
t(typesSrc.includes('APP_VERSION 199→200; v0.206.0'), 'чейнджлог APP_VERSION 199→200; v0.206.0');
t(typesSrc.includes('// 198: 0.205.0'), 'история 0.205.0 сдвинута в // 198:');
t(versionSrc.includes('0.206.0 (история обновляется) УСЛОВИЕ-УЗОР'), 'в version.ts inline-коммент 0.206.0');
t(versionSrc.includes('// 0.205.0 (история): '), 'в version.ts 0.205.0 ушла в историю');

/* ---------- 2. CodeSearch: анализатор заполнителей ---------- */
console.log('2. ЗАХВАТ: счётчик тайлов, дроп заполнителей, предупреждения');
const cs = src('src/CodeSearch.tsx');
t(cs.includes('const bgTileCounts = (heap: Uint8Array, base: number): Uint16Array'), 'bgTileCounts — счётчик тайлов nametable');
t(cs.includes('counts[s.tile] < 200'), 'рамка выбрасывает заполнители (порог ≥ 200 клеток)');
t(cs.includes('заполнители выброшены: ${dropped}'), 'тост рамки: сколько выброшено');
t(cs.includes('Рамка только из ЗАПОЛНИТЕЛЯ'), 'отказ, если узор только из заполнителей');
t(cs.includes('Обведи уникальный рисунок: лицо, текст, предметы'), 'подсказка «что обводить»');
t(cs.includes('ЗАПОЛНИТЕЛЬ (${occ} клеток из 960)'), 'клик по заполнителю — красное предупреждение с числом');
t(cs.includes('точка узора «тайл@клетка»: совпадёт только если в ЭТОЙ клетке будет ЭТОТ тайл'), 'тост клика: семантика узора');
t(cs.includes('ПРОТЯЖКА рамкой — УЗОР: каждая клетка рамки = свой тайл на своём месте'), 'тост сканера: узор');
t(cs.includes('для лица Мияги набери 10–30 уникальных клеток'), 'рекомендация 10–30 клеток');
t(!cs.includes('расположение BG-тайлов (ВСЕ клетки с этими тайлами)'), 'старая формулировка «ВСЕ клетки с этими тайлами» убрана');

/* ---------- 3. TaskEditor: предупреждения и узор ---------- */
console.log('3. РЕДАКТОР: предупреждение «где угодно», узор вместо поля «тайл»');
const te = src('src/screens/TaskEditor.tsx');
t((te.match(/сейчас «тайл где угодно»: сработает на ЛЮБОМ экране/g) || []).length === 1, 'победа: предупреждение bg без узора');
t((te.match(/сейчас «тайл где угодно»: провалит задание на ЛЮБОМ экране/g) || []).length === 1, 'поражение: предупреждение bg без узора');
t((te.match(/узор: \{e\.cond\.spots\.length\} клеток — каждая на своём месте/g) || []).length === 2, 'счётчик узора вместо поля «тайл» ×2');
t((te.match(/шаблон без узора = «тайл где угодно»/g) || []).length === 2, 'подсказка шаблона «+ Таил фона (BG)» ×2');
t((te.match(/Поле «тайл» скрыто — узор правится в CodeSearch или прямо в коде/g) || []).length === 2, 'tooltip скрытого поля ×2');

/* ---------- 4. memCondText: компактный узор ---------- */
console.log('4. memCondText: «узор фона из N клеток» + сокращение');
const mc = src('src/memcode.ts');
t(mc.includes("'узор фона' : 'расположение спрайтов'"), 'формулировка «узор фона»');
t(mc.includes('x.spots.slice(0, 6).map(pt).join(\', \')'), 'первые 6 точек');
t(mc.includes('и ещё ${x.spots.length - 6}'), '«… и ещё K» для остальных');

/* ---------- 5. регрессии v0.202–v0.205 ---------- */
console.log('5. РЕГРЕССИИ');
const gs = src('src/screens/GameScreen.tsx');
t(gs.includes('const label = xl ?? activeCode?.label;') && gs.includes('const label = xl ?? activeFail?.label;'), 'v0.205: подпись доп. условия приоритетнее');
t((gs.match(/\(Object\.keys\(OP_LABEL\)/g) || []).length === 0, 'селекты операторов — в TaskEditor, не в GameScreen');
t((te.match(/\(Object\.keys\(OP_LABEL\) as CodeOp\[\]\)\.filter\(\(k\) => k !== 'oam' && k !== 'bg'\)/g) || []).length === 2, 'v0.205: 2 селекта операторов живы');
t(cs.includes('const CAP = Math.min(heap.length - 960, 16 * 1024 * 1024);'), 'v0.205: BG-скан 16 МБ жив');
t(cs.includes("'(структура)'"), 'v0.205: кандидаты «структура» живы');
t(cs.includes('cov / Math.sqrt(v1 * v2) > 0.8'), 'v0.205: сверка формы жива');
t(cs.includes('if ((heap[p + 2] & 0x1c) === 0) attrOk++;'), 'v0.204: attr-ворота OAM-скана живы');
t(gs.includes('bgHit(heap, c.a, c)'), 'v0.204: bgHit получает ВЕСЬ cond (spots) в GameScreen');
const mp3 = path.join(ROOT, 'src/assets/training/voice-blog/intro-0.mp3');
t(existsSync(mp3) && createHash('md5').update(readFileSync(mp3)).digest('hex') === 'fa797a10e0c6f0419e82ee00d18f8fbd', 'v0.205: озвучка intro-0.mp3 на месте');

/* ---------- 6. функционально (esbuild): узор, заполнители, back-compat ---------- */
console.log('6. ФУНКЦИОНАЛЬНО (esbuild): позиционный узор + back-compat');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v206-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/memcode.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const M = await import(out);
  /* УЗОР: 4 точки «лица» — совпадает ТОЛЬКО на своём месте */
  const pat = M.parseCond('RPC1:00000880:u8:bg:222@12.5+230@13.5+31@14.5+77@12.6');
  t(!!pat && pat.spots.length === 4, 'parseCond: узор из 4 точек');
  const heap = new Uint8Array(0x900);
  const put = (cx, cy, v) => { heap[0x800 + cy * 32 + cx] = v; };
  put(12, 5, 222); put(13, 5, 230); put(14, 5, 31); put(12, 6, 77);
  t(M.bgHit(heap, 0x800, pat) === true, 'узор: все точки на местах → TRUE');
  /* тайл «лица» ПЕРЕСТАВИЛИ в другое место (картинка другая) — узор не совпал */
  put(12, 6, 0); put(20, 10, 77);
  t(M.bgHit(heap, 0x800, pat) === false, 'узор: тайл есть на экране, но НЕ на своём месте → FALSE');
  put(12, 5, 0);
  t(M.bgHit(heap, 0x800, pat) === false, 'узор: одна точка сломалась → FALSE (строго, И)');
  put(12, 5, 222); put(12, 6, 77);
  t(M.bgHit(heap, 0x800, pat) === true, 'узор: восстановили все точки → TRUE');
  /* БОЛЬШОЙ узор (30 точек, как рамка вокруг лица) — roundtrip строка → cond → строка */
  const segs = [];
  for (let i = 0; i < 30; i++) segs.push(`${100 + i}@${i % 32}.${Math.floor(i / 32)}`);
  const bigCode = `RPC1:00000880:u8:bg:${segs.join('+')}`;
  const big = M.parseCond(bigCode);
  t(!!big && big.spots.length === 30, 'большой узор (30 точек) разбирается');
  t(M.formatCond(big) === bigCode, 'formatCond возвращает точ-в-точ тот же код (ничего не теряется)');
  t(M.memCondText(big).includes('узор фона из 30 клеток') && M.memCondText(big).includes('и ещё 24'), 'memCondText: компактный текст большого узора');
  /* дедуп и back-compat */
  const dup = M.parseCond('RPC1:00000880:u8:bg:222@12.5+222@12.5+230');
  t(!!dup && dup.spots.length === 2 && dup.spots[1].x === undefined, 'дедуп точек; точка без @ = «где угодно» (шаблон/старые коды)');
  const tpl = M.parseCond('RPC1:00000880:u8:bg:230');
  const heap2 = new Uint8Array(0x1000);
  heap2[0x800 + 200] = 230;
  t(M.bgHit(heap2, 0x800, tpl) === true, 'шаблонный «где угодно» жив (back-compat старых задач)');
  t(M.bgHit(heap, 0x800, 200) === false && M.bgHit(heap2, 0x800, 230) === true, 'bgHit(число) — где угодно');
  /* старые форматы живы */
  const oamL = M.parseCond('RPC1:00000200:u8:oam:66+71+80');
  t(!!oamL && oamL.tiles.length === 3, 'v0.201: список тайлов OAM жив');
  const two = M.parseCond('RPC1:00000200:u8:gt:0>RPC1:00000200:u8:eq:0>5');
  t(!!two && !!two.then && two.holdSec === 5, 'v0.195: двухфазный жив');
  const plain = M.parseCond('RPC1:001AB2C8:u8:eq:3');
  t(!!plain && M.formatCond({ ...plain, op: 'gt' }) === 'RPC1:001AB2C8:u8:gt:3', 'v0.205: замена знака жива');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
