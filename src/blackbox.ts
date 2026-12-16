/* v0.212 ЧЁРНЫЙ ЯЩИК v2 — локальный бортовой самописец (заказчик после v0.211:
   «записывает мало информации — нельзя понять кто первее запустился и как запускался
   эмулятор; надо полную запись НЕ делить на фрагменты: нажал запись — одна непрерывная
   запись, ПЛЮС дополнительно отдельные файлы когда создаётся игра; при нажатии на стоп
   останавливать запись; только если файл превышает ограничения или проходит час —
   делить его и создавать новый; чтобы в общей записи были записи о сессиях в играх»).

   КАК РАБОТАЕТ v2:
   • МАСТЕР-ФАЙЛ: с «● Начать запись» и до «■ Завершить» буфер НЕ дёргается — одна
     непрерывная запись со всеми сессиями. Делится ТОЛЬКО если: прошёл час (режим
     «Файл каждый час»), буфер дошёл до лимита (20 тыс. строк / 8 МБ) или запись
     остановлена. Части называются …-p1, -p2, … — в общей картине ничего не теряется.
   • СЕССИИ: при создании/входе в комнату — метка «сессия началась», при выходе —
     «сессия закончилась» (в мастере всегда), и ДОПОЛНИТЕЛЬНО (режим «Файл по сессии
     игры») отдельный файл …-session-КОД.jsonl ровно с событиями этой сессии.
   • ТЕЛЕМЕТРИЯ для «кто первее запустился»: при старте записи — профиль устройства
     (телефон/ПК, ядра CPU, память, экран, тип сети) и снапшот опций; клики по кнопкам
     интерфейса; полный таймлайн эмулятора (старт загрузки, применение сохранения,
     фактические переходы паузы). Время каждого события — абсолютные мс (epoch),
     поэтому два файла (твой + друга) сравниваются по таймлайну напрямую.
   • Всё локально: IndexedDB (хранилище 'bbfiles'), на сайт ничего не уходит. */

import { idbAll, idbDel, idbGet, idbPut } from './db';
import { APP_VERSION } from './types';
import { VERSION } from './version'; // v0.213: верная версия в логе

export interface BbFileMeta {
  id: string;
  name: string;
  startedAt: number;
  endedAt: number;
  reason: string; // manual | hour | limit | exit | session
  lineCount: number;
  chars: number;
}

interface BbFileRec extends BbFileMeta {
  lines: string[];
}

const MAX_FILES = 30; // последние 30 файлов (мастер-части + сессии), старые вытесняются
const MAX_LINES = 20000; // предохранитель: часть не больше 20 тыс. строк
const MAX_CHARS = 8 * 1024 * 1024; // …и не больше 8 МБ
const SESSION_LINES = 8000; // предохранитель срезанной сессии
const HOUR_MS = 60 * 60 * 1000;

let recording = false;
let startedAt = 0;
let part = 0; // номер мастер-части (1, 2, …)
let lines: string[] = [];
let chars = 0;
let cut = false; // достигнут предел — события не пишутся до ролловера
let hourTimer: number | null = null;
let modes = { hourly: true, session: true };
let rolling = false; // защита от двойного ролловера
let session: { code: string; sinceTs: number; lines: string[] } | null = null;

const fmt = (ts: number) => {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function stopHourTimer() {
  if (hourTimer !== null) {
    window.clearInterval(hourTimer);
    hourTimer = null;
  }
}

function startHourTimer() {
  stopHourTimer();
  if (!modes.hourly) return;
  hourTimer = window.setInterval(() => {
    if (!recording || !modes.hourly) return;
    void rotateMaster('hour', true); // час прошёл — часть закрывается, запись продолжается
  }, HOUR_MS);
}

/* ---------- управление записью ---------- */

export function bbSetModes(m: { hourly?: boolean; session?: boolean }) {
  if (m.hourly !== undefined) modes.hourly = m.hourly;
  if (m.session !== undefined) modes.session = m.session;
  if (recording) startHourTimer();
}

export function bbIsRecording() {
  return recording;
}

export function bbInfo() {
  return { recording, startedAt, lines: lines.length, chars, part, session: session?.code ?? null };
}

export function bbGetModes() {
  return { ...modes };
}

/** Начать непрерывную запись. extra — профиль устройства и снапшот опций от вызывающего. */
export function bbStart(extra?: Record<string, unknown>) {
  if (recording) return;
  recording = true;
  startedAt = Date.now();
  part = 1;
  lines = [];
  chars = 0;
  cut = false;
  session = null;
  bbLog('rec', 'start', {
    ver: VERSION, // v0.213: было 0.206.0 вместо 0.212.0 (APP_VERSION ≠ номер на заставке)
    ua: navigator.userAgent,
    platform: navigator.platform,
    cores: navigator.hardwareConcurrency,
    mem: (navigator as unknown as { deviceMemory?: number }).deviceMemory,
    screen: `${window.screen.width}x${window.screen.height}`,
    dpr: window.devicePixelRatio,
    lang: navigator.language,
    conn: (navigator as unknown as { connection?: { effectiveType?: string } }).connection?.effectiveType,
    mobile: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent),
    ...(extra ?? {}),
  });
  startHourTimer();
}

