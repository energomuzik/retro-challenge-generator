/* ---------- v0.68/v0.69 CODESEARCH: ядро поиска по памяти эмулятора ----------
   Всё работает поверх ЖИВОГО представления памяти ядра (WebAssembly heap):
   SegaBox отдаёт его через SegaApi.getHeap() — iframe с эмулятором того же
   происхождения (srcDoc), поэтому родительское окно читает и пишет байты
   напрямую. Механика повторяет ArtMoney / Cheat Engine:
   1) «Первый поиск» по точному значению (5 жизней) — полный проход по памяти;
   2) значение в игре меняется (жизней стало 4) → «искать среди найденных» —
      фильтрация прошлого списка по новому значению/сравнению;
   3) повторять, пока не останутся 1–3 адреса — это и есть адрес жизней;
   4) адрес можно править (проверка), заморозить и превратить в УСЛОВИЕ ЗАДАНИЯ
      (строка вида RPC1:001AB2C8:u8:eq:3) для редактора заданий.
   v0.69: ПОСЛЕДОВАТЕЛЬНОСТИ (как «пользовательский тип» в ArtMoney) — можно
   искать 2–4 значения ПОДРЯД в памяти (напр. текущее HP и максимум рядом):
   адрес-кандидат — начало цепочки, все позиции должны сравниться.
   Дополнительно режим «неизвестное значение»: снимок памяти, дальше фильтры
   «изменилось/не изменилось/выросло/уменьшилось» — для величин, чьё начальное
   число неизвестно (полоска босса, счётчик открытого оружия и т.п.). */

import type { CodeOp, CodeType, MemCond } from './types';

export const CODE_PREFIX = 'RPC1';

/* ---------- типы значений ---------- */

export const CODE_TYPE_LABEL: Record<CodeType, string> = {
  u8: '1 байт',
  s8: '1 байт знаковый',
  u16: '2 байта',
  s16: '2 байта знаковые',
  u32: '4 байта',
  s32: '4 байта знаковые',
  f32: 'дробное (float)',
};

export const isFloatT = (t: CodeType) => t === 'f32';
export const typeSize = (t: CodeType) => (t === 'u8' || t === 's8' ? 1 : t === 'u16' || t === 's16' ? 2 : 4);

/** Прочитать значение типа t по адресу a (LE). Вне памяти — null. */
export function readAt(heap: Uint8Array, a: number, t: CodeType): number | null {
  if (a < 0 || a + typeSize(t) > heap.length) return null;
  switch (t) {
    case 'u8': return heap[a];
    case 's8': return (heap[a] << 24) >> 24;
    case 'u16': return heap[a] | (heap[a + 1] << 8);
    case 's16': {
      const v = heap[a] | (heap[a + 1] << 8);
      return (v << 16) >> 16;
    }
    case 'u32': return (heap[a] | (heap[a + 1] << 8) | (heap[a + 2] << 16) | (heap[a + 3] << 24)) >>> 0;
    case 's32': return heap[a] | (heap[a + 1] << 8) | (heap[a + 2] << 16) | (heap[a + 3] << 24);
    case 'f32': {
      try {
        const dv = new DataView(heap.buffer, heap.byteOffset, heap.byteLength);
        return dv.getFloat32(a + heap.byteOffset, true);
      } catch { return null; }
    }
  }
}

/** Записать значение типа t по адресу a. Возвращает успех. */
export function writeAt(heap: Uint8Array, a: number, t: CodeType, v: number): boolean {
  if (a < 0 || a + typeSize(t) > heap.length) return false;
  try {
    switch (t) {
      case 'u8':
      case 's8':
        heap[a] = v & 0xff;
        return true;
      case 'u16':
      case 's16':
        heap[a] = v & 0xff;
        heap[a + 1] = (v >>> 8) & 0xff;
        return true;
      case 'u32':
      case 's32':
        heap[a] = v & 0xff;
        heap[a + 1] = (v >>> 8) & 0xff;
        heap[a + 2] = (v >>> 16) & 0xff;
        heap[a + 3] = (v >>> 24) & 0xff;
        return true;
      case 'f32': {
        const dv = new DataView(heap.buffer, heap.byteOffset, heap.byteLength);
        dv.setFloat32(a + heap.byteOffset, v, true);
        return true;
      }
    }
  } catch { return false; }
  return false;
}

