import { create } from 'zustand';
import { bbLog, bbSessionEnd, bbSetModes } from './blackbox'; // v0.211 чёрный ящик
import type { AnimDef, BossAnimDef, CustomChallenge, GameMap, GameOptions, GameSession, NpcAnimDef, RomDef, SaveDef, SessionSnapshot, SoundDef, TileDef, TileGroup, TileImg, TokenDef } from './types';
import type { NetInfo, Room } from './net';
import { idbAll, idbGet, idbPut } from './db';
import { builtinTiles } from './assets';
import { setVolume } from './sound';
import { stopDoor } from './bogach';

export type Screen =
  | 'menu' | 'create' | 'join' | 'load' | 'lobby' | 'game' | 'challenge'
  | 'mapEditor' | 'taskEditor' | 'quizEditor' | 'tokenEditor' | 'questEditor'
  | 'editorsHub' | 'emulator' | 'options' | 'training';

interface Toast { id: number; text: string; kind: 'info' | 'ok' | 'err'; }

interface AppState {
  screen: Screen;
  setScreen: (s: Screen) => void;

  options: GameOptions;
  setOptions: (p: Partial<GameOptions>) => void;

  tiles: TileDef[];
  maps: GameMap[];
  roms: RomDef[];
  saves: SaveDef[];
  tokens: TokenDef[];
  anims: AnimDef[]; // свободные анимации автора (для карт)
  bossAnims: BossAnimDef[]; // боссы (idle + реакции на победу/поражение)
  npcAnims: NpcAnimDef[]; // NPC режима QUEST (idle + клип «квест выполнен»)
  sounds: SoundDef[]; // звуковая библиотека (для анимаций и фишек)
  challenges: CustomChallenge[]; // СВОИ челленджи (мастер «Создать челлендж»)
  animTiles: TileImg[]; // библиотека тайлов редактора анимаций (глобальная)
  animGroups: TileGroup[]; // папки/нарезки в панели редактора анимаций
  refresh: () => Promise<void>;

  toasts: Toast[];
  toast: (text: string, kind?: Toast['kind']) => void;

  /* v0.214 АВТО-ХАБ: адрес хаба, обнаруженного по адресу самой страницы
     (сайт, отданный relay-hub.js локально или через туннель хоста). Заполняется
     initAutoHub() при старте; openRoom использует его, если игрок ничего не вписал. */
  autoHub: string;

  /* v0.169: предвыбор карты для редактора квизов — переход из редактора карт (кнопка
     «Квизы карты»): MapEditor сохраняет карту, пишет id сюда и открывает quizEditor;
     QuizEditor читает при монтировании и сразу сбрасывает */
  quizTarget: string | null;
  setQuizTarget: (id: string | null) => void;

  /* v0.100 МИНИ-ИКОНКИ игроков (вне состояния партии — иначе каждое действие возило бы
     картинки всем): pid → dataUrl ≤ 64×64. Наполняется сообщениями «picon» при подключении */
  icons: Record<string, string>;
  setIcon: (id: string, icon?: string) => void;

  room: Room | null;
  netInfo: NetInfo;
  turnResolved: string; // v0.212: рабочий TURN на эту комнату (документ организатора → своё поле; резолвится перед openRoom)
  selfId: string;
  session: GameSession | null;
  sessionMap: GameMap | null;
  sync: Record<string, number>; // прогресс загрузки данных игрока (0..100), видит хост
  setSync: (id: string, pct: number) => void;
  /* синхронное «перемешивание» кубиков: грани, которые сейчас показывает бросающий */
  diceShake: { from: string; a: number; b: number; ts: number } | null;
  setDiceShake: (d: { from: string; a: number; b: number } | null) => void;
  /* восстановление партии: кто из подключившихся кем играет (currentId -> savedId) */
  resumeClaims: Record<string, string>;
  setResumeClaim: (curId: string, savedId: string) => void;
  resumeSnap: SessionSnapshot | null;
  setResumeSnap: (s: SessionSnapshot | null) => void;
  boot: (room: Room, isHost: boolean, session: GameSession | null, map: GameMap | null) => void;
  setSession: (s: GameSession | null) => void;
  setNetInfo: (n: NetInfo) => void;
  leaveRoom: () => void;

