import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useApp } from './store';
import { GhostBtn, Ic, PxBtn } from './ui';
import { sfx } from './sound';
import type { SegaApi } from './SegaBox';
import type { CodeOp, CodeType, MemCond } from './types';
import { addCode } from './bogach'; // v0.122: скопированный код сразу уезжает в базу кодов
import {
  CODE_TYPE_LABEL, OP_LABEL, SCAN_CAP, formatCond, hex8, parseCond, parseHex, readAt, runScan, typeSize, writeAt,
  byteDecodes, digitCandidates,
  type FilterKind, type ScanState,
} from './memcode';

/* ---------- v0.68/v0.69 CODESEARCH — окно поиска по памяти эмулятора ----------
   Открывается кнопкой CodeSearch в «Запуске эмулятора» поверх работающей игры.
   Игра продолжает крутиться: ищете значение → меняете его в игре → фильтруете
   список — ровно как в ArtMoney. Найденный адрес можно править (проверка),
   заморозить и превратить в УСЛОВИЕ ЗАДАНИЯ (код RPC1:…), которое вставляется
   в редакторе заданий — задание тогда зачитывается само, по памяти.
   v0.69: (1) КНОПКА «СВЕРНУТЬ» — окно сворачивается в маленькую плашку в углу,
   весь поиск (состояние, результаты, заморозка) ЖИВЁТ: играйте в игру спокойно
   и разверните обратно — продолжите с того же места; закрытие при активном
   поиске — двухшаговое (случайный клик крестик не сработает).
   (2) ПОСЛЕДОВАТЕЛЬНОСТИ: 2–4 значения через пробел — ищем места, где они лежат
   в памяти ПОДРЯД (HP и максимум рядом — как в ArtMoney у «пользовательского типа»).
   v0.72: (1) ПЕРЕВОДЧИК ЦИФР ПОЧИНЕН — раньше клик по кандидату всегда запускал
   «первый поиск заново» и вдобавок искал СТАРОЕ содержимое строки значения
   (setVal не меняет val в текущем замыкании) — теперь значение передаётся явно,
   а при идущем поиске кандидат фильтрует СРЕДИ НАЙДЕННЫХ, не сбрасывая сессию.
   (2) СТЕНА КОДА — «📌 ЗАКРЕПИТЬ ПОД ИГРОЙ»: дамп уезжает в панель ВНИЗУ экрана
   и живёт поверх страницы эмулятора, пока окно свёрнуто, — изменения байт видно
   прямо во время игры; «⇱ Вернуть в окно» возвращает дамп в CodeSearch. */

const ROWS = 100;          // сколько адресов-кандидатов показываем (живые значения)
const WALL_ROWS = 24;      // строк по 16 байт в «стене кода»
const FREEZE_MS = 250;     // период подкормки замороженных значений
const VALS_MS = 800;       // период обновления значений в списке
const WALL_MS = 650;       // период обновления стены

type Row = { a: number; v: number[] };
type WallView = { cur: Uint8Array; prev: Uint8Array | null; off: number };

const OPS: CodeOp[] = ['eq', 'ne', 'gt', 'lt', 'ge', 'le'];
const MAX_SEQ = 4; // максимум значений в последовательности

/** Строка ввода → список значений последовательности: «3 45» → [3, 45] («3,45; 12» тоже можно). */
const parseVals = (s: string): number[] => {
  const parts = s.trim().split(/[\s,;]+/).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isFinite(n)) return [];
    out.push(n);
  }
  return out;
};

