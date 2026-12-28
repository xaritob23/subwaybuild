import { useEffect, useState } from 'react';
import { t, useLang } from './i18n';

export const TUTORIAL_SEEN_KEY = 'mts_tutorial_seen_v1';

interface Step {
  emoji: string;
  title: string;
  points: React.ReactNode[];
  tip?: string;
}

const EN_STEPS: Step[] = [
  {
    emoji: '🚇',
    title: 'Welcome to Metro Timeline Studio',
    points: [
      <>Draw a metro network on a real map, give stations <b>opening dates</b>, and the app turns it into a <b>development animation</b> — like the metro-history videos on YouTube.</>,
      <>Not sure where to start? Press <b>✨ Demo Metro</b> in the side panel: it loads a sample network with openings, renames, a relocation, closures and a route realignment.</>,
      <>You can reopen this guide any time with the <b>❓</b> button (in the panel header and in the player).</>,
    ],
  },
  {
    emoji: '🎨',
    title: 'Player settings (press S)',
    points: [
      <>In the player press <b>S</b> (or the <b>⚙️ Settings</b> button) to open the settings window with four tabs.</>,
      <><b>Design</b>: one block of settings per element of the animation — <b>basemap</b> (pale Esri Light Gray, dark or OSM — no API key — with opacity, colour, brightness, veil and the video's <b>map detail</b>: one tile scale for the whole film — the map never rescales while the camera flies, and only the tiles that enter the frame are downloaded), <b>stations</b> (ring colour, ring thickness, interchange marker, name halo, label density), the big <b>year counter</b> and <b>date</b>, the bold bottom <b>caption</b>, the <b>legend</b> (plain, card or badges; any corner), the <b>statistics panel</b> with stations and track length (the station count rises while the stations open, not after the event), the <b>minimap inset</b>, the <b>scale bar</b> and an optional <b>frame</b> around the map. Every element can be switched off or moved to any corner; overlapping elements stack automatically. The editor has a base map of its own (OSM by default, switched in the top-right corner of the map), and the app's dark theme never changes the film's palette or the track colours.</>,
      <><b>Animation</b>: <b>camera on openings</b> — follow the running opening point or show the whole new section; separate speeds for <b>drawing new track</b> and the <b>whole animation</b>; and a <b>time for each stage</b> (⏱ Time of each stage) — the camera distance follows the chosen time, so a quick opening is shown from further away and a long one from closer. Everything is saved inside the project JSON.</>,
      <><b>Video</b>: format (<b>MP4</b>/<b>WebM</b>), frame shape (<b>16:9</b>, <b>9:16</b> for Shorts, <b>1:1</b> or the preview's own shape), resolution (<b>480p–4K</b>), frame rate (<b>30/60 fps</b>) and bitrate. The scene is rendered natively at the chosen size — never scaled up from the preview window — and while recording the preview shows exactly the frame that is written to the file.</>,
      <><b>Sound</b>: enable sound, pick generated background music (<b>Ambient / Pulse / Curious</b>) with its own volume, and switch on <b>sound effects</b> for events (openings chime, closures thud, realignments sweep). The soundtrack is mixed into the recorded video.</>,
    ],
    tip: 'Browsers allow sound only after a click or key press — open the player and press Play.',
  },
  {
    emoji: '🛤️',
    title: 'Step 1 — Lines & stations',
    points: [
      <><b>+ Add Line</b> → choose a label (e.g. “1”), a title, and colours. The <b>Line opening date</b> automatically defaults to the current <b>Event date</b>, and you can edit or clear it freely.</>,
      <>Select a line (click its round badge) and <b>click the map</b> to add stations. New stations are inserted into the nearest part of the line — a dashed preview shows where.</>,
      <>Click a station to open the <b>Station inspector</b> — you can also mark any station as <b>➤ One-way</b> and flip its travel direction along the line. Use <b>Search location</b> to fly to any city.</>,
    ],
    tip: 'Use Line style (Solid, Dashed, Dotted, Dash-dot, Hollow, Rail, Twin dash), ⟳ Circular, and 〜 Smooth to customise each line.',
  },
  {
    emoji: '📅',
    title: 'Step 2 — Timeline, renames & transfers',
    points: [
      <>The <b>Timeline</b> under the map is the “current date” of your editing: the map shows the network as it is on that day (closed sections appear grey and dashed). <b>Event date</b> in its header is assigned to stations, waypoints, notes and other objects you place next. Ticks mark days with planned events — click one to jump there; the bold tick is today.</>,
      <>A station becomes an interchange only when the second line reaches it. Open <b>⇄ Service and transfer</b> in the station inspector: building an interchange (🔗 Add station) fills the <b>Transfer opening date</b> from the current <b>Event date</b> automatically, and each line's own service start can be edited there too.</>,
      <>To connect <b>two different stations</b>, pick one in <b>New passage to another station</b> and press <b>＋ Add transfer</b>. Its opening date is taken from the current <b>Event date</b> and can be changed later, along with closing and reopening dates.</>,
      <>In <b>🏷️ Name history</b> (stations) or <b>Edit line settings → Line name history</b> (lines) add dated renames — the animation updates labels, badges and the legend right on schedule.</>,
    ],
  },
  {
    emoji: '📍',
    title: 'Step 3 — Waypoints & station relocations',
    points: [
      <>Press <b>1</b> for <b>+ Station</b> and <b>2</b> for <b>+ Waypoint</b>, then click the map. Waypoints are invisible curve-control points between stations. Set an <b>Event date</b> and drag a waypoint: the track morphs to the new alignment on that date.</>,
      <>To move a station, set an <b>Event date</b> and drag the station on the map. <b>📍 Location history</b> keeps every dated position; the animation glides the station (and its lines) there on that date.</>,
      <>Turn off <b>Record moves (waypoints &amp; stations)</b> to drag things in the editor without changing any recorded keyframe or the animation.</>,
    ],
  },
  {
    emoji: '🚧',
    title: 'Step 4 — Closing stations and sections',
    points: [
      <>Press <b>🚧 Select for closure</b> in the panel, then <b>click directly on the map</b> on any track sections and/or stations you want to close.</>,
      <>A station-only closure keeps trains passing through; a track-only closure closes the tunnel between stations; selecting both retires a branch with its stations.</>,
      <>Set a <b>Closing date</b> and an optional <b>Reopening date</b>. In the animation the coloured stripe retreats along the track to the station that stays open — at the same pace as an opening, with the camera following it and each station greying out as the stripe passes — leaving the grey line behind it; on reopening the colour travels back. For permanent closures choose <b>Disappear from map after</b> to remove even the grey trace (<b>Immediately</b> removes it as soon as the event is over).</>,
      <>After a permanent closure use <b>↪ continue from …</b> to build a new route from the last open station: new stations and waypoints appear only from the closing date, so the old route keeps running until then.</>,
    ],
  },
  {
    emoji: '🎬',
    title: 'Step 5 — Animation & recording',
    points: [
      <>Press <b>🎬 Animate</b>. The camera starts from a full-network overview, <b>flies to each event, zooms in</b>, shows an event card, and glides to the next location.</>,
      <>Use <b>Map on / Grid</b>, <b>Names</b> and <b>Legend</b> to control the background and overlays; the <b>Appearance</b> sliders set station size and line thickness for the whole video.</>,
      <>Select <b>MP4</b> or <b>WebM</b>, then press <b>Record</b>. Playback restarts and the video downloads at the end. <b>Stop and save</b> exports a shorter clip, and <b>PNG</b> saves the current frame. Before the recording starts the app fetches only the map tiles that the first seconds of the video will show (the <b>🗺 Map tiles 40/268</b> counter), and keeps prefetching the next frames while it records — so the map is sharp from the first frame without downloading the whole city at that zoom.</>,
    ],
  },
  {
    emoji: '💾',
    title: 'Saving your work',
    points: [
      <><b>💾</b> downloads the project as JSON (stations, lines, dates, renames, relocations, closures, appearance).</>,
      <><b>📂</b> loads it back — files from the original Simple Subway Map are also supported (dates can then be added or auto-assigned).</>,
      <>Nothing is uploaded anywhere: everything runs in your browser.</>,
    ],
  },
];


/** Russian version of the guide (the interface language picks the list). */
const RU_STEPS: Step[] = [
  {
    emoji: '🚇',
    title: 'Добро пожаловать в Metro Timeline Studio',
    points: [
      <>Нарисуйте схему метро на настоящей карте, задайте станциям <b>даты открытия</b> — и приложение превратит их в <b>анимацию развития</b>, как в роликах об истории метро на YouTube.</>,
      <>Не знаете, с чего начать? Нажмите <b>✨ Демо-метро</b> в боковой панели: загрузится пример с открытиями, переименованиями, переносом станции, закрытиями и переносом маршрута.</>,
      <>Это руководство можно открыть в любой момент кнопкой <b>❓</b> — в шапке панели и в плеере.</>,
    ],
  },
  {
    emoji: '🎨',
    title: 'Настройки плеера (клавиша S)',
    points: [
      <>В плеере нажмите <b>S</b> или кнопку <b>⚙️ Настройки</b> — откроется окно с четырьмя вкладками.</>,
      <><b>Дизайн</b>: отдельный блок настроек на каждый элемент анимации — <b>подложка</b> (бледная Esri Light Gray, тёмная или OSM, без API-ключа; прозрачность, насыщенность, яркость, вуаль и <b>детализация карты</b> в видео: один масштаб тайлов на весь ролик, камера летает, а карта не пересобирается, и скачиваются только тайлы, попадающие в кадр), <b>станции</b> (цвет и толщина кольца, маркер пересадки, обводка названий, плотность подписей), крупный <b>счётчик года</b> и <b>дата</b>, жирная <b>подпись</b> внизу, <b>легенда</b> (простая, карточка или значки; любой угол), <b>табличка статистики</b> со станциями и длиной пути (число станций растёт по ходу открытия, а не после события), <b>мини-карта</b>, <b>масштабная линейка</b> и необязательная <b>рамка</b>. Любой элемент можно выключить или увести в любой угол; накладывающиеся элементы встают друг за другом. У редактора своя подложка (по умолчанию OSM, переключается в правом верхнем углу карты), а тёмная тема приложения не меняет ни палитру ролика, ни цвета линий.</>,
      <><b>Анимация</b>: <b>камера при открытиях</b> — лететь за концом линии или показывать весь участок; отдельные скорости <b>прорисовки пути</b> и <b>всей анимации</b>; а ещё <b>время каждого этапа</b> (⏱ Время каждого этапа) — дальность камеры зависит от него: быстрый этап снимается общее, долгий — ближе. Всё сохраняется в файле проекта.</>,
      <><b>Видео</b>: формат (<b>MP4</b>/<b>WebM</b>), формат кадра (<b>16:9</b>, <b>9:16</b> для Shorts, <b>1:1</b> или как в превью), разрешение (<b>480p–4K</b>), частота кадров (<b>30/60</b>) и битрейт. Сцена рисуется сразу в этом размере, а не растягивается из превью, и во время записи превью показывает ровно тот кадр, который пишется в файл.</>,
      <><b>Звук</b>: включить звук, выбрать встроенную музыку (<b>Ambient / Pulse / Curious</b>) со своей громкостью и включить <b>звуки событий</b> (звон при открытии, удар при закрытии, свип при переносе). Дорожка примешивается в записанное видео.</>,
    ],
    tip: 'Браузер включает звук только после клика или нажатия клавиши — откройте плеер и нажмите «Играть».',
  },
  {
    emoji: '🛤️',
    title: 'Шаг 1 — линии и станции',
    points: [
      <><b>+ Добавить линию</b> → задайте номер (например «1»), название и цвета. <b>Дата открытия линии</b> подставляется из текущей <b>даты события</b>, её можно изменить или очистить.</>,
      <>Выберите линию (клик по круглому значку) и <b>кликайте по карте</b>, чтобы ставить станции. Новая станция вставляется в ближайшую часть линии — пунктирный предпросмотр показывает, куда.</>,
      <>Клик по станции открывает <b>инспектор станции</b>: здесь же станцию можно сделать <b>➤ односторонней</b> и развернуть направление движения по линии. Кнопка <b>Поиск места</b> переносит камеру в любой город.</>,
    ],
    tip: 'Стиль линии (сплошная, пунктир, точки, штрих-пунктир, полая, рельсы, двойной штрих), ⟳ Кольцевая и 〜 Плавная настраиваются для каждой линии отдельно.',
  },
  {
    emoji: '📅',
    title: 'Шаг 2 — таймлайн, переименования и пересадки',
    points: [
      <><b>Таймлайн</b> под картой — это «текущая дата» редактора: карта показывает сеть на этот день (закрытые участки серые и пунктирные). <b>Дата события</b> в его шапке присваивается объектам, которые вы поставите дальше. Отметки — дни с событиями: клик переносит к ним, жирная отметка — сегодня.</>,
      <>Станция становится пересадочной, только когда до неё доходит вторая линия. Откройте <b>⇄ Обслуживание и пересадка</b> в инспекторе: при постройке пересадки <b>дата открытия пересадки</b> подставляется из текущей <b>даты события</b>, и здесь же можно поправить дату начала обслуживания по каждой линии.</>,
      <>Чтобы связать <b>две разные станции</b>, выберите станцию в поле <b>Новая пересадка на другую станцию</b> и нажмите <b>＋ Добавить пересадку</b>. Дата открытия берётся из текущей <b>даты события</b>, позже её можно менять вместе с датами закрытия и открытия заново.</>,
      <>В <b>🏷️ Истории названий</b> (станции) или <b>✎ Настройки линии → История названий линии</b> добавьте переименования с датами — анимация обновит подписи, номера и легенду точно по графику.</>,
    ],
  },
  {
    emoji: '📍',
    title: 'Шаг 3 — точки и перенос станций',
    points: [
      <>Клавиша <b>1</b> — <b>+ Станция</b>, <b>2</b> — <b>+ Точка</b>, затем клик по карте. Точки невидимы: это опорные точки изгиба между станциями. Задайте <b>дату события</b> и перетащите точку — путь перестроится на эту дату.</>,
      <>Чтобы перенести станцию, задайте <b>дату события</b> и перетащите станцию на карте. <b>📍 История положения</b> хранит все положения по датам; анимация плавно перевозит станцию (и её линии) в этот день.</>,
      <>Выключите <b>Записывать перемещения (точки и станции)</b>, чтобы перетаскивать объекты в редакторе, не меняя записанные положения и анимацию.</>,
    ],
  },
  {
    emoji: '🚧',
    title: 'Шаг 4 — закрытие станций и участков',
    points: [
      <>Нажмите <b>🚧 Выбрать для закрытия</b> в панели, затем <b>кликайте прямо по карте</b> по участкам пути и/или станциям, которые нужно закрыть.</>,
      <>Закрытие только станции оставляет проезд поездов; закрытие только участка перекрывает тоннель между станциями; выбор и того и другого выводит из работы ветку вместе со станциями.</>,
      <>Задайте <b>дату закрытия</b> и, если нужно, <b>дату открытия заново</b>. В анимации цветная полоса отступает по пути к остающейся открытой станции — тем же темпом, что и при открытии, камера летит за ней, а станции сереют по ходу, — оставляя серую линию; при открытии заново цвет возвращается. Для закрытия навсегда выберите <b>Исчезать с карты через</b>, чтобы убрать и серый след (<b>Сразу</b> — как только событие закончилось).</>,
      <>После окончательного закрытия используйте <b>↪ Продолжить от…</b>, чтобы построить новый маршрут от последней открытой станции: новые станции и точки появляются только с даты закрытия, до неё старая линия работает как раньше.</>,
    ],
  },
  {
    emoji: '🎬',
    title: 'Шаг 5 — анимация и запись',
    points: [
      <>Нажмите <b>🎬 Анимация</b>. Камера начинает с обзора всей сети, <b>подлетает к каждому событию, приближается</b>, показывает карточку события и переходит к следующему месту.</>,
      <>Переключатели <b>Карта / Сетка</b>, <b>Названия</b> и <b>Легенда</b> управляют фоном и надписями; ползунки <b>Оформления</b> задают размер станций и толщину линий для всего видео.</>,
      <>Выберите <b>MP4</b> или <b>WebM</b> и нажмите <b>Запись</b>. Проигрывание начнётся заново, а видео скачается в конце. <b>Стоп с сохранением</b> выгружает короткий фрагмент, <b>PNG</b> сохраняет текущий кадр. Перед записью приложение скачивает только те тайлы, которые попадут в первые секунды видео (счётчик <b>🗺 Тайлы 40/268</b>), и продолжает подгружать следующие кадры по ходу записи — карта резкая с первого кадра, а вся карта на этом масштабе не скачивается.</>,
    ],
  },
  {
    emoji: '💾',
    title: 'Сохранение работы',
    points: [
      <><b>💾</b> скачивает проект в JSON (станции, линии, даты, переименования, переносы, закрытия, оформление).</>,
      <><b>📂</b> загружает его обратно — файлы исходной Simple Subway Map тоже поддерживаются (даты можно проставить или расставить автоматически).</>,
      <>Ничего никуда не отправляется: всё работает в вашем браузере.</>,
    ],
  },
];

interface Props {
  open: boolean;
  initialStep?: number;
  onClose: () => void;
}

export default function Tutorial({ open, initialStep = 0, onClose }: Props) {
  const lang = useLang();
  const STEPS = lang === 'ru' ? RU_STEPS : EN_STEPS;
  const [step, setStep] = useState(initialStep);
  const [dontShow, setDontShow] = useState(false);

  useEffect(() => {
    if (open) setStep(initialStep);
  }, [open, initialStep]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') setStep((s) => Math.min(STEPS.length - 1, s + 1));
      if (e.key === 'ArrowLeft') setStep((s) => Math.max(0, s - 1));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const close = () => {
    if (dontShow) {
      try { localStorage.setItem(TUTORIAL_SEEN_KEY, '1'); } catch { /* ignore */ }
    }
    onClose();
  };

  const s = STEPS[step];
  const last = step === STEPS.length - 1;

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/60 p-4" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="flex w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--panel)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--border)] bg-[var(--panel-2)] px-5 py-3">
          <span className="text-2xl">{s.emoji}</span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold text-[var(--text)]">{s.title}</div>
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-2)]">{t('Tutorial')} · {step + 1} / {STEPS.length}</div>
          </div>
          <button onClick={close} className="rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--text)] hover:bg-[var(--panel)]">✕</button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto px-5 py-4">
          <ul className="space-y-2.5">
            {s.points.map((p, i) => (
              <li key={i} className="flex gap-2.5 text-[13px] leading-snug text-[var(--text)]">
                <span className="mt-[5px] h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[var(--accent)]" />
                <span>{p}</span>
              </li>
            ))}
          </ul>
          {s.tip && (
            <div className="mt-4 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2 text-[12px] text-[var(--text)]">💡 {s.tip}</div>
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-[var(--border)] bg-[var(--panel-2)] px-5 py-3">
          <div className="flex gap-1">
            {STEPS.map((_, i) => (
              <button key={i} onClick={() => setStep(i)} aria-label={`${t('Step')} ${i + 1}`}
                className={'h-1.5 rounded-full transition-all ' + (i === step ? 'w-5 bg-[var(--accent)]' : 'w-1.5 bg-[var(--switch-off)]')} />
            ))}
          </div>
          <label className="ml-2 flex items-center gap-1.5 text-[11px] text-[var(--text-2)]">
            <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} /> {t('Don’t show on start')}
          </label>
          <div className="ml-auto flex gap-1.5">
            <button onClick={() => setStep((v) => Math.max(0, v - 1))} disabled={step === 0}
              className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--text)] disabled:opacity-40">← {t('Back')}</button>
            <button onClick={() => (last ? close() : setStep((v) => v + 1))}
              className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-white">{last ? t('Start building 🚀') : t('Next →')}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
