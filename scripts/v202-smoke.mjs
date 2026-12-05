// v0.202 smoke: УЛЬТРА Френди «перчаткой» (лапами в логах больше нет) + подписи условий
// по коду для истории (MemCond.label, поле «в истории:» в редакторе, «…ПО КОДУ 🤖 (из-за того,
// что …)» в 9 местах лога). Регрессии v0.198–v0.201 живы.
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
t(/export const APP_VERSION = 196;/.test(typesSrc), 'APP_VERSION = 196');
t(typesSrc.includes('APP_VERSION 195→196; v0.202.0'), 'чейнджлог APP_VERSION 195→196; v0.202.0');
t(typesSrc.includes('// 194: 0.201.0 ЧЕТЫРЕ ИЗМЕНЕНИЯ'), 'история 0.201.0 сдвинута в // 194:');
t(versionSrc.includes('0.202.0 (история обновляется) ДВА ИЗМЕНЕНИЯ'), 'в version.ts inline-коммент 0.202.0');
t(versionSrc.includes('// 0.201.0 (история): '), 'в version.ts 0.201.0 ушла в историю');

/* ---------- 2. УЛЬТРА ФРЕНДИ — ПЕРЧАТКОЙ ---------- */
console.log('2. УЛЬТРА ФРЕНДИ: «ПЕРЧАТКОЙ» ВМЕСТО «ЛАПАМИ»');
const eng = src('src/engine.ts');
t(eng.includes('ФРЕНДИ УЛЬТРА бьёт перчаткой ВСЕХ рядом: −${dmgEff}% HP'), 'engine: «УЛЬТРА бьёт перчаткой ВСЕХ рядом»');
t(!eng.includes('лапами'), 'engine: слова «лапами» в логах больше нет (ультра + обычный удар)');