export default function CodeSearchModal({ getApi, romName, plat, onClose }: {
  getApi: () => SegaApi | null;
  romName: string;
  plat?: string; // v0.122: платформа для базы кодов (NES/SEGA) — подпись у номера
  onClose: () => void;
}) {
  const toast = useApp((s) => s.toast);
  const [t, setT] = useState<CodeType>('u8');
  const [val, setVal] = useState('3');
  const [fKind, setFKind] = useState<FilterKind>('exact');
  const [fVal, setFVal] = useState('2');
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<{ d: number; n: number } | null>(null);
  const [res, setRes] = useState<{ count: number; overflow: boolean; unknown: boolean } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [editAddr, setEditAddr] = useState<number | null>(null);
  /* v0.197: выбранная ПОЗИЦИЯ в цепочке (0 — первая цифра, 1 — вторая…): клик по цифре
     в строке результатов выбирает её — ✏ правит, ❄ морозит, 🎯 делает условием задания
     ИМЕННО её адрес (адрес позиции = адрес начала + позиция × размер типа) */
  const [editPos, setEditPos] = useState(0);
  const [posSel, setPosSel] = useState<Record<number, number>>({});
  const [editVal, setEditVal] = useState('');
  const [frozen, setFrozen] = useState<Record<number, number>>({});
  const [condAddr, setCondAddr] = useState<number | null>(null);
  const [condOp, setCondOp] = useState<CodeOp>('eq');
  const [condVal, setCondVal] = useState('');
  /* v0.196: ДВУХФАЗНОЕ УСЛОВИЕ «БЫЛО → СТАЛО» прямо в CodeSearch (заказчик: «лучше добавить
     эту кнопку сразу в codesearch, чтобы сохранённое значение сразу было верным») — кнопка
     как в редакторе заданий; собранный код уезжает в редактор/базу кодов УЖЕ правильным
     двухфазным «фаза1>фаза2>секунд». Фаза 2 — по ТОМУ ЖЕ адресу и ТЕМУ ЖЕ типу, что нашёл
     поиск (типичный случай: HP был > 0 → стал 0); оператор/значение/удержание — свои поля. */
  const [condTwo, setCondTwo] = useState(false);
  const [condThenOp, setCondThenOp] = useState<CodeOp>('eq');
  const [condThenVal, setCondThenVal] = useState('0');
  const [condHold, setCondHold] = useState('0');
  /* ---------- v0.198: СКАНЕР СПРАЙТОВ (OAM NES) — «спрайт на экране» ----------
     Ищет в памяти ядра OAM-таблицы (64 спрайта × 4 байта: Y, тайл, атрибуты, X) и показывает
     живой список тайлов на экране: клик по тайлу делает готовое условие «спрайт на экране»
     (op 'oam') для редактора заданий — чтобы отличать «дошёл до финала» от «убил босса». */
  const [oamOpen, setOamOpen] = useState(false);
  const [oamBusy, setOamBusy] = useState(false);
  const [oamCands, setOamCands] = useState<{ a: number; valid: number; tiles: number; alive: number }[]>([]);
  const [oamPage, setOamPage] = useState<number | null>(null);
  const [oamRows, setOamRows] = useState<{ tile: number; n: number; x: number; y: number }[]>([]);
  const [oamPageIn, setOamPageIn] = useState('');
  const oamPageRef = useRef<number | null>(null);
  /* v0.201: МУЛЬТИВЫБОР СПРАЙТОВ ОДНИМ УСЛОВИЕМ — клик по рамке на картинке (или по тайлу
     в списке) добавляет/убирает тайл из выбора; в «шаге 3» собирается ОДНО условие со
     СПИСКОМ тайлов «…:oam:66+71+80» = ХОТЬ ОДИН из выбранных виден (удобно для «босс»,
     где босс — несколько спрайтов, или «финал», где спрайт мигает двумя картинками). */
  const [oamTiles, setOamTiles] = useState<number[]>([]);
  const oamTilesRef = useRef<number[]>([]);
  /* v0.203: УСЛОВИЕ-РАСПОЛОЖЕНИЕ — протяжка рамкой угол→угол запоминает, какие живые
     спрайты попали в рамку (список точек «тайл@X.Y»), и в «шаге 3» собирается условие
     «ВСЕ на своих местах» («…:oam:222@121.65+230@142.65»). Клик = выбор тайлов
     («хоть один», v0.201), протяжка = расположение; оба режима сбрасываются при
     смене OAM-страницы и заменяют друг друга. */
  const [oamSpots, setOamSpots] = useState<{ tile: number; x: number; y: number }[]>([]);
  const oamSpotsRef = useRef<{ tile: number; x: number; y: number }[]>([]);
  /* v0.199: КЛИК ПО СПРАЙТУ — кадр игры рисуется в панель выбора, поверх — прямоугольники
     спрайтов выбранной OAM-страницы; клик по прямоугольнику = условие «спрайт на экране» */
  const pickCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pickHover, setPickHover] = useState<{ i: number; tile: number; x: number; y: number } | null>(null);
  const pickHoverRef = useRef<number | null>(null);
  /* v0.203: флаги «спрайт реально нарисован на кадре» (заполняются в drawPick, читаются
     в pickHit и при протяжке); рамки на пустых чёрных местах больше не рисуются */
  const pickAliveRef = useRef<boolean[]>(new Array(64).fill(false));
  const dragStartRef = useRef<{ nx: number; ny: number } | null>(null); // протяжка угол→угол
  const dragRectRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const dragMovedRef = useRef(false); // протяжка случилась — click по mouseup не считает кликом
  /* ---------- v0.204: РЕЖИМ СКАНЕРА «👾 СПРАЙТЫ / 🖼 ФОН» ----------
     Фон NES рисуется из nametable: 32×30 клеток по 1 байту (номер тайла, 960 байт).
     Крупные картинки (лицо Мияги и т.п.) — это фон, в 64 спрайта OAM они не помещаются.
     Сканер «🖼 Фон» находит nametable В ПАМЯТИ ЯДРА и валидирует ПО КАДРУ: клетки с
     одинаковым тайлом должны совпадать пикселями. Клик по клетке = условие «тайл в
     клетке» (op 'bg'), протяжка = расположение BG-тайлов (все клетки с их тайлами). */
  const [pickMode, setPickMode] = useState<'oam' | 'bg'>('oam');
  const pickModeRef = useRef<'oam' | 'bg'>('oam');
  pickModeRef.current = pickMode;
  const [bgBusy, setBgBusy] = useState(false);
  const [bgCands, setBgCands] = useState<{ a: number; distinct: number; freq: number; pairs: number; matched: number }[]>([]);
  const [bgPage, setBgPage] = useState<number | null>(null);
  const bgPageRef = useRef<number | null>(null);
  const [bgSpots, setBgSpots] = useState<{ tile: number; x: number; y: number }[]>([]);
  const bgSpotsRef = useRef<{ tile: number; x: number; y: number }[]>([]);
  const [bgHover, setBgHover] = useState<{ cx: number; cy: number; tile: number } | null>(null);
  const bgHoverRef = useRef<{ cx: number; cy: number; tile: number } | null>(null);
  /* v0.204: ПРОГРЕСС СКАНА — фикс зависания: раньше скан гнал всю кучу WASM (сотни МБ)
     без уступок UI, на плотных данных «дешёвый семпл» пропускал ~треть окон на дорогую
     полную проверку. Теперь: ворота по атрибутам, лимит 64 МБ, yield каждые 256 КБ и
     видимый прогресс. */
  const [scanNote, setScanNote] = useState('');
  /* ---------- v0.199: СЛЕДИЛКА ЗНАЧЕНИЙ («значение подметить под эмулятор») ----------
     Отмеченные ⭐ адреса живут отдельным списком и обновляются ВЖИВУЯ (650 мс): выигрывай/
     проигрывай уровень и смотри, какое значение меняется в момент победы. Можно закрепить
     под игрой, как стену кода. */
  const [watch, setWatch] = useState<{ a: number; t: CodeType }[]>([]);
  const [watchVals, setWatchVals] = useState<Record<number, number | null>>({});
  /* v0.201: МИГАНИЕ ПРИ ИЗМЕНЕНИИ — при смене значения строка следилки вспыхивает золотом
     (и в окне, и в закреплённой панели): краем глаза видно, КАКОЙ адрес сработал в момент
     победы. watchFlash[a] — время последней смены (ключ строки = адрес+время → CSS-анимация
     перезапускается на каждую смену). */
  const [watchFlash, setWatchFlash] = useState<Record<number, number>>({});
  const watchPrevRef = useRef<Record<number, number | null>>({});
  const [watchPinned, setWatchPinned] = useState(false);
  const [watchOpen, setWatchOpen] = useState(true);
  const [wallOpen, setWallOpen] = useState(false);
  const [wallAddr, setWallAddr] = useState(0);
  const [wallIn, setWallIn] = useState('');
  const [wallLive, setWallLive] = useState(true);
  const [wallView, setWallView] = useState<WallView | null>(null);
  /* v0.72: стена, ЗАКРЕПЛЁННАЯ ПОД ИГРОЙ — живёт отдельной панелью снизу экрана,
     пока окно CodeSearch свёрнуто; «Вернуть в окно» возвращает дамп в окно */
  const [wallPinned, setWallPinned] = useState(false);
  /* v0.70 ПРАВКА БАЙТА ПРЯМО В СТЕНЕ: клик по hex-байту → поле ввода → запись в память.
     Рядом с жизнями так же правятся соседние счётчики — ручной поиск изменений. */
  const [wallEdit, setWallEdit] = useState<{ off: number; raw: string } | null>(null);
  const [pasteIn, setPasteIn] = useState('');
  const [pasteErr, setPasteErr] = useState('');
  /* v0.71 ПЕРЕВОДЧИК ЦИФР: «3» на экране может лежать в памяти как 4 (счёт от 1),
     51 (ASCII), 115 (тайл 0x70+3 — Darkwing Duck) и т.д. Переводим число в
     кандидатов и ищем каждого кнопкой — вместо слепого перебора руками. */
  const [trOpen, setTrOpen] = useState(true);
  const [trIn, setTrIn] = useState('3');
  const [trFound, setTrFound] = useState('');
  /* v0.69: сворачивание — окно живёт в свёрнутом виде (состояние поиска сохраняется),
     двухшаговое закрытие при активном поиске (случайный клик не стирает работу) */
  const [min, setMin] = useState(false);
  const [closeArm, setCloseArm] = useState(false);
  const closeArmTRef = useRef<number | null>(null);

  const stRef = useRef<ScanState | null>(null);
  const addrsRef = useRef<Uint32Array | null>(null);
  const frozenRef = useRef<Record<number, number>>({});
  frozenRef.current = frozen;
  const prevWallRef = useRef<Uint8Array | null>(null);

  const getHeap = () => getApi()?.getHeap() ?? null;
  const heapReady = !!getHeap();
  const heapLen = getHeap()?.length ?? 0;

  /* ширина текущей последовательности (1 — обычный поиск) */
  const seqN = stRef.current?.seqN ?? 1;
  const scanActive = !!res || !!stRef.current;
  const tryClose = () => {
    if (scanActive && !closeArm) {
      setCloseArm(true);
      if (closeArmTRef.current !== null) window.clearTimeout(closeArmTRef.current);
      closeArmTRef.current = window.setTimeout(() => setCloseArm(false), 4000);
      sfx.click();
      return;
    }
    onClose();
  };

  /* v0.69: прочитать ЦЕПОЧКУ значений по адресу (seqN штук подряд) */
  const readRowVals = (heap: Uint8Array, a: number, ty: CodeType = t): number[] | null => {
    const n = stRef.current?.seqN ?? 1;
    const out: number[] = [];
    for (let p = 0; p < n; p++) {
      const x = readAt(heap, a + p * typeSize(ty), ty);
      if (x === null) return null;
      out.push(x);
    }
    return out;
  };

  /* ---------- СТЕНА КОДА: снимок окна памяти (живой по таймеру и по навигации) ---------- */
  const refreshWall = useCallback(() => {
    const heap = getHeap();
    if (!heap) return;
    const len = WALL_ROWS * 16;
    const a = Math.max(0, Math.min(wallAddr, Math.max(0, heap.length - len)));
    const cur = heap.slice(a, a + len);
    const prev = prevWallRef.current && prevWallRef.current.length === cur.length ? prevWallRef.current : null;
    setWallView({ cur, prev, off: a });
    prevWallRef.current = cur;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallAddr]);

  useEffect(() => {
    if (!wallOpen) return;
    refreshWall();
    if (!wallLive) return;
    const iv = setInterval(refreshWall, WALL_MS);
    return () => clearInterval(iv);
  }, [wallOpen, wallLive, refreshWall]);

  /* ---------- v0.198: СКАНЕР СПРАЙТОВ (OAM NES) ----------
     Полный проход по памяти чанками (как runScan): окно из 64 спрайтов × 4 байта похоже на
     OAM, если среди ВИДИМЫХ спрайтов (Y ≤ 0xDF) хватает разных тайлов. Смещение шага 4 байта —
     OAM-таблицы выровнены в эмулируемом ОЗУ; в куче WASM начало ОЗУ тоже выровнено.
     Сканирование ДОРОГОЕ — только по кнопке; живой список тайлов выбранной страницы — дёшево
     (256 байт раз в 650 мс).
     v0.203: ЧЕСТНЫЙ СКАНЕР — (1) сканируется ВСЯ куча (раньше поиск останавливался после
     6 найденных таблиц, и живая OAM могла остаться непросканированной); (2) кандидаты
     РАНЖИРУЮТСЯ по «живости» — сколько спрайтов страницы реально нарисовано на текущем кадре
     (8×8 не однотонные): у мёртвых внутренних таблиц игры рамки попадали на пустые чёрные
     места; (3) если НИ ОДИН спрайт найденных таблиц не совпал с картинкой — всё на экране
     нарисовано ФОНОМ (BG-тайлами; лицо Мияги и крупные сцены — NES не умеет 64+ спрайтов
     на кадр), и сканер честно об этом говорит. */
  /* спрайт «жив», если его 8×8 на кадре НЕ однотонные — что-то реально нарисовано;
     холст недоступен → считаем живым (не блокируем работу сканера) */
  const rectAlive = (ctx: CanvasRenderingContext2D, x: number, y: number): boolean => {
    try {
      const xx = Math.max(0, Math.min(248, x));
      const yy = Math.max(0, Math.min(231, y + 1));
      const d = ctx.getImageData(xx, yy, 8, 8).data;
      const r0 = d[0], g0 = d[1], b0 = d[2];
      for (let i = 4; i < d.length; i += 4) if (d[i] !== r0 || d[i + 1] !== g0 || d[i + 2] !== b0) return true;
    } catch { return true; }
    return false;
  };
  /* сколько спрайтов страницы РЕАЛЬНО нарисованы на текущем кадре (для ранжирования кандидатов) */
  const oamAliveCount = (heap: Uint8Array, a: number, octx: CanvasRenderingContext2D | null): number => {
    if (!octx) return 0;
    let n = 0;
    for (let i = 0; i < 64; i++) {
      const p = a + i * 4;
      if (p + 3 >= heap.length) break;
      const y = heap[p], tl = heap[p + 1], x = heap[p + 3];
      if (y > 0xdf || tl === 0) continue;
      if (rectAlive(octx, x, y)) n++;
    }
    return n;
  };
  const scanOamPages = async () => {
    const heap = getHeap();
    if (!heap) { toast('Память ядра ещё не готова — дайте игре запуститься', 'err'); return; }
    setOamBusy(true);
    setOamCands([]);
    setScanNote('');
    const found: { a: number; valid: number; tiles: number }[] = [];
    /* v0.204: ФИКС ЗАВИСАНИЯ «НАЙТИ ОАМ-ТАБЛИЦЫ» (заказчик: «виснет при нажатии на найти
       ОАМ таблицы») — три причины и три лекарства:
       (1) скан гонял ВСЮ кучу WASM (сотни МБ) → ЛИМИТ 64 МБ (ОЗУ+структуры NES живут в
       первых КБ кучи, дальше идти бессмысленно);
       (2) на плотных данных дешёвый семпл пропускал ~98% мусорных окон на дорогую полную
       проверку (у случайного байта Y ≤ 0xDF с вероятностью 0.875) → ДОБАВЛЕНЫ ВОРОТА ПО
       АТРИБУТАМ: у настоящего спрайта неиспользуемые биты 2–4 атрибутов нулевые
       ((attr & 0x1C) === 0) — у случайного байта это 1/8; теперь мусор отсекается ДО
       полного подсчёта и скан ускоряется в десятки раз;
       (3) уступка UI была раз в 4 МБ (главный поток замирал надолго) → yield каждые
       256 КБ + ВИДИМЫЙ ПРОГРЕСС (scanNote). */
    const CAP = Math.min(heap.length, 64 * 1024 * 1024);
    let nextYield = 256 * 1024;
    let nextNote = 4 * 1024 * 1024;
    for (let o = 0; o + 255 < CAP && found.length < 64; o += 4) {
      /* дешёвый семпл 8 спрайтов из 64 + проверка атрибутов: видно ли вообще спрайтовую структуру */
      let sample = 0;
      let attrOk = 0;
      for (let i = 0; i < 64; i += 8) {
        const p = o + i * 4;
        if (heap[p] <= 0xdf && heap[p + 1] !== 0) sample++;
        if ((heap[p + 2] & 0x1c) === 0) attrOk++;
      }
      if (sample < 6 || attrOk < 6) continue;
      /* полный подсчёт окна */
      let valid = 0;
      const tiles = new Set<number>();
      for (let i = 0; i < 64; i++) {
        const p = o + i * 4;
        const y = heap[p], tl = heap[p + 1];
        if (y <= 0xdf && tl !== 0) { valid++; tiles.add(tl); }
      }
      if (valid >= 24 && tiles.size >= 2) found.push({ a: o, valid, tiles: tiles.size });
      if (o >= nextYield) { // v0.204: UI дышит — уступка каждые 256 КБ
        if (o >= nextNote) { setScanNote(`просканировано ${(o / 1048576).toFixed(1)} МБ из ${(CAP / 1048576).toFixed(0)}…`); nextNote += 4 * 1024 * 1024; }
        await new Promise((r) => setTimeout(r, 0)); // игра продолжает крутиться
        nextYield = o + 256 * 1024;
      }
    }
    /* дедуп: одна таблица видна под 4-байтовыми сдвигами и в зеркалах — оставляем по одной на 256 байт */
    const dedup: { a: number; valid: number; tiles: number }[] = [];
    for (const c of found) {
      if (!dedup.some((d) => Math.abs(d.a - c.a) < 256)) dedup.push(c);
    }
    /* v0.203: РАНЖИРОВАНИЕ ПО «ЖИВОСТИ» — автопиоенется та страница, чьи спрайты реально
       нарисованы на кадре, а не первая попавшаяся мёртвая таблица */
    const g = getApi()?.getCanvas() ?? null;
    let octx: CanvasRenderingContext2D | null = null;
    if (g) {
      const oc = document.createElement('canvas');
      oc.width = 256; oc.height = 240;
      octx = oc.getContext('2d', { willReadFrequently: true });
      if (octx) { octx.imageSmoothingEnabled = false; octx.drawImage(g, 0, 0, 256, 240); }
    }
    const ranked = dedup
      .map((c) => ({ ...c, alive: oamAliveCount(heap, c.a, octx) }))
      .sort((a, b) => (b.alive - a.alive) || (b.valid - a.valid));
    setOamCands(ranked.slice(0, 6));
    setOamBusy(false);
    if (!ranked.length) {
      toast('OAM-таблиц не нашлось. Проверяйте В МОМЕНТ игры, когда спрайты на экране, или впишите адрес страницы вручную', 'err');
    } else {
      const best = ranked[0];
      setOamPage(best.a);
      oamPageRef.current = best.a;
      if (best.alive === 0 && octx) {
        toast(`Найдено OAM-подобных таблиц: ${dedup.length}, но НИ ОДИН их спрайт не нарисован на текущем кадре — похоже, всё видимое на экране нарисовано ФОНОМ (BG-тайлами), а не спрайтами. Крупные картинки (лицо Мияги, большие сцены) — это фон: NES рисует максимум 64 спрайта на кадр. Спрайт-сканер тут не поможет — условие по такому изображению собирайте адресным поиском значений (шаги 1–2)`, 'err');
      } else {
        toast(`OAM-подобных таблиц: ${dedup.length} — открыта самая «живая» (0x${hex8(best.a)}): ${best.alive} из ${best.valid} спрайтов совпадают с экраном. КЛИК по рамке — тайл в выбор («хоть один»); ПРОТЯЖКА рамкой угол→угол — расположение спрайтов («все на местах»)`, 'ok');
      }
    }
  };

  /* ---------- v0.204/205: СКАНЕР ФОНА (BG/NAMETABLE NES) ----------
     Nametable = 32×30 клеток по 1 байту (номер тайла, 960 байт). Ищем в куче окна,
     где байты «похожи на nametable» (ДОМИНИРУЕТ ПУСТОЙ ТАЙЛ), и ВАЛИДИРУЕМ ПО КАДРУ:
     клетки с ОДНИМ И ТЕМ ЖЕ тайлом должны совпадать по ФОРМЕ рисунка.
     v0.205 (заказчик: «выбрать кнопку по фону — пишет ничего не найдено»):
     (1) лимит 1 МБ → 16 МБ (VRAM в куче WASM может лежать дальше первых КБ — malloc
     раскладывает её за буферами рома/звука непредсказуемо);
     (2) ворота ослаблены (доминация 8/24 сэмплов вместо 9, maxFreq ≥ 250 вместо 300,
     distinct ≥ 5 вместо 6 — «живые» сцены почти без пустых клеток больше не мимо);
     (3) сверка клеток по НОРМАЛИЗОВАННОЙ ФОРМЕ (корреляция вычтенной средней яркости):
     одинаковый тайл в разных палитрах атрибутов даёт разные цвета, но ту же форму —
     раньше такие пары отбрасывались и настоящий nametable «не валидировался»;
     (4) если валидация не прошла, кандидаты по структуре ВСЁ РАВНО показываются
     (помечены «структура») с честным тостом вместо «ничего не найдено». */
  /* клетка «живая», если её 8×8 на кадре не однотонные (rectAlive читает y+1 — для BG
     сдвигаем на −1, чтобы взять ровно клетку) */
  const bgCellAlive = (octx: CanvasRenderingContext2D | null, cx: number, cy: number): boolean =>
    octx ? rectAlive(octx, cx * 8, cy * 8 - 1) : true;
  /* совпадают ли две клетки кадра: корреляция ФОРМЫ после вычитания средней яркости
     (> 0.8 — тот же тайл; разные палитры атрибутов меняют цвета, но не форму);
     однотонные клетки не считаются совпадением — там совпадает любой мусор */
  const bgCellsMatch = (octx: CanvasRenderingContext2D, c1: number, c2: number): boolean => {
    try {
      const d1 = octx.getImageData((c1 % 32) * 8, ((c1 / 32) | 0) * 8, 8, 8).data;
      const d2 = octx.getImageData((c2 % 32) * 8, ((c2 / 32) | 0) * 8, 8, 8).data;
      const gray = (d: Uint8ClampedArray): number[] => { const r: number[] = []; for (let i = 0; i < d.length; i += 4) r.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]); return r; };
      const a1 = gray(d1);
      const a2 = gray(d2);
      const m1 = a1.reduce((s, v) => s + v, 0) / 64;
      const m2v = a2.reduce((s, v) => s + v, 0) / 64;
      let cov = 0, v1 = 0, v2 = 0;
      for (let i = 0; i < 64; i++) { const x = a1[i] - m1, y = a2[i] - m2v; cov += x * y; v1 += x * x; v2 += y * y; }
      if (Math.sqrt(v1 / 64) < 2.5 || Math.sqrt(v2 / 64) < 2.5) return false; // однотонная клетка
      return cov / Math.sqrt(v1 * v2) > 0.8;
    } catch { return false; }
  };
  const scanBgPages = async () => {
    const heap = getHeap();
    if (!heap) { toast('Память ядра ещё не готова — дайте игре запуститься', 'err'); return; }
    setBgBusy(true);
    setBgCands([]);
    setScanNote('');
    const g = getApi()?.getCanvas() ?? null;
    let octx: CanvasRenderingContext2D | null = null;
    if (g) {
      const oc = document.createElement('canvas');
      oc.width = 256; oc.height = 240;
      octx = oc.getContext('2d', { willReadFrequently: true });
      if (octx) { octx.imageSmoothingEnabled = false; octx.drawImage(g, 0, 0, 256, 240); }
    }
    const CAP = Math.min(heap.length - 960, 16 * 1024 * 1024); // v0.205: 16 МБ (было 1 — VRAM могла остаться непросканированной)
    const found: { a: number; distinct: number; freq: number }[] = [];
    let nextYield = 256 * 1024;
    for (let o = 0; o + 959 < CAP && found.length < 64; o += 4) {
      /* дешёвые ворота: среди 24 байтов окна доминирует один (пустой тайл) */
      const cnt = new Map<number, number>();
      for (let k = 0; k < 24; k++) { const b = heap[o + k * 40]; cnt.set(b, (cnt.get(b) ?? 0) + 1); }
      let mf = 0;
      for (const v of cnt.values()) if (v > mf) mf = v;
      if (mf < 8) continue; // v0.205: было 9 — сцены почти без пустых клеток не проходили
      /* полный гистограммный тест 960 байтов */
      const full = new Uint32Array(256);
      for (let k = 0; k < 960; k++) full[heap[o + k]]++;
      let m2 = 0, d2 = 0;
      for (let b = 0; b < 256; b++) { if (full[b] > m2) m2 = full[b]; if (full[b]) d2++; }
      if (m2 >= 250 && d2 >= 5) found.push({ a: o, distinct: d2, freq: m2 }); // v0.205: ослаблены ворота
      if (o >= nextYield) { setScanNote(`просканировано ${(o / 1048576).toFixed(2)} МБ из ${(CAP / 1048576).toFixed(0)}…`); await new Promise((r) => setTimeout(r, 0)); nextYield = o + 256 * 1024; }
    }
    /* дедуп ±960 (зеркала nametable рядом) + валидация по кадру */
    const ded: { a: number; distinct: number; freq: number }[] = [];
    for (const c of found) if (!ded.some((d) => Math.abs(d.a - c.a) < 960)) ded.push(c);
    const scored = ded
      .map((c) => {
        const map = new Map<number, number[]>();
        for (let cy = 0; cy < 30; cy++) for (let cx = 0; cx < 32; cx++) {
          const tl = heap[c.a + cy * 32 + cx];
          const arr = map.get(tl);
          if (arr) arr.push(cy * 32 + cx); else map.set(tl, [cy * 32 + cx]);
        }
        let pairs = 0, matched = 0;
        for (const cells of map.values()) {
          if (cells.length < 2 || pairs >= 24) continue;
          /* v0.205: до 3 живых клеток на тайл — 2 пары, больше доказательств на тайл */
          const alive: number[] = [];
          for (const c2 of cells) {
            const cx = c2 % 32, cy = (c2 / 32) | 0;
            if (bgCellAlive(octx, cx, cy)) { alive.push(c2); if (alive.length >= 3) break; }
          }
          if (alive.length < 2 || !octx) continue;
          for (let k = 1; k < alive.length && pairs < 24; k++) { pairs++; if (bgCellsMatch(octx, alive[0], alive[k])) matched++; }
        }
        return { ...c, pairs, matched };
      });
    const ok = scored.filter((c) => c.pairs >= 4 && c.matched / c.pairs >= 0.6);
    /* v0.205: валидированные сверху, затем кандидаты «по структуре» (проверка не прошла,
       но гистограмма на nametable указывает) — вместо пустого «ничего не найдено» */
    const pool = ok.length ? ok : scored;
    pool.sort((a, b) => (b.matched - a.matched) || (b.freq - a.freq));
    setBgCands(pool.slice(0, 6));
    setBgBusy(false);
    setScanNote('');
    if (!pool.length) {
      toast(octx
        ? 'BG-nametables не найдены и по структуре (гистограмма: доминация пустого тайла). Сцена почти одноцветная или ядро не NES? Откройте страницу вручную (адрес — hex, страница 960 байт; частый диапазон сразу за ОЗУ: 0x00000800…0x00001000)'
        : 'Холст ядра недоступен — проверка по кадру невозможна; впишите адрес nametable вручную (hex, страница 960 байт)', 'err');
      return;
    }
    const best = pool[0];
    setBgPage(best.a);
    bgPageRef.current = best.a;
    toast(best.pairs >= 4
      ? `🖼 BG-nametables: ${pool.length} — открыта лучшая (0x${hex8(best.a)}): ${best.matched}/${best.pairs} пар клеток с одинаковым тайлом совпали по форме с экраном. КЛИК по клетке — точка узора «тайл в клетке» (op 'bg'); ПРОТЯЖКА рамкой — УЗОР: каждая клетка рамки = свой тайл на своём месте (обведи ЛИЦО — заполнители выбросятся сами, условие сработает только на этом рисунке)`
      : `🖼 Кандидаты по структуре: ${pool.length} — ПРОВЕРКА ПО КАДРУ не совпала (палитры атрибутов/анимация). Открыт 0x${hex8(best.a)}: проверь ГЛАЗАМИ — кликни по клетке лица: если номер тайла у разных клеток лица РАЗНЫЙ и правдоподобный — страница та. Клик по клетке — точка узора; протяжка рамкой — узор (каждая клетка = свой тайл на своём месте)`, 'ok');
  };

  /* живой список тайлов выбранной OAM-страницы */
  useEffect(() => {
    if (!oamOpen || (pickMode === 'oam' ? oamPage === null : bgPage === null)) return;
    oamPageRef.current = oamPage;
    bgPageRef.current = bgPage;
    const refresh = () => {
      /* v0.204: в режиме «🖼 Фон» список тайлов OAM не нужен — только перерисовка */
      if (pickModeRef.current !== 'oam') { drawPick(); return; }
      const heap = getHeap();
      const pg = oamPageRef.current;
      if (!heap || pg === null) return;
      const byTile = new Map<number, { n: number; x: number; y: number }>();
      for (let i = 0; i < 64; i++) {
        const p = pg + i * 4;
        if (p + 3 >= heap.length) break;
        const y = heap[p], tl = heap[p + 1], x = heap[p + 3];
        if (y <= 0xdf) {
          const e = byTile.get(tl) ?? { n: 0, x, y };
          e.n += 1; e.x = x; e.y = y;
          byTile.set(tl, e);
        }
      }
      setOamRows([...byTile.entries()].sort((a, b) => a[0] - b[0]).map(([tile, e]) => ({ tile, n: e.n, x: e.x, y: e.y })));
      /* v0.199: заодно перерисовываем панель КЛИКА ПО СПРАЙТУ (кадр игры + прямоугольники) */
      drawPick();
    };
    refresh();
    const iv = setInterval(refresh, 650);
    return () => clearInterval(iv);
  }, [oamOpen, pickMode, oamPage, bgPage]); // eslint-disable-line react-hooks/exhaustive-deps

  /* v0.201: смена OAM-страницы — выбор спрайтов сбрасывается (тайлы другой страницы),
     спрайтовое условие в «шаге 3» закрывается, чтобы не остался код со старым списком.
     v0.204: то же для BG-страницы и режима 🖼; смены выбора вынесены в reset-хелперы. */
  const condOpRef = useRef<CodeOp>('eq');
  condOpRef.current = condOp;
  const resetOamSel = () => {
    if (oamTilesRef.current.length) { oamTilesRef.current = []; setOamTiles([]); }
    if (oamSpotsRef.current.length) { oamSpotsRef.current = []; setOamSpots([]); }
  };
  const resetBgSel = () => {
    if (bgSpotsRef.current.length) { bgSpotsRef.current = []; setBgSpots([]); }
  };
  useEffect(() => {
    resetOamSel();
    if (condOpRef.current === 'oam') { setCondAddr(null); setCondVal(''); }
  }, [oamPage]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    resetBgSel();
    if (condOpRef.current === 'bg') { setCondAddr(null); setCondVal(''); }
  }, [bgPage]); // eslint-disable-line react-hooks/exhaustive-deps
  /* v0.204: переключение режима 👾/🖼 — оба выбора и условие «шага 3» закрываются */
  useEffect(() => {
    resetOamSel();
    resetBgSel();
    if (condOpRef.current === 'oam' || condOpRef.current === 'bg') { setCondAddr(null); setCondVal(''); }
  }, [pickMode]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- v0.199: ПАНЕЛЬ КЛИКА ПО СПРАЙТУ ----------
     Холст 256×240: рисуем ТЕКУЩИЙ КАДР ИГРЫ (getCanvas, iframe того же происхождения)
     или тёмную сетку, если ядро ещё не отдало холст; поверх — прямоугольники всех
     ВИДИМЫХ спрайтов выбранной OAM-страницы (8×8, зелёные; под курсором — золотой).
     Клик по прямоугольнику → готовое условие «спрайт на экране» (шаг 3). Курсорная
     строка под холстом объясняет, что есть что. */
  const drawPick = () => {
    const cv = pickCanvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const g = getApi()?.getCanvas() ?? null;
    if (g) {
      try {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(g, 0, 0, 256, 240);
      } catch { ctx.fillStyle = '#05070f'; ctx.fillRect(0, 0, 256, 240); }
    } else {
      ctx.fillStyle = '#05070f';
      ctx.fillRect(0, 0, 256, 240);
      ctx.strokeStyle = 'rgba(74,88,168,0.35)';
      ctx.lineWidth = 1;
      for (let i = 16; i < 256; i += 16) { ctx.beginPath(); ctx.moveTo(i + 0.5, 0); ctx.lineTo(i + 0.5, 240); ctx.stroke(); }
      for (let j = 16; j < 240; j += 16) { ctx.beginPath(); ctx.moveTo(0, j + 0.5); ctx.lineTo(256, j + 0.5); ctx.stroke(); }
    }
    const heap = getHeap();
    const pg = oamPageRef.current;
    /* v0.204: РЕЖИМ «🖼 ФОН» — сетка клеток 8×8, выбранные клетки золотом, курсорная клетка */
    if (pickModeRef.current === 'bg') {
      const bp = bgPageRef.current;
      if (!heap || bp === null) return;
      ctx.strokeStyle = 'rgba(74,88,168,0.30)';
      ctx.lineWidth = 1;
      for (let i = 8; i < 256; i += 8) { ctx.beginPath(); ctx.moveTo(i + 0.5, 0); ctx.lineTo(i + 0.5, 240); ctx.stroke(); }
      for (let j = 8; j < 240; j += 8) { ctx.beginPath(); ctx.moveTo(0, j + 0.5); ctx.lineTo(256, j + 0.5); ctx.stroke(); }
      for (const s of bgSpotsRef.current) {
        ctx.fillStyle = 'rgba(255,207,63,0.40)';
        ctx.fillRect(s.x * 8, s.y * 8, 8, 8);
        ctx.strokeStyle = '#ffcf3f';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(s.x * 8 - 0.5, s.y * 8 - 0.5, 9, 9);
      }
      const hv = bgHoverRef.current;
      if (hv) { ctx.strokeStyle = '#ffd25e'; ctx.lineWidth = 1.5; ctx.strokeRect(hv.cx * 8 + 0.5, hv.cy * 8 + 0.5, 7, 7); }
      const dr = dragRectRef.current;
      if (dr) {
        ctx.setLineDash([3, 2]);
        ctx.strokeStyle = '#ffcf3f';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(Math.min(dr.x0, dr.x1) - 0.5, Math.min(dr.y0, dr.y1) - 0.5, Math.abs(dr.x1 - dr.x0) + 1, Math.abs(dr.y1 - dr.y0) + 1);
        ctx.setLineDash([]);
      }
      return;
    }
    if (!heap || pg === null) return;
    const hov = pickHoverRef.current;
    const selSet = new Set(oamTilesRef.current); // v0.201: выбранные в мультивыборе тайлы — золото
    /* v0.203: точка-расположение подсвечена золотом по совпадению тайла И координат */
    const spotSel = (tl: number, x: number, y: number): boolean =>
      oamSpotsRef.current.some((s) => s.tile === tl && s.x === x && s.y === y);
    /* ПЕРВЫЙ ПРОХОД: кто реально нарисован на кадре (8×8 не однотонные) — мёртвые записи
       внутренних таблиц игры и пустые тайлы рамок НЕ ПОЛУЧАЮТ (заказчик: «при зелеными
       квадратами показывается черные места, там где вообще ничего нет») */
    pickAliveRef.current = new Array(64).fill(false);
    for (let i = 0; i < 64; i++) {
      const p = pg + i * 4;
      if (p + 3 >= heap.length) break;
      const y = heap[p], tl = heap[p + 1], x = heap[p + 3];
      pickAliveRef.current[i] = y <= 0xdf && tl !== 0 && (g ? rectAlive(ctx, x, y) : true);
    }
    /* ВТОРОЙ ПРОХОД: рамки только живых спрайтов */
    for (let i = 0; i < 64; i++) {
      const p = pg + i * 4;
      if (p + 3 >= heap.length) break;
      const y = heap[p], tl = heap[p + 1], x = heap[p + 3];
      if (y > 0xdf || tl === 0 || !pickAliveRef.current[i]) continue;
      const sel = selSet.has(tl) || spotSel(tl, x, y);
      const hot = i === hov;
      ctx.fillStyle = sel ? 'rgba(255,207,63,0.42)' : hot ? 'rgba(255,210,94,0.30)' : 'rgba(74,230,168,0.16)';
      ctx.fillRect(x, y + 1, 8, 8);
      ctx.strokeStyle = sel ? '#ffcf3f' : hot ? '#ffd25e' : 'rgba(74,230,168,0.85)';
      ctx.lineWidth = sel ? 2 : 1;
      ctx.strokeRect(x - 0.5, y + 0.5, 9, 9);
    }
    /* v0.203: протянутая рамка выбора — золото пунктиром */
    const dr = dragRectRef.current;
    if (dr) {
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = '#ffcf3f';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(Math.min(dr.x0, dr.x1) - 0.5, Math.min(dr.y0, dr.y1) - 0.5, Math.abs(dr.x1 - dr.x0) + 1, Math.abs(dr.y1 - dr.y0) + 1);
      ctx.setLineDash([]);
    }
  };
  /* NES-координаты клика → спрайт под курсором (8×8, расширенный поиск 8×16) */
  const pickHit = (e: ReactMouseEvent<HTMLCanvasElement>, forHover: boolean): { i: number; tile: number; x: number; y: number } | null => {
    const cv = pickCanvasRef.current;
    const heap = getHeap();
    const pg = oamPageRef.current;
    if (!cv || !heap || pg === null) return null;
    const r = cv.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const nx = Math.floor(((e.clientX - r.left) / r.width) * 256);
    const ny = Math.floor(((e.clientY - r.top) / r.height) * 240);
    for (let i = 0; i < 64; i++) {
      const p = pg + i * 4;
      if (p + 3 >= heap.length) break;
      const y = heap[p], tl = heap[p + 1], x = heap[p + 3];
      if (y > 0xdf || tl === 0 || !pickAliveRef.current[i]) continue; // v0.203: только живые
      const in8 = nx >= x && nx < x + 8 && ny >= y + 1 && ny < y + 9;
      const in16 = !in8 && nx >= x && nx < x + 8 && ny >= y + 1 && ny < y + 17; // если у игры спрайты 8×16
      if (in8 || in16) return { i, tile: tl, x, y };
    }
      return forHover ? null : null;
  };

  /* ---------- v0.201: МУЛЬТИВЫБОР СПРАЙТОВ — клик добавляет/убирает тайл ----------
     Выбор живёт до смены OAM-страницы (страница сменилась — тайлы другой, выбор сброс).
     «шаг 3» всегда держит ОДНО условие op 'oam' со списком тайлов через «+». */
  const toggleOamTile = (tile: number) => {
    /* v0.203: клик = режим тайлов; если было условие-расположение — оно снимается */
    if (oamSpotsRef.current.length) { oamSpotsRef.current = []; setOamSpots([]); }
    const has = oamTiles.includes(tile);
    const next = has ? oamTiles.filter((x) => x !== tile) : [...oamTiles, tile];
    setOamTiles(next);
    oamTilesRef.current = next;
    if (!next.length) {
      setCondAddr(null);
      toast('Выбор спрайтов пуст — кликни по рамке на картинке или по тайлу в списке', 'info');
    } else {
      setCondAddr(oamPage);
      setCondOp('oam');
      setCondVal(next.join('+'));
      setCondHold('0');
      setCondTwo(false);
    }
    sfx.click();
    if (next.length) {
      toast(has
        ? `👾 тайл ${tile} убран из выбора — осталось ${next.length}, код в «шаге 3» обновился`
        : `👾 тайл ${tile} в выборе (всего ${next.length}) — условие в «шаге 3»: сработает, когда ХОТЬ ОДИН из выбранных виден${next.length > 1 ? ' (в коде список через «+»)' : ''}`, 'ok');
    }
  };

  /* ---------- v0.203: ПРОТЯЖКА РАМКОЙ угол→угол = УСЛОВИЕ-РАСПОЛОЖЕНИЕ ----------
     Всё, что попало в рамку из ЖИВЫХ спрайтов (реально нарисованных на кадре),
     запоминается списком точек «тайл@X.Y»: условие сработает, когда ВСЕ эти спрайты
     стоят на СВОИХ местах (та же OAM-запись: тот же тайл, тот же X, тот же Y). */
  const pickNes = (e: { clientX: number; clientY: number }): { nx: number; ny: number } | null => {
    const cv = pickCanvasRef.current;
    if (!cv) return null;
    const r = cv.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    return { nx: Math.floor(((e.clientX - r.left) / r.width) * 256), ny: Math.floor(((e.clientY - r.top) / r.height) * 240) };
  };
  const finishOamDrag = () => {
    const heap = getHeap();
    const pg = oamPageRef.current;
    const dr = dragRectRef.current;
    if (!heap || pg === null || !dr) return;
    const x0 = Math.min(dr.x0, dr.x1), x1 = Math.max(dr.x0, dr.x1);
    const y0 = Math.min(dr.y0, dr.y1), y1 = Math.max(dr.y0, dr.y1);
    const spots: { tile: number; x: number; y: number }[] = [];
    for (let i = 0; i < 64; i++) {
      const p = pg + i * 4;
      if (p + 3 >= heap.length) break;
      const y = heap[p], tl = heap[p + 1], x = heap[p + 3];
      if (y > 0xdf || tl === 0 || !pickAliveRef.current[i]) continue;
      const sy = y + 1; // спрайт рисуется на 1 пиксель ниже OAM-Y
      if (x <= x1 && x + 7 >= x0 && sy <= y1 && sy + 7 >= y0) {
        if (!spots.some((s) => s.tile === tl && s.x === x && s.y === y)) spots.push({ tile: tl, x, y });
      }
    }
    if (!spots.length) {
      toast('В рамке не оказалось видимых спрайтов — похоже, эта область нарисована ФОНОМ (BG-тайлами): переключись в режим «🖼 фон (BG-тайлы)» — теперь фон тоже кликается и протягивается рамкой', 'err');
      sfx.click();
      return;
    }
    setOamTiles([]); oamTilesRef.current = [];
    setOamSpots(spots); oamSpotsRef.current = spots;
    setCondAddr(pg);
    setCondOp('oam');
    setCondVal(spots.map((s) => `${s.tile}@${s.x}.${s.y}`).join('+'));
    setCondHold('0');
    setCondTwo(false);
    sfx.click();
    toast(`👾 расположение: ${spots.length} спрайт(ов) в рамке — условие «шага 3» сработает, когда ВСЕ они будут стоять на СВОИХ местах (код «тайл@X.Y» через «+»)`, 'ok');
  };

  /* ---------- v0.204: РЕЖИМ «🖼 ФОН» — клик по клетке и протяжка клетками ----------
     Клик по клетке добавляет/убирает точку «тайл@CX.CY» (условие «тайл в этой клетке
     nametable»). Протяжка рамкой собирает ВСЕ клетки рамки — расположение BG-тайлов
     (условие сработает, когда каждая клетка держит свой тайл; лимит 256 клеток). */
  const bgCellAt = (e: { clientX: number; clientY: number }): { cx: number; cy: number; tile: number } | null => {
    const cv = pickCanvasRef.current;
    const heap = getHeap();
    const bp = bgPageRef.current;
    if (!cv || !heap || bp === null) return null;
    const r = cv.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const nx = Math.floor(((e.clientX - r.left) / r.width) * 256);
    const ny = Math.floor(((e.clientY - r.top) / r.height) * 240);
    const cx = Math.max(0, Math.min(31, Math.floor(nx / 8)));
    const cy = Math.max(0, Math.min(29, Math.floor(ny / 8)));
    const idx = bp + cy * 32 + cx;
    if (idx >= heap.length) return null;
    return { cx, cy, tile: heap[idx] };
  };
  /* v0.206: СЧЁТЧИК ТАЙЛОВ текущей nametable (960 клеток) — сколько клеток экрана занято
     каждым тайлом. ЗАПОЛНИТЕЛЬ (пустой фон/небо) занимает сотни клеток и есть на ЛЮБОМ
     экране — узор из таких клеток совпадает везде, и условие «срабатывает сразу, хотя этот
     фон явно не показывается» (жалоба заказчика v0.206). Порог заполнителя — ≥ 200 клеток. */
  const bgTileCounts = (heap: Uint8Array, base: number): Uint16Array => {
    const c = new Uint16Array(256);
    for (let i = 0; i < 960 && base + i < heap.length; i++) c[heap[base + i]]++;
    return c;
  };
  const toggleBgCell = (cx: number, cy: number, tile: number) => {
    const heap = getHeap();
    const counts = heap && bgPageRef.current !== null ? bgTileCounts(heap, bgPageRef.current) : null;
    const occ = counts ? counts[tile] : 0;
    const filler = occ >= 200;
    const has = bgSpotsRef.current.some((s) => s.x === cx && s.y === cy);
    const next = has ? bgSpotsRef.current.filter((s) => !(s.x === cx && s.y === cy)) : [...bgSpotsRef.current, { tile, x: cx, y: cy }];
    setBgSpots(next);
    bgSpotsRef.current = next;
    if (!next.length) {
      setCondAddr(null);
      toast('Выбор BG пуст — кликни по клетке на картинке (сетка 8×8)', 'info');
    } else {
      setCondAddr(bgPageRef.current);
      setCondOp('bg');
      setCondVal(next.map((s) => `${s.tile}@${s.x}.${s.y}`).join('+'));
      setCondHold('0');
      setCondTwo(false);
      toast(has
        ? `🖼 клетка (${cx},${cy}) убрана — осталось ${next.length}, код в «шаге 3» обновился`
        : filler
          ? `⚠ клетка (${cx},${cy}): тайл ${tile} — ЗАПОЛНИТЕЛЬ (${occ} клеток из 960): он одинаков на ЛЮБОМ экране, клетка ничего не требует. Узор только из заполнителей = условие сработает сразу! Кликай клетки с РЕДКИМИ тайлами (лицо, текст, предметы): узор из редких тайлов совпадает только на своём рисунке`
          : `🖼 клетка (${cx},${cy}): тайл ${tile} (на экране ${occ} шт) — точка узора «тайл@клетка»: совпадёт только если в ЭТОЙ клетке будет ЭТОТ тайл. Точек ${next.length} — для лица Мияги набери 10–30 уникальных клеток`, filler ? 'err' : 'ok');
    }
    sfx.click();
  };
  const finishBgDrag = () => {
    const heap = getHeap();
    const bp = bgPageRef.current;
    const dr = dragRectRef.current;
    if (!heap || bp === null || !dr) return;
    const cx0 = Math.max(0, Math.floor(Math.min(dr.x0, dr.x1) / 8)), cx1 = Math.min(31, Math.floor(Math.max(dr.x0, dr.x1) / 8));
    const cy0 = Math.max(0, Math.floor(Math.min(dr.y0, dr.y1) / 8)), cy1 = Math.min(29, Math.floor(Math.max(dr.y0, dr.y1) / 8));
    const counts = bgTileCounts(heap, bp);
    const raw: { tile: number; x: number; y: number }[] = [];
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const idx = bp + cy * 32 + cx;
        if (idx < heap.length) raw.push({ tile: heap[idx], x: cx, y: cy });
      }
    }
    if (!raw.length) { toast('Рамка не попала ни на одну клетку nametable', 'err'); sfx.click(); return; }
    /* v0.206: ЗАПОЛНИТЕЛИ (тайл ≥ 200 клеток на экране) ВЫБРАСЫВАЮТСЯ: они одинаковы на
       любом экране, и узор из них «срабатывает сразу» (жалоба заказчика). Остаются редкие
       тайлы — узор уникального рисунка (лицо, буквы): он совпадает ТОЛЬКО на своём месте. */
    const spots = raw.filter((s) => counts[s.tile] < 200);
    const dropped = raw.length - spots.length;
    if (!spots.length) {
      setBgSpots([]);
      bgSpotsRef.current = [];
      const tl = raw[0].tile;
      toast(`Рамка только из ЗАПОЛНИТЕЛЯ (тайл ${tl} — ${counts[tl]} клеток из 960): он одинаков на любом экране, расположение по нему задать нельзя — условие срабатывало бы всегда. Обведи уникальный рисунок: лицо, текст, предметы — клетки с редкими тайлами`, 'err');
      sfx.click();
      return;
    }
    const cut = spots.length > 256;
    const kept = cut ? spots.slice(0, 256) : spots;
    setBgSpots(kept);
    bgSpotsRef.current = kept;
    setCondAddr(bp);
    setCondOp('bg');
    setCondVal(kept.map((s) => `${s.tile}@${s.x}.${s.y}`).join('+'));
    setCondHold('0');
    setCondTwo(false);
    sfx.click();
    toast(`🖼 узор: ${kept.length} клеток${dropped ? ` (заполнители выброшены: ${dropped})` : ''} — каждая клетка = свой тайл на СВОЁМ месте; сработает, только когда весь этот рисунок на экране. Код в «шаге 3»: «тайл@клетка» через «+»${cut ? '; узор велик — оставил первые 256 клеток' : ''}`, 'ok');
  };

  /* ---------- v0.199: СЛЕДИЛКА — живые значения отмеченных адресов (650 мс) ----------
     v0.201: смена значения вспыхивает золотом (watchFlash, ~1.2 с). */
  useEffect(() => {
    const alive = watchOpen || (watchPinned && min);
    if (!watch.length || !alive) return;
    const refresh = () => {
      const heap = getHeap();
      if (!heap) return;
      const next: Record<number, number | null> = {};
      for (const w of watch) next[w.a] = readAt(heap, w.a, w.t);
      setWatchVals(next);
      /* мигание: сравниваем с прошлым опросом; первый опрос нового адреса не мигает */
      const prev = watchPrevRef.current;
      const flashes: Record<number, number> = {};
      for (const a of Object.keys(next)) {
        const k = Number(a);
        if (k in prev && prev[k] !== next[k]) flashes[k] = Date.now();
      }
      watchPrevRef.current = next;
      if (Object.keys(flashes).length) setWatchFlash((f) => ({ ...f, ...flashes }));
    };
    refresh();
    const iv = setInterval(refresh, 650);
    return () => clearInterval(iv);
  }, [watch, watchOpen, watchPinned, min]); // eslint-disable-line react-hooks/exhaustive-deps

  const addWatch = (a: number) => {
    if (watch.some((w) => w.a === a)) { toast(`0x${hex8(a)} уже в следилке`, 'info'); return; }
    setWatch([...watch, { a, t }]);
    setWatchOpen(true);
    delete watchPrevRef.current[a]; // первый опрос нового адреса — без вспышки
    sfx.click();
    toast(`⭐ 0x${hex8(a)} подмечен — живёт в следилке и обновляется вживую: выигрывай уровень и смотри, какое значение меняется в момент победы (смена значения вспыхивает золотом)`, 'ok');
  };
  const removeWatch = (a: number) => setWatch(watch.filter((w) => w.a !== a));

  /* v0.70: правка байта из стены — ввод в ДЕСЯТИЧНОМ виде (0–255) или 0x-hex (0x00–0xFF);
     после записи снимок перечитывается сразу — записанный байт подсветится красным */
  const writeWallByte = (off: number, raw: string) => {
    const sIn = raw.trim();
    if (!sIn) { setWallEdit(null); return; }
    const v = sIn.toLowerCase().startsWith('0x') ? parseHex(sIn) : Number(sIn);
    if (v === null || !Number.isFinite(v) || !Number.isInteger(v) || v < 0 || v > 255) {
      toast('Значение байта — число 0…255 (или 0x00…0xFF)', 'err');
      return;
    }
    const heap = getHeap();
    if (!heap) return;
    if (writeAt(heap, off, 'u8', v)) {
      setWallEdit(null);
      refreshWall();
      toast(`В 0x${hex8(off)} записано ${v} (0x${v.toString(16).toUpperCase().padStart(2, '0')}) — если это жизни, они изменятся сразу`, 'ok');
    } else toast('Запись не удалась — адрес вне памяти', 'err');
  };

  /* ---------- ЗАМОРОЗКА: периодически вписываем запомненное значение обратно ---------- */
  useEffect(() => {
    const keys = Object.keys(frozen);
    if (!keys.length) return;
    const iv = setInterval(() => {
      const heap = getHeap();
      if (!heap) return;
      for (const k of keys) {
        const a = Number(k);
        const v = frozenRef.current[a];
        const cur = readAt(heap, a, t);
        if (cur !== null && cur !== v) writeAt(heap, a, t, v);
      }
    }, FREEZE_MS);
    return () => clearInterval(iv);
  }, [frozen, t]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- ЖИВЫЕ ЗНАЧЕНИЯ в списке результатов (для цепочек — все позиции) ---------- */
  useEffect(() => {
    if (!addrsRef.current || !addrsRef.current.length) return;
    const iv = setInterval(() => {
      const heap = getHeap();
      const addrs = addrsRef.current;
      if (!heap || !addrs) return;
      const n = Math.min(ROWS, addrs.length);
      const out: Row[] = [];
      for (let i = 0; i < n; i++) {
        const vs = readRowVals(heap, addrs[i]);
        if (vs) out.push({ a: addrs[i], v: vs });
      }
      setRows(out);
    }, VALS_MS);
    return () => clearInterval(iv);
  }, [t, res]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshRowsNow = () => {
    const heap = getHeap();
    const addrs = addrsRef.current;
    if (!heap || !addrs) return;
    const out: Row[] = [];
    for (let i = 0; i < Math.min(ROWS, addrs.length); i++) {
      const vs = readRowVals(heap, addrs[i]);
      if (vs) out.push({ a: addrs[i], v: vs });
    }
    setRows(out);
  };

  const applyResult = (r: { addrs: Uint32Array | null; count: number; overflow: boolean }, ty: CodeType = t) => {
    addrsRef.current = r.addrs;
    setRes({ count: r.count, overflow: r.overflow, unknown: r.addrs === null });
    setRows([]);
    setCondAddr(null);
    setEditAddr(null);
    setEditPos(0); // v0.197: выбранная позиция цепочки сбрасывается вместе с правкой
    setPosSel({});
    const heap = getHeap();
    if (r.addrs && heap) {
      const out: Row[] = [];
      for (let i = 0; i < Math.min(ROWS, r.addrs.length); i++) {
        const vs = readRowVals(heap, r.addrs[i], ty);
        if (vs) out.push({ a: r.addrs[i], v: vs });
      }
      setRows(out);
    }
  };

  const doScan = async (kind: FilterKind, isFirst: boolean, tOverride?: CodeType, vOverride?: string) => {
    if (busy) return;
    const heap = getHeap();
    if (!heap) { toast('Ядро ещё не поднялось — дайте игре запуститься', 'err'); return; }
    const ty = tOverride ?? t; // v0.71: переводчик цифр ищет гарантированно «1 байт», не дожидаясь ререндера
    /* v0.69: в строке можно ввести 2–4 значения через пробел — ПОСЛЕДОВАТЕЛЬНОСТЬ.
       Первый поиск задаёт ширину цепочки; фильтры обязаны держать ту же ширину.
       v0.72: vOverride — ЯВНОЕ значение из переводчика цифр: клик по кандидату ищет
       именно его, а не старое содержимое строки (стейтовое замыкание это ломало). */
    const seq = parseVals(vOverride ?? (isFirst ? val : fVal));
    const wantN = isFirst ? Math.min(MAX_SEQ, Math.max(1, seq.length || 1)) : (stRef.current?.seqN ?? 1);
    if (seq.length > MAX_SEQ) { toast(`Максимум ${MAX_SEQ} значения подряд`, 'err'); return; }
    const valueOps = !(['changed', 'unchanged', 'inc', 'dec'] as FilterKind[]).includes(kind);
    if (kind === 'exact' && !seq.length) { toast(isFirst ? 'Введите число (или 2–4 через пробел — последовательность)' : 'Введите число', 'err'); return; }
    if (!isFirst && valueOps && seq.length !== wantN) {
      toast(wantN > 1 ? `Эта последовательность ищет ${wantN} значений подряд — введите ровно ${wantN} числа через пробел` : 'Введите одно число', 'err');
      return;
    }
    setBusy(true);
    setProg({ d: 0, n: 1 });
    try {
      const { result, state } = await runScan(getHeap, isFirst ? null : stRef.current, ty, kind, seq[0] ?? 0, (d, n) => setProg({ d, n }), seq);
      stRef.current = state;
      applyResult(result, ty);
      if (result.overflow) toast(`Совпадений больше ${SCAN_CAP.toLocaleString('ru-RU')} — сузьте поиск фильтром`, 'err');
      else if (kind === 'exact' && isFirst) toast(state.seqN > 1 ? `Мест, где все ${state.seqN} значения лежат подряд: ${result.count.toLocaleString('ru-RU')}` : `Совпадений: ${result.count.toLocaleString('ru-RU')}`, 'ok');
      else if (kind === 'changed' && isFirst) toast('Снимок памяти снят — меняйте значение в игре и фильтруйте', 'ok');
      else toast(`Осталось совпадений: ${result.count.toLocaleString('ru-RU')}`, 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Поиск не удался', 'err');
    } finally {
      setBusy(false);
      setProg(null);
    }
  };

  const resetScan = () => {
    stRef.current = null;
    addrsRef.current = null;
    setRes(null);
    setRows([]);
    setFrozen({});
    setCondAddr(null);
    setEditAddr(null);
    setEditPos(0); // v0.197
    setPosSel({});
  };

  /* v0.72 БАГФИКС ПЕРЕВОДЧИКА: раньше клик по кандидату (1) ВСЕГДА запускал первый
     поиск заново, ломая идущую сессию, и (2) искал не переведённое значение, а
     СТАРОЕ содержимое строки значения — setVal не меняет val в текущем замыкании,
     поэтому «искать 115» на деле искал прежний ввод (например «3»), и фильтр
     среди найденных потом давал 0. Теперь значение передаётся в поиск ЯВНО:
     сессии нет — первый поиск (тип «1 байт»); сессия идёт — ФИЛЬТР «среди
     найденных» с этим значением (тип поиска сохраняется), ничего не сбрасывается. */
  const runTranslated = (v: number) => {
    if (busy) return;
    const vStr = String(v);
    const s = stRef.current;
    if (!s && !res) {
      setT('u8');
      setVal(vStr);
      void doScan('exact', true, 'u8', vStr);
    } else {
      const ty: CodeType = s?.t ?? 'u8';
      setT(ty);
      setFKind('exact');
      setFVal(vStr);
      void doScan('exact', false, ty, vStr);
    }
  };

  const trCands = digitCandidates(Number(trIn));
  const trNum = Number(trFound);
  const trHints = byteDecodes(trNum);
  /* v0.72: идёт ли уже поиск — в этом случае кандидаты переводчика фильтруют среди найденных */
  const trSessionActive = !!stRef.current || !!res;

  const writeRow = (baseA: number, pos: number, raw: string) => {
    const v = Number(raw);
    if (!Number.isFinite(v)) { toast('Введите число', 'err'); return; }
    const heap = getHeap();
    if (!heap) return;
    /* v0.197: правится ВЫБРАННАЯ позиция цепочки (адрес = начало + позиция × размер типа);
       для одиночного значения (pos 0) — как раньше */
    const a = baseA + pos * typeSize(t);
    if (writeAt(heap, a, t, v)) {
      setRows((rs) => rs.map((r) => (r.a === baseA ? { ...r, v: r.v.map((x, i) => (i === pos ? v : x)) } : r)));
      setFrozen((f) => (a in f ? { ...f, [a]: v } : f));
      toast(`Записано ${v} в 0x${hex8(a)}${pos > 0 ? ` — позиция ${pos + 1} цепочки` : ''} — если адрес найден верно, игра отреагирует сразу`, 'ok');
    } else toast('Запись не удалась — адрес вне памяти', 'err');
  };

  /* v0.197: адрес заморозки — ВЫБРАННАЯ позиция цепочки (морозится точный адрес позиции) */
  const toggleFreeze = (a: number, val?: number) => {
    setFrozen((f) => {
      const next = { ...f };
      if (a in next) delete next[a];
      else {
        const cur = val ?? rows.find((r) => r.a === a)?.v[0];
        if (cur === undefined) { toast('Сначала перечитайте значения — адрес не в списке', 'err'); return f; }
        next[a] = cur;
      }
      return next;
    });
  };

  /* v0.196: condCode собирается сразу двухфазным, когда включён «было → стало»:
     «RPC1:…:gt:0>RPC1:…:eq:0>N» — копия и база кодов получают верный код без ручной правки.
     v0.198: у ОДНОФАЗНОГО условия поле «ДЕРЖАТЬ» (у спрайтовых — «виден N с подряд»)
     сериализуется хвостом «>N».
     v0.201: спрайтовое условие с мультивыбором — condVal «66+71+80» превращается в
     MemCond { v: 66, tiles: [66,71,80] } и сериализуется списком «…:oam:66+71+80».
     v0.203: условие-РАСПОЛОЖЕНИЕ — condVal с точками «222@121.65+230@142.65» превращается
     в MemCond { spots: [...] } и сериализуется «…:oam:222@121.65+230@142.65».
     v0.204: op 'bg' («тайл фона») — тот же синтаксис, координаты = КЛЕТКИ nametable
     «222@12.5+230@13.5»; isSpr покрывает оба сканерных режима (👾/🖼). */
  const isSpr = condOp === 'oam' || condOp === 'bg';
  const oamParts = isSpr && condAddr !== null ? condVal.split('+').map((x) => x.trim()).filter(Boolean) : [];
  const condTiles = oamParts.length > 1 && oamParts.every((p) => /^\d+$/.test(p))
    ? oamParts.map((x) => Math.min(255, Math.floor(Number(x))))
    : null;
  const condSpots = oamParts.length > 0 && oamParts.some((p) => p.includes('@'))
    ? oamParts.map((p): { tile: number; x?: number; y?: number } | null => {
        const m = /^(\d+)@(\d+)\.(\d+)$/.exec(p);
        if (m) return { tile: Math.min(255, Math.floor(Number(m[1]))), x: Math.min(255, Math.floor(Number(m[2]))), y: Math.min(255, Math.floor(Number(m[3]))) };
        return /^\d+$/.test(p) ? { tile: Math.min(255, Math.floor(Number(p))) } : null; // без @ = «где угодно»
      }).filter((s): s is { tile: number; x?: number; y?: number } => !!s)
    : null;
  const condMem = (): MemCond => isSpr
    ? condSpots && condSpots.length
      ? { a: condAddr ?? 0, t, op: condOp, v: condSpots[0].tile, spots: condSpots }
      : { a: condAddr ?? 0, t, op: condOp, v: condTiles?.[0] ?? 0, ...(condTiles && condTiles.length > 1 ? { tiles: condTiles } : {}) }
    : { a: condAddr ?? 0, t, op: condOp, v: Number(condVal) || 0 };
  const condCode = condAddr !== null ? formatCond(condTwo
    ? {
        ...condMem(),
        then: { a: condAddr, t, op: condThenOp, v: Number(condThenVal) || 0 },
        holdSec: Number.isFinite(Number(condHold)) && Number(condHold) > 0 ? Math.min(60, Math.round(Number(condHold))) : 0,
      }
    : { ...condMem(), holdSec: Number.isFinite(Number(condHold)) && Number(condHold) > 0 ? Math.min(60, Math.round(Number(condHold))) : 0 }) : '';
  const condValid = condAddr !== null
    && (isSpr
      ? oamParts.length > 0 && (condTiles === null || condTiles.length > 0) && (condSpots === null || condSpots.length > 0) // тайл, список или расположение
      : condVal.trim() !== '' && Number.isFinite(Number(condVal)))
    && (!condTwo || (condThenVal.trim() !== '' && Number.isFinite(Number(condThenVal))));
  const toggleCondTwo = () => {
    setCondTwo((v) => {
      if (!v) { setCondThenOp('eq'); setCondThenVal('0'); setCondHold('0'); } // свежие поля «стало» при включении
      return !v;
    });
    sfx.click();
  };

  const copyCond = async () => {
    if (!condValid) return;
    try {
      await navigator.clipboard.writeText(condCode);
      /* v0.122: код сразу уезжает в БАЗУ КОДОВ (номер, платформа, игра) — по номеру
         донатер укажет его в донате «… ПАКОСТЬ КОД_ПОБЕДЫ КОД_ПОРАЖЕНИЯ». Дубликат
         не создаётся — вернётся номер уже лежащего кода. Название/подпись правятся
         в окне «Коды» редактора заданий. */
      const { num, fresh } = addCode(condCode, plat ?? '?', romName || 'Без названия');
      toast(fresh
        ? `Код условия скопирован — и добавлен в базу кодов под №${num} (название/подпись правятся в окне «Коды» редактора заданий)`
        : `Код условия скопирован — он уже лежит в базе кодов под №${num}`,
        'ok');
    } catch {
      toast('Браузер не дал скопировать сам — выделите код ниже и скопируйте вручную', 'err');
    }
  };

  const wallGo = (raw: string) => {
    const n = parseHex(raw);
    if (n === null) { toast('Адрес — шестнадцатеричное число, например 001AB2C8', 'err'); return; }
    prevWallRef.current = null;
    setWallAddr(n);
  };

  /* v0.72: ЗАКРЕПИТЬ СТЕНУ ПОД ИГРОЙ — окно сворачивается, стена живёт отдельной
     панелью снизу экрана: идёте по игре и сразу видите, какие байты меняются
     (красным). «Вернуть в окно» — обратно в CodeSearch. */
  const pinWall = () => {
    setWallPinned(true);
    setMin(true);
    sfx.click();
    toast('Стена закреплена под игрой — изменения байт подсвечиваются красным; «Вернуть в окно» — кнопка на панели', 'ok');
  };
  const unpinWall = () => {
    setWallPinned(false);
    setMin(false);
    sfx.click();
    toast('Стена возвращена в окно CodeSearch', 'ok');
  };

  const condSel = condAddr !== null
    ? rows.find((r) => r.a === condAddr) // адрес начала цепочки или одиночное значение
      ?? rows.find((r) => condAddr > r.a && condAddr < r.a + r.v.length * typeSize(t)) // позиция внутри цепочки
    : undefined;

  /* ---------- v0.72: дамп стены — общий для окна и закреплённой панели ---------- */
  const wallDump = wallView ? (
    <div className="font-mono text-[10px] leading-[1.5]">
      {Array.from({ length: Math.min(WALL_ROWS, Math.ceil(wallView.cur.length / 16)) }).map((_, row) => {
        const off = wallView.off + row * 16;
        const bytes = Array.from(wallView.cur.subarray(row * 16, row * 16 + 16));
        return (
          <div key={row} className="whitespace-pre">
            <span className="text-sky">{hex8(off)}</span>
            {'  '}
            {bytes.map((b, i) => {
              const boff = wallView.off + row * 16 + i;
              if (wallEdit?.off === boff) {
                return (
                  <input
                    key={i}
                    autoFocus
                    className="field-in inline-block w-[38px] px-0.5 py-0 text-[10px] font-mono text-center align-baseline"
                    value={wallEdit.raw}
                    placeholder={String(b)}
                    title={`0x${hex8(boff)} — число 0–255 или 0x00–0xFF (Enter — записать, Esc — отмена)`}
                    onChange={(e) => setWallEdit({ off: boff, raw: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') writeWallByte(boff, wallEdit.raw);
                      else if (e.key === 'Escape') setWallEdit(null);
                    }}
                    onBlur={() => setWallEdit(null)}
                  />
                );
              }
              return (
                <button
                  key={i}
                  onClick={() => setWallEdit({ off: boff, raw: String(b) })}
                  title={`0x${hex8(boff)} · DEC ${b} · 0x${b.toString(16).padStart(2, '0').toUpperCase()} — клик, чтобы вписать своё значение`}
                  className={`cursor-pointer hover:text-gold ${wallView.prev && wallView.prev[row * 16 + i] !== b ? 'text-coral' : 'text-paper/85'}`}
                >
                  {b.toString(16).padStart(2, '0').toUpperCase()}
                  {i < 15 ? ' ' : ''}
                </button>
              );
            })}
            {'  '}
            <span className="text-faint">{bytes.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '·')).join('')}</span>
          </div>
        );
      })}
    </div>
  ) : (
    <div className="tick-label text-faint py-4 text-center">ждём память ядра…</div>
  );

  /* ---------- v0.72: ЗАКРЕПЛЁННАЯ СТЕНА — панель снизу экрана поверх страницы эмулятора.
     Видна, когда стена закреплена И окно свёрнуто: игра целиком видна сверху,
     дамп живёт снизу и подсвечивает изменения байт прямо во время игры.
     v0.199: стена и СЛЕДИЛКА живут в ОДНОЙ нижней колонке (bottomDock), друг над другом. ---------- */
  const watchRows = (
    <div className="space-y-1">
      {watch.map((w) => {
        const v = watchVals[w.a];
        /* v0.201: МИГАНИЕ — строка вспыхивает золотом на ~1.2 с при СМЕНЕ значения
           (ключ = адрес+время вспышки → CSS-анимация перезапускается на каждую смену) */
        const fl = watchFlash[w.a];
        const hot = !!fl && Date.now() - fl < 1400;
        return (
          <div key={`${w.a}-${fl ?? 0}`} className={`flex items-center gap-2 flex-wrap text-[11px] px-1 -mx-1 ${hot ? 'watch-flash' : ''}`}>
            <span className="font-mono text-sky shrink-0">0x{hex8(w.a)}</span>
            <span className="tick-label text-faint shrink-0">{CODE_TYPE_LABEL[w.t]}</span>
            <span className="font-mono text-paper shrink-0">{v === null || v === undefined ? '—' : v.toLocaleString('ru-RU')}</span>
            {typeof v === 'number' && Number.isFinite(v) && <span className="font-mono text-faint shrink-0">0x{v.toString(16).toUpperCase().padStart(typeSize(w.t) * 2, '0')}</span>}
            <span className="flex-1" />
            <button className="px-1 text-faint hover:text-gold cursor-pointer" title={`Сделать условием задания по адресу 0x${hex8(w.a)} (сейчас там ${v ?? '?'})`} onClick={() => { setCondAddr(w.a); setCondVal(v === null || v === undefined ? '' : String(v)); setCondOp('eq'); sfx.click(); }}>🎯</button>
            <button className="px-1 text-faint hover:text-coral cursor-pointer" title="Убрать из следилки" onClick={() => { removeWatch(w.a); sfx.click(); }}>✕</button>
          </div>
        );
      })}
    </div>
  );
  const watchDock = watchPinned && min && watch.length > 0 ? (
    <div className="border-t-[3px] border-gold/60 bg-[#0b0e1c] flex flex-col shadow-[0_-10px_36px_rgba(0,0,0,0.65)]">
      <div className="flex items-center gap-1.5 flex-wrap px-2 py-1.5 border-b-2 border-edge/60">
        <span className="text-gold shrink-0">⭐</span>
        <button
          className="font-display text-[11px] uppercase tracking-wider text-teal cursor-pointer hover:text-gold whitespace-nowrap"
          onClick={() => { setMin(false); sfx.click(); }}
          title="Развернуть CodeSearch — поиск, результаты и заморозка сохранены"
        >
          CodeSearch{busy ? ' · поиск…' : res ? ` · ${res.count.toLocaleString('ru-RU')}${res.overflow ? '+' : ''}` : ''}
        </button>
        <span className="font-pixel text-[8px] text-gold uppercase shrink-0">следилка · закреплена под игрой · {watch.length}</span>
        <GhostBtn small onClick={() => { setWatchPinned(false); sfx.click(); }} title="Вернуть следилку в окно CodeSearch">⇱ Вернуть в окно</GhostBtn>
        <GhostBtn small onClick={tryClose} title={closeArm ? 'CodeSearch и следилка ЗАКРОЮТСЯ — нажать ещё раз' : 'Закрыть CodeSearch вместе со следилкой (двухшаговое)'}>{closeArm ? <span className="text-coral font-bold">✕!</span> : Ic.cross(11)}</GhostBtn>
      </div>
      <div className="overflow-y-auto px-2 py-1.5">{watchRows}</div>
    </div>
  ) : null;
  const wallDock = wallPinned && min && wallOpen ? (
    <div className="border-t-[3px] border-edge bg-[#0b0e1c] max-h-[46vh] flex flex-col shadow-[0_-10px_36px_rgba(0,0,0,0.65)]">
      <div className="flex items-center gap-1.5 flex-wrap px-2 py-1.5 border-b-2 border-edge/60">
        <span className="text-teal shrink-0">{Ic.chip(14)}</span>
        <button
          className="font-display text-[11px] uppercase tracking-wider text-teal cursor-pointer hover:text-gold whitespace-nowrap"
          onClick={() => { setMin(false); sfx.click(); }}
          title="Развернуть CodeSearch — поиск, результаты и заморозка сохранены"
        >
          CodeSearch{busy ? ' · поиск…' : res ? ` · ${res.count.toLocaleString('ru-RU')}${res.overflow ? '+' : ''}` : ''}
        </button>
        {Object.keys(frozen).length > 0 && <span className="text-sky text-[11px] shrink-0" title={`Заморожено адресов: ${Object.keys(frozen).length} — значения вписываются обратно даже в закреплённой стене`}>❄{Object.keys(frozen).length}</span>}
        <span className="font-pixel text-[8px] text-gold uppercase shrink-0">стена кода · закреплена под игрой</span>
        <input className="field-in w-28 px-2 py-1 text-[11px] font-mono" placeholder="001AB2C8" value={wallIn}
          onChange={(e) => setWallIn(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') wallGo(wallIn); }} />
        <GhostBtn small onClick={() => wallGo(wallIn)}>Перейти</GhostBtn>
        <GhostBtn small onClick={() => { prevWallRef.current = null; setWallAddr(Math.max(0, wallAddr - 0x1000)); }} title="−4 КБ">▲▲</GhostBtn>
        <GhostBtn small onClick={() => { prevWallRef.current = null; setWallAddr(Math.max(0, wallAddr - 16)); }} title="−строка">▲</GhostBtn>
        <GhostBtn small onClick={() => { prevWallRef.current = null; setWallAddr(wallAddr + 16); }} title="+строка">▼</GhostBtn>
        <GhostBtn small onClick={() => { prevWallRef.current = null; setWallAddr(wallAddr + 0x1000); }} title="+4 КБ">▼▼</GhostBtn>
        <label className="flex items-center gap-1 tick-label text-faint cursor-pointer">
          <input type="checkbox" checked={wallLive} onChange={(e) => setWallLive(e.target.checked)} /> живой
        </label>
        <GhostBtn small onClick={unpinWall} title="Убрать стену из нижней панели обратно в окно CodeSearch">⇱ Вернуть в окно</GhostBtn>
        <GhostBtn small onClick={tryClose} title={closeArm ? 'CodeSearch и стена ЗАКРОЮТСЯ — нажать ещё раз' : 'Закрыть CodeSearch вместе со стеной (двухшаговое)'}>{closeArm ? <span className="text-coral font-bold">✕!</span> : Ic.cross(11)}</GhostBtn>
      </div>
      <div className="overflow-y-auto px-2 pb-2">
        <div className="overflow-x-auto border border-edge bg-[#05070f] p-2">{wallDump}</div>
      </div>
    </div>
  ) : null;

  /* ---------- v0.69: СВЁРНУТЫЙ ВИД — маленькая плашка в углу, поиск живёт.
     v0.199: стена и следилка делят ОДНУ нижнюю панель (колонка друг над другом) ---------- */
  if (min) {
    const dockOn = (wallPinned && wallOpen) || (watchPinned && watch.length > 0);
    return (
      <>
        {!dockOn && (
          <div className="fixed left-2 bottom-2 sm:left-3 sm:bottom-3 z-40 pixel-panel pixel-corners border-2 border-edge bg-[#0b0e1c] px-2.5 py-1.5 flex items-center gap-2 max-w-[calc(100vw-1rem)]">
            <span className="text-teal shrink-0">{Ic.chip(14)}</span>
            <button
              className="font-display text-[11px] uppercase tracking-wider text-teal cursor-pointer hover:text-gold whitespace-nowrap"
              onClick={() => { setMin(false); sfx.click(); }}
              title="Развернуть CodeSearch — поиск, результаты и заморозка сохранены"
            >
              CodeSearch{busy ? ' · поиск…' : res ? ` · ${res.count.toLocaleString('ru-RU')}${res.overflow ? '+' : ''}` : ''}
            </button>
            {Object.keys(frozen).length > 0 && <span className="text-sky text-[11px] shrink-0" title={`Заморожено адресов: ${Object.keys(frozen).length} — значения вписываются обратно даже в свёрнутом виде`}>❄{Object.keys(frozen).length}</span>}
            {watch.length > 0 && <span className="text-gold text-[11px] shrink-0" title={`⭐ Следилка: ${watch.length} — закрепи под игрой или разверни CodeSearch`}>⭐{watch.length}</span>}
            <GhostBtn small onClick={tryClose} title={closeArm ? 'Поиск ПРОПАДЁТ — нажать ещё раз, чтобы закрыть' : 'Закрыть (поиск будет сброшен)'}>
              {closeArm ? <span className="text-coral font-bold">✕!</span> : Ic.cross(11)}
            </GhostBtn>
          </div>
        )}
        {dockOn && (
          <div className="fixed left-0 right-0 bottom-0 z-40 flex flex-col max-h-[64vh]">
            {watchDock}
            {wallDock}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-[rgba(3,4,10,0.82)] flex items-start justify-center p-3 sm:p-6 overflow-y-auto">
      <div className="w-full max-w-4xl pixel-panel pixel-corners border-[3px] border-edge bg-[#0b0e1c] my-auto">
        {/* шапка */}
        <div className="flex items-center gap-3 px-4 py-3 border-b-[3px] border-edge">
          <span className="text-teal">{Ic.chip(18)}</span>
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-sm uppercase tracking-wider text-teal">CodeSearch — память эмулятора</h2>
            <div className="tick-label text-faint truncate">
              {romName} · {heapReady ? `память ядра ${(heapLen / 1024 / 1024).toFixed(1)} МБ — игра работает, играйте и меняйте значения` : 'ядро ещё не готово — запустите ром и подождите пару секунд'}
            </div>
          </div>
          <GhostBtn onClick={() => { setMin(true); sfx.click(); }} title="Свернуть в плашку в углу — поиграйте в игру и вернитесь: поиск, результаты и заморозка сохранятся">▾</GhostBtn>
          <GhostBtn onClick={tryClose} title={closeArm ? 'Поиск ПРОПАДЁТ — нажать ещё раз, чтобы закрыть' : 'Закрыть (игра продолжит работать)'}>{closeArm ? <span className="text-coral font-bold">✕!</span> : Ic.cross(13)}</GhostBtn>
        </div>

        <div className="p-4 space-y-4">
          {/* ---------- ПОИСК ---------- */}
          <div className="border-2 border-edge px-3 py-3 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-pixel text-[8px] text-gold uppercase shrink-0">шаг 1 · поиск</span>
              <select className="field-in px-2 py-1.5 text-[11px]" value={t} onChange={(e) => { setT(e.target.value as CodeType); resetScan(); }} title="Размер и тип значения в памяти">
                {(Object.keys(CODE_TYPE_LABEL) as CodeType[]).map((k) => <option key={k} value={k}>{CODE_TYPE_LABEL[k]}</option>)}
              </select>
              <input className="field-in w-44 px-2 py-1.5 text-[12px]" placeholder="значение или 2–4 через пробел" value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void doScan('exact', true); }} />
              <PxBtn color="teal" small disabled={busy || !heapReady} onClick={() => void doScan('exact', true)} title="Найти ВСЕ адреса памяти, где лежит это значение">
                {stRef.current ? '↻ Поиск заново' : 'Первый поиск'}
              </PxBtn>
              <GhostBtn small onClick={() => void doScan('changed', true)} disabled={busy || !heapReady} title="Снять снимок памяти и искать дальше по ИЗМЕНЕНИЯМ — когда число не видно на экране (полоска босса, флаг оружия)">
                Неизвестное значение
              </GhostBtn>
            </div>
            {stRef.current && (
              <div className="flex items-center gap-2 flex-wrap pt-1.5 border-t border-edge/60">
                <span className="font-pixel text-[8px] text-gold uppercase shrink-0">шаг 2 · среди найденных</span>
                <select className="field-in px-2 py-1.5 text-[11px]" value={fKind} onChange={(e) => setFKind(e.target.value as FilterKind)}>
                  <option value="exact">= значению</option>
                  <option value="ne">≠ значению</option>
                  <option value="gt">&gt; значения</option>
                  <option value="lt">&lt; значения</option>
                  <option value="ge">≥ значения</option>
                  <option value="le">≤ значения</option>
                  <option value="changed">изменилось</option>
                  <option value="unchanged">не изменилось</option>
                  <option value="inc">выросло</option>
                  <option value="dec">уменьшилось</option>
                </select>
                {!(['changed', 'unchanged', 'inc', 'dec'] as FilterKind[]).includes(fKind) ? (
                  <input className="field-in w-44 px-2 py-1.5 text-[12px]" placeholder={seqN > 1 ? `${seqN} значения через пробел` : 'новое значение'} value={fVal} onChange={(e) => setFVal(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void doScan(fKind, false); }} />
                ) : (
                  <span className="tick-label text-faint">значение не нужно — меняйте его в игре и жмите кнопку</span>
                )}
                <PxBtn color="gold" small disabled={busy || !heapReady} onClick={() => void doScan(fKind, false)}>Искать среди найденных</PxBtn>
                <GhostBtn small onClick={resetScan} title="Забыть результаты и начать с нуля">Сброс</GhostBtn>
              </div>
            )}
            {busy && prog && (
              <div className="pt-1">
                <div className="h-2 bg-[#05070f] border border-edge overflow-hidden">
                  <div className="h-full bg-teal transition-all" style={{ width: `${Math.round((prog.d / Math.max(1, prog.n)) * 100)}%` }} />
                </div>
                <div className="tick-label text-faint mt-0.5">сканирование памяти… {(prog.d / 1024 / 1024).toFixed(0)} / {(prog.n / 1024 / 1024).toFixed(0)} МБ</div>
              </div>
            )}
            <p className="text-[10.5px] text-dim leading-tight">
              Как в ArtMoney: ищете «5» (жизней пять) → в игре теряете жизнь → ищете «4» среди найденных → повторяете, пока не останутся 1–3 адреса.
              «Неизвестное значение» — когда число не видно: снимок памяти, потом «изменилось / выросло / уменьшилось» после каждого изменения в игре.
              <b className="text-paper"> Последовательность:</b> введите 2–4 числа через пробел — найдутся места, где они лежат в памяти ПОДРЯД
              (например, текущее HP и максимум рядом — так ищут HP юнитов во Front Mission 3); фильтр тоже принимает столько же чисел;
              в результатах видна вся цепочка, и <b className="text-paper">каждая цифра — свой адрес</b>: кликните по нужной цифре
              (она подсветится) — ✏ правит, ❄ морозит, 🎯 делает условием задания ИМЕННО её позицию.
              <b className="text-paper"> Число не находится совсем?</b> Переведите его в «переводчике цифр» ниже — некоторые игры хранят
              номер тайла цифры (3 жизни в Darkwing Duck = 115) — или ищите через «Неизвестное значение».
              {' '}Чтобы поменять значение в игре — <b className="text-teal">сверните окно кнопкой ▾</b> и разверните обратно: поиск сохранится.
            </p>
          </div>

          {/* ---------- РЕЗУЛЬТАТЫ ---------- */}
          {res && (
            <div className="border-2 border-edge px-3 py-3 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-pixel text-[8px] text-gold uppercase">совпадений</span>
                <span className="font-display text-[13px] text-paper">{res.count.toLocaleString('ru-RU')}{res.overflow ? '+' : ''}</span>
                {res.unknown && <span className="tick-label text-sky">снимок снят — меняйте значение в игре и фильтруйте «изменилось»</span>}
                {res.overflow && <span className="tick-label text-coral">слишком много — сузьте поиск фильтром</span>}
                {!res.unknown && rows.length > 0 && <GhostBtn small onClick={refreshRowsNow} title="Перечитать значения найденных адресов">↻ Значения</GhostBtn>}
              </div>
              {rows.length > 0 && (
                <div className="max-h-[240px] overflow-y-auto border border-edge">
                  <table className="w-full text-[11px] font-mono">
                    <thead className="sticky top-0 bg-[#0b0e1c]">
                      <tr className="text-faint text-left">
                        <th className="px-2 py-1 font-normal">адрес</th>
                        <th className="px-2 py-1 font-normal">значение</th>
                        <th className="px-2 py-1 font-normal text-right">✏ править · ❄ морозить · 👁 стена · 🎯 условие</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.a} className={`border-t border-edge/50 ${condAddr !== null && condAddr >= r.a && condAddr < r.a + Math.max(1, r.v.length) * typeSize(t) ? 'bg-gold/10' : ''}`}>
                          <td className="px-2 py-1 text-sky">0x{hex8(r.a)}{r.v.length > 1 ? <span className="text-faint"> +0…{r.v.length - 1}</span> : ''}</td>
                          <td className="px-2 py-1 text-paper">
                            {editAddr === r.a ? (
                              <input autoFocus className="field-in w-24 px-1.5 py-0.5 text-[11px]" value={editVal} onChange={(e) => setEditVal(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') { writeRow(r.a, editPos, editVal); setEditAddr(null); } if (e.key === 'Escape') setEditAddr(null); }} />
                            ) : (
                              /* v0.197: КАЖДАЯ цифра цепочки — отдельная кнопка: клик выбирает
                                 позицию (подсветка) и открывает правку ИМЕННО её адреса */
                              <span className="inline-flex flex-wrap items-center">
                                {r.v.map((x, i) => (
                                  <button key={i}
                                    className={`cursor-pointer hover:text-gold ${(posSel[r.a] ?? 0) === i ? 'text-gold underline decoration-dotted' : ''}`}
                                    title={r.v.length > 1
                                      ? `Позиция ${i + 1} из ${r.v.length} · адрес 0x${hex8(r.a + i * typeSize(t))} — клик: править это значение, ✏/❄/🎯 ниже действуют на него`
                                      : 'Клик — править значение'}
                                    onClick={() => { setPosSel((m) => ({ ...m, [r.a]: i })); setEditAddr(r.a); setEditPos(i); setEditVal(String(x)); }}>
                                    {x}{i < r.v.length - 1 ? ' ·' : ''}
                                  </button>
                                ))}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1 text-right whitespace-nowrap">
                            {(() => {
                              const selP = posSel[r.a] ?? 0;
                              const selA = r.a + selP * typeSize(t);
                              const selV = r.v[selP];
                              return (
                                <>
                                  <button className={`px-1 cursor-pointer ${editAddr === r.a ? 'text-gold' : 'text-faint hover:text-paper'}`} title={`Править позицию ${selP + 1} (0x${hex8(selA)})`} onClick={() => { setEditAddr(r.a); setEditPos(selP); setEditVal(String(selV)); }}>✏</button>
                                  <button className={`px-1 cursor-pointer ${selA in frozen ? 'text-sky' : 'text-faint hover:text-sky'}`} title={selA in frozen ? 'Разморозить' : `Заморозить позицию ${selP + 1} (0x${hex8(selA)}): вписывать значение обратно, игра его не изменит`} onClick={() => toggleFreeze(selA, selV)}>❄</button>
                                  <button className="px-1 text-faint hover:text-gold cursor-pointer" title="Показать это место в стене кода" onClick={() => { setWallAddr(r.a); setWallIn(hex8(r.a)); setWallOpen(true); prevWallRef.current = null; }}>👁</button>
                                  <button className={`px-1 cursor-pointer ${watch.some((w) => w.a === selA) ? 'text-gold' : 'text-faint hover:text-gold'}`} title={`⭐ Подметить (0x${hex8(selA)}): адрес уедет в СЛЕДИЛКУ и будет обновляться вживую — выигрывай/проигрывай уровень и смотри, какое значение меняется в момент победы`} onClick={() => addWatch(selA)}>⭐</button>
                                  <button className={`px-1 cursor-pointer ${condAddr === selA ? 'text-gold' : 'text-faint hover:text-gold'}`} title={`Сделать условием задания по адресу 0x${hex8(selA)} (позиция ${selP + 1} — сейчас там ${selV})`} onClick={() => { setCondAddr(selA); setCondVal(String(selV)); setCondOp('eq'); }}>🎯</button>
                                </>
                              );
                            })()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {res.count > ROWS && <div className="px-2 py-1 tick-label text-faint">показаны первые {ROWS} — фильтруйте, чтобы сократить список</div>}
                </div>
              )}
              {Object.keys(frozen).length > 0 && <div className="tick-label text-sky">❄ заморожено адресов: {Object.keys(frozen).length} — значения вписываются обратно автоматически</div>}
            </div>
          )}

          {/* ---------- УСЛОВИЕ ЗАДАНИЯ ---------- */}
          {condAddr !== null && (
            <div className="border-2 border-gold/50 bg-gold/5 px-3 py-3 space-y-2">
              <div className="font-pixel text-[8px] text-gold uppercase">шаг 3 · условие задания (одно условие — одно задание)</div>
              <div className="flex items-center gap-2 flex-wrap text-[12px]">
                <span className="font-mono text-sky">0x{hex8(condAddr)}</span>
                <span className="tick-label text-faint">{condOp === 'oam' ? 'OAM-таблица NES' : condOp === 'bg' ? 'BG-nametable NES (32×30)' : CODE_TYPE_LABEL[t]}</span>
                {condOp !== 'oam' && condOp !== 'bg' && condSel !== undefined && <span className="tick-label text-faint">сейчас там: {condSel.v.join(' · ')}</span>}
                <select className="field-in px-2 py-1.5 text-[11px]" value={condOp} onChange={(e) => setCondOp(e.target.value as CodeOp)}>
                  {OPS.map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                  {/* v0.198: «спрайт на экране» и v0.204 «тайл фона» ставятся сканерами «👾 Спрайты»/«🖼 Фон», руками не выбирают */}
                  <option value="oam">👾 спрайт на экране</option>
                  <option value="bg">🖼 тайл фона (BG)</option>
                </select>
                <input className="field-in w-28 px-2 py-1.5 text-[12px]" value={condVal} onChange={(e) => setCondVal(e.target.value)} placeholder={condOp === 'oam' || condOp === 'bg' ? 'тайл, 66+71+80 или 222@121.65+230@142.65' : 'значение'} />
              </div>
              {condOp === 'bg' && (
                <p className="text-[10.5px] text-teal leading-tight">
                  🖼 РЕЖИМ ФОНА: адрес — начало nametable NES в памяти ядра (карта 32×30 клеток, в каждой — номер тайла),
                  «значение» — точки «тайл@клетка» («222@12.5» = тайл 222 в клетке (12,5)). Найдите их сканером «🖼 Фон» ниже.
                  <b className="text-paper"> Условие выполнится, когда в перечисленных клетках nametable будут лежать эти тайлы</b> —
                  так засчитываются крупные картинки-фоны (лицо Мияги и т.п.). Клетка привязана к nametable: на статичных
                  сценах это место на экране; в скроллящихся мирах — место «в мире».
                </p>
              )}
              {condOp === 'oam' && (
                <p className="text-[10.5px] text-teal leading-tight">
                  👾 РЕЖИМ СПРАЙТА: адрес — начало OAM-таблицы NES в памяти ядра (64 спрайта × 4 байта: Y, тайл, атрибуты, X),
                  «значение» — номер тайла. Найдите и то и другое сканером «👾 Спрайты» ниже (или стеной кода: строка из 64
                  четвёрок, второй байт каждой — тайл). В задании условие выполнится, когда тайл появится на экране.
                  <b className="text-paper"> МУЛЬТИВЫБОР (v0.201):</b> кликайте по нескольким спрайтам на картинке (золотые рамки) —
                  в коде будет СПИСОК через «+» («…:oam:66+71+80»), и условие выполнится, когда ХОТЬ ОДИН из выбранных тайлов виден
                  (босс из нескольких спрайтов, мигающий финал, «любой из трёх предметов»).
                </p>
              )}
              {/* v0.196: ДВУХФАЗНОЕ «БЫЛО → СТАЛО» — кнопка сразу в CodeSearch (как в редакторе заданий):
                 включил — оператор/значение выше становятся фазой 1 «БЫЛО», фаза 2 «СТАЛО» собирается ниже,
                 и «Скопировать код условия» отдаёт готовый двухфазный код «фаза1>фаза2>секунд». */}
              <div className="flex items-center gap-2 flex-wrap">
                <GhostBtn small onClick={toggleCondTwo} title="Двухфазное условие: сначала «было», затем «стало» (стандарт ретро-ачивок)">
                  {condTwo ? '− Двухфазное' : '+ Двухфазное (было → стало)'}
                </GhostBtn>
                <span className="text-[10px] text-faint">стандарт ретро-ачивок: СНАЧАЛА «было», ПОТОМ «стало»</span>
              </div>
              {condTwo && (
                <div className="space-y-1.5 border-2 border-[rgba(74,88,168,0.45)] px-2 py-2">
                  <div className="text-[10.5px] text-paper leading-tight">
                    <span className="font-pixel">БЫЛО:</span> фаза 1 — поля выше (для «было жив» поменяй оператор на «&gt;» и впиши стартовое значение, например 1).
                    <br /><span className="font-pixel">СТАЛО:</span> фаза 2 по ТОМУ ЖЕ адресу 0x{hex8(condAddr)} и тому же типу ({CODE_TYPE_LABEL[t]}) — засчитается только ПОСЛЕ «было»{Number(condHold) > 0 ? `, продержавшись ${condHold} с` : ''}.
                  </div>
                  <div className="flex items-center gap-2 flex-wrap text-[12px]">
                    <span className="text-[10px] text-faint font-pixel">СТАЛО:</span>
                    <select className="field-in px-2 py-1.5 text-[11px]" value={condThenOp} onChange={(e) => setCondThenOp(e.target.value as CodeOp)}>
                      {OPS.map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                    </select>
                    <input className="field-in w-28 px-2 py-1.5 text-[12px]" value={condThenVal} onChange={(e) => setCondThenVal(e.target.value)} placeholder="значение" />
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] text-faint font-pixel">ДЕРЖАТЬ:</span>
                    <input type="number" min={0} max={60} step={1} className="field-in w-16 px-2 py-1.5 text-[12px]" value={condHold} onChange={(e) => setCondHold(e.target.value)} title="Сколько секунд «стало» должно продержаться подряд (0 = сразу, ~1 с — два опроса по 500 мс)" />
                    <span className="text-[10px] text-faint">секунд (0 = сразу, ~1 с)</span>
                  </div>
                </div>
              )}
              {(condOp === 'oam' || condOp === 'bg') && !condTwo && (
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] text-faint font-pixel">ВИДЕН ПОДРЯД:</span>
                  <input type="number" min={0} max={60} step={1} className="field-in w-16 px-2 py-1.5 text-[12px]" value={condHold} onChange={(e) => setCondHold(e.target.value)} title={condOp === 'bg' ? 'Сколько секунд клетки nametable должны держать свои тайлы подряд (0 = сразу, ~1 с — два опроса по 500 мс)' : 'Сколько секунд тайл должен быть на экране подряд (0 = ~1 с, два опроса по 500 мс)'} />
                  <span className="text-[10px] text-faint">секунд (0 = сразу, ~1 с)</span>
                </div>
              )}
              <p className="text-[10.5px] text-dim leading-tight">
                {condTwo
                  ? <>Двухфазный код вставляется в редакторе заданий в поле «Зачёт по коду» или «Поражение по коду» — кнопка «Разобрать» распадёт его на «БЫЛО» и «СТАЛО» с полями правки. Задание зачтётся (или провалится), когда СНАЧАЛА выполнится «было» ({OP_LABEL[condOp]} {condVal || '…'}), а ЗАТЕМ «стало» ({OP_LABEL[condThenOp]} {condThenVal || '…'}){Number(condHold) > 0 ? `, продержавшись ${condHold} с` : ''}.</>
                  : <>Код вставляется в редакторе заданий в поле «Зачёт по коду» — тогда задание зачтётся само,
                    когда значение по адресу станет {OP_LABEL[condOp]} {condVal || '…'}; а в поле «Поражение по коду» —
                    наоборот, задание ПРОВАЛИТСЯ, когда условие выполнится (например, жизни равны 0).</>}
                {' '}Условие привязано к ЭТОМУ файлу рома и встроенному ядру эмулятора — другой дамп той же игры может не совпасть.
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <PxBtn color="gold" small disabled={!condValid} onClick={() => void copyCond()}>⧉ Скопировать код условия</PxBtn>
                <input readOnly className="field-in flex-1 min-w-[240px] px-2 py-1.5 text-[11px] font-mono text-gold" value={condCode} onFocus={(e) => e.target.select()} />
              </div>
            </div>
          )}

          {/* ---------- ПРОВЕРКА ГОТОВОГО КОДА ---------- */}
          <div className="border-2 border-edge px-3 py-3 space-y-1.5">
            <div className="font-pixel text-[8px] text-gold uppercase">проверить код условия</div>
            <div className="flex items-center gap-2 flex-wrap">
              <input className="field-in flex-1 min-w-[240px] px-2 py-1.5 text-[11px] font-mono" placeholder="RPC1:001AB2C8:u8:eq:3" value={pasteIn} onChange={(e) => { setPasteIn(e.target.value); setPasteErr(''); }} />
              <GhostBtn small onClick={() => {
                const c = parseCond(pasteIn);
                if (!c) { setPasteErr('Не похоже на код условия — формат: RPC1:АДРЕС:ТИП:ОПЕРАТОР:ЗНАЧЕНИЕ или двухфазный RPC1:…:gt:0>RPC1:…:eq:0>0'); return; }
                setPasteErr('');
                /* v0.196: двухфазный код проверяем целиком — обе фазы и удержание */
                toast(c.then
                  ? `Код верный (двухфазный): СНАЧАЛА 0x${hex8(c.a)} ${OP_LABEL[c.op]} ${c.v}, ЗАТЕМ 0x${hex8(c.then.a)} ${OP_LABEL[c.then.op]} ${c.then.v}${c.holdSec ? `, держать ${c.holdSec} с` : ''}`
                  : `Код верный: ${CODE_TYPE_LABEL[c.t]}, 0x${hex8(c.a)} ${OP_LABEL[c.op]} ${c.v}`, 'ok');
              }}>Проверить</GhostBtn>
            </div>
            {pasteErr && <p className="text-[10.5px] text-coral">{pasteErr}</p>}
          </div>

          {/* ---------- v0.71 ПЕРЕВОДЧИК ЦИФР ---------- */}
          <div className="border-2 border-edge px-3 py-3 space-y-2">
            <button className="flex items-center gap-1.5 cursor-pointer" onClick={() => { setTrOpen((v) => !v); sfx.click(); }}>
              <span className={`text-[10px] ${trOpen ? 'text-gold' : 'text-faint'}`}>{trOpen ? '▾' : '▸'}</span>
              <span className="font-pixel text-[8px] text-gold uppercase">переводчик цифр — когда число прямым поиском не находится</span>
            </button>
            {trOpen && (
              <>
                <p className="text-[10.5px] text-dim leading-tight">
                  Игра не всегда хранит число «как есть»: Darkwing Duck держит в памяти НОМЕР ТАЙЛА цифры на экране —
                  тайлы цифр 0–9 в NES-чри начинаются с 0x70, поэтому 3 жизни = 0x70+3 = 0x73 = <b className="text-paper">115</b>:
                  поиск «3» пуст, а «115» находит. Введите число с экрана — переводчик предложит кандидатов.
                  <b className="text-paper"> Поиска ещё нет</b> — кнопка кандидата запустит первый поиск (тип «1 байт»);
                  <b className="text-paper"> поиск уже идёт</b> — значение будет искаться СРЕДИ НАЙДЕННЫХ, как в «шаге 2»
                  (сессия не сбрасывается). Не нашёлся ни один кандидат — число спрятано хитрее: берите
                  «Неизвестное значение» (снимок → меняйте в игре → «изменилось/уменьшилось») — оно находит величину при ЛЮБОМ кодировании.
                </p>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="tick-label text-faint shrink-0">на экране число</span>
                  <input className="field-in w-20 px-2 py-1.5 text-[12px]" value={trIn} placeholder="3" onChange={(e) => setTrIn(e.target.value)} />
                  <span className="tick-label text-faint">в памяти может лежать так:</span>
                </div>
                {trCands.length > 0 ? (
                  <div className="space-y-1">
                    {trCands.map((c) => (
                      <div key={c.v} className="flex items-center gap-2 flex-wrap">
                        <PxBtn color="teal" small disabled={busy || !heapReady} onClick={() => runTranslated(c.v)}
                          title={trSessionActive
                            ? `Искать ${c.v} (0x${c.v.toString(16).toUpperCase().padStart(2, '0')}) СРЕДИ НАЙДЕННЫХ — сессия продолжится, тип «${CODE_TYPE_LABEL[stRef.current?.t ?? 'u8']}»`
                            : `Первый поиск заново: тип «1 байт» (u8), значение ${c.v} (0x${c.v.toString(16).toUpperCase().padStart(2, '0')})`}>
                          {trSessionActive ? `среди найденных: ${c.v}` : `искать ${c.v}`}
                        </PxBtn>
                        <span className="text-[10.5px] text-dim">{c.why}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10.5px] text-coral">Введите целое число 0…255 — переводчик предложит варианты</p>
                )}
                <div className="flex items-center gap-2 flex-wrap pt-1.5 border-t border-edge/60">
                  <span className="tick-label text-faint shrink-0">наоборот: нашлось значение</span>
                  <input className="field-in w-20 px-2 py-1.5 text-[12px]" value={trFound} placeholder="115" onChange={(e) => setTrFound(e.target.value)} />
                  <span className="text-[10.5px] text-teal">
                    {trFound.trim() === ''
                      ? 'впишите байт из стены или результатов — скажу, на что он похож'
                      : !Number.isInteger(trNum) || trNum < 0 || trNum > 255
                        ? 'введите целое число 0…255'
                        : trHints.length
                          ? trHints.join(' · ')
                          : 'похоже на произвольный байт без известного кодирования — проверяйте изменением в игре'}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* ---------- СТЕНА КОДА ---------- */}
          <div className="border-2 border-edge px-3 py-3 space-y-2">
            <button className="flex items-center gap-1.5 cursor-pointer" onClick={() => { setWallOpen((v) => !v); sfx.click(); }}>
              <span className={`text-[10px] ${wallOpen ? 'text-gold' : 'text-faint'}`}>{wallOpen ? '▾' : '▸'}</span>
              <span className="font-pixel text-[8px] text-gold uppercase">стена кода — живой дамп памяти</span>
            </button>
            {wallOpen && (
              <>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="tick-label text-faint">адрес</span>
                  <input className="field-in w-28 px-2 py-1 text-[11px] font-mono" placeholder="001AB2C8" value={wallIn}
                    onChange={(e) => setWallIn(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') wallGo(wallIn); }} />
                  <GhostBtn small onClick={() => wallGo(wallIn)}>Перейти</GhostBtn>
                  <GhostBtn small onClick={() => { prevWallRef.current = null; setWallAddr(Math.max(0, wallAddr - 0x1000)); }} title="−4 КБ">▲▲</GhostBtn>
                  <GhostBtn small onClick={() => { prevWallRef.current = null; setWallAddr(Math.max(0, wallAddr - 16)); }} title="−строка">▲</GhostBtn>
                  <GhostBtn small onClick={() => { prevWallRef.current = null; setWallAddr(wallAddr + 16); }} title="+строка">▼</GhostBtn>
                  <GhostBtn small onClick={() => { prevWallRef.current = null; setWallAddr(wallAddr + 0x1000); }} title="+4 КБ">▼▼</GhostBtn>
                  <label className="flex items-center gap-1 tick-label text-faint cursor-pointer">
                    <input type="checkbox" checked={wallLive} onChange={(e) => setWallLive(e.target.checked)} /> живой
                  </label>
                  {wallPinned ? (
                    <GhostBtn small onClick={unpinWall} title="Убрать стену из нижней панели обратно в это окно">⇱ Вернуть в окно</GhostBtn>
                  ) : (
                    <GhostBtn small onClick={pinWall} title="Закрепить стену ПОД ИГРОЙ: окно свернётся, стена останется панелью снизу — идите по игре и смотрите изменения байт вживую">📌 Закрепить под игрой</GhostBtn>
                  )}
                </div>
                {wallPinned ? (
                  <div className="tick-label text-sky border border-edge/60 bg-[#05070f] px-3 py-3 leading-relaxed">
                    Стена сейчас ЗАКРЕПЛЕНА ПОД ИГРОЙ и живёт в панели внизу экрана. Сверните CodeSearch кнопкой ▾ в шапке — увидите игру и стену одновременно;
                    кнопка «CodeSearch» на той панели развернёт это окно обратно (поиск, результаты и заморозка сохраняются).
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-edge bg-[#05070f] p-2">{wallDump}</div>
                )}
                <p className="text-[10.5px] text-dim leading-tight">
                  Каждый байт памяти: адрес строки, 16 байт в hex и те же байты как символы. Красным подсвечиваются байты, изменившиеся с прошлого обновления —
                  рядом с адресом жизней обычно лежат соседние счётчики игры. Стена живёт вместе с игрой (галка «живой»).
                  <b className="text-teal"> Клик по байту — правка на месте:</b> введите число 0…255 (или 0x00…0xFF) и нажмите Enter — значение запишется в память игры сразу.
                </p>
              </>
            )}
          </div>

          {/* ---------- v0.199: СЛЕДИЛКА ЗНАЧЕНИЙ («значение подметить под эмулятор») ---------- */}
          <div className="border-2 border-edge px-3 py-3 space-y-2">
            <button className="flex items-center gap-1.5 cursor-pointer" onClick={() => { setWatchOpen((v) => !v); sfx.click(); }}>
              <span className={`text-[10px] ${watchOpen ? 'text-gold' : 'text-faint'}`}>{watchOpen ? '▾' : '▸'}</span>
              <span className="font-pixel text-[8px] text-gold uppercase">⭐ следилка — живые значения (поймать момент победы)</span>
            </button>
            {watchOpen && (
              <>
                <p className="text-[10.5px] text-dim leading-tight">
                  Отмечай адреса кнопкой <b className="text-gold">⭐</b> в результатах поиска — они живут здесь и обновляются
                  дважды в секунду. Рецепт значения ПОБЕДЫ УРОВНЯ: снял «Неизвестное значение» ДО победы → победил уровень →
                  фильтр «изменилось» → загрузил сохранение (снова «до победы») → фильтр «изменилось» → победил снова →
                  «изменилось»… Через 2–4 цикла останется горстка адресов — подметь их все ⭐, закрепи под игрой 📌 и посмотри,
                  какой дёргается ИМЕННО в момент победы. Его — кнопкой 🎯 в условие (обычно это флаг 0→1: двухфазное
                  «БЫЛО = 0 → СТАЛО ≠ 0» с галочкой «запомнить выполнение»).
                </p>
                {watch.length === 0 ? (
                  <div className="tick-label text-faint py-1">пока пусто — отметь адреса кнопкой ⭐ в результатах поиска</div>
                ) : (
                  <>
                    {watchRows}
                    <div className="flex items-center gap-2 flex-wrap pt-1">
                      <GhostBtn small onClick={() => { setWatchPinned(true); setMin(true); sfx.click(); toast('⭐ Следилка закреплена под игрой — живёт в нижней панели, значения обновляются вживую', 'ok'); }} title="Следилка уедет в нижнюю панель ПОД ИГРОЙ (как стена кода): окно CodeSearch свернётся, а значения будут жить поверх страницы эмулятора">📌 Закрепить под игрой</GhostBtn>
                      <GhostBtn small onClick={() => { setWatch([]); sfx.click(); }} title="Очистить следилку">Очистить</GhostBtn>
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          {/* ---------- v0.198: СКАНЕР СПРАЙТОВ + v0.204: СКАНЕР ФОНА (BG) ---------- */}
          <div className="border-2 border-edge px-3 py-3 space-y-2">
            <button className="flex items-center gap-1.5 cursor-pointer" onClick={() => { setOamOpen((v) => !v); sfx.click(); }}>
              <span className={`text-[10px] ${oamOpen ? 'text-gold' : 'text-faint'}`}>{oamOpen ? '▾' : '▸'}</span>
              <span className="font-pixel text-[8px] text-gold uppercase">👾 спрайты + 🖼 фон — «спрайт/тайл на экране» для заданий</span>
            </button>
            {oamOpen && (
              <>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button onClick={() => { if (pickModeRef.current !== 'oam') { setPickMode('oam'); sfx.click(); } }}
                    className={`px-2 py-0.5 text-[10.5px] font-mono cursor-pointer border ${pickMode === 'oam' ? 'border-gold text-gold bg-gold/10' : 'border-edge text-sky hover:text-gold'}`}
                    title="Режим спрайтов: OAM-таблица NES (64 спрайта × 4 байта) — бойцы, враги, предметы">
                    👾 спрайты (OAM)
                  </button>
                  <button onClick={() => { if (pickModeRef.current !== 'bg') { setPickMode('bg'); sfx.click(); } }}
                    className={`px-2 py-0.5 text-[10.5px] font-mono cursor-pointer border ${pickMode === 'bg' ? 'border-gold text-gold bg-gold/10' : 'border-edge text-sky hover:text-gold'}`}
                    title="Режим фона: nametable NES (32×30 клеток по тайлу) — крупные картинки, лицо Мияги и т.п.: в 64 спрайта они не помещаются и рисуются фоном">
                    🖼 фон (BG-тайлы)
                  </button>
                  {scanNote && <span className="text-[10px] text-gold">{scanNote}</span>}
                </div>
                <p className="text-[10.5px] text-dim leading-tight">
                  {pickMode === 'oam'
                    ? 'NES хранит спрайты в OAM-таблице (64 спрайта × 4 байта: Y, тайл, атрибуты, X). Сканер находит такие таблицы в памяти ядра и рисует ПРЯМО ПО КАРТИНКЕ ИГРЫ рамки только РЕАЛЬНО НАРИСОВАННЫХ спрайтов: КЛИКНУЛ — тайл в выбор («хоть один виден»), ПРОТЯНУЛ рамкой — расположение спрайтов («все на местах»). Так засчитывают концовки и переходы, когда байт состояния найти не удалось. Спрайт убегает? Поставь игру на паузу и кликай спокойно.'
                    : 'КРУПНЫЕ КАРТИНКИ (лицо Мияги, большие сцены) NES рисует ФОНОМ — из nametable: 32×30 клеток по 8×8, в каждой — номер тайла. Сканер «Найти BG-nametables» находит карту в памяти ядра и проверяет её ПО КАДРУ (клетки с одинаковым тайлом должны совпадать пикселями). КЛИК по клетке — «тайл в этой клетке», ПРОТЯЖКА рамкой — расположение BG-тайлов («все клетки с этими тайлами»). Клетка привязана к nametable: для статичных сцен (катсцены, экраны) это то же, что «на экране»; в скроллящихся мирах клетка «в мире».'}
                </p>
                <div className="flex items-center gap-2 flex-wrap">
                  <PxBtn color="teal" small disabled={(pickMode === 'oam' ? oamBusy : bgBusy) || !heapReady} onClick={() => (pickMode === 'oam' ? void scanOamPages() : void scanBgPages())} title={pickMode === 'oam' ? 'Просканировать память ядра в поисках OAM-таблиц (с прогрессом; лимит 64 МБ)' : 'Найти nametable (карту фона 32×30) и проверить по кадру'}>
                    {(pickMode === 'oam' ? oamBusy : bgBusy) ? 'Сканирую…' : pickMode === 'oam' ? '👾 Найти OAM-таблицы' : '🖼 Найти BG-nametables'}
                  </PxBtn>
                  <span className="text-[10px] text-faint">или адрес страницы вручную:</span>
                  <input className="field-in w-28 px-2 py-1 text-[11px] font-mono" placeholder="00000200" value={oamPageIn}
                    onChange={(e) => setOamPageIn(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { const n = parseHex(oamPageIn); if (n !== null) { if (pickMode === 'bg') { setBgPage(n); bgPageRef.current = n; } else { setOamPage(n); oamPageRef.current = n; } } } }} />
                  <GhostBtn small onClick={() => { const n = parseHex(oamPageIn); if (n !== null) { if (pickMode === 'bg') { setBgPage(n); bgPageRef.current = n; } else { setOamPage(n); oamPageRef.current = n; } } else toast('Адрес — hex, например 00000200', 'err'); }}>Открыть</GhostBtn>
                </div>
                {pickMode === 'oam' ? (
                  oamCands.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] text-faint">кандидаты:</span>
                      {oamCands.map((c) => (
                        <button key={c.a} className={`px-1.5 py-0.5 text-[10.5px] font-mono cursor-pointer border ${oamPage === c.a ? 'border-gold text-gold' : 'border-edge text-sky hover:text-gold'}`}
                          title={`${c.valid} видимых спрайтов, ${c.tiles} разных тайлов, совпали с экраном: ${c.alive} — клик: открыть эту таблицу (кандидаты отсортированы: сверху самые «живые»)`}
                          onClick={() => { setOamPage(c.a); oamPageRef.current = c.a; sfx.click(); }}>
                          0x{hex8(c.a)} ({c.alive}·{c.valid})
                        </button>
                      ))}
                    </div>
                  )
                ) : (
                  bgCands.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] text-faint">кандидаты:</span>
                      {bgCands.map((c) => (
                        <button key={c.a} className={`px-1.5 py-0.5 text-[10.5px] font-mono cursor-pointer border ${bgPage === c.a ? 'border-gold text-gold' : 'border-edge text-sky hover:text-gold'}`}
                          title={c.pairs > 0
                            ? `${c.distinct} разных тайлов; пар клеток с одинаковым тайлом: ${c.pairs}, совпали по форме с экраном: ${c.matched} — клик: открыть эту nametable`
                            : `${c.distinct} разных тайлов, ${c.freq} из 960 клеток — один и тот же (доминация пустого тайла — nametable, но ПРОВЕРКА ПО КАДРУ не совпала; проверь глазами после открытия) — клик: открыть`}
                          onClick={() => { setBgPage(c.a); bgPageRef.current = c.a; sfx.click(); }}>
                          0x{hex8(c.a)} {c.pairs > 0 ? `(${c.matched}/${c.pairs} пар)` : '(структура)'}
                        </button>
                      ))}
                    </div>
                  )
                )}
                {(pickMode === 'oam' ? oamPage !== null : bgPage !== null) && (
                  <div className="space-y-1">
                    <div className="font-pixel text-[8px] text-teal uppercase pt-1">{pickMode === 'oam' ? '👆 клик по спрайту или ПРОТЯЖКА рамкой — картинка игры + рамки спрайтов' : '👆 клик по клетке или ПРОТЯЖКА рамкой — картинка игры + сетка клеток фона'}</div>
                    <canvas
                      ref={pickCanvasRef}
                      width={256}
                      height={240}
                      className="w-full max-w-[512px] border-2 border-edge cursor-crosshair bg-[#05070f]"
                      style={{ imageRendering: 'pixelated', aspectRatio: '256 / 240' }}
                      onMouseDown={(e) => { if (e.button !== 0) return; const n = pickNes(e); if (n) { dragStartRef.current = n; dragRectRef.current = { x0: n.nx, y0: n.ny, x1: n.nx, y1: n.ny }; dragMovedRef.current = false; } }}
                      onMouseMove={(e) => {
                        /* v0.203: во время протяжки угол→угол тянем пунктирную рамку выбора;
                           v0.204: без протяжки курсор следит за спрайтом (👾) или клеткой (🖼) */
                        const n = pickNes(e);
                        if (dragStartRef.current && n) {
                          const d = dragStartRef.current;
                          if (Math.abs(n.nx - d.nx) + Math.abs(n.ny - d.ny) >= 6) dragMovedRef.current = true;
                          dragRectRef.current = { x0: d.nx, y0: d.ny, x1: n.nx, y1: n.ny };
                          drawPick();
                          return;
                        }
                        if (pickModeRef.current === 'bg') {
                          const c = bgCellAt(e);
                          bgHoverRef.current = c; setBgHover(c); drawPick();
                          return;
                        }
                        const h = pickHit(e, true); pickHoverRef.current = h ? h.i : null; setPickHover(h); drawPick();
                      }}
                      onMouseLeave={() => { dragStartRef.current = null; dragRectRef.current = null; dragMovedRef.current = false; pickHoverRef.current = null; setPickHover(null); bgHoverRef.current = null; setBgHover(null); drawPick(); }}
                      onMouseUp={() => {
                        /* v0.203/0.204: конец протяжки ≥6px = условие-расположение (спрайты или клетки); клик (без протяжки) обработает onClick */
                        if (dragMovedRef.current) { if (pickModeRef.current === 'bg') finishBgDrag(); else finishOamDrag(); }
                        dragStartRef.current = null;
                        dragRectRef.current = null;
                        drawPick();
                      }}
                      onClick={(e) => {
                        /* v0.201: МУЛЬТИВЫБОР — клик по рамке добавляет/убирает тайл из выбора,
                           одно условие «хоть один виден» собирается на все выбранные сразу;
                           v0.203: клик после протяжки — НЕ клик (сработала протяжка);
                           v0.204: в режиме 🖼 клик по клетке = «тайл в этой клетке» */
                        if (dragMovedRef.current) { dragMovedRef.current = false; return; }
                        if (pickModeRef.current === 'bg') {
                          const c = bgCellAt(e);
                          if (!c || bgPage === null) { toast('Открой BG-nametable («Найти BG-nametables» или адрес вручную) — сетка клеток появится на картинке', 'err'); return; }
                          toggleBgCell(c.cx, c.cy, c.tile);
                          return;
                        }
                        const h = pickHit(e, false);
                        if (!h || oamPage === null) { toast('Кликни по РАМКЕ спрайта — зелёные рамки = спрайты, нарисованные на кадре; клик добавляет/убирает тайл из выбора, протяжка рамкой угол→угол собирает расположение', 'err'); return; }
                        toggleOamTile(h.tile);
                      }}
                    />
                    <div className="text-[10.5px] text-teal leading-tight">
                      {pickMode === 'bg'
                        ? (bgHover
                          ? `курсор: клетка (${bgHover.cx},${bgHover.cy}) · тайл ${bgHover.tile} (0x${bgHover.tile.toString(16).toUpperCase().padStart(2, '0')}) — клик добавит/уберёт точку «тайл в клетке», протяжка рамкой запомнит расположение клеток`
                          : 'сетка = клетки nametable 8×8; КЛИК по клетке = «тайл в этой клетке», ПРОТЯЖКА рамкой = расположение BG-тайлов (все клетки с этими тайлами); золотые клетки = выбрано')
                        : (pickHover
                          ? `курсор: спрайт #${pickHover.i} · тайл ${pickHover.tile} (0x${pickHover.tile.toString(16).toUpperCase().padStart(2, '0')}) · X=${pickHover.x} Y=${pickHover.y} — клик добавит/уберёт тайл из выбора, протяжка рамкой запомнит расположение`
                          : 'зелёные рамки — спрайты, реально нарисованные на кадре; КЛИК = тайл в выбор («хоть один виден»), ПРОТЯЖКА рамкой угол→угол = расположение спрайтов («все на своих местах»); золотое = выбрано')}
                    </div>
                    {pickMode === 'oam' && oamTiles.length > 0 && (
                      <div className="flex items-center gap-2 flex-wrap pt-1">
                        <span className="font-pixel text-[8px] text-gold uppercase">выбрано: {oamTiles.length} · {oamTiles.join(', ')}</span>
                        <GhostBtn small onClick={() => { oamTilesRef.current = []; setOamTiles([]); setCondAddr(null); sfx.click(); toast('Выбор спрайтов сброшен — условие «шага 3» закрылось', 'info'); }} title="Убрать все тайлы из выбора — условие «шага 3» закроется">Сбросить выбор</GhostBtn>
                      </div>
                    )}
                    {pickMode === 'oam' && oamSpots.length > 0 && (
                      <div className="flex items-center gap-2 flex-wrap pt-1">
                        <span className="font-pixel text-[8px] text-gold uppercase">расположение: {oamSpots.length} спрайт(ов) — {oamSpots.map((s) => `${s.tile}@${s.x}.${s.y}`).join(', ')}</span>
                        <GhostBtn small onClick={() => { oamSpotsRef.current = []; setOamSpots([]); setCondAddr(null); sfx.click(); toast('Расположение сброшено — условие «шага 3» закрылось', 'info'); }} title="Убрать условие-расположение — «шаг 3» закроется">Сбросить расположение</GhostBtn>
                      </div>
                    )}
                    {pickMode === 'bg' && bgSpots.length > 0 && (
                      <div className="flex items-center gap-2 flex-wrap pt-1">
                        <span className="font-pixel text-[8px] text-gold uppercase">BG выбрано: {bgSpots.length} клет(ки) — {bgSpots.map((s) => `${s.tile}@${s.x}.${s.y}`).join(', ')}</span>
                        <GhostBtn small onClick={() => { bgSpotsRef.current = []; setBgSpots([]); setCondAddr(null); sfx.click(); toast('Выбор BG сброшен — условие «шага 3» закрылось', 'info'); }} title="Убрать все клетки — условие «шага 3» закроется">Сбросить выбор BG</GhostBtn>
                      </div>
                    )}
                    {pickMode === 'oam' && (
                      <>
                        <div className="tick-label text-faint pt-1">все тайлы страницы (для сверки):</div>
                        <div className="flex flex-wrap gap-1.5">
                          {oamRows.length === 0 && <span className="text-[10.5px] text-coral">видимых спрайтов нет — страница не та, или всё за нижней границей</span>}
                      {oamRows.map((r) => (
                        <button key={r.tile}
                          className={`px-1.5 py-0.5 text-[10.5px] font-mono cursor-pointer border ${oamTiles.includes(r.tile) ? 'border-gold text-gold bg-gold/10' : condOp === 'oam' && condAddr === oamPage && condVal === String(r.tile) ? 'border-gold text-gold' : 'border-edge text-paper hover:text-gold hover:border-gold/60'}`}
                          title={`тайл ${r.tile} (0x${r.tile.toString(16).toUpperCase().padStart(2, '0')}) — спрайтов на экране: ${r.n}, последний X=${r.x} Y=${r.y}. Клик: добавить/убрать из мультивыбора (золото = выбран)`}
                          onClick={() => toggleOamTile(r.tile)}>
                          тайл {r.tile}{r.n > 1 ? ` ×${r.n}` : ''}{oamTiles.includes(r.tile) ? ' ✓' : ''}
                        </button>
                          ))}
                        </div>
                      </>
                    )}
                    {pickMode === 'bg' && (
                      <p className="text-[10.5px] text-teal leading-tight pt-1">
                        🖼 Подсказка: одна клетка = 8×8 пикселей. Для лица Мияги хватит 3–5 ключевых клеток (глаза, борода) —
                        чем меньше клеток, тем надёжнее условие; протяжка всего лица даст сотни точек и строгую проверку «все на местах».
                        Тайл в клетке сверяется по NAMETABLE: в катсценах и на статичных экранах клетка = место на экране.
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
