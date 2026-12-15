import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp, getRomData, useBlobImage } from '../store';
import { dispatch, streamBus, type StreamPacket } from '../useGame';
import { CELL, cellAtPoint, cellCenter, drawBoard, drawRubgOverlay, fitView, mapSize, plateMetrics, plateNumAt, plateRectOf, smoothPxPerFrame, jumpFrameFactor, DEF_MOVE_SPEED, clampMoveSpeed } from '../render';
import { patrolPos } from '../patrol';
import { cellHushed, cellRectOf, cellTaskOf, frendyCartTaskIdx, bogachCellList, fmtClock, spentInfo } from '../engine';
import { effectLabel } from './TaskEditor';
import { cardArt, cartridgeArt } from '../assets';
import { cartImgSrcOf } from '../cartridge'; // v0.144: обложка/фото картриджа задания
import { frendyConsoleImgOfRegion, frendyConsoleImg } from '../consoleAssets'; // v0.144/145: фото приставок (Dendy/Famicom/NES)
import SegaBox, { emuBootStamp, nesCoreForRom, type SegaApi } from '../SegaBox';
import { bbLog } from '../blackbox'; // v0.211 чёрный ящик
import { ensureTaskRom, yaCachedName } from '../yandexRoms';
import { bgHit, isFloatT, oamHit, opOk, readAt } from '../memcode';
import KeyBinder from '../KeyBinder';
import {
  loadEmuPrefs, PREFS_EVENT, codeToEjsKey, listGamepads, collectPadButtons,
  INVBACK_KEY_DEFAULT, INVBACK_PAD_DEFAULT, INV_PAD_DEFAULT,
  FURN_KEY_DEFAULT, FURN_PAD_DEFAULT,
  ZOOMIN_KEY_DEFAULT, ZOOMIN_PAD_DEFAULT, ZOOMOUT_KEY_DEFAULT, ZOOMOUT_PAD_DEFAULT,
  MAP_KEY_DEFAULT, MAP_PAD_DEFAULT,
  padBtnName, padBtnLabel,
  PAD_ACTIONS, SEGA_ACTIONS,
  NES_TO_RETRO, SEGA_TO_RETRO,
  FAMILY_ACTIONS, FAMILY_KEYS_FIELD, FAMILY_KEY_KIND, FAMILY_RETRO, FAMILY_HINT,
  padFamilyOf, consoleLabel, consoleAspect, PICKUP_KEY_DEFAULT, PICKUP_PAD_DEFAULT,
} from '../input';
import { saveSessionSnapshot } from './Lobby';
import QuizOverlay from './QuizOverlay';
import { AnimPreview, EmuVolumeChip, Field, GhostBtn, Ic, Modal, PxBtn, Stepper, Coin, CoinRow } from '../ui';
import { PLAYER_COLORS, SKIP_COST, SKIP_COINS_DEFAULT, SKILL_TURNS, CHAOS_LIST, chaosLabel, JOY_LIST, SAVE_KIND_LABEL, saveKindOf, isJourneyLike, isQuestMode, isBogachMode, isQuizovoMode, isBossCatchMode, isSoloMode, isFrendyMode, FRENDY_PHRASES, FRENDY_FURNACE_NEAR, FRENDY_CONSOLE_NEAR, questGoalText, tileAt, tileRectOf, tileNumOf, tilePlayPorts, tilePlayHidden, coinsStr, normResMode, RUBG_ITEMS, RUBG_ZONE_PHASES, RUBG_STOP_CD, RUBG_STEAL_RANGE, RUBG_HP_MAX, RUBG_WIN_HP, RUBG_LOSE_HP, RUBG_BELT_SLOTS, doorKeyHex, doorKeyName, taskPlatLabel, TASK_PLATS, frameWallsOf, cartRegionOfRom } from '../types';
import type { AnimClip, CardDef, ChaosKind, CutsceneDef, GameMap, GameSession, MemCond, NpcLibEntry, PlacedNpc, PortalZone, PlayerState, QuestGoal, SaveDef, TaskDef, TokenDef, TokenDir, RubgItem, RubgItemKind, CartRegion } from '../types';
import Randomizer from './Randomizer';
import TradeWindow from './TradeWindow';
/* v0.135: карточка «Лор Френди» убрана из игры (и отсюда, и из обучения) — предысторию
   злодея игрок пока НЕ узнаёт: продолжение расследования со Скаллер и Алдер впереди. */
import { nodeShowsQuests, nodeShowsShop } from '../dialogHubs';
import { idbGet } from '../db';
import { sfx } from '../sound';
import { VERSION } from '../version'; // v0.199: версия в файле медали Френди

/* v0.123 FRENDY: ОЗВУЧКА ФРАЗОЧЕК — mp3 из assets/frendy/*.mp3 (голос Дмитрий, заниженный питч).
   v0.124: сопоставление файлов ЯВНОЕ (по имени) — модуль ../frendyVoice; нет файла — фолбэк на синтез речи. */
import { frendyPhraseVoice, makeFrendyAudio, frendyVol } from '../frendyVoice';
import { FrendyIntroCine, EndCredits, XFinale } from './FrendyCine'; // v0.124: интро-катсцена + титры со стингером; v0.134: финал «Секретные материалы»
import { agentFrame, agentPortrait, AGENT_NAMES, EPI_SCRIPT, type AgentWho } from '../agentsAssets'; // v0.132: агенты Альдер/Скаллер (эпилог FRENDY)
import { AgentsVn, VnText } from './AgentsVn'; // v0.132: разговор агентов в стиле визуальной новеллы + печатная машинка
import { BogachPanel } from './BogachPanel'; // v0.109 БОГАЧ: панель донатов хоста
import { FrendyInvGrid, FrendyFurnaceModal, FrendyConsoleModal, ChipArt } from './FrendyInv'; // v0.141 FRENDY: DIABLO-инвентарь (сетка 10×6, печь + рюкзак); v0.142: + пиксельная микросхема (ChipArt)
import { hasDice } from '../bogach'; // v0.109: проверка пакостей/радостей «только для кубиков»
import { DONATE_DICE_ONLY } from '../types';
import {
  PAD_MOUSE_HINT, padMouseSetClicksOff, padMouseIsOff, usePadMouseOff,
  padMouseAutoHide, padMouseAutoRestore, // v0.183: автоматика мыши вокруг заданий (окна / выход из партии)
} from '../padMouse'; // v0.170/171: мышь с джойстика (правый стик + R1/R2) — глобальная (App.tsx), здесь авто-режим окон
import { startLoop, stopLoop, syncLoops, stopGroup, killGroup, stopOneShot, playOneShot } from '../loopsnd';

/* единичные векторы направлений фишки — для расчёта хода чужой фишки со СКОРОСТЬЮ КАРТЫ */
const DIRV: Record<TokenDir, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

/* v0.132 ЭПИЛОГ: список спрайтов агентов для drawBoard (кадр выбран в rAF) */
type BoardDrawAgents = { who: AgentWho; x: number; y: number; img: HTMLImageElement | null; flip?: boolean }[];

/* НЕВИДИМЫЕ СТЕНЫ (JOURNEY): точка (центр фишки) внутри прямоугольника стены?
   Стены в игре НЕ рисуются — фишка просто не проходит сквозь них, скользя по краю. */
/* v0.55: у стены может быть key (ДВЕРЬ цвета) — с ключом того же цвета она открыта */
/* v0.152: mapB — СОБЫТИЕ включило КАРТУ B всей карты: стены берутся из map.wallsB
   (стены карты A перестают действовать); у карты B своих стен нет — действуют обычные */
const wallsActive = (m: GameMap, mapB?: boolean) => (mapB && m.wallsB ? m.wallsB : (m.walls ?? []));
const inWall = (m: GameMap, x: number, y: number, removed?: string[], keys?: string[], mapB?: boolean): boolean => {
  for (const w of wallsActive(m, mapB)) {
    if (w.id && removed?.includes(w.id)) continue; // снята квестом
    if (w.key && keys?.includes(w.key)) continue; // дверь открыта ключом
    if (x >= w.x && x < w.x + w.w && y >= w.y && y < w.y + w.h) return true;
  }
  /* v0.97: БОРТА ТАЙЛОВ — рамки штампов с пометкой «борта» (всегда сплошные) */
  for (const st of m.stamps ?? []) {
    if (!st.frame) continue;
    for (const w of frameWallsOf(st)) {
      if (x >= w.x && x < w.x + w.w && y >= w.y && y < w.y + w.h) return true;
    }
  }
  return false;
};

/* v0.57: КОРОБКА ФИШКИ — нельзя войти ВНУТРЬ стены. Раньше проверялся только ЦЕНТР фишки:
   она визуально «утопала» в стене, пока центр не касался её края (пройти насквозь было
   нельзя, а внутрь — можно). Теперь блокируется пересечение стены с коробкой вокруг
   центра: радиус считается от размера спрайта фишки (34px → ~14px, 64px → ~27px),
   скольжение по стене сохранено (оси X и Y проверяются отдельно). */
const inWallBox = (m: GameMap, x: number, y: number, r: number, removed?: string[], keys?: string[], mapB?: boolean): boolean => {
  for (const w of wallsActive(m, mapB)) {
    if (w.id && removed?.includes(w.id)) continue; // снята квестом
    if (w.key && keys?.includes(w.key)) continue; // дверь открыта ключом
    if (x + r > w.x && x - r < w.x + w.w && y + r > w.y && y - r < w.y + w.h) return true;
  }
  /* v0.97: БОРТА ТАЙЛОВ — рамки штампов с пометкой «борта» (всегда сплошные):
     фишка внутри тайла прижимается спрайтом к его границе, но центр остаётся в тайле */
  for (const st of m.stamps ?? []) {
    if (!st.frame) continue;
    for (const w of frameWallsOf(st)) {
      if (x + r > w.x && x - r < w.x + w.w && y + r > w.y && y - r < w.y + w.h) return true;
    }
  }
  return false;
};

const colRadiusOf = (p: PlayerState, toks: TokenDef[]): number => {
  const tok = p.tokenKey ? toks.find((t) => t.id === p.tokenKey) : null;
  const size = tok ? (tok.size ?? (tok.anim ? 64 : 34)) : (p.tokenSize ?? 34);
  return Math.max(8, Math.min(30, Math.round(size * 0.42)));
};

/* QUEST: выполнена ли цель квеста/концовки У ИГРОКА (клиентская копия движка — для UI) */
const questGoalDoneFor = (sess: GameSession, p: PlayerState, g: QuestGoal | undefined): boolean => {
  if (!g || g.kind === 'none') return false;
  switch (g.kind) {
    case 'boss': return !!g.bossId && (sess.qBossDown?.[p.id] ?? []).includes(g.bossId);
    case 'bosses': return (sess.qBossDown?.[p.id] ?? []).length >= Math.max(1, Math.floor(g.count ?? 1));
    case 'tasks': return (sess.qDone?.[p.id] ?? []).length >= Math.max(1, Math.floor(g.count ?? 1));
    case 'coins': return (p.coinsLeft ?? 0) >= Math.max(1, Math.floor(g.count ?? 1));
    case 'hp': return (p.hp ?? RUBG_HP_MAX) >= Math.max(1, Math.floor(g.count ?? 1));
    case 'time': return p.secLeft >= Math.max(60, Math.floor(g.count ?? 60));
    case 'tries': return p.triesLeft >= Math.max(1, Math.floor(g.count ?? 1));
    case 'deliver': {
      const n = Math.max(1, Math.floor(g.count ?? 1));
      if (g.res === 'time') return p.secLeft >= n;
      if (g.res === 'tries') return p.triesLeft >= n;
      if (g.res === 'hp') return (p.hp ?? RUBG_HP_MAX) >= n;
      return (p.coinsLeft ?? 0) >= n;
    }
    default: return false;
  }
};

/* v0.51: скидка игрока у этого NPC (сданные квесты → сумма процентов, потолок 90) — для бейджа кнопки «Торговать» */
const discBadge = (npc: PlacedNpc, flags: Record<string, boolean>): number => {
  let d = 0;
  for (const x of npc.discounts ?? []) if (x.questId && flags[`quest:${x.questId}`]) d += Math.max(0, Math.floor(x.pct));
  return Math.min(90, d);
};

/* ---------- v0.190: СОХРАНЕНИЕ ЗАДАНИЯ ДОГОНЯЕТСЯ ДО СТАРТА ЭМУЛЯТОРА ----------
   Поимка Френди сажает жертву за приставку, и задание со saveId раньше открывало
   эмулятор СРАЗУ: если сохранение ещё не доехало (карта импортирована без сейвов,
   P2P-передача в полёте, «Данные карты загружаются от хоста») — ядро стартовало на
   СВЕЖЕЙ памяти, и codeFail «HP == 0» (Пятница 13) проваливал задание, которое
   игрок ещё даже не начинал. Теперь состояние догоняется ДО монтирования ядра:
   до 4 попыток (saveCache → база, гостю — запрос needRom хосту между попытками);
   что не нашлось за ~4.5 с — то null: окно покажет баннер «СОХРАНЕНИЕ НЕ НАЙДЕНО»,
   а кодовые условия отключатся (см. гейт в мониторе ниже). */
const taskSaveFetch = async (
  saveId: string | undefined,
  romId: string,
  askHost: boolean,
  cancelled: () => boolean,
): Promise<unknown> => {
  if (!saveId) return null;
  /* v0.209 СЕЙВ ОТ ДРУГОГО РОМА: SaveDef хранит romId, для которого сейв записан. Если он НЕ
     совпадает с ромом задания (перепривязка сейва к ячейке с другим ромом — частый случай:
     «сделал ячейку с контрой и этим сохранением»), состояние НЕ грузим вовсе — на чужом роме
     оно роняет ядро («function signature mismatch») и лечится только перезаписью. Возвращаем
     null: баннер «СОХРАНЕНИЕ… НЕ НАЙДЕНО ИЛИ ОТ ДРУГОГО РОМА» + гейт кодовых условий v0.190. */
  const full = saveId ? await idbGet<SaveDef>('saves', saveId) : null;
  if (full?.romId && full.romId !== romId) return null;
  for (let i = 0; i < 4; i++) {
    const st = useApp.getState();
    const hit = st.saveCache[saveId] ?? full?.state ?? null;
    if (hit || cancelled()) return hit;
    if (i === 0 && askHost) { st.room?.send('needRom', { romId, saveId }); bbLog('task', 'needRomAsk', { romId, saveId, host: askHost }); } // v0.211
    await new Promise((r) => setTimeout(r, 1500));
  }
  const st = useApp.getState();
  const got = st.saveCache[saveId] ?? full?.state ?? null;
  bbLog('task', 'saveSrc', { saveId, got: !!got, cache: !!st.saveCache[saveId], idb: !!full?.state }); // v0.212: откуда взялось состояние для старта
  return got;
};


export default function GameScreen() {
  const st = useApp();
  const { session: s, sessionMap: map, selfId: me, options, room } = st;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // единый API эмулятора EmulatorJS (и NES, и SEGA)
  const ejsApiRef = useRef<SegaApi | null>(null);

  const [viewMode, setViewMode] = useState<'follow' | 'world'>('follow');
  const [peekMap, setPeekMap] = useState(false);
  const [worldZoom, setWorldZoom] = useState(1);
  const worldPanRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null);
  const mysteryRef = useRef<Set<number> | undefined>(undefined);
  // осмотр карты своим ходом ДО броска: смещение и зум камеры в режиме слежения
  const lookPanRef = useRef({ x: 0, y: 0 });
  const lookZoomRef = useRef(1);
  const lookDragRef = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null);
  /* РЕЖИМ КОМНАТ (АЙЗЕК): roomNumRef — номер текущей плитки-комнаты наблюдаемого (для rAF:
     маска темноты и зажим камеры), roomNumUi — его копия для HUD-бейджа; roomFlashTs — метка
     смены комнаты (ключ вспышки затемнения); portalTpAt — момент последнего прыжка через
     портал (его звук УЖЕ играет портал — при смене комнаты через портал звук не дублируем);
     roomMapRef — защита от ложной вспышки при смене карты (первая комната не считается сменой). */
  const roomNumRef = useRef<number | null>(null);
  const prevRoomRef = useRef<number | null>(null);
  const roomMapRef = useRef<GameMap | null>(null);
  const portalTpAtRef = useRef(0);
  /* ТУМАН ИССЛЕДОВАНИЯ (карта мира в режиме комнат): номера ОТКРЫТЫХ (посещённых) плиток.
     visitedPlatesRef — источник для маски карты мира (rAF, без ре-рендеров); visitedCnt —
     копия размера для HUD-бейджа «открыто k». Живут до перезапуска партии/смены карты. */
  const visitedPlatesRef = useRef<Set<number>>(new Set());
  const [visitedCnt, setVisitedCnt] = useState(0);
  const [roomNumUi, setRoomNumUi] = useState<number | null>(null);
  const [roomFlashTs, setRoomFlashTs] = useState(0);
  /* v0.152: ВИЗУАЛЬНАЯ ПЛАШКА СМЕНЫ КАРТЫ (событие «смена карты»): когда хост включает
     КАРТУ B (или возвращает A), у ВСЕХ на карте всплывает плашка «🌃 НАСТУПИЛА КАРТА B» /
     «🌄 СНОВА КАРТА A» — видно, на какую карту сменилось поле (стены теперь тоже по карте B).
     bgBPrevRef — прошлый снимок s.bgB: плашка показывается только на РЕАЛЬНОМ изменении,
     а не при первом входе в партию/переподключении */
  const [bgBanner, setBgBanner] = useState<{ icon: string; label: string; ts: number } | null>(null);
  const bgBPrevRef = useRef<string | null>(null);
  const bgBannerTimer = useRef<number | null>(null);
  /* ---------- v0.124 FRENDY: катсцены, титры и туман карт-плиток ---------- */
  /* visitedTilesRef — открытые КАРТЫ-ПЛИТКИ (ид) для тумана «скрывать не открытые»
     (плиточный режим + опция карты / FRENDY): пополняется по позициям фишек каждый кадр. */
  const visitedTilesRef = useRef<Set<string>>(new Set());
  const [frendyIntro, setFrendyIntro] = useState(false); // интро-катсцена в начале раунда
  const [creditsOpen, setCreditsOpen] = useState(false); // титры/финальные катсцены
  const introShownRef = useRef(''); // код партии, для которой интро уже показано
  const [isFs, setIsFs] = useState(false);
  const emuWrapRef = useRef<HTMLDivElement>(null);
  const prevPeekRef = useRef(false);
  const [shake, setShake] = useState<{ holding: boolean; a: number; b: number }>({ holding: false, a: 1, b: 1 });
  /* «rolling» — кубики крутятся после отпускания кнопки, пока не придёт АВТОРИТЕТНЫЙ
     результат от хоста. Так у всех игроков кубики «останавливаются» одновременно и
     показывают одни и те же числа — никаких расхождений из-за пинга. */
  const [rolling, setRolling] = useState(false);
  const lastRollRef = useRef(0);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [invOpen, setInvOpen] = useState(false);
  /* v0.141: окно ПЕЧИ (FRENDY) — объявлено РЯДОМ с инвентарём: блок хода и пульс «занят» используют его выше */
  const [furnOpen, setFurnOpen] = useState(false);
  const [aimItemId, setAimItemId] = useState<string | null>(null); // RUBG: выбранное оружие для атаки
  // осмотр ячейки на карте (клик по ней) — доступен всем, включая зрителей
  const [inspectIdx, setInspectIdx] = useState<number | null>(null);
  // увеличенная трансляция поверх карты (зритель переключается на трансляцию целиком)
  const [streamBig, setStreamBig] = useState(false);
  const inspectDownRef = useRef<{ x: number; y: number } | null>(null);

  /* ---------- жеребьёвка: тряска кубика и автозапуск ---------- */
  const [roShake, setRoShake] = useState(false);
  const [roFace, setRoFace] = useState(6);
  const roShakeIntRef = useRef(0);
  const roStartRef = useRef(0);
  /* roWaiting — отпустили кнопку, но официальное значение ещё не пришло от хоста.
     Пока ждём, кубик продолжает вращаться (не «замирает» на дефолтной шестёрке). */
  const [roWaiting, setRoWaiting] = useState(false);
  const startRoShake = () => {
    if (roShake || roWaiting) return;
    roStartRef.current = Date.now();
    setRoShake(true);
    roShakeIntRef.current = window.setInterval(() => {
      const f = 1 + Math.floor(Math.random() * 6);
      setRoFace(f);
      /* транслируем перемешивание соперникам — они видят, как трясётся кубик */
      room?.send('shake', { from: me, a: f, b: f });
      sfx.dice();
    }, 75);
  };
  const endRoShake = () => {
    if (!roShake) return;
    const holdMs = Date.now() - roStartRef.current;
    setRoShake(false);
    setRoWaiting(true); // кубик докрутится, пока не придёт значение
    sfx.drop();
    dispatch({ t: 'roll', id: me, holdMs });
  };
  /* официальное значение пришло — останавливаем докрутку на нём */
  useEffect(() => {
    if (!roWaiting) return;
    if (s?.rollOffValues?.[me] !== undefined) {
      clearInterval(roShakeIntRef.current);
      setRoWaiting(false);
    }
  }, [roWaiting, s?.rollOffValues, me]);
  /* v0.152: ПЛАШКА «КАРТА B / КАРТА A» при событии «смена карты»: сравниваем снимок
     s.bgB с прошлым; плашку видим ВСЕ (состояние в сессии — синхронно у всех) */
  useEffect(() => {
    const bg = s?.bgB;
    const sig = bg ? JSON.stringify(bg) : '';
    const prev = bgBPrevRef.current;
    if (prev === null) { bgBPrevRef.current = sig || ''; return; } // первый вход в партию — без плашки
    if (sig === prev) return;
    bgBPrevRef.current = sig;
    const wasMap = prev.includes('"map":true');
    const nowMap = bg?.map === true;
    const panels = !!(bg && ((bg.tiles && Object.keys(bg.tiles).length) || (bg.plates && Object.keys(bg.plates).length)));
    let icon = '🌄';
    let label: string;
    if (nowMap && !wasMap) { icon = '🌃'; label = 'НАСТУПИЛА КАРТА B'; }
    else if (!nowMap && wasMap) { label = 'СНОВА КАРТА A'; }
    else if (nowMap && wasMap) { icon = '🌃'; label = panels ? 'КАРТА B: СМЕНИЛАСЬ ПАНЕЛЬ' : 'КАРТА B'; }
    else { label = panels ? 'КАРТА A: ПАНЕЛЬ ВЕРНУЛАСЬ' : 'КАРТА A'; }
    setBgBanner({ icon, label, ts: Date.now() });
    if (bgBannerTimer.current) window.clearTimeout(bgBannerTimer.current);
    bgBannerTimer.current = window.setTimeout(() => setBgBanner(null), 3200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.bgB]);
  /* страховка: если значение так и не пришло — не крутим вечно */
  useEffect(() => {
    if (!roWaiting) return;
    const t = setTimeout(() => { clearInterval(roShakeIntRef.current); setRoWaiting(false); }, 6000);
    return () => clearTimeout(t);
  }, [roWaiting]);
  /* зрители видят тряску кубика жеребьёвки из сетевых сообщений shake.
     Запоминаем последний кадр, чтобы в паузах не «мигала» дефолтная шестёрка. */
  const roRoller = s?.phase === 'rollOff' ? s.players[s.rollOffIdx] : undefined;
  const roRemoteShake = !!st.diceShake && !!roRoller && st.diceShake.from === roRoller.id && st.diceShake.from !== me && Date.now() - st.diceShake.ts < 700;

  const [romBuf, setRomBuf] = useState<ArrayBuffer | null>(null);
  const [saveState, setSaveState] = useState<unknown>(null);
  const [emuKey, setEmuKey] = useState(0);
  const [stream, setStream] = useState<StreamPacket | null>(null);
  const [tick, setTick] = useState(0); // тик таймера: перерисовка + двигает nearNpc (патрули)
  const [tplOpen, setTplOpen] = useState(false);
  const [bogOpen, setBogOpen] = useState(false); // v0.109 БОГАЧ: панель донатов
  const [histOpen, setHistOpen] = useState(false); // v0.116: окно ПОЛНОЙ истории партии (поиск + время)
  /* v0.142: РЕЖИМЫ ИСТОРИИ СОБЫТИЙ (Опции → «Партия» → «История событий на поле»):
     'full' — как раньше (6 строк + строка истории), 'last' — только последнее событие,
     'timed' — каждое событие 10 с, потом исчезает (свежая строка остаётся),
     'timedQuiet' — как 'timed', но исчезает и свежая, а строка истории — только по наведению.
     logTick дёргает перерисовку в режимах с 10-секундным таймером. */
  const [logTick, setLogTick] = useState(0);
  useEffect(() => {
    const m = options.eventLog ?? 'full';
    if (m !== 'timed' && m !== 'timedQuiet') return;
    const iv = window.setInterval(() => setLogTick((x) => x + 1), 500);
    return () => window.clearInterval(iv);
  }, [options.eventLog]);

  const viewRef = useRef({ x: 0, y: 0, zoom: 1 });
  const dispRef = useRef<Record<string, { x: number; y: number }>>({});
  const prevDispRef = useRef<Record<string, { x: number; y: number }>>({}); // позиция фишки в прошлом кадре — для направления анимации
  const hopRef = useRef<Record<string, { queue: number[]; last: number; lastDir?: 'up' | 'down' | 'left' | 'right'; speed?: number }>>({});
  const arrivedRef = useRef(0);
  /* игроки, чья фишка СЕЙЧАС идёт со СВОИМ звуком (anim.snd) — вместо «щелчков» шагов */
  const moveSndRef = useRef<Set<string>>(new Set());
  const holdStartRef = useRef(0);
  const shakeIntRef = useRef(0);
  /* ---------- JOURNEY: прямое управление фишкой ----------
    journeyKeys — зажатые направления (клавиши и D-pad), journeySelf —
    локальная позиция СВОЕЙ фишки (мгновенный отклик; хосту — апдейты ~6 раз/с) */
  const journeyKeys = useRef<Set<TokenDir>>(new Set());
  /* tp — обновление несёт прыжок через портал; pinside — зоны порталов, внутри которых
     фишка СЕЙЧАС стоит (вход срабатывает только при переходе снаружи внутрь — без
     повторного срабатывания, пока не выйдешь); snapCam — камера мгновенно за фишкой */
  const journeySelf = useRef<{ x: number; y: number; dir?: TokenDir; moving: boolean; dirty: boolean; lastSent: number; tp?: boolean; pz?: string; pinside: Set<string> } | null>(null);
  const snapCamRef = useRef(false);
  const rubgLastPhaseRef = useRef<GameSession['phase'] | null>(null); // смена фазы RUBG (для снапа камеры после высадки)
  /* экранный D-pad: пока открыт мини-экран (карман/взлом) или ИНВЕНТАРЬ — направления
     игнорируются, фишка на фоне стоит (ref объявлен ниже, читается в рантайме после монтирования) */
  const journeyPress = (d: TokenDir, on: boolean) => {
    if (on && (pocketBlockRef.current || taskWinRef.current || invBlockRef.current || furnBlockRef.current || consoleBlockRef.current)) return; // v0.155: + окно МОЕГО задания; v0.144: окно приставки тоже стоит
    if (on) journeyKeys.current.add(d); else journeyKeys.current.delete(d);
  };
  /* ---------- FX: разовые анимации-спектакль (5-я/6-я фишки, реакции боссов) ----------
     fxStart — локальный старт клипа (rAF-мс) по id fx С УЧЁТОМ паузы delay;
     звук и fxDone — по ОДНОМУ разу; fxBreak — разбитие ячейки в момент старта клипов */
  const fxStartRef = useRef<Map<string, number>>(new Map());
  const fxDoneSentRef = useRef<Set<string>>(new Set());
  const fxBreakSentRef = useRef<Set<string>>(new Set());
  const fxSndRef = useRef<Set<string>>(new Set());
  const fxSndTimersRef = useRef<number[]>([]); // отложенные звуки fx (старт после паузы)
  /* ЛОКАЛЬНЫЙ момент появления разбитых ячеек — для короткой анимации осколков
     (считаем от своего clock: рассинхрон часов хоста не ломает анимацию) */
  const brokenAtRef = useRef<Record<number, number>>({});
  /* ---------- JOURNEY: стрелки ДЖОЙСТИКА (геймпад) ---------- */
  const journeyPadRef = useRef<Set<TokenDir>>(new Set());
  /* чужие фишки JOURNEY (трансляция): якорь (последняя авторитетная точка), направление,
     флаг «идёт» и точная скорость карты (px/с). Апдейты (~6/с) лишь ПОДТВЕРЖДАЮТ движение */
  const journeyRemote = useRef<Record<string, { ax: number; ay: number; vx: number; vy: number; t: number; dir?: TokenDir; mv: boolean }>>({});

  const mePlayer = s?.players.find((p) => p.id === me);
  const active = s ? s.players[s.turn % s.players.length] : null;
  const myTurn = !!active && active.id === me;
  const ch = s?.challenge ?? null;
  const isJourney = isJourneyLike(map?.mode); // JOURNEY, JOURNEY SOLO и RUBG — одна механика свободного хождения
  /* v0.55: SKILL CHALLENGE с тумблером «свободное перемещение» ходит как JOURNEY (хост) */
  const skillWalk = map?.mode === 'skill' && !!map?.skillFree;
  const walkFree = isJourney || skillWalk;
  const isSoloJourney = map?.mode === 'journey1p';
  const isSkill = map?.mode === 'skill';
  /* БЕЗ КАРТЫ: только СТАРЫЕ карты-челленджи v0.36.0 (возможность создавать убрана).
     SKILL CHALLENGE снова играется НА КАРТЕ. */
  const isMapless = !!(map?.mapless);
  /* ---------- RUBG (Retro Ultimate Battle Ground) — «ретро-PUBG» ---------- */
  const isRubg = map?.mode === 'rubg';
  /* РЕЖИМ КОМНАТ (АЙЗЕК) — для HUD и скрытия кнопок обзора: только при разбивке на плитки,
   не в RUBG (нужны общий план и фаза самолёта) и при БОЛЕЕ чем одной плитке */
  const roomsOnUi = !!map && !!map.roomMode && !!map.plateSize && map.mode !== 'rubg' && plateMetrics(map).total > 1;
  const rubg = s?.rubg;
  const myJob = isRubg && s && rubg ? rubg.jobs?.[me] : undefined;
  const myRubgTask = s && map && myJob !== undefined ? cellTaskOf(s, map, myJob.cellIdx) : null;
  const mySteal = isRubg && rubg ? rubg.steals?.[me] : undefined; // воруется У МЕНЯ из кармана
  const myStealing = isRubg && rubg ? Object.values(rubg.steals ?? {}).find((x) => x.thief === me) : undefined; // я ворую
  /* ---------- QUEST / QUEST SOLO: индивидуальная игра ---------- */
  const isQuest = isQuestMode(map?.mode);
  /* v0.76: ПАТРУЛЬНЫЕ боссы ловят игроков в QUEST и (новое) JOURNEY/JOURNEY SOLO */
  const bossCatch = isBossCatchMode(map?.mode);
  /* v0.76: плитки «невидимые соседи» — вспышка перехода работает и вне режима комнат */
  const tileHiddenUi = !!map?.tileGrid && tilePlayHidden(map.tileGrid);
  const isQuestSolo = map?.mode === 'quest1p';
  /* v0.104 БОГАЧ: монетная битва — задания общие (qJobs), окна личного задания и выбор вариантов переиспользованы */
  const isBogach = isBogachMode(map?.mode);
  /* v0.163 QUIZowo: конкурс квизов на очки — свой HUD (⭐ очки), свой финал (таблица мест) */
  const isQuizovo = isQuizovoMode(map?.mode);
  /* ---------- v0.123 FRENDY: хеллоуинский хоррор (Freddy Krueger × Dendy) ---------- */
  const isFrendy = isFrendyMode(map?.mode);
  const frendy = s?.frendy;
  /* v0.132 ЭПИЛОГ «СЕКРЕТНЫЕ МАТЕРИАЛЫ»: после ПОБЕДЫ и стингера игра продолжается —
     Альдер идёт к печи, хост ведёт Скаллер, разговор — визуальная новелла (видят все). */
  const epi = frendy?.epi;
  const epiMode = s?.phase === 'epilogue';
  const epiTalk = epiMode && epi?.stage === 'talk' ? epi : null;
  const hostId = s?.players.find((p) => p.isHost)?.id ?? null;
  const myQJob = (isQuest || isBogach || isFrendy) && s ? s.qJobs?.[me] : undefined;
  const myQTask = s && map && myQJob !== undefined ? cellTaskOf(s, map, myQJob.cellIdx) : null;
  const inStealth = !!mePlayer?.stealth;
  const coinsActive = map?.startCoins !== undefined; // монеты включены на карте
  const coinsOnly = coinsActive && !!map?.coinsOnly; // только монеты — время/попытки не предлагаются
  /* РЕСУРС ПАРТИИ (выбор ОДНОГО в редакторе): hp — «полоска HP» (RUBG и карты с выбором «HP»),
     coinsOnly — «монеты», иначе — «время и попытки». В HUD показывается только выбранный ресурс.
     v0.55 QUEST — СМЕСЬ РЕСУРСОВ: показываем И ПОЛОСКУ HP, И МОНЕТЫ (задания бьют по HP,
     победы дают монеты, монеты нужны для торговли). */
  const questMixed = isQuest;
  const hpRes = isRubg || map?.resMode === 'hp' || questMixed || isFrendy; // v0.123: во FRENDY тоже показываем полоску HP
  const coinsRes = !hpRes && coinsOnly;
  const pointsRes = isQuizovo; // v0.163: в QUIZowo ресурс — ОЧКИ (⭐) — время/попытки/монеты не показываются
  const skipCoinsNeed = Math.max(0, Math.floor(map?.skipCoins ?? SKIP_COINS_DEFAULT)); // цена пропуска в бронзе
  /* v0.104 БОГАЧ: ячейка, где Я выбираю задание (первый вошедший) + список её вариантов */
  const myPick = isBogach && s && map ? (Object.entries(s.qPicks ?? {}).find(([, pk]) => pk.by === me)?.[0] ?? null) : null;
  const myPickIdx = myPick !== null ? Number(myPick) : -1;
  const myPickList = myPickIdx >= 0 ? bogachCellList(s!, map!, myPickIdx) : [];
  /* v0.106 VERSUS: ожидание после пропуска/поражения, потраченное на задание */
  const myQWait = isBogach && s ? s.qWait?.[me] : undefined;
  const myQSpent = isBogach && s ? (s.qSpent?.[me] ?? 0) : 0;
  /* v0.104 БОГАЧ: мои иммунитеты торговцев (ждут активации / тикают) — v0.107: живут в ИНВЕНТАРЕ */
  const myImmunes = (isBogach || isQuest) && s ? s.qImmunes?.[me] ?? [] : [];
  const task = s && map && ch ? cellTaskOf(s, map, ch.cellIdx) : null;
  /* v0.70 ТОЛЬКО ПО КОДУ: у задания ручные кнопки отключены — победа/поражение решают только коды CodeSearch */
  const chCodeOnly = !!task?.codeOnly;
  const qCodeOnly = !!myQTask?.codeOnly;
  const rCodeOnly = !!myRubgTask?.codeOnly;
  const activeChaos = task?.chaos ? [task.chaos] : [];
  // v0.184: «Реверс крестовины» и «Без выстрелов» — смена кнопок запрещена, пока задание с пакостью идёт
  const controlsLocked = task?.chaos === 'invertPad' || task?.chaos === 'noShoot';
  const lockChipText = task?.chaos === 'noShoot'
    ? '😈 Без выстрелов: боевые кнопки НЕ работают, смена кнопок ЗАПРЕЩЕНА'
    : '😈 Реверс крестовины: смена кнопок ЗАПРЕЩЕНА';
  // «Штраф ×2»: цена пропуска удваивается (10 вместо 5)
  const skipNeed = SKIP_COST * (task?.chaos === 'skipX2' ? 2 : 1);
  const invCount = (mePlayer?.inventory?.length ?? 0) + (isQuest || isFrendy ? (mePlayer?.items?.length ?? 0) : 0);
  const incomingTrades = (s?.trades ?? []).filter((o) => o.to === me && (o.status === 'pending' || o.status === 'countered'));
  const taskRom = task ? st.roms.find((r) => r.id === task.romId) : undefined;
  const isSega = !!taskRom && taskRom.ext !== 'nes';
  // семейство раскладки рома задания (NES/SEGA/SNES/GBA/PCE/Atari)
  const padFam = padFamilyOf(taskRom?.ext, taskRom?.fileName);

  /* раскладка клавиш для слоя переназначения эмулятора; пересчитывается при
     сохранении в редакторе «Управление» (событие PREFS_EVENT) */
  const [prefsTick, setPrefsTick] = useState(0);
  useEffect(() => {
    const bump = () => setPrefsTick((x) => x + 1);
    window.addEventListener(PREFS_EVENT, bump);
    return () => window.removeEventListener(PREFS_EVENT, bump);
  }, []);
  /* v0.147: БУКВА КЛАВИШИ ПОДЪЁМА для HUD-подсказки (по умолчанию F) — живая:
     меняется сразу после переназначения в «Управлении» (PREFS_EVENT → prefsTick) */
  const pickupKeyLbl = useMemo(() => (loadEmuPrefs().pickupKey ?? PICKUP_KEY_DEFAULT).toUpperCase(), [prefsTick]);
  const remapSpec = useMemo(() => {
    const p = loadEmuPrefs();
    const spec: { idx: number; key: string }[] = [];
    if (padFam === 'nes') {
      for (const a of PAD_ACTIONS) {
        const idx = NES_TO_RETRO[a];
        const key = codeToEjsKey(p.keys[a] || '');
        if (idx !== undefined && key) spec.push({ idx, key });
      }
    } else if (padFam === 'sega') {
      for (const a of SEGA_ACTIONS) {
        const idx = SEGA_TO_RETRO[a];
        const key = (p.segaKeys[a] || '').toLowerCase();
        if (idx !== undefined && key) spec.push({ idx, key });
      }
    } else {
      const keys = p[FAMILY_KEYS_FIELD[padFam]] as Record<string, string>;
      const isCode = FAMILY_KEY_KIND[padFam] === 'code';
      for (const a of FAMILY_ACTIONS[padFam]) {
        const idx = FAMILY_RETRO[padFam][a];
        const k = keys[a] ?? '';
        if (idx !== undefined && k) spec.push({ idx, key: isCode ? codeToEjsKey(k) : k.toLowerCase() });
      }
    }
    return spec;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [padFam, emuKey, prefsTick]);
  const segExt = (taskRom?.fileName.split('.').pop() ?? 'md').toLowerCase();
  const romName = taskRom?.name ?? 'ROM';
  const taskImg = useBlobImage(task?.imageId);
  const cardImg = useBlobImage(s?.pendingCard?.card.imageId);
  const rTaskImg = useBlobImage(myRubgTask?.imageId); // картинка ЛИЧНОГО задания RUBG
  const qTaskImg = useBlobImage(myQTask?.imageId); // картинка ЛИЧНОГО задания QUEST
  const qCardImg = useBlobImage(s?.qCards?.[me]?.imageId); // картинка выпавшей карточки QUEST

  /* ---------- загрузка рома и сохранения под челлендж ----------
     Гость сначала смотрит in-memory кэш (полученный по сети от хоста), затем свою
     IndexedDB. Если рома нет нигде — просит хост прислать бинарник (needRom). */
  /* v0.161: ссылка папки ромов для докачки задания — из КАРТЫ (romsYandex),
     из srcYandex любого рома заданий карты или своя сохранённая в «Запуске
     эмулятора» (она же уезжает в файле игры — exportGame). */
  const yaTaskLink = (): string => {
    const st0 = useApp.getState();
    if (map?.romsYandex) return map.romsYandex;
    for (const c of map?.cells ?? []) {
      const t = c.task;
      if (!t) continue;
      const rd = st0.roms.find((r) => r.id === t.romId);
      if (rd?.srcYandex) return rd.srcYandex;
    }
    return localStorage.getItem('rcgYaRomsLink') || '';
  };
  const romReadyTick = useApp((x) => x.romReadyTick);
  const isHost = !!room?.isHost;
  useEffect(() => {
    let on = true;
    setRomBuf(null);
    setSaveState(null);
    if (!task) return;
    void (async () => {
      const cache = useApp.getState();
      let buf: ArrayBuffer | null = cache.romCache[task.romId] ?? null;
      if (!buf) buf = (await getRomData(task.romId)) ?? null;
      if (!on) return;
      /* v0.161: АВТОДОКАЧКА РОМА ЗАДАНИЯ С ЯНДЕКС ДИСКА (хост и соло; гостю ром
         привозит хост по needRom) — по TaskDef.romFile из папки карты. Ром
         записывается ПОД id задания — ядро по расширению, P2P и экспорт родные. */
      if (!buf && (isHost || !room) && task.romFile) {
        const lk = yaTaskLink();
        buf = await ensureTaskRom(task.romId, task.romFile, lk);
        if (buf) { const fn = yaCachedName(lk); useApp.getState().toast(fn ? `Ром задания скачан с «${fn}» и добавлен в библиотеку` : 'Ром задания скачан с Яндекс Диска и добавлен в библиотеку', 'ok'); }
      }
      if (!buf) {
        if (!isHost) {
          // рома нет — запрашиваем у хоста; эффект перезапустится по romReadyTick
          room?.send('needRom', { romId: task.romId, saveId: task.saveId });
          bbLog('task', 'needRomAsk', { romId: task.romId, saveId: task.saveId, host: isHost }); // v0.211
        } else {
          useApp.getState().toast('Ром не найден в библиотеке — загрузите его в эмуляторе', 'err');
        }
        return;
      }
      /* v0.166/v0.190: состояние сохранения достаём из базы; если его ещё нет —
         догоняем (ретраи + запрос хосту) ДО старта ядра */
      const sv = await taskSaveFetch(task.saveId, task.romId, !isHost, () => !on);
      if (!on) return;
      setRomBuf(buf);
      setSaveState(sv);
      setEmuKey((k) => k + 1);
    })();
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch?.cellIdx, s?.challenge?.status === 'choose' ? 0 : 1, romReadyTick, isHost]);

  /* ---------- перезагрузка сохранения (попытка / нарушение) ---------- */
  const reloadId = ch?.reloadId ?? 0;
  useEffect(() => {
    if (reloadId > 0) {
      // и NES, и SEGA теперь на EmulatorJS: перезапуск ядра с сохранением (или с начала)
      ejsApiRef.current?.loadSaveReliable((saveState as string | null) ?? null);
      sfx.alarm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadId]);

  /* ---------- v0.68 ЗАЧЁТ ПО КОДУ (CodeSearch) — см. эффект ниже, после объявления qArmed/rubgJobArmed ---------- */

  /* ---------- RUBG: загрузка рома ЛИЧНОГО задания (эмулятор у самого игрока) ---------- */
  const [rRomBuf, setRRomBuf] = useState<ArrayBuffer | null>(null);
  const [rSaveState, setRSaveState] = useState<unknown>(null);
  const [rEmuKey, setREmuKey] = useState(0);
  const rRomDef = myRubgTask ? st.roms.find((r) => r.id === myRubgTask.romId) : undefined;
  /* v0.60: расширение для ПРОПОРЦИЙ полного экрана: старые SEGA-ромы хранятся как 'sega'
     (gg/sms/md — всё внутри), поэтому .gg без распознавания получил бы 4:3 вместо родных 160×144 */
  const rRomExt = rRomDef ? (rRomDef.ext === 'sega' ? (rRomDef.fileName.split('.').pop() ?? 'md').toLowerCase() : rRomDef.ext) : undefined;
  useEffect(() => {
    let on = true;
    setRRomBuf(null); setRSaveState(null);
    if (!myRubgTask) return;
    void (async () => {
      const cache = useApp.getState();
      let buf: ArrayBuffer | null = cache.romCache[myRubgTask.romId] ?? null;
      if (!buf) buf = (await getRomData(myRubgTask.romId)) ?? null;
      if (!on) return;
      /* v0.161: докачка рома ЛИЧНОГО задания RUBG с Яндекса (хост/соло) */
      if (!buf && (isHost || !room) && myRubgTask.romFile) {
        const lk = yaTaskLink();
        buf = await ensureTaskRom(myRubgTask.romId, myRubgTask.romFile, lk);
        if (buf) { const fn = yaCachedName(lk); useApp.getState().toast(fn ? `Ром задания скачан с «${fn}» и добавлен в библиотеку` : 'Ром задания скачан с Яндекс Диска и добавлен в библиотеку', 'ok'); }
      }
      if (!buf) {
        if (!isHost) { room?.send('needRom', { romId: myRubgTask.romId, saveId: myRubgTask.saveId }); bbLog('task', 'needRomAsk', { romId: myRubgTask.romId, saveId: myRubgTask.saveId, host: false }); } // v0.211
        return;
      }
      /* v0.166/v0.190: состояние сохранения — догоняем до старта ядра (см. taskSaveFetch) */
      const sv = await taskSaveFetch(myRubgTask.saveId, myRubgTask.romId, !isHost, () => !on);
      if (!on) return;
      setRRomBuf(buf); setRSaveState(sv); setREmuKey((k) => k + 1);
    })();
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myJob?.cellIdx, romReadyTick]);

  /* ---------- QUEST: загрузка рома ЛИЧНОГО задания (эмулятор у самого игрока) ---------- */
  const [qRomBuf, setQRomBuf] = useState<ArrayBuffer | null>(null);
  const [qSaveState, setQSaveState] = useState<unknown>(null);
  const [qEmuKey, setQEmuKey] = useState(0);
  const qRomDef = myQTask ? st.roms.find((r) => r.id === myQTask.romId) : undefined;
  /* v0.60: см. rRomExt — реальное расширение для пропорций полного экрана */
  const qRomExt = qRomDef ? (qRomDef.ext === 'sega' ? (qRomDef.fileName.split('.').pop() ?? 'md').toLowerCase() : qRomDef.ext) : undefined;
  useEffect(() => {
    let on = true;
    setQRomBuf(null); setQSaveState(null);
    if (!myQTask) return;
    void (async () => {
      const cache = useApp.getState();
      let buf: ArrayBuffer | null = cache.romCache[myQTask.romId] ?? null;
      if (!buf) buf = (await getRomData(myQTask.romId)) ?? null;
      if (!on) return;
      if (!buf) {
        if (!isHost) { room?.send('needRom', { romId: myQTask.romId, saveId: myQTask.saveId }); bbLog('task', 'needRomAsk', { romId: myQTask.romId, saveId: myQTask.saveId, host: false }); } // v0.211
        return;
      }
      /* v0.166/v0.190: состояние сохранения — догоняем до старта ядра (см. taskSaveFetch) */
      const sv = await taskSaveFetch(myQTask.saveId, myQTask.romId, !isHost, () => !on);
      if (!on) return;
      setQRomBuf(buf); setQSaveState(sv); setQEmuKey((k) => k + 1);
    })();
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myQJob?.cellIdx, myQJob?.startedAt, romReadyTick]); // v0.117: + startedAt — новое задание на ТОЙ ЖЕ ячейке (ячейка ожила из запасного варианта) перезагружает ром/сейв, а не показывает старую игру

  /* ---------- QUEST: «СТАРТ ИГРЫ» — эмулятор на паузе до нажатия; локальные паузы ----------
     v0.117: сброс и по startedAt — новое задание на ТОЙ ЖЕ ячейке снова требует «Старт игры»
     (раньше арм оставался от прошлой гонки — эмулятор играл сам, без кнопки). */
  const [qArmed, setQArmed] = useState(false);
  useEffect(() => { setQArmed(false); }, [myQJob?.cellIdx, myQJob?.startedAt]);
  const [qPaused, setQPaused] = useState(false);
  useEffect(() => { setQPaused(false); }, [myQJob?.cellIdx, myQJob?.startedAt, qArmed]);
  useEffect(() => { bbLog('emu', 'gatePause', { mode: 'quest', armed: qArmed, paused: qPaused, peek: peekMap }); }, [qArmed, qPaused, peekMap]); // v0.212 чёрный ящик
  /* ---------- v0.207 VERSUS «ГОТОВ К ИГРЕ»: одновременный старт у всех ----------
     Нажал «Готов к игре» → движок пишет qReady[я]; когда КАЖДЫЙ участник гонки на ячейке
     готов — движок ставит qGo[cellIdx], и ЭТОТ эффект снимает паузу эмулятора у всех
     клиентов разом (разница — только доставка состояния, ~доли секунды). Опоздавший
     (вошёл на ячейку после старта): qGo уже стоит — его собственное нажатие «Готов к
     игре» запускает сразу его игру, остальных не трогает. */
  const myQGo = isBogach && myQJob ? (s?.qGo?.[myQJob.cellIdx] ?? 0) : 0;
  const myQReady = isBogach && !!myQJob && s?.qReady?.[me]?.cellIdx === myQJob.cellIdx;
  useEffect(() => {
    if (!isBogach || !myQJob) return;
    if (myQGo && myQReady && !qArmed) { sfx.start(); setQArmed(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myQGo, myQReady, qArmed, isBogach, myQJob?.cellIdx, myQJob?.startedAt]);
  /* v0.101: «УЙТИ» теперь засчитывает ПОРАЖЕНИЕ (движок) — двухшаговое подтверждение от случайного клика */
  const [qLeaveArm, setQLeaveArm] = useState(false);
  useEffect(() => { setQLeaveArm(false); }, [myQJob?.cellIdx, myQJob?.startedAt, qArmed]);

  /* ---------- RUBG: «СТАРТ ИГРЫ» в личном задании — эмулятор на паузе до нажатия,
     чтобы игрок мог подготовиться (прочитать задание, настроить управление).
     Сброс при входе в новую ячейку задания. ---------- */
  const [rubgJobArmed, setRubgJobArmed] = useState(false);
  useEffect(() => { setRubgJobArmed(false); }, [myJob?.cellIdx]);
  /* ЛОКАЛЬНАЯ пауза эмулятора в задании (кнопка «Пауза», как в других режимах):
     паузит игру без сброса — вернулся из карты мира / нажал «Продолжить» и играешь дальше */
  const [rubgPaused, setRubgPaused] = useState(false);
  useEffect(() => { setRubgPaused(false); }, [myJob?.cellIdx, rubgJobArmed]);
  useEffect(() => { bbLog('emu', 'gatePause', { mode: 'rubg', armed: rubgJobArmed, paused: rubgPaused, peek: peekMap }); }, [rubgJobArmed, rubgPaused, peekMap]); // v0.212 чёрный ящик

  /* ---------- v0.183: АВТОМАТИКА МЫШИ С ДЖОЙСТИКА ВОКРУГ ЗАДАНИЙ ----------
     Пока МОЙ эмулятор крутится в задании (совместное, личный квест/БОГАЧ/FRENDY,
     VERSUS/RUBG) — мышь с джойстика ВЫКЛЮЧАЕТСЯ сама (R1/R2 свободны для игры,
     курсор не мешает). Прошёл/проиграл/пауза/карта мира/чужой ход/«Старт игры»
     — включается обратно (кнопки окна и панели снова нажимаются с джоя).
     Ручной тумблер (F7/L3) старше автоматики: включил сам во время игры — при
     закрытии ничего не трогаем (autoOffByUs, см. padMouse.ts). Галочки «Управления»
     padMouseAutoTask/padMouseEnabled проверяются внутри padMouseAutoHide/Restore. */
  const chRunMouse = !!ch && myTurn && ch.status === 'playing' && !ch.paused;
  useEffect(() => { if (chRunMouse) padMouseAutoHide(); else padMouseAutoRestore(); }, [chRunMouse]);
  const qRunMouse = myQJob !== undefined && !!myQTask && qArmed && !qPaused && !peekMap;
  useEffect(() => { if (qRunMouse) padMouseAutoHide(); else padMouseAutoRestore(); }, [qRunMouse]);
  const jRunMouse = myJob !== undefined && rubgJobArmed && !rubgPaused && !peekMap;
  useEffect(() => { if (jRunMouse) padMouseAutoHide(); else padMouseAutoRestore(); }, [jRunMouse]);
  /* вышли из партии (размонтирование GameScreen) — вернуть мышь, если выключали её сами */
  useEffect(() => () => padMouseAutoRestore(), []);

  /* ---------- v0.68 ЗАЧЁТ ПО КОДУ (CodeSearch): пока играем задание с условием —
     раз в полсекунды читаем память эмулятора. Условие ПОБЕДЫ выполнено → задание
     зачитывается само: челлендж — как «Выполнено» (голосование как обычно), RUBG/QUEST —
     личное задание закрыто с пометкой «по коду». УСЛОВИЕ ПОРАЖЕНИЯ (codeFail) приоритетнее:
     выполнено — задание проваливается само (RUBG/QUEST — как кнопка «Провалено»,
     челлендж — автоперезапуск задания). Пока эмулятор на паузе/не запущен — молчим. ---------- */
  const codeFiredRef = useRef('');
  const codeFailFiredRef = useRef('');
  const failStreakRef = useRef(0); // v0.189: счётчик ПОДРЯД идущих совпадений условия поражения
  const winStreakRef = useRef(0); // v0.193: победа по коду тоже требует ДВУХ подряд совпадений (мусорный байт свежей памяти больше не выигрывает)
  const winArmedRef = useRef(false); // v0.194: для победы «== 0» значение должно побывать > 0 (босс был жив)
  const failArmRef = useRef(false); // v0.195: арминг фазы «БЫЛО» двухфазного ПОРАЖЕНИЯ
  const bootSeenRef = useRef(0); // v0.194: метка загрузки ядра, по которой обнуляется арминг/счётчики
  const chPlaying = !!ch && ch.status === 'playing' && !!ch.started;
  const qJobOn = !!myQJob && !!myQTask && qArmed && !qPaused;
  const rJobOn = myJob !== undefined && !!myRubgTask && rubgJobArmed && !rubgPaused;
  const chCode = chPlaying && ch ? task?.code ?? undefined : undefined;
  const qCode = qJobOn && myQJob ? myQTask?.code ?? undefined : undefined;
  const rCode = rJobOn && myJob ? myRubgTask?.code ?? undefined : undefined;
  const chCodeF = chPlaying && ch ? task?.codeFail ?? undefined : undefined;
  const qCodeF = qJobOn && myQJob ? myQTask?.codeFail ?? undefined : undefined;
  const rCodeF = rJobOn && myJob ? myRubgTask?.codeFail ?? undefined : undefined;
  const activeCode = chCode ?? qCode ?? rCode;
  const activeFail = chCodeF ?? qCodeF ?? rCodeF;
  /* v0.197 ДОПОЛНИТЕЛЬНЫЕ УСЛОВИЯ (TaskEditor «+ Условие победы / + Условие поражения»):
     источник — то же задание, что даёт активный код (классика ch → личное QUEST/Френди q →
     RUBG r). У ПОБЕДЫ дополнительные условия ОБЯЗАТЕЛЬНЫ (зачёт = основной код И все
     дополнительные), у ПОРАЖЕНИЯ срабатывает ЛЮБОЕ (основной код ИЛИ доп. условие).
     Живут в ref — вотчер читает свежий список на каждом опросе, интервал не пересоздаётся. */
  const xTask = chPlaying ? task : qJobOn ? myQTask : rJobOn ? myRubgTask : undefined;
  const codeXRef = useRef<{ w: MemCond[]; f: MemCond[] }>({ w: [], f: [] });
  codeXRef.current = { w: xTask?.codeWinExtra ?? [], f: xTask?.codeFailExtra ?? [] };
  const extraWinStRef = useRef<{ armed: boolean; streak: number; latched: boolean }[]>([]); // арминг/счётчик/латч каждого доп. условия победы
  const extraFailStRef = useRef<{ armed: boolean; streak: number; latched: boolean }[]>([]); // то же у доп. условий поражения
  /* v0.198: ЛАТЧ ОСНОВНОГО УСЛОВИЯ («запомнить выполнение») — однажды устоявшись,
     основное условие считается выполненным до конца задания, даже если значение ушло;
     сброс — новый key (перезапуск задания) и перезапуск ядра (emuBootStamp) */
  const winMainLatchRef = useRef(false);
  const failMainLatchRef = useRef(false);
  useEffect(() => {
    if (!activeCode && !activeFail && !codeXRef.current.w.length && !codeXRef.current.f.length) return;
    /* v0.189 ГРАЖДАНСКАЯ ОБОРОНА ОТ МГНОВЕННОГО ПРОВАЛА НА ЗАГРУЗКЕ СОХРАНЕНИЯ (заказчик:
       «задание с автопроигрышем иногда сразу проигрывается при запуске, а иногда правильно;
       похоже, игра стартует с начала, ещё до загрузки сохранения — HP на заставке 0»):
       EJS_loadStateURL применяется ПОСЛЕ старта ядра, и в окне ~0.5–2 с игра живёт на
       свежей памяти — codeFail «HP == 0» успевал сработать с ОДНОГО опроса. Теперь: (1)
       первые 2.5 с после старта ядра условие поражения НЕ проверяется (emuBootStamp —
       SegaBox обновляет его на каждом запуске/перезапуске/загрузке сохранения); (2) после
       грейса провал зачитывается только при ДВУХ ПОДРЯД совпадениях (по 500 мс) —
       случайный ноль на загрузке провалом не считается, а настоящий «HP стоит на нуле»
       сработает на ~1 с позже. Условие ПОБЕДЫ не гейтится: ложная победа на свежей памяти
       маловероятна, а честную победу задерживать незачем.
       v0.193: ОТМЕНЕНО для победы — заказчик: «захожу на ячейку DEADLY TOWERS, жму ON —
       сразу засчитывается победа». Его карта ловит кодом победы «LOUDERS > 99» МУСОРНЫЙ
       байт свежей памяти NES (до применения EJS_loadStateURL в байте >99). Победа теперь
       гейтится тем же грейсом 2.5 с + ДВА опроса подряд — см. ниже. */
    failStreakRef.current = 0;
    failArmRef.current = false;
    winStreakRef.current = 0;
    winArmedRef.current = false;
    winMainLatchRef.current = false; // v0.198: латч «запомнить» — с чистого листа
    failMainLatchRef.current = false;
    extraWinStRef.current = []; // v0.197: арминг/счётчики доп. условий — с чистого листа
    extraFailStRef.current = [];
    const key = ch
      ? `c:${ch.cellIdx}:${ch.reloadId}`
      : myQJob
        ? `q:${myQJob.cellIdx}:${myQJob.startedAt}`
        : myJob
          ? `r:${myJob.cellIdx}:${myJob.startedAt}`
          : '';
    if (!key) return;
    const iv = setInterval(() => {
      try {
        /* v0.194: перезапуск ядра (новый запуск/перезапуск/загрузка сохранения) — задание
           с чистого листа: арминг и счётчики подряд обнуляются, чтобы победа «== 0» из
           прошлого прогона не прижилась в новом (босс в новом прогоне ещё не заспавнился). */
        if (bootSeenRef.current !== emuBootStamp.ts) {
          bootSeenRef.current = emuBootStamp.ts;
          failStreakRef.current = 0;
          failArmRef.current = false;
          winStreakRef.current = 0;
          winArmedRef.current = false;
          winMainLatchRef.current = false; // v0.198
          failMainLatchRef.current = false;
          extraWinStRef.current = []; // v0.197
          extraFailStRef.current = [];
        }
        const heap = ejsApiRef.current?.getHeap?.() ?? null;
        if (!heap) return;
        /* v0.190: задание должно было стартовать ИЗ СОХРАНЕНИЯ, но оно не загрузилось —
           ядро живёт на свежей памяти, и кодовые условия дают ложный исход (провал
           «HP == 0» на заставке). Автопроверка таких заданий отключена — в окне баннер. */
        if ((chCode || chCodeF) && task?.saveId && !saveState) return;
        if ((qCode || qCodeF) && myQTask?.saveId && !qSaveState) return;
        if ((rCode || rCodeF) && myRubgTask?.saveId && !rSaveState) return;
        /* v0.197 ДОПОЛНИТЕЛЬНЫЕ УСЛОВИЯ (TaskEditor «+ Условие победы / + Условие поражения»)
           — считаем на каждом опросе ПОСЛЕ грейса: у ПОБЕДЫ все «условия победы» должны
           устояться ОДНОВРЕМЕННО (логическое И вместе с основным кодом), у ПОРАЖЕНИЯ
           достаточно ЛЮБОГО (ИЛИ). Каждое доп. условие — полный аналог основного кода:
           двухфазное «было → стало», удержание holdSec, у победы арминг «== 0» от «было > 0». */
        const xw = codeXRef.current.w;
        const xf = codeXRef.current.f;
        if (extraWinStRef.current.length !== xw.length) extraWinStRef.current = xw.map(() => ({ armed: false, streak: 0, latched: false }));
        if (extraFailStRef.current.length !== xf.length) extraFailStRef.current = xf.map(() => ({ armed: false, streak: 0, latched: false }));
        /* ---------- v0.198: ЦЕПОЧКА УСЛОВИЙ (И/ИЛИ) + ЛАТЧ «ЗАПОМНИТЬ» + СПРАЙТЫ (op 'oam') ----------
           Каждое доп. условие оценивается КАЖДЫЙ опрос (латч «запомнить» обязан работать
           независимо от соседей — никаких коротких замыканий), затем условия собираются
           в ЦЕПОЧКУ слева направо: основной код «join» усл.1 «join» усл.2 … (join — И
           или ИЛИ, переключатель в редакторе заданий). Нет поля join — дефолт 0.197:
           у ПОБЕДЫ «И», у ПОРАЖЕНИЯ «ИЛИ» — старые задания работают ровно как были.
           ЛАТЧ «запомнить выполнение»: однажды устоявшись (свой стрик ≥ need), условие
           считается выполненным ДО КОНЦА задания, даже если значение потом ушло
           («спрайт мелькнул» — засчитано навсегда); сброс — перезапуск задания (новый
           key) и перезапуск ядра (emuBootStamp). ДЕРЖАТЬ N с — теперь и у однофазных
           условий (спрайт виден N с подряд). op 'oam' — «спрайт на экране»: OAM-таблица
           NES по адресу c.a, тайл c.v виден (Y ≤ 0xDF) — см. oamHit. */
        const evalExtra = (c: MemCond, st: { armed: boolean; streak: number; latched: boolean }, zeroArm: boolean): boolean => {
          let hitX = false;
          if (c.op === 'oam') {
            hitX = oamHit(heap, c.a, c); // v0.203: весь cond — tiles «хоть один» (v0.201), spots «все на местах»
          } else if (c.op === 'bg') {
            hitX = bgHit(heap, c.a, c); // v0.204: тайл фона в клетке / расположение BG-тайлов
          } else {
            const curX = readAt(heap, c.a, c.t);
            if (curX !== null) {
              const twoPhaseX = !!c.then;
              const zeroWinX = zeroArm && !twoPhaseX && c.op === 'eq' && c.v === 0;
              if (twoPhaseX) {
                if (opOk(curX, c.op, c.v, isFloatT(c.t))) st.armed = true; // фаза 1 «БЫЛО»
                const curX2 = readAt(heap, c.then!.a, c.then!.t);
                hitX = st.armed && curX2 !== null && opOk(curX2, c.then!.op, c.then!.v, isFloatT(c.then!.t)); // фаза 2 «СТАЛО»
              } else {
                if (zeroWinX && curX > 0) st.armed = true;
                hitX = opOk(curX, c.op, c.v, isFloatT(c.t)) && (!zeroWinX || st.armed);
              }
            }
          }
          const needX = (c.holdSec ?? 0) > 0 ? Math.max(2, Math.ceil(((c.holdSec ?? 0) * 1000) / 500)) : 2;
          if (hitX) {
            st.streak += 1;
            if (st.streak >= needX) {
              if (c.latch) st.latched = true; // ЗАПОМНИТЬ: до конца задания
              return true;
            }
            return false;
          }
          st.streak = 0;
          return false;
        };
        /* цепочка: acc0 — состояние основного кода (null = основного кода нет: тогда
           ПЕРВОЕ доп. условие начинает цепочку, его join не важен); defJoin — дефолт 0.197 */
        const foldX = (conds: MemCond[], sts: { armed: boolean; streak: number; latched: boolean }[], settled: boolean[], acc0: boolean | null, defJoin: 'and' | 'or'): boolean => {
          let acc = acc0;
          for (let i = 0; i < conds.length; i++) {
            const e = sts[i].latched || settled[i];
            if (acc === null) acc = e;
            else acc = ((conds[i].join ?? defJoin) === 'or') ? (acc || e) : (acc && e);
          }
          return acc === null ? false : acc;
        };
        const fireFail = () => {
          codeFailFiredRef.current = key;
          failStreakRef.current = 0;
          /* v0.202: ПОДПИСЬ ДЛЯ ИСТОРИИ — метка условия, из-за которого провал: сначала метка
             основного условия поражения, затем ЛЮБОГО выполненного доп. (латч тоже считается).
             v0.205: НАОБОРОТ — если сработало ДОП. условие со своей подписью, показываем ЕЁ
             (заказчик: «при выполнения дополнительного условия отображается название основного») */
          const xl = xf.find((c, i) => c.label && (failXSettled[i] || extraFailStRef.current[i]?.latched))?.label;
          const label = xl ?? activeFail?.label;
          /* v0.207 ЗВУК ПОРАЖЕНИЯ (заказчик: «звук тока должен быть только в режиме френди.
             В остальных режимах классический звук поражения»): разряд тока (shock-1..5) —
             ТОЛЬКО во FRENDY; квест/VERSUS/рубг — классические ноты поражения (sfx.fail). */
          const failSfx = () => { if (isFrendy) sfx.shock(); else sfx.fail(); };
          /* v0.207 VERSUS: ПОРАЖЕНИЕ ПО КОДУ = АВТОПЕРЕЗАПУСК ЗАДАНИЯ (заказчик: «в режиме
             versus при поражении по коду надо делать перезапуск задания, а не поражение и
             отнимание сразу 5 монет или потраченных»): игра перезагружается с сохранения,
             списывается 1 бронза (как ручной «Перезапуск задания», траты идут в зачёт),
             задание ПРОДОЛЖАЕТСЯ — фишка не замирает, платы «5 или потраченное» нет.
             Через 5 с ограждение повторного провала снимается (игра уже загрузилась) —
             проиграть и перезапуститься можно снова. */
          const bogachAutoRestart = () => {
            sfx.fail();
            ejsApiRef.current?.loadSaveReliable((qSaveState as string | null) ?? null);
            dispatch({ t: 'qRestart', id: me, cellIdx: myQJob!.cellIdx });
            setTimerRestartTick((x) => x + 1);
            useApp.getState().toast(`💥 Поражение по коду${label ? ` (из-за того, что ${label})` : ''} — задание перезапущено (−1 бронза, траты в зачёт). Пробуй ещё раз!`, 'err');
            window.setTimeout(() => { codeFailFiredRef.current = ''; }, 5000); // '' ≠ key — ограждение снято
          };
          if (chCodeF && ch) dispatch({ t: 'reloadSave', id: me, byCode: true, label });
          else if (qCodeF && myQJob) { if (isBogach) bogachAutoRestart(); else { failSfx(); dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: false, byCode: true, label }); } }
          else if (rCodeF && myJob) { failSfx(); dispatch({ t: 'rubgJobDone', id: me, cellIdx: myJob.cellIdx, win: false, byCode: true, label }); }
          else if (qJobOn && myQJob) { if (isBogach) bogachAutoRestart(); else { failSfx(); dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: false, byCode: true, label }); } }
          else if (rJobOn && myJob) { failSfx(); dispatch({ t: 'rubgJobDone', id: me, cellIdx: myJob.cellIdx, win: false, byCode: true, label }); }
          else if (chPlaying && ch) dispatch({ t: 'reloadSave', id: me, byCode: true, label });
        };
        const fireWin = () => {
          codeFiredRef.current = key;
          winStreakRef.current = 0;
          /* v0.202: ПОДПИСЬ ДЛЯ ИСТОРИИ — метка условия, из-за которого зачёт: метка основного
             кода, иначе метка любого выполненного доп. условия победы (латч тоже считается).
             v0.205: если выполнено ДОП. условие со своей подписью — показываем ЕГО название
             (у победы доп. условия обязательны: основное могло выполниться давно и без выступа) */
          const xl = xw.find((c, i) => c.label && (winXSettled[i] || extraWinStRef.current[i]?.latched))?.label;
          const label = xl ?? activeCode?.label;
          if (chCode && ch) dispatch({ t: 'declareDone', id: me, byCode: true, label });
          else if (qCode && myQJob) dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: true, byCode: true, label });
          else if (rCode && myJob) dispatch({ t: 'rubgJobDone', id: me, cellIdx: myJob.cellIdx, win: true, byCode: true, label });
          else if (qJobOn && myQJob) dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: true, byCode: true, label }); // v0.197: зачёт по доп. условиям
          else if (rJobOn && myJob) dispatch({ t: 'rubgJobDone', id: me, cellIdx: myJob.cellIdx, win: true, byCode: true, label });
          else if (chPlaying && ch) dispatch({ t: 'declareDone', id: me, byCode: true, label });
        };
        const winXSettled: boolean[] = new Array(xw.length).fill(false);
        const failXSettled: boolean[] = new Array(xf.length).fill(false);
        if (Date.now() - emuBootStamp.ts >= 2500) {
          /* все условия — каждый опрос (латч не зависит от соседей) */
          for (let i = 0; i < xw.length; i++) winXSettled[i] = evalExtra(xw[i], extraWinStRef.current[i], true);
          for (let i = 0; i < xf.length; i++) failXSettled[i] = evalExtra(xf[i], extraFailStRef.current[i], false);
        }
        /* ПОРАЖЕНИЕ проверяем ПЕРВЫМ: если победа и провал сошлись разом — игрок проиграл */
        if ((activeFail || xf.length) && codeFailFiredRef.current !== key && Date.now() - emuBootStamp.ts >= 2500) {
          let failMainOK: boolean | null = null;
          if (activeFail) {
            const needF = (activeFail.holdSec ?? 0) > 0 ? Math.max(2, Math.ceil(((activeFail.holdSec ?? 0) * 1000) / 500)) : 2;
            let failHit = false;
            if (activeFail.op === 'oam') {
              failHit = oamHit(heap, activeFail.a, activeFail); // «спрайт на экране» = провал; v0.203: spots тоже
            } else if (activeFail.op === 'bg') {
              failHit = bgHit(heap, activeFail.a, activeFail); // v0.204: «тайл фона в клетке» = провал
            } else {
              const curF = readAt(heap, activeFail.a, activeFail.t);
              /* v0.195: ДВУХФАЗНОЕ ПОРАЖЕНИЕ «БЫЛО → СТАЛО» (как у победы): фаза 1 армирует,
                 фаза 2 триггерит ТОЛЬКО после арминга; holdSec — сколько секунд «стало» должно
                 держаться. Однофазные условия работают как раньше. */
              if (curF !== null) {
                if (activeFail.then) {
                  if (opOk(curF, activeFail.op, activeFail.v, isFloatT(activeFail.t))) failArmRef.current = true;
                  const curF2 = readAt(heap, activeFail.then.a, activeFail.then.t);
                  failHit = failArmRef.current && curF2 !== null && opOk(curF2, activeFail.then.op, activeFail.then.v, isFloatT(activeFail.then.t));
                } else {
                  failHit = opOk(curF, activeFail.op, activeFail.v, isFloatT(activeFail.t));
                }
              }
            }
            if (failHit) {
              failStreakRef.current += 1;
              if (failStreakRef.current >= needF && activeFail.latch) failMainLatchRef.current = true; // v0.198: ЗАПОМНИТЬ
            } else if (!(activeFail.latch && failMainLatchRef.current)) {
              failStreakRef.current = 0;
            }
            failMainOK = (activeFail.latch && failMainLatchRef.current) || failStreakRef.current >= needF;
          }
          if (foldX(xf, extraFailStRef.current, failXSettled, failMainOK, 'or')) { fireFail(); return; }
        }
        if (!activeCode) {
          /* v0.197/198: зачёт ТОЛЬКО дополнительными условиями — цепочка от пустого основания */
          if (foldX(xw, extraWinStRef.current, winXSettled, null, 'and') && codeFiredRef.current !== key) fireWin();
          return;
        }
        /* v0.193: победа по коду ждёт ЗАГРУЗКУ СОХРАНЕНИЯ: те же 2.5 с после старта ядра +
           ДВА опроса подряд (по 500 мс). Честную победу задерживает максимум на ~1 с после
           грейса; мусорный байт свежей памяти больше не выигрывает задание. */
        if (Date.now() - emuBootStamp.ts < 2500) return;
        /* v0.194: ПОБЕДА «ЗНАЧЕНИЕ == 0» ТРЕБУЕТ, ЧТОБЫ ЗНАЧЕНИЕ ПОБЫВАЛО > 0 (заказчик:
           «сделал код на победу, когда HP главного босса будет 0 — игра при запуске задания
           сразу засчитывает победу; может, если босса ещё нет, то и HP у него 0?»). Именно
           так: пока босс не заспавнился, его HP лежит на нуле, и равенство честно выполняется
           с первого опроса — грейс 2.5 с тут не спасает (босса может не быть минуты). Теперь
           ноль засчитывается ТОЛЬКО после того, как в ЭТОМ задании значение побывало > 0:
           босс появился, был жив, умер — победа. Условия «счётчик упал до нуля» не страдают
           (до нуля они падают только с ненулевого значения), остальные операторы (>, <, !=…)
           не тронуты. Грейс и два опроса подряд — как были.
           v0.195: ДВУХФАЗНОЕ УСЛОВИЕ «БЫЛО → СТАЛО» — РАБОЧИЙ СПОСОБ ДЛЯ БОССА, СТАНДАРТ
           RETROACHIEVEMENTS (заказчик: «давай как ты говоришь будем работать. байт состояния,
           было, затем стало. сделай условие как стандарт и как все делают»; и просил
           «сколько должно секунд продержаться»). Когда задана фаза 2 (then), авто-арминг
           «== 0» не нужен — армингом служит ФАЗА 1 «БЫЛО» (например «HP босса > 0»), а
           победа засчитывается, когда ПОСЛЕ неё выполняется фаза 2 «СТАЛО» (например
           «HP == 0») и продержалась holdSec секунд (0/не задано — обычные два опроса ≈ 1 с).
           v0.198: op 'oam' — «спрайт на экране»: в OAM-таблице NES по адресу a есть видимый
           спрайт с тайлом v (финальный спрайт появился — победа). */
        const twoPhase = !!activeCode.then;
        const zeroWin = !twoPhase && activeCode.op === 'eq' && activeCode.v === 0;
        let winHit = false;
        if (activeCode.op === 'oam') {
          winHit = oamHit(heap, activeCode.a, activeCode); // v0.203: весь cond (tiles/spots)
        } else if (activeCode.op === 'bg') {
          winHit = bgHit(heap, activeCode.a, activeCode); // v0.204: тайл фона в клетке / расположение BG
        } else {
          const cur = readAt(heap, activeCode.a, activeCode.t);
          if (cur === null) return;
          if (twoPhase) {
            if (opOk(cur, activeCode.op, activeCode.v, isFloatT(activeCode.t))) winArmedRef.current = true; // фаза 1 «БЫЛО»
            const cur2 = readAt(heap, activeCode.then!.a, activeCode.then!.t);
            winHit = winArmedRef.current && cur2 !== null && opOk(cur2, activeCode.then!.op, activeCode.then!.v, isFloatT(activeCode.then!.t)); // фаза 2 «СТАЛО»
          } else {
            if (zeroWin && cur > 0) winArmedRef.current = true;
            winHit = opOk(cur, activeCode.op, activeCode.v, isFloatT(activeCode.t)) && (!zeroWin || winArmedRef.current);
          }
        }
        const needW = (activeCode.holdSec ?? 0) > 0 ? Math.max(2, Math.ceil(((activeCode.holdSec ?? 0) * 1000) / 500)) : 2;
        if (winHit) {
          winStreakRef.current += 1;
          if (winStreakRef.current >= needW && activeCode.latch) winMainLatchRef.current = true; // v0.198: ЗАПОМНИТЬ
        } else if (!(activeCode.latch && winMainLatchRef.current)) {
          winStreakRef.current = 0;
        }
        const winMainOK = (activeCode.latch && winMainLatchRef.current) || winStreakRef.current >= needW;
        if (foldX(xw, extraWinStRef.current, winXSettled, winMainOK, 'and') && codeFiredRef.current !== key) fireWin();
      } catch { /* ядро перезапустилось — попробуем на следующем тике */ }
    }, 500);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCode?.a, activeCode?.t, activeCode?.op, activeCode?.v, activeCode?.then?.a, activeCode?.then?.t, activeCode?.then?.op, activeCode?.then?.v, activeCode?.holdSec, activeFail?.a, activeFail?.t, activeFail?.op, activeFail?.v, activeFail?.then?.a, activeFail?.then?.t, activeFail?.then?.op, activeFail?.then?.v, activeFail?.holdSec, ch?.cellIdx, ch?.status, ch?.started, ch?.paused, ch?.reloadId, myQJob?.cellIdx, myQJob?.startedAt, qArmed, qPaused, myJob?.cellIdx, myJob?.startedAt, rubgJobArmed, rubgPaused, me, saveState, qSaveState, rSaveState]);

  /* ---------- v0.117 VERSUS: ПОРАЖЕНИЕ В ГОНКЕ — чужая победа остановила МОЮ игру ----------
     Движок пишет qStops[мне] при остановке задания победителем (окно закрывается
     само — состояние без моего qJobs). Здесь — громкое уведомление со звуком провала:
     раньше остановка была немой, игрок не понимал, что его признали проигравшим.
     Свежесть — 15 с: старые записи (сейв/переподключение) не всплывают тостом. */
  const lastStopTsRef = useRef(0);
  const myStop = s?.qStops?.[me];
  useEffect(() => {
    if (!myStop) return;
    if (myStop.ts <= lastStopTsRef.current) return;
    lastStopTsRef.current = myStop.ts;
    if (Date.now() - myStop.ts > 15000) return; // старая запись (после загрузки сейва) — молчим
    const by = s?.players.find((p) => p.id === myStop.by)?.name ?? 'Соперник';
    sfx.fail(); // v0.207: классический звук поражения — разряд тока только во FRENDY (гонка = VERSUS)
    useApp.getState().toast(`💀 ПОРАЖЕНИЕ: ${by} победил в гонке — игра остановлена${myStop.coins > 0 ? ` (−${myStop.coins} бронзы)` : ''}`, 'err');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myStop?.ts, me]);

  /* ---------- ЗВУК ВЫСТРЕЛОВ: новый выстрел в rubg.shots — все клиенты играют звук
     (у пистолета/ПП/снайперки разные звуки). Повторы отсекаются по id выстрела ---------- */
  const seenShotsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const shots = s?.rubg?.shots ?? [];
    for (const sh of shots) {
      if (seenShotsRef.current.has(sh.id)) continue;
      seenShotsRef.current.add(sh.id);
      if (Date.now() - sh.ts > 1200) continue; // старые (после переподключения) не озвучиваем
      if (sh.kind === 'sniper') sfx.shotSniper();
      else if (sh.kind === 'smg') sfx.shotSmg();
      else sfx.shotPistol();
    }
    if (seenShotsRef.current.size > 80) seenShotsRef.current = new Set([...seenShotsRef.current].slice(-40));
  }, [s?.rubg?.shots]);

  /* ---------- БЛОКИРОВКА ХОДЬБЫ, пока открыт мини-экран (КАРМАН при воровстве /
     ВЗЛОМ замка): WASD/стрелки ведут мини-игру, а НЕ фишку на фоне — персонаж стоит ---------- */
  const pocketBlockRef = useRef(false);

  /* ---------- ВЗЛОМ ЯЩИКА: окно мини-игры «замок» (отмычка с пояса) ---------- */
  const [hackBox, setHackBox] = useState<{ cellIdx: number } | null>(null);
  const [hackAttempt, setHackAttempt] = useState(0);
  /* бойки КАЖДОЙ попытки: случайное число случайных бойков уже поднято (0–4, чаще меньше).
     Фиксации НЕ запоминаются между попытками: сломал отмычку — новая попытка рандомится заново,
     чтобы нельзя было «докручивать» чужой прогресс и спамить попытками ради удачного расклада */
  const [hackFixed, setHackFixed] = useState<boolean[]>([]);
  const [hackBroken, setHackBroken] = useState(false); // отмычка сломана — интерфейс остаётся открытым: «другая отмычка» / «открыть силой» / «прекратить»
  const [forceArm, setForceArm] = useState(false); // двухшаговое «открыть силой» (провал = ящик закрыт навсегда)
  useEffect(() => {
    if (!hackBox) { setForceArm(false); return; }
    setForceArm(false); setHackBroken(false); setHackAttempt(0); setHackFixed(randomPrePins());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hackBox?.cellIdx]);
  useEffect(() => { if (!hackBox) setForceArm(false); }, [hackBox]);
  useEffect(() => {
    pocketBlockRef.current = !!myStealing || !!hackBox;
    if (myStealing) journeyKeys.current.clear(); // зажатые до открытия клавиши сбрасываем
  }, [!!myStealing, !!hackBox]);
  /* v0.59: БЛОК ХОДЬБЫ ПРИ ВЫПОЛНЕНИИ ЗАДАНИЯ — окно МОЕГО задания на экране (QUEST — личное
     или боссовое; RUBG — личное) гасит ввод фишки: WASD/крестовина/стик ведут игру в окне
     задания, а фишка на фоне СТОИТ. Раньше в QUEST/RUBG фишка продолжала ходить (задания
     личные — sess.challenge не ставится), а залипшие до окна клавиши не отпускались вообще
     (keyup уходит в iframe эмулятора). */
  const taskWinRef = useRef(false);
  useEffect(() => {
    const open = (myQJob !== undefined && !!myQTask) || myJob !== undefined;
    taskWinRef.current = open;
    if (open) journeyKeys.current.clear(); // залипшие до окна клавиши сбрасываем
  }, [myQJob, !!myQTask, myJob]);
  /* v0.138: ИНВЕНТАРЬ ОТКРЫТ — фишка НЕ ХОДИТ (FRENDY, RUBG, VERSUS, QUEST, JOURNEY):
     WASD/стрелки/крестовина не ведут фишку по карте, пока окно инвентаря на экране
     (раньше персонаж уходил из-под рук, пока игрок возился с предметами). */
  const invBlockRef = useRef(false);
  useEffect(() => {
    invBlockRef.current = invOpen;
    if (invOpen) journeyKeys.current.clear(); // залипшие до окна клавиши сбрасываем
  }, [invOpen]);
  /* v0.141: ОКНО ПЕЧИ открыто — фишка тоже СТОИТ (та же логика, что у инвентаря) */
  const furnBlockRef = useRef(false);
  useEffect(() => {
    furnBlockRef.current = furnOpen;
    if (furnOpen) journeyKeys.current.clear();
  }, [furnOpen]);
  /* v0.144: ОКНО ПРИСТАВКИ открыто — фишка СТОИТ (как у печи) */
  const [consoleOpen, setConsoleOpen] = useState(false);
  const consoleBlockRef = useRef(false);
  useEffect(() => {
    consoleBlockRef.current = consoleOpen;
    if (consoleOpen) journeyKeys.current.clear();
  }, [consoleOpen]);
  /* v0.140: партия кончилась (например, сожгли ПОСЛЕДНЮЮ микросхему прямо из рюкзака) —
     инвентарь закрывается сам, чтобы не закрывать финал/титры.
     v0.142: окно ПЕЧИ закрывается при конце партии ТОЖЕ — иначе оно висит
     над финальным окном «КОШМАР ПОБЕДИЛ» (печь z-40 выше панели z-30). */
  useEffect(() => {
    if (s && s.phase !== 'playing') {
      if (invOpen) setInvOpen(false);
      if (furnOpen) setFurnOpen(false);
      if (consoleOpen) setConsoleOpen(false);
    }
  }, [invOpen, furnOpen, consoleOpen, s?.phase]);
  /* v0.59: челлендж открылся (JOURNEY/SKILL/classic) — зажатые до него клавиши тоже сбрасываем,
     чтобы после задания фишка не убегала на старых зажатиях */
  useEffect(() => {
    if (s?.challenge) journeyKeys.current.clear();
  }, [!!s?.challenge]);
  /* ЯЩИК РЯДОМ: ближайший невскрытый (и не запретный для меня) ячейка-ящик в радиусе 1.5 клетки */
  const nearBox = useMemo(() => {
    if (!isRubg || !s || s.phase !== 'playing' || !map || !me) return null;
    const mp = s.journeyPos?.[me];
    if (!mp) return null;
    const looted = s.rubg?.looted ?? [];
    const banned = s.rubg?.boxBan?.[me] ?? [];
    let best: { idx: number; d: number } | null = null;
    map.cells.forEach((c, i) => {
      if (!c || c.type !== 'loot' || looted.includes(i) || banned.includes(i)) return;
      const r = cellRectOf(map, i);
      if (!r) return;
      const dx = Math.max(r.x - mp.x, 0, mp.x - (r.x + r.w));
      const dy = Math.max(r.y - mp.y, 0, mp.y - (r.y + r.h));
      const d = Math.hypot(dx, dy);
      if (d <= CELL * 1.5 && (!best || d < best.d)) best = { idx: i, d };
    });
    return best as { idx: number; d: number } | null;
  }, [isRubg, s, map, me, s?.journeyPos?.[me ?? '']?.x, s?.journeyPos?.[me ?? '']?.y]);
  /* ---------- QUEST: NPC в радиусе (звук + диалог) — ближайший к моей фишке ---------- */
  const myJourneyPos = s?.journeyPos?.[me];
  const nearNpc = useMemo(() => {
    if ((!isQuest && !isBogach) || !s || s.phase !== 'playing' || !map || !mePlayer || !mePlayer.alive || mePlayer.spect) return null;
    if (!myJourneyPos) return null;
    /* ПАТРУЛЬ (v0.52): NPC с маршрутом считаем в его ТЕКУЩЕЙ точке (формула от времени партии)
       — говорить можно с идущим NPC; тик таймера обновляет позицию дважды в секунду */
    const pBase = s.startedAt || 0;
    const pNow = Date.now();
    let best: { npc: PlacedNpc; def: NpcLibEntry } | null = null;
    let bestD = 0;
    for (const n of map.npcs ?? []) {
      const def = (map.npcLib ?? []).find((x) => x.id === n.nid);
      if (!def || !n.r || n.r <= 0) continue;
      if (!n.dialog && !(n.quests ?? []).length) continue; // ни диалога, ни квестов — не интерактивен
      const pp = n.patrol ? patrolPos(n.patrol, pBase, pNow) : null;
      const d = Math.hypot(myJourneyPos.x - (pp ? pp.x : n.x), myJourneyPos.y - (pp ? pp.y : n.y));
      if (d > n.r) continue;
      if (!best || d < bestD) { best = { npc: n, def }; bestD = d; }
    }
    return best;
  }, [isQuest, isBogach, s, map, mePlayer, myJourneyPos?.x, myJourneyPos?.y, tick]);
  /* v0.123 FRENDY: ПЕЧЬ в радиусе (E — окно «Сжечь микросхему») */
  const nearFurnace = useMemo(() => {
    if (!isFrendy || !s || s.phase !== 'playing' || !map || !mePlayer || !mePlayer.alive || mePlayer.spect) return null;
    if (!myJourneyPos) return null;
    for (let i = 0; i < map.cells.length; i++) {
      if (map.cells[i].type !== 'furnace') continue;
      const r = cellRectOf(map, i);
      if (!r) continue;
      const dx = Math.max(r.x - myJourneyPos.x, 0, myJourneyPos.x - (r.x + r.w));
      const dy = Math.max(r.y - myJourneyPos.y, 0, myJourneyPos.y - (r.y + r.h));
      /* v0.144: ВПЛОТНУЮ — ровно тот радиус, в котором движок реально жжёт (от края) */
      if (Math.hypot(dx, dy) <= FRENDY_FURNACE_NEAR) return { idx: i };
    }
    return null;
  }, [isFrendy, s, map, mePlayer, myJourneyPos?.x, myJourneyPos?.y]);
  /* v0.144 FRENDY: ПРИСТАВКА в радиусе (E — окно «приставка + рюкзак», POWER ON).
     Радиус — от КРАЯ ячейки (FRENDY_CONSOLE_NEAR), как у печи. */
  const nearConsole = useMemo(() => {
    if (!isFrendy || !s || s.phase !== 'playing' || !map || !mePlayer || !mePlayer.alive || mePlayer.spect) return null;
    if (!myJourneyPos) return null;
    for (let i = 0; i < map.cells.length; i++) {
      if (map.cells[i].type !== 'task') continue;
      const r = cellRectOf(map, i);
      if (!r) continue;
      const dx = Math.max(r.x - myJourneyPos.x, 0, myJourneyPos.x - (r.x + r.w));
      const dy = Math.max(r.y - myJourneyPos.y, 0, myJourneyPos.y - (r.y + r.h));
      if (Math.hypot(dx, dy) <= FRENDY_CONSOLE_NEAR) return { idx: i };
    }
    return null;
  }, [isFrendy, s, map, mePlayer, myJourneyPos?.x, myJourneyPos?.y]);
  /* v0.141 FRENDY: ПРЕДМЕТ НА ЗЕМЛЕ рядом (E / кнопка подъёма / клик — ПОДНЯТЬ).
     Diablo-рюкзак: автоподбора проходом больше нет — предметы поднимаются ТОЛЬКО кнопкой;
     если в сетке рюкзака нет места, движок откажет — предмет останется лежать (клиент покажет отскок). */
  const nearItem = useMemo(() => {
    if (!isFrendy || !s || s.phase !== 'playing' || !mePlayer || !mePlayer.alive || mePlayer.spect || !myJourneyPos || !s.frendy) return null;
    let best: { id: string; kind: RubgItemKind; x: number; y: number; d: number } | null = null;
    for (const ch of s.frendy.chips) {
      const d = Math.hypot(myJourneyPos.x - ch.x, myJourneyPos.y - ch.y);
      if (d > CELL * 0.95) continue;
      if (!best || d < best.d) best = { id: ch.id, kind: ch.kind ?? 'frendyChip', x: ch.x, y: ch.y, d };
    }
    return best;
  }, [isFrendy, s, mePlayer, myJourneyPos?.x, myJourneyPos?.y]);
  const nearItemRef = useRef(nearItem); // v0.147: живое «предмет рядом» для интервалов печи/приставки (не пересоздавать их на каждый чих)
  nearItemRef.current = nearItem;
  /* v0.132 ЭПИЛОГ: АЛЬДЕР рядом со СКАЛЛЕР (E — «поговорить») */
  const epiNearAlder = useMemo(() => {
    if (!epiMode || !epi || epi.stage === 'talk' || epi.stage === 'done' || !map || !myJourneyPos) return false;
    if (!isHost) return false; // говорить подходит только хост (Скаллер)
    return Math.hypot(myJourneyPos.x - epi.alder.x, myJourneyPos.y - epi.alder.y) <= CELL * 2.2;
  }, [epiMode, epi, map, myJourneyPos?.x, myJourneyPos?.y, isHost]);
  const [dlgNpcId, setDlgNpcId] = useState<string | null>(null);
  const [dlgNode, setDlgNode] = useState<string | null>(null);
  const [tradeNpcId, setTradeNpcId] = useState<string | null>(null); // v0.51: открыто окно торговли с NPC
  /* v0.58: ОТКАТ ЗАМОРОЗКИ В ДИАЛОГЕ — мир больше НЕ замирает, когда открыт диалог или
     торговля: NPC и боссы продолжают ходить по точкам, боссы могут поймать игрока и в
     разговоре (на карте кроме играющего могут быть ДРУГИЕ ИГРОКИ — для них мир обязан
     жить; три итерации заморозки v0.54–v0.57 отменены решением автора). Живой ref
     dlgOpenIdRef остался для UX-запретов: зона-катсцена не запускается поверх окна.
     ЗАМЕР ОСТАЁТСЯ ТОЛЬКО НА КАТ-СЦЕНУ (cutFreezeTsRef) — там это часть кино. */
  const dlgOpenId = dlgNpcId ?? tradeNpcId;
  const dlgOpenIdRef = useRef<string | null>(null);
  dlgOpenIdRef.current = dlgOpenId;
  /* ---------- v0.56: КАТ-СЦЕНЫ (п.6) ----------
   Камера летит по точкам (в каждой — задержка wait и зум-множитель), весь мир замер:
   ВСЕ фишки, NPC и боссы стоят, ходьба/порталы/кубики заблокированы, кино-полосы + «Пропустить».
   Запуск: ① при старте карты (trigger 'start'), ② первый ЗА СЕССИЮ вход в ЗОНУ-триггер
   ('zone', интервал следит за своей фишкой), ③ вариант диалога NPC (сигнал s.cutscenePlay).
   Кат-сцены «старт/зона» помечаются в s.cutsceneDone (часть сейва) — за сессию не повторяются;
   кат-сцена от NPC играбельна повторно. Состояние держим в ref'ax — rAF-цикл читает живьём. */
  const [cutActive, setCutActive] = useState(false); // для оверлея/подсказок (живой дубликат ref'а)
  const cutActiveRef = useRef(false);
  const cutRef = useRef<{ def: CutsceneDef; i: number; phase: 'to' | 'wait'; t0: number; fromX: number; fromY: number; fromZ: number } | null>(null);
  const cutQueueRef = useRef<CutsceneDef[]>([]); // кат-сцены старта карты играются ОДНА ЗА другой
  const cutFreezeTsRef = useRef(0); // момент заморозки мира (все NPC/боссы рисуются в этой точке)
  const cutPlayedRef = useRef<Set<string>>(new Set()); // локальная защита от повторного запуска за сессию
  const cutLastNpcTsRef = useRef(Date.now()); // сигналы NPC старше монтирования — просроченные (сейв)
  const npcPinRef = useRef<{ key: number; map: Record<string, { x: number; y: number }> } | null>(null); // v0.57: жёсткая привязка NPC на время заморозки
  /* v0.62: ПРОПУСК КАТ-СЦЕНЫ БЕЗ ПОСТОЯННОЙ НАДПИСИ: пока кино идёт, экран чистый;
     нажали ESC — подсказка «ДЕРЖИТЕ ESC — ПРОПУСК» плавно проявляется, и полоска
     внутри заполняется, ПОКА клавиша удерживается; додержали ~1 с — кат-сцена
     пропускается, отпустили раньше — подсказка плавно гаснет (пропуска нет) */
  const CUT_ESC_HOLD_MS = 1000;
  const [cutEscHint, setCutEscHint] = useState(false); // подсказка видна (плавная прозрачность)
  const [cutEscSession, setCutEscSession] = useState(0); // номер нажатия — перезапуск полоски
  const cutEscSinceRef = useRef<number | null>(null); // момент нажатия ESC (null — не нажата)
  const cutEscTimerRef = useRef<number | null>(null); // таймер удержания
  const cutEscRelease = () => {
    if (cutEscTimerRef.current !== null) { window.clearTimeout(cutEscTimerRef.current); cutEscTimerRef.current = null; }
    cutEscSinceRef.current = null;
    setCutEscHint(false);
  };
  /* v0.57: ПЛАВНЫЙ УХОД кино-полос — в конце кат-сцены полосы не исчезают мгновенно:
     оверлей держится ещё ~0.85 с с классом cut-out (растворяющиеся тают, классические
     уезжают), и только потом убирается. Стиль полос — из общих опций (cutBars). */
  const [cutBarsOut, setCutBarsOut] = useState(false);
  const cutBarsTimerRef = useRef<number | null>(null);
  const cutWasRef = useRef(false);
  const startCutRef = useRef<(def: CutsceneDef) => void>(() => {});
  const cutFinishRef = useRef<(markSeen: boolean) => void>(() => {});
  useEffect(() => {
    if (cutActive) {
      cutWasRef.current = true;
      setCutBarsOut(false);
      if (cutBarsTimerRef.current !== null) { window.clearTimeout(cutBarsTimerRef.current); cutBarsTimerRef.current = null; }
      return;
    }
    if (!cutWasRef.current) return;
    cutWasRef.current = false;
    setCutBarsOut(true);
    cutBarsTimerRef.current = window.setTimeout(() => { setCutBarsOut(false); cutBarsTimerRef.current = null; }, 850);
  }, [cutActive]);
  /* v0.58: ВО ВРЕМЯ КАТ-СЦЕНЫ СКРЫТ ВЕСЬ ИНТЕРФЕЙС (HUD, кубики, окна, карточки — всё):
     на экране только кино — поле с пролетающей камерой и чёрные полосы.
     Скрываем через CSS-класс на корне (display:none), а НЕ условным рендером —
     иначе размонтировались бы эмулятор и окна (сброс состояния). Хвост cutBarsOut
     (полосы тают) тоже держит интерфейс скрытым — он проявляется сразу после. */
  const cutUiHidden = cutActive || cutBarsOut;
  /* v0.56 (п.3): РАЗМЕР ОКНА ЗАДАНИЯ — «−» компактнее / «Стд» стандарт / «＋» крупнее;
   работает для окон задания QUEST, RUBG и классического челленджа */
  const [taskWinSize, setTaskWinSize] = useState(0);
  const taskSizeBtns = (
    <span className="flex items-center gap-1 shrink-0">
      {([['−', -1, 'Уменьшить окно задания'], ['Стд', 0, 'Стандартный размер окна'], ['＋', 1, 'Увеличить окно задания']] as [string, number, string][]).map(([lbl, val, ttl]) => (
        <button
          key={val}
          title={ttl}
          onClick={() => { setTaskWinSize(val); sfx.hover(); }}
          className={`px-2 h-7 border-2 font-pixel text-[9px] cursor-pointer transition-colors ${taskWinSize === val ? 'border-gold text-gold bg-gold/10' : 'border-edge text-dim hover:text-paper hover:border-edge2'}`}
        >
          {lbl}
        </button>
      ))}
    </span>
  );
  const taskWinCls = taskWinSize === 1 ? 'max-w-[min(1500px,96vw)]' : taskWinSize === -1 ? 'max-w-xl' : 'max-w-3xl';
  /* v0.53: скрывать реплики, которые персонаж уже отвечал (настройка ТОЛЬКО НА ТЕКУЩУЮ
     СЕССИЮ — между партиями больше не запоминается; при загрузке сохранения метки
     «уже слышали» возвращаются вместе с партией — они часть сейва);
     revealSeen — временно показать текст текущего узла кнопкой «показать» */
  const [hideSeen, setHideSeen] = useState<boolean>(true);
  const [revealSeen, setRevealSeen] = useState(false);
  useEffect(() => { setRevealSeen(false); }, [dlgNode, dlgNpcId]);
  const flipHideSeen = () => {
    setHideSeen((v) => !v);
    sfx.hover();
  };
  const dlgNpc = nearNpc && dlgNpcId === nearNpc.npc.id ? nearNpc : (dlgNpcId ? (() => {
    const n = (map?.npcs ?? []).find((x) => x.id === dlgNpcId);
    const def = n ? (map?.npcLib ?? []).find((x) => x.id === n.nid) : undefined;
    return n && def ? { npc: n, def } : null;
  })() : null);
  /* NPC, с которым открыто окно торговли (v0.51) */
  const tradeNpc = tradeNpcId ? (() => {
    const n = (map?.npcs ?? []).find((x) => x.id === tradeNpcId);
    const def = n ? (map?.npcLib ?? []).find((x) => x.id === n.nid) : undefined;
    return n && def ? { npc: n, def } : null;
  })() : null;
  const openDialog = (npcId: string) => {
    const n = (map?.npcs ?? []).find((x) => x.id === npcId);
    if (!n?.dialog) { useApp.getState().toast('У этого NPC нет диалога', 'info'); return; }
    setDlgNpcId(npcId);
    setDlgNode(n.dialog.root);
    /* v0.58: живой ref обновляется синхронно (зона-катсцена не стартует поверх окна);
       заморозки мира при открытии диалога больше НЕТ — NPC и боссы ходят (решение автора) */
    dlgOpenIdRef.current = npcId;
    sfx.click();
  };
  const closeDialog = () => { setDlgNpcId(null); setDlgNode(null); setTradeNpcId(null); dlgOpenIdRef.current = null; };
  /* ---------- v0.96: ОЗВУЧКА РЕПЛИК ДИАЛОГА ----------
     Когда диалог открывается или переходит к следующему узлу, играет озвучка текущей
     реплики (node.voice — mp3/flac, вшитый автором карты в узел; едет к игрокам вместе
     с картой). Окно диалога у каждого игрока своё — озвучка слышна только тому, кто
     разговаривает. Предыдущая озвучка останавливается при переходе и при закрытии окна.
     Громкость — общая из Опций (options.volume); key-guard не даёт перезапускать файл
     на посторонних ререндерах (карта приходит новым объектом на каждый dispatch). */
  const dlgVoiceRef = useRef<HTMLAudioElement | null>(null);
  const dlgVoiceFor = useRef('');
  useEffect(() => {
    let voice: string | undefined;
    if (dlgNpcId && map) {
      const n = (map.npcs ?? []).find((x) => x.id === dlgNpcId);
      const dlg = n?.dialog;
      const node = dlg ? dlg.nodes.find((x) => x.id === (dlgNode ?? dlg.root)) : null;
      voice = node?.voice;
    }
    const key = voice ? `${dlgNpcId ?? ''}/${dlgNode ?? ''}` : '';
    if (dlgVoiceFor.current === key && (!key || !!dlgVoiceRef.current)) return; // ререндер без смены узла
    dlgVoiceFor.current = key;
    if (dlgVoiceRef.current) { dlgVoiceRef.current.pause(); dlgVoiceRef.current = null; }
    if (voice) {
      const a = new Audio(voice);
      a.volume = Math.max(0, Math.min(1, useApp.getState().options.volume));
      dlgVoiceRef.current = a;
      a.play().catch(() => { /* диалог открыт кликом — автоплей уже разрешён; на всякий случай молчим */ });
    }
  }, [dlgNpcId, dlgNode, map]);
  /* v0.151: СОБЫТИЕ «СМЕНА КАРТЫ» на узле диалога — когда диалог дошёл до реплики с
     событием, сообщаем хосту (фон меняется У ВСЕХ). Стартовая реплика тоже несёт событие;
     повторные показы того же узла не спамят (dedupe по npc/узлу за открытый диалог). */
  const dlgBgFor = useRef('');
  useEffect(() => {
    if (!dlgNpcId || !map) return;
    const n = (map.npcs ?? []).find((x) => x.id === dlgNpcId);
    const dlg = n?.dialog;
    const node = dlg ? dlg.nodes.find((x) => x.id === (dlgNode ?? dlg.root)) : null;
    if (!node?.bgEv) return;
    const key = `${dlgNpcId}/${node.id}`;
    if (dlgBgFor.current === key) return;
    dlgBgFor.current = key;
    dispatch({ t: 'bgSwitch', id: me, npcId: dlgNpcId, nodeId: node.id });
  }, [dlgNpcId, dlgNode, map, me]);
  /* клавиша E — поговорить с NPC в радиусе; ESC — закрыть диалог / пропуск кат-сцены
     (v0.62: НЕ мгновенно — нажатие плавно показывает подсказку, ПРОДОЛЖИТЕЛЬНОЕ
     удержание пропускает; см. CUT_ESC_HOLD_MS) */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      /* v0.171: печь/приставка открываются СВОЕЙ клавишей (по умолчанию E — и русская У);
         разговор с NPC/Альдером остаётся на E. Если «Открыть печь/приставку» переназначили —
         работает новая клавиша, E у печи больше ничего не открывает. */
      const prefsK = loadEmuPrefs();
      const fk = (prefsK.furnKey ?? FURN_KEY_DEFAULT).toLowerCase();
      const fkHit = fk ? (e.key.toLowerCase() === fk || (fk === 'e' && e.key.toLowerCase() === 'у')) : false;
      const isE = e.key.toLowerCase() === 'e' || e.key.toLowerCase() === 'у';
      if (!isE && !fkHit) return;
      /* v0.155: открыто окно МОЕГО задания (играю картридж — включил сам или Френди заставил):
         E ничего НЕ открывает. Фокус после клика «Старт игры» может остаться на родительской
         странице — и E открывала приставку/печь/разговоры ПОД окном задания. ESC ниже не тронут. */
      if (taskWinRef.current) return;
      const cur = nearNpc;
      if (isE && cur && !dlgNpcId && !cutActiveRef.current) { e.preventDefault(); openDialog(cur.npc.id); } // v0.56: в кат-сцене разговоров нет
      /* v0.123 FRENDY: E у ПЕЧИ — окно сжигания микросхемы (v0.171: своя клавиша) */
      else if (fkHit && isFrendy && nearFurnace && !dlgNpcId && !cutActiveRef.current) { e.preventDefault(); sfx.click(); setFurnOpen(true); }
      /* v0.146: E у ПРИСТАВКИ — окно «приставка + рюкзак» (заказчик вернул механику 0.144:
         «надо не пересекать её, а нажать на E или действие на джое или тыкнуть на приставку»);
         проход по ячейке больше ничего не открывает. v0.171: своя клавиша. */
      else if (fkHit && isFrendy && nearConsole && !dlgNpcId && !cutActiveRef.current) { e.preventDefault(); sfx.click(); setConsoleOpen(true); }
      /* v0.132 ЭПИЛОГ: E у АЛЬДЕРА — начать разговор в стиле визуальной новеллы (все видят) */
      else if (isE && epiNearAlder && !cutActiveRef.current) { e.preventDefault(); sfx.click(); dispatch({ t: 'epiTalk', id: me }); }
      if (e.key === 'Escape' && dlgNpcId) closeDialog();
      /* v0.56: ESC пропускает кат-сцену (если автор разрешил пропуск);
         v0.62: только ПРОДОЛЖИТЕЛЬНОЕ удержание — полоска в подсказке */
      if (e.key === 'Escape' && cutActiveRef.current) {
        const def = cutRef.current?.def;
        if (def?.skippable !== false) {
          e.preventDefault();
          if (!e.repeat && cutEscSinceRef.current === null) {
            cutEscSinceRef.current = Date.now();
            setCutEscSession((x) => x + 1);
            setCutEscHint(true);
            cutEscTimerRef.current = window.setTimeout(() => {
              cutEscRelease();
              if (cutActiveRef.current) cutFinishRef.current(true); // додержали — пропускаем
            }, CUT_ESC_HOLD_MS);
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nearNpc, dlgNpcId, isFrendy, nearFurnace, nearConsole, epiNearAlder]);
  /* v0.146: ОТКРЫТИЕ ПРИСТАВКИ ПРОХОДОМ УДАЛЕНО (заказчик вернул E/джойстик/тап: «после победы
     (или поражения) приставка снова случайно открывается — это даст дополнительное действие
     игроку, с которым он может замешкаться»). Авто-окно при входе на ячейку (v0.145) и движковое
     включение задания проходом убраны: задание стартует ТОЛЬКО кнопкой POWER ON в окне. */
  /* v0.133→v0.171 FRENDY: ПЕЧЬ С ДЖОЙСТИКА — СВОЯ КНОПКА «Открыть печь/приставку»
     (по умолчанию крест/A — W3C 0, клавиша E; переназначается в «Управлении»).
     Раньше окно открывали ЛЮБЫЕ лицевые кнопки — теперь одна: лицевые раздали по делам
     (квадрат □ — поднять предмет, круг — «назад», треугольник — инвентарь).
     Край-триггер: открывает только НОВОЕ нажатие — удержание и кнопка, зажатая ДО
     подхода к печи, окно не хлопают. Кнопка читается НАПРЯМУЮ с пада (не через
     collectPadButtons — её можно назначить и на непривичную кнопку, хоть на L3). */
  const padBtnDown = (idx: number): boolean => {
    for (const gp of listGamepads()) { const b = gp.buttons[idx]; if (b && (b.pressed || b.value > 0.5)) return true; }
    return false;
  };
  const furnPadPrevRef = useRef(false);
  useEffect(() => {
    if (!isFrendy || !nearFurnace || furnOpen || s?.phase !== 'playing') return;
    furnPadPrevRef.current = padBtnDown(loadEmuPrefs().furnPad ?? FURN_PAD_DEFAULT); // зажатое в момент подхода — не открывает
    const iv = window.setInterval(() => {
      const prefs = loadEmuPrefs();
      const cur = padBtnDown(prefs.furnPad ?? FURN_PAD_DEFAULT);
      const pickPad = prefs.pickupPad ?? PICKUP_PAD_DEFAULT; // □ у печи занят подъёмом, только если предмет рядом
      /* v0.155: открыто окно МОЕГО задания (играю картридж) — кнопки это ВВОД ИГРЫ:
       окно печи в фоне НЕ открываем. База нажатий продолжает обновляться — после победы/
       поражения первое НАСТОЯЩЕЕ нажатие снова откроет печь, а залипшая в игре кнопка — нет. */
      if (taskWinRef.current) { furnPadPrevRef.current = cur; return; }
      if (cur && !furnPadPrevRef.current && !(nearItemRef.current && padBtnDown(pickPad))) { sfx.click(); setFurnOpen(true); }
      furnPadPrevRef.current = cur;
    }, 66);
    return () => window.clearInterval(iv);
  }, [isFrendy, !!nearFurnace, furnOpen, s?.phase]);
  /* v0.146→v0.171 FRENDY: ПРИСТАВКА С ДЖОЙСТИКА — та же СВОЯ кнопка «Открыть печь/приставку»
     (по умолчанию крест/A, клавиша E; край-триггер тот же, что у печи). */
  const consPadPrevRef = useRef(false);
  useEffect(() => {
    if (!isFrendy || !nearConsole || consoleOpen || s?.phase !== 'playing') return;
    consPadPrevRef.current = padBtnDown(loadEmuPrefs().furnPad ?? FURN_PAD_DEFAULT); // зажатое в момент подхода — не открывает
    const iv = window.setInterval(() => {
      const prefs = loadEmuPrefs();
      const cur = padBtnDown(prefs.furnPad ?? FURN_PAD_DEFAULT);
      const pickPad = prefs.pickupPad ?? PICKUP_PAD_DEFAULT; // □ у приставки занят подъёмом, только если предмет рядом
      /* v0.155: ГЛАВНЫЙ ФИКС «фишка в фоне открывает приставку»: пока открыто окно МОЕГО
       задания (taskWinRef) кнопки — только ввод ИГРЫ. База нажатий продолжает обновляться:
       после победы/поражения первое настоящее нажатие снова откроет приставку (как задумано
       в v0.146), а залипшая в игре кнопка — нет. */
      if (taskWinRef.current) { consPadPrevRef.current = cur; return; }
      if (cur && !consPadPrevRef.current && !(nearItemRef.current && padBtnDown(pickPad))) { sfx.click(); setConsoleOpen(true); }
      consPadPrevRef.current = cur;
    }, 66);
    return () => window.clearInterval(iv);
  }, [isFrendy, !!nearConsole, consoleOpen, s?.phase]);
  /* v0.135: АЛЬДЕР С ДЖОЙСТИКА — те же лицевые кнопки открывают разговор в эпилоге,
     когда Скаллер (хост) стоит рядом с Альдером, как клавиша E. Край-триггер тот же. */
  const alderPadPrevRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!epiMode || !epiNearAlder || !epi || epi.stage === 'talk' || epi.stage === 'done') return;
    const init = new Set<number>();
    collectPadButtons(init);
    alderPadPrevRef.current = init; // кнопка, зажатая ДО подхода, разговор не открывает
    const iv = window.setInterval(() => {
      if (cutActiveRef.current || dlgOpenIdRef.current) return;
      const cur = new Set<number>();
      collectPadButtons(cur);
      let fresh = false;
      for (const b of cur) if (!alderPadPrevRef.current.has(b)) { fresh = true; break; }
      alderPadPrevRef.current = cur;
      if (fresh) { sfx.click(); dispatch({ t: 'epiTalk', id: me }); }
    }, 66);
    return () => window.clearInterval(iv);
  }, [epiMode, !!epiNearAlder, epi?.stage]);

  /* ---------- v0.141 FRENDY: ПОДНЯТЬ ПРЕДМЕТ (Diablo-рюкзак) ----------
     v0.147: клавиша подъёма — F (по умолчанию; была E), кнопка джойстика — X/□ (W3C 2, была L1/LB);
     обе переназначаются в «Управлении» — «Поднять предмет». ГЛАВНОЕ: раньше обработчики ВЫХОДИЛИ
     при nearFurnace/nearConsole/nearNpc («у интерактива своя клавиша») — потому у приставки предмет
     ВСЕГДА проигрывал; теперь подъём живёт на СВОЕЙ клавише и работает даже рядом с печью/
     приставкой/NPC/Альдером, а их окна по-прежнему открываются E/лицевыми кнопками/кликом.
     В рюкзаке нет места — движок откажет: предмет ОСТАНЕТСЯ на земле, клиент покажет «отскок». */
  /* v0.148: АНИМАЦИИ ПОДЪЁМА (заказчик: «если предмет не помещается — пусть подпрыгивает и падает
     на землю обратно именно тот предмет, что лежит на земле; а если помещается — предмет летит
     к кнопке ИНВЕНТАРЬ вверху экрана, мол — попал в инвентарь»):
     • НЕ влез — chipBounceRef: отскок рисует СА отрисовка мира (render.ts, chipBounce) — прыгает
       именно тот предмет, что лежит на земле (центрэкранной анимации больше нет);
     • влез — pickupFly: DOM-копия предмета летит от точки на земле к кнопке «Инвентарь» (вверху). */
  const chipBounceRef = useRef<{ id: string; ts: number } | null>(null); // часы rAF/performance.now — читает rAF-цикл отрисовки
  const [pickupFly, setPickupFly] = useState<{ key: number; sx: number; sy: number; dx: number; dy: number; node: ReactNode } | null>(null);
  /* v0.144 FRENDY: арт/название картриджа из рюкзака (для окон печи и приставки).
     v0.145: + РЕГИОН картриджа — берётся из ЗАДАНИЯ (TaskDef.cartRegion, тот же, что
     проверяет движок) — для проверки «карик входит только в свою приставку». */
  const frendyCartArtOf = useCallback((it: RubgItem): { src: string | null; title: string | null; region?: CartRegion | null } | null => {
    if (!s || !map || it.kind !== 'dendyCart') return null;
    const t = typeof it.taskIdx === 'number' ? (s.sessionTasks[it.taskIdx] ?? map.cells[it.taskIdx]?.task ?? null) : null;
    const rom = t ? st.roms.find((r) => r.id === t.romId) : undefined;
    return { src: rom ? cartImgSrcOf(rom) : null, title: t?.title ?? null, region: t?.cartRegion ?? null };
  }, [s, map, st.roms]);
  /* v0.144: арты и названия заданий карты — для ПРИСТАВОК на поле и КАРТРИДЖЕЙ на полу.
     v0.145 ИСПРАВЛЕНО: ключ imgs — индекс ЗАДАНИЯ (картридж этого задания), а НЕ приставки:
     раньше карта ключилась по ячейке-приставке с УСТАНОВЛЕННЫМ в ней картриджем — после
     того как Френди раскидывал картриджи, на полу и в слоте показывались чужие обложки/📼.
     consoleImgs — фото приставки ПО РЕГИОНУ её родного рома (Dendy/Famicom/NES). */
  const frendyTaskArt = useMemo(() => {
    const imgs: Record<string, string | null> = {};
    const consoleImgs: Record<string, string | null> = {};
    const titles: Record<string, string | null> = {};
    if (!isFrendy || !s || !map) return { imgs, consoleImgs, titles };
    for (let i = 0; i < map.cells.length; i++) {
      if (map.cells[i].type !== 'task') continue;
      const tk = s.sessionTasks[i] ?? map.cells[i]?.task ?? null;
      const rom = tk ? st.roms.find((r) => r.id === tk.romId) : undefined;
      imgs[i] = rom ? cartImgSrcOf(rom) : null;
      titles[i] = tk?.title ?? null;
      /* «железо» приставки — по РОДНОМУ заданию ячейки (при вставке чужого картриджа
         приставка не меняется); без рома/региона — прежняя детерминированная картинка */
      const native = map.cells[i]?.task ?? null;
      const nativeRom = native ? st.roms.find((r) => r.id === native.romId) : undefined;
      consoleImgs[i] = (nativeRom && frendyConsoleImgOfRegion(cartRegionOfRom(nativeRom.ext, nativeRom.fileName))) || frendyConsoleImg(i);
    }
    return { imgs, consoleImgs, titles };
  }, [isFrendy, s, map, st.roms]);
  /* rAF-цикл читает useApp.getState() живьём — memo в его замыкании УСТАРЕЛ бы; держим ref */
  const frendyTaskArtRef = useRef(frendyTaskArt);
  frendyTaskArtRef.current = frendyTaskArt;
  const pickTryRef = useRef<{ id: string; at: number; x: number; y: number; kind: RubgItemKind; taskIdx?: number } | null>(null);
  const tryPickup = () => {
    if (!isFrendy || !me || !nearItem || s?.phase !== 'playing') return;
    if (dlgOpenIdRef.current || cutActiveRef.current || furnOpen || invOpen || taskWinRef.current) return;
    /* v0.148: taskIdx картриджа берём из предмета на земле (для полёта с ОБЛОЖКОЙ к кнопке «Инвентарь») */
    const chipTaskIdx = s.frendy?.chips.find((c) => c.id === nearItem.id)?.taskIdx;
    pickTryRef.current = { id: nearItem.id, at: Date.now(), x: nearItem.x, y: nearItem.y, kind: nearItem.kind, taskIdx: typeof chipTaskIdx === 'number' ? chipTaskIdx : undefined };
    sfx.click();
    dispatch({ t: 'frendyPickup', id: me });
  };
  const tryPickupRef = useRef(tryPickup);
  tryPickupRef.current = tryPickup;
  /* следим за попыткой (v0.148): предмет остался лежать рядом → движок отказал (нет места) —
     САМ ПРЕДМЕТ НА ЗЕМЛЕ подпрыгивает (chipBounceRef → render.ts) + тост.
     Предмет исчез → он ПОДНЯТ: копия летит к кнопке «Инвентарь» вверху экрана. */
  useEffect(() => {
    const tr = pickTryRef.current;
    if (!tr) return;
    const still = s?.frendy?.chips.find((c) => c.id === tr.id);
    if (!still) {
      pickTryRef.current = null;
      if (Date.now() - tr.at > 1400) return; // подобрал КТО-ТО ДРУГОЙ (или поздний апдейт) — без анимации
      /* ПОДНЯТ — полёт предмета к кнопке «Инвентарь» (экранные координаты из мира) */
      try {
        const cv = canvasRef.current;
        if (!cv) return;
        const rect = cv.getBoundingClientRect();
        const v = viewRef.current;
        const sx = rect.left + rect.width / 2 + (tr.x - v.x) * v.zoom;
        const sy = rect.top + rect.height / 2 + (tr.y - v.y) * v.zoom;
        const btn = document.getElementById('frendy-inv-btn');
        const br = btn ? btn.getBoundingClientRect() : null;
        const tx = br ? br.left + br.width / 2 : rect.left + rect.width / 2;
        const ty = br ? br.top + br.height / 2 : rect.top + 26;
        const art = tr.kind === 'dendyCart'
          ? (typeof tr.taskIdx === 'number' && frendyTaskArtRef.current.imgs[tr.taskIdx]
            ? <img src={frendyTaskArtRef.current.imgs[tr.taskIdx]!} alt="" style={{ height: 30, filter: 'drop-shadow(0 4px 8px rgba(0,0,0,0.8))' }} />
            : <span style={{ fontSize: 30, filter: 'drop-shadow(0 4px 8px rgba(0,0,0,0.8))' }}>📼</span>)
          : tr.kind === 'frendyChip'
            ? <ChipArt px={26} />
            : <span style={{ fontSize: 30, filter: 'drop-shadow(0 4px 8px rgba(0,0,0,0.8))' }}>{RUBG_ITEMS[tr.kind]?.icon ?? '📦'}</span>;
        setPickupFly({ key: Date.now(), sx, sy, dx: tx - sx, dy: ty - sy, node: art });
      } catch { /* координаты не взялись — просто без полёта */ }
      return;
    }
    if (Date.now() - tr.at > 650) {
      pickTryRef.current = null;
      chipBounceRef.current = { id: tr.id, ts: performance.now() };
      window.setTimeout(() => { if (chipBounceRef.current?.id === tr.id) chipBounceRef.current = null; }, 950);
      useApp.getState().toast('🎒 В рюкзаке НЕТ МЕСТА — предмет не влезает! Освободите сетку', 'err');
    }
  }, [s]);
  useEffect(() => {
    if (!pickupFly) return;
    const t = window.setTimeout(() => setPickupFly(null), 780);
    return () => window.clearTimeout(t);
  }, [pickupFly]);
  /* клавиша подъёма (по умолчанию F — v0.147; у печи/приставки НЕ гасим: своя клавиша,
     конфликтов с E больше нет) */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isFrendy || !nearItem || s?.phase !== 'playing') return;
      const prefs = loadEmuPrefs();
      if (e.key.toLowerCase() !== (prefs.pickupKey ?? PICKUP_KEY_DEFAULT).toLowerCase()) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      e.preventDefault();
      tryPickupRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFrendy, !!nearItem, s?.phase]);
  /* кнопка джойстика подъёма (по умолчанию X/□ = W3C 2 — v0.147; край-триггер).
     v0.147: гард «не у печи/приставки» снят — подъём работает и рядом с ними */
  const pickPadPrevRef = useRef(false);
  useEffect(() => {
    if (!isFrendy || !nearItem || s?.phase !== 'playing') return;
    const init = new Set<number>();
    collectPadButtons(init);
    pickPadPrevRef.current = init.has(loadEmuPrefs().pickupPad ?? PICKUP_PAD_DEFAULT);
    const iv = window.setInterval(() => {
      const cur = new Set<number>();
      collectPadButtons(cur);
      const now = cur.has(loadEmuPrefs().pickupPad ?? PICKUP_PAD_DEFAULT);
      if (now && !pickPadPrevRef.current) tryPickupRef.current();
      pickPadPrevRef.current = now;
    }, 66);
    return () => window.clearInterval(iv);
  }, [isFrendy, !!nearItem, s?.phase]);

  /* ---------- v0.141: КЛАВИША «ИНВЕНТАРЬ» (по умолчанию Tab) и кнопка джойстика (Y/треугольник) ----------
     Tab открывает/закрывает ИНВЕНТАРЬ; когда открыто ОКНО ПЕЧИ — Tab (и джойстик) закрывают его. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const prefs = loadEmuPrefs();
      if (e.key.toLowerCase() !== (prefs.invKey ?? 'tab').toLowerCase()) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      if (!s || s.phase !== 'playing') return;
      if (cutActiveRef.current || taskWinRef.current || dlgOpenIdRef.current || pocketBlockRef.current) return;
      e.preventDefault();
      if (furnOpen) { setFurnOpen(false); sfx.click(); return; } // окно печи закрывается той же кнопкой
      if (consoleOpen) { setConsoleOpen(false); sfx.click(); return; } // v0.144: окно приставки — тоже
      setInvOpen((o) => !o);
      sfx.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s?.phase, furnOpen, consoleOpen]);
  /* ---------- v0.177: ИНВЕНТАРЬ С ДЖОЙСТИКА (Y/треугольник) — ОДИН НАДЁЖНЫЙ КРАЙ-ТРИГГЕР ----------
     Заказчик: «вызов инвентаря на треугольник (Y) работает через раз почему то». Раньше
     открытие и закрытие жили в ДВУХ эффектах с независимыми базами нажатий (опрос раз
     в 66 мс), и оба перемонтировались при смене invOpen/печи/приставки — отсюда два сбоя:
     (1) короткий тап мог целиком уложиться МЕЖДУ опросами и остаться незамеченным;
     (2) база переснималась, пока Y ещё зажат (перемонтировка эффекта), — нажатие
     «съедалось», а при медленной отрисовке React естественный ПОВТОРНЫЙ тап («не
     сработало — жму ещё») попадал в эффект ЗАКРЫТИЯ с пустой базой и гасил окно сразу
     после открытия — «нажал, а оно не открылось». ТЕПЕРЬ: ОДИН эффект, ОДИН флаг края,
     ОПРОС КАЖДЫЕ 16 МС (~частота кадров) — короткий тап гарантированно попадает в
     опрос; состояние читается через живые ref'ы, база снимается ОДИН раз при
     монтировании, пересниматься нечему — нажатия строго чередуются: нажал — открылось,
     нажал — закрылось. Открытие — с ограничениями как у клавиши Tab (кат-сцена,
     диалог, окно задания, карман) плюс прежний приоритет печи/приставки; закрытие —
     всегда, как у френди-инвентаря и было. Печь, приставка, подъём, «назад» и карта —
     свои триггеры, не тронуты. */
  const invOpenLiveRef = useRef(false);
  useEffect(() => { invOpenLiveRef.current = invOpen; }, [invOpen]);
  const invPhaseLiveRef = useRef<string | null>(null);
  useEffect(() => { invPhaseLiveRef.current = s?.phase ?? null; }, [s?.phase]);
  const invFurnConsLiveRef = useRef(false);
  useEffect(() => { invFurnConsLiveRef.current = isFrendy && (!!nearFurnace || !!nearConsole); }, [isFrendy, !!nearFurnace, !!nearConsole]);
  // v0.193: БЛОКИРОВКУ Y «У ПЕЧИ/ПРИСТАВКИ» СНИЛИ (реф выше больше не влияет на инвентарь):
  // на картах, где приставки почти везде (FRENDY КАРТА BETA2: 12 из 14 ячеек — task),
  // гард делал инвентарь НЕДОСТИЖИМЫМ на джойстике по всей карте. Y теперь ВСЕГДА
  // открывает/закрывает инвентарь; у печи и приставки остались СВОИ кнопки (E / назначенная
  // в «Управлении» кнопка пада), открытие инвентаря закрывает их окна.
  useEffect(() => {
    let prev = false;
    const init = new Set<number>();
    collectPadButtons(init);
    prev = init.has(loadEmuPrefs().invPad ?? INV_PAD_DEFAULT); // зажатое при монтировании — не хлопает
    const iv = window.setInterval(() => {
      const cur = new Set<number>();
      collectPadButtons(cur);
      const now = cur.has(loadEmuPrefs().invPad ?? INV_PAD_DEFAULT);
      if (now && !prev) { // край-триггер: только НОВОЕ нажатие
        if (invOpenLiveRef.current) { setInvOpen(false); sfx.click(); } // открыт — Y закрывает
        else if (invPhaseLiveRef.current === 'playing' && !cutActiveRef.current && !taskWinRef.current && !dlgOpenIdRef.current && !pocketBlockRef.current) { setInvOpen(true); setFurnOpen(false); setConsoleOpen(false); sfx.click(); } // закрыт — Y открывает (гарды как у Tab); v0.193: приоритет печи/приставки снят — инвентарь доступен везде, их окна закрываются
      }
      prev = now;
    }, 16); // v0.177: 66→16 мс — короткий тап больше не теряется между опросами
    return () => window.clearInterval(iv);
  }, []);
  /* ОТКРЫТЫЕ ОКНА закрываются кнопкой джойстика: окно печи — любой лицевой (инвентарь
     закрывается своим единым триггером Y — v0.177, эффект выше).
     Базлайн снимается В МОМЕНТ открытия (кнопка открытия сама окно не закрывает). */
  const furnClosePadRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!furnOpen) return;
    const init = new Set<number>();
    collectPadButtons(init);
    furnClosePadRef.current = init;
    const iv = window.setInterval(() => {
      const cur = new Set<number>();
      collectPadButtons(cur);
      let fresh = false;
      for (const b of cur) if (!furnClosePadRef.current.has(b)) { fresh = true; break; }
      furnClosePadRef.current = cur;
      if (fresh) { sfx.click(); setFurnOpen(false); }
    }, 66);
    return () => window.clearInterval(iv);
  }, [furnOpen]);
  /* v0.144: окно ПРИСТАВКИ закрывается кнопкой джойстика (любой лицевой) — как окно печи */
  const consoleClosePadRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!consoleOpen) return;
    const init = new Set<number>();
    collectPadButtons(init);
    consoleClosePadRef.current = init;
    const iv = window.setInterval(() => {
      const cur = new Set<number>();
      collectPadButtons(cur);
      let fresh = false;
      for (const b of cur) if (!consoleClosePadRef.current.has(b)) { fresh = true; break; }
      consoleClosePadRef.current = cur;
      if (fresh) { sfx.click(); setConsoleOpen(false); }
    }, 66);
    return () => window.clearInterval(iv);
  }, [consoleOpen]);
  /* ---------- v0.170: КНОПКА «ВЫХОД ИЗ ОКНА / НАЗАД» (переназначается в «Управлении») ----------
     Закрывает открытые окна поля: ИНВЕНТАРЬ → окно ПЕЧИ → окно ПРИСТАВКИ.
     По умолчанию Esc на клавиатуре и B/круг (W3C 1) на джойстике. Печь/приставку
     лицевые кнопки и так закрывают (эффекты выше) — дубль звука не создаём.
     Управление мышью с джойстика (правый стик + R1/R2) — ФИКСИРОВАННОЕ (padMouse.ts). */
  const invBackPadPrevRef = useRef(false);
  useEffect(() => {
    const anyOpen = invOpen || furnOpen || consoleOpen;
    /* клавиша (по умолчанию Esc) */
    const onKey = (e: KeyboardEvent) => {
      if (!anyOpen || s?.phase !== 'playing') return;
      const prefs = loadEmuPrefs();
      if (e.key.toLowerCase() !== (prefs.invBackKey ?? INVBACK_KEY_DEFAULT).toLowerCase()) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      if (cutActiveRef.current || taskWinRef.current || dlgOpenIdRef.current || pocketBlockRef.current) return;
      e.preventDefault();
      if (invOpen) { setInvOpen(false); sfx.click(); }
      else if (furnOpen) { setFurnOpen(false); sfx.click(); }
      else if (consoleOpen) { setConsoleOpen(false); sfx.click(); }
    };
    window.addEventListener('keydown', onKey);
    /* кнопка джойстика (по умолчанию B/круг) — край-триггер */
    const init = new Set<number>();
    collectPadButtons(init);
    invBackPadPrevRef.current = init.has(loadEmuPrefs().invBackPad ?? INVBACK_PAD_DEFAULT);
    const iv = window.setInterval(() => {
      if (!anyOpen || s?.phase !== 'playing') return;
      const cur = new Set<number>();
      collectPadButtons(cur);
      const padIdx = loadEmuPrefs().invBackPad ?? INVBACK_PAD_DEFAULT;
      const now = cur.has(padIdx);
      const prev = invBackPadPrevRef.current;
      invBackPadPrevRef.current = now;
      if (now && !prev) {
        const isFace = padIdx >= 0 && padIdx <= 3; // лицевые закрывают печь/приставку сами — не дублируем
        if (invOpen) { setInvOpen(false); sfx.click(); }
        else if (furnOpen && !isFace) { setFurnOpen(false); sfx.click(); }
        else if (consoleOpen && !isFace) { setConsoleOpen(false); sfx.click(); }
      }
    }, 66);
    return () => { window.removeEventListener('keydown', onKey); window.clearInterval(iv); };
  }, [invOpen, furnOpen, consoleOpen, s?.phase]);
  /* ---------- v0.176: КНОПКА «КАРТА МИРА — БЫСТРЫЙ ВЫЗОВ» (переназначается в «Управлении») ----------
     Заказчик: «забыл добавь в кнопки управления кнопку быстрого вызова карты мира. пусть
     на джое это будет select и аналог иксбокса». Одна логика toggleWorldMapView для ТРЁХ
     источников: кнопка на панели вверху (рядом с «Инвентарём»), клавиша (по умолчанию M)
     и кнопка джойстика (по умолчанию SELECT — W3C 8; у Xbox это BACK, на новых падах VIEW).
     Одно нажатие открывает карту (сброс «заглядывания», зума и панорамы), второе возвращает
     «К игроку». Кнопка пада читается НАПРЯМУЮ (padBtnDown — Select НЕ лицевая, через
     collectPadButtons не видна); край-триггер, во время кат-сцен игнор, в полях ввода M
     печатает букву как обычно. Прокрутка/мышь не тронуты — Select не пересекается
     с R1/R2-геометрией v0.174 и колесом v0.172. */
  const toggleWorldMapView = () => {
    setPeekMap(false);
    setWorldZoom(1);
    worldPanRef.current = { x: 0, y: 0 };
    setViewMode((m) => (m === 'world' ? 'follow' : 'world'));
  };
  /* v0.190: окно задания открыто (рефл-зеркало taskWinOpenUi) — страж для M/Select ниже:
     нажатие не должно разворачивать карту мира ЗА окном задания (заказчик: «при нажатии
     на select на джойстике открывается карта на фоне — этого быть не должно») */
  const taskWinOpenUiRef = useRef(false);
  const mapPadPrevRef = useRef(false);
  useEffect(() => {
    /* клавиша (по умолчанию M) */
    const onKey = (e: KeyboardEvent) => {
      const prefs = loadEmuPrefs();
      if (e.key.toLowerCase() !== (prefs.mapKey ?? MAP_KEY_DEFAULT).toLowerCase()) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      if (cutActiveRef.current) return;
      if (taskWinOpenUiRef.current) return; // v0.190: в окне задания M карту мира не открывает
      e.preventDefault();
      toggleWorldMapView();
      sfx.click();
    };
    window.addEventListener('keydown', onKey);
    /* кнопка джойстика (по умолчанию Select/Back) — край-триггер, как у печи и «назад» */
    mapPadPrevRef.current = padBtnDown(loadEmuPrefs().mapPad ?? MAP_PAD_DEFAULT); // зажатое при входе на экран — не хлопает
    const iv = window.setInterval(() => {
      const cur = padBtnDown(loadEmuPrefs().mapPad ?? MAP_PAD_DEFAULT);
      const was = mapPadPrevRef.current;
      mapPadPrevRef.current = cur;
      if (cur && !was && !cutActiveRef.current && !taskWinOpenUiRef.current) { toggleWorldMapView(); sfx.click(); }
    }, 66);
    return () => { window.removeEventListener('keydown', onKey); window.clearInterval(iv); };
  }, []);
  /* ---------- v0.171: МЫШЬ С ДЖОЙСТИКА В ОКНЕ ЗАДАНИЯ — авто-режим + «только курсор» ----------
     Сама мышь глобальная (App.tsx): правый стик — курсор, R2 (RT) — ЛКМ, R1 (RB) — ПКМ
     (раскладка фиксированная). Здесь управляется её СОСТОЯНИЕ:
     • окно задания открыто (VERSUS/QUEST/БОГАЧ/FRENDY/RUBG) и игра КРУТИТСЯ — мышь ВЫКЛ:
       у SNES/SEGA триггеры R1/R2 — игровые кнопки, курсор с кликами им мешает;
     • игра на паузе / меню («Старт игры», «Чем платите?») — мышь ВКЛ: «Старт игры»,
       «Пауза», «Победа» и все кнопки окон нажимаются с джойстика;
     • окно закрылось (победа/поражение/уйти) — мышь ВКЛ сама (заказчик: «прошел задание
       или проиграл — закрыл окно задания — управление джоем мышью обратно включалось»);
     • чистое поле (окна закрыты) — «только курсор»: курсор двигается, клики гасятся —
       случайное R1/R2 не «кликнет» ячейку (v0.174: кнопки HUD при этом ДОСТУПНЫ —
       гасятся только клики по канве карты).

   v0.174 — МЫШЬ В ОКНЕ ЗАДАНИЯ БОЛЬШЕ НЕ ГАСНЕТ НА ВРЕМЯ ИГРЫ (заказчик: «во время
   игры мышкой джоя не нажать на кнопки на панели вверху — там инвентарь, карта мира
   и т.д.»): курсор с кликами работает ВСЕГДА, пока окно задания открыто. Конфликт
   с триггерами разведён ГЕОМЕТРИЕЙ (см. padMouse.ts v0.174): над ЭКРАНОМ игры (iframe)
   R1/R2 — игровые триггеры и клики не шлются, над ИНТЕРФЕЙСОМ (панель вверху, окна,
   кнопки) R2/R1 — кнопки мыши, а насос кнопок в SegaBox не пересылает R1/R2 игре.
   Полностью выключить мышь — тумблер «padToggleHint» (F7 / L3) — как раньше. */
  const [taskWinOpenUi, setTaskWinOpenUi] = useState(false);
  const taskWinPrevRef = useRef(false);
  /* v0.199: ЗАМОРОЗКА КАДРА — можно ли замораживать доску в ЭТОМ окне задания.
     Заказчик: «в режиме RUBG надо убрать… в RUBG надо краем глаза следить, что кто-то
     к тебе подходит на фоне, пока ты играешь в задание». Значит заморозка — только для
     личного QUEST/Френди-задания и классического челленджа на моём ходу; RUBG (myJob)
     НЕ замораживается никогда. */
  const taskWinFreezeRef = useRef(false);
  useEffect(() => {
    const open = (myQJob !== undefined && !!myQTask) || myJob !== undefined || (!!ch && myTurn);
    setTaskWinOpenUi(open);
    taskWinOpenUiRef.current = open; // v0.190: зеркало для стража M/Select (эффект поллера вешается один раз)
    taskWinFreezeRef.current = (myQJob !== undefined && !!myQTask) || (!!ch && myTurn); // v0.199: RUBG — без заморозки
    /* v0.183: окно задания ЗАКРЫЛОСЬ (прошёл / проиграл / «Уйти») — вернуть мышь
       с джойстика, если выключали её МЫ (автоматикой). Игрок включил сам во время
       игры (тумблер сбросил autoOffByUs) или выключил сам — ничего не делаем,
       как просил заказчик: «если джойстик уже включён игроком обратно...
       при закрытии игры или прохождении задания — ничего не делать». */
    if (taskWinPrevRef.current && !open) padMouseAutoRestore();
    taskWinPrevRef.current = open;
  }, [myQJob, !!myQTask, myJob, ch, myTurn]);
  /* v0.183: эффект v0.174 «мышь всегда включена, пока окно открыто» УБРАН — он
     пересиливал автоматику (окно открыто + эмулятор крутится = мышь должна быть
     выключена). Теперь моментами рулят chRunMouse/qRunMouse/jRunMouse выше: окно
     открыто, но игра стоит (выбор картриджа, «Старт игры», пауза, чужой ход,
     peekMap) — мышь включена, кнопки окна и панели нажимаются с джоя;
     игра крутится — мышь выключена, R1/R2 свободны для игры. */
  const padMouseOffUi = usePadMouseOff();
  /* «только курсор» на чистом поле — клики по канве карты гасятся, пока не открыто ни одно окно/оверлей
     v0.174: в списке оверлеев теперь и интро Френди (frendyIntro) — раньше оно считалось «голым полем»,
     клики гасились и кнопка «Пропустить» в интро не нажималась с джоймоша (заказчик)
     v0.175 ФИКС «ПРОКРУТКА ПРОПАДАЕТ В МЕНЮ ПОСЛЕ ВЫХОДА ИЗ ПАРТИИ» (заказчик: «на левый стик,
     прокрутка, то работает, то нет… после выхода в главное меню мышь нормально передвигалась,
     скролл на левый стик пропал… когда перезагружаешь страницу»): у эффекта НЕ БЫЛО ОЧИСТКИ при
     размонтировании — модульный флаг clicksOff оставался «1» после выхода с чистого поля, прокрутка
     (wheelable = !clicksOff) глохла в главном меню до перезагрузки страницы (курсор при этом
     двигался, кнопки нажимались — v0.174 гасит только клики по канве). Cleanup добавлен: флаг
     сбрасывается при КАЖДОМ размонтировании GameScreen (и при каждом переключении оверлеев —
     реактор эффекта) — «залипнуть» больше нечему. */
  useEffect(() => {
    const bare = s?.phase === 'playing' && !invOpen && !furnOpen && !consoleOpen && !taskWinOpenUi
      && !peekMap && !controlsOpen && !dlgOpenId && !cutActive && !s.quiz && !s.pendingCard
      && !s.awaitPost && !s.challenge && !pocketBlockRef.current && !myStealing && !hackBox && !frendyIntro;
    padMouseSetClicksOff(!!bare);
    return () => padMouseSetClicksOff(false); // v0.175: ушли из партии/открыли окно — «чистое поле» сброшено, прокрутка в меню и окнах жива
  }, [s?.phase, invOpen, furnOpen, consoleOpen, taskWinOpenUi, peekMap, controlsOpen, dlgOpenId, cutActive, s?.quiz, s?.pendingCard, s?.awaitPost, s?.challenge, !!myStealing, !!hackBox, frendyIntro]);
  /* подпись кнопки-тумблера для подсказок (по умолчанию «F7 / L3») — живая (prefsTick) */
  const padToggleHint = useMemo(() => {
    const p = loadEmuPrefs();
    const k = (p.padToggleKey ?? '').toLowerCase();
    const kl = /^f\d{1,2}$/.test(k) ? k.toUpperCase() : k.length === 1 ? k.toUpperCase() : k;
    const pl = typeof p.padTogglePad === 'number' && p.padTogglePad >= 0 ? (padBtnName(p.padTogglePad) || `ДЖОЙ ${p.padTogglePad}`) : '';
    return [kl, pl].filter(Boolean).join(' / ');
  }, [prefsTick]);

  /* v0.62: отпустили ESC (или окно потеряло фокус) — отсчёт сбрасывается,
     подсказка плавно гаснет; при размонтировании таймер подчищается */
  useEffect(() => {
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === 'Escape' && cutEscSinceRef.current !== null) cutEscRelease(); };
    const onBlur = () => { if (cutEscSinceRef.current !== null) cutEscRelease(); };
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      if (cutEscTimerRef.current !== null) { window.clearTimeout(cutEscTimerRef.current); cutEscTimerRef.current = null; }
    };
  }, []);

  /* ---------- v0.56: запуск/завершение кат-сцен + три триггера ----------
   Взаимная рекурсия старт/финиш — через ref'ы (функции обновляются каждый рендер,
   rAF-цикл и оверлей вызывают всегда свежие версии). */
  startCutRef.current = (def: CutsceneDef) => {
    if (!def || !(def.pts ?? []).length) return;
    cutEscRelease(); // v0.62: подсказка пропуска всегда начинается с чистого экрана
    const v = viewRef.current;
    cutRef.current = { def, i: 0, phase: 'to', t0: Date.now(), fromX: v.x, fromY: v.y, fromZ: v.zoom };
    cutFreezeTsRef.current = Date.now(); // мир замирает С ЭТОГО кадра (все NPC/боссы/фишки)
    cutActiveRef.current = true;
    setCutActive(true);
    closeDialog(); // если кат-сцену выдал вариант диалога — окно закрывается само
    try { sfx.portal(); } catch { /* звук не критичен */ }
  };
  cutFinishRef.current = (markSeen: boolean) => {
    const cut = cutRef.current;
    cutRef.current = null;
    cutActiveRef.current = false;
    cutFreezeTsRef.current = 0;
    setCutActive(false);
    /* «старт/зона» помечаем виденными (часть сейва) — за сессию не повторяются;
       кат-сцена от NPC играбельна повторно — не помечаем */
    if (cut && markSeen && me && cut.def.trigger !== 'npc') {
      const key = cut.def.trigger === 'start' ? `start:${cut.def.id}` : `${me}:${cut.def.id}`;
      if (!cutPlayedRef.current.has(key)) {
        cutPlayedRef.current.add(key);
        dispatch({ t: 'cutsceneSeen', id: me, key });
      }
    }
    const next = cutQueueRef.current.shift(); // стартовые играются ОДНА ЗА другой
    if (next) startCutRef.current(next);
  };
  /* ① СТАРТ КАРТЫ: кат-сцены с trigger='start' — по одному разу на партию (общий ключ) */
  const startCutSessionRef = useRef(0);
  useEffect(() => {
    if (!s || s.phase !== 'playing' || !map) return;
    const started = s.startedAt || 0;
    if (!started || startCutSessionRef.current === started) return;
    startCutSessionRef.current = started;
    const list = (map.cutscenes ?? []).filter((c) => c.trigger === 'start' && (c.pts ?? []).length >= 1 && !s.cutsceneDone?.[`start:${c.id}`]);
    if (!list.length) return;
    cutQueueRef.current = list.slice(1);
    startCutRef.current(list[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.phase, s?.startedAt, map]);
  /* ② ЗОНА-триггер: интервал следит за СВОЕЙ фишкой (ходьба или клетка) —
   ВПЕРВЫЕ за сессию вошёл в зону — кат-сцена (ключ на игрока, часть сейва) */
  useEffect(() => {
    const iv = window.setInterval(() => {
      const cur = useApp.getState();
      const sess = cur.session;
      const mp = cur.sessionMap;
      if (!sess || sess.phase !== 'playing' || !mp || !cur.selfId) return;
      if (cutActiveRef.current || dlgOpenIdRef.current) return;
      const cuts = (mp.cutscenes ?? []).filter((c) => c.trigger === 'zone' && c.zone && (c.pts ?? []).length >= 1);
      if (!cuts.length) return;
      const self = sess.players.find((x) => x.id === cur.selfId);
      if (!self || !self.alive || self.spect) return;
      const jp = sess.journeyPos?.[cur.selfId];
      const myPos = jp ?? cellCenter(mp, self.pos);
      for (const c of cuts) {
        const z = c.zone!;
        const key = `${cur.selfId}:${c.id}`;
        if (sess.cutsceneDone?.[key] || cutPlayedRef.current.has(key)) continue;
        if (myPos.x >= z.x && myPos.x < z.x + z.w && myPos.y >= z.y && myPos.y < z.y + z.h) {
          cutPlayedRef.current.add(key);
          startCutRef.current(c);
          dispatch({ t: 'cutsceneSeen', id: cur.selfId, key });
          break;
        }
      }
    }, 350);
    return () => window.clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* ③ NPC ПОКАЗАЛ КАТ-СЦЕНУ: сигнал s.cutscenePlay (host пишет при выборе варианта) —
   играем только СВЕЖИЙ сигнал для себя (ts после монтирования — хвосты сейва не играем) */
  const cutPlay = s?.cutscenePlay;
  useEffect(() => {
    if (!cutPlay || cutPlay.pid !== me) return;
    if (cutPlay.ts <= cutLastNpcTsRef.current) return;
    cutLastNpcTsRef.current = cutPlay.ts;
    const def = (map?.cutscenes ?? []).find((c) => c.id === cutPlay.id);
    if (def && (def.pts ?? []).length >= 1) startCutRef.current(def);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutPlay?.ts, cutPlay?.pid, cutPlay?.id, map]);

  const beltLockpick = (mePlayer?.items ?? []).find((x) => x.kind === 'lockpick' && x.belt);
  const openHack = (cellIdx: number) => {
    const lp = (useApp.getState().session?.players.find((x) => x.id === me)?.items ?? []).find((x) => x.kind === 'lockpick' && x.belt);
    if (!lp) { useApp.getState().toast('Нужна отмычка 🔑 на поясе (надень её в инвентаре)', 'err'); return; }
    setHackBox({ cellIdx });
  };

  /* ---------- RUBG: локальный тик перерисовки (позиция самолёта, таймер кармана) ---------- */
  useEffect(() => {
    if (!isRubg) return;
    if (s?.phase !== 'rollOff' && !myStealing && !mySteal) return;
    const t = setInterval(() => setTick((x) => x + 1), 120);
    return () => clearInterval(t);
  }, [isRubg, s?.phase, !!myStealing, !!mySteal]);

  /* ---------- трансляция (NES — canvas напрямую, SEGA — снимок кадра из iframe) ---------- */
  const streaming = options.broadcast && (isQuest
    ? (isQuestSolo ? isHost && !!myQJob && qArmed && !qPaused : false) // мульти-QUEST: трансляции НЕТ; QUEST SOLO: хост стримит зрителям
    : myTurn && ch?.status === 'playing');
  const streamMs = Math.round(1000 / Math.min(60, Math.max(2, options.streamFps || 30))); // v0.100: потолок 60 кадр/с (было 30), дефолт 30
  useEffect(() => {
    if (!streaming || !room) return;
    let busy = false;
    const t = setInterval(async () => {
      if (busy) return;
      busy = true;
      let data: string | null = null;
      try {
        // и NES, и SEGA теперь в EmulatorJS (iframe) — кадр берётся одинаково
        data = (await ejsApiRef.current?.captureFrame()) ?? null;
      } catch { data = null; }
      busy = false;
      if (data) {
        try { room.send('stream', { from: me, name: mePlayer?.name ?? '?', data, ts: Date.now() } satisfies StreamPacket); } catch { /* noop */ }
      }
    }, streamMs);
    return () => clearInterval(t);
  }, [streaming, streamMs, room, me, mePlayer?.name]);

  useEffect(() => {
    return streamBus.on((p) => {
      if (p.from !== me && options.broadcast) setStream(p);
    });
  }, [me, options.broadcast]);

  /* ---------- ЗВУКИ РАДИУСА у анимаций со звуком ----------
     Триггер — фишка ИГРАЮЩЕГО игрока: вошла в круг (pa.r) — звук играет (фейд-ин),
     вышла — затихает. Слышит только играющий.
     v0.58: в QUEST звук слушается СВОЕЙ фишкой У КАЖДОГО игрока (все ходят одновременно):
     пока задание играет ОДИН игрок, звук NPC/боссов/анимаций продолжает играть у остальных
     и глушится ТОЛЬКО У ИГРАЮЩЕГО (на время его задания); в классических режимах —
     как раньше: слушает играющий, у зрителей звук на время задания гаснет. */
  useEffect(() => {
    const t = window.setInterval(() => {
      const cur = useApp.getState();
      const m = cur.sessionMap;
      const sess = cur.session;
      if (!m || !sess || sess.phase !== 'playing') { stopGroup('amb-'); return; }
      const act = sess.players[sess.turn % sess.players.length];
      const ch = sess.challenge;
      const emuRunning = !!ch && ch.started && (ch.status === 'playing' || ch.status === 'voting');
      const mine = act?.id === cur.selfId;
      /* v0.129: + ЛИЧНЫЕ задания (QUEST/БОГАЧ/FRENDY/RUBG): их окно живёт в sess.qJobs/rubg.jobs,
         sess.challenge НЕ ставится — раньше условие ниже НЕ срабатывало, и звуки карты
         (мелодии с нот, idle NPC/боссов/анимаций) продолжали играть под эмулятором:
         Френди затащил на ячейку — а мелодия с ноты накладывалась на музыку игры.
         taskWinRef — окно МОЕГО личного задания открыто (любой из этих режимов). */
      const myTask = (emuRunning && mine) || !!taskWinRef.current; // МОЁ задание крутится — гасим звук только у меня
      /* в QUEST «уши» — СВОЯ фишка (даже когда играет другой); иначе — фишка играющего */
      const questOwn = isQuestMode(m.mode)
        ? (sess.journeyPos?.[cur.selfId] ?? dispRef.current[cur.selfId] ?? null)
        : null;
      const d = mine ? dispRef.current[cur.selfId] : questOwn;
      const wanted = new Map<string, string>();
      const melGains = new Map<string, number>(); // v0.128: своя громкость каждой мелодии
      if (d && !myTask) {
        const alib = new Map((m.animLib ?? []).map((a) => [a.id, a]));
        for (const pa of m.anims ?? []) {
          const e = alib.get(pa.aid);
          if (!e?.snd || !pa.r || pa.r <= 0) continue;
          if (Math.hypot(d.x - pa.x, d.y - pa.y) <= pa.r) wanted.set(pa.id, e.snd);
        }
        /* БОССЫ: звук ожидания живого босса — по тому же радиусу; повержённый молчит.
           ПАТРУЛЬ (v0.52): босс с маршрутом слышен в его ТЕКУЩЕЙ точке */
        const blib = new Map((m.bossLib ?? []).map((b) => [b.id, b]));
        const pBaseA = sess.startedAt || 0;
        const pNowA = Date.now();
        for (const pb of m.bosses ?? []) {
          /* v0.53: повержённый молчит — и в классике (bossDown), и для того, кто
             победил его в QUEST (свой qBossDown у каждого игрока) */
          if (sess.bossDown?.[pb.id] || (isQuestMode(m.mode) && (sess.qBossDown?.[cur.selfId] ?? []).includes(pb.id))) continue;
          const def = blib.get(pb.bid);
          if (!def?.idleSnd || !pb.r || pb.r <= 0) continue;
          const bpp = pb.patrol ? patrolPos(pb.patrol, pBaseA, pNowA) : null;
          if (Math.hypot(d.x - (bpp ? bpp.x : pb.x), d.y - (bpp ? bpp.y : pb.y)) <= pb.r) wanted.set('boss-' + pb.id, def.idleSnd);
        }
        /* NPC (QUEST): звук ожидания — по СВОЕЙ фишке (все ходят одновременно, у каждого свой радиус);
           ПАТРУЛЬ: NPC с маршрутом слышен в его текущей точке */
        const myPosN = sess.journeyPos?.[cur.selfId] ?? (isQuestMode(m.mode) ? d : null);
        if (myPosN) {
          for (const n of m.npcs ?? []) {
            const ndef = (m.npcLib ?? []).find((x) => x.id === n.nid);
            if (!ndef?.idleSnd || !n.r || n.r <= 0) continue;
            const npp = n.patrol ? patrolPos(n.patrol, pBaseA, pNowA) : null;
            if (Math.hypot(myPosN.x - (npp ? npp.x : n.x), myPosN.y - (npp ? npp.y : n.y)) <= n.r) wanted.set('npc-' + n.id, ndef.idleSnd);
          }
        }
      }
      /* ---------- v0.128: МЕЛОДИИ НА КАРТЕ — музыка с радиусом ----------
         «Уши» — СВОЯ фишка КАЖДОГО игрока (в любом режиме): вошёл в круг — мелодия
         плавно играет у него, вышел — затихает; r = 0/нет — слышна на всей карте.
         ГЛАВНОЕ: у того, кто сейчас играет ЛИЧНОЕ ЗАДАНИЕ (myTask), мелодии ГЛОХНУТ
         (wanted пуст), а после задания продолжатся С ТОГО ЖЕ МЕСТА (loopsnd хранит
         позицию паузы) — старая проблема «NPC-музыка не глохла в задании» решена.
         Громкость каждой мелодии — своя (gains). */
      const melEar = sess.journeyPos?.[cur.selfId] ?? dispRef.current[cur.selfId] ?? null;
      if (melEar && !myTask) {
        for (const pm of m.melodies ?? []) {
          if (!pm.src) continue;
          if (pm.r && pm.r > 0 && Math.hypot(melEar.x - pm.x, melEar.y - pm.y) > pm.r) continue;
          wanted.set('mel-' + pm.id, pm.src);
          melGains.set('mel-' + pm.id, Math.max(0, Math.min(1, pm.vol ?? 1)));
        }
      }
      syncLoops('amb-', wanted, undefined, melGains);
    }, 250);
    return () => { window.clearInterval(t); killGroup('amb-'); killGroup('mv-'); stopOneShot(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- тик таймера ---------- */
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 500);
    return () => clearInterval(t);
  }, []);

  /* ---------- v0.53: ЗАХВАТ ИГРОКА ПАТРУЛЬНЫМ БОССОМ ----------
     Клиент проверяет СВОЮ фишку (каждые ~0.4 с): если живой ДЛЯ МЕНЯ ПАТРУЛЬНЫЙ босс
     подошёл вплотную (радиус босса b.r или 1.5 клетки) — шлём action bossCapture;
     хост проверяет дистанцию/кулдаун и мгновенно переносит фишку на СТАРТОВУЮ ячейку
     (там её ждёт задание) + пишет в лог. Стоячие (не патрульные) боссы не хватают. */
  const captureCdRef = useRef(0);
  useEffect(() => {
    const t = window.setInterval(() => {
      const cur = useApp.getState();
      const sess = cur.session;
      const mp = cur.sessionMap;
      if (!mp || !sess || sess.phase !== 'playing' || !isBossCatchMode(mp.mode)) return;
      const self = sess.players.find((x) => x.id === cur.selfId);
      if (!self || !self.alive || self.spect) return;
      const myPos = sess.journeyPos?.[cur.selfId];
      if (!myPos) return;
      const now = Date.now(); // v0.58: босс может поймать и при открытом диалоге — мир не замирает
      if (now < captureCdRef.current) return;
      const base = sess.startedAt || 0;
      for (const b of mp.bosses ?? []) {
        if (sess.bossDown?.[b.id]) continue;
        if ((sess.qBossDown?.[cur.selfId] ?? []).includes(b.id)) continue; // мною повержен — не трогает
        if (!b.patrol || (b.patrol.pts ?? []).length < 2) continue; // не патрулирует — не хватает
        if ((sess.qBossHoldAt?.[cur.selfId] ?? {})[b.id]) continue; // v0.54: босс уже ждёт/держит игрока — решение за bossHold off
        const bp = patrolPos(b.patrol, base, now);
        if (!bp) continue;
        const capR = b.r && b.r > 0 ? b.r : CELL * 1.5;
        if (Math.hypot(myPos.x - bp.x, myPos.y - bp.y) <= capR) {
          captureCdRef.current = now + 2000; // не спамим action'ами — хост сам ставит свой кулдаун 6 с
          dispatch({ t: 'bossCapture', id: cur.selfId, bossId: b.id });
          break;
        }
      }
    }, 400);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* v0.53: звуковой сигнал и короткая тряска при захвате (факт захвата — s.qCaptureAt) */
  /* ---------- v0.123 FRENDY: refs/state хоррора ----------
     frendyBossSmoothRef — сглаживание позиции Френди между тиками хоста (0.4 с);
     frendyShout — большой крик фразочки (слышат ВСЕ независимо от расстояния);
     frendyFlash — красная вспышка удара/поимки, если цель — я. */
  const frendyBossSmoothRef = useRef<{ x: number; y: number } | null>(null);
  /* v0.138 ПЛАВНАЯ ПОГОНЯ ФРЕНДИ: раньше позиция между тиками хоста (0.4 с) дотягивалась
     экспонентой (x0.22 за кадр) — скорость падала до нуля у каждой промежуточной точки,
     флаг «идёт» отрубался на пороге 0.9 px/кадр, и Френди ВИЗИЧЕСКИ дёргался: шаг —
     стоп «проверяет, где цель» — снова шаг (а цикл ходьбы обрывался — «ходьба короткая»).
     Теперь СКЛЯРНАЯ ЭКСТРАПОЛЯЦИЯ (dead reckoning): скорость берётся из последних двух
     позиций хоста и держится ПОСТОЯННОЙ весь тик — Френди идёт без остановок, ровно к цели;
     мягкий доворот ~80 мс гасит только рывки при смене направления пути (BFS). */
  interface HostSeg { x0: number; y0: number; x1: number; y1: number; t0: number; t1: number; dt: number }
  const frendyHostSegRef = useRef<HostSeg | null>(null);
  const frendySmTsRef = useRef(0);
  const frendyStillTsRef = useRef(0); // с какого момента скорость ниже порога (гистерезис «идёт/стоит»)
  /* v0.136 СПРАЙТ ФРЕНДИ НА ПОЛЕ: прошлая позиция босса (скорость → идёт/стоит) и последний
     разворот. v0.137: кадры заказчика СЫРЫЕ — рисунок смотрит ВПРАВО: движется влево — флип;
     стоит — держим как было (в v0.136 было наоборот — «анимация влево, а Френди идёт вправо») */
  const frendyBossPrevRef = useRef<{ x: number; y: number } | null>(null);
  const frendyBossWalkingRef = useRef(false);
  const frendyBossFlipRef = useRef(false);
  /* v0.132 ЭПИЛОГ: сглаживание Альдера между тиками хоста + последние направления взгляда агентов.
     v0.139: ОТКАТ v0.138 (заказчик: «что-то не так с анимациями Салли и Молдера — верни как было») —
     прежняя экспонента вместо склярной экстраполяции. */
  const epiAlderSmoothRef = useRef<{ x: number; y: number } | null>(null);
  const alderFlipRef = useRef(false);   // true — смотрит влево (спрайты по умолчанию вправо)
  const skallerFlipRef = useRef(false); // v0.134: у Скаллер спрайты смотрят ВЛЕВО — true = флип (смотрит вправо)
  const epiSpawnTsRef = useRef(0);      // v0.134: startedAt эпилога, для которого снап Скаллер уже сделан
  const lastPhraseTsRef = useRef(0);
  const lastBossFxTsRef = useRef(0);
  const lastFrendyFxTsRef = useRef(0); // v0.130: fx уровня состояния (поимка/ремонт)
  const frendyTpSnapRef = useRef(0); // v0.143: меня ПОЙМАЛ Френди — фишка обязана снапнуться к ячейке, даже если бежала
  /* v0.197: FRENDY ТАЩИТ ПОЙМАННОГО — ts fx 'catch', несение которого уже запущено
     (один раз на поимку), и разворот спрайта Френди-носильщика по ходу движения */
  const frendyDragTsRef = useRef(0);
  const frendyDragFlipRef = useRef(false);
  const [frendyShout, setFrendyShout] = useState<{ text: string; ts: number } | null>(null);
  const [frendyFlash, setFrendyFlash] = useState(0);
  const lastCaptureRef = useRef(0);
  const walkTileRef = useRef<string | null>(null); // v0.76: последняя плитка СВОЕЙ фишки — вспышка свободного перехода
  const myCaptureTs = bossCatch && s ? s.qCaptureAt?.[me] : undefined;
  /* v0.54→v0.65: КИНО-ЗАХВАТ — босс ЛОВИТ И НЕСЁТ фишку к своей первой точке патруля:
     анимация делается в rAF-цикле (bossDragRef) — босс идёт от места поимки к точке 1,
     а фишка едет РЯДОМ с ним (сбоку по ходу движения), барахтаясь. После прибытия
     босс остаётся на точке 1 (bossHoldPinRef), через секунду стартует задание. */
  const bossDragRef = useRef<{ bossId: string; bx0: number; by0: number; dx: number; dy: number; tx: number; ty: number; t0: number; ms: number } | null>(null);
  const lastCapTsRef = useRef(0);
  /* v0.65: позиция босса-носильщика для drawBoard (заполняется в rAF каждый кадр несения) */
  const bossCarryFxRef = useRef<Record<string, { x: number; y: number; phase: number }>>({});
  /* v0.65: боссы, ДОВОЛОКШИЕ фишку до точки 1 — пока qBossHoldAt держит их (босс «держит»
     меня), рисуем их на ПЕРВОЙ точке патруля (t=0 цикла = pts[0]); hold снят (проигрыш
     задания/смерть) — босс снова патрулирует по формуле */
  const bossHoldPinRef = useRef<Record<string, boolean>>({});
  /* v0.65: КИНО-ПОЛОСЫ ЗАХВАТА — те же полосы кат-сцены: показываются с момента поимки
     (управление у босса) и УБИРАЮТСЯ, когда задание открылось (управление вернули);
     страховка по времени — если задание не начнётся, полосы уйдут сами */
  const [carryBars, setCarryBars] = useState(false);
  const [carryBarsOut, setCarryBarsOut] = useState(false);
  const carryBarsRef = useRef(false);
  const carryBarsTimerRef = useRef<number | null>(null);
  const carryBarsMaxRef = useRef(0);
  /* v0.56: ОТЛОЖЕННЫЙ ЗАПУСК задания босса — фишку ДОТАЩИЛИ (конец bossDragRef) →
   пауза 1 СЕКУНДА → клиент шлёт bossTaskGo, хост сверяет qTaskAt и открывает задание.
   Один раз на захват (capTs — метка захвата). */
  const bossTaskTimerRef = useRef<number | null>(null);
  const bossTaskForRef = useRef(0);
  const scheduleBossTaskGo = (capTs: number, delayMs: number) => {
    if (!capTs || bossTaskForRef.current === capTs) return;
    bossTaskForRef.current = capTs;
    if (bossTaskTimerRef.current) window.clearTimeout(bossTaskTimerRef.current);
    bossTaskTimerRef.current = window.setTimeout(() => {
      const cur = useApp.getState();
      if (cur.selfId) dispatch({ t: 'bossTaskGo', id: cur.selfId });
    }, Math.max(0, delayMs));
  };
  /* v0.65: при уходе с экрана гасим таймеры полос захвата */
  useEffect(() => () => {
    if (carryBarsTimerRef.current) window.clearTimeout(carryBarsTimerRef.current);
  }, []);
  useEffect(() => {
    if (myCaptureTs && myCaptureTs !== lastCaptureRef.current) {
      lastCaptureRef.current = myCaptureTs;
      sfx.alarm();
    }
  }, [myCaptureTs]);

  /* v0.58: «БОСС ЖДЁТ КОНЦА РАЗГОВОРА» (bossHold on/off при открытии окна) УДАЛЁН —
     боссы продолжают ходить по точкам и ловить, даже когда игрок в диалоге/торговле
     (кроме играющего на карте есть другие игроки — мир не обязан замирать). */

  /* ---------- полный экран эмулятора ---------- */
  useEffect(() => {
    const fn = () => setIsFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', fn);
    return () => document.removeEventListener('fullscreenchange', fn);
  }, []);
  const toggleFs = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else {
      emuWrapRef.current?.requestFullscreen().catch(() => useApp.getState().toast('Браузер запретил полный экран', 'err'));
    }
  };

  /* ---------- карта мира поверх задания: эмулятор не сбрасывается, а встаёт на паузу ---------- */
  useEffect(() => {
    if (peekMap && !prevPeekRef.current) {
      const cur = useApp.getState();
      const sess = cur.session;
      const c = sess?.challenge;
      const act = sess ? sess.players[sess.turn % sess.players.length] : null;
      if (c && c.status === 'playing' && c.started && !c.paused && act?.id === cur.selfId) {
        dispatch({ t: 'togglePause', id: cur.selfId });
      }
    }
    prevPeekRef.current = peekMap;
  }, [peekMap]);

  /* ---------- сброс полноэкранного режима при смене челленджа ---------- */
  useEffect(() => {
    const c = s?.challenge;
    if (!c || c.status === 'choose') {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.challenge?.cellIdx, s?.challenge?.status]);

  /* ---------- очередь hops при moving ---------- */
  useEffect(() => {
    if (s?.moving) {
      hopRef.current[s.moving.player] = { queue: [...s.moving.path], last: 0 };
      setViewMode('follow');
      /* ЗВУК ХОДА ФИШКИ: у фишки с анимацией со звуком — её собственный звук на всё время
         движения (слышат все, как и «щелчки» шагов); у фишек без звука — шаги как раньше */
      const cur = useApp.getState();
      const mp = cur.session?.players.find((x) => x.id === s.moving!.player);
      const snd = mp?.tokenKey ? (cur.sessionMap?.mapTokens ?? []).find((x) => x.id === mp.tokenKey)?.anim?.snd : undefined;
      for (const k of [...moveSndRef.current]) {
        if (k !== s.moving.player) { moveSndRef.current.delete(k); stopLoop(`mv-${k}`, 0.25); }
      }
      if (snd) {
        moveSndRef.current.add(s.moving.player);
        startLoop(`mv-${s.moving.player}`, snd, { instant: true, spd: 0.3 });
      }
    } else {
      // движение кончилось — гасим все звуки хода
      for (const k of [...moveSndRef.current]) { moveSndRef.current.delete(k); stopLoop(`mv-${k}`, 0.25); }
    }
  }, [s?.moving?.ts]);

  /* ---------- FX: разовые ЗВУКИ победы/поражения ----------
     5-я/6-я анимации фишки — её winSnd/loseSnd; реакции боссов — winSnd/loseSnd босса.
     Каждый fx озвучивается ОДИН раз по факту появления в сессии, но С УЧЁТОМ паузы
     delay: сначала секунда тишины после задания, звук — в момент старта клипов.
     ОДНОВРЕМЕННОСТЬ: реакции боссов и фишка стартуют в один момент — звуки играют
     ПАРАЛЛЕЛЬНО (overlap), иначе фишкин звук глушал босский и у босса слышали только idle. */
  useEffect(() => {
    const fxList = s?.fxs ?? [];
    if (!fxList.length) return;
    const m = useApp.getState().sessionMap;
    if (!m) return;
    for (const fx of fxList) {
      if (fxSndRef.current.has(fx.id)) continue;
      fxSndRef.current.add(fx.id);
      let snd: string | undefined;
      if (fx.kind === 'tokenWin' || fx.kind === 'tokenLose') {
        const pl = s!.players.find((x) => x.id === fx.player);
        const tk = pl?.tokenKey ? (m.mapTokens ?? []).find((x) => x.id === pl.tokenKey) : null;
        snd = fx.kind === 'tokenWin' ? tk?.anim?.winSnd : tk?.anim?.loseSnd;
      } else {
        const b = (m.bosses ?? []).find((x) => x.id === fx.bossId);
        const def = b ? (m.bossLib ?? []).find((x) => x.id === b.bid) : null;
        snd = fx.kind === 'bossWin' ? def?.winSnd : fx.kind === 'bossDef' ? def?.defSnd : def?.loseSnd;
      }
      if (snd) {
        const delay = Math.max(0, fx.delay ?? 0);
        if (delay > 0) {
          const to = window.setTimeout(() => playOneShot(snd!, { overlap: true }), delay);
          fxSndTimersRef.current.push(to);
        } else {
          playOneShot(snd, { overlap: true });
        }
      }
    }
    if (fxSndRef.current.size > fxList.length) {
      const ids = new Set(fxList.map((f) => f.id));
      for (const k of [...fxSndRef.current]) if (!ids.has(k)) fxSndRef.current.delete(k);
    }
  }, [s?.fxs]);

  /* отложенные звуки fx: гасим при размонтировании, чтобы не «догоняли» после выхода */
  useEffect(() => () => {
    for (const to of fxSndTimersRef.current) clearTimeout(to);
    fxSndTimersRef.current = [];
  }, []);

  /* ---------- осмотр карты своим ходом сбрасывается при броске/челлендже ---------- */
  useEffect(() => {
    if (s?.moving || s?.challenge || s?.pendingCard || s?.quiz || s?.awaitPost) {
      lookPanRef.current = { x: 0, y: 0 };
      lookZoomRef.current = 1;
    }
  }, [s?.moving?.ts, s?.challenge, s?.pendingCard, s?.quiz, s?.awaitPost]);

  /* ---------- авто-доезд (страховка хоста) ----------
     Бюджет движения — по РЕАЛЬНОЙ длине пути: ячейки на карте стоят где угодно в пикселях
     (свободное размещение), стрелки-переходы и карточки дают перегоны любой длины, а не 64px.
     Раньше бюджет считался «по одной клетке на запись пути» — на скорости 0.5 кл/с и на любых
     длинных перегонах он был КОРЧЕ реального хода: страховка обрывала ход на полпути, камера
     прыгала на следующего игрока, а фишка телепортировалась. Теперь: сумма длин отрезков
     (подход + перегоны между ячейками) / скорость карты × запас ×2 + 10 с. Каким бы долгим
     ни был ход — фишка обязана дойти до конца, и это все должны увидеть.
     Там же страховка спектакля fx: если у виновника зависло/потерялось — хост доводит сам. */
  useEffect(() => {
    if (!room?.isHost) return;
    const t = setInterval(() => {
      const cur = useApp.getState();
      const sess = cur.session;
      if (!sess) return;
      /* зависший fx-спектакль: пауза+клипы+запас — и хост сам разбивает/завершает */
      const gfx = (sess.fxs ?? []).find((f) => f.gate);
      if (gfx) {
        if (Date.now() - gfx.ts > (gfx.delay ?? 0) + gfx.ms + 4000) {
          if (gfx.after === 'post' && !sess.broken?.[gfx.cellIdx]) dispatch({ t: 'fxBreak', id: gfx.player });
          dispatch({ t: 'fxDone', id: gfx.player });
        }
        return;
      }
      const mv = sess.moving;
      if (!mv) return;
      const mp = cur.sessionMap;
      const cps = clampMoveSpeed(mp?.moveSpeed ?? DEF_MOVE_SPEED); // кл/с из карты
      let dist = 0;
      const firstC = mp && mp.cells[mv.path[0]] ? cellCenter(mp, mv.path[0]) : null;
      if (firstC && mp) {
        /* подход: обычно ровно клетка (фишка стоит в центре своей ячейки), но берем МАКСИМУМ
           с фактическим отрисованным положением и стартовой ячейкой — карточки/телепорты
           дают первый перегон любой длины; завышение безопасно (ход просто не оборвётся) */
        const moverP = sess.players.find((x) => x.id === mv.player);
        const dispSt = dispRef.current[mv.player];
        let approach = CELL;
        if (dispSt) approach = Math.max(approach, Math.hypot(firstC.x - dispSt.x, firstC.y - dispSt.y));
        if (moverP) { const c0 = cellCenter(mp, moverP.pos); approach = Math.max(approach, Math.hypot(firstC.x - c0.x, firstC.y - c0.y)); }
        dist += approach;
        let prev = firstC;
        for (let i = 1; i < mv.path.length; i++) {
          const c = mp.cells[mv.path[i]] ? cellCenter(mp, mv.path[i]) : null;
          if (c) { dist += Math.hypot(c.x - prev.x, c.y - prev.y); prev = c; }
        }
      } else {
        dist = mv.path.length * CELL;
      }
      const walkMs = (dist / (cps * CELL)) * 1000; // время пути при скорости карты, мс
      const budget = Math.max(8000, walkMs * 2 + 10000); // двойной запас + 10 с
      if (Date.now() - mv.ts > budget) {
        dispatch({ t: 'arrived', id: mv.player });
      }
    }, 2000);
    return () => clearInterval(t);
  }, [room?.isHost]);

  /* ---------- RUBG: РАДИУС АТАКИ для оверлея (реф — рендер-цикл читает без перезапуска) ---------- */
  const aimRadiusRef = useRef<{ x: number; y: number; r: number } | null>(null);
  useEffect(() => {
    const it = aimItemId ? (mePlayer?.items ?? []).find((x) => x.id === aimItemId) : undefined;
    const meta = it ? RUBG_ITEMS[it.kind] : null;
    const mp = s?.journeyPos?.[me];
    aimRadiusRef.current = meta && meta.radius > 0 && mp ? { x: mp.x, y: mp.y, r: meta.radius * CELL } : null;
  }, [aimItemId, mePlayer?.items, s?.journeyPos?.[me], me]);

  /* ---------- главный цикл отрисовки ---------- */
  useEffect(() => {
    let raf = 0;
    let lastT = 0;
    const loop = (t: number) => {
      // dt в «кадрах по 60fps» — анимация не зависит от производительности ПК.
      // Кап 30 кадров (~0.5 с): скорость фишки верна реальному времени даже при просадке
      // до 2 FPS — ход не «растягивается», страховка хоста не обрывает его, фишка доходит.
      const dt = lastT ? Math.min(30, (t - lastT) / 16.7) : 1;
      lastT = t;
      const cv = canvasRef.current;
      const cur = useApp.getState();
      const m = cur.sessionMap;
      const sess = cur.session;
      if (cv && m && sess) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = cv.clientWidth, h = cv.clientHeight;
        if (cv.width !== Math.floor(w * dpr) || cv.height !== Math.floor(h * dpr)) {
          cv.width = Math.floor(w * dpr); cv.height = Math.floor(h * dpr);
        }
        /* v0.194: НЕПРОЗРАЧНЫЙ канвас поля (alpha: false) — прозрачный слой композитится
           GPU каждый кадр; при тяжёлом кадре (эмулятор в задании + большие фоны плиток)
           именно композитинг давал «чёрные треугольники» и «наезжающий фон». Кадр всё
           равно рисуется целиком (drawBoard первым делом заливает фон), так что картинка
           не меняется ни на пиксель — уходит лишняя работа у видеокарты. */
        const ctx = cv.getContext('2d', { alpha: false })!;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // токены — медленное, «рукотворное» перемещение по ячейкам
        const act = sess.players[sess.turn % sess.players.length];
        const smooth = !!m.smoothMove; // плавный ход (без прыжков) задан картой
        // скорость фишек — ТОЛЬКО из карты (кл/с); менять её можно в редакторе карт,
        // прямо во время партии скорость не меняется (не было такой функции и не нужно)
        const cps = clampMoveSpeed(m.moveSpeed ?? DEF_MOVE_SPEED);
        /* v0.55: SKILL со свободным перемещением ходит как JOURNEY */
        const journeyMode = isJourneyLike(m.mode) || (m.mode === 'skill' && !!m.skillFree);
        const mszJ = journeyMode ? mapSize(m) : null;
        let anyoneMoving = false;
        const mapToks = m.mapTokens ?? [];
        /* ---------- FX: локальный старт разовых анимаций (по id) ----------
           Клипы играются от ЛОКАЛЬНОГО кадра появления fx + пауза delay (секунда
           тишины после задания); протухшие id чистим.
           В МОМЕНТ старта клипов у ИГРОКА-виновника шлётся fxBreak (ячейка разлетается
           осколками); когда клип доиграл (с учётом «послевкусия») — шлём fxDone. */
        const fxList = sess.fxs ?? [];
        /* JOURNEY: «свободный режим» — очереди ходов нет, все фишки ходят одновременно.
           Пока идёт задание/окно карточки/квиз/анимация победы — фишки ВСЕХ стоят:
           задание в прямом эфире смотрят все (после него снова свободный ход). */
        const journeyFree = journeyMode && !sess.moving && !sess.challenge && !sess.pendingCard && !sess.quiz && !sess.awaitPost && !fxList.some((f) => f.gate);
        /* v0.56: КАТ-СЦЕНА — весь мир замер (фишки не двигаются, камера летит по маршруту) */
        const cutFreeze = cutActiveRef.current;
        for (const fx of fxList) if (!fxStartRef.current.has(fx.id)) fxStartRef.current.set(fx.id, t + (fx.delay ?? 0));
        if (fxStartRef.current.size > fxList.length) {
          const ids = new Set(fxList.map((f) => f.id));
          for (const k of [...fxStartRef.current.keys()]) if (!ids.has(k)) fxStartRef.current.delete(k);
        }
        for (const fx of fxList) {
          if (!fx.gate || fx.player !== me || fxDoneSentRef.current.has(fx.id)) continue;
          const st0 = fxStartRef.current.get(fx.id) ?? t;
          if (fx.after === 'post' && !fxBreakSentRef.current.has(fx.id) && t >= st0) {
            // пауза прошла — клипы начались: разбиваем ячейку (осколки) синхронно с анимацией
            fxBreakSentRef.current.add(fx.id);
            dispatch({ t: 'fxBreak', id: me });
          }
          if (t - st0 >= fx.ms) {
            fxDoneSentRef.current.add(fx.id);
            dispatch({ t: 'fxDone', id: me });
          }
        }
        /* v0.65: каждый кадр позиции несения собираются заново (заполняются в ветке «меня поймал босс») */
        bossCarryFxRef.current = {};
        const tokensAll = sess.players.map((p, pi) => {
          const center = cellCenter(m, p.pos);
          let d = dispRef.current[p.id];
          if (!d) { d = { ...center }; dispRef.current[p.id] = d; }
          let carriedK = -1; // v0.65: фаза несения боссом (0..1), ставится в ветке моей фишки

          /* ---------- JOURNEY: фишки ходят НАПРЯМУЮ, БЕЗ ОЧЕРЕДИ ХОДОВ ----------
             НОВЫЙ JOURNEY: ВСЕ игроки двигают свои фишки ОДНОВРЕМЕННО — своя фишка
             всегда локальная симуляция (мгновенный отклик, апдейты хосту ~6 раз/с).
             Чужие фишки плавно идут от авторитетной позиции из сети. Пока идёт
             задание одного из игроков — все фишки стоят, ходит только задание. */
          if (journeyMode) {
            const jp = sess.journeyPos?.[p.id];
            let jdir: TokenDir | undefined;
            if (p.id === me && (p.alive || isFrendy) && !p.spect && !frendyIntro) { // v0.123: во FRENDY погибший тоже ходит (фишка-наблюдатель); v0.124: во время интро-катсцены мир стоит
              let self = journeySelf.current;
              if (!self) {
                // при появлении считаем фишку УЖЕ СТОЯЩЕЙ во всех зонах порталов, содержащих точку старта,
                // чтобы портал под стартом не сработал сразу
                const sx0 = jp?.x ?? center.x, sy0 = jp?.y ?? center.y;
                const pin0 = new Set<string>();
                for (const q of m.portals ?? []) if (sx0 >= q.x && sx0 < q.x + q.w && sy0 >= q.y && sy0 < q.y + q.h) pin0.add(q.id);
                self = journeySelf.current = { x: sx0, y: sy0, dir: undefined, moving: false, dirty: false, lastSent: 0, pinside: pin0 };
              }
              /* АНТИ-ДЕСИНК: авторитетная точка ушла ДАЛЕКО, пока фишка стоит (прыжок из самолёта
                 в RUBG — точка приземления приходит от хоста ПОСЛЕ локальной инициализации;
                 восстановление партии). Мгновенный снап к ней. Идущего НЕ трогаем — локальная
                 симуляция всегда чуть впереди сети. Раньше фишка после прыжка оставалась стоять
                 на стартовой ячейке, и «Старт игры» происходил не там, где спрыгнул игрок. */
              /* v0.54→v0.65: КИНО-ЗАХВАТ БОССОМ — новый факт захвата (journeyPos.ts совпал с
                 qCaptureAt): босс НЕСЁТ фишку от места поимки к ПЕРВОЙ ТОЧКЕ ПАТРУЛЯ —
                 идёт сам (видно по полю), фишка едет РЯДОМ (сбоку по ходу движения).
                 + КИНО-ПОЛОСЫ: с момента поимки управление у босса — экран в полосах
                 кат-сцены, как в кино; полосы уйдут, когда откроется задание. */
              if (bossCatch && sess.qCaptureAt?.[me] && jp && sess.qCaptureAt[me] === jp.ts && lastCapTsRef.current !== jp.ts && !cutActiveRef.current) {
                lastCapTsRef.current = jp.ts;
                const capBossId = sess.qCaptureBoss?.[me];
                const capBoss = capBossId ? (m.bosses ?? []).find((x) => x.id === capBossId) : null;
                /* босс в момент поимки ЗАМЕР (qBossHoldAt = ts захвата) — его позиция и есть
                   стартовый пункт несения; если босса не нашли — работает старое поведение */
                const capHoldTs = capBossId ? (sess.qBossHoldAt?.[me] ?? {})[capBossId] : undefined;
                const bStart = capBoss?.patrol ? patrolPos(capBoss.patrol, sess.startedAt || 0, Date.now(), capHoldTs) : null;
                const distC = Math.hypot(jp.x - self.x, jp.y - self.y);
                if (capBoss && bStart && distC > 4) {
                  const spdC = cps * CELL; // px/с — скорость карты
                  /* фишка ЕДЕТ СБОКУ от босса (перпендикуляр хода движения, отступ от габарита босса) */
                  const ang = Math.atan2(jp.y - bStart.y, jp.x - bStart.x) + Math.PI / 2;
                  const off = Math.max(20, capBoss.w * 0.45);
                  const dragMs = Math.max(700, Math.min(2400, (distC / spdC) * 1000));
                  bossDragRef.current = { bossId: capBoss.id, bx0: bStart.x, by0: bStart.y, dx: Math.cos(ang) * off, dy: Math.sin(ang) * off, tx: jp.x, ty: jp.y, t0: Date.now(), ms: dragMs };
                  carryBarsMaxRef.current = Date.now() + dragMs + 4200; // страховка: несение + 1с паузы + запас
                } else {
                  /* v0.56: тянуть было НЕКУДА (фишка уже в точке) — задание через 0.7 с
                     «нулевого оттаскивания» + 1 с задержки (та же математика, что у хоста) */
                  scheduleBossTaskGo(jp.ts, 1700);
                  carryBarsMaxRef.current = Date.now() + 4400;
                }
                /* v0.65: ПОЛОСЫ ЗАХВАТА — «управление у босса» (уйдут с открытием задания) */
                if (!carryBarsRef.current) {
                  carryBarsRef.current = true;
                  setCarryBars(true);
                  setCarryBarsOut(false);
                  if (carryBarsTimerRef.current) { window.clearTimeout(carryBarsTimerRef.current); carryBarsTimerRef.current = null; }
                }
              }
              /* v0.197: FRENDY ТАЩИТ ПОЙМАННОГО — то же кино-несение, что у классических
                 боссов (v0.65): fx 'catch' уровня состояния совпал с НОВОЙ точкой journeyPos
                 (движок ставит оба в один тик, ts совпадает) — жертва НЕ снапается к приставке
                 мгновенно: Френди (локальный спрайт — на хосте он уже растворился) плавно идёт
                 от места поимки к приставке, фишка барахтается рядом, ходьба заблокирована
                 (bossDragRef в canWalk), полосы захвата — как у боссов. По прибытии +1 с
                 scheduleBossTaskGo шлёт bossTaskGo — хост (ветка Френди) открывает задание.
                 Если несение не началось (кат-сцена на экране) — работает прежний снап
                 по frendyTpSnapRef (ставится вотчером fx ниже). */
              const frendyCatchFx = sess.frendy?.fx;
              if (frendyCatchFx?.kind === 'catch' && frendyCatchFx.who === me && jp && frendyCatchFx.ts === jp.ts && frendyDragTsRef.current !== frendyCatchFx.ts && !cutActiveRef.current) {
                frendyDragTsRef.current = frendyCatchFx.ts;
                lastCapTsRef.current = jp.ts;
                frendyTpSnapRef.current = 0; // несение вместо телепорта
                const distF = Math.hypot(jp.x - self.x, jp.y - self.y);
                if (distF > 4) {
                  const spdF = cps * CELL; // px/с — скорость карты
                  const dragMsF = Math.max(700, Math.min(2400, (distF / spdF) * 1000));
                  /* фишка едет СБОКУ от Френди (перпендикуляр хода, отступ от габарита — как у боссов) */
                  const angF = Math.atan2(jp.y - self.y, jp.x - self.x) + Math.PI / 2;
                  const offF = Math.max(20, CELL * 0.45);
                  bossDragRef.current = { bossId: 'frendy', bx0: self.x, by0: self.y, dx: Math.cos(angF) * offF, dy: Math.sin(angF) * offF, tx: jp.x, ty: jp.y, t0: Date.now(), ms: dragMsF };
                  frendyDragFlipRef.current = jp.x < self.x; // спрайт Френди смотрит по ходу несения
                  carryBarsMaxRef.current = Date.now() + dragMsF + 4200; // несение + 1с паузы + запас
                } else {
                  /* тащить было НЕКУДА (жертва уже у приставки) — задание через 1.7 с */
                  scheduleBossTaskGo(jp.ts, 1700);
                  carryBarsMaxRef.current = Date.now() + 4400;
                }
                /* ПОЛОСЫ ЗАХВАТА — «управление у Френди» (уйдут с открытием задания) */
                if (!carryBarsRef.current) {
                  carryBarsRef.current = true;
                  setCarryBars(true);
                  setCarryBarsOut(false);
                  if (carryBarsTimerRef.current) { window.clearTimeout(carryBarsTimerRef.current); carryBarsTimerRef.current = null; }
                }
              }
              const bDrag = bossDragRef.current;
              if (bDrag) {
                /* v0.65: БОСС НЕСЁТ ФИШКУ: сам босс едет по easeInOutQuad от места поимки
                   к точке 1 (его позиция уходит в drawBoard через bossCarryFxRef),
                   фишка — РЯДОМ (сбоку по ходу), ввод игнорируется, анти-телепорт и
                   порталы не действуют, пока не доехали */
                const k = Math.max(0, Math.min(1, (Date.now() - bDrag.t0) / bDrag.ms));
                const ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
                const bxN = bDrag.bx0 + (bDrag.tx - bDrag.bx0) * ease;
                const byN = bDrag.by0 + (bDrag.ty - bDrag.by0) * ease;
                bossCarryFxRef.current[bDrag.bossId] = { x: bxN, y: byN, phase: k };
                self.x = bxN + bDrag.dx;
                self.y = byN + bDrag.dy;
                self.moving = false;
                self.dirty = false;
                carriedK = k; // фаза несения — анимация фишки (барахтается + вспышка)
                if (k >= 1) {
                  bossDragRef.current = null;
                  bossHoldPinRef.current[bDrag.bossId] = true; // босс остаётся на точке 1 (пока «держит»)
                  delete bossCarryFxRef.current[bDrag.bossId];
                  carriedK = -1;
                  self.pinside.clear();
                  for (const q of m.portals ?? []) if (self.x >= q.x && self.x < q.x + q.w && self.y >= q.y && self.y < q.y + q.h) self.pinside.add(q.id);
                  /* v0.56: фишка НА МЕСТЕ — через 1 секунду запускается задание босса */
                  scheduleBossTaskGo(lastCapTsRef.current, 1000);
                }
              } else if (jp && ((!self.moving && !self.dirty) || frendyTpSnapRef.current)) {
                /* v0.143: фишка ОБЯЗАНА снапнуться к точке хоста и когда БЕЖИТ — если это
                   ПРИНУДИТЕЛЬНЫЙ телепорт (Френди поймал и утащил на задание, frendyTpSnapRef
                   ставится по fx 'catch' с who === me). Раньше снап работал только для СТОЯЩей
                   фишки — жертва, бежавшая в момент поимки, оставалась на старом месте:
                   «иногда не телепортирует в то место, где находится ячейка». */
                const snapD = Math.hypot(jp.x - self.x, jp.y - self.y);
                if (snapD > CELL * 1.5 || frendyTpSnapRef.current) {
                  self.x = jp.x;
                  self.y = jp.y;
                  self.pinside.clear();
                  for (const q of m.portals ?? []) if (self.x >= q.x && self.x < q.x + q.w && self.y >= q.y && self.y < q.y + q.h) self.pinside.add(q.id);
                }
                frendyTpSnapRef.current = 0;
              }
              let vx = 0, vy = 0;
              /* v0.59: ОКНО МОЕГО ЗАДАНИЯ = фишка стоит (QUEST — личное/боссовое, RUBG — личное:
                 эти задания живут в qJobs/rubg.jobs и раньше не глушили ходьбу; гейт — то же
                 условие, что открывает окно). JOURNEY/SKILL и классика глушились sess.challenge. */
              const jqRun = me && sess.qJobs ? sess.qJobs[me] : undefined;
              const rjRun = me && sess.rubg?.jobs ? sess.rubg.jobs[me] : undefined;
              const taskWinOpen = (jqRun !== undefined && !!cellTaskOf(sess, m, jqRun.cellIdx)) || (rjRun !== undefined && !!cellTaskOf(sess, m, rjRun.cellIdx));
              /* v0.154: стадию эпилога читаем ИЗ ЖИВОЙ сессии (sess.frendy.epi) — раньше здесь
                 была epi из замыкания rAF-цикла, а цикл не пересоздаётся при смене стадии:
                 «в разговоре стоим» никогда не срабатывало, и хост водил Салли прямо
                 посреди диалога с Молдером. */
              const epiWalkUi = sess.phase === 'epilogue' && isFrendy && me === hostId && sess.frendy?.epi?.stage !== 'talk'; // v0.132: в эпилоге хост ведёт Скаллер (в разговоре стоит)
              const canWalk = (sess.phase === 'playing' || epiWalkUi) && !sess.moving && !sess.challenge && !sess.pendingCard && !sess.quiz && !sess.awaitPost && !fxList.some((f) => f.gate) && !(sess.qCards && me && sess.qCards[me]) && !taskWinOpen && !bossDragRef.current && !cutActiveRef.current; // v0.54: во время оттаскивания боссом ходить нельзя · v0.56: в кат-сцене мир замер · v0.59: при выполнении задания фишка стоит · v0.65: при несении тоже · v0.132: в эпилоге ходит хост (Скаллер)
              /* v0.65: КИНО-ПОЛОСЫ ЗАХВАТА — УБИРАЮТСЯ, когда открылось задание босса
                 (управление вернули) или по страховочному таймеру (задание не начнётся) */
              if (carryBarsRef.current && (taskWinOpen || Date.now() > carryBarsMaxRef.current)) {
                carryBarsRef.current = false;
                setCarryBars(false);
                setCarryBarsOut(true);
                if (carryBarsTimerRef.current) window.clearTimeout(carryBarsTimerRef.current);
                carryBarsTimerRef.current = window.setTimeout(() => setCarryBarsOut(false), 850);
              }
              if (canWalk) {
                for (const kd of [...journeyKeys.current, ...journeyPadRef.current]) {
                  if (kd === 'up') vy -= 1; else if (kd === 'down') vy += 1;
                  else if (kd === 'left') vx -= 1; else if (kd === 'right') vx += 1;
                }
              }
              const walking = vx !== 0 || vy !== 0;
              if (walking) {
                const len = Math.hypot(vx, vy);
                const spd = cps * CELL * (dt / 60); // px за кадр — скорость из карты
                // НЕВИДИМЫЕ СТЕНЫ: пробуем ось X и ось Y отдельно — фишка СКОЛЬЗИТ по стене,
                // а не залипает в ней; центр фишки не заходит внутрь прямоугольника стены
                let nx = Math.max(8, Math.min((mszJ?.w ?? 2048) - 8, self.x + (vx / len) * spd));
                let ny = Math.max(8, Math.min((mszJ?.h ?? 2048) - 8, self.y + (vy / len) * spd));
                // ПЛИТОЧНЫЙ РЕЖИМ КАРТ: фишка НЕ выходит за край СВОЕЙ карты-плитки
                // (скользит по краю, как по стене); портал переносит НАПРЯМУЮ — без зажима.
                // v0.76: зажим только у «порталов» (ports-*); «свободный переход» (free-*) ходит через край
                const tgJ = m.tileGrid;
                if (tgJ && tilePlayPorts(tgJ)) {
                  const ct = tileAt(tgJ, self.x, self.y) ?? tileAt(tgJ, nx, ny);
                  if (ct) {
                    const tr = tileRectOf(tgJ, ct);
                    nx = Math.max(tr.x + 8, Math.min(tr.x + tr.w - 8, nx));
                    ny = Math.max(tr.y + 8, Math.min(tr.y + tr.h - 8, ny));
                  }
                }
                const colR = colRadiusOf(p, mapToks); // v0.57: радиус коробки фишки — от размера её спрайта
                const removedWalls = sess.wallsRemoved ?? [];
                const myKeys = (me && sess.qKeys?.[me]) || []; // v0.55: свои ключи — двери своего цвета открыты
                if (!inWallBox(m, nx, self.y, colR, removedWalls, myKeys, !!sess.bgB?.map)) self.x = nx; // v0.57: коробка — внутрь стены не пройти · v0.152: стены активного варианта (A/B)
                if (!inWallBox(m, self.x, ny, colR, removedWalls, myKeys, !!sess.bgB?.map)) self.y = ny; // v0.57: скольжение по осям сохранено
                self.dir = Math.abs(vx) >= Math.abs(vy) ? (vx > 0 ? 'right' : 'left') : (vy > 0 ? 'down' : 'up');
                self.moving = true;
                self.dirty = true;
                jdir = self.dir;
              } else {
                self.moving = false;
              }
              /* ПОРТАЛЫ: фишка ВОШЛА в зону (снаружи внутрь) — мгновенный перенос в точку
                 перехода (обычно на другой плитке). Повторное срабатывание — только после
                 выхода из зоны; после переноса зоны, содержащие точку выхода, считаются
                 «уже внутри» — не телепортируем обратно сразу. */
              const pzs = m.portals ?? [];
              if (pzs.length && canWalk) {
                const inPz = (q: PortalZone) => self.x >= q.x && self.x < q.x + q.w && self.y >= q.y && self.y < q.y + q.h;
                /* v0.208: общий прыжок через портал — плюс id портала (pz) в journeyMove:
                   движок отметит ОБНАРУЖЕНИЕ скрытого портала (всем или только мне) */
                const doJump = (nx: number, ny: number, pzl: PortalZone) => {
                  self.x = Math.max(8, Math.min((mszJ?.w ?? 2048) - 8, nx));
                  self.y = Math.max(8, Math.min((mszJ?.h ?? 2048) - 8, ny));
                  self.tp = true; self.pz = pzl.id; // хост примет прыжок без анти-телепорта, зрители — снапнутся
                  self.dirty = true;
                  snapCamRef.current = true; // камера мгновенно за фишкой
                  self.pinside.clear();
                  for (const q of pzs) if (inPz(q)) self.pinside.add(q.id);
                  sfx.portal();
                  portalTpAtRef.current = Date.now(); // смена комнаты через портал — БЕЗ доп. звука (уже прозвучал)
                };
                for (const pz of pzs) {
                  const inside = inPz(pz);
                  const was = self.pinside.has(pz.id);
                  if (inside && !was && pz.tx !== undefined && pz.ty !== undefined) {
                    doJump(pz.tx, pz.ty, pz);
                    /* v0.208 ДВУСТОРОННИЙ: после прыжка А→Б обратный триггер у точки перехода
                       считается «уже внутри» — возврат сработает только при НОВОМ входе (пинг-понга нет) */
                    if (pz.twoWay) self.pinside.add(`ret:${pz.id}`);
                    break; // один портал за кадр
                  }
                  if (inside) self.pinside.add(pz.id);
                  else self.pinside.delete(pz.id);
                }
                /* v0.208 ДВУСТОРОННИЙ ПОРТАЛ: точка перехода (tx,ty) — ОБРАТНЫЙ триггер.
                   Вошёл в неё СНОВА (вышел и вернулся) — возврат в ЦЕНТР зоны входа.
                   Маркер 'ret:' держит «уже внутри», пока фишка не отойдёт от точки. */
                const retR = CELL * 0.55;
                for (const pz of pzs) {
                  if (!pz.twoWay || pz.tx === undefined || pz.ty === undefined) continue;
                  const inRet = Math.hypot(self.x - pz.tx, self.y - pz.ty) <= retR;
                  const retId = `ret:${pz.id}`;
                  if (inRet && !self.pinside.has(retId)) {
                    doJump(pz.x + pz.w / 2, pz.y + pz.h / 2, pz);
                    self.pinside.add(retId); // точка, из которой вернулись — «уже внутри», не отскакиваем
                    break;
                  }
                  if (inRet) self.pinside.add(retId);
                  else self.pinside.delete(retId);
                }
              }
              /* v0.76: «НЕВИДИМЫЕ соседи + СВОБОДНЫЙ переход» — переход ходьбой через край
                 плитки отыгрывается как смена комнаты: вспышка + звук портала (через портал
                 звук уже прозвучал — не дублируем). */
              const tgF = m.tileGrid;
              if (tgF && tilePlayHidden(tgF)) {
                const ntJ = tileAt(tgF, self.x, self.y);
                if (ntJ && walkTileRef.current && ntJ.id !== walkTileRef.current && Date.now() - portalTpAtRef.current > 300) {
                  sfx.portal();
                  setRoomFlashTs(Date.now());
                }
                if (ntJ) walkTileRef.current = ntJ.id;
              }
              d.x = self.x; d.y = self.y;
              if (self.moving) anyoneMoving = true;
              // сетевые апдейты: в движении ~6 раз/с, на остановке — финальная точка
              const nowMs = Date.now();
              if (self.dirty && ((self.moving && nowMs - self.lastSent > 160) || !self.moving)) {
                self.dirty = false;
                self.lastSent = nowMs;
                dispatch({ t: 'journeyMove', id: me, x: Math.round(self.x), y: Math.round(self.y), dir: self.dir, mv: self.moving, tp: self.tp || undefined, pz: self.pz });
                self.tp = false; self.pz = undefined;
              }
            } else {
              // ЧУЖАЯ ФИШКА (трансляция): ходит СО СКОРОСТЬЮ КАРТЫ — той же, с какой ходит
              // сам игрок. Апдейты (~6/с) лишь ПОДТВЕРЖДАЮТ движение: якорь + направление +
              // флаг «идёт/стоит» (mv). Между апдейтами фишка идёт от якоря по направлению
              // ровно со скоростью карты — БЕЗ оценки скорости по дельтам (округление до
              // целого пикселя + джиттер телефона делали её «плавающей» — отсюда
              // подтормаживание у зрителей) и БЕЗ «тающего» окна экстраполяции (пауза в
              // апдейтах тормозила фишку). Лизр глушит остаточную погрешность округления.
              const nowMs = Date.now();
              let rj = journeyRemote.current[p.id];
              const tgt0 = jp ?? center;
              if (!rj) rj = journeyRemote.current[p.id] = { ax: tgt0.x, ay: tgt0.y, vx: 0, vy: 0, t: nowMs, dir: jp?.dir, mv: !!jp?.mv };
              if (jp && (jp.x !== rj.ax || jp.y !== rj.ay || jp.dir !== rj.dir || !!jp.mv !== rj.mv)) {
                rj.ax = jp.x; rj.ay = jp.y; rj.dir = jp.dir; rj.mv = !!jp.mv; rj.t = nowMs;
                if (jp.tp) { d.x = jp.x; d.y = jp.y; portalTpAtRef.current = Date.now(); } // прыжок через портал — у зрителя мгновенный перенос
                const spd = cps * CELL; // px/с — РОВНО скорость карты, как у самого игрока
                const dv = rj.dir ? DIRV[rj.dir] : null;
                rj.vx = rj.mv && dv ? dv[0] * spd : 0;
                rj.vy = rj.mv && dv ? dv[1] * spd : 0;
              }
              // апдейтов нет ~полсекунды (стоп-обновление потерялось) — гасим скорость
              const fresh = nowMs - rj.t < 500;
              if (!fresh) { rj.vx = 0; rj.vy = 0; }
              const age = Math.max(0, (nowMs - rj.t) / 1000);
              const exX = rj.ax + rj.vx * age, exY = rj.ay + rj.vy * age;
              if (!cutFreeze) { // v0.56: в кат-сцене фишки ВСЕ стоят
                d.x += (exX - d.x) * Math.min(1, 0.16 * dt);
                d.y += (exY - d.y) * Math.min(1, 0.16 * dt);
              }
              jdir = fresh && rj.mv ? rj.dir : undefined; // идёт — походка по направлению; стоит — idle
              if (journeyFree && p.id === act?.id && fresh && rj.mv) anyoneMoving = true;
            }
            const tokDefJ = p.tokenKey ? mapToks.find((x) => x.id === p.tokenKey) : null;
            const tokSizeJ = tokDefJ ? (tokDefJ.size ?? (tokDefJ.anim ? 64 : 34)) : (p.tokenSize ?? 34);
            // FX: пока играет 5-я/6-я анимация этого игрока — клип идёт ОДИН раз вместо обычной анимации.
            // Пока длится пауза delay (секунда тишины) — фишка живёт обычной анимацией, клип ещё НЕ начался.
            const fxA = fxList.find((f) => f.player === p.id && (f.kind === 'tokenWin' || f.kind === 'tokenLose'));
            const fxASt = fxA ? fxStartRef.current.get(fxA.id) : undefined;
            const fxAOn = !!fxA && fxASt !== undefined && t >= fxASt; // пауза прошла?
            const fxAClip: AnimClip | undefined = fxA && fxAOn
              ? (fxA.kind === 'tokenWin' ? tokDefJ?.anim?.win : tokDefJ?.anim?.lose)
              : undefined;
            return {
              x: d.x, y: d.y, color: PLAYER_COLORS[p.color],
              active: act?.id === p.id, alive: p.alive, label: p.name,
              img: p.tokenImg ?? null,
              anim: tokDefJ?.anim,
              dir: jdir,
              mv: jdir !== undefined, // идёт СЕЙЧАС — только у идущей фишки покачивание (на месте фишка стоит ровно)
              carried: p.id === me && carriedK >= 0 ? carriedK : undefined, // v0.65: меня несёт босс — фишка барахтается
              phase: pi * 0.53,
              size: tokSizeJ,
              override: fxAClip?.frames.length ? fxAClip : undefined,
              overrideStart: fxAClip?.frames.length ? fxASt : undefined,
              ghost: isFrendy && !p.alive && !p.spect, // v0.123: погибший — дефолтная фишка-наблюдатель
            };
          }

          const hop = hopRef.current[p.id];
          let lift = 0; // вертикальный «подскок» фишки при движении (в плавном режиме — нет)
          let movingNow = false;
          const mvActive = !!sess.moving && sess.moving.player === p.id;
          // Хост уже завершил движение (moving null или принадлежит другому ходу)? Очередь
          // НЕ сбрасываем: фишка САМА доигрывает путь до последней ячейки — все видят,
          // как она доходит до места назначения, и лишь потом сходится с авторитетной
          // позицией (она = последняя ячейка пути). Раньше очередь обнулялась мгновенно,
          // и фишка «прыгала» к концу, не дойдя.
          if (hop && hop.queue.length && !cutFreeze) { // v0.56: в кат-сцене фишки ВСЕ стоят
            anyoneMoving = true;
            movingNow = true;
            if (smooth) {
              /* ПЛАВНЫЙ ХОД БЕЗ ОСТАНОВОК: фишка идёт с ПОСТОЯННОЙ скоростью по всему
                 пути сразу — не тормозит у каждой клетки и не «отсчитывает» их;
                 излишек шага переносится на следующий отрезок, повороты пути = смена направления.
                 Скорость — ровно та, что задал автор карты (moveSpeed): считаем её от размера
                 клетки, а НЕ от расстояния до первой клетки пути — раньше seg0 «плавал»
                 от хода к ходу (фишка не по центру, лаг, доводка) и ход шёл то быстро, то медленно. */
              if (hop.speed === undefined) {
                hop.speed = smoothPxPerFrame(CELL, cps); // px за кадр 60fps — одинаковый на каждом ходу
              }
              let remain = hop.speed * dt;
              while (remain > 0 && hop.queue.length) {
                const tgt = cellCenter(m, hop.queue[0]);
                const dx = tgt.x - d.x, dy = tgt.y - d.y;
                const dist = Math.hypot(dx, dy);
                if (dist <= remain || dist < 0.5) { // dist < 0.5 — нулевой отрезок (стоим в этой клетке): сразу пройти
                  d.x = tgt.x; d.y = tgt.y; remain -= dist;
                  hop.queue.shift();
                  if (!moveSndRef.current.has(p.id)) sfx.step(); // у фишки свой звук хода — «щелчки» не дублируем
                  if (hop.queue.length === 0 && sess.moving && sess.moving.player === p.id && p.id === me && arrivedRef.current !== sess.moving.ts) {
                    arrivedRef.current = sess.moving.ts;
                    dispatch({ t: 'arrived', id: me });
                  }
                } else {
                  d.x += (dx / dist) * remain;
                  d.y += (dy / dist) * remain;
                  remain = 0;
                }
              }
            } else {
              const nextIdx = hop.queue[0];
              const tgt = cellCenter(m, nextIdx);
              const dx = tgt.x - d.x, dy = tgt.y - d.y;
              const dist = Math.hypot(dx, dy);
              if (dist < 3) {
                hop.queue.shift();
                d.x = tgt.x; d.y = tgt.y;
                if (!moveSndRef.current.has(p.id)) sfx.step(); // у фишки свой звук хода — «щелчки» не дублируем
                if (hop.queue.length === 0 && sess.moving && sess.moving.player === p.id && p.id === me && arrivedRef.current !== sess.moving.ts) {
                  arrivedRef.current = sess.moving.ts;
                  dispatch({ t: 'arrived', id: me });
                }
              } else {
                const hf = jumpFrameFactor(cps); // 95% клетки за 1/cps сек — скорость из карты
                d.x += dx * Math.min(1, hf * dt); // плавный шаг, не зависит от FPS
                d.y += dy * Math.min(1, hf * dt);
                lift = -Math.abs(Math.sin(t / 110)) * 7; // подскок — только в прыжковом режиме
              }
            }
            // фишка дошла (очередь пуста) — гасим её звук хода, если ещё играет
            if (moveSndRef.current.has(p.id) && !hop.queue.length) {
              moveSndRef.current.delete(p.id);
              stopLoop(`mv-${p.id}`, 0.25);
            }
          } else if (!mvActive && !cutFreeze) {
            // тянем к авторитетной клетке только когда это движение не «висит» в ожидании
            d.x += (center.x - d.x) * Math.min(1, 0.14 * dt);
            d.y += (center.y - d.y) * Math.min(1, 0.14 * dt);
          }
          // если mvActive, а очередь пуста — стоим на месте (ждём подтверждения хоста),
          // иначе фишка визуально «отскакивала» назад к старой клетке
          // НАПРАВЛЕНИЕ для анимации фишки — по фактическому сдвигу за кадр;
          // между клетками помним последнее направление, на месте — idle
          const prevD = prevDispRef.current[p.id];
          let dir: 'up' | 'down' | 'left' | 'right' | undefined;
          if (movingNow && prevD) {
            const mdx = d.x - prevD.x, mdy = d.y - prevD.y;
            if (Math.abs(mdx) + Math.abs(mdy) > 0.4) {
              dir = Math.abs(mdx) > Math.abs(mdy) ? (mdx > 0 ? 'right' : 'left') : (mdy > 0 ? 'down' : 'up');
            } else if (hop && hop.lastDir) {
              dir = hop.lastDir;
            }
          }
          if (dir) { if (hop) hop.lastDir = dir; }
          prevDispRef.current[p.id] = { x: d.x, y: d.y };
          const tokDef = p.tokenKey ? mapToks.find((x) => x.id === p.tokenKey) : null;
          const tokSize = tokDef ? (tokDef.size ?? (tokDef.anim ? 64 : 34)) : (p.tokenSize ?? 34);
          // FX: 5-я/6-я анимация этого игрока — разовый клип вместо обычной анимации.
          // Пока длится пауза delay (секунда тишины) — фишка живёт обычной анимацией.
          const fxB = fxList.find((f) => f.player === p.id && (f.kind === 'tokenWin' || f.kind === 'tokenLose'));
          const fxBSt = fxB ? fxStartRef.current.get(fxB.id) : undefined;
          const fxBOn = !!fxB && fxBSt !== undefined && t >= fxBSt; // пауза прошла?
          const fxBClip: AnimClip | undefined = fxB && fxBOn
            ? (fxB.kind === 'tokenWin' ? tokDef?.anim?.win : tokDef?.anim?.lose)
            : undefined;
          return {
            x: d.x, y: d.y + lift, color: PLAYER_COLORS[p.color],
            active: act?.id === p.id, alive: p.alive, label: p.name,
            img: p.tokenImg ?? null,
            anim: tokDef?.anim,
            dir,
            mv: movingNow, // покачивание в пути; стоя на ячейке, фишка НЕ «плавает»
            phase: pi * 0.53,
            size: tokSize,
            override: fxBClip?.frames.length ? fxBClip : undefined,
            overrideStart: fxBClip?.frames.length ? fxBSt : undefined,
            ghost: isFrendy && !p.alive && !p.spect, // v0.123: погибший — дефолтная фишка-наблюдатель
          };
        });

        /* RUBG: чужие фишки в СТЕЛСЕ не рисуются; HP-бары считаются для всех
           (скрытые оверлей сам не рисует). Своя фишка в стелсе видна только мне. */
        /* v0.132 ЭПИЛОГ: фишки игроков «спаслись из западни» — УБРАНЫ с поля (вместо них агенты) */
        const tokensAllEpi = sess.phase === 'epilogue' ? [] : tokensAll;
        const tokens = sess.phase === 'epilogue'
          ? []
          : isRubg
          ? tokensAllEpi.filter((_, i) => sess.players[i].id === me || !(sess.rubg?.stealth ?? []).includes(sess.players[i].id))
          : tokensAllEpi;
        const rubgBars = isRubg
          ? sess.players.map((p, i) => ({
              x: tokensAll[i].x, y: tokensAll[i].y,
              hp: p.hp ?? 100,
              playing: !!(sess.rubg?.jobs ?? {})[p.id],
              hidden: p.id !== me && (sess.rubg?.stealth ?? []).includes(p.id),
            }))
          : [];

        // камера: в режиме мира — общий план (с ручным зумом), иначе — слежение за фишкой
        /* РЕЖИМ КОМНАТ (АЙЗЕК): работает только при следящей камере; в RUBG не действует
           (нужны общий план и фаза самолёта), при одной плитке смысла нет.
           roomsMap — база (карта-плитки + режим комнат): в общем плане/заглядывании маски
           комнаты нет, но включается ТУМАН ИССЛЕДОВАНИЯ (неоткрытые плитки скрыты). */
        const roomsMap = !!(m.roomMode && m.plateSize) && m.mode !== 'rubg' && plateMetrics(m).total > 1;
        const roomsOn = roomsMap && viewMode !== 'world' && !peekMap;
        let goal;
        if (viewMode === 'world' || peekMap) {
          const fv = fitView(m, w, h);
          goal = { x: fv.x + worldPanRef.current.x, y: fv.y + worldPanRef.current.y, zoom: fv.zoom * worldZoom };
        } else if (isRubg && sess.phase === 'rollOff' && sess.rubg?.plane) {
          /* RUBG: ФАЗА САМОЛЁТА — камера следит за ЛЕТАЩИМ САМОЛЁТОМ: видно весь маршрут
             и куда прыгать (крест-прицел «ПРЫЖОК ЗДЕСЬ» под фюзеляжем). Зум шире слежения
             за фишкой — видно окрестности точки приземления. */
          const pl = sess.rubg.plane;
          const lenP = Math.hypot(pl.x1 - pl.x0, pl.y1 - pl.y0) || 1;
          const ddP = Math.min(lenP, Math.max(0, ((Date.now() - pl.startAt) / 1000) * pl.speed));
          const plx = pl.x0 + (pl.x1 - pl.x0) * (ddP / lenP);
          const ply = pl.y0 + (pl.y1 - pl.y0) * (ddP / lenP);
          const pz = Math.max(0.55, Math.min(1.5, Math.min(w, h) / (CELL * 10)));
          goal = { x: plx, y: ply, zoom: pz };
        } else {
          /* JOURNEY: в свободном режиме каждый следит за СВОЕЙ фишкой (ходят одновременно);
             пока идёт задание — камера у всех на игроке задания (трансляция, как всегда) */
          /* v0.132 ЭПИЛОГ: камера у ВСЕХ на Скаллер (хосте) — все следят за расследованием */
          const followId = sess.phase === 'epilogue' ? (hostId ?? me) : journeyMode && journeyFree ? me : act?.id;
          const followP = followId ? dispRef.current[followId] : undefined;
          const baseZx = Math.min(2.1, Math.max(0.7, Math.min(w, h) / (CELL * 7.2)));
          /* v0.99: приближение при движении — по опции followZoom (по умолчанию ВЫКЛ:
             карта не «наезжает», камера просто едет за фишкой). ВКЛ — прежнее поведение:
             во время движения зум ×1.5. Слежение (жёсткость догоняния ниже) не тронуто.
             v0.124: ПЛИТОЧНЫЙ РЕЖИМ — приближение ВКЛЮЧАЕТСЯ ПРИНУДИТЕЛЬНО в ЛЮБОЙ игре
             с картами-плитками, независимо от того, что выбрано в Опциях (см. историю партии). */
          const tileForceZoom = !!m.tileGrid && m.tileGrid.tiles.length > 0;
          const focus = (options.followZoom || tileForceZoom) && anyoneMoving ? 1.5 : 1.0;
          const zx = Math.min(2.6, baseZx * focus);
          const msz = mapSize(m);
          let gx = (followP?.x ?? msz.w / 2) + lookPanRef.current.x;
          let gy = (followP?.y ?? msz.h / 2) + lookPanRef.current.y;
          /* ПЛИТОЧНЫЙ РЕЖИМ КАРТ — тип «НЕВИДИМЫЕ соседи»: камера НЕ показывает соседние
             карты-локации (зажим в прямоугольник плитки, за которой следует наблюдаемый —
             своя фишка в свободном режиме / игрок задания). Тип «ВИДИМЫЕ соседи» (v0.76) —
             зажима нет, видно весь мир. */
          const tgC = m.tileGrid;
          let gzoom = zx * lookZoomRef.current;
          if (tgC && followP && tilePlayHidden(tgC)) {
            /* v0.76: «НЕВИДИМЫЕ соседи» — кадр целиком внутри ТЕКУЩЕЙ карты-плитки;
               плитка мельче экрана — зум приподнимается, чтобы соседняя плитка не выглянула.
               «ВИДИМЫЕ соседи» — зажима в плитку нет: соседние карты-локации ВИДНЫ. */
            const ft = tileAt(tgC, followP.x, followP.y);
            if (ft) {
              const fr = tileRectOf(tgC, ft);
              gzoom = Math.max(gzoom, w / fr.w, h / fr.h);
              const vw = w / gzoom, vh = h / gzoom;
              gx = vw >= fr.w ? fr.x + fr.w / 2 : Math.max(fr.x + vw / 2, Math.min(fr.x + fr.w - vw / 2, gx));
              gy = vh >= fr.h ? fr.y + fr.h / 2 : Math.max(fr.y + vh / 2, Math.min(fr.y + fr.h - vh / 2, gy));
            }
          }
          /* РЕЖИМ КОМНАТ (АЙЗЕК): центр кадра зажат в прямоугольник ТЕКУЩЕЙ ПЛИТКИ —
             соседние комнаты не видны (за их пределами render.ts рисует темноту);
             осмотр (lookPan/lookZoom) тоже остаётся внутри комнаты.
             Смена комнаты — затемнение экрана + звук портала (переход ХОДЬБОЙ через
             открытый стык; переход ЧЕРЕЗ ПОРТАЛ уже озвучен самим порталом). */
          if (roomsOn) {
            if (roomMapRef.current !== m) { roomMapRef.current = m; prevRoomRef.current = null; roomNumRef.current = null; setRoomNumUi(null); visitedPlatesRef.current = new Set(); setVisitedCnt(0); }
            const pn = followP ? plateNumAt(m, followP.x, followP.y) : null;
            if (pn) {
              if (pn !== roomNumRef.current) {
                if (prevRoomRef.current !== null && pn !== prevRoomRef.current) {
                  setRoomFlashTs(Date.now());
                  if (Date.now() - portalTpAtRef.current > 300) sfx.portal();
                }
                prevRoomRef.current = pn;
              }
              roomNumRef.current = pn;
              /* ТУМАН ИССЛЕДОВАНИЯ: посещённая комната остаётся ОТКРЫТОЙ на карте мира.
                 v0.53 СИНХРОНИЗАЦИЯ ОТКРЫТЫХ КОМНАТ: открытие уходит хосту (action
                 plateSeen → s.openPlates), и комната открывается на карте мира
                 у ВСЕЙ команды — карту исследуем сообща. */
              if (!visitedPlatesRef.current.has(pn)) {
                visitedPlatesRef.current.add(pn);
                setVisitedCnt(visitedPlatesRef.current.size);
                dispatch({ t: 'plateSeen', id: me, plate: pn });
              }
              setRoomNumUi((u) => (u === pn ? u : pn));
              const pr = plateRectOf(m, pn);
              const vw = w / (zx * lookZoomRef.current), vh = h / (zx * lookZoomRef.current);
              gx = vw >= pr.w ? pr.x + pr.w / 2 : Math.max(pr.x + vw / 2, Math.min(pr.x + pr.w - vw / 2, gx));
              gy = vh >= pr.h ? pr.y + pr.h / 2 : Math.max(pr.y + vh / 2, Math.min(pr.y + pr.h - vh / 2, gy));
            }
          } else {
            roomNumRef.current = null;
            prevRoomRef.current = null;
          }
          goal = {
            x: gx,
            y: gy,
            zoom: gzoom,
          };
        }
        /* v0.56: КАТ-СЦЕНА — камера летит по маршруту ПОВЕРХ обычной камеры:
           сегмент 'to' — плавный перелёт (easeInOutQuad) к точке с лерпом зума,
           сегмент 'wait' — стоим в точке pts[i].wait секунд; точки кончились — финиш */
        const cutSt = cutRef.current;
        if (cutSt) {
          const ptsC = cutSt.def.pts;
          const nowC = Date.now();
          const tgtC = ptsC[Math.min(cutSt.i, ptsC.length - 1)];
          const baseZx0 = Math.min(2.1, Math.max(0.7, Math.min(w, h) / (CELL * 7.2)));
          const tgtZ = baseZx0 * Math.min(3, Math.max(0.4, tgtC.zoom ?? 1));
          let cx = cutSt.fromX, cy = cutSt.fromY, cz = cutSt.fromZ;
          if (cutSt.phase === 'to') {
            const spd = Math.max(120, cutSt.def.speed ?? 420);
            const dur = Math.max(350, (Math.hypot(tgtC.x - cutSt.fromX, tgtC.y - cutSt.fromY) / spd) * 1000);
            const k = Math.min(1, (nowC - cutSt.t0) / dur);
            const ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
            cx = cutSt.fromX + (tgtC.x - cutSt.fromX) * ease;
            cy = cutSt.fromY + (tgtC.y - cutSt.fromY) * ease;
            cz = cutSt.fromZ + (tgtZ - cutSt.fromZ) * ease;
            if (k >= 1) { cutSt.phase = 'wait'; cutSt.t0 = nowC; cutSt.fromX = tgtC.x; cutSt.fromY = tgtC.y; cutSt.fromZ = tgtZ; }
          } else {
            cx = tgtC.x; cy = tgtC.y; cz = tgtZ;
            if (nowC - cutSt.t0 >= Math.max(0, tgtC.wait ?? 1) * 1000) {
              cutSt.i++;
              if (cutSt.i >= ptsC.length) {
                cutFinishRef.current(true);
              } else {
                cutSt.phase = 'to'; cutSt.t0 = nowC; cutSt.fromX = tgtC.x; cutSt.fromY = tgtC.y; cutSt.fromZ = tgtZ;
              }
            }
          }
          if (cutRef.current) goal = { x: cx, y: cy, zoom: cz };
        }

        const v = viewRef.current;
        /* RUBG: после завершения ВЫСАДКИ (rollOff → playing) камера МГНОВЕННО переносится
           к фишке — она стоит в точке приземления; иначе долгое «плытьё» через всю карту */
        if (isRubg && sess.phase !== rubgLastPhaseRef.current) {
          if (rubgLastPhaseRef.current === 'rollOff' && sess.phase === 'playing') snapCamRef.current = true;
          rubgLastPhaseRef.current = sess.phase;
        }
        /* пока фишку передвигают — камера держит фокус ПЛОТНЕЕ (жёстче догоняет цель):
           иначе на быстром ходу фишка уезжала из центра кадра, и слежение «сдвигалось» */
        const camK = anyoneMoving ? 0.2 : 0.07;
        v.x += (goal.x - v.x) * camK;
        v.y += (goal.y - v.y) * camK;
        v.zoom += (goal.zoom - v.zoom) * camK;
        /* ПОРТАЛ: прыжок своей фишки — камера переносится мгновенно (не «плывёт» через
           все плитки); в режиме общего плана камеру не трогаем */
        if (snapCamRef.current) {
          if (!(viewMode === 'world' || peekMap)) { v.x = goal.x; v.y = goal.y; }
          snapCamRef.current = false;
        }

        const colorById: Record<string, string> = {};
        sess.players.forEach((p) => { colorById[p.id] = PLAYER_COLORS[p.color]; });

        // FX: разовые реакции боссов — клип играется ОДИН раз от локального старта.
        // Пока длится пауза delay — босс продолжает IDLE (клип ещё не начался);
        // клип доиграл — босс ВОЗВРАЩАЕТСЯ к idle (замирает навсегда только побеждённый,
        // его клип гибели bossDef доигрывает и продолжает статичным последним кадром).
        const bossFx: Record<string, { frames: string[]; fps: number; start: number; bw?: number; bh?: number; ax?: number; ay?: number }> = {};
        /* ПАТРУЛЬ (v0.52): момент гибели босса (ts fx bossDef — Date.now() хоста, синхронно) —
           повержённый патрульный замирает в той точке маршрута, где его настигли */
        const patrolFreeze: Record<string, number> = {};
        for (const fx of fxList) {
          if (fx.kind === 'bossDef' && fx.bossId) patrolFreeze[fx.bossId] = fx.ts;
          if (fx.kind !== 'bossWin' && fx.kind !== 'bossLose' && fx.kind !== 'bossDef') continue;
          const b = (m.bosses ?? []).find((x) => x.id === fx.bossId);
          if (!b) continue;
          const def = (m.bossLib ?? []).find((x) => x.id === b.bid);
          if (!def) continue;
          const clip = fx.kind === 'bossWin' ? def.win : fx.kind === 'bossDef' ? (def.defeated && def.defeated.frames.length ? def.defeated : def.win) : def.lose;
          const st = fxStartRef.current.get(fx.id);
          if (!clip.frames.length || st === undefined) continue;
          if (t < st) continue; // пауза не прошла — босс ещё играет idle
          const durMs = (clip.frames.length / Math.max(1, Math.min(24, clip.fps || 6))) * 1000;
          if (t - st >= durMs) continue; // реакция доиграла — обратно к idle
          bossFx[b.id] = { frames: clip.frames, fps: clip.fps, start: st, bw: clip.bw, bh: clip.bh, ax: clip.ax, ay: clip.ay }; // v0.100: + база/якорь — масштаб в рендере не уменьшит тайл
        }
        /* v0.53: БОСС БОЛЬШЕ НЕ ПАТРУЛИРУЕТ ПОСЛЕ ПОБЕДЫ. В QUEST у каждого игрока свой
           прогресс: боссы, повержённые МНОЙ, замирают в точке гибели (момент победы —
           sess.qBossDownAt, пишется хостом) и показываются мне побеждёнными; у остальных
           игроков они живы, пока не победят их сами. */
        const myDownList = isQuest && me ? (sess.qBossDown?.[me] ?? []) : [];
        const bossDownMerged: Record<string, boolean> = { ...(sess.bossDown ?? {}) };
        if (myDownList.length) {
          const myAt = sess.qBossDownAt?.[me] ?? {};
          for (const bid of myDownList) {
            bossDownMerged[bid] = true;
            const ts = myAt[bid];
            if (ts && patrolFreeze[bid] === undefined) patrolFreeze[bid] = ts;
          }
        }
        /* v0.58: боссы, ДЕРЖАЩИЕ МЕНЯ ПОСЛЕ ЗАХВАТА (после поимки босс прекращает патруль
           — qBossHoldAt пишется движком при захвате); у остальных игроков — свой тайминг */
        const myHolds = bossCatch && me ? sess.qBossHoldAt?.[me] : undefined;
        if (myHolds) {
          /* v0.65: босс, ДОВОЛОКШИЙ фишку до точки 1 (bossHoldPinRef), рисуется на ПЕРВОЙ
             точке патруля, пока держит меня (hold ещё жив): t=0 цикла = pts[0];
             hold снят (проигрыш задания/смерть/победа над боссом) — пин сбрасывается,
             босс снова патрулирует по формуле (победа замораживает его через bossDown) */
          for (const hid of Object.keys(bossHoldPinRef.current)) {
            if (!myHolds || myHolds[hid] === undefined) delete bossHoldPinRef.current[hid];
          }
          for (const [hid, hts] of Object.entries(myHolds)) {
            if (patrolFreeze[hid] !== undefined) continue;
            patrolFreeze[hid] = bossHoldPinRef.current[hid] ? (sess.startedAt || 0) : hts;
          }
        }
        /* v0.58: МИР ЗАМИРАЕТ ТОЛЬКО В КАТ-СЦЕНЕ (заморозка в диалоге/торговле отменена —
           кроме играющего на карте могут быть другие игроки): ВСЕ боссы стоят, пока идёт
           кино (NPC замораживаются ниже, в drawBoard — npcFreeze для всех) */
        const worldFreezeTs = cutFreezeTsRef.current;
        if (worldFreezeTs) {
          for (const bb of (m.bosses ?? [])) if (patrolFreeze[bb.id] === undefined) patrolFreeze[bb.id] = worldFreezeTs;
        }
        /* v0.57: ЖЁСТКАЯ ПРИВЯЗКА NPC (пояс и подтяжки): пока мир замер (теперь ТОЛЬКО
           кат-сцена; заморозка диалога v0.58 отменена), позиции патрулирующих NPC считаются ОДИН РАЗ на
           момент заморозки и запоминаются — рисование идёт ПО ПРИВЯЗКЕ (npcPin), минуя
           формулу и npcFreeze. Даже если какая-то ветка отрисовки потеряет npcFreeze,
           NPC гарантированно стоит на месте, пока идёт кат-сцена. */
        let npcPin: Record<string, { x: number; y: number }> | undefined;
        if (worldFreezeTs) {
          if (npcPinRef.current?.key !== worldFreezeTs) {
            const pin: Record<string, { x: number; y: number }> = {};
            for (const n of (m.npcs ?? [])) {
              if (!n.patrol) continue;
              const ppn = patrolPos(n.patrol, sess.startedAt || 0, worldFreezeTs);
              if (ppn) pin[n.id] = ppn;
            }
            npcPinRef.current = { key: worldFreezeTs, map: pin };
          }
          npcPin = npcPinRef.current.map;
        }

        // ЛОКАЛЬНЫЕ моменты разбития ячеек — для короткой анимации осколков.
        // Запоминаем первый кадр, когда ячейка увидена разбитой; убрали — чистим.
        const brkNow = sess.broken ?? {};
        for (const k of Object.keys(brkNow)) {
          const idx = Number(k);
          if (!brokenAtRef.current[idx]) brokenAtRef.current[idx] = Date.now();
        }
        for (const k of Object.keys(brokenAtRef.current)) {
          if (!brkNow[Number(k)]) delete brokenAtRef.current[Number(k)];
        }

        const npcDrawList: { npc: PlacedNpc; def: NpcLibEntry; done: boolean }[] = [];
        for (const n of m.npcs ?? []) {
          const defN = (m.npcLib ?? []).find((x) => x.id === n.nid);
          if (defN) {
            const fl = (me ? sess.qFlags?.[me] : undefined) ?? {};
            const done = (n.quests ?? []).length > 0 && n.quests!.every((q) => !!fl[`quest:${q.id}`]);
            npcDrawList.push({ npc: n, def: defN, done });
          }
        }
        /* v0.123: сглаживание позиции Френди — тики хоста идут 0.4 с, клиент плавно доводит.
           v0.136: заодно считаем СКОРОСТЬ (идёт/стоит — цикл ходьбы vs стойка) и НАПРАВЛЕНИЕ.
           v0.137: СВАП ВЛЕВО/ВПРАВО ПО ЗАКАЗУ — рисунок смотрит ВПРАВО: при движении ВЛЕВО
           флипаем (стоя — держим последний разворот); в v0.136 было наоборот.
           v0.138 ПЛАВНАЯ ПОГОНЯ: склярная экстраполяция вместо экспоненты — скорость между
           тиками хоста ПОСТОЯННАЯ (из двух последних позиций хоста), ходьба не прерывается
           «проверками», цель сопровождается и в движении; флаг «идёт» с гистерезисом. */
        const fb0 = sess.frendy?.boss ?? null;
        if (fb0) {
          const nowMs = performance.now();
          let seg = frendyHostSegRef.current;
          if (!seg) {
            seg = { x0: fb0.x, y0: fb0.y, x1: fb0.x, y1: fb0.y, t0: nowMs, t1: nowMs, dt: 400 };
            frendyHostSegRef.current = seg;
            frendyBossSmoothRef.current = { x: fb0.x, y: fb0.y };
            frendyBossPrevRef.current = { x: fb0.x, y: fb0.y };
          } else if (seg.x1 !== fb0.x || seg.y1 !== fb0.y) {
            const dt = Math.max(150, Math.min(1200, nowMs - seg.t1));
            if (Math.hypot(fb0.x - seg.x1, fb0.y - seg.y1) > CELL * 6) {
              // телепорт/новый выход на охоту (спавн у жертвы) — снап без «подлёта» через карту
              seg.x0 = fb0.x; seg.y0 = fb0.y; seg.x1 = fb0.x; seg.y1 = fb0.y;
              seg.t0 = nowMs; seg.t1 = nowMs; seg.dt = 400;
              frendyBossSmoothRef.current = { x: fb0.x, y: fb0.y };
              frendyBossPrevRef.current = { x: fb0.x, y: fb0.y };
              frendyStillTsRef.current = 0;
            } else {
              // хост прислал новую позицию — начинается новый отрезок движения
              seg.x0 = seg.x1; seg.y0 = seg.y1; seg.x1 = fb0.x; seg.y1 = fb0.y;
              seg.t0 = seg.t1; seg.t1 = nowMs; seg.dt = dt;
            }
          }
          // экстраполяция: едем от новой позиции хоста с ПОСЛЕДНЕЙ скоростью (без торможения)
          const k = Math.max(0, Math.min(1.15, (nowMs - seg.t1) / seg.dt));
          const tx2 = seg.x1 + (seg.x1 - seg.x0) * k;
          const ty2 = seg.y1 + (seg.y1 - seg.y0) * k;
          const sm = frendyBossSmoothRef.current ?? { x: tx2, y: ty2 };
          const dts = Math.max(0, Math.min(64, nowMs - (frendySmTsRef.current || nowMs)));
          frendySmTsRef.current = nowMs;
          const af = 1 - Math.exp(-dts / 80); // мягкий доворот ~80 мс — гасит рывки смены направления
          sm.x += (tx2 - sm.x) * af;
          sm.y += (ty2 - sm.y) * af;
          frendyBossSmoothRef.current = sm;
          const pv = frendyBossPrevRef.current ?? sm;
          const fvdx = sm.x - pv.x, fvdy = sm.y - pv.y;
          const spdF = Math.hypot(fvdx, fvdy); // px за кадр
          /* флаг «идёт» с гистерезисом: включается быстро, выключается после ~0.26 с тишины —
             цикл ходьбы больше не обрывается на замедлениях между тиками хоста */
          if (spdF > 0.35) { frendyBossWalkingRef.current = true; frendyStillTsRef.current = 0; }
          else if (spdF < 0.15) {
            if (!frendyStillTsRef.current) frendyStillTsRef.current = nowMs;
            else if (nowMs - frendyStillTsRef.current > 260) frendyBossWalkingRef.current = false;
          }
          if (fvdx > 0.4) frendyBossFlipRef.current = false; // v0.137: вправо — как есть (рисунок смотрит вправо)
          else if (fvdx < -0.4) frendyBossFlipRef.current = true; // влево — разворот
          frendyBossPrevRef.current = { x: sm.x, y: sm.y };
        } else {
          frendyHostSegRef.current = null;
          frendyBossSmoothRef.current = null;
          frendyBossPrevRef.current = null;
          frendyBossWalkingRef.current = false;
        }
        /* v0.132 ЭПИЛОГ: сглаживание позиции АЛЬДЕРА между тиками хоста + кадры агентов.
           Направление: спрайты смотрят ВПРАВО — при движении влево флипаем. */
        const epiS = sess.frendy?.epi ?? null;
        /* v0.134: СКАЛЛЕР СТАРТУЕТ СО СТАРТОВОЙ ЯЧЕЙКИ — хост телепортирует фишку в момент
           запуска эпилога (engine). По первому кадру эпилога (новый startedAt) снапим
           отображение и локальную симуляцию хоста к авторитетной позиции: иначе Скаллер
           «плывёт» от старого места к стартовой ячейке, а камера ползёт за ней. */
        if (epiS && epiSpawnTsRef.current !== epiS.startedAt) {
          epiSpawnTsRef.current = epiS.startedAt;
          const epiHostId = sess.players.find((p) => p.isHost)?.id ?? '';
          const epiJp = sess.journeyPos?.[epiHostId];
          if (epiJp) {
            dispRef.current[epiHostId] = { x: epiJp.x, y: epiJp.y };
            snapCamRef.current = true; // камера мгновенно за Скаллер
            if (epiHostId === me && journeySelf.current) {
              const selfS = journeySelf.current;
              selfS.x = epiJp.x;
              selfS.y = epiJp.y;
              selfS.dir = undefined;
              selfS.moving = false;
              selfS.dirty = true; // синхронизировать новую позицию
              selfS.tp = false;
              selfS.pinside.clear(); // порталы вокруг точки — «уже внутри», чтобы не сработали сразу
              for (const q of (m.portals ?? [])) if (epiJp.x >= q.x && epiJp.x < q.x + q.w && epiJp.y >= q.y && epiJp.y < q.y + q.h) selfS.pinside.add(q.id);
            }
          }
          epiAlderSmoothRef.current = null; // Альдер — сразу со стартовой ячейки (без «подлёта»)
        }
        let agentsDraw: BoardDrawAgents | null = null;
        if (epiS) {
          /* v0.139: ОТКАТ v0.138 — прежняя экспонента (как было до этого): Альдер плавно
             догоняет позицию хоста, «идёт» — пока дистанция до цели больше 2.5 px. */
          const as = epiAlderSmoothRef.current ?? { x: epiS.alder.x, y: epiS.alder.y };
          as.x += (epiS.alder.x - as.x) * 0.22;
          as.y += (epiS.alder.y - as.y) * 0.22;
          epiAlderSmoothRef.current = as;
          const alderMoving = epiS.stage === 'walk' && Math.hypot(epiS.alder.x - as.x, epiS.alder.y - as.y) > 2.5;
          const alderImg = alderMoving ? agentFrame('alder', true, t) : agentFrame('alder', false, t, 0);
          if (alderMoving && epiS.alder.x < as.x - 2) alderFlipRef.current = true;
          if (alderMoving && epiS.alder.x > as.x + 2) alderFlipRef.current = false;
          const skPos = sess.journeyPos?.[sess.players.find((p) => p.isHost)?.id ?? ''] ?? null;
          const skDisp = skPos ? (dispRef.current[sess.players.find((p) => p.isHost)?.id ?? ''] ?? skPos) : null;
          const skMoving = skDisp && skPos ? Math.hypot(skPos.x - skDisp.x, skPos.y - skDisp.y) > 2.5 : false;
          const skImg = agentFrame('skaller', skMoving, t);
          /* v0.134 ФИКС: у СКАЛЛЕР спрайты смотрят ВЛЕВО (в отличие от Альдера) — флип был
             перепутан: при ходе влево она смотрела вправо и наоборот. Поменяли местами:
             влево — как есть (смотрит влево), вправо — флип (смотрит вправо). */
          if (skMoving && skPos && skDisp) {
            if (skPos.x < skDisp.x - 2) skallerFlipRef.current = false;
            if (skPos.x > skDisp.x + 2) skallerFlipRef.current = true;
          }
          agentsDraw = [];
          agentsDraw.push({ who: 'alder', x: as.x, y: as.y, img: alderImg, flip: alderFlipRef.current });
          if (skPos) agentsDraw.push({ who: 'skaller', x: skDisp!.x, y: skDisp!.y, img: skImg, flip: skallerFlipRef.current });
        } else {
          epiAlderSmoothRef.current = null;
        }
        /* v0.124: ТУМАН НЕОТКРЫТЫХ КАРТ-ПЛИТОК на карте мира (опция карты «скрывать не открытые»
           или FRENDY — чтобы не разглядеть микросхемы заранее). Открытой считается плитка, куда
           ДОШЁЛ хоть один игрок (по позициям фишек каждый кадр); однажды открытая — не гаснет.
           v0.153 ЧЕСТНЫЙ ТУМАН ВО FRENDY (заказчик: «если разведать все карты, то сразу видно
           кто где находится и действует, и где Френди — это не честно»): разведанное больше
           НЕ НАКАПЛИВАЕТСЯ — на карте мира видна ТОЛЬКО плитка, где стоит сам игрок,
           все остальные плитки чёрные. Подсматривать за чужими в реальном времени нельзя. */
        let hiddenTiles: string[] | null = null;
        if (m.tileGrid && (m.hideUnopenedTiles || isFrendy) && (viewMode === 'world' || peekMap)) {
          const tgF = m.tileGrid;
          if (isFrendy) {
            const myPtW = dispRef.current[me];
            const myTileW = myPtW ? tileAt(tgF, myPtW.x, myPtW.y) : null;
            hiddenTiles = tgF.tiles.map((t2) => t2.id).filter((id) => id !== myTileW?.id);
          } else {
            for (const tok of tokens) {
              const tt = tileAt(tgF, tok.x, tok.y);
              if (tt) visitedTilesRef.current.add(tt.id);
            }
            hiddenTiles = tgF.tiles.map((t2) => t2.id).filter((id) => !visitedTilesRef.current.has(id));
          }
        }
        /* v0.198: ЗАМОРОЗКА КАДРА ДОСКИ ВО ВРЕМЯ ЗАДАНИЯ (заказчик: кандидат «заморозка кадра
           доски во время задания» из backlog v0.194): пока окно задания открыто (эмулятор +
           задание), доска НЕ перерисовывается — канвас держит последний кадр, весь такт
           главного окна уходит эмулятору, игра в задании идёт заметно плавнее. После
           закрытия задания доска оживает сама. Опция «Заморозка кадра доски во время
           задания» в Опциях (по умолчанию ВКЛ). Не замораживаем во время кино-несения
           боссом/Френди (анимация должна идти).
           v0.199: В RUBG ЗАМОРОЗКИ НЕТ (заказчик: «в режиме RUBG надо убрать… надо краем
           глаза следить, что кто-то к тебе подходит на фоне») — taskWinFreezeRef true
           только для личного QUEST/Френди-задания и классики на моём ходу. */
        if (taskWinFreezeRef.current && (options.freezeBoardInTask ?? true) && !bossDragRef.current) {
          raf = requestAnimationFrame(loop);
          return;
        }
        drawBoard(ctx, m, {
          view: v, width: w, height: h,
          tileById: tileMapRef.current,
          captured: sess.captured, colorById,
          npcs: npcDrawList,
          currentCell: sess.phase === 'playing' && act && !(journeyMode && journeyFree) ? act.pos : null,
          showNumbers: options.showCellNumbers,
          shadows: options.entityShadows ?? false, // v0.197: тени под Френди/фишками/агентами/приставками — ВЫКЛ по умолчанию (переключатель в Опциях)
          hopVisible: (ci) => { const hc = m.cells[ci]; if (!hc || !hc.hopHide) return true; if (hc.hopRevealAll) return !!sess.hopSeen?.[ci]; return !!sess.hopSeenMe?.[me]?.[ci]; }, // v0.207: скрытые телепорты — видны только после обнаружения
          portalVisible: (q) => !q.hide || !!sess.portalSeen?.[q.id] || !!sess.portalSeenMe?.[me]?.[q.id], // v0.208: скрытые порталы — видны только после обнаружения
          tokens, time: t, hoverCell: null,
          mystery: mysteryRef.current,
          hush: hushRef.current,
          broken: sess.broken,
          brokenAt: brokenAtRef.current,
          bossDown: bossDownMerged,
          bossFx,
          bossCarry: bossCarryFxRef.current, // v0.65: босс несёт пойманную фишку (кино-захват)
          /* РЕЖИМ КОМНАТ: темнота за пределами текущей плитки-комнаты.
             ТУМАН ИССЛЕДОВАНИЯ: на карте мира (общий план/заглядывание) НЕОТКРЫТЫЕ
             плитки тоже скрыты темнотой — видны только посещённые комнаты.
             v0.53: туман ОБЩИЙ для команды (мои плитки + s.openPlates), а ХАБ-плитка
             видна на карте мира ВСЕГДА (m.hubPlate — туман её не скрывает).
             v0.153 ВО FRENDY — только СВОЯ плитка: на карте мира видна комната, где
             стоит сам игрок, остальные чёрные (хаб-исключение тоже отключено —
             подсмотреть, кто где и что делает, нельзя). */
          room: roomsOn && roomNumRef.current ? plateRectOf(m, roomNumRef.current) : null,
          visitedPlates: roomsMap && (viewMode === 'world' || peekMap)
            ? (isFrendy
              ? (() => { const myPtP = dispRef.current[me]; const pn = myPtP ? plateNumAt(m, myPtP.x, myPtP.y) : null; return pn ? [pn] : []; })()
              : [...new Set([...visitedPlatesRef.current, ...(sess.openPlates ?? [])])])
            : null,
          hubPlate: roomsMap && !isFrendy ? (m.hubPlate ?? null) : null,
          hiddenTiles, // v0.124: туман неоткрытых карт-плиток (карта мира/заглядывание)
          /* v0.55: снятые квестами стены — двери (стены с key) с них не рисуются */
          wallsRemoved: sess.wallsRemoved,
          /* v0.151: АКТИВНЫЙ ФОН «КАРТА B» — события «смена карты» (диалоги/квесты NPC,
             эпилог FRENDY); фон B рисуется там, где включён, у ВСЕХ игроков */
          bgB: sess.bgB,
          /* ПАТРУЛИРОВАНИЕ (v0.52): боссы и NPC с маршрутом рисуются в текущей точке —
             позиция считается формулой от синхронного старта партии (без сети) */
          patrolBase: sess.startedAt || 0,
          patrolNow: worldFreezeTs || Date.now(), // v0.57: пока идёт кат-сцена — время патруля стоит на момент заморозки (страховка для всех формульных путей)
          patrolFreeze,
          /* КАТ-СЦЕНА (v0.58 — заморозка в диалоге отменена): NPC, рядом с которым
             идёт кино, стоит — как и все остальные (время заморожено на момент старта);
             v0.55: читаем ЖИВЫЙ ref (state в замыкании rAF-цикла был устаревшим) */
          npcFreeze: worldFreezeTs
            ? Object.fromEntries((m.npcs ?? []).map((n) => [n.id, worldFreezeTs]))
            : undefined,
          npcPin,
          /* v0.123 FRENDY: предметы на поле + Френди (fxTs переводим из часов Date.now хоста в rAF-часы клиента) */
          frendyChips: sess.frendy?.chips ?? null,
          chipBounce: chipBounceRef.current, // v0.148: отскок «не влез в рюкзак» — прыгает сам предмет на земле
          /* v0.144 FRENDY: ПРИСТАВКИ вместо ячеек + арты картриджей */
          frendyMode: isFrendy,
          /* v0.154 FRENDY: стрелки-маршруты между ячейками в игре НЕ РИСУЮТСЯ — игрок
             ходит свободно (это не ретрополия), линии между приставками только путают.
             В редакторе карт план со стрелками остаётся (там они нужны автору). */
          noCellLinks: isFrendy,
          frendyConsoles: sess.frendyConsoles,
          taskCartImgs: frendyTaskArtRef.current.imgs,
          taskTitles: frendyTaskArtRef.current.titles,
          consoleImgs: frendyTaskArtRef.current.consoleImgs, // v0.145: фото приставок по региону
          agents: agentsDraw, // v0.132: Альдер и Скаллер в эпилоге
          /* v0.134 ЭПИЛОГ: «место преступления очищено» — все ячейки скрыты, кроме печи
             (на ней лежит вся сцена с агентами); стрелки/номера/флаг/боссы/NPC тоже скрыты */
          keepCellOnly: sess.phase === 'epilogue'
            ? (() => { const fi = m.cells.findIndex((c) => c.type === 'furnace'); return fi >= 0 ? fi : null; })()
            : null,
          frendyBoss: sess.frendy?.boss
            ? {
                x: frendyBossSmoothRef.current?.x ?? sess.frendy.boss.x,
                y: frendyBossSmoothRef.current?.y ?? sess.frendy.boss.y,
                fx: sess.frendy.boss.fx,
                fxTs: sess.frendy.boss.fxTs ? t - (Date.now() - sess.frendy.boss.fxTs) : undefined,
                targetId: sess.frendy.boss.targetId,
                walking: frendyBossWalkingRef.current, // v0.136: спрайт ходьбы/стойки
                flip: frendyBossFlipRef.current,       // v0.136: разворот по направлению движения
              }
            /* v0.197: ФРЕНДИ-НОСИЛЬЩИК — пока идёт несение пойманного (bossCarryFxRef['frendy'],
               заполняется в rAF той же математикой, что у боссов), рисуем ЛОКАЛЬНЫЙ спрайт
               Френди в текущей точке пути (на хосте он уже растворился, sess.frendy.boss = null):
               идёт циклом ходьбы, разворот — по ходу несения */
            : bossCarryFxRef.current['frendy']
              ? {
                  x: bossCarryFxRef.current['frendy'].x,
                  y: bossCarryFxRef.current['frendy'].y,
                  walking: true,
                  flip: frendyDragFlipRef.current,
                }
            : null,
        });

        /* RUBG: оверлей поверх поля — безопасная зона, самолёт, маркеры игры, радиус атаки,
           ВСКРЫТЫЕ и ЗАКЛИНИВШИЕ (для меня) ящики и ЛЕТЯЩИЕ ПУЛИ выстрелов */
        if (isRubg) {
          const openedBoxes: { x: number; y: number; w: number; h: number }[] = [];
          const bannedBoxes: { x: number; y: number; w: number; h: number }[] = [];
          const myBans = sess.rubg?.boxBan?.[me] ?? [];
          for (const li of sess.rubg?.looted ?? []) {
            const lc = m.cells[li];
            if (!lc || lc.type !== 'loot') continue;
            const lr = cellRectOf(m, li);
            if (lr) openedBoxes.push(lr);
          }
          for (const bi of myBans) {
            if ((sess.rubg?.looted ?? []).includes(bi)) continue;
            const bc = m.cells[bi];
            if (!bc || bc.type !== 'loot') continue;
            const br = cellRectOf(m, bi);
            if (br) bannedBoxes.push(br);
          }
          const flyShots: { sx: number; sy: number; tx: number; ty: number; kind: string; ts: number }[] = [];
          for (const sh of sess.rubg?.shots ?? []) {
            const fp = sess.journeyPos?.[sh.from], tp = sess.journeyPos?.[sh.to];
            if (!fp || !tp) continue;
            flyShots.push({ sx: fp.x, sy: fp.y, tx: tp.x, ty: tp.y, kind: sh.kind, ts: sh.ts });
          }
          drawRubgOverlay(ctx, {
            view: v, width: w, height: h, time: t,
            mapW: m.mw ?? m.cols * CELL, mapH: m.mh ?? m.rows * CELL,
            zone: sess.rubg?.zone ?? null,
            plane: sess.rubg?.plane ?? null,
            bars: rubgBars,
            aim: aimRadiusRef.current,
            opened: openedBoxes,
            banned: bannedBoxes,
            shots: flyShots,
          });
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [viewMode, peekMap, worldZoom, me, options.showCellNumbers, options.followZoom, options.entityShadows, options.freezeBoardInTask]);

  const tileMapRef = useRef(new Map<string, never>());
  useEffect(() => {
    tileMapRef.current = new Map(useApp.getState().tiles.map((t) => [t.id, t])) as never;
  }, [st.tiles]);

  /* ---------- БЕЗ КАРТЫ: автопилот хоста ----------
     Победа в матче → окно «играть дальше» подтверждается само; все матчи сыграны →
     после анимаций партия завершается победой (maplessFinish). */
  const maplessAutoRef = useRef('');
  const maplessFxGate = !!(s?.fxs ?? []).some((f) => f.gate);
  useEffect(() => {
    if (!isMapless || !room?.isHost || !s || !me || s.phase !== 'playing') return;
    if (s.awaitPost && !maplessFxGate) {
      dispatch({ t: 'postChoice', id: me, choice: 'continue' });
      return;
    }
    if (s.mapless?.over && !s.challenge && !s.pendingCard && !s.quiz && !s.awaitPost && !maplessFxGate) {
      const key = `over-${s.mapless.done}`;
      if (maplessAutoRef.current !== key) {
        maplessAutoRef.current = key;
        dispatch({ t: 'maplessFinish', id: me });
      }
    }
  }, [isMapless, room?.isHost, s, me, maplessFxGate]);

  /* ---------- RUBG: тик хоста (~1 с) — фазы зоны, урон, форс-высадка ----------
     v0.140: БЕЗ s в зависимостях — раньше интервал ПЕРЕСОЗДАВАЛСЯ на каждом journeyMove (~6/с,
     пока кто-то бежит) и тик ГОЛОДАЛ: зона замерала, пока движутся фишки. Эталон — epiTick ниже. */
  useEffect(() => {
    if (!isRubg || !room?.isHost || !s) return;
    if (s.phase !== 'playing' && s.phase !== 'rollOff') return;
    const t = setInterval(() => dispatch({ t: 'rubgTick', id: me }), 1000);
    return () => clearInterval(t);
  }, [isRubg, room?.isHost, me, s?.phase]);

  /* ---------- v0.123 FRENDY: тик хоста (~0.4 с) — ИИ Френди (охота/удары/поимка) и подбор микросхем ----------
     v0.125: во время интро-катсцены ИИ ЗАМОРОЖЕН (мир стоит, фраз охоты нет — раньше просыпался
     на 25-й секунде и говорил поверх зависшей катсцены)
     v0.140 ГЛАВНАЯ ПОЧИНКА ЯРОСТИ: из зависимостей УБРАН s — раньше интервал ПЕРЕСОЗДАВАЛСЯ на
     КАЖДОМ обновлении состояния (journeyMove бегущей фишки шлёт ~6 событий/с) и тик 400 мс НЕ ДОТИКАЛ:
     Френди СТОЯЛ, пока фишка бежала («герой просто убегает, а Френди стоит» — заказчик).
     Базовая пассивность (движение только к стоящей цели) теперь ЯВНО в движке (frendyTickDo). */
  useEffect(() => {
    if (!isFrendy || !room?.isHost || !s || frendyIntro) return;
    if (s.phase !== 'playing') return;
    const t = setInterval(() => dispatch({ t: 'frendyTick', id: me }), 400);
    return () => clearInterval(t);
  }, [isFrendy, room?.isHost, me, s?.phase, frendyIntro]);

  /* ---------- v0.140/v0.141: «Я ЗАНЯТ» — пока открыт ИНВЕНТАРЬ или ОКНО ПЕЧИ, клиент шлёт пульс каждые 2.5 с.
     Хост считает занятость свежей (FRENDY_UIBUSY_MS), Френди наказывает копающихся в рюкзаке
     (переключается на них и телепортируется с атакой — логика в движке, в помощи НЕ описана). ---------- */
  useEffect(() => {
    if (!isFrendy || !me || (!invOpen && !furnOpen && !consoleOpen) || s?.phase !== 'playing') return;
    dispatch({ t: 'frendyBusy', id: me, on: true });
    const hb = setInterval(() => dispatch({ t: 'frendyBusy', id: me, on: true }), 2500);
    return () => { clearInterval(hb); dispatch({ t: 'frendyBusy', id: me, on: false }); };
  }, [isFrendy, me, invOpen, furnOpen, consoleOpen, s?.phase]);

  /* ---------- v0.132 ЭПИЛОГ: тик хоста (~0.4 с) — АЛЬДЕР сам шагает к печи ---------- */
  useEffect(() => {
    if (!isFrendy || !room?.isHost || !s) return;
    if (s.phase !== 'epilogue') return;
    const t = setInterval(() => dispatch({ t: 'epiTick', id: me }), 400);
    return () => clearInterval(t);
  }, [isFrendy, room?.isHost, me, s?.phase]);

  /* ---------- v0.123 FRENDY: фразочка начала охоты — СЛЫШАТ ВСЕ (лог уже общий; тут крик + озвучка) ----------
     v0.125: во время интро-катсцены молчим (ts не запоминаем — фраза прозвучит после катсцены) */
  const frendyPhrase = s?.frendy?.phrase;
  useEffect(() => {
    if (!frendyPhrase || frendyPhrase.ts === lastPhraseTsRef.current || frendyIntro) return;
    lastPhraseTsRef.current = frendyPhrase.ts;
    const text = FRENDY_PHRASES[frendyPhrase.n % FRENDY_PHRASES.length] ?? '';
    setFrendyShout({ text, ts: Date.now() });
    /* v0.196: запись заказчика «появление» вместо старого гула пробуждения (заказчик: «при появлении
       френди иногда играется старый звук телепорта… не везде выставил звук телепорта»). Пробуждение —
       это и есть появление: Френди возникает прямо у фишки цели (engine ставит boss на её позицию),
       поэтому звучит «телепорт появление», как на УЛЬТРА-телепорте и телепорте к копающемуся (v0.195). */
    sfx.frendyTpIn();
    const url = frendyPhraseVoice(frendyPhrase.n); // v0.124: явное имя файла — frendy-N.mp3 (порядок = FRENDY_PHRASES)
    let noVoice = false;
    try {
      if (url) {
        /* v0.133: громкость — из Опций «Голос Френди» (0–150%), больше не привязана к «Эффектам интерфейса» */
        const a = makeFrendyAudio(url);
        if (a) {
          /* v0.131: записи заказчика финальные (смех вшит в каждую фразу) — играем 1:1, без питч-сдвига и смеха после фразы (laugh-0/1 удалены) */
          void a.play().catch(() => { noVoice = true; });
        } else noVoice = true;
      } else noVoice = true;
    } catch { noVoice = true; }
    if (noVoice && 'speechSynthesis' in window) {
      try {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'ru-RU';
        u.pitch = 0.55;
        u.rate = 0.9;
        u.volume = Math.min(1, frendyVol()); // v0.133: тоже громкость Френди
        window.speechSynthesis.speak(u);
      } catch { /* нет голоса — фраза остаётся в крике и логе */ }
    }
    const t = window.setTimeout(() => setFrendyShout(null), 6500); // v0.131: фразы заказчика длиннее старых (до ~9 с) — плашка держится дольше
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frendyPhrase?.ts, frendyIntro]);

  /* ---------- v0.124 FRENDY: ИНТРО-КАТСЦЕНА в начале раунда — когда у карты НЕТ своих кат-сцен «старт»:
     появление Френди + фраза («Добро пожаловать в мой мир…»), потом Френди исчезает — конец. Один раз на партию. */
  const started = s?.startedAt ?? 0;
  useEffect(() => {
    if (!isFrendy || !started || !map) return;
    if (s?.phase !== 'playing') return;
    const key = `${s?.code ?? ''}|${started}`;
    if (introShownRef.current === key) return;
    if ((map.cutscenes ?? []).some((c) => c.trigger === 'start' && (c.pts ?? []).length >= 1)) return; // у карты своё кино
    introShownRef.current = key;
    setFrendyIntro(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFrendy, started, s?.phase, s?.code, map]);

  /* ---------- v0.124: ТИТРЫ в конце партии (ЛЮБОЙ режим) + во FRENDY перед ними — победная катсцена
     (печь + кто положил последнюю микросхему + Френди сгорает). Показ: phase === 'over'.
     Информация титров локальная — на сайт не уходит и после показа не нужна.
     v0.132 ЭПИЛОГ: после разговора агентов фаза снова 'over' — титры НЕ открываются второй раз
     (guard по frendy.epi), показывается финальная панель ПОБЕДЫ.
     v0.142: при ПОЛНОМ ПРОИГРЫШЕ во FRENDY (погибли все) титров БОЛЬШЕ НЕТ — сразу финальное
     окно «КОШМАР ПОБЕДИЛ» с кнопками «Заново» и «В меню» (игроки проигрывают часто). */
  const over = s?.phase === 'over';
  const frendyLost = isFrendy && !!s?.frendy && !s.frendy.won; // все погибли — кошмар победил
  useEffect(() => {
    if (!over || !s || !map) return;
    if (s.frendy?.epi) return; // v0.132: эпилог уже был/идёт — повторных титров нет
    if (frendyLost) return; // v0.142: титры при полном проигрыше не показываем — сразу финальное окно
    setCreditsOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [over]);
  /* v0.132 ЭПИЛОГ: у кого титры ещё открыты, когда хост запустил эпилог, — закрываем принудительно,
     чтобы ВСЕ увидели сцену с агентами (EndCredits при размонтировании гасит свои звуки сам). */
  useEffect(() => {
    if (epiMode && creditsOpen) setCreditsOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epiMode]);
  /* ---------- v0.134 ФИНАЛ «СЕКРЕТНЫЕ МАТЕРИАЛЫ»: разговор кончился — тёмный экран ----------
     У ВСЕХ синхронно (стадия 'done' живёт в сессии): «машинка» печатает «executive producer
     SERGIO ENERGO», в левом углу «to be continued...», затем мгновенные титры как в сериале,
     затем СТИНГЕР — и только потом финальная панель ПОБЕДЫ (конец игры). */
  const [xfOpen, setXfOpen] = useState(false);
  const xfDoneRef = useRef(false);
  /* v0.142: «Заново» (restartGame) — фаза вернулась из 'over' в игру: гасим ЛОКАЛЬНЫЕ
     оверлеи конца партии (титры/финал «Тайные материалы»), иначе у клиентов они зависнут
     поверх новой партии; xfDoneRef сбрасываем — победный финал в новой партии покажется снова. */
  const phaseLive = s?.phase;
  useEffect(() => {
    if (phaseLive !== 'playing' && phaseLive !== 'rollOff') return;
    if (creditsOpen) setCreditsOpen(false);
    if (xfOpen) setXfOpen(false);
    xfDoneRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phaseLive]);
  const epiDone = !!s?.frendy?.epi && s.frendy.epi.stage === 'done';
  useEffect(() => {
    if (s?.phase !== 'over' || !s.frendy?.won || !epiDone) return;
    if (xfDoneRef.current) return; // один раз за партию
    xfDoneRef.current = true;
    setXfOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.phase, epiDone]);

  /* ---------- v0.123 FRENDY: звуки атаки/поимки + красная вспышка, если цель — я ---------- */
  /* v0.142: ЗАКРЫВАЕМ ИНВЕНТАРЬ И ПЕЧЬ у пойманного: если Френди ПОЙМАЛ игрока, пока тот
     копался в рюкзаке или у печи, и утащил на задание — окна не должны висеть поверх задания */
  const frendyCatchClose = () => { setInvOpen(false); setFurnOpen(false); setConsoleOpen(false); };
  const frendyBossFxTs = s?.frendy?.boss?.fxTs;
  useEffect(() => {
    const b = s?.frendy?.boss;
    if (!b?.fxTs || b.fxTs === lastBossFxTsRef.current) return;
    lastBossFxTsRef.current = b.fxTs;
    if (b.fx === 'attack') { sfx.frendyHit(); if (b.targetId === me) setFrendyFlash(Date.now()); }
    else if (b.fx === 'catch') { sfx.frendyCatch(); if (b.targetId === me) { setFrendyFlash(Date.now()); frendyCatchClose(); frendyTpSnapRef.current = 1; } }
    else if (b.fx === 'repair') sfx.frendyRepair(); // v0.130: вставил картридж — ячейка починена
    else if (b.fx === 'tp') sfx.frendyTpIn(); // v0.195: ФРЕНДИ ТЕЛЕПОРТИРОВАЛСЯ — «появление» (запись заказчика)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frendyBossFxTs]);
  /* ---------- v0.130 FRENDY: fx УРОВНЯ СОСТОЯНИЯ (поимка/ремонт) — босс в этот тик растворяется,
     и boss.fxTs клиенты не видели ВООБЩЕ (звук поимки и вспышка были мёртвым кодом). Теперь
     fx живёт в s.frendy.fx — как фразочка: и поимка (звук + вспышка жертве), и ремонт ячейки.
     v0.142: у ПОЙМАННОГО закрываются инвентарь и окно печи (его утащили на задание). */
  const frendyStateFxTs = s?.frendy?.fx?.ts;
  useEffect(() => {
    const fx = s?.frendy?.fx;
    if (!fx?.ts || fx.ts === lastFrendyFxTsRef.current) return;
    lastFrendyFxTsRef.current = fx.ts;
    if (fx.kind === 'catch') { sfx.frendyCatch(); if (fx.who === me) { setFrendyFlash(Date.now()); frendyCatchClose(); frendyTpSnapRef.current = 1; } }
    else if (fx.kind === 'repair') sfx.frendyRepair();
    else if (fx.kind === 'vanish') sfx.frendyTpOut(); // v0.195: ФРЕНДИ растворился — «исчезновение» (запись заказчика)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frendyStateFxTs]);

  /* ---------- RUBG: локальный таймер мини-игры «карман» — время вышло → провал ---------- */
  useEffect(() => {
    if (!myStealing || !s) return;
    const msLeft = myStealing.startedAt + myStealing.dur * 1000 - Date.now();
    if (msLeft <= 0) {
      dispatch({ t: 'rubgStealFail', id: me, victimId: myStealing.victim });
      return;
    }
    const t = setTimeout(() => dispatch({ t: 'rubgStealFail', id: me, victimId: myStealing.victim }), msLeft + 150);
    return () => clearTimeout(t);
  }, [myStealing?.victim, myStealing?.startedAt, myStealing?.dur, myStealing, me]);

  /* ---------- RUBG: мини-игра «карман» — сетка 10×10, старт от ВЫХОДА 🚪 ----------
     Отпустил кнопку — таймер и карман: WASD/стрелки/джой/стрелки НА ЭКРАНЕ нащупывай
     предметы (МЫШЬЮ клетку выбрать НЕЛЬЗЯ), встав на нужный — «ЗАХВАТИТЬ ПРЕДМЕТ»,
     донеси его до ВЫХОДА — «СВОРОВАТЬ». Мгновенно украсть нельзя: добычу нужно ДОНЕСТИ. */
  const POCKET_COLS = 10;
  const POCKET_CELLS = 100; // 10×10 клеток — карман, предметы разбросаны случайно
  const POCKET_EXIT = 0;    // клетка ВЫХОДА (левый верхний угол) — старт и точка сдачи добычи
  const [pocketCur, setPocketCur] = useState(0);
  const [pocketHeld, setPocketHeld] = useState<RubgItem | null>(null); // предмет В РУКЕ (несём к выходу)
  /* предметы в кармане жертвы: только ОБЩИЙ инвентарь (пояс НЕ воруется) */
  const pocketItems = (() => {
    if (!myStealing || !s) return [] as RubgItem[];
    const v = s.players.find((x) => x.id === myStealing.victim);
    return (v?.items ?? []).filter((x) => !x.belt);
  })();
  /* РАСКЛАДКА кармана: предметы по случайным клеткам (ВЫХОД всегда свободен).
     Фиксируется на сессию кражи (по victim+startedAt) — не «прыгает» на каждом тике. */
  const pocketLayout = useMemo(() => {
    const m0 = new Map<number, RubgItem>();
    if (!myStealing) return m0;
    const free: number[] = [];
    for (let i = 0; i < POCKET_CELLS; i++) if (i !== POCKET_EXIT) free.push(i);
    for (let i = free.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [free[i], free[j]] = [free[j], free[i]]; }
    pocketItems.forEach((it, k) => { if (k < free.length) m0.set(free[k], it); });
    return m0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myStealing?.victim, myStealing?.startedAt]);
  const pocketCurRef = useRef(0);
  useEffect(() => { pocketCurRef.current = pocketCur; }, [pocketCur]);
  const pocketLayoutRef = useRef(pocketLayout);
  useEffect(() => { pocketLayoutRef.current = pocketLayout; }, [pocketLayout]);
  const pocketHeldRef = useRef<RubgItem | null>(null);
  useEffect(() => { pocketHeldRef.current = pocketHeld; }, [pocketHeld]);
  /* новая сессия кражи: курсор — на ВЫХОДЕ, рука пустая */
  useEffect(() => {
    setPocketCur(POCKET_EXIT);
    setPocketHeld(null);
  }, [myStealing?.victim, myStealing?.startedAt]);
  /* контекстное действие: стоишь на предмете — ЗАХВАТИТЬ; с предметом на ВЫХОДЕ — СВОРОВАТЬ */
  const pocketAct = (victimId: string) => {
    const held = pocketHeldRef.current;
    if (held) {
      if (pocketCurRef.current === POCKET_EXIT) {
        dispatch({ t: 'rubgStealPick', id: me, victimId, itemId: held.id });
        setPocketHeld(null);
      }
      return;
    }
    const it = pocketLayoutRef.current.get(pocketCurRef.current);
    if (it) setPocketHeld(it); // предмет в руке — теперь донеси его до ВЫХОДА
  };
  useEffect(() => {
    if (!myStealing) return;
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const last = POCKET_CELLS - 1;
      if (['arrowup', 'w'].includes(k)) { e.preventDefault(); setPocketCur((c) => Math.max(0, c - POCKET_COLS)); }
      else if (['arrowdown', 's'].includes(k)) { e.preventDefault(); setPocketCur((c) => Math.min(last, c + POCKET_COLS)); }
      else if (['arrowleft', 'a'].includes(k)) { e.preventDefault(); setPocketCur((c) => Math.max(0, c - 1)); }
      else if (['arrowright', 'd'].includes(k)) { e.preventDefault(); setPocketCur((c) => Math.min(POCKET_CELLS - 1, c + 1)); }
      else if (['enter', ' ', 'e'].includes(k)) {
        e.preventDefault();
        pocketAct(myStealing.victim);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [!!myStealing, myStealing?.victim, me]);
  /* ДЖОЙСТИК в кармане: крестовина/стик двигают РУКУ (край-триггер: одно нажатие — один шаг).
     Фишка на фоне при этом НЕ двигается (pocketBlockRef отключает ходьбу). */
  const pocketPadPrev = useRef<Set<TokenDir>>(new Set());
  useEffect(() => {
    if (!myStealing) { pocketPadPrev.current.clear(); return; }
    const iv = window.setInterval(() => {
      const prefs = loadEmuPrefs();
      const dirs = new Set<TokenDir>();
      if (prefs.gamepad !== false) {
        for (const gp of listGamepads()) {
          const addBtn = (idx: number | undefined, d: TokenDir) => {
            if (idx === undefined || idx < 0 || idx > 17) return;
            if (gp.buttons[idx]?.pressed) dirs.add(d);
          };
          addBtn(12, 'up'); addBtn(13, 'down'); addBtn(14, 'left'); addBtn(15, 'right');
          addBtn(prefs.gpad?.UP, 'up'); addBtn(prefs.gpad?.DOWN, 'down');
          addBtn(prefs.gpad?.LEFT, 'left'); addBtn(prefs.gpad?.RIGHT, 'right');
          addBtn(prefs.segaPad?.UP, 'up'); addBtn(prefs.segaPad?.DOWN, 'down');
          addBtn(prefs.segaPad?.LEFT, 'left'); addBtn(prefs.segaPad?.RIGHT, 'right');
          const ax = gp.axes[0] ?? 0, ay = gp.axes[1] ?? 0;
          if (ax < -0.45) dirs.add('left');
          if (ax > 0.45) dirs.add('right');
          if (ay < -0.45) dirs.add('up');
          if (ay > 0.45) dirs.add('down');
        }
      }
      /* край-триггер: только НОВЫЕ направления двигают руку — удержание не «бежит» */
      const last = POCKET_CELLS - 1;
      for (const d of dirs) {
        if (pocketPadPrev.current.has(d)) continue;
        if (d === 'up') setPocketCur((c) => Math.max(0, c - POCKET_COLS));
        else if (d === 'down') setPocketCur((c) => Math.min(last, c + POCKET_COLS));
        else if (d === 'left') setPocketCur((c) => Math.max(0, c - 1));
        else if (d === 'right') setPocketCur((c) => Math.min(last, c + 1));
      }
      pocketPadPrev.current = dirs;
    }, 66);
    return () => { clearInterval(iv); pocketPadPrev.current.clear(); };
  }, [!!myStealing]);

  /* ---------- RUBG: воровство — КЛИК по карте воровства открывает «карман», ----------
     удержание «НАЧАТЬ ВОРОВСТВО» заряжает время (окантовка-часы), отпускание —
     запускает таймер и раскрывает предметы в клетках. */
  const [stealOpen, setStealOpen] = useState(false);      // открыт «карман» (фаза заряда)
  const [stealVictim, setStealVictim] = useState<string | null>(null);
  const [stealSent, setStealSent] = useState(false);      // отпустил кнопку — ждём подтверждение хоста
  const [stealCharging, setStealCharging] = useState(false); // держим кнопку
  const [stealHoldMs, setStealHoldMs] = useState(0);      // сколько держим (для часов-окантовки)
  const stealHoldRef = useRef(0);
  /* ближайший играющий в радиусе кражи */
  const nearestStealTarget = (): string | null => {
    const sNow = useApp.getState().session;
    if (!sNow || !me) return null;
    const mp = sNow.journeyPos?.[me];
    if (!mp) return null;
    const range = RUBG_STEAL_RANGE * CELL;
    let best: string | null = null; let bestD = range;
    for (const [pid] of Object.entries(sNow.rubg?.jobs ?? {})) {
      if (pid === me) continue;
      const jp = sNow.journeyPos?.[pid];
      if (!jp) continue;
      const d2 = Math.hypot(jp.x - mp.x, jp.y - mp.y);
      if (d2 <= range && d2 < bestD) { bestD = d2; best = pid; }
    }
    return best;
  };
  const stealOpenFlow = () => {
    const best = nearestStealTarget();
    if (!best) {
      useApp.getState().toast('Подойдите ВПЛОТНУЮ к игроку, который играет задание', 'err');
      return;
    }
    setStealVictim(best);
    setStealSent(false);
    setStealHoldMs(0);
    setStealCharging(false);
    setStealOpen(true);
  };
  const stealHoldOn = () => {
    if (stealHoldRef.current) return;
    stealHoldRef.current = Date.now();
    setStealCharging(true);
    setStealHoldMs(0);
  };
  const stealHoldOff = () => {
    if (!stealHoldRef.current) return;
    const holdMs = Date.now() - stealHoldRef.current;
    stealHoldRef.current = 0;
    setStealCharging(false);
    setStealHoldMs(holdMs);
    if (!stealVictim) return;
    setStealSent(true);
    dispatch({ t: 'rubgStealStart', id: me, victimId: stealVictim, holdMs });
  };
  /* тик заряда: окантовка-часы наполняется, пока держим кнопку (кап 8 с — как в движке) */
  useEffect(() => {
    if (!stealCharging) return;
    const iv = setInterval(() => setStealHoldMs(stealHoldRef.current ? Date.now() - stealHoldRef.current : 0), 80);
    return () => clearInterval(iv);
  }, [stealCharging]);
  /* отпустили кнопку — три сценария:
     (а) хост подтвердил старт (myStealing) → воровство идёт; когда ЗАВЕРШИЛОСЬ (запись
         исчезла: успех — предмет уже у нас, или провал) окно закрывается МОЛЧА; если в
         инвентаре появился новый предмет — тост «Предмет сворован»;
     (б) хост НЕ подтвердил (жертва ушла/у неё уже воруют) → через 0.9 с сообщение о провале;
     РАНЬше после УСПЕШНОЙ кражи вылезало «Кража не началась» — исправлено. */
  const stealStartedRef = useRef(false);
  const stealSnapRef = useRef<string[]>([]);
  useEffect(() => {
    if (myStealing) {
      if (!stealStartedRef.current) {
        stealStartedRef.current = true;
        stealSnapRef.current = (useApp.getState().session?.players.find((x) => x.id === me)?.items ?? []).map((x) => x.id);
      }
      return;
    }
    if (!stealSent) return;
    if (stealStartedRef.current) {
      stealStartedRef.current = false;
      setStealOpen(false);
      setStealSent(false);
      const nowIds = (useApp.getState().session?.players.find((x) => x.id === me)?.items ?? []).map((x) => x.id);
      if (nowIds.some((id) => !stealSnapRef.current.includes(id))) {
        useApp.getState().toast('🤏 Предмет СВОРОВАН — он у тебя в инвентаре или на поясе', 'ok');
      }
      return;
    }
    const t = setTimeout(() => {
      setStealOpen(false);
      setStealSent(false);
      useApp.getState().toast('Кража не началась — жертва ушла или у неё уже воруют', 'err');
    }, 900);
    return () => clearTimeout(t);
  }, [stealSent, myStealing]);
  /* кража завершилась (успех/провал) — окно закрывается само */
  useEffect(() => {
    if (!myStealing && !stealSent) setStealOpen(false);
  }, [myStealing, stealSent]);

  /* ---------- RUBG: «во весь экран» для ЛИЧНОГО задания (отдельный враппер эмулятора) ---------- */
  const rubgEmuWrapRef = useRef<HTMLDivElement>(null);
  const rubgToggleFs = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else {
      rubgEmuWrapRef.current?.requestFullscreen().catch(() => useApp.getState().toast('Браузер запретил полный экран', 'err'));
    }
  };

  if (!s || !map || !room) {
    return (
      <div className="h-full crt-grid-bg flex items-center justify-center">
        <div className="text-center">
          <div className="font-pixel text-[10px] text-dim blink-hard mb-4">НЕТ АКТИВНОЙ ПАРТИИ</div>
          <PxBtn onClick={() => st.setScreen('menu')}>В меню</PxBtn>
        </div>
      </div>
    );
  }

  const info = ch ? spentInfo(ch, Date.now()) : null;
  // остаток выбранного ресурса ПРЯМО СЕЙЧАС (с учётом потраченного в этом задании —
  // хранящиеся secLeft/triesLeft списываются только в конце, поэтому считаем сами)
  const remainingNow = !ch ? 0
    : ch.mode === 'time'
      ? Math.max(0, (mePlayer?.secLeft ?? 0) - (info?.ms ?? 0) / 1000)
      : Math.max(0, (mePlayer?.triesLeft ?? 0) - (info?.loads ?? 0));
  // пропуск: обычно после 5 потраченных (при «Штраф ×2» — после 10); при «низком старте» — только на нуле
  const naturalCanSkip = !!ch && !!info && (ch.lowStart ? remainingNow <= 0 : info.units >= skipNeed);
  // «Пропустить · 5» (заплатить ровно 5 авансом) доступен, только пока потрачено МЕНЬШЕ 5.
  // Когда потрачено 5+ — игрок обязан пользоваться кнопкой «Пропустить» (спишет фактическую цену).
  const instantSkipAllowed = !!ch && !!info && (ch.lowStart ? remainingNow <= 0 : info.units < skipNeed);
  // перезапуск требует ресурс: на нуле задание непроходимо — остаётся только «Пропустить»
  // (в HP/монетном режиме перезапуски бесплатны — перезапускать можно всегда)
  const canReload = !!ch && !!info && (ch.mode === 'hp' || ch.mode === 'coins' ? true : remainingNow > 0);
  const owner = ch ? s.captured[ch.cellIdx] : undefined;
  // свой ход, фишка стоит, кубики не брошены — можно осматривать карту перетаскиванием
  // v0.195: пока ОТКРЫТО ОКНО ЗАДАНИЯ (личное QUEST/БОГАЧ/FRENDY или RUBG — в нём крутится
  // эмулятор), осмотр и ЗУМ КАРТЫ с джойстика (L1/L2) выключены: заказчик — «когда выполняешь
  // задание, приближать и отдалять экран не надо» (зум дёргал доску в фоне под окном).
  // Классика уже исключена (!ch). «Карта мира»/peekMap не тронуты — их открывают сознательно.
  const taskWinOpen = (myQJob !== undefined && !!myQTask) || (myJob !== undefined && !!myRubgTask);
  const canLookAround = !!s && !!mePlayer && myTurn && s.phase === 'playing' && !s.moving && !ch && !taskWinOpen && !s.pendingCard && !s.quiz && !s.awaitPost && viewMode === 'follow' && !peekMap;

  /* ---------- v0.195: БЫСТРАЯ ЗАГРУЗКА/СОХРАНЕНИЕ В ИГРЕ СНЯТЫ ЦЕЛИКОМ ----------
     (заказчик: «вообще ничего не пиши и не загружай и не сохраняй по нажатию на L1/L2
     на джое во время игры, и во время выполнения задания — когда запущен эмулятор;
     быстрая загрузка/сохранение должны действовать ТОЛЬКО в редакторе сохранений»).
     В игровом экране глобальные клавиши/кнопки F5/F6/джой-слоты ПУСТЫЕ: ни действий,
     ни тостов — раньше F6 перезапускал задание и дразнил тостами. Хуки остались
     ТОЛЬКО в «Запуске эмулятора» (EmulatorLauncher). Кнопка «Перезапуск» в окнах
     заданий работает как была — это КНОПКА, а не глобальная клавиша; подписи
     «⚡F6» с кнопок сняты (quickKeyLbl пуст), чтобы не обещать мёртвую клавишу. */
  const quickKeyLbl = '';

  /* ---------- v0.171: ЗУМ КАРТЫ С ДЖОЙСТИКА — L1 приблизить / L2 отдалить (переназначается) ----------
     Работает в «Карте мира»/«Глянуть карту мира» (общий план) и при осмотре поля со своей
     фишки — как колесо мыши. Клавиши по умолчанию: «+» приблизить, «-» отдалить.
     Удержание — зум продолжает шагать (~6 шагов/с), как автоповтор клавиатуры. */
  const zoomCtxRef = useRef({ world: false, canLook: false });
  zoomCtxRef.current = { world: viewMode === 'world' || !!peekMap, canLook: canLookAround };
  const zoomApplyRef = useRef<(f: number) => void>(() => undefined);
  zoomApplyRef.current = (f: number) => {
    if (zoomCtxRef.current.world) setWorldZoom((z) => Math.min(4, Math.max(0.3, z * f)));
    else if (zoomCtxRef.current.canLook) lookZoomRef.current = Math.min(2.5, Math.max(0.5, lookZoomRef.current * f));
  };
  useEffect(() => {
    const held = (gp: Gamepad, idx: number): boolean => { const b = gp.buttons[idx]; return !!b && (b.pressed || b.value > 0.5); };
    const prev = { in: false, out: false, tin: 0, tout: 0 };
    const iv = window.setInterval(() => {
      const prefs = loadEmuPrefs();
      const gp = listGamepads()[0];
      if (!gp) { prev.in = false; prev.out = false; return; }
      const now = performance.now();
      const inNow = held(gp, prefs.zoomInPad ?? ZOOMIN_PAD_DEFAULT);
      const outNow = held(gp, prefs.zoomOutPad ?? ZOOMOUT_PAD_DEFAULT);
      if (inNow && (!prev.in || now - prev.tin > 170)) { zoomApplyRef.current(1.16); prev.tin = now; }
      if (outNow && (!prev.out || now - prev.tout > 170)) { zoomApplyRef.current(1 / 1.16); prev.tout = now; }
      prev.in = inNow; prev.out = outNow;
    }, 50);
    const onKey = (e: KeyboardEvent) => {
      const prefs = loadEmuPrefs();
      const k = (e.key ?? '').toLowerCase();
      const inK = (prefs.zoomInKey ?? ZOOMIN_KEY_DEFAULT).toLowerCase();
      const outK = (prefs.zoomOutKey ?? ZOOMOUT_KEY_DEFAULT).toLowerCase();
      if (!k || (k !== inK && k !== outK)) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      e.preventDefault();
      zoomApplyRef.current(k === inK ? 1.16 : 1 / 1.16);
    };
    window.addEventListener('keydown', onKey);
    return () => { window.clearInterval(iv); window.removeEventListener('keydown', onKey); };
  }, []);

  /* ---------- v0.108: ТАЙМЕР ЗАДАНИЯ (пакость редактора «Таймер М:СС») ----------
     Лимит времени на выполнение ставит АВТОР в редакторе заданий (в донате и при замене
     задания таймер недоступен). Тикает локально у каждого игрока и только пока эмулятор
     не на паузе; заново — при каждом (пере)запуске задания (в т.ч. быстрой загрузкой F6).
     Исход по нулю зависит от режима:
     • QUEST (задания на доверии) — таймер МИГАЕТ, игрок сам жмёт «Победа/Поражение»;
     • «только по коду» — автоматический ПЕРЕЗАПУСК задания (таймер начинается заново);
     • остальные — автоматическое ПОРАЖЕНИЕ (те же последствия, что у кнопки поражения). */
  const [timerRestartTick, setTimerRestartTick] = useState(0);
  const [timerLeft, setTimerLeft] = useState<number | null>(null);
  const timerFiredRef = useRef(false);
  const timerSpec = useMemo(() => {
    if (ch && task?.timerSec && ch.status === 'playing') return { key: `c${ch.cellIdx}:${task.saveId ?? ''}`, sec: task.timerSec, kind: 'classic' as const };
    if (myQJob && myQTask?.timerSec && qArmed) return { key: `q${myQJob.cellIdx}:${myQTask.saveId ?? ''}`, sec: myQTask.timerSec, kind: (isQuest ? 'trust' : 'sprinter') as 'trust' | 'sprinter' };
    if (myJob && myRubgTask?.timerSec && rubgJobArmed) return { key: `r${myJob.cellIdx}:${myRubgTask.saveId ?? ''}`, sec: myRubgTask.timerSec, kind: 'rubg' as const };
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch, task, myQJob, myQTask, myJob, myRubgTask, qArmed, rubgJobArmed, isQuest]);
  const timerOn = !timerSpec ? false : timerSpec.kind === 'classic' ? !ch?.paused : timerSpec.kind === 'rubg' ? rJobOn : qJobOn; // v0.187: классика — таймер провала тоже стоит на паузе (раньше тикал даже при ch.paused)
  const timerOnRef = useRef(false);
  timerOnRef.current = timerOn;
  const timerSpecKey = timerSpec ? `${timerSpec.key}|${ch?.reloadId ?? 0}|${timerRestartTick}` : null;
  const timerExpireRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!timerSpec) { setTimerLeft(null); return; }
    timerFiredRef.current = false;
    setTimerLeft(timerSpec.sec);
    const iv = setInterval(() => {
      if (!timerOnRef.current) return; // пауза эмулятора — таймер стоит
      setTimerLeft((v) => {
        if (v === null || v <= 0) return v;
        if (v <= 1) { if (!timerFiredRef.current) { timerFiredRef.current = true; timerExpireRef.current(); } return 0; }
        return v - 1;
      });
    }, 1000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timerSpecKey]);
  timerExpireRef.current = () => {
    if (!timerSpec) return;
    if (timerSpec.kind === 'trust') return; // задания на доверии: таймер только мигает — игрок решает сам
    if (timerSpec.kind === 'classic' && ch) {
      if (chCodeOnly) { dispatch({ t: 'reloadSave', id: me }); sfx.alarm(); setTimerRestartTick((x) => x + 1); }
      else { sfx.fail(); dispatch({ t: 'skip', id: me, instant: false, spentMs: info?.ms ?? 0, loads: info?.loads ?? 0 }); }
      return;
    }
    if (timerSpec.kind === 'rubg' && myJob) {
      if (rCodeOnly) { ejsApiRef.current?.loadSaveReliable((rSaveState as string | null) ?? null); sfx.alarm(); setTimerRestartTick((x) => x + 1); }
      else { sfx.fail(); dispatch({ t: 'rubgJobDone', id: me, cellIdx: myJob.cellIdx, win: false }); } // v0.192; v0.207: ток только во frendy
      return;
    }
    if (timerSpec.kind === 'sprinter' && myQJob) {
      /* v0.139 FRENDY: перезапуска задания нет — таймер истёк = ПОРАЖЕНИЕ (задание
         закрывается; перепройти — снова зайди на ячейку). force — поражение даже у codeOnly. */
      if (isFrendy) { sfx.shock(); dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: false, force: true }); return; } // v0.192; v0.207: во frendy — ток (как и было)
      if (qCodeOnly) { ejsApiRef.current?.loadSaveReliable((qSaveState as string | null) ?? null); if (isBogach) dispatch({ t: 'qRestart', id: me, cellIdx: myQJob.cellIdx }); sfx.alarm(); setTimerRestartTick((x) => x + 1); }
      else { sfx.fail(); dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: false }); } // v0.192; v0.207: классический звук поражения
    }
  };
  const timerFmt = (v: number | null) => {
    if (v === null) return '';
    const m = Math.floor(v / 60);
    const s = v % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };
  /* бейдж таймера: на доверии — мигает всегда, в остальных — красное мигание на последних 10 секундах */
  const timerBadge = timerLeft !== null && timerSpec ? (
    <span
      className={`font-pixel text-[10px] px-2 py-1.5 border-2 flex items-center gap-1 ${timerSpec.kind === 'trust' || timerLeft <= 10 ? 'animate-pulse border-[rgba(255,93,115,0.8)] text-coral' : 'border-edge text-dim'}`}
      title={timerSpec.kind === 'trust' ? 'Таймер задания: время вышло — решайте сами (режим доверия)' : timerLeft <= 10 ? 'Время почти вышло!' : 'Таймер задания (время на выполнение)'}
    >
      ⏱ {timerFmt(timerLeft)}
    </span>
  ) : null;

  /* v0.187 ТАЙМЕР АВТОПРОХОЖДЕНИЯ (TaskDef.winTimerSec) — второй отсчёт рядом с
     таймером провала. Истёк — задание зачитывается ПОБЕДОЙ автоматически (воля
     автора: declareDone/rubgJobDone/qJobDone с byTimer — движок принимает их даже
     у codeOnly, в классике — без голосования «Согласен/Нарушил»). Стоит на паузе
     эмулятора, как и таймер провала. Заданы оба таймера — сработает тот, что
     истечёт раньше. Заново — при каждом (пере)запуске задания (reloadId). */
  const [winTimerLeft, setWinTimerLeft] = useState<number | null>(null);
  const winTimerFiredRef = useRef(false);
  const winTimerSpec = useMemo(() => {
    if (ch && task?.winTimerSec && ch.status === 'playing') return { key: `cw${ch.cellIdx}:${task.saveId ?? ''}`, sec: task.winTimerSec, kind: 'classic' as const };
    if (myQJob && myQTask?.winTimerSec && qArmed) return { key: `qw${myQJob.cellIdx}:${myQTask.saveId ?? ''}`, sec: myQTask.winTimerSec, kind: 'q' as const };
    if (myJob && myRubgTask?.winTimerSec && rubgJobArmed) return { key: `rw${myJob.cellIdx}:${myRubgTask.saveId ?? ''}`, sec: myRubgTask.winTimerSec, kind: 'rubg' as const };
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch, task, myQJob, myQTask, myJob, myRubgTask, qArmed, rubgJobArmed]);
  const winTimerOn = !winTimerSpec ? false : winTimerSpec.kind === 'classic' ? !ch?.paused : winTimerSpec.kind === 'rubg' ? rJobOn : qJobOn;
  const winTimerOnRef = useRef(false);
  winTimerOnRef.current = winTimerOn;
  const winTimerSpecKey = winTimerSpec ? `${winTimerSpec.key}|${ch?.reloadId ?? 0}` : null;
  const winTimerExpireRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!winTimerSpec) { setWinTimerLeft(null); return; }
    winTimerFiredRef.current = false;
    setWinTimerLeft(winTimerSpec.sec);
    const iv = setInterval(() => {
      if (!winTimerOnRef.current) return; // пауза эмулятора — таймер стоит
      setWinTimerLeft((v) => {
        if (v === null || v <= 0) return v;
        if (v <= 1) { if (!winTimerFiredRef.current) { winTimerFiredRef.current = true; winTimerExpireRef.current(); } return 0; }
        return v - 1;
      });
    }, 1000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [winTimerSpecKey]);
  winTimerExpireRef.current = () => {
    if (!winTimerSpec) return;
    if (winTimerSpec.kind === 'classic' && ch) { sfx.success(); dispatch({ t: 'declareDone', id: me, byTimer: true }); return; }
    if (winTimerSpec.kind === 'rubg' && myJob) { sfx.success(); dispatch({ t: 'rubgJobDone', id: me, cellIdx: myJob.cellIdx, win: true, byTimer: true }); return; }
    if (winTimerSpec.kind === 'q' && myQJob) { sfx.success(); dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: true, byTimer: true }); }
  };
  /* бейдж автопрохождения: бирюзовый, на последних 10 секундах мигает */
  const winTimerBadge = winTimerLeft !== null && winTimerSpec ? (
    <span
      className={`font-pixel text-[10px] px-2 py-1.5 border-2 flex items-center gap-1 ${winTimerLeft <= 10 ? 'animate-pulse border-[rgba(46,230,168,0.8)] text-teal' : 'border-[rgba(46,230,168,0.4)] text-teal'}`}
      title="Таймер автопрохождения: время выйдет — задание зачтётся ПОБЕДОЙ автоматически (воля автора задания)"
    >
      ⏱ {timerFmt(winTimerLeft)}
    </span>
  ) : null;

  // «закрытые» ячейки: не посещены и не захвачены — скрываем тип и картинку (опция)
  const mystery = useMemo(() => {
    if (!options.hideUnrevealed || !s || !map) return undefined;
    const set = new Set<number>();
    const revealed = Array.isArray(s.revealed) ? s.revealed : [];
    const captured = s.captured ?? {};
    map.cells.forEach((_, i) => {
      if (!revealed.includes(i) && !captured[i]) set.add(i);
    });
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.hideUnrevealed, s?.revealed, s?.captured, map?.id]);
  useEffect(() => { mysteryRef.current = mystery; }, [mystery]);
  /* v0.99 СКРЫТЫЕ РОМЫ/ЗАДАНИЯ: ячейки с галочкой «скрыть до прихода», ещё не открытые
     ДЛЯ ЭТОГО ЭКРАНА. Общий экран (Ретрополия/RUBG/JOURNEY) — открытие по глобальному
     s.revealed (пришёл один — все увидели, экран-то общий); индивидуальная игра (QUEST /
     QUEST SOLO) — каждый открывает ЛИЧНО своим приходом (s.qRevealed[me]). На карте такие
     ячейки рисуются с «???» вместо названия/картинки (render hush), в подробностях — скрыто. */
  const hushRef = useRef<Set<number> | undefined>(undefined);
  const hush = useMemo(() => {
    if (!s || !map) return undefined;
    const set = new Set<number>();
    map.cells.forEach((_, i) => { if (cellHushed(map, s, i, me)) set.add(i); });
    return set.size ? set : undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.revealed, s?.qRevealed, s?.captured, map?.id, map?.cells, me]);
  useEffect(() => { hushRef.current = hush; }, [hush]);
  const ownerName = owner ? s.players.find((p) => p.id === owner)?.name : undefined;
  const others = s.players.filter((p) => p.alive && p.id !== active?.id);
  const aliveCount = s.players.filter((p) => p.alive).length;
  const votesNeed = aliveCount;

  /* радости-иммунитеты: кнопки бесплатного пропуска в челлендже */
  const openTradeIds = new Set((s.trades ?? []).filter((o) => o.status === 'pending' || o.status === 'countered').map((o) => o.cardId));
  const hasJoyCard = (id: string) => !!mePlayer?.inventory?.some((c) => c.id === id) && !openTradeIds.has(id);
  const immuneBtns = myTurn && !!ch && ch.status !== 'voting' && (
    <>
      {hasJoyCard('joy-joker') && (
        <PxBtn color="teal" className="w-full" onClick={() => { sfx.card(); dispatch({ t: 'immuneSkip', id: me, emu: 'any' }); }}>
          🎫 Джокер: пропустить бесплатно
        </PxBtn>
      )}
      {isSega && hasJoyCard('joy-immuneSega') && (
        <PxBtn color="teal" className="w-full" onClick={() => { sfx.card(); dispatch({ t: 'immuneSkip', id: me, emu: 'sega' }); }}>
          🛡 Иммунитет к SEGA — бесплатно
        </PxBtn>
      )}
      {!isSega && hasJoyCard('joy-immuneNes') && (
        <PxBtn color="teal" className="w-full" onClick={() => { sfx.card(); dispatch({ t: 'immuneSkip', id: me, emu: 'nes' }); }}>
          🛡 Иммунитет к NES — бесплатно
        </PxBtn>
      )}
    </>
  );

  /* holdingRef — надёжный флаг «кнопка нажата» (state мог запаздывать в замыканиях,
     из-за чего повторное нажатие плодило интервалы и кубики тряслись вечно). */
  const holdingRef = useRef(false);
  const fxGateUi = !!(s.fxs ?? []).some((f) => f.gate); // идёт спектакль (анимации победы/поражения)
  const startHold = () => {
    if (!myTurn || s.moving || ch || s.pendingCard || s.awaitPost || s.quiz) return;
    if (fxGateUi) return; // во время анимаций бросать кубики НЕЛЬЗЯ (раньше можно было сорвать спектакль)
    if (cutActiveRef.current) return; // v0.56: в кат-сцене мир замер — кубики не бросаются
    if (rolling || holdingRef.current) return; // защита от повторного нажатия/залипания
    clearInterval(shakeIntRef.current); // глушим возможный «осиротевший» интервал
    holdingRef.current = true;
    holdStartRef.current = Date.now();
    setShake({ holding: true, a: 1, b: 1 });
    shakeIntRef.current = window.setInterval(() => {
      const a = 1 + Math.floor(Math.random() * 6);
      const b = 1 + Math.floor(Math.random() * 6);
      setShake({ holding: true, a, b });
      /* транслируем перемешивание соперникам — у всех кубики трясутся синхронно */
      room?.send('shake', { from: me, a, b });
      sfx.dice();
    }, 75);
  };
  const endHold = () => {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    clearInterval(shakeIntRef.current);
    const holdMs = Date.now() - holdStartRef.current;
    setShake((x) => ({ ...x, holding: false }));
    setRolling(true); // кубики «катятся», пока хост не вернёт результат
    sfx.drop();
    dispatch({ t: 'roll', id: me, holdMs });
  };

  /* пришёл авторитетный результат броска — останавливаем кубики на числах хоста */
  const rollId = s?.dice?.roll ?? 0;
  useEffect(() => {
    if (rollId && rollId !== lastRollRef.current) {
      lastRollRef.current = rollId;
      setRolling(false);
    }
  }, [rollId]);

  /* страховка: если хост не ответил и «катание» зависло — сбрасываем, чтобы не висеть вечно */
  useEffect(() => {
    if (!rolling) return;
    const t = setTimeout(() => setRolling(false), 6000);
    return () => clearTimeout(t);
  }, [rolling]);

  /* жеребьёвка: старт игры — только когда ВСЕ игроки нажали «Старт игры»
     (действие rollOffReady, движок запускает партию сам) */

  /* пока кубики катятся — показываем быструю смену граней */
  useEffect(() => {
    if (!rolling) return;
    const iv = window.setInterval(() => {
      setShake((x) => ({ ...x, a: 1 + Math.floor(Math.random() * 6), b: 1 + Math.floor(Math.random() * 6) }));
    }, 70);
    return () => clearInterval(iv);
  }, [rolling]);

  useEffect(() => {
    const dn = (e: KeyboardEvent) => { if (e.code === 'Space' && myTurn && !e.repeat) { e.preventDefault(); startHold(); } };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') endHold(); };
    window.addEventListener('keydown', dn);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', dn); window.removeEventListener('keyup', up); };
  });

  /* ---------- JOURNEY: стрелки/WASD двигают фишку напрямую (пока мой ход) ----------
     v0.55: работает и в SKILL CHALLENGE со свободным перемещением (ходит хост) ---------- */
  useEffect(() => {
    if (!walkFree) return;
    const dirOf = (code: string): TokenDir | null => {
      if (code === 'ArrowUp' || code === 'KeyW') return 'up';
      if (code === 'ArrowDown' || code === 'KeyS') return 'down';
      if (code === 'ArrowLeft' || code === 'KeyA') return 'left';
      if (code === 'ArrowRight' || code === 'KeyD') return 'right';
      return null;
    };
    const dn = (e: KeyboardEvent) => {
      const d = dirOf(e.code);
      if (!d || e.repeat) return;
      /* мини-экран КАРМАНА открыт (воровство) — WASD/стрелки ведут РУКУ, а не фишку:
         ходьба заблокирована, персонаж на фоне стоит на месте */
      /* v0.59: окно МОЕГО задания открыто — WASD/стрелки ведут игру в окне, не фишку */
      /* v0.138: окно ИНВЕНТАРЯ открыто — фишка на месте (FRENDY/RUBG/VERSUS/QUEST/JOURNEY) */
      /* v0.141: окно ПЕЧИ открыто — фишка тоже на месте */
      if (pocketBlockRef.current || taskWinRef.current || invBlockRef.current || furnBlockRef.current || consoleBlockRef.current) return;
      e.preventDefault(); // стрелки не крутят страницу — они ведут фишку
      journeyKeys.current.add(d);
    };
    const up = (e: KeyboardEvent) => { const d = dirOf(e.code); if (d) journeyKeys.current.delete(d); };
    const blur = () => journeyKeys.current.clear();
    window.addEventListener('keydown', dn);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', dn);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      journeyKeys.current.clear();
    };
  }, [walkFree]);

  /* ---------- JOURNEY: СТРЕЛКИ ДЖОЙСТИКА (геймпад) двигают фишку ----------
     Крестовина (кнопки 12..15), ЛЕВЫЙ СТИК и пользовательская раскладка из
     «Управления» (если направление переназначено на другую кнопку). Опрос
     ~15 раз/с; направления складываются с клавиатурой и экранным D-pad. */
  useEffect(() => {
    if (!walkFree) return;
    const iv = window.setInterval(() => {
      const prefs = loadEmuPrefs();
      const dirs = new Set<TokenDir>();
      /* мини-экран КАРМАНА открыт — крестовина джойстика ведёт РУКУ (обрабатывается
         отдельным эффектом), фишка на фоне НЕ двигается */
      /* v0.59: окно МОЕГО задания открыто — крестовина/стик ведут игру в окне, не фишку */
      /* v0.138: окно ИНВЕНТАРЯ открыто — крестовина/стик фишку не ведут */
      /* v0.141: окно ПЕЧИ открыто — тоже не ведут */
      if (!pocketBlockRef.current && !taskWinRef.current && !invBlockRef.current && !furnBlockRef.current && !consoleBlockRef.current && prefs.gamepad !== false) {
        const pads = listGamepads();
        const addBtn = (gp: Gamepad, idx: number | undefined, d: TokenDir) => {
          if (idx === undefined || idx < 0 || idx > 17) return;
          if (gp.buttons[idx]?.pressed) dirs.add(d);
        };
        for (const gp of pads) {
          addBtn(gp, 12, 'up'); addBtn(gp, 13, 'down'); addBtn(gp, 14, 'left'); addBtn(gp, 15, 'right');
          addBtn(gp, prefs.gpad?.UP, 'up'); addBtn(gp, prefs.gpad?.DOWN, 'down');
          addBtn(gp, prefs.gpad?.LEFT, 'left'); addBtn(gp, prefs.gpad?.RIGHT, 'right');
          addBtn(gp, prefs.segaPad?.UP, 'up'); addBtn(gp, prefs.segaPad?.DOWN, 'down');
          addBtn(gp, prefs.segaPad?.LEFT, 'left'); addBtn(gp, prefs.segaPad?.RIGHT, 'right');
          const ax = gp.axes[0] ?? 0, ay = gp.axes[1] ?? 0; // левый стик
          if (ax < -0.45) dirs.add('left');
          if (ax > 0.45) dirs.add('right');
          if (ay < -0.45) dirs.add('up');
          if (ay > 0.45) dirs.add('down');
        }
      }
      journeyPadRef.current = dirs;
    }, 66);
    return () => { clearInterval(iv); journeyPadRef.current.clear(); };
  }, [walkFree]);

  /* ---------- JOURNEY: авто-передача хода УДАЛЕНА ----------
     В новом JOURNEY очередь ходов отсутствует: все фишки ходят одновременно,
     передавать ход никому не нужно. Кто первый пересечёт ячейку задания —
     у того оно откроется, остальные фишки встанут и будут смотреть. */

  const winner = s.winner ? s.players.find((p) => p.id === s.winner) : null;
  /* v0.199: МЕДАЛЬ ФРЕНДИ → файл для проекта S-файлы (заказчик: «в конце при победе над
     Френди, там где кнопки в меню/заново — сделать кнопку сохранить медаль Френди. Этот
     файл должен подойти к другому проекту s-files: медаль нужна для Салли и Молдера»).
     Формат self-describing JSON «s-files.medal» v1: другой проект прочитает medal/earnedAt/
     players и покажет медаль; лишние поля игнорирует. Файл скачивается, ничего не отправляется. */
  const saveFrendyMedal = () => {
    if (!frendy?.won) { useApp.getState().toast('Медаль даётся только за ПОБЕДУ над Френди', 'err'); return; }
    const now = new Date();
    const p2 = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}_${p2(now.getHours())}-${p2(now.getMinutes())}-${p2(now.getSeconds())}`;
    const data = {
      format: 's-files.medal',
      version: 1,
      medal: 'frendy',
      title: 'Медаль Френди',
      icon: '🎃',
      desc: 'За победу над Френди в RETRO CHALLENGE GENERATOR: все микросхемы сожжены в печи, хеллоуин спасён.',
      earnedAt: now.toISOString(),
      earnedAtLocal: `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
      game: 'retro-challenge-generator',
      appVersion: VERSION,
      mode: 'frendy',
      map: { name: map?.name ?? '' },
      stats: { chipsTotal: frendy.total ?? null },
      winner: winner?.name ?? null,
      players: s.players.filter((p) => !p.spect).map((p) => ({ name: p.name, color: p.color, isWinner: p.id === winner?.id })),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `s-medal-frendy-${stamp}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    useApp.getState().toast('🏅 Медаль Френди сохранена файлом — подсуни его в проект S-файлы (Салли и Молдер получат медаль)', 'ok');
    sfx.success();
  };
  /* трансляция: показываем последний кадр до 4 секунд, а пока идёт задание —
     НЕ прячем окно вовсе (кадры пропали — красный квадратик, без затемнений и надписей).
     Пометка LIVE не нужна: внизу только «ТРАНСЛЯЦИЯ» + квадрат (зелёный — кадры идут, красный — ждём). */
  const streamAge = stream ? Date.now() - stream.ts : Infinity;
  const streamLive = !!stream && streamAge < 1200;
  const chRunning = !!ch && ch.started && (ch.status === 'playing' || ch.status === 'voting');
  const streamShow = !!stream && (streamAge < 4000 || chRunning);

  /* Грани кубиков. У бросающего — своё перемешивание, затем результат приходит от
     хоста (с небольшой задержкой, зато игрок влияет на бросок временем удержания).
     У зрителей — синхронное перемешивание из сети. */
  const dShake = st.diceShake;
  const shakeFresh = !!dShake && !!active && dShake.from === active.id && !s.moving && Date.now() - dShake.ts < 700;
  const dieA = (shake.holding || rolling) && myTurn ? shake.a
    : !myTurn && shakeFresh ? dShake!.a
    : s.dice?.a ?? 6;
  const dieB = (shake.holding || rolling) && myTurn ? shake.b
    : !myTurn && shakeFresh ? dShake!.b
    : s.dice?.b ?? 6;
  const dieRolling = ((rolling || shake.holding) && myTurn) || (!myTurn && shakeFresh);
  // сколько кубиков показывать: во время перемешивания — предпросмотр (по активным карточкам),
  // после броска — столько, сколько выпало (1/2/3; при «Кубиках-0» — пустые грани)
  const diceShown = dieRolling || (shake.holding && myTurn)
    ? (myTurn ? (mePlayer?.oneDie ? 1 : mePlayer?.dicePlus ? 3 : 2) : 2)
    : (s.dice?.count ?? 2);

  return (
    <div className={`h-full crt-grid-bg flex flex-col overflow-hidden ${cutUiHidden ? 'cut-hide-ui' : ''}`}>
      {/* ---------- HUD ---------- */}
      <div className="shrink-0 border-b-[3px] border-edge bg-[rgba(7,9,18,0.82)] px-3 py-2 flex items-center gap-2 flex-wrap z-20">
        <span className="font-pixel text-[9px] text-gold hidden sm:block">RETRO CHALLENGE GENERATOR</span>
        {/* код комнаты: с включённым «скрывать код» — точки вместо кода; глазик рядом
            показывает/прячет код, выбор запоминается (общая опция с экраном лобби) */}
        <span className="hud-chip pixel-corners px-2.5 py-1 font-pixel text-[9px] text-sky" title={options.hideRoomCode ? 'Код скрыт' : 'Код комнаты'}>{options.hideRoomCode ? '••••' : s.code}</span>
        <button
          onClick={() => { st.setOptions({ hideRoomCode: !options.hideRoomCode }); sfx.hover(); }}
          title={options.hideRoomCode ? 'Показать код комнаты' : 'Скрыть код комнаты'}
          aria-label={options.hideRoomCode ? 'Показать код комнаты' : 'Скрыть код комнаты'}
          className="text-faint hover:text-gold cursor-pointer transition-colors"
        >
          {options.hideRoomCode ? Ic.eye(12) : Ic.eyeOff(12)}
        </button>
        {isSkill && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-magma">SKILL CHALLENGE</span>}
        {map?.mapless && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-[#ff8b3f]">БЕЗ КАРТЫ</span>}
        {/* RUBG/HP: полоска HP теперь В ЧИПАХ ИГРОКОВ ниже (цвет + ник + бар + проценты — одной индикацией).
            Отдельный верхний чип с HP убран — раньше HP писался дважды. */}
        {isRubg && inStealth && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-[#c07aff]">👻 СТЕЛС</span>}
        {isRubg && rubg?.zone && s.phase === 'playing' && (() => {
          const z = rubg.zone;
          const leftMs = Math.max(0, z.phaseEnd - Date.now());
          return (
            <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-[#ff8b3f]">
              ⭕ {z.phase === 'shrink' ? 'СЖИМАЕТСЯ' : `СЖАТИЕ ЧЕРЕЗ ${Math.ceil(leftMs / 1000)}с`} · ВНЕ ЗОНЫ −{z.dps}%/с
            </span>
          );
        })()}
        {/* БЕЗ КАРТЫ: счётчик матчей вместо счётчика ходов */}
        {isMapless && s.phase === 'playing' && s.mapless && (
          <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-gold" title={isSkill ? 'Сыграно случайных игр из 25' : 'Сыграно матчей челленджа'}>
            МАТЧ {Math.min(s.mapless.done + 1, s.mapless.total)}/{s.mapless.total}
          </span>
        )}
        {map?.mode === 'journey' && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-teal">JOURNEY</span>}
        {isSoloJourney && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-sky">JOURNEY SOLO</span>}
        {map?.mode === 'classic1p' && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-sky" title="RETROPOLIA на одного: победа — пройти ВСЕ задания карты">RETROPOLIA SOLO</span>}
        {map?.mode === 'quest' && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-teal">QUEST</span>}
        {isQuestSolo && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-sky">QUEST SOLO</span>}
        {/* v0.105 VERSUS: чип режима у игрока */}
        {isBogach && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-gold" title="VERSUS: гонка на опережение — кончились монеты, вылетел. Победит последний на ногах">VERSUS</span>}
        {isQuizovo && <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-gold" title="QUIZowo: конкурс квизов на очки — верный ответ быстрее = до 1000 очков, вылета нет, до 8 игроков">QUIZowo</span>}
        {isQuest && s?.phase === 'playing' && map && (() => {
          const total = map.cells.filter((c) => c.type === 'task').length;
          const done = (s.qDone?.[me] ?? []).length;
          const ends = map.endings ?? [];
          return (
            <span
              className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-gold"
              title={`Выполнено заданий: ${done} из ${total}${ends.length ? `. Концовок на карте: ${ends.length} — ${ends.map((e) => e.name).join(', ')}` : ''}`}
            >🎯 {done}/{total}{ends.length ? ` · 🎬 ${ends.length}` : ''}</span>
          );
        })()}
        {(() => {
          /* плиточный режим: номер карты-локации, за которой сейчас камера
             (в свободном хождении — своя фишка, иначе — игрок текущего хода/задания) */
          const tg = map?.tileGrid;
          if (!tg || !tg.tiles.length) return null;
          const jFree = s.phase === 'playing' && !s.moving && !s.challenge && !s.pendingCard && !s.quiz && !s.awaitPost && !(s.fxs ?? []).some((f) => f.gate);
          const followId = (walkFree && jFree ? me : active?.id) ?? '';
          const fp = dispRef.current[followId];
          const ft = fp ? tileAt(tg, fp.x, fp.y) : null;
          if (!ft) return null;
          return <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-teal" title="Плиточный режим: каждая плитка — отдельная карта-локация; видимость соседей и способ перехода — тип игры карт-плиток (задаётся в редакторе)">📍 ЛОКАЦИЯ {tileNumOf(tg, ft.id)}/{tg.tiles.length}</span>;
        })()}
        {(() => {
          /* РЕЖИМ КОМНАТ (АЙЗЕК): номер текущей плитки-комнаты — брат «ЛОКАЦИИ» плиточного режима */
          if (!roomsOnUi || !map) return null;
          const pm = plateMetrics(map);
          return <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-sky" title="Режим комнат (Айзек): видна только текущая плитка; переходы — открытые стыки (ходьбой) и порталы; на карте мира открыты только посещённые комнаты. v0.53: открытые одной комнатой открываются у всей команды, а ХАБ виден всегда">🧩 ПЛИТКА {roomNumUi ?? '—'}/{pm.total} · открыто {Math.min(new Set([...visitedPlatesRef.current, ...(s?.openPlates ?? [])]).size, pm.total)}</span>;
        })()}
        {isSkill && s.phase === 'playing' && !s.mapless && (
          <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-gold" title="Лимит ходов хоста в SKILL CHALLENGE">
            ХОД {Math.min(s.turnNo ?? 1, SKILL_TURNS)}/{SKILL_TURNS}
          </span>
        )}
        {/* v0.106 VERSUS: пропустил/проиграл — ждёшь исхода задания (фишка замерла) */}
        {isBogach && myQWait !== undefined && (
          <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-sky blink-hard" title="Вы пропустили/проиграли задание: фишка замрёт на ячейке, пока кто-то не победит или все не пропустят — потом можно зайти на ячейку и выбрать задание заново">
            ⏳ ЖДЁМ ИСХОДА
          </span>
        )}
        {/* v0.104 БОГАЧ: счётчик заходов на ячейки заданий (если лимит задан картой) */}
        {isBogach && s.phase === 'playing' && !!map?.entryLimit && (
          <span className="hud-chip pixel-corners px-2 py-1 font-pixel text-[8px] text-sky" title="Лимит заходов на ячейки заданий">
            ЗАХОД {Math.min((s.qEntries?.[me] ?? 0), Math.floor(map.entryLimit))}/{Math.floor(map.entryLimit)}
          </span>
        )}
        <span className={`w-2 h-2 ${st.netInfo.online ? 'bg-teal' : 'bg-gold'}`} />
        <div className="flex items-center gap-1.5 flex-wrap flex-1">
          {s.players.map((p, i) => (
            <div
              key={p.id}
              /* в JOURNEY «золотой» подсветки стоящего игрока нет в свободном режиме —
                 все ходят одновременно; подсветка появляется только у игрока задания */
              className={`hud-chip pixel-corners px-2.5 py-1.5 flex items-center gap-2 transition-all ${active?.id === p.id && s.phase === 'playing' && !(walkFree && !ch && !s.pendingCard && !s.awaitPost && !s.quiz && !(s.fxs ?? []).some((f) => f.gate)) ? 'border-gold shadow-[0_0_14px_rgba(255,207,63,0.35)]' : ''} ${!p.alive ? 'opacity-40 grayscale' : ''} ${p.spect ? 'opacity-70' : ''}`}
            >
              <span className="w-3.5 h-3.5 border border-abyss" style={{ background: PLAYER_COLORS[p.color] }} />
              <PlayerIcon pid={p.id} size={16} /> {/* v0.100: мини-иконка рядом с именем */}
              <div className="leading-none">
                <div className="font-display text-[10px] uppercase tracking-wide text-paper flex items-center gap-1">
                  {p.name}
                  {p.isHost && <span className="font-pixel text-[6px] text-gold">H</span>}
                  {p.spect && <span className="font-pixel text-[6px] text-sky" title="Зритель — ходов не получает">👁 ЗРИТЕЛЬ</span>}
                  {!p.alive && <span className="text-coral">{Ic.skull(10)}</span>}
                  {/* v0.55: ЦВЕТНЫЕ КЛЮЧИ игрока — двери своего цвета открыты */}
                  {(s?.qKeys?.[p.id] ?? []).map((k, ki) => (
                    <span key={`${k}:${ki}`} title={`Ключ ${doorKeyName(k)} — открывает дверь этого цвета`} className="inline-block w-2 h-2 border border-abyss" style={{ background: doorKeyHex(k) }} />
                  ))}
                </div>
                <div className="tick-label text-faint mt-1 flex items-center gap-1.5">
                  {p.spect ? (
                    <span className="text-sky">смотрит трансляцию</span>
                  ) : pointsRes ? (
                    <>
                      {/* v0.163 QUIZowo: главный ресурс — ОЧКИ */}
                      <span className="text-gold" title="Очки: верный ответ быстрее = больше (до 1000 за вопрос)">⭐ {p.points ?? 0} очк</span>
                      <span>№{p.pos + 1}</span>
                    </>
                  ) : hpRes ? (
                    <>
                      <span className="text-coral flex items-center gap-1" title="Ресурс — полоска HP">
                        <span className="relative inline-block w-12 h-2 bg-[rgba(7,9,18,0.85)] border border-[#313c72] align-middle shrink-0">
                          <span className="absolute inset-y-0 left-0 transition-all duration-300" style={{ width: `${Math.max(0, Math.min(100, p.hp ?? 100))}%`, background: (p.hp ?? 100) > 50 ? '#35d46f' : (p.hp ?? 100) > 25 ? '#ffcf3f' : '#ff5d73' }} />
                        </span>
                        {Math.round(p.hp ?? 100)}%
                      </span>
                      {/* v0.55 QUEST: рядом с HP — монеты (смесь ресурсов) */}
                      {questMixed && <span className="text-teal"><CoinRow value={p.coinsLeft ?? 0} size={11} /></span>}
                      <span>№{p.pos + 1}</span>
                    </>
                  ) : coinsRes ? (
                    <>
                      <span className="text-teal"><CoinRow value={p.coinsLeft ?? 0} size={11} /></span>
                      <span>№{p.pos + 1}</span>
                    </>
                  ) : (
                    <>
                      <span className="text-sky">{fmtClock(p.secLeft)}</span>
                      <span className="text-gold">{p.triesLeft} поп.</span>
                      {coinsActive && <span className="text-teal"><CoinRow value={p.coinsLeft ?? 0} size={11} /></span>}
                      <span>№{p.pos + 1}</span>
                    </>
                  )}
                </div>
              </div>
              {s.phase === 'rollOff' && s.rollOffValues[p.id] !== undefined && (
                <span className="font-pixel text-[10px] text-teal">{s.rollOffValues[p.id]}</span>
              )}
            </div>
          ))}
        </div>
        <div className="flex items-center gap-1.5 ml-auto">
          {/* v0.123 FRENDY: счётчик микросхем, таймер кофе, предупреждение охоты */}
          {isFrendy && frendy && (
            <>
              <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-[#ff8b3f] inline-flex items-center gap-1" title="Микросхемы Френди: сожжено/всего · ещё лежит на карте"><ChipArt px={11} /> {frendy.burned}/{frendy.total}{frendy.chips.length ? ` · на карте ${frendy.chips.length}` : ''}</span>
              {/* v0.130: сильный огонь печи — таймер СКРЫТ, только факт «пора жечь» */}
              {(frendy.strongUntil ?? 0) > Date.now() && <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-coral blink-hard" title="Сильный огонь: микросхемы Френди ГОРЯТ! Таймер скрыт — жгите, пока печь не погасла">🔥 СИЛЬНЫЙ ОГОНЬ — ЖГИТЕ ЧИПЫ!</span>}
              {(() => { const ms = (frendy.furyUntil ?? 0) - Date.now(); return ms > 0 ? <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-coral blink-hard" title="Френди В ЯРОСТИ (2 мин после сожжённой микросхемы): не спит и гонится за целью НЕ ОСТАНАВЛИВАЯСЬ">⚡ ЯРОСТЬ ФРЕНДИ {Math.ceil(ms / 1000)}с</span> : null; })()}
              {(() => { const ms = (frendy.coffeeUntil[me] ?? 0) - Date.now(); return ms > 0 ? <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-teal" title="Кофе: иммунитет к ПОИМКЕ Френди (удары — нет)">☕ {Math.ceil(ms / 1000)}с</span> : null; })()}
              {/* v0.146: таймер ЭНЕРГЕТИКА — иммунитет к УДАРАМ Френди */}
              {(() => { const ms = (frendy.energeticUntil?.[me] ?? 0) - Date.now(); return ms > 0 ? <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-[#7ee787]" title="Энергетик: иммунитет к УДАРАМ Френди (поимка — нет)">🥤 {Math.ceil(ms / 1000)}с</span> : null; })()}
              {(() => { const ms = (frendy.taskSafeUntil?.[me] ?? 0) - Date.now(); return ms > 0 ? <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-gold" title="Щит задания: Френди НЕ ТРОГАЕТ — ни бить, ни ловить (даётся за личное задание)">🛡 {Math.ceil(ms / 1000)}с</span> : null; })()}
              {frendy.boss && frendy.boss.targetId === me && s?.phase === 'playing' && <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-coral blink-hard" title="Френди охотится на тебя — БЕГИ!">😈 ФРЕНДИ ЗА ТОБОЙ!</span>}
            </>
          )}
          {myTurn && streaming && <span className="font-pixel text-[7px] text-coral blink-hard">LIVE</span>}
          {/* v0.107: кнопка «🛡 Иммунитеты» убрана — иммунитеты переехали в «Инвентарь» */}
          {/* v0.148: id=frendy-inv-btn — цель полёта поднятого предмета (анимация «попал в инвентарь») */}
          <GhostBtn small onClick={() => { setInvOpen(true); sfx.click(); }}><span id="frendy-inv-btn" className="inline-flex items-center gap-1">
            {Ic.grid(12)} Инвентарь{invCount > 0 ? ` · ${invCount}` : ''}{incomingTrades.length > 0 ? ' 💼' : ''}{isBogach && myImmunes.length > 0 ? ` 🛡${myImmunes.length}` : ''}
          </span></GhostBtn>
          {/* КАРТА МИРА — доступна и в режиме комнат (v0.50.0): неоткрытые плитки скрывает туман исследования.
              v0.176: та же логика toggleWorldMapView у быстрого вызова (M / Select-Back) — одна кнопка, три источника */}
          <GhostBtn small onClick={() => { toggleWorldMapView(); sfx.click(); }}>
            {Ic.map(12)} {viewMode === 'world' ? 'К игроку' : 'Карта мира'}
          </GhostBtn>
          {room.isHost && (
            <GhostBtn small onClick={() => void saveSessionSnapshot(`${map.name} · ${new Date().toLocaleDateString('ru-RU')}`)}>
              {Ic.save(12)} Сохранить
            </GhostBtn>
          )}
          {/* v0.109 БОГАЧ: панель донатов — только у хоста партии */}
          {room.isHost && (
            <GhostBtn small onClick={() => { setBogOpen(true); sfx.click(); }} title="Богач: донаты, минималка, пул игр и шпаргалка для стрима">
              {Ic.cart(12)} Донаты
            </GhostBtn>
          )}
          <GhostBtn small onClick={() => { st.leaveRoom(); st.setScreen('menu'); }}>{Ic.home(12)}</GhostBtn>
        </div>
      </div>

      {/* ---------- поле ---------- */}
      {/* cut-board-keep (v0.59): правило «внутри поля остаётся только холст» — ТОЛЬКО для обёртки поля;
         оверлей кат-сцены (полосы, плашка, «Пропустить») отмечен просто cut-keep и не гасится */}
      <div className="flex-1 relative min-h-0 cut-keep cut-board-keep">
        {/* РЕЖИМ КОМНАТ: короткое затемнение при смене комнаты (key = метка времени — анимация перезапускается) */}
        {(roomsOnUi || tileHiddenUi) && roomFlashTs > 0 && <div key={roomFlashTs} className="room-flash pointer-events-none absolute inset-0 z-10" />}
        <canvas
          ref={canvasRef}
          className="w-full h-full block cut-keep-canvas"
          style={{ cursor: viewMode === 'world' || peekMap ? (dragRef.current ? 'grabbing' : 'grab') : canLookAround ? (lookDragRef.current ? 'grabbing' : 'grab') : 'default' }}
          onWheel={(e) => {
            if (viewMode === 'world' || peekMap) {
              setWorldZoom((z) => Math.min(4, Math.max(0.3, z * Math.exp(-e.deltaY * 0.0012))));
            } else if (canLookAround) {
              lookZoomRef.current = Math.min(2.5, Math.max(0.5, lookZoomRef.current * Math.exp(-e.deltaY * 0.0012)));
            }
          }}
          onPointerDown={(e) => {
            (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
            inspectDownRef.current = { x: e.clientX, y: e.clientY };
            if (viewMode === 'world' || peekMap) {
              dragRef.current = { sx: e.clientX, sy: e.clientY, px: worldPanRef.current.x, py: worldPanRef.current.y };
            } else if (canLookAround) {
              lookDragRef.current = { sx: e.clientX, sy: e.clientY, px: lookPanRef.current.x, py: lookPanRef.current.y };
            }
          }}
          onPointerMove={(e) => {
            const z = viewRef.current.zoom || 1;
            if (dragRef.current) {
              worldPanRef.current = {
                x: dragRef.current.px - (e.clientX - dragRef.current.sx) / z,
                y: dragRef.current.py - (e.clientY - dragRef.current.sy) / z,
              };
            } else if (lookDragRef.current) {
              lookPanRef.current = {
                x: lookDragRef.current.px - (e.clientX - lookDragRef.current.sx) / z,
                y: lookDragRef.current.py - (e.clientY - lookDragRef.current.sy) / z,
              };
            }
          }}
          onPointerUp={(e) => {
            // клик без перетаскивания — осмотр ячейки (для всех, включая зрителей)
            const d = inspectDownRef.current;
            inspectDownRef.current = null;
            if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) {
              const cv = e.currentTarget as HTMLCanvasElement;
              const r = cv.getBoundingClientRect();
              const v = viewRef.current;
              const wx = v.x + (e.clientX - r.left - r.width / 2) / v.zoom;
              const wy = v.y + (e.clientY - r.top - r.height / 2) / v.zoom;
              const idx = cellAtPoint(map, wx, wy);
              /* v0.135 FRENDY: КЛИК ПО АЛЬДЕРУ (стоишь рядом) — начать разговор, как по E:
                 спрайт Альдера якорен ногами в epi.alder (рост CELL*1.55, центр по x) —
                 ловим попадание в прямоугольник фигуры с запасом; осмотр ячейки не нужен */
              const alderHit = epiMode && !!epi && epi.stage !== 'talk' && epi.stage !== 'done' && epiNearAlder && !cutActiveRef.current
                && Math.abs(wx - epi.alder.x) <= CELL * 0.55
                && wy >= epi.alder.y - CELL * 1.75 && wy <= epi.alder.y + CELL * 0.3;
              if (alderHit) {
                sfx.click();
                dispatch({ t: 'epiTalk', id: me });
              } else if (isFrendy && idx >= 0 && nearFurnace && nearFurnace.idx === idx && !dlgOpenIdRef.current && !cutActiveRef.current) {
                sfx.click();
                setFurnOpen(true);
              } else if (isFrendy && idx >= 0 && nearConsole && nearConsole.idx === idx && !dlgOpenIdRef.current && !cutActiveRef.current) {
                /* v0.144: КЛИК ПО ПРИСТАВКЕ (стоишь рядом) — окно «приставка + рюкзак» */
                sfx.click();
                setConsoleOpen(true);
              } else if (isFrendy && nearItem && !dlgOpenIdRef.current && !cutActiveRef.current
                  && Math.hypot(wx - nearItem.x, wy - nearItem.y) <= CELL * 0.75) {
                /* v0.141: КЛИК ПО ПРЕДМЕТУ на карте (стоишь рядом) — поднять, как по E
                   (на телефоне без джойстика это единственный способ подъёма) */
                tryPickupRef.current();
              } else {
                setInspectIdx(idx >= 0 ? idx : null);
                if (idx >= 0) sfx.hover();
              }
            }
            dragRef.current = null;
            lookDragRef.current = null;
          }}
        />

        {/* ---------- БЕЗ КАРТЫ: матчи-игры вместо поля ----------
            Челленджи без карты и SKILL CHALLENGE: экран карты не показывается —
            вместо него список матчей и рандомайзер «колесо фортуны». Канвас остаётся
            под панелью (не размонтируется), чтобы рендер-цикл и эффекты жили. */}
        {isMapless && s.phase === 'playing' && (() => {
          const hostP = s.players.find((p) => p.isHost);
          const doneCells = s.skillDone ?? [];
          const nextIdx = map.cells.findIndex((c, i) => c.type === 'task' && !doneCells.includes(i) && !s.broken?.[i]);
          /* пул рандомайзера: для безкартового челленджа — вшит в карту; для SKILL —
             уникальные ромы заданий карты */
          const pool: { romId: string; title: string }[] = map.mapless?.random
            ? (map.mapless.pool ?? [])
            : map.mode === 'skill'
              ? Array.from(new Map(map.cells.filter((c) => c.type === 'task' && c.task).map((c) => [c.task!.romId, { romId: c.task!.romId, title: c.task!.title }])).values())
              : [];
          const nextTask = nextIdx >= 0 ? cellTaskOf(s, map, nextIdx) : null;
          const busy = !!(s.challenge || s.moving || s.pendingCard || s.quiz || s.awaitPost || maplessFxGate);
          const ml = s.mapless;
          return (
            <div className={`absolute inset-0 z-[15] bg-[rgba(7,9,18,0.97)] overflow-y-auto ${peekMap ? 'hidden' : ''}`}>
              <div className="max-w-3xl mx-auto px-4 py-6 space-y-4">
                {/* шапка челленджа */}
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="font-display uppercase text-xl text-[#ff8b3f]">{map.name}</span>
                  <span className="font-pixel text-[8px] px-1.5 py-0.5 border-2 border-magma/60 text-magma">{isSkill ? 'SKILL CHALLENGE' : 'ЧЕЛЛЕНДЖ БЕЗ КАРТЫ'}</span>
                  {ml && (
                    <span className="ml-auto font-display uppercase text-lg text-gold">
                      {ml.over ? 'ФИНИШ!' : `МАТЧ ${Math.min(ml.done + 1, ml.total)} / ${ml.total}`}
                    </span>
                  )}
                </div>
                {/* полоса прогресса матчей */}
                {ml && (
                  <div className="flex items-center gap-1">
                    {Array.from({ length: ml.total }).map((_, i) => (
                      <span key={i} className={`h-2 flex-1 min-w-[3px] ${i < ml.done ? 'bg-teal' : i === ml.done && !ml.over ? 'bg-gold pulse-ring' : 'bg-edge'}`} />
                    ))}
                  </div>
                )}
                {/* ресурсы хоста — только выбранный на карте ресурс */}
                {hostP && !hostP.spect && (
                  <div className="flex items-center gap-2 flex-wrap">
                    {hpRes ? (
                      <>
                        <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-coral">❤ HP {Math.round(hostP.hp ?? 100)}%</span>
                        {questMixed && <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-teal"><CoinRow value={hostP.coinsLeft ?? 0} size={12} /></span>}
                      </>
                    ) : coinsRes ? (
                      <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-teal"><CoinRow value={hostP.coinsLeft ?? 0} size={12} /></span>
                    ) : (
                      <>
                        <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-sky">⏱ {fmtClock(hostP.secLeft)}</span>
                        <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-gold">🎯 {hostP.triesLeft} ПОП.</span>
                        {coinsActive && <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-teal"><CoinRow value={hostP.coinsLeft ?? 0} size={12} /></span>}
                      </>
                    )}
                    {!hostP.alive && <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-coral">{hpRes ? 'ПОЛОСКА HP НА НУЛЕ' : 'РЕСУРСЫ ИСЧЕРПАНЫ'}</span>}
                  </div>
                )}

                {s.phase === 'playing' && ml && !ml.over && (
                  busy ? (
                    <div className="pixel-panel pixel-corners p-6 text-center">
                      <span className="font-pixel text-[9px] text-dim blink-hard">МАТЧ {(ml.done ?? 0) + 1} ИГРАЕТСЯ — ОКНО ЗАДАНИЯ НА ЭКРАНЕ</span>
                    </div>
                  ) : hostP?.id === me && hostP.alive ? (
                    <div className="pixel-panel pixel-corners p-5 space-y-4">
                      <div className="font-display uppercase text-sm text-paper">
                        {map.mapless?.random || isSkill ? 'Крутаните колесо — выпавшая игра станет матчем' : 'Следующий матч по списку'}
                      </div>
                      {map.mapless?.random || isSkill ? (
                        <Randomizer
                          items={pool}
                          disabled={busy}
                          onPicked={(item) => {
                            if (nextIdx < 0) return;
                            dispatch({ t: 'maplessSpin', id: me, cellIdx: nextIdx, romId: item.romId, title: item.title });
                            dispatch({ t: 'maplessOpen', id: me, cellIdx: nextIdx });
                          }}
                        />
                      ) : (
                        <div className="space-y-3">
                          <div className="border-[3px] border-edge px-4 py-3">
                            <div className="tick-label text-gold mb-1">Игра матча №{(ml.done ?? 0) + 1}</div>
                            <div className="font-display uppercase text-paper text-lg truncate">{nextTask?.title ?? '—'}</div>
                            {nextTask?.desc && <div className="text-[11px] text-dim mt-1">{nextTask.desc}</div>}
                          </div>
                          <PxBtn big color="gold" className="w-full pulse-ring" disabled={!nextTask}
                            onClick={() => { sfx.start(); if (nextIdx >= 0) dispatch({ t: 'maplessOpen', id: me, cellIdx: nextIdx }); }}>
                            {Ic.play(16)} Играть матч {(ml.done ?? 0) + 1}
                          </PxBtn>
                        </div>
                      )}
                      {pool.length === 0 && (map.mapless?.random || isSkill) && (
                        <p className="text-[11px] text-magma">Пул игр пуст — {isSkill ? 'добавьте на карту задания с ромами' : 'в челлендже не выбрана ни одна игра'}.</p>
                      )}
                    </div>
                  ) : (
                    <div className="pixel-panel pixel-corners p-6 text-center">
                      <span className="font-pixel text-[9px] text-dim blink-hard">ХОСТ ГОТОВИТ СЛЕДУЮЩИЙ МАТЧ…</span>
                    </div>
                  )
                )}

                {/* список матчей (безкартовый челлендж по списку) */}
                {map.mapless && !map.mapless.random && (
                  <div className="border-2 border-edge divide-y-2 divide-edge max-h-56 overflow-y-auto">
                    {map.cells.filter((c) => c.type === 'task').map((c) => {
                      const i = map.cells.indexOf(c);
                      const played = doneCells.includes(i);
                      const t = cellTaskOf(s, map, i);
                      return (
                        <div key={i} className={`flex items-center gap-2 px-3 py-1.5 text-[11px] ${played ? 'text-faint' : 'text-paper'}`}>
                          <span className={`font-pixel text-[8px] ${played ? 'text-teal' : 'text-gold'}`}>{played ? '✓' : '·'}</span>
                          <span className="font-pixel text-[8px] text-faint w-8">№{c.n}</span>
                          <span className={`truncate ${played ? 'line-through' : ''}`}>{t?.title ?? '—'}</span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* лог партии */}
                <div className="space-y-1">
                  {s.log.slice(0, 8).map((l, i) => (
                    <div key={`${l}-${i}`} className={`text-[10.5px] leading-tight px-2.5 py-1.5 bg-[rgba(7,9,18,0.8)] border-l-[3px] ${i === 0 ? 'border-gold text-paper' : 'border-edge text-dim'}`}>
                      {l}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          );
        })()}

        {/* чей ход */}
        {s.phase === 'playing' && active && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 hud-chip pixel-corners px-4 py-1.5 flex items-center gap-2">
            <span className="w-3 h-3" style={{ background: PLAYER_COLORS[active.color] }} />
            <span className="font-display uppercase text-[12px] tracking-wide" style={{ color: PLAYER_COLORS[active.color] }}>
              Ход: {active.name}
            </span>
            {myTurn && <span className="font-pixel text-[7px] text-gold blink-hard">ВЫ</span>}
          </div>
        )}
        {mePlayer && !mePlayer.alive && s.phase === 'playing' && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 hud-chip pixel-corners px-4 py-1.5 border-coral">
            <span className="font-display uppercase text-[11px] text-coral">{isFrendy ? '💀 ВЫ ПОГИБЛИ — Френди забрал вас. Вы — фишка-наблюдатель: ходите и смотрите, но ничего не трогаете' : 'Вы выбыли — режим наблюдения'}</span>
          </div>
        )}

        {canLookAround && (
          <div className="absolute top-14 right-3 hud-chip pixel-corners px-3 py-1.5 pointer-events-none">
            <span className="tick-label text-sky">Тяните карту мышью · колесо — зум · клик по ячейке — осмотр · до броска</span>
          </div>
        )}

        {/* v0.152: ВИЗУАЛЬНАЯ ПЛАШКА СМЕНЫ КАРТЫ — «на какую карту сменил» видно ВСЕМ на карте */}
        {bgBanner && Date.now() - bgBanner.ts < 3200 && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-40 pop-in pointer-events-none">
            <div className={`pixel-corners px-5 py-2.5 border-[3px] shadow-[0_10px_30px_rgba(0,0,0,0.55)] ${bgBanner.icon === '🌃' ? 'border-magma bg-[rgba(30,16,8,0.92)]' : 'border-teal bg-[rgba(6,24,20,0.92)]'}`}>
              <div className={`font-display uppercase text-[13px] tracking-wide ${bgBanner.icon === '🌃' ? 'text-magma' : 'text-teal'}`}>{bgBanner.icon} {bgBanner.label}</div>
            </div>
          </div>
        )}

        {/* заметное уведомление о пустых ячейках (передышках) */}
        {s.notice && Date.now() - s.notice.ts < 5000 && (
          <div className="absolute top-24 left-1/2 -translate-x-1/2 z-40 pop-in pointer-events-none">
            <div className="pixel-corners px-5 py-3 border-[3px] border-magma bg-[rgba(30,16,8,0.92)] shadow-[0_10px_30px_rgba(0,0,0,0.5)] max-w-md">
              <div className="flex items-start gap-3">
                <span className="text-magma shrink-0 mt-0.5">{Ic.bolt(18)}</span>
                <div>
                  <div className="font-display uppercase text-[12px] tracking-wide text-magma">Передышка</div>
                  <div className="text-[12px] text-paper leading-snug mt-1">{s.notice.text}</div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* лог. v0.116: МИНИ-КНОПКА «вся история» открывает окно с прокруткой ВСЕЙ истории
            колёсиком, поиском по буквам/именам игроков и временем каждого события.
            v0.119: кнопка ПЕРЕЕХАЛА В САМЫЙ НИЗ углового лога и стилизована под сообщение
            истории — фиксированная строка «ПРОСМОТРЕТЬ ВСЮ ИСТОРИЮ» под новостями лога.
            v0.142: РЕЖИМ ОТОБРАЖЕНИЯ — из Опций («Партия» → «История событий на поле»):
            'full' — 6 строк, как раньше; 'last' — только последнее событие; 'timed' —
            каждое событие показывается 10 секунд и исчезает (самая свежая строка остаётся);
            'timedQuiet' — через 10 секунд исчезает ВСЁ, а строка истории появляется,
            только если на неё навести мышь (тап по её месту открывает историю сразу). */}
        <div className="absolute left-3 bottom-3 w-[290px] max-w-[45vw] pointer-events-none">
          {(() => {
            const mode = options.eventLog ?? 'full';
            const fullLog = s.logFull?.length ? s.logFull : (s.log ?? []).map((text) => ({ text, ts: 0 }));
            const pool = fullLog.slice(0, 6);
            const tnow = Date.now(); // logTick только дёргает перерисовку для 10-секундных режимов
            void logTick;
            const vis = pool.filter((e, i) => {
              if (mode === 'full') return true;
              if (mode === 'last') return i === 0;
              if (e.ts === 0) return true; // старая партия без времени — не прячем
              if (mode === 'timed') return i === 0 || tnow - e.ts < 10000;
              return tnow - e.ts < 10000; // timedQuiet: прячется и последнее событие
            });
            const quietHidden = mode === 'timedQuiet' && vis.length === 0;
            return (
              <>
                <div className="space-y-1">
                  {vis.map((e, i) => (
                    <div key={`${e.text}-${i}`} className={`text-[10.5px] leading-tight px-2.5 py-1.5 bg-[rgba(7,9,18,0.8)] border-l-[3px] ${i === 0 ? 'border-gold text-paper slide-up' : 'border-edge text-dim'}`}>
                      {e.text}
                    </div>
                  ))}
                </div>
                <button
                  onClick={() => { setHistOpen(true); sfx.click(); }}
                  title="Вся история партии — скролл, поиск и время событий"
                  aria-label="Просмотреть всю историю"
                  className={`pointer-events-auto mt-1 w-full text-left flex items-center gap-2 text-[10.5px] leading-tight px-2.5 py-1.5 bg-[rgba(7,9,18,0.8)] border-l-[3px] border-edge text-dim hover:text-gold hover:border-gold transition-colors cursor-pointer ${quietHidden ? 'opacity-0 hover:opacity-100 focus-visible:opacity-100' : ''}`}
                >
                  {Ic.clock(11)}
                  <span className="font-pixel text-[7px] tracking-wide">ПРОСМОТРЕТЬ ВСЮ ИСТОРИЮ</span>
                </button>
              </>
            );
          })()}
        </div>

        {/* трансляция соперника (миниатюра, видна и поверх инвентаря/торгов).
            Скрываем, когда трансляция открыта в основном окне задания (ch) — НО если
            зритель открыл «карту мира» поверх задания (peekMap) или инвентарь (торги),
            миниатюра остаётся, чтобы трансляция не пропадала. */}
        {streamShow && !myTurn && (!ch || peekMap || invOpen) && !streamBig && (
          <div className="fixed right-3 bottom-3 w-[240px] pop-in z-[97]">
            <div className="hud-chip pixel-corners p-1.5">
              <div className="flex items-center gap-2 px-1 pb-1">
                <span className={`w-2 h-2 shrink-0 ${streamLive ? 'bg-teal' : 'bg-coral'}`} title={streamLive ? 'Кадры идут' : 'Ждём кадры'} />
                <PlayerIcon pid={stream!.from} size={14} /> {/* v0.100: иконка трансляющего */}
                <span className="font-pixel text-[7px] text-paper">ТРАНСЛЯЦИЯ · {stream!.name}</span>
                <button
                  onClick={() => setStreamBig(true)}
                  title="Увеличить трансляцию"
                  className="ml-auto font-pixel text-[9px] text-sky hover:text-paper cursor-pointer"
                >⤢</button>
              </div>
              <img
                src={stream!.data}
                alt="Трансляция"
                onClick={() => setStreamBig(true)}
                className="w-full border-2 border-edge cursor-zoom-in"
                style={{ imageRendering: 'auto' }}
              />
            </div>
          </div>
        )}

        {/* увеличенная трансляция: всё внимание — игре соперника */}
        {streamBig && streamShow && !myTurn && (
          <div className="fixed inset-0 z-[98] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-[rgba(4,6,14,0.72)]" onClick={() => setStreamBig(false)} />
            <div className="relative pixel-panel pixel-corners pop-in p-2 w-[600px] max-w-[94vw]">
              <div className="flex items-center gap-2 px-1 pb-1.5">
                <span className={`w-2 h-2 shrink-0 ${streamLive ? 'bg-teal' : 'bg-coral'}`} title={streamLive ? 'Кадры идут' : 'Ждём кадры'} />
                <PlayerIcon pid={stream!.from} size={16} /> {/* v0.100: иконка трансляющего */}
                <span className="font-pixel text-[8px] text-paper">ТРАНСЛЯЦИЯ · {stream!.name}</span>
                <GhostBtn small className="ml-auto" onClick={() => setStreamBig(false)}>{Ic.cross(12)} Свернуть</GhostBtn>
              </div>
              <img src={stream!.data} alt="Трансляция" className="w-full border-2 border-edge" />
              <p className="text-[10px] text-dim text-center mt-1.5">Карта и торги никуда не делись — сверните трансляцию, чтобы вернуться</p>
            </div>
          </div>
        )}

        {/* ---------- кубики (в JOURNEY их нет — фишка ходит напрямую) ---------- */}
        {s.phase === 'playing' && !walkFree && !ch && !s.pendingCard && !s.awaitPost && !s.quiz && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2">
            <div className="flex gap-3">
              <DieFace v={dieA} dropping={!!s.dice && !dieRolling && !s.moving} rolling={dieRolling} />
              {diceShown >= 2 && (
                <DieFace v={dieB} dropping={!!s.dice && !dieRolling && !s.moving} rolling={dieRolling} delay />
              )}
              {diceShown >= 3 && (
                <DieFace v={s.dice?.c ?? dieB} dropping={!!s.dice && !dieRolling && !s.moving} rolling={dieRolling} delay />
              )}
            </div>
            {myTurn ? (
              !s.moving ? (
                rolling ? (
                  <div className="hud-chip pixel-corners px-4 py-2 font-pixel text-[8px] text-gold blink-hard">КУБИКИ КАТЯТСЯ…</div>
                ) : fxGateUi ? (
                  /* спектакль идёт: бросок НЕДОСТУПЕН (раньше можно было нажать и сорвать тайминги) */
                  <div className="hud-chip pixel-corners px-4 py-2 font-pixel text-[8px] text-dim">🎬 АНИМАЦИЯ ИДЁТ…</div>
                ) : (
                  <button
                    onPointerDown={startHold}
                    onPointerUp={endHold}
                    onPointerLeave={() => { if (shake.holding) endHold(); }}
                    className={`btn-px pixel-corners btn-gold px-7 py-3 text-sm select-none touch-none ${shake.holding ? 'shake-hard' : ''}`}
                  >
                    {Ic.dice(16)} {shake.holding ? 'ОТПУСТИТЕ — БРОСОК!' : 'ДЕРЖИТЕ, ЧТОБЫ СМЕШАТЬ'}
                  </button>
                )
              ) : (
                <div className="hud-chip pixel-corners px-4 py-2 font-pixel text-[8px] text-gold blink-hard">ФИШКА ДВИЖЕТСЯ…</div>
              )
            ) : (
              active && !s.moving && (
                <div className="hud-chip pixel-corners px-4 py-2 text-[11px] text-dim">
                  {active.name} готовится к броску{active.id === me ? '' : ' — ждём'}
                </div>
              )
            )}
            {s.dice && !s.moving && !myTurn && (
              <div className="tick-label text-teal">
                {s.dice.zero
                  ? '0 — застрял на ячейке (кубики-0)'
                  : s.dice.count === 1
                    ? `${s.dice.a} — один кубик`
                    : s.dice.count === 3
                      ? `${s.dice.a} + ${s.dice.b} + ${s.dice.c} = ${(s.dice.a ?? 0) + (s.dice.b ?? 0) + (s.dice.c ?? 0)}`
                      : `${s.dice.a} + ${s.dice.b} = ${s.dice.a + s.dice.b}`}
              </div>
            )}
            {myTurn && !s.moving && !rolling && !shake.holding && (() => {
              // предупреждения о пакостях, действующих на бросок
              const myCellTask = active ? cellTaskOf(s, map, active.pos) : null;
              if (myCellTask?.chaos === 'dice0' && s.captured[active!.pos] !== me) {
                return (
                  <div className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[8px] text-magma blink-hard text-center">
                    😈 КУБИКИ-0: пройди задание — иначе бросок всегда 0!
                  </div>
                );
              }
              if (mePlayer?.oneDie) {
                return <div className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[8px] text-magma blink-hard">😈 ОДИН КУБИК: бросишь только одним</div>;
              }
              if (mePlayer?.dicePlus) {
                return <div className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[8px] text-teal">🎲 +1 КУБИК: бросаешь тремя!</div>;
              }
              return null;
            })()}
          </div>
        )}

        {/* ---------- JOURNEY: прямое управление фишкой — У КАЖДОГО СВОЯ, ОДНОВРЕМЕННО ---------- */}
        {s.phase === 'playing' && walkFree && !ch && !s.pendingCard && !s.awaitPost && !s.quiz && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 z-10">
            {mePlayer && !mePlayer.spect && mePlayer.alive ? (
              <div className="flex items-center gap-4">
                <div className="grid grid-cols-3 gap-1 select-none touch-none">
                  <span />
                  <button
                    className="w-11 h-11 border-2 border-edge bg-panel text-paper font-pixel text-xs cursor-pointer select-none touch-none active:border-gold active:text-gold hover:border-edge2"
                    onPointerDown={(e) => { e.preventDefault(); journeyPress('up', true); }}
                    onPointerUp={() => journeyPress('up', false)}
                    onPointerLeave={() => journeyPress('up', false)}
                    onPointerCancel={() => journeyPress('up', false)}
                  >▲</button>
                  <span />
                  <button
                    className="w-11 h-11 border-2 border-edge bg-panel text-paper font-pixel text-xs cursor-pointer select-none touch-none active:border-gold active:text-gold hover:border-edge2"
                    onPointerDown={(e) => { e.preventDefault(); journeyPress('left', true); }}
                    onPointerUp={() => journeyPress('left', false)}
                    onPointerLeave={() => journeyPress('left', false)}
                    onPointerCancel={() => journeyPress('left', false)}
                  >◀</button>
                  <span />
                  <button
                    className="w-11 h-11 border-2 border-edge bg-panel text-paper font-pixel text-xs cursor-pointer select-none touch-none active:border-gold active:text-gold hover:border-edge2"
                    onPointerDown={(e) => { e.preventDefault(); journeyPress('right', true); }}
                    onPointerUp={() => journeyPress('right', false)}
                    onPointerLeave={() => journeyPress('right', false)}
                    onPointerCancel={() => journeyPress('right', false)}
                  >▶</button>
                  <span />
                  <button
                    className="w-11 h-11 border-2 border-edge bg-panel text-paper font-pixel text-xs cursor-pointer select-none touch-none active:border-gold active:text-gold hover:border-edge2"
                    onPointerDown={(e) => { e.preventDefault(); journeyPress('down', true); }}
                    onPointerUp={() => journeyPress('down', false)}
                    onPointerLeave={() => journeyPress('down', false)}
                    onPointerCancel={() => journeyPress('down', false)}
                  >▼</button>
                  <span />
                </div>
                <div className="flex flex-col items-center gap-1.5">
                  <div className="tick-label text-faint text-center max-w-72">Все фишки ходят ОДНОВРЕМЕННО: стрелки/WASD, ДЖОЙСТИК или кнопки — веди свою. Кто ПЕРВЫМ пересечёт ячейку задания — у того оно откроется, остальные фишки встанут и будут смотреть. Передавать ход не нужно.</div>
                </div>
              </div>
            ) : (
              <div className="hud-chip pixel-corners px-4 py-2 text-[11px] text-dim">
                Все фишки идут по карте — кто первый пересечёт ячейку задания, тот и играет
              </div>
            )}
          </div>
        )}

        {/* ---------- RUBG: самолёт — каждый выпрыгивает, ГДЕ ХОЧЕТ ----------
            Стартовая ячейка НЕ нужна: карта RUBG в редакторе может быть без неё.
            Пока самолёт летит — панель готовности не показывается: прыжок = готовность. */}
        {isRubg && s.phase === 'rollOff' && rubg?.plane && (() => {
          const pl = rubg.plane;
          const now = Date.now();
          const len = Math.hypot(pl.x1 - pl.x0, pl.y1 - pl.y0) || 1;
          const dd = Math.min(len, Math.max(0, ((now - pl.startAt) / 1000) * pl.speed));
          const pxx = pl.x0 + (pl.x1 - pl.x0) * (dd / len);
          const pyy = pl.y0 + (pl.y1 - pl.y0) * (dd / len);
          const jumped = pl.jumped ?? [];
          const iJumped = jumped.includes(me);
          const rosterR = s.players.filter((q) => !q.spect);
          const inside = pxx >= 0 && pxx <= (map.mw ?? 0) && pyy >= 0 && pyy <= (map.mh ?? 0);
          const mapToksP = map.mapTokens ?? [];
          const needTokP = mapToksP.length > 0 && !mePlayer?.spect; // фишки заданы картой — выбор обязателен
          const myTokKey = s.players.find((p) => p.id === me)?.tokenKey;
          const takenByP = (tid: string) => s.players.find((p) => p.id !== me && p.tokenKey === tid);
          return (
            <div className="absolute inset-0 flex items-center justify-center bg-[rgba(4,6,14,0.5)] z-10">
              <div className="pixel-panel pixel-corners pop-in p-6 max-w-md w-full mx-4 text-center max-h-[92vh] overflow-y-auto">
                <div className="font-display uppercase tracking-wider text-gold text-lg">🪂 САМОЛЁТ НА ЛИНИИ</div>
                <p className="text-[11px] text-dim mt-1">Выпрыгивай, ГДЕ ХОЧЕШЬ — прыжок приземлит тебя под самолётом. Ищи задания и ЯЩИКИ с лутом (вскрывай отмычкой), следи за зоной!</p>
                <div className="font-pixel text-[10px] text-paper my-3">Пройдено маршрута: {Math.round((dd / len) * 100)}%{inside ? '' : ' · самолёт ВНЕ карты'}</div>
                {iJumped ? (
                  <div className="font-pixel text-[9px] text-teal blink-hard">ПРЫЖОК СОВЕРШЁН — ждём остальных ({jumped.length}/{rosterR.length})</div>
                ) : needTokP && !myTokKey ? (
                  <div className="font-pixel text-[9px] text-gold blink-hard py-2">СНАЧАЛА ФИШКА — ПОТОМ ПРЫЖОК ↓</div>
                ) : (
                  <PxBtn big color="gold" disabled={!inside} onClick={() => { sfx.start(); dispatch({ t: 'rubgJump', id: me, x: Math.round(pxx), y: Math.round(pyy) }); }}>
                    🪂 ПРЫГНУТЬ
                  </PxBtn>
                )}
                {needTokP && !iJumped && (
                  <div className="mt-4 text-left">
                    <div className="font-display uppercase text-[11px] tracking-wider text-sky mb-2 flex items-center gap-1.5">
                      <span>{Ic.pawn(13)}</span> Выберите свою фишку
                    </div>
                    <div className="flex gap-2 flex-wrap justify-center">
                      {mapToksP.map((t) => {
                        const takenBy = takenByP(t.id);
                        const mine = myTokKey === t.id;
                        const off = !!takenBy;
                        return (
                          <button
                            key={t.id}
                            disabled={off}
                            onClick={() => { sfx.click(); dispatch({ t: 'token', id: me, tokenImg: t.dataUrl, tokenId: t.id }); }}
                            title={takenBy ? `${t.name} — уже у ${takenBy.name}` : t.name}
                            className={`relative w-14 h-14 border-[3px] p-1 transition-all ${off ? 'border-edge opacity-35 cursor-not-allowed' : mine ? 'border-gold shadow-[0_0_14px_rgba(255,207,63,0.35)] cursor-pointer' : 'border-edge hover:border-edge2 cursor-pointer'}`}
                            style={{ background: 'repeating-conic-gradient(#1a2244 0 25%, #10142a 0 50%) 0 0 / 12px 12px' }}
                          >
                            {t.anim?.idle?.frames?.length
                              ? <AnimPreview frames={t.anim.idle.frames} fps={t.anim.idle.fps} size={44} className="w-full h-full" style={{ width: '100%', height: '100%' }} />
                              : <img src={t.dataUrl} alt={t.name} className="w-full h-full object-contain" style={{ imageRendering: 'pixelated' }} />}
                            {takenBy && <span className="absolute inset-x-0 bottom-0 bg-coral text-abyss font-pixel text-[6px] truncate px-0.5">{takenBy.name}</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="mt-3 flex justify-center gap-1.5 flex-wrap">
                  {rosterR.map((p) => (
                    <span key={p.id} className={`font-pixel text-[8px] px-1.5 py-0.5 border-2 ${jumped.includes(p.id) ? 'border-teal text-teal' : 'border-edge text-dim'}`}>
                      {p.name}{jumped.includes(p.id) ? ' ✔' : ''}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          );
        })()}

        {/* ---------- жеребьёвка: все кубики видны сразу, бросают по очереди (зрители — в стороне) ---------- */}
        {s.phase === 'rollOff' && !s.rollOffWinner && !isRubg && (() => {
          const roster = s.players.filter((p) => !p.spect);
          return (
          <div className="absolute inset-0 flex items-center justify-center bg-[rgba(4,6,14,0.55)] z-10">
            <div className="pixel-panel pixel-corners pop-in p-6 max-w-lg w-full mx-4 text-center">
              <div className="font-display uppercase tracking-wider text-gold text-lg">Кто ходит первым?</div>
              <p className="text-[12px] text-dim mt-1 mb-1">Бросайте по очереди — у кого больше, тот и начинает. При равенстве — переброс.</p>
              <div className="flex justify-center gap-5 mt-4 mb-5 flex-wrap">
                {roster.map((p, i) => {
                  const val = s.rollOffValues[p.id];
                  const isRoller = i === s.rollOffIdx;
                  const mine = isRoller && p.id === me;
                  const theirs = isRoller && p.id !== me;
                  /* тряска показывается ТОЛЬКО когда она реально идёт: у себя — пока
                     держим кнопку или докручиваем; у соперника — пока приходят свежие
                     кадры shake. До нажатия кнопки все видят пустой кубик. */
                  const shaking = mine ? roShake || roWaiting : theirs && roRemoteShake;
                  const face = mine
                    ? (roShake || roWaiting ? roFace : val ?? roFace)
                    : theirs && roRemoteShake && st.diceShake
                      ? st.diceShake.a
                      : val ?? 0;
                  const color = PLAYER_COLORS[p.color];
                  return (
                    <div key={p.id} className="flex flex-col items-center gap-1.5">
                      {val !== undefined && !shaking ? (
                        <DieFace key={`${p.id}-${val}`} v={val} frame={color} dropping />
                      ) : shaking ? (
                        <DieFace v={face} frame={color} rolling />
                      ) : (
                        <DieFace v={0} frame={color} blank />
                      )}
                      <div className="font-display text-[10px] uppercase tracking-wide" style={{ color }}>{p.name}</div>
                      <div className="tick-label text-faint">
                        {val !== undefined ? `выпало ${val}` : isRoller ? (p.id === me ? 'ваш бросок' : 'бросает…') : 'ждёт очереди'}
                      </div>
                    </div>
                  );
                })}
              </div>
              {roster[s.rollOffIdx]?.id === me ? (
                <button
                  onPointerDown={startRoShake}
                  onPointerUp={endRoShake}
                  onPointerLeave={() => { if (roShake) endRoShake(); }}
                  disabled={roWaiting}
                  className={`btn-px pixel-corners btn-gold px-7 py-3 text-sm select-none touch-none ${roShake ? 'shake-hard' : ''}`}
                >
                  {Ic.dice(16)} {roShake ? 'ОТПУСТИТЕ — БРОСОК!' : roWaiting ? 'КУБИК КРУТИТСЯ…' : 'ДЕРЖИТЕ, ЧТОБЫ СМЕШАТЬ'}
                </button>
              ) : (
                <div className="font-pixel text-[9px] text-dim blink-hard">БРОСАЕТ {roster[s.rollOffIdx]?.name}…</div>
              )}
            </div>
          </div>
          );
        })()}

        {/* ---------- победитель жеребьёвки: каждый подтверждает старт (и берёт фишку) ----------
            В RUBG с САМОЛЁТОМ эта панель не нужна: прыжок = готовность (панель самолёта выше).
            Показывается только как фолбэк для старой сессии без самолёта. */}
        {s.phase === 'rollOff' && s.rollOffWinner && (!isRubg || !rubg?.plane) && (() => {
          const readyList = s.rollOffReady ?? [];
          const roster = s.players.filter((p) => !p.spect);
          const winnerP = s.players.find((p) => p.id === s.rollOffWinner);
          const allReady = roster.every((p) => readyList.includes(p.id));
          const mapToks = map.mapTokens ?? [];
          const needToken = mapToks.length > 0 && !mePlayer?.spect; // фишки заданы картой — выбор обязателен (зрителям — нет)
          const myTokenKey = s.players.find((p) => p.id === me)?.tokenKey;
          const tokenTakenBy = (tid: string) => s.players.find((p) => p.id !== me && p.tokenKey === tid);
          return (
            <div className="absolute inset-0 flex items-center justify-center bg-[rgba(4,6,14,0.6)] z-10">
              <div className="pixel-panel pixel-corners pop-in p-7 max-w-lg w-full mx-4 text-center">
                <span className="text-gold inline-block floaty">{isRubg ? '🪂' : isJourney ? Ic.pawn(40) : Ic.dice(40)}</span>
                <div className="font-pixel text-gold text-[11px] mt-3">{isRubg ? 'RUBG БЕЗ САМОЛЁТА — СТАРТ СО СТАРТОВОЙ ЯЧЕЙКИ' : isJourney ? (isSoloJourney ? 'ОДИНОКОЕ ПРИКЛЮЧЕНИЕ' : 'ВСЕ СТАРТУЮТ ОДНОВРЕМЕННО') : 'ПЕРВЫМ ХОДИТ'}</div>
                {isRubg ? (
                  <p className="text-[11px] text-dim mt-2">Фолбэк: сессия без самолёта. Ищите личные задания и ящики, следите за сжимающейся зоной. Побеждает ПОСЛЕДНИЙ ЖИВОЙ!</p>
                ) : isJourney ? (
                  <p className="text-[11px] text-dim mt-2">{isSoloJourney ? 'Играет ТОЛЬКО ХОСТ — все подключившиеся смотрят трансляцию. Жеребьёвки нет: фишка хоста идёт свободно от старта.' : isQuest ? 'Каждый играет ИНДИВИДУАНО и в СВОЁМ ТЕМПЕ: фишка идёт от общего старта свободно, вошёл в ячейку задания — играй лично (трансляции нет, другие не ждут). Побеждает первый, кто выполнит КОНЦОВКУ.' : 'Жеребьёвки нет — каждый ведёт СВОЮ фишку со старта. Кто ПЕРВЫМ пересечёт ячейку задания — у того оно и откроется, остальные будут смотреть.'}</p>
                ) : (
                  <div
                    className="font-display uppercase text-3xl mt-2"
                    style={{ color: winnerP ? PLAYER_COLORS[winnerP.color] : undefined }}
                  >
                    {winnerP?.name ?? '—'}
                  </div>
                )}
                {isSkill && <p className="text-[11px] text-magma mt-2">SKILL CHALLENGE: играть будет только хост — вы зритель{mePlayer?.spect ? ' (и вы тоже)' : ''}.</p>}
                {isSoloJourney && mePlayer?.spect && <p className="text-[11px] text-sky mt-2">JOURNEY: играет хост — вы зритель трансляции.</p>}
                {/* v0.135: карточку «Лор Френди» со экрана старта убрали — лор злодея игрок не узнаёт заранее */}
                {!isJourney && (
                  <div className="flex justify-center gap-4 mt-5 flex-wrap">
                    {roster.map((p) => (
                      <div key={p.id} className="flex flex-col items-center gap-1">
                        <DieFace v={s.rollOffValues[p.id] ?? 1} frame={PLAYER_COLORS[p.color]} dropping={p.id === s.rollOffWinner} />
                        <span className="font-display text-[9px] uppercase" style={{ color: PLAYER_COLORS[p.color] }}>{p.name}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-5 space-y-2 text-left">
                  {roster.map((p) => {
                    const isReady = readyList.includes(p.id);
                    const pTok = needToken && p.tokenKey ? mapToks.find((t) => t.id === p.tokenKey) : null;
                    return (
                      <div key={p.id} className={`flex items-center justify-between gap-2 hud-chip pixel-corners px-3 py-2 ${p.id === me && !isReady ? 'border-gold pulse-ring' : ''}`}>
                        <span className="font-display text-[11px] uppercase tracking-wide truncate" style={{ color: PLAYER_COLORS[p.color] }}>{p.name}</span>
                        {isReady ? (
                          <span className="font-pixel text-[8px] text-teal shrink-0 text-right">ГОТОВ ✓{pTok ? <span className="text-dim"> · {pTok.name}</span> : ''}</span>
                        ) : p.id === me ? (
                          <PxBtn small color="teal" disabled={needToken && !myTokenKey} onClick={() => { sfx.start(); dispatch({ t: 'rollOffReady', id: me }); }}>{Ic.play(12)} Старт игры</PxBtn>
                        ) : (
                          <span className="font-pixel text-[8px] text-faint">ЖДЁМ…</span>
                        )}
                      </div>
                    );
                  })}
                </div>

                {needToken && !readyList.includes(me) && (
                  <div className="mt-4 text-left">
                    <div className="font-display uppercase text-[11px] tracking-wider text-sky mb-2 flex items-center gap-1.5">
                      <span>{Ic.pawn(13)}</span> Выберите свою фишку
                    </div>
                    <div className="flex gap-2 flex-wrap justify-center">
                      {mapToks.map((t) => {
                        const takenBy = tokenTakenBy(t.id);
                        const mine = myTokenKey === t.id;
                        const off = !!takenBy;
                        return (
                          <button
                            key={t.id}
                            disabled={off}
                            onClick={() => { sfx.click(); dispatch({ t: 'token', id: me, tokenImg: t.dataUrl, tokenId: t.id }); }}
                            title={takenBy ? `${t.name} — уже у ${takenBy.name}` : t.name}
                            className={`relative w-14 h-14 border-[3px] p-1 transition-all ${off ? 'border-edge opacity-35 cursor-not-allowed' : mine ? 'border-gold shadow-[0_0_14px_rgba(255,207,63,0.35)] cursor-pointer' : 'border-edge hover:border-edge2 cursor-pointer'}`}
                            style={{ background: 'repeating-conic-gradient(#1a2244 0 25%, #10142a 0 50%) 0 0 / 12px 12px' }}
                          >
                            {t.anim?.idle?.frames?.length
                              ? <AnimPreview frames={t.anim.idle.frames} fps={t.anim.idle.fps} size={44} className="w-full h-full" style={{ width: '100%', height: '100%' }} />
                              : <img src={t.dataUrl} alt={t.name} className="w-full h-full object-contain" style={{ imageRendering: 'pixelated' }} />}
                            {takenBy && <span className="absolute inset-x-0 bottom-0 bg-coral text-abyss font-pixel text-[6px] truncate px-0.5">{takenBy.name}</span>}
                          </button>
                        );
                      })}
                    </div>
                    {!myTokenKey && <p className="font-pixel text-[8px] text-gold mt-2">СНАЧАЛА ФИШКА — ПОТОМ «СТАРТ ИГРЫ»</p>}
                    {mapToks.length < s.players.length && <p className="font-pixel text-[8px] text-coral mt-1">ФИШЕК ({mapToks.length}) МЕНЬШЕ, ЧЕМ ИГРОКОВ ({s.players.length}) — ХОСТУ НУЖНО ДОБАВИТЬ В РЕДАКТОРЕ!</p>}
                  </div>
                )}

                <div className={`font-pixel text-[9px] mt-4 ${allReady ? 'text-teal' : 'text-dim blink-hard'}`}>
                  {allReady ? 'СТАРТ!' : `ГОТОВЫ ${readyList.length} ИЗ ${roster.length}`}
                </div>
              </div>
            </div>
          );
        })()}

        {/* ---------- v0.123 FRENDY: крик фразочки (слышат ВСЕ) + вспышка удара/поимки ---------- */}
        {frendyShout && (
          <div key={frendyShout.ts} className="absolute inset-x-0 top-16 z-30 flex justify-center pointer-events-none px-3">
            <div className="frendy-shout font-display uppercase text-base md:text-xl text-[#ff5d73] bg-[rgba(7,9,18,0.88)] border-2 border-[#ff5d73]/60 pixel-corners px-5 py-2.5 text-center max-w-[92vw]">
              😈 «{frendyShout.text}»
            </div>
          </div>
        )}
        {frendyFlash > 0 && Date.now() - frendyFlash < 850 && (
          <div key={frendyFlash} className="frendy-flash absolute inset-0 z-30 pointer-events-none" style={{ boxShadow: 'inset 0 0 140px 50px rgba(255,45,45,0.6)' }} />
        )}
        {/* ---------- v0.123 FRENDY: подсказка у печи + окно «Сжечь микросхему» ---------- */}
        {isFrendy && nearFurnace && !furnOpen && s?.phase === 'playing' && mePlayer?.alive && !mePlayer.spect && (
          <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
            <span className="hud-chip pixel-corners px-3 py-1.5 font-display text-[11px] text-[#ff8b3f] bg-[rgba(7,9,18,0.9)] border-2 border-[#ff8b3f]/50">🔥 ПЕЧЬ ФРЕНДИ — <b className="text-paper">E</b> · джойстик · клик</span>
          </div>
        )}
        {/* ---------- v0.144 FRENDY: подсказка у ПРИСТАВКИ + окно «приставка + рюкзак» ---------- */}
        {isFrendy && nearConsole && !consoleOpen && !nearFurnace && s?.phase === 'playing' && mePlayer?.alive && !mePlayer.spect && (
          <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
            <span className="hud-chip pixel-corners px-3 py-1.5 font-display text-[11px] text-[#8fd0ff] bg-[rgba(7,9,18,0.9)] border-2 border-[#8fd0ff]/50">🎮 ПРИСТАВКА — <b className="text-paper">E</b> · джойстик · клик</span>
          </div>
        )}
        {/* ---------- v0.141 FRENDY: подсказка у ПРЕДМЕТА на земле (поднять) ---------- */}
        {isFrendy && nearItem && !furnOpen && !invOpen && s?.phase === 'playing' && !dlgNpcId && (
          <div className="absolute bottom-28 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
            <span className="hud-chip pixel-corners px-3 py-1.5 font-display text-[11px] text-[#d8b95c] bg-[rgba(7,9,18,0.9)] border-2 border-[#a0843c]/50">
              ✋ ПОДНЯТЬ {nearItem.kind === 'frendyChip' ? <>МИКРОСХЕМУ <ChipArt px={12} className="inline-block align-[-2px]" /></> : nearItem.kind === 'dendyCart' ? '📼 КАРТРИДЖ' : `«${RUBG_ITEMS[nearItem.kind].name}»`} — <b className="text-paper">{pickupKeyLbl}</b> · джойстик · клик{/* v0.147: клавиша живая — была захардкожена E, хотя подъём перенастраивается */}
            </span>
          </div>
        )}
        {/* ---------- v0.148: ПОЛЁТ ПОДНЯТОГО ПРЕДМЕТА к кнопке «Инвентарь» (вверху экрана) —
            «попал в инвентарь»; отскок «НЕ ВЛЕЗ В РЮКЗАК» теперь рисует сам мир (прыгает предмет на земле) ---------- */}
        {pickupFly && (
          <div key={pickupFly.key} className="frendy-pickup-fly fixed z-30 pointer-events-none" style={{ left: pickupFly.sx, top: pickupFly.sy, ['--fly-dx' as string]: `${pickupFly.dx}px`, ['--fly-dy' as string]: `${pickupFly.dy}px` }}>
            {pickupFly.node}
          </div>
        )}
        {/* ---------- v0.132 ЭПИЛОГ «СЕКРЕТНЫЕ МАТЕРИАЛЫ» ---------- */}
        {epiMode && epi && epi.stage !== 'talk' && epi.stage !== 'done' && (
          /* ЗАДАНИЕ хоста — в ЛЕВОМ УГЛУ, появляется (pop-in). Остальные тоже видят. */
          <div className="absolute top-14 left-3 z-40 pop-in pointer-events-none max-w-[280px]">
            <div className="border-[3px] border-gold/70 bg-[rgba(7,9,18,0.92)] pixel-corners px-3 py-2">
              <div className="font-display uppercase text-[10px] text-gold tracking-wider">📁 S-файлы — задание</div>
              <div className="text-[12px] text-paper leading-snug mt-1">
                {epi.stage === 'walk' ? (
                  <>Агенты на месте. <b className="text-gold">Молдер</b> направляется к печи…</>
                ) : (
                  <>Подойти к <b className="text-gold">МОЛДЕРУ</b> у печи и поговорить {isHost ? <>(<b className="text-paper">E</b> · джойстик · клик по Молдеру)</> : <>— ведёт <b className="text-paper">хост</b> (Салли)</>}</>
                )}
              </div>
              {isHost && epi.stage === 'idle' && <div className="font-pixel text-[9px] text-faint mt-1">Ты ведёшь САЛЛИ как свою фишку — подойди и жми E (или A на джойстике, или клик по Молдеру)</div>}
            </div>
          </div>
        )}
        {epiMode && epiNearAlder && epi?.stage !== 'talk' && (
          <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
            <span className="hud-chip pixel-corners px-3 py-1.5 font-display text-[11px] text-teal bg-[rgba(7,9,18,0.9)] border-2 border-teal/50">🕵️ МОЛДЕР — поговорить: <b className="text-paper">E</b> · джойстик · клик</span>
          </div>
        )}
        {epiTalk && (
          <AgentsVn
            idx={epiTalk.talkIdx}
            isHost={isHost}
            onNext={(all) => dispatch({ t: 'epiTalkNext', id: me, all })}
          />
        )}
        {/* ---------- v0.134 ФИНАЛ «СЕКРЕТНЫЕ МАТЕРИАЛЫ» (после разговора агентов): тёмный экран
            с «машинкой» (executive producer SERGIO ENERGO + to be continued...), мгновенные
            титры, стингер — финальная панель под ними скрыта, показывается после всего ---------- */}
        {xfOpen && s && map && (
          <XFinale
            map={map}
            sess={s}
            onDone={() => setXfOpen(false)}
          />
        )}
        {/* ---------- v0.141 FRENDY: ОКНО ПЕЧИ — ДВА ОКНА РЯДОМ: печь + DIABLO-рюкзак ---------- */}
        {isFrendy && furnOpen && (() => {
          const strong = (s?.frendy?.strongUntil ?? 0) > Date.now();
          return (
            <FrendyFurnaceModal
              onClose={() => setFurnOpen(false)}
              items={mePlayer?.items ?? []}
              cartArtOf={frendyCartArtOf}
              near={!!nearFurnace}
              strong={strong}
              burned={s?.frendy?.burned ?? 0}
              total={s?.frendy?.total ?? 0}
              hpFull={(mePlayer?.hp ?? 100) >= 100}
              dispatches={{
                burn: (itemId) => { if (me) dispatch({ t: 'frendyBurn', id: me, itemId }); },
                use: (itemId) => { if (me) dispatch({ t: 'frendyUse', id: me, itemId }); },
                drop: (itemId) => { if (me) dispatch({ t: 'frendyDrop', id: me, itemId }); },
                move: (itemId, gx, gy) => { if (me) dispatch({ t: 'frendyInvMove', id: me, itemId, gx, gy }); },
              }}
            />
          );
        })()}
        {/* ---------- v0.144 FRENDY: ОКНО ПРИСТАВКИ — приставка + DIABLO-рюкзак ----------
            v0.145: фото и РЕГИОН приставки — по её родному ромы (NES/Dendy/Famicom) */}
        {isFrendy && consoleOpen && nearConsole && s && map && (() => {
          const idx = nearConsole.idx;
          const cartTask = frendyCartTaskIdx(s, map, idx);
          const busy = Object.values(s.qJobs ?? {}).some((j) => j.cellIdx === idx);
          const cartDef = cartTask !== null ? (s.sessionTasks[cartTask] ?? map.cells[cartTask]?.task ?? null) : null;
          const cartRom = cartDef ? st.roms.find((r) => r.id === cartDef.romId) : undefined;
          const nativeTask = map.cells[idx]?.task ?? null;
          const nativeRom = nativeTask ? st.roms.find((r) => r.id === nativeTask.romId) : undefined;
          return (
            <FrendyConsoleModal
              onClose={() => setConsoleOpen(false)}
              cellIdx={idx}
              items={mePlayer?.items ?? []}
              cartTaskIdx={cartTask}
              busy={busy}
              cartImgSrc={cartRom ? cartImgSrcOf(cartRom) : null}
              cartTitle={cartDef?.title ?? null}
              hpFull={(mePlayer?.hp ?? 100) >= 100}
              consoleImgSrc={(nativeRom && frendyConsoleImgOfRegion(cartRegionOfRom(nativeRom.ext, nativeRom.fileName))) || frendyConsoleImg(idx)}
              /* регион для ПРОВЕРКИ — тот же штамп, что у движка (TaskDef.cartRegion);
                 фото приставки — по рому (работает и для старых карт) */
              consoleRegion={nativeTask?.cartRegion ?? null}
              dispatches={{
                insert: (itemId) => { if (me) dispatch({ t: 'frendyCartInsert', id: me, cellIdx: idx, itemId }); },
                powerOn: () => { if (me) { dispatch({ t: 'frendyPowerOn', id: me, cellIdx: idx }); setConsoleOpen(false); } },
                use: (itemId) => { if (me) dispatch({ t: 'frendyUse', id: me, itemId }); },
                drop: (itemId) => { if (me) dispatch({ t: 'frendyDrop', id: me, itemId }); },
                move: (itemId, gx, gy) => { if (me) dispatch({ t: 'frendyInvMove', id: me, itemId, gx, gy }); },
                cartArt: frendyCartArtOf,
              }}
            />
          );
        })()}
        {/* ---------- v0.124 FRENDY: интро-катсцена в начале раунда (появление + фраза + исчезновение) ---------- */}
        {frendyIntro && <FrendyIntroCine onDone={() => setFrendyIntro(false)} />}
        {/* ---------- v0.124: титры (все режимы) + во FRENDY перед ними победная катсцена; в конце стингер Френди ---------- */}
        {creditsOpen && s && map && (
          <EndCredits
            map={map}
            sess={s}
            isFrendy={isFrendy}
            onClose={() => setCreditsOpen(false)}
            /* v0.132 ЭПИЛОГ: во FRENDY-победе после стингера игра НЕ заканчивается —
               запускается сцена «Секретные материалы» (диспатчит только хост) */
            onEpilogue={() => {
              setCreditsOpen(false);
              if (room?.isHost && me) dispatch({ t: 'frendyEpilogue', id: me });
            }}
          />
        )}
        {/* ---------- победитель ---------- */}
        {s.phase === 'over' && !creditsOpen && !xfOpen && ( // v0.124: пока идут титры/финальные катсцены — панель под ними скрыта; v0.134: и пока идёт финал «Секретные материалы»
          <div className="absolute inset-0 flex items-center justify-center bg-[rgba(4,6,14,0.78)] z-30 overflow-hidden">
            {[...Array(36)].map((_, i) => (
              <span
                key={i}
                className="confetti-bit w-2.5 h-2.5"
                style={{
                  left: `${(i * 137) % 100}%`,
                  background: PLAYER_COLORS[i % PLAYER_COLORS.length],
                  animationDuration: `${2.2 + (i % 5) * 0.5}s`,
                  animationDelay: `${(i % 8) * 0.3}s`,
                }}
              />
            ))}
            <div className="pixel-panel pixel-corners pop-in p-8 text-center max-w-md mx-4 relative">
              <span className="text-gold inline-block floaty">{Ic.trophy(48)}</span>
              {isSkill ? (
                <>
                  <div className={`font-pixel text-sm mt-3 title-glow ${winner ? 'text-teal' : 'text-coral'}`}>
                    {winner ? 'SKILL CHALLENGE ПРОЙДЕН' : 'SKILL CHALLENGE ПРОВАЛЕН'}
                  </div>
                  <div className="font-display uppercase text-2xl text-paper mt-2" style={{ color: winner ? PLAYER_COLORS[winner.color] : undefined }}>
                    {winner?.name ?? 'РЕСУРСЫ ИСЧЕРПАНЫ'}
                  </div>
                  <p className="text-[12px] text-dim mt-2">
                    {winner
                      ? `${winner.name} сыграл ${s.mapless?.total ?? SKILL_TURNS} случайных игр — ресурсы на месте! Финальный капитал: ${coinsStr(winner.coinsLeft ?? 0)}`
                      : `Ресурсы исчерпаны раньше, чем сыграны все ${s.mapless?.total ?? SKILL_TURNS} игр.`}
                  </p>
                </>
              ) : isFrendy ? (() => {
                /* v0.123 FRENDY: свой финал — сожгли все микросхемы (победа) или все погибли */
                const won = !!frendy?.won;
                return (
                  <>
                    <div className={`font-pixel text-sm mt-3 title-glow ${won ? 'text-teal' : 'text-coral'}`}>
                      {won ? 'ФРЕНДИ ПОВЕРЖЕН!' : 'КОШМАР ПОБЕДИЛ'}
                    </div>
                    <div className="font-display uppercase text-2xl text-paper mt-2" style={{ color: won && winner ? PLAYER_COLORS[winner.color] : undefined }}>
                      {won ? (winner ? winner.name : 'ПОБЕДА') : 'ВСЕ ПОГИБЛИ…'}
                    </div>
                    <p className="text-[12px] text-dim mt-2">
                      {won
                        ? `Все ${frendy?.total ?? '?'} микросхем из кости Френди сожжены в печи — хеллоуин спасён!`
                        : 'Френди утащил последнего игрока в свой кошмар. В следующий раз жгите микросхемы быстрее… и не забывайте про кофе ☕'}
                    </p>
                  </>
                );
              })() : isQuizovo ? (() => {
                /* v0.163 QUIZowo: финал — ТАБЛИЦА МЕСТ по очкам (конкурс: победитель по счёту, равенство — ничья) */
                const ranked = [...s.players].filter((p) => !p.spect).sort((a, b) => (b.points ?? 0) - (a.points ?? 0) || a.name.localeCompare(b.name));
                return (
                  <>
                    <div className={`font-pixel text-sm mt-3 title-glow ${winner ? 'text-teal' : 'text-gold'}`}>
                      {winner ? 'ВСЕ КВИЗЫ ПРОЗВУЧАЛИ!' : 'НИЧЬЯ'}
                    </div>
                    <div className="font-display uppercase text-2xl text-paper mt-2" style={{ color: winner ? PLAYER_COLORS[winner.color] : undefined }}>
                      {winner ? `${winner.name} — ПОБЕДИТЕЛЬ!` : 'ОЧКИ РАВНЫ'}
                    </div>
                    <div className="mt-4 space-y-1.5 max-w-xs mx-auto text-left">
                      {ranked.map((p, i) => (
                        <div key={p.id} className={`flex items-center gap-2 px-3 py-1.5 border-2 ${p.id === winner?.id ? 'border-gold bg-gold/5' : 'border-edge'}`}>
                          <span className="font-pixel text-[9px] text-faint w-5 text-center shrink-0">{i + 1}</span>
                          <span className="w-3 h-3 shrink-0 border border-abyss" style={{ background: PLAYER_COLORS[p.color] }} />
                          <span className="font-display uppercase text-[11px] text-paper flex-1 truncate">{p.name}{p.id === me ? ' (вы)' : ''}</span>
                          <span className="font-pixel text-[10px] text-gold">⭐ {p.points ?? 0}</span>
                        </div>
                      ))}
                    </div>
                    <p className="text-[11px] text-faint mt-3">Конкурс квизов завершён — все вопросы карты прозвучали</p>
                  </>
                );
              })() : s.ending ? (() => {
                const e = (map.endings ?? []).find((x) => x.id === s.ending!.endingId);
                const ep = s.players.find((x) => x.id === s.ending!.playerId);
                return (
                  <>
                    <div className={`font-pixel text-sm mt-3 title-glow ${winner ? 'text-teal' : 'text-coral'}`}>
                      {winner ? `КОНЦОВКА: ${e?.name ?? '?'}` : 'QUEST ПРОВАЛЕН'}
                    </div>
                    <div className="font-display uppercase text-2xl text-paper mt-2" style={{ color: ep ? PLAYER_COLORS[ep.color] : undefined }}>
                      {ep?.name ?? 'РЕСУРСЫ ИСЧЕРПАНЫ'}
                    </div>
                    {e?.desc && <p className="text-[12px] text-dim mt-2">{e.desc}</p>}
                    {!winner && <p className="text-[12px] text-dim mt-2">Ресурсы исчерпаны — квест остался незавершённым.</p>}
                  </>
                );
              })() : isQuest && !winner ? (() => {
                /* v0.66: честное «QUEST ПРОВАЛЕН» вместо классического «ПОБЕДА · НИЧЬЯ»
                   (s.ending пишется только при победе). v0.67: причина «Заданий
                   провалено…» УДАЛЕНА — поражение по лимиту провалов больше не
                   существует, квест проигрывается только на нуле HP/ресурсов. */
                const dead = s.players.filter((p) => !p.alive);
                const hpP = dead.find((p) => (p.hp ?? RUBG_HP_MAX) <= 0);
                const loser = hpP ?? dead[0];
                const cause = hpP
                  ? 'Полоска HP опустилась до нуля — квест остался незавершённым.'
                  : 'Ресурсы исчерпаны — квест остался незавершённым.';
                return (
                  <>
                    <div className="font-pixel text-sm mt-3 title-glow text-coral">QUEST ПРОВАЛЕН</div>
                    <div className="font-display uppercase text-2xl text-paper mt-2" style={{ color: loser ? PLAYER_COLORS[loser.color] : undefined }}>
                      {loser?.name ?? 'РЕСУРСЫ ИСЧЕРПАНЫ'}
                    </div>
                    <p className="text-[12px] text-dim mt-2">{cause}</p>
                  </>
                );
              })() : isBogach && !winner ? (() => {
                /* v0.118 VERSUS: задания кончились — честная НИЧЬЯ (не «ПОБЕДА»);
                   движок пишет s.winner = null в bogachFallback, когда непройденных
                   вариантов не осталось ни у одной ячейки, а живых больше одного */
                const liv = s.players.filter((p) => p.alive);
                return (
                  <>
                    <div className="font-pixel text-sm mt-3 title-glow text-paper">НИЧЬЯ</div>
                    <div className="font-display uppercase text-2xl text-paper mt-2">ВСЕ ЗАДАНИЯ ПРОЙДЕНЫ</div>
                    <p className="text-[12px] text-dim mt-2">
                      Задания на карте кончились (на ячейке может быть до трёх), а сильнейшего выявить не удалось — слава делится поровну.
                      {liv.length > 0 && ` Финальный капитал: ${liv.map((p) => `${p.name} — ${coinsStr(p.coinsLeft ?? 0)}`).join(' · ')}`}
                    </p>
                  </>
                );
              })() : isMapless ? (
                <>
                  <div className={`font-pixel text-sm mt-3 title-glow ${winner ? 'text-teal' : 'text-coral'}`}>
                    {winner ? 'ЧЕЛЛЕНДЖ ПРОЙДЕН!' : 'ЧЕЛЛЕНДЖ ПРОВАЛЕН'}
                  </div>
                  <div className="font-display uppercase text-2xl text-paper mt-2" style={{ color: winner ? PLAYER_COLORS[winner.color] : undefined }}>
                    {winner?.name ?? 'РЕСУРСЫ ИСЧЕРПАНЫ'}
                  </div>
                  <p className="text-[12px] text-dim mt-2">
                    {winner
                      ? `Все ${s.mapless?.total ?? '?'} матчей сыграны! Финальный капитал: ${coinsStr(winner.coinsLeft ?? 0)}`
                      : 'Ресурсы исчерпаны раньше, чем сыграны все матчи.'}
                  </p>
                </>
              ) : (
                <>
                  <div className="font-pixel text-gold text-sm mt-3 title-glow">ПОБЕДА</div>
                  <div className="font-display uppercase text-2xl text-paper mt-2" style={{ color: winner ? PLAYER_COLORS[winner.color] : undefined }}>
                    {winner?.name ?? 'НИЧЬЯ'}
                  </div>
                  <p className="text-[12px] text-dim mt-2">
                    {winner ? 'Соперники остались без ресурсов. Поле покорено!' : 'Ресурсы исчерпали все — партия annullée.'}
                  </p>
                </>
              )}
              <div className="flex gap-3 justify-center mt-6 flex-wrap">
                {room.isHost && (
                  <PxBtn
                    color="teal"
                    title="Запустить ЭТУ ЖЕ карту заново с этой же компанией: все ресурсы, микросхемы и ячейки — с нуля"
                    onClick={() => { if (me) dispatch({ t: 'restartGame', id: me }); }}
                  >
                    {Ic.rotate(14)} Заново
                  </PxBtn>
                )}
                {room.isHost && <GhostBtn onClick={() => void saveSessionSnapshot(`${map.name} · итог`)}>{Ic.save(13)} В архив</GhostBtn>}
                {/* v0.199: МЕДАЛЬ ФРЕНДИ — файл для проекта S-файлы (заказчик: «при победе над Френди
                    остается медаль… я в другом чате подсуну этот файл в репозиторий s-files, и сделаю
                    так, что он будет совместим: медаль нужна для Салли и Молдера») */}
                {isFrendy && !!frendy?.won && (
                  <PxBtn color="gold" title="Сохранить МЕДАЛЬ ФРЕНДИ файлом (s-medal-frendy-…json) — положи его в проект S-файлы: Салли и Молдер увидят медаль за победу над Френди" onClick={saveFrendyMedal}>
                    🏅 Медаль Френди
                  </PxBtn>
                )}
                <PxBtn onClick={() => { st.leaveRoom(); st.setScreen('menu'); }}>{Ic.home(14)} В меню</PxBtn>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ---------- карточка бонуса/ловушки ---------- */}
      {s.pendingCard && !peekMap && (
        <Modal title={s.pendingCard.card.kind === 'bonus' ? 'Карточка бонуса' : 'Карточка ловушки'} icon={s.pendingCard.card.kind === 'bonus' ? Ic.star(16) : Ic.skull(16)} w="max-w-md" locked>
          <div className="text-center">
            <img
              src={cardImg ?? cardArt(s.pendingCard.card.kind === 'joy' ? 'bonus' : s.pendingCard.card.kind, s.pendingCard.card.name, s.pendingCard.card.id.length)}
              alt={s.pendingCard.card.name}
              className="mx-auto border-[3px] border-edge max-h-44 object-contain pop-in"
            />
            <div className="font-display uppercase text-xl mt-3" style={{ color: s.pendingCard.card.kind === 'bonus' ? '#2ee6a8' : '#ff5d73' }}>
              {s.pendingCard.card.name}
            </div>
            <p className="text-[13px] text-dim mt-1.5">{s.pendingCard.card.desc}</p>
            <div className="hud-chip pixel-corners inline-block px-3 py-1.5 mt-3">
              <span className="font-display text-[11px] uppercase text-gold">{effectLabel(s.pendingCard.card.effect)}</span>
            </div>
            <div className="mt-5">
              {s.pendingCard.player === me ? (
                <PxBtn color={s.pendingCard.card.kind === 'bonus' ? 'teal' : 'coral'} onClick={() => dispatch({ t: 'cardAck', id: me })}>{Ic.check(14)} Принять судьбу</PxBtn>
              ) : (
                <span className="font-pixel text-[8px] text-dim blink-hard">
                  {s.players.find((p) => p.id === s.pendingCard!.player)?.name} читает карточку…
                </span>
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* ---------- челлендж: не размонтируется под картой мира, чтобы эмулятор не сбрасывался ---------- */}
      {ch && task && (
        <div className={peekMap ? 'hidden' : undefined}>
        <Modal
          title={isMapless && s.mapless ? `Матч ${Math.min(s.mapless.done + 1, s.mapless.total)} · ${task.title}` : `Ячейка №${ch.cellIdx + 1} · ${task.title}`}
          icon={Ic.cart(16)}
          w={taskWinSize === 1 ? 'max-w-6xl' : taskWinSize === -1 ? 'max-w-2xl' : 'max-w-4xl'}
          locked
        >
          {/* v0.56: размер окна задания — «−»/«Стд»/«＋»; v0.100: слева — кто играет, с мини-иконкой */}
          <div className="flex items-center justify-between gap-3 mb-2 flex-wrap">
            <span className="hud-chip pixel-corners px-2.5 py-1.5 font-display text-[10px] uppercase text-gold flex items-center gap-1.5 min-w-0" title="Игрок, который выполняет это задание">
              {active && <><PlayerIcon pid={active.id} size={18} /> ИГРАЕТ: {active.name}</>}
            </span>
            {timerBadge}
            {winTimerBadge}
            {taskSizeBtns}
          </div>
          {/* v0.171: мышь с джойстика в окне задания — состояние и кнопка-тумблер (у своего задания) */}
          {myTurn && listGamepads().length > 0 && (
            <div className="font-pixel text-[9px] text-gold mb-1.5 leading-snug">
              {padMouseOffUi
                ? <>🎮 Мышь с джойстика ВЫКЛЮЧЕНА — <span className="text-paper">{padToggleHint}</span> включит обратно</>
                : <>{PAD_MOUSE_HINT} — клики по панели вверху и окнам; на экране игры R1/R2 — игровые триггеры · <span className="text-paper">{padToggleHint}</span> — мышь вкл/выкл</>}
            </div>
          )}
          <div className="grid md:grid-cols-[220px_1fr] gap-4">
            <div className="space-y-3">
              <img
                src={taskImg ?? (taskRom ? cartImgSrcOf(taskRom) : null) ?? cartridgeArt(task.title, romName, ch.cellIdx)}
                alt={task.title}
                className="w-full border-[3px] border-edge object-cover"
              />
              {/* v0.147: цепочка картинки — СПЕЦ.картинка из редактора заданий → ОБЛОЖКА рома → рисованая заглушка (заказчик: «если к картриджу приложена обложка — пусть отображается она; если спец.картинка сохранена — приоритет к ней»; раньше обложка рома тут вообще не показывалась) */}
              <div className="min-w-0">
                <TaskDesc text={task.desc} label="Задание" />
              </div>
              <div className="tick-label text-faint">Ром: {romName} · {consoleLabel(taskRom?.ext)}</div>
              {ownerName && owner !== active?.id && (
                <div className="hud-chip pixel-corners px-3 py-2 text-[11px] text-magma border-magma">
                  Хозяин ячейки: {ownerName} — потраченные ресурсы уйдут ему
                </div>
              )}
              {/* «Глянуть карту мира» — снова доступна в режиме комнат: неоткрытое скрывает туман */}
              <GhostBtn small onClick={() => setPeekMap(true)}>{Ic.map(12)} Глянуть карту мира</GhostBtn>
              {myTurn && ch.status !== 'choose' && !controlsLocked && (
                <GhostBtn small onClick={() => setControlsOpen(true)}>{Ic.gear(12)} Управление</GhostBtn>
              )}
              {/* звук эмулятора — всегда под кнопкой «Управление»: и при запуске, и во время задания */}
              {myTurn && ch.status !== 'choose' && <EmuVolumeChip />}
              {controlsLocked && (
                <div className="hud-chip pixel-corners px-3 py-2 text-[10px] text-magma border-magma">
                  {lockChipText}
                </div>
              )}
            </div>

            <div className="min-w-0">
              {ch.status === 'choose' && (
                <div>
                  {myTurn ? (
                    <div>
                      <div className="font-display uppercase text-sm text-paper mb-3">Чем платите за задание?</div>
                      <div className={`grid ${coinsActive ? 'sm:grid-cols-3' : 'grid-cols-2'} gap-3`}>
                        {!coinsOnly && (
                          <button
                            onClick={() => { sfx.coin(); dispatch({ t: 'chooseMode', id: me, mode: 'time' }); }}
                            disabled={(mePlayer?.secLeft ?? 0) <= 0}
                            className="pixel-panel pixel-corners p-4 text-left hover:border-sky hover:-translate-y-0.5 transition-all cursor-pointer group disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:translate-y-0 disabled:hover:border-edge"
                          >
                            <span className="text-sky">{Ic.clock(22)}</span>
                            <div className="font-display uppercase text-paper group-hover:text-sky mt-2">Время</div>
                            <div className="font-pixel text-[10px] text-sky mt-1">{fmtClock(mePlayer?.secLeft ?? 0)}</div>
                            <div className="text-[10px] text-dim mt-1.5">{(mePlayer?.secLeft ?? 0) <= 0 ? 'Время исчерпано — ресурс недоступен' : 'Таймер стартует по кнопке «Запуск задания».'}</div>
                          </button>
                        )}
                        {!coinsOnly && (
                          <button
                            onClick={() => { sfx.coin(); dispatch({ t: 'chooseMode', id: me, mode: 'tries' }); }}
                            disabled={(mePlayer?.triesLeft ?? 0) <= 0}
                            className="pixel-panel pixel-corners p-4 text-left hover:border-gold hover:-translate-y-0.5 transition-all cursor-pointer group disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:translate-y-0 disabled:hover:border-edge"
                          >
                            <span className="text-gold">{Ic.target(22)}</span>
                            <div className="font-display uppercase text-paper group-hover:text-gold mt-2">Попытки</div>
                            <div className="font-pixel text-[10px] text-gold mt-1">{mePlayer?.triesLeft ?? 0} ПОП.</div>
                            <div className="text-[10px] text-dim mt-1.5">{(mePlayer?.triesLeft ?? 0) <= 0 ? 'Попытки исчерпаны — ресурс недоступен' : 'Запуск = 1 попытка, каждый перезапуск — ещё одна.'}</div>
                          </button>
                        )}
                        {coinsActive && (
                          <button
                            onClick={() => { sfx.coin(); dispatch({ t: 'chooseMode', id: me, mode: 'coins' }); }}
                            className="pixel-panel pixel-corners p-4 text-left hover:border-teal hover:-translate-y-0.5 transition-all cursor-pointer group"
                          >
                            <span className="text-teal"><Coin size={20} /></span>
                            <div className="font-display uppercase text-paper group-hover:text-teal mt-2">Монеты</div>
                            <div className="font-pixel text-[10px] text-teal mt-1"><CoinRow value={mePlayer?.coinsLeft ?? 0} size={11} /></div>
                            <div className="text-[10px] text-dim mt-1.5">Во время игры ничего не тратится: победа +{map.taskWinCoins ?? 0}<Coin size={9} /> · пропуск {map.skipCoins ?? 5}<Coin size={9} />.</div>
                          </button>
                        )}
                      </div>
                      <div className="mt-3 flex justify-end gap-2 flex-wrap">
                        {coinsActive && (
                          <GhostBtn onClick={() => dispatch({ t: 'skip', id: me, instant: true, resource: 'coins', spentMs: 0, loads: 0 })} disabled={(mePlayer?.coinsLeft ?? 0) > 0 && (mePlayer?.coinsLeft ?? 0) < skipCoinsNeed}>
                            {Ic.bolt(12)} Сразу пропустить · {skipCoinsNeed}<Coin size={10} />
                          </GhostBtn>
                        )}
                        {!coinsOnly && (
                          <>
                            <GhostBtn onClick={() => dispatch({ t: 'skip', id: me, instant: true, resource: 'time', spentMs: 0, loads: 0 })} disabled={(mePlayer?.secLeft ?? 0) < 60}>
                              {Ic.bolt(12)} Сразу пропустить · {skipNeed} мин
                            </GhostBtn>
                            <GhostBtn onClick={() => dispatch({ t: 'skip', id: me, instant: true, resource: 'tries', spentMs: 0, loads: 0 })} disabled={(mePlayer?.triesLeft ?? 0) <= 0}>
                              {Ic.bolt(12)} Сразу пропустить · {skipNeed} поп.
                            </GhostBtn>
                          </>
                        )}
                      </div>
                      <div className="mt-2 space-y-2">
                        {immuneBtns}
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-10">
                      <span className="font-pixel text-[9px] text-dim blink-hard">{active?.name} ВЫБИРАЕТ РЕСУРС…</span>
                    </div>
                  )}
                </div>
              )}

              {ch.status !== 'choose' && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`hud-chip pixel-corners px-3 py-1.5 font-display text-[11px] uppercase flex items-center gap-1.5 ${ch.mode === 'time' ? 'text-sky' : ch.mode === 'coins' ? 'text-teal' : ch.mode === 'hp' ? 'text-coral' : 'text-gold'}`}>
                      {ch.mode === 'time' ? Ic.clock(13) : ch.mode === 'coins' ? <Coin size={13} /> : ch.mode === 'hp' ? <span>❤</span> : Ic.target(13)} {ch.mode === 'time' ? 'Режим времени' : ch.mode === 'coins' ? 'Монетная игра' : ch.mode === 'hp' ? 'Ресурс: полоска HP' : 'Режим попыток'}
                    </span>
                    {ch.mode === 'hp' && (
                      <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-coral" title="HP-режим: плата по итогам — перезапуски бесплатны">
                        ❤ HP {Math.round(mePlayer?.hp ?? 100)}% · победа +{RUBG_WIN_HP}% · поражение/пропуск −{RUBG_LOSE_HP}%
                      </span>
                    )}
                    {ch.mode === 'coins' && (
                      <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-teal" title="Монеты платятся по итогам: победа — награда, пропуск — цена">
                        <CoinRow value={mePlayer?.coinsLeft ?? 0} size={11} /> · победа +{map.taskWinCoins ?? 0}<Coin size={9} /> · пропуск {map.skipCoins ?? 5}<Coin size={9} /> · перезапуски бесплатны
                      </span>
                    )}
                    {info && ch.mode === 'time' && (
                      <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-sky">
                        {fmtClock(Math.max(0, (mePlayer?.secLeft ?? 0) - info.ms / 1000))} · потрачено {info.min} мин
                      </span>
                    )}
                    {info && ch.mode === 'tries' && (
                      <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[10px] text-gold">
                        ОСТАЛОСЬ: {Math.max(0, (mePlayer?.triesLeft ?? 0) - info.loads)} ПОП. · ЗАГРУЗОК {info.loads}
                      </span>
                    )}
                    {ch.status === 'voting' && (
                      <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[9px] text-teal blink-hard">
                        ГОЛОСА: {ch.approvals.length}/{votesNeed}
                      </span>
                    )}
                    {task?.chaos && (
                      <span
                        className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[9px] text-magma"
                        title={CHAOS_LIST.find((c) => c.kind === task.chaos)?.desc}
                      >
                        😈 {chaosLabel(task.chaos)}
                      </span>
                    )}
                    {task?.joy && (() => {
                      const jm = JOY_LIST.find((j) => j.id === task.joy);
                      return jm ? (
                        <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[9px] text-teal" title={jm.desc}>
                          🎉 {jm.name}
                        </span>
                      ) : null;
                    })()}
                  </div>

                  <div className="grid lg:grid-cols-[1fr_190px] gap-3 items-start">
                    <div className="min-w-0">
                      {myTurn ? (
                        <>
                          <div className="flex items-center justify-between mb-1.5 gap-2">
                            <span className="tick-label text-faint">
                              {isFs ? 'ESC — выход из полного экрана' : ch.paused ? 'эмулятор на паузе' : ''}
                            </span>
                            <GhostBtn small onClick={toggleFs}>
                              {isFs ? Ic.cross(12) : Ic.map(12)} {isFs ? 'Свернуть' : 'Во весь экран'}
                            </GhostBtn>
                          </div>
                          <div ref={emuWrapRef} className={isFs ? 'bg-[#05070f] h-full w-full flex items-center justify-center p-4' : ''}>
                            <div style={isFs ? { width: `min(92vw, calc(88vh * ${consoleAspect(taskRom?.ext === 'sega' ? segExt : taskRom?.ext).toFixed(4)}))` } : undefined}>
                        {romBuf ? (
                          <SegaBox
                            key={emuKey}
                            romData={romBuf}
                            ext={segExt}
                            core={isSega ? undefined : nesCoreForRom(romBuf)}
                            remapSpec={remapSpec}
                            chaos={activeChaos}
                            initialState={(saveState as string | null) ?? null}
                            onSaveDropped={() => setSaveState(null)} /* v0.208: сейв несовместим с ядром → сброшен, гейт кодовых условий включается сам */
                            paused={ch.status === 'ready' || ch.status === 'voting' || ch.paused}
                            pausedHint={ch.status === 'ready' ? 'Нажмите «Запуск задания»' : undefined}
                            onApi={(a) => { ejsApiRef.current = a; }}
                            onSettingsFail={() =>
                              useApp.getState().toast('Меню не открылось само — наведите курсор на экран эмулятора и нажмите шестерёнку на панели внизу', 'err')
                            }
                          />
                        ) : (
                          <div className="aspect-[256/240] bg-black border-[3px] border-edge flex items-center justify-center">
                            <span className="font-pixel text-[8px] text-faint blink-hard">ЗАГРУЗКА РОМА…</span>
                          </div>
                        )}
                            </div>
                          </div>
                        </>
                      ) : streamShow ? (
                        <div className="border-[3px] border-edge bg-black">
                          <img src={stream!.data} alt="Трансляция" className="w-full" />
                          <div className="px-2 py-1 flex items-center gap-2 bg-[rgba(7,9,18,0.9)]">
                            <span className={`w-2 h-2 shrink-0 ${streamLive ? 'bg-teal' : 'bg-coral'}`} title={streamLive ? 'Кадры идут' : 'Ждём кадры'} />
                            <span className="font-pixel text-[7px] text-paper">ТРАНСЛЯЦИЯ · {stream!.name}</span>
                          </div>
                        </div>
                      ) : (
                        <div className="aspect-[256/240] bg-black border-[3px] border-edge flex flex-col items-center justify-center gap-2">
                          <span className="text-dim">{Ic.eye(28)}</span>
                          <span className="font-pixel text-[8px] text-faint text-center px-4">
                            {options.broadcast
                              ? 'ОЖИДАНИЕ ТРАНСЛЯЦИИ…'
                              : 'ТРАНСЛЯЦИЯ ВЫКЛЮЧЕНА В ОПЦИЯХ'}
                          </span>
                        </div>
                      )}
                      {myTurn && (
                        <div className="mt-1.5 tick-label text-faint">
                          {FAMILY_HINT[padFam]}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      {myTurn && ch.status === 'ready' && (
                        <>
                          <PxBtn big color="gold" className="w-full pulse-ring" onClick={() => { sfx.start(); dispatch({ t: 'startTask', id: me }); if (options.pauseOnTaskStart ?? true) dispatch({ t: 'togglePause', id: me }); }}>
                            {Ic.play(16)} Запуск задания
                          </PxBtn>
                          {ch.mode === 'coins' ? (
                            <p className="text-[10px] text-dim leading-tight">
                              Эмулятор загружен и ждёт. Монетная игра: во время задания ничего не списывается — победа принесёт {map.taskWinCoins ?? 0}<Coin size={9} />, пропуск обойдётся в {map.skipCoins ?? 5}<Coin size={9} />. Перезапуски бесплатны и бесконечны.
                            </p>
                          ) : ch.mode === 'hp' ? (
                            <p className="text-[10px] text-dim leading-tight">
                              Эмулятор загружен и ждёт. HP-режим: во время задания ничего не списывается — победа +{RUBG_WIN_HP}% HP, поражение/пропуск −{RUBG_LOSE_HP}% HP. Перезапуски бесплатны.
                            </p>
                          ) : (
                            <p className="text-[10px] text-dim leading-tight">
                              Эмулятор загружен и ждёт. {ch.mode === 'time' ? 'Таймер пойдёт' : 'Попытка спишется'} только после запуска — можно спокойно подготовиться.
                            </p>
                          )}
                          {ch.mode === 'coins' ? (
                            <GhostBtn
                              className="w-full"
                              disabled={(mePlayer?.coinsLeft ?? 0) > 0 && (mePlayer?.coinsLeft ?? 0) < skipCoinsNeed}
                              title={(mePlayer?.coinsLeft ?? 0) > 0 && (mePlayer?.coinsLeft ?? 0) < skipCoinsNeed ? 'Монет не хватает на плату за пропуск — играйте и побеждайте' : undefined}
                              onClick={() => dispatch({ t: 'skip', id: me, instant: true, resource: 'coins', spentMs: 0, loads: 0 })}
                            >
                              {Ic.bolt(13)} Пропустить · {skipCoinsNeed}<Coin size={10} />
                            </GhostBtn>
                          ) : ch.mode === 'hp' ? (
                            <GhostBtn
                              className="w-full"
                              onClick={() => dispatch({ t: 'skip', id: me, instant: true, spentMs: 0, loads: 0 })}
                            >
                              {Ic.bolt(13)} Пропустить · −{RUBG_LOSE_HP}% HP
                            </GhostBtn>
                          ) : (
                            <GhostBtn
                              className="w-full"
                              disabled={ch.lowStart === true}
                              title={ch.lowStart ? 'Ресурса меньше цены пропуска — авансом заплатить нельзя. Запускайте и тратьте ресурс: «Пропустить» разблокируется на нуле' : undefined}
                              onClick={() => dispatch({ t: 'skip', id: me, instant: true, spentMs: 0, loads: 0 })}
                            >
                              {Ic.bolt(13)} Заплатить {skipNeed} и пропустить
                            </GhostBtn>
                          )}
                          {immuneBtns}
                        </>
                      )}
                      {myTurn && (ch.status === 'playing' || ch.status === 'voting') && (
                        <>
                          <GhostBtn
                            className="w-full"
                            disabled={!canReload}
                            title={!canReload ? 'Ресурс закончился — перезапускать нечем. Пропустите задание (кнопка «Пропустить»)' : quickKeyLbl ? `Быстрая загрузка — клавиша ${quickKeyLbl}` : undefined}
                            onClick={() => dispatch({ t: 'reloadSave', id: me })}
                          >
                            {Ic.rotate(13)} Перезапуск задания{quickKeyLbl ? ` · ⚡${quickKeyLbl}` : ''}
                          </GhostBtn>
                          <GhostBtn
                            className="w-full"
                            disabled={ch.status === 'voting'}
                            onClick={() => dispatch({ t: 'togglePause', id: me })}
                          >
                            {ch.paused ? Ic.play(13) : Ic.pause(13)} {ch.paused ? 'Продолжить' : 'Пауза'}
                          </GhostBtn>
                          {ch.paused && ch.status === 'playing' && !controlsLocked && (
                            <GhostBtn className="w-full border-magma/60 text-magma" onClick={() => setControlsOpen(true)}>
                              {Ic.gear(13)} Сменить управление
                            </GhostBtn>
                          )}
                          {chCodeOnly ? (
                            <p className="font-pixel text-[8px] text-teal text-center py-2 leading-relaxed">
                              🤖 ЗАДАНИЕ ТОЛЬКО ПО КОДУ — ручного зачёта нет.
                              Выполнится условие из CodeSearch — задание засчитается само.
                            </p>
                          ) : (
                            <PxBtn color="teal" className="w-full" onClick={() => dispatch({ t: 'declareDone', id: me })}>{Ic.check(14)} Прошёл задание</PxBtn>
                          )}
                          {ch.mode === 'coins' ? (
                            <GhostBtn
                              className="w-full"
                              disabled={(mePlayer?.coinsLeft ?? 0) > 0 && (mePlayer?.coinsLeft ?? 0) < skipCoinsNeed}
                              title={(mePlayer?.coinsLeft ?? 0) > 0 && (mePlayer?.coinsLeft ?? 0) < skipCoinsNeed ? 'Монет не хватает на плату за пропуск — играйте и побеждайте' : undefined}
                              onClick={() => dispatch({ t: 'skip', id: me, instant: true, resource: 'coins', spentMs: 0, loads: 0 })}
                            >
                              {Ic.bolt(13)} Пропустить · {skipCoinsNeed}<Coin size={10} />
                            </GhostBtn>
                          ) : ch.mode === 'hp' ? (
                            <GhostBtn
                              className="w-full"
                              disabled={ch.status === 'voting'}
                              onClick={() => dispatch({ t: 'skip', id: me, instant: true, spentMs: 0, loads: 0 })}
                            >
                              {Ic.bolt(13)} Пропустить · −{RUBG_LOSE_HP}% HP
                            </GhostBtn>
                          ) : (
                            <>
                              <GhostBtn
                                className="w-full"
                                disabled={!naturalCanSkip}
                                title={!naturalCanSkip ? (ch.lowStart ? 'Ресурса было меньше цены пропуска — кнопка разблокируется, когда ресурс закончится' : 'Сначала потратьте ресурсы — или платите сразу') : undefined}
                                onClick={() => info && dispatch({ t: 'skip', id: me, instant: false, spentMs: info.ms, loads: info.loads })}
                              >
                                {Ic.bolt(13)} Пропустить · потратить {ch.mode === 'time'
                                  ? `${naturalCanSkip && remainingNow <= 0 ? Math.max(1, Math.ceil((info?.ms ?? 0) / 60000)) : Math.max(info?.min ?? 0, skipNeed)} мин`
                                  : `${naturalCanSkip && remainingNow <= 0 ? Math.max(1, mePlayer?.triesLeft ?? 0) : Math.max(info?.loads ?? 0, skipNeed)} поп.`}
                              </GhostBtn>
                              <GhostBtn
                                className="w-full"
                                disabled={!instantSkipAllowed}
                                title={!instantSkipAllowed ? (ch.lowStart ? 'Ресурса было меньше цены пропуска — кнопка разблокируется, когда ресурс закончится' : 'Вы уже потратили достаточно ресурсов — используйте кнопку «Пропустить», она спишет фактическую цену') : undefined}
                                onClick={() => dispatch({ t: 'skip', id: me, instant: true, resource: ch.mode === 'time' ? 'time' : 'tries', spentMs: 0, loads: 0 })}
                              >
                                {Ic.bolt(13)} Заплатить {skipNeed} {ch.mode === 'time' ? 'мин' : 'поп.'} и пропустить
                              </GhostBtn>
                            </>
                          )}
                          {immuneBtns}
                        </>
                      )}
                      {!myTurn && others.some((p) => p.id === me) && (
                        <>
                          <GhostBtn className="w-full" onClick={() => { setInvOpen(true); sfx.click(); }}>
                            {Ic.grid(13)} Инвентарь{invCount > 0 ? ` · ${invCount}` : ''}{incomingTrades.length > 0 ? ' 💼' : ''}
                          </GhostBtn>
                          {ch.status === 'voting' ? (
                            <>
                              {!ch.approvals.includes(me) && (
                                <PxBtn color="teal" className="w-full" onClick={() => dispatch({ t: 'approve', id: me })}>{Ic.check(14)} Согласен</PxBtn>
                              )}
                              {!ch.violations.includes(me) && (
                                <PxBtn color="coral" className="w-full" onClick={() => dispatch({ t: 'violate', id: me })}>{Ic.cross(14)} Нарушил задание</PxBtn>
                              )}
                              <p className="text-[10px] text-dim leading-tight">Следите за экраном: если условия задания нарушены — жмите «Нарушил». Единогласно — сохранение перезагрузится.</p>
                            </>
                          ) : (
                            <PxBtn color="coral" className="w-full" onClick={() => dispatch({ t: 'violate', id: me })}>{Ic.cross(14)} Нарушил задание</PxBtn>
                          )}
                        </>
                      )}
                      {ch.status === 'voting' && myTurn && (
                        <p className="font-pixel text-[8px] text-gold blink-hard text-center py-2">ЖДЁМ ПОДТВЕРЖДЕНИЯ ИГРОКОВ…</p>
                      )}
                      {mePlayer && !mePlayer.alive && (
                        <p className="font-pixel text-[8px] text-faint text-center py-2">НАБЛЮДЕНИЕ</p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </Modal>
        </div>
      )}

      {/* ---------- пик карты поверх модалок ---------- */}
      {peekMap && (
        <div className="fixed inset-0 z-[85] flex flex-col pointer-events-none">
          <div className="flex items-center gap-3 px-4 py-2 pointer-events-auto bg-[rgba(7,9,18,0.85)] border-b-2 border-edge">
            <span className="font-display uppercase text-gold text-sm flex items-center gap-2">{Ic.map(15)} Карта мира — игра продолжается</span>
            <PxBtn small className="ml-auto" onClick={() => setPeekMap(false)}>{Ic.cross(12)} Вернуться</PxBtn>
          </div>
          <div className="text-center text-faint tick-label pt-2">Эмулятор поставлен на паузу — вернитесь и нажмите «Продолжить»</div>
        </div>
      )}

      {/* ---------- инвентарь карточек (виден и зрителям) ---------- */}
      {invOpen && <InventoryModal onClose={() => setInvOpen(false)} />}

      {/* ---------- наш редактор управления (клавиатура + геймпад) ----------
          v0.142: окно с потолком высоты 92vh — на коротких экранах содержимое
          ПРОКРУЧИВАЕТСЯ колёсиком мыши, справа виден ползунок; шапка закреплена. */}
      {controlsOpen && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-[rgba(4,6,14,0.88)]" onClick={() => setControlsOpen(false)} />
          <div className="relative pixel-panel pixel-corners pop-in w-full max-w-2xl max-h-[92vh] flex flex-col p-5">
            <div className="flex items-center gap-2 mb-3 shrink-0">
              <span className="text-magma">{Ic.gear(18)}</span>
              <span className="font-display uppercase tracking-wider text-paper text-sm">
                Управление · {consoleLabel(taskRom?.ext)}
              </span>
              <span className="tick-label text-gold ml-2">применяется сразу</span>
              <GhostBtn small className="ml-auto" onClick={() => setControlsOpen(false)}>{Ic.cross(12)} Закрыть</GhostBtn>
            </div>
            <div className="overflow-y-auto min-h-0 pr-1">
              <KeyBinder compact mode={padFam} />
            </div>
          </div>
        </div>
      )}

      {/* ---------- выбор после захвата (окно открывается ПОСЛЕ анимации победы) ---------- */}
      {s.awaitPost && myTurn && !ch && !(s.fxs ?? []).some((f) => f.gate) && (() => {
        const postTask = active ? cellTaskOf(s, map, active.pos) : null;
        const dice0Hint = postTask?.chaos === 'dice0';
        return (
          <Modal title={dice0Hint ? 'Задание пройдено!' : 'Ячейка захвачена!'} icon={Ic.trophy(16)} w="max-w-lg" locked>
            <p className="text-[13px] text-dim mb-4">
              {isSkill
                ? 'Челлендж пройден — вы сражались только с собой и победили. Ячейка разбита и пока пуста: она восстановится через 2 хода.'
                : dice0Hint
                  ? 'Задание с «Кубиками-0» пройдено. Пока вы не замените его, все, кто встанет на ячейку, будут бросать 0 и застревать. Вы — хозяин, вас проклятие не держит.'
                  : 'Победа! Фишка разбила ячейку: пока она пуста (восстановится через 2 хода), хозяин — вы. Что дальше?'}
            </p>
            {isSkill ? (
              <div className="space-y-3">
                <p className="text-[11px] text-magma border-2 border-magma/40 px-2 py-1.5">Создать задание нельзя: в SKILL CHALLENGE вы играете ОДИН и сражаетесь только с собой — заменять некому.</p>
                <button onClick={() => { sfx.coin(); dispatch({ t: 'postChoice', id: me, choice: 'continue' }); }} className="pixel-panel pixel-corners p-4 text-left hover:border-gold hover:-translate-y-0.5 transition-all cursor-pointer group w-full">
                  <span className="text-gold">{Ic.dice(22)}</span>
                  <div className="font-display uppercase text-paper group-hover:text-gold mt-2 text-sm">Играть дальше</div>
                  <div className="text-[10px] text-dim mt-1">Сохраняется право броска — продолжите ход</div>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <button onClick={() => { sfx.coin(); dispatch({ t: 'postChoice', id: me, choice: 'continue' }); }} className="pixel-panel pixel-corners p-4 text-left hover:border-gold hover:-translate-y-0.5 transition-all cursor-pointer group">
                  <span className="text-gold">{Ic.dice(22)}</span>
                  <div className="font-display uppercase text-paper group-hover:text-gold mt-2 text-sm">Играть дальше</div>
                  <div className="text-[10px] text-dim mt-1">Сохраняется право броска — продолжите ход</div>
                </button>
                <button onClick={() => { sfx.click(); setTplOpen(true); }} className="pixel-panel pixel-corners p-4 text-left hover:border-magma hover:-translate-y-0.5 transition-all cursor-pointer group">
                  <span className="text-magma">{Ic.cart(22)}</span>
                  <div className="font-display uppercase text-paper group-hover:text-magma mt-2 text-sm">Новое задание</div>
                  <div className="text-[10px] text-dim mt-1">{dice0Hint ? 'Замените задание — снимете проклятие с ячейки' : 'Задание вступит в силу через 3 хода, ячейка до этого — разбита и пуста (доп. ход сгорит)'}</div>
                </button>
              </div>
            )}
          </Modal>
        );
      })()}

      {/* ---------- ДИАЛОГ С NPC (QUEST): дерево реплик, награды, флаги, сдача квестов ---------- */}
      {dlgNpc && s?.phase === 'playing' && (() => {
        const dlg = dlgNpc.npc.dialog;
        const node = dlg ? dlg.nodes.find((n) => n.id === (dlgNode ?? dlg.root)) : null;
        if (!dlg || !node) return null;
        const fl = s.qFlags?.[me] ?? {};
        const opts = (node.opts ?? []).filter((o) => (!o.reqFlag || fl[o.reqFlag]) && (!o.reqNotFlag || !fl[o.reqNotFlag]));
        const quests = dlgNpc.npc.quests ?? [];
        return (
          <div className="fixed inset-0 z-[74] flex items-end sm:items-center justify-center p-3 sm:p-6">
            <div className="absolute inset-0 bg-[rgba(4,6,14,0.7)]" onClick={closeDialog} />
            <div className="relative pixel-panel pixel-corners pop-in w-full max-w-xl max-h-[88vh] overflow-y-auto p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-display uppercase text-sm text-teal truncate">💬 {dlgNpc.def.name}</span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={flipHideSeen}
                    className={`text-[9px] font-display uppercase px-1.5 py-1 border-2 cursor-pointer ${hideSeen ? 'text-teal border-teal/50' : 'text-faint border-edge'}`}
                    title={hideSeen
                      ? 'Реплики, которые этот персонаж уже отвечал, свёрнуты («…уже слышали») — кнопка «показать» вернёт текст; реплики с галочкой автора «показывать всегда» не сворачиваются. Настройка действует до конца партии. Нажмите, чтобы показывать всё.'
                      : 'Нажмите, чтобы сворачивать реплики, которые персонаж уже отвечал'}
                  >{hideSeen ? '🙈 сказанное скрыто' : '👁 сказанное видно'}</button>
                  <button onClick={closeDialog} className="text-dim hover:text-coral cursor-pointer" aria-label="Закрыть">{Ic.cross(14)}</button>
                </span>
              </div>

              {/* КВЕСТЫ NPC: на узле с маркером «📜 квесты на этом узле» (авто-ветка «Есть ли для меня работа?»).
                  Для старых карт БЕЗ маркеров — как раньше, на каждом узле. */}
              {quests.length > 0 && nodeShowsQuests(dlgNpc.npc, node) && (
                <div className="space-y-1.5 border-2 border-edge px-2.5 py-2">
                  <div className="tick-label text-gold">📜 Квесты NPC</div>
                  {quests.map((q) => {
                    const claimed = !!fl[`quest:${q.id}`];
                    const ready = !claimed && questGoalDoneFor(s, mePlayer!, q.goal);
                    return (
                      <div key={q.id} className="flex items-center gap-2 justify-between">
                        <div className="min-w-0">
                          <div className={`font-display text-[11px] uppercase truncate ${claimed ? 'text-teal' : 'text-paper'}`}>{claimed ? '✅ ' : ready ? '❗ ' : '▫ '}{q.title}</div>
                          <div className="tick-label text-faint truncate">{claimed ? 'квест сдан — награда получена' : questGoalText(q.goal, map!)}</div>
                        </div>
                        {ready && (
                          <PxBtn small color="gold" onClick={() => { sfx.coin(); dispatch({ t: 'npcClaim', id: me, npcId: dlgNpc.npc.id, questId: q.id }); }}>
                            Сдать квест
                          </PxBtn>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* ТОРГОВЛЯ v0.51: кнопка «Торговать» открывает 3-оконное окно торговли (как в классических RPG).
                  Показывается на узле с маркером «🛒 торговля на этом узле» (авто-ветка «Можно ли поторговать с тобой?»);
                  для старых карт БЕЗ маркеров — как раньше, на каждом узле. */}
              {nodeShowsShop(dlgNpc.npc, node) && (dlgNpc.npc.shop ?? []).length > 0 && coinsActive && (
                <PxBtn
                  color="gold"
                  className="w-full"
                  onClick={() => { setTradeNpcId(dlgNpc.npc.id); sfx.click(); }}
                  title="Открыть окно торговли: товары торговца, СДЕЛКА и ваш рюкзак — перетаскивайте и обменивайтесь"
                >🛒 Торговать{discBadge(dlgNpc.npc, fl) > 0 ? ` · скидка ${discBadge(dlgNpc.npc, fl)} %` : ''}</PxBtn>
              )}

              {/* v0.52: реплика узла. Тумблер «🙈 сказанное скрыто» сворачивает тексты,
                  которые персонаж уже отвечал (s.dlgSeen) — вместо текста «…уже слышали»
                  с кнопкой «показать». Варианты ответа видны всегда. */}
              {(() => {
                /* v0.54 (наоборот к v0.53): сворачиваются ТОЛЬКО реплики с ПИНОМ автора
                   (node.pinHide); стартовый узел (dlg.root) пишется ВСЕГДА — даже с пином */
                const seen = hideSeen && node.pinHide && node.id !== dlg.root && !!(s.dlgSeen?.[me]?.[node.id]);
                /* v0.132: СТИЛЬ ВИЗУАЛЬНОЙ НОВЕЛЛЫ (галочка автора в редакторе диалогов):
                   портрет реплики крупно, плашка говорящего, печатная машинка.
                   Озвучка узла играет как раньше (эффект dlgVoice ниже). */
                if (dlg.vn) {
                  return (
                    <div className="border-2 border-gold/40 bg-[rgba(10,8,20,0.92)] px-3 py-2.5 flex gap-3 items-start">
                      {node.pic && <img src={node.pic} alt="" className="h-28 md:h-40 w-auto border-2 border-gold/40 object-cover shrink-0" draggable={false} />}
                      <div className="min-w-0 flex-1">
                        <div className="font-display uppercase text-[12px] text-gold tracking-wider mb-1 flex items-center gap-2">
                          🎭 {node.who || dlgNpc.def.name}
                        </div>
                        {seen && !revealSeen ? (
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[12px] text-faint italic leading-snug">…вы это уже слышали</span>
                            <button
                              onClick={() => { setRevealSeen(true); sfx.hover(); }}
                              className="text-[10px] text-teal hover:text-paper underline cursor-pointer shrink-0"
                              title="Показать реплику целиком"
                            >показать</button>
                          </div>
                        ) : (
                          <div className="text-[13px] text-paper leading-snug min-h-[3.2em]"><VnText text={node.text || '…'} /></div>
                        )}
                      </div>
                    </div>
                  );
                }
                return (
                  <div className="border-2 border-teal/40 bg-teal/5 px-3 py-2.5">
                    {seen && !revealSeen ? (
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[12px] text-faint italic leading-snug">…вы это уже слышали</span>
                        <button
                          onClick={() => { setRevealSeen(true); sfx.hover(); }}
                          className="text-[10px] text-teal hover:text-paper underline cursor-pointer shrink-0"
                          title="Показать реплику целиком"
                        >показать</button>
                      </div>
                    ) : (
                      <div className="text-[13px] text-paper leading-snug">{node.text || '…'}</div>
                    )}
                  </div>
                );
              })()}

              <div className="space-y-1.5">
                {opts.map((o, oi) => (
                  <button
                    key={oi}
                    onClick={() => {
                      sfx.click();
                      dispatch({ t: 'dialogPick', id: me, npcId: dlgNpc.npc.id, nodeId: node.id, optIdx: (node.opts ?? []).indexOf(o) });
                      const fl2 = useApp.getState().session?.qFlags?.[me] ?? {};
                      const allowed = (!o.reqFlag || fl2[o.reqFlag]) && (!o.reqNotFlag || !fl2[o.reqNotFlag]);
                      if (!allowed) { closeDialog(); return; }
                      if (o.next && dlg.nodes.some((n) => n.id === o.next)) setDlgNode(o.next);
                      else if (o.ending) {
                        const e = (map?.endings ?? []).find((x) => x.id === o.ending);
                        if (e && e.goal && e.goal.kind !== 'none') { /* путь выбран — цель ещё предстоит выполнить */ closeDialog(); }
                        else closeDialog(); // концовка без условия — партия завершится сама
                      } else closeDialog();
                    }}
                    className="w-full text-left px-3 py-2 border-2 border-edge hover:border-teal hover:bg-teal/5 transition-colors cursor-pointer"
                  >
                    <span className="text-[12px] text-paper">▸ {o.text || '…'}</span>
                    {o.give && (o.give.coins || o.give.min || o.give.tries) ? (
                      <span className="ml-1.5 text-[10px] text-gold">
                        [награда: {o.give.coins ? <span>+{o.give.coins}<Coin size={9} /> </span> : ''}{o.give.min ? `+${o.give.min} мин ` : ''}{o.give.tries ? `+${o.give.tries} поп.` : ''}]
                      </span>
                    ) : null}
                  </button>
                ))}
                {opts.length === 0 && (
                  <GhostBtn className="w-full" onClick={closeDialog}>Закрыть</GhostBtn>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ---------- ОКНО ТОРГОВЛИ NPC (v0.51): товары / СДЕЛКА / рюкзак ---------- */}
      {tradeNpc && s && map && s.phase === 'playing' && (
        <TradeWindow s={s} map={map} me={me} npc={tradeNpc.npc} def={tradeNpc.def} dispatch={dispatch} onClose={() => setTradeNpcId(null)} />
      )}

      {/* ---------- карточка бонуса/ловушки QUEST (индивидуальная) ---------- */}
      {s?.qCards && me && s.qCards[me] && !peekMap && !dlgNpcId && (
        <Modal title={s.qCards[me].kind === 'bonus' ? 'Карточка бонуса' : 'Карточка ловушки'} icon={s.qCards[me].kind === 'bonus' ? Ic.star(16) : Ic.skull(16)} w="max-w-md" locked>
          <div className="text-center">
            <img
              src={qCardImg ?? cardArt(s.qCards[me].kind === 'bonus' ? 'bonus' : 'trap', s.qCards[me].name)}
              alt={s.qCards[me].name}
              className="w-full border-[3px] border-edge object-cover"
            />
            <div className="font-display uppercase text-paper text-sm mt-3">{s.qCards[me].name}</div>
            <p className="text-[12px] text-dim mt-1.5">{s.qCards[me].desc}</p>
            {s.qCards[me].effect && (
              <p className="text-[11px] text-gold mt-1">{effectLabel(s.qCards[me].effect)}</p>
            )}
            <PxBtn className="mt-4 w-full" onClick={() => dispatch({ t: 'qCardAck', id: me })}>Понятно</PxBtn>
          </div>
        </Modal>
      )}

      {/* ---------- осмотр ячейки на карте ---------- */}
      {inspectIdx !== null && <CellInspectModal idx={inspectIdx} onClose={() => setInspectIdx(null)} />}

      {/* ==================== QUEST / БОГАЧ: интерфейс режима ====================
          v0.104: в БОГАЧЕ окно задания общее — играют ВСЕ вошедшие на ячейку;
          вместо «Уйти = поражение» — «Пропустить» за монеты (иммунитет — бесплатно). */}
      {(isQuest || isBogach || isFrendy) && s.phase === 'playing' && mePlayer && mePlayer.alive && !mePlayer.spect && (
        <>
          {/* ЛИЧНОЕ ЗАДАНИЕ (на доверии, как в RUBG): вошёл в ячейку — играй ИНДИВИДУАНО.
              Других не останавливает, трансляции нет (в QUEST SOLO хост стримит зрителям). */}
          {myQJob !== undefined && myQTask && (() => {
            const qName = qRomDef?.name ?? myQTask.romId;
            /* v0.104 БОГАЧ: бесплатный пропуск? — активный иммунитет торговца на платформу задания
               (НЕ сгорает, тикает срок) или джокер/радость-иммунитет (карточки — сгорают). */
            const nowMs = Date.now();
            const activeImm = (s.qImmunes?.[me] ?? []).find((x) => x.plat === myQTask.plat && !!x.activatedAt && nowMs < x.activatedAt + x.minutes * 60000);
            const joyFree = !!mePlayer?.freeSkip || ((myQTask.plat === 'nes' || myQTask.plat === 'sega') && (mePlayer?.inventory ?? []).some((c) => c.effect?.type === (myQTask.plat === 'nes' ? 'immuneNes' : 'immuneSega')));
            const bogachFree = !!activeImm || joyFree;
            const bogachWin = Math.max(0, Math.floor(map.taskWinCoins ?? 10));
            return (
              <div className={peekMap ? 'hidden' : undefined}>
              <div className="fixed inset-0 z-40 flex items-center justify-center bg-[rgba(4,6,14,0.78)] p-3">
                <div className={`pixel-panel pixel-corners p-4 ${taskWinCls} w-full max-h-[93vh] overflow-y-auto`}>
                  <div className="flex items-center justify-between gap-3 flex-wrap min-w-0">
                    <div className={`font-display uppercase text-lg break-words min-w-0 flex items-center gap-2 ${isBogach ? 'text-gold' : 'text-teal'}`}>
                      <PlayerIcon pid={me} size={20} /> {isBogach ? '💰 ОБЩЕЕ ЗАДАНИЕ' : '🧭 ЗАДАНИЕ'} · {myQTask.title}
                    </div>
                    {/* v0.109: в других режимах во время игры написано, какая пакость применена */}
                    {myQTask.chaos && (
                      <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-magma shrink-0" title={CHAOS_LIST.find((c) => c.kind === myQTask.chaos)?.desc}>
                        😈 {chaosLabel(myQTask.chaos)}
                      </span>
                    )}
                    {timerBadge}
                    {winTimerBadge}
                    {taskSizeBtns}
                    <span className="font-pixel text-[8px] text-faint shrink-0">Задание №{myQJob.cellIdx + 1} · {isBogach ? 'играет ВСЯ компания — гонка!' : 'играешь ТОЛЬКО ты'}</span>
                  </div>
                  {/* v0.171: мышь с джойстика в окне задания — состояние и кнопка-тумблер */}
                  {listGamepads().length > 0 && (
                    <div className="font-pixel text-[9px] text-gold mt-1.5 leading-snug">
                      {padMouseOffUi
                        ? <>🎮 Мышь с джойстика ВЫКЛЮЧЕНА — <span className="text-paper">{padToggleHint}</span> включит обратно</>
                        : <>{PAD_MOUSE_HINT} — клики по панели вверху и окнам; на экране игры R1/R2 — игровые триггеры · <span className="text-paper">{padToggleHint}</span> — мышь вкл/выкл</>}
                    </div>
                  )}
                  <div className="grid md:grid-cols-[220px_1fr] gap-4 mt-2">
                    <div className="space-y-3 min-w-0">
                      <img
                        src={qTaskImg ?? (qRomDef ? cartImgSrcOf(qRomDef) : null) ?? cartridgeArt(myQTask.title, qName, myQJob.cellIdx)}
                        alt={myQTask.title}
                        className="w-full border-[3px] border-edge object-cover"
                      />
                      {/* v0.147: та же цепочка — спец.картинка → обложка рома → заглушка */}
                      {myQTask.desc && <TaskDesc text={myQTask.desc} label="Задание" />}
                      <div className="tick-label text-faint">Ром: {qName} · {consoleLabel(qRomDef?.ext)}</div>
                      {/* «Глянуть карту мира» — снова доступна в режиме комнат: неоткрытое скрывает туман */}
                      <GhostBtn small onClick={() => setPeekMap(true)}>{Ic.map(12)} Глянуть карту мира</GhostBtn>
                      {/* v0.184: при пакости «Реверс крестовины»/«Без выстрелов» управление не меняется (замок как в основном окне) */}
                      {!controlsLocked && <GhostBtn small onClick={() => setControlsOpen(true)}>{Ic.gear(12)} Управление</GhostBtn>}
                      {controlsLocked && (
                        <div className="hud-chip pixel-corners px-3 py-2 text-[10px] text-magma border-magma">{lockChipText}</div>
                      )}
                      <EmuVolumeChip />
                      <GhostBtn small onClick={rubgToggleFs}>{isFs ? Ic.cross(12) : Ic.map(12)} {isFs ? 'Свернуть' : 'Во весь экран'}</GhostBtn>
                    </div>
                    <div className="min-w-0 space-y-3">
                      <div ref={rubgEmuWrapRef} className={isFs ? 'bg-[#05070f] h-full w-full flex items-center justify-center p-4' : ''}>
                        <div style={isFs ? { width: `min(92vw, calc(88vh * ${consoleAspect(qRomExt).toFixed(4)}))` } : undefined}>
                  {qRomBuf ? (
                    <SegaBox
                      key={qEmuKey}
                      romData={qRomBuf}
                      ext={(qRomDef?.fileName.split('.').pop() ?? 'md').toLowerCase()}
                      core={qRomDef?.ext === 'nes' ? nesCoreForRom(qRomBuf) : undefined}
                      remapSpec={remapSpec}
                      chaos={myQTask?.chaos ? [myQTask.chaos] : []} /* v0.108: пакость задания действует и в личных окнах (Денди в VERSUS/Квесте) */
                      initialState={(qSaveState as string | null) ?? null}
                      onSaveDropped={() => setQSaveState(null)} /* v0.208: сейв несовместим с ядром → сброшен, баннер «СОХРАНЕНИЕ…» и гейт кодовых условий включаются сами */
                      paused={!qArmed || peekMap || qPaused}
                      pausedHint={!qArmed ? 'Нажмите «Старт игры»' : qPaused && !peekMap ? 'ПАУЗА — нажмите «Продолжить»' : undefined}
                      onApi={(a) => { ejsApiRef.current = a; }}
                    />
                  ) : (
                    <div className="aspect-[256/240] max-h-[46vh] bg-black border-[3px] border-edge flex items-center justify-center">
                      <span className="font-pixel text-[8px] text-faint blink-hard">ЗАГРУЗКА РОМА…</span>
                    </div>
                  )}
                        </div>
                      </div>
                      <p className="text-[10px] text-faint">{isBogach
                        ? `Гонка: вся компания играет ОДНУ игру одновременно, но задание НИКОМУ не транслируется — что за игра, видно только на вашем экране. Кто ПЕРВЫЙ пройдёт — +${bogachWin} бронзы${bogachWin ? '' : ' (награда не назначена)'}, остальные, кто ещё играл, просто остановятся (на НИЧЕЙНОЙ ячейке никто ничего не платит). Ячейка ломается ДО КОНЦА КАТКИ. Перезапуск задания — 1 бронза (траты идут в зачёт). Поражение ПО КОДУ — автоперезапуск задания (−1 бронза, траты в зачёт), фишка не замирает. Пропустить задание — сразу за ${skipCoinsNeed} бронзы или потраченное${myQSpent ? ` (уже потрачено: ${myQSpent})` : ''} — и фишка замрёт, пока задание не разрешится.${bogachFree ? ' У ВАС ИММУНИТЕТ: пропуск бесплатный.' : ''}`
                        : 'Режим доверия — победа и поражение на твоей совести. Каждый игрок проходит задания САМ: выполненные засчитываются только тебе (цели концовок и квестов — личные).'}</p>
                      {myQTask?.saveId && !qSaveState && qRomBuf && (
                        <p className="font-pixel text-[8px] text-coral text-center leading-relaxed border-2 border-[rgba(255,93,115,0.45)] px-2 py-2">
                          ⚠ СОХРАНЕНИЕ ЗАДАНИЯ НЕ НАЙДЕНО ИЛИ ОНО ОТ ДРУГОГО РОМА — игра началась С НАЧАЛА. Автопроверка кодовых условий ОТКЛЮЧЕНА
                          (ложный провал «HP == 0» на старте больше не сработает). Перезайдите в комнату / перекачайте карту —
                          сохранение догрузится от хоста, и задание начнётся из него.
                        </p>
                      )}
                      {!qArmed ? (
                        /* v0.207 VERSUS: вместо индивидуального «Старт игры» — «ГОТОВ К ИГРЕ»:
                           задание стартует у ВСЕХ, когда каждый участник гонки нажал готовность.
                           В остальных режимах — прежняя кнопка «Старт игры». */
                        isBogach ? (
                          <>
                            {myQReady ? (
                              <PxBtn big color="gold" className="w-full" disabled title="Готовность записана — задание начнётся, когда будут готовы ВСЕ участники гонки">
                                ✔ Готов — ждём остальных
                              </PxBtn>
                            ) : (
                              <PxBtn big color="gold" className="w-full pulse-ring" onClick={() => { sfx.coin(); dispatch({ t: 'qReady', id: me, cellIdx: myQJob.cellIdx }); }}>
                                {Ic.play(16)} Готов к игре
                              </PxBtn>
                            )}
                            {(() => {
                              const parts = Object.entries(s?.qJobs ?? {}).filter(([, j]) => j.cellIdx === myQJob.cellIdx);
                              const ready = parts.filter(([pid]) => s?.qReady?.[pid]?.cellIdx === myQJob.cellIdx).map(([pid]) => s?.players.find((x) => x.id === pid)?.name ?? '?');
                              const wait = parts.filter(([pid]) => s?.qReady?.[pid]?.cellIdx !== myQJob.cellIdx).map(([pid]) => s?.players.find((x) => x.id === pid)?.name ?? '?');
                              return (
                                <div className="font-pixel text-[9px] leading-snug">
                                  <span className={ready.length === parts.length ? 'text-teal' : 'text-gold'}>ГОТОВЫ: {ready.length} из {parts.length}</span>
                                  {ready.length > 0 && <span className="text-dim"> · {ready.join(', ')}</span>}
                                  {wait.length > 0 && <div className="text-dim">Ждём: {wait.join(', ')}</div>}
                                </div>
                              );
                            })()}
                            <p className="text-[10px] text-dim leading-tight">Задание начнётся у ВСЕХ ОДНОВРЕМЕННО — когда каждый участник гонки нажмёт «Готов к игре» (важна каждая секунда). Эмулятор загружен и стоит на паузе — прочитайте задание, настройте управление.</p>
                          </>
                        ) : (
                          <>
                            <PxBtn big color="gold" className="w-full pulse-ring" onClick={() => { sfx.start(); setQArmed(true); if (options.pauseOnTaskStart ?? true) setQPaused(true); }}>
                              {Ic.play(16)} Старт игры
                            </PxBtn>
                            <p className="text-[10px] text-dim leading-tight">Эмулятор загружен и стоит НА ПАУЗЕ — прочитайте задание, настройте управление. Игра начнётся по кнопке «Старт игры».</p>
                          </>
                        )
                      ) : (
                        <>
                          {qCodeOnly ? (
                            <p className="font-pixel text-[8px] text-teal text-center py-2 leading-relaxed border-2 border-[rgba(46,230,168,0.4)] px-2 py-2">
                              🤖 ЗАДАНИЕ ТОЛЬКО ПО КОДУ — ручных кнопок «ПОБЕДА»/«ПОРАЖЕНИЕ» нет.
                              Код зачёта выполнится — победа зачтётся сама; код поражения — провал сам.
                            </p>
                          ) : (
                            <div className="grid grid-cols-2 gap-2">
                              <PxBtn color="teal" onClick={() => { sfx.success(); dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: true }); }}
                                title={isBogach ? `Первый победивший получает +${bogachWin} бронзы — и игры остальных остановятся` : undefined}>
                                {isBogach ? `🏆 ПОБЕДА (первому +${bogachWin})` : '🏆 ПОБЕДА'}
                              </PxBtn>
                              <PxBtn color="coral" onClick={() => { if (isFrendy) sfx.shock(); else sfx.fail(); dispatch({ t: 'qJobDone', id: me, cellIdx: myQJob.cellIdx, win: false }); }} // v0.207: ток только во frendy
                                title={isBogach ? `= пропуск: сразу ${skipCoinsNeed} бронзы или потраченное${myQSpent ? ` (уже ${myQSpent})` : ''} — потом ждёшь исхода задания` : undefined}>
                                {isBogach ? '💀 ПОРАЖЕНИЕ (= пропуск)' : '💀 ПОРАЖЕНИЕ'}
                              </PxBtn>
                            </div>
                          )}
                          {/* v0.139: во FRENDY перезапуска задания БОЛЬШЕ НЕТ (кнопка убрана).
                             v0.144: перепройти задание можно, снова нажав POWER ON на той же
                             приставке по E сразу после поражения (картридж остался в слоте) */}
                          <div className={`grid ${isFrendy ? 'grid-cols-2' : 'grid-cols-3'} gap-2 mt-2`}>
                            <GhostBtn onClick={() => setQPaused((x) => !x)} title="Пауза эмулятора без сброса прогресса">
                              {qPaused ? Ic.play(13) : Ic.pause(13)} {qPaused ? 'Продолжить' : 'Пауза'}
                            </GhostBtn>
                            {!isFrendy && (
                            <GhostBtn
                              title={isBogach
                                ? `Перезапустить игру с сохранения (или с начала) — стоит 1 бронзу (траты идут в зачёт пропуска)${myQSpent ? ` · уже потрачено: ${myQSpent}` : ''}${quickKeyLbl ? ` · быстрая загрузка: ${quickKeyLbl}` : ''}`
                                : `Перезапустить игру с сохранения (или с начала)${quickKeyLbl ? ` · быстрая загрузка: ${quickKeyLbl}` : ''}`}
                              onClick={() => {
                                ejsApiRef.current?.loadSaveReliable((qSaveState as string | null) ?? null);
                                // v0.106: перезапуск — 1 бронза (БОГАЧ); v0.139: во FRENDY перезапуска нет (кнопка и F6 убраны)
                                if (isBogach) dispatch({ t: 'qRestart', id: me, cellIdx: myQJob.cellIdx });
                                sfx.alarm();
                                setTimerRestartTick((x) => x + 1); // v0.108: таймер заново
                              }}
                            >
                              {Ic.rotate(13)} Перезапуск задания{isBogach ? ' · 1 ' : ''}{isBogach && <Coin size={10} />}{quickKeyLbl ? ` · ⚡${quickKeyLbl}` : ''}
                            </GhostBtn>
                            )}
                            <GhostBtn
                              title={isBogach
                                ? (bogachFree
                                  ? 'ИММУНИТЕТ действует: пропуск этого задания БЕСПЛАТНЫЙ'
                                  : `Пропустить: сразу ${skipCoinsNeed} бронзы или потраченное на задание${myQSpent ? ` (уже ${myQSpent})` : ''}. После пропуска фишка замрёт, пока задание не разрешится (кто-то победит или все пропустят)${activeImm ? '' : '. Купите иммунитет у торговца — будет бесплатно'}`)
                                : (qLeaveArm
                                  ? 'Подтвердить: уйти И ПОЛУЧИТЬ ПОРАЖЕНИЕ (−HP, провал в счёт)'
                                  : 'Уйти = ПОРАЖЕНИЕ: спишутся время/попытка и HP, провал засчитается. Зайти снова можно.')}
                              className={qLeaveArm && !isBogach ? 'border-coral text-coral' : undefined}
                              onClick={() => {
                                if (!isBogach && !qLeaveArm) { setQLeaveArm(true); return; } // первый клик — предупреждение
                                setQLeaveArm(false);
                                dispatch({ t: 'qJobLeave', id: me, cellIdx: myQJob.cellIdx });
                                setQArmed(false);
                              }}
                            >
                              {isBogach
                                ? (bogachFree
                                  ? `🛡 Пропустить (бесплатно${activeImm ? `, иммунитет ${taskPlatLabel(activeImm.plat)}` : ''})`
                                  : <>⏭ Пропустить задание (сразу за {skipCoinsNeed} <Coin size={10} /> или потраченное)</>)
                                : (qLeaveArm ? '💀 Точно уйти? (= поражение)' : '🚪 Уйти (= поражение)')}
                            </GhostBtn>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              </div>
            );
          })()}

          {/* КНОПКА ДИАЛОГА: NPC в радиусе (или клавиша E) */}
          {nearNpc && !dlgNpcId && !myQJob && (
            <div className="fixed left-1/2 -translate-x-1/2 bottom-24 z-[60]">
              <PxBtn color="teal" onClick={() => openDialog(nearNpc.npc.id)}>
                💬 ГОВОРИТЬ С «{nearNpc.def.name}» [E]
              </PxBtn>
            </div>
          )}

          {/* ============ v0.105 VERSUS: ВЫБОР ЗАДАНИЯ — кто опередил всех, тот решает, что играют ВСЕ ============ */}
          {isBogach && myPickIdx >= 0 && myPickList.length > 1 && (
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-[rgba(4,6,14,0.82)] p-3">
              <div className="pixel-panel pixel-corners p-4 w-full max-w-[560px] max-h-[92vh] overflow-y-auto">
                <div className="font-display uppercase text-lg text-gold mb-1">🎲 Выберите задание ячейки №{myPickIdx + 1}</div>
                <p className="text-[10px] text-dim leading-snug mb-3">Вы опередили всех — выбирайте игру для ВСЕЙ компании: она запустится у всех игроков ОДНОВРЕМЕННО. Выбор никому не транслируется, поэтому берите игру, в которой вы сильнее всех: кто первый её пройдёт — заберёт награду, а остальные остановятся и заплатят как за поражение — столько же, сколько победитель получает за задание. Побеждённая ячейка ломается; когда ВСЕ ячейки карты побеждены, а игроков ещё несколько — они чинятся и становятся ничьими: задания выбираются из ещё не пройденных. Кончатся все задания — ничья.</p>
                <div className="space-y-2">
                  {myPickList.map((tk, vi) => {
                    const rDef = st.roms.find((r) => r.id === tk.romId);
                    const rc = Math.max(0, Math.floor(tk.winCoins !== undefined ? tk.winCoins : map.taskWinCoins ?? 10));
                    return (
                      <button key={`${tk.romId}-${vi}`} className="w-full text-left border-[3px] border-edge hover:border-gold bg-[rgba(255,255,255,0.04)] p-2 flex items-center gap-3"
                        onClick={() => { sfx.coin(); dispatch({ t: 'qPick', id: me, cellIdx: myPickIdx, v: vi }); }}>
                        <img src={cartridgeArt(tk.title, rDef?.name ?? tk.romId, myPickIdx + vi)} alt="" className="w-[64px] h-[64px] border-2 border-edge object-cover shrink-0" />
                        <span className="min-w-0">
                          <span className="block font-display uppercase text-sm text-gold truncate">{vi === 0 ? '① ' : vi === 1 ? '② ' : '③ '}{tk.title}</span>
                          <span className="block text-[10px] text-dim truncate">{rDef?.name ?? tk.romId} · {consoleLabel(rDef?.ext)}</span>
                          {tk.desc && <span className="block text-[10px] text-faint line-clamp-2">{tk.desc}</span>}
                          <span className="block text-[10px] text-teal">Награда первому: +{rc} бронзы</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* v0.107: окно «Мои иммунитеты» переехало в ИНВЕНТАРЬ (кнопка «Инвентарь» вверху) */}
        </>
      )}

      {/* ==================== RUBG: интерфейс режима ==================== */}
      {isRubg && s.phase === 'playing' && mePlayer && mePlayer.alive && !mePlayer.spect && (
        <>
          {/* ---------- ЛИЧНОЕ ЗАДАНИЕ: как в других режимах — картинка, название, задание,
              кнопки «карта мира / управление / звук / во весь экран / пауза».
              Под картой мира модал НЕ размонтируется (только скрывается) — иначе эмулятор
              сбрасывался и игра начиналась заново. Кнопки «Уйти» нет: выход — ПОБЕДА/ПОРАЖЕНИЕ ---------- */}
          {myJob !== undefined && myRubgTask && (() => {
            const rName = rRomDef?.name ?? myRubgTask.romId;
            return (
            <div className={peekMap ? 'hidden' : undefined}>
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-[rgba(4,6,14,0.78)] p-3">
              <div className={`pixel-panel pixel-corners p-4 ${taskWinCls} w-full max-h-[93vh] overflow-y-auto`}>
                <div className="flex items-center justify-between gap-3 flex-wrap min-w-0">
                  <div className="font-display uppercase text-lg text-gold break-words min-w-0 flex items-center gap-2">
                    <PlayerIcon pid={me} size={20} /> 🎮 ЛИЧНОЕ ЗАДАНИЕ · {myRubgTask.title}
                  </div>
                  {/* v0.109: в других режимах во время игры написано, какая пакость применена */}
                  {myRubgTask.chaos && (
                    <span className="hud-chip pixel-corners px-2.5 py-1.5 font-pixel text-[9px] text-magma shrink-0" title={CHAOS_LIST.find((c) => c.kind === myRubgTask.chaos)?.desc}>
                      😈 {chaosLabel(myRubgTask.chaos)}
                    </span>
                  )}
                  {timerBadge}
                  {winTimerBadge}
                  {taskSizeBtns}
                  <span className="font-pixel text-[8px] text-faint shrink-0">Задание №{myJob.cellIdx + 1} · играешь ТОЛЬКО ты</span>
                </div>
                {/* v0.171: мышь с джойстика в окне задания — состояние и кнопка-тумблер */}
                {listGamepads().length > 0 && (
                  <div className="font-pixel text-[9px] text-gold mt-1.5 leading-snug">
                    {padMouseOffUi
                      ? <>🎮 Мышь с джойстика ВЫКЛЮЧЕНА — <span className="text-paper">{padToggleHint}</span> включит обратно</>
                      : <>{PAD_MOUSE_HINT} — клики по панели вверху и окнам; на экране игры R1/R2 — игровые триггеры · <span className="text-paper">{padToggleHint}</span> — мышь вкл/выкл</>}
                  </div>
                )}
                <div className="grid md:grid-cols-[220px_1fr] gap-4 mt-2">
                  {/* левая колонка: картинка, задание, кнопки */}
                  <div className="space-y-3 min-w-0">
                    <img
                      src={rTaskImg ?? (rRomDef ? cartImgSrcOf(rRomDef) : null) ?? cartridgeArt(myRubgTask.title, rName, myJob.cellIdx)}
                      alt={myRubgTask.title}
                      className="w-full border-[3px] border-edge object-cover"
                    />
                    {/* v0.147: та же цепочка — спец.картинка → обложка рома → заглушка */}
                    {myRubgTask.desc && <TaskDesc text={myRubgTask.desc} label="Задание" />}
                    <div className="tick-label text-faint">Ром: {rName} · {consoleLabel(rRomDef?.ext)}</div>
                    {/* «Глянуть карту мира» — снова доступна в режиме комнат: неоткрытое скрывает туман */}
                    <GhostBtn small onClick={() => setPeekMap(true)}>{Ic.map(12)} Глянуть карту мира</GhostBtn>
                    {/* v0.184: при пакости «Реверс крестовины»/«Без выстрелов» управление не меняется (замок как в основном окне) */}
                    {!controlsLocked && <GhostBtn small onClick={() => setControlsOpen(true)}>{Ic.gear(12)} Управление</GhostBtn>}
                    {controlsLocked && (
                      <div className="hud-chip pixel-corners px-3 py-2 text-[10px] text-magma border-magma">{lockChipText}</div>
                    )}
                    <EmuVolumeChip />
                    <GhostBtn small onClick={rubgToggleFs}>{isFs ? Ic.cross(12) : Ic.map(12)} {isFs ? 'Свернуть' : 'Во весь экран'}</GhostBtn>
                  </div>
                  {/* правая колонка: эмулятор + итоги */}
                  <div className="min-w-0 space-y-3">
                    <div ref={rubgEmuWrapRef} className={isFs ? 'bg-[#05070f] h-full w-full flex items-center justify-center p-4' : ''}>
                      <div style={isFs ? { width: `min(92vw, calc(88vh * ${consoleAspect(rRomExt).toFixed(4)}))` } : undefined}>
                  {rRomBuf ? (
                    <SegaBox
                      key={rEmuKey}
                      romData={rRomBuf}
                      ext={(rRomDef?.fileName.split('.').pop() ?? 'md').toLowerCase()}
                      core={rRomDef?.ext === 'nes' ? nesCoreForRom(rRomBuf) : undefined}
                      remapSpec={remapSpec}
                      chaos={myRubgTask?.chaos ? [myRubgTask.chaos] : []} /* v0.108: пакость задания действует и в РУБГ */
                      initialState={(rSaveState as string | null) ?? null}
                      onSaveDropped={() => setRSaveState(null)} /* v0.208: сейв несовместим с ядром → сброшен, гейт кодовых условий включается сам */
                      paused={!rubgJobArmed || peekMap || rubgPaused}
                      pausedHint={!rubgJobArmed ? 'Нажмите «Старт игры»' : rubgPaused && !peekMap ? 'ПАУЗА — нажмите «Продолжить»' : undefined}
                      onApi={(a) => { ejsApiRef.current = a; }}
                    />
                  ) : (
                    <div className="aspect-[256/240] max-h-[46vh] bg-black border-[3px] border-edge flex items-center justify-center">
                      <span className="font-pixel text-[8px] text-faint blink-hard">ЗАГРУЗКА РОМА…</span>
                    </div>
                  )}
                      </div>
                    </div>
                    <p className="text-[10px] text-faint">Никаких подтверждений — режим доверия. Победа: +{RUBG_WIN_HP}% HP + трофей, ячейка твоя. Поражение: −{RUBG_LOSE_HP}% HP. Остальные игроки продолжают бегать — на тебя никто не ждёт.</p>
                    {!rubgJobArmed ? (
                      <>
                        <PxBtn big color="gold" className="w-full pulse-ring" onClick={() => { sfx.start(); setRubgJobArmed(true); if (options.pauseOnTaskStart ?? true) setRubgPaused(true); }}>
                          {Ic.play(16)} Старт игры
                        </PxBtn>
                        <p className="text-[10px] text-dim leading-tight">Эмулятор загружен и стоит НА ПАУЗЕ — прочитайте задание, подготовьтесь и настройте управление. Игра начнётся по кнопке «Старт игры».</p>
                      </>
                    ) : (
                      <>
                        {rCodeOnly ? (
                          <p className="font-pixel text-[8px] text-teal text-center leading-relaxed border-2 border-[rgba(46,230,168,0.4)] px-2 py-2 mb-2">
                            🤖 ЗАДАНИЕ ТОЛЬКО ПО КОДУ — ручных кнопок «ПОБЕДА»/«ПОРАЖЕНИЕ» нет.
                            Код зачёта выполнится — победа зачтётся сама; код поражения — провал сам.
                          </p>
                        ) : (
                          <div className="grid grid-cols-3 gap-2">
                            <PxBtn color="teal" onClick={() => { sfx.success(); dispatch({ t: 'rubgJobDone', id: me, cellIdx: myJob.cellIdx, win: true }); }}>
                              🏆 ПОБЕДА +{RUBG_WIN_HP}%
                            </PxBtn>
                            <PxBtn color="coral" onClick={() => { sfx.fail(); dispatch({ t: 'rubgJobDone', id: me, cellIdx: myJob.cellIdx, win: false }); }}> {/* v0.207: классический звук поражения */}
                              💀 ПОРАЖЕНИЕ −{RUBG_LOSE_HP}%
                            </PxBtn>
                            <GhostBtn onClick={() => setRubgPaused((x) => !x)} title="Пауза эмулятора без сброса прогресса">
                              {rubgPaused ? Ic.play(13) : Ic.pause(13)} {rubgPaused ? 'Продолжить' : 'Пауза'}
                            </GhostBtn>
                          </div>
                        )}
                        <GhostBtn
                          className="w-full mt-2"
                          title={`Перезапустить игру с сохранения (или с начала, если сохранения нет) — как «Перезапуск задания» в других режимах${quickKeyLbl ? ` · быстрая загрузка: ${quickKeyLbl}` : ''}`}
                          onClick={() => { ejsApiRef.current?.loadSaveReliable((rSaveState as string | null) ?? null); sfx.alarm(); setTimerRestartTick((x) => x + 1); }}
                        >
                          {Ic.rotate(13)} Перезапуск задания{quickKeyLbl ? ` · ⚡${quickKeyLbl}` : ''}
                        </GhostBtn>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
            </div>
            );
          })()}

          {/* ---------- КАРМАН: ЗАЖАТЬ «НАЧАТЬ ВОРОВСТВО» (окантовка-часы, без лимита) ----------
              → ОТПУСТИТЬ: таймер и ВЫХОД 🚪 → WASD нащупывай предметы → «ЗАХВАТИТЬ» →
              донеси до ВЫХОДА → «СВОРОВАТЬ». Карман 10×10 клеток ---------- */}
          {(myStealing || (stealOpen && stealVictim)) && (() => {
            const vid = myStealing ? myStealing.victim : stealVictim!;
            const victim = s.players.find((x) => x.id === vid);
            const active = !!myStealing; // фаза таймера (хост подтвердил старт)
            const holdSec = stealHoldMs / 1000;
            /* окантовка-часы БЕЗ ЛИМИТА: полный оборот каждые 8 с, с каждым кругом цвет растёт */
            const holdTurns = Math.floor(holdSec / 8);
            const holdFrac = (holdSec % 8) / 8;
            const holdColor = ['#ff8b3f', '#ffcf3f', '#2ee6a8', '#35d46f'][Math.min(holdTurns, 3)];
            const leftMs = active ? Math.max(0, myStealing.startedAt + myStealing.dur * 1000 - Date.now()) : 0;
            const leftFrac = active ? Math.max(0, Math.min(1, leftMs / Math.max(1, myStealing.dur * 1000))) : 0;
            const frac = active ? leftFrac : holdFrac;
            const ringColor = active
              ? (frac > 0.5 ? '#2ee6a8' : frac > 0.25 ? '#ffcf3f' : '#ff5d73')
              : holdColor;
            const held = active ? pocketHeld : null; // предмет В РУКЕ
            const curIt = active && !held ? pocketLayout.get(pocketCur) : undefined;
            const atExit = pocketCur === POCKET_EXIT;
            return (
              <div className="fixed inset-0 z-[62] flex items-center justify-center bg-[rgba(4,6,14,0.85)] p-4">
                <div className="pixel-panel pixel-corners p-4 max-w-md w-full max-h-[94vh] overflow-y-auto">
                  <div className="flex items-center justify-between gap-2">
                    <div className="tick-label text-coral">🤏 КАРМАН · {victim?.name ?? '?'} · {POCKET_COLS}×{POCKET_CELLS / POCKET_COLS}</div>
                    {!active && (
                      <button onClick={() => { setStealOpen(false); setStealSent(false); }} className="text-dim hover:text-coral cursor-pointer" aria-label="Закрыть">{Ic.cross(14)}</button>
                    )}
                  </div>
                  <p className="text-[10px] text-faint mt-1">
                    {active
                      ? 'Старт от ВЫХОДА 🚪. WASD/стрелки/джой — нащупывай предметы (мышь выключена), встав на нужный — «ЗАХВАТИТЬ», донеси до выхода — «СВОРОВАТЬ». Пояс не воруется!'
                      : 'ЗАЖМИ «НАЧАТЬ ВОРОВСТВО» — окантовка крутится БЕЗ ЛИМИТА: сколько удержал — столько времени получишь. ОТПУСТИ — таймер пойдёт.'}
                  </p>
                  {/* СЕТКА 10×10 с окантовкой-часами; клетка 0 — ВЫХОД 🚪 */}
                  <div
                    className="mt-3 p-[4px]"
                    style={{ background: `conic-gradient(${ringColor} 0 ${(frac * 360).toFixed(1)}deg, rgba(49,60,114,0.55) ${(frac * 360).toFixed(1)}deg 360deg)` }}
                  >
                    <div className="bg-[#0d1226] p-1.5 grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${POCKET_COLS}, minmax(0, 1fr))` }}>
                      {Array.from({ length: POCKET_CELLS }).map((_, i) => {
                        if (i === POCKET_EXIT) {
                          return (
                            <div
                              key="pocket-exit"
                              title="ВЫХОД — отсюда начинаешь и сюда несёшь добычу (дойти стрелками/WASD)"
                              className={`aspect-square min-h-0 flex items-center justify-center text-[11px] leading-none select-none border-2 ${pocketCur === POCKET_EXIT && active ? 'border-teal bg-teal/25' : 'border-teal/60 bg-teal/10'}`}
                            >🚪</div>
                          );
                        }
                        const it = pocketLayout.get(i);
                        const sel = active && i === pocketCur;
                        const heldHere = !!held && it?.id === held.id;
                        /* МЫШЬЮ клетку выбрать НЕЛЬЗЯ: перемещение — только стрелки/WASD/джой/экранные стрелки */
                        return (
                          <div
                            key={i}
                            className={`aspect-square min-h-0 border flex items-center justify-center leading-none select-none ${sel ? (held ? 'border-gold bg-gold/20' : 'border-coral bg-coral/15') : heldHere ? 'border-gold/70 bg-gold/10' : it ? 'border-[#313c72]' : 'border-[#1a2244]'}`}
                            title={it ? RUBG_ITEMS[it.kind].name : 'пусто'}
                          >
                            {active && heldHere ? (
                              <span className="text-[10px]">🤏</span>
                            ) : active && it ? (
                              <span className="text-[10px]">{RUBG_ITEMS[it.kind].icon}</span>
                            ) : (
                              <span className="text-[7px] text-[#1a2244]">·</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  {active ? (
                    <>
                      <div className={`font-display text-2xl text-center my-2 ${(leftMs < 2000) ? 'text-coral blink-hard' : 'text-paper'}`}>{(leftMs / 1000).toFixed(1)} с</div>
                      {held && (
                        <div className={`text-center text-[10px] mb-1.5 ${atExit ? 'text-teal' : 'text-gold'}`}>
                          В РУКЕ: {RUBG_ITEMS[held.kind].icon} {RUBG_ITEMS[held.kind].name} — {atExit ? 'жми «СВОРОВАТЬ»!' : 'донеси до ВЫХОДА 🚪'}
                        </div>
                      )}
                      <div className="grid grid-cols-4 gap-1.5">
                        <button onClick={() => setPocketCur((c) => Math.max(0, c - POCKET_COLS))} className="py-2 border-2 border-edge text-paper font-pixel text-[9px] cursor-pointer hover:border-edge2 active:bg-edge/40">▲</button>
                        <button onClick={() => setPocketCur((c) => Math.max(0, c - 1))} className="py-2 border-2 border-edge text-paper font-pixel text-[9px] cursor-pointer hover:border-edge2 active:bg-edge/40">◀</button>
                        <button onClick={() => setPocketCur((c) => Math.min(POCKET_CELLS - 1, c + 1))} className="py-2 border-2 border-edge text-paper font-pixel text-[9px] cursor-pointer hover:border-edge2 active:bg-edge/40">▶</button>
                        <button onClick={() => setPocketCur((c) => Math.min(POCKET_CELLS - 1, c + POCKET_COLS))} className="py-2 border-2 border-edge text-paper font-pixel text-[9px] cursor-pointer hover:border-edge2 active:bg-edge/40">▼</button>
                      </div>
                      {/* КОНТЕКСТНАЯ КНОПКА: на предмете — ЗАХВАТИТЬ; с предметом на ВЫХОДЕ — СВОРОВАТЬ */}
                      <PxBtn
                        color={held ? (atExit ? 'teal' : 'gold') : curIt ? 'coral' : 'gold'}
                        className="w-full mt-2"
                        disabled={held ? !atExit : !curIt}
                        onClick={() => pocketAct(myStealing.victim)}
                      >
                        {held
                          ? (atExit ? `🤏 СВОРОВАТЬ: ${RUBG_ITEMS[held.kind].name}` : '🏃 НЕСИ ДО ВЫХОДА 🚪')
                          : curIt
                            ? `✋ ЗАХВАТИТЬ: ${RUBG_ITEMS[curIt.kind].name}`
                            : '🔍 нащупай предмет (WASD/тап)'}
                      </PxBtn>
                      <button onClick={() => dispatch({ t: 'rubgStealFail', id: me, victimId: myStealing.victim })} className="mt-2 w-full text-[10px] text-faint underline cursor-pointer">Убрать руку (раскроешь себя)</button>
                    </>
                  ) : (
                    <>
                      <div className="font-display text-sm text-center my-2 text-magma">
                        Держишь {(stealHoldMs / 1000).toFixed(1)} с → столько же будет времени в кармане
                      </div>
                      <button
                        onPointerDown={stealHoldOn}
                        onPointerUp={stealHoldOff}
                        onPointerLeave={() => { if (stealHoldRef.current) stealHoldOff(); }}
                        disabled={stealSent}
                        className="w-full py-3 btn-px pixel-corners btn-coral text-sm select-none touch-none"
                      >
                        🤏 НАЧАТЬ ВОРОВСТВО (держи без лимита)
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ---------- ЖЕРТВА: ТОЛЬКО слабовидные ПОМЕХИ (без надписей) — чем дольше роются, тем сильнее.
              «Остановить воровство» — в обычном инвентаре (кнопка «Инвентарь») ---------- */}
          {mySteal && !myStealing && (() => {
            const elapsed = Math.min(1, (Date.now() - mySteal.startedAt) / (mySteal.dur * 1000));
            return (
              <div
                className="fixed inset-0 z-[55] pointer-events-none"
                style={{
                  opacity: 0.07 + elapsed * 0.6,
                  background: 'repeating-linear-gradient(0deg, rgba(255,255,255,0.10) 0 2px, transparent 2px 5px), repeating-linear-gradient(90deg, rgba(255,93,115,0.12) 0 3px, transparent 3px 7px)',
                  mixBlendMode: 'screen',
                }}
              />
            );
          })()}

          {/* ---------- ПОЯС RUBG: 3 слота на экране (только они действуют); ----------
              остальное — в ОБЩЕМ инвентаре (кнопка «Инвентарь» внизу). Пояс НЕ воруется ---------- */}
          {mySteal === undefined && (
            <div className="fixed bottom-3 right-3 z-30 w-64 pixel-panel pixel-corners p-2.5 space-y-1.5 max-h-[62vh] overflow-y-auto">
              <div className="tick-label">🧰 ПОЯС · HP {Math.round(mePlayer.hp ?? 100)}% · слотов {RUBG_BELT_SLOTS}</div>
              {/* ЯЩИК РЯДОМ: подсказка ТОЛЬКО когда отмычки на поясе нет (некому показать кнопку).
                  Когда отмычка на поясе — чип СКРЫТ: у самой отмычки есть своя кнопка
                  «ОТКРЫТЬ ЯЩИК №N» — единственная, без дублей (раньше кнопка была в двух местах). */}
              {nearBox && !beltLockpick && (
                <div className="border-2 border-[#ffcf3f]/70 bg-[#ffcf3f]/10 px-2 py-1.5">
                  <div className="font-display text-[11px] text-[#ffcf3f]">📦 РЯДОМ ЯЩИК №{nearBox.idx + 1}</div>
                  <p className="text-[9px] text-faint leading-tight mt-0.5">нужна отмычка 🔑 на поясе — надень её из ИНВЕНТАРЯ, кнопка взлома появится на самой отмычке</p>
                </div>
              )}
              {(() => {
                const inv = mePlayer.items ?? [];
                const belted = inv.filter((x: RubgItem) => x.belt);
                const slots = Array.from({ length: RUBG_BELT_SLOTS }, (_, i) => belted[i] as RubgItem | undefined);
                return slots.map((it: RubgItem | undefined, slot: number) => {
                  if (!it) {
                    return (
                      <div key={`beltEmpty${slot}`} className="border-2 border-dashed border-edge px-2 py-2.5 text-center font-pixel text-[8px] text-faint">
                        слот {slot + 1} пуст{inv.length > belted.length ? ' — надень предмет из ИНВЕНТАРЯ' : ''}
                      </div>
                    );
                  }
                  const meta = RUBG_ITEMS[it.kind];
                  const heal = meta.hp > 0 && meta.radius === 0;
                  const weapon = meta.radius > 0;
                  const isStealCard = it.kind === 'steal';
                  const isStealthCard = it.kind === 'stealth';
                  /* рядом есть играющий в радиусе кражи? */
                  const mp = s.journeyPos?.[me];
                  const stealNear = isStealCard && mp
                    ? Object.entries(rubg?.jobs ?? {}).some(([pid]) => {
                        if (pid === me) return false;
                        const jp = s.journeyPos?.[pid];
                        return !!jp && Math.hypot(jp.x - mp.x, jp.y - mp.y) <= RUBG_STEAL_RANGE * CELL;
                      })
                    : false;
                  return (
                    <div key={it.id} className="border-2 border-[#ff8b3f]/60 bg-[#ff8b3f]/5 px-2 py-1.5">
                      <div className="font-display text-[11px] text-paper flex items-center gap-1.5">
                        <span>{meta.icon}</span>
                        <span className="min-w-0 truncate">{meta.name}</span>
                        {isStealCard && it.uses !== undefined && <span className="ml-auto font-pixel text-[8px] text-teal">×{it.uses}</span>}
                        {heal && <span className="ml-auto font-pixel text-[8px] text-teal">+{meta.hp}%</span>}
                        {weapon && <span className="ml-auto font-pixel text-[8px] text-coral">−{meta.hp}% · {meta.radius} кл</span>}
                      </div>
                      {heal && (
                        <button
                          onClick={() => dispatch({ t: 'rubgUseItem', id: me, itemId: it.id })}
                          disabled={(mePlayer.hp ?? 100) >= RUBG_HP_MAX}
                          className="mt-1 w-full py-1 border-2 border-teal text-teal font-pixel text-[8px] cursor-pointer hover:bg-teal/10 disabled:opacity-35 disabled:cursor-not-allowed"
                        >{(mePlayer.hp ?? 100) >= RUBG_HP_MAX ? 'HP ПОЛНОЕ' : 'ИСПОЛЬЗОВАТЬ'}</button>
                      )}
                      {isStealCard && (
                        <button
                          onClick={stealOpenFlow}
                          disabled={!stealNear}
                          className={`mt-1 w-full py-1.5 border-2 font-pixel text-[8px] select-none touch-none ${stealNear ? 'border-coral text-coral cursor-pointer hover:bg-coral/10' : 'border-edge text-faint cursor-not-allowed'}`}
                        >{stealNear ? '🤏 УКРАСТЬ' : 'подойди к играющему'}</button>
                      )}
                      {isStealthCard && (
                        <button
                          onClick={() => dispatch({ t: 'rubgStealth', id: me })}
                          className="mt-1 w-full py-1 border-2 border-[#c07aff] text-[#c07aff] font-pixel text-[8px] cursor-pointer hover:bg-[#c07aff]/10"
                        >👻 АКТИВИРОВАТЬ СТЕЛС</button>
                      )}
                      {it.kind === 'lockpick' && (
                        <button
                          onClick={() => { if (nearBox) openHack(nearBox.idx); }}
                          disabled={!nearBox}
                          className={`mt-1 w-full py-1 border-2 font-pixel text-[8px] select-none touch-none ${nearBox ? 'border-teal text-teal cursor-pointer hover:bg-teal/10' : 'border-edge text-faint cursor-not-allowed'}`}
                        >{nearBox ? `🔓 ОТКРЫТЬ ЯЩИК №${nearBox.idx + 1}` : 'подойди к ящику 📦'}</button>
                      )}
                      {weapon && (
                        <button
                          onClick={() => setAimItemId(aimItemId === it.id ? null : it.id)}
                          className="mt-1 w-full py-1 border-2 border-magma text-magma font-pixel text-[8px] cursor-pointer hover:bg-magma/10"
                        >{aimItemId === it.id ? 'ВЫБЕРИ ЦЕЛЬ ↓' : 'АТАКА →'}</button>
                      )}
                      {weapon && aimItemId === it.id && (() => {
                        const mp2 = s.journeyPos?.[me];
                        const range = meta.radius * CELL;
                        const targets = mp2
                          ? s.players.filter((q) => {
                              if (q.id === me || !q.alive || q.spect) return false;
                              if ((rubg?.stealth ?? []).includes(q.id)) return false; // в стелсе не видно
                              const jp = s.journeyPos?.[q.id];
                              return !!jp && Math.hypot(jp.x - mp2.x, jp.y - mp2.y) <= range;
                            })
                          : [];
                        return (
                          <div className="mt-1 space-y-1">
                            {targets.length === 0 && <div className="text-[9px] text-faint">Никого в радиусе {meta.radius} кл</div>}
                            {targets.map((q) => {
                              const jp = s.journeyPos?.[q.id]!;
                              const d2 = Math.hypot(jp.x - mp2!.x, jp.y - mp2!.y);
                              const busy = !!(rubg?.jobs ?? {})[q.id];
                              const chance = busy ? 100 : Math.round(Math.max(15, 1 - d2 / range) * 100);
                              return (
                                <button
                                  key={q.id}
                                  onClick={() => { dispatch({ t: 'rubgShoot', id: me, itemId: it.id, targetId: q.id }); setAimItemId(null); }}
                                  className="w-full text-left px-2 py-1 border-2 border-edge font-pixel text-[8px] text-paper cursor-pointer hover:border-magma"
                                >
                                  {busy ? '🎯' : '👟'} {q.name} · {Math.round(d2 / CELL)}кл · {chance}%{busy ? ' (играет)' : ''}
                                </button>
                              );
                            })}
                          </div>
                        );
                      })()}
                      {/* Перемещение предметов (на пояс / с пояса) — ТОЛЬКО в инвентаре (кнопка «Инвентарь» вверху):
                          с пояса снимать на бегу было нельзя — случайные нажатия убирали нужное оружие */}
                    </div>
                  );
                });
              })()}
              {/* Кнопка «Инвентарь» здесь НЕ нужна: она есть вверху, рядом с «Карта мира» */}
              <p className="text-[8px] text-faint leading-tight">На поясе макс. {RUBG_BELT_SLOTS} предмета — только они действуют (лечиться/стрелять/воровать/стелс/взлом). Пояс НЕ воруется. Надеть/снять — только в ИНВЕНТАРЕ.</p>
            </div>
          )}

          {/* ---------- ВЗЛОМ ЯЩИКА: мини-игра «ЗАМОК В РАЗРЕЗЕ» ----------
              Отмычка выбирается на поясе; в окне — замок сбоку, отмычка и 5 подпружиненных
              бойков. Мышь влево-вправо — выбор бойка, движение мышьей ВВЕРХ — удар по бойку
              (чем резче — тем выше подскок; пружины у бойков случайные: плавные и резкие).
              В верхней точке — «ЗАФИКСИРОВАТЬ». Фиксация мимо верхней точки — отмычка СЛОМАНА,
              но окно остаётся открытым: «ДРУГАЯ ОТМЫЧКА» (новый случайный расклад бойков) /
              «ОТКРЫТЬ СИЛОЙ» (25%, провал — бан; доступно ТОЛЬКО после поломки отмычки) /
              «ПРЕКРАТИТЬ ВЗЛОМ» (отказ тоже ломает отмычку — спамить попытками нельзя) ---------- */}
          {hackBox && (() => {
            const lp = (mePlayer.items ?? []).find((x) => x.kind === 'lockpick' && x.belt);
            /* прекратить взлом: если отмычка ещё «в замке» (не сломана и не потрачена на успех) —
               она СЧИТАЕТСЯ СЛОМАННОЙ: выхода без потери отмычки нет, спамить попытками нельзя */
            const stopHack = () => {
              if (!hackBroken && lp) {
                dispatch({ t: 'rubgBoxBreak', id: me, cellIdx: hackBox.cellIdx, itemId: lp.id });
                sfx.pinBreak();
                useApp.getState().toast('Взлом прекращён — отмычка сломана', 'err');
              }
              setHackBox(null);
            };
            return (
              <div className="fixed inset-0 z-[64] flex items-center justify-center bg-[rgba(4,6,14,0.85)] p-4">
                <div className="pixel-panel pixel-corners p-4 max-w-md w-full max-h-[94vh] overflow-y-auto">
                  <div className="flex items-center justify-between gap-2">
                    <div className="tick-label text-gold">{hackBroken ? '🔓 ЗАМОК ЯЩИКА №' + (hackBox.cellIdx + 1) + ' · отмычка сломана' : '🔓 ЗАМОК ЯЩИКА №' + (hackBox.cellIdx + 1) + ' · попытка ' + (hackAttempt + 1)}</div>
                    <button onClick={stopHack} className="text-dim hover:text-coral cursor-pointer" aria-label="Прекратить взлом">{Ic.cross(14)}</button>
                  </div>
                  <p className="text-[10px] text-faint mt-1">
                    {hackBroken
                      ? 'Отмычка сломана о замок. Можно взять другую отмычку (новый случайный расклад бойков), попробовать открыть СИЛОЙ или прекратить взлом.'
                      : 'Мышь влево-вправо — выбор бойка. Двигай мышь ВВЕРХ — боек подлетает (сила = скорость мыши, пружины у всех разные). В зелёной зоне жми «ЗАФИКСИРОВАТЬ» — промах сломает отмычку!'}
                  </p>
                  <div className={hackBroken ? 'opacity-40 pointer-events-none' : undefined}>
                    <LockpickGame
                      attempt={hackAttempt}
                      fixedInit={hackFixed}
                      onFix={(arr) => { setHackFixed(arr); sfx.pinFix(); }}
                      onBreak={() => {
                        if (lp) dispatch({ t: 'rubgBoxBreak', id: me, cellIdx: hackBox.cellIdx, itemId: lp.id });
                        sfx.pinBreak();
                        useApp.getState().toast('Отмычка СЛОМАНА — нужна новая (ящики и победы в заданиях дают отмычки)', 'err');
                        setHackBroken(true); // интерфейс НЕ закрывается: другая отмычка / сила / прекратить
                      }}
                    />
                  </div>
                  {hackBroken ? (
                    <div className="mt-2 space-y-2">
                      <div className="border-2 border-coral bg-coral/10 px-2 py-1.5 font-pixel text-[9px] text-coral uppercase">❌ отмычка сломана — мини-игра прервана</div>
                      <div className="grid grid-cols-2 gap-2">
                        <PxBtn
                          color="gold"
                          disabled={!lp}
                          title={lp ? 'Новая попытка со случайным раскладом бойков' : 'Нет отмычки на поясе — надень её в ИНВЕНТАРЕ'}
                          onClick={() => { setHackFixed(randomPrePins()); setHackAttempt((a) => a + 1); setHackBroken(false); }}
                        >🔑 ДРУГАЯ ОТМЫЧКА</PxBtn>
                        <button
                          onClick={() => {
                            if (!forceArm) { setForceArm(true); window.setTimeout(() => setForceArm(false), 4000); return; }
                            setForceArm(false);
                            dispatch({ t: 'rubgBoxForce', id: me, cellIdx: hackBox.cellIdx });
                            setHackBox(null);
                          }}
                          className={`py-2 px-2 border-2 font-pixel text-[9px] uppercase select-none touch-none ${forceArm ? 'border-coral bg-coral/15 text-coral' : 'border-magma text-magma cursor-pointer hover:bg-magma/10'}`}
                        >{forceArm ? '⚠ точно? ящик закроется навсегда' : '💥 открыть силой · 25%'}</button>
                      </div>
                      {!lp && <p className="text-[9px] text-faint leading-tight">Отмычек на поясе нет. Открой ИНВЕНТАРЬ (вверху), надень отмычку на пояс и снова нажми «открыть ящик».</p>}
                      <PxBtn color="dim" className="w-full" onClick={stopHack}>✋ ПРЕКРАТИТЬ ВЗЛОМ</PxBtn>
                    </div>
                  ) : (
                    <div className="mt-2 space-y-2">
                      <PxBtn
                        color="gold"
                        className="w-full"
                        disabled={(hackFixed.filter(Boolean).length ?? 0) < 5}
                        title={(hackFixed.filter(Boolean).length ?? 0) < 5 ? 'Сначала зафиксируй все 5 бойков в верхней точке' : undefined}
                        onClick={() => {
                          if (lp) dispatch({ t: 'rubgBoxHack', id: me, cellIdx: hackBox.cellIdx, itemId: lp.id });
                          sfx.boxOpen();
                          setHackFixed([]);
                          setHackBox(null);
                        }}
                      >🔓 ОТКРЫТЬ ЗАМОК ЯЩИКА</PxBtn>
                      <PxBtn color="dim" className="w-full" onClick={stopHack}>✋ ПРЕКРАТИТЬ ВЗЛОМ (отмычка сломается)</PxBtn>
                    </div>
                  )}
                  <p className="text-[9px] text-faint leading-tight mt-1.5">Попытка тратит ОТМЫЧКУ 🔑 с пояса (победа, поломка или отказ от взлома). «СИЛОЙ» — только когда отмычка сломана: шанс 25%, провал закрывает этот ящик для тебя НАВСЕГДА. У каждой новой попытки — свой случайный расклад бойков.</p>
                </div>
              </div>
            );
          })()}
        </>
      )}

      {/* v0.107: окно победителя «поставить своё задание / оставить прежнее» УБРАНО —
          в VERSUS ячейка после победы ломается ДО КОНЦА КАТКИ (решать больше нечего) */}

      {tplOpen && <TemplateModal cellIdx={active?.pos ?? 0} onClose={() => setTplOpen(false)} />}
      {/* v0.109 БОГАЧ: панель донатов (статус слушателя, минималка, пул, ручная форма, шпаргалка) */}
      {bogOpen && <BogachPanel onClose={() => setBogOpen(false)} />}
      {/* v0.116: окно ПОЛНОЙ истории партии — скролл колёсиком, поиск, время событий */}
      {histOpen && <HistoryModal onClose={() => setHistOpen(false)} />}

      {/* ---------- v0.56: КАТ-СЦЕНА — кино-полосы (v0.60 — без плашки;
           v0.61 — у «Растворяющихся» тоже РЕЗКИЙ край: сплошной чёрный без градиента;
           v0.62 — постоянной кнопки «⏭ ПРОПУСТИТЬ [ESC]» больше нет: подсказка
           плавно проявляется ТОЛЬКО при нажатом ESC, полоска заполняется, пока
           клавиша удерживается; додержал — кат-сцена пропущена;
           v0.65 — полосы «Растворяющихся» НИЖЕ (10vh вместо 13vh), и ТЕ ЖЕ полосы
           показывает КИНО-ЗАХВАТ БОССА: босс поймал фишку — экран в полосах,
           задание началось — полосы плавно ушли (управление вернули)) ---------- */}
      {(cutActive || cutBarsOut || carryBars || carryBarsOut) && (() => {
        const canSkip = cutRef.current?.def.skippable !== false;
        const dissolving = (options.cutBars ?? 'dissolve') !== 'classic'; // v0.57: стиль полос из общих опций
        const barsIn = cutActive || carryBars; // v0.65: полосы на экране (кино или захват боссом)
        const barCls = (side: 'top' | 'bottom') =>
          barsIn
            ? (dissolving ? `cut-bar-d-${side}` : `cut-bar-${side}`)
            : (dissolving ? `cut-bar-d-${side} cut-out-${side}` : `cut-bar-${side} cut-out-${side}`); // уход — плавный у обоих стилей
        return (
          <div className="fixed inset-0 z-[70] pointer-events-none cut-keep">
            <div className={`absolute inset-x-0 top-0 bg-black ${barCls('top')}`} style={{ height: dissolving ? '10vh' : '7vh' }} />
            <div className={`absolute inset-x-0 bottom-0 bg-black ${barCls('bottom')}`} style={{ height: dissolving ? '10vh' : '7vh' }} />
            {cutActive && canSkip && (
              /* v0.62: подсказка пропуска — только визуальная (pointer-events-none);
                 держится смонтированной всё кино, чтобы работать transition гашения */
              <div
                aria-hidden
                className={`cut-esc-hint absolute right-4 bottom-[8.5vh] px-4 py-2 border-2 border-gold bg-[rgba(4,6,14,0.7)] font-pixel text-[10px] text-gold text-center ${cutEscHint ? 'cut-esc-on' : ''}`}
              >
                ДЕРЖИТЕ ESC — ПРОПУСК
                <span className="block h-[3px] mt-1.5 bg-[rgba(255,207,63,0.18)] overflow-hidden">
                  {cutEscHint && (
                    <span
                      key={cutEscSession}
                      className="block h-full bg-gold"
                      style={{ width: '0%', animation: `cutEscFill ${CUT_ESC_HOLD_MS}ms linear forwards` }}
                    />
                  )}
                </span>
              </div>
            )}
          </div>
        );
      })()}

      {/* ---------- квиз (видят все живые игроки) ---------- */}
      <QuizOverlay />
    </div>
  );
}

/* ---------- кубик ---------- */

/* v0.100 МИНИ-ИКОНКА игрока у имени (шапка партии, окна заданий, плашки трансляций).
   Иконки живут ВНЕ состояния партии (store.icons — заполняется сообщениями «picon»);
   нет иконки — ничего не рисуем (остаётся цветная плашка) */
function PlayerIcon({ pid, size = 16, className = '' }: { pid: string; size?: number; className?: string }) {
  const icon = useApp((x) => x.icons[pid]);
  if (!icon) return null;
  return (
    <img
      src={icon}
      alt=""
      title="Мини-иконка игрока (задаётся в Опциях)"
      className={`shrink-0 object-contain ${className}`}
      style={{ width: size, height: size, imageRendering: 'pixelated' }}
    />
  );
}

function DieFace({ v, dropping, delay, rolling, blank, frame }: { v: number; dropping?: boolean; delay?: boolean; rolling?: boolean; blank?: boolean; frame?: string }) {
  const pips: Record<number, [number, number][]> = {
    0: [], // «Кубики-0»: пустая грань
    1: [[1, 1]],
    2: [[0, 0], [2, 2]],
    3: [[0, 0], [1, 1], [2, 2]],
    4: [[0, 0], [0, 2], [2, 0], [2, 2]],
    5: [[0, 0], [0, 2], [1, 1], [2, 0], [2, 2]],
    6: [[0, 0], [0, 2], [1, 0], [1, 2], [2, 0], [2, 2]],
  };
  if (blank) {
    return (
      <div
        className="w-16 h-16 border-[3px] border-dashed border-edge2 shadow-[0_6px_0_rgba(0,0,0,0.35)] flex items-center justify-center"
        style={frame ? { borderColor: frame, boxShadow: `0 6px 0 rgba(0,0,0,0.35), 0 0 10px ${frame}33` } : undefined}
      >
        <span className="font-pixel text-[12px] text-faint">?</span>
      </div>
    );
  }
  return (
    <div
      className={`w-16 h-16 bg-paper border-[3px] border-abyss shadow-[0_6px_0_rgba(0,0,0,0.5)] grid grid-cols-3 grid-rows-3 p-2 ${dropping ? 'dice-drop' : ''} ${rolling ? 'shake-hard' : ''}`}
      style={{
        ...(dropping && delay ? { animationDelay: '0.07s' } : {}),
        ...(frame ? { borderColor: frame, boxShadow: `0 6px 0 rgba(0,0,0,0.5), 0 0 14px ${frame}44` } : {}),
      }}
    >
      {[...Array(9)].map((_, i) => {
        const r = Math.floor(i / 3), c = i % 3;
        const on = (pips[v] ?? pips[1]).some(([pr, pc]) => pr === r && pc === c);
        return <span key={i} className={`rounded-[2px] ${on ? 'bg-abyss' : ''}`} />;
      })}
    </div>
  );
}

/* ---------- шаблон нового задания ---------- */

function TemplateModal({ cellIdx, onClose }: { cellIdx: number; onClose: () => void }) {
  const { roms, saves, session, selfId, sessionMap } = useApp();
  const [romId, setRomId] = useState('');
  const [saveId, setSaveId] = useState('');
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [chaosCardId, setChaosCardId] = useState('');
  const [joyId, setJoyId] = useState('');
  const romSaves = saves.filter((x) => x.romId === romId);
  /* в игре выбираются ТОЛЬКО уровни/боссы/моё задание — частные живут в редакторе заданий */
  const pickableSaves = romSaves.filter((x) => saveKindOf(x) !== 'private');
  /* ромы группируются по папкам — как в «Запуске эмулятора» и редакторе заданий */
  const romFolders = [...new Set(roms.map((r) => r.folder ?? '').filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
  const looseRoms = roms.filter((r) => !r.folder);
  const mePlayer = session?.players.find((p) => p.id === selfId);
  const chaosCards = (mePlayer?.inventory ?? []).filter((c) => !!c.chaos);

  const apply = () => {
    const romIsNes = roms.find((r) => r.id === romId)?.ext === 'nes';
    if (!romId || (romIsNes && !saveId)) {
      useApp.getState().toast(romIsNes ? 'Выберите ром и сохранение' : 'Выберите ром', 'err');
      return;
    }
    /* v0.109: НЕПРАВИЛЬНАЯ ПАКОСТЬ/РАДОСТЬ при замене задания — кубиковые карточки
       и «+1 кубик» бессмысленны в режимах без кубиков: не применяем, просим другую */
    const card = chaosCards.find((c) => c.id === chaosCardId);
    if (card?.chaos && DONATE_DICE_ONLY.includes(card.chaos) && !hasDice(sessionMap?.mode)) {
      sfx.fail();
      useApp.getState().toast(`Выбери другую, эта не верная: пакость «${card.name}» — в этом режиме нет кубиков`, 'err');
      return;
    }
    if (joyId === 'joy-diePlus' && !hasDice(sessionMap?.mode)) {
      sfx.fail();
      useApp.getState().toast('Выбери другую, эта не верная: радость «+1 кубик» — в этом режиме нет кубиков', 'err');
      return;
    }
    const task: TaskDef = {
      romId, saveId: saveId || undefined,
      title: title.trim() || (roms.find((r) => r.id === romId)?.name ?? 'Задание'),
      desc: desc.trim() || 'Задание, придуманное игроком на этой сессии.',
      joy: (joyId || undefined) as TaskDef['joy'],
    };
    /* v0.107: окно победителя VERSUS удалено — TemplateModal живёт только как «своё задание»
       на свою ячейку в Ретрополии/Джёрни/Квесте (setCellTask, как раньше) */
    dispatch({ t: 'setCellTask', id: useApp.getState().selfId, cellIdx, task, cardId: chaosCardId || undefined });
    sfx.success();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[rgba(4,6,14,0.85)]" onClick={onClose} />
      <div className="relative pixel-panel pixel-corners pop-in w-full max-w-md p-5">
        <div className="font-display uppercase tracking-wide text-magma text-sm mb-3 flex items-center gap-2">
          {Ic.cart(16)} Шаблон задания · ячейка №{cellIdx + 1}
        </div>
        <p className="text-[11px] text-dim mb-3">Ром и сохранение из библиотеки — как в папках с шаблонами. Задание действует до конца этой сессии.</p>
        <div className="space-y-3">
          <Field label="Ром (по папкам)">
            <select className="field-in w-full px-2 py-2 text-sm" value={romId} onChange={(e) => { setRomId(e.target.value); setSaveId(''); }}>
              <option value="">— выбрать —</option>
              {romFolders.map((f) => (
                <optgroup key={`f-${f}`} label={`📁 ${f}`}>
                  {roms.filter((r) => r.folder === f).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </optgroup>
              ))}
              {looseRoms.length > 0 && (
                romFolders.length
                  ? <optgroup label="Без папки">{looseRoms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup>
                  : looseRoms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)
              )}
            </select>
          </Field>
          <Field label="Сохранение (уровни / боссы / моё задание)">
            <select className="field-in w-full px-2 py-2 text-sm" value={saveId} onChange={(e) => setSaveId(e.target.value)}>
              <option value="">— без сохранения (старт с начала) —</option>
              {(['level', 'boss', 'mytask'] as const).map((k) => {
                const list = pickableSaves.filter((x) => saveKindOf(x) === k);
                if (!list.length) return null;
                return (
                  <optgroup key={k} label={SAVE_KIND_LABEL[k]}>
                    {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </optgroup>
                );
              })}
            </select>
            <p className="text-[10px] text-faint mt-1">Частные сохранения в игре не выбираются — они доступны только в редакторе заданий.</p>
          </Field>
          <Field label="Название">
            <input className="field-in w-full px-3 py-2 text-sm" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Chip'n'Dale 2 — босс" />
          </Field>
          <Field label="Описание">
            <textarea className="field-in w-full px-3 py-2 text-sm h-16 resize-none" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Пройти босса с одной полоской здоровья…" />
          </Field>
          <Field label="Пакость из инвентаря (необязательно, максимум одна)">
              {chaosCards.length === 0 ? (
                <p className="text-[11px] text-dim">В инвентаре нет пакостных карточек — они выпадают на ячейках-шансах.</p>
              ) : (
                <div className="grid gap-1 max-h-[150px] overflow-y-auto pr-1">
                  <button
                    onClick={() => setChaosCardId('')}
                    className={`text-left px-2.5 py-1.5 border-2 text-[11px] cursor-pointer transition-colors ${chaosCardId === '' ? 'border-edge2 text-paper' : 'border-edge text-dim hover:border-edge2'}`}
                  >
                    {chaosCardId === '' ? '●' : '○'} Без пакости
                  </button>
                  {chaosCards.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => { setChaosCardId(c.id); sfx.hover(); }}
                      className={`text-left px-2.5 py-1.5 border-2 text-[11px] cursor-pointer transition-colors ${chaosCardId === c.id ? 'border-magma bg-magma/10 text-paper' : 'border-edge text-dim hover:border-edge2'}`}
                      title={c.desc}
                    >
                      {chaosCardId === c.id ? '●' : '○'} 😈 {c.name}
                    </button>
                  ))}
                </div>
              )}
              {chaosCardId && <p className="text-[10.5px] text-magma mt-1">Карточка будет потрачена — следующий играющий здесь получит пакость.</p>}
          </Field>
          <Field label="Радость за прохождение (награда прошедшему, максимум одна)">
            <select className="field-in w-full px-2 py-2 text-sm" value={joyId} onChange={(e) => { setJoyId(e.target.value); sfx.hover(); }}>
              <option value="">— без радости —</option>
              {JOY_LIST.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
            </select>
            {joyId && (
              <p className="text-[10.5px] text-teal mt-1">🎉 {JOY_LIST.find((j) => j.id === joyId)?.desc}</p>
            )}
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <GhostBtn onClick={onClose}>Отмена</GhostBtn>
            <PxBtn color="magma" onClick={apply}>{Ic.check(14)} Заменить задание</PxBtn>
          </div>
        </div>
      </div>
    </div>
  );
}

void idbGet;

/* ---------- инвентарь: монопольные карточки, торги карточками и ячейками ---------- */

const fmtPrice = (m: number, t: number): string =>
  m > 0 && t > 0 ? `${m} мин + ${t} поп.` : m > 0 ? `${m} мин` : `${t} поп.`;

/* Цвета карточек «как в монополии»: цветная обводка + цветная шапка с названием */
function cardColors(c: CardDef): { band: string; ink: string } {
  if (c.chaos) return { band: '#ff5d73', ink: '#2a0810' };
  if (c.kind === 'joy') return { band: '#2ee6a8', ink: '#06281c' };
  if (c.kind === 'trap') return { band: '#ff8b3f', ink: '#2b1204' };
  return { band: '#ffcf3f', ink: '#2b2004' };
}

const cardBadge = (c: CardDef): string => {
  if (c.chaos) return '😈 ПАКОСТЬ';
  if (c.kind === 'joy') {
    if (c.effect.type === 'immuneSega' || c.effect.type === 'immuneNes') return '🛡 ИММУНИТЕТ';
    return '🎉 РАДОСТЬ';
  }
  return c.kind === 'trap' ? '☠ ЛОВУШКА' : '🌟 БОНУС';
};

/* ---------- v0.116: ОКНО ПОЛНОЙ ИСТОРИИ ПАРТИИ ----------
   Мини-кнопка в углу лога открывает это окно: ВСЯ история (до 600 событий),
   прокрутка колёсиком, ПОИСК по буквам/именам игроков и ВРЕМЯ каждого события.
   Обычный лог в углу — как был: без времени, последние 6 строк. */
function HistoryModal({ onClose }: { onClose: () => void }) {
  const s = useApp((st) => st.session);
  const [q, setQ] = useState('');
  const total = s?.logFull?.length ?? 0;
  const entries = useMemo(() => {
    /* старые партии без logFull — строим из короткого лога (время неизвестно) */
    const full = s?.logFull?.length ? s.logFull : (s?.log ?? []).map((text) => ({ text, ts: 0 }));
    const query = q.trim().toUpperCase();
    /* поиск — обычное вхождение подстроки: ловит и буквы, и имена игроков
       (имена всегда есть в тексте событий) */
    return query ? full.filter((e) => e.text.toUpperCase().includes(query)) : full;
  }, [s?.logFull, s?.log, q]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const fmtTs = (ts: number) => (ts ? new Date(ts).toLocaleTimeString('ru-RU') : '—:—');
  return (
    <Modal title={`История партии — ${entries.length} из ${Math.max(total, entries.length)}`} icon={Ic.clock(18)} onClose={onClose} w="max-w-3xl">
      <div className="flex items-center gap-2 mb-3">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Поиск: буквы или имя игрока…"
          className="flex-1 bg-[rgba(7,9,18,0.8)] border-2 border-edge focus:border-gold outline-none px-3 py-2 text-[12px] text-paper placeholder:text-faint"
        />
        {q && (
          <GhostBtn small onClick={() => setQ('')}>{Ic.cross(11)} Сброс</GhostBtn>
        )}
      </div>
      <div className="border-2 border-edge bg-[rgba(4,6,14,0.6)] max-h-[58vh] overflow-y-auto divide-y divide-[rgba(60,70,110,0.35)]">
        {entries.map((e, i) => (
          <div key={`${e.ts}-${i}`} className="flex items-start gap-2.5 px-3 py-1.5 hover:bg-[rgba(20,26,54,0.5)]">
            <span className="font-pixel text-[8px] text-sky shrink-0 pt-0.5 w-[62px] text-right tabular-nums">{fmtTs(e.ts)}</span>
            <span className="text-[11.5px] leading-snug text-dim min-w-0 break-words">{e.text}</span>
          </div>
        ))}
        {entries.length === 0 && (
          <div className="px-3 py-6 text-center text-dim text-[12px]">
            {q ? `Ничего не найдено по «${q}»` : 'История пока пуста'}
          </div>
        )}
      </div>
      <p className="tick-label text-faint mt-2">
        Новые события сверху. Время — момент события на компьютере хоста. Свежие партии помнят до 600 последних событий.
      </p>
    </Modal>
  );
}

function InventoryModal({ onClose }: { onClose: () => void }) {
  const st = useApp();
  const s = st.session;
  const map = st.sessionMap;
  const me = st.selfId;
  const [sellSel, setSellSel] = useState<{ kind: 'card' | 'cell'; id: string; name: string } | null>(null);
  const [sellTo, setSellTo] = useState('');
  const [sellMin, setSellMin] = useState(5);
  const [sellTries, setSellTries] = useState(0);
  const [counterOfferId, setCounterOfferId] = useState('');
  const [cMin, setCMin] = useState(3);
  const [cTries, setCTries] = useState(3);
  if (!s) return null;
  const mePlayer = s.players.find((p) => p.id === me);
  const active = s.players[s.turn % s.players.length];
  const myTurn = !!active && active.id === me;
  const inv = mePlayer?.inventory ?? [];
  /* v0.107: иммунитеты торговцев в инвентаре */
  const myImmunesInv = s.qImmunes?.[me] ?? [];
  const myQJobInv = s.qJobs?.[me];
  const trades = s.trades ?? [];
  const isOpen = (o: { status: string }) => o.status === 'pending' || o.status === 'countered';
  const reservedIds = new Set(trades.filter(isOpen).map((o) => o.cardId));
  const reservedCells = new Set(trades.filter(isOpen).map((o) => o.cellIdx));
  const busy = !!(s.moving || s.challenge || s.pendingCard || s.quiz || s.awaitPost);
  const joyUsedThisTurn = (mePlayer?.joyTurn ?? -1) === (s.turnNo ?? 1);
  const findCard = (id: string): { card: CardDef; ownerName: string } | null => {
    for (const p of s.players) {
      const c = (p.inventory ?? []).find((x) => x.id === id);
      if (c) return { card: c, ownerName: p.name };
    }
    return null;
  };
  const cellTitle = (idx: number): string => {
    const cell = map?.cells[idx];
    if (!cell) return `Ячейка №${idx + 1}`;
    /* v0.99: скрытый ром/задание — в списках (карточки, телепорты) название не светится */
    if (map && s && cellHushed(map, s, idx, me)) {
      return `Ячейка ${cell.nonumber || cell.n === 0 ? 'без номера' : '№' + cell.n} · 🔒 скрыта до прихода`;
    }
    const t = cell.task?.title ? ` · ${cell.task.title}` : '';
    return `Ячейка ${cell.nonumber || cell.n === 0 ? 'без номера' : '№' + cell.n}${cell.label ? ` «${cell.label}»` : ''}${t}`;
  };
  const sellTargets = s.players.filter((p) => p.alive && p.id !== me && (p.id !== active?.id || !busy));
  const incoming = trades.filter((o) => o.to === me && isOpen(o));
  const outgoing = trades.filter((o) => o.from === me && isOpen(o));
  const myCells = Object.entries(s.captured ?? {})
    .map(([k, v]) => ({ idx: Number(k), owner: v as string }))
    .filter((x) => x.owner === me && map?.cells[x.idx])
    .sort((a, b) => a.idx - b.idx);
  const canSell = !myTurn || !busy; // текущий игрок тоже может торговать — пока не бросил кубики
  const joyAppliable = (c: CardDef) =>
    !c.chaos && c.effect.type !== 'immuneSega' && c.effect.type !== 'immuneNes';
  /* RUBG: пояс/инвентарь и «Остановить воровство» */
  const rubgMap = map?.mode === 'rubg';
  const rubgInv = mePlayer?.items ?? [];
  /* v0.145: ОБЛОЖКИ КАРТРИДЖЕЙ В ГЛАВНОМ РЮКЗАКЕ (Tab/кнопка) — тот же резолвер, что у
     окон печи/приставки: обложка рома задания или фото платформы. Раньше здесь картридж
     показывался 📼, хотя в редакторе и на полу была обложка. */
  const frendyCartArtOfInv = isFrendyMode(map?.mode) && map && s
    ? (it: RubgItem): { src: string | null; title: string | null } | null => {
        const t = typeof it.taskIdx === 'number' ? (s.sessionTasks[it.taskIdx] ?? map.cells[it.taskIdx]?.task ?? null) : null;
        const rom = t ? st.roms.find((r) => r.id === t.romId) : undefined;
        return { src: rom ? cartImgSrcOf(rom) : null, title: t?.title ?? null };
      }
    : undefined;
  /* v0.140 FRENDY: СЖИГАНИЕ из инвентаря — живая кнопка только У ПЕЧИ (та же дистанция, что в движке)
     и (для микросхемы) только в СИЛЬНОМ огне. Позиция/печь из сессии — пока рюкзак открыт, фишка стоит. */
  const frendyInv = isFrendyMode(map?.mode) && map && s ? (() => {
    const fi = map.cells.findIndex((c) => c.type === 'furnace');
    if (fi < 0) return null;
    const r = cellRectOf(map, fi);
    const pp = s.journeyPos?.[me ?? ''];
    if (!r || !pp) return null;
    const d = Math.hypot(pp.x - (r.x + r.w / 2), pp.y - (r.y + r.h / 2));
    return { near: d <= Math.max(140, Math.max(r.w, r.h) * 0.8 + 40), strong: (s.frendy?.strongUntil ?? 0) > Date.now() };
  })() : null;
  const rubgBelted = rubgInv.filter((x) => x.belt);
  const stopCdLeft = rubgMap ? Math.max(0, RUBG_STOP_CD * 1000 - (Date.now() - (s.rubg?.stopCd?.[me!] ?? 0))) : 0;
  const invHpRes = map?.mode === 'rubg' || map?.resMode === 'hp';

  return (
    <div className="fixed inset-0 z-[96] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[rgba(4,6,14,0.88)]" onClick={onClose} />
      <div className="relative pixel-panel pixel-corners pop-in w-full max-w-3xl max-h-[92vh] overflow-y-auto p-5">
        <div className="flex items-center gap-2 mb-3 flex-wrap">
          <span className="text-teal">{Ic.grid(18)}</span>
          <span className="font-display uppercase tracking-wider text-paper text-sm">Инвентарь</span>
          {invHpRes ? (
            <span className="tick-label text-coral">❤ HP {Math.round(mePlayer?.hp ?? 100)}%</span>
          ) : (
            <span className="tick-label text-gold">{fmtClock(mePlayer?.secLeft ?? 0)} · {mePlayer?.triesLeft ?? 0} поп.</span>
          )}
          {myTurn && (busy
            ? <span className="tick-label text-magma">ваш ход — торги недоступны</span>
            : <span className="tick-label text-teal">ваш ход — торги открыты до броска кубиков</span>)}
          <GhostBtn small className="ml-auto" onClick={onClose}>{Ic.cross(12)} Закрыть</GhostBtn>
        </div>
        {/* v0.170: управление мышью с джойстика (правый стик + R2/R1) — только когда пад подключён */}
        {listGamepads().length > 0 && (
          <div className="font-pixel text-[9px] text-gold mb-2 leading-snug">
            {PAD_MOUSE_HINT} · B (круг) / Esc — назад
          </div>
        )}

        {/* ---------- RUBG: предметы (пояс/инвентарь) + «Остановить воровство» ---------- */}
        {rubgMap && (
          <div className="border-2 border-[#ff8b3f]/60 px-3 py-2.5 mb-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="tick-label text-[#ff8b3f]">🧰 РУБГ · на поясе {rubgBelted.length}/{RUBG_BELT_SLOTS} · всего предметов {rubgInv.length}</span>
              <span className="tick-label text-faint">с пояса — действуют; пояс не воруется</span>
            </div>
            {/* «Остановить воровство»: доступен всегда (кулдаун 15 с), без надписей — о краже говорят только помехи */}
            <PxBtn
              color="coral"
              className="w-full"
              disabled={stopCdLeft > 0}
              onClick={() => dispatch({ t: 'rubgStopThief', id: me! })}
            >
              {stopCdLeft > 0 ? `🚨 ОСТАНОВИТЬ ВОРОВСТВО (${Math.ceil(stopCdLeft / 1000)}с)` : '🚨 ОСТАНОВИТЬ ВОРОВСТВО'}
            </PxBtn>
            {rubgInv.length === 0 && <div className="text-[11px] text-dim">Пусто — взламывай ЯЩИКИ 📦 отмычкой 🔑 или побеждай в заданиях</div>}
            {rubgInv.map((it: RubgItem) => {
              const meta = RUBG_ITEMS[it.kind];
              return (
                <div key={it.id} className={`flex items-center gap-2 px-2 py-1.5 border-2 ${it.belt ? 'border-[#ff8b3f]/60 bg-[#ff8b3f]/5' : 'border-edge'}`}>
                  <span>{meta.icon}</span>
                  <span className="font-display text-[11px] text-paper min-w-0 truncate">{meta.name}{it.kind === 'steal' && it.uses !== undefined ? ` (${it.uses} исп.)` : ''}</span>
                  <span className={`ml-auto font-pixel text-[7px] shrink-0 ${it.belt ? 'text-[#ff8b3f]' : 'text-faint'}`}>{it.belt ? 'НА ПОЯСЕ' : 'в инвентаре'}</span>
                  {it.belt ? (
                    <GhostBtn small onClick={() => dispatch({ t: 'rubgBelt', id: me!, itemId: it.id, on: false })}>С пояса</GhostBtn>
                  ) : (
                    <GhostBtn
                      small
                      onClick={() => {
                        if (rubgBelted.length >= RUBG_BELT_SLOTS) {
                          useApp.getState().toast(`Пояс полон (${RUBG_BELT_SLOTS} слота) — снимите что-нибудь с пояса`, 'err');
                          return;
                        }
                        dispatch({ t: 'rubgBelt', id: me!, itemId: it.id, on: true });
                      }}
                    >На пояс</GhostBtn>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* ---------- QUEST: РЮКЗАК — предметы, купленные у NPC (хилки пьются отсюда) ---------- */}
        {!rubgMap && isQuestMode(map?.mode) && rubgInv.length > 0 && (
          <div className="border-2 border-[#ff8b3f]/60 px-3 py-2.5 mb-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="tick-label text-[#ff8b3f]">🎒 Рюкзак · предметов {rubgInv.length}</span>
              <span className="tick-label text-faint">куплено у NPC · хилки восстанавливают HP</span>
            </div>
            {rubgInv.map((it: RubgItem) => {
              const meta = RUBG_ITEMS[it.kind];
              const heal = meta.hp > 0 && meta.radius === 0;
              const hpFull = (mePlayer?.hp ?? 100) >= 100;
              return (
                <div key={it.id} className="flex items-center gap-2 px-2 py-1.5 border-2 border-edge">
                  <span>{meta.icon}</span>
                  <span className="font-display text-[11px] text-paper min-w-0 truncate">{meta.name}</span>
                  <span className="ml-auto tick-label text-faint shrink-0" title={heal ? `Восстанавливает ${meta.hp}% HP` : 'Сувенир — пригодится в других приключениях'}>{heal ? `+${meta.hp}% HP` : 'сувенир'}</span>
                  {heal && (
                    <PxBtn
                      small
                      color="teal"
                      disabled={hpFull}
                      className={hpFull ? 'opacity-40' : ''}
                      title={hpFull ? 'Полоска HP полна' : `Выпить: +${meta.hp}% HP`}
                      onClick={() => dispatch({ t: 'rubgUseItem', id: me!, itemId: it.id })}
                    >Выпить</PxBtn>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* ---------- v0.141 FRENDY: DIABLO-РЮКЗАК-СЕТКА (микросхема/картридж — 2×2, кофе 1×1, аптечка 2×3);
               сжигание — перетащить на печь (в окне печи) или ПКМ → «Сжечь в печи»; аптечка лечит, кофе — иммунитет ---------- */}
        {isFrendyMode(map?.mode) && (
          <div className="border-2 border-[#ff6b35]/60 px-3 py-2.5 mb-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="tick-label text-[#ff6b35]">🎒 Кошмарный рюкзак · предметов {rubgInv.length}</span>
              <span className="tick-label text-faint">ПКМ по предмету — меню · тащи за окно — выбросить · сжигают У ПЕЧИ</span>
            </div>
            {rubgInv.length === 0 && <div className="text-[11px] text-dim">Пусто — поднимайте предметы с земли: подойди и нажми E (или кликни по предмету). Нет места в сетке — предмет не поднять!</div>}
            <FrendyInvGrid
              items={rubgInv}
              near={!!frendyInv?.near}
              strong={!!frendyInv?.strong}
              hpFull={(mePlayer?.hp ?? 100) >= 100}
              cartArtOf={frendyCartArtOfInv}
              actions={{
                onBurn: (itemId) => {
                  const it = rubgInv.find((x) => x.id === itemId);
                  if (!it) return;
                  if (it.kind === 'frendyChip') sfx.frendyBurn(); else sfx.frendyStrong();
                  dispatch({ t: 'frendyBurn', id: me!, itemId });
                },
                onUse: (itemId) => dispatch({ t: 'frendyUse', id: me!, itemId }),
                onDrop: (itemId) => { dispatch({ t: 'frendyDrop', id: me!, itemId }); sfx.drop(); },
                onMove: (itemId, gx, gy) => dispatch({ t: 'frendyInvMove', id: me!, itemId, gx, gy }),
              }}
            />
          </div>
        )}

        {/* ---------- v0.107 БОГАЧ/КВЕСТ: МОИ ИММУНИТЕТЫ (переехали из кнопки в HUD) ---------- */}
        {map && (isBogachMode(map.mode) || isQuestMode(map.mode)) && (
          <div className="border-2 border-gold/50 bg-[rgba(255,207,63,0.05)] px-3 py-2.5 mb-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="tick-label text-gold">🛡 Мои иммунитеты{myImmunesInv.length > 0 ? ` · ${myImmunesInv.length}` : ''}</span>
              <span className="tick-label text-faint">куплены у торговцев · активируйте ДО входа в задание</span>
            </div>
            <p className="text-[10px] text-dim leading-snug">С активации тикает срок: пропуск заданий этой платформы БЕСПЛАТНЫЙ, пока иммунитет действует. С активным заданием активировать нельзя.</p>
            {myImmunesInv.length === 0 && <div className="text-[11px] text-faint">Иммунитетов нет — купите у торговца (товар «Иммунитет на платформу»).</div>}
            {myImmunesInv.map((im) => {
              const nowMs = Date.now();
              const leftMs = im.activatedAt ? im.activatedAt + im.minutes * 60000 - nowMs : 0;
              const active = !!im.activatedAt && leftMs > 0;
              return (
                <div key={im.id} className="flex items-center justify-between gap-2 border-2 border-edge px-2 py-1.5">
                  <span className="text-[11px]">
                    <b className="text-gold">🛡 {taskPlatLabel(im.plat)}</b> · {im.minutes} мин
                    {active && <span className="text-teal"> · действует ещё {Math.max(1, Math.ceil(leftMs / 60000))} мин</span>}
                    {im.activatedAt && !active && <span className="text-faint"> · срок вышел</span>}
                  </span>
                  {!im.activatedAt && (
                    <PxBtn small color="teal" disabled={!!myQJobInv} title={myQJobInv ? 'Сначала завершите текущее задание' : 'Активировать иммунитет (запустится срок)'}
                      onClick={() => { sfx.success(); dispatch({ t: 'qImmuneOn', id: me, immId: im.id }); }}>
                      Активировать
                    </PxBtn>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* входящие предложения */}
        {incoming.length > 0 && (
          <div className="space-y-2 mb-4">
            <div className="tick-label text-gold">💼 Предложения вам</div>
            {incoming.map((o) => {
              const info = findCard(o.cardId ?? '');
              const item = o.cellIdx !== undefined ? cellTitle(o.cellIdx) : info?.card.name ?? '—';
              const isCell = o.cellIdx !== undefined;
              const afford = (mePlayer?.secLeft ?? 0) >= o.priceMin * 60 && (mePlayer?.triesLeft ?? 0) >= o.priceTries;
              const counterSent = o.status === 'countered';
              return (
                <div key={o.id} className="border-2 border-gold bg-gold/10 px-3 py-2.5 space-y-2">
                  <div className="text-[12px] text-paper">
                    <span className="font-display uppercase">{info?.ownerName ?? s.players.find((p) => p.id === o.from)?.name ?? 'Игрок'}</span>{' '}
                    предлагает {isCell ? 'ЯЧЕЙКУ' : 'карточку'} «{item}» за {fmtPrice(o.priceMin, o.priceTries)}
                  </div>
                  {isCell && <div className="text-[10.5px] text-dim">Покупка ячейки: хозяином становитесь вы, задание остаётся прежним — создавать новое не нужно.</div>}
                  {counterSent ? (
                    <>
                      <div className="text-[11px] text-dim">Вы предложили встречную цену: {fmtPrice(o.counterMin ?? 0, o.counterTries ?? 0)} — ждём ответа владельца…</div>
                      <GhostBtn small onClick={() => dispatch({ t: 'tradeReply', id: me, offerId: o.id, kind: 'decline' })}>Отменить встречное</GhostBtn>
                    </>
                  ) : (
                    <>
                      <div className="flex gap-2 flex-wrap">
                        <PxBtn
                          small
                          color="teal"
                          disabled={!afford}
                          title={!afford ? 'Не хватает минут/попыток на оплату' : undefined}
                          onClick={() => dispatch({ t: 'tradeReply', id: me, offerId: o.id, kind: 'accept' })}
                        >
                          {Ic.check(12)} Купить
                        </PxBtn>
                        <GhostBtn small onClick={() => { setCounterOfferId(counterOfferId === o.id ? '' : o.id); setCMin(Math.max(1, o.priceMin)); setCTries(o.priceTries); sfx.click(); }}>
                          Своя цена
                        </GhostBtn>
                        <GhostBtn small onClick={() => dispatch({ t: 'tradeReply', id: me, offerId: o.id, kind: 'decline' })}>Отказаться</GhostBtn>
                      </div>
                      {counterOfferId === o.id && (
                        <div className="border-2 border-edge p-2 space-y-2 bg-[rgba(0,0,0,0.25)]">
                          <div className="flex items-center justify-between gap-3 flex-wrap">
                            <span className="text-[11px] text-dim">Минуты</span>
                            <Stepper value={cMin} onChange={setCMin} min={0} max={90} suffix=" мин" />
                          </div>
                          <div className="flex items-center justify-between gap-3 flex-wrap">
                            <span className="text-[11px] text-dim">Попытки</span>
                            <Stepper value={cTries} onChange={setCTries} min={0} max={90} suffix=" поп." />
                          </div>
                          <PxBtn
                            small
                            color="gold"
                            disabled={cMin + cTries <= 0}
                            onClick={() => { dispatch({ t: 'tradeReply', id: me, offerId: o.id, kind: 'counter', counterMin: cMin, counterTries: cTries }); setCounterOfferId(''); }}
                          >
                            Отправить встречное предложение
                          </PxBtn>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* исходящие предложения */}
        {outgoing.length > 0 && (
          <div className="space-y-2 mb-4">
            <div className="tick-label text-sky">📤 Ваши предложения</div>
            {outgoing.map((o) => {
              const buyer = s.players.find((p) => p.id === o.to);
              const item = o.cellIdx !== undefined ? cellTitle(o.cellIdx) : findCard(o.cardId ?? '')?.card.name ?? '—';
              return (
                <div key={o.id} className="border-2 border-edge bg-panel px-3 py-2.5 space-y-1.5">
                  {o.status === 'pending' ? (
                    <div className="text-[12px] text-paper">«{item}» → {buyer?.name ?? '—'}: ждём ответа…</div>
                  ) : (
                    <div className="text-[12px] text-paper">
                      {buyer?.name ?? '—'} предлагает встречную цену: {fmtPrice(o.counterMin ?? 0, o.counterTries ?? 0)}
                    </div>
                  )}
                  <div className="flex gap-2 flex-wrap">
                    {o.status === 'countered' && (
                      <PxBtn small color="teal" onClick={() => dispatch({ t: 'tradeResolve', id: me, offerId: o.id, accept: true })}>
                        {Ic.check(12)} Согласиться на встречную
                      </PxBtn>
                    )}
                    <GhostBtn small onClick={() => dispatch({ t: 'tradeResolve', id: me, offerId: o.id, accept: false })}>
                      {o.status === 'countered' ? 'Отказаться' : 'Отменить предложение'}
                    </GhostBtn>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* форма продажи карточки или ячейки */}
        {sellSel && (
          <div className="border-2 border-gold/60 bg-gold/5 p-3 mb-4 space-y-2">
            <div className="font-display text-[12px] uppercase text-gold">
              Продажа: {sellSel.kind === 'cell' ? 'ячейка' : 'карточка'} «{sellSel.name}»
            </div>
            {sellSel.kind === 'cell' && (
              <p className="text-[10.5px] text-dim">Покупатель станет хозяином ячейки; задание останется прежним — новое создавать не нужно.</p>
            )}
            <Field label="Покупатель (играющего сейчас предложить нельзя)">
              <select className="field-in w-full px-2 py-2 text-sm" value={sellTo} onChange={(e) => setSellTo(e.target.value)}>
                <option value="">— выбрать игрока —</option>
                {sellTargets.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} · {fmtClock(p.secLeft)} · {p.triesLeft} поп.</option>
                ))}
              </select>
            </Field>
            {sellTargets.length === 0 && <p className="text-[10.5px] text-magma">Живых покупателей нет (или все, кроме играющего, выбыли).</p>}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="text-[11px] text-dim">Цена: минуты</span>
              <Stepper value={sellMin} onChange={setSellMin} min={0} max={90} suffix=" мин" />
            </div>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="text-[11px] text-dim">Цена: попытки</span>
              <Stepper value={sellTries} onChange={setSellTries} min={0} max={90} suffix=" поп." />
            </div>
            <div className="flex gap-2">
              <PxBtn
                color="gold"
                disabled={!sellTo || sellMin + sellTries <= 0}
                onClick={() => {
                  dispatch({
                    t: 'tradeOffer', id: me, to: sellTo, priceMin: sellMin, priceTries: sellTries,
                    ...(sellSel.kind === 'cell' ? { cellIdx: Number(sellSel.id) } : { cardId: sellSel.id }),
                  });
                  setSellSel(null);
                  setSellTo('');
                }}
              >
                {Ic.check(14)} Предложить за {fmtPrice(sellMin, sellTries)}
              </PxBtn>
              <GhostBtn onClick={() => setSellSel(null)}>Отмена</GhostBtn>
            </div>
          </div>
        )}

        {/* мои карточки — «как в монополии»: вертикальные карточки с цветной шапкой */}
        <div className="space-y-2">
          <div className="tick-label text-faint">Мои карточки · {inv.length}</div>
          {inv.length === 0 ? (
            <div className="text-center py-6 text-dim text-[12px]">
              Инвентарь пуст. Пакости выпадают на ячейках-шансах (если создатель карты их добавил),
              радости — за прохождение заданий с наградой. Карточку можно применить, продать или обменять.
            </div>
          ) : (
            <div className="flex flex-wrap gap-3 pt-1">
              {inv.map((c, i) => {
                const col = cardColors(c);
                const reserved = reservedIds.has(c.id);
                return (
                  <div key={`${c.id}-${i}`} className="flex flex-col gap-1.5" style={{ width: 124 }}>
                    {/* карточка «как в монополии»: вертикаль 1:2, обводка цветом, название в шапке */}
                    <div
                      className="flex flex-col border-[3px] bg-[#f6f2e3] text-[#23263a] shadow-[0_5px_0_rgba(0,0,0,0.4)]"
                      style={{ borderColor: col.band, height: 186 }}
                      title={c.desc}
                    >
                      <div
                        className="text-center font-display uppercase text-[10px] leading-[1.15] px-1 py-1.5 border-b-[3px] break-words"
                        style={{ borderColor: col.band, background: col.band, color: col.ink }}
                      >
                        {c.name}
                      </div>
                      <div className="flex-1 px-1.5 py-1 text-[9px] leading-[1.25] overflow-hidden">{c.desc}</div>
                      <div className="px-1.5 py-1 text-center font-pixel text-[7px] border-t-[3px]" style={{ borderColor: col.band, color: col.ink }}>
                        {cardBadge(c)}
                      </div>
                    </div>
                    {reserved && <span className="font-pixel text-[7px] text-gold text-center">💼 В СДЕЛКЕ</span>}
                    <div className="flex gap-1">
                      {joyAppliable(c) && (
                        <button
                          className="flex-1 font-pixel text-[7px] py-1 border-2 border-teal text-teal hover:bg-teal/15 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                          disabled={!myTurn || busy || reserved || joyUsedThisTurn}
                          title={
                            reserved ? 'Карточка зарезервирована сделкой'
                            : !myTurn || busy ? 'Применять — только в свой ход до броска, когда стол пуст'
                            : joyUsedThisTurn ? 'Одна радость на ход уже использована'
                            : undefined
                          }
                          onClick={() => { dispatch({ t: 'useCard', id: me, cardId: c.id }); sfx.card(); }}
                        >
                          ▶ ПРИМЕНИТЬ
                        </button>
                      )}
                      <button
                        className="flex-1 font-pixel text-[7px] py-1 border-2 border-edge text-dim hover:border-gold hover:text-gold cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                        disabled={!canSell || reserved}
                        title={
                          reserved ? 'Карточка уже участвует в сделке'
                          : !canSell ? 'Ход уже начался — торговать можно только до броска кубиков'
                          : undefined
                        }
                        onClick={() => { setSellSel({ kind: 'card', id: c.id, name: c.name }); setSellTo(''); setSellMin(5); setSellTries(0); sfx.click(); }}
                      >
                        ПРОДАТЬ
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* мои ячейки — можно продать/обменять. В RUBG ячейки НЕ ПРОДАЮТСЯ */}
        <div className="space-y-2 mt-5">
          <div className="tick-label text-faint">Мои ячейки · {myCells.length}</div>
          {rubgMap ? (
            <div className="text-center py-4 text-dim text-[12px]">
              {myCells.length === 0
                ? 'Захваченных ячеек пока нет. Пройдите задание на чужой или свободной ячейке — она станет вашей до конца партии.'
                : 'В RUBG побеждённые ячейки НЕ ПРОДАЮТСЯ и не обмениваются — они остаются за вами до конца партии.'}
            </div>
          ) : (
          <>
          {myCells.length === 0 ? (
            <div className="text-center py-4 text-dim text-[12px]">
              Захваченных ячеек пока нет. Пройдите задание на чужой или свободной ячейке — и сможете продавать её соперникам.
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 gap-2">
              {myCells.map(({ idx }) => {
                const cell = map!.cells[idx];
                const underChallenge = s.challenge?.cellIdx === idx;
                const reserved = reservedCells.has(idx);
                return (
                  <div key={idx} className="border-2 px-3 py-2.5 flex items-center gap-2 bg-panel" style={{ borderColor: cell.color || 'var(--color-edge)' }}>
                    <span className="w-3.5 h-3.5 border border-abyss shrink-0" style={{ background: cell.color ?? '#5aa9ff' }} />
                    <div className="min-w-0 flex-1">
                      <div className="font-display text-[11px] uppercase text-paper truncate">{cellTitle(idx)}</div>
                      <div className="text-[10px] text-dim truncate">{cell.task ? `Ром: ${cell.task.title}` : 'без задания'}</div>
                    </div>
                    <GhostBtn
                      small
                      disabled={!canSell || reserved || underChallenge}
                      title={
                        reserved ? 'Ячейка уже участвует в сделке'
                        : underChallenge ? 'На ячейке сейчас идёт задание'
                        : !canSell ? 'Ход уже начался — торговать можно только до броска кубиков'
                        : undefined
                      }
                      onClick={() => { setSellSel({ kind: 'cell', id: String(idx), name: cellTitle(idx) }); setSellTo(''); setSellMin(5); setSellTries(0); sfx.click(); }}
                    >
                      Продать
                    </GhostBtn>
                  </div>
                );
              })}
            </div>
          )}
          <p className="text-[10px] text-faint leading-tight">
            Торговать могут только игроки, которые сейчас НЕ играют: играющий видит трансляцию, но купить/продать не может.
          </p>
          </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- осмотр ячейки на карте (для всех, включая зрителей) ---------- */

/* ---------- текст задания: читаемо всегда (переносы длинных строк) + СПОЙЛЕР для длинного ----------
   Длинный текст не растягивается одной строкой через экран: переносим слова/любые символы,
   а если текст длинный — прячем под спойлер с кнопкой «показать целиком». */
function TaskDesc({ text, label, max = 180 }: { text: string; label?: string; max?: number }) {
  const [open, setOpen] = useState(false);
  const long = text.length > max;
  return (
    <div className="min-w-0 text-[12px] text-dim leading-relaxed break-words [overflow-wrap:anywhere]">
      {label && <div className="tick-label text-gold mb-1">{label}</div>}
      {long && !open ? (
        <>
          <span>{text.slice(0, max)}…</span>
          <button
            onClick={() => { setOpen(true); sfx.click(); }}
            className="block mt-1 font-pixel text-[8px] text-sky hover:text-paper underline cursor-pointer"
          >▼ СПОЙЛЕР: показать задание целиком</button>
        </>
      ) : (
        <>
          <span>{text}</span>
          {long && (
            <button
              onClick={() => { setOpen(false); sfx.click(); }}
              className="block mt-1 font-pixel text-[8px] text-sky hover:text-paper underline cursor-pointer"
            >▲ Свернуть задание</button>
          )}
        </>
      )}
    </div>
  );
}

function CellInspectModal({ idx, onClose }: { idx: number; onClose: () => void }) {
  const st = useApp();
  const s = st.session;
  const map = st.sessionMap;
  const cell = map?.cells[idx];
  const task = s && map ? cellTaskOf(s, map, idx) : null;
  const taskImg = useBlobImage(task?.imageId);
  const cellImg = useBlobImage(cell?.imageId);
  if (!s || !map || !cell) return null;
  const ownerId = s.captured?.[idx];
  const owner = ownerId ? s.players.find((p) => p.id === ownerId) : null;
  const revealed = (s.revealed ?? []).includes(idx) || !!ownerId;
  const hidden = !!st.options.hideUnrevealed && !revealed;
  /* v0.99: СОЗДАТЕЛЬ СКРЫЛ ром и задание — открыто только после первого прихода фишки
     (общий экран — приход любого; QUEST — личный приход зрителя этой камеры) */
  const hushed = cellHushed(map!, s!, idx, st.selfId);
  const rom = task ? st.roms.find((r) => r.id === task.romId) : undefined;
  const typeLabel = cell.type === 'task' ? 'Задание' : cell.type === 'rest' ? 'Передышка' : cell.type === 'bonus' ? 'Бонус (шанс)' : cell.type === 'trap' ? 'Ловушка' : cell.type === 'loot' ? 'ЯЩИК С ЛУТОМ' : 'Квиз';
  const typeColor = cell.type === 'task' ? 'text-gold' : cell.type === 'rest' ? 'text-dim' : cell.type === 'bonus' ? 'text-teal' : cell.type === 'trap' ? 'text-coral' : cell.type === 'loot' ? 'text-[#ff8b3f]' : 'text-sky';
  const joyMeta = task?.joy ? JOY_LIST.find((j) => j.id === task.joy) : null;
  return (
    <Modal title={`${cell.nonumber || cell.n === 0 ? 'Ячейка без номера' : `Ячейка №${cell.n}`}${cell.label && !hushed ? ` · ${cell.label}` : ''}${hushed ? ' · 🔒' : ''}`} icon={Ic.target(16)} w="max-w-md" onClose={onClose}>
      {hushed && !hidden ? (
        <p className="text-[12px] text-dim text-center py-6 leading-relaxed">
          🔒 Создатель карты скрыл «ром» и задание на этой ячейке.<br />
          Содержимое откроется, когда фишка ВПЕРВЫЕ вступит сюда
          {isQuestMode(map.mode) ? ' — у каждого своё открытие (кто пришёл, тот и увидел)' : ' — и увидят все, кто смотрит экран'}.
        </p>
      ) : hidden ? (
        <p className="text-[12px] text-dim text-center py-6">
          Ячейка ещё не открывалась в партии — содержимое скрыто опцией «скрывать непосещённые ячейки».
        </p>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`hud-chip pixel-corners px-3 py-1.5 font-display text-[11px] uppercase ${typeColor}`}>{typeLabel}</span>
            {cell.color && <span className="w-4 h-4 border border-abyss" style={{ background: cell.color }} />}
            {owner ? (
              <span className="hud-chip pixel-corners px-3 py-1.5 text-[10.5px]" style={{ color: PLAYER_COLORS[owner.color] }}>
                Хозяин: {owner.name}
              </span>
            ) : (
              <span className="hud-chip pixel-corners px-3 py-1.5 text-[10.5px] text-dim">Хозяина нет</span>
            )}
          </div>
          {(cellImg || taskImg) && (
            <img src={(taskImg ?? cellImg)!} alt="" className="w-full border-[3px] border-edge object-cover max-h-44" />
          )}
          {cell.type === 'task' && task && (
            <>
              <div>
                <div className="tick-label text-gold mb-1">Задание</div>
                <div className="font-display uppercase text-[13px] text-paper break-words">{task.title}</div>
                {task.desc && <div className="mt-1"><TaskDesc text={task.desc} /></div>}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[9px] text-faint">
                  {rom ? consoleLabel(rom.ext) : 'РОМ'} · {rom?.name ?? task.romId}
                </span>
                {task.chaos && (
                  <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[9px] text-magma" title={CHAOS_LIST.find((c) => c.kind === task.chaos)?.desc}>
                    😈 {chaosLabel(task.chaos)}
                  </span>
                )}
                {joyMeta && (
                  <span className="hud-chip pixel-corners px-3 py-1.5 font-pixel text-[9px] text-teal" title={joyMeta.desc}>
                    🎉 {joyMeta.name}
                  </span>
                )}
              </div>
            </>
          )}
          {cell.type === 'task' && !task && (
            <p className="text-[12px] text-dim">Задания на этой ячейке нет — передышка (пока игрок не создаст своё).</p>
          )}
          {cell.type === 'rest' && (
            <p className="text-[12px] text-dim">Пустая клетка-передышка: здесь ничего не происходит — фишка просто отдыхает, ход переходит дальше.</p>
          )}
          {cell.type === 'bonus' && (
            <p className="text-[12px] text-dim">Ячейка-шанс: выпадает случайная карточка из колоды бонусов ({map.bonusCards.length} шт., включая пакости).</p>
          )}
          {cell.type === 'trap' && (
            <p className="text-[12px] text-dim">Ячейка-ловушка: выпадает случайная карточка из колоды ловушек ({map.trapCards.length} шт.).</p>
          )}
          {cell.type === 'quiz' && (
            <p className="text-[12px] text-dim">Ячейка-квиз: прозвучит случайный вопрос из колоды ({(map.quizzes ?? []).length} шт.).</p>
          )}
          {cell.type === 'loot' && (
            <p className="text-[12px] text-dim">Ячейка-ЯЩИК (режим RUBG): одноразовый. Проходом НЕ вскрывается — подойди, выбери на поясе отмычку 🔑 и взломай замок (мини-игра). «Открыть силой» (25%) — только когда отмычка сломалась; провал заклинивает ящик для тебя навсегда (он подписан «ЗАКЛИНИЛО»). Внутри: фляжки/аптечки/ящик медбрата лечат, пистолет/ПП/снайперка бьют, отмычки и карты воровства/стелса дают особые действия.</p>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ---------- мини-игра «ЗАМОК В РАЗРЕЗЕ» (взлом ящика отмычкой, RUBG) ----------
   Замок сбоку: 5 подпружиненных бойков в камерах. Мышь влево-вправо — выбор бойка,
   резкое движение мышьей ВВЕРХ — удар: боек подлетает тем выше, чем резче удар,
   пружина возвращает его вниз (у каждого бойка СЛУЧАЙНАЯ пружина: плавная или резкая).
   В верхней (зелёной) зоне — «ЗАФИКСИРОВАТЬ»: боек заклинен вверх. Промах — отмычка
   СЛОМАНА, но окно взлома остаётся открытым: «другая отмычка» / «открыть силой» (25%, только
   отсюда!) / «прекратить взлом». КАЖДАЯ попытка начинается заново: случайное число случайных
   бойков уже поднято (фиксации между попытками НЕ переносятся) — спамить попытками бессмысленно,
   ведь выход из взлома тоже СЧИТАЕТСЯ поломкой отмычки. */

const HACK_PINS = 5;      // бойков в замке

/* случайные бойки для НОВОЙ попытки: 0–4 уже подняты (чем больше — тем реже),
   какие именно — случайно. Расклад у каждой попытки свой, никакого «памяти» */
function randomPrePins(): boolean[] {
  const r = Math.random();
  const n = r < 0.28 ? 0 : r < 0.52 ? 1 : r < 0.72 ? 2 : r < 0.88 ? 3 : 4;
  const order = [0, 1, 2, 3, 4];
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const up = new Set(order.slice(0, n));
  return Array.from({ length: HACK_PINS }, (_, i) => up.has(i));
}
const FIX_ZONE = 0.9;     // верхняя зона фиксации (h ≥ 0.9)
const CH_X0 = 36;         // левый край первой камеры (viewBox 320)
const CH_PITCH = 52;      // шаг камер (камера 40px + зазор 12px)
const CH_TOP = 34;        // верх камеры
const CH_BOT = 170;       // низ камеры (позиция бойка в покое)
const PIN_H = 26;         // высота бойка, px

interface HackPin { h: number; v: number; k: number; fixed: boolean; }

function LockpickGame({ attempt, fixedInit, onFix, onBreak }: {
  attempt: number;                     // смена попытки — пружины и расклад рерандомизируются
  fixedInit: boolean[];                // случайные уже поднятые бойки ЭТОЙ попытки (0–4)
  onFix: (fixed: boolean[]) => void;   // боек зафиксирован (клик по кнопке в верхней зоне)
  onBreak: () => void;                 // фиксация мимо верхней точки — отмычка сломана
}) {
  const pinsRef = useRef<HackPin[]>([]);
  const [sel, setSel] = useState(0);
  const [, setFrame] = useState(0);
  const lastYRef = useRef<number | null>(null);
  const bumpAtRef = useRef(0);
  const brokenRef = useRef(false);
  const onFixRef = useRef(onFix);
  onFixRef.current = onFix;
  const onBreakRef = useRef(onBreak);
  onBreakRef.current = onBreak;

  /* инициализация попытки: случайные «уже поднятые» бойки стоят наверху, остальные —
     случайно чуть приподняты, у каждого случайная пружина (k: ~0.8 — плавная, ~2.8 — резкая) */
  useEffect(() => {
    brokenRef.current = false;
    pinsRef.current = Array.from({ length: HACK_PINS }, (_, i) => ({
      h: fixedInit[i] ? 1 : Math.random() * 0.16,
      v: 0,
      k: 0.8 + Math.random() * 2.0,
      fixed: !!fixedInit[i],
    }));
    setFrame((f) => f + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  /* физика пружин (rAF ~60fps): пружина тянет вниз (жёстче k — резче возврат), трение гасит */
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      for (const p of pinsRef.current) {
        if (p.fixed) continue;
        p.v -= 3.4 * p.k * dt;
        p.v *= Math.max(0, 1 - 2.4 * dt);
        p.h += p.v * dt;
        if (p.h <= 0) { p.h = 0; p.v = 0; }
        if (p.h > 1.12) { p.h = 1.12; p.v = Math.min(p.v, 0); }
      }
      setFrame((f) => (f + 1) % 1000000);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const tryFix = () => {
    if (brokenRef.current) return;
    const pins = pinsRef.current;
    const p = pins[sel];
    if (!p || p.fixed) return;
    if (p.h >= FIX_ZONE) {
      p.fixed = true; p.h = 1; p.v = 0;
      onFixRef.current(pins.map((q) => q.fixed));
    } else {
      brokenRef.current = true;
      onBreakRef.current();
    }
  };

  /* мышь/тач: X — выбор бойка, движение ВВЕРХ — удар (сила = скорость мыши) */
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = e.currentTarget;
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * 320;
    const py = ((e.clientY - r.top) / r.height) * 240;
    const idx = Math.max(0, Math.min(HACK_PINS - 1, Math.floor((px - CH_X0) / CH_PITCH)));
    if (idx !== sel) setSel(idx);
    const lastY = lastYRef.current;
    lastYRef.current = py;
    if (lastY === null) return;
    const dyUp = lastY - py; // >0 — мышь идёт вверх
    if (dyUp <= 0 || brokenRef.current) return;
    const p = pinsRef.current[idx];
    if (!p || p.fixed) return;
    p.v += dyUp * 0.058; // сила удара = скорость мыши
    const now = performance.now();
    if (dyUp > 14 && now - bumpAtRef.current > 80) { bumpAtRef.current = now; sfx.pinBump(); }
  };

  const pins = pinsRef.current;
  const fixedN = pins.filter((p) => p.fixed).length;
  const xc = (i: number) => CH_X0 + i * CH_PITCH + 20; // центр камеры i
  const pinTopY = (h: number) => CH_BOT - PIN_H - h * (CH_BOT - CH_TOP - PIN_H);
  const pinBotY = (h: number) => CH_BOT - h * (CH_BOT - CH_TOP - PIN_H);

  return (
    <div className="mt-2 select-none touch-none">
      <svg
        viewBox="0 0 320 240"
        className="w-full border-[3px] border-edge bg-[#0a0e20]"
        style={{ touchAction: 'none', cursor: 'ns-resize' }}
        onPointerMove={onPointerMove}
        onPointerLeave={() => { lastYRef.current = null; }}
      >
        {/* корпус замка */}
        <rect x="14" y="22" width="292" height="160" fill="#1a2038" stroke="#313c72" strokeWidth="3" />
        {/* ключевой проём снизу */}
        <circle cx="160" cy="212" r="9" fill="#0a0e20" stroke="#313c72" strokeWidth="2" />
        <rect x="156" y="212" width="8" height="18" fill="#0a0e20" stroke="#313c72" strokeWidth="1.5" />
        {pins.map((p, i) => {
          const x0 = CH_X0 + i * CH_PITCH;
          const top = pinTopY(p.h);
          const bot = pinBotY(p.h);
          const isSel = i === sel;
          /* пружина: зигзаг от верха камеры до бойка, сжимается при подъёме */
          const coils = 5;
          const seg = Math.max(4, (top - (CH_TOP + 2)) / coils);
          let path = `M ${xc(i)} ${CH_TOP + 2}`;
          for (let c = 0; c < coils; c++) {
            const dir = c % 2 === 0 ? 9 : -9;
            path += ` L ${xc(i) + dir} ${CH_TOP + 2 + seg * (c + 0.5)} L ${xc(i)} ${CH_TOP + 2 + seg * (c + 1)}`;
          }
          return (
            <g key={i}>
              {/* камера */}
              <rect x={x0 + 4} y={CH_TOP} width={CH_PITCH - 12} height={CH_BOT - CH_TOP} fill={isSel ? '#111a3c' : '#0d1226'} stroke={isSel ? '#ffcf3f' : '#313c72'} strokeWidth={isSel ? 2.5 : 1.5} />
              {/* зелёная зона фиксации */}
              <rect x={x0 + 4} y={CH_TOP} width={CH_PITCH - 12} height={8} fill={p.h >= FIX_ZONE || p.fixed ? 'rgba(53,212,111,0.65)' : 'rgba(53,212,111,0.18)'} />
              {/* пружина */}
              {!p.fixed && <path d={path} fill="none" stroke="#7c86b8" strokeWidth="2" strokeLinejoin="round" />}
              {/* боек */}
              <rect x={x0 + 6} y={top} width={CH_PITCH - 16} height={PIN_H} fill={p.fixed ? '#35d46f' : isSel ? '#ffcf3f' : '#8f97c9'} stroke={p.fixed ? '#1f7a43' : '#0a0e20'} strokeWidth="1.5" />
              {!p.fixed && <line x1={x0 + 6} y1={bot - 6} x2={x0 + CH_PITCH - 10} y2={bot - 6} stroke="#0a0e20" strokeWidth="1.5" />}
              {p.fixed && <text x={xc(i)} y={top + 18} textAnchor="middle" fontSize="12" fill="#0a0e20">✓</text>}
              {/* номер бойка */}
              <text x={xc(i)} y={CH_BOT + 14} textAnchor="middle" fontSize="8" fill={isSel ? '#ffcf3f' : '#7c86b8'}>{i + 1}</text>
            </g>
          );
        })}
        {/* отмычка: стержень + наконечник под выбранным бойком */}
        <g>
          <rect x="14" y="196" width={Math.max(10, xc(sel) - 16)} height="6" fill="#c9a24b" stroke="#7a5c1e" strokeWidth="1.5" />
          <path d={`M ${xc(sel) - 5} 202 L ${xc(sel)} 186 L ${xc(sel) + 5} 202 Z`} fill="#e0b95c" stroke="#7a5c1e" strokeWidth="1.5" />
        </g>
      </svg>
      <div className="flex items-center justify-between mt-1.5">
        <span className="font-pixel text-[9px] text-faint">Зафиксировано: <span className={fixedN >= HACK_PINS ? 'text-teal' : 'text-paper'}>{fixedN}/{HACK_PINS}</span></span>
        <span className="font-pixel text-[8px] text-faint">боек {sel + 1} выбран</span>
      </div>
      <button
        onClick={tryFix}
        disabled={brokenRef.current || !!pins[sel]?.fixed}
        className={`mt-1.5 w-full py-2.5 border-2 font-pixel text-[10px] uppercase select-none touch-none ${pins[sel]?.h >= FIX_ZONE && !pins[sel]?.fixed ? 'border-teal bg-teal/20 text-teal cursor-pointer pulse-ring' : brokenRef.current ? 'border-coral text-coral cursor-not-allowed' : 'border-gold text-gold cursor-pointer hover:bg-gold/10'}`}
      >
        📌 ЗАФИКСИРОВАТЬ боек {sel + 1}
      </button>
    </div>
  );
}