const eqF = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-3 + 1e-6;

/** Равенство с допуском ТОЛЬКО для float; целые сравниваются точно. */
const sameVal = (a: number, b: number, float: boolean) => (float ? eqF(a, b) : a === b);

/** Сравнение по оператору условия. op 'oam' здесь не бывает — спрайтовые условия
 *  проверяются отдельным сканом oamHit ДО вызова opOk; для целостности вернём false. */
export function opOk(cur: number, op: CodeOp, v: number, float: boolean): boolean {
  const eq = sameVal(cur, v, float);
  switch (op) {
    case 'eq': return eq;
    case 'ne': return !eq;
    case 'gt': return cur > v;
    case 'lt': return cur < v;
    case 'ge': return cur > v || eq;
    case 'le': return cur < v || eq;
    case 'oam': return false; // спрайтовые условия проверяются oamHit, не opOk
    case 'bg': return false; // v0.204: BG-условия проверяются bgHit, не opOk
  }
}

/* ---------- строка условия (для переноса в редактор заданий) ---------- */

const HEX = '0123456789ABCDEF';
export const hex8 = (n: number) => {
  let s = '';
  for (let i = 7; i >= 0; i--) s += HEX[(n >>> (i * 4)) & 0xf];
  return s;
};
export const parseHex = (s: string): number | null => {
  const m = /^0?x?([0-9a-f]+)$/i.exec(s.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return Number.isFinite(n) && n >= 0 && n <= 0xffffffff ? n : null;
};

/** Условие → строка «RPC1:001AB2C8:u8:eq:3». v0.195: двухфазное условие «БЫЛО → СТАЛО»
 *  сериализуется тремя сегментами через «>»: фаза 1 > фаза 2 > секунд удержания,
 *  например «RPC1:001AB2C8:u8:gt:0>RPC1:001AB2C8:u8:eq:0>0» (был жив → стал 0).
 *  v0.198: ОДНОФАЗНОЕ условие с удержанием сериализуется хвостом «>N»
 *  («RPC1:00000200:u8:oam:66>3» — тайл 66 виден 3 с подряд), join/latch не
 *  сериализуются — они живут в объекте условия внутри карты.
 *  v0.201: МУЛЬТИВЫБОР СПРАЙТОВ — у op 'oam' с tiles (2+ тайла) значение пишется
 *  списком через «+»: «RPC1:00000200:u8:oam:66+71+80» (хоть один виден).
 *  v0.203: УСЛОВИЕ-РАСПОЛОЖЕНИЕ — точки «тайл@X.Y» («…:oam:222@121.65+230@142.65»):
 *  ВСЕ точки должны стоять на своих местах (И); точка без координат = «виден где
 *  угодно». Разделитель координат «.» — запятую и пробел разбивает общий сплит.
 *  v0.204: op 'bg' — «ТАЙЛ ФОНА»: точки «тайл@CX.CY» — КЛЕТКИ nametable 32×30
 *  («…:bg:222@12.5+230@13.5» = в клетке (12,5) тайл 222 И в (13,5) тайл 230). */
export const oamVal = (c: MemCond): string => {
  if (c.op !== 'oam' && c.op !== 'bg') return String(c.v);
  if (c.spots && c.spots.length) return c.spots.map((s) => (s.x === undefined || s.y === undefined ? String(s.tile) : `${s.tile}@${s.x}.${s.y}`)).join('+');
  return c.tiles && c.tiles.length > 1 ? c.tiles.join('+') : String(c.v);
};

export const formatCond = (c: MemCond): string => c.then
  ? `${CODE_PREFIX}:${hex8(c.a)}:${c.t}:${c.op}:${oamVal(c)}>${formatCond(c.then)}>${c.holdSec ?? 0}`
  : `${CODE_PREFIX}:${hex8(c.a)}:${c.t}:${c.op}:${oamVal(c)}` + ((c.holdSec ?? 0) > 0 ? `>${c.holdSec}` : '');

/** Строка → условие (терпит лишние пробелы, 0x-префикс, строчные буквы).
 *  v0.195: понимает и двухфазный вид «фаза1>фаза2>секунд».
 *  v0.198: понимает однофазный вид с удержанием «…:V>N» и оператор 'oam' («спрайт»).
 *  v0.201: у 'oam' значение может быть СПИСКОМ через «+» («…:oam:66+71+80») —
 *  мультивыбор спрайтов одним условием: tiles = список, v = первый тайл. */
export function parseCond(s: string): MemCond | null {
  const str = s.trim();
  if (str.includes('>')) {
    const segs = str.split('>').map((x) => x.trim()).filter(Boolean);
    if (segs.length < 2 || segs.length > 3) return null;
    const first = parseCond(segs[0]);
    const second = parseCond(segs[1]);
    if (first && second) {
      const hold = segs.length > 2 ? Number(segs[2]) : 0;
      return { ...first, then: second, holdSec: Number.isFinite(hold) && hold > 0 ? Math.min(60, Math.round(hold)) : 0 };
    }
    /* v0.198: одна фаза + число справа — «…:V>N» = ДЕРЖАТЬ N секунд (однофазное удержание) */
    if (first && segs.length === 2 && /^\d+(\.\d+)?$/.test(segs[1])) {
      const h1 = Number(segs[1]);
      if (h1 > 0) return { ...first, holdSec: Math.min(60, Math.round(h1)) };
    }
    return null;
  }
  const parts = str.split(/[:|,\s]+/).filter(Boolean);
  if (parts.length < 5 || parts[0].toUpperCase() !== CODE_PREFIX) return null;
  const a = parseHex(parts[1]);
  const t = parts[2].toLowerCase() as CodeType;
  const op = parts[3].toLowerCase() as CodeOp;
  if (a === null || !(t in CODE_TYPE_LABEL) || !(['eq', 'ne', 'gt', 'lt', 'ge', 'le', 'oam', 'bg'] as CodeOp[]).includes(op)) return null;
  /* v0.201: спрайтовое условие со СПИСКОМ тайлов («66+71+80») — валидируем каждый,
     дубликаты убираем, порядок сохраняем (как кликали); один тайл = как раньше.
     ВЕТКА ДО Number.isFinite: у списка v = '66+71+80' не число — иначе NaN вернул бы null.
     v0.204: op 'bg' («тайл фона») принимает тот же синтаксис: список тайлов, точки
     «222@12.5» — клетки nametable 32×30. */
  if ((op === 'oam' || op === 'bg') && (parts[4].includes('+') || parts[4].includes('@'))) {
    const seg = parts[4].split('+');
    /* v0.203: точки «222@121.65» — условие-расположение (ВСЕ точки на своих местах);
       в смешанной строке «222@121.65+80» тайл без @ = «виден где угодно». */
    if (seg.some((x) => x.includes('@'))) {
      const spots: { tile: number; x?: number; y?: number }[] = [];
      for (const x of seg) {
        const m = /^(\d+)@(\d+)\.(\d+)$/.exec(x);
        if (m) spots.push({ tile: Math.min(255, Math.floor(Number(m[1]))), x: Math.min(255, Math.floor(Number(m[2]))), y: Math.min(255, Math.floor(Number(m[3]))) });
        else if (/^\d+$/.test(x)) spots.push({ tile: Math.min(255, Math.floor(Number(x))) });
        else return null;
      }
      /* дедуп по тайлу+координатам (двойная протяжка одной рамки не удваивает условие) */
      const dd: { tile: number; x?: number; y?: number }[] = [];
      for (const s of spots) if (!dd.some((d2) => d2.tile === s.tile && d2.x === s.x && d2.y === s.y)) dd.push(s);
      return { a, t, op, v: dd[0].tile, spots: dd };
    }
    if (!seg.every((x) => /^\d+$/.test(x))) return null;
    const tiles = [...new Set(seg.map((x) => Math.min(255, Math.floor(Number(x)))))];
    return { a, t, op, v: tiles[0], tiles };
  }
  const v = Number(parts[4]);
  if (!Number.isFinite(v)) return null;
  return { a, t, op, v };
}

export const OP_LABEL: Record<CodeOp, string> = { eq: '=', ne: '≠', gt: '>', lt: '<', ge: '≥', le: '≤', oam: '👾 спрайт', bg: '🖼 тайл фона' };

/* ---------- v0.198: «СПРАЙТ НА ЭКРАНЕ» (op='oam') ----------
   NES хранит спрайты в OAM-таблице: 64 спрайта × 4 байта (Y, номер тайла, атрибуты, X).
   Условие «тайл X виден на экране» = в таблице по адресу a есть спрайт с тайлом v,
   у которого Y ≤ 0xDF (игры прячут неиспользуемые спрайты за нижней границей, Y ≥ 0xEF).
   Адрес a — начало OAM-таблицы В ПАМЯТИ ЯДРА (смещение в куче WASM — у каждого ядра
   своё; его находит сканер «👾 Спрайты» в CodeSearch). Работает для NES-ромов.
   v0.201: тайл может быть СПИСКОМ (мультивыбор одним условием) — ХОТЬ ОДИН виден.
   v0.203: условие-РАСПОЛОЖЕНИЕ — MemCond со spots: КАЖДАЯ точка «тайл@X.Y» должна
   стоять на своём месте (нужна OAM-запись с тем тайлом и ТЕМИ X,Y — И); точка без
   координат = тайл виден где угодно. Принимает MemCond | тайл | список тайлов. */
export const oamHit = (heap: Uint8Array, base: number, cond: number | number[] | MemCond): boolean => {
  /* v0.203: расположение — ВСЕ точки на местах */
  if (cond && typeof cond === 'object' && !Array.isArray(cond) && cond.spots && cond.spots.length) {
    return cond.spots.every((s) => {
      for (let i = 0; i < 64; i++) {
        const o = base + i * 4;
        if (o + 3 >= heap.length) return false;
        if (heap[o] > 0xdf || heap[o + 1] !== s.tile) continue;
        if (s.x !== undefined && heap[o + 3] !== s.x) continue;
        if (s.y !== undefined && heap[o] !== s.y) continue;
        return true;
      }
      return false;
    });
  }
  const want: number[] = Array.isArray(cond)
    ? cond
    : cond && typeof cond === 'object'
      ? (cond.tiles ?? [cond.v])
      : [cond];
  for (let i = 0; i < 64; i++) {
    const o = base + i * 4;
    if (o + 3 >= heap.length) return false;
    if (heap[o] <= 0xdf && want.includes(heap[o + 1])) return true;
  }
  return false;
};

/* ---------- v0.204: «ТАЙЛ ФОНА» (op='bg') ----------
   NES рисует КАРТИНКУ ФОНА из nametable: 32×30 клеток по 8×8 пикселей, в каждой клетке
   1 байт — номер тайла (960 байт на nametable + 64 байта атрибутов палитр). Крупные
   картинки (лицо Мияги, большие сцены) — это как раз фон: в 64 спрайта OAM они не
   помещаются. Условие «тайл v в клетке (cx,cy)» = heap[base + cy*32 + cx] === v.
   Адрес a — начало nametable В ПАМЯТИ ЯДРА (находит сканер «🖼 Фон» в CodeSearch;
   валидация по кадру: клетки с одинаковым тайлом должны совпадать пикселями).
   v0.204: СПИСОК клеток через spots («тайл@CX.CY») — РАСПОЛОЖЕНИЕ BG-ТАЙЛОВ: ВСЕ
   клетки должны держать свои тайлы одновременно (И); точка без клетки = тайл виден
   где угодно на карте 32×30. Принимает MemCond | тайл | список тайлов.
   ВАЖНО: клетка привязана к NAMETABLE, не к экрану — для статичных сцен (катсцены,
   экраны) это то же самое, в скроллящихся мирах клетка «в мире», а не «на экране». */
export const bgHit = (heap: Uint8Array, base: number, cond: number | number[] | MemCond): boolean => {
  if (cond && typeof cond === 'object' && !Array.isArray(cond) && cond.spots && cond.spots.length) {
    return cond.spots.every((s) => {
      if (s.x === undefined || s.y === undefined) {
        for (let i = 0; i < 960 && base + i < heap.length; i++) if (heap[base + i] === s.tile) return true;
        return false;
      }
      if (s.x > 31 || s.y > 29) return false;
      const idx = base + s.y * 32 + s.x;
      return idx < heap.length && heap[idx] === s.tile;
    });
  }
  const want: number[] = Array.isArray(cond)
    ? cond
    : cond && typeof cond === 'object'
      ? (cond.tiles ?? [cond.v])
      : [cond];
  for (let i = 0; i < 960 && base + i < heap.length; i++) if (want.includes(heap[base + i])) return true;
  return false;
};

/** Условие человеческим языком — для редактора заданий и подсказок в игре.
 *  v0.195: двухфазное — «сначала …, а ЗАТЕМ … (продержавшись N с)».
 *  v0.198: спрайтовое условие и однофазное удержание; латч «запомнить выполнение». */
export const memCondText = (c: MemCond) => {
  const tilesLbl = (x: MemCond): string => {
    if (x.op !== 'oam' && x.op !== 'bg') return '';
    if (x.spots && x.spots.length) {
      const cell = x.op === 'bg';
      const pt = (s: { tile: number; x?: number; y?: number }) =>
        s.x === undefined || s.y === undefined ? `тайл ${s.tile} (где угодно)` : `тайл ${s.tile} в (${s.x},${s.y})`;
      /* v0.206: у узора могут быть сотни клеток — показываем первые 6, чтобы не раздувать
         редактор и подсказку в игре; для BG говорим «узор»: каждая клетка = свой тайл на
         своём месте, совпадает только на своём рисунке (лицо Мияги — целиком) */
      const shown = x.spots.slice(0, 6).map(pt).join(', ');
      const more = x.spots.length > 6 ? ` … и ещё ${x.spots.length - 6}` : '';
      return ` ${cell ? 'узор фона' : 'расположение спрайтов'} из ${x.spots.length} клеток — ВСЕ на своих местах: ${shown}${more}`;
    }
    return x.tiles && x.tiles.length > 1 ? ` тайлы ${x.tiles.join('/')}` : ` тайл ${x.v}`;
  };
  const one = (x: MemCond) => {
    if (x.op === 'bg') return `тайл фона NES:${tilesLbl(x)} (nametable 0x${hex8(x.a)}, карта 32×30)${x.spots && x.spots.length ? '' : ' — где угодно на карте'}`;
    if (x.op === 'oam') return `спрайт NES на экране:${tilesLbl(x)} (OAM 0x${hex8(x.a)})${x.spots && x.spots.length ? '' : ' — хоть один виден'}`;
    return `память 0x${hex8(x.a)} (${CODE_TYPE_LABEL[x.t]}) ${OP_LABEL[x.op]} ${x.v}`;
  };
  const tail = (holdSec?: number, latch?: boolean) =>
    (holdSec ? `, продержавшись ${holdSec} с` : '') + (latch ? ' — ЗАПОМНИТЬ выполнение (однажды выполнившись — считается до конца задания)' : '');
  if (!c.then) return one(c) + tail(c.holdSec, c.latch);
  return `СНАЧАЛА ${one(c)}, а ЗАТЕМ ${one(c.then)}` + tail(c.holdSec, c.latch);
};

/* ---------- сканер ---------- */

/* v0.69: фильтры «среди найденных» — ПОЛНЫЙ набор: точное значение, операторы
   (= ≠ > < ≥ ≤ — в v0.68 пять операторов были в UI, но тип/свитч их не знали и
   фильтр молча не находил ничего — исправлено) и сравнение с прошлым значением. */
export type FilterKind = 'exact' | 'ne' | 'gt' | 'lt' | 'ge' | 'le' | 'changed' | 'unchanged' | 'inc' | 'dec';

export interface ScanState {
  t: CodeType;
  /** v0.69: ширина ПОСЛЕДОВАТЕЛЬНОСТИ — сколько значений подряд ищем (1 = обычный поиск).
      Фиксируется ПЕРВЫМ поиском; фильтры обязаны держать ту же ширину. */
  seqN: number;
  /** Явный список адресов-кандидатов; null — «вся память» (после «неизвестного»). */
  addrs: Uint32Array | null;
  /** Значения кандидатов на МОМЕНТ последнего прохода, ПОЗИЦИЯ ЗА ПОЗИЦИЕЙ:
      vals[i*seqN + p] — прошлое значение p-го элемента цепочки (адрес addrs[i] + p*size(t)). */
  vals: Float64Array | null;
  /** Снимок всей памяти для режима «неизвестное значение» (пока addrs === null). */
  base: Uint8Array | null;
  baseLen: number;
}

export interface ScanResult {
  addrs: Uint32Array | null;
  vals: Float64Array | null;
  count: number;      // сколько совпало
  overflow: boolean;  // совпадений больше капона — список не сохранён
  scanned: number;    // байт просмотрено
}

/** Превышение — список не ведём, предлагаем сузить поиск. */
export const SCAN_CAP = 1_500_000;

/**
 * Проход поиска. kind='exact' — точное значение v; остальные сравнивают текущее
 * значение с прошлым (для явного списка — vals, для «неизвестного» — снимок base).
 * v0.69: seq — ЗНАЧЕНИЯ ПОСЛЕДОВАТЕЛЬНОСТИ (2–4 числа, лежащие ПОДРЯД в памяти;
 * один элемент — одно значение типа t): адрес-кандидат — НАЧАЛО цепочки, сравнить
 * нужно КАЖДУЮ позицию; для операторов (= ≠ > < ≥ ≤) позиция p сравнивается со
 * своим seq[p], для «изменилось/не изменилось/выросло/уменьшилось» — со своим
 * прошлым значением. Одиночный поиск = seq из одного элемента (или пустой).
 * Сканирование идёт ЧАНКАМИ с yield через setTimeout, чтобы страница не подвисала:
 * игра продолжает крутиться, значения меняются на глазах — это и нужно для фильтров.
 * st === null — ПЕРВЫЙ проход: для 'exact' это полный поиск, для остальных —
 * снимок памяти («неизвестное значение», кандидаты = вся память).
 */
export async function runScan(
  getHeap: () => Uint8Array | null,
  st: ScanState | null,
  t: CodeType,
  kind: FilterKind,
  v: number,
  onChunk?: (done: number, total: number) => void,
  seq: number[] = [],
): Promise<{ result: ScanResult; state: ScanState }> {
  const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));
  const float = isFloatT(t);
  const sz = typeSize(t);
  const CHUNK = 8 * 1024 * 1024;
  /* ширина цепочки фиксируется ПЕРВЫМ поиском; на фильтрах берём её из состояния */
  const seqN = st ? st.seqN : Math.max(1, Math.min(4, seq.length || 1));

  let heap = getHeap();
  if (!heap || heap.length < sz) throw new Error('Память ядра ещё не готова — дайте игре запуститься');

  // Первый проход «неизвестного значения»: снимок всей памяти, кандидаты — вся память.
  if (!st && kind !== 'exact') {
    const base = heap.slice(0);
    onChunk?.(1, 1);
    await yieldToUi();
    return {
      result: { addrs: null, vals: null, count: base.length, overflow: false, scanned: base.length },
      state: { t, seqN, addrs: null, vals: null, base, baseLen: base.length },
    };
  }

  const state: ScanState = st ?? { t, seqN, addrs: null, vals: null, base: null, baseLen: 0 };
  const out: number[] = [];
  const valsOut: number[] = [];
  let overflow = false;

  /* Сравнение ОДНОЙ позиции цепочки. sv — «своё» значение для операторов (не задано —
     главный v: одиночный поиск работает ровно как раньше); ref — прошлое значение. */
  const posOk = (cur: number, ref: number, p: number): boolean => {
    const sv = seq.length > p ? seq[p] : v;
    switch (kind) {
      case 'exact': return sameVal(cur, sv, float);
      case 'ne': return !sameVal(cur, sv, float);
      case 'gt': return cur > sv;
      case 'lt': return cur < sv;
      case 'ge': return cur > sv || sameVal(cur, sv, float);
      case 'le': return cur < sv || sameVal(cur, sv, float);
      case 'changed': return !sameVal(cur, ref, float);
      case 'unchanged': return sameVal(cur, ref, float);
      case 'inc': return cur > ref;
      case 'dec': return cur < ref;
    }
  };

  if (state.addrs) {
    // Фильтрация прошлого списка — быстрый путь (каждая позиция цепочки — своё сравнение).
    const sn = state.seqN;
    const total = state.addrs.length;
    for (let i = 0; i < total; i++) {
      if ((i & 0xffff) === 0) { onChunk?.(i, total); await yieldToUi(); heap = getHeap(); if (!heap) throw new Error('Эмулятор перезапустился — повторите поиск'); }
      const a = state.addrs[i];
      let all = true;
      for (let p = 0; p < sn; p++) {
        const cur = readAt(heap, a + p * sz, t);
        if (cur === null) { all = false; break; }
        const ref = state.vals ? state.vals[i * sn + p] : v;
        if (!posOk(cur, ref, p)) { all = false; break; }
      }
      if (all) {
        if (out.length < SCAN_CAP) {
          out.push(a);
          for (let p = 0; p < sn; p++) valsOut.push(readAt(heap, a + p * sz, t) ?? 0);
        } else overflow = true;
      }
    }
    onChunk?.(total, total);
    const addrs = Uint32Array.from(out);
    const vals = Float64Array.from(valsOut);
    return {
      result: { addrs, vals, count: out.length, overflow, scanned: total },
      state: { t, seqN: sn, addrs, vals, base: state.base, baseLen: state.baseLen },
    };
  }

  // Полный проход по памяти (первый точный поиск или фильтр после «неизвестного»).
  const total = heap.length;
  const base = state.base;
  const lim = base ? Math.min(base.length, heap.length) : heap.length;
  // цепочка должна лежать ЦЕЛИКОМ: последний байт a+seqN*sz-1 — в пределах lim
  for (let a = 0; a + state.seqN * sz <= lim; a++) {
    if ((a & (CHUNK - 1)) === 0 && a > 0) {
      onChunk?.(a, total);
      await yieldToUi();
      heap = getHeap();
      if (!heap) throw new Error('Эмулятор перезапустился — повторите поиск');
    }
    const cur0 = readAt(heap, a, t);
    if (cur0 === null) continue;
    if (base) {
      const ref0 = readAt(base, a, t);
      if (ref0 === null || !posOk(cur0, ref0, 0)) continue;
    } else if (kind === 'exact' && !sameVal(cur0, seq.length > 0 ? seq[0] : v, float)) continue;
    let all = true;
    for (let p = 1; p < state.seqN; p++) {
      const cur = readAt(heap, a + p * sz, t);
      if (cur === null) { all = false; break; }
      let ref = v;
      if (base) {
        const r = readAt(base, a + p * sz, t);
        if (r === null) { all = false; break; }
        ref = r;
      }
      if (!posOk(cur, ref, p)) { all = false; break; }
    }
    if (!all) continue;
    if (out.length < SCAN_CAP) {
      out.push(a);
      valsOut.push(cur0);
      for (let p = 1; p < state.seqN; p++) valsOut.push(readAt(heap, a + p * sz, t) ?? 0);
    } else overflow = true;
  }
  onChunk?.(total, total);
  // Переполнение в цепочке «неизвестного значения»: список не сохраняем, но обновляем
  // снимок — следующий фильтр продолжит сравнение с ЭТОГО момента (как в ArtMoney).
  if (overflow && base) {
    const newBase = heap.slice(0);
    return {
      result: { addrs: null, vals: null, count: out.length, overflow: true, scanned: total },
      state: { t, seqN: state.seqN, addrs: null, vals: null, base: newBase, baseLen: newBase.length },
    };
  }
  const addrs = Uint32Array.from(out);
  const vals = Float64Array.from(valsOut);
  return {
    result: { addrs, vals, count: out.length, overflow, scanned: total },
    state: { t, seqN: state.seqN, addrs, vals, base: state.base, baseLen: state.baseLen },
  };
}

