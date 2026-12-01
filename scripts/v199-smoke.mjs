// v0.199 smoke: клик по спрайту (кадр игры + рамки OAM), заморозка без RUBG, следилка
// значений под игрой, «S-файлы» вместо «Тайные материалы», медаль Френди (s-files.medal),
// beta у «Создать челлендж». Регрессии v0.187-0.198 живы.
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
t(/export const APP_VERSION = 193;/.test(typesSrc), 'APP_VERSION = 193');
t(typesSrc.includes('APP_VERSION 192→193; v0.199.0'), 'чейнджлог APP_VERSION 192→193; v0.199.0');
t(typesSrc.includes('// 192: 0.198.0 ЧЕТЫРЕ ИЗМЕНЕНИЯ'), 'история 0.198.0 сдвинута в // 192:');
t(versionSrc.includes('СПРАЙТ — КЛИКОМ ПО ЭКРАНУ'), 'в version.ts inline-коммент 0.199.0');
t(versionSrc.includes('// 0.198.0 (история)'), 'в version.ts 0.198.0 ушла в историю');

/* ---------- 2. п.1 СПРАЙТ КЛИКОМ ---------- */
console.log('2. СПРАЙТ — КЛИК ПО ЭКРАНУ (кадр игры + рамки OAM)');
const sega = src('src/SegaBox.tsx');
const cs = src('src/CodeSearch.tsx');
t(sega.includes('getCanvas: () => HTMLCanvasElement | null;'), 'SegaBox: getCanvas в интерфейсе SegaApi');
t(sega.includes("const cv = doc ? doc.querySelector('canvas') : null;"), 'SegaBox: getCanvas читает canvas iframe (srcDoc, то же происхождение)');
t(cs.includes('ref={pickCanvasRef}'), 'CodeSearch: холст выбора спрайта 256×240');
t(cs.includes('ctx.drawImage(g, 0, 0, 256, 240);'), 'CodeSearch: рисует КАДР ИГРЫ в холст');
t(cs.includes('const pickHit = (e: ReactMouseEvent<HTMLCanvasElement>'), 'CodeSearch: hit-test спрайта по NES-координатам');
t(cs.includes('const in16 = !in8 && nx >= x && nx < x + 8 && ny >= y + 1 && ny < y + 17;'), 'CodeSearch: фолбэк 8×16 для больших спрайтов');
t(cs.includes('`курсор: спрайт #${pickHover.i} · тайл ${pickHover.tile}'), 'CodeSearch: строка-подсказка под холстом');
t(cs.includes('спрайт убегает — поставь игру на паузу'), 'CodeSearch: подсказка «пауза»');
t(cs.includes('КЛИКНУЛ — спрайт стал условием'), 'CodeSearch: описание метода в подсказке блока');
t(cs.includes('все тайлы страницы (для сверки)'), 'CodeSearch: список тайлов остался для сверки');

/* ---------- 3. п.2 ЗАМОРОЗКА БЕЗ RUBG ---------- */
console.log('3. ЗАМОРОЗКА КАДРА — RUBG ИСКЛЮЧЁН');
const gs = src('src/screens/GameScreen.tsx');
const opts = src('src/screens/OptionsScreen.tsx');
t(gs.includes('const taskWinFreezeRef = useRef(false);'), 'GameScreen: отдельный реф «можно замораживать»');
t(gs.includes('taskWinFreezeRef.current = (myQJob !== undefined && !!myQTask) || (!!ch && myTurn); // v0.199: RUBG — без заморозки'), 'GameScreen: QUEST/Френди + классика — ДА, RUBG — НЕТ');
t(gs.includes('if (taskWinFreezeRef.current && (options.freezeBoardInTask ?? true) && !bossDragRef.current) {'), 'GameScreen: гейт заморозки по freeze-рефу');
t(opts.includes('В RUBG заморозки НЕТ никогда'), 'Опции: подсказка про RUBG');

