// v0.211 smoke: чёрный ящик (модуль, хранилище, хуки, панель, переключатели), версии, регрессии v0.210.
import { readFileSync } from 'fs';
import path from 'path';

const ROOT = process.env.RCG_ROOT || '/tmp/my-project/rcg';
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 205;/.test(typesSrc), 'APP_VERSION = 205');
t(typesSrc.includes('APP_VERSION 204→205; v0.211.0'), 'чейнджлог 204→205; v0.211.0');
t(typesSrc.includes('// 202: 0.210.0'), 'история 0.210.0 в // 202:');
t(versionSrc.includes('ЧЁРНЫЙ ЯЩИК — ЛОКАЛЬНЫЙ БОРТОВОЙ САМОПИСЕЦ'), 'version.ts inline 0.211.0');

console.log('2. МОДУЛЬ ЧЁРНОГО ЯЩИКА');
const bb = src('src/blackbox.ts');
t(bb.includes('export function bbLog'), 'bbLog экспортирован');
t(bb.includes('export function bbStart') && bb.includes('export async function bbStop'), 'старт/стоп записи');
t(bb.includes("'hour'") && bb.includes('HOUR_MS'), 'часовой ролловер');
t(bb.includes('export function bbSessionRoll'), 'ролловер по сессии (домик)');
t(bb.includes("window.addEventListener('pagehide'"), 'спасение буфера при закрытии вкладки');
t(bb.includes('MAX_FILES = 20'), 'хранение последних 20 файлов');
t(bb.includes('MAX_LINES = 20000'), 'предохранитель буфера');
t(bb.includes("await idbPut('bbfiles'") && bb.includes("await idbDel('bbfiles'"), 'файлы в хранилище bbfiles');
t(bb.includes('export async function bbDownload') && bb.includes('a.download = rec.name'), 'скачивание файла');
t(bb.includes('export async function bbWipe'), 'стереть все записи');

console.log('3. ХРАНИЛИЩЕ');
const db = src('src/db.ts');
t(db.includes("const DB_VERSION = 8;"), 'БД v8');
t(db.includes("'npcAnims', 'bbfiles']"), 'bbfiles в STORES');
t(db.includes("if (s === 'bbfiles') continue;"), 'bbfiles исключён из бэкапа библиотеки');

console.log('4. ХУКИ ЛОГА');
const store = src('src/store.ts');
t(store.includes("bbLog('ui', 'screen', s)"), 'экраны меню пишутся');
t(store.includes("bbLog('ui', 'toast'"), 'все плашки пишутся');
t(store.includes("bbLog('net', 'leaveRoom'") && store.includes('bbSessionRoll();'), 'выход из партии → файл сессии');
t(store.includes('bbHourly: true') && store.includes('bbSession: true'), 'дефолты переключателей');
t(store.includes('bbSetModes({ hourly: bbSt.options.bbHourly'), 'режимы синхронизируются с опциями при старте');
const nt = src('src/net.ts');
t(nt.includes("bbLog('net', 'signal'"), 'сигналы пишутся');
t(nt.includes("bbLog('net', 'retry'"), 'ретраи пишутся');
t(nt.includes("bbLog('net', 'channelTimeout'"), 'таймаут канала пишется');
t(nt.includes("bbLog('net', 'iceFailed'"), 'ICE failed пишется');
const ug = src('src/useGame.ts');
t(ug.includes("bbLog('net', 'roomCreate'"), 'создание комнаты пишется');
t(ug.includes("bbLog('net', 'helloGuest'"), 'приём гостя пишется');
t(ug.includes("bbLog('net', 'xferStart'") && ug.includes("bbLog('net', 'xferDone'") && ug.includes("bbLog('net', 'xferBad'"), 'передача карты пишется (старт/конец/битость)');
t(ug.includes("bbLog('net', 'needResend'"), 'needResend пишется');
t(ug.includes("bbLog('net', 'syncStallAsk'") && ug.includes("bbLog('net', 'syncStallServe'"), 'syncStall в обе стороны');
t(ug.includes("bbLog('net', 'libraryGot'"), 'приход библиотеки пишется');
const sb = src('src/SegaBox.tsx');
t(sb.includes("bbLog('emu', 'bootStart'"), 'старт загрузки эмулятора пишется');
t(sb.includes("bbLog('emu', 'badRom'"), 'битый ром пишется');
t(sb.includes("bbLog('emu', 'fatal'"), 'краш ядра пишется');
const gs = src('src/screens/GameScreen.tsx');
t((gs.match(/bbLog\('task', 'needRomAsk'/g) || []).length === 4, 'needRom пишется в 4 точках');

console.log('5. ОПЦИИ — ПАНЕЛЬ');
const op = src('src/screens/OptionsScreen.tsx');
t(op.includes('<Panel title="Чёрный ящик"'), 'панель «Чёрный ящик» есть');
t(op.includes('● Начать запись') && op.includes('■ Завершить запись (записать файл)'), 'кнопки старт/стоп');
t(op.includes('label="Файл каждый час записи"') && op.includes('bbSetModes({ hourly: v })'), 'переключатель час');
t(op.includes('label="Файл по сессии игры (выход на «домик»)"') && op.includes('bbSetModes({ session: v })'), 'переключатель сессия');
t(op.includes('Стереть все записи') && op.includes('window.confirm('), 'стереть всё с предупреждением');
t(op.includes('onDownload(f.id)') && op.includes('bbDownload'), 'скачивание из таблицы');
t(op.includes('<table') && op.includes('overflow-x-auto'), 'таблица файлов (скролл на телефоне)');

console.log('6. РЕГРЕССИИ v0.208–v0.210');
t(sb.includes('export function nesCoreForRom') && gs.includes('nesCoreForRom(romBuf)'), 'v0.210: авто-ядро nestopia для VRC живо');
t(ug.includes('const CHUNK_SIZE = 16 * 1024;') && ug.includes('const bigQueue'), 'v0.210: сеть 16КБ+очередь живы');
t(nt.includes('СТОРОЖ КАНАЛА ГОСТЯ'), 'v0.210: сторож канала жив');
t(op.includes('TURN для жёсткого NAT'), 'TURN-поле в Опциях живо');
t(src('src/engine.ts').includes('|| !!s.frendyCatch?.[pid];'), 'v0.209: френди-цикл жив');
t(src('src/engine.ts').includes("case 'qReady': {"), 'v0.207: «Готов к игре» жива');

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
