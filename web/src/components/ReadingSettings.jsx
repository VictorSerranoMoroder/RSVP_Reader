import { useId, useMemo } from 'react';
import { usePrefs } from '../lib/context.jsx';
import { t } from '../i18n/index.js';
import { contrastRatio } from '../lib/color.js';
import { readThemeTokens, resolveTheme, THEME_IDS } from '../lib/theme.js';

export const ALL_THEMES = ['system', ...THEME_IDS];

function Toggle({ label, checked, onChange, hint }) {
  const id = useId();
  return (
    <div className="toggle-row">
      <label htmlFor={id}>
        {label}
        {hint && <span className="hint">{hint}</span>}
      </label>
      <input id={id} type="checkbox" role="switch" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

function Range({ label, value, min, max, step, onChange, format = (v) => v }) {
  const id = useId();
  return (
    <div className="field range-field">
      <div className="row between">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id} className="muted">
          {format(value)}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={String(format(value))}
      />
    </div>
  );
}

function Select({ label, value, onChange, options }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Theme picker with swatches (FR-THM-02/03). */
export function ThemePicker({ value, onChange, includeSame = false, label }) {
  const opts = includeSame ? ['same', ...ALL_THEMES] : ALL_THEMES;
  return (
    <fieldset className="theme-picker">
      <legend>{label}</legend>
      <div className="theme-grid">
        {opts.map((id) => (
          <label key={id} className={`theme-option ${value === id ? 'selected' : ''}`}>
            <input type="radio" name={label} value={id} checked={value === id} onChange={() => onChange(id)} className="visually-hidden" />
            <span className="theme-swatch" data-theme={id === 'system' || id === 'same' ? undefined : id} data-kind={id}>
              <span className="swatch-text">Aa</span>
              <span className="swatch-accent" />
            </span>
            <span className="theme-name">{id === 'same' ? t('settings.readerThemeSame') : t(`settings.themes.${id}`)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function AccentPicker() {
  const { prefs, setPrefs } = usePrefs();
  const id = useId();
  const theme = resolveTheme(prefs.theme);
  const tokens = useMemo(() => readThemeTokens(theme), [theme]);
  const color = prefs.accentOverride || tokens.accent;
  const readerBg = prefs.readerTheme !== 'same' ? readThemeTokens(resolveTheme(prefs.readerTheme)).background : null;
  const ratio = contrastRatio(color, tokens.background);
  const readerRatio = readerBg ? contrastRatio(color, readerBg) : Infinity;
  const worst = Math.min(ratio, readerRatio);
  return (
    <div className="field">
      <label htmlFor={id}>{t('settings.accent')}</label>
      <div className="row gap">
        <input id={id} type="color" value={color} onChange={(e) => setPrefs({ accentOverride: e.target.value })} aria-describedby={`${id}-hint`} />
        <code>{color}</code>
        {prefs.accentOverride && (
          <button type="button" className="btn btn-sm" onClick={() => setPrefs({ accentOverride: null })}>
            {t('settings.accentReset')}
          </button>
        )}
      </div>
      <p className="hint" id={`${id}-hint`}>
        {t('settings.accentHint')}
      </p>
      {prefs.accentOverride && worst < 3 ? (
        <p className="alert alert-warning small" role="alert">
          {t('settings.accentWarning', { ratio: worst.toFixed(1) })}
        </p>
      ) : prefs.accentOverride ? (
        <p className="small muted">{t('settings.accentOk', { ratio: worst.toFixed(1) })}</p>
      ) : null}
    </div>
  );
}

/** Font, size, speed and display options. Used in Settings and in the reader panel. */
export function ReadingOptions({ compact = false }) {
  const { prefs, setPrefs } = usePrefs();
  return (
    <div className="stack">
      <Select
        label={t('settings.font')}
        value={prefs.fontFamily}
        onChange={(v) => setPrefs({ fontFamily: v })}
        options={['sans', 'serif', 'dyslexic', 'hyperlegible'].map((f) => [f, t(`settings.fonts.${f}`)])}
      />
      <Range label={t('settings.fontSize')} value={prefs.fontSize} min={20} max={140} step={2} onChange={(v) => setPrefs({ fontSize: v })} format={(v) => `${v}px`} />
      <Range label={t('settings.fontWeight')} value={prefs.fontWeight} min={300} max={800} step={100} onChange={(v) => setPrefs({ fontWeight: v })} />
      <Range label={t('settings.wpm')} value={prefs.wpm} min={100} max={1000} step={10} onChange={(v) => setPrefs({ wpm: v })} format={(v) => t('reader.wpm', { wpm: v })} />
      <Toggle label={t('settings.anchorBold')} checked={prefs.anchorBold} onChange={(v) => setPrefs({ anchorBold: v })} />
      <Toggle label={t('settings.showGuides')} checked={prefs.showGuides} onChange={(v) => setPrefs({ showGuides: v })} />
      <Toggle label={t('settings.showTimeRemaining')} checked={prefs.showTimeRemaining} onChange={(v) => setPrefs({ showTimeRemaining: v })} />
      <Toggle label={t('settings.showContext')} checked={prefs.showContext} onChange={(v) => setPrefs({ showContext: v })} />
      {!compact && (
        <>
          <Toggle label={t('settings.rampUp')} checked={prefs.rampUp} onChange={(v) => setPrefs({ rampUp: v })} />
          {prefs.rampUp && (
            <Range label={t('settings.rampUpWords')} value={prefs.rampUpWords} min={2} max={30} step={1} onChange={(v) => setPrefs({ rampUpWords: v })} />
          )}
          <Range
            label={t('settings.wordGroup')}
            value={prefs.wordGroup}
            min={1}
            max={3}
            step={1}
            onChange={(v) => setPrefs({ wordGroup: v })}
          />
          <p className="hint">{t('settings.wordGroupHint')}</p>
          <Range
            label={t('settings.holdThreshold')}
            value={prefs.holdThresholdMs}
            min={100}
            max={1000}
            step={10}
            onChange={(v) => setPrefs({ holdThresholdMs: v })}
            format={(v) => `${v} ms`}
          />
          <Range
            label={t('settings.phraseRestartWords')}
            value={prefs.phraseRestartWords}
            min={1}
            max={6}
            step={1}
            onChange={(v) => setPrefs({ phraseRestartWords: v })}
          />
        </>
      )}
    </div>
  );
}

export function TimingOptions() {
  const { prefs, setPrefs } = usePrefs();
  const m = prefs.multipliers;
  const set = (k) => (v) => setPrefs({ multipliers: { [k]: v } });
  const fmt = (v) => `×${Number(v).toFixed(2)}`;
  return (
    <div className="stack">
      <p className="hint">{t('settings.timingHint')}</p>
      <Range label={t('settings.clause')} value={m.clause} min={1} max={4} step={0.05} onChange={set('clause')} format={fmt} />
      <Range label={t('settings.sentence')} value={m.sentence} min={1} max={4} step={0.05} onChange={set('sentence')} format={fmt} />
      <Range label={t('settings.paragraph')} value={m.paragraph} min={1} max={5} step={0.05} onChange={set('paragraph')} format={fmt} />
      <Range label={t('settings.longWord')} value={m.longWord} min={1} max={2.5} step={0.05} onChange={set('longWord')} format={fmt} />
      <Range label={t('settings.symbols')} value={m.symbols} min={1} max={2.5} step={0.05} onChange={set('symbols')} format={fmt} />
    </div>
  );
}

export function HapticOptions() {
  const { prefs, setPrefs } = usePrefs();
  return (
    <div className="stack">
      <Toggle label={t('settings.hapticDial')} checked={prefs.hapticDial} onChange={(v) => setPrefs({ hapticDial: v })} />
      <Toggle label={t('settings.hapticJumps')} checked={prefs.hapticJumps} onChange={(v) => setPrefs({ hapticJumps: v })} />
    </div>
  );
}
