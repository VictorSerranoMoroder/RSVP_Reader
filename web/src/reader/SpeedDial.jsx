import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.js';

export const MIN_WPM = 100;
export const MAX_WPM = 1000;
const STEP = 10;
const DEG_PER_STEP = 15; // FR-RDR-16: ~10 WPM per 15° of turn
const SIZE = 76;
const R = 31;
const START = -135; // arc from -135° to +135° (0° = top)
const SWEEP = 270;

const clamp = (v) => Math.max(MIN_WPM, Math.min(MAX_WPM, v));

function polar(deg, r = R) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [SIZE / 2 + r * Math.cos(a), SIZE / 2 + r * Math.sin(a)];
}

function arcPath(from, to) {
  const [x1, y1] = polar(from);
  const [x2, y2] = polar(to);
  const large = to - from > 180 ? 1 : 0;
  return `M ${x1} ${y1} A ${R} ${R} 0 ${large} 1 ${x2} ${y2}`;
}

/**
 * Round speed dial (FR-RDR-15..19a). Turn clockwise to speed up. Pointer
 * events never reach the reading area (FR-RDR-18). Works as a slider for
 * keyboard and assistive technology (FR-RDR-19).
 */
export default function SpeedDial({ wpm, onChange, onCommit, faded, haptic }) {
  const ref = useRef(null);
  const drag = useRef(null);
  const wheelAcc = useRef(0);
  const commitTimer = useRef(null);
  const [active, setActive] = useState(false);
  const valueRef = useRef(wpm);
  valueRef.current = wpm;

  const set = (v, { commit = false } = {}) => {
    const next = clamp(Math.round(v / 5) * 5);
    const prev = valueRef.current;
    if (next !== prev) {
      valueRef.current = next;
      onChange(next);
      if (haptic && Math.floor(next / 50) !== Math.floor(prev / 50)) navigator.vibrate?.(8);
    }
    clearTimeout(commitTimer.current);
    if (commit) onCommit(next);
    else commitTimer.current = setTimeout(() => onCommit(valueRef.current), 600);
  };

  const angleAt = (e) => {
    const r = ref.current.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    return { angle: (Math.atan2(dy, dx) * 180) / Math.PI, dist: Math.hypot(dx, dy) };
  };

  const onPointerDown = (e) => {
    e.stopPropagation();
    e.preventDefault();
    ref.current.setPointerCapture?.(e.pointerId);
    const { angle } = angleAt(e);
    drag.current = { id: e.pointerId, last: angle, acc: 0 };
    setActive(true);
  };
  const onPointerMove = (e) => {
    e.stopPropagation();
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const { angle, dist } = angleAt(e);
    if (dist < 6) return; // too close to the centre: angle is unstable
    let delta = angle - d.last;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    d.last = angle;
    d.acc += delta; // screen coordinates: positive = clockwise
    const steps = Math.trunc(d.acc / DEG_PER_STEP);
    if (steps) {
      d.acc -= steps * DEG_PER_STEP;
      set(valueRef.current + steps * STEP);
    }
  };
  const onPointerUp = (e) => {
    e.stopPropagation();
    if (drag.current?.id === e.pointerId) {
      drag.current = null;
      ref.current.releasePointerCapture?.(e.pointerId);
      set(valueRef.current, { commit: true });
      setTimeout(() => setActive(false), 1200);
    }
  };

  // Mouse wheel (non-passive so the page does not scroll).
  useEffect(() => {
    const el = ref.current;
    const onWheel = (e) => {
      e.preventDefault();
      e.stopPropagation();
      wheelAcc.current += e.deltaY;
      const threshold = e.deltaMode === 1 ? 1 : 40;
      const steps = Math.trunc(wheelAcc.current / threshold);
      if (steps) {
        wheelAcc.current -= steps * threshold;
        set(valueRef.current - steps * STEP);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const onKeyDown = (e) => {
    const map = { ArrowUp: STEP, ArrowRight: STEP, ArrowDown: -STEP, ArrowLeft: -STEP, PageUp: 50, PageDown: -50 };
    if (e.key in map) {
      set(valueRef.current + map[e.key]);
    } else if (e.key === 'Home') set(MIN_WPM);
    else if (e.key === 'End') set(MAX_WPM);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const frac = (wpm - MIN_WPM) / (MAX_WPM - MIN_WPM);
  const end = START + Math.max(0.5, SWEEP * frac);
  const [kx, ky] = polar(START + SWEEP * frac);

  return (
    <div
      ref={ref}
      className={`speed-dial ${faded && !active ? 'faded' : ''}`}
      role="slider"
      tabIndex={0}
      aria-label={t('reader.speed')}
      aria-valuemin={MIN_WPM}
      aria-valuemax={MAX_WPM}
      aria-valuenow={wpm}
      aria-valuetext={t('reader.wpm', { wpm })}
      aria-orientation="vertical"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
        <circle cx={SIZE / 2} cy={SIZE / 2} r={SIZE / 2 - 1} className="dial-bg" />
        <path d={arcPath(START, START + SWEEP)} className="dial-track" />
        <path d={arcPath(START, end)} className="dial-value" />
        <circle cx={kx} cy={ky} r="4.5" className="dial-knob" />
      </svg>
      <div className="dial-label" aria-hidden="true">
        <span className="dial-wpm">{wpm}</span>
        <span className="dial-unit">{t('reader.wpmUnit')}</span>
      </div>
    </div>
  );
}
