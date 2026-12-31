/**
 * The list of changes ("what's new") and the version of the app.
 *
 * One source for the dialog, the desktop menu and `CHANGELOG.md`: a release is a headline and a
 * few lines, each one already written in both languages. Newest release first — the dialog shows
 * the top one and keeps the older ones below it.
 */

export const APP_VERSION = '2.6.3';

/** `new` — something that was not there, `better` — made to work differently, `fix` — made to work. */
export type ChangeKind = 'new' | 'better' | 'fix';

export interface Change {
  kind: ChangeKind;
  ru: string;
  en: string;
}

export interface Release {
  version: string;
  /** 'YYYY-MM-DD' — the day the version went out. */
  date: string;
  ru: string;
  en: string;
  changes: Change[];
}

export const CHANGELOG: Release[] = [
  {
    version: '2.6.3',
    date: '2026-12-24',
    ru: 'Карточки подвижного состава гаснут вместо выключения, а значки линий ждут открытия линии',
    en: 'Rolling-stock cards fade out instead of switching off, and line badges wait for their line to open',
    changes: [
      {
        kind: 'better',
        ru: '🚋 Снятая с эксплуатации модель больше не выключается одним кадром: когда фильм пролетает дату снятия, карточка гаснет за время этого перелёта и слегка отходит в сторону, а остальные карточки съезжают на освободившееся место.',
        en: '🚋 A withdrawn model no longer switches off in a single frame: when the film flies past the withdrawal day the card fades out over that flight and drifts aside, while the other cards glide into the freed slot.',
      },
      {
        kind: 'fix',
        ru: 'Значок линии на карточке появляется вместе с самой линией: пока линии нет ни на карте, ни в легенде, значка тоже нет, и включается он не одним кадром — приезжает вместе с ростом своей полосы и строки легенды, а при закрытии линии так же уезжает.',
        en: 'A line badge appears only once its line does: while the line is neither on the map nor in the legend there is no badge, and it never switches on in one frame — it arrives together with the growth of its stripe and its legend row, and leaves the same way when the line is closed as a whole.',
      },
    ],
  },
  {
    version: '2.6.2',
    date: '2026-12-24',
    ru: 'Даты эксплуатации у подвижного состава, заметки на весь экран и файлы .metromap',
    en: 'Dates of service for the rolling stock, full-screen notes and .metromap files',
    changes: [
      {
        kind: 'new',
        ru: '🚋 Подвижной состав: у каждой модели теперь есть дата начала и дата конца эксплуатации. Годы печатаются на карточке сами — «1935 — 1968», а если конец не задан, «с 1935»: модель ещё в эксплуатации.',
        en: '🚋 Rolling stock: every model now has a date it entered service and a date it was withdrawn. The card prints the years by itself — “1935 — 1968”, or “since 1935” when no end date is set, meaning the cars still run.',
      },
      {
        kind: 'new',
        ru: 'Карточка вагона — это фото, название модели, значки линий, где она работает, и вторая строка (депо, примечания). Несколько карточек на одну дату встают стопкой.',
        en: 'A vehicle card is a photo, the model name, the badges of the lines it runs on and a second line (depot, notes). Several cards on one date stack up.',
      },
      {
        kind: 'new',
        ru: '📝 Заметки занимают кадр целиком: карта затемняется, текст читается по центру, а год и легенда остаются поверх.',
        en: '📝 Notes take the whole frame: the map dims, the text reads in the middle, and the year and legend stay on top.',
      },
      {
        kind: 'new',
        ru: '💾 Проекты сохраняются в контейнер «.metromap»: музыка и фото лежат в нём сырыми байтами, поэтому файл в разы меньше. Последняя карта сама хранится в браузере. Старые «.json» открываются как раньше.',
        en: '💾 Projects are saved into a “.metromap” container: music and photos sit inside as raw bytes, so the file is many times smaller. The last map is kept in the browser automatically. Old “.json” files still open.',
      },
      {
        kind: 'better',
        ru: 'Внешний вид карточек настраивается в настройках анимации («Анимация ▸ Дизайн ▸ Подвижной состав»), в панели редактора осталось только содержание: модель, даты, фото, линии.',
        en: 'The look of the cards lives in the animation settings (“Animation ▸ Design ▸ Rolling stock”); the editor panel keeps only the content: model, dates, photo, lines.',
      },
      {
        kind: 'better',
        ru: 'Карточки больше не перекрывают другие элементы кадра: год, подпись, легенду, статистику, мини-карту, масштабную линейку, кредит карты и текст заметки. В своём углу стопка обходит их сдвигом, а другой угол занимает только тогда, когда места нет совсем.',
        en: 'The cards no longer cover other elements of the frame: the year, caption, legend, statistics, minimap, scale bar, map credit and note text. Inside its own corner the stack steps around them, and it takes another corner only when there is no room left at all.',
      },
      {
        kind: 'new',
        ru: 'Карточка подвижного состава не пропадает в один кадр: когда фильм пролетает дату снятия с эксплуатации, карточка плавно гаснет за время перелёта и слегка отходит в сторону, а остальные карточки съезжают на освободившееся место.',
        en: 'A rolling-stock card no longer disappears in a single frame: when the film flies past the day the model was withdrawn, the card fades out over that flight and drifts aside, while the other cards glide into the freed slot.',
      },
      {
        kind: 'fix',
        ru: 'Значок линии на карточке появляется вместе с самой линией: пока линия не открыта, её нет ни на карте, ни в легенде — и значка тоже нет. Значок приезжает вместе с ростом своей полосы и строки легенды, а не включается одним кадром, и так же уходит, если линию закрыли целиком.',
        en: 'A badge appears only once its line does: while the line has not opened it is neither on the map nor in the legend, and there is no badge either. The badge arrives together with the growth of its stripe and its legend row — never in one frame — and leaves the same way if the line is closed as a whole.',
      },
      {
        kind: 'new',
        ru: 'Карточка больше не исчезает со сменой даты: модель выходит на кадр в свою дату и висит до даты снятия с эксплуатации, а если конца нет — до конца фильма. Карточки идущей даты стоят первыми в стопке, остальной работающий парк — за ними, новые выше старых.',
        en: 'A card no longer vanishes when the film moves on: a model goes up on its own date and stays until the day it was withdrawn, or to the end of the film when there is no end date. The cards of the running date come first in the stack, the rest of the working stock follows, newest above oldest.',
      },
      {
        kind: 'better',
        ru: 'Вместо ширины, высоты, скругления и расстояния между карточками осталась одна настройка — размер карточки от 0.5× до 1.6×: пропорции у всех карточек одни и те же, и стопка уменьшается только тогда, когда угол занят ею одной.',
        en: 'Width, height, corner radius and spacing are gone; one setting is left — the card size from 0.5× to 1.6×. The proportions are the same for every card, and the stack shrinks only when its corner is filled by it alone.',
      },
      {
        kind: 'fix',
        ru: 'Карточки больше не дёргаются при появлении и исчезновении: карточка, которая уже стоит, не гаснет в конце своей даты, стопка плавно расступается под новую карточку, а заметка уводит их вместе с собой, не сдвигая с места.',
        en: 'Cards no longer flicker in and out: a card that is already up does not dim at the end of its date, the stack glides open for a new card, and a note takes the cards away with it without moving them.',
      },
      {
        kind: 'fix',
        ru: 'Положение карточек наконец работает как настройка: стопка встаёт в выбранный угол и обходит год, легенду, статистику и мини-карту сдвигом в этом же углу, вместо того чтобы молча уезжать в другой.',
        en: 'The position setting finally behaves like a setting: the stack lands in the chosen corner and steps around the year, legend, statistics and minimap inside that same corner instead of quietly moving to another one.',
      },
      {
        kind: 'better',
        ru: 'Камера плавно едет за кончиком линии, как в самой первой версии анимации: без рывков и телепортов, без мёртвой паузы в начале.',
        en: 'The camera follows the tip of the line smoothly, the way the very first animation did: no jerks, no teleports, no dead pause at the start.',
      },
      {
        kind: 'fix',
        ru: 'Одновременные открытия на одну дату играются одним событием, одной скоростью и без остановок внутри даты.',
        en: 'Openings that share a date play as one event, at one speed, with no pauses inside the date.',
      },
    ],
  },
];

/** The newest release — what the “What’s new” dialog opens on. */
export const LATEST_RELEASE: Release = CHANGELOG[0];

const SEEN_KEY = 'metro.whatsNew.seen';

/** The version whose list of changes the user has already read ('' on a fresh install). */
export function seenVersion(): string {
  try { return localStorage.getItem(SEEN_KEY) ?? ''; } catch { return ''; }
}

export function markVersionSeen(version = APP_VERSION): void {
  try { localStorage.setItem(SEEN_KEY, version); } catch { /* private mode — the badge just stays */ }
}

/** True while the list of changes of this version has not been opened yet. */
export function hasUnseenChanges(): boolean {
  return seenVersion() !== APP_VERSION;
}
