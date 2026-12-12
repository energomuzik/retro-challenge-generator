import type { AnimClip, CellDef, CutsceneDef, GameMap, NpcLibEntry, PlacedAnim, PlacedBoss, PlacedNpc, PortalZone, Stamp, TileDef, TileImg, TokenAnim, TokenDir, WallRect } from './types';
import { doorKeyHex, RUBG_ITEMS } from './types';
import { frendyConsoleImg } from './consoleAssets'; // v0.144 FRENDY: фото приставок (Dendy/Famicom/NES)
import { getImage } from './assets';
import { patrolPos } from './patrol';
import { frendyFrame } from './frendyAssets'; // v0.136: фирменный арт Френди на поле (ходьба/стойка)

export const CELL = 64;

/* Размер поля в пикселях: новые карты хранят mw/mh, старые — сетку cols×rows по 64px */
export const mapSize = (map: GameMap) => ({
  w: map.mw ?? map.cols * CELL,
  h: map.mh ?? map.rows * CELL,
});

/* Совместимость со старым кодом */
export const boardSize = mapSize;

export const cellCenter = (map: GameMap, idx: number) => {
  const c = map.cells[idx];
  if (!c) return { x: 0, y: 0 };
  if (c.cx !== undefined && c.cy !== undefined) return { x: c.cx, y: c.cy };
  return { x: (c.x + (c.w || 1) / 2) * CELL, y: (c.y + (c.h || 1) / 2) * CELL };
};

/* Прямоугольник ячейки в пикселях поля (левый верхний угол + размер) */
export function cellBox(map: GameMap, idx: number) {
  const c = map.cells[idx];
  if (!c) return { x: 0, y: 0, w: CELL, h: CELL };
  if (c.cx !== undefined && c.cy !== undefined) {
    const w = c.cw ?? CELL, h = c.ch ?? CELL;
    return { x: c.cx - w / 2, y: c.cy - h / 2, w, h };
  }
  return { x: c.x * CELL, y: c.y * CELL, w: (c.w || 1) * CELL, h: (c.h || 1) * CELL };
}

/* ---------- v0.75: ПЕРЕНОС СОДЕРЖИМОГО КАРТ-ПЛИТОК (перестановка в схеме) ----------
   ЕДИНАЯ чистая функция для moveTileTo: считает сдвиг ВСЕГО координатного содержимого
   карты при переезде/обмене карт-плиток. Принадлежность точки — по прямоугольнику
   ИСХОДНОГО слота (a.from / b.from), сдвиг — на разницу слотов × (w, h). Переносится
   ВСЁ: ячейки маршрута, штампы, стены, порталы (зоны и точки перехода независимо),
   анимации, боссы и NPC — вместе с ТОЧКАМИ ПАТРУЛЯ, и КАТ-СЦЕНЫ — точки камеры
   и зоны-триггеры. Фоны карт-плиток (tileBgs) следуют за плитками сами (ключ по id);
   общий фон карты (map.bg — одна картинка на всё поле) остаётся на месте по определению. */
export interface TileMoveSpec {
  from: { col: number; row: number };
  to: { col: number; row: number };
}
export function tileContentShift(
  m: GameMap, w: number, h: number, a: TileMoveSpec, b?: TileMoveSpec,
): {
  cells: CellDef[]; stamps: Stamp[]; walls: WallRect[]; wallsB: WallRect[]; portals: PortalZone[];
  anims: PlacedAnim[]; bosses: PlacedBoss[]; npcs: PlacedNpc[]; cutscenes: CutsceneDef[];
} {
  const inRect = (x: number, y: number, r: { col: number; row: number }) =>
    x >= r.col * w && x < (r.col + 1) * w && y >= r.row * h && y < (r.row + 1) * h;
  const deltaFor = (x: number, y: number): [number, number] => {
    if (inRect(x, y, a.from)) return [(a.to.col - a.from.col) * w, (a.to.row - a.from.row) * h];
    if (b && inRect(x, y, b.from)) return [(b.to.col - b.from.col) * w, (b.to.row - b.from.row) * h];
    return [0, 0];
  };
  const moved = (x: number, y: number) => { const [dx, dy] = deltaFor(x, y); return dx !== 0 || dy !== 0; };
  // точка с координатами-якорем (x, y): штампы, анимации, точки патруля, точки камеры
  const shiftPt = <P extends { x: number; y: number }>(p: P): P => {
    const [dx, dy] = deltaFor(p.x, p.y);
    return dx === 0 && dy === 0 ? p : { ...p, x: p.x + dx, y: p.y + dy };
  };
  // прямоугольник: принадлежность по ЦЕНТРУ, сдвиг верхнего угла (стены, зоны-триггеры)
  const shiftByCenter = <R extends { x: number; y: number; w: number; h: number }>(r: R): R => {
    const [dx, dy] = deltaFor(r.x + r.w / 2, r.y + r.h / 2);
    return dx === 0 && dy === 0 ? r : { ...r, x: r.x + dx, y: r.y + dy };
  };
  // объект с позицией и патрулём (босс, NPC): сам объект + каждая точка патруля отдельно
  const shiftWithPatrol = <T extends { x: number; y: number; patrol?: { pts: { x: number; y: number }[] } }>(o: T): T => {
    const s = shiftPt(o);
    if (!s.patrol || !s.patrol.pts.length) return s;
    const pts = s.patrol.pts.map(shiftPt);
    return pts.every((p, i) => p === s.patrol!.pts[i]) ? s : { ...s, patrol: { ...s.patrol, pts } };
  };
  // ячейки маршрута: принадлежность по центру, порядок в массиве (и стрелки-индексы) не меняется
  const cells = m.cells.map((c, ci) => {
    const cc = cellCenter(m, ci);
    const [dx, dy] = deltaFor(cc.x, cc.y);
    if (dx === 0 && dy === 0) return c;
    return c.cx !== undefined && c.cy !== undefined
      ? { ...c, cx: c.cx + dx, cy: c.cy + dy }
      : { ...c, x: c.x + dx / CELL, y: c.y + dy / CELL };
  });
  const stamps = (m.stamps ?? []).map(shiftPt);
  const walls = (m.walls ?? []).map(shiftByCenter);
  const wallsB = (m.wallsB ?? []).map(shiftByCenter); // v0.152: стены КАРТЫ B переезжают ВМЕСТЕ с плитками так же
  // порталы: зона переезжает по своему центру, точка перехода — по своей позиции (независимо)
  const portals = (m.portals ?? []).map((p) => {
    const zc = moved(p.x + p.w / 2, p.y + p.h / 2);
    const tc = p.tx !== undefined && p.ty !== undefined && moved(p.tx, p.ty);
    if (!zc && !tc) return p;
    const [zx, zy] = zc ? deltaFor(p.x + p.w / 2, p.y + p.h / 2) : [0, 0];
    const [tx, ty] = tc ? deltaFor(p.tx!, p.ty!) : [0, 0];
    return { ...p, x: p.x + zx, y: p.y + zy, tx: p.tx !== undefined && tc ? p.tx + tx : p.tx, ty: p.ty !== undefined && tc ? p.ty + ty : p.ty };
  });
  const anims = (m.anims ?? []).map(shiftPt);
  const bosses = (m.bosses ?? []).map(shiftWithPatrol);
  const npcs = (m.npcs ?? []).map(shiftWithPatrol);
  const cutscenes = (m.cutscenes ?? []).map((c) => {
    const pts = (c.pts ?? []).map(shiftPt);
    const zone = c.zone ? shiftByCenter(c.zone) : undefined;
    return pts.every((p, i) => p === (c.pts ?? [])[i]) && zone === c.zone ? c : { ...c, pts, zone };
  });
  return { cells, stamps, walls, wallsB, portals, anims, bosses, npcs, cutscenes };
}

/* Ячейка под точкой (координаты поля в px); возвращает индекс или -1 */
export function cellAtPoint(map: GameMap, wx: number, wy: number): number {
  for (let i = map.cells.length - 1; i >= 0; i--) {
    const b = cellBox(map, i);
    if (wx >= b.x && wx < b.x + b.w && wy >= b.y && wy < b.y + b.h) return i;
  }
  return -1;
}

/* ---------- Скорость хода фишек ----------
   Скорость задаёт АВТОР КАРТЫ в «клетках в секунду» (GameMap.moveSpeed, 0.5..6),
   одна на все фишки карты; нет значения — спокойный дефолт 1.2 кл/с. */

export const DEF_MOVE_SPEED = 1.2;
export const clampMoveSpeed = (v: number) => Math.min(6, Math.max(0.5, v));

/* ПЛАВНЫЙ режим: ПОСТОЯННАЯ скорость по всему пути → px за кадр 60fps.
   Скорость считается от РАЗМЕРА КЛЕТКИ (CELL), а не от расстояния до первой клетки:
   раньше она мерилась по seg0 (текущая позиция → первая клетка пути) и «плавала»
   от хода к ходу — теперь ход длится ровно столько, сколько задал автор карты. */
export const smoothPxPerFrame = (seg0: number, cps: number) => {
  const s = clampMoveSpeed(cps);
  return Math.min(60, Math.max(0.1, (seg0 * s) / 60));
};

/* ПРЫЖКОВЫЙ режим: коэффициент подхода к цели за кадр — фишка закрывает 95% клетки
   за 1/cps секунд, затем клетка «щёлкается» (как раньше, но скорость из карты). */
export const jumpFrameFactor = (cps: number) => Math.min(0.5, 1 - Math.pow(0.05, clampMoveSpeed(cps) / 60));


/* РАЗМЕЩЁННАЯ АНИМАЦИЯ под точкой: верхняя — та, что позже в массиве */
export function animAtPoint(map: GameMap, wx: number, wy: number): number {
  const an = map.anims ?? [];
  for (let i = an.length - 1; i >= 0; i--) {
    const a = an[i];
    if (wx >= a.x - a.w / 2 && wx < a.x + a.w / 2 && wy >= a.y - a.h / 2 && wy < a.y + a.h / 2) return i;
  }
  return -1;
}

/* Размещённый босс под точкой: верхний — тот, что позже в массиве */
export function bossAtPoint(map: GameMap, wx: number, wy: number): number {
  const bs = map.bosses ?? [];
  for (let i = bs.length - 1; i >= 0; i--) {
    const b = bs[i];
    if (wx >= b.x - b.w / 2 && wx < b.x + b.w / 2 && wy >= b.y - b.h / 2 && wy < b.y + b.h / 2) return i;
  }
  return -1;
}

/* v0.128: МЕЛОДИЯ под точкой — бейдж-нота (кружок ~30px); верхняя — та, что позже в массиве */
export function melodyAtPoint(map: GameMap, wx: number, wy: number): number {
  const ml = map.melodies ?? [];
  for (let i = ml.length - 1; i >= 0; i--) {
    const p = ml[i];
    if (wx >= p.x - 15 && wx < p.x + 15 && wy >= p.y - 15 && wy < p.y + 15) return i;
  }
  return -1;
}

/* Текущий кадр клипа анимации по времени (мс): кадр = floor(секунды × fps) по кругу */
export function clipFrameIdx(clip: AnimClip, timeMs: number): number {
  const n = clip.frames.length;
  if (!n) return 0;
  const fps = Math.max(1, Math.min(24, clip.fps || 6));
  return Math.floor((timeMs / 1000) * fps) % n;
}

/* Выбор клипа анимированной фишки: при движении — клип направления (нет — idle), на месте — idle */
export function clipForToken(anim: TokenAnim, dir: TokenDir | undefined): AnimClip {
  if (dir) {
    const c = anim[dir];
    if (c && c.frames.length) return c;
  }
  return anim.idle;
}

/* ШТАМП под точкой: верхний — самый высокий СЛОЙ, в нём — позже по массиву */
export function stampAtPoint(map: GameMap, wx: number, wy: number): number {
  const order = stampsDrawOrder(map); // от нижних к верхним
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k]; // ищем начиная с САМОГО ВЕРХНЕГО (верхний слой, в нём — позже по массиву)
    const s = (map.stamps ?? [])[i];
    if (!s) continue;
    if (wx >= s.x - s.w / 2 && wx < s.x + s.w / 2 && wy >= s.y - s.h / 2 && wy < s.y + s.h / 2) return i;
  }
  return -1;
}

/* ПОРЯДОК ОТРИСОВКИ ШТАМПОВ: по слоям снизу вверх (layer, нет = 0), внутри слоя —
   порядок в массиве (позже = выше). Возвращает ИНДЕКСЫ в map.stamps.
   Фон карты всегда ниже всех, ячейки/стрелки — выше всех (они рисуются позже в drawBoard). */
export function stampsDrawOrder(map: GameMap): number[] {
  const st = map.stamps ?? [];
  return st
    .map((s, i) => ({ l: s.layer ?? 0, i }))
    .sort((a, b) => (a.l !== b.l ? a.l - b.l : a.i - b.i))
    .map((x) => x.i);
}

/* ---------- маршрут: следующая/предыдущая ячейка ---------- */

/* Следующая ячейка маршрута: явная стрелка (cell.next), иначе автопорядок (i+1 по кругу) */
export function nextCellOf(map: GameMap, i: number): number {
  const N = map.cells.length;
  if (N === 0) return i;
  const nx = map.cells[i]?.next;
  if (nx !== undefined && nx !== i && nx >= 0 && nx < N) return nx;
  return (i + 1) % N;
}

/* Предыдущая ячейка: та, чья «следующая» — данная; иначе автопорядок назад */
export function prevCellOf(map: GameMap, i: number): number {
  const N = map.cells.length;
  if (N === 0) return i;
  for (let j = 0; j < N; j++) {
    if (j !== i && nextCellOf(map, j) === i) return j;
  }
  return (i - 1 + N) % N;
}

/* ---------- ЗАКОУЛОК ПО-НАСТОЯЩЕМУ (как в классических настольных играх) ----------
   · Ячейка может быть БЕЗ НОМЕРА (nonumber) — клетка круга/закоулка в стороне.
     Основной ход по номерам её ПЕРЕСКАКИВАЕТ (№3 → №8), попасть можно только по стрелке.
   · Стрелка (next) у БЕЗНОМЕРНОЙ ячейки — «дорога»: фишка ШАГАЕТ по ней кубиком.
     Стрелка у ПРОНУМЕРОВАННОЙ — прыжок: фишка, ОСТАНОВИВШАЯСЬ на ней, прыгает по стрелке.
   · ВТОРАЯ стрелка (hop, «ПЕРЕХОД») — прыжок при остановке с любой ячейки:
     выход из круга на №8, штраф-телепорт. Проходом мимо — не срабатывает.
   Остановился → прыгнул → выполняет ячейку, на которой стоит. Один прыжок за остановку. */

const isNoNum = (c: CellDef): boolean => !!c.nonumber || c.n === 0; // n=0 — старые карты закоулков v0.12.x

/* Цель прыжка при ОСТАНОВКЕ на ячейке: вторая стрелка hop, а у пронумерованной —
   и обычная стрелка next (это и есть «вход» в круг / штраф-стрелка).
   Нет прыжка — возвращается та же ячейка. */
export function hopTargetOf(map: GameMap, i: number): number {
  const N = map.cells.length;
  const c = map.cells[i];
  if (!c || N === 0) return i;
  const legacy = (c as CellDef & { nextTag?: 'in' | 'out' }).nextTag;
  let raw = c.hop;
  if (raw === undefined && !isNoNum(c) && legacy !== 'out' && c.next !== undefined) raw = c.next;
  /* v0.207 ДВУСТОРОННИЙ ТЕЛЕПОРТ: на ячейке-цели своей стрелки нет, но откуда-то в неё
     ведёт стрелка с hopBack — при остановке здесь фишка прыгает ОБРАТНО. Один прыжок за
     ход (цель прыжка повторно не проверяется) — пинг-понга А↔Б не бывает; своя стрелка
     у цели всегда сильнее обратной. */
  if (raw === undefined) {
    for (let j = 0; j < N; j++) {
      const o = map.cells[j];
      if (o && o.hop === i && o.hopBack) return j;
    }
  }
  if (raw === undefined || raw < 0 || raw >= N || raw === i) return i;
  return raw;
}

/* Шаг фишки ВПЕРЁД:
   · пронумерованная ячейка → следующая ПРОНУМЕРОВАННАЯ по порядку (безномерные перескакиваются);
   · безномерная → по своей стрелке-дороге (нет стрелки — стоит на месте). */
export function stepNext(map: GameMap, i: number): number {
  const N = map.cells.length;
  if (N === 0) return i;
  const c = map.cells[i];
  if (!c) return i;
  if (isNoNum(c)) {
    const j = c.next;
    return j !== undefined && j >= 0 && j < N && j !== i ? j : i;
  }
  for (let k = 1; k <= N; k++) {
    const j = (i + k) % N;
    if (!isNoNum(map.cells[j])) return j;
  }
  return i;
}

/* Шаг фишки НАЗАД:
   · пронумерованная → предыдущая ПРОНУМЕРОВАННАЯ по порядку;
   · безномерная → против дороги (та ячейка, чья стрелка ведёт сюда; нет — стоит). */