  /* in-memory кэш ромов/сохранений, полученных по сети (для гостей, у которых их нет в IndexedDB) */
  romCache: Record<string, ArrayBuffer>;
  saveCache: Record<string, unknown>;
  romReadyTick: number; // инкрементируется при получении рома — триггерит перезагрузку эмулятора
  cacheRomData: (romId: string, buf: ArrayBuffer, saveId?: string, saveState?: unknown) => void;
}

const mkSelfId = () => `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const useApp = create<AppState>()((set, get) => ({
  screen: 'menu',
  setScreen: (s) => { bbLog('ui', 'screen', s); set({ screen: s }); },

  options: {
    name: 'ИГРОК',
    broadcast: true,
    autoReloadOnViolation: true,
    showCellNumbers: true,
    volume: 0.6,
    frendyVol: 1, // v0.133: громкость реплик Френди и агентов (0..1.5), по умолчанию 100% — громче прежнего (раньше бралась громкость эффектов)
    streamFps: 30, // v0.100: дефолт поднят с 10 до 30 (одноразовая миграция ниже переведёт на 30 тех, у кого осталось старое значение)
    fpsReset: false, // v0.100: одноразовая миграция streamFps ещё не выполнялась
    emuSound: true,
    emuVolume: 1,
    hideUnrevealed: false,
    pauseOnTaskStart: true, // v0.187: старт задания — эмулятор сразу на паузе (заказчик: «при выполнении задания, при запуске сохранения ставить игру на паузу»); переключатель в Опциях
    pauseOnSaveLoad: false, // v0.197: загрузка сохранения в «Запуске эмуляторе» — ВЫКЛ по умолчанию (заказчик: «по дефолту переключатель автопаузы при загрузки сохранения в редакторе сохранений пусть будет выключена»); переключатель в Опциях
    entityShadows: false, // v0.197: тени под Френди/фишками/агентами/приставками — ВЫКЛ по умолчанию (заказчик: «убрать тень… пусть по дефолту будет выключено»); переключатель в Опциях
    freezeBoardInTask: true, // v0.198: окно задания открыто — доска не перерисовывается (весь такт эмулятору, игра плавнее); переключатель в Опциях
    relay: '',
    relayHub: '',
    turn: '',
    turnDoc: '', // v0.212 TURN-документ организатора (Яндекс.Диск/URL); пусто = только константа TURN_DOC_URL_DEFAULT
    bbHourly: true, // v0.211 чёрный ящик: новый файл каждый час записи
    bbSession: true, // v0.211 чёрный ящик: файл по сессии при выходе на «домик»
    delMode: 'confirm', // защита от случайного удаления: с окошком по умолчанию
    hideRoomCode: false, // код комнаты виден (переключается глазиком в лобби/игре, выбор запоминается)
    scanlines: true, // v0.56: полосатый фильтр (сканлайны) включён по умолчанию — как всегда выглядел сайт
    ntsc: false, // v0.56 УСТАРЕВШЕЕ: старая галочка NTSC — используется только для миграции в ntscMode
    ntscMode: 0, // v0.58: NTSC-фильтр ВЫКЛЮЧЕН по умолчанию (однократный сброс ниже гасит и унаследованный от v0.57 «Полосатый»); 1 «Полосатый» (старый) · 2 «Мягкий CRT» (новый) · 3 «Композит NES» (v0.91, ускорен и выправлен в v0.92: родное разрешение + автосоткат при нехватке мощности) — включаются вручную в опциях
    ntscReset: false, // v0.58: одноразовый сброс NTSC уже выполнен — явный выбор пользователя после него сохраняется
    cutBars: 'dissolve', // v0.57: полосы кат-сцен «растворяющиеся» (PS1 Resident Evil / Dino Crisis 2) — по умолчанию; classic — прежний выезд
    spoilerMode: 'remember', // v0.70/v0.71: спойлеры — запоминать свёрнутость каждого (папки ромов, сохранения, панели и группы тайлов); «collapsed»/«expanded» — стартовое состояние при входе в редактор (дальше переключаются свободно)
    followZoom: false, // v0.99: приближение камеры при движении фишки ВЫКЛЮЧЕНО по умолчанию — карта не «дёргается» зумом; камера просто следует за фишкой. Включается в Опциях (прежнее поведение v0.98: во время движения зум ×1.5)
    showFps: false, // v0.121: счётчик FPS на экране эмулятора ВЫКЛЮЧЕН по умолчанию — включается галочкой в Опциях («Экран и фильтры»)
    eventLog: 'full', // v0.142: история событий на поле — «как сейчас» (6 строк + строка «Просмотреть всю историю»); выборы: 'last' (только последнее), 'timed' (10 секунд, свежая строка остаётся), 'timedQuiet' (10 секунд и всё скрыто — история по наведению)
    netSync: 'auto', // v0.165: синхронизация фишек — авто (до 4 игроков включительно — классика «полное состояние», 5+ — лёгкая); classic — всегда полное; light — всегда лёгкая
  },
  setOptions: (p) => {
    const options = { ...get().options, ...p };
    // v0.57 МИГРАЦИЯ: старые сохранённые опции содержат галочку ntsc (boolean) и не знают
    // про ntscMode — превращаем её в режим (true → 1 «Полосатый», false → 0); явный
    // ntscMode в p всегда главнее (после v0.58 сброса эта ветка фактически неактивна)
    if (p.ntscMode === undefined && typeof p.ntsc === 'boolean') {
      options.ntscMode = p.ntsc ? 1 : 0;
    }
    // v0.58 ОДНОКРАТНЫЙ СБРОС NTSC: по решению автора оба NTSC-режима («Полосатый» и
    // «Мягкий CRT») по умолчанию ВЫКЛЮЧЕНЫ; полосатый фильтр (сканлайны) остаётся
    // включённым. Сброс выполняется один раз: у кого миграция v0.57 или ручной выбор
    // успели включить NTSC — после обновления фильтр выключится; включение ПОСЛЕ этого
    // обновления сохраняется как обычный выбор (ntscReset уже true)
    if (!options.ntscReset) {
      options.ntscReset = true;
      options.ntscMode = 0;
    }
    // v0.100 ОДНОКРАТНАЯ МИГРАЦИЯ FPS ТРАНСЛЯЦИИ: у всех, кто не трогал ползунок руками
    // (то есть осталось старое значение по умолчанию 10), ставим новый дефолт 30.
    // Осознанные выборы (5/15/20 и т.д.) НЕ трогаем. После миграции выбор сохраняется как обычно.
    if (!options.fpsReset) {
      options.fpsReset = true;
      if (options.streamFps === 10) options.streamFps = 30;
    }
    // v0.197 ОДНОКРАТНАЯ МИГРАЦИЯ АВТОПАУЗЫ ЗАГРУЗКИ СОХРАНЕНИЯ: заказчик («по дефолту
    // переключатель автопаузы при загрузки сохранения в редакторе сохранений пусть будет
    // выключена») — у игроков, обновившихся с ≤0.196, в настройках лежит true (дефолт
    // той эпохи); один раз выключаем. Кто включал СОЗНАТЕЛЬНО и хочет обратно — включит
    // галочку в Опциях снова; повторов миграции больше не будет (pauseMig197).
    if (!options.pauseMig197) {
      options.pauseOnSaveLoad = false;
      options.pauseMig197 = true;
    }
    setVolume(options.volume);
    set({ options });
    try { localStorage.setItem('retropolia-options', JSON.stringify({ state: { options } })); } catch { /* noop */ }
  },

  tiles: [],
  maps: [],
  roms: [],
  saves: [],
  tokens: [],
  anims: [],
  bossAnims: [],
  npcAnims: [],
  sounds: [],
  challenges: [],
  animTiles: [],
  animGroups: [],
  refresh: async () => {
    const [tiles, maps, roms, saves, tokens, anims, bossAnims, npcAnims, sounds, challenges, animTiles, animGroups] = await Promise.all([
      idbAll<TileDef>('tiles'),
      idbAll<GameMap>('maps'),
      idbAll<RomDef>('roms'),
      idbAll<SaveDef>('saves'),
      idbAll<TokenDef>('tokens'),
      idbAll<AnimDef>('anims'),
      idbAll<BossAnimDef>('bossAnims'),
      idbAll<NpcAnimDef>('npcAnims'),
      idbAll<SoundDef>('sounds'),
      idbAll<CustomChallenge>('challenges'),
      idbAll<TileImg>('animTiles'),
      idbAll<TileGroup>('animGroups'),
    ]);
    let tileList = tiles.map((e) => e.value);
    if (tileList.length === 0) {
      const seeds = builtinTiles();
      await Promise.all(seeds.map((t) => idbPut('tiles', t.id, t)));
      tileList = seeds;
    }
    const sortMaps = maps.map((e) => e.value).sort((a, b) => b.updatedAt - a.updatedAt);
    /* v0.166 ЛЕГКАЯ БАЗА: в ОЗУ живут сохранения БЕЗ состояния (state вычитается) —
       состояние ядра эмулятора это base64 на сотни КБ и десятки МБ на запись; раньше
       idbAll('saves') тащил ВСЕ состояния в память при каждом старте и каждом refresh()
       (запись/удаление/переименование сохранения) — вкладка раздувалась, задыхался GC,
       пропадали короткие звуки и браузер перезагружал страницу «из-за нехватки памяти».
       Полная запись достаётся из базы idbGet('saves', id) в момент использования. */
    const lightSaves = saves.map((e) => {
      const { state, ...rest } = e.value;
      void state;
      return { ...rest, stateSize: typeof state === 'string' ? (state as string).length : e.value.stateSize };
    }).sort((a, b) => a.slot - b.slot);
    set({
      tiles: tileList.sort((a, b) => Number(!!a.builtin) - Number(!!b.builtin) || a.createdAt - b.createdAt),
      maps: sortMaps,
      roms: roms.map((e) => e.value).sort((a, b) => a.name.localeCompare(b.name)),
      saves: lightSaves,
      tokens: tokens.map((e) => e.value).sort((a, b) => a.createdAt - b.createdAt),
      anims: anims.map((e) => e.value).sort((a, b) => a.createdAt - b.createdAt),
      bossAnims: bossAnims.map((e) => e.value).sort((a, b) => a.createdAt - b.createdAt),
      npcAnims: npcAnims.map((e) => e.value).sort((a, b) => a.createdAt - b.createdAt),
      sounds: sounds.map((e) => e.value).sort((a, b) => a.createdAt - b.createdAt),
      challenges: challenges.map((e) => e.value).sort((a, b) => b.createdAt - a.createdAt),
      animTiles: animTiles.map((e) => e.value),
      animGroups: animGroups.map((e) => e.value),
    });
  },

  toasts: [],
  autoHub: '', // v0.214
  toast: (text, kind = 'info') => {
    bbLog('ui', 'toast', { t: text, k: kind }); // v0.211 чёрный ящик: все плашки — события
    const id = Date.now() + Math.random();
    set((st) => ({ toasts: [...st.toasts.slice(-3), { id, text, kind }] }));
    setTimeout(() => set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })), 4200);
  },
  quizTarget: null,
  setQuizTarget: (id) => set({ quizTarget: id }),

  icons: {},
  setIcon: (id, icon) => set((st) => {
    const icons = { ...st.icons };
    if (icon) icons[id] = icon; else delete icons[id];
    return { icons };
  }),

  room: null,
  turnResolved: '', // v0.212: рабочий TURN на эту комнату (заполняется перед openRoom)
  netInfo: { online: false, local: true, links: 0, signal: 'connecting', attempts: 0 },
  selfId: mkSelfId(),
  session: null,
  sessionMap: null,
  sync: {},
  setSync: (id, pct) => set((st) => ({ sync: { ...st.sync, [id]: pct } })),
  diceShake: null,
  setDiceShake: (d) => set({ diceShake: d ? { ...d, ts: Date.now() } : null }),
  resumeClaims: {},
  setResumeClaim: (curId, savedId) => set((st) => ({ resumeClaims: { ...st.resumeClaims, [curId]: savedId } })),
  resumeSnap: null,
  setResumeSnap: (snap) => set({ resumeSnap: snap }),
  boot: (room, _isHost, session, map) => set({ room, session, sessionMap: map, screen: 'lobby' }),
  setSession: (s) => set({ session: s }),
  setNetInfo: (n) => set({ netInfo: n }),
  leaveRoom: () => {
    bbLog('net', 'leaveRoom', { code: get().room?.code }); // v0.211 чёрный ящик
    void bbSessionEnd(); // v0.212: конец сессии — метка в мастере + доп. файл (если включён режим)
    const r = get().room;
    if (r) r.close();
    stopDoor(); // v0.109 БОГАЧ: дверь донатов закрывается вместе с партией
    set({ room: null, session: null, sessionMap: null, romCache: {}, saveCache: {}, romReadyTick: 0, sync: {}, diceShake: null, resumeClaims: {}, resumeSnap: null, netInfo: { online: false, local: true, links: 0, signal: 'connecting', attempts: 0 } });
  },

  romCache: {},
  saveCache: {},
  romReadyTick: 0,
  cacheRomData: (romId, buf, saveId, saveState) => {
    const st = get();
    const romCache = { ...st.romCache, [romId]: buf };
    const saveCache = saveId !== undefined ? { ...st.saveCache, [saveId]: saveState ?? null } : st.saveCache;
    set({ romCache, saveCache, romReadyTick: st.romReadyTick + 1 });
  },
}));

// Восстанавливаем сохранённые опции при старте
export async function initApp() {
  try {
    const raw = localStorage.getItem('retropolia-options');
    if (raw) {
      const parsed = JSON.parse(raw) as { state?: { options?: Partial<GameOptions> } };
      if (parsed.state?.options) useApp.getState().setOptions(parsed.state.options);
    }
  } catch { /* noop */ }
  try {
    await useApp.getState().refresh();
  } catch (e) {
    // Сбой IndexedDB не должен вешать загрузку — игра откроется с пустой библиотекой
    console.error('Не удалось прочитать локальную библиотеку:', e);
    useApp.getState().toast('Локальное хранилище недоступно — библиотека пуста', 'err');
  }
  /* v0.167: одноразовая чистка накопившихся автосейвов (раньше 5 слотов на КОД
     комнаты — каждая партия добавляла 5 записей-тяжеловесов, «Загрузить игра»
     падала по памяти). Ручные сохранения не трогаются. */
  try {
    const { pruneAutosaveBloat } = await import('./snapPrune');
    await pruneAutosaveBloat((text, kind) => useApp.getState().toast(text, kind));
  } catch { /* noop */ }
}

export async function getRomData(romId: string): Promise<ArrayBuffer | null> {
  const buf = await idbGet<ArrayBuffer>('blobs', `rom-${romId}`);
  return buf ?? null;
}

export async function getBlobText(key: string): Promise<string | null> {
  const v = await idbGet<string>('blobs', key);
  return v ?? null;
}

export { idbGet };

import { useEffect, useState } from 'react';
export function useBlobImage(id?: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    if (!id) { setUrl(null); return; }
    // картинка может быть сохранена как сам data-URL, а не ключ в blobs
    if (id.startsWith('data:')) { setUrl(id); return; }
    idbGet<string>('blobs', id).then((v) => { if (on) setUrl(v ?? null); }).catch(() => { if (on) setUrl(null); });
    return () => { on = false; };
  }, [id]);
  return url;
}

/* v0.211 чёрный ящик: режимы ролловеров — из сохранённых опций (модульные дефолты могут разойтись после перезагрузки) */
try { const bbSt = useApp.getState(); bbSetModes({ hourly: bbSt.options.bbHourly, session: bbSt.options.bbSession }); } catch { /* noop */ }
