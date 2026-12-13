import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp, getRomData } from '../store';
import { EmuVolumeChip, Field, GhostBtn, Ic, Panel, PxBtn } from '../ui';
import SegaBox, { nesCoreForRom, type SegaApi } from '../SegaBox';
import CodeSearchModal from '../CodeSearch';
import KeyBinder from '../KeyBinder';
import { idbDel, idbDelMany, idbGet, idbPut, idbPutMany, uid, exportRomBase, importRomBase, type IdbPutEntry } from '../db';
import { CartridgeBadge, CartCutModal, CoverCropBtn, CoverPickBtn, CoverRemoveBtn, PlatName, RomPicsModal, RomTile, cartLabelOf, fileToCover, storeRomCover } from '../cartridge';
import type { RomDef, SaveDef, SaveKind } from '../types';
import { SAVE_KIND_CLS, SAVE_KIND_SHORT, saveKindOf, saveKindNum } from '../types';
import { HoldDeleteButton, rememberDeleted } from '../delGuard';
import { effSpoilerCollapsed, loadSpoilerRec, saveSpoilerRec } from '../spoilers';
import {
  keyLabel, loadEmuPrefs, PREFS_EVENT, listGamepads, padBtnName,
  PAD_ACTIONS, NES_TO_RETRO, codeToEjsKey,
  SEGA_ACTIONS, SEGA_TO_RETRO,
  FAMILY_ACTIONS, FAMILY_KEYS_FIELD, FAMILY_KEY_KIND, FAMILY_RETRO,
  padFamilyOf, consoleLabel, consoleAspect,
  type PadFamily,
} from '../input';
import { sfx } from '../sound';
import { scanYandexRoms, fetchYandexCover, fetchYandexBuf, yandexResolveHref, saveYandexRomAsLocal, findLocalRomByFile, adoptYandexFolderName, yaLibFolderOf, YA_ROMS_LINK_KEY, type YaRomEntry } from '../yandexRoms';
import { useQuickLoad, quickKeyLabelOf, useQuickSave } from '../useQuickLoad';
import { padMouseAutoShow, padMouseAutoHide, padMouseAutoRestore, PAD_MOUSE_HINT, usePadMouseOff } from '../padMouse'; // v0.183: автоматика мыши вокруг игры (запустил ром — выключилась, закрыл — включилась)
import { buildSaveDbZip } from '../saveCloud'; // v0.178: ZIP для облачной базы сохранений
import CloudSavesBlock, { type CloudSavesApi } from '../CloudSavesBlock'; // v0.178: блок «☁ В базе сохранений»; v0.184: ref для «Импортировать все»

