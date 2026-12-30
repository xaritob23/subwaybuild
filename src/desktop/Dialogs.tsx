import { t, useLang, useT } from '../i18n';
import { APP_VERSION, CHANGELOG, type ChangeKind } from '../changelog';
import type { AppSettings, AppTheme } from '../appSettings';
import type { SceneSummary } from '../scenes';

/**
 * Application dialogs of the desktop shell: the app's own settings and the list of scenes
 * kept in this browser. Both are plain overlays, so they work in any window.
 */

const CARD = 'w-full max-w-[520px] rounded-xl border border-[var(--border)] bg-[var(--panel)] shadow-2xl';
const TITLE = 'flex items-center justify-between border-b border-[var(--border)] px-4 py-2.5 text-sm font-bold text-[var(--text)]';
const ROW = 'flex items-center justify-between gap-4 px-4 py-2 text-xs text-[var(--text)]';
const BTN = 'rounded-md border border-[var(--border)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]';
const PRIMARY = 'rounded-md bg-[var(--accent)] px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-40';

function Overlay({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[1200] flex items-start justify-center bg-black/50 p-6 pt-[8vh]" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {children}
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={ROW + ' cursor-pointer'}>
      <span>
        <span className="font-semibold">{label}</span>
        {hint && <span className="mt-0.5 block text-[10px] leading-snug text-[var(--text-2)]">{hint}</span>}
      </span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 flex-shrink-0 accent-[var(--accent)]" />
    </label>
  );
}

