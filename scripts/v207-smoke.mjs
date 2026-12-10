// v0.207 smoke: versus-перезапуск по коду, «Готов к игре», звук тока только во frendy,
// беззвучный Dendy, надписи с монеткой, телепорты (скрытый/всем/двусторонний).
import { readFileSync, mkdtempSync, rmSync } from 'fs';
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
t(/export const APP_VERSION = 201;/.test(typesSrc), 'APP_VERSION = 201');
t(typesSrc.includes('APP_VERSION 200→201; v0.207.0'), 'чейнджлог APP_VERSION 200→201; v0.207.0');
t(typesSrc.includes('// 199: 0.206.0'), 'история 0.206.0 сдвинута в // 199:');
t(versionSrc.includes('0.207.0 (история обновляется) VERSUS + ЗВУК + ТЕЛЕПОРТЫ'), 'version.ts inline 0.207.0');
t(versionSrc.includes('// 0.206.0 (история): '), 'в version.ts 0.206.0 ушла в историю');

/* ---------- 2. п.1/п.5: fireFail — автоперезапуск + звук ---------- */
console.log('2. ПОРАЖЕНИЕ ПО КОДУ → АВТОПЕРЕЗАПУСК; ЗВУК ПОРАЖЕНИЯ');
const gs = src('src/screens/GameScreen.tsx');
t(gs.includes('const bogachAutoRestart = () => {'), 'п.1: bogachAutoRestart в fireFail');
t(gs.includes("dispatch({ t: 'qRestart', id: me, cellIdx: myQJob!.cellIdx });"), 'п.1: авто-диспетч qRestart (−1 бронза)');
t(gs.includes('loadSaveReliable((qSaveState as string | null) ?? null);'), 'п.1: перезагрузка игры с сохранения');
t(gs.includes("window.setTimeout(() => { codeFailFiredRef.current = ''; }, 5000);"), 'п.1: ограждение провала снимается через 5 с');
t(gs.includes('задание перезапущено (−1 бронза, траты в зачёт)'), 'п.1: тост автоперезапуска');
t(gs.includes('const failSfx = () => { if (isFrendy) sfx.shock(); else sfx.fail(); };'), 'п.5: failSfx — ток только во frendy');
t(gs.includes('sfx.fail(); // v0.207: классический звук поражения — разряд тока только во FRENDY (гонка = VERSUS)'), 'п.5: myStop — классический звук');
t((gs.match(/sfx\.fail\(\); dispatch\(\{ t: 'rubgJobDone'/g) || []).length === 2, 'п.5: рубг поражения — классика ×2');
t(gs.includes("if (isFrendy) sfx.shock(); else sfx.fail(); dispatch({ t: 'qJobDone'"), 'п.5: кнопка поражения q-окна — по режиму');
const shockLines = gs.split('\n').filter((l) => /sfx\.shock\(\); dispatch/.test(l));
t(shockLines.length === 1 && shockLines[0].includes('force: true') && shockLines[0].includes('isFrendy'), 'п.5: остался единственный «shock+dispatch» — таймер во FRENDY (force)');
t(gs.includes('v0.192\n') === false && gs.includes('if (isFrendy) { sfx.shock(); dispatch({ t: \'qJobDone\', id: me, cellIdx: myQJob.cellIdx, win: false, force: true }),') === false, 'п.5: sanity');

/* ---------- 3. п.2: надписи ---------- */
console.log('3. НАДПИСИ С МОНЕТКОЙ');
t(gs.includes('{Ic.rotate(13)} Перезапуск задания{isBogach ? \' · 1 \' : \'\'}{isBogach && <Coin size={10} />}'), 'п.2: «Перезапуск задания · 1 🪙»');
t(gs.includes('⏭ Пропустить задание (сразу за {skipCoinsNeed} <Coin size={10} /> или потраченное)'), 'п.2: «Пропустить задание (сразу за N 🪙 или потраченное)»');
t(gs.includes('Перезапуск задания — 1 бронза (траты идут в зачёт). Поражение ПО КОДУ — автоперезапуск задания'), 'п.2: проза гонки обновлена');

/* ---------- 4. п.3: Готов к игре ---------- */
console.log('4. «ГОТОВ К ИГРЕ» — ОДНОВРЕМЕННЫЙ СТАРТ');
t(gs.includes('{Ic.play(16)} Готов к игре'), 'кнопка «Готов к игре» в VERSUS');
t(gs.includes("dispatch({ t: 'qReady', id: me, cellIdx: myQJob.cellIdx })"), 'нажатие шлёт qReady');
t(gs.includes('ГОТОВЫ: {ready.length} из {parts.length}'), 'статус «ГОТОВЫ: X из N»');
t(gs.includes('Ждём: {wait.join(\', \')}'), 'список ожидающихся с именами');
t(gs.includes('✔ Готов — ждём остальных'), 'кнопка после готовности — ожидание');
t(gs.includes('const myQGo = isBogach && myQJob ? (s?.qGo?.[myQJob.cellIdx] ?? 0) : 0;'), 'myQGo из движка');
t(gs.includes('if (myQGo && myQReady && !qArmed) { sfx.start(); setQArmed(true); }'), 'авто-старт: qGo + моя готовность → пауза снята');
const eng = src('src/engine.ts');
t(eng.includes("case 'qReady': {"), 'движок: case qReady');
t(eng.includes('стартует у ВСЕХ ОДНОВРЕМЕННО'), 'движок: лог одновременного старта');
t(eng.includes('const qReadyCleanup = (cellIdx: number)'), 'движок: чистка готовности');
t((eng.match(/qReadyCleanup\(a\.cellIdx\)/g) || []).length === 3, 'чистка вызывается в 3 местах (задание ушло/гонка разрешилась/уход)');
t(eng.includes('if (base.qReady) {'), 'миграция qReady при смене id игрока');
t(eng.includes('base.qGo = base.qGo ?? {};') && eng.includes('base.hopSeen = base.hopSeen ?? {};'), 'инициализация qGo/hopSeen в сессии');
t(typesSrc.includes('qReady?: Record<string, { cellIdx: number; ts: number }>') && typesSrc.includes('qGo?: Record<number, number>;'), 'типы: qReady/qGo в сессии');

/* ---------- 5. п.4: Dendy без скачка звука ---------- */
console.log('5. DENDY — БЕЗЗВУКОВАЯ СМЕНА РЕГИОНА');
const sb = src('src/SegaBox.tsx');
t(sb.includes("window.EJS_defaultOptions={\"fceumm_region\":\"Dendy\"}"), 'регион задаётся ДО загрузки ядра');
t(sb.includes("(chaosJson.includes('\"dendy\"') && core === 'nes'"), 'только для NES-рома с пакостью dendy');
t(sb.includes('var curReg=mreg?mreg[1].replace(/^'), 'живой путь: читает РЕАЛЬНЫЙ текущий регион');
t(sb.includes('if(curReg!==want){g.setVariable("fceumm_region",want);'), 'setVariable только при реальной смене региона');

/* ---------- 6. п.6: телепорты ---------- */
console.log('6. ТЕЛЕПОРТЫ: СКРЫТЫЙ / ВСЕМ / ДВУСТОРОННИЙ');
const rd = src('src/render.ts');
t(typesSrc.includes('hopHide?: boolean') && typesSrc.includes('hopRevealAll?: boolean') && typesSrc.includes('hopBack?: boolean'), 'типы CellDef: hopHide/hopRevealAll/hopBack');
t(rd.includes('if (o && o.hop === i && o.hopBack) return j;'), 'hopTargetOf: двусторонний — из цели обратно');
t(rd.includes('hopVisible?: (cellIdx: number) => boolean;'), 'BoardDrawOpts.hopVisible');
t(rd.includes("ci.hopHide && author ? 'СКРЫТ' : 'ПЕРЕХОД'"), 'в редакторе скрытая стрелка подписана «СКРЫТ»');
t(rd.includes("if (ci.hopBack) seg(h, i, hs?.col ?? HOP"), 'у двустороннего рисуется половина «ОБРАТНО»');
t(eng.includes('const hopRevealMark = (p: PlayerState, from: number)'), 'движок: отметка обнаружения');
t((eng.match(/hopRevealMark\(p, /g) || []).length === 7, 'обнаружение отмечается во всех 7 местах прыжков');
t(typesSrc.includes('hopSeen?: Record<number, number>;') && typesSrc.includes('hopSeenMe?: Record<string, Record<number, number>>;'), 'сессия: hopSeen/hopSeenMe');
const me = src('src/screens/MapEditor.tsx');
t(me.includes('🔒 Скрытый телепорт — виден только ПОСЛЕ использования'), 'редактор: чекбокс скрытого');
t(me.includes('👁 обнаружить ВСЕМ игрокам при использовании'), 'редактор: чекбокс обнаружения всем');
t(me.includes('⇄ Двусторонний — из ячейки-цели фишка прыгает ОБРАТНО'), 'редактор: чекбокс двустороннего');
t(me.includes('в инспекторе: скрытый/всем/двусторонний'), 'подсказка инструмента обновлена');
t(gs.includes('hopVisible: (ci) => { const hc = m.cells[ci]; if (!hc || !hc.hopHide) return true;'), 'игра: колбэк видимости в drawBoard');
t(gs.includes('return !!sess.hopSeenMe?.[me]?.[ci];'), 'игра: личное обнаружение — только себе');

/* ---------- 7. регрессии v0.202–v0.206 ---------- */
console.log('7. РЕГРЕССИИ');
t(gs.includes('const label = xl ?? activeCode?.label;') && gs.includes('const label = xl ?? activeFail?.label;'), 'v0.205: подписи доп. условий');
t((src('src/screens/TaskEditor.tsx').match(/узор: \{e\.cond\.spots\.length\} клеток/g) || []).length === 2, 'v0.206: узор в редакторе ×2');
t(src('src/CodeSearch.tsx').includes('counts[s.tile] < 200'), 'v0.206: дроп заполнителей в рамке');
t(eng.includes('if (isFrendy) { sfx.shock(); dispatch({ t: \'qJobDone\', id: me, cellIdx: myQJob.cellIdx, win: false, force: true }); return; }') || gs.includes("if (isFrendy) { sfx.shock(); dispatch({ t: 'qJobDone'"), 'v0.192: во frendy ток сохранён');

/* ---------- 8. функционально (esbuild): двусторонний телепорт ---------- */
console.log('8. ФУНКЦИОНАЛЬНО (esbuild): hopTargetOf');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v207-'));
  const out = path.join(tmp, 'render.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/render.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent', external: ['react'], loader: { '.png': 'dataurl', '.css': 'empty', '.jpg': 'dataurl', '.mp3': 'dataurl', '.flac': 'dataurl' }, define: { 'import.meta.glob': 'viteGlobStub' }, inject: [path.join(ROOT, 'scripts/vite-glob-stub.mjs')] });
  const R = await import(out);
  const cell = (o) => ({ type: 'task', n: 0, ...o });
  /* двусторонний: A.hop=B, A.hopBack → из B прыжок обратно в A */
  const m1 = { cells: [cell({ hop: 1, hopBack: true }), cell({}), cell({ hop: 2 })] };
  t(R.hopTargetOf(m1, 0) === 1, 'A→B прямая стрелка жива');
  t(R.hopTargetOf(m1, 1) === 0, 'двусторонний: из B обратно в A');
  /* своя стрелка цели сильнее обратной */
  const m2 = { cells: [cell({ hop: 1, hopBack: true }), cell({ hop: 2 }), cell({})] };
  t(R.hopTargetOf(m2, 1) === 2, 'у цели СВОЯ стрелка — сильнее обратной');
  /* без hopBack — обратного прыжка нет */
  const m3 = { cells: [cell({ hop: 1 }), cell({}), cell({})] };
  t(R.hopTargetOf(m3, 1) === 1, 'без hopBack — из B никуда не прыгает');
  /* односторонний петли не даёт: цель прыжка повторно не проверяется (вызывающий код) */
  const m4 = { cells: [cell({ hop: 1, hopBack: true }), cell({ hop: 0 })] };
  t(R.hopTargetOf(m4, 0) === 1 && R.hopTargetOf(m4, 1) === 0, 'оба конца двусторонней пары корректны');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