/** Закрыть текущую мастер-часть файлом и начать новую (час / лимит / стоп). */
async function rotateMaster(reason: 'manual' | 'hour' | 'limit' | 'exit', keepGoing: boolean) {
  if (!recording || rolling) return;
  rolling = true;
  try {
    const endedAt = Date.now();
    bbLog('rec', 'stop', { reason, part, sec: Math.round((endedAt - startedAt) / 1000) });
    const rec: BbFileRec = {
      id: `bb-${endedAt.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `blackbox-${fmt(startedAt)}-p${part}-${reason}.jsonl`,
      startedAt,
      endedAt,
      reason,
      lineCount: lines.length,
      chars,
      lines,
    };
    try {
      await idbPut('bbfiles', rec.id, rec);
      await trimFiles();
    } catch { /* переполненный диск — буфер всё равно чистим */ }
    if (keepGoing) {
      part += 1;
      startedAt = Date.now();
      lines = [];
      chars = 0;
      cut = false;
      bbLog('rec', 'resume', { prev: reason, part });
    } else {
      recording = false;
      stopHourTimer();
      if (session) {
        bbLog('game', 'sessionEnd', { code: session.code, note: 'запись остановлена внутри сессии' });
        session = null;
      }
    }
  } finally {
    rolling = false;
  }
}

/** Завершить запись и записать файл. */
export async function bbStop(reason: 'manual' | 'exit' = 'manual') {
  await rotateMaster(reason, false);
}

/** Закрытие вкладки без «стопа» — спасаем буфер (fire-and-forget). */
export function bbPageHide() {
  if (recording && lines.length > 4) void rotateMaster('exit', false);
}

/* ---------- сессии игры ---------- */

/** Создана/вошли комнату: метка в мастере + старт срезанной сессии. */
export function bbSessionBegin(code: string, host?: boolean) {
  if (!recording) return;
  if (session) bbLog('game', 'sessionEnd', { code: session.code, note: 'новая комната без выхода' });
  session = { code, sinceTs: Date.now(), lines: [] };
  bbLog('game', 'sessionBegin', { code, ...(host !== undefined ? { host } : {}) });
}

/** Выход из комнаты («домик»): метка в мастере + доп. файл сессии (если режим включён). */
export async function bbSessionEnd() {
  if (!recording || !session) return;
  const s = session;
  session = null;
  bbLog('game', 'sessionEnd', { code: s.code, sec: Math.round((Date.now() - s.sinceTs) / 1000) });
  if (!modes.session || !s.lines.length) return;
  try {
    const endedAt = Date.now();
    await idbPut('bbfiles', `bb-${endedAt.toString(36)}-${Math.random().toString(36).slice(2, 6)}`, {
      id: `bb-${endedAt.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `blackbox-${fmt(s.sinceTs)}-session-${s.code || '????'}.jsonl`,
      startedAt: s.sinceTs,
      endedAt,
      reason: 'session',
      lineCount: s.lines.length,
      chars: s.lines.reduce((a, l) => a + l.length + 1, 0),
      lines: s.lines,
    } satisfies BbFileRec);
    await trimFiles();
  } catch { /* не критично */ }
}

async function trimFiles() {
  try {
    const all = await idbAll<BbFileRec>('bbfiles');
    if (all.length <= MAX_FILES) return;
    const sorted = all.sort((a, b) => a.value.endedAt - b.value.endedAt);
    for (const extra of sorted.slice(0, all.length - MAX_FILES)) {
      await idbDel('bbfiles', extra.key);
    }
  } catch { /* noop */ }
}

/* ---------- главный вход: точка логирования ---------- */

export function bbLog(cat: string, ev: string, d?: unknown) {
  if (!recording || cut) return;
  try {
    const line = JSON.stringify({ ts: Date.now(), cat, ev, ...(d !== undefined ? { d } : {}) });
    lines.push(line);
    chars += line.length + 1;
    if (session && session.lines.length < SESSION_LINES) session.lines.push(line);
    if (lines.length >= MAX_LINES || chars >= MAX_CHARS) {
      cut = true;
      lines.push(JSON.stringify({ ts: Date.now(), cat: 'rec', ev: 'cut', d: { lines: MAX_LINES, mb: 8 } }));
      void rotateMaster('limit', true); // часть выросла — делим, запись продолжается
    }
  } catch { /* логирование не должно ломать игру */ }
}

/* ---------- файлы: список / скачивание / стирание ---------- */

export async function bbList(): Promise<BbFileMeta[]> {
  try {
    const all = await idbAll<BbFileRec>('bbfiles');
    return all
      .map((e) => ({ id: e.value.id, name: e.value.name, startedAt: e.value.startedAt, endedAt: e.value.endedAt, reason: e.value.reason, lineCount: e.value.lineCount, chars: e.value.chars }))
      .sort((a, b) => b.endedAt - a.endedAt);
  } catch {
    return [];
  }
}

export async function bbDownload(id: string): Promise<string | null> {
  try {
    const rec = await idbGet<BbFileRec>('bbfiles', id);
    if (!rec) return null;
    const blob = new Blob([rec.lines.join('\n')], { type: 'application/jsonl' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = rec.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return rec.name;
  } catch {
    return null;
  }
}

export async function bbWipe(): Promise<number> {
  try {
    const all = await idbAll<BbFileRec>('bbfiles');
    for (const e of all) await idbDel('bbfiles', e.key);
    return all.length;
  } catch {
    return 0;
  }
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => bbPageHide());