export function AppSettingsDialog({ settings, onChange, onClose, scenes, onDeleteScene, onClearScenes }: {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
  onClose: () => void;
  scenes: SceneSummary[];
  onDeleteScene: (id: string) => void;
  onClearScenes: () => void;
}) {
  const themes: { value: AppTheme; label: string }[] = [
    { value: 'light', label: t('Light') }, { value: 'dark', label: t('Dark') }, { value: 'system', label: t('System') },
  ];
  return (
    <Overlay onClose={onClose}>
      <div className={CARD}>
        <div className={TITLE}>
          <span>{t('⚙ Application settings')}</span>
          <button type="button" onClick={onClose} className={BTN}>{t('Close')}</button>
        </div>
        <div className="border-b border-[var(--border)] py-1">
          <div className="px-4 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Appearance')}</div>
          <div className={ROW}>
            <span>
              <span className="font-semibold">{t('Language')}</span>
              <span className="mt-0.5 block text-[10px] leading-snug text-[var(--text-2)]">{t('Only the interface — the animation keeps the language of the project data.')}</span>
            </span>
            <div className="flex overflow-hidden rounded-md border border-[var(--border)]">
              {([['ru', 'Русский'], ['en', 'English']] as const).map(([value, label]) => (
                <button key={value} type="button" onClick={() => onChange({ ...settings, lang: value })}
                  className={'px-2.5 py-1 text-[11px] font-semibold ' + (settings.lang === value ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-2)] hover:bg-[var(--panel-2)]')}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className={ROW}>
            <span>
              <span className="font-semibold">{t('Theme')}</span>
              <span className="mt-0.5 block text-[10px] leading-snug text-[var(--text-2)]">{t('Colours of the editor only — the animation keeps its own palette.')}</span>
            </span>
            <div className="flex overflow-hidden rounded-md border border-[var(--border)]">
              {themes.map((t) => (
                <button key={t.value} type="button" onClick={() => onChange({ ...settings, theme: t.value })}
                  className={'px-2.5 py-1 text-[11px] font-semibold ' + (settings.theme === t.value ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-2)] hover:bg-[var(--panel-2)]')}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="border-b border-[var(--border)] py-1">
          <div className="px-4 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Work')}</div>
          <Toggle label={t('Keep the scene in this browser')} hint={t('Saves automatically while you work, so nothing is lost on a reload.')}
            checked={settings.autosave} onChange={(v) => onChange({ ...settings, autosave: v })} />
          <Toggle label={t('Reopen the last scene on start')} hint={t('Pick up exactly where you left off.')}
            checked={settings.restoreLast} onChange={(v) => onChange({ ...settings, restoreLast: v })} />
          <Toggle label={t('Show the tutorial on first start')} checked={settings.showTutorial}
            onChange={(v) => onChange({ ...settings, showTutorial: v })} />
        </div>
        <div className="py-1">
          <div className="flex items-center justify-between px-4 pb-1 pt-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">Saved scenes ({scenes.length})</span>
            {scenes.length > 0 && (
              <button type="button" className="text-[10px] font-semibold text-[var(--danger)] hover:underline" onClick={onClearScenes}>{t('Clear all')}</button>
            )}
          </div>
          {scenes.length === 0 && <p className="px-4 py-2 text-[11px] text-[var(--text-2)]">{t('Nothing saved yet — use File ▸ Save scene.')}</p>}
          <div className="max-h-40 overflow-y-auto">
            {scenes.map((s) => (
              <div key={s.id} className={ROW + ' py-1'}>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{s.name}</span>
                  <span className="text-[10px] text-[var(--text-2)]">{new Date(s.savedAt).toLocaleString()} · {Math.round(s.bytes / 1024)} KB</span>
                </span>
                <button type="button" className={BTN} onClick={() => onDeleteScene(s.id)}>{t('Delete')}</button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Overlay>
  );
}

export function ScenePicker({ autosave, scenes, onOpen, onOpenFile, onDelete, onClose }: {
  autosave: SceneSummary | null;
  scenes: SceneSummary[];
  onOpen: (id: string) => void;
  onOpenFile: () => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const row = (s: SceneSummary) => (
    <div key={s.id} className="flex items-center gap-3 border-t border-[var(--border)] px-4 py-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold text-[var(--text)]">{s.name}</span>
        <span className="text-[10px] text-[var(--text-2)]">{new Date(s.savedAt).toLocaleString()} · {Math.round(s.bytes / 1024)} KB</span>
      </span>
      <button type="button" className={PRIMARY} onClick={() => onOpen(s.id)}>{t('Open')}</button>
      {s.id !== 'auto' && <button type="button" className={BTN} onClick={() => onDelete(s.id)}>{t('Delete')}</button>}
    </div>
  );
  return (
    <Overlay onClose={onClose}>
      <div className={CARD}>
        <div className={TITLE}>
          <span>{t('📂 Open a scene')}</span>
          <button type="button" onClick={onClose} className={BTN}>{t('Cancel')}</button>
        </div>
        {autosave && <div className="px-4 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Autosave')}</div>}
        {autosave && row(autosave)}
        <div className="px-4 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Saved scenes')}</div>
        {scenes.length === 0
          ? <p className="px-4 py-2 text-[11px] text-[var(--text-2)]">{t('No saved scenes yet.')}</p>
          : scenes.map(row)}
        <div className="flex justify-end border-t border-[var(--border)] px-4 py-2">
          <button type="button" className={BTN} onClick={onOpenFile}>{t('Open from a file…')}</button>
        </div>
      </div>
    </Overlay>
  );
}

const KIND: Record<ChangeKind, { cls: string; ru: string; en: string }> = {
  new: { cls: 'bg-[var(--accent-soft)] text-[var(--accent)]', ru: 'Новое', en: 'New' },
  better: { cls: 'bg-[var(--panel-2)] text-[var(--text-2)]', ru: 'Улучшено', en: 'Improved' },
  fix: { cls: 'bg-[var(--panel-2)] text-[var(--text-2)]', ru: 'Исправлено', en: 'Fixed' },
};

/**
 * The list of changes: the version at the top and every release under it, one line per change.
 * Each line is already written in both languages, so the dialog just picks the interface one.
 */
export function WhatsNewDialog({ onClose }: { onClose: () => void }) {
  const tr = useT();
  const lang = useLang();
  return (
    <Overlay onClose={onClose}>
      <div className={CARD}>
        <div className={TITLE}>
          <span className="min-w-0 truncate">{tr('🎉 What’s new — version {v}', { v: APP_VERSION })}</span>
          <button type="button" onClick={onClose} className={BTN}>{tr('Close')}</button>
        </div>
        <div className="max-h-[62vh] overflow-y-auto">
          {CHANGELOG.map((rel) => (
            <div key={rel.version} className="border-b border-[var(--border)] px-4 py-3 last:border-0">
              <div className="flex items-baseline gap-2">
                <span className="text-sm font-bold text-[var(--text)]">{rel.version}</span>
                <span className="text-[10px] text-[var(--text-2)]">{rel.date}</span>
              </div>
              <div className="mt-0.5 text-[11px] font-semibold leading-snug text-[var(--text)]">{lang === 'ru' ? rel.ru : rel.en}</div>
              <ul className="mt-2 space-y-2">
                {rel.changes.map((c, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className={'mt-0.5 flex-shrink-0 rounded px-1 py-0.5 text-[9px] font-bold uppercase tracking-wide ' + KIND[c.kind].cls}>
                      {KIND[c.kind][lang]}
                    </span>
                    <span className="min-w-0 text-[11px] leading-snug text-[var(--text)]">{c[lang]}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between border-t border-[var(--border)] px-4 py-2 text-[10px] text-[var(--text-2)]">
          <span>{tr('Version {v} — the whole list is in CHANGELOG.md next to the app.', { v: APP_VERSION })}</span>
          <button type="button" onClick={onClose} className={PRIMARY}>{tr('Got it')}</button>
        </div>
      </div>
    </Overlay>
  );
}
