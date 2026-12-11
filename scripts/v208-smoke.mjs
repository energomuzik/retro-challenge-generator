// v0.208 smoke: номер версии, авто-сброс несовместимого сейва (краш ядра + френди-цикл),
// порталы (скрытый/всем/двусторонний) вместо путаницы с телепортами.
import { readFileSync } from 'fs';
import path from 'path';

const ROOT = process.env.RCG_ROOT || '/tmp/my-project/rcg';
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

/* ---------- 1. версии ---------- */
console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 202;/.test(typesSrc), 'APP_VERSION = 202');
t(typesSrc.includes('APP_VERSION 201→202; v0.208.0'), 'чейнджлог APP_VERSION 201→202; v0.208.0');
t(typesSrc.includes('// 200: 0.207.0'), 'история 0.207.0 сдвинута в // 200:');
t(versionSrc.includes('export const VERSION = `0.${APP_VERSION + 6}.0`;'), 'п.1: формула номера ВЕРНУТА к + 6 (0.208.0 при 202)');
t(/export const VERSION = `0\.\$\{APP_VERSION \+ 6\}\.0`;/.test(versionSrc.split('\n').find((l) => l.startsWith('export const VERSION')) || ''), 'п.1: в СТРОКЕ КОДА формулы + 7 нет');
t(versionSrc.includes('0.208.0 (история обновляется) ИСПРАВЛЕНИЯ ПО ОТЗЫВУ НА v0.207'), 'version.ts inline 0.208.0');
t(versionSrc.includes('// 0.207.0 (история): '), 'в version.ts 0.207.0 ушла в историю');

/* ---------- 2. п.2/п.4: сброс несовместимого сейва ---------- */
console.log('2. НЕСОВМЕСТИМЫЙ СЕЙВ → АВТО-СТАРТ С НАЧАЛА');
const sb = src('src/SegaBox.tsx');
t(sb.includes('const stateDroppedRef = useRef(false);'), 'SegaBox: stateDroppedRef');
t(sb.includes('else if ((d.wasm ?? 0) === 1 && bootStateRef.current && !stateDroppedRef.current)'), 'второй wasm-краш с впечённым сейвом → отдельная ветка');
t(sb.includes('bootStateRef.current = null;'), 'сейв сбрасывается');
t(sb.includes('Сохранение несовместимо с ядром эмулятора — игра перезапущена С НАЧАЛА'), 'тост о сбросе');
t(sb.includes('onSaveDroppedRef.current?.();'), 'колбэк родителю onSaveDropped');
t(sb.includes('onSaveDropped?: () => void;'), 'пропс onSaveDropped в SegaBox');
const gs = src('src/screens/GameScreen.tsx');
t(gs.includes('onSaveDropped={() => setQSaveState(null)}'), 'q-окно: сейв считается отсутствующим (баннер + гейт v0.190)');
t(gs.includes('onSaveDropped={() => setSaveState(null)}'), 'челлендж-окно: то же');
t(gs.includes('onSaveDropped={() => setRSaveState(null)}'), 'РУБГ-окно: то же');
t(gs.includes('myQTask?.saveId && !qSaveState && qRomBuf'), 'баннер «СОХРАНЕНИЕ…» включается сбросом');
t(gs.includes('if ((qCode || qCodeF) && myQTask?.saveId && !qSaveState) return;'), 'гейт кодовых условий жив');