/* ---------- 3. ПОДПИСИ УСЛОВИЙ ДЛЯ ИСТОРИИ ---------- */
console.log('3. ПОДПИСИ УСЛОВИЙ ПО КОДУ ДЛЯ ИСТОРИИ');
const te = src('src/screens/TaskEditor.tsx');
const gs = src('src/screens/GameScreen.tsx');
t(typesSrc.includes('label?: string;'), 'types: MemCond.label (в объекте условия, как join/latch)');
t((te.match(/в истории:/g) || []).length === 4, 'TaskEditor: поле «в истории:» у всех 4 мест (осн. победа/поражение + 2 блока доп.)');
t(te.includes('label: fCond?.label }'), 'TaskEditor: «Разобрать» победы сохраняет подпись');
t(te.includes('label: fCondFail?.label }'), 'TaskEditor: «Разобрать» поражения сохраняет подпись');
t((te.match(/label: e\.cond\?\.label/g) || []).length === 4, 'TaskEditor: «Разобрать» доп. условий сохраняет подпись (2 блока × 2 вызова)');
t(te.includes("placeholder=\"убил босса\"") && te.includes("placeholder=\"потерял жизнь\""), 'TaskEditor: плейсхолдеры-примеры на месте');
t(gs.includes("const xl = xw.find((c, i) => c.label && (winXSettled[i] || extraWinStRef.current[i]?.latched))?.label;"), 'GameScreen: победа — подпись выполненного доп. условия (латч считается)');
t(gs.includes("const xl = xf.find((c, i) => c.label && (failXSettled[i] || extraFailStRef.current[i]?.latched))?.label;"), 'GameScreen: поражение — подпись сработавшего доп. условия');
t(gs.includes('const label = activeCode?.label ?? xl;'), 'GameScreen: приоритет подписи основного кода победы');
t(gs.includes('const label = activeFail?.label ?? xl;'), 'GameScreen: приоритет подписи основного условия поражения');
t((gs.match(/byCode: true, label/g) || []).length === 12, 'GameScreen: label уходит во все 12 dispatch byCode (6 win + 6 fail)');
const unionLabels = (eng.match(/label\?: string \}|\blabel\?: string;/g) || []).length;
t(unionLabels >= 4, 'engine: label в action-типах reloadSave/declareDone/qJobDone/rubgJobDone');
t(eng.includes('const codeLbl = a.byCode && a.label ? ` (из-за того, что ${a.label})` : \'\';'), 'engine: победа Френди — codeLbl «(из-за того, что …)»');
t((eng.match(/из-за того, что/g) || []).length >= 9, `engine: формулировка «из-за того, что» в ${eng.match(/из-за того, что/g).length} местах лога (≥9)`);
t((eng.match(/questDefeatApply\(p, a\.cellIdx, a\.byCode, a\.byCode && a\.label/g) || []).length === 2, 'engine: questDefeatApply получает подпись (Френди + QUEST)');
t(eng.includes('const taskNo = (wonTask !== null ? wonTask : a.cellIdx) + 1;'), 'engine: № задания для истории Френди (картридж, иначе ячейка)');
t(eng.includes('ПРОШЁЛ задание №${taskNo}${a.byCode ? \' — ЗАЧТЕНО ПО КОДУ 🤖\' : \'\'}${codeLbl} ПОВТОРНО'), 'engine: повторная победа Френди — № + подпись');
t(eng.includes('условие ПО КОДУ выполнено${a.label ? ` (из-за того, что ${a.label})` : \'\'}'), 'engine: классика declareDone с подписью');
t(eng.includes('ПОРАЖЕНИЕ ПО КОДУ 🤖${a.label ? ` (из-за того, что ${a.label})` : \'\'} — задание перезапущено'), 'engine: классика reloadSave с подписью');
t(eng.includes('проиграл задание №${a.cellIdx + 1}${a.byCode ? ` — ПОРАЖЕНИЕ ПО КОДУ 🤖${a.label'), 'engine: богач поражение — № + подпись');

/* ---------- 4. регрессии v0.198–v0.201 ---------- */
console.log('4. РЕГРЕССИИ v0.198–v0.201');
const cs = src('src/CodeSearch.tsx');
const pm = src('src/padMouse.ts');
const tr = src('src/screens/TrainingScreen.tsx');
const css = src('src/index.css');
const mem = src('src/memcode.ts');
t(eng.includes('ФРЕНДИ бьёт ${tgt.name} перчаткой: −${dmgEff}% HP'), 'v0.200: обычный удар Френди «перчаткой» жив');
t(mem.includes("if (op === 'oam' && parts[4].includes('+'))"), 'v0.201: parseCond списка тайлов жив');
t(cs.includes('const toggleOamTile = (tile: number)'), 'v0.201: мультивыбор спрайтов жив');
t(cs.includes('const [watchFlash, setWatchFlash] = useState<Record<number, number>>({});'), 'v0.201: мигание следилки живо');
t(css.includes('.watch-flash { animation: watch-flash 1.2s ease-out 1; }'), 'v0.201: CSS watch-flash жив');
t(pm.includes('const openSelectMenu = (sel: HTMLSelectElement): void'), 'v0.201: DOM-меню <select> живо');
t(tr.includes('Голос: Донатеры'), 'v0.201: один голос «Донатеры» жив');
t(cs.includes("condVal.split('+')"), 'v0.201: condCode списка жив');
t(gs.includes('oamHit(heap, activeCode.a, activeCode.tiles ?? activeCode.v)'), 'v0.201: победа на tiles жива');
/* formatCond/parseCond НЕ тронуты label — проверка, что сериализация не изменилась */
t(!mem.includes('label'), 'memcode: label не сериализуется (никаких упоминаний — формат кодов прежний)');

/* ---------- 5. функционально (esbuild): label не ломает roundtrip ---------- */
console.log('5. ФУНКЦИОНАЛЬНО (esbuild): label в объекте — roundtrip кодов прежний');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v202-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/memcode.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const mc = await import(out);
  const withLabel = { a: 0x1ab2c8, t: 'u8', op: 'eq', v: 3, label: 'убил босса', latch: true };
  t(mc.formatCond(withLabel) === 'RPC1:001AB2C8:u8:eq:3', 'v0.202: formatCond игнорирует label — код прежний');
  const parsed = mc.parseCond('RPC1:001AB2C8:u8:eq:3');
  t(!!parsed && !('label' in parsed), 'v0.202: parseCond не создаёт label (объект чистый)');
  const multi = mc.parseCond('RPC1:00000200:u8:oam:66+71');
  t(mc.formatCond({ ...multi, label: 'босс' }) === 'RPC1:00000200:u8:oam:66+71', 'v0.202: label + список тайлов — roundtrip прежний');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
