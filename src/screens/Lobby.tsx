import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../store';
import { Field, GhostBtn, Ic, Panel, PxBtn } from '../ui';
import { openRoom, dispatch, turnReady, withTurnReady } from '../useGame';
import { genRoomCode } from '../net';
import { newSession, fmtClock } from '../engine';
import { exportGame, importGame, idbAll, idbDel, idbEach, idbGet, idbPut, uid } from '../db';
import { downloadHostBat } from '../host/hostPackage';
import { HoldDeleteButton, rememberDeleted } from '../delGuard';
import type { BossAnimDef, CustomChallenge, GameMap, MapMode, NpcAnimDef, SessionSnapshot, TokenDef } from '../types';
import { mapModeModified, normResMode } from '../types';
import { bossLibEntryOf, npcLibEntryOf, challengeSummaryLines, coinsStr, isSoloMode, PLAYER_COLORS, PLAYER_NAMES } from '../types';
import { cartImgSrcOf, cartLabelOf } from '../cartridge'; // v0.145: галерея обложек ромов карты
import { sfx } from '../sound';

/* ---------- создание игры ---------- */

/* СВЕЖИЕ ОПРЕДЕЛЕНИЯ фишек/боссов/NPC из библиотеки — поверх ЛЮБОЙ базовой карты:
   и библиотечной, и карты ИЗ СЕЙВА (v0.114). Фишка/босс при вшивании в карту копируются
   СНИМКОМ — если их потом редактировали, партия должна играть свежую версию из библиотеки.
   Тех, кого в библиотеке уже нет, не трогаем (играет то, что вшито). */
const refreshMapLibs = async (base: GameMap): Promise<GameMap> => {
  try {
    const lib = (await idbAll<TokenDef>('tokens')).map((e) => e.value);
    const libById = new Map(lib.map((t) => [t.id, t]));
    const toks = base.mapTokens ?? [];
    const bossLib = (await idbAll<BossAnimDef>('bossAnims')).map((e) => e.value);
    const bossById = new Map(bossLib.map((b) => [b.id, b]));
    const blib = base.bossLib ?? [];
    const npcLibAll = (await idbAll<NpcAnimDef>('npcAnims')).map((e) => e.value);
    const npcById = new Map(npcLibAll.map((n) => [n.id, n]));
    const nlib = base.npcLib ?? [];
    const toksChanged = toks.some((t) => libById.has(t.id));
    const bossChanged = blib.some((b) => bossById.has(b.id));
    const npcChanged = nlib.some((n) => npcById.has(n.id));
    if (!toksChanged && !bossChanged && !npcChanged) return base;
    return {
      ...base,
      mapTokens: toksChanged ? toks.map((t) => (libById.has(t.id) ? (JSON.parse(JSON.stringify(libById.get(t.id))) as TokenDef) : t)) : toks,
      bossLib: bossChanged ? blib.map((b) => (bossById.has(b.id) ? bossLibEntryOf(bossById.get(b.id)!) : b)) : blib,
      npcLib: npcChanged ? nlib.map((n) => (npcById.has(n.id) ? npcLibEntryOf(npcById.get(n.id)!) : n)) : nlib,
    };
  } catch { return base; }
};

const freshMapWithTokens = async (mapId: string): Promise<GameMap | null> => {
  try {
    const fresh = await idbGet<GameMap>('maps', mapId);
    if (!fresh) return null;
    return await refreshMapLibs(fresh);
  } catch { return null; }
};

/* v0.70: ТИП ЗАДАНИЙ КАРТЫ — какие способы подтверждения заданий есть у ячеек:
   вручную (на доверии), голосование соперников (челлендж), по коду (CodeSearch),
   ТОЛЬКО по коду (без ручных кнопок). null — заданий на карте нет.
   Функция на уровне модуля — видна и CreateScreen (плитки карт), и LobbyScreen (комната). */
const taskModeLabel = (m: GameMap): string | null => {
  const tasks = m.cells.filter((c) => c.task).map((c) => c.task!);
  if (!tasks.length) return null;
  const only = tasks.filter((t) => t.codeOnly).length;
  const coded = tasks.filter((t) => !t.codeOnly && (t.code || t.codeFail)).length;
  const manual = tasks.length - only - coded;
  const parts: string[] = [];
  if (manual > 0) parts.push('✋ вручную');
  if (m.mode === 'classic' && only < tasks.length) parts.push('🗳 голосование');
  if (coded > 0) parts.push('🤖 по коду');
  if (only > 0) parts.push('🤖 ТОЛЬКО по коду');
  return parts.join(' · ');
};

/* ---------- v0.73: LCD-ИНДИКАЦИЯ ИНФОРМАЦИИ ИГРЫ (экран «Создание игры») ----------
   «Кнопковидный текст» в стиле дисплея музыкального центра / VHS-плеера:
   ВСЕ индикации видны ВСЕГДА — тусклые, как незажжённые сегменты (если присмотреться);
   те, что есть на карте, ЗАГОРАЮТСЯ ярко — своим цветом, со свечением. */

type LcdPlatKey = 'nes' | 'md' | 'sms' | 'gg' | 'sega32' | 'snes' | 'gb' | 'gba' | 'a26' | 'pce';

/* «зажжённый» цвет каждой платформы — ТОТ ЖЕ, что у названия приставки в подсказках
   лаунчера и редактора заданий (PlatName / PLAT_COLOR в cartridge.tsx): NES и
   Game Boy/Color — серый dim (#8f97c9), вся семья SEGA (Mega Drive / Master System) —
   синий sky (#5aa9ff), SNES — светлый paper (#e9ecff), GBA — фиолет (#8f7bff),
   32X — красный coral (#ff5d73), Atari — оранжевый magma (#ff8b3f),
   PC Engine — золотой gold (#ffcf3f), GAME GEAR — пурпур этикетки (#c048b8) */
const LCD_PLATS: { key: LcdPlatKey; label: string; hex: string; title: string }[] = [
  { key: 'nes', label: 'NES', hex: '#8f97c9', title: 'Задания на NES / Dendy' },
  { key: 'md', label: 'MEGA DRIVE', hex: '#5aa9ff', title: 'Задания на SEGA Mega Drive / Genesis' },
  { key: 'sms', label: 'MASTER SYSTEM', hex: '#5aa9ff', title: 'Задания на SEGA Master System' },
  { key: 'gg', label: 'GAME GEAR', hex: '#c048b8', title: 'Задания на SEGA Game Gear' },
  { key: 'sega32', label: '32X', hex: '#ff5d73', title: 'Задания на SEGA 32X' },
  { key: 'snes', label: 'SNES', hex: '#e9ecff', title: 'Задания на Super Nintendo' },
  { key: 'gb', label: 'GAME BOY/COLOR', hex: '#8f97c9', title: 'Задания на Game Boy / Game Boy Color' },
  { key: 'gba', label: 'GBA', hex: '#8f7bff', title: 'Задания на Game Boy Advance' },
  { key: 'a26', label: 'ATARI 2600', hex: '#ff8b3f', title: 'Задания на Atari 2600' },
  { key: 'pce', label: 'PC ENGINE', hex: '#ffcf3f', title: 'Задания на PC Engine (HuCARD)' },
];

/* незажжённый сегмент: тускло, но разглядеть можно (на тёмной панели) */
const LCD_OFF = { text: '#454f80', border: '#252d55', dot: '#39406b' };

function LcdChip({ on, label, count, hex, title }: { on: boolean; label: string; count?: number; hex: string; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center gap-1.5 px-2 py-[3px] border-2 font-display uppercase text-[10px] leading-none tracking-wide select-none"
      style={{
        borderColor: on ? hex : LCD_OFF.border,
        color: on ? hex : LCD_OFF.text,
        background: on ? 'rgba(255,255,255,0.045)' : 'transparent',
        textShadow: on ? `0 0 9px ${hex}55` : 'none',
        boxShadow: on ? `0 0 10px ${hex}2e, inset 0 0 7px ${hex}1c` : 'none',
      }}
    >
      <span
        className="inline-block w-1.5 h-1.5 shrink-0"
        style={{ background: on ? hex : LCD_OFF.dot, boxShadow: on ? `0 0 6px ${hex}` : 'none' }}
      />
      {label}
      {on && count !== undefined && <span className="font-pixel text-[8px] opacity-80">· {count}</span>}
    </span>
  );
}

/* ПЛАТФОРМА РОМА по расширению (старые ромы с ext='sega' — добираем из имени файла) */
const lcdRomExt = (rom?: { ext: string; fileName: string }): string | undefined =>
  rom ? (rom.ext === 'sega' ? (rom.fileName.split('.').pop() ?? '').toLowerCase() : rom.ext) : undefined;

/* ---------- v0.145: ГАЛЕРЕЯ ОБЛОЖЕК КАРТЫ (кнопка в информации о карте) ----------
   Все ромы, которые записаны на картриджах этой карты (задания ячеек + варианты),
   показываются ОБЛОЖКАМИ — теми же картинками, что в редакторе сохранений/заданий
   (своя обложка рома или фото картриджа платформы). Прокрутка колёсиком, размер
   плиток — ползунком. Работает для ВСЕХ режимов — обложки добавляются в редакторе
   сохранений независимо от режима партии. */
