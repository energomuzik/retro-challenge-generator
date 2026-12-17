// v0.214 smoke: уход с GitHub в локальную самораздачу (хаб+сайт, авто-хаб, батники),
// фикс редактора сохранений (reqId-гейт), регрессии v0.213 (TURN-документ, чёрный ящик v2).
import { readFileSync } from 'fs';
import path from 'path';

const ROOT = process.env.RCG_ROOT || '/tmp/my-project/rcg';
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 208;/.test(typesSrc), 'APP_VERSION = 208');
t(typesSrc.includes('APP_VERSION 207→208; v0.214.0'), 'чейнджлог 207→208; v0.214.0');
t(typesSrc.includes('// 203: 0.211.0:'), 'история 0.211.0 в // 203:');
t(versionSrc.includes('УХОД С GITHUB В ЛОКАЛЬНУЮ САМОРАЗДАЧУ + ФИКС РЕДАКТОРА СОХРАНЕНИЙ'), 'version.ts inline 0.214.0');

console.log('2. TURN-ДОКУМЕНТ ОРГАНИЗАТОРА');
const td = src('src/turnDoc.ts');
t(td.includes('TURN_DOC_URL_DEFAULT = \'https://disk.yandex.ru/i/ZpaE7qZCtpunsQ\''), 'ссылка организатора впечена константой');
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
const sbx = src('src/SegaBox.tsx');
t(sbx.includes("'emu', 'pauseCmd'"), 'команды паузы родителя пишутся');
t(sbx.includes("'emu', 'paused'") && sbx.includes('ejs-paused'), 'фактические переходы паузы пишутся');
t(sbx.includes("'emu', 'stateApplied'") && sbx.includes('ejs-state'), 'применение сохранения пишется');
t(ug.includes('bbSessionBegin(code, isHost)'), 'сессия стартует в openRoom');

console.log('4. ФИКС ПАУЗЫ');
t(sbx.includes('if(wantPaused&&em.paused!==true)'), 'насос v0.213: донажим паузу до совпадения флага ядра');
t(sbx.includes('var pauseNow=null;'), 'pauseNow объявлен');
t(sbx.includes('if(done){var np=!!p;if(np!==pauseNow){pauseNow=np;'), 'переходы паузы в doPause');
t(src('src/screens/EmulatorLauncher.tsx').includes('pauseOnSaveLoad'), 'опция «пауза при загрузке» — только в Запуске эмулятора');
t((src('src/screens/GameScreen.tsx').match(/pauseOnSaveLoad/g) || []).length === 0, 'в задании опция не задействована');

console.log('5. РЕГРЕССИИ v0.208–v0.211');
t(bb.includes("window.addEventListener('pagehide'"), 'спасение буфера при закрытии вкладки живо');
t(bb.includes("await idbPut('bbfiles'"), 'хранилище bbfiles живо');
t(src('src/db.ts').includes("'npcAnims', 'bbfiles']"), 'STORES с bbfiles живо');
t(op.includes('<Panel title="Чёрный ящик"'), 'панель чёрного ящика жива');
t(op.includes('Стереть все записи') && op.includes('window.confirm('), 'стирание с подтверждением живо');
t(ug.includes('const CHUNK_SIZE = 16 * 1024;'), 'v0.210 сеть 16КБ жива');
t(sbx.includes('export function nesCoreForRom'), 'v0.210 авто-ядро nestopia живо');
t(src('src/engine.ts').includes('|| !!s.frendyCatch?.[pid];'), 'v0.209 френди-цикл жив');
t(src('src/engine.ts').includes("case 'qReady': {"), 'v0.207 «Готов к игре» жива');