/* ---------- v0.71 ПЕРЕВОДЧИК ЦИФР ----------
   Не все игры хранят число «как есть». Классика NES: в памяти лежит НЕ количество
   жизней, а НОМЕР ТАЙЛА цифры, которой жизни рисуются на экране. Тайлы цифр 0–9
   в чри Darkwing Duck начинаются с 0x70, поэтому 3 жизни = 0x70+3 = 0x73 = 115 —
   прямой поиск «3» пуст, а «115» находит. У других игр база другая (0x60, 0x50…),
   кто-то пишет ASCII-символ цифры (48+3=51), кто-то счёт от единицы, кто-то BCD.
   Универсального правила нет — поэтому переводчик выдаёт СПИСОК КАНДИДАТОВ,
   каждого можно скормить поиску. Если не сработал ни один кандидат — число
   спрятано хитрее (счётчик тиков, инвертированные биты): тогда «Неизвестное
   значение» (снимок → изменилось/выросло/уменьшилось) находит его при ЛЮБОМ
   кодировании, потому что ищет не значение, а его ИЗМЕНЕНИЯ. */

/** Частые базы тайлов цифр в NES/SNES-чри (0x30 совпадает с ASCII — уже есть). */
export const DIGIT_TILE_BASES = [0x70, 0x60, 0x50, 0xa0, 0xb0];