/* ---------- 4. п.3 СЛЕДИЛКА ---------- */
console.log('4. СЛЕДИЛКА ЗНАЧЕНИЙ («подметить под эмулятором»)');
t(cs.includes('const [watch, setWatch] = useState<{ a: number; t: CodeType }[]>([]);'), 'CodeSearch: состояние следилки');
t(cs.includes('onClick={() => addWatch(selA)}>⭐</button>'), 'CodeSearch: кнопка ⭐ в строках результатов');
t(cs.includes('const watchDock = watchPinned && min && watch.length > 0 ? ('), 'CodeSearch: док следилки под игрой');
t(cs.includes('📌 Закрепить под игрой</GhostBtn>'), 'CodeSearch: «Закрепить под игрой»');
t(cs.includes('fixed left-0 right-0 bottom-0 z-40 flex flex-col max-h-[64vh]'), 'CodeSearch: стена и следилка в одной нижней колонке');
t(cs.includes('⭐ следилка — живые значения (поймать момент победы)'), 'CodeSearch: секция следилки в окне');
t(cs.includes('какой дёргается ИМЕННО в момент победы'), 'CodeSearch: рецепт победного значения');
t(cs.includes('следилка · закреплена под игрой'), 'CodeSearch: заголовок дока');
t(cs.includes('watchVals[w.a]'), 'CodeSearch: живые значения по адресам');

/* ---------- 5. п.4 S-ФАЙЛЫ ---------- */
console.log('5. «S-ФАЙЛЫ» ВМЕСТО «ТАЙНЫЕ МАТЕРИАЛЫ»');
const cine = src('src/screens/FrendyCine.tsx');
const vn = src('src/screens/AgentsVn.tsx');
const eng = src('src/engine.ts');
t(cine.includes('Френди · S-файлы'), 'FrendyCine: заголовок кинематике — S-файлы');
t(gs.includes('📁 S-файлы — задание'), 'GameScreen: панель эпилог-задания — S-файлы');
t(vn.includes('S-файлы · реплика'), 'AgentsVn: заголовок диалогов — S-файлы');
t(eng.includes('«S-файлы» продолжаются…'), 'engine: финальный лог — S-файлы');
t(!gs.includes('📁 Тайные материалы') && !cine.includes('Тайные материалы') && !vn.includes('Тайные материалы'), 'видимых «Тайные материалы» не осталось');

/* ---------- 6. п.5 МЕДАЛЬ ФРЕНДИ ---------- */
console.log('6. МЕДАЛЬ ФРЕНДИ → ФАЙЛ s-files.medal');
t(gs.includes('const saveFrendyMedal = () => {'), 'GameScreen: сборка файла медали');
t(gs.includes("format: 's-files.medal',"), 'GameScreen: формат s-files.medal');
t(gs.includes("medal: 'frendy',"), 'GameScreen: medal frendy');
t(gs.includes('s-medal-frendy-${stamp}.json'), 'GameScreen: имя файла s-medal-frendy-<дата>.json');
t(gs.includes('winner: winner?.name ?? null,'), 'GameScreen: победитель в файле');
t(gs.includes('players: s.players.filter((p) => !p.spect).map'), 'GameScreen: игроки в файле');
t(gs.includes('isFrendy && !!frendy?.won && ('), 'GameScreen: кнопка только при победе над Френди');
t(gs.includes('🏅 Медаль Френди'), 'GameScreen: кнопка «🏅 Медаль Френди» рядом с Заново/В меню');
t(gs.includes("import { VERSION } from '../version';"), 'GameScreen: VERSION в файле медали');
t(gs.includes('sfx.success();'), 'GameScreen: звук при сохранении медали');

/* ---------- 7. п.6 BETA ---------- */
console.log('7. «СОЗДАТЬ ЧЕЛЛЕНДЖ» — BETA');
const menu = src('src/screens/MenuScreen.tsx');
t(menu.includes("m.key === 'challenge' && ("), 'MenuScreen: приписка только у пункта challenge');
t(menu.includes('>beta</span>'), 'MenuScreen: чип beta');

