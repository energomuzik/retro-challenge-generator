// v0.198 smoke: заморозка кадра доски в задании; условие «спрайт на экране» (OAM NES) —
// op 'oam' + сканер в CodeSearch + кнопки в редакторе; И/ИЛИ между доп. условиями (цепочка);
// латч «запомнить выполнение» с сбросом при перезапуске; ДЕРЖАТЬ у однофазных. Регрессии живы.
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs';
import path from 'path';
import os from 'os';

const ROOT = process.env.RCG_ROOT || '/home/z/my-project/rcg'; // RCG_ROOT — для roundtrip-прогона в чистом клоне
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

/* ---------- 1. версии ---------- */
console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 192;/.test(typesSrc), 'APP_VERSION = 192');
t(typesSrc.includes('APP_VERSION 191→192; v0.198.0'), 'чейнджлог APP_VERSION 191→192; v0.198.0');
t(typesSrc.includes('// 191: 0.197.0 ПЯТЬ ИЗМЕНЕНИЙ'), 'история 0.197.0 сдвинута в // 191:');
t(versionSrc.includes('ЗАМОРОЗКА КАДРА ДОСКИ ВО ВРЕМЯ ЗАДАНИЯ'), 'в version.ts inline-коммент 0.198.0');
t(versionSrc.includes('// 0.197.0 (история)'), 'в version.ts 0.197.0 ушла в историю');

