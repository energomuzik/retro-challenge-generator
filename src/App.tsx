import { useEffect, useState } from 'react';
import { initApp, useApp } from './store';
import { initAutoHub } from './useGame'; // v0.214: авто-детект хаба на адресе страницы
import { Toasts } from './ui';
import { MiniPlayer } from './MiniPlayer';
import { setVolume, sfx } from './sound';
import { peekDeleted, undoLastDelete } from './delGuard';
import { initMusic, musicSync } from './music';
import MenuScreen from './screens/MenuScreen';
import MapEditor from './screens/MapEditor';
import TaskEditor from './screens/TaskEditor';
import QuizEditor from './screens/QuizEditor';
import TokenEditor from './screens/TokenEditor';
import QuestEditor from './screens/QuestEditor';
import EditorsHub from './screens/EditorsHub';
import EmulatorLauncher from './screens/EmulatorLauncher';
import OptionsScreen from './screens/OptionsScreen';
import TrainingScreen from './screens/TrainingScreen';
import GameScreen from './screens/GameScreen';
import ChallengeWizard from './screens/ChallengeWizard';
import { CreateScreen, JoinScreen, LoadScreen, LobbyScreen } from './screens/Lobby';
import { usePadMouse, usePadMouseToggle } from './padMouse'; // v0.171: мышь с джойстика — ВЕЗДЕ (меню, редакторы, окна)