/* ---------- 3. п.3: ПОРТАЛЫ ---------- */
console.log('3. ПОРТАЛЫ: СКРЫТЫЙ / ВСЕМ / ДВУСТОРОННИЙ');
t(typesSrc.includes('hide?: boolean;      // СКРЫТЫЙ портал') && typesSrc.includes('twoWay?: boolean;    // ДВУСТОРОННИЙ'), 'PortalZone: hide/revealAll/twoWay');
t(typesSrc.includes("portalSeen?: Record<string, number>;") && typesSrc.includes('portalSeenMe?: Record<string, Record<string, number>>;'), 'сессия: portalSeen/portalSeenMe');
const eng = src('src/engine.ts');
t(eng.includes('pz?: string } // JOURNEY'), 'journeyMove несёт pz (id портала)');
t(eng.includes('if (a.tp && a.pz) {'), 'движок: отметка обнаружения при прыжке через портал');
t(eng.includes('обнаружен СКРЫТЫЙ ПОРТАЛ — теперь его видят ВСЕ'), 'лог обнаружения всем');
t(eng.includes('base.portalSeen = base.portalSeen ?? {};'), 'инициализация в сессии');
t(gs.includes('self.tp = true; self.pz = pzl.id;'), 'клиент: прыжок помечает id портала');
t(gs.includes('pz: self.pz });'), 'journeyMove уходит с pz');
t(gs.includes('self.tp = false; self.pz = undefined;'), 'pz сбрасывается после отправки');
t(gs.includes('if (pz.twoWay) self.pinside.add(`ret:${pz.id}`);'), 'двусторонний: после А→Б обратный триггер «уже внутри»');
t(gs.includes('doJump(pz.x + pz.w / 2, pz.y + pz.h / 2, pz);'), 'двусторонний: возврат в ЦЕНТР зоны входа');
t(gs.includes('const retR = CELL * 0.55;'), 'радиус обратного триггера');
t(gs.includes('portalVisible: (q) => !q.hide || !!sess.portalSeen?.[q.id] || !!sess.portalSeenMe?.[me]?.[q.id],'), 'игра: колбэк видимости порталов в drawBoard');
const rd = src('src/render.ts');
t(rd.includes("portalVisible?: (pz: PortalZone) => boolean;"), 'BoardDrawOpts.portalVisible');
t(rd.includes('if (!pSeen && !pAuthor) continue;'), 'в игре скрытый портал НЕ рисуется до обнаружения');
t(rd.includes("ctx.fillText('СКРЫТ', pz.x + pz.w / 2, pz.y + 11);"), 'в редакторе скрытый портал подписан «СКРЫТ»');
const meEd = src('src/screens/MapEditor.tsx');
t(meEd.includes('🔒 Скрытый портал — в игре НЕ ВИДЕН, пока им не воспользовались'), 'редактор: чекбокс скрытого');
t(meEd.includes('👁 обнаружить ВСЕМ игрокам при использовании'), 'редактор: чекбокс обнаружения всем');
t(meEd.includes('⇄ Двусторонний — из точки перехода можно вернуться в центр зоны'), 'редактор: чекбокс двустороннего');
t(meEd.includes("updPortal(selPortal, { twoWay: ev.target.checked || undefined })"), 'редактор: twoWay пишется в портал');
t(meEd.includes('pz.hide ? \' 🔒СКРЫТ\' : \'\''), 'подпись портала в редакторе: СКРЫТ');
t(meEd.includes("ctx.fillText('⇄ ОБРАТНО', pz.tx!, pz.ty!"), 'у точки двустороннего — «⇄ ОБРАТНО»');
t(meEd.includes('выбранного портала три переключателя'), 'подсказка панели обновлена');

/* ---------- 4. регрессии v0.205–v0.207 ---------- */
console.log('4. РЕГРЕССИИ');
t(eng.includes("case 'qReady': {") && eng.includes('const qReadyCleanup = (cellIdx: number)'), 'v0.207: «Готов к игре» жива');
t(gs.includes('const bogachAutoRestart = () => {'), 'v0.207: автоперезапуск по коду жива');
t(gs.includes('{Ic.rotate(13)} Перезапуск задания{isBogach ? \' · 1 \' : \'\'}{isBogach && <Coin size={10} />}'), 'v0.207: надпись «Перезапуск задания · 1 Coin» жива');
t(gs.includes('{Ic.play(16)} Готов к игре'), 'v0.207: кнопка «Готов к игре» жива');
t(gs.includes('const failSfx = () => { if (isFrendy) sfx.shock(); else sfx.fail(); };'), 'v0.207: ток только во frendy жив');
t(sb.includes("(chaosJson.includes('\"dendy\"') && core === 'nes'"), 'v0.207: Dendy до загрузки жив');
t(rd.includes('if (o && o.hop === i && o.hopBack) return j;'), 'v0.207: двусторонние стрелки живы');
t((src('src/screens/TaskEditor.tsx').match(/узор: \{e\.cond\.spots\.length\} клеток/g) || []).length === 2, 'v0.206: узор в редакторе ×2');

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