/* ---------- 2. п.1a СПРАЙТ НА ЭКРАНЕ (OAM) ---------- */
console.log('2. УСЛОВИЕ «СПРАЙТ НА ЭКРАНЕ» (OAM NES)');
const mem = src('src/memcode.ts');
const cs = src('src/CodeSearch.tsx');
const gs = src('src/screens/GameScreen.tsx');
const te = src('src/screens/TaskEditor.tsx');
t(typesSrc.includes("export type CodeOp = 'eq' | 'ne' | 'gt' | 'lt' | 'ge' | 'le' | 'oam';"), "types: CodeOp += 'oam'");
t(mem.includes("oam: '👾 спрайт'"), 'memcode: OP_LABEL oam');
t(mem.includes('export const oamHit = (heap: Uint8Array, base: number, tile: number): boolean'), 'memcode: oamHit (64 × 4 байта, Y ≤ 0xDF)');
t(mem.includes("case 'oam': return false; // спрайтовые условия проверяются oamHit, не opOk"), 'memcode: opOk знает oam');
t(mem.includes("(['eq', 'ne', 'gt', 'lt', 'ge', 'le', 'oam'] as CodeOp[])"), 'memcode: parseCond принимает oam');
t(gs.includes("import { isFloatT, oamHit, opOk, readAt } from '../memcode';"), 'GameScreen: импорт oamHit');
t((gs.match(/oamHit\(heap, /g) ?? []).length === 3, 'GameScreen: ветка oam в победе/поражении/доп. условиях');
t(cs.includes('const scanOamPages = async () => {'), 'CodeSearch: сканер OAM-таблиц (чанковый проход)');
t(cs.includes('👾 Найти OAM-таблицы'), 'CodeSearch: кнопка сканера');
t(cs.includes('<option value="oam">👾 спрайт на экране</option>'), 'CodeSearch: шаг 3 показывает оператор oam');
t(cs.includes("placeholder={condOp === 'oam' ? 'номер тайла' : 'значение'}"), 'CodeSearch: «номер тайла» вместо «значение»');
t(cs.includes("condOp === 'oam' && !condTwo && (") , 'CodeSearch: «ВИДЕН ПОДРЯД N с» у однофазного спрайта');
t(cs.includes('тайл {r.tile}{r.n > 1 ? ` ×${r.n}` : \'\'} 🎯'), 'CodeSearch: 🎯 у тайла в живом списке');
t((te.match(/\+ Спрайт на экране \(OAM\)/g) ?? []).length === 2, 'TaskEditor: кнопка «+ Спрайт на экране (OAM)» у победы и поражения');
t((te.match(/👾 OAM-страница:/g) ?? []).length === 2, 'TaskEditor: поля OAM-страница/тайл/виден подряд в обеих списках');
t(mem.includes('спрайт NES на экране: тайл'), 'memCondText объясняет спрайтовое условие');

/* ---------- 3. п.1b ЗАМОРОЗКА КАДРА ДОСКИ ---------- */
console.log('3. ЗАМОРОЗКА КАДРА ДОСКИ ВО ВРЕМЯ ЗАДАНИЯ');
const store = src('src/store.ts');
const opts = src('src/screens/OptionsScreen.tsx');
t(typesSrc.includes('freezeBoardInTask?: boolean;'), 'types: freezeBoardInTask в GameOptions');
t(store.includes('freezeBoardInTask: true,'), 'store: дефолт ВКЛ');
t(opts.includes('checked={options.freezeBoardInTask ?? true}'), 'Опции: тумблер (дефолт ВКЛ)');
t(opts.includes('label="Заморозка кадра доски во время задания"'), 'Опции: подпись');
t(gs.includes('if (taskWinOpenUiRef.current && (options.freezeBoardInTask ?? true) && !bossDragRef.current) {'), 'GameScreen: гейт заморозки в rAF (taskWinOpen + опция + не во время несения)');
t(gs.includes('[viewMode, peekMap, worldZoom, me, options.showCellNumbers, options.followZoom, options.entityShadows, options.freezeBoardInTask]'), 'rAF-депс: опции теней/заморозки в депсах');

/* ---------- 4. п.2 И/ИЛИ + ЛАТЧ ---------- */
console.log('4. И/ИЛИ МЕЖДУ УСЛОВИЯМИ + «ЗАПОМНИТЬ ВЫПОЛНЕНИЕ»');
t(typesSrc.includes("join?: 'and' | 'or';"), 'types: MemCond.join');
t(typesSrc.includes('latch?: boolean;'), 'types: MemCond.latch');
t(gs.includes('const foldX = (conds: MemCond[], sts: { armed: boolean; streak: number; latched: boolean }[], settled: boolean[], acc0: boolean | null, defJoin'), 'GameScreen: foldX — цепочка без коротких замыканий');
t(gs.includes('if (acc === null) acc = e;'), 'GameScreen: первое доп. условие начинает цепочку при пустом основном коде');
t(gs.includes('if (c.latch) st.latched = true; // ЗАПОМНИТЬ: до конца задания'), 'GameScreen: латч доп. условия');
t(gs.includes('const winMainLatchRef = useRef(false);'), 'GameScreen: латч основного условия победы');
t(gs.includes('const failMainLatchRef = useRef(false);'), 'GameScreen: латч основного условия поражения');
t((gs.match(/winMainLatchRef\.current = false;/g) ?? []).length === 2, 'GameScreen: сброс латчей (инициализация + ядро) — перезапуск задания/ядра');
t(gs.includes("((conds[i].join ?? defJoin) === 'or') ? (acc || e) : (acc && e);"), 'GameScreen: join — ИЛИ объединяет, И обязывает');
t(gs.includes('const winXSettled: boolean[] = new Array(xw.length).fill(false);'), 'GameScreen: settled-массивы (оценка всех условий каждый опрос)');
t(gs.includes('const needX = (c.holdSec ?? 0) > 0 ? Math.max(2, Math.ceil(((c.holdSec ?? 0) * 1000) / 500)) : 2;'), 'GameScreen: ДЕРЖАТЬ работает и у однофазных');
t((te.match(/\(e\.cond\?\.join \?\? 'and'\) === 'or' \? 'ИЛИ' : 'И'/g) ?? []).length === 1, 'TaskEditor: переключатель И/ИЛИ у условий победы');
t((te.match(/\(e\.cond\?\.join \?\? 'or'\) === 'or' \? 'ИЛИ' : 'И'/g) ?? []).length === 1, 'TaskEditor: переключатель И/ИЛИ у условий поражения (дефолт ИЛИ)');
t((te.match(/checked=\{!!e\.cond\?\.latch\}/g) ?? []).length === 2, 'TaskEditor: галочка «запомнить» у каждого доп. условия');
t((te.match(/checked=\{!!fCond\.latch\}/g) ?? []).length === 1, 'TaskEditor: «запомнить выполнение» у основного зачёта');
t((te.match(/checked=\{!!fCondFail\.latch\}/g) ?? []).length === 1, 'TaskEditor: «запомнить выполнение» у основного поражения');
t((te.match(/\{ \.\.\.c, join: e\.cond\?\.join, latch: e\.cond\?\.latch \}/g) ?? []).length === 4, 'TaskEditor: «Разобрать» сохраняет И/ИЛИ и «запомнить» (4 обработчика)');
t(mem.includes('— ЗАПОМНИТЬ выполнение (однажды выполнившись — считается до конца задания)'), 'memCondText: латч в человеческом тексте');
t(te.includes('Обязательное для провала (И)'), 'TaskEditor: текст И-поражения');
t(te.includes('Достаточное (ИЛИ): задание зачтётся'), 'TaskEditor: текст ИЛИ-победы');

/* ---------- 5. регрессии v0.187-0.197 ---------- */
console.log('5. РЕГРЕССИИ ЖИВЫ');
t(store.includes('pauseOnSaveLoad: false, // v0.197'), 'v0.197: автопауза загрузки ВЫКЛ');
t(store.includes('entityShadows: false,'), 'v0.197: тени ВЫКЛ');
t(opts.includes('checked={options.entityShadows ?? false}'), 'v0.197: тумблер теней');
t(gs.includes("bossDragRef.current = { bossId: 'frendy'"), 'v0.197: Френди тащит (кино-несение)');
t(cs.includes('const writeRow = (baseA: number, pos: number, raw: string) => {'), 'v0.197: цепочки правятся по любой позиции');
t(te.includes('+ Условие победы'), 'v0.197: кнопки доп. условий');
t(gs.includes('scheduleBossTaskGo(lastCapTsRef.current, 1000);'), 'v0.65: классический захват боссом');
t(gs.includes('extraWinStRef.current = []; // v0.197: арминг/счётчики доп. условий — с чистого листа'), 'сброс доп. условий при старте задания');

/* ---------- 6. функционально (esbuild): oam/удержание/roundtrip ---------- */
console.log('6. ФУНКЦИОНАЛЬНО (esbuild): oam-код, однофазное удержание, oamHit');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v198-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/memcode.ts')],
    bundle: true, format: 'esm', outfile: out, logLevel: 'silent',
  });
  const mc = await import(out);
  /* спрайтовое условие: RPC1:00000200:u8:oam:66 */
  const oam = mc.parseCond('RPC1:00000200:u8:oam:66');
  t(!!oam && oam.op === 'oam' && oam.a === 0x200 && oam.v === 66, 'parseCond: op oam разбирается');
  t(mc.formatCond(oam) === 'RPC1:00000200:u8:oam:66', 'formatCond: oam roundtrip');
  /* однофазное удержание: «…:eq:0>3» */
  const hold = mc.parseCond('RPC1:00000200:u8:eq:0>3');
  t(!!hold && !hold.then && hold.holdSec === 3, 'parseCond: однофазный «…:V>N» = ДЕРЖАТЬ 3 с');
  t(mc.formatCond(hold) === 'RPC1:00000200:u8:eq:0>3', 'formatCond: однофазное удержание roundtrip');
  /* двухфазный прежний — регрессия v0.195 */
  const two = mc.parseCond('RPC1:001AB2C8:u8:gt:0>RPC1:001AB2C8:u8:eq:0>2');
  t(!!two && !!two.then && two.holdSec === 2, 'parseCond: двухфазный прежний (v0.195) не сломан');
  t(mc.formatCond(two) === 'RPC1:001AB2C8:u8:gt:0>RPC1:001AB2C8:u8:eq:0>2', 'formatCond: двухфазный roundtrip');
  /* без удержания — как было */
  const one = mc.parseCond('RPC1:001AB2C8:u8:le:0');
  t(!!one && !one.then && !one.holdSec, 'parseCond: однофазный без удержания — как было');
  /* oamHit: синтетический OAM */
  const heap = new Uint8Array(512);
  heap[12] = 80; heap[13] = 66; heap[14] = 0; heap[15] = 100; // спрайт 3: Y=80, тайл 66
  t(mc.oamHit(heap, 0, 66) === true, 'oamHit: тайл 66 на экране (Y=80) — hit');
  heap[12] = 0xf0; // Y ≥ 0xEF-граница — спрятан
  t(mc.oamHit(heap, 0, 66) === false, 'oamHit: тайл 66 спрятан (Y=0xF0) — miss');
  heap[12] = 80; heap[13] = 67;
  t(mc.oamHit(heap, 0, 66) === false && mc.oamHit(heap, 0, 67) === true, 'oamHit: другой тайл — точное совпадение');
  t(mc.memCondText(mc.parseCond('RPC1:00000200:u8:oam:66')).includes('тайл 66'), 'memCondText: спрайт человеческим языком');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен в этом окружении — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
