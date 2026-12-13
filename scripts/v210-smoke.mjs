// v0.210 smoke: VRC-детектор nestopia, сеть (16КБ/очередь/syncStall/сторож канала/советы), версии, регрессии.
import { readFileSync } from 'fs';
import path from 'path';

const ROOT = process.env.RCG_ROOT || '/tmp/my-project/rcg';
let ok = 0, fail = 0;
const t = (cond, name) => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { fail++; console.error(`  ✗ FAIL: ${name}`); } };
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

console.log('1. ВЕРСИИ');
const typesSrc = src('src/types.ts');
const versionSrc = src('src/version.ts');
t(/export const APP_VERSION = 204;/.test(typesSrc), 'APP_VERSION = 204');
t(typesSrc.includes('APP_VERSION 203→204; v0.210.0'), 'чейнджлог 203→204; v0.210.0');
t(typesSrc.includes('// 201: 0.209.0'), 'история 0.209.0 в // 201:');
t(versionSrc.includes('0.210.0 (история обновляется) ДВА ФИКСА ПО ОТЗЫВУ НА v0.209'), 'version.ts inline 0.210.0');

console.log('2. ЯДРО ПО ЧИПУ (VRC → nestopia)');
const sb = src('src/SegaBox.tsx');
t(sb.includes('export function nesCoreForRom'), 'nesCoreForRom экспортирован');
t(sb.includes("b[0] !== 0x4e || b[1] !== 0x45 || b[2] !== 0x53 || b[3] !== 0x1a"), 'iNES-подпись проверяется');
t(sb.includes("mapper >= 21 && mapper <= 26 ? 'nestopia' : 'nes'"), 'мапперы 21–26 → nestopia');
const gs = src('src/screens/GameScreen.tsx');
t((gs.match(/nesCoreForRom\(/g) || []).length === 3, 'GameScreen: детектор в 3 окнах задания');
t(gs.includes("core={isSega ? undefined : nesCoreForRom(romBuf)}"), 'окно challenge: детектор');
t(gs.includes('nesCoreForRom(qRomBuf)'), 'окно quest: детектор');
t(gs.includes('nesCoreForRom(rRomBuf)'), 'окно rubg: детектор');
const el = src('src/screens/EmulatorLauncher.tsx');
t(el.includes('core={isNes ? nesCoreForRom(romBuf) : undefined}'), 'Запуск эмулятора: детектор');
t(sb.includes('СЛОМАНА загрузка сейвов игр на чипах Konami VRC'), 'комментарий с диагнозом VRC');

console.log('3. СЕТЬ «ЗАГРУЗКА 0%»');
const ug = src('src/useGame.ts');
t(ug.includes('const CHUNK_SIZE = 16 * 1024;'), 'куски 16 КБ (было 48)');
t(ug.includes('const bigQueue') && ug.includes('function enqueueChunk'), 'очередь кусков');
t(ug.includes("bigPump = window.setInterval"), 'плавная отправка (pump-интервал)');
t(ug.includes("for (let k = 0; k < 2 && bigQueue.length; k++)"), '2 куска за тик');
t(ug.includes("it.room.send('chunk', it.msg)"), 'отправка через очередь');
t(ug.includes("act.t === 'syncStall'") && (ug.match(/'syncStall'/g) || []).length >= 2, 'хост перепритель: map+library на syncStall');
t(ug.includes("stallWatchStart();") && ug.includes("now - stallChangedAt > 15000"), 'сторож загрузки гостя: 15 с без движения → syncStall');
t(ug.includes("now - stallAskedAt > 20000"), 'перепрос не чаще раза в 20 с');
t(ug.includes("Загрузка буксует — перепрашиваю данные у хоста…"), 'гость видит плашку перепроса');
t(src('src/engine.ts').includes("t: 'syncStall' }"), 'Action += syncStall');
const nt = src('src/net.ts');
t(nt.includes('СТОРОЖ КАНАЛА ГОСТЯ'), 'net.ts: сторож канала');
t(nt.includes('}, 12000);'), 'канал не открылся за 12 с → пересоздать');
t(nt.includes("iceConnectionState === 'failed'"), 'ICE failed → немедленное пересоздание');
t(nt.includes('let connOpened = false;'), 'флаг открытия канала');
const lb = src('src/screens/Lobby.tsx');
t(lb.includes('Долго не пробивается? Проверенные обходы'), 'лобби: панель советов');
t(lb.includes('сотовый интернет') && lb.includes('VPN или обходчик') && lb.includes('TURN для жёсткого NAT'), 'советы: сотовый / VPN / TURN / канал');

console.log('4. РЕГРЕССИИ v0.206–v0.209');
t(src('src/engine.ts').includes('|| !!s.frendyCatch?.[pid];'), 'v0.209: busy с маркером перетаскивания');
t(sb.includes('coreVariantRef.current = 1;'), 'v0.209: подбор сборки ядра жив');
t(gs.includes('СОХРАНЕНИЕ ЗАДАНИЯ НЕ НАЙДЕНО ИЛИ ОНО ОТ ДРУГОГО РОМА'), 'v0.209: баннер чужого рома жив');
t(src('src/render.ts').includes('ДВУСТОРОННИЙ ПОРТАЛ'), 'v0.209: портал у точки возврата жив');
t(src('src/engine.ts').includes("case 'qReady': {"), 'v0.207: «Готов к игре» жива');
t(src('src/screens/TaskEditor.tsx').includes('узор: {e.cond.spots.length} клеток'), 'v0.206: узор в редакторе жив');

console.log(`\nИТОГО: ${ok} ok, ${fail} FAIL`);
if (fail > 0) process.exit(1);
