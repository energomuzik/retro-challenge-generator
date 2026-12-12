// v0.209 smoke: френди-цикл (busy+catch), подбор сборки ядра под сейв, отказ от чистки кэша,
// romId-гейт, стек-отпечаток, двусторонний портал у точки возврата, версии.
import { readFileSync } from 'fs';
import path from 'path';

const ROOT = process.env.RCG_ROOT || '/tmp/my-project/rcg';
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 203;/.test(typesSrc), 'APP_VERSION = 203');
t(typesSrc.includes('APP_VERSION 202→203; v0.209.0'), 'чейнджлог APP_VERSION 202→203; v0.209.0');
t(typesSrc.includes('// 200: 0.208.0'), 'история 0.208.0 сдвинута в // 200:');
t(/export const VERSION = `0\.\$\{APP_VERSION \+ 6\}\.0`;/.test(versionSrc.split('\n').find((l) => l.startsWith('export const VERSION')) || ''), 'формула номера + 6 (0.209.0 при 203)');
t(versionSrc.includes('0.209.0 (история обновляется) ТРИ ПРАВКИ ПО ОТЗЫВУ НА v0.208'), 'version.ts inline 0.209.0');

console.log('2. ФРЕНДИ-ЦИКЛ ПОИМКИ');
const eng = src('src/engine.ts');
t(eng.includes('|| !!s.frendyCatch?.[pid];'), 'busy() включает маркер перетаскивания');
t(eng.includes('&& !s.frendyCatch?.[tgt.id] && b.holdMs >= FRENDY_CATCH_HOLD'), 'повторная ловля тащимого запрещена в catch');
t(eng.includes('ФРЕНДИ-ЦИКЛ ПОЧИНЕН'), 'комментарий корня бага');

console.log('3. ПОДБОР СБОРКИ ЯДРА ПОД СОХРАНЕНИЕ');
const sb = src('src/SegaBox.tsx');
t(sb.includes('const coreVariantRef = useRef(0);'), 'coreVariantRef (0 авто / 1 legacy / 2 современная)');
t(sb.includes('&& coreVariantRef.current === 0)'), 'краш1 → пробуем legacy');
t(sb.includes('&& coreVariantRef.current === 1)'), 'краш2 → пробуем современную');
t(sb.includes('coreVariantRef.current = 0;') && sb.includes('Сохранение повреждено или от другой игры'), 'краш3 → сброс сейва');
t(sb.includes('window.EJS_forceLegacyCore=${coreVariant === 1 ? \'true\' : coreVariant === 2 ? \'false\' : \'undefined\'};'), 'buildHtml: инъекция EJS_forceLegacyCore');
t(sb.includes('coreVariant: number): string {'), 'buildHtml: параметр coreVariant');
const emin = src('public/emulatorjs/data/emulator.min.js');
const esrc = src('public/emulatorjs/data/src/emulator.js');
t(emin.includes('window.EJS_forceLegacyCore===true?"-legacy":window.EJS_forceLegacyCore===false?"":'), 'emulator.min.js: выбор сборки управляем');
t(esrc.includes('window.EJS_forceLegacyCore === true ? "-legacy" :'), 'src/emulator.js: то же');
t(sb.includes('wasmFixRef.current = true;\n          coreVariantRef.current = 1;') || sb.includes('coreVariantRef.current = 1;'), 'чистка кэша при сейве заменена подбором');
const wipeCount = (sb.match(/await wipeEmulatorCache\(\);/g) || []).length;
t(wipeCount === 2, `чистка кэша осталась только в краш3-сбросе и без-сейв-ветке (${wipeCount})`);
t(sb.includes('msg:(s+" "+fp).slice(0,280)'), 'ejs-fatal несёт стек-отпечаток');
t(sb.includes('showErr((wasm?"ЯДРО ЭМУЛЯТОРА ПОВРЕЖДЕНО: ":"Ошибка эмулятора: ")+m+(fp?" | "+fp:""))'), 'стек виден на экране ошибки');
t(sb.includes('ejs-fatal: сейв сброшен после трёх крашей'), 'отпечаток в консоли при сбросе');

console.log('4. СЕЙВ ОТ ЧУЖОГО РОМА');
const gs = src('src/screens/GameScreen.tsx');
t(gs.includes("if (full?.romId && full.romId !== romId) return null;"), 'taskSaveFetch: чужой ром → сейв не грузится');
t(gs.includes('СОХРАНЕНИЕ ЗАДАНИЯ НЕ НАЙДЕНО ИЛИ ОНО ОТ ДРУГОГО РОМА'), 'баннер объясняет и чужой ром');
t(gs.includes('if ((qCode || qCodeF) && myQTask?.saveId && !qSaveState) return;'), 'гейт кодовых условий жив');

console.log('5. ДВУСТОРОННИЙ ПОРТАЛ У ТОЧКИ ВОЗВРАТА');
const rd = src('src/render.ts');
t(rd.includes('ДВУСТОРОННИЙ ПОРТАЛ (заказчик: «в двухсторонних порталах надо рисовать портал'), 'render: второй портал у точки');
t(rd.includes('ctx.arc(pz.tx, pz.ty, 22, 0, Math.PI * 2);'), 'круг зоны возврата рисуется');
t(rd.includes('pSeen || pAuthor'), 'видимость как у самого портала');
const meEd = src('src/screens/MapEditor.tsx');
t(meEd.includes('⇄ ОБРАТНО'), 'редактор: метка «⇄ ОБРАТНО» жива');

console.log('6. РЕГРЕССИИ v0.206–v0.208');
t(eng.includes("case 'qReady': {"), 'v0.207: «Готов к игре» жива');
t(gs.includes('const bogachAutoRestart = () => {'), 'v0.207: автоперезапуск по коду жива');
t(sb.includes('else if ((d.wasm ?? 0) === 1 && bootStateRef.current && !stateDroppedRef.current)'), 'v0.208: ветка сброса сейва жива (краш3)');
t(gs.includes('portalVisible: (q) => !q.hide || !!sess.portalSeen?.[q.id] || !!sess.portalSeenMe?.[me]?.[q.id],'), 'v0.208: скрытые порталы живы');
t(meEd.includes('🔒 Скрытый портал — в игре НЕ ВИДЕН, пока им не воспользовались'), 'v0.208: чекбоксы портала живы');
t(eng.includes('if (a.tp && a.pz) {'), 'v0.208: обнаружение скрытого портала живо');
t((src('src/screens/TaskEditor.tsx').match(/узор: \{e\.cond\.spots\.length\} клеток/g) || []).length === 2, 'v0.206: узор в редакторе ×2');
const coresDir = path.join(ROOT, 'public/emulatorjs/data/cores');
t(src('public/emulatorjs/data/cores/reports/fceumm.json').includes('"core": "fceumm"') && (src('src/SegaBox.tsx').includes("emulatorjs/data")), 'бандл ядер на месте (fceumm-отчёт)');

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
