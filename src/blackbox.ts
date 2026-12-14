/* v0.211 ЧЁРНЫЙ ЯЩИК — локальный бортовой самописец (заказчик: «давай не гадать и сделать
   чёрный ящик: ведёт лог, что произошло — и в игре, и в меню; кнопка записи, кнопка
   завершить запись, файл каждый час, файл по сессии при выходе на домик, таблица файлов
   со скачиванием на комп, стереть всё с предупреждением; всё локально, не сайт»).

   КАК РАБОТАЕТ:
   • bbLog(cat, ev, d) — точки приложения (меню, лобби, сеть, загрузка заданий, эмулятор)
     пишут компактные JSON-строки в буфер ТОЛЬКО пока запись включена.
   • «Завершить запись» (или часовой ролловер, или выход из партии на домик) — буфер
     превращается в ФАЙЛ и хранится в IndexedDB (хранилище 'bbfiles', локально на компе).
   • Таблица в Опциях → «Чёрный ящик»: скачать файл (.jsonl — открывается блокнотом),
     стереть всё с подтверждением. На сайт ничего не уходит — всё живёт в браузере. */

import { idbAll, idbDel, idbGet, idbPut } from './db';
import { APP_VERSION } from './types';

export interface BbFileMeta {
  id: string;
  name: string;
  startedAt: number;
  endedAt: number;
  reason: string; // manual | hour | session | exit
  lineCount: number;
  chars: number;
}

interface BbFileRec extends BbFileMeta {
  lines: string[];
}

const MAX_FILES = 20; // храним последние 20 файлов, старые вытесняются
const MAX_LINES = 20000; // предохранитель: один файл не больше 20 тыс. строк
const HOUR_MS = 60 * 60 * 1000;

let recording = false;
let startedAt = 0;
let lines: string[] = [];
let chars = 0;
let cut = false; // достигнут предел строк — дальнейшие события в этот файл не пишутся
let hourTimer: number | null = null;
let modes = { hourly: true, session: true };
let rolling = false; // защита от двойного ролловера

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
    void bbFinalize('hour', true); // часовой файл — запись продолжается
  }, HOUR_MS);
}

/* ---------- управление записью ---------- */

export function bbSetModes(m: { hourly?: boolean; session?: boolean }) {
  if (m.hourly !== undefined) modes.hourly = m.hourly;
  if (m.session !== undefined) modes.session = m.session;
  if (recording) startHourTimer(); // пересобрать таймер под новый режим
}

export function bbIsRecording() {
  return recording;
}

export function bbInfo() {
  return { recording, startedAt, lines: lines.length, chars };
}

export function bbGetModes() {
  return { ...modes };
}

/** Начать запись. Заголовочная строка — версия, браузер, дата. */
export function bbStart() {
  if (recording) return;
  recording = true;
  startedAt = Date.now();
  lines = [];
  chars = 0;
  cut = false;
  bbLog('rec', 'start', {
    ver: `0.${APP_VERSION}.0`,
    ua: navigator.userAgent,
    lang: navigator.language,
    screen: `${window.screen.width}x${window.screen.height}`,
    mem: (navigator as unknown as { deviceMemory?: number }).deviceMemory,
  });
  startHourTimer();
}

/** Завершить запись и записать файл. При hourly/session ролловере запись продолжается. */
export async function bbStop(reason: 'manual' | 'hour' | 'session' | 'exit' = 'manual') {
  await bbFinalize(reason, false);
}

/** Ролловер: записать файл и продолжить запись (час / выход из партии). */
async function bbFinalize(reason: 'manual' | 'hour' | 'session' | 'exit', keepGoing: boolean) {
  if (!recording || rolling) return;
  rolling = true;
  try {
    const endedAt = Date.now();
    bbLog('rec', 'stop', { reason, sec: Math.round((endedAt - startedAt) / 1000) });
    const rec: BbFileRec = {
      id: `bb-${endedAt.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `blackbox-${fmt(startedAt)}-${reason}.jsonl`,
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
    } catch {
      /* переполненный диск — файл не записался, но буфер всё равно чистим */
    }
    if (keepGoing && recording) {
      startedAt = Date.now();
      lines = [];
      chars = 0;
      cut = false;
      bbLog('rec', 'resume', { prevReason: reason });
    } else {
      recording = false;
      stopHourTimer();
    }
  } finally {
    rolling = false;
  }
}

/** Выход из партии («домик»): файл по сессии, если включён режим и запись идёт. */
export function bbSessionRoll() {
  if (recording && modes.session) void bbFinalize('session', true);
}

/** Закрытие вкладки без «домика» — пытаемся спасти буфер (fire-and-forget). */
export function bbPageHide() {
  if (recording && lines.length > 4) void bbFinalize('exit', false);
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
    if (lines.length >= MAX_LINES) {
      cut = true;
      lines.push(JSON.stringify({ ts: Date.now(), cat: 'rec', ev: 'cut', d: { max: MAX_LINES } }));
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

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => bbPageHide());

export async function bbWipe(): Promise<number> {
  try {
    const all = await idbAll<BbFileRec>('bbfiles');
    for (const e of all) await idbDel('bbfiles', e.key);
    return all.length;
  } catch {
    return 0;
  }
}