export function stepPrev(map: GameMap, i: number): number {
  const N = map.cells.length;
  if (N === 0) return i;
  const c = map.cells[i];
  if (!c) return i;
  if (isNoNum(c)) {
    for (let j = 0; j < N; j++) {
      if (j === i) continue;
      if (map.cells[j].next !== undefined && map.cells[j].next === i) return j;
    }
    return i;
  }
  for (let k = 1; k <= N; k++) {
    const j = (i - k + N + N) % N;
    if (!isNoNum(map.cells[j])) return j;
  }
  return i;
}

/* Стартовая ячейка: первая с типом «старт», иначе №0 */
export const startCellIdx = (map: GameMap): number => {
  const i = map.cells.findIndex((c) => c.type === 'start');
  return i >= 0 ? i : 0;
};

/* Нумерация ПО ПОРЯДКУ СОЗДАНИЯ: ячейка №1 — первая поставленная и т.д.
   Кнопка «Без номера» лишь прячет номер и выводит клетку из основного пути —
   номера ОСТАЛЬНЫХ ячеек НЕ сдвигаются (№8 остаётся №8). */
export function renumberByPath(map: GameMap): void {
  for (let i = 0; i < map.cells.length; i++) map.cells[i].n = i + 1;
}

/* Разовая конвертация старых карт (метки «вход/выход» v0.12.x) в новую модель:
   клетки с n=0 → без номера; у «выхода» дорога наружу больше не нужна;
   метки стираются (стрелка «входа» и так прыжок у пронумерованной ячейки). */
export function normCellsLegacy(map: GameMap): void {
  for (const c of map.cells) {
    if (c.n === 0 && !c.nonumber) c.nonumber = true;
    const legacy = (c as CellDef & { nextTag?: 'in' | 'out' }).nextTag;
    if (legacy === 'out' && c.next !== undefined && c.hop === undefined) delete c.next;
    delete (c as CellDef & { nextTag?: 'in' | 'out' }).nextTag;
  }
  renumberByPath(map);
}

/* После УДАЛЕНИЯ ячейки: чистим/сдвигаем явные стрелки и прыжки (индексы съехали) и перенумеровываем */
export function fixLinksAfterDelete(map: GameMap, deletedIdx: number): void {
  const N = map.cells.length;
  for (let i = 0; i < N; i++) {
    const c = map.cells[i];
    if (c.next !== undefined) {
      if (c.next === deletedIdx) { delete c.next; delete (c as CellDef & { nextTag?: 'in' | 'out' }).nextTag; }
      else if (c.next > deletedIdx) c.next--;
      if (c.next !== undefined && (c.next < 0 || c.next >= N || c.next === i)) { delete c.next; delete (c as CellDef & { nextTag?: 'in' | 'out' }).nextTag; }
    }
    if (c.hop !== undefined) {
      if (c.hop === deletedIdx) delete c.hop;
      else if (c.hop > deletedIdx) c.hop--;
      if (c.hop !== undefined && (c.hop < 0 || c.hop >= N || c.hop === i)) delete c.hop;
    }
  }
  renumberByPath(map);
}

export function fitView(map: GameMap, w: number, h: number) {
  const b = mapSize(map);
  const zoom = Math.min(w / (b.w + 120), h / (b.h + 120));
  return { x: b.w / 2, y: b.h / 2, zoom: Math.max(0.08, zoom) }; // 0.08 — большие карты (до 16384px) влезают целиком
}

/* ---------- РЕЖИМ КОМНАТ (АЙЗЕК): геометрия плиток-комнат ----------
   Номер плитки = как в навигаторе редактора: с 1, слева направо, сверху вниз.
   Краевые плитки могут быть НЕПОЛНЫМИ (поле не кратно стороне плитки) —
   прямоугольник комнаты обрезается по краю поля. */
export function plateMetrics(map: GameMap) {
  const b = mapSize(map);
  const ps = map.plateSize ?? 0;
  const cols = Math.max(1, Math.ceil(b.w / ps));
  const rows = Math.max(1, Math.ceil(b.h / ps));
  return { ps, cols, rows, total: cols * rows };
}
export function plateRectOf(map: GameMap, num: number) {
  const { ps, cols } = plateMetrics(map);
  const b = mapSize(map);
  const r = Math.floor((num - 1) / cols), c = (num - 1) % cols;
  const x = c * ps, y = r * ps;
  return { x, y, w: Math.min(ps, b.w - x), h: Math.min(ps, b.h - y) };
}
export function plateNumAt(map: GameMap, x: number, y: number): number | null {
  const { ps, cols, rows } = plateMetrics(map);
  const c = Math.floor(x / ps), r = Math.floor(y / ps);
  if (c < 0 || r < 0 || c >= cols || r >= rows) return null;
  return r * cols + c + 1;
}

export interface TokenDraw {
  x: number; y: number;
  color: string;
  active: boolean;
  alive: boolean;
  label: string;
  img?: string | null; // dataUrl кастомной фишки (PNG с прозрачностью); у анимированной — превью-кадр idle
  anim?: TokenAnim;    // анимированная фишка: играет кадры клипа по направлению/idle
  dir?: TokenDir;      // текущее направление движения (нет — стоит на месте → idle)
  mv?: boolean;        // фишка ИДЁТ сейчас (влияет на выбор клипа анимации; покачивания у фишки больше нет — убрано по просьбе пользователя)
  phase?: number;      // сдвиг фазы проигрывания (чтобы фишки не мигали синхронно)
  size?: number;       // размер на поле в px по большей стороне (нет: анимированная 64, обычная 34)
  override?: AnimClip;  // разовый клип fx (победа/поражение) — играется ОДИН раз вместо обычного
  overrideStart?: number; // старт клипа override в мс rAF-часов (performance.now)
  carried?: number;     // v0.65: фишку ПОЙМАЛ босс и несёт (фаза 0..1) — барахтается (крен) + красная вспышка в момент поимки
  ghost?: boolean;      // v0.123 FRENDY: погибший игрок — дефолтная фишка-наблюдатель (свою картинку не показываем)
}

export interface BoardDrawOpts {
  view: { x: number; y: number; zoom: number };
  width: number; height: number;
  tileById: Map<string, TileDef>;
  captured: Record<number, string>;
  colorById: Record<string, string>;
  currentCell: number | null;
  showNumbers: boolean;
  /* v0.197 ТЕНИ ПОД ПЕРСОНАЖАМИ И ПРИСТАВКАМИ: true — рисуются овальные тени под Френди,
     фишками игроков, микросхемами, агентами (Молдер/Салли) и приставками; false/нет поля —
     НЕ рисуются (дефолт v0.197, заказчик; переключатель «Тени под персонажами и приставками»
     в Опциях; в drawBoard передаётся только из игры — options.entityShadows) */
  shadows?: boolean;
  /* v0.207 СКРЫТЫЕ ТЕЛЕПОРТЫ (CellDef.hopHide): колбэк «стрелку перехода cellIdx уже
     обнаружили?» — передаётся только из игры (движок: использовавший сам, а при
     hopRevealAll — все игроки). Колбэка нет — авторский режим (редактор карт/превью
     задания): скрытые стрелки рисуются пунктиром с пометкой «СКРЫТ». */
  hopVisible?: (cellIdx: number) => boolean;
  /* v0.208 СКРЫТЫЕ ПОРТАЛЫ (PortalZone.hide): тот же принцип — колбэк «портал pz уже
     обнаружен?» передаётся только из игры (s.portalSeen / s.portalSeenMe[я]); без колбэка
     — авторский режим: скрытые порталы рисуются приглушённо с пометкой «СКРЫТ». */
  portalVisible?: (pz: PortalZone) => boolean;
  tokens: TokenDraw[];
  time: number;
  hoverCell: number | null;
  mystery?: Set<number>; // ячейки, которые ещё не «открыты» — рисуем как «?»
  hush?: Set<number>; // v0.99 СКРЫТЫЕ РОМЫ/ЗАДАНИЯ (cell.hideInfo, ещё не открытые): ячейка рисуется
  // как обычно (тип/иконка/номер видны), но название «рома», картинка и подпись задания — «???»
  // (и сама картинка задания/рома не рисуется — она тоже выдала бы содержимое до прихода)
  sndRadii?: boolean; // пунктирные круги радиуса звука у анимаций со звуком (только редактор карт; в игре не рисуем)
  broken?: Record<number, { left: number }>; // разбитые ячейки: трещины + счётчик ходов до восстановления
  brokenAt?: Record<number, number>; // ЛОКАЛЬНЫЙ момент появления разбития (Date.now() клиента) — короткая анимация разлёта осколков после разбития
  bossDown?: Record<string, boolean>; // повержённые боссы: статичный кадр побеждённого
  /* разовые реакции боссов (fx): клип играется ОДИН раз от start (rAF-мс), дойдя до последнего кадра — замирает */
  bossFx?: Record<string, { frames: string[]; fps: number; start: number; bw?: number; bh?: number; ax?: number; ay?: number }>; // v0.100: + база/якорь клипа
  /* QUEST: NPC на карте — рисуются с клипом done, если ВСЕ их квесты сданы ЭТИМ игроком (done считает клиент) */
  npcs?: { npc: PlacedNpc; def: NpcLibEntry; done: boolean }[];
  /* РЕЖИМ КОМНАТ (АЙЗЕК): прямоугольник текущей плитки-комнаты (px поля).
   Передаётся только из игры при включённом roomMode; в редакторе не передаётся.
   Всё за пределами прямоугольника скрывается темнотой + светящаяся граница комнаты. */
  /* v0.151: АКТИВНЫЙ ФОН «КАРТА B» (события «смена карты», пишет хост в сессии):
   map — вся карта показывает карту B; tiles — id карт-плиток с картой B; plates —
   номера плиток (plateSize) с картой B. С v0.152 редактор тоже передаёт bgB —
   ПРЕДПРОСМОТР варианта, который сейчас выбран переключателем «КАРТА A / КАРТА B» */
  bgB?: { map?: boolean; tiles?: Record<string, boolean>; plates?: Record<number, boolean> };
  room?: { x: number; y: number; w: number; h: number } | null;
  /* ТУМАН ИССЛЕДОВАНИЯ (карта мира в режиме комнат, v0.50.0): номера ОТКРЫТЫХ плиток.
   Передаётся из игры только в общем плане/заглядывании карты мира: все плитки, НЕ вошедшие
   в список, рисуются ПОСЛЕДНИМ слоем залитыми темнотой (карта заполняется по мере исследования). */
  visitedPlates?: number[] | null;
  /* v0.53: ХАБ-ПЛИТКА (номер с 1) — видна на карте мира ВСЕГДА, туман её не скрывает;
     на плане рисуется табличка «ХАБ». Ставится в редакторе карт (map.hubPlate). */
  hubPlate?: number | null;
  /* v0.124: ТУМАН НЕОТКРЫТЫХ КАРТ-ПЛИТОК (плиточный режим + «скрывать не открытые» / FRENDY):
     ID карт-плиток, которые на карте мира/заглядывании залиты темнотой — не видно ни локаций,
     ни предметов (микросхем Френди). Плитка открывается, когда туда доходит любой игрок. */
  hiddenTiles?: string[] | null;
  /* v0.55: снятые квестами стены — ДВЕРИ (стены с key) таких стен не рисуем */
  wallsRemoved?: string[];
  /* ---------- ПАТРУЛИРОВАНИЕ (v0.52.0) ----------
   patrolBase — синхронный тик отсчёта (s.startedAt партии); patrolNow — текущий момент.
   Передаются только из игры: у боссов/NPC с маршрутом позиция считается формулой patrolPos.
   В редакторе НЕ передаются — персонаж стоит на месте, а маршрут рисуется пунктиром
   (patrolRoutes — только редактор: пунктирные линии + точки-кружки с номерами). */
  patrolBase?: number;
  patrolNow?: number;
  patrolFreeze?: Record<string, number>; // PlacedBoss.id → момент (мс), в который босс погиб и замер
  /* v0.65: КИНО-ЗАХВАТ — босс НЕСЁТ пойманную фишку к точке 1: позиция босса задаётся
     НАПРЯМУЮ (bossCarry[id] = { x, y, phase }), минуя формулу патруля; phase 0..1 —
     прогресс несения: рывок-«схватил» (тряска + всплеск размера) и бобыление в дороге */
  bossCarry?: Record<string, { x: number; y: number; phase: number }>;
  npcFreeze?: Record<string, number>; // v0.54: PlacedNpc.id → момент (мс), в который NPC замер — с ним ОТКРЫТ ДИАЛОГ (патруль стоит, пока идёт разговор)
  npcPin?: Record<string, { x: number; y: number }>; // v0.57: ЖЁСТКАЯ привязка NPC на время заморозки мира (диалог/торговля/кат-сцена): позиция посчитана ОДИН раз на момент заморозки и рисуется напрямую, минуя формулу патруля — NPC гарантированно стоит
  patrolRoutes?: { pts: { x: number; y: number }[]; color: string }[];
  /* v0.56: маршруты КАТ-СЦЕН (только редактор): пунктир + точки-кружки с номерами,
     зона-триггер — пунктирный прямоугольник с плашкой «ТРИГГЕР»; active — выделенная */
  cutViz?: { pts: { x: number; y: number }[]; zone: { x: number; y: number; w: number; h: number } | null; color: string; active: boolean }[];
  /* v0.123 FRENDY: предметы НА ПОЛЕ (микросхемы/выброшенное) и супер-босс Френди (позиция сглажена клиентом) */
  frendyChips?: { id: string; x: number; y: number; kind?: string; taskIdx?: number }[] | null; // v0.144: у картриджей — taskIdx задания; v0.148: id нужен отскоку «не влез в рюкзак»
  /* v0.148: ОТСКОК «НЕ ВЛЕЗ В РЮКЗАК» — подпрыгивает сам предмет на земле (id + момент начала,
     часы rAF/performance.now — те же, что o.time); в Diablo 1 вещь взлетает и падает обратно */
  chipBounce?: { id: string; ts: number } | null;
  /* v0.144 FRENDY: ПРИСТАВКИ ВМЕСТО ЯЧЕЕК — режим, сессия и арты картриджей */
  frendyMode?: boolean;                                // режим карты FRENDY — ячейки задания рисуются ПРИСТАВКАМИ
  frendyConsoles?: Record<string, number | null>;      // какой картридж вставлен (нет ключа — «свой»)
  taskCartImgs?: Record<string, string | null>;        // taskIdx → арт картриджа (обложка рома / фото платформы)
  taskTitles?: Record<string, string | null>;          // taskIdx → название задания (подпись под приставкой)
  consoleImgs?: Record<string, string | null>;         // v0.145: индекс приставки → фото ЕЁ региона (Dendy/Famicom/NES по рому)
  /* v0.136: + walking/flip — идёт ли Френди сейчас (цикл ходьбы vs стойка) и разворот спрайта
     (рисунок смотрит ВЛЕВО — при движении вправо флипаем; считает GameScreen по скорости) */
  frendyBoss?: { x: number; y: number; fx?: string | null; fxTs?: number; targetId?: string | null; walking?: boolean; flip?: boolean } | null;
  /* v0.132 ЭПИЛОГ: спрайты агентов АЛЬДЕР/СКАЛЛЕР (кадр уже выбран в GameScreen: ходьба/IDLE) */
  agents?: { who: 'alder' | 'skaller'; x: number; y: number; img: HTMLImageElement | null; flip?: boolean }[] | null;
  /* v0.134 ЭПИЛОГ «Секретные материалы»: место преступления очищено — ВСЕ ячейки СКРЫТЫ,
     кроме одной (индекс ячейки печи). Стрелки/номера/флаг старта/боссы/NPC тоже скрыты.
     Ячейки в данных остаются (логика не тронута) — их просто не видно игрокам. */
  keepCellOnly?: number | null;
  /* v0.154 FRENDY: НЕ РИСОВАТЬ стрелки-маршруты между ячейками (золотую дорогу, белый
     пунктир порядка, коралловый «ПЕРЕХОД») — в игре игрок ходит свободно, мимо ячеек,
     и линии только путают. Ставится из GameScreen (isFrendy); в редакторе карт план
     со стрелками остаётся как был. */
  noCellLinks?: boolean;
}

function px(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, pattern: string[], color: string) {
  ctx.fillStyle = color;
  for (let r = 0; r < pattern.length; r++) {
    for (let c = 0; c < pattern[r].length; c++) {
      if (pattern[r][c] === '1') ctx.fillRect(x + c * s, y + r * s, s, s);
    }
  }
}

const STAR = ['..1..', '.111.', '11111', '.111.', '1.1.1'];
const SKULL = ['.111.', '11111', '10101', '11111', '.1.1.'];
const PAD = ['.111.', '11111', '11111', '.111.'];
const QUIZ = ['.111.', '1..11', '..11.', '..1..', '.....', '..1..'];
const REST = ['11111', '...1.', '..1..', '.1...', '11111']; // буква Z — «передышка»
const BOX = ['11111', '1...1', '11111', '.1.1.', '11111']; // лутбокс RUBG
const FURN = ['11111', '12231', '12321', '11111', '.333.']; // иконка ПЕЧИ ФРЕНДИ (кирпич + огонь) — малые ячейки