export default function App() {
  const screen = useApp((s) => s.screen);
  const toasts = useApp((s) => s.toasts);
  const options = useApp((s) => s.options);
  const volume = options.volume;
  const [ready, setReady] = useState(false);

  /* v0.56: ФИЛЬТРЫ В ПОЛНОМ ЭКРАНЕ — полосатый (сканлайны) и NES NTSC — по умолчанию
     ПРОПАДАЮТ, когда эмулятор разворачивается на весь экран: полноэкранный элемент рисуется
     в отдельном «слое» браузера поверх всех fixed-оверлеев сайта. Лечим инъекцией: пока
     document.fullscreenElement существует, кладём копии фильтровых слоёв ВНУТРЬ него
     (pointer-events: none, z-index максимальный) — полосы и NTSC-эффект видны и в полном экране.
     Слои пересоздаются при изменении галочек (options.scanlines / options.ntsc). */
  useEffect(() => {
    const on = () => {
      document.querySelectorAll('.crt-fs-layer').forEach((n) => n.remove());
      const fsEl = document.fullscreenElement as HTMLElement | null;
      if (!fsEl) return;
      if (options.scanlines) {
        const d = document.createElement('div');
        d.className = 'crt-scanlines crt-fs-layer';
        d.style.zIndex = '2147483647';
        fsEl.appendChild(d);
      }
      if (options.ntscMode === 1) {
        const d = document.createElement('div');
        d.className = 'crt-ntsc crt-fs-layer';
        d.style.zIndex = '2147483646';
        fsEl.appendChild(d);
      }
      if (options.ntscMode === 2) {
        const d = document.createElement('div');
        d.className = 'crt-ntsc-soft crt-fs-layer';
        d.style.zIndex = '2147483646';
        fsEl.appendChild(d);
      }
      if (options.ntscMode === 3) {
        const d = document.createElement('div');
        d.className = 'crt-ntsc-comp crt-fs-layer';
        d.style.zIndex = '2147483646';
        fsEl.appendChild(d);
      }
    };
    document.addEventListener('fullscreenchange', on);
    on(); // применить к уже развёрнутому экрану (режим переключили не выходя из полного экрана)
    return () => {
      document.removeEventListener('fullscreenchange', on);
      document.querySelectorAll('.crt-fs-layer').forEach((n) => n.remove());
    };
  }, [options.scanlines, options.ntscMode]);

  /* v0.83: ФОНОВАЯ МУЗЫКА — подписка на смену экрана (что играть/где молчать) +
     снятие блокировки автоплея первым жестом пользователя (клик/клавиша). */
  useEffect(() => {
    initMusic();
  }, []);
  useEffect(() => {
    musicSync(screen);
  }, [screen]);

  useEffect(() => {
    let on = true;
    initAutoHub(); // v0.214: сайт от нашего хаба? → онлайн работает без настроек
    void initApp().finally(() => {
      if (!on) return;
      setReady(true);
    });
    return () => { on = false; };
  }, []);

  useEffect(() => {
    setVolume(volume);
  }, [volume]);

  /* v0.171: ГЛОБАЛЬНАЯ МЫШЬ С ДЖОЙСТИКА — правый стик двигает курсор, R2 (RT) — ЛКМ,
     R1 (RB) — ПКМ (раскладка фиксированная). Работает во всех меню, редакторах и окнах;
     на чистом поле партии GameScreen включает режим «только курсор», в окнах заданий
     во время игры мышь выключается сама (кнопка/авто). Тумблер — F7 / L3 (padMouse.ts). */
  usePadMouse(true);
  usePadMouseToggle();

  /* ПКМ НЕ открывает контекстное меню браузера — нигде в игре, правая кнопка
     свободна для своих нужд (панорамирование карты и т.п.).
     v0.70 ИСКЛЮЧЕНИЕ — ПОЛЯ ВВОДА (INPUT/TEXTAREA/contentEditable): там ПКМ снова
     открывает меню браузера с «Вставить»/«Копировать» — вставлять скопированный код
     условия RPC1, адрес хаба/реле/TURN и любой текст руками удобнее, чем Ctrl+V. */
  useEffect(() => {
    const off = (e: MouseEvent) => {
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      e.preventDefault();
    };
    document.addEventListener('contextmenu', off);
    return () => document.removeEventListener('contextmenu', off);
  }, []);

  /* v0.156: НЕ ПЕРВИЧНЫЕ КНОПКИ МЫШИ НЕ АКТИВИРУЮТ НИЧЕГО (заказчик: «в редакторе заданий,
     если крутить роликом мыши, открывается окошко с загрузкой картинки; возможно, это ошибка
     управления джойстиком»). РОЛИК — это СРЕДНЯЯ кнопка: его нажатие/дребезг при прокрутке шлёт
     click с button=1, и браузеры, активирующие <label> любой кнопкой, форвардят его на спрятанный
     input[type=file] внутри label — выскакивает окно выбора картинки. Заслон-перехват на document
     (capture, ДО React): click ЛЮБОЙ не-левой кнопки (ролик=1, боковые 3/4) гасится целиком —
     не доходит ни до label, ни до кнопок, ни до React. Левые клики (button=0, включая клавиатурную
     активацию Enter/Space), auxclick, drag&drop и контекстное меню — работают как раньше.
     Дубль защиты — кнопки выбора файлов (ImgPickBtn, CoverPickBtn, CoverCropBtn) активируются
     только e.button === 0. */
  useEffect(() => {
    const on = (e: MouseEvent) => {
      if (e.button === 0) return; // левая кнопка и клавиатурная активация — как раньше
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('click', on, true);
    return () => document.removeEventListener('click', on, true);
  }, []);

  useEffect(() => {
    const on = (e: GamepadEvent) => useApp.getState().toast(`Джойстик подключён: ${e.gamepad.id.slice(0, 40)}`, 'ok');
    const off = () => useApp.getState().toast('Джойстик отключён', 'info');
    window.addEventListener('gamepadconnected', on);
    window.addEventListener('gamepaddisconnected', off);
    return () => {
      window.removeEventListener('gamepadconnected', on);
      window.removeEventListener('gamepaddisconnected', off);
    };
  }, []);

  /* Ctrl+Z — вернуть ПОСЛЕДНУЮ удалённую вещь (на один шаг назад).
     В полях ввода Ctrl+Z остаётся текстовой отменой браузера */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.code !== 'KeyZ') return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      const entry = peekDeleted();
      if (!entry) return;
      e.preventDefault();
      void undoLastDelete().then(async () => {
        await useApp.getState().refresh();
        useApp.getState().toast(`Возвращено: ${entry.label}`, 'ok');
        sfx.coin();
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!ready) {
    return (
      <div className="h-full crt-grid-bg flex flex-col items-center justify-center gap-5">
        <div className="font-pixel text-gold text-xl title-glow glow-throb">RETROPOLIA</div>
        <div className="font-pixel text-[9px] text-dim blink-hard">LOADING CARTRIDGE…</div>
        <div className="w-52 h-3 border-2 border-edge bg-panel overflow-hidden">
          <div className="h-full bg-gold marquee-x" style={{ width: '40%' }} />
        </div>
      </div>
    );
  }

  return (
    <div className="h-full">
      {screen === 'menu' && <MenuScreen />}
      {screen === 'create' && <CreateScreen />}
      {screen === 'join' && <JoinScreen />}
      {screen === 'load' && <LoadScreen />}
      {screen === 'challenge' && <ChallengeWizard />}
      {screen === 'lobby' && <LobbyScreen />}
      {screen === 'game' && <GameScreen />}
      {screen === 'mapEditor' && <MapEditor />}
      {screen === 'taskEditor' && <TaskEditor />}
      {screen === 'quizEditor' && <QuizEditor />}
      {screen === 'tokenEditor' && <TokenEditor />}
      {screen === 'questEditor' && <QuestEditor />}
      {screen === 'editorsHub' && <EditorsHub />}
      {screen === 'emulator' && <EmulatorLauncher />}
      {screen === 'options' && <OptionsScreen />}
      {screen === 'training' && <TrainingScreen />}
      <Toasts items={toasts} />
      <MiniPlayer />
      {/* v0.56: полосатый фильтр; v0.57: NES NTSC — РЕЖИМОМ из общих опций
         (1 «Полосатый» — старый фильтр, 2 «Мягкий CRT» — новый, действует и на кадр эмулятора;
         v0.91: 3 «Композит NES» — кадр обрабатывается попиксельно внутри эмулятора,
         здесь только внешняя виньетка ЭЛТ) */}
      {options.scanlines && <div className="crt-scanlines" />}
      {options.ntscMode === 1 && <div className="crt-ntsc" />}
      {options.ntscMode === 2 && <div className="crt-ntsc-soft" />}
      {options.ntscMode === 3 && <div className="crt-ntsc-comp" />}
      <div className="crt-vignette" />
    </div>
  );
}
