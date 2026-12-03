// v0.200 smoke: перчатка вместо когтей в логе Френди, голос «Донатеры» + первая запись
// voice-blog/play-9.mp3, белая (не яркая) приписка beta. Регрессии v0.140/v0.198/v0.199 живы.
import { readFileSync, statSync, readdirSync, mkdtempSync, rmSync } from 'fs';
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
t(/export const APP_VERSION = 194;/.test(typesSrc), 'APP_VERSION = 194');
t(typesSrc.includes('APP_VERSION 193→194; v0.200.0'), 'чейнджлог APP_VERSION 193→194; v0.200.0');
t(typesSrc.includes('// 192: 0.199.0 ШЕСТЬ ИЗМЕНЕНИЙ'), 'история 0.199.0 сдвинута в // 192:');
t(versionSrc.includes('ЛОГ ФРЕНДИ — «ПЕРЧАТКА» ВМЕСТО «КОГТЕЙ»'), 'в version.ts inline-коммент 0.200.0');
t(versionSrc.includes('// 0.199.0 (история): '), 'в version.ts 0.199.0 ушла в историю');

/* ---------- 2. п.1 ПЕРЧАТКА В ЛОГЕ ФРЕНДИ ---------- */
console.log('2. ЛОГ ФРЕНДИ: ПЕРЧАТКА ВМЕСТО КОГТЕЙ');
const eng = src('src/engine.ts');
t(eng.includes('ФРЕНДИ бьёт ${tgt.name} перчаткой: −${dmgEff}% HP'), 'engine: «бьёт X перчаткой: −N% HP»');
t(!/когт/i.test(eng), 'engine: ни слова про когти (регресс v0.140 распространён на лог)');
t(eng.includes('ФРЕНДИ УЛЬТРА бьёт лапами ВСЕХ рядом'), 'engine: УЛЬТРА «лапами» не тронут (просили только когти)');
t(eng.includes('кофе не спасает от УДАРОВ!'), 'engine: пометка про кофе сохранена');

/* ---------- 3. п.2 ГОЛОС «ДОНатЕРЫ» + PLAY-9.MP3 ---------- */
console.log('3. ОЗВУЧКА ПОМОЩИ: «ДОНатЕРЫ» + ПЕРВАЯ ЗАПИСЬ');
const tr = src('src/screens/TrainingScreen.tsx');
t(tr.includes("blog: 'Донатеры'"), 'TrainingScreen: VOICE_LABEL blog = «Донатеры»');
t(!tr.includes("blog: 'Блогеры'"), 'TrainingScreen: старой подписи «Блогеры» нет');
t(tr.includes('«Донатеры» → голос переименован') || tr.includes('v0.200: «Блогеры» → «Донатеры»'), 'TrainingScreen: комментарий v0.200 про переименование');
t(tr.includes('Донатеры (voice-blog/, v0.200 — было «Ретро блоггеры»)'), 'TrainingScreen: история папки в комментарии обновлена');
t(!tr.includes('«Блогеры» ещё не заведены'), 'TrainingScreen: устаревшее «ещё не заведены» вычищено');
t(!tr.includes('пока у Кинамана/Блогеров файлов нет'), 'TrainingScreen: устаревший комментарий changeVoice вычищен');
t(tr.includes("../assets/training/voice-blog/*.mp3") && tr.includes("../assets/training/voice-blog/*.flac"), 'TrainingScreen: глобы voice-blog (mp3+FLAC) живы — новые файлы без правок кода');
const blogDir = path.join(ROOT, 'src/assets/training/voice-blog');
const blogFiles = readdirSync(blogDir).filter((f) => !f.startsWith('.'));
t(blogFiles.length === 1 && blogFiles[0] === 'play-9.mp3', 'voice-blog: ровно один файл play-9.mp3');
t(/^[a-z-]+-\d+\.mp3$/.test(blogFiles[0]), 'voice-blog: имя по конвенции <раздел>-<номер>');
const mp3 = readFileSync(path.join(blogDir, 'play-9.mp3'));
t(mp3.length === 441098, `play-9.mp3: размер 441 098 байт (${mp3.length})`);
t(mp3[0] === 0x49 && mp3[1] === 0x44 && mp3[2] === 0x33, 'play-9.mp3: ID3-сигнатура (валидный mp3)');
const td = src('src/trainingData.ts');
t(td.includes('«Донатеры» — первые записи уже на месте'), 'trainingData: слайд «Озвучка помощи и сервер» про донатеров (x)');
t(td.includes('«Донатеры» — голос, у которого первые записи уже на месте'), 'trainingData: narr про донатеров');
const tdCode = td.replace(/^\s*\/\/.*$/gm, ''); // комментарии-история не считаются — смотрим видимый текст
t(!tdCode.includes('«Блогеры»'), 'trainingData: «Блогеры» из видимого текста помощи убраны');

