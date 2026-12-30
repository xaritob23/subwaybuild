import { DEFAULT_VEHICLE_STYLE, type VehicleStyle } from '../types';
import { resolveVehicleStyle } from '../playerSettings';
import { useT } from '../i18n';

/**
 * The detailed look of one rolling-stock card.
 *
 * Everything here is an *override*: the general design (Animation ▸ Design ▸ Rolling stock) is the
 * base, and only the fields touched here differ. "Follow the general design" throws the overrides
 * away, so a card can go back to matching its neighbours without being retyped.
 */
export interface VehicleFieldsProps {
  value: Partial<VehicleStyle> | undefined;
  onChange: (next: Partial<VehicleStyle> | undefined) => void;
  /** Rendered only when the caller has a compact place for it (the design tab has not). */
  title?: string;
}

const field = 'w-full rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1 text-[11px] text-[var(--text)] outline-none focus:border-[var(--accent)]';
const row = 'flex items-center justify-between gap-2 py-1 text-[11px] font-semibold text-[var(--text)]';
const group = 'mb-1 mt-2 text-[9px] font-bold uppercase tracking-widest text-[var(--text-2)]';

export function VehicleFields({ value, onChange, title }: VehicleFieldsProps) {
  const t = useT();
  const merged: VehicleStyle = resolveVehicleStyle(DEFAULT_VEHICLE_STYLE, value);
  const overridden = Object.keys(value ?? {}).length > 0;
  const set = (patch: Partial<VehicleStyle>) => onChange({ ...(value ?? {}), ...patch });
  const LABELS: Partial<Record<keyof VehicleStyle, string>> = {
    nameScale: 'Name size',
    detailScale: 'Second line size',
    badgeScale: 'Badge size',
    width: 'Card width',
    aspect: 'Card height',
    radius: 'Corner radius',
    scrim: 'Darkening under the text',
    shadow: 'Shadow',
  };
  /** A slider that writes one field; `percent` shows 0..1 as 0..100 %. */
  const number = (key: keyof VehicleStyle, min: number, max: number, step: number, percent = false, unit = '') => {
    const raw = Number(merged[key]);
    const shown = percent ? raw * 100 : raw;
    return (
      <label className={row}>
        {t(LABELS[key] ?? String(key))}
        <span className="flex items-center gap-1">
          <input type="range" min={percent ? min * 100 : min} max={percent ? max * 100 : max} step={percent ? step * 100 : step}
            value={shown}
            onChange={(e) => set({ [key]: percent ? Number(e.target.value) / 100 : Number(e.target.value) } as Partial<VehicleStyle>)}
            className="w-24 accent-[var(--accent)]" />
          <span className="w-12 text-right tabular-nums font-semibold">
            {percent ? `${Math.round(shown)}%` : `${shown.toFixed(step < 1 ? 2 : 0)}${unit}`}
          </span>
        </span>
      </label>
    );
  };
  return (
    <div className="rounded-md border border-[var(--border)] bg-[var(--panel-2)]/40 px-2.5 py-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)]">{title ?? t('Detailed settings of this card')}</span>
        <button type="button" onClick={() => onChange(undefined)} disabled={!overridden}
          className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-2)] disabled:opacity-40">
          {t('Follow the general design')}
        </button>
      </div>

      <div className={group}>{t('Model name')}</div>
      <label className={row}>
        {t('Name colour')}
        <input type="color" aria-label={t('Name colour')} value={merged.nameColor}
          onChange={(e) => set({ nameColor: e.target.value })} className="h-6 w-10 cursor-pointer rounded border border-[var(--border)]" />
      </label>
      {number('nameScale', 0.5, 2, 0.05, false, '×')}
      <label className={row}>
        {t('Upper case name')}
        <input type="checkbox" checked={merged.nameUppercase} onChange={(e) => set({ nameUppercase: e.target.checked })} className="h-4 w-4 accent-[var(--accent)]" />
      </label>

      <div className={group}>{t('Second line')}</div>
      <label className={row}>
        {t('Show the second line')}
        <input type="checkbox" checked={merged.showDetail} onChange={(e) => set({ showDetail: e.target.checked })} className="h-4 w-4 accent-[var(--accent)]" />
      </label>
      {merged.showDetail && (
        <>
          <label className={row}>
            {t('Colour')}
            <input type="color" aria-label={t('Second line colour')} value={merged.detailColor}
              onChange={(e) => set({ detailColor: e.target.value })} className="h-6 w-10 cursor-pointer rounded border border-[var(--border)]" />
          </label>
          {number('detailScale', 0.5, 2, 0.05, false, '×')}
        </>
      )}

      <div className={group}>{t('Line badges')}</div>
      <label className={row}>
        {t('Badges')}
        <select className={field + ' w-24'} value={merged.badges} onChange={(e) => set({ badges: e.target.value as VehicleStyle['badges'] })}>
          <option value="filled">{t('Filled')}</option>
          <option value="outline">{t('Outline')}</option>
          <option value="none">{t('Hidden')}</option>
        </select>
      </label>
      {merged.badges !== 'none' && number('badgeScale', 0.5, 2, 0.05, false, '×')}

      <div className={group}>{t('Card')}</div>
      <label className={row}>
        {t('Position')}
        <select className={field + ' w-28'} value={merged.anchor} onChange={(e) => set({ anchor: e.target.value as VehicleStyle['anchor'] })}>
          <option value="bottom-left">{t('Bottom left')}</option>
          <option value="bottom-right">{t('Bottom right')}</option>
          <option value="top-left">{t('Top left')}</option>
          <option value="top-right">{t('Top right')}</option>
        </select>
      </label>
      {number('width', 0.1, 0.5, 0.01, true)}
      {number('aspect', 0.35, 1.2, 0.02, false, '×')}
      {number('radius', 0, 48, 1, false, ' px')}
      {number('scrim', 0, 1, 0.02, true)}
      {number('shadow', 0, 1, 0.05, true)}
    </div>
  );
}

export default VehicleFields;