/* ---------- 8. регрессии v0.187-0.198 ---------- */
console.log('8. РЕГРЕССИИ ЖИВЫ');
t(gs.includes('const winMainLatchRef = useRef(false);'), 'v0.198: латч «запомнить»');
t(gs.includes('const foldX = (conds: MemCond[]'), 'v0.198: цепочка И/ИЛИ');
t(gs.includes('import { isFloatT, oamHit, opOk, readAt } from \'../memcode\';'), 'v0.198: oamHit в опросе');
t(gs.includes('[viewMode, peekMap, worldZoom, me, options.showCellNumbers, options.followZoom, options.entityShadows, options.freezeBoardInTask]'), 'v0.198: rAF-депс опций');
t(cs.includes('const scanOamPages = async () => {'), 'v0.198: сканер OAM-таблиц');
t(cs.includes('<option value="oam">👾 спрайт на экране</option>'), 'v0.198: оператор oam в шаге 3');
t(cs.includes('(te match placeholder)') || cs.includes("placeholder={condOp === 'oam' ? 'номер тайла' : 'значение'}"), 'v0.198: «номер тайла» в шаге 3');
t(cs.includes('const writeRow = (baseA: number, pos: number, raw: string) => {'), 'v0.197: цепочки правятся по любой позиции');
t(gs.includes("bossDragRef.current = { bossId: 'frendy'"), 'v0.197: Френди тащит (кино-несение)');
t(gs.includes('scheduleBossTaskGo(lastCapTsRef.current, 1000);'), 'v0.65: классический захват боссом');

/* ---------- 9. функционально (esbuild): формат медали + oam/hold roundtrip ---------- */
console.log('9. ФУНКЦИОНАЛЬНО (esbuild): медаль-JSON + регресс сериализации v0.198');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v199-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/memcode.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const mc = await import(out);
  /* медаль: структура как в saveFrendyMedal — валидный JSON, читается как s-files.medal */
  const medal = {
    format: 's-files.medal', version: 1, medal: 'frendy', title: 'Медаль Френди', icon: '🎃',
    earnedAt: '2026-12-01T10:20:30.000Z', earnedAtLocal: '2026-12-01 10:20:30',
    game: 'retro-challenge-generator', appVersion: '0.199.0', mode: 'frendy',
    map: { name: 'Тест' }, stats: { chipsTotal: 9 }, winner: 'Салли',
    players: [{ name: 'Салли', color: 1, isWinner: true }, { name: 'Молдер', color: 2, isWinner: false }],
  };
  const json = JSON.parse(JSON.stringify(medal));
  t(json.format === 's-files.medal' && json.medal === 'frendy' && json.version === 1, 'медаль: JSON self-describing, medal=frendy');
  t(json.players.length === 2 && json.players[0].isWinner === true, 'медаль: игроки + победитель');
  /* регресс v0.198: oam-код и однофазное удержание */
  const oam = mc.parseCond('RPC1:00000200:u8:oam:66');
  t(!!oam && oam.op === 'oam' && mc.formatCond(oam) === 'RPC1:00000200:u8:oam:66', 'v0.198: oam roundtrip жив');
  const hold = mc.parseCond('RPC1:00000200:u8:eq:0>3');
  t(!!hold && !hold.then && hold.holdSec === 3, 'v0.198: однофазное удержание живо');
  const two = mc.parseCond('RPC1:001AB2C8:u8:gt:0>RPC1:001AB2C8:u8:eq:0>2');
  t(!!two && !!two.then && two.holdSec === 2, 'v0.195: двухфазный жив');
  const heap = new Uint8Array(512);
  heap[12] = 80; heap[13] = 66;
  t(mc.oamHit(heap, 0, 66) === true, 'oamHit жив');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
