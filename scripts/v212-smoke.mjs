// v0.212 smoke: TURN-документ, чёрный ящик v2, фикс паузы, версии, регрессии.
import { readFileSync } from 'fs';
import path from 'path';

const ROOT = process.env.RCG_ROOT || '/tmp/my-project/rcg';
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 206;/.test(typesSrc), 'APP_VERSION = 206');
t(typesSrc.includes('APP_VERSION 205→206; v0.212.0'), 'чейнджлог 205→206; v0.212.0');
t(typesSrc.includes('// 203: 0.211.0:'), 'история 0.211.0 в // 203:');
t(versionSrc.includes('TURN-ДОКУМЕНТ ОРГАНИЗАТОРА + ЧЁРНЫЙ ЯЩИК v2'), 'version.ts inline 0.212.0');

console.log('2. TURN-ДОКУМЕНТ ОРГАНИЗАТОРА');
const td = src('src/turnDoc.ts');
t(td.includes("export const TURN_DOC_URL_DEFAULT = '';"), 'константа TURN_DOC_URL_DEFAULT (впечём позже)');
t(td.includes('cloud-api.yandex.net/v1/disk/public/resources/download'), 'Яндекс.Диск через открытый API');
t(td.includes("DOC_TTL = 10 * 60 * 1000"), 'кэш документа 10 минут');
t(td.includes("iceTransportPolicy: 'relay'"), 'боевая проба TURN (relay-only)');
t(td.includes('PROBE_OK_TTL = 30 * 60 * 1000') && td.includes('PROBE_FAIL_TTL = 2 * 60 * 1000'), 'кэш проб: успех 30 мин / провал 2 мин');
t(td.includes('[...new Set([...docSpecs, ...ownSpecs])]'), 'приоритет: документ первым, дедуп');
const nt = src('src/net.ts');
t(nt.includes('function buildIce'), 'buildIce на месте');
const ug = src('src/useGame.ts');
t(ug.includes("useApp.getState().turnResolved || useApp.getState().options.turn"), 'openRoom: turnResolved → опции');
t(ug.includes('export async function turnReady') && ug.includes('export function withTurnReady'), 'turnReady/withTurnReady');
t(ug.includes("import { resolveTurnIce } from './turnDoc'"), 'useGame импортирует turnDoc');
const lb = src('src/screens/Lobby.tsx');
t((lb.match(/await turnReady\(\)|withTurnReady\(/g) || []).length >= 4, 'все 4 входа в комнату через TURN-резолв');
const op = src('src/screens/OptionsScreen.tsx');
t(op.includes('TURN-документ организатора (Яндекс.Диск / прямой URL'), 'поле turnDoc в Опциях');
t(op.includes('Проверить TURN') && op.includes('checkTurnDoc'), 'кнопка проверки TURN');
t(op.includes('документ организатора → своё поле → без TURN'), 'подсказка приоритета');
t(typesSrc.includes('turnDoc: string;'), 'turnDoc в GameOptions');
const st = src('src/store.ts');
t(st.includes("turnDoc: ''"), 'дефолт turnDoc');
t(st.includes("turnResolved: ''"), 'дефолт turnResolved');

console.log('3. ЧЁРНЫЙ ЯЩИК v2');
const bb = src('src/blackbox.ts');
t(bb.includes('-p${part}'), 'мастер-части p1/p2…');
t(bb.includes("MAX_LINES = 20000") && bb.includes('MAX_CHARS = 8 * 1024 * 1024'), 'деление по лимиту строк/МБ');
t(bb.includes("void rotateMaster('hour', true)"), 'деление по часу (запись продолжается)');
t(bb.includes('export function bbSessionBegin') && bb.includes("bbLog('game', 'sessionBegin'"), 'метка начала сессии в мастере');
t(bb.includes('export async function bbSessionEnd') && bb.includes("-session-${s.code"), 'доп. файл …-session-КОД.jsonl');
t(bb.includes('MAX_FILES = 30'), 'хранение 30 файлов');
t(src('src/screens/OptionsScreen.tsx').includes('bbStart({ opts:'), 'снапшот опций при старте записи');
t(bb.includes('mobile: /Android|iPhone|iPad|Mobile/i'), 'профиль устройства (телефон/ПК)');
t(bb.includes("bbLog('ui', 'btn'") || src('src/ui.tsx').includes("bbLog('ui', 'btn'"), 'клики кнопок в ui.tsx');
const ui = src('src/ui.tsx');
t((ui.match(/bbLog\('ui', 'btn'/g) || []).length === 2, 'PxBtn+GhostBtn клики пишутся');
t(ui.includes("bbLog('ui', 'toggle'"), 'переключатели пишутся');
const gs = src('src/screens/GameScreen.tsx');
t(gs.includes('saveSrc'), 'saveSrc: откуда состояние');
t((gs.match(/gatePause/g) || []).length >= 2, 'гейт-паузы quest+rubg пишутся');
t((gs.match(/host: (askHost|isHost|false)/g) || []).length >= 4, 'needRom с ролью host');
const sb = src('src/SegaBox.tsx');
t(sb.includes("'emu', 'pauseCmd'"), 'команды паузы родителя пишутся');
t(sb.includes("'emu', 'paused'") && sb.includes('ejs-paused'), 'фактические переходы паузы пишутся');
t(sb.includes("'emu', 'stateApplied'") && sb.includes('ejs-state'), 'применение сохранения пишется');
t(ug.includes('bbSessionBegin(code, isHost)'), 'сессия стартует в openRoom');

console.log('4. ФИКС ПАУЗЫ');
t(sb.includes('var pausing=wantPaused&&pauseNow!==true;'), 'насос не бросает неприменившуюся паузу');
t(sb.includes('var pauseNow=null;'), 'pauseNow объявлен');
t(sb.includes('if(done){var np=!!p;if(np!==pauseNow){pauseNow=np;'), 'переходы паузы в doPause');
t(src('src/screens/EmulatorLauncher.tsx').includes('pauseOnSaveLoad'), 'опция «пауза при загрузке» — только в Запуске эмулятора');
t((src('src/screens/GameScreen.tsx').match(/pauseOnSaveLoad/g) || []).length === 0, 'в задании опция не задействована');

console.log('5. РЕГРЕССИИ v0.208–v0.211');
t(bb.includes("window.addEventListener('pagehide'"), 'спасение буфера при закрытии вкладки живо');
t(bb.includes("await idbPut('bbfiles'"), 'хранилище bbfiles живо');
t(src('src/db.ts').includes("'npcAnims', 'bbfiles']"), 'STORES с bbfiles живо');
t(op.includes('<Panel title="Чёрный ящик"'), 'панель чёрного ящика жива');
t(op.includes('Стереть все записи') && op.includes('window.confirm('), 'стирание с подтверждением живо');
t(ug.includes('const CHUNK_SIZE = 16 * 1024;'), 'v0.210 сеть 16КБ жива');
t(sb.includes('export function nesCoreForRom'), 'v0.210 авто-ядро nestopia живо');
t(src('src/engine.ts').includes('|| !!s.frendyCatch?.[pid];'), 'v0.209 френди-цикл жив');
t(src('src/engine.ts').includes("case 'qReady': {"), 'v0.207 «Готов к игре» жива');

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