const fmtSize = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round(b / 1024))} КБ`);

/* v0.158: ЗАГРУЗКА БОЛЬШИХ ПАЧЕК (заказчик залил папку из 16 000 файлов — вкладка висела):
   записи идут чанками по 40 файлов (80 записей) в ОДНОЙ транзакции на чанк — вместо
   32 000 отдельных транзакций; видно прогресс. Большие папки в списке показываются
   по частям (PAGE/STEP) — 16 000 строк DOM убивали интерфейс даже после загрузки. */
const UPLOAD_CHUNK = 40;
const ROM_PAGE = 100; // столько строк/плиток папка показывает сразу
const ROM_STEP = 500; // сколько добавляет «Показать ещё»
const UNDO_ROMS_LIMIT = 40; // до стольких ромов в папке Ctrl+Z работает как раньше

/* v0.62: короткое имя компонента единого выделения платформ (как GAME GEAR в v0.61) */
const P = PlatName;

/* пустые папки ромов (без ромов) — в localStorage, чтобы пустая папка не исчезала */
const ROM_FOLDERS_KEY = 'retropolia-rom-folders';
const loadEmptyRomFolders = (): string[] => {
  try {
    const raw = localStorage.getItem(ROM_FOLDERS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch { return []; }
};
const saveEmptyRomFolders = (arr: string[]) => {
  try { localStorage.setItem(ROM_FOLDERS_KEY, JSON.stringify(arr)); } catch { /* приватный режим — переживём */ }
};

export default function EmulatorLauncher() {
  const { roms, saves, setScreen, refresh, toast } = useApp(); // v0.180: options из деструктуризации убраны (ник из базы удалён)
  const spoilerMode = useApp((st) => st.options.spoilerMode); // v0.70: режим спойлеров из Опций
  const pauseOnSaveLoad = useApp((st) => st.options.pauseOnSaveLoad ?? false); // v0.197: ВЫКЛ по умолчанию (заказчик); v0.187: загрузка сохранения может ставить эмулятор на паузу (опция)
  const [romId, setRomId] = useState<string | null>(null);
  const [romBuf, setRomBuf] = useState<ArrayBuffer | null>(null);
  const [runKey, setRunKey] = useState(0);
  /* v0.186: НАСТОЯЩАЯ ПАУЗА ядра (заказчик: «кроме остановки игры надо сделать
     настоящую паузу — в некоторых играх нельзя поставить игру на паузу, чтоб
     успеть сделать поиск в codesearch»). Игра замирает, НО память жива: CodeSearch
     читает/пишет кучу ядра как обычно, заморозка и стена работают. */
  const [emuPaused, setEmuPaused] = useState(false);
  const [runState, setRunState] = useState<unknown>(undefined);
  const [running, setRunning] = useState(false);
  /* v0.107: ВЫДЕЛЕННОЕ кликом сохранение (обводка) — для «⚡ Быстрой загрузки» */
  const [selSaveId, setSelSaveId] = useState<string | null>(null);
  const [, forceUi] = useState(0);
  // единый API эмулятора EmulatorJS (и NES, и SEGA)
  const ejsApiRef = useRef<SegaApi | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null); // v0.60: выбор ЦЕЛОЙ ПАПКИ ромов (webkitdirectory)
  // какой ром сейчас реально крутится в эмуляторе (для загрузки сохранений без перезапуска)
  const launchedRomRef = useRef<string | null>(null);
  // наш редактор управления (открывается кнопкой «Управление» рядом с эмулятором)
  const [controlsOpen, setControlsOpen] = useState(false);
  /* v0.68: окно CodeSearch — поиск по памяти эмулятора (ArtMoney-стиль) для
     создателей карт: найти адрес жизней/оружия и собрать УСЛОВИЕ ЗАДАНИЯ */
  const [csOpen, setCsOpen] = useState(false);
  // папки ромов: выбранная папка для загрузки + какие спойлеры свернуты + пустые папки (localStorage)
  const [uploadFolder, setUploadFolder] = useState(''); // '' — «Без папки»
  const [newFolderOpen, setNewFolderOpen] = useState(false); // строка создания новой папки
  const [newFolderName, setNewFolderName] = useState('');
  const [emptyFolders, setEmptyFolders] = useState<string[]>(loadEmptyRomFolders);
  /* v0.158: прогресс загрузки большой пачки (N готово из M) + постраничный показ папок */
  const [upProg, setUpProg] = useState<{ done: number; total: number } | null>(null);
  const [folderLimit, setFolderLimit] = useState<Record<string, number>>({});
  /* v0.159: ПОИСК РОМА ПО НАЗВАНИЮ — «всюду» (все папки сразу) или только в папке,
     выбранной в списке выше; регистр не важен, ищет и по имени файла */
  const [searchQ, setSearchQ] = useState('');
  const [searchAll, setSearchAll] = useState(true);
  /* v0.70: свёрнутость папок — в localStorage (переживает перезаход), старт по режиму спойлеров.
     v0.71: режим действует только при ВХОДЕ — дальше папки свободно сворачиваются/разворачиваются:
     ручные переключения живут в folderOvr и показываются поверх стартового режима. */
  const [collapsedFoldersRaw, setCollapsedFoldersRaw] = useState<Record<string, boolean>>(() => loadSpoilerRec('emuFolders'));
  const [folderOvr, setFolderOvr] = useState<Record<string, boolean>>({}); // v0.71: ручные переключения поверх режима
  const toggleFolderCollapsed = (f: string, v: boolean) => {
    setFolderOvr((s) => ({ ...s, [f]: v }));
    setCollapsedFoldersRaw((s) => { const next = { ...s, [f]: v }; if (spoilerMode === 'remember') saveSpoilerRec('emuFolders', next); return next; });
  };
  /* v0.61: режим показа ромов в папке (по умолчанию СПИСОК) + размер плиток + развёрнутое окно картинок
     v0.62: cropJob — ром и картинка, из которой пользователь вырезает картридж ножницами ✂ */
  const [folderViews, setFolderViews] = useState<Record<string, 'list' | 'pics'>>({});
  const [picsTileSize, setPicsTileSize] = useState(64);
  const [expandFolder, setExpandFolder] = useState<string | null>(null);
  const [cropJob, setCropJob] = useState<{ rom: RomDef; file: File } | null>(null);

  /* ---------- полный экран эмулятора — как в задании в игре ----------
     Кнопка «Во весь экран» рядом с эмулятором разворачивает ТОЛЬКО экран игры,
     выход — Esc (или кнопка «Свернуть» до ухода в полный экран). */
  const [isFs, setIsFs] = useState(false);
  const fsWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const fn = () => setIsFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', fn);
    return () => document.removeEventListener('fullscreenchange', fn);
  }, []);
  const toggleFs = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else {
      fsWrapRef.current?.requestFullscreen().catch(() => toast('Браузер запретил полный экран', 'err'));
    }
  };

  const setEmptyFoldersSaved = (updater: (prev: string[]) => string[]) => {
    setEmptyFolders((prev) => {
      const next = updater(prev);
      saveEmptyRomFolders(next);
      return next;
    });
  };
  const addEmptyRomFolder = (name: string) => setEmptyFoldersSaved((prev) => (prev.includes(name) ? prev : [...prev, name]));
  const removeEmptyRomFolder = (name: string) => setEmptyFoldersSaved((prev) => prev.filter((x) => x !== name));

  const rom = roms.find((r) => r.id === romId) ?? null;
  /* v0.107: смена рома сбрасывает выделение сохранения */
  useEffect(() => { setSelSaveId(null); }, [romId]);
  const isNes = rom?.ext === 'nes';
  // семейство раскладки текущего рома (NES/SEGA/SNES/GBA/PCE/Atari)
  const padFam: PadFamily = padFamilyOf(rom?.ext, rom?.fileName);
  // точное расширение для запуска (у legacy-SEGA добираем из имени файла)
  const realExt = rom ? (rom.ext === 'sega' ? segExt(rom.fileName) : rom.ext) : 'md';
  const romSaves = saves.filter((s) => s.romId === romId).sort((a, b) => a.slot - b.slot);

  /* группировка ромов по папкам (спойлеры, как у тайлов в редакторах);
     ромы без папки показываются отдельным списком «Без папки».
     В списке и пустые папки (созданные кнопкой «+ Папка» и ещё не заполненные) */
  const folderNames = useMemo(
    () => [...new Set([...emptyFolders, ...roms.map((r) => r.folder ?? '').filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'ru')),
    [roms, emptyFolders],
  );
  const looseRoms = useMemo(() => roms.filter((r) => !r.folder), [roms]);
  const romsIn = (folder: string) => roms.filter((r) => r.folder === folder);

  /* v0.159: результаты поиска (null — строка пустая, показываем обычное дерево папок).
     Фильтр по 16 000 названий — это миллисекунды: тяжёлым был DOM, а не поиск;
     результаты всё равно показываются ПОСТРАНИЧНО (первые 100 + «Показать ещё»). */
  const searchResults = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return null;
    const base = searchAll ? roms : roms.filter((r) => (r.folder ?? '') === uploadFolder);
    return base
      .filter((r) => r.name.toLowerCase().includes(q) || r.fileName.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }, [searchQ, searchAll, roms, uploadFolder]);
  /* смена запроса/области сбрасывает страницу поиска, чтобы новая выдача началась с первых 100 */
  const resetSearchPage = () => setFolderLimit((s) => {
    if (!('__search__' in s)) return s;
    const next = { ...s };
    delete next.__search__;
    return next;
  });

  /* Раскладка пользователя → «мост»: клавиша пользователя → клавиша ядра.
     Клавиши ядра читаются из самого EmulatorJS при старте — переназначение не
     трогает внутренние настройки ядра и не может их сломать. */
  const [prefsTick, setPrefsTick] = useState(0);
  useEffect(() => {
    const bump = () => setPrefsTick((x) => x + 1);
    window.addEventListener(PREFS_EVENT, bump);
    return () => window.removeEventListener(PREFS_EVENT, bump);
  }, []);
  const remapSpec = useMemo(() => {
    const p = loadEmuPrefs();
    const spec: { idx: number; key: string }[] = [];
    if (padFam === 'nes') {
      for (const a of PAD_ACTIONS) {
        const idx = NES_TO_RETRO[a];
        if (idx !== undefined && p.keys[a]) spec.push({ idx, key: codeToEjsKey(p.keys[a]) });
      }
    } else {
      const acts = FAMILY_ACTIONS[padFam];
      const keys = p[FAMILY_KEYS_FIELD[padFam]] as Record<string, string>;
      const isCode = FAMILY_KEY_KIND[padFam] === 'code';
      for (const a of acts) {
        const idx = FAMILY_RETRO[padFam][a];
        const k = keys[a] ?? '';
        if (idx !== undefined && k) spec.push({ idx, key: isCode ? codeToEjsKey(k) : k.toLowerCase() });
      }
    }
    return spec;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [padFam, prefsTick, runKey]);

  useEffect(() => {
    const bump = () => forceUi((x) => x + 1);
    window.addEventListener(PREFS_EVENT, bump);
    window.addEventListener('gamepadconnected', bump);
    window.addEventListener('gamepaddisconnected', bump);
    const t = setInterval(bump, 900);
    return () => {
      window.removeEventListener(PREFS_EVENT, bump);
      window.removeEventListener('gamepadconnected', bump);
      window.removeEventListener('gamepaddisconnected', bump);
      clearInterval(t);
    };
  }, []);

  /* загрузка СРАЗУ НЕСКОЛЬКИХ ромов в выбранную папку (select над кнопкой);
     v0.60: folderOverride — имя папки при загрузке ЦЕЛОЙ ПАПКИ кнопкой «Загрузить папку»
     v0.158: запись ЧАНКАМИ по UPLOAD_CHUNK файлов в одной транзакции + прогресс —
     папка из 16 000 файлов раньше делала 32 000 отдельных транзакций и висела часами */
  const onUpload = async (files: FileList | null, folderOverride?: string, dedupeNames = false) => {
    const list = Array.from(files ?? []);
    if (!list.length) return;
    const folder = (folderOverride ?? uploadFolder).trim().slice(0, 24);
    let lastId: string | null = null;
    let loaded = 0, skipped = 0, dupNames = 0;
    // v0.74: дубли по ИМЕНИ ФАЙЛА (без md5 — хаки/мод-версии с другим именем добавляются):
    // при загрузке ПАПКИ ром, чьё имя файла уже есть в базе (в любой папке) или уже
    // попал в эту же загрузку, ПРОПУСКАЕТСЯ — можно скидывать ромы от всех в одну папку
    const existing = dedupeNames ? new Set(roms.map((r) => r.fileName.toLowerCase())) : null;
    const batch = new Set<string>();
    // v0.158: поддерживаемые файлы читаем и складываем в чанки; ArrayBuffer читается
    // ДО транзакции (в транзакции нельзя ждать) — по UPLOAD_CHUNK файлов за раз
    let chunk: IdbPutEntry[] = [];
    const flush = async () => {
      if (chunk.length) { await idbPutMany(chunk); chunk = []; }
    };
    setUpProg({ done: 0, total: list.length });
    try {
      for (const f of list) {
        const ext = (f.name.split('.').pop() ?? '').toLowerCase();
        const romExt = romFileExt(ext);
        if (!romExt) { skipped++; continue; }
        const nameKey = f.name.toLowerCase();
        if (existing && (existing.has(nameKey) || batch.has(nameKey))) { dupNames++; continue; }
        if (existing) batch.add(nameKey);
        const buf = await f.arrayBuffer();
        const r: RomDef = {
          id: uid('rom'), name: f.name.replace(/\.[^.]+$/, ''), fileName: f.name,
          ext: romExt, size: f.size, createdAt: Date.now(),
          ...(folder ? { folder } : {}),
        };
        chunk.push({ store: 'roms', key: r.id, value: r });
        chunk.push({ store: 'blobs', key: `rom-${r.id}`, value: buf });
        lastId = r.id;
        loaded++;
        if (chunk.length >= UPLOAD_CHUNK * 2) {
          await flush();
          setUpProg({ done: loaded + skipped, total: list.length });
        }
      }
      await flush();
    } finally {
      setUpProg(null);
    }
    if (!loaded) { toast('Нет поддерживаемых файлов: .nes · .md/.gen/.bin/.sms/.gg (SEGA) · .sfc/.smc (SNES) · .gb/.gbc (Game Boy) · .gba · .32x (SEGA 32X) · .a26 (Atari 2600) · .pce (PC Engine)', 'err'); return; }
    if (folder) removeEmptyRomFolder(folder); // папка больше не пустая
    await refresh();
    if (lastId) setRomId(lastId);
    setRunning(false);
    sfx.coin();
    const dupNote = dupNames > 0 ? ` · дубликатов пропущено: ${dupNames} (имя файла уже есть)` : '';
    toast(skipped ? `Ромов загружено: ${loaded} → папка «${folder || 'Без папки'}» · пропущено чужих: ${skipped}${dupNote}` : `Ромов загружено: ${loaded}${folder ? ` → папка «${folder}»` : ''}${dupNote}`, 'ok');
  };

  /* v0.60: «ЗАГРУЗИТЬ ПАПКУ» — скрытый input с webkitdirectory выбирает папку на диске;
     имя папки = первый сегмент webkitRelativePath (≤24 символов, fallback «Ромы»),
     папка сама встаёт на панель, спойлер называется как папка на диске */
  const onUploadFolder = async (files: FileList | null) => {
    const list = Array.from(files ?? []);
    if (!list.length) return;
    const raw = ((list[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '').split('/')[0].trim();
    const folder = (raw || 'Ромы').slice(0, 24);
    setUploadFolder(folder);
    await onUpload(files, folder, true); // v0.74: в папке пропускаем дубли по имени файла
  };

  /* v0.65: БАЗА РОМОВ — сохранить ВСЮ базу (ромы + обложки картриджей) одним файлом
     и загрузить её обратно: можно собрать базу на одном устройстве и залить на другое
     БЕЗ загрузки карт/тайлов/фишек (в Опциях «Экспорт библиотеки» возит вообще всё). */
  const baseRef = useRef<HTMLInputElement>(null);
  const doExportBase = async () => {
    try {
      const json = await exportRomBase();
      const n = (JSON.parse(json) as { roms?: unknown[] }).roms?.length ?? 0;
      if (!n) { toast('База ромов пуста — сначала загрузите ромы', 'err'); return; }
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `retropolia-rombase-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      sfx.coin();
      toast(`База ромов выгружена в файл (ромов: ${n}, с обложками)`, 'ok');
    } catch {
      toast('Не удалось выгрузить базу ромов', 'err');
    }
  };
  const doImportBase = async (file: File) => {
    try {
      const text = await file.text();
      const { added, skipped } = await importRomBase(text);
      await refresh();
      sfx.success();
      toast(added ? `База ромов загружена: новых ${added}, уже были ${skipped}` : 'Новых ромов нет — все уже были в базе', 'ok');
    } catch (e) {
      sfx.fail();
      toast(e instanceof Error ? e.message : 'Неверный файл базы ромов', 'err');
    }
  };

  /* создать папку: имя вводится в строке под списком; пустая папка хранится в localStorage */
  const createRomFolder = () => {
    const name = newFolderName.trim().slice(0, 24);
    if (!name) { toast('Введите название папки', 'err'); return; }
    if (folderNames.includes(name)) { toast('Такая папка уже есть', 'err'); return; }
    addEmptyRomFolder(name);
    setUploadFolder(name); // сразу выбрана — можно заливать ромы
    setNewFolderName('');
    setNewFolderOpen(false);
    sfx.coin();
    toast(`Папка «${name}» создана — загрузите в неё ромы`, 'ok');
  };

  /* ---------- v0.161: РОМЫ С ЯНДЕКС ДИСКА (спойлер внизу панели «Ромы») ----------
     Ссылка на публичную папку (ромы + обложки «имя рома.jpg» + spisok.txt).
     Скан — список из spisok.txt (один запрос) или автоскан API-листингом;
     клик по рому — скачивание с прогрессом, ром становится ОБЫЧНЫМ ромом
     библиотеки (папка «Яндекс Диск»), повторные запуски — без скачивания. */
  const [yaOpen, setYaOpen] = useState(false);
  const [yaLinkIn, setYaLinkIn] = useState(() => localStorage.getItem(YA_ROMS_LINK_KEY) ?? '');
  const [yaList, setYaList] = useState<YaRomEntry[] | null>(null);
  const [yaFolder, setYaFolder] = useState<string | null>(null); // v0.162: настоящее имя папки («test roms»)
  const [yaBusy, setYaBusy] = useState('');
  const [yaPage, setYaPage] = useState(ROM_PAGE);
  const [yaCovers, setYaCovers] = useState<Record<string, string>>({});
  /* строка 🔍 фильтрует и яндекс-список тоже */
  const yaFiltered = useMemo(() => {
    if (!yaList) return null;
    const q = searchQ.trim().toLowerCase();
    if (!q) return yaList;
    return yaList.filter((e) => e.name.toLowerCase().includes(q));
  }, [yaList, searchQ]);
  const yaScan = async (force: boolean) => {
    const link = yaLinkIn.trim();
    if (!/^https:\/\/disk\.yandex\.ru\//.test(link)) {
      sfx.fail();
      toast('Это не похоже на публичную ссылку Яндекс Диска (https://disk.yandex.ru/d/…)', 'err');
      return;
    }
    localStorage.setItem(YA_ROMS_LINK_KEY, link);
    setYaList(null);
    setYaFolder(null);
    setYaBusy(force ? 'пересканирую папку…' : 'сканирую папку…');
    try {
      const { entries: list, folderName } = await scanYandexRoms(link, (n) => setYaBusy(n));
      setYaList(list);
      setYaFolder(folderName);
      setYaPage(ROM_PAGE);
      setYaBusy(folderName
        ? `папка «${folderName}» — ромов: ${list.length}`
        : list.length ? `ромов в папке: ${list.length}` : 'папка просканирована — ромов не нашлось (проверьте расширения и spisok.txt)');
      // v0.162: ромы, скачанные с этой папки раньше (лежали в «Яндекс Диск»), переезжают в папку с настоящим именем
      if (folderName) {
        const moved = await adoptYandexFolderName(link, folderName);
        if (moved > 0) toast(`Ромы этой папки в библиотеке теперь лежат в «${yaLibFolderOf(link, folderName)}»`, 'ok');
      }
      if (list.length) sfx.coin(); else sfx.fail();
    } catch {
      setYaList(null);
      setYaFolder(null);
      setYaBusy('');
      sfx.fail();
      toast('Не удалось просканировать папку — проверьте ссылку (папка должна быть публичной)', 'err');
    }
  };
  const yaPlay = async (e: YaRomEntry) => {
    const link = yaLinkIn.trim() || localStorage.getItem(YA_ROMS_LINK_KEY) || '';
    const fileName = e.name.split('/').pop() || e.name;
    const local = findLocalRomByFile(useApp.getState().roms, fileName);
    if (local) {
      const data = await getRomData(local.id);
      if (data) {
        setRomId(local.id);
        setRunning(false);
        await refresh();
        sfx.start();
        toast(`«${local.name}» уже в библиотеке — запускаю без скачивания`, 'ok');
        void launch();
        return;
      }
    }
    if (!link) { setYaBusy('вставьте ссылку на папку'); return; }
    try {
      setYaBusy(`качаю «${fileName}»…`);
      const href = await yandexResolveHref(link, e.path.replace(/^\//, ''));
      if (!href) throw new Error('нет ссылки');
      const buf = await fetchYandexBuf(href, (got, total) => {
        const part = total > 0 ? `${Math.min(99, Math.floor((got * 100) / total))}%` : `${(got / 1048576).toFixed(1)} МБ`;
        setYaBusy(`качаю «${fileName}» — ${part}`);
      });
      setYaBusy('обложка…');
      const cover = yaCovers[e.name] ?? (await fetchYandexCover(link, e));
      setYaBusy('добавляю в библиотеку…');
      const { romId: nid } = await saveYandexRomAsLocal({ buf, fileName, link, cover, roms: useApp.getState().roms, folderName: yaFolder });
      if (cover) setYaCovers((m) => ({ ...m, [e.name]: cover }));
      await refresh();
      setYaBusy('');
      sfx.success();
      toast(`Ром скачан и добавлен в библиотеку — папка «${yaFolder ?? 'Яндекс Диск'}»`, 'ok');
      setRomId(nid);
      setRunning(false);
      void launch();
    } catch {
      setYaBusy('');
      sfx.fail();
      toast('Не получилось скачать ром с Яндекс Диска — попробуйте ещё раз', 'err');
    }
  };

  const launch = async (state?: unknown, pausedAfter?: boolean) => {
    if (!romId) return;
    const buf = await getRomData(romId);
    if (!buf) { toast('Данные рома не найдены — загрузите файл заново', 'err'); return; }
    setRomBuf(buf);
    setRunState(state);
    setRunning(true);
    setEmuPaused(!!pausedAfter); // v0.186: новый запуск стартует НЕ на паузе; v0.187: загрузка сохранения с опцией — СРАЗУ на паузе
    launchedRomRef.current = romId;
    setRunKey((k) => k + 1);
    sfx.start();
  };

  // Загрузка сохранения: перезапуск ядра с применением состояния через
  // документированный EJS_loadStateURL (NES и SEGA — единый путь). Ядро при этом
  // берётся из кэша браузера, поэтому перезапуск быстрый и без повторного скачивания.
  // v0.166: состояние достаётся из базы ПОЛНОЙ записью (в ОЗУ оно больше не живёт).
  const loadSave = async (s: SaveDef) => {
    const full = (await idbGet<SaveDef>('saves', s.id)) ?? s;
    if (full.state === undefined || full.state === null) {
      sfx.fail();
      toast('В этом сохранении не нашлось состояния — возможно, оно повреждено. Запишите его заново', 'err');
      return;
    }
    if (rom && running && ejsApiRef.current) {
      ejsApiRef.current.loadSaveReliable(full.state as string);
      setRunState(full.state);
      // v0.187: опция «Пауза при загрузке сохранения» — ядро пересобирается с состоянием
      // и сразу встаёт на паузу (проп paused запечётся в новый iframe и применится после старта)
      if (pauseOnSaveLoad) setEmuPaused(true);
      sfx.coin();
      toast(`Загружаю сохранение (слот ${s.slot})…${pauseOnSaveLoad ? ' Эмулятор на паузе.' : ''}`, 'ok');
      return;
    }
    void launch(full.state, pauseOnSaveLoad);
  };

  /* ---------- v0.107: БЫСТРАЯ ЗАГРУЗКА ВЫДЕЛЕННОГО СОХРАНЕНИЯ ----------
     Клик по сохранению — выделить (обводка); кнопка «⚡ Быстрая загрузка» и
     глобальная клавиша/джой (Управление, по умолчанию F6) грузят его мгновенно —
     без прокрутки к нужной карточке. */
  const selSave = romSaves.find((x) => x.id === selSaveId) ?? null;
  const quickKeyLbl = quickKeyLabelOf(loadEmuPrefs()); // v0.107: подпись клавиши быстрой загрузки
  const quickLoadFire = () => {
    if (selSave) { void loadSave(selSave); return; }
    toast(rom ? (romSaves.length ? 'Сначала выделите сохранение — кликните по нему в списке' : 'У рома пока нет сохранений — запустите ром и запишите первое') : 'Сначала выберите ром', 'err');
  };
  useQuickLoad(quickLoadFire);

  /* ---------- v0.171: БЫСТРОЕ СОХРАНЕНИЕ ВЫДЕЛЕННОГО СОХРАНЕНИЯ ----------
   Парная к быстрой загрузке: перезаписывает ВЫДЕЛЕННОЕ кликом сохранение ТЕКУЩИМ
   состоянием игры (клавиша/джой из «Управления», по умолчанию F5 / R3).
   Ничего не выделено — подсказываем. Имя/вид/слот сохранения не меняются. */
  const quickSaveFire = () => {
    void (async () => {
      if (!rom || !running || !ejsApiRef.current) { toast(!rom ? 'Сначала выберите ром' : !running ? 'Сначала запустите ром' : 'Эмулятор не готов', 'err'); return; }
      if (!selSave) { toast(romSaves.length ? 'Сначала выделите сохранение — кликните по нему в списке (оно перезапишется)' : 'У рома пока нет сохранений — запустите ром и запишите первое', 'err'); return; }
      const stv = (await ejsApiRef.current.snapshot()) ?? null;
      if (!stv) { toast('Эмулятор ещё не готов — дайте игре запуститься и попробуйте снова', 'err'); return; }
      const full = await idbGet<SaveDef>('saves', selSave.id);
      if (!full) { toast('Сохранение не нашлось в базе', 'err'); return; }
      await idbPut('saves', selSave.id, { ...full, state: stv, stateSize: typeof stv === 'string' ? stv.length : undefined, createdAt: Date.now() });
      await refresh();
      sfx.success();
      toast(`⚡ Сохранено в «${selSave.name}» (слот ${selSave.slot}) — «Быстрая загрузка» теперь вернёт сюда`, 'ok');
    })();
  };
  useQuickSave(quickSaveFire);

  /* ---------- v0.183: АВТОМАТИКА МЫШИ С ДЖОЙСТИКА В РЕДАКТОРЕ СОХРАНЕНИЙ ----------
     Ром ЗАПУСТИЛСЯ (running=true) — мышь выключается сама (R1/R2 свободны для
     игры, курсор не мешает); остановил/закрыл игру (running=false) — включается
     обратно, если выключали её МЫ (автоматикой). Ручной тумблер (F7/L3) старше:
     включил сам во время игры — при закрытии ничего не трогаем (autoOffByUs).
     Открылся экран (кнопки библиотеки нажимаются с джоя) — мышь включена.
     Галочки padMouseAutoTask/padMouseEnabled проверяются внутри функций. */
  useEffect(() => { padMouseAutoShow(); return () => padMouseAutoRestore(); }, []);
  useEffect(() => {
    if (running) padMouseAutoHide();
    else padMouseAutoRestore();
  }, [running]);
  const padMouseOff = usePadMouseOff();

  // Сброс: перезапуск ядра с начала (без состояния).
  const resetEmu = () => {
    if (rom && running && ejsApiRef.current) {
      ejsApiRef.current.loadSaveReliable(null);
      setRunState(undefined);
      setEmuPaused(false); // v0.186: сброс снимает паузу — новая игра начинается живой
      sfx.click();
      return;
    }
    void launch();
  };

  /* ---------- v0.178: ZIP ДЛЯ ОБЛАЧНОЙ БАЗЫ СОХРАНЕНИЙ ----------
     v0.179: кнопка переехала ВВЕРХ панели «Сохранения», к быстрым кнопкам
     (заказчик: «кнопку сохранить все для базы надо переместить чуть вверх к
     другим кнопкам быстрой загрузке, быстрое сохранение рядом — что было
     красивее»). Собирает ВСЕ сохранения рома (включая частные — заказчик:
     «пускай будут частные сохранения тоже, не исключай их») в ZIP с готовым
     расположением папок базы: у КАЖДОГО сохранения СВОЯ папка ПО ЕГО ИМЕНИ
     (saves/Ром/Имя сохранения/… — БЕЗ НИКА, заказчик: «надо ник убрать, а то
     будут множиться разные сохранения»). v0.180: НИКА НЕТ ВООБЩЕ (заказчик:
     «надо удалить всетаки ник игрока, когда игрок будет сохранять свою базу.
     Что бы даже ник игрока не записывался у меня на сайте») — ни в имени ZIP
     («Ром.zip»), ни в карточках (author убран). Создателю остаётся ОДНО:
     передать файл владельцу проекта — тот кладёт его в репозиторий базы,
     и сохранения видны всем в блоке «☁ В базе сохранений». */
  const [exportingDb, setExportingDb] = useState(false);
  /* v0.184: «⬇ ИМПОРТИРОВАТЬ ВСЕ» переехала в ряд быстрых кнопок. CloudSavesBlock отдаёт
     ref (grabAll) и живое состояние { сколько сохранений в базе, осталось при массовом импорте }.
     Функциональный апдейт возвращает ПРЕЖНИЙ объект, если ничего не изменилось, — иначе
     inline-колбэк onState в ребёнке устраивал бы бесконечный цикл ререндеров. */
  const cloudAllRef = useRef<CloudSavesApi | null>(null);
  const [cloudAll, setCloudAll] = useState<{ count: number; busyLeft: number | null }>({ count: 0, busyLeft: null });
  const onCloudState = useRef((st: { count: number; busyLeft: number | null }) => {
    setCloudAll((prev) => (prev.count === st.count && prev.busyLeft === st.busyLeft ? prev : st));
  }).current;
  const importAllFire = () => {
    setCloudAll((st) => ({ ...st, busyLeft: st.count })); // сразу нажатая: «осталось N» — первым же прогрессом уточнится
    cloudAllRef.current?.grabAll((left) => setCloudAll((st) => ({ ...st, busyLeft: left })));
  };
  const exportSaveDbZip = () => {
    void (async () => {
      if (!rom) { toast('Сначала выберите ром', 'err'); return; }
      if (!romSaves.length) { toast('Выгружать нечего: у рома нет ни одного сохранения', 'err'); return; }
      setExportingDb(true);
      try {
        const res = await buildSaveDbZip(rom, romSaves);
        sfx.success();
        toast(`📦 ZIP готов: «${res.fileName}» — сохранений в нём: ${res.count}. Передайте файл владельцу проекта`, 'ok');
      } catch {
        sfx.fail();
        toast('Не получилось собрать ZIP — попробуйте ещё раз', 'err');
      }
      setExportingDb(false);
    })();
  };

  /* v0.180: кнопка импорта чужого SRAM (батарейный файл) УДАЛЕНА вместе со всей
     механикой v0.179 (заказчик: «давай удалим загрузку .srm/.sav — оно будет отвлекать
     игрока… буду делать базу сам»). База наполняется ТОЛЬКО нашими сохранениями:
     игрок записывает места нашими кнопками → кнопка «📦 Сохранить все для базы (ZIP)». */

  const createSave = async (kind: SaveKind) => {
    if (!rom) return;
    const st = (await ejsApiRef.current?.snapshot()) ?? null;
    if (!st) { toast('Эмулятор ещё не готов — дайте игре запуститься и попробуйте снова', 'err'); return; }
    const nextNum = (k: SaveKind) => {
      const nums = romSaves.filter((s) => saveKindOf(s) === k).map(saveKindNum);
      return nums.length ? Math.max(...nums) + 1 : 1;
    };
    const slot = romSaves.length ? Math.max(...romSaves.map((s) => s.slot)) + 1 : 1;
    /* «Моё задание» — единственное сохранение этого вида на ром: перезаписывается */
    if (kind === 'mytask') {
      const ex = romSaves.find((s) => saveKindOf(s) === 'mytask');
      const sv: SaveDef = ex
        ? { ...ex, state: st, stateSize: typeof st === 'string' ? st.length : undefined, createdAt: Date.now() }
        : { id: uid('save'), romId: rom.id, slot, name: 'Моё задание', kind: 'mytask', state: st, stateSize: typeof st === 'string' ? st.length : undefined, createdAt: Date.now() };
      await idbPut('saves', sv.id, sv);
      await refresh();
      sfx.success();
      toast(ex ? '«Моё задание» перезаписано (оно одно на игру)' : '«Моё задание» записано (одно на игру — при повторе перезапишется)', 'ok');
      return;
    }
    const name = kind === 'level' ? `Уровень ${nextNum('level')}` : kind === 'boss' ? `Босс ${nextNum('boss')}` : `Назови меня ${nextNum('private')}`;
    const sv: SaveDef = { id: uid('save'), romId: rom.id, slot, name, kind, state: st, stateSize: typeof st === 'string' ? st.length : undefined, createdAt: Date.now() };
    await idbPut('saves', sv.id, sv);
    await refresh();
    sfx.success();
    toast(`Сохранено: «${name}»${kind === 'private' ? ' — переименуйте его кнопкой ✏ в списке ниже' : ''}`, 'ok');
  };

  /* переименование ЧАСТНОГО сохранения («Назови меня N» → любое имя создателя) */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const doRename = async (s: SaveDef) => {
    const name = renameVal.trim().slice(0, 40);
    setRenamingId(null);
    if (!name || name === s.name) return;
    /* v0.166: переименование поверх ПОЛНОЙ записи из базы — лёгкая копия из ОЗУ не имеет state,
       и запись её целиком стёрла бы состояние сохранения */
    const full = await idbGet<SaveDef>('saves', s.id);
    if (full) { await idbPut('saves', s.id, { ...full, name }); await refresh(); }
    sfx.coin();
    toast(`Сохранение переименовано: «${name}»`, 'ok');
  };

  const delRom = async (r: RomDef) => {
    // для Ctrl+Z: запоминаем ром, его данные и сохранения ДО удаления
    // v0.166: сохранения запоминаются ПОЛНЫМИ записями из базы (в ОЗУ — без state)
    const linked = (await Promise.all(saves.filter((s) => s.romId === r.id).map((s) => idbGet<SaveDef>('saves', s.id)))).filter((s): s is SaveDef => !!s);
    const blob = await getRomData(r.id);
    rememberDeleted({
      label: `ром «${r.name}»${linked.length ? ` и его сохранения (${linked.length})` : ''}`,
      restore: async () => {
        await idbPut('roms', r.id, { ...r });
        if (blob) await idbPut('blobs', `rom-${r.id}`, blob);
        for (const s of linked) await idbPut('saves', s.id, { ...s });
        await refresh();
      },
    });
    await Promise.all(linked.map((s) => idbDel('saves', s.id)));
    await idbDel('roms', r.id);
    await idbDel('blobs', `rom-${r.id}`);
    if (romId === r.id) { setRomId(null); setRunning(false); }
    await refresh();
    toast(`Ром «${r.name}» и его сохранения удалены`, 'err');
  };

  /* удалить папку ромов: ромы + их данные + сохранения;
     v0.158: маленькая папка (≤ UNDO_ROMS_LIMIT) — как раньше, с полным Ctrl+Z;
     БОЛЬШАЯ папка (16 000 ромов) раньше читала ВСЕ ромы в память для отмены и
     удаляла по одной записи — вкладка зависала намертво. Теперь большие папки
     удаляются ОДНОЙ транзакцией без чтения данных (Ctrl+Z честно недоступен) */
  const delRomFolder = async (folder: string) => {
    const inF = roms.filter((r) => r.folder === folder);
    if (!inF.length) {
      rememberDeleted({
        label: `пустую папку «${folder}»`,
        restore: async () => { addEmptyRomFolder(folder); await refresh(); },
      });
      removeEmptyRomFolder(folder);
      if (uploadFolder === folder) setUploadFolder('');
      sfx.fail();
      toast(`Пустая папка «${folder}» убрана`, 'err');
      return;
    }
    if (inF.length > UNDO_ROMS_LIMIT) {
      // большая папка: удаление без запоминания для Ctrl+Z (не читаем данные в память)
      const saveKeys = saves.filter((s) => inF.some((r) => r.id === s.romId)).map((s) => s.id);
      await idbDelMany('saves', saveKeys);
      await idbDelMany('roms', inF.map((r) => r.id));
      await idbDelMany('blobs', inF.map((r) => `rom-${r.id}`));
      if (romId && inF.some((r) => r.id === romId)) { setRomId(null); setRunning(false); }
      removeEmptyRomFolder(folder);
      if (uploadFolder === folder) setUploadFolder('');
      await refresh();
      toast(`Папка «${folder}» удалена (ромов: ${inF.length}) — большая папка удаляется без Ctrl+Z`, 'err');
      return;
    }
    const items: { rom: RomDef; blob: ArrayBuffer | null; saves: SaveDef[] }[] = [];
    for (const r of inF) {
      /* v0.166: для Ctrl+Z сохранения читаются ПОЛНЫМИ записями из базы */
      const fullSaves = (await Promise.all(saves.filter((s) => s.romId === r.id).map((s) => idbGet<SaveDef>('saves', s.id)))).filter((s): s is SaveDef => !!s);
      items.push({ rom: r, blob: await getRomData(r.id), saves: fullSaves });
    }
    rememberDeleted({
      label: `папку ромов «${folder}» (${inF.length})`,
      restore: async () => {
        for (const it of items) {
          await idbPut('roms', it.rom.id, { ...it.rom });
          if (it.blob) await idbPut('blobs', `rom-${it.rom.id}`, it.blob);
          for (const s of it.saves) await idbPut('saves', s.id, { ...s });
        }
        await refresh();
      },
    });
    for (const it of items) {
      await Promise.all(it.saves.map((s) => idbDel('saves', s.id)));
      await idbDel('roms', it.rom.id);
      await idbDel('blobs', `rom-${it.rom.id}`);
    }
    if (romId && inF.some((r) => r.id === romId)) { setRomId(null); setRunning(false); }
    removeEmptyRomFolder(folder);
    if (uploadFolder === folder) setUploadFolder('');
    await refresh();
    toast(`Папка «${folder}» удалена (ромов: ${inF.length})`, 'err');
  };

  /* v0.61: обложка картриджа — загрузить/заменить/убрать (хранится вместе с ромом)
     v0.62: applyCover — общая запись для 📷 (готовая картинка) и ✂ (вырезание);
     обложка сохраняется КАК ЕСТЬ — размер и соотношение сторон не искажаются,
     показывается целиком (contain), без обрезки и сплющивания
     v0.63: «убрать обложку» — по тем же правилам, что удаление тайлов в редакторе
     карт: режим из Опций (у кнопки ✕) + запоминание для Ctrl+Z (вернёт обложку) */
  const applyCover = async (r: RomDef, cover: string) => {
    await storeRomCover(r, cover);
    await refresh();
    sfx.coin();
    toast(`Обложка картриджа обновлена: «${r.name}»`, 'ok');
  };
  const setCover = async (r: RomDef, file: File | null) => {
    if (!file) return;
    try {
      await applyCover(r, await fileToCover(file));
    } catch {
      toast('Не удалось прочитать картинку — попробуйте другой файл', 'err');
    }
  };
  const clearCover = async (r: RomDef) => {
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

  const delSave = async (s: SaveDef) => {
    /* v0.166: в Ctrl+Z уходит ПОЛНАЯ запись из базы (с состоянием) */
    const full = await idbGet<SaveDef>('saves', s.id);
    if (full) {
      rememberDeleted({
        label: `сохранение «${s.name}» (слот ${s.slot})`,
        restore: async () => {
          await idbPut('saves', full.id, full);
          await refresh();
        },
      });
    }
    await idbDel('saves', s.id);
    await refresh();
    sfx.fail();
    toast(`Сохранение (слот ${s.slot}) удалено`, 'err');
  };

  /* v0.62: «УДАЛИТЬ ВСЕ СОХРАНЕНИЯ» — одним махом стирает ВСЕ сохранения ТЕКУЩЕГО
     рома (кнопка в панели «Сохранения», где они загружаются); подчиняется режиму
     удаления из Опций (подтверждение/удержание), а Ctrl+Z возвращает ВСЕ слоты разом */
  const delAllSaves = async () => {
    if (!rom || !romSaves.length) return;
    /* v0.166: в Ctrl+Z уходят ПОЛНЫЕ записи из базы (с состояниями) */
    const list = (await Promise.all(romSaves.map((s) => idbGet<SaveDef>('saves', s.id)))).filter((s): s is SaveDef => !!s);
    if (!list.length) return;
    rememberDeleted({
      label: `все сохранения рома «${rom.name}» (${list.length})`,
      restore: async () => {
        for (const s of list) await idbPut('saves', s.id, s);
        await refresh();
      },
    });
    await Promise.all(list.map((s) => idbDel('saves', s.id)));
    await refresh();
    sfx.fail();
    toast(`Удалены все сохранения рома «${rom.name}» (${list.length})`, 'err');
  };

  /* строка рома в левой панели (в папке-спойлере или без папки);
     v0.61: вместо плоской надписи платформы — КАРТРИДЖ в форме и цвете своей
     платформы (или загруженная обложка) + кнопка 📷 загрузки обложки */
  const romRow = (r: RomDef) => (
    <div key={r.id} className={`border-2 px-3 py-2 transition-colors ${romId === r.id ? 'border-coral bg-coral/10' : 'border-edge bg-panel hover:border-edge2'}`}>
      <button className="w-full text-left cursor-pointer" onClick={() => { setRomId(r.id); setRunning(false); sfx.hover(); }}>
        <div className="flex items-center gap-2">
          <CartridgeBadge rom={r} h={20} />
          <span className="font-display text-[12px] uppercase text-paper truncate">{r.name}</span>
        </div>
        <div className="tick-label text-faint mt-1">{cartLabelOf(r)} · {fmtSize(r.size)} · сохранений: {saves.filter((s) => s.romId === r.id).length}</div>
      </button>
      <div className="flex items-center justify-between mt-1.5">
        <span className="tick-label text-faint truncate">{r.fileName}</span>
        <span className="flex items-center gap-2 shrink-0">
          <CoverPickBtn onPick={(file) => void setCover(r, file)} title={r.cover ? 'Заменить обложку картриджа' : 'Загрузить обложку картриджа (готовая картинка)'} className="text-[11px] leading-none text-faint" />
          <CoverCropBtn onPick={(file) => setCropJob({ rom: r, file })} title="✂ Вырезать картридж из картинки — вырезатель тайлов, как в редакторе карт" className="text-[11px] leading-none text-faint" />
          {r.cover && (
            <CoverRemoveBtn romName={r.name} onRemove={() => void clearCover(r)} className="text-[10px] leading-none text-faint hover:text-coral cursor-pointer" />
          )}
          <HoldDeleteButton
            onFire={() => void delRom(r)}
            label={`ром «${r.name}»`}
            ariaLabel="Удалить ром"
            title="Удалить ром"
            className="text-faint hover:text-coral cursor-pointer"
          >{Ic.trash(14)}</HoldDeleteButton>
        </span>
      </div>
    </div>
  );

  /* v0.158: кнопка «Показать ещё» внизу постраничного списка (папка или «Без папки») */
  const moreBtn = (rest: number, key: string) => rest > 0 ? (
    <button
      type="button"
      onClick={() => { setFolderLimit((s) => ({ ...s, [key]: (s[key] ?? ROM_PAGE) + ROM_STEP })); sfx.click(); }}
      className="w-full text-center font-display text-[10px] uppercase tracking-wide text-faint hover:text-gold cursor-pointer border-2 border-edge hover:border-edge2 bg-panel px-2 py-1.5"
      title={`Показать следующие ромы (в папке ещё ${rest})`}
    >
      Показать ещё {Math.min(ROM_STEP, rest)} · осталось {rest}
    </button>
  ) : null;

  const prefs = loadEmuPrefs();
  const pads = listGamepads();

  return (
    <div className="h-full crt-grid-bg overflow-y-auto">
      <div className="max-w-6xl mx-auto px-6 py-8">
        <div className="flex items-center gap-4 mb-2 flex-wrap">
          <GhostBtn onClick={() => setScreen('menu')}>{Ic.back(14)} Меню</GhostBtn>
          <h1 className="font-display text-2xl uppercase tracking-wider text-coral flex items-center gap-3">
            <span className="text-coral">{Ic.chip(22)}</span> Запуск эмулятора
          </h1>
          <PxBtn color="coral" className="ml-auto" disabled={!!upProg} onClick={() => fileRef.current?.click()}>{Ic.upload(15)} Загрузить ромы</PxBtn>
          <PxBtn color="coral" disabled={!!upProg} onClick={() => dirRef.current?.click()}>{Ic.folder(15)} Загрузить папку</PxBtn>
          {/* v0.65: база ромов одним файлом (ромы + обложки) — сохранить/загрузить */}
          <GhostBtn disabled={!!upProg} onClick={() => void doExportBase()} title="Сохранить ВСЮ базу ромов одним файлом (ромы + обложки картриджей)">{Ic.download(14)} Сохранить базу</GhostBtn>
          <GhostBtn disabled={!!upProg} onClick={() => baseRef.current?.click()} title="Загрузить базу ромов из файла (ромы + обложки; уже существующие не дублируются)">{Ic.upload(14)} Загрузить базу</GhostBtn>
          <input ref={baseRef} type="file" accept=".json,application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImportBase(f); e.target.value = ''; }} />
          <input ref={fileRef} type="file" accept=".nes,.md,.gen,.bin,.sms,.gg,.sfc,.smc,.fig,.gb,.gbc,.gba,.32x,.a26,.pce" multiple className="hidden" onChange={(e) => { void onUpload(e.target.files); e.target.value = ''; }} />
          <input ref={dirRef} type="file" multiple className="hidden" {...({ webkitdirectory: 'true', directory: 'true' } as Record<string, string>)} onChange={(e) => { void onUploadFolder(e.target.files); e.target.value = ''; }} />
        </div>
        <p className="text-[13px] text-dim mb-6 max-w-3xl">
          Тестовый стенд: гоняйте ромы (<P>NES</P>, <P>SEGA Mega Drive</P> / <P>Master System</P> / <P>GAME GEAR</P>, <P>SNES</P>, <P>Game Boy/Color</P>, <P>GBA</P>, <P>SEGA 32X</P>, <P>Atari 2600</P>, <P>PC Engine</P>) — в том числе ромы .gg, они играют в родных пропорциях 160×144. Проходите до нужного места и записывайте состояние одной из ЧЕТЫРЁХ кнопок:
          <span className="text-gold font-display uppercase"> «Сохранить уровень»</span> (Уровень 1, 2, …),
          <span className="text-coral font-display uppercase"> «Сохранить босса»</span> (Босс 1, 2, …),
          <span className="text-teal font-display uppercase"> «Сохранить моё задание»</span> (одно на игру, перезаписывается) и
          <span className="text-sky font-display uppercase"> «Частное сохранение»</span> («Назови меня N» — переименовывается ✏).
          В игре после захвата ячейки выбираются уровни/боссы/моё задание; частные — только в редакторе заданий.
          Ромы раскладываются по папкам-спойлерам (как тайлы): создайте папку кнопкой «+ Папка», выберите её в списке и загрузите сразу пачку файлов.
          Строка 🔍 ищет ром ПО НАЗВАНИЮ (и по имени файла) — «всюду» по всем папкам сразу или только в выбранной; у найденного рома бейдж «📁 папка», ✕ сбрасывает поиск.
          Каждому рому можно дать ОБЛОЖКУ КАРТРИДЖА: 📷 — готовая картинка (размер и пропорции читаются из файла), ✂ — вырезать картридж из картинки ТОЧНО ТАК ЖЕ, как тайлы в редакторе карт: фон АВТО/палитра/пипетка, допуск, мин. размер, склейка частей — клик по вырезанному тайлу ставит его обложкой (пропорции честные, прозрачный фон остаётся прозрачным). В режиме КАРТИНОК (кнопка 🖼 на папке) ромы показываются фотографиями реальных картриджей, а кнопка ⛶ разворачивает большой список картинок в отдельном окне.
          Удаление папок, ромов, сохранений и УБИРАНИЕ ОБЛОЖЕК (✕) подчиняются режиму из «Опций», а Ctrl+Z вернёт последнее удалённое.
          ПЕРЕИМЕНОВАНИЕ (✏) — у ЛЮБОГО сохранения: добавьте к «Уровню N»/«Боссу N» свои слова-пометки («Уровень 2 — башня») — в игре сразу видно, какой это уровень, даже если уровни выбираются в произвольном порядке.
          ⚡ БЫСТРАЯ ЗАГРУЗКА: кликните по сохранению в списке — оно выделится обводкой; кнопка «⚡ Быстрая загрузка» (и назначенная в «Управлении» клавиша/джой, по умолчанию F6) грузит его мгновенно, даже когда играет эмулятор.
          БАЗА РОМОВ: кнопка «Сохранить базу» выгружает ВСЕ ромы одним файлом — вместе с обложками картриджей; «Загрузить базу» заливает такой файл целиком (уже существующие ромы не дублируются) — можно собрать базу на одном устройстве и перенести на другое без загрузки всего остального.
          {' '}CODESEARCH: запустите ром и нажмите CodeSearch — поиск по памяти игры в стиле ArtMoney: найдите адрес жизней/оружия/счётчика и соберите КОД УСЛОВИЯ для задания (вставляется в редакторе заданий — тогда задание зачтётся само, без «на доверии»).
        </p>

        {/* v0.158: прогресс загрузки большой пачки — видно, что вкладка жива и сколько осталось */}
        {upProg && (
          <div className="mb-4 pixel-panel pixel-corners px-4 py-3 max-w-3xl">
            <div className="font-display text-[11px] uppercase text-gold">
              Загрузка ромов: {upProg.done.toLocaleString('ru-RU')} из {upProg.total.toLocaleString('ru-RU')} ({Math.round((upProg.done / Math.max(1, upProg.total)) * 100)}%)
            </div>
            <div className="mt-2 h-2 bg-[rgba(255,255,255,0.08)] relative overflow-hidden">
              <div className="absolute left-0 top-0 h-full bg-gold" style={{ width: `${Math.round((upProg.done / Math.max(1, upProg.total)) * 100)}%` }} />
            </div>
            <div className="tick-label text-faint mt-1.5">не закрывайте вкладку до конца — запись идёт пачками, это быстрее прежнего</div>
          </div>
        )}

        <div className="grid lg:grid-cols-[300px_1fr] gap-5">
          <Panel title={`Ромы · ${roms.length}`} icon={Ic.cart(16)} accent="var(--color-coral)">
            <div className="p-2.5 space-y-1.5 max-h-[460px] overflow-y-auto">
              {/* папка для загрузки + создание новой */}
              <div className="flex items-center gap-1">
                <select
                  className="field-in flex-1 min-w-0 px-2 py-1.5 text-[11px] cursor-pointer"
                  value={uploadFolder}
                  onChange={(e) => setUploadFolder(e.target.value)}
                  title="Папка, в которую попадут загружаемые ромы"
                >
                  <option value="">Без папки</option>
                  {folderNames.map((f) => <option key={f} value={f}>📁 {f}</option>)}
                </select>
                <GhostBtn small className="shrink-0" onClick={() => { setNewFolderOpen((o) => !o); sfx.click(); }} title="Создать новую папку">{Ic.plus(11)} Папка</GhostBtn>
              </div>
              {newFolderOpen && (
                <div className="flex items-center gap-1">
                  <input
                    className="field-in flex-1 min-w-0 px-2 py-1.5 text-[11px]"
                    placeholder="Название новой папки"
                    maxLength={24}
                    autoFocus
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') createRomFolder(); if (e.key === 'Escape') setNewFolderOpen(false); }}
                  />
                  <PxBtn color="teal" small onClick={createRomFolder}>OK</PxBtn>
                </div>
              )}

              {/* v0.159: строка поиска рома — «всюду» или только в выбранной папке */}
              <div className="flex items-center gap-1">
                <input
                  className="field-in flex-1 min-w-0 px-2 py-1.5 text-[11px]"
                  placeholder="🔍 Поиск рома по названию…"
                  value={searchQ}
                  onChange={(e) => { setSearchQ(e.target.value); resetSearchPage(); }}
                  onKeyDown={(e) => { if (e.key === 'Escape') { setSearchQ(''); resetSearchPage(); } }}
                  title="Ищет по названию рома и по имени файла — во ВСЕХ папках сразу или только в выбранной (кнопка справа). Esc — очистить."
                />
                {searchQ && (
                  <button type="button" onClick={() => { setSearchQ(''); resetSearchPage(); sfx.click(); }} className="text-faint hover:text-coral cursor-pointer shrink-0 px-0.5 text-[12px] leading-none" title="Сбросить поиск">✕</button>
                )}
                <button
                  type="button"
                  onClick={() => { setSearchAll((v) => !v); resetSearchPage(); sfx.click(); }}
                  className={`shrink-0 font-display text-[9px] uppercase tracking-wide px-1.5 py-1 border-2 cursor-pointer max-w-[120px] truncate ${searchAll ? 'border-gold text-gold' : 'border-edge text-faint hover:text-dim'}`}
                  title="Область поиска: ВСЕ папки сразу или ТОЛЬКО папка, выбранная в списке выше"
                >
                  {searchAll ? 'всюду' : `📁 ${uploadFolder || 'без папки'}`}
                </button>
              </div>

              {/* v0.159: результаты поиска — вместо дерева папок, пока строка не пустая */}
              {searchResults && (
                <div>
                  <div className="tick-label text-faint mb-1 px-1">
                    {searchResults.length > 0
                      ? `найдено: ${searchResults.length}${searchAll ? ' · во всех папках' : uploadFolder ? ` · в папке «${uploadFolder}»` : ' · без папки'}`
                      : `ничего не найдено${searchAll ? '' : ' — жмите «всюду» и ищите во всех папках'}`}
                  </div>
                  <div className="space-y-1.5">
                    {searchResults.slice(0, folderLimit.__search__ ?? ROM_PAGE).map((r) => (
                      <div key={r.id}>
                        {searchAll && (
                          <div className="tick-label text-faint mb-0.5 px-0.5 truncate" title={r.folder ? `Ром лежит в папке «${r.folder}»` : 'Ром без папки'}>📁 {r.folder || 'Без папки'}</div>
                        )}
                        {romRow(r)}
                      </div>
                    ))}
                    {moreBtn(searchResults.length - Math.min(searchResults.length, folderLimit.__search__ ?? ROM_PAGE), '__search__')}
                  </div>
                </div>
              )}

              {!searchResults && (<>
              {/* папки-спойлеры с ромами */}
              {folderNames.map((f) => {
                const inF = romsIn(f);
                const collapsed = folderOvr[f] ?? effSpoilerCollapsed(spoilerMode, collapsedFoldersRaw[f], false); // v0.71: ручное поверх стартового режима
                const pics = (folderViews[f] ?? 'list') === 'pics'; // v0.61: режим показа папки (дефолт — СПИСОК)
                /* v0.158: постраничный показ — 16 000 строк DOM убивали интерфейс */
                const lim = folderLimit[f] ?? ROM_PAGE;
                const shown = inF.slice(0, lim);
                const rest = inF.length - shown.length;
                return (
                  <div key={`f-${f}`}>
                    <div className="flex items-center gap-1 mb-1">
                      <button
                        onClick={() => toggleFolderCollapsed(f, !collapsed)}
                        className="flex-1 min-w-0 flex items-center gap-1 text-left cursor-pointer hover:bg-[rgba(255,93,115,0.08)] px-1 py-0.5"
                        title={collapsed ? 'Развернуть' : 'Свернуть'}
                      >
                        <span className={`text-[10px] shrink-0 ${collapsed ? 'text-faint' : 'text-coral'}`}>{collapsed ? '▸' : '▾'}</span>
                        <span className="text-[10px] text-faint shrink-0">📁</span>
                        <span className="font-display text-[10px] uppercase text-dim truncate">{f}</span>
                        <span className="tick-label text-faint shrink-0">· {inF.length}</span>
                      </button>
                      {/* v0.61: переключатель СПИСОК ↔ КАРТИНКИ + разворот картинок в отдельном окне */}
                      {inF.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => { setFolderViews((s) => ({ ...s, [f]: pics ? 'list' : 'pics' })); sfx.click(); }}
                            title={pics ? 'Показать обычным списком' : 'Показать картинками картриджей/обложек'}
                            className="text-faint hover:text-gold cursor-pointer shrink-0 px-0.5"
                          >
                            {pics ? <span className="text-[11px] leading-none">☰</span> : Ic.grid(11)}
                          </button>
                          <button
                            type="button"
                            onClick={() => { setExpandFolder(f); sfx.click(); }}
                            title="Развернуть список картинок этой папки в отдельном окне"
                            className="text-faint hover:text-gold cursor-pointer shrink-0 px-0.5"
                          >
                            <span className="text-[11px] leading-none">⛶</span>
                          </button>
                        </>
                      )}
                      <HoldDeleteButton
                        onFire={() => void delRomFolder(f)}
                        label={`папку ромов «${f}» (${inF.length}${inF.length > UNDO_ROMS_LIMIT ? ' — большая, без Ctrl+Z' : ''})`}
                        ariaLabel="Удалить папку ромов"
                        title="Удалить папку вместе с ромами и их сохранениями"
                        className="text-faint hover:text-coral cursor-pointer shrink-0 px-0.5"
                      >{Ic.cross(10)}</HoldDeleteButton>
                    </div>
                    {!collapsed && (pics ? (
                      /* v0.61: КАРТИНКИ картриджей/обложек этой папки + слайдер размера плиток */
                      <div>
                        <div className="flex items-center gap-1.5 mb-1 px-0.5">
                          <span className="tick-label text-faint shrink-0">размер</span>
                          <input
                            type="range"
                            min={48}
                            max={140}
                            step={2}
                            value={picsTileSize}
                            onChange={(e) => setPicsTileSize(Number(e.target.value))}
                            className="flex-1 min-w-0 accent-[var(--color-coral)] cursor-pointer"
                            title="Больше — виднее, меньше — больше помещается"
                          />
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {shown.map((r) => (
                            <RomTile
                              key={r.id}
                              rom={r}
                              size={picsTileSize}
                              selected={romId === r.id}
                              onPick={() => { setRomId(r.id); setRunning(false); sfx.hover(); }}
                              onCover={(file) => void setCover(r, file)}
                              onCropFile={(file) => setCropJob({ rom: r, file })}
                              onRemoveCover={() => void clearCover(r)}
                            />
                          ))}
                        </div>
                        {rest > 0 && <div className="mt-1.5">{moreBtn(rest, f)}</div>}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {shown.map((r) => romRow(r))}
                        {rest > 0 && moreBtn(rest, f)}
                      </div>
                    ))}
                  </div>
                );
              })}

              {/* ромы без папки (v0.158: тоже постранично) */}
              {looseRoms.length > 0 && folderNames.length > 0 && (
                <div className="pt-1">
                  <div className="tick-label text-faint mb-1 px-1">Без папки · {looseRoms.length}</div>
                  <div className="space-y-1.5">
                    {looseRoms.slice(0, folderLimit.__loose__ ?? ROM_PAGE).map((r) => romRow(r))}
                    {moreBtn(looseRoms.length - Math.min(looseRoms.length, folderLimit.__loose__ ?? ROM_PAGE), '__loose__')}
                  </div>
                </div>
              )}
              {looseRoms.length > 0 && folderNames.length === 0 && (
                <div className="space-y-1.5">
                  {looseRoms.slice(0, folderLimit.__loose__ ?? ROM_PAGE).map((r) => romRow(r))}
                  {moreBtn(looseRoms.length - Math.min(looseRoms.length, folderLimit.__loose__ ?? ROM_PAGE), '__loose__')}
                </div>
              )}

              {roms.length === 0 && (
                <div className="text-center py-8 px-3">
                  <span className="text-coral inline-block floaty">{Ic.cart(36)}</span>
                  <p className="text-[12px] text-dim mt-3">Загрузите файл .nes, .md, .sms, .gg (GAME GEAR), .sfc, .gb, .gba, .pce — и вперёд</p>
                  <p className="text-[10px] text-faint mt-2 leading-tight">Создайте папку («+ Папка»), выберите её в списке — и жмите «Загрузить ромы»: можно сразу несколько файлов</p>
                </div>
              )}
              </>)}

              {/* v0.161: РОМЫ С ЯНДЕКС ДИСКА — публичная папка с ромсетом (spisok.txt + обложки «имя рома.jpg») */}
              <div className="pt-2 mt-1 border-t-2 border-edge/60">
                <button
                  type="button"
                  onClick={() => { setYaOpen((o) => !o); sfx.click(); }}
                  className="flex items-center gap-1 w-full text-left cursor-pointer px-1 py-0.5"
                  title="Список ромов с публичной папки на Яндекс Диске"
                >
                  <span className={`text-[10px] shrink-0 ${yaOpen ? 'text-coral' : 'text-faint'}`}>{yaOpen ? '▾' : '▸'}</span>
                  <span className="text-[10px] shrink-0">🌐</span>
                  <span className="font-display text-[10px] uppercase text-dim truncate">Ромы с Яндекс Диска</span>
                  {yaFolder && <span className="tick-label text-faint shrink-0">· «{yaFolder}»</span>}
                  {yaList && yaList.length > 0 && <span className="tick-label text-faint shrink-0">· {yaList.length}</span>}
                </button>
                {yaOpen && (
                  <div className="px-1 pt-1 space-y-1.5">
                    <div className="flex items-center gap-1">
                      <input
                        className="field-in flex-1 min-w-0 px-2 py-1.5 text-[11px]"
                        placeholder="https://disk.yandex.ru/d/…"
                        value={yaLinkIn}
                        onChange={(e) => setYaLinkIn(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void yaScan(false); }}
                        title="Публичная ссылка на папку с ромами (внутри — ромы, обложки «имя рома.jpg» и список spisok.txt)"
                      />
                      <PxBtn color="teal" small onClick={() => void yaScan(false)}>Показать</PxBtn>
                    </div>
                    {yaList && (
                      <div className="flex items-center gap-2 px-0.5">
                        <button type="button" onClick={() => void yaScan(true)} className="tick-label text-faint hover:text-gold cursor-pointer" title="Пересканировать папку (если автор добавил ромы)">⟳ Обновить</button>
                        <button type="button" onClick={() => { localStorage.removeItem(YA_ROMS_LINK_KEY); setYaLinkIn(''); setYaList(null); setYaFolder(null); setYaBusy(''); sfx.click(); }} className="tick-label text-faint hover:text-coral cursor-pointer" title="Забыть ссылку в этом браузере">✕ забыть ссылку</button>
                      </div>
                    )}
                    {yaBusy && <div className="tick-label text-gold px-0.5 break-all">{yaBusy}</div>}
                    {yaFiltered && yaFiltered.length > 0 && (
                      <div className="space-y-1">
                        {yaFiltered.slice(0, yaPage).map((e) => {
                          const nm = e.name.split('/').pop() || e.name;
                          const loc = roms.find((r) => r.fileName === nm);
                          const cov = yaCovers[e.name] ?? loc?.cover;
                          return (
                            <button key={e.path} type="button" onClick={() => void yaPlay(e)} className="w-full flex items-center gap-2 px-1.5 py-1 border-2 border-edge hover:border-teal bg-[rgba(255,255,255,0.02)] cursor-pointer text-left">
                              {cov ? (
                                <img src={cov} alt="" className="w-9 h-9 object-cover border border-edge shrink-0" />
                              ) : (
                                <span className="w-9 h-9 shrink-0 flex items-center justify-center text-faint">{Ic.cart(18)}</span>
                              )}
                              <span className="flex-1 min-w-0">
                                <span className="block text-[11px] text-dim truncate">{e.name}</span>
                                <span className="block tick-label text-faint truncate">{loc ? 'уже в библиотеке — запуск без скачивания' : e.size > 0 ? fmtSize(e.size) : 'размер покажет автоскан (в spisok.txt его нет)'}</span>
                              </span>
                              <span className="text-teal shrink-0">{Ic.play(12)}</span>
                            </button>
                          );
                        })}
                        {yaFiltered.length > yaPage && (
                          <button type="button" onClick={() => setYaPage((p) => p + 500)} className="tick-label text-faint hover:text-gold cursor-pointer px-1 py-1 w-full text-center border-2 border-edge hover:border-gold">
                            Показать ещё 500 · осталось {yaFiltered.length - yaPage}
                          </button>
                        )}
                      </div>
                    )}
                    {yaFiltered && yaFiltered.length === 0 && (
                      <div className="tick-label text-faint px-0.5">по запросу ничего нет</div>
                    )}
                    {!yaList && (
                      <p className="text-[10px] text-faint leading-tight px-0.5">
                        Вставьте публичную ссылку на папку с ромами — внутри папки: файлы ромов, обложки «имя рома.jpg» и список spisok.txt (строка = имя файла). Ссылку даёт автор карты или стример. Скачанный ром становится обычным ромом библиотеки — сохранения и задания работают как всегда.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </Panel>

          <div className="space-y-5">
            <Panel title={rom ? `${rom.name} · ${consoleLabel(rom.ext)}` : 'Экран'} icon={Ic.play(16)} accent="var(--color-teal)">
              <div className="p-4">
                {!running || !romBuf ? (
                  <div className="aspect-[256/120] max-h-[220px] w-full bg-[#05070f] border-[3px] border-edge flex flex-col items-center justify-center gap-3 relative overflow-hidden">
                    <div className="absolute inset-0 starfield opacity-40" />
                    {rom ? (
                      <>
                        <span className="font-pixel text-[10px] text-dim relative z-10">PRESS START</span>
                        <PxBtn color="teal" onClick={() => void launch()}>{Ic.play(14)} Запустить</PxBtn>
                      </>
                    ) : (
                      <span className="font-pixel text-[9px] text-faint relative z-10">ВЫБЕРИТЕ ИЛИ ЗАГРУЗИТЕ РОМ</span>
                    )}
                  </div>
                ) : (
                  <div className="max-w-[640px] mx-auto">
                    <div ref={fsWrapRef} className={`relative ${isFs ? 'bg-[#05070f] h-full w-full flex items-center justify-center p-4' : ''}`}>
                      <div style={isFs ? { width: `min(92vw, calc(88vh * ${consoleAspect(realExt).toFixed(4)}))` } : undefined}>
                        <SegaBox
                          key={runKey}
                          romData={romBuf}
                          ext={realExt}
                          core={isNes ? nesCoreForRom(romBuf) : undefined}
                          remapSpec={remapSpec}
                          initialState={(runState as string | null) ?? null}
                          paused={emuPaused} // v0.186: настоящая пауза — SegaBox сам шлёт её ядру и рисует баннер «ПАУЗА»
                          onApi={(a: SegaApi) => { ejsApiRef.current = a; }}
                        />
                      </div>
                      {isFs && (
                        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 tick-label text-faint opacity-70 pointer-events-none">ESC — выход из полного экрана</div>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 mt-3">
                      <PxBtn color="gold" onClick={() => void createSave('level')} title="Новое сохранение «Уровень N» — обычные точки заданий">{Ic.save(14)} Сохранить уровень</PxBtn>
                      <PxBtn color="coral" onClick={() => void createSave('boss')} title="Новое сохранение «Босс N» — схватки с боссами">{Ic.skull(14)} Сохранить босса</PxBtn>
                      <PxBtn color="teal" onClick={() => void createSave('mytask')} title="Одно сохранение «Моё задание» на игру — перезаписывается при повторном нажатии">{Ic.cart(14)} Сохранить моё задание</PxBtn>
                      <PxBtn color="sky" onClick={() => void createSave('private')} title="Сохранение «Назови меня N» — переименуйте его кнопкой ✏ в списке ниже; в игре НЕ выбирается">{Ic.pen(14)} Частное сохранение</PxBtn>
                    </div>
                    <div className="flex gap-2 mt-2 flex-wrap">
                      <GhostBtn onClick={() => { setControlsOpen(true); sfx.click(); }}>{Ic.gear(13)} Управление</GhostBtn>
                      <GhostBtn onClick={() => { setCsOpen(true); sfx.click(); }} title="Поиск по памяти запущенной игры (как ArtMoney): найти адрес жизней/оружия и получить код условия для задания">{Ic.chip(13)} CodeSearch</GhostBtn>
                      <GhostBtn onClick={toggleFs} title="Развернуть экран игры на весь монитор (выход — Esc)">{isFs ? Ic.cross(12) : Ic.map(12)} {isFs ? 'Свернуть' : 'Во весь экран'}</GhostBtn>
                      <GhostBtn onClick={() => resetEmu()}>{Ic.rotate(13)} Сброс (с начала)</GhostBtn>
                      {/* v0.186: настоящая пауза ядра — между «Сброс» и «Выключить» */}
                      <GhostBtn onClick={() => { setEmuPaused((p) => !p); sfx.click(); }} title={emuPaused ? 'Снять паузу — игра продолжится с того же места' : 'Настоящая пауза ядра: игра замирает, но память остаётся живой — можно спокойно искать и проверять адреса в CodeSearch'}>{emuPaused ? Ic.play(13) : Ic.pause(13)} {emuPaused ? 'Продолжить' : 'Пауза'}</GhostBtn>
                      <GhostBtn onClick={() => { setRunning(false); launchedRomRef.current = null; setEmuPaused(false); setCsOpen(false); }}>{Ic.stop(13)} Выключить</GhostBtn>
                    </div>
                    {/* звук эмулятора — постоянная полоска под кнопкой «Управление» (вместо спрятанной панели EmulatorJS) */}
                    <div className="mt-2 max-w-[300px]">
                      <EmuVolumeChip />
                    </div>
                    <p className="text-[11px] text-dim mt-2 leading-relaxed">
                      Дойдите до нужного места и запишите состояние: «Уровень N» и «Босс N» создаются по счёту, «Моё задание» одно на игру (перезаписывается),
                      частное («Назови меня N») можно переименовать кнопкой ✏ прямо в списке. Сохранения доступны в редакторе заданий;
                      уровни/боссы/моё задание выбираются и в игре — когда игрок захватывает ячейку и создаёт новое задание. Раскладка клавиш и геймпад — кнопка «Управление».
                    </p>
                  </div>
                )}
                <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] text-dim">
                  {isNes || !rom ? (
                    <>
                      <div className="hud-chip pixel-corners px-2 py-1.5">{keyLabel(prefs.keys.UP)}{keyLabel(prefs.keys.DOWN)}{keyLabel(prefs.keys.LEFT)}{keyLabel(prefs.keys.RIGHT)} — крестовина</div>
                      <div className="hud-chip pixel-corners px-2 py-1.5">{keyLabel(prefs.keys.A)} — A · {keyLabel(prefs.keys.B)} — B</div>
                      <div className="hud-chip pixel-corners px-2 py-1.5">{keyLabel(prefs.keys.START)} — Start · {keyLabel(prefs.keys.SELECT)} — Select</div>
                      <div className="hud-chip pixel-corners px-2 py-1.5">Раскладка — в опциях</div>
                    </>
                  ) : (
                    <>
                      <div className="hud-chip pixel-corners px-2 py-1.5 sm:col-span-2">Клавиатура и джойстик — кнопка «Управление»</div>
                      <div className="hud-chip pixel-corners px-2 py-1.5 sm:col-span-2">Геймпад: крестовина/левый стик — движение</div>
                    </>
                  )}
                </div>
                <div className="mt-2 flex items-center gap-2 flex-wrap">
                  {pads.map((g) => (
                    <span key={g.index} className="hud-chip pixel-corners px-2.5 py-1 text-[10px] text-teal flex items-center gap-1.5">
                      {Ic.dice(10)} {g.id.slice(0, 34)}{g.id.length > 34 ? '…' : ''}
                    </span>
                  ))}
                  {pads.length > 0 && isNes && <span className="tick-label text-faint">NES: геймпад 1 → игрок 1, геймпад 2 → игрок 2</span>}
                </div>
              </div>
            </Panel>

            {rom && (
              <Panel title={`Сохранения «${rom.name}» · ${romSaves.length}`} icon={Ic.save(16)}>
                <div className="p-3 space-y-2">
                  {/* v0.107: БЫСТРАЯ ЗАГРУЗКА ВЫДЕЛЕННОГО — кнопка + подсказка клавиши.
                      Сохранение выделяется КЛИКОМ по карточке (обводка) — тянуться вниз
                      и искать нужное больше не нужно */}
                  {/* v0.179: РЯД КНОПОК — ВСЕГДА виден у выбранного рома (ZIP для базы
                      нужен и при нуле сохранений). Быстрые кнопки как раньше
                      грузят/перезаписывают ВЫДЕЛЕННОЕ кликом сохранение. */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <PxBtn
                        color="gold"
                        onClick={() => quickLoadFire()}
                        title={selSave ? `Загрузить «${selSave.name}» прямо сейчас (слот ${selSave.slot})` : 'Сначала кликните по сохранению в списке — оно выделится обводкой'}
                      >
                        ⚡ Быстрая загрузка{selSave ? `: ${selSave.name}` : ''}{quickKeyLbl ? ` · ${quickKeyLbl}` : ''}
                      </PxBtn>
                      {/* v0.171: быстрая сохранение в выделенное — парная кнопка (клавиша/джой — в «Управлении», F5/R3) */}
                      <PxBtn
                        color="teal"
                        onClick={() => quickSaveFire()}
                        title={selSave ? `Перезаписать «${selSave.name}» (слот ${selSave.slot}) ТЕКУЩИМ состоянием игры` : 'Сначала кликните по сохранению в списке — оно перезапишется'}
                      >
                        💾 Быстрое сохранение{selSave ? `: ${selSave.name}` : ''}
                      </PxBtn>
                      {/* v0.179: ZIP для базы переехал сюда снизу — заказчик: «переместить чуть
                          вверх к другим кнопкам… что было красивее» */}
                      <PxBtn
                        color="magma"
                        onClick={exportSaveDbZip}
                        disabled={exportingDb}
                        title="Собрать ZIP со ВСЕМИ сохранениями этого рома (включая частные) — файл для облачной базы сохранений. Готовый файл передайте владельцу проекта"
                      >
                        {exportingDb ? '⏳ Собираю ZIP…' : '📦 Сохранить все для базы (ZIP)'}
                      </PxBtn>
                      {/* v0.184: «⬇ Импортировать все» — цветная объёмная кнопка в ряду быстрых кнопок
                          (заказчик: «сделай тоже цветной и объемной, как другие кнопки по типу быстрой
                          загрузки. и перемести туда где находятся остальные кнопки»); видна, когда в
                          базе для этого рома есть хоть одно сохранение */}
                      {cloudAll.count > 0 && (
                        <PxBtn
                          color="sky"
                          onClick={importAllFire}
                          disabled={cloudAll.busyLeft !== null}
                          title={`Скачать ВСЕ сохранения этого рома из облачной базы (${cloudAll.count} шт) и добавить в библиотеку — свои сохранения не перезаписываются`}
                        >
                          {cloudAll.busyLeft !== null ? `⏳ Импортирую… осталось ${cloudAll.busyLeft}` : `⬇ Импортировать все (${cloudAll.count})`}
                        </PxBtn>
                      )}
                    </div>
                    <span className="tick-label text-faint">выделяйте сохранение кликом — обведённое грузится/перезаписывается кнопкой и клавишей</span>
                  </div>
                  {/* v0.171: подсказка мыши с джойстика и её тумблера (подписи — из настроек) */}
                  {pads.length > 0 && (() => {
                    const k = (prefs.padToggleKey ?? 'f7').toLowerCase();
                    const kl = /^f\d{1,2}$/.test(k) ? k.toUpperCase() : k;
                    const p = prefs.padTogglePad;
                    const pl = typeof p === 'number' && p >= 0 ? (padBtnName(p) || `ДЖОЙ ${p}`) : '';
                    const lbl = [kl, pl].filter(Boolean).join('/') || 'F7/L3';
                    return padMouseOff
                      ? <div className="font-pixel text-[9px] text-gold leading-snug">🎮 Мышь с джойстика ВЫКЛЮЧЕНА — {lbl} включит обратно</div>
                      : <div className="font-pixel text-[9px] text-gold leading-snug">{PAD_MOUSE_HINT} — клики по кнопкам вокруг экрана; на экране игры R1/R2 — игровые триггеры · {lbl} — мышь вкл/выкл</div>;
                  })()}
                  {/* v0.62: стереть ВСЕ сохранения этого рома одной кнопкой
                      (режим удаления из Опций: подтверждение/удержание; Ctrl+Z вернёт всё) */}
                  {romSaves.length > 0 && (
                    <div className="flex justify-end">
                      <HoldDeleteButton
                        onFire={() => void delAllSaves()}
                        label={`ВСЕ сохранения рома «${rom.name}» (${romSaves.length})`}
                        ariaLabel="Удалить все сохранения этого рома"
                        title="Удалить ВСЕ сохранения этого рома разом"
                        className="px-2.5 py-1 border-2 border-edge text-[10px] font-display uppercase text-dim hover:text-coral hover:border-coral/50 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-1.5">{Ic.trash(11)} Удалить все сохранения</span>
                      </HoldDeleteButton>
                    </div>
                  )}
                  <div className="grid sm:grid-cols-2 gap-2">
                  {romSaves.map((s) => {
                    const k = saveKindOf(s);
                    const sel = selSaveId === s.id;
                    return (
                      <div
                        key={s.id}
                        onClick={() => { setSelSaveId(sel ? null : s.id); sfx.click(); }}
                        className={`border-2 bg-panel px-3 py-2.5 flex items-center gap-2 cursor-pointer transition-colors ${sel ? 'border-gold shadow-[0_0_14px_rgba(255,207,63,0.35)]' : 'border-edge hover:border-gold/60'}`}
                        title={sel ? 'Выделено — грузится «⚡ Быстрой загрузкой» и назначенной клавишей/джоем. Клик ещё раз — снять выделение' : 'Клик — выделить сохранение для быстрой загрузки'}
                      >
                        <span className={`font-pixel text-[7px] px-1 py-0.5 shrink-0 ${SAVE_KIND_CLS[k]}`}>{SAVE_KIND_SHORT[k]}</span>
                        {renamingId === s.id ? (
                          <div className="flex-1 min-w-0 flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            <input
                              autoFocus
                              className="field-in w-full min-w-0 px-2 py-1 text-[12px]"
                              value={renameVal}
                              maxLength={40}
                              placeholder="Название сохранения"
                              onChange={(e) => setRenameVal(e.target.value)}
                              onKeyDown={(e) => { if (e.key === 'Enter') void doRename(s); if (e.key === 'Escape') setRenamingId(null); }}
                            />
                            <GhostBtn small onClick={() => void doRename(s)} title="Записать имя">{Ic.check(11)}</GhostBtn>
                          </div>
                        ) : (
                          <>
                            <div className="min-w-0 flex-1">
                              <div className="font-display text-[11px] uppercase text-paper truncate">{s.name}</div>
                              {/* v0.166: вес состояния сохранения — видно, какие записи тяжёлые */}
                              <div className="tick-label text-faint">S{s.slot} · {new Date(s.createdAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}{s.stateSize ? ` · ${fmtSize(s.stateSize)}` : ''}</div>
                            </div>
                            <GhostBtn small onClick={(e) => { e.stopPropagation(); void loadSave(s); }} title="Загрузить это сохранение прямо сейчас">{Ic.play(11)}</GhostBtn>
                            {/* v0.107: ✏ у ЛЮБОГО сохранения — уровни/боссы получают слова-пометки («Уровень 2 — башня») */}
                            <GhostBtn
                              small
                              onClick={(e) => { e.stopPropagation(); setRenamingId(s.id); setRenameVal(s.name); }}
                              title={k === 'level' || k === 'boss'
                                ? 'Переименовать: добавьте слова-пометку («Уровень 2 — башня») — игроки увидят, какой это уровень'
                                : k === 'mytask' ? 'Переименовать «Моё задание»' : 'Переименовать частное сохранение'}
                            >{Ic.pen(11)}</GhostBtn>
                            <span onClick={(e) => e.stopPropagation()}>
                              <HoldDeleteButton
                                onFire={() => void delSave(s)}
                                label={`сохранение «${s.name}» (слот ${s.slot})`}
                                ariaLabel="Удалить сохранение"
                                title="Удалить сохранение"
                                className="text-faint hover:text-coral cursor-pointer"
                              >{Ic.trash(14)}</HoldDeleteButton>
                            </span>
                          </>
                        )}
                      </div>
                    );
                  })}
                  {romSaves.length === 0 && <div className="text-[12px] text-dim sm:col-span-2 py-3 text-center">Сохранений нет — запустите ром и запишите первое состояние</div>}
                  </div>
                  {/* v0.178→v0.179: ОБЛАЧНЫЙ СПИСОК — внизу панели. ZIP-кнопка переехала вверх,
                      к быстрым кнопкам; здесь осталась короткая справка о ней + облако. */}
                  <div className="pt-2.5 mt-1 border-t-2 border-edge space-y-2">
                    <p className="text-[10px] text-dim leading-snug">
                      📦 ZIP для базы собирается кнопкой «Сохранить все для базы (ZIP)» СВЕРХУ — в ZIP идут все сохранения
                      рома, включая частные. ZIP называется именем рома. Внутри у каждого сохранения СВОЯ папка
                      saves/Игра/Имя_сохранения/ (card.json + save.state) — сохранения к одним и тем же местам и боссам
                      называются одинаково и заменяют друг друга, а не множатся. НИК ИГРОКА НИКУДА НЕ ЗАПИСЫВАЕТСЯ —
                      ни в имя ZIP-файла, ни в карточки (v0.180).
                      Готовый файл просто передайте владельцу проекта — он добавит его в базу, и сохранения увидят все
                      игроки в блоке «☁ В базе сохранений» ниже.
                    </p>
                    <CloudSavesBlock rom={rom} ref={cloudAllRef} onState={onCloudState} />
                  </div>
                </div>
              </Panel>
            )}
          </div>
        </div>
      </div>

      {/* v0.61: развёрнутый список картинок папки — отдельное окно со своим слайдером размера и прокруткой колёсиком
          v0.158: показываются первые 600 — тысячи плиток вешали окно */}
      {expandFolder && (
        <RomPicsModal
          title={`${expandFolder}${romsIn(expandFolder).length > 600 ? ` · показаны первые 600 из ${romsIn(expandFolder).length}` : ''}`}
          roms={romsIn(expandFolder).slice(0, 600)}
          selectedId={romId}
          onClose={() => setExpandFolder(null)}
          onPick={(r) => { setRomId(r.id); setRunning(false); setExpandFolder(null); sfx.hover(); }}
          onCover={(r, file) => void setCover(r, file)}
          onCrop={(r, file) => setCropJob({ rom: r, file })}
          onRemoveCover={(r) => void clearCover(r)}
        />
      )}

      {/* v0.62→v0.63: НОЖНИЦЫ — окно вырезания картриджа из картинки ТОМ ЖЕ вырезателем,
          что режет тайлы в редакторе карт (из 📷-строк, плиток и окна картинок) */}
      {cropJob && (
        <CartCutModal
          rom={cropJob.rom}
          file={cropJob.file}
          onClose={() => setCropJob(null)}
          onSave={(url) => { void applyCover(cropJob.rom, url); setCropJob(null); }}
        />
      )}

      {/* наш редактор управления (клавиатура + геймпад)
          v0.142: окно с потолком высоты 92vh — на коротких экранах содержимое
          ПРОКРУЧИВАЕТСЯ колёсиком мыши, справа виден ползунок; шапка закреплена. */}
      {controlsOpen && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-[rgba(4,6,14,0.88)]" onClick={() => setControlsOpen(false)} />
          <div className="relative pixel-panel pixel-corners pop-in w-full max-w-2xl max-h-[92vh] flex flex-col p-5">
            <div className="flex items-center gap-2 mb-3 shrink-0">
              <span className="text-magma">{Ic.gear(18)}</span>
              <span className="font-display uppercase tracking-wider text-paper text-sm">
                Управление · {consoleLabel(realExt)}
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

      {/* v0.68: CodeSearch — поиск по памяти запущенного эмулятора (ArtMoney-стиль)
          + сборка кода условия для заданий; поверх игры, игра продолжает работать */}
      {csOpen && (
        <CodeSearchModal
          getApi={() => ejsApiRef.current}
          romName={rom?.name ?? 'ROM'}
          plat={rom?.ext === 'nes' ? 'NES' : rom ? 'SEGA' : undefined} /* v0.122: платформа для базы кодов */
          onClose={() => setCsOpen(false)}
        />
      )}
    </div>
  );
}

function segExt(fileName: string): string {
  return (fileName.split('.').pop() ?? 'md').toLowerCase();
}

/* Расширение файла рома → система для хранения (RomDef.ext).
   SEGA-файлы (md/gen/bin/sms/gg) по-прежнему храним как 'sega' — бейджи,
   фильтры лобби и старые ромы остаются совместимы; точное ядро добирается
   из fileName при запуске (segExt). Новые системы хранятся точно. */
function romFileExt(ext: string): string | null {
  switch (ext) {
    case 'nes': return 'nes';
    case 'md': case 'gen': case 'bin': case 'sms': case 'gg': return 'sega';
    case 'sfc': case 'smc': case 'fig': case 'snes': return 'snes';
    case 'gb': return 'gb';
    case 'gbc': return 'gbc';
    case 'gba': return 'gba';
    case '32x': return '32x';
    case 'a26': return 'a26';
    case 'pce': return 'pce';
    default: return null;
  }
}
