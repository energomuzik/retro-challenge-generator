import { bbLog } from './blackbox'; // v0.211 чёрный ящик
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from './store';
import { seedCoreFromYandex, CORES_YANDEX_URL } from './yandexCores'; // v0.160: резерв ядер с Яндекс Диска автора
import { FAMILY_RETRO, FAMILY_GPAD_DEFAULT, FAMILY_PAD_FIELD, FAMILY_ACTIONS,
  type PadFamily } from './input';

/* ЯДРА ВНУТРИ САЙТА: все файлы эмулятора (загрузчик, ядра, распаковщик,
   локализация) лежат в public/emulatorjs/data и отдаются с того же адреса,
   что и сама игра — интернет при запуске рома больше не нужен. Интернет-CDN
   остался только запасным источником (перебор баз ниже, при сбое). */
const LOCAL_DATA = (() => {
  const b = document.baseURI.endsWith('/') ? document.baseURI : document.baseURI + '/';
  return new URL('emulatorjs/data/', b).href;
})();
const CDN_FALLBACKS = [
  'https://cdn.emulatorjs.org/stable/data/',
  'https://cdn.emulatorjs.org/4.2.3/data/',
];
/* Порядок источников ядра: СВОЙ сайт → CDN stable → CDN 4.2.3 (версия бандла).
   Прежнее зеркало static.emulatorjs.org удалено — домен больше не отвечает. */
const CORE_BASES: string[] = [LOCAL_DATA, ...CDN_FALLBACKS];
/* Максимум АВТОПЕРЕЗАПУСКОВ ядра при сбое загрузки (см. автоповтор ниже).
   После исчерпания остаётся ручная кнопка «Попробовать снова». */
const AUTO_RETRY_MAX = 3;

/* v0.128: АВАРИЙНАЯ ОЧИСТКА кэшей EmulatorJS (IndexedDB EmulatorJS-core/-bios/-roms/-states).
   Диагноз «Uncaught RuntimeError: null function…» на КАЖДОМ запуске рома: при переполнении
   диска C браузер мог записать в свой кэш ОБРЕЗАННЫЙ файл ядра — WebAssembly-модуль
   собирается кривым и падает при первом вызове функции. Лечится только выкидыванием
   кэша: чистим ТОЛЬКО кэши эмулятора — ромы/сохранения/карты приложения лежат в
   СВОЕЙ базе retropolia-db и не пострадают. */
async function wipeEmulatorCache(): Promise<void> {
  const names = ['EmulatorJS-core', 'EmulatorJS-bios', 'EmulatorJS-roms', 'EmulatorJS-states'];
  for (const n of names) {
    try {
      await new Promise<void>((res) => {
        try {
          const rq = indexedDB.deleteDatabase(n);
          rq.onsuccess = () => res();
          rq.onerror = () => res();
          rq.onblocked = () => res(); // база занята живым iframe — попадёт под чистку после его закрытия
        } catch { res(); }
      });
    } catch { /* noop */ }
  }
}

/* v0.189: момент последнего СТАРТА ядра (каждый запуск/перезапуск/загрузка сохранения
   обновляет). Читают мониторы кодовых условий в GameScreen: условие поражения
   (codeFail) не проверяется первые FAIL_ARM_MS после старта — сохранение (EJS_loadStateURL)
   применяется ПОСЛЕ старта ядра, и в этом окне игра живёт на свежей памяти. */
export const emuBootStamp = { ts: 0 };

/* v0.210 ЯДРО NES-РОМА ПО ЧИПУ: у fceumm СЛОМАНА загрузка сейвов игр на чипах Konami VRC
   (мапперы 21–26: VRC2/VRC4/VRC6/VRC7): СОБСТВЕННОЕ сохранение такого рома падает при загрузке
   «function signature mismatch» — воспроизведено на роме Contra (J) [!].nes (mapper 23, VRC2)
   на чистом round-trip: записал → загрузил → краш, всегда и при любых регионах. Американская
   Contra (мапперы не VRC) и Gimmick (Sunsoft FME-7, mapper 69) — работают. Ядро nestopia те же
   сейвы для этого рома пишет и читает БЕЗ ошибок (проверено round-trip'ом). Поэтому NES-ром с
   VRC-маппером запускается на nestopia — и в игре, и в «Запуске эмулятора» редактора. */
export function nesCoreForRom(romData: ArrayBuffer | Uint8Array | null | undefined): 'nes' | 'nestopia' {
  try {
    const b = romData instanceof Uint8Array ? romData : romData ? new Uint8Array(romData) : null;
    if (!b || b.length < 16 || b[0] !== 0x4e || b[1] !== 0x45 || b[2] !== 0x53 || b[3] !== 0x1a) return 'nes';
    const mapper = ((b[7] & 0xf0) | (b[6] >> 4));
    return mapper >= 21 && mapper <= 26 ? 'nestopia' : 'nes';
  } catch { return 'nes'; }
}

export interface SegaApi {
  snapshot: () => Promise<string | null>; // base64-состояние ядра (живое, без перезапуска)
  /** Перезапуск ядра с применением сохранения (null = старт с начала).
   *  Использует документированный EJS_loadStateURL — гарантированно работает. */
  loadSaveReliable: (b64: string | null) => void;
  /* v0.180: SegaApi.importSram УДАЛЁН (заказчик: «давай удалим загрузку .srm/.sav —
   *  оно будет отвлекать игрока, буду делать базу сам») — механика v0.179 снята целиком. */
  pause: (p: boolean) => void; // живая пауза (без перезапуска)
  /** Снимок текущего кадра (dataURL jpeg) для трансляции соперникам. */
  captureFrame: () => Promise<string | null>;
  /** Открыть встроенное меню настроек EmulatorJS (клавиатура + геймпад). */
  openSettings: () => void;
  /** v0.68 CodeSearch: ЖИВОЕ представление памяти ядра (WebAssembly heap).
   *  iframe с эмулятором того же происхождения (srcDoc), поэтому родитель читает
   *  и пишет байты напрямую. Представление НЕЛЬЗЯ кэшировать: при росте памяти
   *  ядро пересоздаёт буфер — вызывайте перед каждым использованием.
   *  null — ядро ещё не поднялось (не готово). */
  getHeap: () => Uint8Array | null;
  /** v0.199 CodeSearch «спрайт на экране»: ХОЛСТ игры (тот же iframe srcDoc — то же
   *  происхождение, картинка читается). Рисуем его в панель выбора спрайта, чтобы
   *  кликнуть прямо по спрайту на экране. null — ядро не поднялось. */
  getCanvas: () => HTMLCanvasElement | null;
}

function coreFor(ext: string): string {
  if (ext === 'sms') return 'segaMS';
  if (ext === 'gg') return 'segaGG';
  if (ext === 'nes') return 'nes';
  if (ext === 'sfc' || ext === 'smc' || ext === 'fig' || ext === 'snes') return 'snes';
  if (ext === 'gb' || ext === 'gbc') return 'gb';
  if (ext === 'gba') return 'gba';
  if (ext === '32x') return 'sega32x';
  if (ext === 'a26') return 'atari2600';
  if (ext === 'pce') return 'pce';
  return 'segaMD'; // md, gen, bin
}

/* Семейство раскладки по ядру EmulatorJS (см. FAMILY_* в input.ts).
   Game Boy/Color использует NES-семейство (у gambatte те же RetroPad-индексы,
   что и у fceumm), SEGA 32X — SEGA-семейство (picodrive следует той же
   конвенции индексов, что и genesis_plus_gx). */
const CORE_FAMILY: Record<string, PadFamily> = {
  nes: 'nes', gb: 'nes',
  segaMD: 'sega', segaMS: 'sega', segaGG: 'sega', sega32x: 'sega',
  snes: 'snes', gba: 'gba', pce: 'pce', atari2600: 'a26',
};

/**
 * Эмулятор (EmulatorJS) в изолированном iframe — SEGA MD/MS/GG/32X, NES,
 * SNES, Game Boy/Color, GBA, Atari 2600, PC Engine.
 *
 * — ЯДРА И ФАЙЛЫ ЭМУЛЯТОРА лежат ВНУТРИ САЙТА (public/emulatorjs/data; источник
 *   — официальный CDN EmulatorJS 4.2.3 stable, файлы не менялись): загрузчик,
 *   genesis_plus_gx (SEGA MD/Genesis + Game Gear), smsplus (Master System),
 *   picodrive (SEGA 32X), fceumm (NES), snes9x (SNES), gambatte (Game
 *   Boy/Color), mgba (GBA), stella2014 (Atari 2600), mednafen_pce (PC Engine),
 *   распаковщик 7z/zip/rar и русская локализация. При сбое —
 *   автоперебор источников: свой сайт → CDN stable → CDN 4.2.3.
 * — Сохранения грузятся перезапуском ядра с EJS_loadStateURL (единственный
 *   надёжный путь в stable-версии EmulatorJS). Ядро при этом берётся из кэша
 *   браузера — повторного скачивания нет, только быстрый рестарт (~1–2 c).
 * — Пауза — «живая», без перезапуска: применяется каскадом
 *   (EJS_emulator.pause → gameManager.pause → blur-событие) с повторами первые
 *   секунды после старта — гонка с инициализацией ядра исключена.
 * — Звук: при размонтировании iframe браузер гарантированно глушит все его
 *   аудиоконтексты и воркеры — «звук прошлого рома» невозможен.
 */
