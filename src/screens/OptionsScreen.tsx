import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store';
import { Field, GhostBtn, Ic, Modal, Panel, PxBtn, Toggle } from '../ui';
import type { SpoilerMode } from '../types';
import type { GameOptions, SaveDef } from '../types';
import { idbAllKeys, idbClear, idbDelMany, idbDelRange, idbEach, exportLibrary, importLibrary } from '../db';
import { STORES } from '../db';
import { sfx } from '../sound';
import { downloadHostBat } from '../host/hostPackage';
import { bbDownload, bbInfo, bbList, bbSetModes, bbStart, bbStop, bbWipe, type BbFileMeta } from '../blackbox'; // v0.211 чёрный ящик
import { fetchTurnDoc, probeTurn } from '../turnDoc'; // v0.212 TURN-документ организатора
import { MUSIC_AUTHOR_URL, MUSIC_AUTHOR_YT, MUSIC_TITLES, probePlaylist, useMusic } from '../music';
import { CORES_YANDEX_URL } from '../yandexCores'; // v0.160: резерв ядер с Яндекс Диска автора
import KeyBinder from '../KeyBinder'; // v0.171: настройка управления ВСЕХ платформ прямо в Опциях
import type { PadFamily } from '../input';

const DEL_MODES: { key: 'instant' | 'confirm' | 'hold'; label: string; hint: string }[] = [
  { key: 'instant', label: 'Сразу', hint: 'клик по крестику удаляет сразу, как раньше' },
  { key: 'confirm', label: 'С окошком', hint: 'сначала окно-предупреждение (по умолчанию)' },
  { key: 'hold', label: 'Долгое нажатие', hint: 'удалит, только если держать крестик ~1 секунду' },
];

/* v0.70: режим спойлеров — папки ромов в «Запуске эмулятора» и в редакторе заданий,
   спойлер сохранений, панели и группы тайлов в редакторе карт */
const SPOILER_MODES: { key: SpoilerMode; label: string; hint: string }[] = [
  { key: 'remember', label: 'Запоминать', hint: 'программа помнит, что вы свернули/развернули, и восстанавливает при входе (по умолчанию)' },
  { key: 'collapsed', label: 'Всегда свёрнуты', hint: 'при входе в редактор всё свёрнуто — дальше разворачивайте что нужно' },
  { key: 'expanded', label: 'Всегда развёрнуты', hint: 'при входе в редактор всё развёрнуто — дальше можно сворачивать' },
];

/* v0.171: вкладки платформ в Опциях — «возможность изменения кнопок управления ВСЕХ платформ» */
const FAM_TABS: { fam: PadFamily; label: string }[] = [
  { fam: 'nes', label: 'NES · Game Boy' },
  { fam: 'sega', label: 'SEGA Genesis' },
  { fam: 'snes', label: 'SNES' },
  { fam: 'gba', label: 'GBA' },
  { fam: 'pce', label: 'PC Engine' },
  { fam: 'a26', label: 'Atari 2600' },
];

