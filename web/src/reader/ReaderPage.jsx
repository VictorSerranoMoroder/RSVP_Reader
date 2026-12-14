import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { usePrefs, useToast } from '../lib/context.jsx';
import { navigate } from '../lib/router.jsx';
import { resolveTheme, applyAccent } from '../lib/theme.js';
import { t, errorText, formatDuration } from '../i18n/index.js';
import Icon from '../components/Icon.jsx';
import Modal from '../components/Modal.jsx';
import { ThemePicker, ReadingOptions } from '../components/ReadingSettings.jsx';
import { ContentStore } from './content.js';
import { RsvpEngine } from './engine.js';
import { WordRenderer } from './renderer.js';
import { ProgressSync } from './progress.js';
import { wordFactor } from './timing.js';
import SpeedDial from './SpeedDial.jsx';

const SAVE_INTERVAL_MS = 10_000;
const TAP_MOVE_PX = 10;
const FONT_STACKS = {
  sans: "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  serif: "'Literata', Georgia, 'Times New Roman', serif",
  dyslexic: "'OpenDyslexic', 'Comic Sans MS', sans-serif",
  hyperlegible: "'Atkinson Hyperlegible', system-ui, sans-serif",
};

const isEditable = (el) => el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));

export default function ReaderPage({ bookId }) {
  const { prefs, setPrefs } = usePrefs();
  const toast = useToast();
  const [phase, setPhase] = useState('loading');
  const [book, setBook] = useState(null);
  const [chapters, setChapters] = useState([]);
  const [total, setTotal] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [overlay, setOverlay] = useState(true);
  const [panel, setPanel] = useState(null);
  const [ended, setEnded] = useState(false);
  const [holding, setHolding] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [wpm, setWpmState] = useState(prefs.wpm);
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement);
  const [scrub, setScrub] = useState(null);
  const [error, setError] = useState(null);

  const rootRef = useRef(null);
  const stageRef = useRef(null);
  const barRef = useRef(null);
  const timeRef = useRef(null);
  const engineRef = useRef(null);
  const storeRef = useRef(null);
  const rendererRef = useRef(null);
  const syncRef = useRef(null);
  const startRef = useRef(0);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const chaptersRef = useRef([]);
  chaptersRef.current = chapters;
  const factorCache = useRef(new Map());
  const lastTimeText = useRef('');

  // ---------- loading ----------
  useEffect(() => {
    let cancelled = false;
    const sync = new ProgressSync(bookId);
    syncRef.current = sync;
    (async () => {
      try {
        const b = await api(`/api/books/${bookId}`);
        if (cancelled) return;
        setBook(b);
        document.title = `${b.title} · ${t('app.name')}`;
        if (b.status !== 'ready') return setPhase('notready');
        const [toc, saved] = await Promise.all([api(`/api/books/${bookId}/toc`), sync.load()]);
        const store = new ContentStore({
          total: toc.wordCount,
          chunkSize: toc.chunkSize,
          fetchChunk: (from, count) => api(`/api/books/${bookId}/content?from=${from}&count=${count}`),
        });
        let start = Math.min(Math.max(0, saved?.wordIndex ?? 0), Math.max(0, toc.wordCount - 1));
        if (saved?.finished && start >= toc.wordCount - 1) start = 0;
        await store.ensure(start);
        // FR-PRG-03: continue from the start of the phrase holding the saved word.
        start = store.phraseStart(start);
        if (cancelled) return;
        storeRef.current = store;
        startRef.current = start;
        setChapters(toc.chapters);
        setTotal(toc.wordCount);
        setPos(start);
        setPhase('ready');
      } catch (err) {
        if (!cancelled) {
          setError(err);
          setPhase('error');
        }
      }
    })();
    return () => {
      cancelled = true;
      document.title = t('app.name');
    };
  }, [bookId]);

  // ---------- helpers ----------
  const chapterAt = useCallback((i) => {
    const list = chaptersRef.current;
    let found = null;
    for (const c of list) {
      if (c.start <= i && i <= c.end) found = c;
      else if (c.start > i) break;
    }
    return found;
  }, []);

  /** Average display-time factor around word i, for time-left estimates. */
  const avgFactor = useCallback((i) => {
    const store = storeRef.current;
    const n = store.chunkOf(i);
    const key = `${n}:${JSON.stringify(prefsRef.current.multipliers)}`;
    if (factorCache.current.has(key)) return factorCache.current.get(key);
    const chunk = store.chunks.get(n);
    if (!chunk) return 1.25;
    let sum = 0;
    for (const [text, flags] of chunk) sum += wordFactor(text, flags, prefsRef.current.multipliers);
    const avg = sum / chunk.length || 1.25;
    factorCache.current.set(key, avg);
    return avg;
  }, []);

  /** "N min left in chapter · M min left in book" at the current speed (FR-RDR-05). */
  const timeLeftText = useCallback(
    (index) => {
      const store = storeRef.current;
      if (!store) return '';
      const msPerWord = (60000 / (engineRef.current?.settings.wpm || prefsRef.current.wpm)) * avgFactor(index);
      const ch = chapterAt(index);
      const bookLeft = formatDuration((store.total - index) * msPerWord);
      return ch
        ? `${t('reader.timeLeftChapter', { time: formatDuration((ch.end - index + 1) * msPerWord) })} · ${t('reader.timeLeftBook', { time: bookLeft })}`
        : t('reader.timeLeftBook', { time: bookLeft });
    },
    [avgFactor, chapterAt],
  );

  const updateLive = useCallback(
    (index) => {
      const store = storeRef.current;
      if (!store) return;
      if (barRef.current) barRef.current.style.transform = `scaleX(${store.total ? (index + 1) / store.total : 0})`;
      if (timeRef.current && prefsRef.current.showTimeRemaining) {
        const text = timeLeftText(index);
        if (text !== lastTimeText.current) {
          lastTimeText.current = text;
          timeRef.current.textContent = text;
        }
      }
    },
    [timeLeftText],
  );

  const save = useCallback(
    (opts = {}) => {
      const engine = engineRef.current;
      const sync = syncRef.current;
      if (!engine || !sync) return;
      const idx = engine.index;
      return sync
        .save(
          {
            wordIndex: idx,
            chapterTitle: chapterAt(idx)?.title ?? null,
            stats: engine.takeStats(),
            finished: opts.finished,
          },
          { keepalive: !!opts.keepalive },
        )
        .catch(() => {});
    },
    [chapterAt],
  );

  // ---------- engine setup ----------
  useEffect(() => {
    if (phase !== 'ready') return;
    const renderer = new WordRenderer(stageRef.current);
    rendererRef.current = renderer;
    renderer.layout();
    const engine = new RsvpEngine({
      store: storeRef.current,
      onFrame: (f) => {
        renderer.render(f.text);
        updateLive(f.start);
      },
      onState: (p) => {
        setPlaying(p);
        if (!p) {
          setPos(engine.index);
          save();
        }
      },
      onEnd: () => {
        setEnded(true);
        setOverlay(true);
        save({ finished: true });
      },
      onWaiting: setWaiting,
    });
    engineRef.current = engine;
    const p = prefsRef.current;
    engine.update({ wpm: p.wpm, multipliers: p.multipliers, rampUp: p.rampUp, rampUpWords: p.rampUpWords, wordGroup: p.wordGroup });
    engine.show(startRef.current);

    const ro = new ResizeObserver(() => renderer.layout());
    ro.observe(stageRef.current);
    document.fonts?.ready.then(() => renderer.layout());

    const onHidden = () => {
      if (document.visibilityState === 'hidden') {
        engine.pause();
        save({ keepalive: true });
      } else if (!engine.playing) {
        // Another device may have moved on while this tab was hidden (FR-PRG-04).
        syncRef.current?.fetchNewer().then(async (newer) => {
          if (!newer || engine.playing || newer.wordIndex === engine.index) return;
          await storeRef.current.ensure(newer.wordIndex);
          engine.seek(storeRef.current.phraseStart(newer.wordIndex));
          setPos(engine.index);
        });
      }
    };
    const onPageHide = () => save({ keepalive: true });
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      ro.disconnect();
      engine.pause();
      save({ keepalive: true });
      renderer.destroy();
      engineRef.current = null;
    };
  }, [phase, updateLive, save]);

  // Keep engine settings in sync with preferences.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.update({ multipliers: prefs.multipliers, rampUp: prefs.rampUp, rampUpWords: prefs.rampUpWords, wordGroup: prefs.wordGroup });
    if (!engine.playing && engine.frame) engine.show(engine.index);
  }, [phase, prefs.multipliers, prefs.rampUp, prefs.rampUpWords, prefs.wordGroup]);

  useEffect(() => {
    const engine = engineRef.current;
    if (engine && engine.settings.wpm !== prefs.wpm) engine.setWpm(prefs.wpm);
    setWpmState(prefs.wpm);
  }, [prefs.wpm, phase]);

  // Re-layout when the font changes.
  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    r.layout();
    document.fonts?.ready.then(() => r.layout());
  }, [prefs.fontFamily, prefs.fontSize, prefs.fontWeight, prefs.anchorBold, phase]);

  // Periodic save while playing (FR-PRG-02).
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => save(), SAVE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [playing, save]);

  // Keep the screen awake while playing (FR-RDR-09).
  useEffect(() => {
    if (!playing || !navigator.wakeLock) return;
    let lock = null;
    let done = false;
    navigator.wakeLock
      .request('screen')
      .then((l) => {
        if (done) l.release();
        else lock = l;
      })
      .catch(() => {});
    return () => {
      done = true;
      lock?.release().catch(() => {});
    };
  }, [playing]);

  // Reader theme (FR-THM-08) and accent override.
  const readerTheme = resolveTheme(prefs.readerTheme === 'same' ? prefs.theme : prefs.readerTheme);
  useEffect(() => {
    if (rootRef.current) applyAccent(rootRef.current, prefs.accentOverride);
  }, [prefs.accentOverride, readerTheme, phase]);

  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // ---------- actions ----------
  const vibrate = (ms) => {
    if (prefsRef.current.hapticJumps) navigator.vibrate?.(ms);
  };

  const jumpTo = useCallback(
    async (target, { doSave = true } = {}) => {
      const engine = engineRef.current;
      const store = storeRef.current;
      if (!engine || target == null) return;
      try {
        await store.ensure(target);
      } catch {
        toast(t('reader.loadError'), { type: 'error' });
        return;
      }
      engine.seek(target);
      setEnded(false);
      setPos(engine.index);
      if (doSave) save();
    },
    [save, toast],
  );

  const tapLeft = useCallback(async () => {
    const engine = engineRef.current;
    const store = storeRef.current;
    if (!engine || engine.index <= 0) return;
    await store.ensure(Math.max(0, engine.index - 200)).catch(() => {});
    const target = store.backTarget(engine.index, prefsRef.current.phraseRestartWords);
    if (target == null) return;
    vibrate(10);
    await jumpTo(target);
  }, [jumpTo]);

  const tapRight = useCallback(async () => {
    const engine = engineRef.current;
    const store = storeRef.current;
    if (!engine) return;
    await store.ensure(Math.min(store.total - 1, engine.index + 200)).catch(() => {});
    const target = store.forwardTarget(engine.index);
    if (target === engine.index) return;
    vibrate(10);
    await jumpTo(target);
  }, [jumpTo]);

  const togglePlay = useCallback((showOverlayOnPause = true) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.playing) {
      engine.pause();
      if (showOverlayOnPause) setOverlay(true);
    } else {
      if (engine.ended || ended) return;
      setOverlay(false);
      setPanel(null);
      engine.play();
    }
  }, [ended]);

  const step = useCallback(
    async (delta) => {
      const engine = engineRef.current;
      if (!engine || engine.playing) return;
      const target = Math.max(0, Math.min(storeRef.current.total - 1, delta > 0 ? engine.frame.end + 1 : engine.index - 1));
      await jumpTo(target, { doSave: false });
    },
    [jumpTo],
  );

  const changeWpm = useCallback(
    (v, commit = false) => {
      const engine = engineRef.current;
      const w = engine ? engine.setWpm(v) : Math.max(100, Math.min(1000, v));
      setWpmState(w);
      lastTimeText.current = '';
      if (engine) updateLive(engine.index);
      if (commit) setPrefs({ wpm: w });
    },
    [setPrefs, updateLive],
  );

  const close = useCallback(() => {
    navigate('/');
  }, []);

  // ---------- pointer: tap zones and press-and-hold (FR-RDR-20..26) ----------
  const gesture = useRef(null);
  const onPointerDown = (e) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const engine = engineRef.current;
    if (!engine) return;
    const g = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), wasPlaying: engine.playing, moved: false, hold: false };
    g.timer = setTimeout(() => {
      if (g.moved || gesture.current !== g) return;
      g.hold = true;
      if (engine.playing) engine.pause();
      setHolding(true);
    }, prefsRef.current.holdThresholdMs);
    gesture.current = g;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) > TAP_MOVE_PX) {
      g.moved = true;
      if (!g.hold) clearTimeout(g.timer);
    }
  };
  const endGesture = (e, cancelled) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    gesture.current = null;
    clearTimeout(g.timer);
    const engine = engineRef.current;
    if (g.hold) {
      setHolding(false);
      if (g.wasPlaying && engine && !engine.playing) engine.play();
      return;
    }
    if (cancelled || g.moved || !engine) return;
    if (performance.now() - g.t >= prefsRef.current.holdThresholdMs) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientX - rect.left) / rect.width;
    if (rel < 1 / 3) tapLeft();
    else if (rel > 2 / 3) tapRight();
    else togglePlay(true);
  };

  // ---------- keyboard (FR-RDR-30) ----------
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  useEffect(() => {
    if (phase !== 'ready') return;
    let space = null;
    const onKeyDown = (e) => {
      if (panelRef.current) return; // dialogs handle their own keys (Esc closes them)
      if (isEditable(e.target) || e.target.closest?.('.speed-dial')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const engine = engineRef.current;
      if (!engine) return;
      switch (e.key) {
        case ' ':
        case 'Spacebar': {
          e.preventDefault();
          if (e.repeat || space) return;
          const s = { wasPlaying: engine.playing, hold: false };
          s.timer = setTimeout(() => {
            s.hold = true;
            if (engine.playing) engine.pause();
            setHolding(true);
          }, prefsRef.current.holdThresholdMs);
          space = s;
          break;
        }
        case 'ArrowLeft':
          e.preventDefault();
          if (e.shiftKey) step(-1);
          else tapLeft();
          break;
        case 'ArrowRight':
          e.preventDefault();
          if (e.shiftKey) step(1);
          else tapRight();
          break;
        case 'ArrowUp':
          e.preventDefault();
          changeWpm(engine.settings.wpm + 25, true);
          break;
        case 'ArrowDown':
          e.preventDefault();
          changeWpm(engine.settings.wpm - 25, true);
          break;
        case 'Escape':
          e.preventDefault();
          if (overlayRef.current && engine.playing === false && !ended) setOverlay(false);
          else close();
          break;
        default:
      }
    };
    const onKeyUp = (e) => {
      if (e.key !== ' ' && e.key !== 'Spacebar') return;
      if (!space) return;
      e.preventDefault();
      const s = space;
      space = null;
      clearTimeout(s.timer);
      const engine = engineRef.current;
      if (!engine) return;
      if (s.hold) {
        setHolding(false);
        if (s.wasPlaying) engine.play();
      } else {
        togglePlay(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      if (space) clearTimeout(space.timer);
    };
  }, [phase, tapLeft, tapRight, step, changeWpm, togglePlay, close, ended]);

  // Keep the word and the paused context clear of the overlay controls.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || phase !== 'ready') return;
    const top = root.querySelector('.reader-top');
    const bottom = root.querySelector('.reader-bottom');
    const update = () => {
      root.style.setProperty('--overlay-top', `${top && overlay ? top.offsetHeight : 0}px`);
      root.style.setProperty('--overlay-bottom', `${bottom && overlay ? bottom.offsetHeight : 0}px`);
    };
    update();
    if (!overlay || !bottom) return;
    const ro = new ResizeObserver(update);
    if (top) ro.observe(top);
    ro.observe(bottom);
    return () => ro.disconnect();
  }, [overlay, ended, phase]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else rootRef.current?.requestFullscreen?.().catch(() => {});
  };

  // ---------- derived UI ----------
  const store = storeRef.current;
  const shownPos = scrub ?? pos;
  const currentChapter = phase === 'ready' ? chapterAt(shownPos) : null;
  const percent = total ? Math.round(((shownPos + 1) / total) * 1000) / 10 : 0;
  const paused = !playing;

  const context = useMemo(() => {
    if (!paused || !store || !prefs.showContext || phase !== 'ready' || ended) return null;
    const engine = engineRef.current;
    const frameEnd = engine?.frame?.end ?? pos;
    const { start, end } = store.contextRange(pos);
    const words = [];
    for (let i = start; i <= end; i++) {
      const w = store.text(i);
      if (w === undefined) continue;
      words.push({ i, w, current: i >= pos && i <= frameEnd });
    }
    return words;
  }, [paused, pos, prefs.showContext, phase, ended, prefs.wordGroup]);

  const fontVars = {
    '--reader-font': FONT_STACKS[prefs.fontFamily] || FONT_STACKS.sans,
    '--reader-size': `${prefs.fontSize}px`,
    '--reader-weight': prefs.fontWeight,
  };

  if (phase === 'loading' || phase === 'error' || phase === 'notready') {
    return (
      <div className="reader reader-message" data-theme={readerTheme} ref={rootRef}>
        <div className="card narrow center">
          {phase === 'loading' && <p aria-busy="true">{t('reader.loading')}</p>}
          {phase === 'error' && (
            <p role="alert">{errorText(error)}</p>
          )}
          {phase === 'notready' && (
            <p role="alert">{book?.status === 'no_text' ? t('library.noTextHelp') : t('reader.notReady')}</p>
          )}
          {phase !== 'loading' && (
            <button type="button" className="btn" onClick={close}>
              {t('reader.backToLibrary')}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={`reader ${playing ? 'is-playing' : 'is-paused'} ${prefs.anchorBold ? 'anchor-bold' : ''} ${holding ? 'is-holding' : ''}`}
      data-theme={readerTheme}
      style={fontVars}
      role="application"
      aria-roledescription={t('reader.label')}
      aria-label={book?.title}
    >
      <div className="reader-progress" aria-hidden="true">
        <span ref={barRef} />
      </div>
      {prefs.showTimeRemaining && <div className="reader-time" ref={timeRef} aria-hidden="true" />}

      {/* Reading area: tap zones + hold. Overlay controls and the dial are siblings, so their events never reach it. */}
      <div
        className="reading-area"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endGesture(e, false)}
        onPointerCancel={(e) => endGesture(e, true)}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="focus-area">
          {prefs.showGuides && (
            <>
              <span className="guide guide-top" aria-hidden="true" />
              <span className="guide guide-bottom" aria-hidden="true" />
            </>
          )}
          <div className="stage" ref={stageRef} />
        </div>
        {context && context.length > 0 && (
          <p className="context" aria-label={t('reader.contextLabel')}>
            {context.map((x) => (
              <span key={x.i} className={x.current ? 'current' : undefined}>
                {x.w}{' '}
              </span>
            ))}
          </p>
        )}
        {waiting && <div className="reader-waiting">{t('app.loading')}</div>}
      </div>

      {/* Live status for screen readers. */}
      <p className="visually-hidden" aria-live="polite">
        {playing ? t('reader.play') : t('reader.paused')}
      </p>

      {overlay && !ended && (
        <>
          <div className="reader-top">
            <button type="button" className="icon-btn" onClick={close} aria-label={t('reader.backToLibrary')} title={t('reader.backToLibrary')}>
              <Icon name="back" />
            </button>
            <div className="reader-title">
              <strong>{book?.title}</strong>
              {currentChapter && <span className="muted">{currentChapter.title}</span>}
            </div>
            <button type="button" className="icon-btn" onClick={() => setPanel('toc')} aria-label={t('reader.chapters')} title={t('reader.chapters')}>
              <Icon name="toc" />
            </button>
            <button type="button" className="icon-btn" onClick={() => setPanel('bookmarks')} aria-label={t('reader.bookmarks')} title={t('reader.bookmarks')}>
              <Icon name="bookmark" />
            </button>
            <button type="button" className="icon-btn" onClick={() => setPanel('settings')} aria-label={t('reader.settings')} title={t('reader.settings')}>
              <Icon name="settings" />
            </button>
            {document.fullscreenEnabled && (
              <button
                type="button"
                className="icon-btn hide-sm"
                onClick={toggleFullscreen}
                aria-label={fullscreen ? t('reader.exitFullscreen') : t('reader.fullscreen')}
                title={fullscreen ? t('reader.exitFullscreen') : t('reader.fullscreen')}
              >
                <Icon name={fullscreen ? 'exitFullscreen' : 'fullscreen'} />
              </button>
            )}
          </div>

          <div className="reader-bottom">
            <div className="scrubber">
              {scrub !== null && (
                <div className="scrub-bubble" aria-hidden="true">
                  {t('reader.scrubberValue', { chapter: currentChapter?.title || book?.title, percent })}
                </div>
              )}
              <input
                type="range"
                min={0}
                max={Math.max(0, total - 1)}
                step={1}
                value={shownPos}
                aria-label={t('reader.position')}
                aria-valuetext={t('reader.scrubberValue', { chapter: currentChapter?.title || book?.title, percent })}
                onChange={(e) => setScrub(Number(e.target.value))}
                onPointerUp={() => {
                  if (scrub !== null) {
                    const v = scrub;
                    setScrub(null);
                    storeRef.current.ensure(v).then(() => jumpTo(storeRef.current.phraseStart(v)));
                  }
                }}
                onKeyUp={() => {
                  if (scrub !== null) {
                    const v = scrub;
                    setScrub(null);
                    storeRef.current.ensure(v).then(() => jumpTo(storeRef.current.phraseStart(v)));
                  }
                }}
                onBlur={() => setScrub(null)}
              />
              <div className="row between small muted">
                <span>{currentChapter?.title || ''}</span>
                <span className="nowrap">
                  {prefs.showTimeRemaining && total ? `${timeLeftText(shownPos)} · ` : ''}
                  {percent}%
                </span>
              </div>
            </div>
            <div className="transport">
              <button type="button" className="icon-btn" onClick={tapLeft} aria-label={t('reader.prevPhrase')} title={t('reader.prevPhrase')}>
                <Icon name="prevPhrase" />
              </button>
              <button type="button" className="icon-btn" onClick={() => step(-1)} aria-label={t('reader.prevWord')} title={t('reader.prevWord')}>
                <Icon name="stepBack" />
              </button>
              <button type="button" className="play-btn" onClick={() => togglePlay(true)} aria-label={playing ? t('reader.pause') : t('reader.play')}>
                <Icon name={playing ? 'pause' : 'play'} size={28} />
              </button>
              <button type="button" className="icon-btn" onClick={() => step(1)} aria-label={t('reader.nextWord')} title={t('reader.nextWord')}>
                <Icon name="stepForward" />
              </button>
              <button type="button" className="icon-btn" onClick={tapRight} aria-label={t('reader.nextPhrase')} title={t('reader.nextPhrase')}>
                <Icon name="nextPhrase" />
              </button>
            </div>
            <p className="reader-help small muted">
              <span className="touch-only">{t('reader.help')}</span>
              <span className="pointer-only">{t('reader.keysHelp')}</span>
            </p>
          </div>
        </>
      )}

      {ended && (
        <div className="reader-end card" role="dialog" aria-labelledby="end-title">
          <h2 id="end-title">{t('reader.end')}</h2>
          <p className="muted">{t('reader.endHint')}</p>
          <div className="row gap center">
            <button type="button" className="btn" onClick={() => jumpTo(0)}>
              {t('reader.restart')}
            </button>
            <button type="button" className="btn btn-primary" onClick={close}>
              {t('reader.backToLibrary')}
            </button>
          </div>
        </div>
      )}

      <SpeedDial
        wpm={wpm}
        faded={playing}
        haptic={prefs.hapticDial}
        onChange={(v) => changeWpm(v)}
        onCommit={(v) => setPrefs({ wpm: v })}
      />

      <Modal open={panel === 'toc'} title={t('reader.chapters')} onClose={() => setPanel(null)} size="drawer">
        {chapters.length === 0 ? (
          <p className="muted">{t('reader.noChapters')}</p>
        ) : (
          <ol className="toc">
            {chapters.map((c) => (
              <li key={c.index} className={`toc-l${Math.min(c.level, 4)}`}>
                <button
                  type="button"
                  className={`toc-item ${currentChapter?.index === c.index ? 'current' : ''}`}
                  aria-current={currentChapter?.index === c.index ? 'true' : undefined}
                  onClick={() => {
                    setPanel(null);
                    jumpTo(c.start);
                  }}
                >
                  <span>{c.title}</span>
                  <span className="muted small">{total ? Math.round((c.start / total) * 100) : 0}%</span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </Modal>

      <Modal open={panel === 'settings'} title={t('reader.settings')} onClose={() => setPanel(null)} size="drawer">
        <ThemePicker label={t('settings.readerTheme')} includeSame value={prefs.readerTheme} onChange={(v) => setPrefs({ readerTheme: v })} />
        <ReadingOptions compact />
      </Modal>

      <BookmarksPanel
        open={panel === 'bookmarks'}
        bookId={bookId}
        onClose={() => setPanel(null)}
        currentIndex={pos}
        store={store}
        chapterAt={chapterAt}
        total={total}
        onJump={(i) => {
          setPanel(null);
          jumpTo(i);
        }}
      />
    </div>
  );
}

function BookmarksPanel({ open, bookId, onClose, currentIndex, store, chapterAt, total, onJump }) {
  const [list, setList] = useState([]);
  const toast = useToast();
  useEffect(() => {
    if (open) api(`/api/books/${bookId}/bookmarks`).then(setList).catch(() => {});
  }, [open, bookId]);

  const snippet = (i) => {
    if (!store) return '';
    const words = [];
    for (let j = i; j < Math.min(i + 10, total); j++) {
      const w = store.text(j);
      if (w === undefined) break;
      words.push(w);
    }
    return words.join(' ');
  };

  const add = async () => {
    try {
      const b = await api(`/api/books/${bookId}/bookmarks`, {
        method: 'POST',
        body: { wordIndex: currentIndex, note: snippet(currentIndex) },
      });
      setList((l) => [...l, b].sort((a, c) => a.wordIndex - c.wordIndex));
      toast(t('reader.bookmarkAdded'));
    } catch (err) {
      toast(errorText(err), { type: 'error' });
    }
  };

  return (
    <Modal open={open} title={t('reader.bookmarks')} onClose={onClose} size="drawer">
      <button type="button" className="btn btn-primary btn-block" onClick={add}>
        <Icon name="bookmark" size={18} /> {t('reader.addBookmark')}
      </button>
      {list.length === 0 ? (
        <p className="muted mt">{t('reader.noBookmarks')}</p>
      ) : (
        <ul className="bookmark-list">
          {list.map((b) => (
            <li key={b.id}>
              <button type="button" className="bookmark-jump" onClick={() => onJump(b.wordIndex)}>
                <span className="small muted">
                  {chapterAt(b.wordIndex)?.title || ''} · {total ? Math.round(((b.wordIndex + 1) / total) * 100) : 0}%
                </span>
                <span>{b.note || '…'}</span>
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={t('reader.removeBookmark')}
                onClick={async () => {
                  await api(`/api/books/${bookId}/bookmarks/${b.id}`, { method: 'DELETE' }).catch(() => {});
                  setList((l) => l.filter((x) => x.id !== b.id));
                }}
              >
                <Icon name="trash" size={18} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