console.log('6. v0.213: ФИКС ПАУЗЫ + DOCX + ССЫЛКА ВПЕЧЕНА');
t(sbx.includes("em.paused!==true"), 'насос: донажим паузу до совпадения флага ядра');
t(sbx.includes('!em.started'), 'насос: пауза только при запущенном ядре (started)');
t(sbx.includes('stateCoreDone'), 'насос: дефер до применения сейва в ядро (15 с лимит)');
t(sbx.includes('Date.now()-readyAt<15000)return;'), 'лимит дефера 15 с');
t(sbx.includes('ejs-stateCore') && sbx.includes('stateCore'), 'телеметрия: сейв применён в ядро');
t(sbx.includes('ejs-start'), 'телеметрия: ядро стартовало');
t(sbx.includes('patchCore'), 'iframe: патч gameManager.loadState');
t(td.includes('TURN_DOC_URL_DEFAULT = \u0027https://disk.yandex.ru/i/ZpaE7qZCtpunsQ\u0027'), 'ссылка организатора впечена константой');
t(td.includes('docxXml') && td.includes('DecompressionStream'), 'docx: zip+DecompressionStream в браузере');
t(td.includes("xmlToLines"), 'docx: извлечение текста из <w:t>');
t(bb.includes('ver: VERSION'), 'версия в rec/start — VERSION');
t(typesSrc.includes('APP_VERSION 207→208'), 'чейнджлог 207→208');

console.log('10. v0.214 ФИКС РЕДАКТОРА СОХРАНЕНИЙ (reqId-гейт)');
const sb2 = src('src/SegaBox.tsx');
t(sb2.includes("d.type === 'ejs-state' && !(d as { reqId?: string }).reqId"), 'телеметрия ejs-state БЕЗ reqId (ответы снапшота проходят)');
t(sb2.includes('v0.214 БАГФИКС'), 'комментарий багфикса на месте');
t(sb2.includes("else if ((d.type === 'ejs-state' || d.type === 'ejs-frame') && d.reqId)"), 'ветка pendingRef с reqId жива');
t(sb2.includes("pendingRef.current[reqId] = resolve") && sb2.includes('3500'), 'snapshot: postMessage get-state + таймаут');

console.log('11. v0.214 ЛОКАЛЬНАЯ САМОРАЗДАЧА (хаб + сайт)');
const hub = src('server/relay-hub.js');
t(hub.includes('var SITE_DIR = null') && hub.includes("path.join(__dirname, 'site')"), 'site/ обнаруживается рядом с hub');
t(hub.includes("'.wasm': 'application/wasm'"), 'MIME-карта с wasm');
t(hub.includes('filePath.indexOf(root + path.sep) !== 0'), 'traversal-guard');
t(hub.includes('SPA-fallback'), 'SPA-fallback на index.html');
t(hub.includes("'public, max-age=604800'"), 'кэш hashed-ассетов 7 дней');
t(hub.includes("if (req.url === '/health')") && hub.includes("serveSite(req, res)"), 'health + serveSite в обработчике');
t(src('server/host.ps1').includes("Start-Process 'http://localhost:9001'"), 'host.ps1 открывает браузер');
const batPlay = src('server/ИГРАТЬ.bat');
t(batPlay.includes('node relay-hub.js') && batPlay.includes('http://localhost:9001'), 'ИГРАТЬ.bat: хаб+браузер');
t(batPlay.includes('node-v20.18.0-win-x64.zip') && batPlay.includes('node-portable'), 'ИГРАТЬ.bat: bootstrap Node');
const batFr = src('server/ИГРАТЬ-ДЛЯ-ДРУЗЕЙ.bat');
t(batFr.includes('cloudflared.exe') && batFr.includes('host.ps1'), 'ДЛЯ-ДРУЗЕЙ.bat: cloudflared + host.ps1');
t(src('server/ПРОЧТИ-МЕНЯ.txt').includes('ИГРАТЬ-ДЛЯ-ДРУЗЕЙ'), 'README игрока на месте');

console.log('12. v0.214 АВТО-ХАБ');
t(st.includes("autoHub: '',") , 'store: поле autoHub');
t(ug.includes("export function initAutoHub"), 'initAutoHub в useGame');
t(ug.includes("j.name === 'retropolia-hub'"), 'детект по /health name');
t(ug.includes("options.relayHub?.trim() || useApp.getState().autoHub || ''"), 'openRoom: relayHub → autoHub → peer');
const ap = src('src/App.tsx');
t(ap.includes("import { initAutoHub } from './useGame'") && ap.includes('initAutoHub();'), 'App вызывает initAutoHub при старте');

console.log('13. v0.214 СОГЛАСИЕ СНЯТО (проект ушёл с публичного хостинга)');
t(!src('src/App.tsx').includes('ConsentBanner'), 'App без ConsentBanner');
t(!lb.includes('requireConsent'), 'Lobby без гейта согласия');
t(!op.includes('PolicyModal'), 'Опции без панели политики');

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