export type DigitCand = { v: number; why: string };

/** Число на экране → кандидаты, которыми оно может лежать в памяти (без дублей по значению). */
export const digitCandidates = (n: number): DigitCand[] => {
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 255) return [];
  const out: DigitCand[] = [];
  const push = (v: number, why: string) => {
    if (v >= 0 && v <= 255 && !out.some((c) => c.v === v)) out.push({ v, why });
  };
  push(n, 'как есть — игра хранит само число');
  push(n + 1, 'со счётом от единицы: на экране «3» — в памяти 4');
  if (n <= 9) {
    push(n + 0x70, `тайл цифры: 0x70+${n} — как в Darkwing Duck (3 жизни = 0x73 = 115)`);
    push(n + 48, `ASCII-символ «${n}» (${(n + 48).toString(16).toUpperCase()})`);
    for (const b of DIGIT_TILE_BASES) if (b !== 0x70) push(n + b, `тайл цифры: 0x${b.toString(16)}+${n} — другая база чри`);
  }
  if (n <= 99) {
    const bcd = Math.floor(n / 10) * 16 + (n % 10);
    push(bcd, `BCD: десятки в старшем полубайте (${n} → 0x${bcd.toString(16).toUpperCase().padStart(2, '0')})`);
  }
  return out;
};

/** Найденный в памяти байт → человекочитательные расшифровки (обратный перевод). */
export const byteDecodes = (v: number): string[] => {
  if (!Number.isFinite(v) || !Number.isInteger(v) || v < 0 || v > 255) return [];
  const out: string[] = [`само число ${v}`];
  if (v >= 1) out.push(`счёт от единицы → на экране ${v - 1}`);
  if (v >= 48 && v <= 57) out.push(`ASCII-цифра «${v - 48}»`);
  for (const b of DIGIT_TILE_BASES) {
    const d = v - b;
    if (d >= 0 && d <= 9) out.push(`тайл цифры ${d} (база 0x${b.toString(16)}${b === 0x70 ? ' — как в Darkwing Duck' : ''})`);
  }
  const bcd = ((v >> 4) & 0xf) * 10 + (v & 0xf);
  if ((v >> 4) <= 9 && (v & 0xf) <= 9 && bcd !== v && bcd > 0) out.push(`BCD → на экране ${bcd}`);
  return out;
};