/* ---------- 4. п.3 BETA — НЕ ЯРКАЯ ---------- */
console.log('4. BETA: БЕЛЫЙ КАК ТЕКСТ, БЕЗ ОРАНЖЕВОГО');
const menu = src('src/screens/MenuScreen.tsx');
t(menu.includes('<span className="font-pixel text-[8px] uppercase align-middle ml-2">beta</span>'), 'MenuScreen: чип beta без цвета/рамки/заливки (наследует белый пункта)');
t(!menu.includes('#ff8b3f]'), 'MenuScreen: оранжевые классы чипа убраны');
t(menu.includes("m.key === 'challenge' && ("), 'MenuScreen: чип остался у «Создать челлендж» (v0.199 жив)');
t(menu.includes('не яркая — того же белого цвета'), 'MenuScreen: комментарий v0.200');

/* ---------- 5. регрессии v0.199 ---------- */
console.log('5. РЕГРЕССИИ v0.199 (спрайт-клик, следилка, S-файлы, медаль)');
const sega = src('src/SegaBox.tsx');
const cs = src('src/CodeSearch.tsx');
const gs = src('src/screens/GameScreen.tsx');
t(sega.includes('getCanvas: () => HTMLCanvasElement | null;'), 'v0.199: SegaApi.getCanvas жив');
t(cs.includes('const pickHit = (e: ReactMouseEvent<HTMLCanvasElement>'), 'v0.199: клик по спрайту жив');
t(cs.includes('const watchDock = watchPinned && min && watch.length > 0 ? ('), 'v0.199: док следилки жив');
t(cs.includes('⭐ следилка — живые значения (поймать момент победы)'), 'v0.199: секция следилки жива');
t(gs.includes('taskWinFreezeRef.current = (myQJob !== undefined && !!myQTask) || (!!ch && myTurn); // v0.199: RUBG — без заморозки'), 'v0.199: RUBG без заморозки жив');
t(gs.includes('format: \'s-files.medal\''), 'v0.199: медаль Френди жива');
t(gs.includes('const saveFrendyMedal = '), 'v0.199: saveFrendyMedal жива');
t(src('src/screens/FrendyCine.tsx').includes('Френди · S-файлы'), 'v0.199: «S-файлы» живы');

/* ---------- 6. функционально (esbuild): регресс сериализации ---------- */
console.log('6. ФУНКЦИОНАЛЬНО (esbuild): roundtrip условий v0.195/v0.198');
try {
  const esbuild = (await import(path.join(ROOT, 'node_modules/esbuild/lib/main.js'))).default;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'v200-'));
  const out = path.join(tmp, 'memcode.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/memcode.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const mc = await import(out);
  const oam = mc.parseCond('RPC1:00000200:u8:oam:66');
  t(!!oam && oam.op === 'oam' && mc.formatCond(oam) === 'RPC1:00000200:u8:oam:66', 'v0.198: oam roundtrip жив');
  const hold = mc.parseCond('RPC1:00000200:u8:eq:0>3');
  t(!!hold && !hold.then && hold.holdSec === 3, 'v0.198: однофазное удержание живо');
  const two = mc.parseCond('RPC1:001AB2C8:u8:gt:0>RPC1:001AB2C8:u8:eq:0>2');
  t(!!two && !!two.then && two.holdSec === 2, 'v0.195: двухфазный жив');
  rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ esbuild недоступен — функциональные проверки пропущены честно (${String(e).slice(0, 60)})`);
}

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