/* v0.123 FRENDY: ПЕЧЬ — кирпичная печь с ЖИВЫМ огнём (большая ячейка). Центр (cx,cy), s — половина ширины. */
const drawFurnace = (ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number, time: number) => {
  ctx.save();
  ctx.translate(cx, cy);
  const w = s * 2, h = s * 1.9;
  const y0 = -h * 0.34;
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.fillRect(-w / 2 + 2, y0 + h - 1, w - 4, 4);
  /* кирпичный корпус */
  const g = ctx.createLinearGradient(0, y0, 0, y0 + h);
  g.addColorStop(0, '#6e3226');
  g.addColorStop(0.5, '#8a4030');
  g.addColorStop(1, '#57251c');
  ctx.fillStyle = g;
  ctx.fillRect(-w / 2, y0, w, h);
  /* кирпичная кладка */
  ctx.strokeStyle = 'rgba(28,10,8,0.5)';
  ctx.lineWidth = 1;
  for (let r = 1; r < 4; r++) { const yy = y0 + (h / 4) * r; ctx.beginPath(); ctx.moveTo(-w / 2 + 1, yy); ctx.lineTo(w / 2 - 1, yy); ctx.stroke(); }
  for (let r = 0; r < 4; r++) {
    const yy = y0 + (h / 4) * r;
    const off = r % 2 ? 0 : w / 4;
    for (let c = 0; c < 2; c++) { const xx = -w / 2 + off + (w / 2) * c + w / 4; if (xx > -w / 2 + 2 && xx < w / 2 - 2) { ctx.beginPath(); ctx.moveTo(xx, yy + 1); ctx.lineTo(xx, yy + h / 4 - 1); ctx.stroke(); } }
  }
  /* труба */
  ctx.fillStyle = '#4d2018';
  ctx.fillRect(-w * 0.12, y0 - h * 0.22, w * 0.24, h * 0.24);
  /* арка топки */
  const aw = w * 0.52, ah = h * 0.42;
  const ax0 = -aw / 2, ay0 = y0 + h - ah - h * 0.08;
  ctx.fillStyle = '#1a0b08';
  ctx.beginPath();
  ctx.moveTo(ax0, ay0 + ah);
  ctx.lineTo(ax0, ay0 + aw / 2);
  ctx.quadraticCurveTo(0, ay0 - aw * 0.14, ax0 + aw, ay0 + aw / 2);
  ctx.lineTo(ax0 + aw, ay0 + ah);
  ctx.closePath();
  ctx.fill();
  /* живой огонь (мерцает) */
  const fl = 0.75 + 0.25 * Math.sin(time / 130) + 0.08 * Math.sin(time / 47);
  const fg = ctx.createLinearGradient(0, ay0 + ah, 0, ay0 + ah - ah * 0.9 * fl);
  fg.addColorStop(0, '#ffdf6b');
  fg.addColorStop(0.45, '#ff8b3f');
  fg.addColorStop(1, 'rgba(255,80,30,0)');
  ctx.fillStyle = fg;
  ctx.beginPath();
  const fb = ay0 + ah - 2;
  ctx.moveTo(ax0 + aw * 0.12, fb);
  ctx.quadraticCurveTo(ax0 + aw * 0.3, fb - ah * 0.55 * fl, ax0 + aw * 0.5, fb - ah * 0.95 * fl);
  ctx.quadraticCurveTo(ax0 + aw * 0.72, fb - ah * 0.5 * fl, ax0 + aw * 0.88, fb);
  ctx.closePath();
  ctx.fill();
  /* зарево */
  ctx.globalAlpha = 0.16 + 0.07 * Math.sin(time / 210);
  const rg = ctx.createRadialGradient(0, fb - ah * 0.3, 2, 0, fb - ah * 0.3, s * 1.5);
  rg.addColorStop(0, '#ff9a4d');
  rg.addColorStop(1, 'rgba(255,120,40,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(-s * 1.6, -s * 1.6, s * 3.2, s * 3.2);
  ctx.globalAlpha = 1;
  ctx.restore();
};

/* v0.144 FRENDY: ПРИСТАВКА на месте ячейки задания — фотография настоящей консоли
   (Dendy Classic / Famicom / NES — по индексу ячейки) + ВСТАВЛЕННЫЙ КАРТРИДЖ (обложка
   задания, маленьким в зоне слота) + подпись: игра на картридже или «ПРИСТАВКА». */
const drawFrendyConsole = (
  ctx: CanvasRenderingContext2D, W: number, H: number, idx: number, time: number,
  consoles: Record<string, number | null> | undefined, cartImgs: Record<string, string | null> | undefined,
  titles: Record<string, string | null> | undefined, isHush: boolean,
  consoleImgs?: Record<string, string | null>,
  withShadow = false, // v0.197: тени ВЫКЛ по умолчанию (переключатель в Опциях)
) => {
  /* v0.145: фото приставки — ПО РЕГИОНУ её родного рома (Dendy/Famicom/NES);
     нет региона (старые карты) — прежняя детерминированная по индексу */
  const img = getImage(consoleImgs?.[idx] || frendyConsoleImg(idx));
  const sz = Math.min(W, H);
  if (img) {
    const iw = img.naturalWidth || 1, ih = img.naturalHeight || 1;
    const sc = Math.min((W * 0.88) / iw, (H * 0.82) / ih);
    const dw = iw * sc, dh = ih * sc;
    /* мягкая тень под корпусом + фото */
    if (withShadow) {
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.beginPath();
      ctx.ellipse(0, dh / 2 + H * 0.055, dw * 0.42, dh * 0.07, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.drawImage(img, -dw / 2, -dh / 2 - H * 0.04, dw, dh);
  }
  /* какой картридж вставлен (ленивое «свой», если таблицы/ключа нет) */
  let taskIdx: number | null;
  if (consoles && Object.prototype.hasOwnProperty.call(consoles, idx)) {
    const v = consoles[idx];
    taskIdx = typeof v === 'number' && v >= 0 ? v : null;
  } else {
    taskIdx = idx;
  }
  if (taskIdx !== null && !isHush) {
    const src = cartImgs ? cartImgs[taskIdx] ?? null : null;
    const cart = src ? getImage(src) : null;
    if (cart) {
      const cw0 = sz * 0.4;
      const ch0 = cw0 * ((cart.naturalHeight || 1) / (cart.naturalWidth || 1));
      const chC = Math.min(ch0, sz * 0.3);
      const cwC = chC * ((cart.naturalWidth || 1) / (cart.naturalHeight || 1));
      /* подставка-тень, чтобы картридж «лежал» на приставке */
      if (withShadow) {
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.beginPath();
        ctx.ellipse(0, H * 0.1 + 2, cwC * 0.55, chC * 0.14, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.drawImage(cart, -cwC / 2, H * 0.1 - chC / 2, cwC, chC);
      /* мигающий светодиод питания */
      const led = 0.5 + 0.5 * Math.sin(time / 300);
      ctx.fillStyle = `rgba(255,70,60,${0.35 + 0.65 * led})`;
      ctx.beginPath();
      ctx.arc(cwC / 2 + 4, H * 0.1 + chC / 2, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  /* подпись — только у достаточно крупных ячеек (в маленьких места нет) */
  if (H >= 56) {
    const title = isHush ? '???' : ((titles ? (titles[taskIdx ?? ''] ?? null) : null) || 'ПРИСТАВКА');
    ctx.fillStyle = 'rgba(7,9,18,0.75)';
    ctx.fillRect(-W / 2 + 3, H / 2 - 14, W - 6, 11);
    ctx.fillStyle = '#e9ecff';
    ctx.font = '7px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(String(title).toUpperCase().slice(0, Math.max(4, Math.floor((W - 12) / 7))), 0, H / 2 - 5.5);
  }
};

/* v0.123 FRENDY: МИКРОСХЕМА на поле — зелёная плата с ножками и мигающим светодиодом.
   Чужой предмет (kind, кроме 'frendyChip' — v0.154) — рисуем эмодзи вещи. */
const drawFrendyChip = (ctx: CanvasRenderingContext2D, cx: number, cy: number, time: number, kind?: string, cartImg?: string | null, withShadow = false) => {
  ctx.save();
  ctx.translate(cx, cy);
  /* v0.154: выброшенная МИКРОСХЕМА (kind === 'frendyChip') рисуется ТОЙ ЖЕ ЗЕЛЁНОЙ
     ПИКСЕЛЬНОЙ МИКРОСХЕМОЙ, что и «родные» чипы на карте и что в рюкзаке (ChipArt):
     раньше выброшенная рисовалась иконкой каталога 🔩 — она похожа на КОСТЬ и смотрелась
     тускло-мелкой («прозрачной»). Остальные выброшенные предметы — та же иконка каталога,
     что и в рюкзаке, но КРУПНЕЕ (14px → 20px): на полу читается чётко, не «прозрачно». */
  if (kind && kind !== 'frendyChip') {
    /* v0.143: выброшенная вещь — иконка БЕЗ ОБОДКА (заказчик): мягкая тень на земле +
       значок ИЗ ТОГО ЖЕ КАТАЛОГА (RUBG_ITEMS.icon), что и в инвентаре — картинки
       на полу и в рюкзаке теперь совпадают один в один */
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(0, 9, 10, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();
    /* v0.144: картридж ЗАДАНИЯ на полу — его ОБЛОЖКА (фото платформы/своя картинка),
       как в редакторе; без картинки (старые сейвы) — прежний 📼 */
    if (kind === 'dendyCart' && cartImg) {
      const cimg = getImage(cartImg);
      if (cimg) {
        const chH = 19;
        const cwW = chH * ((cimg.naturalWidth || 1) / (cimg.naturalHeight || 1));
        ctx.drawImage(cimg, -cwW / 2, -chH / 2 - 1, cwW, chH);
        ctx.restore();
        return;
      }
    }
    ctx.font = '20px serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(RUBG_ITEMS[kind as keyof typeof RUBG_ITEMS]?.icon ?? '📦', 0, 1);
    ctx.restore();
    return;
  }
  /* тень под МИКРОСХЕМОЙ (v0.197: рисуется только при включённых тенях —
     «Тени под персонажами и приставками» в Опциях, по умолчанию ВЫКЛ) */
  if (withShadow) {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath();
    ctx.ellipse(0, 9, 10, 4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  /* ножки */
  ctx.fillStyle = '#c9a13c';
  for (let i = -2; i <= 2; i++) { ctx.fillRect(i * 5 - 1, 4, 2, 6); ctx.fillRect(i * 5 - 1, -10, 2, 6); }
  /* плата */
  ctx.fillStyle = '#1f7a3d';
  ctx.fillRect(-9, -8, 18, 16);
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(-9, -8, 18, 3);
  /* дорожки */
  ctx.strokeStyle = 'rgba(200,255,210,0.5)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(-7, 5); ctx.lineTo(-2, 5); ctx.lineTo(-2, 1); ctx.lineTo(3, 1); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(7, -5); ctx.lineTo(2, -5); ctx.stroke();
  /* чип-кристалл */
  ctx.fillStyle = '#12335a';
  ctx.fillRect(-4, -4, 8, 7);
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  ctx.fillRect(-4, -4, 8, 2);
  /* мигающий светодиод */
  const led = 0.5 + 0.5 * Math.sin(time / 260);
  ctx.fillStyle = `rgba(255,70,60,${0.35 + 0.65 * led})`;
  ctx.beginPath();
  ctx.arc(6, 4, 2 + led, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
};

/* v0.136 ФРЕНДИ НА ПОЛЕ — СПРАЙТ (фирменный арт заказчика, src/frendyAssets) вместо
   пиксельной заглушки-«Крюгера» (федора/свитер/коготь вынесены в фолбэк ниже — они
   рисуются только пока картинки ещё грузятся). Спрайт рисуется с якорем «ноги» в
   точке (cx, cy+22) — как у прежней заглушки (позиция босса на поле не сдвинулась),
   рост CELL*1.55 — как у агентов. walking=true — ПОЛНЫЙ цикл ходьбы (15 кадров по 55 мс,
   v0.137 — все кадры заказчика, нормализованы по высоте), иначе СТАТИЧНАЯ стойка
   (v0.137: дыхания больше нет). flip=true — спрайт разворачивается влево (рисунок
   смотрит ВПРАВО — сырые кадры заказчика; v0.137: в v0.136 было наоборот). Разовые
   эффекты fx: 'attack' — красные росчерки лапы; 'catch' — фиолетовое
   кольцо захвата — поверх спрайта, как раньше. */
const drawFrendyBoss = (ctx: CanvasRenderingContext2D, cx: number, cy: number, time: number, fx?: string | null, fxTs?: number, walking?: boolean, flip?: boolean, withShadow = false) => {
  ctx.save();
  ctx.translate(cx, cy);
  /* тень под ногами (v0.197: только при включённых тенях в Опциях — по умолчанию ВЫКЛ) */
  if (withShadow) {
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(0, 22, 17, 6, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const im = frendyFrame(!!walking, time);
  if (im) {
    const h = CELL * 1.55; // рост на поле — как у агентов
    const w = h * (im.naturalWidth / Math.max(1, im.naturalHeight));
    ctx.save();
    if (flip) ctx.scale(-1, 1);
    ctx.drawImage(im, -w / 2, 22 - h, w, h);
    ctx.restore();
  }
  /* v0.138: фолбэк-«Крюгер» (свитер+федора) УДАЛЁН — из-за него при начале ходьбы
     проскакивал кадр старой анимации, пока очередной кадр цикла ещё догружался.
     Теперь все кадры предзагружены заранее (frendyAssets), а если картинка всё же
     не готова — НЕ рисуем ничего (остаётся только тень): старый облик невозможен. */
  /* разовые анимации-заглушки */
  if (fx && fxTs) {
    const k = Math.max(0, Math.min(1, (time - fxTs) / 600)); // 0..1 за 0.6 с
    if (fx === 'attack' && k < 1) {
      ctx.save();
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = '#ff4646';
      ctx.lineWidth = 3;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(10 + i * 7, 0, 14 + i * 3, -0.9 + k * 0.8, 0.5 + k * 0.8);
        ctx.stroke();
      }
      ctx.restore();
    } else if (fx === 'catch' && k < 1) {
      ctx.save();
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = '#c07aff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 0, 10 + k * 30, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#ff5d73';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 6 + k * 20, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
};

/* v0.138: пиксельная заглушка «Крюгера» (v0.123–v0.135, свитер+федора) УДАЛЕНА —
   из-за ленивой загрузки кадров она «проскакивала» кадром старой анимации Френди.
   Все кадры теперь предзагружаются в frendyAssets.ts, фолбэк больше не нужен. */

/* v0.55 ЦЕЛЫЙ ЯЩИК RUBG — ПЕРЕНАРИСОВАН (п.8): раньше был простой пиксельный силуэт
   с «перекрестием» (5×5 спрайт BOX) — сломанные ящики выглядели красивее целого.
   Теперь это полноценный деревянный ящик: доски, рама, металлические уголки,
   замок-задвижка, мягкая тень и блик. Рисуется центром (cx,cy), размер s — половина ширины. */
const drawCrate = (ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number) => {
  ctx.save();
  ctx.translate(cx, cy);
  const w = s * 2, h = s * 1.7;
  const y0 = -h * 0.32; // корпус чуть ниже центра (место для подписи над ящиком)
  /* тень под ящиком */
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.fillRect(-w / 2 + 2, y0 + h - 1, w - 4, 4);
  /* корпус — тёплое дерево с вертикальным градиентом */
  const grad = ctx.createLinearGradient(0, y0, 0, y0 + h);
  grad.addColorStop(0, '#8a5a22');
  grad.addColorStop(0.55, '#a8742e');
  grad.addColorStop(1, '#6d4519');
  ctx.fillStyle = grad;
  ctx.fillRect(-w / 2, y0, w, h);
  /* горизонтальные доски — тонкие тёмные швы */
  ctx.fillStyle = 'rgba(61,38,12,0.55)';
  for (let i = 1; i <= 2; i++) ctx.fillRect(-w / 2 + 1, y0 + (h / 3) * i - 0.8, w - 2, 1.6);
  /* диагональная схватка (классика ящиков) — светлая доска уголком */
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2 + 1, y0 + 1, w - 2, h - 2);
  ctx.clip();
  ctx.strokeStyle = 'rgba(196,142,66,0.85)';
  ctx.lineWidth = Math.max(2, s * 0.16);
  ctx.beginPath();
  ctx.moveTo(-w / 2, y0 + h);
  ctx.lineTo(w / 2, y0);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(80,50,16,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-w / 2, y0 + h);
  ctx.lineTo(w / 2, y0);
  ctx.stroke();
  ctx.restore();
  /* внешняя рама — тёмная */
  ctx.strokeStyle = '#3a2408';
  ctx.lineWidth = 2;
  ctx.strokeRect(-w / 2, y0, w, h);
  /* металлические уголки */
  ctx.fillStyle = '#4b4f5c';
  const cs = Math.max(3, s * 0.22);
  ctx.fillRect(-w / 2, y0, cs, cs);
  ctx.fillRect(w / 2 - cs, y0, cs, cs);
  ctx.fillRect(-w / 2, y0 + h - cs, cs, cs);
  ctx.fillRect(w / 2 - cs, y0 + h - cs, cs, cs);
  /* замок-задвижка по центру передней грани */
  ctx.fillStyle = '#5c6172';
  ctx.fillRect(-s * 0.16, y0 + h * 0.38, s * 0.32, s * 0.34);
  ctx.strokeStyle = '#23252d';
  ctx.lineWidth = 1;
  ctx.strokeRect(-s * 0.16, y0 + h * 0.38, s * 0.32, s * 0.34);
  ctx.fillStyle = '#23252d';
  ctx.beginPath();
  ctx.arc(0, y0 + h * 0.38 + s * 0.17, Math.max(1, s * 0.05), 0, Math.PI * 2);
  ctx.fill();
  /* блик сверху */
  ctx.fillStyle = 'rgba(255,224,150,0.20)';
  ctx.fillRect(-w / 2 + 2, y0 + 1.5, w - 4, 2);
  ctx.restore();
};

const PLANE = ['...1...', '..111..', '1111111', '..111..', '..1.1..']; // схематичный самолёт (вид сверху)
const FLAG = ['1....', '1111.', '11111', '1111.', '1....'];
const flagIcon = (ctx: CanvasRenderingContext2D, s: number, color: string) => {
  px(ctx, -2 * s, -2.5 * s, s, FLAG, color);
};

function tilesetMap(map: GameMap): Map<string, TileImg> {
  return new Map((map.tileset ?? []).map((t) => [t.id, t]));
}

/* ---------- v0.194: КЕШ ПРЕДРАСТРИРОВАННЫХ ФОНОВ ПЛИТОК (замена отсечению v0.193) ----------
   Исходная причина чёрных глюков осталась: большие JPEG-фоны плиток (1024-1440²,
   растянутые в 1280²) масштабировались с клипом и сглаживанием КАЖДЫЙ КАДР — на это
   уходила основная нагрузка растеризатора. Теперь каждая плитка рисуется в свой
   канвас ОДИН раз (тот же масштаб и то же сглаживание, что были в кадре), а дальше
   каждый кадр — мгновенный блит готового растра 1:1: ни масштабирования, ни клипа,
   ни save/restore. Попиксельно результат тот же: «real» рисуется 1:1, и вылезающее
   за плитку срезается границей канваса — ровно как раньше срезал clip(). */
const bgCache = new Map<string, HTMLCanvasElement>();
function cachedTileBg(url: string, real: boolean, w: number, h: number): HTMLCanvasElement | null {
  const img = getImage(url);
  if (!img) return null;
  const W = Math.max(1, Math.round(w));
  const H = Math.max(1, Math.round(h));
  const key = `${W}x${H}:${real ? 'r' : 's'}:${url}`;
  let cv = bgCache.get(key);
  if (!cv) {
    cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const c = cv.getContext('2d');
    if (!c) return null;
    c.imageSmoothingEnabled = true;
    if (real) c.drawImage(img, 0, 0); // 1:1; вылезающее за плитку режется границей канваса (был clip)
    else c.drawImage(img, 0, 0, W, H);
    bgCache.set(key, cv);
    if (bgCache.size > 32) { // LRU: прижившийся набор фонов карт держим постоянно
      const k0 = bgCache.keys().next().value;
      if (k0) bgCache.delete(k0);
    }
  }
  return cv;
}

export function drawBoard(ctx: CanvasRenderingContext2D, map: GameMap, o: BoardDrawOpts) {
  const { view, width, height } = o;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0b0e1c';
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(view.zoom, view.zoom);
  ctx.translate(-view.x, -view.y);

  const b = mapSize(map);
  /* v0.197: тени под персонажами и приставками — ВЫКЛ по умолчанию (переключатель в Опциях,
     options.entityShadows → o.shadows; редактор карт поле не передаёт — тоже без теней) */
  const shadows = o.shadows ?? false;
  /* v0.194: ОТСЕЧЕНИЕ v0.193 СНЯТО (заказчик: «ограничение отрисовки рушит отображение
     полной карты при нажатии на select — верни как было»). Видимая область считалась от
     камеры мира, а на карте мира по SELECT нужен весь план — отсечение резало фоны
     не в том прямоугольнике. Нагрузку на растеризацию снимает КЕШ ФОНОВ ПЛИТОК ниже:
     тот же результат рисуется без масштабирования больших JPEG и клипов каждый кадр. */
  // подложка карты
  ctx.fillStyle = '#10142a';
  ctx.fillRect(-24, -24, b.w + 48, b.h + 48);
  ctx.strokeStyle = '#313c72';
  ctx.lineWidth = 6;
  ctx.strokeRect(-24, -24, b.w + 48, b.h + 48);
  ctx.strokeStyle = 'rgba(74,88,168,0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(-12, -12, b.w + 24, b.h + 24);

  // ОБЩИЙ ФОН КАРТЫ (редактор в стиле Tiled): растянут на поле или 1:1.
  // v0.151: когда событие сменило фон (o.bgB.map) и у карты есть КАРТА B — рисуем её.
  {
    const bgUrl = o.bgB?.map && map.bgB ? map.bgB : map.bg;
    if (bgUrl) {
      const img = getImage(bgUrl);
      if (img) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, b.w, b.h);
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        if (map.bgMode === 'real') ctx.drawImage(img, 0, 0);
        else ctx.drawImage(img, 0, 0, b.w, b.h);
        ctx.restore();
      }
    }
  }

  // СВОИ ФОНЫ КАРТ-ПЛИТОК (плиточный режим карт): у каждой карты-плитки своя
  // «локация». Рисуется ПОВЕРХ общего фона карты, ТОЛЬКО в пределах своей плитки.
  // v0.151: событие «смена карты» (o.bgB.tiles[t.id]) показывает КАРТУ B этой плитки.
  if (map.tileGrid && map.tileBgs) {
    const tg = map.tileGrid;
    for (const t of tg.tiles) {
      const pb = map.tileBgs[t.id];
      if (!pb) continue;
      const url = o.bgB?.tiles?.[t.id] && pb.bgB ? pb.bgB : pb.bg;
      if (!url) continue;
      const px = t.col * tg.w, py = t.row * tg.h;
      const cvB = cachedTileBg(url, pb.bgMode === 'real', tg.w, tg.h); // v0.194: блит из кеша вместо масштаба+клипа каждый кадр
      if (!cvB) continue;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(cvB, px, py);
    }
  }

  // СВОИ ФОНЫ ПЛИТОК: у каждой плитки может быть своя картинка («другая локация»).
  // Рисуется ПОВЕРХ общего фона карты, ТОЛЬКО в пределах своей плитки.
  // v0.151: событие «смена карты» (o.bgB.plates[num]) показывает КАРТУ B этой плитки.
  if (map.plateSize && map.plateBgs) {
    const ps = map.plateSize;
    const cols = Math.ceil(b.w / ps);
    const rows = Math.ceil(b.h / ps);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const pb = map.plateBgs[r * cols + c + 1]; // ключ — номер плитки как в навигаторе (с 1)
        if (!pb) continue;
        const url = o.bgB?.plates?.[r * cols + c + 1] && pb.bgB ? pb.bgB : pb.bg;
        if (!url) continue;
        const px = c * ps, py = r * ps;
        const pw = Math.min(ps, b.w - px), ph = Math.min(ps, b.h - py); // краевая плитка может быть неполной
        const cvB = cachedTileBg(url, pb.bgMode === 'real', pw, ph); // v0.194: блит из кеша вместо масштаба+клипа каждый кадр
        if (!cvB) continue;
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(cvB, px, py);
      }
    }
  }

  // СТАРЫЙ формат тайлов (глобальная библиотека) — только пока карта не переехала в штампы
  if (map.tiles.length > 0 && !(map.stamps && map.stamps.length)) {
    for (const pt of map.tiles) {
      const tile = o.tileById.get(pt.tileId);
      if (!tile) continue;
      const img = getImage(tile.dataUrl);
      const cx = (pt.x + tile.gw / 2) * CELL;
      const cy = (pt.y + tile.gh / 2) * CELL;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((pt.rot * Math.PI) / 2);
      const w = tile.gw * CELL;
      const h = tile.gh * CELL;
      if (img) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
      } else {
        ctx.fillStyle = '#1a2244';
        ctx.fillRect(-w / 2, -h / 2, w, h);
      }
      ctx.restore();
    }
  }

  // ШТАМПЫ (тайлы редактора в стиле Tiled): сначала СЛОЙ (layer снизу вверх), внутри слоя — порядок в массиве (последние сверху)
  const tset = tilesetMap(map);
  const stamps = map.stamps ?? [];
  for (const si of stampsDrawOrder(map)) {
    const st = stamps[si];
    if (!st) continue;
    const t = tset.get(st.tid);
    const img = t ? getImage(t.dataUrl) : null;
    ctx.save();
    ctx.translate(st.x, st.y);
    ctx.rotate((st.rot * Math.PI) / 2);
    if (st.flip) ctx.scale(-1, 1); // ЗЕРКАЛО по горизонтали — для тайлов, нарисованных только в одну сторону
    if (img) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, -st.w / 2, -st.h / 2, st.w, st.h);
    } else {
      ctx.fillStyle = 'rgba(26,34,68,0.8)';
      ctx.fillRect(-st.w / 2, -st.h / 2, st.w, st.h);
      ctx.strokeStyle = '#ff5d73';
      ctx.lineWidth = 2;
      ctx.strokeRect(-st.w / 2, -st.h / 2, st.w, st.h);
    }
    ctx.restore();
  }

  // РАЗМЕЩЁННЫЕ АНИМАЦИИ: поверх тайлов, под ячейками; кадр выбирается по времени
  const alib = new Map((map.animLib ?? []).map((a) => [a.id, a]));
  for (const pa of map.anims ?? []) {
    const entry = alib.get(pa.aid);
    if (!entry || !entry.clip.frames.length) continue;
    // круг радиуса звука — только в редакторе карт: автор видит зону срабатывания
    if (o.sndRadii && entry.snd && pa.r && pa.r > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pa.x, pa.y, pa.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(46,230,168,0.06)';
      ctx.fill();
      ctx.setLineDash([10, 7]);
      ctx.strokeStyle = 'rgba(46,230,168,0.75)';
      ctx.lineWidth = 2 / Math.max(0.05, view.zoom);
      ctx.stroke();
      ctx.restore();
    }
    const img = getImage(entry.clip.frames[clipFrameIdx(entry.clip, o.time)]);
    if (!img) continue;
    ctx.save();
    ctx.translate(pa.x, pa.y);
    ctx.imageSmoothingEnabled = true;
    /* v0.100: с базой+якорем клипа масштаб считаем по БАЗЕ (исходному тайлу) и садим якорь
       на точку размещения — тайл при сдвигах кадров НЕ уменьшается (двигается только картинка).
       Без меты (старые клипы) — растягиваем канву в габарит, как раньше */
    const acl = entry.clip;
    if (acl.bw && acl.bh) {
      const kx = pa.w / acl.bw, ky = pa.h / acl.bh;
      const ax = acl.ax ?? (img.width || 1) / 2, ay = acl.ay ?? (img.height || 1) / 2;
      ctx.drawImage(img, -ax * kx, -ay * ky, (img.width || 1) * kx, (img.height || 1) * ky);
    } else {
      ctx.drawImage(img, -pa.w / 2, -pa.h / 2, pa.w, pa.h);
    }
    ctx.restore();
  }

  // v0.128: МЕЛОДИИ НА КАРТЕ — бейдж-нота (виниловый кружок с ♪) и радиус проигрывания.
  // Видны и в игре (полупрозрачно — видно, ОТКУДА музыка), и в редакторе;
  // пунктирный круг радиуса — только в редакторе (o.sndRadii). r = 0/нет — без круга (вся карта)
  for (const pm of map.melodies ?? []) {
    if (o.sndRadii && pm.r && pm.r > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pm.x, pm.y, pm.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(90,169,255,0.05)';
      ctx.fill();
      ctx.setLineDash([10, 7]);
      ctx.strokeStyle = 'rgba(90,169,255,0.8)';
      ctx.lineWidth = 2 / Math.max(0.05, view.zoom);
      ctx.stroke();
      ctx.restore();
    }
    const R = Math.max(11, 13 / Math.max(0.05, view.zoom));
    ctx.save();
    ctx.globalAlpha = o.sndRadii ? 1 : 0.62; // в редакторе ярче, в игре — скромный маркер
    ctx.beginPath();
    ctx.arc(pm.x, pm.y, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(13,18,38,0.85)';
    ctx.fill();
    ctx.lineWidth = 2 / Math.max(0.05, view.zoom);
    ctx.strokeStyle = '#5aa9ff';
    ctx.stroke();
    // бороздки винила
    ctx.strokeStyle = 'rgba(90,169,255,0.35)';
    ctx.lineWidth = 1 / Math.max(0.05, view.zoom);
    for (const rr of [R * 0.62, R * 0.38]) {
      ctx.beginPath();
      ctx.arc(pm.x, pm.y, rr, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = '#9bc4ff';
    ctx.font = `${Math.round(R * 1.05)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('♪', pm.x, pm.y + R * 0.06);
    ctx.restore();
  }

  // ПОРТАЛЫ: зоны-телепорты между плитками. Видны и в игре — мягкое пульсирующее
  // сиреневое свечение с воронкой в центре (игроки должны видеть, куда заходят);
  // в редакторе карт поверх рисуются свои, более яркие, с подписями и точками перехода
  for (const pz of map.portals ?? []) {
    if (!pz.w || !pz.h) continue;
    /* v0.208 СКРЫТЫЙ ПОРТАЛ (pz.hide): в игре (передан o.portalVisible) зона и свечение
       НЕ РИСУЮТСЯ, пока портал не обнаружат (прыжок использовавшего — ему одному, либо
       всем при revealAll — движок, s.portalSeen/portalSeenMe). В редакторе (колбэка нет)
       автор видит скрытый портал приглушённым с подписью «СКРЫТ». */
    const pAuthor = !o.portalVisible;
    const pSeen = pz.hide ? (o.portalVisible ? o.portalVisible(pz) : false) : true;
    if (!pSeen && !pAuthor) continue;
    const pulse = 0.5 + 0.5 * Math.sin(o.time / 380 + pz.x * 0.01);
    ctx.save();
    ctx.beginPath();
    ctx.rect(pz.x, pz.y, pz.w, pz.h);
    ctx.fillStyle = `rgba(192,122,255,${(0.07 + 0.07 * pulse).toFixed(3)})`;
    ctx.fill();
    ctx.setLineDash([9, 6]);
    ctx.strokeStyle = `rgba(192,122,255,${(0.45 + 0.35 * pulse).toFixed(3)})`;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
    // воронка-вихрь в центре зоны (только если зона не крошечная)
    if (pz.w > 30 && pz.h > 30) {
      const cx = pz.x + pz.w / 2, cy = pz.y + pz.h / 2;
      const R = Math.min(pz.w, pz.h) * 0.3;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(o.time / 900);
      ctx.strokeStyle = `rgba(216,180,255,${(0.5 + 0.3 * pulse).toFixed(3)})`;
      ctx.lineWidth = 2;
      for (const rr of [R, R * 0.55]) {
        ctx.beginPath();
        ctx.arc(0, 0, rr, 0.35, Math.PI * 1.45);
        ctx.stroke();
      }
      ctx.fillStyle = `rgba(233,220,255,${(0.6 + 0.3 * pulse).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(2, R * 0.14), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    /* v0.209 ДВУСТОРОННИЙ ПОРТАЛ (заказчик: «в двухсторонних порталах надо рисовать портал
       с двух сторон»): у ТОЧКИ ПЕРЕХОДА рисуем второй, круглый портал с мини-воронкой —
       из него фишка вернётся в центр зоны. Видимость как у самого портала (скрытый — до
       обнаружения не виден; в редакторе виден автору всегда). */
    if (pz.twoWay && pz.tx !== undefined && pz.ty !== undefined && (pSeen || pAuthor)) {
      const rp = 0.5 + 0.5 * Math.sin(o.time / 380 + pz.tx * 0.01);
      ctx.save();
      ctx.beginPath();
      ctx.arc(pz.tx, pz.ty, 22, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(192,122,255,${(0.08 + 0.08 * rp).toFixed(3)})`;
      ctx.fill();
      ctx.setLineDash([9, 6]);
      ctx.strokeStyle = `rgba(192,122,255,${(0.5 + 0.3 * rp).toFixed(3)})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.translate(pz.tx, pz.ty);
      ctx.rotate(o.time / 900);
      ctx.strokeStyle = `rgba(216,180,255,${(0.55 + 0.3 * rp).toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, 11, 0.35, Math.PI * 1.45); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, 6, 0.35, Math.PI * 1.45); ctx.stroke();
      ctx.restore();
    }
    if (pz.hide && pAuthor) {
      // v0.208: пометка «СКРЫТ» для автора редактора (в игре этот портал не виден никому)
      ctx.save();
      ctx.font = '7px "Press Start 2P", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(233,220,255,0.9)';
      ctx.fillText('СКРЫТ', pz.x + pz.w / 2, pz.y + 11);
      ctx.restore();
    }
  }

  // v0.55 ДВЕРИ (цветные ключи): стены с key в игре ВИДНЫ — цветная зона с пунктирной
  // рамкой и замком; фишка с ключом того же цвета проходит сквозь (стена «открыта»).
  // Снятые квестом стены (wallsRemoved) не рисуются вовсе.
  // v0.152: когда СОБЫТИЕ включило КАРТУ B всей карты (o.bgB.map) и у неё есть свои
  // стены — двери рисуются из списка КАРТЫ B (стены A перестали действовать).
  for (const w of (o.bgB?.map && map.wallsB ? map.wallsB : (map.walls ?? []))) {
    if (!w.key) continue; // обычные невидимые стены по-прежнему НЕ рисуются
    if (w.id && o.wallsRemoved?.includes(w.id)) continue;
    const pulse = 0.5 + 0.5 * Math.sin(o.time / 460 + w.x * 0.013 + w.y * 0.007);
    const hex = doorKeyHex(w.key);
    const rgb = `${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)}`;
    ctx.save();
    ctx.beginPath();
    ctx.rect(w.x, w.y, w.w, w.h);
    ctx.fillStyle = `rgba(${rgb},${(0.13 + 0.08 * pulse).toFixed(3)})`;
    ctx.fill();
    ctx.setLineDash([10, 7]);
    ctx.strokeStyle = `rgba(${rgb},${(0.65 + 0.3 * pulse).toFixed(3)})`;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.setLineDash([]);
    /* замок в центре двери (если зона не крошечная) */
    if (w.w > 34 && w.h > 34) {
      const cx = w.x + w.w / 2, cy = w.y + w.h / 2;
      const R = Math.min(w.w, w.h) * 0.16;
      ctx.fillStyle = `rgba(${rgb},0.9)`;
      ctx.fillRect(cx - R * 0.8, cy - R * 0.1, R * 1.6, R * 1.25);
      ctx.beginPath();
      ctx.arc(cx, cy - R * 0.1, R * 0.52, Math.PI, 0);
      ctx.lineWidth = Math.max(1.5, R * 0.28);
      ctx.strokeStyle = `rgba(${rgb},0.9)`;
      ctx.stroke();
      ctx.fillStyle = 'rgba(7,9,18,0.85)';
      ctx.beginPath();
      ctx.arc(cx, cy + R * 0.42, R * 0.18, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // сетка — только на картах без фона (поверх картинки она мешает)
  if (!map.bg) {
    ctx.strokeStyle = 'rgba(49,60,114,0.28)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= b.w; x += CELL) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, b.h); ctx.stroke();
    }
    for (let y = 0; y <= b.h; y += CELL) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(b.w, y); ctx.stroke();
    }
  }

  const N = map.cells.length;
  /* наконечники явных стрелок, рисуемые ПОВЕРХ ячеек отдельным проходом (заполняется ниже) */
  const topHeads: { x: number; y: number; ux: number; uy: number; hl: number; hw: number; col: string }[] = [];
  /* v0.134 ЭПИЛОГ: keepCellOnly — стрелки между ячейками не рисуем (место преступления очищено)
     v0.154 FRENDY: noCellLinks — то же только для стрелок: во время игры линии между
     приставками не нужны (игрок не ходит по ячейкам) — убраны по заказу */
  if (N > 1 && o.keepCellOnly == null && !o.noCellLinks) {
    // Стрелки: ЗОЛОТАЯ — явная «дорога» (у безномерной — куда шагает фишка, у
    // пронумерованной — прыжок при остановке); белый ПУНКТИР — авто-порядок у
    // пронумерованных; КОРАЛЛОВАЯ с подписью «ПЕРЕХОД» — вторая стрелка-прыжок.
    // Старые метки закоулков («вход»/«выход») подсвечиваются голубым/зелёным.
    const TAG_STYLES: Record<string, { c: string; h: string; label: string }> = {
      in: { c: '#5aa9ff', h: '#7bbcff', label: 'ВХОД' },
      out: { c: '#2ee6a8', h: '#5ff0bf', label: 'ВЫХОД' },
    };
    const GOLD = 'rgba(255,207,63,0.85)', GOLD_H = 'rgba(255,207,63,0.95)';
    const AUTO = 'rgba(233,236,255,0.35)', AUTO_H = 'rgba(233,236,255,0.55)';
    const HOP = '#ff6b6b', HOP_H = '#ff9b9b';
    /* стрелка: линия + большое остриё на конце. w — толщина (по умолчанию 8 — ЖИРНАЯ,
      до 24), wantHead — остриё (по умолчанию вкл): сразу видно, куда переместится фишка.
      headOnTop — остриё рисуется ПОВЕРХ ячеек отдельным проходом; over — «заходит на
      ячейку» (по умолчанию: конец утоплен в клетку, остриё поверх ячеек) либо «у края» —
      вся стрелка (линия и остриё) останавливается У ГРАНИЦЫ ячейки, не налезая на неё */
    const seg = (ai: number, bi: number, col: string, head: string, dashed: boolean, label?: string, w = 8, wantHead = true, headOnTop = false, over = true) => {
      const a = cellCenter(map, ai);
      const c = cellCenter(map, bi);
      const dx = c.x - a.x, dy = c.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      if (len < 8) return;
      const ux = dx / len, uy = dy / len;
      const ba = cellBox(map, ai);
      const bb = cellBox(map, bi);
      /* дистанция от ЦЕНТРА ячейки до её границы вдоль направления u (для «у края») */
      const borderT = (box: { w: number; h: number }) => {
        const tx = Math.abs(ux) > 1e-6 ? box.w / 2 / Math.abs(ux) : Infinity;
        const ty = Math.abs(uy) > 1e-6 ? box.h / 2 / Math.abs(uy) : Infinity;
        return Math.min(tx, ty);
      };
      const GAP = 3; // зазор между остриём и клеткой в режиме «у края»
      const padA = over ? Math.min(ba.w, ba.h) * 0.32 + 6 : borderT(ba) + GAP;
      const padB = over ? Math.min(bb.w, bb.h) * 0.32 + 6 : borderT(bb) + GAP;
      const sx = a.x + ux * padA, sy = a.y + uy * padA;
      const ex = c.x - ux * padB, ey = c.y - uy * padB;
      ctx.strokeStyle = col;
      ctx.lineWidth = w;
      if (dashed) ctx.setLineDash([w * 2.4, w * 1.8]);
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke();
      if (dashed) ctx.setLineDash([]);
      if (wantHead) {
        const hl = 10 + w * 1.9;  // длина острия растёт с толщиной
        const hw = 5.5 + w * 1.1; // полуширина острия
        if (headOnTop) {
          // откладываем: нарисуем ПОСЛЕ ячеек, поверх них — остриё никогда не прячется
          topHeads.push({ x: ex, y: ey, ux, uy, hl, hw, col: head });
        } else {
          ctx.fillStyle = head;
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.lineTo(ex - ux * hl - uy * hw, ey - uy * hl + ux * hw);
          ctx.lineTo(ex - ux * hl + uy * hw, ey - uy * hl - ux * hw);
          ctx.fill();
        }
      }
      // подпись у середины стрелки (чуть сбоку, чтобы не сливалась с линией)
      if (label) {
        const mx = (sx + ex) / 2 - uy * 13;
        const my = (sy + ey) / 2 + ux * 13;
        ctx.fillStyle = 'rgba(7,9,18,0.8)';
        const tw = label.length * 6 + 6;
        ctx.fillRect(mx - tw / 2, my - 7, tw, 12);
        ctx.fillStyle = col;
        ctx.font = '7px "Press Start 2P", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(label, mx, my + 2);
      }
    };
    for (let i = 0; i < N; i++) {
      const ci = map.cells[i];
      const legacyTag = (ci as CellDef & { nextTag?: 'in' | 'out' }).nextTag;
      const nxt = ci.next;
      /* v0.95: != null — старые карты хранят hop/next = null (JSON), null >= 0 даёт ложную стрелку в (0,0) */
      if (nxt != null && nxt >= 0 && nxt < N && nxt !== i) {
        const st = legacyTag ? TAG_STYLES[legacyTag] : null;
        const nst = ci.nextStyle;
        const col = nst?.col ?? (st ? st.c : GOLD);
        seg(i, nxt, col, nst?.col ?? (st ? st.h : GOLD_H), nst?.dash ?? false, st ? st.label : undefined, nst?.w ?? 8, nst?.head ?? true, true, nst?.over ?? true);
      } else if (!isNoNum(ci)) {
        seg(i, (i + 1) % N, AUTO, AUTO_H, true, undefined, 3, true); // авто-порядок у пронумерованных (тонкий белый пунктир)
      }
      const h = ci.hop;
      const hs = ci.hopStyle;
      if (h != null && h >= 0 && h < N && h !== i) {
        /* v0.207 СКРЫТЫЙ ТЕЛЕПОРТ: в игре стрелка видна только ПОСЛЕ обнаружения
           (o.hopVisible — движок: использовавший сам, при hopRevealAll — все); в редакторе
           (o.hopVisible нет) автор видит её пунктиром с пометкой «СКРЫТ». У двустороннего
           перехода (hopBack) рядом с обратной половиной рисуем тонкий пунктир «ОБРАТНО». */
        const author = !o.hopVisible;
        const seen = ci.hopHide ? (o.hopVisible ? o.hopVisible(i) : false) : true;
        if (seen || author) {
          seg(i, h, hs?.col ?? HOP, hs?.col ?? HOP_H, hs?.dash || !!(ci.hopHide && author), ci.hopHide && author ? 'СКРЫТ' : 'ПЕРЕХОД', hs?.w ?? 8, hs?.head ?? true, true, hs?.over ?? true);
          if (ci.hopBack) seg(h, i, hs?.col ?? HOP, hs?.col ?? HOP_H, true, 'ОБРАТНО', Math.max(3, Math.round((hs?.w ?? 8) / 2)), true, true, hs?.over ?? true);
        }
      }
    }
  }

  // ячейки
  for (let i = 0; i < N; i++) {
    const cell = map.cells[i];
    /* v0.134 ЭПИЛОГ: все ячейки СКРЫТЫ, кроме одной (печь) — данные целы, рисования нет */
    if (o.keepCellOnly != null && i !== o.keepCellOnly) continue;
    const { x: cx, y: cy } = cellCenter(map, i);
    const box = cellBox(map, i);
    const owner = o.captured[i];
    const isCur = o.currentCell === i;
    const isMystery = !!o.mystery?.has(i);
    const isHush = !isMystery && !!o.hush?.has(i); // v0.99: скрытый ром/задание — тип виден, содержимое «???»
    const isStart = cell.type === 'start';
    // малая ячейка (до 68px) рисуется схематично фиксированным размером, крупная — во всю площадь
    const small = box.w <= 68 && box.h <= 68;
    const pulse = isCur ? 1 + Math.sin(o.time / 160) * 0.05 : 1;
    const big = !small;
    const W = (small ? Math.min(44, box.w) : box.w - 6) * pulse;
    const H = (small ? Math.min(44, box.h) : box.h - 6) * pulse;

    ctx.save();
    ctx.translate(cx, cy);

    if (isCur) {
      ctx.strokeStyle = '#ffcf3f';
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 5]);
      ctx.lineDashOffset = -o.time / 40;
      ctx.strokeRect(-W / 2 - 5, -H / 2 - 5, W + 10, H + 10);
      ctx.setLineDash([]);
    }

    if (isMystery) {
      // закрытая ячейка: тёмный фон, знак «?», без подсказок о типе
      ctx.fillStyle = '#141833';
      ctx.fillRect(-W / 2, -H / 2, W, H);
      ctx.strokeStyle = '#313c72';
      ctx.lineWidth = 3;
      ctx.strokeRect(-W / 2, -H / 2, W, H);
      ctx.fillStyle = '#5a628f';
      ctx.font = `${big ? 20 : 15}px "Press Start 2P", monospace`;
      ctx.textAlign = 'center';
      ctx.fillText('?', 0, big ? 8 : 6);
      if (o.showNumbers && cell.n > 0 && !cell.nonumber) {
        ctx.fillStyle = '#8f97c9';
        ctx.font = '8px "Press Start 2P", monospace';
        ctx.fillText(String(cell.n), 0, H / 2 - 6);
      }
      ctx.restore();
      continue;
    }

    const base = isStart ? '#12351f'
      : cell.type === 'bonus' ? '#0d3f2e' : cell.type === 'trap' ? '#43101c' : cell.type === 'rest' ? '#1a2032' : cell.type === 'loot' ? '#4a2a08' : '#232741';
    const edge = cell.color || (isStart ? '#ffcf3f'
      : cell.type === 'bonus' ? '#2ee6a8' : cell.type === 'trap' ? '#ff5d73' : cell.type === 'rest' ? '#7c86b8' : cell.type === 'loot' ? '#ff8b3f' : '#8f97c9');
    ctx.fillStyle = base;
    ctx.fillRect(-W / 2, -H / 2, W, H);

    if (big) {
      /* ---------- крупная ячейка «улица монополии» ---------- */
      if (cell.color) {
        ctx.fillStyle = cell.color;
        ctx.fillRect(-W / 2, -H / 2, W, 15);
        ctx.fillStyle = 'rgba(0,0,0,0.25)';
        ctx.fillRect(-W / 2, -H / 2 + 15, W, 3);
      }
      ctx.strokeStyle = edge;
      ctx.lineWidth = 3;
      ctx.strokeRect(-W / 2, -H / 2, W, H);

      if (isStart) {
        // стартовая ячейка: флаг и подпись
        flagIcon(ctx, Math.min(6, Math.max(3, W / 12)), '#ffcf3f');
        ctx.fillStyle = '#ffcf3f';
        ctx.font = '8px "Press Start 2P", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('СТАРТ', 0, H / 2 - 8);
      } else if (cell.type === 'task') {
        /* v0.144 FRENDY: ячейка задания — ПРИСТАВКА (фото консоли + картридж в слоте) */
        if (o.frendyMode) {
          drawFrendyConsole(ctx, W, H, i, o.time, o.frendyConsoles, o.taskCartImgs, o.taskTitles, isHush, o.consoleImgs, shadows);
        } else {
        const imgSrc = isHush ? null : (cell.task?.imageId || cell.imageId); // скрыто — картинку не рисуем (выдала бы задание)
        const img = imgSrc ? getImage(imgSrc) : null;
        const areaTop = -H / 2 + (cell.color ? 20 : 5);
        const areaH = H - (cell.color ? 20 : 5) - 16;
        if (img) {
          ctx.imageSmoothingEnabled = false;
          const iw = img.width || 1, ih = img.height || 1;
          const sc = Math.max((W - 10) / iw, areaH / ih);
          const dw = iw * sc, dh = ih * sc;
          ctx.save();
          ctx.beginPath();
          ctx.rect(-W / 2 + 4, areaTop, W - 8, areaH);
          ctx.clip();
          ctx.drawImage(img, -dw / 2, areaTop + (areaH - dh) / 2, dw, dh);
          ctx.restore();
        }
        const title = isHush ? '???' : (cell.label || cell.task?.title || '').toUpperCase();
        if (title && W >= CELL * 1.6) {
          ctx.fillStyle = 'rgba(7,9,18,0.75)';
          ctx.fillRect(-W / 2 + 3, H / 2 - 15, W - 6, 12);
          ctx.fillStyle = '#e9ecff';
          ctx.font = '7px "Press Start 2P", monospace';
          ctx.textAlign = 'center';
          const maxChars = Math.floor((W - 12) / 7);
          ctx.fillText(title.slice(0, maxChars), 0, H / 2 - 6);
        }
        if (!cell.task) {
          ctx.fillStyle = 'rgba(255,139,63,0.95)';
          ctx.font = '10px "Press Start 2P", monospace';
          ctx.textAlign = 'center';
          ctx.fillText('!', W / 2 - 9, -H / 2 + (cell.color ? 30 : 16));
        }
        }
      } else {
        const icon = cell.type === 'bonus' ? STAR : cell.type === 'trap' ? SKULL : cell.type === 'rest' ? REST : cell.type === 'loot' ? BOX : cell.type === 'furnace' ? FURN : QUIZ;
        const iconColor = cell.type === 'bonus' ? '#2ee6a8' : cell.type === 'trap' ? '#ff5d73' : cell.type === 'rest' ? '#7c86b8' : cell.type === 'loot' ? '#ff8b3f' : cell.type === 'furnace' ? '#ff6b35' : '#5aa9ff';
        const cimg = !isHush && cell.imageId ? getImage(cell.imageId) : null;
        if (cimg) {
          // картинка на бонусе/ловушке/квизе — как на заданиях; иконка типа в углу, чтобы ячейка читалась
          const areaTop2 = -H / 2 + (cell.color ? 20 : 5);
          const areaH2 = H - (cell.color ? 20 : 5) - 16;
          ctx.imageSmoothingEnabled = false;
          const iw = cimg.width || 1, ih = cimg.height || 1;
          const sc = Math.max((W - 10) / iw, areaH2 / ih);
          const dw = iw * sc, dh = ih * sc;
          ctx.save();
          ctx.beginPath();
          ctx.rect(-W / 2 + 4, areaTop2, W - 8, areaH2);
          ctx.clip();
          ctx.drawImage(cimg, -dw / 2, areaTop2 + (areaH2 - dh) / 2, dw, dh);
          ctx.restore();
          const icw = icon[0].length * 2 + 6;
          ctx.fillStyle = 'rgba(7,9,18,0.72)';
          ctx.fillRect(-W / 2 + 4, areaTop2 + 2, icw, 12);
          px(ctx, -W / 2 + 7, areaTop2 + 4, 2, icon, iconColor);
        } else if (cell.type === 'loot') {
          /* v0.55: ЦЕЛЫЙ ЯЩИК — красивый деревянный (вместо пиксельного силуэта с перекрестием) */
          drawCrate(ctx, 0, H * 0.06, Math.min(W, H) * 0.26);
        } else if (cell.type === 'furnace') {
          /* v0.123 ПЕЧЬ ФРЕНДИ — кирпичная печь с живым огнём */
          drawFurnace(ctx, 0, H * 0.06, Math.min(W, H) * 0.3, o.time);
        } else {
          px(ctx, -icon[0].length * 3, -H / 2 + (cell.color ? 24 : 12), 6, icon, iconColor);
        }
        ctx.fillStyle = '#e9ecff';
        ctx.font = '8px "Press Start 2P", monospace';
        ctx.textAlign = 'center';
        const name = isHush && cell.label ? '???' : (cell.label || (cell.type === 'bonus' ? 'БОНУС' : cell.type === 'trap' ? 'ЛОВУШКА' : cell.type === 'rest' ? 'ОТДЫХ' : cell.type === 'loot' ? 'ЯЩИК' : cell.type === 'furnace' ? 'ПЕЧЬ ФРЕНДИ' : 'КВИЗ'));
        ctx.fillText(name.slice(0, Math.floor((W - 10) / 8)).toUpperCase(), 0, H / 2 - 8);
      }
      if (o.showNumbers && cell.n > 0 && !cell.nonumber) {
        ctx.fillStyle = '#e9ecff';
        ctx.font = '8px "Press Start 2P", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(String(cell.n), -W / 2 + 6, H / 2 - 6);
      }
    } else {
      /* ---------- малая ячейка (схематичная) ---------- */
      if (cell.color) {
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = cell.color;
        ctx.fillRect(-W / 2, -H / 2, W, H);
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = edge;
      ctx.lineWidth = 3;
      ctx.strokeRect(-W / 2, -H / 2, W, H);
      ctx.strokeStyle = 'rgba(0,0,0,0.4)';
      ctx.lineWidth = 2;
      ctx.strokeRect(-W / 2 + 3, -H / 2 + 3, W - 6, H - 6);

      const cellImg = !isHush && cell.imageId ? getImage(cell.imageId) : null; // v0.99: скрыто — картинку не рисуем
      if (o.frendyMode && cell.type === 'task') {
        /* v0.144 FRENDY: приставка в малой ячейке — фото + картридж (без подписи) */
        drawFrendyConsole(ctx, W, H, i, o.time, o.frendyConsoles, o.taskCartImgs, o.taskTitles, isHush, o.consoleImgs, shadows);
      } else if (isStart) {
        flagIcon(ctx, 4, '#ffcf3f');
      } else if (cellImg) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(cellImg, -11, -13, 22, 22);
      } else {
        if (cell.type === 'loot') {
          /* v0.55: ЦЕЛЫЙ ЯЩИК — малая ячейка тоже с нормальным ящиком */
          drawCrate(ctx, 0, 2, 9);
        } else {
          const icon = cell.type === 'bonus' ? STAR : cell.type === 'trap' ? SKULL : cell.type === 'quiz' ? QUIZ : cell.type === 'rest' ? REST : cell.type === 'furnace' ? FURN : PAD;
          const iconColor = cell.type === 'task' ? '#ffcf3f' : cell.type === 'quiz' ? '#5aa9ff' : cell.type === 'rest' ? '#7c86b8' : cell.type === 'furnace' ? '#ff6b35' : edge;
          px(ctx, -icon[0].length * 2, -14, 4, icon, iconColor);
        }
      }
      if (cell.label) {
        ctx.fillStyle = '#e9ecff';
        ctx.font = '7px "Press Start 2P", monospace';
        ctx.textAlign = 'center';
        ctx.fillText((isHush ? '???' : cell.label).slice(0, 9).toUpperCase(), 0, 8); // v0.99: скрытый ром — «???»
      }
      if (cell.type === 'task' && !cell.task) {
        ctx.strokeStyle = 'rgba(255,139,63,0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-W / 2 + 6, H / 2 - 6);
        ctx.lineTo(W / 2 - 6, H / 2 - 6);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,139,63,0.95)';
        ctx.font = '9px "Press Start 2P", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('!', W / 2 - 8, -H / 2 + 14);
      }
      if (o.showNumbers && cell.n > 0 && !cell.nonumber) {
        ctx.fillStyle = '#e9ecff';
        ctx.font = '9px "Press Start 2P", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(cell.n), 0, 17);
      }
    }

    if (owner && o.colorById[owner]) {
      ctx.fillStyle = o.colorById[owner];
      ctx.beginPath();
      ctx.moveTo(-W / 2, -H / 2);
      ctx.lineTo(-W / 2 + 18, -H / 2);
      ctx.lineTo(-W / 2, -H / 2 + 18);
      ctx.fill();
      ctx.strokeStyle = o.colorById[owner];
      ctx.lineWidth = 3;
      ctx.strokeRect(-W / 2 - 3, -H / 2 - 3, W + 6, H + 6);
    }
    /* РАЗБИТАЯ ЯЧЕЙКА: трещины, затемнение и счётчик ходов до восстановления.
       Только что разбитая (brokenAt < 700 мс назад) — короткий спектакль: вспышка,
       разлёт осколков и проявляющиеся трещины. */
    const brk = o.broken?.[i];
    if (brk) {
      const bAt = o.brokenAt?.[i];
      const shatterP = bAt ? Math.min(1, (Date.now() - bAt) / 700) : 1; // 0 — только разбили, 1 — спектакль закончен
      ctx.save();
      ctx.globalAlpha = 0.55 * shatterP;
      ctx.fillStyle = '#070912';
      ctx.fillRect(-W / 2, -H / 2, W, H);
      if (shatterP < 1) {
        // вспышка в момент разбития
        ctx.globalAlpha = 0.5 * (1 - shatterP);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-W / 2, -H / 2, W, H);
      }
      ctx.globalAlpha = Math.max(0.15, shatterP);
      ctx.strokeStyle = 'rgba(214,222,255,0.75)';
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      const crack = (x0: number, y0: number, x1: number, y1: number, k: number) => {
        const mx = (x0 + x1) / 2 + (k * W) / 8;
        const my = (y0 + y1) / 2 - (k * H) / 10;
        ctx.beginPath();
        ctx.moveTo(x0, y0); ctx.lineTo(mx, my); ctx.lineTo(x1, y1);
        ctx.stroke();
      };
      crack(-W / 2, -H / 4, W / 2 + 2, H / 4, 1);   // длинная диагональная
      crack(-W / 2 + W * 0.2, -H / 2, W * 0.05, H / 2, -1); // поперечная
      crack(W * 0.15, -H / 2, W / 2 - 2, H / 3, 0.6);
      crack(-W * 0.3, H / 2, -W / 2 + 2, 0, -0.6);
      if (shatterP < 1) {
        // осколки: 8 квадратиков разлетаются от центра с лёгкой дугой и гаснут
        const e = 1 - Math.pow(1 - shatterP, 3); // easeOutCubic
        const cols = ['#ffcf3f', '#e6ecff', '#ff6b5e', '#e6ecff', '#ffcf3f', '#9fb3ff', '#e6ecff', '#ffcf3f'];
        for (let si = 0; si < 8; si++) {
          const ang = (si / 8) * Math.PI * 2 + (i % 7) * 0.35;
          const dist = e * W * (0.42 + (si % 3) * 0.11);
          const sx = Math.cos(ang) * dist;
          const sy = Math.sin(ang) * dist * 0.85 + e * e * W * 0.16; // лёгкая «гравитация»
          const ssz = Math.max(2, 6 * (1 - shatterP * 0.7));
          ctx.globalAlpha = 1 - shatterP;
          ctx.fillStyle = cols[si % cols.length];
          ctx.fillRect(sx - ssz / 2, sy - ssz / 2, ssz, ssz);
        }
      }
      ctx.restore();
      // бейдж «сколько ходов до восстановления» (жёлтый, в правом нижнем углу) — после вспышки
      if (shatterP >= 0.5) {
        ctx.fillStyle = '#ffcf3f';
        ctx.fillRect(W / 2 - 22, H / 2 - 20, 18, 15);
        ctx.fillStyle = '#0a0c18';
        ctx.font = '10px "Press Start 2P", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(Math.max(0, brk.left ?? 0)), W / 2 - 13, H / 2 - 8);
      }
    }
    if (o.hoverCell === i) {
      ctx.strokeStyle = '#ffcf3f';
      ctx.lineWidth = 2;
      ctx.strokeRect(-W / 2 - 6, -H / 2 - 6, W + 12, H + 12);
    }
    ctx.restore();
  }

  // наконечники явных стрелок — ПОВЕРХ ячеек: остриё всегда видно, даже когда клетка
  // крупная или стоит вплотную (раньше остриё закрашивалось ячейкой и терялось)
  for (const th of topHeads) {
    ctx.fillStyle = th.col;
    ctx.beginPath();
    ctx.moveTo(th.x, th.y);
    ctx.lineTo(th.x - th.ux * th.hl - th.uy * th.hw, th.y - th.uy * th.hl + th.ux * th.hw);
    ctx.lineTo(th.x - th.ux * th.hl + th.uy * th.hw, th.y - th.uy * th.hl - th.ux * th.hw);
    ctx.fill();
  }

  // флаг старта — над стартовой ячейкой (или над первой, если старой разметки нет)
  // v0.134 ЭПИЛОГ: при keepCellOnly флаг старта тоже скрыт (ячейка невидима)
  if (N > 0 && o.keepCellOnly == null) {
    const c0 = cellCenter(map, startCellIdx(map));
    ctx.save();
    ctx.translate(c0.x + 20, c0.y - 34);
    ctx.fillStyle = '#e9ecff';
    ctx.fillRect(0, 0, 3, 26);
    ctx.fillStyle = '#ffcf3f';
    ctx.beginPath(); ctx.moveTo(3, 0); ctx.lineTo(22, 5); ctx.lineTo(3, 11); ctx.fill();
    ctx.restore();
  }

  // БОССЫ: анимации-персонажи на ячейках. Живой — играет idle (или реакцию fx ОДИН раз,
  // включая клип гибели bossDef); повержённый — замер на последнем кадре клипа defeated
  // (у старых боссов без него — на последнем кадре win)
  const blibDraw = new Map((map.bossLib ?? []).map((b) => [b.id, b]));
  /* маршрутные линии патрулей — только в редакторе карт (в игре маршрут не виден) */
  if (o.sndRadii && o.patrolRoutes?.length) {
    for (const rt of o.patrolRoutes) {
      const pts = (rt.pts ?? []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
      if (pts.length < 2) continue;
      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = rt.color;
      ctx.lineWidth = 2 / Math.max(0.05, view.zoom);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      pts.forEach((p, i) => {
        const rr = 9 / Math.max(0.05, view.zoom);
        ctx.beginPath();
        ctx.arc(p.x, p.y, rr, 0, Math.PI * 2);
        ctx.fillStyle = '#0b0e1c';
        ctx.fill();
        ctx.lineWidth = 1.6 / Math.max(0.05, view.zoom);
        ctx.stroke();
        ctx.fillStyle = rt.color;
        ctx.font = `bold ${Math.max(9, 10 / Math.max(0.05, view.zoom))}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), p.x, p.y + 0.5);
      });
      ctx.restore();
    }
  }
  /* v0.56: КАТ-СЦЕНЫ — только редактор: маршрут камеры (пунктир, стрелки не нужны —
   полёт по порядку точек) + прямоугольник зоны-триггера */
  if (o.sndRadii && o.cutViz?.length) {
    for (const cv of o.cutViz) {
      const pts = (cv.pts ?? []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
      ctx.save();
      if (cv.zone) {
        ctx.setLineDash([10, 7]);
        ctx.strokeStyle = cv.color;
        ctx.lineWidth = (cv.active ? 2.4 : 1.6) / Math.max(0.05, view.zoom);
        ctx.strokeRect(cv.zone.x, cv.zone.y, cv.zone.w, cv.zone.h);
        ctx.fillStyle = cv.active ? 'rgba(255,139,63,0.10)' : 'rgba(255,139,63,0.05)';
        ctx.fillRect(cv.zone.x, cv.zone.y, cv.zone.w, cv.zone.h);
        ctx.setLineDash([]);
        const fs = Math.max(9, 11 / Math.max(0.05, view.zoom));
        ctx.fillStyle = cv.color;
        ctx.font = `bold ${fs}px monospace`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText('🎬 ТРИГГЕР', cv.zone.x + 4 / Math.max(0.05, view.zoom), cv.zone.y + 4 / Math.max(0.05, view.zoom));
      }
      if (pts.length >= 2) {
        ctx.setLineDash([4, 9]);
        ctx.strokeStyle = cv.color;
        ctx.lineWidth = (cv.active ? 2 : 1.4) / Math.max(0.05, view.zoom);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      pts.forEach((p, i) => {
        const rr = 9 / Math.max(0.05, view.zoom);
        ctx.beginPath();
        ctx.arc(p.x, p.y, rr, 0, Math.PI * 2);
        ctx.fillStyle = '#0b0e1c';
        ctx.fill();
        ctx.lineWidth = 1.6 / Math.max(0.05, view.zoom);
        ctx.strokeStyle = cv.color;
        ctx.stroke();
        ctx.fillStyle = cv.active ? '#ffcf3f' : cv.color;
        ctx.font = `bold ${Math.max(9, 10 / Math.max(0.05, view.zoom))}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), p.x, p.y + 0.5);
      });
      ctx.restore();
    }
  }
  for (const pb of map.bosses ?? []) {
    const def = blibDraw.get(pb.bid);
    if (!def) continue;
    /* v0.134 ЭПИЛОГ: боссов на очищенном месте преступления не показываем */
    if (o.keepCellOnly != null) continue;
    /* ПАТРУЛЬ: живой босс стоит в точке маршрута (формула от времени партии);
       повержённый замерает в точке гибели (patrolFreeze — ts fx bossDef, а в QUEST v0.53 —
       момент победы из qBossDownAt: побеждённый босс больше не патрулирует).
       v0.65: босс, НЕСУЩИЙ пойманную фишку (bossCarry), рисуется в заданной точке —
       он идёт к точке 1 с фишкой рядом; в редакторе bossCarry не передаётся. */
    const carry = o.bossCarry?.[pb.id];
    const frozenTs = o.bossDown?.[pb.id] || o.patrolFreeze?.[pb.id] !== undefined ? o.patrolFreeze?.[pb.id] : undefined;
    const pp = pb.patrol && o.patrolBase !== undefined
      ? patrolPos(pb.patrol, o.patrolBase, o.patrolNow ?? 0, frozenTs)
      : null;
    const bx = carry ? carry.x : (pp ? pp.x : pb.x);
    const by = carry ? carry.y : (pp ? pp.y : pb.y);
    // круг радиуса — только в редакторе карт (радиус работает и для реакций, и для звука ожидания)
    if (o.sndRadii && pb.r && pb.r > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(bx, by, pb.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(192,122,255,0.06)';
      ctx.fill();
      ctx.setLineDash([10, 7]);
      ctx.strokeStyle = 'rgba(192,122,255,0.8)';
      ctx.lineWidth = 2 / Math.max(0.05, view.zoom);
      ctx.stroke();
      ctx.restore();
    }
    let frames: string[] | null = null;
    let fps = 6;
    let once = false; // клип-одноразка (реакция) — не зацикливать, замереть на последнем кадре
    let startMs = 0;
    let bmeta: { bw?: number; bh?: number; ax?: number; ay?: number } | null = null; // v0.100: база+якорь клипа босса
    const fxC = o.bossFx?.[pb.id];
    if (fxC && fxC.frames.length) {
      frames = fxC.frames; fps = fxC.fps; once = true; startMs = fxC.start;
      bmeta = fxC.bw && fxC.bh ? fxC : null;
    } else if (o.bossDown?.[pb.id]) {
      const dclip = def.defeated && def.defeated.frames.length ? def.defeated : def.win;
      frames = dclip.frames.length ? dclip.frames : def.idle.frames;
      fps = dclip.frames.length ? dclip.fps : def.idle.fps;
      bmeta = dclip.frames.length ? dclip : def.idle; // v0.100
      once = true; startMs = 0; // статичный кадр — берём последний
    } else {
      frames = def.idle.frames; fps = def.idle.fps;
      bmeta = def.idle; // v0.100
    }
    if (!frames || !frames.length) continue;
    let idx: number;
    if (once) {
      idx = startMs ? Math.floor(((o.time - startMs) / 1000) * Math.max(1, Math.min(24, fps || 6))) : frames.length - 1;
      idx = Math.max(0, Math.min(frames.length - 1, idx));
    } else {
      idx = clipFrameIdx({ fps, frames }, o.time);
    }
    const img = getImage(frames[idx]);
    if (!img) continue;
    ctx.save();
    ctx.translate(bx, by);
    /* v0.65: ДОП. АНИМАЦИЯ босса, несущего фишку: в первые 25% пути — рывок «СХВАТИЛ»
       (быстрая тряска + всплеск размера), дальше — лёгкое бобыление в такт шагам,
       босс слегка «горбится» под тяжестью (scale 1.04) */
    if (carry) {
      const grabK = Math.max(0, 1 - carry.phase * 4);
      ctx.rotate(Math.sin(o.time / 14) * 0.09 * grabK);
      const sc = 1 + 0.18 * Math.sin(Math.PI * Math.min(1, carry.phase * 3)) + 0.04 * Math.sin(o.time / 95);
      ctx.scale(sc, sc);
    }
    ctx.imageSmoothingEnabled = true;
    if (o.bossDown?.[pb.id] && !fxC) ctx.globalAlpha = 0.85; // побеждённый — чуть приглушён
    /* v0.100: с базой+якорем — масштаб по базе, якорь на точке босса (тайл не уменьшается при сдвигах кадров) */
    if (bmeta && bmeta.bw && bmeta.bh) {
      const kx = pb.w / bmeta.bw, ky = pb.h / bmeta.bh;
      const bax = bmeta.ax ?? (img.width || 1) / 2, bay = bmeta.ay ?? (img.height || 1) / 2;
      ctx.drawImage(img, -bax * kx, -bay * ky, (img.width || 1) * kx, (img.height || 1) * ky);
    } else {
      ctx.drawImage(img, -pb.w / 2, -pb.h / 2, pb.w, pb.h);
    }
    ctx.restore();
  }

  // NPC (QUEST): интерактивные персонажи с диалогами и квестами. Стоят с клипом IDLE;
  // когда ВСЕ квесты NPC сданы ИМЕННО ЭТИМ игроком — играет клип «квест выполнен»
  // (done считает КЛИЕНТ по своим флагам — у каждого игрока свой прогресс).
  // Круг радиуса (звук + диалог) — только в редакторе карт.
  for (const it of o.npcs ?? []) {
    const { npc, def, done } = it;
    /* v0.134 ЭПИЛОГ: NPC на очищенном месте преступления не показываем */
    if (o.keepCellOnly != null) continue;
    /* ПАТРУЛЬ: NPC с маршрутом рисуется в текущей точке (формула от времени партии);
       без маршрута — на своём месте (npc.x/y). v0.54: если с NPC ОТКРЫТ ДИАЛОГ —
       время заморожено на момент открытия (npcFreeze): NPC стоит на месте, а не уходит;
       разговор закончился — патруль продолжается с обычной формулы. */
    const pp = o.npcPin?.[npc.id]
      ?? (npc.patrol && o.patrolBase !== undefined
        ? patrolPos(npc.patrol, o.patrolBase, o.patrolNow ?? 0, o.npcFreeze?.[npc.id])
        : null);
    const nx = pp ? pp.x : npc.x;
    const ny = pp ? pp.y : npc.y;
    if (o.sndRadii && npc.r && npc.r > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(nx, ny, npc.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(46,230,168,0.05)';
      ctx.fill();
      ctx.setLineDash([9, 7]);
      ctx.strokeStyle = 'rgba(46,230,168,0.75)';
      ctx.lineWidth = 2 / Math.max(0.05, view.zoom);
      ctx.stroke();
      ctx.restore();
    }
    const clip = done && def.done && def.done.frames.length ? def.done : def.idle;
    if (!clip.frames.length) continue;
    const idx = clipFrameIdx(clip, o.time);
    const img = getImage(clip.frames[idx]);
    if (!img) continue;
    ctx.save();
    ctx.translate(nx, ny);
    ctx.imageSmoothingEnabled = true;
    /* v0.100: с базой+якорем — масштаб по базе (тайл NPC при сдвигах кадров не уменьшается) */
    if (clip.bw && clip.bh) {
      const kx = npc.w / clip.bw, ky = npc.h / clip.bh;
      const nax = clip.ax ?? (img.width || 1) / 2, nay = clip.ay ?? (img.height || 1) / 2;
      ctx.drawImage(img, -nax * kx, -nay * ky, (img.width || 1) * kx, (img.height || 1) * ky);
    } else {
      ctx.drawImage(img, -npc.w / 2, -npc.h / 2, npc.w, npc.h);
    }
    // значок диалога над NPC с диалогом (в игре и в редакторе — видно, что с ним можно говорить)
    if (npc.dialog && npc.dialog.nodes.length) {
      ctx.save();
      ctx.translate(0, -npc.h / 2 - 14);
      ctx.scale(1 / Math.max(0.05, view.zoom), 1 / Math.max(0.05, view.zoom));
      ctx.fillStyle = done ? '#35d46f' : '#2ee6a8';
      ctx.beginPath();
      ctx.roundRect(-11, -10, 22, 16, 4);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-4, 6); ctx.lineTo(0, 12); ctx.lineTo(4, 6);
      ctx.fill();
      ctx.fillStyle = '#0b0e1c';
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(done ? '✓' : '…', 0, -2);
      ctx.restore();
    }
    ctx.restore();
  }

  // токены
  for (let i = 0; i < o.tokens.length; i++) {
    const t = o.tokens[i];
    ctx.save();
    ctx.translate(t.x, t.y);
    /* ПОКАЧИВАНИЕ УБРАНО ПОЛНОСТЬЮ (пользователь: «убрать покачивание и при движении —
       в обоих режимах, плавном и прыжками»): фишка идёт ровно, без синусоиды.
       Постоянный сдвиг -6 — приподнятость над тенью, это не покачивание. */
    ctx.translate(0, -6);
    /* v0.65: БОСС ПОЙМАЛ И НЕСЁТ — фишка БАРАХТАЕТСЯ (кренится из стороны в сторону;
       в момент поимки — сильнее) + красная вспышка-кольцо на первых 30% пути */
    if (t.carried !== undefined) {
      const grabK = Math.max(0, 1 - t.carried * 5);
      ctx.rotate(Math.sin(o.time / 55) * (0.10 + 0.16 * grabK));
    }
    const s = t.active ? 1.12 : 1;
    ctx.scale(s, s);
    ctx.globalAlpha = t.alive ? 1 : 0.35;
    /* размер фишки задаётся автором фишки (px по большей стороне);
       старые фишки без размера — 34, анимированные без размера — 64 (как тайл на карте) */
    const sz = Math.max(10, Math.min(320, t.size ?? (t.anim ? 64 : 34)));
    /* тень под фишкой (v0.197: только при включённых тенях в Опциях — по умолчанию ВЫКЛ;
       постоянный сдвиг -6 остаётся — фишка чуть приподнята над полем) */
    if (shadows) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.ellipse(0, sz * 0.47, sz * 0.32, sz * 0.13, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    /* картинка фишки: большая сторона = sz, пропорции сохранены, чуть приподнята над тенью.
       v0.100: с базой+якорем клипа — масштаб по БАЗЕ (исходному тайлу) и якорь на точке фишки:
       сдвиг кадров в редакторе анимаций больше НЕ уменьшает тайл ни в редакторе, ни здесь */
    const drawFit = (img: HTMLImageElement, meta?: { bw?: number; bh?: number; ax?: number; ay?: number }) => {
      const iw = img.width || 1, ih = img.height || 1;
      if (meta?.bw && meta?.bh) {
        const ka = sz / Math.max(meta.bw, meta.bh);
        const ax = meta.ax ?? iw / 2, ay = meta.ay ?? ih / 2;
        ctx.drawImage(img, -ax * ka, -ay * ka - sz * 0.12, iw * ka, ih * ka);
        return;
      }
      const k = sz / Math.max(iw, ih);
      const dw = iw * k, dh = ih * k;
      ctx.drawImage(img, -dw / 2, -dh / 2 - sz * 0.12, dw, dh);
    };
    const custom = t.ghost ? null : (t.img ? getImage(t.img) : null); // v0.123: призрак FRENDY — всегда дефолтный робот
    // FX (победа/поражение): разовый клип вместо обычной анимации — от локального старта, замереть на последнем кадре.
    // ВАЖНО: клип рисуется ПЕРВЫМ, а обычная анимация ниже — ТОЛЬКО если клип не отрисовался
    // (раньше idle-кадр рисовался ПОВЕРХ клипа каждый кадр — анимация фишки была не видна).
    let drawn = false;
    if (t.override && t.override.frames.length && t.overrideStart !== undefined) {
      const fpsO = Math.max(1, Math.min(24, t.override.fps || 6));
      const idxO = Math.max(0, Math.min(t.override.frames.length - 1, Math.floor(((o.time - t.overrideStart) / 1000) * fpsO)));
      const fimgO = getImage(t.override.frames[idxO]);
      if (fimgO) {
        ctx.imageSmoothingEnabled = false;
        drawFit(fimgO, t.override);
        drawn = true;
      }
    }
    // АНИМИРОВАННАЯ фишка: кадр клипа по направлению (нет — idle); не загрузился — статичное превью.
    // Пока играет разовый fx-клип (override) — обычную анимацию НЕ рисуем.
    const clip = t.ghost ? null : (t.anim ? clipForToken(t.anim, t.dir) : null);
    if (!drawn && clip && clip.frames.length) {
      const fimg = getImage(clip.frames[clipFrameIdx(clip, o.time + (t.phase ?? 0) * 1000)]);
      if (fimg) {
        ctx.imageSmoothingEnabled = false;
        drawFit(fimg, clip);
        drawn = true;
      }
    }
    if (!drawn && custom) {
      ctx.imageSmoothingEnabled = false;
      drawFit(custom);
    } else if (!drawn) {
      const body = t.alive ? t.color : '#5a628f';
      ctx.fillStyle = body;
      ctx.fillRect(-9, -12, 18, 22);
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(-9, -12, 18, 5);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillRect(-9, 5, 18, 5);
      ctx.fillStyle = '#0a0c18';
      ctx.fillRect(-6, -6, 4, 6);
      ctx.fillRect(2, -6, 4, 6);
      ctx.fillStyle = '#e9ecff';
      ctx.fillRect(-6, -6, 2, 2);
      ctx.fillRect(2, -6, 2, 2);
      ctx.fillStyle = body;
      ctx.fillRect(-1, -18, 2, 6);
      ctx.fillRect(-3, -21, 6, 4);
    }
    /* v0.65: красная вспышка поимки — тает за первые 30% несения */
    if (t.carried !== undefined && t.carried < 0.3) {
      ctx.globalAlpha = 0.42 * (1 - t.carried / 0.3);
      ctx.fillStyle = '#ff5d73';
      ctx.beginPath();
      ctx.ellipse(0, -sz * 0.12, sz * 0.58, sz * 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = t.alive ? 1 : 0.35;
    }
    ctx.restore();
  }

  /* v0.123 FRENDY: предметы НА ПОЛЕ (под фишками) и ФРЕНДИ (поверх всех — он поверх мира) */
  if (o.frendyChips) {
    const bnc = o.chipBounce ?? null; // v0.148: отскок «не влез в рюкзак» — прыгает сам предмет
    const bncAge = bnc ? o.time - bnc.ts : Infinity;
    for (const c of o.frendyChips) {
      const cartArt = c.kind === 'dendyCart' && typeof c.taskIdx === 'number' ? (o.taskCartImgs ? o.taskCartImgs[c.taskIdx] ?? null : null) : null;
      /* кривая отскока: большой прыжок вверх-вниз, потом два затухающих — предмет «падает обратно на землю» */
      let by = 0;
      if (bnc && c.id === bnc.id && bncAge >= 0 && bncAge < 900) {
        if (bncAge < 450) by = -Math.sin((bncAge / 450) * Math.PI) * 74;
        else if (bncAge < 700) by = -Math.sin(((bncAge - 450) / 250) * Math.PI) * 26;
        else by = -Math.sin(((bncAge - 700) / 200) * Math.PI) * 10;
      }
      drawFrendyChip(ctx, c.x, c.y + by, o.time, c.kind, cartArt, shadows);
    }
  }
  if (o.frendyBoss) {
    drawFrendyBoss(ctx, o.frendyBoss.x, o.frendyBoss.y, o.time, o.frendyBoss.fx, o.frendyBoss.fxTs, o.frendyBoss.walking, o.frendyBoss.flip, shadows);
  }
  /* v0.132 ЭПИЛОГ: агенты АЛЬДЕР и СКАЛЛЕР — живые спрайты поверх мира.
     Кадры выровнены по низу — рисуем с якорем «ноги» в точке (x,y). */
  if (o.agents) {
    for (const ag of o.agents) {
      if (!ag.img) continue;
      const h = CELL * 1.55;               // рост на поле (~99px при клетке 64)
      const w = h * (ag.img.naturalWidth / Math.max(1, ag.img.naturalHeight));
      ctx.save();
      ctx.translate(ag.x, ag.y);
      /* тень под ногами (v0.197: только при включённых тенях в Опциях — по умолчанию ВЫКЛ) */
      if (shadows) {
        ctx.fillStyle = 'rgba(0,0,0,0.4)';
        ctx.beginPath();
        ctx.ellipse(0, 3, w * 0.22, h * 0.035, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (ag.flip) ctx.scale(-1, 1);
      ctx.drawImage(ag.img, -w / 2, -h, w, h);
      ctx.restore();
    }
  }

  /* РЕЖИМ КОМНАТ (АЙЗЕК): в игре видна ТОЛЬКО текущая плитка-комната — всё за её
     пределами (соседние плитки, края поля, подложка) скрывается ТЕМНОТОЙ; по периметру
     комнаты — мягкая сиреневая граница (видно, где кончается комната и где стык/стена).
     Маска ставится ПОСЛЕДНИМ слоем мира — накрывает тайлы, ячейки, NPC и фишки. */
  if (o.room) {
    const rm = o.room;
    const vwW = width / view.zoom, vwH = height / view.zoom; // видимый прямоугольник мира
    const vx0 = view.x - vwW / 2 - 2, vy0 = view.y - vwH / 2 - 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(vx0, vy0, vwW + 4, vwH + 4); // внешняя область = весь экран
    ctx.rect(rm.x, rm.y, rm.w, rm.h);     // вырез = комната (even-odd)
    ctx.fillStyle = 'rgba(3,4,9,0.97)';
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(167,139,250,0.5)';
    ctx.lineWidth = 2.5 / Math.max(0.05, view.zoom);
    ctx.strokeRect(rm.x, rm.y, rm.w, rm.h);
    ctx.restore();
  }

  /* ТУМАН ИССЛЕДОВАНИЯ на карте мира (режим комнат, v0.50.0): общий план показывает
     ТОЛЬКО ОТКРЫТЫЕ (посещённые) плитки-комнаты; неоткрытые скрыты темнотой с тусклой
     сиреневой рамкой — как в метроидваниях: карта заполняется по мере исследования.
     Ставится после маски комнаты — работает и когда самой маски нет (общий план). */
  /* ТУМАН ИССЛЕДОВАНИЯ (карта мира в режиме комнат): неоткрытые плитки скрыты темнотой.
     v0.53: ХАБ-ПЛИТКА (o.hubPlate) туманом НЕ скрывается — точка сбора видна всем
     с самого начала — и помечается на плане табличкой «ХАБ». */
  if (o.visitedPlates && o.visitedPlates.length > 0) {
    const pm = plateMetrics(map);
    const seen = new Set(o.visitedPlates);
    ctx.save();
    for (let n = 1; n <= pm.total; n++) {
      if (seen.has(n)) continue; // открытая комната видна
      if (o.hubPlate === n) continue; // хаб виден ВСЕГДА (v0.53)
      const r = plateRectOf(map, n);
      /* v0.153: туман карты мира ПОЛНОСТЬЮ НЕПРОЗРАЧНЫЙ (заказчик: «остальные плитки
         карты должны быть чёрными») — сквозь 97% раньше чуть просвечивало поле */
      ctx.fillStyle = '#030409';
      ctx.fillRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
      ctx.strokeStyle = 'rgba(167,139,250,0.22)'; // тусклая рамка «здесь есть комната»
      ctx.lineWidth = 1.5 / Math.max(0.05, view.zoom);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
    /* табличка «ХАБ» на хаб-плитке (видна и сквозь туман, и на открытой комнате) */
    if (o.hubPlate && o.hubPlate >= 1 && o.hubPlate <= pm.total) {
      const hr = plateRectOf(map, o.hubPlate);
      const label = '🏠 ХАБ';
      ctx.save();
      ctx.font = 'bold 13px "Courier New", monospace';
      const tw = ctx.measureText(label).width + 14;
      const hx = hr.x + hr.w - tw - 8, hy = hr.y + 8;
      ctx.fillStyle = 'rgba(7,20,14,0.92)';
      ctx.fillRect(hx, hy, tw, 22);
      ctx.strokeStyle = 'rgba(46,230,168,0.85)';
      ctx.lineWidth = 1.6 / Math.max(0.05, view.zoom);
      ctx.strokeRect(hx, hy, tw, 22);
      ctx.fillStyle = '#2ee6a8';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, hx + 7, hy + 12);
      ctx.restore();
    }
    ctx.restore();
  }

  /* v0.124: ТУМАН НЕОТКРЫТЫХ КАРТ-ПЛИТОК — тот же принцип, что и у комнат выше, но для
   плиточного режима (карты-плитки). Ставится ПОСЛЕ фишек/предметов/Френди — накрывает их:
   на неоткрытой плитке не видно ничего, включая разбросанные микросхемы. */
  if (o.hiddenTiles && o.hiddenTiles.length > 0 && map.tileGrid) {
    const tg = map.tileGrid;
    const hideSet = new Set(o.hiddenTiles);
    ctx.save();
    for (const tile of tg.tiles) {
      if (!hideSet.has(tile.id)) continue;
      const tr = { x: tile.col * tg.w, y: tile.row * tg.h, w: tg.w, h: tg.h };
      /* v0.153: туман карты мира ПОЛНОСТЬЮ НЕПРОЗРАЧНЫЙ (заказчик: «остальные плитки
         карты должны быть чёрными») — сквозь 97% раньше чуть просвечивало поле */
      ctx.fillStyle = '#030409';
      ctx.fillRect(tr.x - 1, tr.y - 1, tr.w + 2, tr.h + 2);
      ctx.strokeStyle = 'rgba(255,107,53,0.22)'; // тусклая рамка «здесь есть карта-плитка»
      ctx.lineWidth = 1.5 / Math.max(0.05, view.zoom);
      ctx.strokeRect(tr.x, tr.y, tr.w, tr.h);
    }
    ctx.restore();
  }

  ctx.restore();
}

/* ---------- RUBG: оверлей поверх поля (зона, самолёт, HP-бары) ----------
   Вызывается из игрового экрана сразу после drawBoard — сама ставит ту же
   трансформацию вида. Зона в фазе сжатия интерполируется клиентскими часами. */
export function drawRubgOverlay(
  ctx: CanvasRenderingContext2D,
  opts: {
    view: { x: number; y: number; zoom: number };
    width: number; height: number;
    time: number;
    mapW: number; mapH: number;
    zone: import('./types').RubgZone | null;
    plane: import('./types').RubgPlane | null;
    bars: { x: number; y: number; hp: number; playing: boolean; hidden: boolean }[];
    aim?: { x: number; y: number; r: number } | null; // РАДИУС АТАКИ: круг вокруг моей фишки при выбранном оружии (r — px поля)
    opened?: { x: number; y: number; w: number; h: number }[]; // ВСКРЫТЫЕ ЯЩИКИ: анимированная открытая крышка + подпись «ВСКРЫТ»
    banned?: { x: number; y: number; w: number; h: number }[]; // ЗАКЛИНИВШИЕ ЯЩИКИ (провал «открыть силой»): для этого игрока закрыты навсегда
    shots?: { sx: number; sy: number; tx: number; ty: number; kind: string; ts: number }[]; // ЛЕТЯЩИЕ ПУЛИ (трассеры)
  },
) {
  const { view, width, height } = opts;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(view.zoom, view.zoom);
  ctx.translate(-view.x, -view.y);

  /* ЗОНА: затемнение вне круга + белая граница текущего + пунктир цели */
  const z = opts.zone;
  if (z) {
    let cx = z.cx, cy = z.cy, r = z.r;
    if (z.phase === 'shrink') {
      const t = Math.max(0, Math.min(1, (Date.now() - z.phaseStart) / Math.max(1, z.phaseEnd - z.phaseStart)));
      cx = z.sx + (z.tx - z.sx) * t;
      cy = z.sy + (z.ty - z.sy) * t;
      r = z.sr + (z.tr - z.sr) * t;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(-60, -60, opts.mapW + 120, opts.mapH + 120);
    ctx.arc(cx, cy, Math.max(1, r), 0, Math.PI * 2, true); // вырез круга — краснеет всё ВОКРУГ
    ctx.fillStyle = 'rgba(120,20,40,0.32)';
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, r), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 4;
    ctx.stroke();
    if (z.phase === 'wait' && z.tr < z.r) {
      ctx.beginPath();
      ctx.arc(z.tx, z.ty, Math.max(1, z.tr), 0, Math.PI * 2);
      ctx.setLineDash([14, 10]);
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  /* САМОЛЁТ (фаза высадки): линия маршрута + схематичный самолёт с тенью */
  const pl = opts.plane;
  if (pl) {
    const now = Date.now();
    const len = Math.hypot(pl.x1 - pl.x0, pl.y1 - pl.y0);
    const d = Math.min(len, Math.max(0, ((now - pl.startAt) / 1000) * pl.speed));
    const fx = pl.x0 + (pl.x1 - pl.x0) * (len ? d / len : 0);
    const fy = pl.y0 + (pl.y1 - pl.y0) * (len ? d / len : 0);
    const ang = Math.atan2(pl.y1 - pl.y0, pl.x1 - pl.x0);
    ctx.save();
    ctx.setLineDash([18, 12]);
    ctx.strokeStyle = 'rgba(255,207,63,0.35)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(pl.x0, pl.y0);
    ctx.lineTo(pl.x1, pl.y1);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.save();
    ctx.translate(fx + 14, fy + 22);
    ctx.rotate(ang);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.ellipse(0, 0, 30, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.translate(fx, fy);
    ctx.rotate(ang);
    ctx.fillStyle = '#e9ecff';
    ctx.beginPath();
    ctx.moveTo(34, 0); ctx.lineTo(-22, -8); ctx.lineTo(-28, 0); ctx.lineTo(-22, 8); ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(6, 0); ctx.lineTo(-14, -26); ctx.lineTo(-24, -26); ctx.lineTo(-10, 0); ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(6, 0); ctx.lineTo(-14, 26); ctx.lineTo(-24, 26); ctx.lineTo(-10, 0); ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-24, 0); ctx.lineTo(-32, -13); ctx.lineTo(-36, -13); ctx.lineTo(-30, 0); ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-24, 0); ctx.lineTo(-32, 13); ctx.lineTo(-36, 13); ctx.lineTo(-30, 0); ctx.closePath(); ctx.fill();
    const blink = 0.5 + 0.5 * Math.sin(opts.time / 130);
    ctx.fillStyle = `rgba(255,93,115,${(0.35 + 0.65 * blink).toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(8, 0, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    /* ТОЧКА ПРЫЖКА: пульсирующий крест-прицел под самолётом — прыжок приземлит
       ИМЕННО сюда (точка под фюзеляжем в момент нажатия «ПРЫГНУТЬ») */
    const pulseR = 15 + 4 * Math.sin(opts.time / 220);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,207,63,0.85)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.arc(fx, fy, pulseR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(fx - pulseR - 10, fy); ctx.lineTo(fx + pulseR + 10, fy);
    ctx.moveTo(fx, fy - pulseR - 10); ctx.lineTo(fx, fy + pulseR + 10);
    ctx.stroke();
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,207,63,0.95)';
    ctx.fillText('ПРЫЖОК ЗДЕСЬ', fx, fy + pulseR + 22);
    ctx.restore();
    ctx.restore();
  }

  /* РАДИУС АТАКИ: при выбранном оружии — пунктирный круг вокруг моей фишки
     (магмовый, с лёгкой заливкой) — видно, кого достанет выстрел */
  const aim = opts.aim;
  if (aim && aim.r > 0) {
    const pulse = 0.55 + 0.2 * Math.sin(opts.time / 240);
    ctx.save();
    ctx.beginPath();
    ctx.arc(aim.x, aim.y, aim.r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,139,63,${(0.07 + 0.04 * Math.sin(opts.time / 300)).toFixed(3)})`;
    ctx.fill();
    ctx.setLineDash([12, 9]);
    ctx.lineDashOffset = -(opts.time / 40) % 21; // бегущий пунктир — читается как «прицел»
    ctx.strokeStyle = `rgba(255,139,63,${pulse.toFixed(2)})`;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  /* Маркер «играет задание» над фишками (стелс — не рисуем).
     ПОЛОСКУ HP НАД ФИШКОЙ НЕ РИСУЕМ — HP показывается только в верхней панели ресурсов. */
  for (const b of opts.bars) {
    if (b.hidden) continue;
    if (!b.playing) continue;
    ctx.save();
    ctx.translate(b.x, b.y - 32);
    ctx.font = '12px monospace';
    ctx.textAlign = 'center';
    ctx.globalAlpha = 0.65 + 0.35 * Math.sin(opts.time / 220);
    ctx.fillText('▶', 0, 0);
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  /* ВСКРЫТЫЕ ЯЩИКИ: анимация «ящик открыт» — крышка откинута и покачивается, проём
     пустой и затемнён, сверху подпись «ВСКРЫТ». Рисуется ПОВЕРХ ячейки — сразу видно,
     что лут отсюда уже забрали (закрытый ящик — иконка 📦 на самой ячейке).
     Блёстки убраны: они вводили в заблуждение, будто лут ещё лежит внутри. */
  for (const b of opts.opened ?? []) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const s = Math.min(b.w, b.h) * 0.34;
    ctx.save();
    ctx.translate(cx, cy);
    /* v0.55: НЕПРОЗРАЧНАЯ подложка цветом ячейки — старая иконка ящика с перекрестием
       больше НЕ просвечивает сквозь вскрытый ящик (открытый — просто открытый) */
    ctx.fillStyle = '#4a2a08';
    ctx.fillRect(-s * 1.35, -s * 1.45, s * 2.7, s * 2.75);
    /* тень-проём */
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(-s * 1.05, -s * 0.9, s * 2.1, s * 1.5);
    /* корпус (приглушённый — ящик пустой) */
    ctx.fillStyle = '#4a3410';
    ctx.fillRect(-s, -s * 0.25, s * 2, s * 1.05);
    ctx.fillStyle = '#5f4515';
    ctx.fillRect(-s, -s * 0.25, s * 2, s * 0.22);
    ctx.strokeStyle = '#2c1e06';
    ctx.lineWidth = 2;
    ctx.strokeRect(-s, -s * 0.25, s * 2, s * 1.05);
    /* открытая крышка — откинута назад, чуть покачивается */
    ctx.save();
    ctx.translate(-s, -s * 0.25);
    ctx.rotate(-1.15 + 0.07 * Math.sin(opts.time / 420));
    ctx.fillStyle = '#6d4d1a';
    ctx.fillRect(0, -s * 0.2, s * 2, s * 0.24);
    ctx.strokeStyle = '#2c1e06';
    ctx.strokeRect(0, -s * 0.2, s * 2, s * 0.24);
    ctx.restore();
    /* подпись «ВСКРЫТ» над ящиком */
    ctx.fillStyle = '#35d46f';
    ctx.font = '7px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('ВСКРЫТ', 0, -s * 1.05);
    ctx.restore();
  }

  /* ЗАКЛИНИВШИЕ (СЛОМАННЫЕ) ЯЩИКИ: провал «открыть силой» заклинил замок — этот ящик
     закрыт для игрока НАВСЕГДА (и отмычкой, и силой). v0.55: БЕЗ красного перекрестия —
     тёмный ящик с трещинами, проломом и подписью «ЗАКЛИНИЛО». Видит только сам игрок. */
  for (const b of opts.banned ?? []) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const s = Math.min(b.w, b.h) * 0.34;
    ctx.save();
    ctx.translate(cx, cy);
    /* v0.55: НЕПРОЗРАЧНАЯ подложка — иконка целого ящика не просвечивает */
    ctx.fillStyle = '#4a2a08';
    ctx.fillRect(-s * 1.35, -s * 1.45, s * 2.7, s * 2.75);
    /* затемнение-подложка */
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(-s * 1.15, -s * 1.3, s * 2.3, s * 2.2);
    /* корпус (тусклый, серый) */
    ctx.fillStyle = '#3a3d47';
    ctx.fillRect(-s, -s * 0.2, s * 2, s * 1.0);
    ctx.fillStyle = '#4a4e5a';
    ctx.fillRect(-s, -s * 0.2, s * 2, s * 0.2);
    ctx.strokeStyle = '#15161c';
    ctx.lineWidth = 2;
    ctx.strokeRect(-s, -s * 0.2, s * 2, s * 1.0);
    /* замок-накладка по центру */
    ctx.fillStyle = '#5c6172';
    ctx.fillRect(-s * 0.22, -s * 0.05, s * 0.44, s * 0.5);
    ctx.strokeStyle = '#15161c';
    ctx.strokeRect(-s * 0.22, -s * 0.05, s * 0.44, s * 0.5);
    /* v0.55: БЕЗ красного перекрестия — сломанный ящик выглядит СЛОМАННЫМ:
       трещины по корпусу и выломанная доска */
    ctx.strokeStyle = 'rgba(12,10,8,0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-s * 0.55, -s * 0.2);
    ctx.lineTo(-s * 0.25, s * 0.08);
    ctx.lineTo(-s * 0.42, s * 0.3);
    ctx.lineTo(-s * 0.1, s * 0.62);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(s * 0.6, -s * 0.1);
    ctx.lineTo(s * 0.3, s * 0.15);
    ctx.lineTo(s * 0.5, s * 0.42);
    ctx.stroke();
    /* выломанная доска — тёмный пролом в углу */
    ctx.fillStyle = 'rgba(10,8,6,0.9)';
    ctx.beginPath();
    ctx.moveTo(s * 0.75, -s * 0.2);
    ctx.lineTo(s * 0.98, -s * 0.05);
    ctx.lineTo(s * 0.9, s * 0.35);
    ctx.lineTo(s * 0.62, s * 0.22);
    ctx.closePath();
    ctx.fill();
    /* подпись «ЗАКЛИНИЛО» над ящиком */
    ctx.fillStyle = '#ff6b5f';
    ctx.font = '7px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('ЗАКЛИНИЛО', 0, -s * 1.15);
    ctx.restore();
  }

  /* ЛЕТЯЩИЕ ПУЛИ: трассер от стрелка к цели + дульная вспышка + вспышка попадания.
     Пистолет — одна быстрая пуля; ПП — очередь из трёх с интервалом 70 мс;
     снайперка — толстый длинный трассер на высокой скорости. */
  const NOWMS = Date.now();
  for (const sh of opts.shots ?? []) {
    const K = sh.kind === 'sniper' ? { spd: 1700, w: 3.2, burst: 1, len: 42 }
      : sh.kind === 'smg' ? { spd: 1150, w: 2.0, burst: 3, len: 24 }
        : { spd: 950, w: 2.3, burst: 1, len: 28 };
    const dist = Math.hypot(sh.tx - sh.sx, sh.ty - sh.sy) || 1;
    const flightMs = (dist / K.spd) * 1000;
    const ux = (sh.tx - sh.sx) / dist, uy = (sh.ty - sh.sy) / dist;
    for (let bIdx = 0; bIdx < K.burst; bIdx++) {
      const t0 = sh.ts + bIdx * 70;
      const p = (NOWMS - t0) / flightMs;
      if (p < 0 || p > 1.4) continue;
      if (p <= 1) {
        const bx = sh.sx + (sh.tx - sh.sx) * p, by = sh.sy + (sh.ty - sh.sy) * p;
        const tail = Math.min(1, p * 4 + 0.25);
        ctx.strokeStyle = 'rgba(255,225,120,0.95)';
        ctx.lineWidth = K.w;
        ctx.beginPath();
        ctx.moveTo(bx - ux * K.len * tail, by - uy * K.len * tail);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.fillStyle = '#fff3c4';
        ctx.beginPath();
        ctx.arc(bx, by, K.w * 0.95, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const q = (p - 1) / 0.4; // вспышка попадания ~150 мс после прилёта
        if (q <= 1) {
          ctx.strokeStyle = `rgba(255,200,80,${(1 - q).toFixed(2)})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(sh.tx, sh.ty, 4 + q * 11, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    /* дульная вспышка у стрелка (первые 90 мс) */
    const mfp = (NOWMS - sh.ts) / 90;
    if (mfp >= 0 && mfp < 1) {
      ctx.fillStyle = `rgba(255,220,120,${(1 - mfp).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sh.sx + ux * 10, sh.sy + uy * 10, 6.5 - 3.5 * mfp, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}
