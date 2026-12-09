import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useApp } from '../store';
import { Coin, Field, GhostBtn, Ic, Modal, Panel, PxBtn, Stepper, Toggle } from '../ui';
import { cellAtPoint, drawBoard, fitView } from '../render';
import { idbGet, idbPut, uid } from '../db';
import { cartridgeArt, cardArt, fileToDataUrl } from '../assets';
import type { CardDef, CardEffect, CellType, ChaosKind, CodeOp, CodeType, EffectType, GameMap, MemCond, RomDef, SaveKind, TaskDef } from '../types';
import { CHAOS_LIST, chaosLabel, mkChaosCard, JOY_LIST, SAVE_KIND_CLS, SAVE_KIND_LABEL, SAVE_KIND_SHORT, saveKindOf, taskPlatOfExt, cartRegionOfRom, DONATE_DICE_ONLY } from '../types';
import { hasDice, loadPool, savePool, subscribeBogach, sideBtnsOn, loadCodes, saveCodes, type BogachCode, type BogachPool } from '../bogach'; // v0.109: кубиковые пакости только в Ретрополии; v0.112: пул донатов в редакторе; v0.114: мини-кнопки 💰 скрываются; v0.122: база кодов
import { BogachPanel } from './BogachPanel'; // v0.112: панель «💰 Донаты» — та же, что у хоста в партии
import { CODE_TYPE_LABEL, OP_LABEL, formatCond, hex8, memCondText, parseCond, parseHex } from '../memcode';
import { renumberByPath, fixLinksAfterDelete } from '../render';
import { HoldDeleteButton, rememberDeleted } from '../delGuard';
import { effSpoilerOpen, loadSpoilerFlag, loadSpoilerRec, saveSpoilerFlag, saveSpoilerRec } from '../spoilers';
import { CartridgeBadge, CartCoverModal, CartCutModal, CoverCropBtn, CoverPickBtn, CoverRemoveBtn, PlatName, RomPicsModal, RomTile, cartLabelOf, fileToCover, storeRomCover } from '../cartridge';
import { sfx } from '../sound';
import CloudSavesBlock from '../CloudSavesBlock'; // v0.178: «☁ В базе сохранений» в спойлере сохранений рома

const EFFECTS: { key: EffectType; label: string; hasValue?: boolean; hasTarget?: boolean; unit?: string; def: number }[] = [
  { key: 'move', label: 'Сдвиг по маршруту на N ячеек', hasValue: true, unit: 'яч. (− назад)', def: 3 },
  { key: 'teleport', label: 'Переход на ячейку под номером N', hasValue: true, unit: '№ ячейки', def: 1 },
  { key: 'jail', label: 'Отпуск: пропуск N ходов', hasValue: true, unit: 'ходов', def: 1 },
  { key: 'wrongway', label: 'Поворот не туда: прыжок к спец-ячейке', def: 0 },
  { key: 'extraTurn', label: 'Дополнительный ход текущего игрока', def: 0 },
  { key: 'skipTurn', label: 'Пропуск хода текущего игрока', def: 0 },
  { key: 'playerExtra', label: 'Доп. ход игроку под номером N', hasTarget: true, def: 0 },
  { key: 'playerSkip', label: 'Пропуск хода игроку под номером N', hasTarget: true, def: 0 },
  { key: 'addMin', label: 'Плюс N минут времени', hasValue: true, unit: 'мин', def: 5 },
  { key: 'subMin', label: 'Минус N минут времени', hasValue: true, unit: 'мин', def: 5 },
  { key: 'addTries', label: 'Плюс N попыток', hasValue: true, unit: 'поп.', def: 5 },
  { key: 'subTries', label: 'Минус N попыток', hasValue: true, unit: 'поп.', def: 5 },
  { key: 'toInventory', label: 'В инвентарь: игрок забирает карточку себе (применит или продаст позже)', def: 0 },
  { key: 'diePlus', label: 'Радость: +1 кубик — следующий бросок сразу тремя', def: 0 },
  { key: 'addMinTries', label: 'Радость: плюс N минут И N попыток', hasValue: true, unit: 'ед.', def: 5 },
  { key: 'freeSkip', label: 'Радость: джокер — пропуск любого задания без платы', def: 0 },
  { key: 'immuneSega', label: 'Радость: иммунитет к SEGA-заданию (в инвентарь)', def: 0 },
  { key: 'immuneNes', label: 'Радость: иммунитет к NES-заданию (в инвентарь)', def: 0 },
];

/* Перемещения (сдвиг на N, телепорт на №N, «поворот не туда») убраны из ЛОВУШЕК —
   вместо них рисуются стрелки «ПЕРЕХОД» в редакторе карт. Карточки со старыми
   эффектами из прежних сохранений работают по-прежнему. */
const TRAP_NO_EFFECTS: EffectType[] = ['move', 'teleport', 'wrongway'];
const effListFor = (cellType: CellType | undefined) =>
  cellType === 'trap' ? EFFECTS.filter((ef) => !TRAP_NO_EFFECTS.includes(ef.key)) : EFFECTS;
const effResolve = (cellType: CellType | undefined, cur: EffectType): EffectType =>
  effListFor(cellType).some((ef) => ef.key === cur) ? cur : 'jail';

/* v0.156: КНОПКА «ЗАГРУЗИТЬ КАРТИНКУ» — БЕЗ label-ОБЁРТКИ. Раньше input[type=file] лежал
   ВНУТРИ <label> — браузер форвардит активацию label на инпут ЛЮБОЙ кнопкой мыши:
   нажатие/дребезг КОЛЁСИКА (средняя кнопка, button=1) открывал окно выбора картинки
   (заказчик: «если крутить роликом мыши, открывается окошко с загрузкой картинки»).
   Кнопка <button type=button> активируется ТОЛЬКО левым кликом, input вынесен наружу;
   onAuxClick страховка гасит не первичные клики. Глобальный заслон — в App.tsx. */
function ImgPickBtn({ onFiles, children }: { onFiles: (files: FileList | null) => void; children?: ReactNode }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="btn-ghost pixel-corners px-3 py-2 text-[11px] uppercase font-display cursor-pointer inline-flex items-center gap-2"
        onClick={(e) => { if (e.button !== 0) return; sfx.click(); ref.current?.click(); }}
        onAuxClick={(e) => e.preventDefault()}
      >
        {children ?? <>{Ic.upload(13)} Загрузить</>}
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        className="hidden"
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }}
      />
    </>
  );
}

export const effectLabel = (e: CardEffect): string => {
  const meta = EFFECTS.find((x) => x.key === e.type);
  if (!meta) return e.type;
  let s = meta.label.replace('N', String(e.value));
  if (meta.hasTarget) s += ` (игрок №${e.target})`;
  return s;
};