export default function SegaBox({
  romData,
  ext,
  core,
  initialState,
  paused,
  pausedHint,
  onApi,
  onSettingsFail,
  onSaveDropped,
  remapSpec,
  chaos,
}: {
  romData: ArrayBuffer;
  ext: string;
  /** Ядро EmulatorJS напрямую ('nes', 'segaMD'…). Если не задано — выбирается по расширению файла. */
  core?: string;
  initialState?: string | null;
  paused?: boolean;
  pausedHint?: string;
  onApi?: (api: SegaApi) => void;
  /** Вызывается, если встроенное меню настроек не удалось открыть программно. */
  onSettingsFail?: () => void;
  /** v0.208: впечённое сохранение НЕСОВМЕСТИМО с ядром (второй WASM-краш подряд — «function
   *  signature mismatch»: состояние создано другой сборкой ядра). SegaBox сбросил его и
   *  перезапустил игру С НАЧАЛА; родитель должен считать сейв отсутствующим — баннер и гейт
   *  кодовых условий («СОХРАНЕНИЕ НЕ НАЙДЕНО», v0.190) включаются сами. */
  onSaveDropped?: () => void;
  /** Пользовательская раскладка: для каждой кнопки — индекс RetroPad и выбранная
   *  клавиша (e.key, нижний регистр). Применяется слоем переназначения, не трогая
   *  внутренние настройки ядра. */
  remapSpec?: { idx: number; key: string }[];
  /** Активные пакости (ChaosKind): искажения картинки/скорости/ввода. */
  chaos?: string[];
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const onSettingsFailRef = useRef(onSettingsFail);
  onSettingsFailRef.current = onSettingsFail;
  const onSaveDroppedRef = useRef(onSaveDropped);
  onSaveDroppedRef.current = onSaveDropped;
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  // номер текущей попытки загрузки ядра (виден в оверлее «ЗАГРУЗКА ЯДРА SEGA…»)
  const [loadAttempt, setLoadAttempt] = useState(0);
  /* v0.160: подсказка при ДОЛГОЙ загрузке ядра (у одного из игроков загрузка висела на «0.0 mb»):
     через 45 с непрерывного «ЗАГРУЗКА ЯДРА…» объясняем две самые частые причины
     (переполненная память устройства, где браузеру некуда кэшировать ядро, и провайдер,
     тормозящий доступ к сайту) и что делать — ждать автоповторы (они перебирают запасной CDN)
     или сменить сеть. */
  const [slowTip, setSlowTip] = useState(false);
  /* v0.160: строка прогресса РЕЗЕРВА («⚡ РЕЗЕРВ: ЯНДЕКС ДИСК — FCEUMM-WASM.DATA 42%») —
     видна в оверлее загрузки, пока ядро докачивается с Яндекс Диска автора. */
  const [yanNote, setYanNote] = useState<string | null>(null);
  // v0.160: резерв включён в Опциях? (по умолчанию ВЫКЛ — заказчик: «по дефолту пускай
  // скачивание с яндекс диска пускай будет выключена»; включает осознанно тот, у кого ядро не качается)
  const coresYandexOn = useApp((st) => st.options.coresYandex === true);
  const coresYandexOnRef = useRef(coresYandexOn);
  coresYandexOnRef.current = coresYandexOn;
  // АВТОПОВТОР: сколько раз ядро перезапускалось из-за сбоя загрузки (сбой CDN/сети/зависание).
  // Готовность сбрасывает счётчик; после AUTO_RETRY_MAX остаётся кнопка «Попробовать снова».
  const [autoRetry, setAutoRetry] = useState(0);
  const [badRom, setBadRom] = useState(false); // v0.128: ром пустой/битый — внятная ошибка вместо бесконечных перезапусков
  const pausedRef = useRef(paused ?? false);
  pausedRef.current = paused ?? false;
  const pendingRef = useRef<Record<string, (s: string | null) => void>>({});
  const readyRef = useRef(false);
  // получили ли хоть одно «hello» от iframe (для точного сторожевого таймера)
  const gotHelloRef = useRef(false);
  const wasmFixRef = useRef(false); // v0.128: аварийную чистку кэша EmulatorJS делаем ОДИН раз за жизнь компонента
  const stateDroppedRef = useRef(false); // v0.208: несовместимое сохранение уже сброшено (старт с начала)
  /* v0.209 ПОДБОР СБОРКИ ЯДРА ПОД СОХРАНЕНИЕ: у каждого ядра EmulatorJS ДВА варианта сборки —
     современная и legacy (выбор зависит от WebGL2/драйвера в момент запуска). Сохранение
     связывается со СБОРКОЙ: записанное на одной — навсегда падает на другой с «function
     signature mismatch» (пересборки на CDN 3–10 декабря и смена драйвера/браузера делают
     это ОРГАННО). Лестница при краше с впечённым сейвом: краш1 → пробуем legacy, краш2 →
     современную, краш3 → сейв действительно бит → сброс (старт с начала). */
  const coreVariantRef = useRef(0); // 0 = авто (по браузеру), 1 = legacy, 2 = современная
  const badRomRef = useRef(false); // v0.128: ром пустой/битый — не перезапускать автоповтором, показать внятную ошибку
  const romNameRef = useRef('game.' + (ext || 'md'));
  const romDataRef = useRef(romData);
  romDataRef.current = romData;
  // Сохранение, которое нужно применить при старте ядра (EJS_loadStateURL).
  // null = старт с начала рома. Меняется через loadSaveReliable → перезапуск.
  const bootStateRef = useRef<string | null>(initialState ?? null);
  const [bootTick, setBootTick] = useState(0);
  // ядро уже поднималось в этом экземпляре? (для лёгкого оверлея перезапуска вместо полной загрузки)
  const firstBootRef = useRef(false);

  const resolvedCore = core ?? coreFor(ext);
  const padFamily = CORE_FAMILY[resolvedCore] ?? 'sega';
  const coreLabel =
    resolvedCore === 'nes' ? 'NES'
    : resolvedCore === 'segaMS' ? 'SEGA MASTER SYSTEM'
    : resolvedCore === 'segaGG' ? 'SEGA GAME GEAR'
    : resolvedCore === 'snes' ? 'SNES'
    : resolvedCore === 'gb' ? 'GAME BOY'
    : resolvedCore === 'gba' ? 'GAME BOY ADVANCE'
    : resolvedCore === 'sega32x' ? 'SEGA 32X'
    : resolvedCore === 'atari2600' ? 'ATARI 2600'
    : resolvedCore === 'pce' ? 'PC ENGINE'
    : 'SEGA';

  // Документ iframe строится СИНХРОННО — iframe получает srcDoc уже при первом
  // рендере (нет состояния «html ещё null»). nonce гарантирует уникальность строки
  // при каждом rebuild, bootStateRef «впекается» как EJS_loadStateURL.
  const remapJson = JSON.stringify(remapSpec ?? []);
  const remapJsonRef = useRef(remapJson);
  remapJsonRef.current = remapJson;
  const chaosJson = JSON.stringify(chaos ?? []);
  const chaosJsonRef = useRef(chaosJson);
  chaosJsonRef.current = chaosJson;
  /* v0.57: выбранный в опциях NTSC-режим (0/1/2/3) — живо применяется к эмулятору:
     «Мягкий CRT» (2) размывает сам кадр внутри iframe, режим зашивается в HTML
     при пересборке и меняется на лету через postMessage set-crt */
  const ntscMode = useApp((st) => st.options.ntscMode ?? 0);
  const ntscModeRef = useRef(ntscMode);
  ntscModeRef.current = ntscMode;
  /* v0.121: счётчик FPS на экране эмулятора — включается в Опциях («Экран и фильтры»);
     начальное состояние зашивается в HTML при сборке iframe, живая смена —
     postMessage show-fps (без перезапуска ядра) */
  const showFps = useApp((st) => st.options.showFps ?? false);
  const showFpsRef = useRef(showFps);
  showFpsRef.current = showFps;

  const html = useMemo(() => {
    const opts = useApp.getState().options;
    const volume = Math.max(0, Math.min(1, opts.emuVolume ?? 1));
    const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    return buildHtml(resolvedCore, padFamily, volume, CORE_BASES, bootStateRef.current, nonce, remapJsonRef.current, chaosJsonRef.current, ntscModeRef.current, showFpsRef.current, coreVariantRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedCore, padFamily, romData, bootTick]);

  // живое применение пакостей — без перезапуска ядра
  useEffect(() => {
    if (status !== 'ready') return;
    try { frameRef.current?.contentWindow?.postMessage({ type: 'set-chaos', list: chaos ?? [] }, '*'); } catch { /* noop */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaosJson, status]);

  // v0.57: живая смена NTSC-режима внутри эмулятора (без перезапуска ядра)
  useEffect(() => {
    if (status !== 'ready') return;
    try { frameRef.current?.contentWindow?.postMessage({ type: 'set-crt', m: ntscMode }, '*'); } catch { /* noop */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ntscMode, status]);

  // v0.121: живое включение/выключение счётчика FPS (без перезапуска ядра);
  // при пересборке iframe начальное состояние уже зашито в HTML (showFpsRef)
  useEffect(() => {
    if (status !== 'ready') return;
    try { frameRef.current?.contentWindow?.postMessage({ type: 'show-fps', on: showFps }, '*'); } catch { /* noop */ }
  }, [showFps, status, bootTick]);

  // Живая громкость — без перезапуска ядра (встроенная панель со звуком спрятана).
  // Шлём при старте и при каждом изменении опций; работает и для NES, и для SEGA.
  const emuVol = useApp((s) => Math.max(0, Math.min(1, s.options.emuVolume ?? 1)));
  useEffect(() => {
    if (status !== 'ready') return;
    try { frameRef.current?.contentWindow?.postMessage({ type: 'set-volume', v: emuVol }, '*'); } catch { /* noop */ }
  }, [emuVol, status, bootTick]);

  // живое обновление раскладки — без перезапуска ядра.
  // Первая отправка (при старте) — молча; последующие — по сохранению в редакторе,
  // поэтому по их результату показываем уведомление.
  const remapSentRef = useRef(false);
  const announceRef = useRef(false);
  useEffect(() => {
    if (status !== 'ready') return;
    if (remapSentRef.current) announceRef.current = true;
    remapSentRef.current = true;
    try { frameRef.current?.contentWindow?.postMessage({ type: 'set-remap-spec', spec: remapSpec ?? [] }, '*'); } catch { /* noop */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remapJson, status]);

  // Слушатель сообщений — один на всё время жизни компонента (работает через ref'ы,
  // поэтому не зависит от пересоздания iframe при смене bootTick).
  useEffect(() => {
    const sendBoot = () => {
      try {
        /* v0.128: пустой/обрезанный ром (переполненный диск C мог недописать блоб в IndexedDB)
           раньше запускал ядро в никуда — вечная загрузка/невнятные ошибки ядра. Теперь —
           внятная ошибка без автоповторов: перезагрузите ром в «Запусках эмулятора». */
        const rom = romDataRef.current;
        if (!rom || rom.byteLength < 512) {
          bbLog('emu', 'badRom', { len: rom ? rom.byteLength : 0 }); // v0.211
          badRomRef.current = true;
          setBadRom(true);
          setStatus('error');
          return;
        }
        /* v0.189: штамп старта ядра — мониторы кодовых условий (GameScreen) по нему
           держат грейс на загрузку сохранения: EJS_loadStateURL применяется ПОСЛЕ
           старта ядра, и в окне ~0.5–2 с игра живёт на свежей памяти (HP=0 и т.п.) */
        emuBootStamp.ts = Date.now();
        bbLog('emu', 'bootStart', { variant: coreVariantRef.current, hasState: !!bootStateRef.current }); // v0.211
        frameRef.current?.contentWindow?.postMessage({ type: 'boot', rom: romDataRef.current, name: romNameRef.current }, '*');
      } catch { /* noop */ }
    };
    const onMsg = (e: MessageEvent) => {
      const frame = frameRef.current;
      if (frame && e.source && e.source !== frame.contentWindow) return;
      const d = e.data as { type?: string; state?: string | null; reqId?: string; wasm?: number } | null;
      if (!d || typeof d.type !== 'string') return;
      if (d.type === 'ejs-fatal') {
        bbLog('emu', 'fatal', { wasm: d.wasm ?? 0, variant: coreVariantRef.current, hadState: !!bootStateRef.current, msg: (d as { msg?: string }).msg }); // v0.211 чёрный ящик
        /* v0.128: ядро упало с WASM-ошибкой («null function» — битый кэш ядра с переполненного
           диска). Один раз за жизнь компонента: перемонтируем iframe (освобождает базы),
           чистим кэши EmulatorJS, перемонтируем ещё раз — уже с чистым кэшем.
           v0.208: ЕСЛИ краш повторился при впечённом сохранении — состояние НЕСОВМЕСТИМО
           с ядром («function signature mismatch»: сейв создан другой сборкой ядра — сайт
           обновился, ядро докачалось с другого источника). Лечение v0.128 уже потрачено,
           и каждый перезапуск С ЭТИМ ЖЕ сейвом падает снова — вечный экран «ЯДРО
           ЭМУЛЯТОРА ПОВРЕЖДЕНО», задание неиграбельно (а при поимке Френди — вечное
           перетаскивание между приставками: задание открывается, ядро падает, игра
           «не запускается»). Роняем состояние: ядро стартует С НАЧАЛА рома — задание
           играбельно; родителю уходит onSaveDropped (баннер «СОХРАНЕНИЕ…» + гейт кодовых
           условий как в v0.190). Лечится на будущее: пересохранить задание в редакторе
           на текущей версии сайта. */
        if ((d.wasm ?? 0) === 1 && bootStateRef.current && coreVariantRef.current === 0) {
          /* v0.209 краш1 С ВПЕЧЁННЫМ СОХРАНЕНИЕМ: кэш ядра НЕ ТРОГАЕМ (он мог быть СОВМЕСТИМ
             с сейвом — v0.128-чистка его безвозвратно уничтожала!). Пробуем ДРУГУЮ сборку ядра:
             сейвы связываются со сборкой (legacy/современная — см. coreVariantRef). */
          wasmFixRef.current = true;
          coreVariantRef.current = 1;
          useApp.getState().toast('Сохранение не подошло этой сборке ядра — пробую сборку legacy…', 'info');
          setBootTick((t) => t + 1); // простой перезапуск с тем же сейвом и другой сборкой
        } else if ((d.wasm ?? 0) === 1 && bootStateRef.current && coreVariantRef.current === 1) {
          coreVariantRef.current = 2;
          useApp.getState().toast('Сохранение не подошло сборке legacy — пробую современную сборку ядра…', 'info');
          setBootTick((t) => t + 1);
        } else if ((d.wasm ?? 0) === 1 && bootStateRef.current && !stateDroppedRef.current) {
          /* v0.208 краш3: обе сборки упали — сейв действительно бит/чужой. Сбрасываем и
             стартуем С НАЧАЛА (родителю onSaveDropped → баннер + гейт кодовых условий v0.190).
             Кэш ядра чистим ТОЛЬКО здесь: сейв уже сброшен, совместимая сборка не теряется,
             а битая запись кэша (v0.128) вылечится перекачкой с сайта. */
          stateDroppedRef.current = true;
          coreVariantRef.current = 0;
          bootStateRef.current = null;
          console.warn('ejs-fatal: сейв сброшен после трёх крашей, отпечаток:', (d as { msg?: string }).msg ?? 'нет'); // v0.209: стек для диагностики
          useApp.getState().toast('Сохранение повреждено или от другой игры — игра перезапущена С НАЧАЛА (кодовые условия отключены)', 'err');
          try { onSaveDroppedRef.current?.(); } catch { /* колбэк не критичен */ }
          void (async () => {
            setBootTick((t) => t + 1); // закрыть старый iframe — отпустить базы EmulatorJS
            await wipeEmulatorCache();
            setBootTick((t) => t + 1); // перезапуск на чистом кэше
          })();
        } else if ((d.wasm ?? 0) === 1 && !wasmFixRef.current) {
          /* v0.128 краш БЕЗ сохранения («null function» — битый кэш ядра): как было */
          wasmFixRef.current = true;
          useApp.getState().toast('Ядро эмулятора повреждено в кэше браузера — чищу кэш эмулятора и перезапускаю…', 'info');
          void (async () => {
            setBootTick((t) => t + 1); // закрыть старый iframe — отпустить базы EmulatorJS
            await wipeEmulatorCache();
            setBootTick((t) => t + 1); // перезапуск на чистом кэше
          })();
        }
        return;
      }
      if (d.type === 'ejs-hello') {
        gotHelloRef.current = true; // iframe жив и отвечает — скрипт цел
        sendBoot();
      } else if (d.type === 'ejs-ready') {
        readyRef.current = true;
        firstBootRef.current = true; // ядро поднялось — следующие перезапуски будут «лёгкими»
        setStatus('ready');
        // применим текущую паузу сразу после старта (сохранение уже «впечено» через EJS_loadStateURL)
        try { frameRef.current?.contentWindow?.postMessage({ type: 'pause', paused: pausedRef.current }, '*'); } catch { /* noop */ }
      } else if (d.type === 'ejs-state' && !(d as { reqId?: string }).reqId) { // v0.212 телеметрия применения сохранения (БЕЗ reqId)
        // v0.214 БАГФИКС: ветка раньше ловила ВСЕ 'ejs-state', включая ответы снапшота на
        // get-state (они несут reqId) — pending вечно ждал таймаут 3.5 с → resolve(null) →
        // «Эмулятор ещё не готов» в редакторе сохранений. Ответы С reqId теперь идут ниже.
        bbLog('emu', 'stateApplied', { ok: (d as { ok?: number }).ok ?? 0, ms: (d as { ms?: number }).ms, err: (d as { err?: string }).err });
      } else if (d.type === 'ejs-paused') { // v0.212 чёрный ящик: ФАКТИЧЕСКИЕ переходы паузы ядра
        bbLog('emu', 'paused', { p: (d as { p?: number }).p, ms: (d as { ms?: number }).ms });
      } else if (d.type === 'ejs-start') { // v0.213 чёрный ящик: ядро РЕАЛЬНО стартовало (первый кадр)
        bbLog('emu', 'coreStart', { ms: (d as { ms?: number }).ms });
      } else if (d.type === 'ejs-stateCore') { // v0.213 чёрный ящик: начальный сейв ПРИМЕНЁН в ядро
        bbLog('emu', 'stateCore', { ms: (d as { ms?: number }).ms, bytes: (d as { bytes?: number }).bytes });
      } else if (d.type === 'ejs-retrying') {
        // ядро не скачалось с первого раза — идёт автоповтор
        setLoadAttempt((d as { attempt?: number }).attempt ?? 0);
      } else if (d.type === 'ejs-remap-status') {
        const rs = d as { direct?: number; rewrite?: number };
        const applied = (rs.direct ?? 0) + (rs.rewrite ?? 0);
        if (announceRef.current) {
          announceRef.current = false;
          useApp.getState().toast(
            applied > 0 ? `Раскладка применена (${applied} кнопок)` : 'Не удалось применить раскладку — попробуйте другие клавиши',
            applied > 0 ? 'ok' : 'err',
          );
        }
      } else if (d.type === 'ejs-controls-live') {
        const ok = !!(d as { ok?: boolean }).ok;
        useApp.getState().toast(
          ok ? 'Раскладка применена' : 'Раскладка сохранена — полностью применится при следующем запуске эмулятора',
          ok ? 'ok' : 'info',
        );
      } else if (d.type === 'ejs-settings-failed') {
        onSettingsFailRef.current?.();
      } else if (d.type === 'ntsc-fallback') {
        // v0.92: конвейеру «Композит NES» не хватило производительности — эмулятор сам откатился
        // на «Мягкий CRT»; синхронизируем опции (выбор сохранится) и объясняем игроку тостом
        useApp.getState().setOptions({ ntscMode: 2 });
        useApp.getState().toast('«Композит NES» выключился сам — компьютеру тяжело. Включён «Мягкий CRT»', 'info');
      } else if (d.type === 'ejs-error') {
        setStatus((prev) => (prev === 'ready' ? prev : 'error'));
      } else if ((d.type === 'ejs-state' || d.type === 'ejs-frame') && d.reqId) {
        const cb = pendingRef.current[d.reqId];
        if (cb) {
          delete pendingRef.current[d.reqId];
          cb(d.state ?? null);
        }
      }
    };
    window.addEventListener('message', onMsg);
    return () => {
      window.removeEventListener('message', onMsg);
      pendingRef.current = {};
    };
  }, []);

  // API стабилен (внутри — только ref'ы и setBootTick), отдаём его родителю один раз.
  useEffect(() => {
    const api: SegaApi = {
      snapshot: () =>
        new Promise<string | null>((resolve) => {
          const reqId = 's' + Math.random().toString(36).slice(2);
          pendingRef.current[reqId] = resolve;
          try { frameRef.current?.contentWindow?.postMessage({ type: 'get-state', reqId }, '*'); } catch { /* noop */ }
          setTimeout(() => {
            if (pendingRef.current[reqId]) {
              delete pendingRef.current[reqId];
              resolve(null);
            }
          }, 3500);
        }),
      loadSaveReliable: (b64) => {
        bootStateRef.current = b64 ?? null;
        setBootTick((t) => t + 1); // перестроить html + перемонтировать iframe → сохранение применится при старте
      },
      pause: (p) => {
        try { frameRef.current?.contentWindow?.postMessage({ type: 'pause', paused: !!p }, '*'); } catch { /* noop */ }
      },
      openSettings: () => {
        try { frameRef.current?.contentWindow?.postMessage({ type: 'open-settings' }, '*'); } catch { /* noop */ }
      },
      getHeap: () => {
        try {
          const w = frameRef.current?.contentWindow as (Window & { EJS_emulator?: { gameManager?: { Module?: { HEAPU8?: Uint8Array } }; Module?: { HEAPU8?: Uint8Array } } }) | null | undefined;
          const emu = w?.EJS_emulator;
          const heap = emu?.gameManager?.Module?.HEAPU8 ?? emu?.Module?.HEAPU8;
          return heap && heap.length > 0 ? heap : null;
        } catch { return null; }
      },
      getCanvas: () => {
        try {
          const doc = frameRef.current?.contentDocument;
          const cv = doc ? doc.querySelector('canvas') : null;
          return cv && cv.width > 0 ? (cv as HTMLCanvasElement) : null;
        } catch { return null; }
      },
      captureFrame: () =>
        new Promise<string | null>((resolve) => {
          const reqId = 'f' + Math.random().toString(36).slice(2);
          pendingRef.current[reqId] = resolve;
          try { frameRef.current?.contentWindow?.postMessage({ type: 'get-frame', reqId }, '*'); } catch { /* noop */ }
          setTimeout(() => {
            if (pendingRef.current[reqId]) {
              delete pendingRef.current[reqId];
              resolve(null);
            }
          }, 1500);
        }),
    };
    onApi?.(api);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Каждый (пере)запуск: статус loading + сторожевые таймеры.
  // 1) 20 с: если iframe за 20 секунд не прислал даже «hello» — встроенный скрипт бит (или
  //    ядро не грузится вовсе) → ошибка (и дальше автоповтор).
  // 2) 90 с: «hello» пришло, но ядро так и не поднялось (медленный/зависший CDN, оборванная
  //    загрузка .wasm) → тоже ошибка: лучше перезапустить с другим зеркалом, чем висеть вечно.
  useEffect(() => {
    setStatus('loading');
    setLoadAttempt(0);
    setSlowTip(false); // v0.160: подсказка заново на каждой попытке
    readyRef.current = false;
    gotHelloRef.current = false;
    const t = setTimeout(() => {
      if (!readyRef.current && !gotHelloRef.current) setStatus((prev) => (prev === 'ready' ? prev : 'error'));
    }, 20000);
    const t2 = setTimeout(() => {
      if (!readyRef.current) setStatus((prev) => (prev === 'ready' ? prev : 'error'));
    }, 90000);
    const t3 = setTimeout(() => setSlowTip(true), 45000); // v0.160: загрузка явно буксует — объясним
    return () => { clearTimeout(t); clearTimeout(t2); clearTimeout(t3); };
  }, [bootTick]);

  /* v0.160: РЕЗЕРВ ЯНДЕКС.ДИСКА — если загрузка ядра буксует («0.0 mb» у игрока из южного
     региона: провайдер режет большие файлы с сайта), через 8 с после старта попытки тихо
     докачиваем ядро с публичной папки автора на Яндекс Диске и подкладываем в кэш
     EmulatorJS (IndexedDB) — пересобранный iframe находит ядро в кэше мгновенно.
     РЕЗЕРВ ПО УМОЛЧАНИЮ ВЫКЛЮЧЕН — работает только с галочкой в Опциях (блок «Ядро
     эмулятора»); у кого ядро качается с сайта, галочку не включают и Яндекса не видят. */
  useEffect(() => {
    if (!CORES_YANDEX_URL || badRomRef.current) return; // ссылка автора не подключена / битый ром — резерв ни при чём
    let cancelled = false;
    const kick = () => {
      if (cancelled || readyRef.current || badRomRef.current) return;
      if (!coresYandexOnRef.current) return;
      void seedCoreFromYandex(resolvedCore, (note) => { if (!cancelled) setYanNote(note); })
        .then((added) => {
          if (cancelled) return;
          setYanNote(null);
          if (added > 0 && !readyRef.current) setBootTick((t) => t + 1); // свежий iframe → ядро из кэша
        })
        .catch(() => { if (!cancelled) setYanNote(null); }); // резерв не сработал — живём как раньше
    };
    const t4 = setTimeout(kick, 8000);
    return () => { cancelled = true; clearTimeout(t4); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootTick]);

  /* АВТОПОВТОР ЗАГРУЗКИ (v0.43.0): раньше при сбое CDN ядро показывало ошибку «перезапустите ром»
     и всё — в RUBG из-за этого чаще всего «не подгружался эмулятор» (личный ром у каждого игрока,
     все стартуют одновременно и нагружают CDN). Теперь ошибка = ДО 3 автоперезапусков iframe:
     заново грузится loader.js с ДРУГОГО зеркала (зеркала перебирает и внутренний цикл iframe),
     уже скачанное браузер берёт из кэша. Готовность сбрасывает счётчик. */
  useEffect(() => {
    if (status !== 'ready') return;
    setAutoRetry(0); // ядро поднялось — счётчик автоповторов в ноль
  }, [status]);
  useEffect(() => {
    if (status !== 'error') return;
    if (badRomRef.current) return; // v0.128: битый ром — автоповтор бессмыслен, ждём новый файл от пользователя
    if (autoRetry >= AUTO_RETRY_MAX) return;
    /* v0.160: на СБОЕ резерв с Яндекс Диска пробуем сразу — 8 секунд ждать незачем.
       Кики идемпотентны (модуль не качает один файл дважды), повторный вызов безопасен. */
    if (CORES_YANDEX_URL && coresYandexOnRef.current) {
      void seedCoreFromYandex(resolvedCore)
        .then((added) => { if (added > 0 && !readyRef.current) setBootTick((t) => t + 1); })
        .catch(() => { /* резерв не сработал — обычный автоповтор продолжается */ });
    }
    const t = setTimeout(() => {
      setAutoRetry((n) => n + 1);
      setBootTick((t2) => t2 + 1); // пересобрать srcDoc + перемонтировать iframe — полная новая попытка
    }, 2500);
    return () => clearTimeout(t);
  }, [status, autoRetry, badRom]);

  // внешняя пауза — сообщением в работающее ядро
  useEffect(() => {
    if (status !== 'ready') return;
    bbLog('emu', 'pauseCmd', { p: !!paused }); // v0.212 чёрный ящик
    try { frameRef.current?.contentWindow?.postMessage({ type: 'pause', paused: !!paused }, '*'); } catch { /* noop */ }
  }, [paused, status]);

  return (
    <div className="relative w-full aspect-[4/3] bg-black border-[3px] border-edge shadow-[0_0_40px_rgba(255,139,63,0.12)] overflow-hidden">
      <iframe
        key={bootTick}
        ref={frameRef}
        title="SEGA Emulator"
        srcDoc={html}
        className="absolute inset-0 w-full h-full border-0"
        allow="autoplay; fullscreen; gamepad"
      />
      {paused && status === 'ready' && (
        <div className="absolute inset-0 z-20 bg-[rgba(4,6,14,0.6)] flex flex-col items-center justify-center gap-2 pointer-events-none">
          <span className="font-pixel text-[10px] text-gold blink-hard">{pausedHint ? 'ОЖИДАНИЕ' : 'ПАУЗА'}</span>
          {pausedHint && <span className="text-[11px] text-dim">{pausedHint}</span>}
        </div>
      )}
      {status === 'loading' && !firstBootRef.current && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#05070f]">
          <span className="font-pixel text-[9px] text-magma blink-hard">
            ЗАГРУЗКА ЯДРА {coreLabel}{loadAttempt > 1 ? `… ПОПЫТКА ${loadAttempt}` : '…'}
          </span>
          {autoRetry > 0 && (
            <span className="font-pixel text-[9px] text-gold">
              СБОЙ ЗАГРУЗКИ — АВТОПОВТОР {autoRetry}/{AUTO_RETRY_MAX}
            </span>
          )}
          <span className="text-[11px] text-dim px-6 text-center max-w-sm">
            {loadAttempt > 1 || autoRetry > 0
              ? 'Пробуем следующий источник (свой сайт → запасной CDN). Ядро скачается автоматически.'
              : `Ядра ${coreLabel} теперь лежат ВНУТРИ сайта — CDN не нужен. Дальше браузер берёт их из кэша мгновенно.`}
          </span>
          {slowTip && (
            <span className="text-[10px] text-faint px-6 text-center max-w-sm leading-relaxed border-2 border-edge bg-panel px-4 py-2">
              Долго стоит на 0.0 МБ? Самые частые причины: (1) ПАМЯТЬ устройства переполнена — браузеру некуда кэшировать ядро: освободите место на диске и очистите данные сайта в браузере; (2) провайдер тормозит доступ к сайту: подождите — автоповторы сами переберут запасной CDN, или смените сеть (например, мобильный интернет).
              {CORES_YANDEX_URL && (coresYandexOn
                ? ' Подключён резерв с Яндекс Диска — ядро докачается с него автоматически (следите за строкой «⚡ РЕЗЕРВ» ниже).'
                : ' Ещё вариант — включить резервную загрузку ядер с Яндекс Диска в Опциях (блок «Ядро эмулятора»).')}
            </span>
          )}
          {yanNote && (
            <span className="font-pixel text-[9px] text-gold text-center px-6">{yanNote}</span>
          )}
        </div>
      )}
      {status === 'loading' && firstBootRef.current && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-30 hud-chip pixel-corners px-4 py-1.5">
          <span className="font-pixel text-[8px] text-gold blink-hard">ПЕРЕЗАПУСК С СОХРАНЕНИЕМ…</span>
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#05070f] p-6 text-center">
          {badRom ? (
            <>
              <span className="font-pixel text-[9px] text-coral">ROM-ФАЙЛ ПОВРЕЖДЁН ИЛИ ПУСТ</span>
              <span className="text-[11px] text-dim leading-relaxed max-w-sm">
                Внутри рома меньше половины килобайта — так бывает, когда диск был переполнен и браузер недописал файл в свою библиотеку. Сам ром не спасти: перезагрузите его заново в «Запусках эмулятора» (кнопка «Добавить ромы») — сохранения при этом не пропадут. Если беда со ВСЕМИ ромами — переподключите диск и проверьте, что на нём есть свободное место.
              </span>
            </>
          ) : (
            <>
              <span className="font-pixel text-[9px] text-coral">НЕ УДАЛОСЬ ЗАГРУЗИТЬ ЯДРО</span>
              <span className="text-[11px] text-dim leading-relaxed max-w-sm">
                {autoRetry >= AUTO_RETRY_MAX
                  ? `Автоповторы (${AUTO_RETRY_MAX}) не помогли. Ядра лежат внутри сайта — если не грузятся даже они, проверьте соединение (запасной источник — CDN emulatorjs.org) и попробуйте ещё раз.${CORES_YANDEX_URL ? ' Ещё вариант — резервная загрузка ядра с Яндекс Диска: включите её в Опциях (блок «Ядро эмулятора»), затем нажмите «Попробовать снова».' : ''}`
                  : `Сбой загрузки ядра ${coreLabel} — сейчас перезапустимся автоматически (попытка ${autoRetry + 1} из ${AUTO_RETRY_MAX}). Основной источник — свой сайт, запасной — CDN.`}
              </span>
            </>
          )}
          <button
            onClick={() => { badRomRef.current = false; setBadRom(false); setAutoRetry(0); setBootTick((t) => t + 1); }}
            className="px-4 py-1.5 border-2 border-gold text-gold font-pixel text-[9px] uppercase cursor-pointer hover:bg-gold/10"
          >↻ Попробовать снова</button>
        </div>
      )}
    </div>
  );
}

function buildHtml(core: string, padFamily: PadFamily, volume: number, bases: string[], bootStateB64: string | null, nonce: string, remapJson: string, chaosJson: string, ntscMode: number, showFps: boolean, coreVariant: number): string {
  /* coreVariant: 0 = авто (по браузеру), 1 = принудительно legacy, 2 = принудительно современная —
     v0.209 подбор сборки ядра под сохранение (window.EJS_forceLegacyCore, патч в emulator.js). */
  // Внутренний документ: чистое окно без тулбара, общается с хостом через postMessage.
  // Ром приходит сообщением 'boot' как ArrayBuffer; blob-URL создаётся ВНУТРИ iframe —
  // с именем и расширением файла (иначе ядро стартует «пустым» и показывает меню RetroArch).
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>',
    'html,body{margin:0;padding:0;background:#000;height:100%;overflow:hidden}',
    '#game{position:absolute;inset:0;width:100%;height:100%}',
    // ЖЁСТКО прячем ВСЮ встроенную обвязку EmulatorJS: нижнюю панель с кнопками
    // (play/pause, звук, ползунок громкости, шестерёнка, fullscreen) и меню правой
    // кнопки. Панель выезжала при каждом движении мыши и пряталась через 3 c —
    // теперь её нет вовсе. Громкость управляется приложением через set-volume.
    '.ejs_menu_bar{display:none!important;pointer-events:none!important}',
    '.ejs_context_menu{display:none!important}',
    // v0.57: внутренний слой «Мягкого CRT» (ntscMode 2): тёплый тон + мягкие углы.
    // Сам кадр дополнительно размывается filter'ом на canvas (см. applyCrt ниже) —
    // так фильтр РЕАЛЬНО действует на картинку, включая полный экран эмулятора.
    '.crti-soft{position:fixed;inset:0;pointer-events:none;z-index:2147483000;background:radial-gradient(ellipse 130% 100% at 50% 45%, rgba(0,0,0,0) 58%, rgba(0,0,0,0.30) 100%), linear-gradient(rgba(255,196,130,0.045), rgba(255,196,130,0.045));}',
    // v0.121: счётчик FPS — зелёная цифра в правом верхнем углу; сквозной клик
    // (pointer-events:none), поверх всех слоёв картинки (z-index выше crti-soft),
    // виден только владельцу окна — в трансляцию не уходит (та снимает лишь canvas игры)
    '#fpsbox{display:none;position:fixed;top:6px;right:8px;z-index:2147483600;pointer-events:none;background:rgba(0,0,0,0.55);color:#8dff9e;font:bold 11px monospace;padding:2px 7px;border-radius:4px;line-height:1.3;text-shadow:0 1px 2px #000;}',
    '#err{display:none;position:absolute;inset:0;color:#ff5d73;font-family:monospace;font-size:12px;padding:16px;background:#05070f;white-space:pre-wrap;z-index:50}',
    '</style></head><body><div id="game"></div><div id="err"></div><script>',
    `/* boot ${nonce} */`,
    // чтобы toDataURL видел последний кадр WebGL (нужно для трансляции)
    '(function(){var _gc=HTMLCanvasElement.prototype.getContext;',
    'HTMLCanvasElement.prototype.getContext=function(t,a){',
    'if(t==="webgl"||t==="webgl2"||t==="experimental-webgl"){a=Object.assign({},a,{preserveDrawingBuffer:true});}',
    'return _gc.call(this,t,a);};})();',
    // v0.107: пересылка нажатий клавиш наружу (БЕЗ repeat) — «Быстрая загрузка» (F6 и др.)
    // срабатывает даже когда фокус у эмулятора; ядро свои клавиши получает как раньше.
    'window.addEventListener("keydown",function(e){if(e.repeat)return;try{parent.postMessage({type:"emu-key",key:e.key},"*");}catch(err){}},true);',
    'window.EJS_player="#game";',
    `window.EJS_core=${JSON.stringify(core)};`,
    // v0.207 «СКАЧОК ЗВУКА» ПРИ ЗАХОДЕ НА ЯЧЕЙКУ (заказчик: «скачок звука при заходе на
    // ячейку продолжается - но если включена пакость денди режим»): пакость «Режим Денди»
    // раньше переключала регион У ЖИВОГО ядра уже после старта (setVariable) — ядро
    // переинициализировало аудио, и был слышен скачок. Теперь регион задаётся ДО загрузки
    // (EJS_defaultOptions): ядро сразу стартует в Dendy — живого переключения нет, звук
    // идёт без скачка. Живой путь ниже остался запасным (пакость, выданная КАРТОЧКОЙ
    // уже во время игры), но и он теперь срабатывает только при РЕАЛЬНОЙ смене региона.
    ...(chaosJson.includes('"dendy"') && core === 'nes' ? ['window.EJS_defaultOptions={"fceumm_region":"Dendy"};'] : []),
    // Слой переназначения клавиш: перехватывает нажатия ДО обработчика ядра и
    // подменяет клавишу игрока на ту, которую ожидает ядро (её ключи читаются из
    // EJS_emulator.controls при готовности — не трогаем внутренние настройки,
    // поэтому загрузка ядра не может сломаться).
    `var remapSpec=${remapJson};`,
    // Геймпад: физическая кнопка (W3C-индекс из наших настроек) → действие → RetroPad-индекс ядра.
    // simulateInput принимает ИМЕННО RetroPad-индекс действия (4=вверх, 0=B…), а не номер кнопки падка.
    `var PAD_ACTION_TO_RETRO=${JSON.stringify(FAMILY_RETRO[padFamily])};`,
    `var PAD_DEFAULT=${JSON.stringify(FAMILY_GPAD_DEFAULT[padFamily])};`,
    `var PAD_FIELD=${JSON.stringify(FAMILY_PAD_FIELD[padFamily])};`,
    // Фиксированный порядок действий — им разрешается конфликт «несколько действий
    // на одном физическом индексе» (первый по списку забирает кнопку себе)
    `var PAD_ORDER=${JSON.stringify(FAMILY_ACTIONS[padFamily])};`,
    'var keyToIdx={};',
    'var suppressKeys={};',
    // Пакости: активный список + единый путь ввода (инверсия крестовины + задержка кнопок + «без выстрелов»)
    `var CHAOS={list:${chaosJson},invert:0,lag:0,noshoot:0,region:""};`,
    'var lastSent={};',
    'var inputQueue=[];',
    'function invertIdx(idx){if(!CHAOS.invert)return idx;if(idx===4)return 5;if(idx===5)return 4;if(idx===6)return 7;if(idx===7)return 6;return idx;}',
    // v0.184: пакость «Без выстрелов» — нажатия боевых кнопок глотаются (B=0,Y=1,A=8,X=9,L=10,R=11,L2..R3=12..15);
    // живут только крестовина (4-7), Select (2) и Start (3). Отпускания пропускаем всегда — кнопка не «залипнет»,
    // если пакость включилась, пока её держали
    'function noShootIdx(idx){return !(idx===2||idx===3||(idx>=4&&idx<=7));}',
    'function rawSend(idx,pressed){try{var g=window.EJS_emulator&&window.EJS_emulator.gameManager;if(g&&typeof g.simulateInput==="function"){g.simulateInput(0,idx,pressed?1:0);return true;}}catch(e){}return false;}',
    'function sendInput(idx,pressed){',
    '  idx=invertIdx(idx);',
    '  if(CHAOS.noshoot&&pressed&&noShootIdx(idx)){return;}',
    '  if(lastSent[idx]===pressed){return;}',
    '  lastSent[idx]=pressed;',
    '  if(CHAOS.lag>0){inputQueue.push({idx:idx,val:pressed?1:0,due:Date.now()+CHAOS.lag});return;}',
    '  rawSend(idx,pressed);',
    '}',
    'function flushAll(){',
    '  inputQueue.length=0;',
    '  for(var k in lastSent){if(lastSent[k]){rawSend(Number(k),0);}}',
    '  lastSent={};',
    '}',
    // отложенная доставка очереди (пакость «задержка кнопок»); недоставленное держим до 2 с
    'setInterval(function(){',
    '  if(!inputQueue.length){return;}',
    '  var now=Date.now();var keep=[];',
    '  for(var i=0;i<inputQueue.length;i++){',
    '    var it=inputQueue[i];',
    '    if(it.due>now){keep.push(it);continue;}',
    '    if(rawSend(it.idx,it.val)){lastSent[it.idx]=!!it.val;}',
    '    else if(now-it.due<2000){keep.push(it);}',
    '  }',
    '  inputQueue=keep;',
    '},15);',
    'function simBtn(idx,pressed){try{var g=window.EJS_emulator&&window.EJS_emulator.gameManager;if(g&&typeof g.simulateInput==="function"){g.simulateInput(0,idx,pressed?1:0);return true;}}catch(e){}return false;}',
    // e.key (нижний регистр) -> e.code
    'function codeOf(k){',
    '  if(!k){return "";}',
    '  k=String(k).toLowerCase();',
    '  if(k==="arrowup"){return "ArrowUp";}',
    '  if(k==="arrowdown"){return "ArrowDown";}',
    '  if(k==="arrowleft"){return "ArrowLeft";}',
    '  if(k==="arrowright"){return "ArrowRight";}',
    '  if(k==="enter"){return "Enter";}',
    '  if(k===" "||k==="space"){return "Space";}',
    '  if(k==="shift"){return "ShiftLeft";}',
    '  if(k==="control"){return "ControlLeft";}',
    '  if(k==="alt"){return "AltLeft";}',
    '  if(k==="backspace"){return "Backspace";}',
    '  if(k==="tab"){return "Tab";}',
    '  if(k.length===1){',
    '    var cc=k.charCodeAt(0);',
    '    if(cc>=97&&cc<=122){return "Key"+k.toUpperCase();}',
    '    if(cc>=48&&cc<=57){return "Digit"+k;}',
    '  }',
    '  return "";',
    '}',
    'function keyCodeOf(k){',
    '  var c=codeOf(k);',
    '  if(c==="ArrowLeft"){return 37;} if(c==="ArrowUp"){return 38;}',
    '  if(c==="ArrowRight"){return 39;} if(c==="ArrowDown"){return 40;}',
    '  if(c==="Enter"){return 13;} if(c==="Space"){return 32;}',
    '  if(c==="ShiftLeft"){return 16;} if(c==="ControlLeft"){return 17;}',
    '  if(c==="AltLeft"){return 18;} if(c==="Backspace"){return 8;} if(c==="Tab"){return 9;}',
    '  if(c.indexOf("Key")===0){return c.charCodeAt(3);}',
    '  if(c.indexOf("Digit")===0){return Number(c.slice(5));}',
    '  return 0;',
    '}',
    // Ищем живой объект раскладок игрока 0 во всех возможных местах
    'function findControls(){',
    '  try{',
    '    var e=window.EJS_emulator;',
    '    if(!e){return null;}',
    '    var list=[e.controls,e.settings&&e.settings.controls,e.gameManager&&e.gameManager.controls];',
    '    for(var i=0;i<list.length;i++){',
    '      var c=list[i];',
    '      if(!c){continue;}',
    '      var p=c[0]||c["0"];',
    '      if(p&&(p[0]||p["0"]||p[3]||p["3"]||p[4]||p["4"]||p[8]||p["8"])){return p;}',
    '    }',
    '  }catch(err){}',
    '  return null;',
    '}',
    // ЖЁСТКОЕ отключение родного геймпада ядра: (1) пустой gamepadSelection —
    // его обработчик gamepadEvent сразу выходит; (2) ВСЕ value2 (метки/индексы
    // родных привязок: BUTTON_*, DPAD_*, стики) во всех игроках — в "".
    // ВАЖНО: у EmulatorJS buttonLabels сдвинуты на 1 (физическая кнопка 0 =
    // метка BUTTON_1), поэтому родные дефолты НЕ СОВПАДАЮТ с нашей раскладкой
    // и при «оживании» жмут чужие кнопки. Вызывается регулярно: настройки ядра
    // могли пересоздать объект controls (Reset) и оживить свои дефолты.
    'function silenceCoreGamepad(){',
    '  try{',
    '    var e=window.EJS_emulator;',
    '    if(!e){return;}',
    '    if(e.gamepadSelection&&e.gamepadSelection.length){e.gamepadSelection.length=0;}',
    '    var objs=[e.controls,e.settings&&e.settings.controls,e.gameManager&&e.gameManager.controls];',
    '    for(var oi=0;oi<objs.length;oi++){',
    '      var oc=objs[oi];',
    '      if(!oc){continue;}',
    '      for(var pi=0;pi<4;pi++){',
    '        var op=oc[pi]||oc[String(pi)];',
    '        if(!op){continue;}',
    '        for(var ri=0;ri<30;ri++){',
    '          var oe=op[ri]||op[String(ri)];',
    '          if(oe&&oe.value2!==undefined&&oe.value2!==""){oe.value2="";}',
    '        }',
    '      }',
    '    }',
    '  }catch(err){}',
    '}',
    'setInterval(silenceCoreGamepad,2000);',
    // -------- ПАКОСТИ: искажения картинки, шторки, скорость (set-chaos) --------
    'function chaosFx(){',
    '  var out={filter:"",flip:false,mirror:false,side:"",pct:0,noise:false,vhs:false};',
    '  for(var i=0;i<CHAOS.list.length;i++){',
    '    var k=CHAOS.list[i];',
    '    if(k==="grayscale")out.filter+=" grayscale(1)";',
    '    else if(k==="blur")out.filter+=" blur(3px)";',
    '    else if(k==="flip")out.flip=true;',
    '    else if(k==="mirror")out.mirror=true;',
    '    else if(k==="static")out.noise=true;',
    '    else if(k==="vhs"){out.vhs=true;out.filter+=" saturate(0.55) contrast(1.15) sepia(0.18) brightness(0.97)";}',
    '    else{var m=/^curtain(Top|Bottom|Left|Right)(\\d+)$/.exec(k);if(m){out.side=m[1];out.pct=Number(m[2]);}}',
    '  }',
    '  return out;',
    '}',
    // оверлей помех/VHS: рисуется поверх кадра отдельным канвасом (~15 к/с)
    'var fxTimer=0;',
    'function drawFxOverlay(){',
    '  try{',
    '    var ov=document.getElementById("chaos-fx");if(!ov){return;}',
    '    var host=document.getElementById("game");var cv=host&&host.querySelector("canvas");',
    '    var w=ov.clientWidth||320,h=ov.clientHeight||240;',
    '    if(ov.width!==w||ov.height!==h){ov.width=w;ov.height=h;}',
    '    var x2=ov.getContext("2d");if(!x2){return;}',
    '    var fx=chaosFx();',
    '    x2.clearRect(0,0,w,h);',
    '    if(fx.noise){',
    '      var img=x2.createImageData(w,h);var dd=img.data;',
    '      for(var i2=0;i2<dd.length;i2+=4){var vv=(Math.random()*255)|0;dd[i2]=vv;dd[i2+1]=vv;dd[i2+2]=vv;dd[i2+3]=Math.random()<0.5?24:66;}',
    '      x2.putImageData(img,0,0);',
    // разрыв строки: случайная полоса кадра сдвигается вбок (как дрожащая антенна)
    '      if(cv&&Math.random()<0.55){var sh=h*0.05+Math.random()*h*0.1;var sy=Math.random()*Math.max(1,h-sh);var dx=(Math.random()*2-1)*w*0.07;x2.drawImage(cv,0,sy*cv.height/h,cv.width,sh*cv.height/h,dx,sy,w,sh);}',
    '    }',
    '    if(fx.vhs){',
    // дрожание строк — белёсые горизонтальные полоски
    '      var nn=2+((Math.random()*3)|0);',
    '      for(var j=0;j<nn;j++){x2.fillStyle="rgba(255,255,255,0.10)";x2.fillRect(0,Math.random()*h,w,1+Math.random()*2);}',
    // движущаяся полоса трекинга (светлая + тёмная кромка) со сдвигом строки
    '      var tp=((Date.now()/2600)%1)*h;var th=Math.max(6,h*0.10);',
    '      if(cv){x2.globalAlpha=0.5;x2.drawImage(cv,0,tp*cv.height/h,cv.width,th*cv.height/h,(Math.random()*2-1)*w*0.025,tp,w,th);x2.globalAlpha=1;}',
    '      x2.fillStyle="rgba(255,255,255,0.15)";x2.fillRect(0,tp,w,th*0.5);',
    '      x2.fillStyle="rgba(0,0,0,0.28)";x2.fillRect(0,tp+th*0.5,w,th*0.5);',
    // виньетка по краям — «затёртая плёнка»
    '      var gr=x2.createRadialGradient(w/2,h/2,h*0.35,w/2,h/2,h*0.85);',
    '      gr.addColorStop(0,"rgba(0,0,0,0)");gr.addColorStop(1,"rgba(0,0,0,0.5)");',
    '      x2.fillStyle=gr;x2.fillRect(0,0,w,h);',
    '    }',
    '  }catch(e){}',
    '}',
    'function applyChaos(){',
    '  try{',
    '    var fx=chaosFx();',
    '    var cv=document.querySelector("#game canvas");',
    '    if(cv){cv.style.filter=fx.filter.trim();var tr=(fx.flip?" rotate(180deg)":"")+(fx.mirror?" scaleX(-1)":"");cv.style.transform=tr.trim();}',
    '    var host=document.getElementById("game");',
    '    var cur=document.getElementById("chaos-curtain");',
    '    if(fx.side&&!cur&&host){cur=document.createElement("div");cur.id="chaos-curtain";cur.style.cssText="position:absolute;background:#000;z-index:40;pointer-events:none";host.appendChild(cur);}',
    '    if(cur){',
    '      if(!fx.side){cur.style.display="none";}',
    '      else{',
    '        cur.style.display="block";cur.style.top="0";cur.style.left="0";cur.style.right="auto";cur.style.bottom="auto";',
    '        if(fx.side==="Top"){cur.style.width="100%";cur.style.height=fx.pct+"%";}',
    '        else if(fx.side==="Bottom"){cur.style.width="100%";cur.style.height=fx.pct+"%";cur.style.top="auto";cur.style.bottom="0";}',
    '        else if(fx.side==="Left"){cur.style.width=fx.pct+"%";cur.style.height="100%";}',
    '        else{cur.style.width=fx.pct+"%";cur.style.height="100%";cur.style.left="auto";cur.style.right="0";}',
    '      }',
    '    }',
    // оверлей помех/VHS — создаётся/убирается по списку пакостей
    '    var needFx=fx.noise||fx.vhs;',
    '    var ov=document.getElementById("chaos-fx");',
    '    if(needFx&&!ov&&host){ov=document.createElement("canvas");ov.id="chaos-fx";ov.style.cssText="position:absolute;inset:0;width:100%;height:100%;z-index:38;pointer-events:none";host.appendChild(ov);}',
    '    if(ov){ov.style.display=needFx?"block":"none";}',
    '    if(needFx&&!fxTimer){fxTimer=setInterval(drawFxOverlay,66);drawFxOverlay();}',
    '    if(!needFx&&fxTimer){clearInterval(fxTimer);fxTimer=0;}',
    '    var g=window.EJS_emulator&&window.EJS_emulator.gameManager;',
    '    if(g){',
    '      var ff=0;',
    '      if(CHAOS.list.indexOf("speed150")>=0)ff=1.5;',
    '      else if(CHAOS.list.indexOf("speed200")>=0)ff=2;',
    '      else if(CHAOS.list.indexOf("speed300")>=0)ff=3;',
    '      /* v0.108 ДЕНДИ: настоящий регион ядра fceumm (fceumm_region=Dendy, как в FCEUX):',
    '         картинка ~50 кадров/с, а музыка/звуки — с полной NTSC-скоростью. Только NES;',
    '         на других платформах (или если у ядра нет опции) пакость работает как «50 Гц» */',
    '      var hasDendy=CHAOS.list.indexOf("dendy")>=0;',
    '      var hasPal=CHAOS.list.indexOf("pal50")>=0;',
    '      var isNes=(window.EJS_core==="nes");',
    '      var dendyCore=false;',
    '      try{',
    '        if(typeof g.getCoreOptions==="function"&&typeof g.setVariable==="function"){',
    '          var copts=String(g.getCoreOptions()||"");',
    '          if(copts.indexOf("fceumm_region")>=0){',
    '            var mreg=copts.match(/fceumm_region=([^|\\n]*)/);',
    '            var curReg=mreg?mreg[1].replace(/^\\s+|\\s+$/g,""):"Auto";',
    '            var want=((hasDendy&&isNes)?"Dendy":"Auto");',
    '            if(curReg!==want){g.setVariable("fceumm_region",want);CHAOS.region=want;}', // v0.207: только при РЕАЛЬНОЙ смене региона — без лишней переинициализации аудио (скачка звука)
    '            dendyCore=(hasDendy&&isNes);',
    '          }',
    '        }',
    '      }catch(e){}',
    '      var sl=(!dendyCore)&&(hasPal||hasDendy);',
    '      try{if(typeof g.setFastForwardRatio==="function"&&typeof g.toggleFastForward==="function"){g.setFastForwardRatio(ff);g.toggleFastForward(ff?1:0);}}catch(e){}',
    '      try{if(typeof g.setSlowMotionRatio==="function"&&typeof g.toggleSlowMotion==="function"){g.setSlowMotionRatio(sl?1.2:1);g.toggleSlowMotion(sl?1:0);}}catch(e){}',
    '    }',
    '    CHAOS.invert=CHAOS.list.indexOf("invertPad")>=0?1:0;',
    '    CHAOS.lag=CHAOS.list.indexOf("lagButtons")>=0?400:0;',
    '    CHAOS.noshoot=CHAOS.list.indexOf("noShoot")>=0?1:0;',
    '  }catch(e){}',
    '}',
    'setInterval(applyChaos,2000);',
    // Применение раскладки: стратегия 1 — прямая правка объекта ядра;',
    // стратегия 2 (для непокрытых кнопок) — перехват событий.
    'function buildKeyMap(){',
    '  keyToIdx={};suppressKeys={};var n=0;',
    '  for(var i=0;i<remapSpec.length;i++){',
    '    var it=remapSpec[i];',
    '    var k=String(it.key||"").toLowerCase();',
    '    if(k&&(it.idx!==undefined&&it.idx!==null)){keyToIdx[k]=it.idx;var c=codeOf(k);if(c){keyToIdx[c.toLowerCase()]=it.idx;}n++;}',
    '  }',
    // читаем встроенные привязки ядра: для переназначенных кнопок запоминаем их
    // ПРЕЖНИЕ клавиши, чтобы глушить их и они не срабатывали наравне с новыми
    '  try{',
    '    var ctrl=findControls();',
    '    if(ctrl){',
    '      for(var j=0;j<remapSpec.length;j++){',
    '        var it2=remapSpec[j];',
    '        var entry=ctrl[it2.idx]||ctrl[String(it2.idx)];',
    '        var ck=entry&&(entry.value||entry.value2);',
    '        if(ck){',
    '          var ckl=String(ck).toLowerCase();',
    '          var uk=String(it2.key||"").toLowerCase();',
    '          if(ckl!==uk&&keyToIdx[ckl]===undefined){suppressKeys[ckl]=1;var cc=codeOf(ckl);if(cc){suppressKeys[cc.toLowerCase()]=1;}}',
    '        }',
    '      }',
    '    }',
    '  }catch(err3){}',
    // Глушим РОДНЫЕ геймпад-привязки ядра (все value2 у всех игроков + пустой
    // gamepadSelection) — иначе ядро может параллельно читать пад по своим дефолтам.
    '  silenceCoreGamepad();',
    '  try{parent.postMessage({type:"ejs-remap-status",direct:0,rewrite:n,coreKeys:""},"*");}catch(err2){}',
    '  return n;',
    '}',
    'function remapEvt(ev){',
    '  try{',
    '    var k=(ev.key||"").toLowerCase();',
    '    var cl=(ev.code||"").toLowerCase();',
    // глушим прежние (дефолтные) клавиши переназначенных кнопок
    '    if(suppressKeys[k]||suppressKeys[cl]){ev.preventDefault();if(ev.stopImmediatePropagation){ev.stopImmediatePropagation();}return;}',
    '    var g=window.EJS_emulator&&window.EJS_emulator.gameManager;',
    '    if(!g||typeof g.simulateInput!=="function"){return;}',
    '    var idx=keyToIdx[k];',
    '    if(idx===undefined){idx=keyToIdx[cl];}',
    '    if(idx===undefined){return;}',
    '    sendInput(idx,ev.type==="keydown");',
    '    ev.preventDefault();',
    '    if(ev.stopImmediatePropagation){ev.stopImmediatePropagation();}',
    '  }catch(err){}',
    '}',
    'window.addEventListener("keydown",remapEvt,true);',
    'window.addEventListener("keyup",remapEvt,true);',
    // повторные попытки, пока объект раскладок не появится (он создаётся лениво)
    'var remapTries=0;',
    'function remapPump(){',
    '  remapTries++;',
    '  var applied=buildKeyMap();',
    '  if(applied<remapSpec.length&&remapTries<12){setTimeout(remapPump,500);}',
    '}',
    `window.EJS_pathtodata=${JSON.stringify(bases[0])};`,
    `window.EJS_forceLegacyCore=${coreVariant === 1 ? 'true' : coreVariant === 2 ? 'false' : 'undefined'};`, // v0.209: сборка ядра под сохранение
    'window.EJS_language="ru";',
    'window.EJS_backgroundText="";',
    'window.EJS_backgroundColor="#0b0e1c";',
    'window.EJS_color="#ffcf3f";',
    `window.EJS_volume=${volume};`,
    'window.EJS_startOnLoaded=true;',
    'window.EJS_askBeforeExit=false;',
    'window.EJS_Buttons={playPause:false,restart:false,mute:false,settings:true,fullscreen:false,saveState:false,loadState:false,screenRecord:false,gamepad:false,cheat:false,volume:false,saveSavFiles:false,loadSavFiles:false,quickSave:false,quickLoad:false,screenshot:false,cacheManager:false,exitEmulation:false};',
    'var booted=false;',
    'var wantPaused=false;',
    'var readyAt=0;',
    'function gm(){return window.EJS_emulator&&window.EJS_emulator.gameManager;}',
    // Открыть встроенное меню настроек EmulatorJS (клавиатура + геймпад).
    // Имя метода differs по версиям — перебираем кандидаты, затем кликаем по
    // шестерёнке тулбара в DOM; если ничего не помогло — сообщаем хосту.
    'function openSettings(){',
    '  var ok=false;',
    '  try{',
    '    var e=window.EJS_emulator;',
    '    if(e){',
    '      var names=["openSettings","showSettings","openControlSettings","openControlsMenu","openMenu"];',
    '      for(var i=0;i<names.length&&!ok;i++){',
    '        var m=e[names[i]];',
    '        if(typeof m==="function"){m.call(e);ok=true;}',
    '        else if(m&&typeof m==="object"&&typeof m.open==="function"){m.open();ok=true;}',
    '      }',
    '      if(!ok&&e.gameManager){',
    '        for(var j=0;j<names.length&&!ok;j++){',
    '          var g2=e.gameManager[names[j]];',
    '          if(typeof g2==="function"){g2.call(e.gameManager);ok=true;}',
    '          else if(g2&&typeof g2==="object"&&typeof g2.open==="function"){g2.open();ok=true;}',
    '        }',
    '      }',
    '      if(!ok){var sb=e.settingsBtn||e.settingsButton;if(sb&&typeof sb.click==="function"){sb.click();ok=true;}}',
    '    }',
    '    if(!ok){',
    '      var all=document.querySelectorAll("button,div,span,a");',
    '      for(var k=0;k<all.length;k++){',
    '        var el=all[k];var cn=el.className;',
    '        if(cn&&cn.baseVal!==undefined){cn=cn.baseVal;}',
    '        if(typeof cn==="string"&&cn.toLowerCase().indexOf("setting")!==-1){el.click();ok=true;break;}',
    '      }',
    '    }',
    '  }catch(err){}',
    '  try{parent.postMessage({type:ok?"ejs-settings-opened":"ejs-settings-failed"},"*");}catch(err2){}',
    '}',
    'function b64(u8){var bin="";for(var i=0;i<u8.length;i+=32768){bin+=String.fromCharCode.apply(null,u8.subarray(i,i+32768));}return btoa(bin);}',
    'function b64ToU8(b){var bin=atob(b);var u8=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++){u8[i]=bin.charCodeAt(i);}return u8;}',
    'function showErr(t){var el=document.getElementById("err");el.textContent=t;el.style.display="block";try{parent.postMessage({type:"ejs-error"},"*");}catch(e){}}',
    // страховка: любые ошибки исполнения внутри эмулятора показываем на экране,
    // чтобы поломка не выглядела как бесконечная загрузка. v0.128 — умный фильтр:
    // (1) глюк геймпада EmulatorJS («Cannot read properties of undefined (reading 'id')»
    //     в обработчике connect/disconnect) — НЕ показываем и НЕ перезапускаем ядро:
    //     игра продолжает работать, раньше из-за этой мелочи эмулятор ПЕРЕЗАПУСКАЛСЯ;
    // (2) WASM-ошибки («null function» — битый кэш ядра, см. чистку в SegaBox.tsx) —
    //     помечаем «ЯДРО…» и сообщаем наружу (ejs-fatal) для автолечения;
    // (3) прочее — как раньше.
    'window.onerror=function(m,src,line,col,err){var s=String(m||"");var st="";try{st=(err&&err.stack)||"";}catch(_e){}',
    '  var fp="";try{if(st){var ls=st.split("\\n").filter(function(x){return x.indexOf("wasm")>=0||x.indexOf("RuntimeError")>=0||x.indexOf("signature")>=0;});fp=(ls[0]||"").trim().slice(0,200);}}catch(_e2){}', // v0.209: стек-отпечаток краша
    '  if(s.indexOf("TypeError")>=0&&(s.indexOf("(reading \'id\')")>=0||s.indexOf("(reading \'index\')")>=0)){try{console.warn("глюк геймпада EmulatorJS — подавлен:",s);}catch(e0){}return;}',
    '  var wasm=/null function|RuntimeError|memory access|abort\\(/.test(s);',
    '  try{showErr((wasm?"ЯДРО ЭМУЛЯТОРА ПОВРЕЖДЕНО: ":"Ошибка эмулятора: ")+m+(fp?" | "+fp:""));}catch(e){}',
    '  try{console.warn("ejs-fatal:",s,fp||st.slice(0,600));}catch(e3){}', // v0.209: полный стек — в консоль браузера
    '  try{parent.postMessage({type:"ejs-fatal",wasm:wasm?1:0,msg:(s+" "+fp).slice(0,280)},"*");}catch(e2){}};',

    // -------- пауза: каскад методов + повторы, пока ядро поднимается --------
    'function doPause(p){',
    '  var done=false;var emu=window.EJS_emulator;',
    '  try{if(emu&&typeof emu.pause==="function"&&typeof emu.play==="function"){if(p){emu.pause();}else{emu.play();}done=true;}}catch(e){}',
    '  if(!done){var g=gm();try{if(g){if(p&&g.pause){g.pause();done=true;}if(!p&&g.play){g.play();done=true;}}}catch(e){}}',
    '  if(!done){try{window.dispatchEvent(new Event(p?"blur":"focus"));done=true;}catch(e){}}',
    '  if(done){var np=!!p;if(np!==pauseNow){pauseNow=np;try{parent.postMessage({type:"ejs-paused",p:np,ms:readyAt?Date.now()-readyAt:0},"*");}catch(e4){}}}', // v0.212
    '  return done;',
    '}',
    // насос: поддерживает требуемое состояние паузы ядра и докладывает в чёрный ящик
    'var pauseNow=null;',
    'var stateCoreDone=false;',
    'var stateCorePatched=false;',
    'function patchCore(){',
    '  if(stateCorePatched)return;',
    '  var em=window.EJS_emulator;',
    '  if(!em||!em.gameManager||typeof em.gameManager.loadState!=="function")return;',
    '  stateCorePatched=true;',
    '  var ol=em.gameManager.loadState;',
    '  em.gameManager.loadState=function(b){',
    '    stateCoreDone=true;',
    '    try{parent.postMessage({type:"ejs-stateCore",ok:1,ms:readyAt?Date.now()-readyAt:0,bytes:(b&&b.length)||0},"*");}catch(e){}',
    '    return ol.call(em.gameManager,b);',
    '  };',
    '  try{em.on("start",function(){try{parent.postMessage({type:"ejs-start",ms:readyAt?Date.now()-readyAt:0},"*");}catch(e){}});}catch(e2){}',
    '}',
    'setInterval(function(){',
    '  if(!readyAt)return;',
    '  patchCore();',
    /* v0.213 ФИКС (логи чёрного ящика 15.12.2026): EmulatorJS при старте ядра САМ
       сбрасывает свою паузу (emulator.js → startGame: this.paused=false) — пауза,
       поставленная ДО старта ядра (на слабом устройстве ядро стартует через секунды
       после «готовности» интерфейса), терялась, и игра бежала В ФОНЕ под экраном
       «ПАУЗА + СТАРТ ИГРЫ»; задание успевало засчитать поражение (смартфон/слабый ПК).
       Теперь: пауза ставится ТОЛЬКО когда ядро реально стартовало (started) и
       enforcing НЕ прекращается никогда, пока пауза требуется (сброс ловится за
       ≤450 мс). Пока начальный сейв ещё не применён в ядро — пауза отложена
       (лимит 15 с на случай битого файла). */
    '  if(wantPaused&&window.EJS_loadStateURL&&!stateCoreDone&&Date.now()-readyAt<15000)return;',
    '  var em=window.EJS_emulator;',
    '  if(!gm()||!em||!em.started)return;',
    /* точечная синхронизация: ДОНАЖИМАЕМ паузу, пока флаг ядра не совпал (ловит сброс
       startGame за ≤450 мс); когда пауза не нужна — снимаем СВОЮ паузу один раз и не
       трогаем собственные паузы EmulatorJS (его UI/blur-паузы нас не касаются). */
    '  if(wantPaused&&em.paused!==true){doPause(true);return;}',
    '  if(!wantPaused&&pauseNow===true)doPause(false);',
    '},450);',

    'window.EJS_ready=function(){readyAt=Date.now();remapTries=0;remapPump();applyChaos();setVolNow(wantVol);try{parent.postMessage({type:"ejs-ready"},"*");}catch(e){}};',

    // -------- ГРОМКОСТЬ: живое управление из приложения (своё окно звука,
    // т.к. встроенная панель с ползунком спрятана). setVolume ядра могуч, но
    // аудиоисточники создаются ядром в любой момент — поэтому дополняем насосом,
    // который держит громкость на всех источниках модуля. --------
    `var wantVol=${volume};`,
    'function rawGain(v){try{if(window.EJS_emulator&&typeof window.EJS_emulator.volume==="number"){window.EJS_emulator.volume=v;}var m=window.EJS_emulator&&window.EJS_emulator.Module;if(m&&m.AL&&m.AL.currentCtx&&m.AL.currentCtx.sources){var ss=m.AL.currentCtx.sources;for(var i=0;i<ss.length;i++){try{ss[i].gain.gain.value=v;}catch(e){}}}}catch(e){}}',
    'function setVolNow(v){wantVol=v;try{var e=window.EJS_emulator;if(e&&typeof e.setVolume==="function"){e.setVolume(v);return;}}catch(e){}rawGain(v);}',
    'setInterval(function(){',
    '  if(wantVol===null){return;}',
    '  try{',
    '    var e=window.EJS_emulator;',
    '    if(e&&typeof e.volume==="number"&&Math.abs(e.volume-wantVol)>0.001){e.volume=wantVol;}',
    '    var m=e&&e.Module;',
    '    if(m&&m.AL&&m.AL.currentCtx&&m.AL.currentCtx.sources){',
    '      var ss=m.AL.currentCtx.sources;',
    '      for(var i=0;i<ss.length;i++){try{var gv=ss[i].gain.gain.value||0;if(Math.abs(gv-wantVol)>0.001){ss[i].gain.gain.value=wantVol;}}catch(e){}}',
    '    }',
    /* v0.189: НУЛЕВАЯ громкость — глушим САМ AudioContext (suspend). Новые аудиоисточники
       OpenAL ядро создаёт в любой момент (в т.ч. при загрузке сохранения) и они начинают
       играть с gain=1 — до следующего тика насоса это «полсекунды звука на максимуме»,
       даже если ползунок стоит на 0 (заказчик: «звук прыгает на максимум при загрузке
       сохранения»). Подвешенный контекст молчит ВСЕГДА, независимо от gain источников. */
    '    var c=m&&m.AL&&m.AL.currentCtx;',
    '    if(c&&c.context){try{if(wantVol<=0){if(c.context.state==="running")c.context.suspend();}else if(c.context.state==="suspended")c.context.resume();}catch(e){}}',
    '  }catch(e){}',
    '},200);',

    // v0.57: NTSC-режим внутри эмулятора. 0 — ничего; 2 — «Мягкий CRT»:
    // фильтр на canvas (#game) + внутренний оверлей .crti-soft. Режим 1 («Полосатый»)
    // рисуется слоем снаружи (App.tsx) — тут его дублировать не нужно.
    // v0.91→v0.92: режим 3 «Композит NES» — честная имитация композитного видеовыхода NES.
    // v0.92→v0.93 ЦВЕТА КАК НА ТЕЛЕВИЗОРЕ: исправлена обратная матрица YIQ→RGB (у синего канала
    // стоял минус при Q вместо плюса), включена честная модуляция/демодуляция поднесущей с фазой
    // 240° на пиксель и +120° на строку — оттенки перестали плыть, на границах цветов появились
    // радужные кромки, как у NES на телеэкране. Заказчик подтвердил: «цвета совпадают».
    // v0.93→v0.94 ТЕКСТ И ДЕТАЛИ СНОВА ЧЁТКИЕ («фильтр так карежит картинку, что текст невозможно
    // читать»): в v0.93 яркость (Y) проходила через окно демодуляции (среднее по 3 пикселям) и
    // гауссову маску σ0.8 — у шрифта 8×8 штрих толщиной в 1 пиксель терял ~2/3 контраста, белый
    // текст превращался в серую размазню с цветным шелушением. В настоящем приёмнике NTSC после
    // тюнера яркость и цвет идут РАЗДЕЛЬНЫМИ каналами: яркость — широкополосная, доходит до
    // кинескопа резкой; цвет — узкополосный на поднесущей, именно его полоса размывает детали и
    // даёт смешение цветов с «dot crawl». Конвейер приведён ровно к этой схеме: RGB→YIQ (BT.601)
    // → цвет модулируется на поднесущую БЕЗ яркости (s = I·cosφ + Q·sinφ; фазы те же —
    // 240°/пиксель, +120°/строка) → когерентная демодуляция окном 3 пикселя, накрывающим ровно
    // один период несущей (для постоянного цвета возврат I/Q математически ТОЧНЫЙ) → гауссова
    // маска цвета σ0.5 (узкая полоса хромы телевизора) → YIQ→RGB, причём ЯРКОСТЬ БЕРЁТСЯ НАПРЯМУЮ
    // из шага 1 — ни окна демодуляции, ни маски на Y больше нет. Плоские цвета — ровно те же, что
    // в v0.93 (roundtrip 0/255), радужные кромки на границах цветов на месте, а текст, дизеринг и
    // мелкие детали — с чёткостью оригинала. Скорость даже выше v0.93: маска считается только для
    // I/Q (треть работы масок отпала), в демодуляции не считается среднее яркости. Обвязка v0.92
    // сохранена: родное разрешение приставки (буфер ≤ ~320×240), предвычисленные таблицы индексов
    // и фаз (COS/SIN), геометрия оверлея по ResizeObserver (никакого reflow в кадре), ограничитель
    // ~65 fps, аварийный автосоткат на «Мягкий CRT» при нехватке мощности
    // (ntscFail → postMessage ntsc-fallback наружу).
    'var CRT0=' + JSON.stringify(ntscMode) + ';var CRT=CRT0;',
    'var NT={on:false,raf:0,W:0,H:0,cv:null,tmp:null,tctx:null,out:null,octx:null,Y:null,I:null,Q:null,Y2:null,I2:null,Q2:null,img:null,cK:null,IT:null,IT3:null,COS:null,SIN:null,L:0,T:0,CW:0,CH:0,dirty:true,bound:false,ro:null,last:0,stat:{n:0,t:0}};',
    'function ntscKernel(sigma,rad){var k=[],i,s=0;for(i=-rad;i<=rad;i++){var w=Math.exp(-(i*i)/(2*sigma*sigma));k.push(w);s+=w;}for(i=0;i<k.length;i++)k[i]/=s;return k;}',
    'function ntscEnsure(w,h){',
    '  if(NT.W===w&&NT.H===h&&NT.tmp)return;',
    '  NT.W=w;NT.H=h;',
    '  NT.tmp=document.createElement("canvas");NT.tmp.width=w;NT.tmp.height=h;',
    '  NT.tctx=NT.tmp.getContext("2d",{willReadFrequently:true});',
    '  if(NT.out&&NT.out.parentElement)NT.out.parentElement.removeChild(NT.out);',
    '  NT.out=document.createElement("canvas");NT.out.id="ntsc-out";NT.out.width=w;NT.out.height=h;',
    '  NT.octx=NT.out.getContext("2d");',
    '  NT.Y=new Float32Array(w*h);NT.I=new Float32Array(w*h);NT.Q=new Float32Array(w*h);',
    '  NT.Y2=new Float32Array(w*h);NT.I2=new Float32Array(w*h);NT.Q2=new Float32Array(w*h);',
    '  NT.img=NT.octx.createImageData(w,h);',
    '  NT.cK=ntscKernel(0.5,2);',
    // v0.92: индексная таблица фильтра — для каждого x пять зажатых соседей, считается ОДИН раз;
    // в кадре ни одного ветвления (в v0.91 ветвистые циклы с клампингом на каждый тап ели миллисекунды)
    '  NT.IT=new Int32Array(w*5);',
    '  var x,j,xi;for(x=0;x<w;x++){for(j=0;j<5;j++){xi=x+j-2;if(xi<0)xi=0;else if(xi>=w)xi=w-1;NT.IT[x*5+j]=xi;}}',
    // v0.93: окно демодуляции — 3 соседних пикселя = ровно один период несущей (3 фазы); у краёв
    // окно сдвигается внутрь, чтобы три фазы оставались различными, — иначе на крайних столбцах
    // демодуляция теряла бы точность
    '  NT.IT3=new Int32Array(w*3);',
    '  for(x=0;x<w;x++){var a1=x-1,a3=x+1;if(x===0){a1=1;a3=2;}else if(x===w-1){a1=w-3;a3=w-2;}NT.IT3[x*3]=a1;NT.IT3[x*3+1]=x;NT.IT3[x*3+2]=a3;}',
    // v0.93: фаза поднесущей для каждого пикселя: 240° на пиксель (такт PPU = тактовая/4,
    // поднесущая = тактовая/6) плюс 120° на строку (341 такт в строке) — те самые фазовые сдвиги,
    // что рисуют радужные кромки на границах цветов у NES, подключённой к телевизору
    '  NT.COS=new Float32Array(w*h);NT.SIN=new Float32Array(w*h);',
    '  var py,px,ph;for(py=0;py<h;py++){var base=py*w,pr=py*2.0943951;for(px=0;px<w;px++){ph=px*4.1887902+pr;NT.COS[base+px]=Math.cos(ph);NT.SIN[base+px]=Math.sin(ph);}}',
    '  NT.out.style.cssText="position:absolute;pointer-events:none;z-index:2;image-rendering:pixelated;display:none;";',
    '  document.body.appendChild(NT.out);',
    '  if(!NT.bound){NT.bound=true;window.addEventListener("resize",function(){NT.dirty=true;});}',
    '  NT.dirty=true;',
    '}',
    // v0.92: геометрия оверлея измеряется ТОЛЬКО по сигналу «изменилось» (ResizeObserver/resize):
    // чтения offsetLeft/offsetWidth в каждом кадре форсировали reflow всего документа 60 раз в секунду —
    // главная причина «жутких лагов» v0.91
    'function ntscGeom(cv){',
    '  var p=cv.parentElement;if(!p)return;',
    '  if(NT.out.parentElement!==p){if(getComputedStyle(p).position==="static")p.style.position="relative";p.appendChild(NT.out);}',
    '  NT.L=cv.offsetLeft;NT.T=cv.offsetTop;NT.CW=cv.offsetWidth;NT.CH=cv.offsetHeight;',
    '}',
    'function ntscStartStop(on){',
    '  if(on){NT.on=true;NT.dirty=true;document.querySelectorAll("#game canvas,#game video").forEach(function(el){el.style.visibility="hidden";});if(!NT.raf)NT.raf=requestAnimationFrame(ntscFrame);}',
    '  else{NT.on=false;if(NT.raf){cancelAnimationFrame(NT.raf);NT.raf=0;}if(NT.out)NT.out.style.display="none";document.querySelectorAll("#game canvas,#game video").forEach(function(el){el.style.visibility="";});}',
    '}',
    'function ntscFrame(t){',
    '  NT.raf=0;',
    '  if(!NT.on)return;',
    // v0.92: ограничитель частоты — не чаще ~65 раз в секунду; на мониторах 120/144 Гц rAF
    // стреляет вдвое-втрое чаще, и конвейер v0.91 молотил вхолостую наперегонки с ядром эмулятора
    '  if(t-NT.last<15){NT.raf=requestAnimationFrame(ntscFrame);return;}',
    '  NT.last=t;',
    '  try{',
    '    var cv=document.querySelector("#game canvas")||document.querySelector("#game video");',
    '    if(!cv){NT.raf=requestAnimationFrame(ntscFrame);return;}',
    '    if(cv!==NT.cv){NT.cv=cv;NT.dirty=true;if(cv.style.visibility!=="hidden")cv.style.visibility="hidden";if(window.ResizeObserver){if(!NT.ro)NT.ro=new ResizeObserver(function(){NT.dirty=true;});NT.ro.disconnect();NT.ro.observe(cv);}}',
    '    var w0=cv.videoWidth||cv.width,h0=cv.videoHeight||cv.height;',
    '    if(!w0||!h0){NT.raf=requestAnimationFrame(ntscFrame);return;}',
    // v0.92: работаем в РОДНОМ разрешении приставки — буфер не крупнее ~320×240 (NES 256×240 и
    // Sega 320×224 идут как есть, увеличенное ядром сжимается обратно); вся математика живёт на
    // этом шаге, до размера окна картинку растягивает сам CSS (image-rendering: pixelated)
    '    var f=Math.sqrt(w0*h0/76800);if(f<1)f=1;',
    '    var w=Math.max(32,Math.round(w0/f)),h=Math.max(32,Math.round(h0/f));',
    '    ntscEnsure(w,h);',
    '    if(NT.dirty){ntscGeom(cv);NT.dirty=false;}',
    '    var t0=performance.now();',
    '    NT.tctx.drawImage(cv,0,0,w,h);',
    '    var src=NT.tctx.getImageData(0,0,w,h).data,Y=NT.Y,I=NT.I,Q=NT.Q,n=w*h,i,i4;',
    // 1) RGB → YIQ (ITU-R BT.601): палитра приставки → яркость + две цветоразностные оси
    '    for(i=0;i<n;i++){i4=i*4;var r=src[i4]/255,g=src[i4+1]/255,b=src[i4+2]/255;Y[i]=0.299*r+0.587*g+0.114*b;I[i]=0.596*r-0.274*g-0.322*b;Q[i]=0.211*r-0.523*g+0.312*b;}',
    // 2) МОДУЛЯЦИЯ — цвет едет на поднесущей, как в реальном композитном сигнале:
    //    s = I·cosφ + Q·sinφ (φ — предвычисленная фазовая таблица из ntscEnsure).
    //    ЯРКОСТЬ НА ПОДНЕСУЩУЮ НЕ САДИТСЯ: в приёмнике она идёт отдельным широким
    //    каналом и доходит до экрана резкой — с v0.94 так и здесь (в v0.93 яркость
    //    вклеивалась в сигнал и потом размывалась окном демодуляции — «прожёванные» буквы)
    '    var COS=NT.COS,SIN=NT.SIN,Y2=NT.Y2,I2=NT.I2,Q2=NT.Q2;',
    '    for(i=0;i<n;i++){Y2[i]=I[i]*COS[i]+Q[i]*SIN[i];}',
    // 3) ДЕМОДУЛЯЦИЯ ЦВЕТА — окно из 3 пикселей накрывает ровно один период несущей (3 фазы):
    //    произведения на cos/sin дают I и Q ТОЧНО (для постоянного цвета — полный roundtrip,
    //    оттенок не плывёт). ЯРКОСТЬ НЕ ТРОГАЕТСЯ ВОВСЕ: Y остаётся попиксельно резкой —
    //    текст и мелкие детали не размываются (в v0.93 среднее по 3 пикселям убивало контраст
    //    шрифта 8×8, где штрих — один пиксель)
    '    var it3=NT.IT3,row,x,i3;',
    '    for(row=0;row<n;row+=w){',
    '      i3=0;',
    '      for(x=0;x<w;x++,i3+=3){',
    '        var b0=row+it3[i3],b1=row+it3[i3+1],b2=row+it3[i3+2];',
    '        var s0=Y2[b0],s1=Y2[b1],s2=Y2[b2];',
    '        I2[row+x]=(s0*COS[b0]+s1*COS[b1]+s2*COS[b2])*2/3;',
    '        Q2[row+x]=(s0*SIN[b0]+s1*SIN[b1]+s2*SIN[b2])*2/3;',
    '      }',
    '    }',
    // 4) аналоговая маска ЦВЕТА — узкая полоса хромы телевизора (σ0.5): мягкое смешение соседних
    //    цветов и характерный dot crawl; края — репликой; ЯРКОСТЬ НЕ МАСКИРУЕТСЯ ВОВСЕ (в v0.93
    //    гаусс σ0.8 по Y был вторым убийцей читаемости) — маска только для I/Q
    '    var it=NT.IT,kc=NT.cK,i5;',
    '    for(row=0;row<n;row+=w){',
    '      i5=0;',
    '      for(x=0;x<w;x++,i5+=5){',
    '        var a0=row+it[i5],a1=row+it[i5+1],a2=row+it[i5+2],a3=row+it[i5+3],a4=row+it[i5+4];',
    '        I[row+x]=I2[a0]*kc[0]+I2[a1]*kc[1]+I2[a2]*kc[2]+I2[a3]*kc[3]+I2[a4]*kc[4];',
    '        Q[row+x]=Q2[a0]*kc[0]+Q2[a1]*kc[1]+Q2[a2]*kc[2]+Q2[a3]*kc[3]+Q2[a4]*kc[4];',
    '      }',
    '    }',
    // 5) YIQ → RGB — ОБРАТНАЯ матрица BT.601 (Uint8ClampedArray зажимает диапазон сам), знаки
    //    по учебнику (фикс v0.93), БЕЗ тёплых множителей/компенсаций — палитра ровно та, что
    //    даёт приставка. ЯРКОСТЬ — из шага 1 НАПРЯМУЮ: резкая, без фильтров (фикс «прожёванного»
    //    текста v0.94)
    '    var d=NT.img.data;',
    '    for(i=0;i<n;i++){',
    '      var yy=Y[i],ii=I[i],qq=Q[i];',
    '      var rr=yy+0.956*ii+0.621*qq,gg=yy-0.272*ii-0.647*qq,bb=yy-1.106*ii+1.703*qq;',
    '      i4=i*4;d[i4]=rr*255;d[i4+1]=gg*255;d[i4+2]=bb*255;d[i4+3]=255;',
    '    }',
    '    NT.octx.putImageData(NT.img,0,0);',
    // 4) оверлей — брат кадра (выше картинки, ниже меню EJS): геометрия из кеша, без чтений layout
    '    var s=NT.out.style;',
    '    s.display="block";s.left=NT.L+"px";s.top=NT.T+"px";s.width=NT.CW+"px";s.height=NT.CH+"px";',
    // 5) v0.92: контроль производительности — среднее время обработки 60 кадров; не успеваем (~22 мс)
    '    NT.stat.t+=performance.now()-t0;NT.stat.n++;',
    '    if(NT.stat.n>=60){if(NT.stat.t/NT.stat.n>22){ntscFail();return;}NT.stat.n=0;NT.stat.t=0;}',
    '  }catch(e){ntscFail();return;}',
    '  if(NT.on)NT.raf=requestAnimationFrame(ntscFrame);',
    '}',
    // v0.92: аварийный откат — конвейеру не хватает мощности или он сломался: тихо включаем
    // «Мягкий CRT» и сообщаем наружу, чтобы Опции показали актуальный режим
    'function ntscFail(){',
    '  NT.on=false;if(NT.raf){cancelAnimationFrame(NT.raf);NT.raf=0;}',
    '  if(NT.ro){try{NT.ro.disconnect();}catch(e2){}NT.ro=null;}',
    '  if(NT.out)NT.out.style.display="none";',
    '  document.querySelectorAll("#game canvas,#game video").forEach(function(el){el.style.visibility="";});',
    '  CRT=2;applyCrt();',
    '  try{window.parent.postMessage({type:"ntsc-fallback",m:2},"*");}catch(e3){}',
    '}',
    'function applyCrt(){',
    '  var st=document.getElementById("crt-cfstyle");',
    '  if(!st){st=document.createElement("style");st.id="crt-cfstyle";document.head.appendChild(st);}',
    '  st.textContent=CRT===2?"#game canvas,#game video{filter:blur(0.9px) saturate(1.18) contrast(0.97) brightness(1.05) sepia(0.05)}":"";',
    '  var ov=document.getElementById("crti-soft");if(ov)ov.remove();',
    '  if(CRT===2){var d=document.createElement("div");d.id="crti-soft";d.className="crti-soft";document.body.appendChild(d);}',
    '  ntscStartStop(CRT===3);',
    '}',
    'applyCrt();',
    // v0.121: счётчик FPS — считает кадры, которые браузер реально отрисовывает в окне
    // эмулятора (requestAnimationFrame), обновляет цифру дважды в секунду; включение
    // стартом из опций и на лету сообщением show-fps. Пауза ядра не влияет: RAF — это
    // отрисовка окна, а не такт игры
    'var FPSM={on:false,raf:0,el:null,n:0,t0:0};',
    'function fpsTick(ts){',
    '  FPSM.n++;',
    '  if(ts-FPSM.t0>=500){var v=Math.round(FPSM.n*1000/(ts-FPSM.t0));FPSM.n=0;FPSM.t0=ts;if(FPSM.el)FPSM.el.textContent=v+" FPS";}',
    '  FPSM.raf=requestAnimationFrame(fpsTick);',
    '}',
    'function fpsShow(on){',
    '  FPSM.on=!!on;',
    '  if(!FPSM.el){FPSM.el=document.createElement("div");FPSM.el.id="fpsbox";FPSM.el.textContent="… FPS";document.body.appendChild(FPSM.el);}',
    '  FPSM.el.style.display=FPSM.on?"block":"none";',
    '  if(FPSM.raf){cancelAnimationFrame(FPSM.raf);FPSM.raf=0;}',
    '  if(FPSM.on){FPSM.n=0;FPSM.t0=performance.now();FPSM.raf=requestAnimationFrame(fpsTick);}',
    '}',
    `fpsShow(${showFps ? 1 : 0});`,

    'window.addEventListener("message",function(e){',
    '  var d=e.data||{};',
    '  if(d.type==="set-remap-spec"){remapSpec=d.spec||[];remapTries=0;remapPump();return;}',
    '  if(d.type==="set-chaos"){CHAOS.list=Array.isArray(d.list)?d.list:[];applyChaos();return;}',
    '  if(d.type==="set-crt"){CRT=d.m|0;applyCrt();return;}',
    '  if(d.type==="show-fps"){fpsShow(!!d.on);return;}',
    '  if(d.type==="set-volume"){setVolNow(Number(d.v)||0);return;}',
    '  if(d.type==="boot"&&!booted){',
    '    booted=true;',
    '    try{',
    '      var buf=d.rom instanceof ArrayBuffer?d.rom:(d.rom&&d.rom.buffer?d.rom.buffer:null);',
    '      if(!buf){showErr("Ром не передан в эмулятор");return;}',
    '      var name=d.name||"game.bin";',
    '      var url=URL.createObjectURL(new Blob([buf],{type:"application/octet-stream"}));',
    '      window.EJS_gameUrl=url;',
    '      window.EJS_gameName=name;',
    // сохранение при старте: байты состояния → blob-URL → EJS_loadStateURL (до загрузки ядра)
    '      if(' + JSON.stringify(bootStateB64) + '){',
    '        try{',
    '          var sb=b64ToU8(' + JSON.stringify(bootStateB64) + ');',
    '          window.EJS_loadStateURL=URL.createObjectURL(new Blob([sb],{type:"application/octet-stream"}));',
    '        }catch(e){}',
    '      }',
    /* v0.212: применяемое сохранение докладывается родителю (ok/мс) — видно в чёрном
       ящике, дошло ли состояние и сколько оно грузилось (сравнение двух файлов —
       «у одного загрузилось, у другого нет») */
    '      try{(function(){var su=window.EJS_loadStateURL;if(!su)return;var of=window.fetch;if(!of)return;window.fetch=function(u,o){var r=of.call(window,u,o);try{if(String(u)===String(su)&&r){var t0=Date.now();r.then(function(res){try{parent.postMessage({type:"ejs-state",ok:(res&&res.ok)?1:0,ms:Date.now()-t0},"*");}catch(ef){}}).catch(function(err){try{parent.postMessage({type:"ejs-state",ok:0,ms:Date.now()-t0,err:String(err).slice(0,120)},"*");}catch(eg){}});}}catch(eh){}return r;};})();}catch(ei){}',
      // Автоповтор загрузки ядра: перебираем источники (свой сайт → CDN) по кругу
      // с растущей задержкой. Уже скачанное ядро браузер берёт из кэша мгновенно.
      '      var bases=' + JSON.stringify(bases) + ';',
      '      var attempt=0;var MAX=8;',
      '      var loadAttempt=function(){',
      '        if(attempt>=MAX){showErr("Не удалось загрузить ядро ни с сайта, ни с запасного CDN ("+MAX+" попыток). Проверьте интернет и обновите страницу.");return;}',
      '        var b=bases[attempt%bases.length];',
      '        window.EJS_pathtodata=b;',
      '        try{parent.postMessage({type:"ejs-retrying",attempt:attempt+1,round:Math.floor(attempt/bases.length)+1},"*");}catch(e){}',
      '        var s=document.createElement("script");',
      '        s.src=b+"loader.js?r="+attempt;',
      '        s.onerror=function(){attempt++;setTimeout(loadAttempt,Math.min(4000,800*attempt));};',
      '        document.body.appendChild(s);',
      '      };',
      '      loadAttempt();',    '    }catch(err){showErr("Ошибка запуска: "+err);}',
    '    return;',
    '  }',
    '  if(d.type==="pause"){',
    '    wantPaused=!!d.paused;',
    '    /* v0.192: см. насос — паузу с ещё применяющимся сохранением откладываем до',
    '       готовности+1.5 с (доподняет насос); снятие паузы и обычная пауза — сразу. */',
    '    if(gm()&&window.EJS_emulator&&window.EJS_emulator.started&&(!wantPaused||stateCoreDone||Date.now()-readyAt>=15000)){doPause(wantPaused);}',
    '    return;',
    '  }',
    '  if(d.type==="open-settings"){openSettings();return;}',
    // кадр для трансляции: отвечаем даже если ядро ещё не готово (иначе запрос повиснет)
    '  if(d.type==="get-frame"){',
    '    var send2=function(out){try{parent.postMessage({type:"ejs-frame",state:out,reqId:d.reqId},"*");}catch(e){}};',
    '    var cv=document.querySelector("#game canvas");',
    '    if(!cv){send2(null);return;}',
    '    try{',
    '      var w=cv.width||320,h=cv.height||240,k=Math.min(1,320/Math.max(1,w));',
    '      var c2=document.createElement("canvas");c2.width=Math.max(1,Math.round(w*k));c2.height=Math.max(1,Math.round(h*k));',
    '      var x2=c2.getContext("2d");',
    // пакости отражаются и в трансляции: фильтры/переворот/зеркало/шторка рисуются на кадре
    '      var fx2=chaosFx();',
    '      if(fx2.filter)x2.filter=fx2.filter.trim();',
    '      if(fx2.flip||fx2.mirror){',
    '        x2.translate(c2.width/2,c2.height/2);',
    '        if(fx2.flip)x2.rotate(Math.PI);',
    '        if(fx2.mirror)x2.scale(-1,1);',
    '        x2.drawImage(cv,-c2.width/2,-c2.height/2,c2.width,c2.height);',
    '      }else{x2.drawImage(cv,0,0,c2.width,c2.height);}',
    // помехи на кадре трансляции: белые точки + разрыв строки
    '      if(fx2.noise){',
    '        for(var i3=0;i3<340;i3++){var v3=(180+Math.random()*75)|0;x2.fillStyle="rgba("+v3+","+v3+","+v3+","+(Math.random()*0.5).toFixed(2)+")";x2.fillRect(Math.random()*c2.width,Math.random()*c2.height,1+Math.random()*2,1+Math.random()*2);}',
    '        var slh=c2.height*0.05+Math.random()*c2.height*0.08;var sly=Math.random()*Math.max(1,c2.height-slh);var sldx=(Math.random()*2-1)*c2.width*0.06;',
    '        x2.drawImage(c2,0,sly,c2.width,slh,sldx,sly,c2.width,slh);',
    '      }',
    // VHS на кадре: полоса трекинга + дрожание строк + виньетка
    '      if(fx2.vhs){',
    '        var tp2=((Date.now()/2600)%1)*c2.height;var th2=Math.max(4,c2.height*0.1);',
    '        x2.globalAlpha=0.5;x2.drawImage(c2,0,tp2,c2.width,th2,(Math.random()*2-1)*c2.width*0.025,tp2,c2.width,th2);x2.globalAlpha=1;',
    '        x2.fillStyle="rgba(255,255,255,0.14)";x2.fillRect(0,tp2,c2.width,th2*0.5);',
    '        x2.fillStyle="rgba(0,0,0,0.26)";x2.fillRect(0,tp2+th2*0.5,c2.width,th2*0.5);',
    '        for(var j2=0;j2<3;j2++){x2.fillStyle="rgba(255,255,255,0.10)";x2.fillRect(0,Math.random()*c2.height,c2.width,1);}',
    '        var gr2=x2.createRadialGradient(c2.width/2,c2.height/2,c2.height*0.35,c2.width/2,c2.height/2,c2.height*0.85);',
    '        gr2.addColorStop(0,"rgba(0,0,0,0)");gr2.addColorStop(1,"rgba(0,0,0,0.5)");',
    '        x2.fillStyle=gr2;x2.fillRect(0,0,c2.width,c2.height);',
    '      }',
    '      x2.filter="none";',
    '      if(fx2.side&&fx2.pct){x2.fillStyle="#000";',
    '        if(fx2.side==="Top")x2.fillRect(0,0,c2.width,c2.height*fx2.pct/100);',
    '        else if(fx2.side==="Bottom")x2.fillRect(0,c2.height*(1-fx2.pct/100),c2.width,c2.height*fx2.pct/100);',
    '        else if(fx2.side==="Left")x2.fillRect(0,0,c2.width*fx2.pct/100,c2.height);',
    '        else x2.fillRect(c2.width*(1-fx2.pct/100),0,c2.width*fx2.pct/100,c2.height);}',
    '      send2(c2.toDataURL("image/jpeg",0.5));',
    '    }catch(err){send2(null);}',
    '    return;',
    '  }',
    '  var g=gm();',
    '  if(!g)return;',
    '  try{',
    '    if(d.type==="get-state"){',
    '      var r=g.getState();',
    '      var send=function(s){var out=null;if(typeof s==="string"){out=s;}else if(s&&s.length!==undefined){out=b64(s);}parent.postMessage({type:"ejs-state",state:out,reqId:d.reqId},"*");};',
    '      if(r&&typeof r.then==="function"){r.then(send,function(){send(null);});}else{send(r);}',
    '    }',
    '  }catch(err){parent.postMessage({type:"ejs-error"},"*");}',
    '});',
    // -------- ОПРОС ГЕЙМПАДА: читаем navigator.getGamepads() в requestAnimationFrame.
    // Физическая кнопка (W3C-индекс из настроек игрока) → действие → RetroPad-индекс ядра.
    // ГЛАВНОЕ: ОДИН физический индекс = ровно ОДНО действие (первый по PAD_ORDER),
    // поэтому даже испорченная раскладка не может нажать две игровые кнопки разом.
    // Крестовина дублируется ЛЕВЫМ СТИКОМ (крестовина и стик — одно действие, не дублируются),
    // события шлются только при ИЗМЕНЕНИИ состояния (edge-trigger, без «залипаний»),
    // а при уходе фокуса/скрытии вкладки всё зажатое отпускается принудительно.
    // Родные геймпад-привязки ядра глушатся silenceCoreGamepad() (см. выше).
    '(function(){',
    'var prevPressed={};',
    'function getPadPrefs(){',
    '  try{',
    '    var raw=localStorage.getItem("retropolia-emu-prefs");',
    '    if(raw){var p=JSON.parse(raw);if(p&&p[PAD_FIELD])return p[PAD_FIELD];}',
    '  }catch(e){}',
    '  return PAD_DEFAULT;',
    '}',
    'function gm(){var e=window.EJS_emulator;return e&&e.gameManager&&typeof e.gameManager.simulateInput==="function"?e.gameManager:null;}',
    'function releaseAll(){',
    '  for(var act in prevPressed){',
    '    var r=PAD_ACTION_TO_RETRO[act];',
    '    if(prevPressed[act]&&r!==undefined&&r!==null){sendInput(r,false);}',
    '  }',
    '  prevPressed={};',
    '}',
    'function pumpGamepad(){',
    '  var g=gm();',
    '  if(!g){requestAnimationFrame(pumpGamepad);return;}',
    '  var pads;',
    '  try{pads=navigator.getGamepads?navigator.getGamepads():[];}catch(e){pads=[];}',
    '  var gp=null;',
    '  for(var i=0;i<pads.length;i++){if(pads[i]&&pads[i].connected){gp=pads[i];break;}}',
    '  if(!gp){releaseAll();requestAnimationFrame(pumpGamepad);return;}',
    '  var prefs=getPadPrefs();',
    '  var buttons=gp.buttons||[];',
    '  var ax=gp.axes||[],sx=ax[0]||0,sy=ax[1]||0;',
    // 1) физический индекс → действие; дубликат индекса молча игнорируется
    //    v0.174: пока курсор джой-мыши над ИНТЕРФЕЙСОМ (флаг retropolia-pad-trig-ui = «1»,
    //    пишет padMouse.ts каждый кадр), R1/R2 (W3C 5/7) — КНОПКИ МЫШИ: игре их не пересылаем;
    //    курсор над ЭКРАНОМ игры (или мышь выключена) — флаг «0», триггеры работают как всегда.
    '  var trigUi=false;try{trigUi=localStorage.getItem("retropolia-pad-trig-ui")==="1";}catch(e){}',
    '  var physToAct={};',
    '  for(var n=0;n<PAD_ORDER.length;n++){',
    '    var act=PAD_ORDER[n];',
    '    var phys=prefs?prefs[act]:null;',
    '    if(phys===undefined||phys===null){continue;}',
    '    phys=Number(phys);',
    '    if(trigUi&&(phys===5||phys===7)){continue;}',
    '    if(phys>=0&&phys<buttons.length&&physToAct[phys]===undefined){physToAct[phys]=act;}',
    '  }',
    // 2) нажатия этого кадра: кнопки + стик (крестовина и стик = одно и то же действие)
    '  var pressedNow={};',
    '  for(var p in physToAct){',
    '    var b=buttons[p];',
    '    var val=(typeof b==="object")?b.value:b;',
    '    if((val!==undefined&&val!==null&&val>0.5)||val===true){pressedNow[physToAct[p]]=true;}',
    '  }',
    '  if(sy<-0.5){pressedNow.UP=true;}else if(sy>0.5){pressedNow.DOWN=true;}',
    '  if(sx<-0.5){pressedNow.LEFT=true;}else if(sx>0.5){pressedNow.RIGHT=true;}',
    // 3) шлём только изменения состояния — никаких повторов и залипаний
    '  for(var act2 in PAD_ACTION_TO_RETRO){',
    '    var retroIdx=PAD_ACTION_TO_RETRO[act2];',
    '    if(retroIdx===undefined||retroIdx===null){continue;}',
    '    var pressed=!!pressedNow[act2];',
    '    var was=!!prevPressed[act2];',
    '    if(pressed&&!was){sendInput(retroIdx,true);}',
    '    else if(!pressed&&was){sendInput(retroIdx,false);}',
    '  }',
    '  prevPressed=pressedNow;',
    '  requestAnimationFrame(pumpGamepad);',
    '}',
    'try{window.addEventListener("blur",function(){releaseAll();flushAll();});}catch(e){}',
    'try{document.addEventListener("visibilitychange",function(){if(document.hidden){releaseAll();flushAll();}});}catch(e){}',
    'pumpGamepad();',
    '})();',
    // «hello-насос»: повторяем приветствие, пока хост не пришлёт boot —
    // страхует от гонки, если слушатель сообщений добавился чуть позже
    '(function(){var n=0;',
    'function h(){try{parent.postMessage({type:"ejs-hello"},"*");}catch(e){}}',
    'h();',
    'var iv=setInterval(function(){',
    '  n++;',
    '  if(booted||n>20){clearInterval(iv);return;}',
    '  h();',
    '},250);',
    '})();',
    '</script>',
    '</body></html>',
  ].join('\n');
}