function KeyBinderAllFamilies() {
  const [fam, setFam] = useState<PadFamily>('nes');
  return (
    <div>
      <div className="flex flex-wrap gap-1.5 mb-3">
        {FAM_TABS.map((t) => (
          <button
            key={t.fam}
            onClick={() => { setFam(t.fam); sfx.hover(); }}
            className={`font-pixel text-[9px] px-2.5 py-1.5 border-2 transition-colors cursor-pointer ${fam === t.fam ? 'border-magma text-magma bg-magma/10' : 'border-edge2 text-dim hover:text-paper hover:border-edge2'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <KeyBinder mode={fam} />
    </div>
  );
}

export default function OptionsScreen() {
  const { options, setOptions, setScreen, toast, refresh, roms } = useApp();
  const [turnDocStatus, setTurnDocStatus] = useState(''); // v0.212 статус проверки TURN-документа

  /* v0.212: ручная проверка цепочки TURN: документ → проба каждого сервера → своё поле */
  const checkTurnDoc = async () => {
    setTurnDocStatus('проверяю…');
    const url = (options.turnDoc ?? '').trim();
    if (!url) { setTurnDocStatus('ссылка не задана (используется впечённая константа, если есть)'); return; }
    try {
      const doc = await fetchTurnDoc(url);
      const res = await Promise.all(doc.specs.map((s) => probeTurn(s)));
      const okDoc = res.filter(Boolean).length;
      let own = '';
      const first = (options.turn ?? '').trim().split(',')[0].trim();
      if (first) own = ` · своё поле: ${await probeTurn(first) ? 'работает' : 'НЕ работает'}`;
      setTurnDocStatus(`документ: ${doc.specs.length} сервер(ов), работают ${okDoc}${own}`);
      const good = okDoc > 0 || (doc.specs.length === 0 && !first);
      toast(`TURN проверен: документ ${okDoc}/${doc.specs.length}${own}`, good ? 'ok' : 'err');
    } catch (e) {
      setTurnDocStatus(`ошибка: ${String(e).slice(0, 90)}`);
      toast('TURN-документ не прочитан — проверь ссылку и доступ «по ссылке»', 'err');
    }
  };
  const [wipe, setWipe] = useState(false);
  const [wipeRoms, setWipeRoms] = useState(false);
  /* v0.83: фоновая музыка — тумблер, громкость и режим «где играть»; v0.84: + трек-статус,
     «следующий», «совсем рандомный рандом», кликабельный автор с предупреждением */
  const mEnabled = useMusic((s) => s.enabled);
  const mMode = useMusic((s) => s.mode);
  const mVolume = useMusic((s) => s.volume);
  const mStatus = useMusic((s) => s.status);
  const mError = useMusic((s) => s.error);
  const mTrack = useMusic((s) => s.track);
  const mWild = useMusic((s) => s.wild);
  const mResume = useMusic((s) => s.resume);
  const mCacheCount = useMusic((s) => s.cacheCount);
  const mCacheBytes = useMusic((s) => s.cacheBytes);
  const mSet = useMusic((s) => s.setEnabled);
  const mSetMode = useMusic((s) => s.setMode);
  const mSetVolume = useMusic((s) => s.setVolume);
  const mSetWild = useMusic((s) => s.setWild);
  const mSetResume = useMusic((s) => s.setResume);
  const mClearCache = useMusic((s) => s.clearCache);
  const mNext = useMusic((s) => s.next);
  const [askUrl, setAskUrl] = useState(''); // какой внешний адрес собираемся открыть (окно-предупреждение)
  const iconFileRef = useRef<HTMLInputElement | null>(null); // v0.100: выбор файла мини-иконки игрока

  /* v0.100 МИНИ-ИКОНКА игрока: файл с компа → canvas ≤ 64×64 (пиксель-арт не размывается) →
     PNG; если PNG велик (фото) — JPEG. Держим размер маленьким: иконка уезжает всем
     игрокам сообщением при подключении */
  const pickIconFile = (file: File) => {
    if (!file.type.startsWith('image/')) { toast('Это не картинка', 'err'); sfx.fail(); return; }
    const rd = new FileReader();
    rd.onload = () => {
      const img = new Image();
      img.onload = () => {
        const mx = Math.max(img.width || 1, img.height || 1);
        const k = Math.min(1, 64 / mx);
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(img.width * k));
        cv.height = Math.max(1, Math.round(img.height * k));
        const cx = cv.getContext('2d')!;
        cx.imageSmoothingEnabled = false;
        cx.drawImage(img, 0, 0, cv.width, cv.height);
        let url = cv.toDataURL('image/png');
        if (url.length > 24 * 1024) url = cv.toDataURL('image/jpeg', 0.85); // фото — в JPEG
        if (url.length > 24 * 1024) { toast('Картинка слишком велика — возьмите поменьше', 'err'); sfx.fail(); return; }
        setOptions({ pIcon: url });
        sfx.coin();
        toast('Мини-иконка сохранена — остальные увидят её при подключении к комнате', 'ok');
      };
      img.onerror = () => { toast('Не удалось прочитать картинку', 'err'); sfx.fail(); };
      img.src = String(rd.result);
    };
    rd.readAsDataURL(file);
  };

  // Экспорт всей библиотеки (карты, тайлы, ромы, сохранения, фишки) в один файл
  const doExport = async () => {
    try {
      const json = await exportLibrary();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `retropolia-library-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      sfx.coin();
      toast('Библиотека выгружена в файл', 'ok');
    } catch {
      toast('Не удалось экспортировать библиотеку', 'err');
    }
  };

  // Импорт библиотеки из файла (слияние с текущей)
  const doImport = async (file: File) => {
    try {
      const text = await file.text();
      const n = await importLibrary(text);
      await refresh();
      sfx.success();
      toast(`Импортировано объектов: ${n}`, 'ok');
    } catch (e) {
      sfx.fail();
      toast(e instanceof Error ? e.message : 'Неверный файл библиотеки', 'err');
    }
  };

  /* v0.158: очистка библиотеки МГНОВЕННАЯ — одна команда clear() на каждое хранилище
     (раньше всё читалось в память и удалялось по одной записи — с 16 000 ромов вкладка зависала) */
  const doWipe = async () => {
    for (const s of STORES) await idbClear(s);
    await refresh();
    setWipe(false);
    sfx.fail();
    toast('Библиотека очищена', 'err');
  };

  /* v0.158: СБРОС БАЗЫ РОМОВ (заказчик залил 16 000 ромов и захотел всё это убрать,
     не тронув карты): удаляются ВСЕ ромы, их двоичные данные и их сохранения;
     карты, тайлы, фишки, анимации и челленджи ОСТАЮТСЯ. Мгновенно — одна-две транзакции.
     ВАЖНО: ключи читаем ПРЯМО ИЗ БД, а не из списка на экране — сброс должен работать,
     даже если список отстал от хранилища; блобы ромов удаляем ДИАПАЗОНОМ «rom-…» —
     так уйдут и осиротевшие блобы, оставшиеся от сбоев прежних версий. */
  const doWipeRoms = async () => {
    const romKeys = await idbAllKeys('roms');
    const romSet = new Set(romKeys);
    /* v0.166: сохранения проходим КУРСОРОМ (idbEach) — раньше idbAll тащил ВСЕ состояния
       эмулятора в память прямо в момент «лечения», и на тяжёлой базе кнопка сама могла
       задушить вкладку; теперь пик памяти — одна запись */
    const orphanSaves: string[] = [];
    await idbEach<SaveDef>('saves', (key, value) => {
      if (value?.romId && romSet.has(value.romId)) orphanSaves.push(key);
    });
    await idbDelRange('blobs', 'rom-', 'rom-\uffff');
    await idbDelMany('saves', orphanSaves);
    await idbClear('roms');
    await refresh();
    setWipeRoms(false);
    sfx.fail();
    toast(`База ромов сброшена: удалено ромов ${romKeys.length}${orphanSaves.length ? ` · сохранений ${orphanSaves.length}` : ''} — карты и всё остальное не тронуты`, 'err');
  };

  return (
    <div className="h-full crt-grid-bg overflow-y-auto">
      <div className="max-w-3xl mx-auto px-6 py-8">
        <div className="flex items-center gap-4 mb-6">
          <GhostBtn onClick={() => setScreen('menu')}>{Ic.back(14)} Меню</GhostBtn>
          <h1 className="font-display text-2xl uppercase tracking-wider text-gold flex items-center gap-3">
            <span className="text-gold">{Ic.gear(22)}</span> Опции
          </h1>
        </div>

        <div className="grid md:grid-cols-2 gap-5">
          <Panel title="Игрок" icon={Ic.users(16)} className="slide-up">
            <div className="p-4 space-y-4">
              <Field label="Имя в комнате">
                <input
                  className="field-in w-full px-3 py-2 font-display uppercase text-sm tracking-wide"
                  maxLength={14}
                  value={options.name}
                  onChange={(e) => setOptions({ name: e.target.value.toUpperCase() })}
                />
              </Field>
              {/* v0.100 МИНИ-ИКОНКА: картинка рядом с именем в шапке партии, в лобби и в окнах заданий */}
              <div>
                <span className="tick-label block mb-2">Мини-иконка (рядом с именем в игре)</span>
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="w-10 h-10 shrink-0 border-2 border-edge flex items-center justify-center" style={{ background: 'repeating-conic-gradient(#1a2244 0 25%, #10142a 0 50%) 0 0 / 10px 10px' }} title={options.pIcon ? 'Ваша мини-иконка' : 'Иконка не выбрана — видно цветную плашку'}>
                    {options.pIcon
                      ? <img src={options.pIcon} alt="иконка" className="w-full h-full object-contain" style={{ imageRendering: 'pixelated' }} />
                      : <span className="font-pixel text-[8px] text-faint">НЕТ</span>}
                  </span>
                  <input
                    ref={iconFileRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) pickIconFile(f);
                      e.target.value = ''; // тот же файл можно выбрать повторно
                    }}
                  />
                  <GhostBtn small onClick={() => iconFileRef.current?.click()}>{Ic.plus(12)} Выбрать картинку</GhostBtn>
                  {options.pIcon && (
                    <GhostBtn small onClick={() => { setOptions({ pIcon: undefined }); sfx.hover(); toast('Мини-иконка убрана', 'info'); }}>✕ Убрать</GhostBtn>
                  )}
                </div>
                <p className="text-[10px] text-faint mt-2 leading-relaxed">
                  Картинка сжимается до 64×64. Видна у вашего имени в шапке партии, в лобби и в окнах заданий (во всех режимах).
                  Остальным игрокам уходит при подключении к комнате — если поменяли иконку в середине партии, переподключитесь (или пересоздайте комнату).
                </p>
              </div>
              <p className="text-[11px] text-dim leading-relaxed">
                Имя видно в лобби, в журнале партии и в подписи трансляции.
                {/* v0.180: про ник в облачной базе сохранений больше НИЧЕГО нет (заказчик:
                    «что бы даже ник игрока не записывался у меня на сайте») — ника в базе
                    нет ни в путях, ни в карточках, ни в имени ZIP. Имя в комнате нужно
                    только для партий. */}
              </p>
            </div>
          </Panel>

          <Panel title="Звук" icon={Ic.gear(16)} accent="var(--color-teal)" className="slide-up">
            <div className="p-4 space-y-4">
              <div>
                <span className="tick-label block mb-2">Эффекты интерфейса · {Math.round(options.volume * 100)}%</span>
                <input
                  type="range" min={0} max={1} step={0.05}
                  value={options.volume}
                  onChange={(e) => setOptions({ volume: Number(e.target.value) })}
                  onMouseUp={() => sfx.coin()}
                  className="w-full"
                />
              </div>
              {/* v0.133: отдельная громкость реплик Френди (FRENDY) и разговора агентов в эпилоге */}
              <div className="border-t-2 border-edge pt-3">
                <span className="tick-label block mb-2">Голос Френди (реплики FRENDY) · {Math.round((typeof options.frendyVol === 'number' ? options.frendyVol : 1) * 100)}%</span>
                <input
                  type="range" min={0} max={1.5} step={0.05}
                  value={typeof options.frendyVol === 'number' ? options.frendyVol : 1}
                  onChange={(e) => setOptions({ frendyVol: Number(e.target.value) })}
                  onMouseUp={() => sfx.hover()}
                  className="w-full"
                  aria-label="Громкость реплик Френди"
                />
                <p className="text-[10px] text-faint leading-relaxed mt-1.5">
                  Фразочки охоты, реплики кат-сцен (интро/победа/стингер) и разговор агентов Альдера и Скаллер.
                  Не зависит от «Эффектов интерфейса». Выше 100% — усиление: до 150%.
                </p>
              </div>
              <div className="border-t-2 border-edge pt-3">
                <p className="text-[10px] text-faint leading-relaxed">
                  Звук эмуляторов (NES и SEGA) регулируется ползунком «Звук эмулятора» рядом с окном эмулятора —
                  в челлендже и на странице запуска. Применяется на лету, отдельно от эффектов интерфейса.
                </p>
              </div>
            </div>
          </Panel>

          <Panel title="Музыка" icon={Ic.volume(16)} accent="var(--color-teal)" className="slide-up md:col-span-2">
            <div className="p-4 space-y-4">
              <Toggle
                checked={mEnabled}
                onChange={(v) => mSet(v)}
                label="Фоновая музыка (Яндекс.Диск)"
                hint="Ретро-миксы Dj Berto: 7 Dendy minimix + 2 RetroGame MIX. Треки выбираются случайно и не повторяют предыдущий; уходя в тишину — пауза, вернулись — продолжение с того же места; после F5 плеер продолжит тот же трек с того же места. Прослушанный трек сохраняется на компьютере и дальше играет локально, без скачиваний. В партии, подключении, создании, запуске ромов и обучении — тишина."
              />
              <div className="flex items-center gap-3 flex-wrap">
                <span className="font-pixel text-[9px] text-faint">🔉</span>
                <input
                  type="range" min={0} max={1} step={0.05} value={mVolume}
                  onChange={(e) => mSetVolume(Number(e.target.value))}
                  title={`Громкость музыки: ${Math.round(mVolume * 100)}%`}
                  className="w-40 accent-[#ffcf3f] cursor-pointer"
                  aria-label="Громкость музыки"
                />
                <span className="font-pixel text-[8px] text-faint w-9 text-right">{Math.round(mVolume * 100)}%</span>
                <span className="tick-label text-faint">громкость музыки (не действует на озвучку обучения и звуки игры)</span>
              </div>
              <div>
                <div className="tick-label mb-1.5">Где играть музыку</div>
                <div className="grid sm:grid-cols-2 gap-2">
                  {([
                    ['title', 'Только на титульном экране', 'Музыка звучит только в главном меню: открыли сайт — играет, ушли в любой раздел — пауза, вернулись — продолжение'],
                    ['everywhere', 'Везде, кроме создания игры и подключения', 'Меню, редакторы, опции — с музыкой; создание игры, подключение, лобби, партия, запуск ромов и обучение — тишина'],
                  ] as ['title' | 'everywhere', string, string][]).map(([mode, lbl, hint]) => (
                    <button
                      key={mode}
                      onClick={() => { mSetMode(mode); sfx.hover(); }}
                      title={hint}
                      className={`text-left px-3 py-2 border-2 transition-colors cursor-pointer ${mMode === mode ? 'border-teal bg-teal/10' : 'border-edge hover:border-edge2'}`}
                    >
                      <div className={`font-display text-[11px] uppercase ${mMode === mode ? 'text-teal' : 'text-paper'}`}>{lbl}</div>
                      <div className="text-[10px] text-dim mt-0.5 leading-snug">{hint}</div>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="tick-label mb-1.5">После тишины</div>
                <div className="grid sm:grid-cols-2 gap-2">
                  {([
                    ['same', 'Продолжать ту же мелодию', 'Вернулись из тишины (партия, подключение, обучение) — трек продолжается с того места, где остановился'],
                    ['new', 'Включать новую мелодию', 'Вернулись из тишины — включается случайный новый трек (со случайного места, если включён «рандомный рандом»). По умолчанию (v0.87.0)'],
                  ] as ['same' | 'new', string, string][]).map(([r, lbl, hint]) => (
                    <button
                      key={r}
                      onClick={() => { mSetResume(r); sfx.hover(); }}
                      title={hint}
                      className={`text-left px-3 py-2 border-2 transition-colors cursor-pointer ${mResume === r ? 'border-teal bg-teal/10' : 'border-edge hover:border-edge2'}`}
                    >
                      <div className={`font-display text-[11px] uppercase ${mResume === r ? 'text-teal' : 'text-paper'}`}>{lbl}</div>
                      <div className="text-[10px] text-dim mt-0.5 leading-snug">{hint}</div>
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="font-pixel text-[9px] text-teal">▶</span>
                <span className="font-display text-[11px] text-paper" title={mTrack}>
                  {mTrack || '— трек ещё не выбран —'}
                </span>
                <span className={`tick-label ${mStatus === 'playing' ? 'text-teal' : mStatus === 'error' ? 'text-coral' : 'text-faint'}`}>
                  {{ resolving: 'подключаюсь к Диску…', playing: 'играет', paused: 'пауза (экран вне списка)', error: `ошибка: ${mError}`, idle: 'выключена' }[mStatus]}
                </span>
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                <PxBtn small color="teal" onClick={() => mNext()} title="Включить следующий трек (случайный)">
                  ⏭ Следующий трек
                </PxBtn>
                <PxBtn small color="teal" onClick={() => {
                  toast('Проверяю плейлист на Яндекс.Диске…', 'info');
                  void probePlaylist().then(({ ok, fail }) => {
                    toast(ok ? `Плейлист жив: треков доступно ${ok}${fail ? `, недоступно ${fail}` : ''}` : 'Яндекс.Диск не отвечает — проверь интернет или ссылки треков', ok ? 'ok' : 'err');
                  });
                }}>
                  {Ic.rotate(13)} Проверить плейлист
                </PxBtn>
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                <span
                  className="tick-label text-faint"
                  title="Первое прослушивание стримится с Диска и одновременно сохраняется на компьютер; дальше трек играет локально, без скачиваний"
                >
                  В кэше компьютера: {mCacheCount} из {MUSIC_TITLES.length} треков ({Math.round(mCacheBytes / 1048576)} МБ)
                </span>
                <PxBtn
                  small
                  onClick={() => { void mClearCache().then(() => toast('Кэш музыки очищен — треки снова будут скачиваться с Диска', 'ok')); }}
                  title="Стереть сохранённые на компьютере треки"
                >
                  {Ic.trash(13)} Очистить кэш
                </PxBtn>
              </div>
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox" checked={mWild}
                  onChange={(e) => mSetWild(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-[#ffcf3f] cursor-pointer shrink-0"
                />
                <span>
                  <span className="font-display text-[11px] text-paper uppercase">Совсем рандомный рандом</span>
                  <span className="block text-[10px] text-dim mt-0.5 leading-snug">
                    каждый новый трек стартует со СЛУЧАЙНОГО места (а не с начала), и раз в 3–7 минут мелодия сама
                    переключается на другой случайный трек в случайном месте — улучшенный рандом
                  </span>
                </span>
              </label>
              <p className="text-[11px] text-faint leading-relaxed">
                Треки не вшиты в сайт — первый раз они стримятся с Яндекс.Диска и одновременно сохраняются на компьютер
                (кэш браузера), все следующие разы играют локально, без скачиваний. Музыка стартует после первого
                клика/клавиши (так требует браузер; если браузер разрешает автоплей — после F5 заиграет сразу, продолжив
                тот же трек с того же места); при переходе в тишину ставится на паузу и продолжается с того же места,
                треки идут в случайном порядке. Внизу экрана при старте музыки выезжает микро-плеер: название трека,
                «следующий» и громкость (наведите мышь — не уедет). Автор музыки:{' '}
                <button
                  onClick={() => setAskUrl(MUSIC_AUTHOR_URL)}
                  className="text-teal underline decoration-dotted hover:text-[#7ee7d0] cursor-pointer"
                  title="Открыть сайт автора (с предупреждением)"
                >
                  Dj Berto — Dendy (NES) minimixes
                </button>
                , его{' '}
                <button
                  onClick={() => setAskUrl(MUSIC_AUTHOR_YT)}
                  className="text-teal underline decoration-dotted hover:text-[#7ee7d0] cursor-pointer"
                  title="Открыть YouTube-канал автора (с предупреждением)"
                >
                  YouTube-канал @DJ_Berto
                </button>{' '}
                (все {MUSIC_TITLES.length} треков: {MUSIC_TITLES.join(' · ')}). Источник: Яндекс.Диск автора проекта.
              </p>
            </div>
          </Panel>
          <Panel title="Партия" icon={Ic.eye(16)} accent="var(--color-teal)" className="slide-up md:col-span-2">
            <div className="p-4 space-y-3">
              <Toggle
                checked={options.broadcast}
                onChange={(v) => setOptions({ broadcast: v })}
                label="Трансляция эмулятора"
                hint="Другие игроки видят экран активного игрока"
              />
              {options.broadcast && (
                <div className="flex items-center justify-between gap-4 pl-4 border-l-[3px] border-edge slide-up">
                  <div>
                    <span className="font-display text-[12px] uppercase text-paper">Кадров в секунду</span>
                    <div className="text-[10px] text-faint mt-0.5">Больше FPS — плавнее картинка у зрителей, больше трафик. Дефолт 30 (v0.100), максимум 60</div>
                  </div>
                  <div className="flex gap-1">
                    {[5, 10, 15, 20, 30, 45, 60].map((f) => (
                      <button
                        key={f}
                        onClick={() => { setOptions({ streamFps: f }); sfx.hover(); }}
                        className={`w-10 h-9 border-2 font-pixel text-[9px] transition-colors cursor-pointer ${
                          options.streamFps === f ? 'border-teal text-teal bg-teal/10' : 'border-edge text-dim hover:border-edge2 hover:text-paper'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <Toggle
                checked={options.autoReloadOnViolation}
                onChange={(v) => setOptions({ autoReloadOnViolation: v })}
                label="Авто-перезагрузка при нарушении"
                hint="Если все соперники нажали «Нарушил» — сохранение грузится само"
              />
              <Toggle
                checked={options.showCellNumbers}
                onChange={(v) => setOptions({ showCellNumbers: v })}
                label="Номера ячеек на поле"
                hint="Нумерация нужна карточкам-телепортам"
              />
              <Toggle
                checked={options.followZoom}
                onChange={(v) => setOptions({ followZoom: v })}
                label="Приближение камеры при движении"
                hint="ВЫКЛ (по умолчанию) — камера едет за фишкой без зума: карта не «наезжает» в самый интересный момент. ВКЛ — как раньше: во время движения камера приближается ×1.5"
              />
              {/* v0.187: АВТОПАУЗА ПОСЛЕ ЗАГРУЗКИ СОХРАНЕНИЯ — две раздельные опции, обе ВКЛ по умолчанию */}
              <Toggle
                checked={options.pauseOnTaskStart ?? true}
                onChange={(v) => setOptions({ pauseOnTaskStart: v })}
                label="Пауза при старте задания"
                hint="ВКЛ (по умолчанию): в окне задания после «Запуск задания»/«Старт игры» эмулятор сразу стоит на паузе — спокойно прочитайте задание и приготовьтесь; игра пойдёт по кнопке «Продолжить». Выключите, если хотите, чтобы игра стартовала сразу"
              />
              <Toggle
                checked={options.pauseOnSaveLoad ?? false}
                onChange={(v) => setOptions({ pauseOnSaveLoad: v })}
                label="Пауза при загрузке сохранения"
                hint="ВЫКЛ (по умолчанию с 0.197): в «Запуске эмулятора» сохранение после загрузки сразу играется. ВКЛ — загрузка (клик по карточке, «⚡ Быстрая загрузка», F6) ставит эмулятор на паузу — осмотритесь и проверьте место; снимается кнопкой «Пауза» рядом"
              />
              {/* v0.197: ТЕНИ ПОД ПЕРСОНАЖАМИ И ПРИСТАВКАМИ — ВЫКЛ по умолчанию (заказчик:
                  «убрать тень под френди и фишками, молдером и Салли, а так же приставками,
                  боссами… добавь переключатель, пусть по дефолту будет выключено») */}
              <Toggle
                checked={options.entityShadows ?? false}
                onChange={(v) => setOptions({ entityShadows: v })}
                label="Тени под персонажами и приставками"
                hint="ВЫКЛ (по умолчанию): под Френди, фишками игроков, микросхемами, агентами Молдером и Салли и приставками тени НЕ рисуются — чище и ярче. ВКЛ — мягкие овальные тени под этими объектами возвращаются, как было раньше"
              />
              {/* v0.198: ЗАМОРОЗКА КАДРА ДОСКИ ВО ВРЕМЯ ЗАДАНИЯ — ВКЛ по умолчанию (кандидат из backlog v0.194) */}
              <Toggle
                checked={options.freezeBoardInTask ?? true}
                onChange={(v) => setOptions({ freezeBoardInTask: v })}
                label="Заморозка кадра доски во время задания"
                hint="ВКЛ (по умолчанию): пока окно задания открыто, доска НЕ перерисовывается — канвас держит последний кадр, всё время процессора отдано эмулятору, игра в задании идёт заметно плавнее; после закрытия задания доска оживает сама. В RUBG заморозки НЕТ никогда (v0.199, заказчик: «в RUBG надо краем глаза следить, что кто-то к тебе подходит на фоне») — доска живёт; замораживают только личные задания (QUEST/Френди) и классический челлендж. ВЫКЛ — доска никогда не замораживается"
              />
              {/* v0.142: ОТОБРАЖЕНИЕ ИСТОРИИ СОБЫТИЙ — 4 режима углового лога (действует во всех режимах партии) */}
              <div>
                <div className="tick-label mb-1.5">История событий на поле (лог в левом нижнем углу)</div>
                <div className="grid sm:grid-cols-2 gap-2">
                  {([
                    ['full', 'Как сейчас (6 строк)', 'В углу всегда видны последние 6 событий и строка «Просмотреть всю историю» — как было до v0.142'],
                    ['last', 'Только последнее', 'Компактно: одно последнее событие и строка «Просмотреть всю историю» — лог занимает минимум места'],
                    ['timed', 'Показ 10 секунд', 'Каждое событие появляется, висит 10 секунд и исчезает; САМАЯ СВЕЖАЯ строка остаётся, строка истории — на месте'],
                    ['timedQuiet', 'Тихий (для скриншотов)', 'Через 10 секунд исчезает ВСЁ, включая свежее событие; строка «Просмотреть всю историю» появляется, только если на неё навести мышь (тап по её месту на телефоне сразу открывает историю)'],
                  ] as [NonNullable<GameOptions['eventLog']>, string, string][]).map(([mode, lbl, hint]) => (
                    <button
                      key={mode}
                      onClick={() => { setOptions({ eventLog: mode }); sfx.hover(); }}
                      title={hint}
                      className={`text-left px-3 py-2 border-2 transition-colors cursor-pointer ${options.eventLog === mode ? 'border-teal bg-teal/10' : 'border-edge hover:border-edge2'}`}
                    >
                      <div className={`font-display text-[11px] uppercase ${options.eventLog === mode ? 'text-teal' : 'text-paper'}`}>{lbl}</div>
                      <div className="text-[10px] text-dim mt-0.5 leading-snug">{hint}</div>
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-faint mt-2 leading-relaxed">
                  Настройка локальная — действует во всех режимах партии (Ретрополия, Джёрни, QUEST, VERSUS, RUBG, FRENDY).
                  Вся история по-прежнему доступна через «Просмотреть всю историю»: скролл, поиск и время каждого события.
                </p>
              </div>
            </div>
          </Panel>

          <Panel title="Редакторы" icon={Ic.pen(16)} accent="var(--color-gold)" className="slide-up md:col-span-2">
            <div className="p-4 space-y-3">
              <div>
                <span className="font-display text-[12px] uppercase text-paper">Удаление в редакторах</span>
                <div className="text-[10px] text-faint mt-0.5 mb-2">Как работают крестики ✕ и урны 🗑 у тайлов, папок, фишек, анимаций, квизов, карт, ромов, сохранений, карточек и партий</div>
                <div className="grid sm:grid-cols-3 gap-2">
                  {DEL_MODES.map((m) => (
                    <button
                      key={m.key}
                      onClick={() => { setOptions({ delMode: m.key }); sfx.hover(); }}
                      className={`text-left px-3 py-2 border-2 transition-colors cursor-pointer ${options.delMode === m.key ? 'border-gold bg-gold/10' : 'border-edge hover:border-edge2'}`}
                    >
                      <div className={`font-display text-[11px] uppercase ${options.delMode === m.key ? 'text-gold' : 'text-paper'}`}>{m.label}</div>
                      <div className="text-[10px] text-dim mt-0.5 leading-snug">{m.hint}</div>
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-faint mt-2 leading-relaxed">
                  Случайно удалили не то? Нажмите Ctrl+Z — вернётся именно ПОСЛЕДНЯЯ удалённая вещь (на один шаг назад),
                  даже если её стёрли ластиком или удалили клавишей Delete. Режим действует и на клавишу Delete, и на кнопки
                  «Удалить» в панелях тайла/анимации: при «окошке» или «удержании» клавиша Delete не удаляет мгновенно.
                  Ластики (в редакторе карт и в пиксель-редакторе) работают как раньше — всегда сразу, на них настройка не влияет.
                </p>
              </div>
              <div>
                <span className="font-display text-[12px] uppercase text-paper">Спойлеры (сворачиваемые панели)</span>
                <div className="text-[10px] text-faint mt-0.5 mb-2">Папки ромов в «Запуске эмулятора» и в редакторе заданий, спойлер сохранений, панели и группы тайлов в редакторе карт</div>
                <div className="grid sm:grid-cols-3 gap-2">
                  {SPOILER_MODES.map((m) => (
                    <button
                      key={m.key}
                      onClick={() => { setOptions({ spoilerMode: m.key }); sfx.hover(); }}
                      className={`text-left px-3 py-2 border-2 transition-colors cursor-pointer ${options.spoilerMode === m.key ? 'border-gold bg-gold/10' : 'border-edge hover:border-edge2'}`}
                    >
                      <div className={`font-display text-[11px] uppercase ${options.spoilerMode === m.key ? 'text-gold' : 'text-paper'}`}>{m.label}</div>
                      <div className="text-[10px] text-dim mt-0.5 leading-snug">{m.hint}</div>
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-faint mt-2 leading-relaxed">
                  Режим задаёт вид спойлеров ТОЛЬКО в момент входа в редактор (редактор сохранений, редактор карт, «Запуск эмулятора»):
                  «Всегда свёрнуты» — при входе всё свёрнуто, дальше разворачивайте нужное свободно; «Всегда развёрнуты» —
                  при входе всё развёрнуто, дальше можно сворачивать; «Запоминать» — программа помнит, какие спойлеры вы свернули
                  и развернули, и восстанавливает это при следующем входе. Переключать спойлеры можно при любом режиме —
                  зажимать их навсегда никто не будет. Группы тайлов в редакторе карт хранят свёрнутость прямо в карте.
                </p>
              </div>
            </div>
          </Panel>

          <Panel title="Экран и фильтры" icon={Ic.eye(16)} accent="var(--color-magma)" className="slide-up md:col-span-2">
            <div className="p-4 space-y-3">
              <p className="text-[10px] text-faint leading-relaxed">
                Фильтры работают и в ПОЛНОМ ЭКРАНЕ эмулятора (v0.56 — больше не пропадают). ПО УМОЛЧАНИЮ:
                полосатый фильтр (сканлайны CRT) ВКЛЮЧЁН, все NTSC-режимы ВЫКЛЮЧЕНЫ (v0.58) — включайте, если хочется.
                «Мягкий CRT» (v0.57) размывает САМ КАДР внутри эмулятора — цвета чуть теплеют, картинка становится мягкой,
                как на старом телевизоре. «Композит NES» (v0.91; ускорен в v0.92, цвета выправлены в v0.93, читаемость
                возвращена в v0.94) — честная имитация композитного видеовыхода NES, как у приставки, подключённой к
                телевизору: цвет модулируется на поднесущую (240° на пиксель), точная демодуляция без искажения оттенков,
                «dot crawl» и радужные кромки на границах цветов; яркость (v0.94) идёт отдельным каналом и НЕ размывается —
                текст и мелкие детали чёткие, как без фильтра.
                Ниже также выбор
                полос кат-сцен (по умолчанию — «растворяющиеся», как в PS1 Resident Evil и Dino Crisis 2).
              </p>
              <Toggle
                checked={options.scanlines !== false}
                onChange={(v) => setOptions({ scanlines: v })}
                label="Полосатый фильтр (сканлайны CRT)"
                hint="Тонкие горизонтальные полосы как на ЭЛТ-мониторе — тот вид, что был у сайта всегда; выключите, если мешают"
              />
              <div>
                <div className="tick-label mb-1.5">NES NTSC фильтр — режим</div>
                <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {([
                    [0, 'Выключен (по умолчанию)', 'Обычная чёткая картинка без наложений — фильтр не активен, пока вы сами его не включите'],
                    [1, 'Полосатый (старый)', 'Прежний фильтр v0.56: RGB-триады и лёгкое мерцание поверх картинки'],
                    [2, 'Мягкий CRT (новый)', 'Цвета чуть теплеют и «растекаются», лёгкая мягкость кадра и свечение — как на ЭЛТ-телевизоре; фильтр применяется к самому кадру эмулятора'],
                    [3, 'Композит NES', 'Честная имитация композитного выхода NES, как у телевизора: цвет едет на поднесущей, как в настоящем сигнале (240° на пиксель), демодуляция точная — цвета ровно палитра приставки, «dot crawl», радужные кромки и мягкое смешение на переходах; яркость не размывается (v0.94) — текст и детали чёткие. В родном разрешении приставки; быстро; если компьютеру тяжело — сам переключится на «Мягкий CRT»'],
                  ] as [0 | 1 | 2 | 3, string, string][]).map(([mode, lbl, hint]) => (
                    <button
                      key={mode}
                      onClick={() => { setOptions({ ntscMode: mode }); sfx.hover(); }}
                      title={hint}
                      className={`text-left px-3 py-2 border-2 transition-colors cursor-pointer ${options.ntscMode === mode ? 'border-magma bg-magma/10' : 'border-edge hover:border-edge2'}`}
                    >
                      <div className={`font-display text-[11px] uppercase ${options.ntscMode === mode ? 'text-magma' : 'text-paper'}`}>{lbl}</div>
                      <div className="text-[10px] text-dim mt-0.5 leading-snug">{hint}</div>
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-faint mt-2 leading-relaxed">
                  Раньше (v0.56) этот фильтр был галочкой и «не действовал на картинку»: его слой не мог обработать
                  содержимое окна эмулятора. Теперь «Мягкий CRT» и «Композит NES» работают изнутри эмулятора — эффект виден
                  и в полном экране. «Композит NES» (v0.91) обрабатывает кадр попиксельно, как настоящий композитный выход
                  приставки; в v0.92 он считает всё в родном разрешении (256×240 у NES), поэтому не тормозит, а в v0.93
                  конвейер стал честным композитным: цвет модулируется на поднесущую и демодулируется обратно БЕЗ искажения
                  оттенков — зелёный остаётся зелёным, синий синим, а на границах цветов появляются те самые радужные кромки,
                  как у NES на телевизоре. Старый «Полосатый»
                  остался — выбирайте, какой больше нравится.
                </p>
              </div>
              <div>
                <div className="tick-label mb-1.5">Полосы кат-сцен (чёрные поля сверху и снизу)</div>
                <div className="grid sm:grid-cols-2 gap-2">
                  {([
                    ['dissolve', 'Растворяющиеся (по умолчанию)', 'Как в PS1 Resident Evil и Dino Crisis 2: СПЛОШНЫЕ полосы с чётким краем (без градиента) ПЛАВНО проявляются, растворяя кадр в чёрный, а в конце кат-сцены плавно тают'],
                    ['classic', 'Резкие (прежние)', 'Полосы выезжают сверху вниз и снизу вверх, в конце — плавно уезжают обратно (мгновенного исчезновения больше нет)'],
                  ] as ['dissolve' | 'classic', string, string][]).map(([mode, lbl, hint]) => (
                    <button
                      key={mode}
                      onClick={() => { setOptions({ cutBars: mode }); sfx.hover(); }}
                      title={hint}
                      className={`text-left px-3 py-2 border-2 transition-colors cursor-pointer ${options.cutBars === mode ? 'border-gold bg-gold/10' : 'border-edge hover:border-edge2'}`}
                    >
                      <div className={`font-display text-[11px] uppercase ${options.cutBars === mode ? 'text-gold' : 'text-paper'}`}>{lbl}</div>
                      <div className="text-[10px] text-dim mt-0.5 leading-snug">{hint}</div>
                    </button>
                  ))}
                </div>
              </div>
              {/* v0.121: счётчик FPS на экране эмулятора — зелёная цифра в углу окна; видна только владельцу (в трансляцию не уходит), включается на лету без перезапуска ядра */}
              <Toggle
                checked={options.showFps === true}
                onChange={(v) => setOptions({ showFps: v })}
                label="Счётчик FPS на экране эмулятора"
                hint="Зелёная цифра в правом верхнем углу окна эмулятора — сколько кадров в секунду реально рисуется: провисания под нагрузкой видно сразу. Виден только вам — в трансляцию и другим игрокам не уходит (трансляция снимает сам кадр игры); клики проходят сквозь счётчик; действует во всех эмуляторах, включая полный экран"
              />
            </div>
          </Panel>

          {/* v0.160: резервная загрузка ядер с Яндекс Диска автора — для тех, чей провайдер
              не даёт скачать большие файлы с сайта (зависание «0.0 МБ» у подписчика) */}
          <Panel title="Ядро эмулятора" icon={Ic.chip(16)} accent="var(--color-magma)" className="slide-up md:col-span-2">
            <div className="p-4 space-y-3">
              <p className="text-[10px] text-faint leading-relaxed">
                Ядра эмулятора лежат ПРЯМО НА САЙТЕ — интернет после первого запуска не нужен.
                Если у вашего провайдера большие файлы с сайта не качаются (загрузка ядра висит на
                «0.0 МБ»), включите галочку ниже — резерв докачает нужное ядро с публичной папки
                автора на Яндекс.Диске и подложит его браузеру — эмулятор запустится как ни в чём
                не бывало. Пока ядро качается нормально, галочка не нужна и резерв молчит.
              </p>
              <Toggle
                checked={options.coresYandex === true}
                onChange={(v) => setOptions({ coresYandex: v })}
                label="Резервная загрузка ядер с Яндекс Диска"
                hint="По умолчанию ВЫКЛЮЧЕНА — включайте, только если ядро эмулятора не качается с сайта (загрузка висит на «0.0 МБ»): приложение само докачает нужное ядро с публичной папки автора на Яндекс.Диске и подложит его браузеру. Если всё качается нормально — галочку не трогайте"
              />
              {!CORES_YANDEX_URL && (
                <p className="text-[10px] text-coral leading-relaxed">
                  Резервная папка ещё не подключена к сайту — галочка заработает в ближайшем обновлении.
                </p>
              )}
            </div>
          </Panel>

          <Panel title="Управление (все платформы)" icon={Ic.chip(16)} accent="var(--color-magma)" className="slide-up md:col-span-2">
            <div className="p-4">
              <p className="text-[12px] text-dim leading-relaxed mb-3">
                Клавиши и кнопки джойстика для КАЖДОЙ консоли — выберите платформу и нажмите на кнопку,
                которую хотите переназначить. Настройки живут в браузере, применяются сразу и действуют
                во всех играх и заданиях. Ниже — и глобальные кнопки поля (инвентарь, подъём, печь,
                быстрое сохранение…), и фиксированная мышь с джойстика с ползунком чувствительности.
                Геймпады (PS5 / Xbox / PC) поддерживаются автоматически.
              </p>
              {/* v0.171: табы платформ + живой редактор раскладок прямо в Опциях */}
              <KeyBinderAllFamilies />
            </div>
          </Panel>


          <Panel title="Как устроена связь" icon={Ic.globe(16)} accent="var(--color-sky)" className="slide-up md:col-span-2">
            <div className="p-4 text-[13px] text-dim leading-relaxed space-y-2">
              <p>
                <span className="text-sky font-display uppercase">Онлайн:</span> комнаты синхронизируются P2P через брокер PeerJS —
                код комнаты передаётся соперникам любым мессенджером. Хост партии — авторитетный узел: у всех должна быть
                одинаковая версия игры, иначе подключение будет отклонено.
              </p>
              <p>
                <span className="text-teal font-display uppercase">Локально:</span> параллельно работает tab-канал
                (BroadcastChannel) — откройте две вкладки браузера, чтобы мгновенно протестировать мультиплеер на одной машине.
              </p>
              {/* v0.165: ТУМБЛЕР СИНХРОНИЗАЦИИ ФИШЕК — решает хост комнаты (auto / classic / light) */}
              <div className="border-t-2 border-edge pt-3 mt-2">
                <div className="tick-label mb-1.5">Синхронизация фишек в онлайн-партии (переключатель хоста)</div>
                <div className="grid sm:grid-cols-3 gap-2">
                  {([
                    ['auto', 'Авто (рекомендуется)', 'До 4 игроков включительно — СТАРАЯ механика: каждый шаг фишки рассылает полное состояние партии (как годами). 5 и больше — лёгкая: шаги едут крошечными пакетами, полное состояние — только на события (квиз, карточка, босс…).'],
                    ['classic', 'Классика (полное состояние)', 'ВСЕГДА старая механика: полный state на каждый шаг — точь-в-точь как до v0.163. Самая прямолинейная синхронизация; при 6+ одновременно идущих хосту тяжело по сети.'],
                    ['light', 'Лёгкая (малые пакеты)', 'ВСЕГДА лёгкие пакеты движения: позиции едут якорями ~8 раз/с (батч 120 мс), события — полным состоянием, сверка партии каждые 3 секунды. Для больших компаний (QUIZowo, QUEST на 8).'],
                  ] as [NonNullable<GameOptions['netSync']>, string, string][]).map(([mode, lbl, hint]) => (
                    <button
                      key={mode}
                      onClick={() => { setOptions({ netSync: mode }); sfx.hover(); }}
                      title={hint}
                      className={`text-left px-3 py-2 border-2 transition-colors cursor-pointer ${(options.netSync ?? 'auto') === mode ? 'border-sky bg-sky/10' : 'border-edge hover:border-edge2'}`}
                    >
                      <div className={`font-display text-[11px] uppercase ${(options.netSync ?? 'auto') === mode ? 'text-sky' : 'text-paper'}`}>{lbl}</div>
                      <div className="text-[10px] text-dim mt-0.5 leading-snug">{hint}</div>
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-faint mt-2 leading-relaxed">
                  Действует, когда ты ХОСТ комнаты — хост решает, как рассылать шаги фишек всем игрокам. Сверка партии
                  (самолечение рассинхрона раз в 3 секунды) работает при любом положении. Зрители не считаются: в «Авто» важны только игроки.
                </p>
              </div>
              <div className="border-t-2 border-edge pt-3 mt-2">
                <Field label="Игровой хаб — приоритетный канал (если заполнен, PeerJS не используется)">
                  <input
                    className="field-in w-full px-3 py-2 font-display text-sm tracking-wide"
                    placeholder="https://xxxx-xxxx.trycloudflare.com"
                    value={options.relayHub}
                    onChange={(e) => setOptions({ relayHub: e.target.value.trim() })}
                  />
                </Field>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <PxBtn small color="sky" onClick={() => { downloadHostBat(); toast('retropolia-host.bat скачан — запустите его двойным кликом', 'ok'); }}>
                    {Ic.download(13)} Скачать сервер (стать хостом)
                  </PxBtn>
                </div>
                <p className="text-[11px] text-faint mt-2 leading-relaxed">
                  Самый простой способ: нажмите «Скачать сервер», запустите <span className="text-paper">retropolia-host.bat</span> — он сам
                  поставит туннель Cloudflare и <span className="text-paper">скопирует ссылку в буфер</span>. Вставьте её сюда (и в лобби
                  комнаты — там та же панель). Затем передайте соперникам <span className="text-paper">код комнаты</span> и этот адрес:
                  на «Подключении» теперь есть поле <span className="text-paper">«Адрес сервера»</span> — игроки вписывают код и адрес и сразу
                  открывают комнату через ваш хаб, в Опции лазить не нужно. Хаб пересылает весь трафик через компьютер хоста —
                  работает там, где облако PeerJS недоступно.
                </p>
                <div className="border-t-2 border-edge pt-3 mt-3">
                <Field label="Свой реле-сервер (если облако 0.peerjs.com недоступно)">
                  <input
                    className="field-in w-full px-3 py-2 font-display text-sm tracking-wide"
                    placeholder="пусто = облако PeerJS · имя.onrender.com · 192.168.1.10:9000"
                    value={options.relay}
                    onChange={(e) => setOptions({ relay: e.target.value.trim() })}
                  />
                </Field>
                <p className="text-[11px] text-faint mt-2 leading-relaxed">
                  Облако PeerJS иногда недоступно или перегружено. Поднимите свой сервер знакомств бесплатно на{' '}
                  <span className="text-sky font-display">Render</span> или <span className="text-sky font-display">Koyeb</span>{' '}
                  (пошагово — в <span className="text-paper">server/README.md</span>) и впишите сюда его имя вида{' '}
                  <span className="text-paper">moj-relay.onrender.com</span> — свой IP раздавать никому не надо.
                  Для игры в одной сети без интернета: <span className="text-sky font-display">npx peer --port 9000</span> → сюда{' '}
                  <span className="text-paper">IP:9000</span>.
                </p>
                </div>
                <div className="border-t-2 border-edge pt-3 mt-3">
                <Field label="TURN для жёсткого NAT (необязательно — только если P2P не пробивается)">
                  <input
                    className="field-in w-full px-3 py-2 font-display text-sm tracking-wide"
                    placeholder="user:pass@turn.example.com:3478 · несколько — через запятую"
                    value={options.turn}
                    onChange={(e) => setOptions({ turn: e.target.value.trim() })}
                  />
                </Field>
                <p className="text-[11px] text-faint mt-2 leading-relaxed">
                  P2P-соединение напрямую пробивается без TURN в большинстве домашних сетей (через STUN).
                  Если у обоих игроков мобильный интернет или корпоративный файрвол, нужен TURN-релеер:
                  бесплатный — в <span className="text-sky font-display">Cloudflare Calls TURN</span> (1 ТБ/мес, у вас уже есть
                  аккаунт Cloudflare) или свой <span className="text-sky font-display">coturn</span> на любом VPS. Формат:{' '}
                  <span className="text-paper">логин:пароль@адрес:порт</span>. Карта и ромы при P2P идут
                  напрямую между игроками кусочками — сервер только «знакомит».
                </p>
                {/* v0.212 TURN-ДОКУМЕНТ ОРГАНИЗАТОРА: все игроки читают его сами при входе
                   в комнату — игроку по дефолту нужен только код комнаты */}
                <Field label="TURN-документ организатора (Яндекс.Диск / прямой URL — необязательно)">
                  <input
                    className="field-in w-full px-3 py-2 font-display text-sm tracking-wide"
                    placeholder="https://disk.yandex.ru/i/… (доступ «по ссылке»)"
                    value={options.turnDoc ?? ''}
                    onChange={(e) => setOptions({ turnDoc: e.target.value.trim() })}
                  />
                </Field>
                <div className="flex items-center gap-3 flex-wrap">
                  <PxBtn small color="sky" onClick={() => { void checkTurnDoc(); }}>{Ic.globe(13)} Проверить TURN</PxBtn>
                  {turnDocStatus && <span className="tick-label text-dim">{turnDocStatus}</span>}
                </div>
                <p className="text-[11px] text-faint mt-2 leading-relaxed">
                  Приоритет автоматически: <span className="text-paper">документ организатора → своё поле → без TURN</span>.
                  Документ читает КАЖДЫЙ игрок при создании/входе в комнату (кэш 10 минут), каждый сервер проверяется
                  боевой пробой — нерабочий не применяется, загрузку сломать им нельзя. В документе — строки формата
                  игры: <span className="text-paper">логин:пароль@адрес:порт</span> (по одной в строке, # — комментарий).
                  Креды Cloudflare живут до 48 ч — обнови файл перед сессией.
                </p>
                </div>
              </div>
            </div>
          </Panel>

          {/* v0.211 ЧЁРНЫЙ ЯЩИК: локальный бортовой лог меню+игры для диагностики
             «у одного сохранение грузится, у другого нет» — всё в браузере, на сайт не уходит */}
          <Panel title="Чёрный ящик" icon={Ic.save(16)} accent="var(--color-magma)" className="slide-up md:col-span-2">
            <div className="p-4">
              <BlackBoxPanel />
            </div>
          </Panel>

          <Panel title="Данные" icon={Ic.save(16)} accent="var(--color-teal)" className="slide-up md:col-span-2">
            <div className="p-4 space-y-4">
              <p className="text-[13px] text-dim max-w-2xl leading-relaxed">
                Тайлы, карты, ромы, сохранения и фишки хранятся <span className="text-paper">в IndexedDB этого браузера</span> — не на
                сервере. Данные привязаны к адресу сайта: при переезде на новый домен или на другой компьютер перенесите библиотеку файлом.
              </p>
              <div className="flex items-center gap-3 flex-wrap">
                <PxBtn color="teal" onClick={() => void doExport()}>{Ic.download(14)} Экспорт библиотеки</PxBtn>
                <label className="btn-px btn-sky pixel-corners px-4 py-2 text-xs inline-flex items-center gap-2 cursor-pointer">
                  {Ic.upload(14)} Импорт библиотеки
                  <input
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void doImport(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <span className="w-px h-6 bg-edge" />
                <PxBtn color="coral" onClick={() => setWipeRoms(true)} title="Удалить все ромы, их данные и сохранения — карты, тайлы, фишки и челленджи останутся">{Ic.cart(14)} Сбросить базу ромов</PxBtn>
                <PxBtn color="coral" onClick={() => setWipe(true)}>{Ic.trash(14)} Очистить библиотеку</PxBtn>
              </div>
              <p className="text-[11px] text-faint">
                Экспорт скачивает один JSON-файл со всей библиотекой (ромы включены). Импорт сливает файл с текущей библиотекой —
                удобно переносить карты с localhost на опубликованный сайт и между компьютерами.
                «Сбросить базу ромов» стирает ТОЛЬКО ромы (и их сохранения) — если залили слишком много и всё стало тормозить;
                «Очистить библиотеку» стирает вообще всё (карты тоже).
              </p>
            </div>
          </Panel>
        </div>
      </div>

      {wipe && (
        <Modal title="Очистить библиотеку?" icon={Ic.trash(16)} onClose={() => setWipe(false)} w="max-w-md">
          <p className="text-sm text-dim mb-5">Будут удалены все тайлы, карты, ромы, сохранения и сессии. Отменить действие нельзя.</p>
          <div className="flex gap-3 justify-end">
            <GhostBtn onClick={() => setWipe(false)}>Отмена</GhostBtn>
            <PxBtn color="coral" onClick={doWipe}>Стереть всё</PxBtn>
          </div>
        </Modal>
      )}
      {wipeRoms && (
        <Modal title="Сбросить базу ромов?" icon={Ic.cart(16)} onClose={() => setWipeRoms(false)} w="max-w-md">
          <div className="p-1 space-y-4">
            <p className="text-[13px] text-paper leading-relaxed">
              Будут удалены <span className="text-coral font-display uppercase">ВСЕ ромы ({roms.length})</span>, их двоичные данные
              и их сохранения («Уровень N», «Босс N», «Моё задание», частные).
            </p>
            <p className="text-[12px] text-dim leading-relaxed">
              Карты, тайлы, фишки, анимации, звуки и челленджи <span className="text-paper">останутся на месте</span>.
              Задания, привязанные к ромам, попросят выбрать ром заново. Отменить действие нельзя.
            </p>
            <div className="flex gap-3 justify-end">
              <GhostBtn onClick={() => setWipeRoms(false)}>Отмена</GhostBtn>
              <PxBtn color="coral" onClick={doWipeRoms}>Сбросить ромы</PxBtn>
            </div>
          </div>
        </Modal>
      )}
      {askUrl !== '' && (
        <Modal title="Уходим с нашей странички?" icon={Ic.globe(16)} onClose={() => setAskUrl('')} w="max-w-md">
          <div className="p-4 space-y-4">
            <p className="text-[13px] text-dim leading-relaxed">
              Сейчас в новой вкладке откроется {askUrl === MUSIC_AUTHOR_YT ? 'YouTube-канал' : 'сайт'} автора музыки —{' '}
              <span className="text-paper font-display text-[12px] break-all">{askUrl}</span>.
              Вы покидаете нашу страничку и переходите во ВНЕШНЕЕ место, за содержание которого проект не отвечает.
            </p>
            <div className="flex items-center gap-2 flex-wrap">
              <PxBtn
                color="teal"
                onClick={() => { window.open(askUrl, '_blank', 'noopener,noreferrer'); setAskUrl(''); }}
              >
                {Ic.globe(13)} Открыть {askUrl === MUSIC_AUTHOR_YT ? 'YouTube' : 'сайт автора'}
              </PxBtn>
              <GhostBtn onClick={() => setAskUrl('')}>Остаться</GhostBtn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ---------- v0.211 ЧЁРНЫЙ ЯЩИК: панель записи/файлов (всё локально, IndexedDB) ---------- */

const BB_REASON: Record<string, string> = { manual: 'стоп записи', hour: 'час', limit: 'предел размера', exit: 'закрытие вкладки', session: 'сессия игры' };

function BlackBoxPanel() {
  const { options, setOptions, toast } = useApp();
  const [info, setInfo] = useState(bbInfo());
  const [files, setFiles] = useState<BbFileMeta[]>([]);
  const filesRef = useRef<BbFileMeta[]>([]);

  const refresh = () => { void bbList().then((f) => { filesRef.current = f; setFiles(f); }); };

  useEffect(() => {
    const tick = setInterval(() => setInfo(bbInfo()), 1000);
    refresh();
    return () => clearInterval(tick);
  }, []);

  const onStart = () => {
    bbStart({ opts: JSON.stringify(options).slice(0, 1600) }); // v0.212: снапшот опций в заголовке записи
    setInfo(bbInfo());
    toast('Чёрный ящик включён — пишу меню, сеть и игру', 'ok');
    sfx.success();
  };

  const onStop = () => {
    void bbStop('manual').then(() => {
      setInfo(bbInfo());
      refresh();
      toast('Запись завершена — файл в таблице ниже', 'ok');
    });
  };

  const onDownload = (id: string) => {
    void bbDownload(id).then((name) => {
      if (name) toast(`Скачан файл ${name}`, 'ok');
      else toast('Файл не найден', 'err');
    });
  };

  const onWipe = () => {
    if (!filesRef.current.length) { toast('Стирать нечего — записей нет', 'info'); return; }
    const ok = window.confirm(`Стереть ВСЕ записи чёрного ящика (${filesRef.current.length} шт.)?\nФайлы будут удалены с этого компьютера безвозвратно.`);
    if (!ok) return;
    void bbWipe().then((n) => {
      refresh();
      toast(`Стерто записей: ${n}`, 'ok');
    });
  };

  const mins = info.recording ? Math.max(0, Math.round((Date.now() - info.startedAt) / 60000)) : 0;
  const kb = (chars: number) => (chars >= 1024 ? `${(chars / 1024).toFixed(1)} КБ` : `${chars} Б`);

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-dim leading-relaxed">
        Бортовой самописец для поиска причин: «у одного сохранение грузится, у другого нет», «игра загрузилась
        сначала» и подобных. Пока запись включена, ведётся ОДНА непрерывная мастер-запись (делится только по часу
        или пределу размера), а при создании игры дополнительно пишется файл сессии. В лог идёт всё подряд: меню,
        лобби, клики кнопок, подключение, передача карты, загрузка рома и сохранения задания, таймлайн эмулятора
        (кто первый запустился — время каждого события абсолютное, файлы двух игроков сравниваются напрямую),
        краши. При старте записи пишется профиль устройства (телефон/ПК, ядра, память) и снапшот опций. Файлы хранятся{' '}
        <span className="text-paper">локально в этом браузере</span>, на сайт ничего не отправляется.
        Скачанный файл (.jsonl — открывается Блокнотом) пришлите автору вместе с описанием проблемы.
      </p>

      <div className="flex items-center gap-3 flex-wrap">
        {!info.recording ? (
          <PxBtn color="magma" onClick={onStart}>● Начать запись</PxBtn>
        ) : (
          <PxBtn color="teal" onClick={onStop}>■ Завершить запись (записать файл)</PxBtn>
        )}
        <span className={`tick-label ${info.recording ? 'text-coral' : 'text-faint'}`}>
          {info.recording
            ? `● ЗАПИСЬ ИДЁТ · ${mins} мин · ${info.lines} событий · ${kb(info.chars)}`
            : 'запись не ведётся'}
        </span>
      </div>

      <div className="space-y-2">
        <Toggle
          checked={options.bbHourly}
          onChange={(v) => { setOptions({ bbHourly: v }); bbSetModes({ hourly: v }); }}
          label="Файл каждый час записи"
          hint="Мастер-запись непрерывна; раз в час её текущая часть закрывается файлом «…-p1-hour.jsonl» и пишется дальше (удобно качать по частям). Выключишь — деление только по пределу размера."
        />
        <Toggle
          checked={options.bbSession}
          onChange={(v) => { setOptions({ bbSession: v }); bbSetModes({ session: v }); }}
          label="Файл по сессии игры (выход на «домик»)"
          hint="При создании/входе в комнату и при выходе на «домик» в мастер-запись пишутся метки сессии, а ДОПОЛНИТЕЛЬНО создаётся файл «…-session-КОД.jsonl» ровно с событиями этой сессии — общая запись не прерывается."
        />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-[12px] border-2 border-edge">
          <thead>
            <tr className="bg-[rgba(0,0,0,0.35)]">
              <th className="text-left px-2 py-1.5 font-display uppercase text-faint">Файл</th>
              <th className="text-left px-2 py-1.5 font-display uppercase text-faint">Записан</th>
              <th className="text-left px-2 py-1.5 font-display uppercase text-faint">Причина</th>
              <th className="text-right px-2 py-1.5 font-display uppercase text-faint">Событий</th>
              <th className="text-right px-2 py-1.5 font-display uppercase text-faint">Размер</th>
              <th className="px-2 py-1.5"></th>
            </tr>
          </thead>
          <tbody>
            {files.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-2 py-3 text-dim text-center">записей ещё нет — включите запись и повторите проблему</td>
              </tr>
            ) : files.map((f) => (
              <tr key={f.id} className="border-t-2 border-edge">
                <td className="px-2 py-1.5 font-pixel text-[10px] text-paper">{f.name}</td>
                <td className="px-2 py-1.5 text-dim">{new Date(f.startedAt).toLocaleString('ru-RU')}</td>
                <td className="px-2 py-1.5 text-dim">{BB_REASON[f.reason] ?? f.reason}</td>
                <td className="px-2 py-1.5 text-right text-dim">{f.lineCount}</td>
                <td className="px-2 py-1.5 text-right text-dim">{kb(f.chars)}</td>
                <td className="px-2 py-1.5 text-right">
                  <GhostBtn small onClick={() => onDownload(f.id)} title="Скачать файл на компьютер">↓</GhostBtn>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <PxBtn small color="coral" onClick={onWipe} title="Удалить все записанные файлы с этого компьютера">
          {Ic.trash(13)} Стереть все записи
        </PxBtn>
        <span className="tick-label text-faint">хранится последние 20 файлов — старые вытесняются сами</span>
      </div>
    </div>
  );
}