export default function TaskEditor() {
  const { maps, roms, saves, setScreen, refresh, toast } = useApp();
  const spoilerMode = useApp((st) => st.options.spoilerMode); // v0.70: режим спойлеров (запоминать / всегда свёрнуты / развёрнуты)
  const [map, setMap] = useState<GameMap | null>(null);
  const [selCell, setSelCell] = useState<number | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null);
  // точка нажатия: чтобы отличить клик (выбор ячейки) от перетаскивания камеры
  const inspectDownRef = useRef<{ x: number; y: number } | null>(null);
  const viewRef = useRef(view); viewRef.current = view;
  const mapRef = useRef(map); mapRef.current = map;
  const selRef = useRef(selCell); selRef.current = selCell;

  // форма задания
  const [coverView, setCoverView] = useState<RomDef | null>(null); // v0.144: большой просмотр обложки картриджа
  const [fRom, setFRom] = useState('');
  const [fSave, setFSave] = useState('');
  const [fTitle, setFTitle] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fImg, setFImg] = useState('');
  const [fChaos, setFChaos] = useState('');
  /* v0.104: СЛОТ ЗАДАНИЯ — 0 = основное задание, 1–2 = варианты (БОГАЧ:
  первый вошедший выбирает одно из 2–3 заданий, его играют ВСЕ вошедшие) */
  const [taskSlot, setTaskSlot] = useState(0);
  const [fJoy, setFJoy] = useState('');
  /* v0.55: КАСТОМНАЯ ЦЕНА задания — пустая строка = «стандарт карты» */
  const [fWinCoins, setFWinCoins] = useState('');
  const [fLoseCoins, setFLoseCoins] = useState('');
  const [fWinHp, setFWinHp] = useState('');
  const [fLoseHp, setFLoseHp] = useState('');
  /* v0.108: ТАЙМЕР ЗАДАНИЯ (пакость редактора) — минуты и секунды в формате М:СС; пусто = без таймера */
  const [fTimerMin, setFTimerMin] = useState('');
  const [fTimerSec, setFTimerSec] = useState('');
  /* v0.187: ТАЙМЕР АВТОПРОХОЖДЕНИЯ — на нуле задание зачитывается ПОБЕДОЙ автоматически; пусто = нет */
  const [wTimerMin, setWTimerMin] = useState('');
  const [wTimerSec, setWTimerSec] = useState('');
  // форма карточки
  const [cName, setCName] = useState('');
  const [cDesc, setCDesc] = useState('');
  const [cType, setCType] = useState<EffectType>('move');
  const [cValue, setCValue] = useState(3);
  const [cTarget, setCTarget] = useState(1);
  const [cImg, setCImg] = useState('');
  // оформление ячейки (цвет / название / картинка)
  const [vLabel, setVLabel] = useState('');
  const [vColor, setVColor] = useState('');
  const [vImg, setVImg] = useState('');
  const [vHide, setVHide] = useState(false); // v0.99: скрыть ром/задание до первого прихода фишки
  /* v0.68 ЗАЧЁТ ПО КОДУ: условие по памяти эмулятора (код из CodeSearch) */
  const [fCond, setFCond] = useState<MemCond | null>(null);
  const [codeIn, setCodeIn] = useState('');
  const [codeErr, setCodeErr] = useState('');
  /* v0.68 ПОРАЖЕНИЕ ПО КОДУ: условие провала задания (код из CodeSearch) */
  const [fCondFail, setFCondFail] = useState<MemCond | null>(null);
  const [codeFailIn, setCodeFailIn] = useState('');
  const [codeFailErr, setCodeFailErr] = useState('');
  /* v0.192: строка кода условия — ЖИВОЕ ЗЕРКАЛО полей (тип/оператор/значение/адрес):
     сменил оператор на «больше/меньше» — код сразу переписывается (:eq: → :gt:/:lt:),
     и «Разобрать» больше не откатывает символ к «=» из устаревшего текста
     (заказчик: «выбираю больше или меньше, жму разобрать-сохранить — символ опять
     меняется на равно»). Поля → код автоматически; ручной разбор текста по-прежнему
     обновляет поля (путь CodeSearch → «вставить код» уже ставил оба — не тронут). */
  useEffect(() => { if (fCond) setCodeIn(formatCond(fCond)); }, [fCond]);
  useEffect(() => { if (fCondFail) setCodeFailIn(formatCond(fCondFail)); }, [fCondFail]);
  /* v0.70 ТОЛЬКО ПО КОДУ: ручные кнопки для этого задания отключены — всё решают коды */
  const [fCodeOnly, setFCodeOnly] = useState(false);
  /* v0.197 ДОПОЛНИТЕЛЬНЫЕ УСЛОВИЯ (заказчик: «кнопка, которая бы добавляла еще 1 условие
     победы или поражения… например игроку запретить брать лечилки, убивать нужных
     персонажей и т.д. а не только смерть гг»): у ПОБЕДЫ — список ДОПОЛНИТЕЛЬНЫХ обязательных
     условий (зачёт = основной код И все дополнительные), у ПОРАЖЕНИЯ — список условий,
     ЛЮБОЕ из которых проваливает задание (ИЛИ). Каждое — код из CodeSearch (можно
     двухфазный «было → стало»), разбирается «Разобрать» в MemCond. */
  const [fCondX, setFCondX] = useState<{ cond: MemCond | null; raw: string; err: string }[]>([]);
  const [fCondFailX, setFCondFailX] = useState<{ cond: MemCond | null; raw: string; err: string }[]>([]);
  /* v0.71: ОДИНАКОВЫЕ УСЛОВИЯ на победу и поражение — противоречие: одно и то же состояние
     памяти не может быть одновременно зачётом и провалом (поражение проверяется первым —
     зачёт по коду тогда недостижим вообще). Предупреждаем и запрещаем сохранение. */
  const codeConflict = !!fCond && !!fCondFail
    && fCond.a === fCondFail.a && fCond.t === fCondFail.t && fCond.op === fCondFail.op && fCond.v === fCondFail.v;

  const tiles = useApp((st) => st.tiles);
  const tileById = useMemo(() => new Map(tiles.map((t) => [t.id, t])), [tiles]);

  const openMap = (m: GameMap) => {
    setMap(JSON.parse(JSON.stringify(m)) as GameMap);
    setSelCell(null);
    requestAnimationFrame(() => {
      const cv = canvasRef.current;
      if (cv) setView(fitView(m, cv.clientWidth, cv.clientHeight));
    });
    sfx.coin();
  };

  useEffect(() => {
    const cell = map && selCell !== null ? map.cells[selCell] : null;
    if (!cell) return;
    /* v0.104: форма грузится из АКТИВНОГО слота (основное задание или вариант) */
    const tdef = taskSlot === 0 ? cell.task : cell.taskVariants?.[taskSlot - 1] ?? null;
    setFRom(tdef?.romId ?? '');
    setFSave(tdef?.saveId ?? '');
    setFTitle(tdef?.title ?? '');
    setFDesc(tdef?.desc ?? '');
    setFImg(tdef?.imageId ?? '');
    setFChaos(tdef?.chaos ?? '');
    setFJoy(tdef?.joy ?? '');
    setFWinCoins(tdef?.winCoins !== undefined ? String(tdef.winCoins) : '');
    setFLoseCoins(tdef?.loseCoins !== undefined ? String(tdef.loseCoins) : '');
    setFWinHp(tdef?.winHp !== undefined ? String(tdef.winHp) : '');
    setFLoseHp(tdef?.loseHp !== undefined ? String(tdef.loseHp) : '');
    setFTimerMin(tdef?.timerSec !== undefined && tdef.timerSec > 0 ? String(Math.floor(tdef.timerSec / 60)) : '');
    setFTimerSec(tdef?.timerSec !== undefined && tdef.timerSec > 0 ? String(tdef.timerSec % 60) : '');
    setWTimerMin(tdef?.winTimerSec !== undefined && tdef.winTimerSec > 0 ? String(Math.floor(tdef.winTimerSec / 60)) : ''); // v0.187
    setWTimerSec(tdef?.winTimerSec !== undefined && tdef.winTimerSec > 0 ? String(tdef.winTimerSec % 60) : ''); // v0.187
    setVLabel(cell.label ?? '');
    setVColor(cell.color ?? '');
    setVImg(cell.imageId ?? '');
    setVHide(cell.hideInfo ?? false);
    setFCond(tdef?.code ?? null);
    setCodeIn(tdef?.code ? formatCond(tdef.code) : '');
    setCodeErr('');
    setFCondFail(tdef?.codeFail ?? null);
    setCodeFailIn(tdef?.codeFail ? formatCond(tdef.codeFail) : '');
    setCodeFailErr('');
    /* v0.197: дополнительные условия — загрузка из задания (код-строкой, полями не правятся) */
    setFCondX((tdef?.codeWinExtra ?? []).map((c) => ({ cond: c, raw: formatCond(c), err: '' })));
    setFCondFailX((tdef?.codeFailExtra ?? []).map((c) => ({ cond: c, raw: formatCond(c), err: '' })));
    setFCodeOnly(tdef?.codeOnly ?? false);
    /* v0.196: ПАНЕЛЬ РОМОВ САМА РАЗВОРАЧИВАЕТСЯ НА НУЖНОМ МЕСТЕ (заказчик: «при выборе ячейки
       и сохранённого в нём задании сразу разворачивать левую панель с ромами и сохранениями
       в нужном месте, где расположен ром и сохранение»): папка рома задания раскрывается,
       спойлер «💾 Сохранения» открывается, панель прокручивается к рому, затем к сейву.
       Перекрытия (ovr) — только на сессию, стартовый режим спойлеров и localStorage не трогаем. */
    if (tdef?.romId) {
      const rom = roms.find((r) => r.id === tdef.romId);
      if (rom?.folder) setRomFolderOvr((s) => ({ ...s, [rom.folder!]: true }));
      setRomSavesOvr(true);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const panel = romPanelRef.current;
        if (!panel) return;
        const esc = (x: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(x) : x);
        panel.querySelector<HTMLElement>(`[data-rom-row="${esc(tdef.romId!)}"]`)?.scrollIntoView({ block: 'nearest' });
        if (tdef.saveId) {
          const saveEl = panel.querySelector<HTMLElement>(`[data-save-row="${esc(tdef.saveId)}"]`);
          if (saveEl) requestAnimationFrame(() => saveEl.scrollIntoView({ block: 'nearest' }));
        }
      }));
    }
  }, [selCell, map?.id, taskSlot]);

  const CELL_COLORS = ['#ffcf3f', '#ff5d73', '#5aa9ff', '#2ee6a8', '#ff8b3f', '#9be84d', '#c07aff', '#e9ecff'];

  const saveVisuals = async () => {
    if (!map || selCell === null) return;
    const nextMap = JSON.parse(JSON.stringify(map)) as GameMap;
    nextMap.cells[selCell].label = vLabel.trim() || undefined;
    nextMap.cells[selCell].color = vColor || undefined;
    nextMap.cells[selCell].imageId = vImg || undefined;
    nextMap.cells[selCell].hideInfo = vHide || undefined; // v0.99: скрыть ром/задание до прихода
    setMap(nextMap);
    await persist(nextMap);
    sfx.coin();
    toast(`Оформление ячейки №${selCell + 1} сохранено`, 'ok');
  };

  useEffect(() => {
    let raf = 0;
    const loop = (t: number) => {
      const cv = canvasRef.current;
      const m = mapRef.current;
      if (cv && m) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = cv.clientWidth, h = cv.clientHeight;
        if (cv.width !== Math.floor(w * dpr)) { cv.width = Math.floor(w * dpr); cv.height = Math.floor(h * dpr); }
        const ctx = cv.getContext('2d')!;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawBoard(ctx, m, {
          view: viewRef.current, width: w, height: h, tileById,
          captured: {}, colorById: {}, currentCell: selRef.current,
          showNumbers: true, tokens: [], time: t, hoverCell: null,
        });
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [tileById]);

  const persist = async (m: GameMap) => {
    m.updatedAt = Date.now();
    await idbPut('maps', m.id, m);
    await refresh();
  };

  const mutate = (fn: (m: GameMap) => void, silent = true) => {
    setMap((prev) => {
      if (!prev) return prev;
      const next = JSON.parse(JSON.stringify(prev)) as GameMap;
      fn(next);
      return next;
    });
    if (!silent) sfx.click();
  };

  const pickCell = (e: { clientX: number; clientY: number }) => {
    const cv = canvasRef.current!;
    const r = cv.getBoundingClientRect();
    const v = viewRef.current;
    const wx = v.x + (e.clientX - r.left - r.width / 2) / v.zoom;
    const wy = v.y + (e.clientY - r.top - r.height / 2) / v.zoom;
    const m = mapRef.current;
    if (!m) return;
    // БАГ-ФИКС: раньше искали по старой сетке (c.x/c.y по 64px), а ячейки нового
    // редактора — свободные (cx/cy/cw/ch в пикселях) и не находились вообще.
    // Теперь cellAtPoint понимает ОБА формата.
    const idx = cellAtPoint(m, wx, wy);
    setSelCell(idx >= 0 ? idx : null);
    setTaskSlot(0); // v0.104: смена ячейки — возвращаемся к основному заданию
    if (idx >= 0) sfx.hover();
  };

  const romSaves = saves.filter((s) => s.romId === fRom);
  const cell = map && selCell !== null ? map.cells[selCell] : null;
  const romName = (id: string) => roms.find((r) => r.id === id)?.name ?? '—';

  /* ---------- ЛЕВАЯ ПАНЕЛЬ РОМОВ (как в «Запуске эмулятора») ----------
   Показывается, когда редактируется ячейка-задание: папки-спойлеры,
   клик по рому выбирает его для задания. Никаких списков на сотни строк. */
  const [romFoldersOpenRaw, setRomFoldersOpenRaw] = useState<Record<string, boolean>>(() => loadSpoilerRec('taskFolders')); // v0.70: состояние в localStorage, старт по режиму спойлеров
  const [romSavesOpenRaw, setRomSavesOpenRaw] = useState<boolean>(() => loadSpoilerFlag('taskSaves') ?? true); // v0.70: спойлер сохранений — тоже запоминается
  // v0.61: режим показа ромов в папке (дефолт СПИСОК) + размер плиток + развёрнутое окно картинок + обложки
  const [romFolderViews, setRomFolderViews] = useState<Record<string, 'list' | 'pics'>>({});
  const [romPicsTileSize, setRomPicsTileSize] = useState(56);
  const [expandRomFolder, setExpandRomFolder] = useState<string | null>(null);
  /* v0.62: cropJob — ром и картинка, из которой вырезается картридж ножницами ✂ */
  const [romCropJob, setRomCropJob] = useState<{ rom: RomDef; file: File } | null>(null);
  /* v0.70: стартовая ОТКРЫТОСТЬ папок и спойлера сохранений — по режиму спойлеров из Опций;
     в режиме «запоминать» каждое переключение пишется в localStorage (переживает перезаход).
     v0.71: режим работает только при ВХОДЕ в редактор — дальше папки/сохранения свободно
     сворачиваются и разворачиваются руками: ручные переключения (folderOvr/savesOvr)
     показываются поверх стартового режима, а в «запоминать» ещё и сохраняются. */
  const [romFolderOvr, setRomFolderOvr] = useState<Record<string, boolean>>({}); // v0.71: ручные переключения папок
  const [romSavesOvr, setRomSavesOvr] = useState<boolean | null>(null); // v0.71: ручное переключение спойлера сохранений
  const romPanelRef = useRef<HTMLDivElement | null>(null); // v0.196: прокрутка панели ромов к рому/сейву задания
  const romFolderOpen = (f: string) => romFolderOvr[f] ?? effSpoilerOpen(spoilerMode, romFoldersOpenRaw[f], false);
  const toggleRomFolder = (f: string, open: boolean) => {
    setRomFolderOvr((s) => ({ ...s, [f]: open }));
    setRomFoldersOpenRaw((s) => { const next = { ...s, [f]: open }; if (spoilerMode === 'remember') saveSpoilerRec('taskFolders', next); return next; });
  };
  const romSavesOpen = romSavesOvr ?? effSpoilerOpen(spoilerMode, romSavesOpenRaw, true);
  const toggleRomSaves = () => {
    const next = !romSavesOpen;
    setRomSavesOvr(next);
    setRomSavesOpenRaw(next);
    if (spoilerMode === 'remember') saveSpoilerFlag('taskSaves', next);
  };
  /* v0.62: applyRomCover — общая запись для 📷 (готовая картинка) и ✂ (вырезание):
     обложка сохраняется КАК ЕСТЬ — пропорции честные, показывается целиком
     v0.63: «убрать обложку» — по тем же правилам, что удаление тайлов в редакторе
     карт: режим из Опций (у кнопки ✕) + запоминание для Ctrl+Z (вернёт обложку) */
  const applyRomCover = async (r: RomDef, cover: string) => {
    await storeRomCover(r, cover);
    await refresh();
    sfx.coin();
    toast(`Обложка картриджа обновлена: «${r.name}»`, 'ok');
  };
  const setRomCoverFor = async (r: RomDef, file: File | null) => {
    if (!file) return;
    try {
      await applyRomCover(r, await fileToCover(file));
    } catch {
      toast('Не удалось прочитать картинку — попробуйте другой файл', 'err');
    }
  };
  const clearRomCoverFor = async (r: RomDef) => {
    const old = r.cover;
    if (old) {
      rememberDeleted({
        label: `обложку картриджа «${r.name}»`,
        restore: async () => {
          const cur = await idbGet<RomDef>('roms', r.id);
          if (cur) { await idbPut('roms', r.id, { ...cur, cover: old }); await refresh(); }
        },
      });
    }
    await storeRomCover(r, null);
    await refresh();
    toast(`Обложка убрана: «${r.name}»`, 'ok');
  };
  const romFolders = useMemo(() => [...new Set(roms.map((r) => r.folder ?? '').filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru')), [roms]);
  const looseRoms = useMemo(() => roms.filter((r) => !r.folder), [roms]);
  const romsIn = (folder: string) => roms.filter((r) => r.folder === folder);

  /* v0.112: БОГАЧ В РЕДАКТОРЕ — пул донатов набирается галочками прямо в левой панели
     (кнопка 💰 у папки/рома/сохранения) и в панели «💰 Донаты» из тулбара. Хранение прежнее —
     localStorage браузера: в партии панель хоста видит ТОТ ЖЕ пул. */
  const [bogOpen, setBogOpen] = useState(false);
  const [pool, setPool] = useState<BogachPool>(() => loadPool());
  useEffect(() => subscribeBogach(() => setPool(loadPool())), []);
  /* v0.122: ОКНО БАЗЫ КОДОВ — коды условий CodeSearch с порядковыми номерами.
     Номер в списке = КОД_ПОБЕДЫ/КОД_ПОРАЖЕНИЯ в донате («донат режим ЯЧЕЙКА РОМ
     СЕЙВ ПАКОСТЬ КОД_ПОБЕДЫ КОД_ПОРАЖЕНИЯ»). Окно: поиск по словам, правка
     названия/подписи, копирование и вставка прямо в поля «Зачёт/Поражение по коду». */
  const [codesOpen, setCodesOpen] = useState(false);
  /* v0.114: МИНИ-КНОПКИ 💰 в списках слева — ПО УМОЛЧАНИЮ СКРЫТЫ (обычному создателю карт
     они не нужны и путают). Пул набирается из кнопки «💰 Донаты» в тулбаре — там дерево
     выбора. Включаются галочкой в панели донатов — и кнопки появляются здесь. */
  const poolBtns = sideBtnsOn();
  const poolRomSet = useMemo(() => new Set(pool.roms), [pool.roms]);
  const poolSaveSet = useMemo(() => new Set(pool.saves), [pool.saves]);
  const commitPool = (p: BogachPool) => { setPool(p); savePool(p); };
  const togglePoolRom = (id: string) => commitPool(poolRomSet.has(id) ? { ...pool, roms: pool.roms.filter((x) => x !== id) } : { ...pool, roms: [...pool.roms, id] });
  const togglePoolSave = (id: string) => commitPool(poolSaveSet.has(id) ? { ...pool, saves: pool.saves.filter((x) => x !== id) } : { ...pool, saves: [...pool.saves, id] });
  const togglePoolFolder = (f: string) => {
    const ids = romsIn(f).map((r) => r.id);
    const allIn = ids.length > 0 && ids.every((id) => poolRomSet.has(id));
    commitPool(allIn
      ? { ...pool, roms: pool.roms.filter((x) => !ids.includes(x)) }
      : { ...pool, roms: [...pool.roms, ...ids.filter((id) => !poolRomSet.has(id))] });
  };
  const pickRom = (r: { id: string }) => {
    setFRom(r.id);
    setFSave('');
    sfx.hover();
  };
  const romPanelRow = (r: RomDef) => {
    const sel = fRom === r.id;
    const svCount = saves.filter((s) => s.romId === r.id).length;
    const inPool = poolRomSet.has(r.id); // v0.112: ром в пуле донатов
    const poolNo = pool.roms.indexOf(r.id) + 1;
    return (
      <div key={r.id} data-rom-row={r.id}>
        <div className={`relative border-2 px-2.5 py-2 transition-colors ${sel ? 'border-gold bg-gold/10' : 'border-edge bg-panel hover:border-edge2'}`}>
        <button
          onClick={() => pickRom(r)}
          title={`${r.name} — клик: выбрать ром для задания`}
          className="w-full text-left cursor-pointer"
        >
          <div className="flex items-center gap-2">
            {/* v0.144: клик по бейджу — БОЛЬШОЙ ПРОСМОТР обложки картриджа (не выбирает ром) */}
            <span
              className="cursor-zoom-in shrink-0"
              title="Клик — посмотреть обложку картриджа КРУПНО"
              onClick={(e) => { e.stopPropagation(); setCoverView(r); sfx.click(); }}
            >
              <CartridgeBadge rom={r} h={18} />
            </span>
            <span className={`font-display text-[11px] uppercase truncate ${sel ? 'text-gold' : 'text-paper'}`}>{sel ? '✓ ' : ''}{r.name}</span>
          </div>
          <div className="tick-label text-faint mt-1">{cartLabelOf(r)} · сохранений: {svCount}{inPool ? ` · в пуле донатов №${poolNo}` : ''}</div>
        </button>
        {/* v0.61: 📷 обложка картриджа прямо в строке рома; v0.63: ✂ — вырезатель тайлов как в редакторе карт,
            ✕ убрать обложку — по правилам удаления из Опций */}
        <div className="absolute top-1 right-1 flex items-center gap-1 bg-[rgba(4,6,14,0.72)] px-1 rounded-sm">
          {/* v0.112: 💰 — ром в пул донатов (v0.114: скрывается галочкой в панели донатов) */}
          {poolBtns && (
          <button
            onClick={() => { togglePoolRom(r.id); sfx.click(); }}
            title={inPool ? `«${r.name}» в пуле донатов — РОМ №${poolNo}. Клик — убрать из пула` : `Добавить «${r.name}» в пул донатов`}
            className={`text-[10px] leading-none py-0.5 cursor-pointer ${inPool ? 'text-gold' : 'text-faint hover:text-gold'}`}
          >
            {inPool ? `💰№${poolNo}` : '💰'}
          </button>
          )}
          <CoverPickBtn onPick={(file) => void setRomCoverFor(r, file)} title={r.cover ? 'Заменить обложку картриджа' : 'Загрузить обложку картриджа (готовая картинка)'} className="text-[10px] leading-none py-0.5 text-faint" />
          <CoverCropBtn onPick={(file) => setRomCropJob({ rom: r, file })} title="✂ Вырезать картридж из картинки — вырезатель тайлов, как в редакторе карт" className="text-[10px] leading-none py-0.5 text-faint" />
          {r.cover && (
            <CoverRemoveBtn romName={r.name} onRemove={() => void clearRomCoverFor(r)} className="text-[9px] leading-none py-0.5 text-faint hover:text-coral cursor-pointer" />
          )}
        </div>
        </div>
        {/* СПОЙЛЕР СОХРАНЕНИЙ под выбранным ромом — как в редакторе сохранений:
            цветные метки видов (уровень/босс/моё задание/частное), клик выбирает сохранение;
            v0.178: показывается и при НУЛЕВЫХ сохранениях — в спойлере сразу видно,
            что есть в облачной базе (импортировать сохранения можно прямо отсюда) */}
        {sel && (
          <div className="mt-1 border-2 border-edge bg-[rgba(11,14,28,0.6)] px-2 py-1.5">
            <button
              onClick={toggleRomSaves}
              className="w-full flex items-center gap-1 text-left cursor-pointer hover:bg-[rgba(255,207,63,0.08)] px-0.5 py-0.5"
              title={romSavesOpen ? 'Свернуть' : 'Развернуть'}
            >
              <span className={`text-[10px] shrink-0 ${romSavesOpen ? 'text-gold' : 'text-faint'}`}>{romSavesOpen ? '▾' : '▸'}</span>
              <span className="tick-label text-dim">💾 Сохранения · {svCount}</span>
              <span className="tick-label text-faint ml-auto">клик — выбрать · 💰 — в пул</span>
            </button>
            {romSavesOpen && (
              <div className="space-y-1 mt-1">
                {svCount === 0 && (
                  <div className="tick-label text-dim px-0.5 py-1">Сохранений у рома пока нет — ниже можно импортировать их из облачной базы ☁</div>
                )}
                {saves.filter((sv) => sv.romId === r.id).map((sv) => {
                  const k = saveKindOf(sv);
                  const picked = fSave === sv.id;
                  const inPool = poolSaveSet.has(sv.id); // v0.112: сейв в пуле донатов
                  const poolNo = pool.saves.indexOf(sv.id) + 1;
                  return (
                    <div key={sv.id} data-save-row={sv.id} className="flex items-stretch gap-1">
                      <button
                        onClick={() => { setFSave(sv.id); sfx.hover(); }}
                        title={`Выбрать «${sv.name}» для этого задания`}
                        className={`flex-1 min-w-0 text-left border-2 px-2 py-1.5 cursor-pointer transition-colors ${picked ? 'border-gold bg-gold/10' : 'border-edge bg-panel hover:border-edge2'}`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className={`font-pixel text-[7px] px-1 py-0.5 shrink-0 ${SAVE_KIND_CLS[k]}`}>{SAVE_KIND_SHORT[k]}</span>
                          <span className={`font-display text-[10px] uppercase truncate ${picked ? 'text-gold' : 'text-paper'}`}>{picked ? '✓ ' : ''}{sv.name}</span>
                        </div>
                        <div className="tick-label text-faint mt-0.5">S{sv.slot} · {new Date(sv.createdAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}{inPool ? ` · в пуле №${poolNo}` : ''}</div>
                      </button>
                      {/* v0.112: 💰 — сохранение в пул донатов (v0.114: скрывается галочкой в панели донатов) */}
                      {poolBtns && (
                      <button
                        onClick={() => { togglePoolSave(sv.id); sfx.click(); }}
                        title={inPool ? `«${sv.name}» в пуле донатов — СЕЙВ №${poolNo}. Клик — убрать из пула` : `Добавить «${sv.name}» в пул донатов`}
                        className={`shrink-0 border-2 px-1.5 font-pixel text-[10px] leading-none cursor-pointer transition-colors ${inPool ? 'border-gold text-gold bg-gold/10' : 'border-edge text-faint hover:text-gold hover:border-edge2'}`}
                      >
                        💰
                      </button>
                      )}
                    </div>
                  );
                })}
                {/* v0.178: «☁ В базе сохранений» — наборы для ЭТОГО рома из базы на GitHub;
                    «⬇ Импорт» добавляет сохранения в библиотеку, и они появляются в списке выше */}
                <CloudSavesBlock rom={r} compact />
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const saveTask = async () => {
    if (!map || selCell === null) return;
    const romIsNes = roms.find((r) => r.id === fRom)?.ext === 'nes';
    if (!fRom || (romIsNes && !fSave)) {
      sfx.fail();
      toast(romIsNes ? 'Выберите ром и сохранение' : 'Выберите ром', 'err');
      return;
    }
    /* v0.71: одинаковое условие на победу и поражение — противоречие, сохранять нельзя */
    if (codeConflict) {
      sfx.fail();
      toast('Зачёт и поражение — ОДНО И ТО ЖЕ условие: измените или уберите одно из них', 'err');
      return;
    }
    /* v0.109: НЕПРАВИЛЬНАЯ ПАКОСТЬ/РАДОСТЬ — кубиковые только в Ретрополии: не сохраняем */
    if (fChaos && DONATE_DICE_ONLY.includes(fChaos as ChaosKind) && !hasDice(map.mode)) {
      sfx.fail();
      toast(`Не правильная пакость: «${chaosLabel(fChaos as ChaosKind)}» — в этом режиме нет кубиков`, 'err');
      return;
    }
    if (fJoy === 'joy-diePlus' && !hasDice(map.mode)) {
      sfx.fail();
      toast('Не правильная радость: «+1 кубик» — в этом режиме нет кубиков', 'err');
      return;
    }
    let imageId: string | undefined = fImg || undefined;
    const nextMap = JSON.parse(JSON.stringify(map)) as GameMap;
    const task: TaskDef = {
      romId: fRom, saveId: fSave || undefined,
      /* v0.161: имя файла рома — по нему другой игрок докачает ром с Яндекс Диска,
         если его нет в библиотеке (GameMap.romsYandex / srcYandex / своя ссылка) */
      romFile: roms.find((r) => r.id === fRom)?.fileName,
      title: fTitle.trim() || romName(fRom),
      desc: fDesc.trim() || 'Пройдите фрагмент игры, как договорились игроки.',
      imageId,
      chaos: (fChaos || undefined) as TaskDef['chaos'],
      joy: (fJoy || undefined) as TaskDef['joy'],
      /* v0.55: кастомные награда/проигрыш; не заданы — стандарт карты */
      winCoins: fWinCoins !== '' ? Math.max(0, Math.floor(Number(fWinCoins) || 0)) : undefined,
      loseCoins: fLoseCoins !== '' ? Math.max(0, Math.floor(Number(fLoseCoins) || 0)) : undefined,
      winHp: fWinHp !== '' ? Math.max(0, Math.floor(Number(fWinHp) || 0)) : undefined,
      loseHp: fLoseHp !== '' ? Math.max(0, Math.floor(Number(fLoseHp) || 0)) : undefined,
      /* v0.108: таймер задания (секунды); пусто/0 — таймера нет */
      ...((() => {
        const tm = Math.max(0, Math.floor(Number(fTimerMin) || 0));
        const ts = Math.min(59, Math.max(0, Math.floor(Number(fTimerSec) || 0)));
        const total = tm * 60 + ts;
        return total > 0 ? { timerSec: total } : {};
      })()),
      /* v0.187: таймер автопрохождения (секунды); пусто/0 — таймера нет */
      ...((() => {
        const tm = Math.max(0, Math.floor(Number(wTimerMin) || 0));
        const ts = Math.min(59, Math.max(0, Math.floor(Number(wTimerSec) || 0)));
        const total = tm * 60 + ts;
        return total > 0 ? { winTimerSec: total } : {};
      })()),
      /* v0.68: зачёт по коду — условие по памяти эмулятора (CodeSearch) */
      ...(fCond ? { code: fCond } : {}),
      /* v0.197: дополнительные условия зачёта — победа только при выполнении ВСЕХ (И) */
      ...(fCondX.some((e) => e.cond) ? { codeWinExtra: fCondX.map((e) => e.cond).filter((c): c is MemCond => !!c) } : {}),
      /* v0.68: поражение по коду — условие провала задания (CodeSearch) */
      ...(fCondFail ? { codeFail: fCondFail } : {}),
      /* v0.197: дополнительные условия поражения — провал при ЛЮБОМ из них (ИЛИ) */
      ...(fCondFailX.some((e) => e.cond) ? { codeFailExtra: fCondFailX.map((e) => e.cond).filter((c): c is MemCond => !!c) } : {}),
      /* v0.70: только по коду — ручные кнопки и голосование для ячейки отключены */
      ...(fCodeOnly ? { codeOnly: true } : {}),
      /* v0.104: платформа задания (для иммунитетов БОГАЧА) — по расширению рома */
      plat: taskPlatOfExt(roms.find((r) => r.id === fRom)?.ext),
      /* v0.145: РЕГИОН КАРТРИДЖА (приставки FRENDY «как в реальности») — по формату+региону
         рома: (P)/(pirate)/(dendy) → Dendy, (J)/(Japan) → Famicom, иначе → NES; не-NES ром
         поля не имеет (универсальный картридж). Пересохраните задания старых карт, чтобы
         регионы заработали. */
      ...((() => {
        const r0 = roms.find((r) => r.id === fRom);
        const reg = r0 ? cartRegionOfRom(r0.ext, r0.fileName) : null;
        return reg ? { cartRegion: reg } : {};
      })()),
    };
    /* v0.104: задание пишется в АКТИВНЫЙ слот — основное (task) или вариант (taskVariants).
       Слоты ПОЗИЦИОННЫЕ: в массиве возможны пропуски (null) — движок их игнорирует. */
    if (taskSlot === 0) {
      nextMap.cells[selCell].task = task;
    } else {
      const arr: TaskDef[] = [...(nextMap.cells[selCell].taskVariants ?? [])];
      while (arr.length < taskSlot - 1) arr.push(undefined as unknown as TaskDef);
      arr[taskSlot - 1] = task;
      nextMap.cells[selCell].taskVariants = arr;
    }
    setMap(nextMap);
    await persist(nextMap);
    sfx.success();
    toast(taskSlot === 0 ? `Задание ячейки №${selCell + 1} сохранено` : `Вариант ${taskSlot + 1} ячейки №${selCell + 1} сохранён`, 'ok');
  };

  /* v0.104: убрать вариант со слота 1–2 (основное задание не трогаем) */
  const clearVariant = async () => {
    if (!map || selCell === null || taskSlot === 0) return;
    const nextMap = JSON.parse(JSON.stringify(map)) as GameMap;
    const arr: TaskDef[] = [...(nextMap.cells[selCell].taskVariants ?? [])];
    arr[taskSlot - 1] = undefined as unknown as TaskDef;
    nextMap.cells[selCell].taskVariants = arr.some((v) => v) ? arr : undefined;
    setMap(nextMap);
    await persist(nextMap);
    sfx.click();
    toast(`Вариант ${taskSlot + 1} убран с ячейки №${selCell + 1}`, 'ok');
  };

  const addCard = async () => {
    if (!map || selCell === null) return;
    const cellType = map.cells[selCell].type;
    const kind = cellType === 'trap' ? 'trap' : 'bonus';
    const effT = effResolve(cellType, cType); // у ловушек убранные эффекты подменяются на «Отпуск»
    if (!cName.trim()) { sfx.fail(); toast('Назовите карточку', 'err'); return; }
    let imageId: string | undefined = cImg || undefined;
    const card: CardDef = {
      id: uid('card'), kind, name: cName.trim(),
      desc: cDesc.trim() || effectLabel({ type: effT, value: cValue, target: cTarget }),
      imageId, effect: { type: effT, value: cValue, target: cTarget },
    };
    const nextMap = JSON.parse(JSON.stringify(map)) as GameMap;
    (kind === 'bonus' ? nextMap.bonusCards : nextMap.trapCards).push(card);
    setMap(nextMap);
    await persist(nextMap);
    setCName(''); setCDesc(''); setCImg('');
    sfx.card();
    toast(`Карточка «${card.name}» добавлена в колоду`, 'ok');
  };

  const toggleChaosCard = async (k: ChaosKind) => {
    if (!map) return;
    const nextMap = JSON.parse(JSON.stringify(map)) as GameMap;
    const has = nextMap.bonusCards.some((c) => c.chaos === k);
    if (has) nextMap.bonusCards = nextMap.bonusCards.filter((c) => c.chaos !== k);
    else nextMap.bonusCards.push(mkChaosCard(k));
    setMap(nextMap);
    await persist(nextMap);
    sfx.click();
  };

  const delCard = async (id: string) => {
    if (!map) return;
    const inBonus = map.bonusCards.find((c) => c.id === id);
    const inTrap = map.trapCards.find((c) => c.id === id);
    const card = inBonus ?? inTrap;
    if (card && map.id) {
      const mapId = map.id;
      const deckKind = inBonus ? 'bonus' : 'trap';
      const snap = JSON.parse(JSON.stringify(card));
      rememberDeleted({
        label: `карточку «${card.name}»`,
        restore: async () => {
          const cur = await idbGet<GameMap>('maps', mapId);
          if (!cur) return;
          const next = JSON.parse(JSON.stringify(cur)) as GameMap;
          const deck = deckKind === 'bonus' ? next.bonusCards : next.trapCards;
          if (!deck.some((c) => c.id === (snap as { id: string }).id)) deck.push(snap);
          next.updatedAt = Date.now();
          await idbPut('maps', mapId, next);
          setMap(next); // если редактор закрыт — setMap безвреден, данные восстановятся в IDB
          await useApp.getState().refresh();
        },
      });
    }
    const nextMap = JSON.parse(JSON.stringify(map)) as GameMap;
    nextMap.bonusCards = nextMap.bonusCards.filter((c) => c.id !== id);
    nextMap.trapCards = nextMap.trapCards.filter((c) => c.id !== id);
    setMap(nextMap);
    await persist(nextMap);
    toast('Карточка удалена', 'err');
  };

  const setCellType = async (type: CellType) => {
    if (!map || selCell === null) return;
    const nextMap = JSON.parse(JSON.stringify(map)) as GameMap;
    nextMap.cells[selCell].type = type;
    setMap(nextMap);
    await persist(nextMap);
  };

  const delCell = async () => {
    if (!map || selCell === null) return;
    const cellSnap = JSON.parse(JSON.stringify(map.cells[selCell]));
    const cellIdx = selCell;
    const mapId = map.id;
    rememberDeleted({
      label: `ячейку маршрута`,
      restore: async () => {
        const cur = await idbGet<GameMap>('maps', mapId);
        if (!cur) return;
        const next = JSON.parse(JSON.stringify(cur)) as GameMap;
        next.cells.splice(Math.min(cellIdx, next.cells.length), 0, cellSnap);
        renumberByPath(next); // номера — по маршруту
        next.updatedAt = Date.now();
        await idbPut('maps', mapId, next);
        setMap(next);
        await useApp.getState().refresh();
      },
    });
    const nextMap = JSON.parse(JSON.stringify(map)) as GameMap;
    nextMap.cells.splice(selCell, 1);
    fixLinksAfterDelete(nextMap, selCell); // сдвигаем стрелки и перенумеровываем по маршруту
    setMap(nextMap);
    setSelCell(null);
    await persist(nextMap);
    toast('Ячейка удалена, маршрут перенумерован', 'err');
  };

  const onImg = (setter: (v: string) => void) => async (files: FileList | null) => {
    const f = files?.[0];
    if (!f || !f.type.startsWith('image/')) return;
    setter(await fileToDataUrl(f));
    sfx.coin();
  };

  const issues: string[] = [];
  const warns: string[] = [];
  if (map) {
    const bonusCells = map.cells.filter((c) => c.type === 'bonus').length;
    const trapCells = map.cells.filter((c) => c.type === 'trap').length;
    const quizCells = map.cells.filter((c) => c.type === 'quiz').length;
    const noTask = map.cells.filter((c) => c.type === 'task' && !c.task).length;
    if (map.cells.length < 10) issues.push(`Минимум 10 ячеек (сейчас ${map.cells.length})`);
    if (bonusCells > 0 && map.bonusCards.length === 0) issues.push('Есть ячейки-бонусы, но колода бонусов пуста — создайте карточку или уберите ячейки');
    if (trapCells > 0 && map.trapCards.length === 0) issues.push('Есть ячейки-ловушки, но колода ловушек пуста — создайте карточку или уберите ячейки');
    if (quizCells > 0 && (map.quizzes ?? []).length === 0) issues.push('Есть ячейки-квизы, но на карте нет вопросов — создайте квизы в редакторе или уберите ячейки');
    if (noTask > 0) warns.push(`${noTask} ячеек без заданий будут «передышкой» в игре`);
  }

  const completeMap = async () => {
    if (!map) return;
    if (issues.length) { sfx.fail(); toast(issues[0], 'err'); return; }
    const nextMap = { ...map, ready: true };
    setMap(nextMap);
    await persist(nextMap);
    sfx.success();
    toast(`Карта «${map.name}» готова к игре!`, 'ok');
    setScreen('menu');
  };

  if (!map) {
    return (
      <div className="h-full crt-grid-bg overflow-y-auto">
        <div className="max-w-5xl mx-auto px-6 py-8">
          <div className="flex items-center gap-4 mb-6">
            <GhostBtn onClick={() => setScreen('menu')}>{Ic.back(14)} Меню</GhostBtn>
            <h1 className="font-display text-2xl uppercase tracking-wider text-magma flex items-center gap-3">
              <span className="text-magma">{Ic.cart(22)}</span> Редактор заданий
            </h1>
          </div>
          <p className="text-[13px] text-dim mb-5 max-w-2xl">
            Выберите карту: затем кликайте по ячейкам, привязывайте ром + сохранение, картинку и описание задания.
            Для ячеек-бонусов и ловушек собираются колоды карточек с эффектами.
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {maps.map((m) => {
              const noTask = m.cells.filter((c) => c.type === 'task' && !c.task).length;
              return (
                <button key={m.id} onClick={() => openMap(m)} className="text-left pixel-panel pixel-corners p-4 transition-transform hover:-translate-y-1 hover:border-edge2 cursor-pointer group">
                  <div className="flex items-center justify-between">
                    <span className="font-display uppercase text-paper group-hover:text-gold transition-colors">{m.name}</span>
                    {m.ready ? <span className="tick-label text-teal">Готова</span> : <span className="tick-label text-gold">В работе</span>}
                  </div>
                  <div className="tick-label text-faint mt-2">
                    {m.cells.length} ячеек · бонус-колода {m.bonusCards.length} · ловушки {m.trapCards.length}
                  </div>
                  <div className="tick-label mt-1" style={{ color: noTask ? '#ff8b3f' : '#2ee6a8' }}>
                    {noTask ? `Без заданий: ${noTask}` : 'Все задания заполнены'}
                  </div>
                </button>
              );
            })}
            {maps.length === 0 && (
              <div className="pixel-corners border-[3px] border-dashed border-edge p-6 text-center text-dim text-sm col-span-full">
                Сначала создайте карту в редакторе карт.
                <div className="mt-3"><PxBtn color="teal" onClick={() => setScreen('mapEditor')}>{Ic.map(14)} В редактор карт</PxBtn></div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const deck = cell ? (cell.type === 'trap' ? map.trapCards : map.bonusCards) : [];
  const effList = effListFor(cell?.type);
  const effSel: EffectType = effList.some((ef) => ef.key === cType) ? cType : 'jail';

  return (
    <div className="h-full crt-grid-bg flex flex-col">
      <div className="flex items-center gap-3 px-5 py-3 border-b-[3px] border-edge bg-[rgba(7,9,18,0.7)] flex-wrap">
        <GhostBtn onClick={() => { setMap(null); setSelCell(null); }}>{Ic.back(14)} Карты</GhostBtn>
        <h1 className="font-display text-lg uppercase tracking-wider text-magma flex items-center gap-2">{Ic.cart(18)} {map.name}</h1>
        {map.ready && <span className="tick-label text-teal">Готова к игре</span>}
        {/* выбор ячейки списком — если по карте кликнуть трудно (мелкие/внахлёст) */}
        <select
          className="field-in px-2 py-1.5 text-[12px] max-w-[230px]"
          value={selCell ?? ''}
          onChange={(e) => { const i = e.target.value === '' ? null : Number(e.target.value); setSelCell(i); if (i !== null) sfx.hover(); }}
        >
          <option value="">Ячейка: выберите…</option>
          {map.cells.map((c, i) => (
            <option key={i} value={i}>
              {`${c.nonumber || c.n === 0 ? 'БЕЗ №' : '№' + c.n} · ${c.type === 'start' ? 'Старт' : c.type === 'task' ? 'Задание' : c.type === 'rest' ? 'Отдых' : c.type === 'bonus' ? 'Бонус' : c.type === 'trap' ? 'Ловушка' : c.type === 'loot' ? 'ЯЩИК' : 'Квиз'}${c.label ? ' · ' + c.label : ''}${c.task ? ' ✓' : ''}`}
            </option>
          ))}
        </select>
        <div className="ml-auto flex gap-2">
          {/* v0.112: «💰 Донаты» — та же панель, что у хоста в партии: батник + пул галочками — ещё до запуска */}
          <GhostBtn onClick={() => { setBogOpen(true); sfx.click(); }} title="Панель «💰 Донаты»: батник Богача и пул ромов/сейвов для донатов зрителей">
            💰 Донаты{pool.roms.length + pool.saves.length > 0 ? ` · ${pool.roms.length + pool.saves.length}` : ''}
          </GhostBtn>
          <GhostBtn onClick={() => void persist(map)}>{Ic.save(14)} Сохранить</GhostBtn>
          <PxBtn color={issues.length ? 'dim' : 'magma'} onClick={() => void completeMap()}>{Ic.check(14)} Завершить карту</PxBtn>
        </div>
      </div>

      {/* v0.156: НА ТЕЛЕФОНЕ ГЛАВНАЯ ОБЛАСТЬ СТАНОВИТСЯ СТРАНИЦЕЙ (scroll), а не обрезанной колонкой:
         раньше правая панель (форма задания, ~2600px) не помещалась в высоту экрана, overflow-y-auto
         у неё ничего не давал (высота = контенту, shrink-0), а окно не скроллилось — кнопка
         «Сохранить задание» оставалась за нижней границей и задание было НЕ СОХРАНИТЬ (заказчик:
         «с телефона правая панель застревает внизу и её не промотать вниз»). Теперь контейнер
         скроллится целиком (панели и канва идут лентой), канва фиксированной высоты 38vh.
         На компьютере (lg+) раскладка ряд — как была: канва lg:flex-1, панели — свои колонки. */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-visible">
        {/* левая панель ромов — только когда редактируется ячейка-задание */}
        {cell?.type === 'task' && (
          <div ref={romPanelRef} className="w-full lg:w-[264px] shrink-0 border-t-[3px] lg:border-t-0 lg:border-r-[3px] border-edge bg-[rgba(11,14,28,0.85)] overflow-y-auto p-3 max-h-[38vh] lg:max-h-none">
            <div className="flex items-center justify-between mb-2 gap-1">
              <div className="tick-label">📼 Ромы · {roms.length}</div>
              {/* v0.122: база кодов условий — номера для донатов «… ПАКОСТЬ КОД_ПОБЕДЫ КОД_ПОРАЖЕНИЯ» */}
              <CodesBtn onClick={() => setCodesOpen(true)} />
            </div>
            {romFolders.map((f) => {
              const inF = romsIn(f);
              const open = romFolderOpen(f);
              const pics = (romFolderViews[f] ?? 'list') === 'pics'; // v0.61: дефолт — СПИСОК
              return (
                <div key={`rf-${f}`} className="mb-2">
                  <div className="flex items-center gap-0.5">
                    <button
                      onClick={() => toggleRomFolder(f, !open)}
                      className="flex-1 min-w-0 flex items-center gap-1 text-left cursor-pointer hover:bg-[rgba(255,93,115,0.08)] px-1 py-0.5"
                      title={open ? 'Свернуть' : 'Развернуть'}
                    >
                      <span className={`text-[10px] shrink-0 ${open ? 'text-gold' : 'text-faint'}`}>{open ? '▾' : '▸'}</span>
                      <span className="text-[10px] text-faint shrink-0">📁</span>
                      <span className="font-display text-[10px] uppercase text-dim truncate">{f}</span>
                      <span className="tick-label text-faint shrink-0">· {inF.length}</span>
                    </button>
                    {/* v0.61: СПИСОК ↔ КАРТИНКИ + разворот картинок в отдельном окне */}
                    {inF.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => { setRomFolderViews((s) => ({ ...s, [f]: pics ? 'list' : 'pics' })); sfx.click(); }}
                          title={pics ? 'Показать обычным списком' : 'Показать картинками картриджей/обложек'}
                          className="text-faint hover:text-gold cursor-pointer shrink-0 px-0.5"
                        >
                          {pics ? <span className="text-[11px] leading-none">☰</span> : Ic.grid(11)}
                        </button>
                        <button
                          type="button"
                          onClick={() => { setExpandRomFolder(f); sfx.click(); }}
                          title="Развернуть список картинок этой папки в отдельном окне"
                          className="text-faint hover:text-gold cursor-pointer shrink-0 px-0.5"
                        >
                          <span className="text-[11px] leading-none">⛶</span>
                        </button>
                        {/* v0.112: 💰 — ВСЯ папка в пул донатов (v0.114: скрывается галочкой в панели донатов) */}
                        {poolBtns && (
                        <button
                          type="button"
                          onClick={() => { togglePoolFolder(f); sfx.click(); }}
                          title={inF.every((r) => poolRomSet.has(r.id)) ? `Убрать ВСЮ папку «${f}» из пула донатов` : `Добавить ВСЮ папку «${f}» в пул донатов (${inF.filter((r) => poolRomSet.has(r.id)).length}/${inF.length} отмечено)`}
                          className={`font-pixel text-[10px] leading-none cursor-pointer shrink-0 px-0.5 ${inF.every((r) => poolRomSet.has(r.id)) ? 'text-gold' : inF.some((r) => poolRomSet.has(r.id)) ? 'text-gold/60' : 'text-faint hover:text-gold'}`}
                        >
                          💰
                        </button>
                        )}
                      </>
                    )}
                  </div>
                  {open && (pics ? (
                    /* v0.61: КАРТИНКИ картриджей/обложек — клик по плитке выбирает ром для задания */
                    <div className="mt-1">
                      <div className="flex items-center gap-1.5 mb-1 px-0.5">
                        <span className="tick-label text-faint shrink-0">размер</span>
                        <input
                          type="range"
                          min={44}
                          max={120}
                          step={2}
                          value={romPicsTileSize}
                          onChange={(e) => setRomPicsTileSize(Number(e.target.value))}
                          className="flex-1 min-w-0 accent-[var(--color-gold)] cursor-pointer"
                          title="Больше — виднее, меньше — больше помещается"
                        />
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {inF.map((r) => (
                          <RomTile
                            key={r.id}
                            rom={r}
                            size={romPicsTileSize}
                            selected={fRom === r.id}
                            onPick={() => pickRom(r)}
                            onCover={(file) => void setRomCoverFor(r, file)}
                            onCropFile={(file) => setRomCropJob({ rom: r, file })}
                            onRemoveCover={() => void clearRomCoverFor(r)}
                          />
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5 mt-1">{inF.map((r) => romPanelRow(r))}</div>
                  ))}
                </div>
              );
            })}
            {looseRoms.length > 0 && (
              <div className="mb-2">
                <div className={`tick-label mb-1 px-1 ${romFolders.length ? 'text-faint' : 'text-dim'}`}>Без папки · {looseRoms.length}</div>
                <div className="space-y-1.5">{looseRoms.map((r) => romPanelRow(r))}</div>
              </div>
            )}
            {roms.length === 0 && (
              <p className="text-[11px] text-magma leading-tight">Ромов нет — загрузите их в «Запуске эмулятора» (там же они раскладываются по папкам).</p>
            )}
            {roms.length > 0 && romFolders.length > 0 && (
              <p className="text-[10px] text-gold leading-tight mt-1">
                {poolBtns
                  ? '💰 у папки/рома/сохранения — добавить в ПУЛ ДОНАТОВ зрителей (номера — в панели «💰 Донаты» вверху). '
                  : ''}
                Папки раскрываются кликом — внутри ромы; клик по рому выбирает его для этого задания.
                Доступны ромы <PlatName>NES</PlatName>, <PlatName>SEGA</PlatName> (<PlatName>Mega Drive</PlatName> / <PlatName>Master System</PlatName> / <PlatName>GAME GEAR</PlatName>), <PlatName>SNES</PlatName>, <PlatName>Game Boy/Color</PlatName>, <PlatName>GBA</PlatName>, <PlatName>SEGA 32X</PlatName>, <PlatName>Atari 2600</PlatName>, <PlatName>PC Engine</PlatName>; кнопка 🖼 у папки покажет ромы КАРТИНКАМИ картриджей/обложек, у каждого рома есть 📷 (готовая картинка) и ✂ (вырезать картридж из картинки тем же вырезателем, что тайлы в редакторе карт — клик по вырезанному тайлу ставит его обложкой).
                {!poolBtns && ' Пул донатов набирается в панели «💰 Донаты» вверху — там дерево: папка → ром → сохранения.'}
              </p>
            )}
          </div>
        )}
        <div className="h-[38vh] shrink-0 lg:h-auto lg:flex-1 min-w-0 relative">
          <canvas
            ref={canvasRef}
            className="w-full h-full block select-none"
            style={{ cursor: dragRef.current ? 'grabbing' : 'grab' }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              // ЛЮБОЙ кнопкой можно тащить карту; клик без движения выберет ячейку
              inspectDownRef.current = { x: e.clientX, y: e.clientY };
              dragRef.current = { sx: e.clientX, sy: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
            }}
            onPointerMove={(e) => {
              if (dragRef.current) {
                const d = dragRef.current;
                setView((v) => ({ ...v, x: d.vx - (e.clientX - d.sx) / v.zoom, y: d.vy - (e.clientY - d.sy) / v.zoom }));
              }
            }}
            onPointerUp={(e) => {
              // клик без перетаскивания — выбор ячейки
              const d = inspectDownRef.current;
              inspectDownRef.current = null;
              dragRef.current = null;
              if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) pickCell(e);
            }}
            onPointerLeave={() => { dragRef.current = null; inspectDownRef.current = null; }}
            onContextMenu={(e) => e.preventDefault()}
            onWheel={(e) => setView((v) => ({ ...v, zoom: Math.min(3, Math.max(0.25, v.zoom * Math.exp(-e.deltaY * 0.0012))) }))}
          />
          {/* v0.72: зум кнопками — как колесом, клик по % возвращает 100% */}
          <div className="absolute top-2 right-2 flex items-center gap-1">
            <button onClick={() => setView((v) => ({ ...v, zoom: Math.min(3, Math.max(0.25, v.zoom / 1.25)) }))} className="px-2 py-0.5 border-2 border-edge bg-[rgba(7,9,18,0.9)] text-dim font-display text-[11px] cursor-pointer hover:text-paper" title="Отдалить">−</button>
            <span className="px-1 text-[9px] text-faint font-pixel bg-[rgba(7,9,18,0.9)] border-2 border-edge pointer-events-none min-w-[40px] text-center">{Math.round(view.zoom * 100)}%</span>
            <button onClick={() => setView((v) => ({ ...v, zoom: Math.min(3, Math.max(0.25, v.zoom * 1.25)) }))} className="px-2 py-0.5 border-2 border-edge bg-[rgba(7,9,18,0.9)] text-dim font-display text-[11px] cursor-pointer hover:text-paper" title="Приблизить">＋</button>
            <button onClick={() => setView((v) => ({ ...v, zoom: 1 }))} className="px-1.5 py-0.5 border-2 border-edge bg-[rgba(7,9,18,0.9)] text-dim font-pixel text-[8px] uppercase cursor-pointer hover:text-gold" title="Масштаб 100%">100%</button>
          </div>
          <div className="absolute bottom-3 left-3 hud-chip pixel-corners px-3 py-2 text-[11px] text-dim">
            Тяните карту мышью · клик по ячейке — редактировать · колесо или ＋/− — зум
          </div>
        </div>

        {/* панель ячейки */}
        <div className="w-full lg:w-[360px] shrink-0 border-t-[3px] lg:border-t-0 lg:border-l-[3px] border-edge bg-[rgba(11,14,28,0.8)] overflow-y-auto p-4 space-y-4">
          {!cell ? (
            <div className="text-center py-10">
              <span className="text-magma inline-block floaty">{Ic.target(44)}</span>
              <p className="font-display uppercase text-paper mt-3">Ячейка не выбрана</p>
              <p className="text-[12px] text-dim mt-1">Кликните по ячейке на карте</p>
            </div>
          ) : (
            <>
              <Panel title={!(cell.nonumber || cell.n === 0) ? `Ячейка №${cell.n}` : 'Ячейка без номера (на круге)'} icon={Ic.target(16)} accent={cell.type === 'bonus' ? 'var(--color-teal)' : cell.type === 'trap' ? 'var(--color-coral)' : 'var(--color-gold)'}>
                <div className="p-3 space-y-3">
                  <div className="flex gap-1 flex-wrap">
                    {((['start', 'task', 'rest', 'bonus', 'trap', 'quiz', ...(map.mode === 'rubg' ? (['loot'] as const) : [])]) as CellType[]).map((t) => (
                      <button
                        key={t}
                        onClick={() => void setCellType(t)}
                        className={`flex-1 py-1.5 font-display text-[9px] uppercase tracking-wide border-2 transition-colors cursor-pointer ${cell.type === t ? (t === 'bonus' ? 'border-teal text-teal bg-teal/10' : t === 'trap' ? 'border-coral text-coral bg-coral/10' : t === 'quiz' ? 'border-sky text-sky bg-sky/10' : t === 'rest' ? 'border-dim text-dim bg-dim/10' : t === 'loot' ? 'border-[#ff8b3f] text-[#ff8b3f] bg-[#ff8b3f]/10' : 'border-gold text-gold bg-gold/10') : 'border-edge text-faint hover:text-dim'}`}
                      >
                        {t === 'start' ? 'Старт' : t === 'task' ? 'Задание' : t === 'rest' ? 'Отдых' : t === 'bonus' ? 'Бонус' : t === 'trap' ? 'Ловушка' : t === 'loot' ? 'Лут.' : 'Квиз'}
                      </button>
                    ))}
                  </div>
                  {cell.type === 'loot' && (
                    <p className="text-[10px] text-[#ff8b3f] leading-tight">ЯЩИК с лутом (только RUBG): одноразовый, вскрывается ОТМЫЧКОЙ (мини-игра «замок»); «открыть силой» (25%) — только когда отмычка сломалась, провал заклинивает ящик навсегда. Внутри — случайный предмет: лечение, оружие, отмычка или карты воровства/стелса.</p>
                  )}
                  {cell.type === 'start' && (
                    <p className="text-[10px] text-teal leading-tight">Стартовая ячейка: игроки начнут партию с неё, задание не нужно. В RUBG НЕ обязательна — бойцы выпрыгивают из самолёта, где хотят.</p>
                  )}
                  {cell.type === 'rest' && (
                    <p className="text-[10px] text-dim leading-tight">Пустая клетка-передышка: ничего не происходит. Ром и карточки не нужны — в «без заданий» она не считается.</p>
                  )}
                  <HoldDeleteButton
                    onFire={() => void delCell()}
                    label="ячейку маршрута"
                    ariaLabel="Удалить ячейку из маршрута"
                    title="Удалить ячейку из маршрута"
                    className="btn-ghost pixel-corners px-4 py-2 text-xs inline-flex items-center justify-center gap-2 w-full"
                  >{Ic.trash(13)} Удалить ячейку из маршрута</HoldDeleteButton>
                </div>
              </Panel>

              {/* оформление «как в монополии» */}
              <Panel title="Оформление ячейки" icon={Ic.pen(16)} accent="var(--color-gold)">
                <div className="p-3 space-y-3">
                  <Field label="Короткое название (видно на карте)">
                    <input className="field-in w-full px-3 py-2 text-sm" maxLength={12} placeholder="Например: БОСС" value={vLabel} onChange={(e) => setVLabel(e.target.value)} />
                  </Field>
                  <Field label="Цвет группы">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {CELL_COLORS.map((c) => (
                        <button
                          key={c}
                          onClick={() => { setVColor(vColor === c ? '' : c); sfx.hover(); }}
                          aria-label={c}
                          className={`w-7 h-7 border-2 cursor-pointer transition-transform hover:scale-110 ${vColor === c ? 'border-paper scale-110' : 'border-abyss'}`}
                          style={{ background: c }}
                        />
                      ))}
                      <button
                        onClick={() => { setVColor(''); sfx.hover(); }}
                        className="w-7 h-7 border-2 border-edge text-faint font-pixel text-[8px] cursor-pointer hover:text-coral"
                        title="Без цвета"
                      >
                        ∅
                      </button>
                    </div>
                  </Field>
                  <Field label="Картинка ячейки (видно на карте)">
                    <div className="flex items-center gap-2">
                      <ImgPickBtn onFiles={(files) => void onImg(setVImg)(files)} />
                      {vImg && <img src={vImg} alt="" className="h-10 w-10 object-cover border-2 border-edge" />}
                      {vImg && <GhostBtn small onClick={() => setVImg('')}>{Ic.trash(12)}</GhostBtn>}
                    </div>
                  </Field>
                  {/* v0.99: СКРЫТЬ РОМ И ЗАДАНИЕ ДО ПРИХОДА — та же галочка, что в редакторе карт */}
                  <Toggle
                    checked={vHide}
                    onChange={(v) => { setVHide(v); sfx.hover(); }}
                    label="🕵️ Скрыть ром/задание до прихода"
                    hint="В игре название, картинка и задание этой ячейки будут «???» (и в подробностях ячейки), пока фишка ВПЕРВЫЕ не вступит на неё. Общий экран (трансляция) — откроется для всех; в QUEST каждый открывает личным приходом. Не забудьте «Сохранить оформление»."
                  />
                  <PxBtn className="w-full" onClick={() => void saveVisuals()}>{Ic.check(14)} Сохранить оформление</PxBtn>
                </div>
              </Panel>

              {cell.type === 'quiz' ? (
                <Panel title="Квиз-ячейка" icon={Ic.dice(16)} accent="var(--color-sky)">
                  <div className="p-3 space-y-3">
                    <p className="text-[12px] text-dim leading-relaxed">
                      Игрок, вставший сюда, получает случайный квиз из колоды карты. Вопросы создаются в отдельном
                      редакторе — там же настраиваются типы (выбор из 4, текст, музыка, «кот в мешке»), время на ответ и картинки.
                    </p>
                    <div className="hud-chip pixel-corners px-3 py-2 text-[12px] text-sky">
                      Квизов на карте: {(map.quizzes ?? []).length}
                    </div>
                    <PxBtn color="sky" className="w-full" onClick={() => setScreen('quizEditor')}>
                      {Ic.dice(14)} Открыть редактор квизов
                    </PxBtn>
                  </div>
                </Panel>
              ) : cell.type === 'task' ? (
                <Panel title="Задание ячейки" icon={Ic.cart(16)}>
                  <div className="p-3 space-y-3">
                    {/* v0.105: СЛОТЫ ЗАДАНИЯ — основное + до двух вариантов (СПРИНТЕР:
                       кто опередил всех на ячейке — выбирает одно из 2–3 заданий для всей компании) */}
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {[0, 1, 2].map((s) => {
                          const filled = s === 0 ? !!cell.task : !!(cell.taskVariants?.[s - 1]);
                          const active = taskSlot === s;
                          return (
                            <button key={s} onClick={() => { if (!active) { setTaskSlot(s); sfx.hover(); } }}
                              title={s === 0 ? 'Основное задание ячейки — играет во всех режимах' : `Вариант ${s + 1}: дополнительное задание для режима СПРИНТЕР`}
                              className={`px-2.5 py-1 text-[10px] font-display uppercase border-2 cursor-pointer transition-colors ${active ? 'border-gold bg-gold/15 text-gold' : filled ? 'border-edge2 text-paper hover:border-gold/60' : 'border-edge text-dim hover:border-edge2'}`}>
                              {s === 0 ? '🎮 Задание' : `＋ Вариант ${s + 1}`}{filled ? ' ✓' : ''}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[9.5px] text-faint leading-tight mt-1.5">
                        {taskSlot === 0
                          ? 'Основное задание — играет во всех режимах. Варианты нужны для режима СПРИНТЕР: кто первый вбежал на ячейку — выбирает одно из 2–3 заданий, и оно запускается у ВСЕЙ компании одновременно (выбор никому не транслируется). В остальных режимах варианты не задействуются.'
                          : `Редактируется ВАРИАНТ ${taskSlot + 1}. В режиме СПРИНТЕР опередивший всех игрок увидит его в списке выбора вместе с остальными заданиями ячейки. Заполните ром/сохранение и жмите «Сохранить задание».`}
                      </p>
                    </div>
                    <Field label="Ром (выбирается в ЛЕВОЙ панели «Ромы»)">
                      {fRom ? (
                        <div className="flex items-center gap-2 border-2 border-gold/60 bg-gold/5 px-2.5 py-2">
                          {(() => {
                            const cur = roms.find((r) => r.id === fRom);
                            return cur ? (
                              <span
                                className="cursor-zoom-in"
                                title="Клик — посмотреть обложку картриджа КРУПНО"
                                onClick={() => { setCoverView(cur); sfx.click(); }}
                              >
                                <CartridgeBadge rom={cur} h={18} />
                              </span>
                            ) : null;
                          })()}
                          <span className="font-display text-[11px] uppercase text-gold truncate">✓ {romName(fRom)}</span>
                        </div>
                      ) : (
                        <div className="border-2 border-dashed border-edge px-3 py-2.5 text-[11px] text-dim leading-tight">
                          Ром не выбран — откройте слева панель «📼 Ромы», раскройте папку и кликните по рому.
                        </div>
                      )}
                    </Field>
                    {roms.length === 0 && (
                      <p className="text-[11px] text-magma">Ромов пока нет — загрузите их в «Запуске эмулятора».</p>
                    )}
                    <Field label={`Сохранение · ${romSaves.length}`}>
                      <select className="field-in w-full px-2 py-2 text-sm" value={fSave} onChange={(e) => setFSave(e.target.value)}>
                        <option value="">— без сохранения (старт с начала) —</option>
                        {(['level', 'boss', 'mytask', 'private'] as SaveKind[]).map((k) => {
                          const list = romSaves.filter((s) => saveKindOf(s) === k);
                          if (!list.length) return null;
                          return (
                            <optgroup key={k} label={SAVE_KIND_LABEL[k]}>
                              {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </optgroup>
                          );
                        })}
                      </select>
                    </Field>
                    {fRom && romSaves.some((s) => saveKindOf(s) === 'private') && (
                      <p className="text-[10.5px] text-sky leading-tight">Частные сохранения выбираются ТОЛЬКО здесь — в игре они не предлагаются.</p>
                    )}
                    {fRom && romSaves.length === 0 && (
                      <p className="text-[11px] text-gold">
                        У этого рома нет сохранений — запустите его в эмуляторе и запишите состояния (и для NES, и для SEGA).
                      </p>
                    )}

                    <Field label="Название ячейки">
                      <input className="field-in w-full px-3 py-2 text-sm" placeholder="Например: Felix — уровень 3" value={fTitle} onChange={(e) => setFTitle(e.target.value)} />
                    </Field>
                    <Field label="Описание задания">
                      <textarea className="field-in w-full px-3 py-2 text-sm h-20 resize-none" placeholder="Пройти уровень, не теряя жизней…" value={fDesc} onChange={(e) => setFDesc(e.target.value)} />
                    </Field>
                    <Field label="Картинка ячейки (необязательно)">
                      <div className="flex items-center gap-2">
                        <ImgPickBtn onFiles={(files) => void onImg(setFImg)(files)} />
                        {fImg && <img src={fImg} alt="" className="h-10 w-16 object-cover border-2 border-edge" />}
                      </div>
                    </Field>
                    <Field label="Пакость для играющего (необязательно)">
                      <select className="field-in w-full px-2 py-2 text-sm" value={fChaos} onChange={(e) => setFChaos(e.target.value)}>
                        <option value="">— без пакости —</option>
                        {CHAOS_LIST.map((c) => <option key={c.kind} value={c.kind}>{c.name}</option>)}
                      </select>
                    </Field>
                    {fChaos && (
                      <p className="text-[10.5px] text-magma leading-tight">😈 {chaosLabel(fChaos as ChaosKind)}: {CHAOS_LIST.find((c) => c.kind === fChaos)?.desc}</p>
                    )}
                    <Field label="Радость за прохождение (награда прошедшему, максимум одна)">
                      <select className="field-in w-full px-2 py-2 text-sm" value={fJoy} onChange={(e) => setFJoy(e.target.value)}>
                        <option value="">— без радости —</option>
                        {JOY_LIST.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
                      </select>
                    </Field>
                    {fJoy && (
                      <p className="text-[10.5px] text-teal leading-tight">🎉 {JOY_LIST.find((j) => j.id === fJoy)?.desc}</p>
                    )}
                    {/* v0.55: КАСТОМНАЯ ЦЕНА ЗАДАНИЯ — награда за победу и цена проигрыша */}
                    <Field label="Цена задания: награда и проигрыш (необязательно)">
                      <div className="space-y-1 border-2 border-[rgba(255,207,63,0.35)] px-2 py-2">
                        <p className="text-[10px] text-dim leading-tight">
                          Пустое поле = <b className="text-paper">стандарт всей карты</b> (монеты: «+ за победу» / «цена пропуска»; HP: +10% / −5%). Заполните число — и это задание будет платиться ПО-СВОЕМУ.
                        </p>
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="flex items-center gap-1 text-[10px] text-dim" title="Награда за ПОБЕДУ в этом задании, бронза (монетные режимы и QUEST)">
                            <Coin size={11} /> награда<input type="number" min={0} placeholder="стандарт" className="field-in w-full px-1.5 py-1 text-[11px]" value={fWinCoins} onChange={(e) => setFWinCoins(e.target.value)} />
                          </label>
                          <label className="flex items-center gap-1 text-[10px] text-dim" title="Плата за ПРОИГРЫШ/пропуск этого задания, бронза (монетные режимы)">
                            <Coin size={11} /> проигрыш<input type="number" min={0} placeholder="стандарт" className="field-in w-full px-1.5 py-1 text-[11px]" value={fLoseCoins} onChange={(e) => setFLoseCoins(e.target.value)} />
                          </label>
                          <label className="flex items-center gap-1 text-[10px] text-dim" title="Награда за победу в этом задании, % HP (ресурс «полоска HP»)">
                            ❤ награда HP<input type="number" min={0} placeholder="стандарт" className="field-in w-full px-1.5 py-1 text-[11px]" value={fWinHp} onChange={(e) => setFWinHp(e.target.value)} />
                          </label>
                          <label className="flex items-center gap-1 text-[10px] text-coral" title="Плата за проигрыш в этом задании, % HP (QUEST и ресурс «полоска HP»)">
                            ❤ проигрыш HP<input type="number" min={0} placeholder="стандарт" className="field-in w-full px-1.5 py-1 text-[11px]" value={fLoseHp} onChange={(e) => setFLoseHp(e.target.value)} />
                          </label>
                        </div>
                      </div>
                    </Field>
                    {/* v0.108: ТАЙМЕР ЗАДАНИЯ — лимит времени в формате М:СС */}
                    <Field label="Таймер задания М:СС (необязательно)">
                      <div className="space-y-1 border-2 border-[rgba(255,93,115,0.4)] px-2 py-2">
                        <p className="text-[10px] text-dim leading-tight">
                          Лимит времени на выполнение: в окне задания тикает обратный отсчёт. На нуле —
                          <b className="text-paper"> поражение</b>; у заданий «только по коду» — <b className="text-paper">перезапуск</b>;
                          в Квесте (доверие) таймер <b className="text-paper">мигает</b>, игрок решает сам. Оба поля пусты = таймера нет.
                        </p>
                        <div className="flex items-center gap-1.5">
                          <input type="number" min={0} max={99} placeholder="мин" className="field-in w-16 px-1.5 py-1 text-[11px]" value={fTimerMin} onChange={(e) => setFTimerMin(e.target.value)} title="Минуты (0–99)" />
                          <span className="text-[11px] text-dim font-pixel">:</span>
                          <input type="number" min={0} max={59} placeholder="сек" className="field-in w-16 px-1.5 py-1 text-[11px]" value={fTimerSec} onChange={(e) => setFTimerSec(e.target.value)} title="Секунды (0–59)" />
                          {(fTimerMin !== '' || fTimerSec !== '') && (
                            <GhostBtn small onClick={() => { setFTimerMin(''); setFTimerSec(''); }} title="Убрать таймер">{Ic.cross(11)}</GhostBtn>
                          )}
                        </div>
                      </div>
                    </Field>
                    {/* v0.187: ТАЙМЕР АВТОПРОХОЖДЕНИЯ — на нуле ПОБЕДА автоматически */}
                    <Field label="Таймер автопрохождения М:СС (необязательно)">
                      <div className="space-y-1 border-2 border-[rgba(46,230,168,0.4)] px-2 py-2">
                        <p className="text-[10px] text-dim leading-tight">
                          Обратный отсчёт в окне задания: время выйдет — задание <b className="text-paper">зачтётся ПОБЕДОЙ
                          автоматически</b> (награда и ячейка — как у кнопки «Победа»; в Квесте на доверии — без голосования,
                          у «только по коду» — тоже сработает). Годится для «мягких» заданий и страховки игроку. Заданы оба
                          таймера — сработает тот, что истечёт раньше. Оба поля пусты = таймера нет.
                        </p>
                        <div className="flex items-center gap-1.5">
                          <input type="number" min={0} max={99} placeholder="мин" className="field-in w-16 px-1.5 py-1 text-[11px]" value={wTimerMin} onChange={(e) => setWTimerMin(e.target.value)} title="Минуты (0–99)" />
                          <span className="text-[11px] text-dim font-pixel">:</span>
                          <input type="number" min={0} max={59} placeholder="сек" className="field-in w-16 px-1.5 py-1 text-[11px]" value={wTimerSec} onChange={(e) => setWTimerSec(e.target.value)} title="Секунды (0–59)" />
                          {(wTimerMin !== '' || wTimerSec !== '') && (
                            <GhostBtn small onClick={() => { setWTimerMin(''); setWTimerSec(''); }} title="Убрать таймер автопрохождения">{Ic.cross(11)}</GhostBtn>
                          )}
                        </div>
                      </div>
                    </Field>
                    {/* v0.68: ЗАЧЁТ ПО КОДУ — условие по памяти эмулятора из CodeSearch */}
                    <Field label="Зачёт по коду — CodeSearch (необязательно)">
                      <div className="space-y-1.5 border-2 border-[rgba(46,230,168,0.4)] px-2 py-2">
                        <p className="text-[10px] text-dim leading-tight">
                          Запустите ром в «Запуске эмулятора», кнопкой <b className="text-teal">CodeSearch</b> найдите адрес
                          (жизни, оружие, счётчик босса — поиск как в ArtMoney) и скопируйте код условия. Вставьте его сюда —
                          тогда задание зачтётся <b className="text-paper">САМО</b>, когда условие выполнится, без «на доверии».
                        </p>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <input
                            className="field-in flex-1 min-w-[200px] px-2 py-1.5 text-[11px] font-mono"
                            placeholder="RPC1:001AB2C8:u8:eq:3"
                            value={codeIn}
                            onChange={(e) => { setCodeIn(e.target.value); setCodeErr(''); }}
                            onKeyDown={(e) => { if (e.key === 'Enter') { const c = parseCond(codeIn); if (c) { setFCond({ ...c, latch: fCond?.latch, label: fCond?.label }); sfx.hover(); } else setCodeErr('Не разобрать — нужен код вида RPC1:001AB2C8:u8:eq:3'); } }}
                          />
                          <GhostBtn small onClick={() => { const c = parseCond(codeIn); if (c) { setFCond({ ...c, latch: fCond?.latch, label: fCond?.label }); setCodeErr(''); sfx.hover(); } else setCodeErr('Не разобрать — нужен код вида RPC1:001AB2C8:u8:eq:3'); }} title="Разобрать код условия (галочка «запомнить выполнение» и подпись для истории сохраняются)">Разобрать</GhostBtn>
                          {fCond && <GhostBtn small onClick={() => { setFCond(null); setCodeIn(''); }} title="Убрать зачёт по коду">{Ic.cross(11)}</GhostBtn>}
                        </div>
                        {codeErr && <p className="text-[10.5px] text-coral">{codeErr}</p>}
                        {/* v0.202: ПОДПИСЬ УСЛОВИЯ ДЛЯ ИСТОРИИ — когда условие выполнится, в лог партии
                            уйдёт «…ЗАЧТЕНО ПО КОДУ 🤖: из-за того, что <подпись>» вместо голого «победа» */}
                        {fCond && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[10px] text-faint font-pixel shrink-0">в истории:</span>
                            <input className="field-in flex-1 min-w-[220px] px-2 py-1 text-[11px]" placeholder="убил босса" value={fCond.label ?? ''}
                              onChange={(e) => setFCond({ ...fCond, label: e.target.value || undefined })}
                              title="Подпись для ИСТОРИИ партии: «…получил победу по коду задания №N из-за того, что <подпись>». Примеры: убил босса, собрал жизнь, дошёл до финала" />
                          </div>
                        )}
                        {fCond && (
                          <div className="space-y-1.5">
                            <div className="text-[11px] text-teal font-mono break-all">{formatCond(fCond)}</div>
                            <div className="text-[10.5px] text-dim leading-tight">Задание зачтётся, когда: {memCondText(fCond)}.</div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <select className="field-in px-2 py-1 text-[10px]" value={fCond.t} onChange={(e) => setFCond({ ...fCond, t: e.target.value as CodeType })} title="Тип значения">
                                {(Object.keys(CODE_TYPE_LABEL) as CodeType[]).map((k) => <option key={k} value={k}>{CODE_TYPE_LABEL[k]}</option>)}
                              </select>
                              <select className="field-in px-2 py-1 text-[10px]" value={fCond.op} onChange={(e) => setFCond({ ...fCond, op: e.target.value as CodeOp })} title="Оператор">
                                {(Object.keys(OP_LABEL) as CodeOp[]).map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                              </select>
                              <input className="field-in w-24 px-2 py-1 text-[11px]" value={String(fCond.v)} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) setFCond({ ...fCond, v: n }); }} title="Значение условия" />
                              <input className="field-in w-28 px-2 py-1 text-[11px] font-mono" value={hex8(fCond.a)} onChange={(e) => { const n = parseHex(e.target.value); if (n !== null) setFCond({ ...fCond, a: n }); }} title="Адрес (hex)" />
                            </div>
                            {/* v0.195: ДВУХФАЗНОЕ УСЛОВИЕ «БЫЛО → СТАЛО» (стандарт RetroAchievements).
                               Пример для босса: «БЫЛО» HP босса > 0 (босс заспавнился и был жив) →
                               «СТАЛО» HP == 0 (умер) — победа. Пока «было» не выполнялось ни разу,
                               «стало» не засчитывается — мгновенной победы на старте больше нет. */}
                            <div className="flex items-center gap-1.5 flex-wrap pt-1">
                              <GhostBtn small onClick={() => { setFCond(fCond.then ? { a: fCond.a, t: fCond.t, op: fCond.op, v: fCond.v } : { ...fCond, then: { a: fCond.a, t: fCond.t, op: 'eq', v: 0 }, holdSec: 0 }); sfx.hover(); }} title="Двухфазное условие: сначала «было», затем «стало» (стандарт ретро-ачивок)">
                                {fCond.then ? '− Двухфазное' : '+ Двухфазное (было → стало)'}
                              </GhostBtn>
                              <span className="text-[10px] text-faint">стандарт ретро-ачивок: СНАЧАЛА «было», ПОТОМ «стало»</span>
                              {/* v0.198: ЗАПОМНИТЬ ВЫПОЛНЕНИЕ (латч) — однажды выполнившись, условие
                                  считается выполненным до конца задания, даже если значение ушло */}
                              <label className="flex items-center gap-1 tick-label text-[10px] text-faint cursor-pointer" title="ЗАПОМНИТЬ выполнение: однажды выполнившись (продержавшись нужные секунды), условие считается выполненным ДО КОНЦА задания, даже если значение потом изменилось. Сброс — при перезапуске задания или ядра">
                                <input type="checkbox" checked={!!fCond.latch} onChange={(e) => setFCond({ ...fCond, latch: e.target.checked })} /> запомнить выполнение
                              </label>
                            </div>
                            {fCond.then && (
                              <div className="space-y-1.5 border-2 border-[rgba(74,88,168,0.45)] px-2 py-2">
                                <div className="text-[10.5px] text-paper leading-tight">
                                  <span className="font-pixel">БЫЛО:</span> пока это не выполнится ни разу, «стало» НЕ засчитывается (арминг).
                                  <br /><span className="font-pixel">СТАЛО:</span> победа после «было», когда это выполнится{fCond.holdSec ? ` и продержится ${fCond.holdSec} с` : ''}.
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[10px] text-faint font-pixel">СТАЛО:</span>
                                  <select className="field-in px-2 py-1 text-[10px]" value={fCond.then.t} onChange={(e) => setFCond({ ...fCond, then: { ...fCond.then!, t: e.target.value as CodeType } })} title="Тип значения фазы 2">
                                    {(Object.keys(CODE_TYPE_LABEL) as CodeType[]).map((k) => <option key={k} value={k}>{CODE_TYPE_LABEL[k]}</option>)}
                                  </select>
                                  <select className="field-in px-2 py-1 text-[10px]" value={fCond.then.op} onChange={(e) => setFCond({ ...fCond, then: { ...fCond.then!, op: e.target.value as CodeOp } })} title="Оператор фазы 2">
                                    {(Object.keys(OP_LABEL) as CodeOp[]).map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                                  </select>
                                  <input className="field-in w-24 px-2 py-1 text-[11px]" value={String(fCond.then.v)} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) setFCond({ ...fCond, then: { ...fCond.then!, v: n } }); }} title="Значение фазы 2 «стало»" />
                                  <input className="field-in w-28 px-2 py-1 text-[11px] font-mono" value={hex8(fCond.then.a)} onChange={(e) => { const n = parseHex(e.target.value); if (n !== null) setFCond({ ...fCond, then: { ...fCond.then!, a: n } }); }} title="Адрес фазы 2 (hex) — может совпадать с фазой 1" />
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[10px] text-faint font-pixel">ДЕРЖАТЬ:</span>
                                  <input type="number" min={0} max={60} step={0.5} className="field-in w-16 px-2 py-1 text-[11px]" value={String(fCond.holdSec ?? 0)} onChange={(e) => { const n = Number(e.target.value); setFCond({ ...fCond, holdSec: Number.isFinite(n) && n > 0 ? Math.min(60, Math.round(n * 2) / 2) : 0 }); }} title="Сколько секунд «стало» должно продержаться подряд (0 = сразу, ~1 с)" />
                                  <span className="text-[10px] text-faint">секунд, сколько «стало» должно продержаться (0 = сразу, ~1 с; босс умирает слишком быстро — поставь 0, если «стало» ловится, или держи «≤ 2» пару секунд)</span>
                                </div>
                              </div>
                            )}
                            <p className="text-[10px] text-faint leading-tight">Адрес привязан к ЭТОМУ файлу рома. Другой дамп той же игры может не совпасть — тогда пересоберите условие через CodeSearch.</p>
                          </div>
                        )}
                        {/* v0.197/v0.198: ДОПОЛНИТЕЛЬНЫЕ УСЛОВИЯ ЗАЧЁТА — «+ Условие победы» / «+ Спрайт (OAM)».
                            Работают и БЕЗ основного кода. Условия собираются в ЦЕПОЧКУ слева направо:
                            основной код «И/ИЛИ» усл.1 «И/ИЛИ» усл.2 … (переключатель И/ИЛИ у каждого
                            условия; по умолчанию И). «запомнить» — латч: однажды выполнившись, условие
                            считается до конца задания (сброс при перезапуске). */}
                        <div className="space-y-1.5 pt-1 border-t border-[rgba(46,230,168,0.25)]">
                          {fCondX.map((e, i) => (
                            <div key={i} className="space-y-1 border border-[rgba(46,230,168,0.35)] px-2 py-1.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[10px] font-pixel text-teal uppercase shrink-0">условие победы #{i + 1}</span>
                                {i > 0 || !!fCond ? (
                                  <GhostBtn small
                                    onClick={() => setFCondX(fCondX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, join: ((x.cond.join ?? 'and') === 'and' ? 'or' : 'and') as 'and' | 'or' } } : x)))}
                                    title="Как соединять С ПРЕДЫДУЩИМ результатом цепочки: И — выполнится вместе с предыдущими (обязательное); ИЛИ — достаточно одного. У первого условия при пустом «Зачёте по коду» переключатель не действует (оно начинает цепочку)"
                                  >
                                    {(e.cond?.join ?? 'and') === 'or' ? 'ИЛИ' : 'И'}
                                  </GhostBtn>
                                ) : null}
                                <input
                                  className="field-in flex-1 min-w-[160px] px-2 py-1 text-[11px] font-mono"
                                  placeholder="RPC1:001AB2C8:u8:eq:3"
                                  value={e.raw}
                                  onChange={(ev) => setFCondX(fCondX.map((x, j) => (j === i ? { ...x, raw: ev.target.value, err: '' } : x)))}
                                  onKeyDown={(ev) => { if (ev.key === 'Enter') { const c = parseCond(e.raw); setFCondX(fCondX.map((x, j) => (j === i ? { ...x, cond: c ? { ...c, join: e.cond?.join, latch: e.cond?.latch, label: e.cond?.label } : c, err: c ? '' : 'Не разобрать — нужен код вида RPC1:001AB2C8:u8:eq:3' } : x))); } }}
                                />
                                {/* v0.205: ЗНАК СРАВНЕНИЯ в доп. условии (заказчик: «надо дать возможность добавить знаки —
                                    равенства, больше, меньше и т.д.»): выбор переписывает оператор прямо в коде строки
                                    (u8:eq → u8:gt) и в условии; у 👾 спрайта/🖼 фона операторов нет — там свои правила */}
                                {e.cond && e.cond.op !== 'oam' && e.cond.op !== 'bg' && (
                                  <select className="field-in px-1.5 py-1 text-[10px]" value={e.cond.op}
                                    onChange={(ev) => { const op = ev.target.value as CodeOp; setFCondX(fCondX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, op }, raw: formatCond({ ...x.cond, op }) } : x))); }}
                                    title="Знак сравнения: = равно, ≠ не равно, > больше, < меньше, ≥ не меньше, ≤ не больше. Сравнивается значение по адресу из кода строки; выбор переписывает код условия прямо в строке">
                                    {(Object.keys(OP_LABEL) as CodeOp[]).filter((k) => k !== 'oam' && k !== 'bg').map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                                  </select>
                                )}
                                <GhostBtn small onClick={() => { const c = parseCond(e.raw); setFCondX(fCondX.map((x, j) => (j === i ? { ...x, cond: c ? { ...c, join: e.cond?.join, latch: e.cond?.latch, label: e.cond?.label } : c, err: c ? '' : 'Не разобрать — нужен код вида RPC1:001AB2C8:u8:eq:3' } : x))); if (c) sfx.hover(); }} title="Разобрать код условия (переключатель И/ИЛИ, галочка «запомнить» и подпись для истории сохраняются)">Разобрать</GhostBtn>
                                <label className="flex items-center gap-1 tick-label text-[10px] text-faint cursor-pointer" title="ЗАПОМНИТЬ выполнение этого условия: однажды выполнившись — считается до конца задания (сброс при перезапуске задания)">
                                  <input type="checkbox" checked={!!e.cond?.latch} onChange={(ev) => setFCondX(fCondX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, latch: ev.target.checked } } : x)))} /> запомнить
                                </label>
                                <GhostBtn small onClick={() => setFCondX(fCondX.filter((_, j) => j !== i))} title="Убрать это условие победы">{Ic.cross(11)}</GhostBtn>
                              </div>
                              {/* v0.202: подпись для истории — у каждого доп. условия своя («убил босса», «дошёл до финала») */}
                              {e.cond && (
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[10px] text-faint font-pixel shrink-0">в истории:</span>
                                  <input className="field-in flex-1 min-w-[220px] px-2 py-0.5 text-[11px]" placeholder="убил босса" value={e.cond.label ?? ''}
                                    onChange={(ev) => setFCondX(fCondX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, label: ev.target.value || undefined } } : x)))}
                                    title="Подпись для ИСТОРИИ партии: когда цепочка условий выполнится, в логе будет «…ЗАЧТЕНО ПО КОДУ 🤖: из-за того, что <подпись>» (берётся подпись выполненного условия)" />
                                </div>
                              )}
                              {/* v0.198/204/206: у спрайтового условия (op 'oam') и BG-условия (op 'bg') — свои поля.
                                  v0.206: условие, собранное УЗОРОМ (spots из CodeSearch), не показывает поле
                                  «тайл» (узор живёт в коде «тайл@клетка» и редактируется в CodeSearch); у BG
                                  БЕЗ узора — предупреждение: одиночный тайл = «где угодно», срабатывает на
                                  любом экране (жалоба заказчика: «при запуске задания оно сразу выполняется») */}
                              {(e.cond?.op === 'oam' || e.cond?.op === 'bg') && (
                                <div className="space-y-1">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-[10px] text-faint font-pixel">{e.cond.op === 'bg' ? '🖼 BG-nametable:' : '👾 OAM-страница:'}</span>
                                    <input className="field-in w-24 px-1.5 py-0.5 text-[11px] font-mono" value={hex8(e.cond.a)}
                                      onChange={(ev) => { const n = parseHex(ev.target.value); if (n !== null) setFCondX(fCondX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, a: n }, raw: formatCond({ ...x.cond, a: n }) } : x))); }}
                                      title="Начало OAM-таблицы (64 спрайта × 4 байта) В ПАМЯТИ ЯДРА — его находит сканер «👾 Спрайты» в CodeSearch" />
                                    {e.cond.spots && e.cond.spots.length ? (
                                      <span className="text-[10px] text-teal" title="Условие собрано УЗОРОМ в CodeSearch: каждая клетка = свой тайл на своём месте (в коде «тайл@клетка» через «+»). Поле «тайл» скрыто — узор правится в CodeSearch или прямо в коде">узор: {e.cond.spots.length} клеток — каждая на своём месте</span>
                                    ) : (
                                      <>
                                        <span className="text-[10px] text-faint">тайл:</span>
                                        <input type="number" min={0} max={255} className="field-in w-16 px-1.5 py-0.5 text-[11px]" value={String(e.cond.v)}
                                          onChange={(ev) => { const n = Math.max(0, Math.min(255, Math.floor(Number(ev.target.value) || 0))); setFCondX(fCondX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, v: n, tiles: undefined }, raw: formatCond({ ...x.cond, v: n, tiles: undefined }) } : x))); }}
                                          title={e.cond.op === 'bg' ? 'Номер тайла фона (0–255) — из клетки сканера «🖼 Фон»; правка руками оставляет ОДИН тайл' : 'Номер тайла спрайта (0–255) — из списка сканера «👾 Спрайты»; правка руками оставляет ОДИН тайл (мультивыбор задаётся кликами в CodeSearch)'} />
                                      </>
                                    )}
                                    {e.cond.tiles && e.cond.tiles.length > 1 && <span className="text-[10px] text-faint" title="Условие собрано мультивыбором в CodeSearch: засчитается, когда ХОТЬ ОДИН из тайлов виден">в коде список: {e.cond.tiles.join('/')}</span>}
                                    <span className="text-[10px] text-faint">виден подряд, с:</span>
                                    <input type="number" min={0} max={60} className="field-in w-14 px-1.5 py-0.5 text-[11px]" value={String(e.cond.holdSec ?? 0)}
                                      onChange={(ev) => { const n = Math.max(0, Math.min(60, Math.round(Number(ev.target.value) || 0))); setFCondX(fCondX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, holdSec: n }, raw: formatCond({ ...x.cond, holdSec: n }) } : x))); }}
                                      title="Сколько секунд тайл должен быть на экране подряд (0 = ~1 с, два опроса)" />
                                  </div>
                                  {e.cond.op === 'bg' && !(e.cond.spots && e.cond.spots.length) && (
                                    <p className="text-[10.5px] text-coral leading-tight">⚠ сейчас «тайл где угодно»: сработает на ЛЮБОМ экране, где этот тайл встречается (пустой фон есть везде) — так условие выполняется сразу. Сними УЗОР в CodeSearch («🖼 Фон»: обведи лицо рамкой или кликни клетки) — тогда «каждая клетка = свой тайл на своём месте», и условие сработает только на своём рисунке.</p>
                                  )}
                                </div>
                              )}
                              {e.err && <p className="text-[10.5px] text-coral">{e.err}</p>}
                              {e.cond && <p className="text-[10.5px] text-teal leading-tight">{(e.cond.join ?? 'and') === 'or' ? 'Достаточное (ИЛИ): задание зачтётся, когда выполнится ЭТО или любое предыдущее условие' : 'Обязательное (И): задание зачтётся ТОЛЬКО когда и это выполнится тоже'}: {memCondText(e.cond)}.</p>}
                            </div>
                          ))}
                          <div className="flex items-center gap-2 flex-wrap">
                            <GhostBtn small onClick={() => { setFCondX([...fCondX, { cond: null, raw: '', err: '' }]); sfx.hover(); }} title="Добавить ещё одно условие победы — переключатель И/ИЛИ у каждого (по умолчанию И)">+ Условие победы</GhostBtn>
                            <GhostBtn small onClick={() => { setFCondX([...fCondX, { cond: { a: 0x200, t: 'u8', op: 'oam', v: 0, holdSec: 0 }, raw: formatCond({ a: 0x200, t: 'u8', op: 'oam', v: 0, holdSec: 0 }), err: '' }]); sfx.hover(); }} title="Добавить условие «СПРАЙТ НА ЭКРАНЕ» (OAM NES): тайл виден на экране — победа. Адрес OAM-таблицы и номер тайла находит сканер «👾 Спрайты» в CodeSearch (после вставки поправьте поля ниже)">+ Спрайт на экране (OAM)</GhostBtn>
                            <GhostBtn small onClick={() => { setFCondX([...fCondX, { cond: { a: 0x800, t: 'u8', op: 'bg', v: 0, holdSec: 0 }, raw: formatCond({ a: 0x800, t: 'u8', op: 'bg', v: 0, holdSec: 0 }), err: '' }]); sfx.hover(); }} title="Добавить условие «ТАЙЛ ФОНА» (nametable NES, v0.204): тайл в клетке карты 32×30 — победа. ВНИМАНИЕ (v0.206): шаблон без узора = «тайл где угодно» — сработает на любом экране. Лучше сними УЗОР в CodeSearch («🖼 Фон», обведи лицо) и вставь его код «тайл@клетка+…»; адрес nametable подставится сам">+ Таил фона (BG)</GhostBtn>
                            <span className="text-[10px] text-faint">цепочка: (основной код И/ИЛИ усл.1) И/ИЛИ усл.2 … — переключатель у каждого условия; «запомнить» держит выполненное до конца задания</span>
                          </div>
                        </div>
                      </div>
                    </Field>
                    {/* v0.68: ПОРАЖЕНИЕ ПО КОДУ — условие провала задания из CodeSearch */}
                    <Field label="Поражение по коду — CodeSearch (необязательно)">
                      <div className="space-y-1.5 border-2 border-[rgba(255,93,115,0.4)] px-2 py-2">
                        <p className="text-[10px] text-dim leading-tight">
                          Тот же код условия, но наоборот: выполнится — задание <b className="text-coral">ПРОВАЛИТСЯ САМО</b>:
                          RUBG/QUEST — как кнопка «Провалено» (−HP; у нуля полоски — поражение партии), челлендж — автоперезапуск.
                          Пример: адрес жизней = 0 — потерял последнюю жизнь, задание провалено.
                        </p>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <input
                            className="field-in flex-1 min-w-[200px] px-2 py-1.5 text-[11px] font-mono"
                            placeholder="RPC1:001AB2C8:u8:le:0"
                            value={codeFailIn}
                            onChange={(e) => { setCodeFailIn(e.target.value); setCodeFailErr(''); }}
                            onKeyDown={(e) => { if (e.key === 'Enter') { const c = parseCond(codeFailIn); if (c) { setFCondFail({ ...c, latch: fCondFail?.latch, label: fCondFail?.label }); sfx.hover(); } else setCodeFailErr('Не разобрать — нужен код вида RPC1:001AB2C8:u8:eq:3'); } }}
                          />
                          <GhostBtn small onClick={() => { const c = parseCond(codeFailIn); if (c) { setFCondFail({ ...c, latch: fCondFail?.latch, label: fCondFail?.label }); setCodeFailErr(''); sfx.hover(); } else setCodeFailErr('Не разобрать — нужен код вида RPC1:001AB2C8:u8:eq:3'); }} title="Разобрать код условия (галочка «запомнить выполнение» и подпись для истории сохраняются)">Разобрать</GhostBtn>
                          {fCondFail && <GhostBtn small onClick={() => { setFCondFail(null); setCodeFailIn(''); }} title="Убрать поражение по коду">{Ic.cross(11)}</GhostBtn>}
                        </div>
                        {codeFailErr && <p className="text-[10.5px] text-coral">{codeFailErr}</p>}
                        {/* v0.202: подпись поражения для истории — «…ПОРАЖЕНИЕ ПО КОДУ 🤖: из-за того, что <подпись>» */}
                        {fCondFail && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[10px] text-faint font-pixel shrink-0">в истории:</span>
                            <input className="field-in flex-1 min-w-[220px] px-2 py-1 text-[11px]" placeholder="потерял жизнь" value={fCondFail.label ?? ''}
                              onChange={(e) => setFCondFail({ ...fCondFail, label: e.target.value || undefined })}
                              title="Подпись для ИСТОРИИ партии: «…получил поражение по коду задания №N из-за того, что <подпись>». Примеры: потерял жизнь, собрал жизнь, потерял континуум, не туда зашёл" />
                          </div>
                        )}
                        {fCondFail && (
                          <div className="space-y-1.5">
                            <div className="text-[11px] text-coral font-mono break-all">{formatCond(fCondFail)}</div>
                            <div className="text-[10.5px] text-dim leading-tight">Задание провалится, когда: {memCondText(fCondFail)}.</div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <select className="field-in px-2 py-1 text-[10px]" value={fCondFail.t} onChange={(e) => setFCondFail({ ...fCondFail, t: e.target.value as CodeType })} title="Тип значения">
                                {(Object.keys(CODE_TYPE_LABEL) as CodeType[]).map((k) => <option key={k} value={k}>{CODE_TYPE_LABEL[k]}</option>)}
                              </select>
                              <select className="field-in px-2 py-1 text-[10px]" value={fCondFail.op} onChange={(e) => setFCondFail({ ...fCondFail, op: e.target.value as CodeOp })} title="Оператор">
                                {(Object.keys(OP_LABEL) as CodeOp[]).map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                              </select>
                              <input className="field-in w-24 px-2 py-1 text-[11px]" value={String(fCondFail.v)} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) setFCondFail({ ...fCondFail, v: n }); }} title="Значение условия" />
                              <input className="field-in w-28 px-2 py-1 text-[11px] font-mono" value={hex8(fCondFail.a)} onChange={(e) => { const n = parseHex(e.target.value); if (n !== null) setFCondFail({ ...fCondFail, a: n }); }} title="Адрес (hex)" />
                            </div>
                            {/* v0.196: ДВУХФАЗНОЕ ПОРАЖЕНИЕ «БЫЛО → СТАЛО» — та же кнопка, что у зачёта
                               (заказчик: «двойную проверку было-стало сделал, но только с победой, а с поражением такой кнопки нет»).
                               Движок поддерживает двухфазные поражения с v0.195 (арминг failArmRef + удержание needF — симметрично
                               победе), кнопки в UI не было. Пример: «БЫЛО» жизни > 0 (игрок был жив) → «СТАЛО» жизни == 0 — провал. */}
                            <div className="flex items-center gap-1.5 flex-wrap pt-1">
                              <GhostBtn small onClick={() => { setFCondFail(fCondFail.then ? { a: fCondFail.a, t: fCondFail.t, op: fCondFail.op, v: fCondFail.v } : { ...fCondFail, then: { a: fCondFail.a, t: fCondFail.t, op: 'eq', v: 0 }, holdSec: 0 }); sfx.hover(); }} title="Двухфазное условие поражения: сначала «было», затем «стало» (стандарт ретро-ачивок)">
                                {fCondFail.then ? '− Двухфазное' : '+ Двухфазное (было → стало)'}
                              </GhostBtn>
                              <span className="text-[10px] text-faint">стандарт ретро-ачивок: СНАЧАЛА «было», ПОТОМ «стало»</span>
                              {/* v0.198: ЗАПОМНИТЬ ВЫПОЛНЕНИЕ (латч) — у поражения важно для цепочек И:
                                  «событие А случилось в один момент, Б в другой» — оба запомнятся */}
                              <label className="flex items-center gap-1 tick-label text-[10px] text-faint cursor-pointer" title="ЗАПОМНИТЬ выполнение: однажды выполнившись (продержавшись нужные секунды), условие поражения считается выполненным ДО КОНЦА задания, даже если значение потом изменилось. Сброс — при перезапуске задания или ядра">
                                <input type="checkbox" checked={!!fCondFail.latch} onChange={(e) => setFCondFail({ ...fCondFail, latch: e.target.checked })} /> запомнить выполнение
                              </label>
                            </div>
                            {fCondFail.then && (
                              <div className="space-y-1.5 border-2 border-[rgba(255,93,115,0.45)] px-2 py-2">
                                <div className="text-[10.5px] text-paper leading-tight">
                                  <span className="font-pixel">БЫЛО:</span> пока это не выполнится ни разу, «стало» НЕ засчитывается (арминг).
                                  <br /><span className="font-pixel">СТАЛО:</span> поражение после «было», когда это выполнится{fCondFail.holdSec ? ` и продержится ${fCondFail.holdSec} с` : ''}.
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[10px] text-faint font-pixel">СТАЛО:</span>
                                  <select className="field-in px-2 py-1 text-[10px]" value={fCondFail.then.t} onChange={(e) => setFCondFail({ ...fCondFail, then: { ...fCondFail.then!, t: e.target.value as CodeType } })} title="Тип значения фазы 2">
                                    {(Object.keys(CODE_TYPE_LABEL) as CodeType[]).map((k) => <option key={k} value={k}>{CODE_TYPE_LABEL[k]}</option>)}
                                  </select>
                                  <select className="field-in px-2 py-1 text-[10px]" value={fCondFail.then.op} onChange={(e) => setFCondFail({ ...fCondFail, then: { ...fCondFail.then!, op: e.target.value as CodeOp } })} title="Оператор фазы 2">
                                    {(Object.keys(OP_LABEL) as CodeOp[]).map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                                  </select>
                                  <input className="field-in w-24 px-2 py-1 text-[11px]" value={String(fCondFail.then.v)} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) setFCondFail({ ...fCondFail, then: { ...fCondFail.then!, v: n } }); }} title="Значение фазы 2 «стало»" />
                                  <input className="field-in w-28 px-2 py-1 text-[11px] font-mono" value={hex8(fCondFail.then.a)} onChange={(e) => { const n = parseHex(e.target.value); if (n !== null) setFCondFail({ ...fCondFail, then: { ...fCondFail.then!, a: n } }); }} title="Адрес фазы 2 (hex) — может совпадать с фазой 1" />
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[10px] text-faint font-pixel">ДЕРЖАТЬ:</span>
                                  <input type="number" min={0} max={60} step={0.5} className="field-in w-16 px-2 py-1 text-[11px]" value={String(fCondFail.holdSec ?? 0)} onChange={(e) => { const n = Number(e.target.value); setFCondFail({ ...fCondFail, holdSec: Number.isFinite(n) && n > 0 ? Math.min(60, Math.round(n * 2) / 2) : 0 }); }} title="Сколько секунд «стало» должно продержаться подряд (0 = сразу, ~1 с)" />
                                  <span className="text-[10px] text-faint">секунд, сколько «стало» должно продержаться (0 = сразу, ~1 с)</span>
                                </div>
                              </div>
                            )}
                            <p className="text-[10px] text-faint leading-tight">Поражение приоритетнее зачёта: если оба условия совпали разом — задание провалено. Адрес привязан к ЭТОМУ файлу рома — другой дамп может не совпасть.</p>
                          </div>
                        )}
                        {/* v0.197/v0.198: ДОПОЛНИТЕЛЬНЫЕ УСЛОВИЯ ПОРАЖЕНИЯ — «+ Условие поражения» / «+ Спрайт (OAM)».
                            ЦЕПОЧКА слева направо: основной код «И/ИЛИ» усл.1 «И/ИЛИ» усл.2 …
                            (по умолчанию ИЛИ — любое срабатывает и проваливает задание; переключатель
                            ставит И — «обе пакости случились»); «запомнить» — латч: однажды
                            выполнившись, условие держится до конца задания. */}
                        <div className="space-y-1.5 pt-1 border-t border-[rgba(255,93,115,0.25)]">
                          {fCondFailX.map((e, i) => (
                            <div key={i} className="space-y-1 border border-[rgba(255,93,115,0.35)] px-2 py-1.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[10px] font-pixel text-coral uppercase shrink-0">условие поражения #{i + 1}</span>
                                {i > 0 || !!fCondFail ? (
                                  <GhostBtn small
                                    onClick={() => setFCondFailX(fCondFailX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, join: ((x.cond.join ?? 'or') === 'and' ? 'or' : 'and') as 'and' | 'or' } } : x)))}
                                    title="Как соединять С ПРЕДЫДУЩИМ результатом цепочки: ИЛИ — провалит задание уже это условие (любое из); И — провал только когда случатся И предыдущие, И это. У первого условия при пустом «Поражении по коду» переключатель не действует (оно начинает цепочку)"
                                  >
                                    {(e.cond?.join ?? 'or') === 'or' ? 'ИЛИ' : 'И'}
                                  </GhostBtn>
                                ) : null}
                                <input
                                  className="field-in flex-1 min-w-[160px] px-2 py-1 text-[11px] font-mono"
                                  placeholder="RPC1:001AB2C8:u8:gt:0"
                                  value={e.raw}
                                  onChange={(ev) => setFCondFailX(fCondFailX.map((x, j) => (j === i ? { ...x, raw: ev.target.value, err: '' } : x)))}
                                  onKeyDown={(ev) => { if (ev.key === 'Enter') { const c = parseCond(e.raw); setFCondFailX(fCondFailX.map((x, j) => (j === i ? { ...x, cond: c ? { ...c, join: e.cond?.join, latch: e.cond?.latch, label: e.cond?.label } : c, err: c ? '' : 'Не разобрать — нужен код вида RPC1:001AB2C8:u8:eq:3' } : x))); } }}
                                />
                                {/* v0.205: ЗНАК СРАВНЕНИЯ в доп. условии поражения — как у победы */}
                                {e.cond && e.cond.op !== 'oam' && e.cond.op !== 'bg' && (
                                  <select className="field-in px-1.5 py-1 text-[10px]" value={e.cond.op}
                                    onChange={(ev) => { const op = ev.target.value as CodeOp; setFCondFailX(fCondFailX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, op }, raw: formatCond({ ...x.cond, op }) } : x))); }}
                                    title="Знак сравнения: = равно, ≠ не равно, > больше, < меньше, ≥ не меньше, ≤ не больше. Сравнивается значение по адресу из кода строки; выбор переписывает код условия прямо в строке">
                                    {(Object.keys(OP_LABEL) as CodeOp[]).filter((k) => k !== 'oam' && k !== 'bg').map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                                  </select>
                                )}
                                <GhostBtn small onClick={() => { const c = parseCond(e.raw); setFCondFailX(fCondFailX.map((x, j) => (j === i ? { ...x, cond: c ? { ...c, join: e.cond?.join, latch: e.cond?.latch, label: e.cond?.label } : c, err: c ? '' : 'Не разобрать — нужен код вида RPC1:001AB2C8:u8:eq:3' } : x))); if (c) sfx.hover(); }} title="Разобрать код условия (переключатель И/ИЛИ, галочка «запомнить» и подпись для истории сохраняются)">Разобрать</GhostBtn>
                                <label className="flex items-center gap-1 tick-label text-[10px] text-faint cursor-pointer" title="ЗАПОМНИТЬ выполнение этого условия: однажды выполнившись — считается до конца задания (сброс при перезапуске задания)">
                                  <input type="checkbox" checked={!!e.cond?.latch} onChange={(ev) => setFCondFailX(fCondFailX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, latch: ev.target.checked } } : x)))} /> запомнить
                                </label>
                                <GhostBtn small onClick={() => setFCondFailX(fCondFailX.filter((_, j) => j !== i))} title="Убрать это условие поражения">{Ic.cross(11)}</GhostBtn>
                              </div>
                              {/* v0.202: подпись для истории — у каждого условия своя («потерял жизнь», «не туда зашёл») */}
                              {e.cond && (
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[10px] text-faint font-pixel shrink-0">в истории:</span>
                                  <input className="field-in flex-1 min-w-[220px] px-2 py-0.5 text-[11px]" placeholder="потерял жизнь" value={e.cond.label ?? ''}
                                    onChange={(ev) => setFCondFailX(fCondFailX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, label: ev.target.value || undefined } } : x)))}
                                    title="Подпись для ИСТОРИИ партии: когда это условие провалит задание, в логе будет «…ПОРАЖЕНИЕ ПО КОДУ 🤖: из-за того, что <подпись>» (берётся подпись сработавшего условия)" />
                                </div>
                              )}
                              {/* v0.198/204/206: поля oam/bg у поражения — как у победы (узор скрывает «тайл», без узора — предупреждение) */}
                              {(e.cond?.op === 'oam' || e.cond?.op === 'bg') && (
                                <div className="space-y-1">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-[10px] text-faint font-pixel">{e.cond.op === 'bg' ? '🖼 BG-nametable:' : '👾 OAM-страница:'}</span>
                                    <input className="field-in w-24 px-1.5 py-0.5 text-[11px] font-mono" value={hex8(e.cond.a)}
                                      onChange={(ev) => { const n = parseHex(ev.target.value); if (n !== null) setFCondFailX(fCondFailX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, a: n }, raw: formatCond({ ...x.cond, a: n }) } : x))); }}
                                      title="Начало OAM-таблицы (64 спрайта × 4 байта) В ПАМЯТИ ЯДРА — его находит сканер «👾 Спрайты» в CodeSearch" />
                                    {e.cond.spots && e.cond.spots.length ? (
                                      <span className="text-[10px] text-teal" title="Условие собрано УЗОРОМ в CodeSearch: каждая клетка = свой тайл на своём месте (в коде «тайл@клетка» через «+»). Поле «тайл» скрыто — узор правится в CodeSearch или прямо в коде">узор: {e.cond.spots.length} клеток — каждая на своём месте</span>
                                    ) : (
                                      <>
                                        <span className="text-[10px] text-faint">тайл:</span>
                                        <input type="number" min={0} max={255} className="field-in w-16 px-1.5 py-0.5 text-[11px]" value={String(e.cond.v)}
                                          onChange={(ev) => { const n = Math.max(0, Math.min(255, Math.floor(Number(ev.target.value) || 0))); setFCondFailX(fCondFailX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, v: n, tiles: undefined }, raw: formatCond({ ...x.cond, v: n, tiles: undefined }) } : x))); }}
                                          title={e.cond.op === 'bg' ? 'Номер тайла фона (0–255) — из клетки сканера «🖼 Фон»; правка руками оставляет ОДИН тайл' : 'Номер тайла спрайта (0–255) — из списка сканера «👾 Спрайты»; правка руками оставляет ОДИН тайл (мультивыбор задаётся кликами в CodeSearch)'} />
                                      </>
                                    )}
                                    {e.cond.tiles && e.cond.tiles.length > 1 && <span className="text-[10px] text-faint" title="Условие собрано мультивыбором в CodeSearch: засчитается, когда ХОТЬ ОДИН из тайлов виден">в коде список: {e.cond.tiles.join('/')}</span>}
                                    <span className="text-[10px] text-faint">виден подряд, с:</span>
                                    <input type="number" min={0} max={60} className="field-in w-14 px-1.5 py-0.5 text-[11px]" value={String(e.cond.holdSec ?? 0)}
                                      onChange={(ev) => { const n = Math.max(0, Math.min(60, Math.round(Number(ev.target.value) || 0))); setFCondFailX(fCondFailX.map((x, j) => (j === i && x.cond ? { ...x, cond: { ...x.cond, holdSec: n }, raw: formatCond({ ...x.cond, holdSec: n }) } : x))); }}
                                      title="Сколько секунд тайл должен быть на экране подряд (0 = ~1 с, два опроса)" />
                                  </div>
                                  {e.cond.op === 'bg' && !(e.cond.spots && e.cond.spots.length) && (
                                    <p className="text-[10.5px] text-coral leading-tight">⚠ сейчас «тайл где угодно»: провалит задание на ЛЮБОМ экране, где этот тайл встречается (пустой фон есть везде). Сними УЗОР в CodeSearch («🖼 Фон»: обведи нужный рисунок рамкой или кликни клетки) — тогда «каждая клетка = свой тайл на своём месте», и сработает только на своём рисунке.</p>
                                  )}
                                </div>
                              )}
                              {e.err && <p className="text-[10.5px] text-coral">{e.err}</p>}
                              {e.cond && <p className="text-[10.5px] text-coral leading-tight">{(e.cond.join ?? 'or') === 'and' ? 'Обязательное для провала (И): задание ПРОВАЛИТСЯ, только когда случатся и предыдущие условия, и это' : 'Запрет (ИЛИ) — задание ПРОВАЛИТСЯ, как только это выполнится'}: {memCondText(e.cond)}.</p>}
                            </div>
                          ))}
                          <div className="flex items-center gap-2 flex-wrap">
                            <GhostBtn small onClick={() => { setFCondFailX([...fCondFailX, { cond: null, raw: '', err: '' }]); sfx.hover(); }} title="Добавить ещё одно условие поражения — переключатель И/ИЛИ у каждого (по умолчанию ИЛИ: любое срабатывает)">+ Условие поражения</GhostBtn>
                            <GhostBtn small onClick={() => { setFCondFailX([...fCondFailX, { cond: { a: 0x200, t: 'u8', op: 'oam', v: 0, holdSec: 0 }, raw: formatCond({ a: 0x200, t: 'u8', op: 'oam', v: 0, holdSec: 0 }), err: '' }]); sfx.hover(); }} title="Добавить условие «СПРАЙТ НА ЭКРАНЕ» (OAM NES): тайл виден на экране — провал. Адрес OAM-таблицы и номер тайла находит сканер «👾 Спрайты» в CodeSearch (после вставки поправьте поля ниже)">+ Спрайт на экране (OAM)</GhostBtn>
                            <GhostBtn small onClick={() => { setFCondFailX([...fCondFailX, { cond: { a: 0x800, t: 'u8', op: 'bg', v: 0, holdSec: 0 }, raw: formatCond({ a: 0x800, t: 'u8', op: 'bg', v: 0, holdSec: 0 }), err: '' }]); sfx.hover(); }} title="Добавить условие «ТАЙЛ ФОНА» (nametable NES, v0.204): тайл в клетке карты 32×30 — провал. ВНИМАНИЕ (v0.206): шаблон без узора = «тайл где угодно» — провалит на любом экране. Лучше сними УЗОР в CodeSearch («🖼 Фон», обведи рисунок) и вставь его код «тайл@клетка+…»; адрес nametable подставится сам">+ Таил фона (BG)</GhostBtn>
                            <span className="text-[10px] text-faint">цепочка: (основной код И/ИЛИ усл.1) И/ИЛИ усл.2 … — переключатель у каждого; «запомнить» держит случившееся до конца задания</span>
                          </div>
                        </div>
                      </div>
                    </Field>
                    {/* v0.71: предупреждение — одно и то же условие записано и в зачёт, и в поражение */}
                    {codeConflict && fCond && (
                      <p className="text-[10.5px] text-coral leading-tight border-2 border-[rgba(255,93,115,0.5)] px-2 py-1.5">
                        ⚠ Зачёт и поражение — ОДНО И ТО ЖЕ условие ({formatCond(fCond)}): совпадение памяти всегда
                        засчитается поражением (оно проверяется первым), а зачёт по коду не наступит никогда.
                        Измените или уберите одно из двух условий — пока они совпадают, задание сохранить нельзя.
                      </p>
                    )}
                    {/* v0.70: ТОЛЬКО ПО КОДУ — ручные кнопки и голосование отключаются */}
                    <Field label="Только по коду (необязательно)">
                      <div className="space-y-1.5 border-2 border-[rgba(255,207,63,0.4)] px-2 py-2">
                        <label className="flex items-start gap-2 cursor-pointer select-none">
                          <input type="checkbox" checked={fCodeOnly} onChange={(e) => { setFCodeOnly(e.target.checked); sfx.hover(); }} className="mt-0.5" />
                          <span className="text-[11px] text-paper leading-tight">
                            Победа и поражение — <b className="text-gold">ТОЛЬКО по коду</b>, без ручного подтверждения
                          </span>
                        </label>
                        <p className="text-[10px] text-dim leading-tight">
                          Галочка выключает для этой ячейки ручные кнопки и голосование: в челлендже — «Прошёл задание» и «Согласен/Нарушил»,
                          в RUBG/QUEST — «ПОБЕДА» и «ПОРАЖЕНИЕ». Останутся только кодовые условия выше — выполнится код зачёта, задание
                          засчитается само, выполнится код поражения — провалится само. Честно для карт, где игроки не доверяют друг другу.
                          Без галочки (по умолчанию) работают И код, И ручное подтверждение.
                        </p>
                        {fCodeOnly && !fCond && !fCondFail && fCondX.every((e) => !e.cond) && fCondFailX.every((e) => !e.cond) && (
                          <p className="text-[10.5px] text-magma leading-tight">
                            ⚠ Коды не заданы: задание нельзя будет ни выполнить, ни провалить. Вставьте хотя бы один код из CodeSearch — или снимите галочку.
                          </p>
                        )}
                      </div>
                    </Field>
                    <PxBtn className="w-full" disabled={codeConflict} title={codeConflict ? 'Сначала исправьте: зачёт и поражение — одинаковое условие' : undefined} onClick={() => void saveTask()}>{Ic.check(14)} {taskSlot === 0 ? 'Сохранить задание' : `Сохранить вариант ${taskSlot + 1}`}</PxBtn>
                    {taskSlot > 0 && cell.taskVariants?.[taskSlot - 1] && (
                      <PxBtn color="coral" className="w-full" onClick={() => void clearVariant()}>{Ic.trash(14)} Убрать вариант {taskSlot + 1} с ячейки</PxBtn>
                    )}
                    {taskSlot === 0 && cell.task && (
                      <div className="text-[11px] text-teal">Сейчас: «{cell.task.title}» · {romName(cell.task.romId)}{cell.task.code ? ' · зачёт по коду ✓' : ''}{cell.task.codeFail ? ' · поражение по коду ✓' : ''}{cell.task.codeOnly ? ' · только по коду ✓' : ''}{(cell.taskVariants ?? []).some((v) => v) ? ' · есть варианты для СПРИНТЕРА' : ''}</div>
                    )}
                    {taskSlot > 0 && (cell.taskVariants?.[taskSlot - 1] ? (
                      <div className="text-[11px] text-teal">Вариант {taskSlot + 1}: «{cell.taskVariants![taskSlot - 1]!.title}» · {romName(cell.taskVariants![taskSlot - 1]!.romId)}{cell.taskVariants![taskSlot - 1]!.code ? ' · зачёт по коду ✓' : ''}</div>
                    ) : (
                      <div className="text-[11px] text-dim">Вариант {taskSlot + 1} пуст — заполните форму и сохраните.</div>
                    ))}
                  </div>
                </Panel>
              ) : cell.type === 'rest' ? (
                <Panel title="Передышка" icon={Ic.dice(16)} accent="var(--color-dim)">
                  <div className="p-3 space-y-2">
                    <p className="text-[12px] text-dim leading-relaxed">
                      Пустая ячейка: игрок, вставший сюда, просто отдыхает — задание не запускается, карточка не выпадает,
                      ход переходит дальше. Удобно ставить «перекур» между делами и цеплять с неё стрелки «ПЕРЕХОД» в редакторе карт.
                    </p>
                  </div>
                </Panel>
              ) : (
                <Panel
                  title={`Колода «${cell.type === 'bonus' ? 'Бонусы' : 'Ловушки'}» · ${deck.length}`}
                  icon={cell.type === 'bonus' ? Ic.star(16) : Ic.skull(16)}
                  accent={cell.type === 'bonus' ? 'var(--color-teal)' : 'var(--color-coral)'}
                >
                  <div className="p-3 space-y-2">
                    {deck.map((c) => (
                      <div key={c.id} className="flex items-center gap-2 border-2 border-edge bg-[rgba(0,0,0,0.25)] px-2.5 py-2">
                        {c.imageId
                          ? <CardThumb id={c.imageId} />
                          : <img src={cardArt(c.kind === 'joy' ? 'bonus' : c.kind, c.name)} alt="" className="w-11 h-8 object-cover border border-edge" />}
                        <div className="min-w-0 flex-1">
                          <div className="font-display text-[11px] uppercase text-paper truncate">{c.name}</div>
                          <div className="text-[10px] text-dim leading-tight">{effectLabel(c.effect)}</div>
                        </div>
                        <HoldDeleteButton
                          onFire={() => void delCard(c.id)}
                          label={`карточку «${c.name}»`}
                          ariaLabel="Удалить карточку"
                          title="Удалить карточку"
                          className="text-faint hover:text-coral cursor-pointer shrink-0"
                        >{Ic.trash(14)}</HoldDeleteButton>
                      </div>
                    ))}
                    {deck.length === 0 && (
                      <p className="text-[11px] text-dim">Колода пуста. Пока в ней нет карточек, ячейка «{cell.type === 'bonus' ? 'Бонус' : 'Ловушка'}» не сработает — а завершить карту с пустой колодой нельзя.</p>
                    )}
                    {cell.type === 'bonus' && (
                      <div className="border-t-2 border-edge pt-3 space-y-2">
                        <div className="tick-label text-magma">😈 Пакости — выпадают как бонус и кладутся в инвентарь игрока</div>
                        <p className="text-[10.5px] text-dim leading-tight">Отметьте нужные — они попадут в колоду шансов. Выпавшую пакость игрок потратит на своё задание (усложнит его для следующего) или продаст.</p>
                        <div className="grid gap-1 max-h-[240px] overflow-y-auto pr-1">
                          {CHAOS_LIST.map((c) => {
                            const inDeck = deck.some((x) => x.chaos === c.kind);
                            return (
                              <button
                                key={c.kind}
                                onClick={() => void toggleChaosCard(c.kind)}
                                className={`text-left px-2.5 py-1.5 border-2 transition-colors cursor-pointer text-[11px] ${inDeck ? 'border-magma bg-magma/10 text-paper' : 'border-edge bg-panel text-dim hover:border-edge2'}`}
                                title={c.desc}
                              >
                                <span className={inDeck ? 'text-magma' : 'text-faint'}>{inDeck ? '✔' : '＋'}</span> {c.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="border-t-2 border-edge pt-3 space-y-2.5">
                      <div className="tick-label text-gold">Новая карточка</div>
                      <Field label="Эффект">
                        <select className="field-in w-full px-2 py-2 text-[12px]" value={effSel} onChange={(e) => {
                          const t = e.target.value as EffectType;
                          setCType(t);
                          const meta = EFFECTS.find((x) => x.key === t)!;
                          setCValue(meta.def || 1);
                        }}>
                          {effList.map((ef) => <option key={ef.key} value={ef.key}>{ef.label}</option>)}
                        </select>
                      </Field>
                      {cell.type === 'trap' && (
                        <p className="text-[10px] text-faint leading-tight">Перемещения (сдвиг на N, телепорт на №N, «не туда») убраны из ловушек — рисуйте их стрелками «ПЕРЕХОД» в редакторе карт.</p>
                      )}
                      {EFFECTS.find((x) => x.key === effSel)?.hasValue && (
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-dim">{EFFECTS.find((x) => x.key === effSel)?.unit}</span>
                          <Stepper value={cValue} onChange={setCValue} min={-20} max={60} />
                        </div>
                      )}
                      {EFFECTS.find((x) => x.key === effSel)?.hasTarget && (
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-dim">Номер игрока</span>
                          <Stepper value={cTarget} onChange={setCTarget} min={1} max={4} suffix=" иг." />
                        </div>
                      )}
                      <Field label="Название карточки">
                        <input className="field-in w-full px-3 py-2 text-sm" placeholder="Отпуск на Гавайях" value={cName} onChange={(e) => setCName(e.target.value)} />
                      </Field>
                      <Field label="Описание (необязательно)">
                        <input className="field-in w-full px-3 py-2 text-sm" value={cDesc} onChange={(e) => setCDesc(e.target.value)} />
                      </Field>
                      <Field label="Картинка карточки (необязательно)">
                        <div className="flex items-center gap-2">
                          <ImgPickBtn onFiles={(files) => void onImg(setCImg)(files)} />
                          {cImg && <img src={cImg} alt="" className="h-10 w-14 object-cover border-2 border-edge" />}
                        </div>
                      </Field>
                      <PxBtn color={cell.type === 'bonus' ? 'teal' : 'coral'} className="w-full" onClick={() => void addCard()}>{Ic.check(14)} Добавить в колоду</PxBtn>
                    </div>
                  </div>
                </Panel>
              )}

              <Panel title="Проверка карты" icon={Ic.check(16)} accent={issues.length ? 'var(--color-coral)' : 'var(--color-teal)'}>
                <div className="p-3 space-y-1.5 text-[11px]">
                  {issues.map((s, i) => <div key={i} className="text-coral">✖ {s}</div>)}
                  {warns.map((s, i) => <div key={i} className="text-magma">▲ {s}</div>)}
                  {!issues.length && !warns.length && <div className="text-teal">✔ Всё в порядке — карту можно завершать</div>}
                  {!issues.length && warns.length > 0 && <div className="text-teal">✔ Завершение доступно</div>}
                </div>
              </Panel>
            </>
          )}
        </div>
      {/* v0.61: развёрнутый список картинок папки ромов — отдельное окно (слайдер размера + прокрутка колёсиком) */}
      {expandRomFolder && (
        <RomPicsModal
          title={expandRomFolder}
          roms={romsIn(expandRomFolder)}
          selectedId={fRom}
          onClose={() => setExpandRomFolder(null)}
          onPick={(r) => { pickRom(r); setExpandRomFolder(null); }}
          onCover={(r, file) => void setRomCoverFor(r, file)}
          onCrop={(r, file) => setRomCropJob({ rom: r, file })}
          onRemoveCover={(r) => void clearRomCoverFor(r)}
        />
      )}
      {/* v0.62→v0.63: НОЖНИЦЫ — окно вырезания картриджа ТОМ ЖЕ вырезателем, что режет тайлы в редакторе карт */}
      {romCropJob && (
        <CartCutModal
          rom={romCropJob.rom}
          file={romCropJob.file}
          onClose={() => setRomCropJob(null)}
          onSave={(url) => { void applyRomCover(romCropJob.rom, url); setRomCropJob(null); }}
        />
      )}
      {/* v0.112: панель «💰 Донаты» — та же, что у хоста в партии: батник + пул галочками + шпаргалка по ЭТОЙ карте */}
      {bogOpen && <BogachPanel editorMap={map} onClose={() => setBogOpen(false)} />}
      {/* v0.122: окно базы кодов — список с номерами (КОД_ПОБЕДЫ/КОД_ПОРАЖЕНИЯ доната), поиск, правка названий */}
      {codesOpen && (
        <CodesBaseModal
          onClose={() => setCodesOpen(false)}
          onPick={(codeStr, which) => {
            const c = parseCond(codeStr);
            if (!c) { toast('Не разобрать код из базы — пересобери его через CodeSearch', 'err'); return; }
            if (which === 'win') { setFCond(c); setCodeIn(codeStr); setCodeErr(''); }
            else { setFCondFail(c); setCodeFailIn(codeStr); setCodeFailErr(''); }
            sfx.hover();
            toast(which === 'win' ? 'Код вставлен в «Зачёт по коду» — не забудь сохранить задание' : 'Код вставлен в «Поражение по коду» — не забудь сохранить задание', 'ok');
          }}
        />
      )}
      {/* v0.144: БОЛЬШОЙ ПРОСМОТР обложки картриджа — клик по бейджу рома (панель «Ромы» или форма задания) */}
      {coverView && <CartCoverModal rom={coverView} onClose={() => setCoverView(null)} />}
      </div>
    </div>
  );
}

function CardThumb({ id }: { id: string }) {
  const url = useBlobImageUrl(id);
  return url ? <img src={url} alt="" className="w-11 h-8 object-cover border border-edge" /> : <span className="w-11 h-8 bg-panel inline-block border border-edge" />;
}

import { useEffect as useEff2, useState as useSt2 } from 'react';
function useBlobImageUrl(id: string): string | null {
  const [u, setU] = useSt2<string | null>(null);
  useEff2(() => {
    let on = true;
    idbGet<string>('blobs', id).then((v) => { if (on) setU(v ?? null); });
    return () => { on = false; };
  }, [id]);
  return u;
}

/* ================= v0.122: БАЗА КОДОВ УСЛОВИЙ (окно «Коды») =================
   Код условия (RPC1:…) копируется в CodeSearch — и сразу попадает в базу с
   порядковым номером. Здесь список: поиск по словам, правка названия игры и
   подписи «за что отвечает», копирование, вставка прямо в «Зачёт/Поражение
   по коду». Номер строки = КОД_ПОБЕДЫ/КОД_ПОРАЖЕНИЯ в донате зрителя:
   «донат режим ЯЧЕЙКА РОМ СЕЙВ ПАКОСТЬ КОД_ПОБЕДЫ КОД_ПОРАЖЕНИЯ». */
function CodesBtn({ onClick }: { onClick: () => void }) {
  const n = loadCodes().length;
  return (
    <button
      onClick={() => { sfx.click(); onClick(); }}
      title="База кодов условий (CodeSearch): порядковые номера для донатов «… ПАКОСТЬ КОД_ПОБЕДЫ КОД_ПОРАЖЕНИЯ» — поиск по словам, правка названий"
      className="tick-label text-gold hover:text-paper transition-colors cursor-pointer whitespace-nowrap shrink-0"
    >
      📋 Коды{n > 0 ? ` · ${n}` : ''}
    </button>
  );
}

function CodesBaseModal({ onClose, onPick }: {
  onClose: () => void;
  onPick?: (code: string, which: 'win' | 'fail') => void; // вставить код в поле задания
}) {
  const toast = useApp((s) => s.toast);
  const [list, setList] = useState<BogachCode[]>(() => loadCodes());
  const [q, setQ] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [editGame, setEditGame] = useState('');
  const [editNote, setEditNote] = useState('');
  const [delArm, setDelArm] = useState<string | null>(null); // удаление в два клика

  const commit = (next: BogachCode[]) => { setList(next); saveCodes(next); };

  const filtered = useMemo(() => {
    const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return list;
    return list.filter((x, i) => {
      const hay = `${i + 1} ${x.game} ${x.plat} ${x.note} ${x.code}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    });
  }, [list, q]);

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast('Код условия скопирован — вставьте в «Зачёт по коду» или «Поражение по коду»', 'ok');
      sfx.click();
    } catch {
      toast('Браузер не дал скопировать сам — выделите код и скопируйте вручную', 'err');
    }
  };

  return (
    <Modal title="База кодов условий — номера для донатов" icon="📋" w="max-w-3xl" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-[11px] text-dim leading-tight">
          Код попадает сюда автоматически при копировании в CodeSearch («Скопировать код условия»).
          <b className="text-paper"> Номер строки</b> — то самое число, которое донатер пишет в донате после пакости:
          «донат режим <span className="font-mono text-gold">ЯЧЕЙКА РОМ СЕЙВ ПАКОСТЬ КОД_ПОБЕДЫ КОД_ПОРАЖЕНИЯ</span>».
          Задание ячейки получит эти условия победы/поражения — эмулятор зачтёт сам.
        </p>
        <div className="flex items-center gap-2">
          <input
            className="field-in flex-1 px-2 py-1.5 text-[11px]"
            placeholder="Поиск по словам: игра, платформа, подпись, номер, сам код…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <span className="tick-label text-faint whitespace-nowrap">{filtered.length} из {list.length}</span>
        </div>
        {list.length === 0 && (
          <p className="text-[11px] text-faint border-2 border-edge px-2 py-3 leading-tight">
            База пуста. Запустите ром в «Запуске эмулятора», откройте CodeSearch, соберите условие
            и нажмите «Скопировать код условия» — код сам появится здесь с номером, платформой и названием игры.
          </p>
        )}
        <div className="space-y-1.5">
          {filtered.map((x) => {
            const num = list.indexOf(x) + 1;
            const editing = editId === x.id;
            return (
              <div key={x.id} className="border-2 border-edge bg-panel px-2 py-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-pixel text-gold text-[13px] shrink-0 w-9 text-right" title="Порядковый номер кода">№{num}</span>
                  <span className="text-[11px] text-paper font-display uppercase truncate max-w-[45%]" title={x.game}>{x.game || 'Без названия'}</span>
                  <span className="tick-label text-faint shrink-0">{x.plat}</span>
                  {x.note && <span className="text-[10.5px] text-dim truncate flex-1 min-w-[80px]" title={x.note}>{x.note}</span>}
                  <div className="ml-auto flex items-center gap-1 shrink-0">
                    {onPick && (
                      <>
                        <GhostBtn small onClick={() => onPick(x.code, 'win')} title="Вставить этот код в поле «Зачёт по коду» текущего задания">→ зачёт</GhostBtn>
                        <GhostBtn small onClick={() => onPick(x.code, 'fail')} title="Вставить этот код в поле «Поражение по коду» текущего задания">→ поражение</GhostBtn>
                      </>
                    )}
                    <GhostBtn small onClick={() => void copyCode(x.code)} title="Скопировать код условия">⧉</GhostBtn>
                    <GhostBtn small onClick={() => { if (editing) { setEditId(null); } else { setEditId(x.id); setEditGame(x.game); setEditNote(x.note); } sfx.click(); }} title="Править название и подпись">{editing ? '✕' : '✎'}</GhostBtn>
                    <GhostBtn
                      small
                      onClick={() => {
                        if (delArm !== x.id) { setDelArm(x.id); sfx.click(); return; }
                        commit(list.filter((y) => y.id !== x.id));
                        setDelArm(null);
                        sfx.fail();
                        toast('Код удалён из базы — номера кодов ниже сдвинулись на единицу, шпаргалку стоит перегенерировать', 'err');
                      }}
                      title={delArm === x.id ? 'Ещё раз — удалить код из базы' : 'Убрать код из базы (два клика)'}
                    >
                      {delArm === x.id ? <span className="text-coral">точно?</span> : '🗑'}
                    </GhostBtn>
                  </div>
                </div>
                <div className="text-[10.5px] text-teal font-mono break-all mt-1">{x.code}</div>
                {editing && (
                  <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                    <input className="field-in flex-1 min-w-[140px] px-2 py-1 text-[11px]" value={editGame} placeholder="Название игры" onChange={(e) => setEditGame(e.target.value)} />
                    <input className="field-in flex-1 min-w-[140px] px-2 py-1 text-[11px]" value={editNote} placeholder="За что отвечает: «купить карту»…" onChange={(e) => setEditNote(e.target.value)} />
                    <GhostBtn
                      small
                      onClick={() => { commit(list.map((y) => (y.id === x.id ? { ...y, game: editGame.trim() || 'Без названия', note: editNote.trim() } : y))); setEditId(null); sfx.coin(); }}
                      title="Сохранить название и подпись"
                    >
                      ✔
                    </GhostBtn>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {list.length > 0 && (
          <p className="text-[10px] text-faint leading-tight">
            Номер кода = его позиция в списке. Удалите код — номера ниже сдвинутся, и уже опубликованная
            шпаргалка «покажет» не те коды: как и с пулом донатов, после публикации шпаргалки порядок не меняют.
            Названия и подписи правятся свободно — в шпаргалку едет актуальный текст.
          </p>
        )}
      </div>
    </Modal>
  );
}