function MapCoversModal({ map, onClose }: { map: GameMap; onClose: () => void }) {
  const { roms } = useApp();
  const [size, setSize] = useState(112);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  /* уникальные ромы карты: задания ячеек + варианты заданий (VERSUS/донаты) */
  const ids: string[] = [];
  for (const c of map.cells) {
    if (c.type !== 'task') continue;
    if (c.task?.romId && !ids.includes(c.task.romId)) ids.push(c.task.romId);
    for (const v of c.taskVariants ?? []) if (v?.romId && !ids.includes(v.romId)) ids.push(v.romId);
  }
  const list = ids.map((id) => roms.find((r) => r.id === id)).filter((r): r is NonNullable<typeof r> => !!r);
  return (
    <div className="fixed inset-0 z-[95] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[rgba(4,6,14,0.88)]" onClick={onClose} />
      <div className="relative pixel-panel pixel-corners pop-in w-full max-w-4xl p-4 flex flex-col max-h-[86vh]">
        <div className="flex items-center gap-2 mb-3 flex-wrap">
          <span className="font-display uppercase tracking-wider text-paper text-sm">🖼 Картриджи карты «{map.name}» · {list.length}</span>
          <span className="tick-label text-gold">колёсико мыши — прокрутка</span>
          <div className="flex items-center gap-2 ml-auto">
            <span className="tick-label text-faint shrink-0">размер плиток</span>
            <input
              type="range"
              min={72}
              max={224}
              step={4}
              value={size}
              onChange={(e) => setSize(Number(e.target.value))}
              className="w-28 accent-[var(--color-gold)] cursor-pointer"
              title="Размер обложек: больше — виднее, меньше — больше помещается"
            />
            <button type="button" onClick={onClose} className="text-faint hover:text-coral cursor-pointer font-display text-[11px] uppercase">✕ Закрыть</button>
          </div>
        </div>
        <div className="min-h-0 overflow-y-auto overflow-x-hidden pr-1">
          {list.length === 0 ? (
            <div className="pixel-corners border-[3px] border-dashed border-edge p-6 text-center text-dim text-sm">
              На этой карте нет ни одного задания с ромом — обложек не покажется.
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {list.map((r) => {
                const src = cartImgSrcOf(r);
                return (
                  <div key={r.id} className="border-2 border-edge bg-panel" style={{ width: size }} title={`${r.name} · ${cartLabelOf(r)}`}>
                    <div className="flex items-center justify-center overflow-hidden bg-[#05070f]" style={{ height: Math.round(size * 0.82) }}>
                      {src ? (
                        <img src={src} alt={r.name} className="w-full h-full object-contain" draggable={false} />
                      ) : (
                        <span className="text-3xl">📼</span>
                      )}
                    </div>
                    <div className="px-1 py-0.5">
                      <div className="font-display text-[9px] uppercase text-paper truncate leading-tight">{r.name}</div>
                      <div className="font-pixel text-[7px] text-faint truncate">{cartLabelOf(r)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function CreateScreen() {
  const { maps, roms, setScreen, toast, refresh } = useApp();
  /* Безкартовые карты (старые челленджи v0.36.0) в списке НЕ показываются —
     возможность создавать их убрана, SKILL CHALLENGE снова играется на карте */
  const ready = maps.filter((m) => m.ready && !m.mapless);
  const [sel, setSel] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [expBusy, setExpBusy] = useState<string | null>(null);
  /* фильтры/сортировка списка карт: режим, консоль заданий, квизы/бонусы/ловушки */
  const [fMode, setFMode] = useState<'all' | MapMode>('all');
  /* v0.73: фильтр консоли — по всем СЕМЕЙСТВАМ платформ (не только NES/SEGA) */
  const [fCons, setFCons] = useState<'all' | 'nes' | 'sega' | 'snes' | 'gb' | 'gba' | 'a26' | 'pce'>('all');
  const [fExtra, setFExtra] = useState<'all' | 'quiz' | 'bonus' | 'trap'>('all');
  const [sortBy, setSortBy] = useState<'new' | 'name' | 'mode'>('new');
  const [coversMap, setCoversMap] = useState<GameMap | null>(null); // v0.145: галерея обложек ромов карты

  // сводка по карте: что на ней есть — LCD-индикация ВСЕХ платформ ромов заданий (v0.73)
  const mapFacts = (m: GameMap) => {
    const taskCells = m.cells.filter((c) => c.type === 'task' && c.task);
    const bonusCells = m.cells.filter((c) => c.type === 'bonus').length;
    const trapCells = m.cells.filter((c) => c.type === 'trap').length;
    const plat: Record<LcdPlatKey, number> = { nes: 0, md: 0, sms: 0, gg: 0, sega32: 0, snes: 0, gb: 0, gba: 0, a26: 0, pce: 0 };
    for (const c of taskCells) {
      const e = lcdRomExt(roms.find((r) => r.id === c.task!.romId));
      if (!e) continue;
      const p: LcdPlatKey = e === 'nes' ? 'nes'
        : e === 'sms' ? 'sms'
        : e === 'gg' ? 'gg'
        : e === '32x' ? 'sega32'
        : e === 'sfc' || e === 'smc' || e === 'fig' ? 'snes'
        : e === 'gb' || e === 'gbc' ? 'gb'
        : e === 'gba' ? 'gba'
        : e === 'a26' ? 'a26'
        : e === 'pce' ? 'pce'
        : 'md'; // .md/.gen/.bin и прочее — семейство SEGA
      plat[p]++;
    }
    return {
      cells: m.cells.length,
      bonus: bonusCells,
      trap: trapCells,
      quiz: m.quizzes?.length ?? 0,
      plat,
      nes: plat.nes,
      sega: plat.md + plat.sms + plat.gg + plat.sega32, // семейство SEGA целиком (для фильтра)
      empty: m.cells.filter((c) => c.type === 'task' && !c.task).length,
      mode: (m.mode ?? 'classic') as MapMode,
    };
  };

  const modeChip: Record<MapMode, { label: string; cls: string }> = {
    classic: { label: 'RETROPOLIA', cls: 'border-edge text-faint' },
    skill: { label: 'SKILL CHALLENGE', cls: 'border-magma/60 text-magma' },
    journey: { label: 'JOURNEY', cls: 'border-teal/60 text-teal' },
    journey1p: { label: 'JOURNEY SOLO', cls: 'border-sky/60 text-sky' },
    rubg: { label: 'RUBG', cls: 'border-[#ff8b3f]/70 text-[#ff8b3f]' },
    classic1p: { label: 'RETROPOLIA SOLO', cls: 'border-sky/60 text-sky' },
    quest: { label: 'QUEST', cls: 'border-teal/60 text-teal' },
    quest1p: { label: 'QUEST SOLO', cls: 'border-sky/60 text-sky' },
    bogach: { label: 'VERSUS', cls: 'border-gold/70 text-gold' },
    quizovo: { label: 'QUIZowo', cls: 'border-gold/70 text-gold' }, // v0.165: QUIZowo (бывш. «Квизово») — конкурс квизов на очки, до 8 игроков
    frendy: { label: 'FRENDY', cls: 'border-[#ff6b35]/70 text-[#ff6b35]' }, // v0.123: хеллоуинский хоррор
  };

  /* v0.166: фильтр/сортировка/сводки карт считаются ОДИН раз на смену данных или фильтра
     (useMemo) — раньше mapFacts прогонялся по всем ячейкам ВСЕХ карт при каждом чихе стора
     (тост, сетевой тик, курсор), и на большой библиотеке «Создать игру» подтормаживало */
  const shown = useMemo(() => ready
    .filter((m) => {
      const f = mapFacts(m);
      if (fMode !== 'all' && f.mode !== fMode) return false;
      if (fCons === 'nes' && f.nes === 0) return false;
      if (fCons === 'sega' && f.sega === 0) return false;
      if (fCons === 'snes' && f.plat.snes === 0) return false;
      if (fCons === 'gb' && f.plat.gb === 0) return false;
      if (fCons === 'gba' && f.plat.gba === 0) return false;
      if (fCons === 'a26' && f.plat.a26 === 0) return false;
      if (fCons === 'pce' && f.plat.pce === 0) return false;
      if (fExtra === 'quiz' && f.quiz === 0) return false;
      if (fExtra === 'bonus' && f.bonus === 0) return false;
      if (fExtra === 'trap' && f.trap === 0) return false;
      return true;
    })
    .sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name, 'ru');
      if (sortBy === 'mode') {
        const order: MapMode[] = ['classic', 'classic1p', 'skill', 'journey', 'journey1p', 'quest', 'quest1p', 'rubg', 'frendy'];
        const d = order.indexOf(mapFacts(a).mode) - order.indexOf(mapFacts(b).mode);
        return d !== 0 ? d : a.name.localeCompare(b.name, 'ru');
      }
      return b.updatedAt - a.updatedAt;
    }), [maps, roms, fMode, fCons, fExtra, sortBy]); // eslint-disable-line react-hooks/exhaustive-deps

  const chip = (on: boolean, label: string, onClick: () => void, tone = 'gold') => (
    <button
      onClick={() => { onClick(); sfx.hover(); }}
      className={`px-2.5 py-1 text-[10px] font-display uppercase border-2 cursor-pointer transition-colors ${
        on
          ? tone === 'magma' ? 'border-magma text-magma bg-magma/10'
            : tone === 'teal' ? 'border-teal text-teal bg-teal/10'
            : tone === 'sky' ? 'border-sky text-sky bg-sky/10'
            : 'border-gold text-gold bg-gold/10'
          : 'border-edge text-faint hover:text-dim'}`}
    >{on ? '✓ ' : ''}{label}</button>
  );

  const create = () => {
    const st = useApp.getState();
    const selMap = ready.find((m) => m.id === sel);
    if (!selMap) return;
    void (async () => {
      const map = (await freshMapWithTokens(selMap.id)) ?? selMap; // карта + свежие снимки фишек
      const code = genRoomCode();
      const session = newSession(code, map.id, st.selfId, st.options.name);
      await turnReady(); // v0.212 TURN-документ организатора
      openRoom(code, true, { session, map });
      rememberLastRoom(code); // v0.114: последняя комната — вернуться после F5
      /* v0.100: своя мини-иконка — в карту иконок и всем подключённым */
      if (st.options.pIcon) {
        useApp.getState().setIcon(st.selfId, st.options.pIcon);
        useApp.getState().room?.send('picon', { id: st.selfId, icon: st.options.pIcon });
      }
      sfx.start();
      toast(st.options.hideRoomCode ? 'Комната открыта — код скрыт (глазик рядом с КОМНАТОЙ его покажет)' : `Комната ${code} открыта`, 'ok');
    })();
  };

  /* ЭКСПОРТ ИГРЫ: карта + задания (сохранения и ромы) в один .json —
     передайте файл другу (соцсеть, мессенджер) — он загрузит его кнопкой
     «Загрузить игру» и откроет СВОЮ комнату этой игры */
  const exportOne = (m: GameMap) => {
    if (expBusy) return;
    setExpBusy(m.id);
    void (async () => {
      try {
        const json = await exportGame(m.id);
        const blob = new Blob([json], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        const safe = m.name.replace(/[^\wа-яёА-ЯЁ -]/g, '').trim() || 'game';
        a.download = `${safe}.retrochallenge.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        sfx.success();
        toast(`Игра «${m.name}» сохранена в файл — передайте его другу, тот откроет её кнопкой «Загрузить игру»`, 'ok');
      } catch {
        sfx.fail();
        toast('Не удалось собрать файл игры', 'err');
      } finally {
        setExpBusy(null);
      }
    })();
  };

  /* ИМПОРТ ИГРЫ из файла: карта + ромы + сохранения заданий уезжают в библиотеку */
  const importOne = (file: File) => {
    void (async () => {
      try {
        const name = await importGame(await file.text());
        await refresh();
        sfx.success();
        toast(`Игра «${name}» загружена в библиотеку — выбирайте и открывайте комнату`, 'ok');
      } catch {
        sfx.fail();
        toast('Это не файл игры RETRO CHALLENGE GENERATOR (нужен .json, полученный кнопкой «Сохранить в файл»)', 'err');
      }
    })();
  };

  return (
    <div className="h-full crt-grid-bg overflow-y-auto">
      <div className="max-w-4xl mx-auto px-6 py-8">
        <div className="flex items-center gap-4 mb-2 flex-wrap">
          <GhostBtn onClick={() => setScreen('menu')}>{Ic.back(14)} Меню</GhostBtn>
          <h1 className="font-display text-2xl uppercase tracking-wider text-gold flex items-center gap-3">
            <span className="text-gold">{Ic.dice(22)}</span> Создание игры
          </h1>
          <div className="ml-auto">
            <PxBtn color="sky" onClick={() => { fileRef.current?.click(); sfx.click(); }}>{Ic.save(14)} Загрузить игру</PxBtn>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) importOne(f);
                e.target.value = ''; // тот же файл можно выбрать повторно
              }}
            />
          </div>
        </div>
        <p className="text-[13px] text-dim mb-4">Выберите готовую карту — комната получит её автоматически, все игроки будут на одном поле. Файл игры от друга — кнопка «Загрузить игру» сверху.</p>

        {ready.length > 0 && (
          <div className="mb-5 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="tick-label text-faint mr-1 shrink-0">Режим:</span>
              {chip(fMode === 'all', 'Все', () => setFMode('all'))}
              {chip(fMode === 'classic', 'Retropolia', () => setFMode('classic'))}
              {chip(fMode === 'bogach', 'VERSUS', () => setFMode('bogach'), 'magma')}
              {chip(fMode === 'quizovo', 'QUIZowo', () => setFMode('quizovo'), 'magma')}
              {chip(fMode === 'journey', 'Journey', () => setFMode('journey'), 'teal')}
              {chip(fMode === 'journey1p', 'Journey Solo', () => setFMode('journey1p'), 'sky')}
              {chip(fMode === 'quest', 'Quest', () => setFMode('quest'), 'teal')}
              {chip(fMode === 'quest1p', 'Quest Solo', () => setFMode('quest1p'), 'sky')}
              {chip(fMode === 'classic1p', 'Retropolia Solo', () => setFMode('classic1p'), 'sky')}
              {chip(fMode === 'rubg', 'RUBG', () => setFMode('rubg'), 'magma')}
              {chip(fMode === 'frendy', 'Frendy 🎃', () => setFMode('frendy'), 'magma')}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="tick-label text-faint mr-1 shrink-0">Консоль:</span>
              {chip(fCons === 'all', 'Любая', () => setFCons('all'))}
              {chip(fCons === 'nes', 'Есть NES', () => setFCons('nes'), 'sky')}
              {chip(fCons === 'sega', 'Есть SEGA', () => setFCons('sega'), 'magma')}
              {chip(fCons === 'snes', 'Есть SNES', () => setFCons('snes'), 'sky')}
              {chip(fCons === 'gb', 'Есть GB/GBC', () => setFCons('gb'), 'teal')}
              {chip(fCons === 'gba', 'Есть GBA', () => setFCons('gba'), 'sky')}
              {chip(fCons === 'a26', 'Есть Atari', () => setFCons('a26'), 'magma')}
              {chip(fCons === 'pce', 'Есть PC Engine', () => setFCons('pce'))}
              <span className="tick-label text-faint mr-1 ml-3 shrink-0">На карте:</span>
              {chip(fExtra === 'all', 'Всё', () => setFExtra('all'))}
              {chip(fExtra === 'quiz', 'Квизы', () => setFExtra('quiz'), 'sky')}
              {chip(fExtra === 'bonus', 'Бонусы', () => setFExtra('bonus'), 'teal')}
              {chip(fExtra === 'trap', 'Ловушки', () => setFExtra('trap'), 'magma')}
            </div>
            <div className="flex items-center gap-2">
              <span className="tick-label text-faint shrink-0">Сортировка:</span>
              <select
                className="field-in px-2 py-1.5 text-[11px] cursor-pointer"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'new' | 'name' | 'mode')}
              >
                <option value="new">По новизне</option>
                <option value="name">По названию</option>
                <option value="mode">По режиму</option>
              </select>
              <span className="tick-label text-faint">карт: {shown.length} из {ready.length}</span>
            </div>
          </div>
        )}
        {/* «ОТКРЫТЬ КОМНАТУ» — ВВЕРХУ списка и ЛИПКАЯ: при длинном списке не надо скроллить вниз.
            v0.145: полупрозрачная ТЁМНАЯ ПОЛОСА на всю ширину строки УБРАНА — при прокрутке
            она выглядела как чёрная тень за кнопкой; фон теперь ТОЛЬКО под самой кнопкой. */}
        {ready.length > 0 && (
          <div className="sticky top-0 z-20 -mx-2 px-2 py-2 flex justify-end pointer-events-none">
            <span className="pixel-corners border-2 border-edge bg-[rgba(7,9,18,0.95)] p-1.5 pointer-events-auto inline-flex shadow-[0_4px_18px_rgba(0,0,0,0.55)]">
              <PxBtn big color="gold" disabled={!sel} onClick={create}>{Ic.dice(18)} Открыть комнату</PxBtn>
            </span>
          </div>
        )}
        <div className="grid gap-4"> {/* ОДНА игра на всю ширину строки (без деления на две плитки) */}
          {shown.map((m: GameMap) => (
            <button
              key={m.id}
              onClick={() => { setSel(m.id); sfx.hover(); }}
              className={`text-left pixel-panel pixel-corners p-4 transition-all cursor-pointer hover:-translate-y-0.5 ${sel === m.id ? 'border-gold shadow-[0_0_24px_rgba(255,207,63,0.25)]' : 'hover:border-edge2'}`}
            >
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <span className="font-display uppercase text-paper text-lg">{m.name}</span>
                <span className="flex items-center gap-1.5 flex-wrap">
                  {m.customName && <span className="font-pixel text-[7px] px-1.5 py-0.5 border-2 border-[#ff8b3f]/60 text-[#ff8b3f] shrink-0" title={`Свой режим: ${m.customName}`}>СВОЙ: {m.customName}</span>}
                  {/* v0.145: РЕЖИМ КАРТЫ КРУПНЕЕ (заказчик: «плохо выделяется среди всех отображений»):
                      был пиксельный шрифт 7px — теперь крупная плашка 11px с той же раскраской режима */}
                  <span className={`font-display text-[11px] uppercase tracking-wider px-2.5 py-1 border-2 shrink-0 ${modeChip[mapFacts(m).mode].cls}`}>{modeChip[mapFacts(m).mode].label}</span>
                </span>
              </div>
              <div className="tick-label text-faint mt-2">{(() => { const f = mapFacts(m); return `${f.cells} ячеек на маршруте`; })()}{m.tileGrid ? ` · плиточный режим (${m.tileGrid.tiles.length} карт-локаций)` : ''}</div>
              {taskModeLabel(m) && (
                <div className={`text-[11px] mt-1 ${taskModeLabel(m)!.includes('🤖') ? 'text-teal' : 'text-dim'}`}>
                  задания: {taskModeLabel(m)}
                </div>
              )}
              {/* v0.73: LCD-ИНДИКАЦИЯ — платформы ромов заданий + что есть на карте.
                  Все сегменты видны всегда (тускло), наличные загораются своим цветом */}
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {(() => {
                  const f = mapFacts(m);
                  return (
                    <>
                      {LCD_PLATS.map((p) => (
                        <LcdChip
                          key={p.key}
                          on={f.plat[p.key] > 0}
                          count={f.plat[p.key]}
                          hex={p.hex}
                          label={p.label}
                          title={f.plat[p.key] > 0 ? `${p.title}: ${f.plat[p.key]} шт.` : `${p.title} — на карте нет`}
                        />
                      ))}
                      <LcdChip on={f.quiz > 0} count={f.quiz} hex="#5aa9ff" label="Квизы" title={f.quiz > 0 ? `Квизы на карте: ${f.quiz}` : 'Квизов на карте нет'} />
                      <LcdChip on={f.bonus > 0} count={f.bonus} hex="#2ee6a8" label="Бонусы" title={f.bonus > 0 ? `Бонусные ячейки: ${f.bonus}` : 'Бонусных ячеек нет'} />
                      <LcdChip on={f.trap > 0} count={f.trap} hex="#ff5d73" label="Ловушки" title={f.trap > 0 ? `Ловушки-штрафы: ${f.trap}` : 'Ловушек на карте нет'} />
                      <LcdChip on={f.empty > 0} count={f.empty} hex="#ff8b3f" label="Без заданий" title={f.empty > 0 ? `Ячейки заданий без назначенного рома: ${f.empty}` : 'Пустых ячеек заданий нет'} />
                    </>
                  );
                })()}
              </div>
              {/* ресурс партии — тоже индикация: активный ресурс горит, прочие тусклые */}
              <div className="mt-2.5 pt-2 border-t-2 border-edge flex items-center gap-1.5 flex-wrap">
                {(() => {
                  const resHpOn = normResMode(m.resMode) === 'hp' || m.mode === 'rubg';
                  const resCoinsOn = !resHpOn && !!m.coinsOnly && m.startCoins !== undefined;
                  const stdOn = !resHpOn && !resCoinsOn;
                  const coinsAny = !resHpOn && m.startCoins !== undefined;
                  return (
                    <>
                      <LcdChip on={stdOn} count={m.startMin ?? 60} hex="#ffcf3f" label="мин" title={stdOn ? `Минут у каждого игрока: ${m.startMin ?? 60}` : 'Минут нет — другой ресурс'} />
                      <LcdChip on={stdOn} count={m.startTries ?? 60} hex="#5aa9ff" label="попыток" title={stdOn ? `Попыток у каждого игрока: ${m.startTries ?? 60}` : 'Попыток нет — другой ресурс'} />
                      <LcdChip on={coinsAny} hex="#2ee6a8" label="монеты" title={coinsAny ? `Монеты: ${m.startCoins !== undefined ? coinsStr(m.startCoins) : '—'}${resCoinsOn ? ' (единственный ресурс)' : ''}` : 'Монет нет'} />
                      <LcdChip on={resHpOn} hex="#ff5d73" label="ресурс HP" title={resHpOn ? 'Полоска HP — единственный ресурс: +10% за победу, −5% за поражение/пропуск' : 'Полоски HP нет'} />
                      {coinsAny && <span className="text-[10px] text-teal">{m.startCoins !== undefined ? coinsStr(m.startCoins) : ''}</span>}
                    </>
                  );
                })()}
                <span className="text-[10px] text-faint">у каждого игрока</span>
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => { e.stopPropagation(); setCoversMap(m); sfx.click(); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); setCoversMap(m); } }}
                  title="Показать все обложки картриджей этой карты (все ромы заданий) — прокрутка колёсиком, размер — ползунком"
                  className="ml-auto btn-ghost pixel-corners px-3 py-1.5 text-[10px] font-display uppercase inline-flex items-center gap-1.5 cursor-pointer hover:text-gold"
                >
                  {Ic.cart(12)} Обложки
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => { e.stopPropagation(); exportOne(m); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); exportOne(m); } }}
                  title="Сохранить игру в файл: передайте его другу (соцсеть/мессенджер) — тот откроет игру кнопкой «Загрузить игру» и сам станет хостом"
                  className="btn-ghost pixel-corners px-3 py-1.5 text-[10px] font-display uppercase inline-flex items-center gap-1.5 cursor-pointer hover:text-gold"
                >
                  {expBusy === m.id ? 'Собираю…' : <>{Ic.save(12)} Сохранить в файл</>}
                </span>
              </div>
            </button>
          ))}
          {shown.length === 0 && ready.length > 0 && (
            <div className="pixel-corners border-[3px] border-dashed border-edge p-6 text-center text-dim text-sm">
              Под эти фильтры карт нет — ослабьте условия (сбросьте галочки сверху).
            </div>
          )}
          {ready.length === 0 && (
            <div className="pixel-corners border-[3px] border-dashed border-edge p-6 text-center text-dim text-sm">
              Готовых карт нет. Соберите карту и наполните её заданиями — или загрузите игру файлом от друга.
              <div className="mt-3 flex gap-3 justify-center flex-wrap">
                <PxBtn color="teal" onClick={() => setScreen('mapEditor')}>{Ic.map(14)} Редактор карт</PxBtn>
                <PxBtn color="magma" onClick={() => setScreen('taskEditor')}>{Ic.cart(14)} Редактор заданий</PxBtn>
                <PxBtn color="sky" onClick={() => { fileRef.current?.click(); sfx.click(); }}>{Ic.save(14)} Загрузить игру</PxBtn>
              </div>
            </div>
          )}
        </div>
        {coversMap && <MapCoversModal map={coversMap} onClose={() => setCoversMap(null)} />}
      </div>
    </div>
  );
}

/* ---------- подключение ---------- */

export function JoinScreen() {
  const { setScreen, toast, options, setOptions } = useApp();
  /* v0.114: ПОМНИМ ПОСЛЕДНЮЮ КОМНАТУ — после вылета/F5 игрок возвращается одним кликом:
     код подставлен, роль вернётся по имени (если партия ещё открыта). Код комнаты —
     единственный «пропуск»: кто его не знает, тот не войдёт. */
  const lastRoom = (() => { try { return String(JSON.parse(localStorage.getItem('retropolia-lastroom') ?? '""') || ''); } catch { return ''; } })();
  const [code, setCode] = useState(lastRoom);
  /* v0.117: ГЛАЗИК у поля кода — как в лобби/игре: точки вместо символов, выбор
     запоминается (общая опция hideRoomCode). Для стримов: зрители не видят код. */
  const hideCode = options.hideRoomCode;

  const join = () => {
    const c = code.trim().toUpperCase();
    if (c.length !== 4) { toast('Введите код из 4 символов', 'err'); return; }
    rememberLastRoom(c);
    const st = useApp.getState();
    withTurnReady(() => { // v0.212: TURN-документ организатора перед подключением
      const room = openRoom(c, false, { session: null, map: null });
      room.send('action', { t: 'hello', id: st.selfId, name: options.name });
      room.send('action', { t: 'picon', id: st.selfId, icon: options.pIcon }); // v0.100: мини-иконка — вне состояния партии
    });
    sfx.coin();
    toast(`Стучимся в комнату ${hideCode ? '••••' : c}…`, 'info');
  };

  return (
    <div className="h-full crt-grid-bg overflow-y-auto">
      <div className="max-w-md mx-auto px-6 py-10">
        <div className="flex items-center gap-4 mb-6">
          <GhostBtn onClick={() => setScreen('menu')}>{Ic.back(14)} Меню</GhostBtn>
          <h1 className="font-display text-2xl uppercase tracking-wider text-sky flex items-center gap-3">
            <span className="text-sky">{Ic.globe(22)}</span> Подключение
          </h1>
        </div>
        <Panel title="Код комнаты" icon={Ic.users(16)} accent="var(--color-sky)" className="pop-in">
          <div className="p-5 space-y-4">
            <Field label="Код у создателя партии">
              {/* v0.117: глазик — скрытый код вводится как пароль (точки), выбор запоминается */}
              <div className="relative">
                <input
                  autoFocus
                  type={hideCode ? 'password' : 'text'}
                  className="field-in w-full px-4 py-3 pr-12 font-pixel text-xl tracking-[0.35em] text-center uppercase"
                  maxLength={4}
                  placeholder="XXXX"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  onKeyDown={(e) => { if (e.key === 'Enter') join(); }}
                />
                <button
                  onClick={() => { setOptions({ hideRoomCode: !hideCode }); sfx.hover(); }}
                  title={hideCode ? 'Показать код' : 'Скрыть код (выбор запомнится)'}
                  aria-label={hideCode ? 'Показать код' : 'Скрыть код'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-faint hover:text-gold cursor-pointer transition-colors"
                >
                  {hideCode ? Ic.eye(16) : Ic.eyeOff(16)}
                </button>
              </div>
            </Field>
            {lastRoom && (
              <p className="text-[11px] text-teal leading-snug">
                ↩ Код последней твоей комнаты ({hideCode ? '••••' : lastRoom}) уже подставлен — если партия ещё открыта,
                нажимай «Войти»: вернёшься к своему игроку (фишка, ресурсы и история при тебе).
              </p>
            )}
            <Field label="Адрес сервера (если создатель дал ссылку на свой сервер)">
              <input
                className="field-in w-full px-3 py-2 font-display text-sm tracking-wide"
                placeholder="пусто = облако PeerJS · https://xxxx-xxxx.trycloudflare.com"
                value={options.relayHub}
                onChange={(e) => setOptions({ relayHub: e.target.value.trim() })}
              />
            </Field>
            <p className="text-[12px] text-dim leading-relaxed">
              Создатель поднял свой сервер (батник + Cloudflare)? Вставьте его адрес во второе поле — комната
              откроется через него, облако не понадобится. Вы играете как{' '}
              <span className="text-paper font-display uppercase">{options.name}</span> — имя меняется в опциях.
            </p>
            <PxBtn color="sky" className="w-full" big onClick={join}>{Ic.play(16)} Войти в игру</PxBtn>
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* v0.114: ПОМНИМ ПОСЛЕДНЮЮ КОМНАТУ — код подставляется в «Подключении» сам,
   чтобы вернуться после вылета/F5 (код можно скрыть глазиком — чужие не войдут) */
export const rememberLastRoom = (code: string) => {
  try { localStorage.setItem('retropolia-lastroom', JSON.stringify(code)); } catch { /* noop */ }
};

/* v0.115: ОТКРЫТЬ КОМНАТУ ВОССТАНОВЛЕНИЯ из снапшота — общий механизм для
   «Собрать команду» (instant=false: сбор команды в лобби, роли по заявкам) и кнопки
   «⟳ Вернуться в партию» у хоста на меню (instant=true: партия продолжается сразу,
   гости возвращаются по КОМНЕ комнате и получают своих игроков по имени).
   Карта берётся ИЗ СЕЙВА (донат-замены ячеек внутри), для старых сейвов — библиотека. */
export async function reopenSnapshot(s: SessionSnapshot, instant: boolean): Promise<boolean> {
  const st = useApp.getState();
  let map: GameMap | null = null;
  if (s.map && Array.isArray(s.map.cells) && s.map.cells.length) {
    map = await refreshMapLibs(s.map);
  } else {
    const ms = useApp.getState().maps;
    const selMap = ms.find((m) => m.id === s.state.mapId) ?? ms.find((m) => m.name === s.mapName);
    if (!selMap) {
      st.toast('В сейве нет карты (старое сохранение) и в библиотеке её нет — импортируй файл игры кнопкой «Загрузить игру» и попробуй снова', 'err');
      return false;
    }
    map = (await freshMapWithTokens(selMap.id)) ?? selMap; // карта + свежие снимки фишек
  }
  /* v0.115: код комнаты СОХРАНЁННОЙ партии используется повторно — вернувшиеся игроки
     заходят по своему старому коду (он уже подставлен у них в «Подключении») */
  const code = s.code || genRoomCode();
  const session = newSession(code, map.id, st.selfId, st.options.name);
  /* ВАЖНО: openRoom внутри вызывает leaveRoom(), который очищает resumeSnap и
     resumeClaims. Поэтому устанавливаем их ПОСЛЕ открытия комнаты, иначе снапшот
     сотрётся и партия запустится заново. */
  await turnReady(); // v0.212 TURN-документ организатора
  openRoom(code, true, { session, map });
  rememberLastRoom(code);
  const st2 = useApp.getState();
  const savedHost = s.state.players.find((p) => p.isHost) ?? s.state.players[0];
  if (instant) {
    /* мгновенное восстановление: хост сразу при своей сохранённой роли, партия
       продолжается; гости возвращаются по коду (hello узнаёт по имени) */
    st2.setResumeSnap(s);
    if (savedHost) st2.setResumeClaim(st2.selfId, savedHost.id);
    const claims: Record<string, string> = savedHost ? { [st2.selfId]: savedHost.id } : {};
    dispatch({ t: 'resume', snap: { state: s.state, mapName: s.mapName }, claims });
    useApp.getState().setResumeSnap(null);
    useApp.setState({ resumeClaims: {} });
    useApp.getState().setScreen('game');
    sfx.start();
    st2.toast(`Партия восстановлена — код комнаты ${code}: игроки возвращаются через «Подключение»`, 'ok');
  } else {
    st2.setResumeSnap(s);
    /* автоматически призываем хоста к его сохранённой роли, чтобы кнопка
       «Восстановить партию» была активна сразу и партия не запустилась заново */
    if (savedHost) st2.setResumeClaim(st2.selfId, savedHost.id);
    sfx.start();
    st2.toast(st2.options.hideRoomCode ? 'Комната открыта, код скрыт — передайте его команде, затем восстановите партию' : `Комната ${code} открыта — передайте код команде, затем восстановите партию`, 'ok');
  }
  return true;
}

/* ---------- загруженные партии ---------- */

/* v0.167: ЛЁГКАЯ КАРТОЧКА ПАРТИИ ДЛЯ СПИСКА — только то, что видно в списке (имя,
   карта, код, дата, игроки, фаза). Состояние партии и карта (мегабайты в КАЖДОЙ
   записи — карта с версии v0.114 лежит внутри сейва) в ОЗУ НЕ держатся: полная
   запись достаётся из базы idbGet в момент клика. Раньше idbAll тащил ВСЕ партии
   ЦЕЛИКОМ разом — на накопившейся базе «Загрузить игра» падала по памяти, страница
   перезагружалась, а список выглядел ПУСТЫМ (экран умирал до отрисовки). */
interface SnapLight {
  id: string;
  name: string;
  mapName: string;
  code: string;
  createdAt: number;
  auto?: boolean;
  phase: string;
  players: { name: string; isHost: boolean }[];
}

export function LoadScreen() {
  const { setScreen, toast, refresh } = useApp();
  const [snaps, setSnaps] = useState<SnapLight[]>([]);
  /* v0.116: карточка «⟳ Вернуться в партию» переехала сюда из ГЛАВНОГО ЭКРАНА
     (заказчик: с меню — убрать, в «Загрузить игру» — добавить). Тот же механизм
     v0.115: незаконченная партия этого браузера (хост с таким же именем, фаза
     playing/rollOff) — ОДИН клик, и партия продолжается с места вылета.
     v0.116: код на карточке и в строках сейвов НЕ ВИДЕН, если он скрыт глазиком. */
  const [backSnap, setBackSnap] = useState<SnapLight | null>(null);
  const [backBusy, setBackBusy] = useState(false);
  const hideCode = useApp((st) => st.options.hideRoomCode);

  /* v0.167: список читается КУРСОРОМ по одной записи — из каждой берутся только
     поля карточки; пик памяти = одна партия, а не вся база разом */
  const loadSnaps = async () => {
    try {
      const light: SnapLight[] = [];
      await idbEach<SessionSnapshot>('sessions', (key, v) => {
        light.push({
          id: key,
          name: v?.name ?? 'Партия',
          mapName: v?.mapName ?? '?',
          code: v?.code ?? '',
          createdAt: v?.createdAt ?? 0,
          auto: v?.auto,
          phase: String(v?.state?.phase ?? 'lobby'),
          players: (v?.state?.players ?? []).map((p) => ({ name: String(p?.name ?? '?'), isHost: !!p?.isHost })),
        });
      });
      light.sort((a, b) => b.createdAt - a.createdAt);
      setSnaps(light);
      const name = useApp.getState().options.name.trim().toUpperCase();
      if (!name) { setBackSnap(null); return; }
      const mine = light
        .filter((s) => (s.phase === 'playing' || s.phase === 'rollOff') && s.players.length > 0)
        .filter((s) => ((s.players.find((p) => p.isHost) ?? s.players[0])?.name ?? '').trim().toUpperCase() === name);
      setBackSnap(mine[0] ?? null);
    } catch { /* нет сохранений — карточки не будет */ }
  };

  useEffect(() => {
    void loadSnaps();
  }, []);

  /* v0.167: полная запись партии (state + map) достаётся из базы ТОЛЬКО в момент клика */
  const fullSnap = async (id: string): Promise<SessionSnapshot | null> => {
    const full = await idbGet<SessionSnapshot>('sessions', id);
    return full && full.state ? full : null;
  };

  const returnToParty = (s: SnapLight) => {
    if (backBusy) return;
    setBackBusy(true);
    void (async () => {
      const full = await fullSnap(s.id);
      if (!full) { setBackBusy(false); toast('Не удалось восстановить партию — сохранение повреждено', 'err'); return; }
      const ok = await reopenSnapshot(full, true);
      if (!ok) { setBackBusy(false); toast('Не удалось восстановить партию — нет карты', 'err'); }
    })();
  };

  const resume = (s: SnapLight) => {
    void (async () => {
      const full = await fullSnap(s.id);
      if (!full) { toast('Сохранение повреждено — состояние партии не нашлось в базе', 'err'); return; }
      await reopenSnapshot(full, false);
    })();
  };

  const del = async (id: string) => {
    const snap = snaps.find((s) => s.id === id);
    /* v0.167: для Ctrl+Z запоминаем ПОЛНУЮ запись из базы (в списках записи без state) */
    const full = await fullSnap(id);
    if (full) {
      rememberDeleted({
        label: `сохранённую партию «${snap?.name ?? 'без имени'}»`,
        restore: async () => {
          await idbPut('sessions', full.id, JSON.parse(JSON.stringify(full)));
          await loadSnaps();
          void refresh();
        },
      });
    }
    await idbDel('sessions', id);
    setSnaps((prev) => prev.filter((s) => s.id !== id));
    void refresh();
    toast('Сохранение удалено', 'err');
  };

  /* v0.65: «УДАЛИТЬ ВСЕ СОХРАНЕНИЯ» — стирает ВСЕ сохранённые партии разом,
     подчиняется режиму удаления из Опций (кнопка-удержание) и возвращает партии
     одним Ctrl+Z — те же правила, что у «Удалить все сохранения» в лаунчере.
     v0.167: полные записи для Ctrl+Z достаются из базы ПО ОДНОЙ и только для
     последних 40 партий — держать в ОЗУ ВСЕ партии (каждая с картой) нельзя:
     та же «нехватка памяти», от которой лечим. */
  const delAllSnaps = async () => {
    if (!snaps.length) return;
    const list = snaps;
    const UNDO_CAP = 40;
    const undo: SessionSnapshot[] = [];
    for (const s of list.slice(0, UNDO_CAP)) {
      const full = await fullSnap(s.id);
      if (full) undo.push(JSON.parse(JSON.stringify(full)));
    }
    rememberDeleted({
      label: `все сохранённые партии (${list.length})`,
      restore: async () => {
        for (const s of undo) await idbPut('sessions', s.id, JSON.parse(JSON.stringify(s)));
        await loadSnaps();
        void refresh();
      },
    });
    await Promise.all(list.map((s) => idbDel('sessions', s.id)));
    setSnaps([]);
    void refresh();
    sfx.fail();
    toast(list.length > UNDO_CAP ? `Удалены все сохранённые партии (${list.length}) — Ctrl+Z вернёт последние ${UNDO_CAP}` : `Удалены все сохранённые партии (${list.length})`, 'err');
  };

  return (
    <div className="h-full crt-grid-bg overflow-y-auto">
      <div className="max-w-3xl mx-auto px-6 py-8">
        <div className="flex items-center gap-4 mb-6 flex-wrap">
          <GhostBtn onClick={() => setScreen('menu')}>{Ic.back(14)} Меню</GhostBtn>
          <h1 className="font-display text-2xl uppercase tracking-wider text-dim flex items-center gap-3">
            <span>{Ic.save(22)}</span> Загрузить игру
          </h1>
          {/* v0.65: удалить ВСЕ сохранённые партии разом (режим удаления из Опций + Ctrl+Z) */}
          {snaps.length > 0 && (
            <HoldDeleteButton
              onFire={() => void delAllSnaps()}
              label="все сохранённые партии"
              ariaLabel="Удалить все сохранённые партии"
              title="Удалить все сохранённые партии"
              className="ml-auto btn-ghost pixel-corners px-4 py-2 text-xs inline-flex items-center justify-center gap-2 text-faint hover:text-coral"
            ><span>Удалить все сохранения</span></HoldDeleteButton>
          )}
        </div>
        <p className="text-[12px] text-dim mb-4 max-w-2xl">
          Автосейвы — 5 слотов на каждую карту, перезаписываются по кругу: в классике с ходами — каждый ход
          («Автосейв · ход N»), в режимах без ходов (ФРЕНДИ, QUEST, RUBG, Джёрни, Богач) — раз в 5 минут
          («Автосейв · 14:32»), в QUIZowo — после каждого ответа на вопрос квиза. Плюс ручные сохранения.
          «Собрать команду» откроет комнату: передайте код игрокам, каждый нажмёт «Это я» напротив своей роли,
          и хост восстановит партию с того же места.
        </p>
        {/* v0.116: карточка мгновенного возврата хоста — ПЕРЕЕХАЛА С ГЛАВНОГО ЭКРАНА.
            Один клик — и незаконченная партия продолжается с места вылета. */}
        {backSnap && (
          <button
            onClick={() => { sfx.coin(); returnToParty(backSnap); }}
            className="mb-4 w-full text-left flex items-center gap-4 px-5 py-3 border-2 border-teal bg-teal/10 hover:bg-teal/20 transition-all cursor-pointer"
          >
            <span className="shrink-0 text-teal">{Ic.play(24)}</span>
            <span className="flex-1 min-w-0">
              <span className="block font-display uppercase tracking-wide text-[15px] text-teal">
                ⟳ Вернуться в партию — код {hideCode ? '••••' : backSnap.code}
              </span>
              <span className="block text-[10.5px] text-dim mt-0.5">
                «{backSnap.mapName}» · сохранено {new Date(backSnap.createdAt).toLocaleString('ru-RU')} — партия продолжится с того же места, игроки вернутся по коду
              </span>
            </span>
          </button>
        )}
        <div className="space-y-3">
          {snaps.map((s) => (
            <div key={s.id} className="pixel-panel pixel-corners p-4 flex items-center gap-4 flex-wrap">
              <span className="text-gold">{Ic.dice(26)}</span>
              <div className="flex-1 min-w-[180px]">
                <div className="font-display uppercase text-paper">{s.name}</div>
                <div className="tick-label text-faint mt-1">
                  Карта «{s.mapName}» · комната {hideCode ? '••••' : s.code} · {new Date(s.createdAt).toLocaleString('ru-RU')}
                </div>
                <div className="tick-label mt-1 text-dim">
                  Игроки: {s.players.map((p) => p.name).join(', ')} · фаза: {s.phase === 'playing' ? 'идёт игра' : s.phase === 'over' ? 'завершена' : s.phase}
                </div>
              </div>
              <div className="flex gap-2">
                <PxBtn color="teal" onClick={() => resume(s)}>{Ic.play(13)} Собрать команду</PxBtn>
                <HoldDeleteButton
                  onFire={() => void del(s.id)}
                  label={`сохранённую партию «${s.name}»`}
                  ariaLabel="Удалить сохранённую партию"
                  title="Удалить сохранённую партию"
                  className="btn-ghost pixel-corners px-4 py-2 text-xs inline-flex items-center justify-center gap-2"
                >{Ic.trash(13)}</HoldDeleteButton>
              </div>
            </div>
          ))}
          {snaps.length === 0 && (
            <div className="pixel-corners border-[3px] border-dashed border-edge p-8 text-center text-dim text-sm">
              Сохранённых партий нет. Кнопка «Сохранить партию» появится во время игры (у хоста).
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- панель ожидания гостя с диагностикой ---------- */

function GuestWaitPanel({
  isGuest, code, signal, errorType, waited, attempts, transport, mapName, onBack, onRetry,
}: {
  isGuest: boolean;
  code: string;
  signal: 'connecting' | 'online' | 'error';
  errorType?: string;
  waited: number;
  attempts: number;
  transport?: 'peer' | 'hub';
  mapName?: string | null;
  onBack: () => void;
  onRetry: () => void;
}) {
  const channelName = transport === 'hub' ? 'игровой хаб' : 'облако PeerJS';
  // Конкретная причина, а не вечное «подключение…»
  const failed = signal === 'error';
  const roomNotFound = errorType === 'peer-unavailable';
  const tooLong = !failed && waited > 25;

  return (
    <div className="pixel-panel pixel-corners pop-in p-6 text-center">
      {!failed && !tooLong && (
        <>
          <span className="text-sky inline-block floaty">{Ic.globe(44)}</span>
          <div className="font-pixel text-[10px] text-paper mt-4 blink-hard">
            {signal === 'connecting' ? 'ПОДКЛЮЧАЕМСЯ К РЕЛЕ-СЕРВЕРУ…' : `СТУЧИМСЯ В КОМНАТУ ${code}…`}
          </div>
          {attempts > 1 && (
            <div className="tick-label text-gold mt-2">Попытка {attempts} · переподключаемся автоматически…</div>
          )}
          {mapName && (
            <div className="hud-chip pixel-corners inline-block px-3 py-1.5 mt-3">
              <span className="tick-label text-gold">Карта хоста:</span>{' '}
              <span className="font-display uppercase text-paper text-[12px]">{mapName}</span>
            </div>
          )}
          <p className="text-[12px] text-dim mt-3 leading-relaxed">
            {signal === 'connecting'
              ? 'Устанавливаем связь с сервером. Обычно пара секунд.'
              : 'Сервер на связи, ищем хоста с таким кодом. Хост должен держать игру открытой.'}
          </p>
          <p className="tick-label text-gold mt-2">
            канал: {channelName} · ждём {waited} с
          </p>
          <p className="tick-label text-faint mt-1">
            Важно: у вас и у хоста должен быть ОДИНАКОВЫЙ канал (см. чип «КАНАЛ:» в лобби хоста)
          </p>
        </>
      )}

      {failed && (
        <>
          <span className="text-coral inline-block">{Ic.cross(44)}</span>
          <div className="font-display uppercase tracking-wider text-coral text-lg mt-4">
            {roomNotFound ? 'Комната не найдена' : 'Нет связи с реле-сервером'}
          </div>
          <div className="text-left text-[12.5px] text-dim mt-4 space-y-2 leading-relaxed">
            {roomNotFound ? (
              <>
                <p>Реле-сервер не знает комнату <span className="text-paper font-pixel text-[10px]">{code}</span>. Проверьте:</p>
                <p>• Хост уже <span className="text-paper">создал игру</span> и держит её открытой (не закрыл вкладку).</p>
                <p>• Код введён без ошибок — 4 символа, один в один.</p>
                <p>• У обоих игроков <span className="text-paper">одна версия игры</span> (версия зашита в код комнаты).</p>
              </>
            ) : (
              <>
                <p>Не удалось достучаться до интернет-ретранслятора PeerJS. Возможные причины:</p>
                <p>• На этом компьютере <span className="text-paper">нет интернета</span> или он закрыт (VPN, корпоративный файрвол, антивирус).</p>
                <p>• Попробуйте раздать мобильный хот-спот и отключить VPN.</p>
                <p>• Для онлайн-игры интернет нужен <span className="text-paper">обоим</span> компьютерам, даже в одной квартире.</p>
                <p>• Если создатель комнаты <span className="text-paper">стал хостом</span> — вставьте его ссылку в «Опции → Игровой хаб» и попробуйте снова.</p>
              </>
            )}
          </div>
          {attempts > 1 && (
            <p className="tick-label text-faint mt-3">попытка подключения: {attempts}</p>
          )}
          <div className="mt-5 flex items-center justify-center gap-2">
            <GhostBtn onClick={onRetry}>{Ic.rotate(14)} Повторить</GhostBtn>
            <GhostBtn onClick={onBack}>{Ic.back(14)} В меню</GhostBtn>
          </div>
        </>
      )}

      {!failed && tooLong && (
        <>
          <span className="text-gold inline-block">{Ic.clock(44)}</span>
          <div className="font-display uppercase tracking-wider text-gold text-lg mt-4">Стучимся уже {waited} с</div>
          <div className="text-left text-[12.5px] text-dim mt-4 space-y-2 leading-relaxed">
            <p>Реле-сервер на связи, но хост не отвечает. Чаще всего это значит:</p>
            <p>• Хост ещё <span className="text-paper">не нажал «Создать игру»</span> или закрыл вкладку.</p>
            <p>• Вы стучитесь на <span className="text-paper">свой</span> localhost, а игра хоста запущена на другом компьютере — тогда обоим нужно открыть один и тот же сайт (см. README, «Как играть онлайн»).</p>
            <p>• Коды на двух компьютерах должны совпадать.</p>
          </div>
        </>
      )}

      {/* v0.210 СОВЕТЫ при долгом ожидании: у части провайдеров РФ режется прямой
         UDP-путь (WebRTC) между городами — у одного игрока всё летает, у другого
         навсегда «подключаемся». Показываем проверенные обходы. */}
      {!failed && isGuest && tooLong && (
        <div className="pixel-panel pixel-corners p-4 mt-5 text-left border-gold/40">
          <div className="font-display uppercase tracking-wider text-gold text-sm mb-2">Долго не пробивается? Проверенные обходы:</div>
          <div className="text-[12px] text-dim space-y-1.5 leading-relaxed">
            <p>• У отстающего включить <span className="text-paper">сотовый интернет</span> (мобильные операторы часто пропускают то, что режет домашний провайдер).</p>
            <p>• У отстающего включить <span className="text-paper">VPN или обходчик</span> (ByeDPI и т. п.) — туннель поднимает соединение над блокировкой UDP.</p>
            <p>• Хост может включить <span className="text-paper">TURN для жёсткого NAT</span> (Опции → «Как устроена связь») — соединение пойдёт через релей по TCP 443.</p>
            <p>• У всех одинаковый <span className="text-paper">канал</span> (чип «КАНАЛ:» в лобби хоста) и одинаковая версия игры.</p>
          </div>
        </div>
      )}
      {!failed && (!isGuest || tooLong) && (
        <div className="mt-6">
          <GhostBtn onClick={onBack}>{Ic.back(14)} Вернуться в меню</GhostBtn>
        </div>
      )}
    </div>
  );
}

/* ---------- запасной вариант: стать хостом самому (только когда облако подвело) ---------- */

function HostFallbackPanel({ onRestart }: { onRestart: (url: string) => void }) {
  const { options, toast } = useApp();
  const [hubUrl, setHubUrl] = useState(options.relayHub ?? '');
  return (
    <div className="mt-3 pixel-panel pixel-corners p-4 text-left border-magma/50 pop-in">
      <div className="flex items-center gap-2 mb-2">
        <span className="text-magma">{Ic.globe(18)}</span>
        <span className="font-display uppercase tracking-wider text-magma text-sm">Облако не справилось — станьте хостом сами</span>
      </div>
      <p className="text-[12px] text-dim leading-relaxed mb-3">
        Скачайте маленький сервер и запустите его двойным кликом — он сам создаст публичную ссылку и{' '}
        <span className="text-paper">скопирует её в буфер</span>. Вставьте ссылку ниже и перезапустите комнату через ваш хаб.
        Друзья вставят эту же ссылку в «Опции → Игровой хаб» и подключатся по тому же коду.
      </p>
      <div className="mb-3">
        <PxBtn small color="sky" onClick={() => { downloadHostBat(); toast('retropolia-host.bat скачан — запустите его двойным кликом', 'ok'); }}>
          {Ic.download(13)} Скачать сервер (Windows)
        </PxBtn>
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <input
          className="field-in flex-1 min-w-[220px] px-3 py-2 font-display text-sm"
          placeholder="https://xxxx-xxxx.trycloudflare.com"
          value={hubUrl}
          onChange={(e) => setHubUrl(e.target.value.trim())}
        />
        <PxBtn small color="magma" onClick={() => onRestart(hubUrl)}>{Ic.rotate(13)} Через мой хаб</PxBtn>
      </div>
    </div>
  );
}

/* ---------- лобби комнаты ---------- */

export function LobbyScreen() {
  const { session, sessionMap, roms, room, netInfo, setScreen, leaveRoom, selfId, options, setOptions, tokens, sync, resumeSnap, resumeClaims, setResumeClaim, icons } = useApp();
  const [waited, setWaited] = useState(0);
  const [lobbySeconds, setLobbySeconds] = useState(0);
  const [hubPanelOpen, setHubPanelOpen] = useState(false);
  const [hubInput, setHubInput] = useState(options.relayHub ?? '');

  useEffect(() => {
    if (!room) setScreen('menu');
  }, [room, setScreen]);

  // счётчик ожидания для гостя, пока нет session
  useEffect(() => {
    if (!room || room.isHost || session) return;
    const t = setInterval(() => setWaited((w) => w + 1), 1000);
    return () => clearInterval(t);
  }, [room, session]);

  // сколько секунд хост сидит в лобби (для предложения «стать хостом», если никто не идёт)
  useEffect(() => {
    if (!room || !room.isHost) return;
    const t = setInterval(() => setLobbySeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [room]);

  // перезапуск комнаты через собственный игровой хаб
  const restartViaHub = (url: string) => {
    const st = useApp.getState();
    const clean = url.trim();
    if (!clean) { st.toast('Сначала вставьте ссылку хаба (https://…)', 'err'); return; }
    st.setOptions({ relayHub: clean });
    const isHost = st.room?.isHost ?? true;
    const code = st.session?.code;
    if (!code) return;
    withTurnReady(() => { // v0.212: TURN-документ организатора
      const newRoom = openRoom(code, isHost, {
        session: isHost ? st.session : null,
        map: isHost ? st.sessionMap : null,
      });
      if (!isHost) {
        newRoom.send('action', { t: 'hello', id: st.selfId, name: st.options.name });
        newRoom.send('action', { t: 'picon', id: st.selfId, icon: st.options.pIcon }); // v0.100: мини-иконка
      } else if (st.options.pIcon) {
        useApp.getState().setIcon(st.selfId, st.options.pIcon); // хост при переподключении — свою иконку заново
        newRoom.send('picon', { id: st.selfId, icon: st.options.pIcon });
      }
    });
    st.toast('Переподключаемся через игровой хаб…', 'info');
  };

  if (!room || !session) {
    const isGuest = room ? !room.isHost : false;
    return (
      <div className="h-full crt-grid-bg overflow-y-auto relative">
        <div className="absolute inset-0 starfield opacity-50 pointer-events-none" />
        <div className="relative z-10 max-w-xl mx-auto px-6 py-12">
          <GuestWaitPanel
            isGuest={isGuest}
            code={room?.code ?? '????'}
            signal={netInfo.signal}
            errorType={netInfo.errorType}
            waited={waited}
            attempts={netInfo.attempts}
            transport={room?.transport}
            mapName={useApp.getState().sessionMap?.name}
            onBack={() => { leaveRoom(); setScreen('menu'); }}
            onRetry={() => room?.retry()}
          />
        </div>
      </div>
    );
  }

  const me = session.players.find((p) => p.id === selfId);
  const isHost = room.isHost;

  const copyCode = () => {
    navigator.clipboard?.writeText(session.code).then(
      () => useApp.getState().toast('Код скопирован', 'ok'),
      () => useApp.getState().toast(session.code, 'info'),
    );
  };

  /* восстановление партии: заявить сохранённую роль (или снять заявку) */
  const claimRole = (savedId: string) => {
    const cur = useApp.getState();
    const next = cur.resumeClaims[selfId] === savedId ? '' : savedId;
    cur.setResumeClaim(selfId, next);
    room?.send('claim', { curId: selfId, savedId: next });
    sfx.click();
  };

  /* хост запускает восстановление: движок заменит сессию на сохранённую,
     переназначив игроков по заявкам; непризванные роли будут удалены */
  const doResume = () => {
    const cur = useApp.getState();
    if (!cur.resumeSnap) return;
    // убираем пустые заявки, чтобы не перенести «призрак» игрока
    const claims = Object.fromEntries(Object.entries(cur.resumeClaims).filter(([, sid]) => sid));
    dispatch({ t: 'resume', snap: { state: cur.resumeSnap.state, mapName: cur.resumeSnap.mapName }, claims });
    // у хоста сбор команды завершён (у гостей очистится при получении нового state)
    cur.setResumeSnap(null);
    useApp.setState({ resumeClaims: {} });
    // сразу переводим хоста на игровой экран, не дожидаясь сетевого эха
    useApp.getState().setScreen('game');
    sfx.start();
  };

  // «Стать хостом» предлагаем не сразу, а только когда облако реально подвело:
  // либо нет связи с реле, либо хост онлайн, но за 25+ секунд никто не подключился.
  const cloudDown = netInfo.signal === 'error';
  const noPeersLong = isHost && netInfo.online && netInfo.links === 0 && lobbySeconds > 25;
  const showFallback = cloudDown || hubPanelOpen;

  return (
    <div className="h-full crt-grid-bg overflow-y-auto relative">
      <div className="absolute inset-0 starfield opacity-50 pointer-events-none" />
      <div className="relative z-10 max-w-3xl mx-auto px-6 py-10">
        <div className="text-center">
          <div className="flex items-center justify-center gap-2 flex-wrap mb-2">
            <span
              className={`hud-chip pixel-corners px-2.5 py-1 font-pixel text-[8px] ${
                netInfo.signal === 'online' ? 'text-teal' : netInfo.signal === 'error' ? 'text-coral' : 'text-gold'
              }`}
            >
              {netInfo.signal === 'online' ? 'РЕЛЕ: НА СВЯЗИ' : netInfo.signal === 'error' ? 'РЕЛЕ: НЕТ СВЯЗИ' : 'РЕЛЕ: ПОДКЛ…'}
            </span>
            {room.transport === 'hub' ? (
              <span className={`hud-chip pixel-corners px-2.5 py-1 font-pixel text-[8px] ${netInfo.online ? 'text-teal' : 'text-gold'}`}>
                {netInfo.online ? 'КАНАЛ: ИГРОВОЙ ХАБ' : 'КАНАЛ: ХАБ (ПОДКЛ…)'}
              </span>
            ) : (
              <span className={`hud-chip pixel-corners px-2.5 py-1 font-pixel text-[8px] ${netInfo.online ? 'text-teal' : netInfo.local ? 'text-sky' : 'text-gold'}`}>
                {netInfo.online ? 'КАНАЛ: ОБЛАКО (P2P)' : netInfo.local ? 'КАНАЛ: ВКЛАДКИ' : 'КАНАЛ: ОБЛАКО (ПОДКЛ…)'}
              </span>
            )}
            <span className="hud-chip pixel-corners px-2.5 py-1 font-pixel text-[8px] text-dim">ИГРОКОВ: {netInfo.links}</span>
          </div>
          {options.relayHub && /^https?:\/\/(api\.)?trycloudflare\.com\/?$/i.test(options.relayHub) && (
            <div className="mb-2">
              <p className="text-[11px] text-coral leading-relaxed">
                В поле «Игровой хаб» — <span className="text-paper">адрес Cloudflare API, а не туннеля</span> (в нём нет дефисов).
                Правильная ссылка выглядит как <span className="text-paper">https://слово-слово-1234.trycloudflare.com</span>.
                Запустите <span className="text-paper">retropolia-host.bat</span> заново и вставьте новую ссылку.
              </p>
            </div>
          )}
          {options.relayHub && room.transport === 'peer' && (
            <div className="mb-2">
              <p className="text-[11px] text-magma leading-relaxed">
                Ссылка на игровой хаб вставлена, но <span className="text-paper">эта комната открыта через облако</span> (ссылку вставили
                после создания комнаты). Игроки на хабе не смогут подключиться.{' '}
                <button onClick={() => restartViaHub(options.relayHub)} className="underline underline-offset-2 hover:text-gold cursor-pointer text-paper">
                  Переоткрыть комнату через хаб
                </button>.
              </p>
            </div>
          )}
          {netInfo.signal === 'error' && (
            <div className="mb-2 space-y-2">
              <p className="text-[11px] text-coral leading-relaxed">
                Нет связи с реле-сервером — игроки с других компьютеров не подключатся.
                {netInfo.lastError ? <span className="text-paper"> {netInfo.lastError}.</span> : null}
                {' '}Отключите VPN, проверьте антивирус (сканирование HTTPS) или укажите свой реле в Опциях.
                {netInfo.attempts > 1 ? ` (идёт автопереподключение, попытка ${netInfo.attempts})` : null}
              </p>
              <div className="flex items-center justify-center gap-2">
                <GhostBtn small onClick={() => room?.retry()}>{Ic.rotate(12)} Повторить подключение</GhostBtn>
                <GhostBtn small onClick={() => setScreen('options')}>{Ic.gear(12)} Опции связи</GhostBtn>
              </div>
            </div>
          )}
          {noPeersLong && !showFallback && (
            <div className="mb-2">
              <button
                onClick={() => setHubPanelOpen(true)}
                className="text-[11px] text-magma hover:text-gold cursor-pointer underline underline-offset-2 transition-colors"
              >
                Никто не подключается? Возможно, облако недоступно игрокам — стать хостом самому
              </button>
            </div>
          )}
          {showFallback && <HostFallbackPanel onRestart={restartViaHub} />}
          <div className="font-pixel text-gold title-glow text-lg">КОМНАТА</div>
          {/* код комнаты: с включённым «скрывать код» — точки; глазик показывает/прячет,
              выбор запоминается между сессиями (общая опция с шапкой во время игры) */}
          <div className="mt-3 inline-flex items-center gap-2">
            <button onClick={copyCode} title="Скопировать код" className="inline-flex items-center gap-4 hud-chip pixel-corners px-8 py-4 cursor-pointer hover:border-gold transition-colors group">
              <span className="font-pixel text-4xl tracking-[0.3em] text-paper group-hover:text-gold transition-colors">{options.hideRoomCode ? '••••' : session.code}</span>
              <span className="tick-label text-faint group-hover:text-gold">копировать</span>
            </button>
            <button
              onClick={() => { setOptions({ hideRoomCode: !options.hideRoomCode }); sfx.hover(); }}
              title={options.hideRoomCode ? 'Показать код комнаты' : 'Скрыть код комнаты (выбор запомнится)'}
              aria-label={options.hideRoomCode ? 'Показать код комнаты' : 'Скрыть код комнаты'}
              className="text-faint hover:text-gold cursor-pointer transition-colors"
            >
              {options.hideRoomCode ? Ic.eye(16) : Ic.eyeOff(16)}
            </button>
          </div>
          <p className="text-[12px] text-dim mt-3">{options.hideRoomCode ? 'Код скрыт — когда понадобится передать его соперникам, нажмите глазик рядом.' : 'Передайте код соперникам — раздел «Подключиться». Ресурсы у всех: 60 минут + 60 попыток.'}</p>

          {/* v0.83: свой сервер прямо в лобби (панель «Ссылка-приглашение» убрана —
              без своего сервера облако всё равно не пробивается) */}
          <div className="mt-3 max-w-xl mx-auto pixel-panel pixel-corners p-3.5">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-sky">{Ic.globe(15)}</span>
              <span className="font-display uppercase text-[12px] tracking-wider text-paper">Свой сервер для онлайна (если облако подводит)</span>
            </div>
            <p className="text-[11px] text-faint leading-relaxed mb-2">
              Скачайте батник и запустите двойным кликом — он сам поднимет туннель Cloudflare и скопирует ссылку.
              Вставьте её ниже — комната переоткроется через хаб; соперники укажут этот же адрес у себя в
              «Подключении» (поле «Адрес сервера») вместе с кодом комнаты.
            </p>
            <div className="flex items-center gap-2 flex-wrap">
              <PxBtn small color="sky" onClick={() => { downloadHostBat(); useApp.getState().toast('retropolia-host.bat скачан — запустите его двойным кликом', 'ok'); }}>
                {Ic.download(13)} Скачать сервер (Windows)
              </PxBtn>
            </div>
            <div className="flex items-center gap-2 mt-2 flex-wrap">
              <input
                className="field-in flex-1 min-w-[200px] px-3 py-2 font-display text-sm"
                placeholder="https://xxxx-xxxx.trycloudflare.com"
                value={hubInput}
                onChange={(e) => setHubInput(e.target.value.trim())}
              />
              <PxBtn small color="magma" onClick={() => restartViaHub(hubInput)}>{Ic.rotate(13)} Открыть через хаб</PxBtn>
            </div>
          </div>
        </div>

        {/* карта партии: данные видят все игроки и подтверждают, нажав «Готов» */}
        {sessionMap && (
          <div className="mt-6 pixel-panel pixel-corners p-4">
            <div className="flex items-center gap-2 mb-2.5">
              <span className="text-gold">{Ic.map(16)}</span>
              <span className="font-display uppercase tracking-wider text-paper text-sm">{sessionMap.name}</span>
              {sessionMap.mode === 'skill' && <span className="font-pixel text-[7px] px-1.5 py-0.5 border-2 border-magma/60 text-magma shrink-0">SKILL CHALLENGE</span>}
              {sessionMap.mode === 'journey' && <span className="font-pixel text-[7px] px-1.5 py-0.5 border-2 border-teal/60 text-teal shrink-0">JOURNEY</span>}
              {sessionMap.mode === 'journey1p' && <span className="font-pixel text-[7px] px-1.5 py-0.5 border-2 border-sky/60 text-sky shrink-0">JOURNEY SOLO</span>}
              {mapModeModified(sessionMap) && <span className="font-pixel text-[7px] px-1.5 py-0.5 border-2 border-magma/60 text-magma shrink-0" title="Параметры карты отличаются от классического пресета режима">ИЗМЕНЕННЫЙ</span>}
              {(sessionMap.mode === 'skill' || sessionMap.mode === 'journey1p') && <span className="tick-label text-magma ml-auto">играет только хост · остальные — зрители</span>}
              {sessionMap.mode !== 'skill' && sessionMap.mode !== 'journey1p' && <span className="tick-label text-faint ml-auto">карту раздаёт хост — у всех игроков она одинаковая</span>}
            </div>
            {taskModeLabel(sessionMap) && (
              <div className={`text-[11px] mb-2 ${taskModeLabel(sessionMap)!.includes('🤖') ? 'text-teal' : 'text-dim'}`}>
                задания: {taskModeLabel(sessionMap)} — так засчитываются задания этой карты
              </div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1">
              {(() => {
                const romExt = (id?: string) => roms.find((r) => r.id === id)?.ext;
                const taskCells = sessionMap.cells.filter((c) => c.type === 'task' && c.task);
                const rows: { label: string; color: string }[] = [
                  { label: `Ячеек на маршруте · ${sessionMap.cells.length}`, color: 'text-paper' },
                  { label: `NES-задания · ${taskCells.filter((c) => romExt(c.task!.romId) === 'nes').length}`, color: 'text-sky' },
                  { label: `SEGA-задания · ${taskCells.filter((c) => romExt(c.task!.romId) && romExt(c.task!.romId) !== 'nes').length}`, color: 'text-magma' },
                  { label: `Квизы · ${sessionMap.quizzes?.length ?? 0}`, color: 'text-sky' },
                  { label: `Бонусы · ${sessionMap.cells.filter((c) => c.type === 'bonus').length}`, color: 'text-teal' },
                  { label: `Ловушки · ${sessionMap.cells.filter((c) => c.type === 'trap').length}`, color: 'text-coral' },
                ];
                return rows.map((r) => (
                  <span key={r.label} className={`flex items-center gap-1.5 text-[11px] ${r.color}`}>
                    <span className="font-pixel text-[8px]">✓</span>
                    {r.label}
                  </span>
                ));
              })()}
            </div>
            <p className="text-[10.5px] text-faint mt-2.5">
              Нажимая «Готов», игрок подтверждает, что согласен играть на этой карте. Ромы заданий хост подгрузит всем автоматически.
            </p>
          </div>
        )}

        {/* ---------- восстановление партии: каждый заявляет, кем играл ---------- */}
        {resumeSnap && (
          <div className="mt-6 pixel-panel pixel-corners p-4 border-gold/50">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-gold">{Ic.rotate(16)}</span>
              <span className="font-display uppercase tracking-wider text-gold text-sm">Восстановление партии</span>
              <span className="tick-label text-faint ml-auto">сохранено {new Date(resumeSnap.createdAt).toLocaleString('ru-RU')}</span>
            </div>
            <p className="text-[12px] text-dim mb-3">
              Каждый подключившийся игрок нажмите «Это я» напротив своей сохранённой роли. Непризванные роли останутся в партии и будут ждать возврата игроков.
            </p>
            <div className="space-y-2">
              {resumeSnap.state.players.map((sp) => {
                const claimedByCur = Object.entries(resumeClaims).find(([, sid]) => sid === sp.id)?.[0];
                const claimer = claimedByCur ? session.players.find((p) => p.id === claimedByCur) : null;
                const isMine = resumeClaims[selfId] === sp.id;
                return (
                  <div key={sp.id} className={`flex items-center gap-3 border-2 px-3 py-2 ${isMine ? 'border-gold bg-gold/5' : 'border-edge bg-panel'}`}>
                    <span className="w-7 h-7 shrink-0 border-2 border-abyss" style={{ background: PLAYER_COLORS[sp.color] }} />
                    <div className="flex-1 min-w-0">
                      <div className="font-display uppercase text-paper text-[13px] truncate">{sp.name}</div>
                      <div className="tick-label text-faint">
                        {fmtClock(sp.secLeft)} · {sp.triesLeft} поп. · ячейка №{sp.pos + 1}{!sp.alive && ' · выбыл'}
                      </div>
                    </div>
                    {claimer ? (
                      <span className="tick-label text-teal whitespace-nowrap">→ {claimer.isHost ? 'хост' : claimer.name}{isMine ? ' (вы)' : ''}</span>
                    ) : (
                      <PxBtn small color={isMine ? 'dim' : 'gold'} onClick={() => claimRole(sp.id)}>{isMine ? 'Отменить' : 'Это я'}</PxBtn>
                    )}
                  </div>
                );
              })}
            </div>
            {isHost && (
              <div className="mt-3 flex items-center justify-end gap-3">
                <span className="tick-label text-faint">
                  Призвано {Object.keys(resumeClaims).length} из {resumeSnap.state.players.length}
                </span>
                <PxBtn color="teal" disabled={!resumeClaims[selfId]} onClick={doResume}>
                  {Ic.play(14)} Восстановить партию
                </PxBtn>
              </div>
            )}
          </div>
        )}

        <div className="mt-6 grid sm:grid-cols-2 gap-3">
          {[0, 1, 2, 3].map((i) => {
            const p = session.players[i];
            const pct = !p ? 0 : p.isHost ? 100 : (sync[p.id] ?? 0);
            return (
              <div
                key={i}
                className={`pixel-panel pixel-corners p-4 flex flex-col gap-2 transition-all ${p ? 'pop-in' : 'opacity-40'}`}
                style={p ? { borderColor: PLAYER_COLORS[p.color] } : undefined}
              >
                <div className="flex items-center gap-3">
                  {p && icons[p.id] ? (
                    <img src={icons[p.id]} alt="" className="w-9 h-9 shrink-0 object-contain" style={{ imageRendering: 'pixelated' }} title="Мини-иконка игрока (задаётся в Опциях)" />
                  ) : (
                    <span
                      className="w-9 h-9 shrink-0 border-[3px] border-abyss shadow-[0_0_14px_rgba(0,0,0,0.5)]"
                      style={{ background: p ? PLAYER_COLORS[p.color] : 'repeating-linear-gradient(45deg,#1a2244 0 6px,#131a33 6px 12px)' }}
                    />
                  )}
                  {p ? (
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-display uppercase text-paper truncate">{p.name}</span>
                        {p.isHost && <span className="font-pixel text-[7px] bg-gold text-abyss px-1 py-0.5">HOST</span>}
                      </div>
                      <div className="tick-label mt-0.5" style={{ color: p.ready ? '#2ee6a8' : '#8f97c9' }}>
                        {p.ready ? 'ГОТОВ' : 'НЕ ГОТОВ'} · {PLAYER_NAMES[p.color]}
                      </div>
                    </div>
                  ) : (
                    <div className="flex-1">
                      <div className="font-display uppercase text-faint text-sm">Слот {i + 1}</div>
                      <div className="tick-label text-faint">ожидание игрока…</div>
                    </div>
                  )}
                  {p && isHost && !p.isHost && (
                    <button onClick={() => { dispatch({ t: 'kick', id: p.id }); }} className="text-faint hover:text-coral cursor-pointer" aria-label="Выгнать">
                      {Ic.cross(14)}
                    </button>
                  )}
                </div>
                {p && (
                  <div>
                    <div className="h-2.5 border-2 border-edge bg-[rgba(0,0,0,0.35)] overflow-hidden">
                      <div
                        className={`h-full transition-[width] duration-700 ease-out ${pct >= 100 ? 'bg-teal' : 'bg-gold'}`}
                        style={{ width: `${pct}%`, boxShadow: pct >= 100 ? '0 0 8px rgba(46,230,168,0.6)' : '0 0 8px rgba(255,207,63,0.5)' }}
                      />
                    </div>
                    <div className={`tick-label mt-1 ${pct >= 100 ? 'text-teal' : 'text-gold'}`}>
                      {pct >= 100 ? '✓ данные карты загружены' : p.isHost ? 'загрузка данных…' : `загрузка данных · ${pct}%`}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* выбор фишки: если карта задаёт фишки партии — предпросмотр, выбор будет после жеребьёвки */}
        {sessionMap?.mapTokens?.length ? (
          <div className="mt-5 pixel-panel pixel-corners p-3.5">
            <div className="flex items-center gap-2 mb-2.5">
              <span className="text-sky">{Ic.pawn(16)}</span>
              <span className="font-display uppercase text-[12px] tracking-wider text-paper">Фишки этой карты</span>
              <span className="tick-label text-faint ml-auto">задал автор карты · {(sessionMap.mapTokens ?? []).length}</span>
            </div>
            <div className="flex items-center gap-2.5 flex-wrap">
              {(sessionMap.mapTokens ?? []).map((t) => (
                <div
                  key={t.id}
                  className="w-12 h-12 border-2 border-edge p-1"
                  style={{ background: 'repeating-conic-gradient(#1a2244 0 25%, #10142a 0 50%) 0 0 / 12px 12px' }}
                  title={t.name}
                >
                  <img src={t.dataUrl} alt={t.name} className="w-full h-full object-contain" style={{ imageRendering: 'pixelated' }} />
                </div>
              ))}
            </div>
            <p className="text-[10.5px] text-faint mt-2">Фишки вшиты в карту и уже у всех игроков. После жеребьёвки каждый игрок выберет себе одну — одинаковые брать нельзя.</p>
          </div>
        ) : (
        <div className="mt-5 pixel-panel pixel-corners p-3.5">
          <div className="flex items-center gap-2 mb-2.5">
            <span className="text-sky">{Ic.pawn(16)}</span>
            <span className="font-display uppercase text-[12px] tracking-wider text-paper">Ваша фишка на поле</span>
            <GhostBtn small className="ml-auto" onClick={() => setScreen('tokenEditor')}>{Ic.plus(12)} Создать</GhostBtn>
          </div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              onClick={() => dispatch({ t: 'token', id: selfId, tokenImg: null })}
              className={`w-14 h-14 border-[3px] flex items-center justify-center transition-all cursor-pointer ${!me?.tokenImg ? 'border-gold shadow-[0_0_14px_rgba(255,207,63,0.35)]' : 'border-edge hover:border-edge2'}`}
              style={{ background: `repeating-conic-gradient(#1a2244 0 25%, #10142a 0 50%) 0 0 / 12px 12px` }}
              title="Стандартный робот"
            >
              <span className="text-dim">{Ic.pawn(22)}</span>
            </button>
            {tokens.map((t) => (
              <button
                key={t.id}
                onClick={() => dispatch({ t: 'token', id: selfId, tokenImg: t.dataUrl, tokenSize: t.size ?? (t.anim ? 64 : 34) })}
                className={`w-14 h-14 border-[3px] p-1 transition-all cursor-pointer ${me?.tokenImg === t.dataUrl ? 'border-gold shadow-[0_0_14px_rgba(255,207,63,0.35)]' : 'border-edge hover:border-edge2'}`}
                style={{ background: `repeating-conic-gradient(#1a2244 0 25%, #10142a 0 50%) 0 0 / 12px 12px` }}
                title={t.name}
              >
                <img src={t.dataUrl} alt={t.name} className="w-full h-full object-contain" style={{ imageRendering: 'pixelated' }} />
              </button>
            ))}
            {tokens.length === 0 && <span className="text-[11px] text-faint">Своих фишек нет — в «Редакторе фишек» можно нарисовать или загрузить PNG с прозрачностью</span>}
          </div>
        </div>
        )}

        {/* v0.129: лор Френди ПЕРЕНЕСЁН из лобби на экран старта партии (GameScreen) —
            в панель «ВСЕ СТАРТУЮТ ОДНОВРЕМЕННО»: выбор фишки + «Старт игры» */}

        <div className="mt-6 flex items-center justify-center gap-3 flex-wrap">
          <GhostBtn onClick={() => { leaveRoom(); setScreen('menu'); }}>{Ic.back(14)} Покинуть</GhostBtn>
          {me && !me.isHost && (
            <PxBtn color="teal" onClick={() => dispatch({ t: 'ready', id: selfId, ready: !me.ready })}>
              {Ic.check(14)} {me.ready ? 'Отменить готовность' : 'Я готов'}
            </PxBtn>
          )}
          {isHost && !resumeSnap && (() => {
            const soloGame = isSoloMode(sessionMap?.mode) || (sessionMap?.mode === 'frendy' && session.players.length < 2) || (sessionMap?.mode === 'quizovo' && session.players.length < 2); // v0.123: FRENDY можно начать одному — против Френди; v0.163: QUIZowo — потестировать конкурс одному
            const fewPlayers = session.players.length < 2 && !soloGame;
            const notReady = soloGame && session.players.length < 2 ? false : session.players.some((p) => !p.ready);
            const notLoaded = soloGame && session.players.length < 2 ? false : session.players.some((p) => !p.isHost && (sync[p.id] ?? 0) < 100);
            const noQuizzes = sessionMap?.mode === 'quizovo' && (sessionMap?.quizzes?.length ?? 0) === 0; // v0.169: без квизов конкурс не сыграть — движок завершит такую партию «noquiz» сразу
            const blocked = fewPlayers || notReady || notLoaded || noQuizzes;
            return (
              <PxBtn
                big
                color="gold"
                onClick={() => dispatch({ t: 'start' })}
                disabled={blocked}
                title={fewPlayers ? 'Для партии нужно минимум два игрока (в SKILL CHALLENGE и одиночном JOURNEY можно начать и одному)' : notReady ? 'Все игроки должны быть готовы' : notLoaded ? 'Ждём, пока все игроки загрузят данные карты' : noQuizzes ? 'QUIZowo: на карте нет квизов — создайте вопросы в редакторе квизов («Все редакторы» → «Редактор квизов»), без них конкурс не сыграть' : undefined}
              >
                {Ic.dice(18)} {fewPlayers ? (soloGame ? 'Начать (вы один — зрители подтянутся)' : 'Ждём игроков…') : notLoaded ? 'Загрузка данных…' : 'Начать игру'}
              </PxBtn>
            );
          })()}
        </div>
        <div className="text-center tick-label text-faint mt-6">
          Имя: {options.name} · версия протокола v3 · карта синхронизируется хостом
        </div>
      </div>
    </div>
  );
}

export async function saveSessionSnapshot(name: string) {
  const st = useApp.getState();
  if (!st.session || !st.sessionMap) return;
  const snap: SessionSnapshot = {
    id: uid('snap'), name, mapName: st.sessionMap.name, code: st.session.code,
    state: st.session,
    map: st.sessionMap, // v0.114: карта внутри сейва — восстановление без библиотеки + донат-замены ячеек
    createdAt: Date.now(),
  };
  await idbPut('sessions', snap.id, snap);
  void idbGet; // сохраняем ссылку на импорт
  st.toast('Партия сохранена', 'ok');
}
