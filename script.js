/*
 * CadenceLock: keystroke-dynamics authentication demo.
 *
 * This is a demonstration of the idea, not production-grade authentication.
 *
 * Sections:
 *   1. Configuration
 *   2. Helpers
 *   3. Keystroke recorder  (input engine: keeps text and timestamps in sync)
 *   4. Enrollment          (collects attempts, builds the reference profile)
 *   5. Scoring             (pure functions: compares a sample with the profile)
 *   6. Application state and validation
 *   7. Rendering
 *   8. Actions and event wiring
 */
(() => {
  'use strict';

  /* ======================================================================
   * 1. CONFIGURATION
   * ==================================================================== */
  const CONFIG = Object.freeze({
    PASSPHRASE: 'CadenceLock@2026',
    ENROLL_ATTEMPTS: 3,
    HISTORY_LIMIT: 5,
    MAX_INTERVAL_MS: 4000,   // a longer pause between two keys invalidates the attempt
    DEFAULT_TOLERANCE: 50,   // slider position, 0 (strict) to 100 (lenient)
    THRESHOLD_STRICT: 85,    // similarity % required when tolerance = 0
    THRESHOLD_LENIENT: 55,   // similarity % required when tolerance = 100
    REF_FLOOR_MS: 80,        // very short reference intervals are not allowed to dominate scoring
    CLOSE_INTERVAL: 0.75,    // a single interval counts as "close" at or above this match
  });

  const PASSPHRASE = CONFIG.PASSPHRASE;
  const INTERVAL_COUNT = PASSPHRASE.length - 1;

  /* ======================================================================
   * 2. HELPERS
   * ==================================================================== */
  const $ = (id) => document.getElementById(id);

  const mean = (values) =>
    values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : 0;

  // Sample standard deviation (n - 1). Returns 0 when there is only one value.
  const stdev = (values) => {
    if (values.length < 2) return 0;
    const m = mean(values);
    return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1));
  };

  const round1 = (n) => Math.round(n * 10) / 10;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const els = {
    themeToggle: $('theme-toggle'),
    input: $('typing-input'),
    inputLabel: $('input-label'),
    passphrase: $('passphrase'),
    phaseBadge: $('phase-badge'),
    submitBtn: $('submit-btn'),
    submitLabel: $('submit-label'),
    clearBtn: $('clear-btn'),
    resetBtn: $('reset-btn'),
    status: $('status-line'),
    liveChars: $('live-chars'),
    liveIntervals: $('live-intervals'),
    liveState: $('live-state'),
    enrollKeys: $('enroll-keys'),
    enrollCount: $('enroll-count'),
    enrollNote: $('enroll-note'),
    profileSummary: $('profile-summary'),
    anState: $('an-state'),
    anWave: $('an-wave'),
    anRef: $('an-ref'),
    anYou: $('an-you'),
    anPace: $('an-pace'),
    anClose: $('an-close'),
    anSummary: $('an-summary'),
    verifyNote: $('verify-note'),
    tolerance: $('tolerance'),
    toleranceValue: $('tolerance-value'),
    thresholdReadout: $('threshold-readout'),
    plate: $('result-plate'),
    plateTitle: $('result-title'),
    plateDetail: $('result-detail'),
    statSimilarity: $('stat-similarity'),
    statRequired: $('stat-required'),
    statDeviation: $('stat-deviation'),
    statClose: $('stat-close'),
    chart: $('chart'),
    chartCaption: $('chart-caption'),
    dataBody: $('data-body'),
    historyList: $('history-list'),
    historyEmpty: $('history-empty'),
  };

  /* ---------- Theme control ---------- */
  const THEME_KEY = 'cadencelock-theme';
  const themeMeta = document.querySelector('meta[name="theme-color"]');

  function applyTheme(theme) {
    const light = theme === 'light';
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    if (themeMeta) themeMeta.content = light ? '#f4eddf' : '#07090a';
    els.themeToggle.setAttribute('aria-pressed', String(light));
    els.themeToggle.setAttribute('aria-label', light ? 'Switch to dark theme' : 'Switch to light theme');
    els.themeToggle.querySelector('.theme-toggle-icon').textContent = light ? '◐' : '☼';
    els.themeToggle.querySelector('.theme-toggle-label').textContent = light ? 'Dark theme' : 'Light theme';
  }

  let savedTheme = 'dark';
  try {
    const stored = sessionStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark') savedTheme = stored;
  } catch (_) {
    // The page still works if browser storage is unavailable.
  }
  applyTheme(savedTheme);
  els.themeToggle.addEventListener('click', () => {
    const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(nextTheme);
    try { sessionStorage.setItem(THEME_KEY, nextTheme); } catch (_) {}
  });

  /* ======================================================================
   * 3. KEYSTROKE RECORDER
   *
   * The core idea: `records` is an array that always mirrors the input's
   * text, one {char, t} entry per character. We never "pop the last
   * timestamp" on Backspace. Instead, on every `input` event we diff the
   * old text against the new text, find exactly which span was removed and
   * which was inserted, and splice the records the same way. That keeps
   * characters and timestamps aligned for Backspace, Delete, cut, selection
   * replacement and mid-string edits alike.
   *
   * Timing source: `keydown` stamps performance.now() for a printable key.
   * The next `input` event consumes that stamp. If no matching keydown
   * exists (some mobile keyboards report key "Unidentified"), the stamp is
   * taken in the input event, which is slightly less precise but stays
   * consistent.
   *
   * Any edit (a removal, or an insertion anywhere but the end) sets the
   * `edited` flag. The records stay in sync regardless, but the attempt is
   * invalid and is never used for enrollment or verification.
   * ==================================================================== */
  function createRecorder(input, hooks) {
    let records = [];      // [{ char, t }], same length and order as input.value
    let prevValue = '';
    let pending = null;    // { key, t } from the latest printable keydown
    let edited = false;

    const BLOCKED_INPUT_TYPES = [
      'insertFromPaste', 'insertFromPasteAsQuotation', 'insertFromDrop', 'insertFromYank',
    ];

    // A key that produces exactly one character (no shortcut modifiers).
    // Shift, arrows, Enter, Tab, F-keys and so on have longer key names.
    const isPrintable = (e) =>
      typeof e.key === 'string' && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;

    input.addEventListener('keydown', (e) => {
      if (!isPrintable(e)) return;
      if (e.repeat) {
        // Auto-repeat: swallow it so no extra character or timestamp is created.
        e.preventDefault();
        return;
      }
      pending = { key: e.key, t: performance.now() };
    });

    // Paste and drop are blocked at every layer they can arrive from.
    const blockInsert = (e) => {
      e.preventDefault();
      hooks.onBlocked('Pasting and dropping text are disabled. Type the passphrase on the keyboard.');
    };
    input.addEventListener('paste', blockInsert);
    input.addEventListener('drop', blockInsert);
    input.addEventListener('beforeinput', (e) => {
      if (BLOCKED_INPUT_TYPES.includes(e.inputType)) blockInsert(e);
    });

    input.addEventListener('input', () => {
      const next = input.value;
      if (next === prevValue) return;
      reconcile(prevValue, next, performance.now());
      prevValue = next;
      hooks.onChange();
    });

    /** Bring `records` in line with a change from `prev` text to `next` text. */
    function reconcile(prev, next, now) {
      // 1. Minimal diff: shared prefix, then shared suffix that does not overlap it.
      let p = 0;
      const max = Math.min(prev.length, next.length);
      while (p < max && prev[p] === next[p]) p++;
      let s = 0;
      while (s < max - p && prev[prev.length - 1 - s] === next[next.length - 1 - s]) s++;

      const removed = prev.length - p - s;
      const inserted = next.slice(p, next.length - s);
      let start = p;

      // 2. Repeated characters make the diff ambiguous ("aa" to "a" could be
      //    either 'a'). The caret sits right after the edit, so use it to
      //    choose the real position, but only if it reproduces the new text.
      const hinted = input.selectionStart - inserted.length;
      if (
        hinted >= 0 &&
        hinted + removed <= prev.length &&
        prev.slice(0, hinted) + inserted + prev.slice(hinted + removed) === next
      ) {
        start = hinted;
      }

      // 3. Timestamp for new characters: the matching keydown if there is a
      //    fresh one, otherwise "now".
      let t = now;
      if (pending && inserted.length === 1 && pending.key === inserted && now - pending.t < 500) {
        t = pending.t;
      }
      pending = null;

      // 4. Apply the same splice to the timing records.
      const fresh = inserted.split('').map((char) => ({ char, t }));
      records.splice(start, removed, ...fresh);

      // Anything except a plain append at the end is an edit.
      if (removed > 0 || start < prev.length) edited = true;

      // 5. Safety net: records must mirror the text exactly. If they ever do
      //    not, rebuild them and refuse to trust the attempt.
      if (records.length !== next.length || records.some((r, i) => r.char !== next[i])) {
        records = next.split('').map((char) => ({ char, t: now }));
        edited = true;
      }
    }

    return {
      text: () => input.value,
      length: () => records.length,
      isEdited: () => edited,
      /** Milliseconds between each pair of consecutive characters. */
      intervals: () => records.slice(1).map((r, i) => r.t - records[i].t),
      reset() {
        records = [];
        prevValue = '';
        pending = null;
        edited = false;
        input.value = '';
      },
    };
  }

  /* ======================================================================
   * 4. ENROLLMENT
   * Collects clean attempts and turns them into a reference profile:
   * for each interval position, the mean and the spread across attempts.
   * ==================================================================== */
  function createEnrollment(requiredAttempts) {
    let attempts = [];   // each entry: an array of interval times in ms
    let profile = null;

    function buildProfile(list) {
      const positions = list[0].length;
      const meanByPosition = [];
      const spreadByPosition = [];
      for (let i = 0; i < positions; i++) {
        const column = list.map((a) => a[i]);
        meanByPosition.push(mean(column));
        spreadByPosition.push(stdev(column));
      }
      return {
        mean: meanByPosition,
        spread: spreadByPosition,
        attempts: list.length,
        meanTotal: mean(list.map((a) => a.reduce((sum, v) => sum + v, 0))),
      };
    }

    return {
      add(intervals) {
        attempts.push(intervals);
        if (attempts.length >= requiredAttempts) profile = buildProfile(attempts);
      },
      count: () => attempts.length,
      isComplete: () => profile !== null,
      profile: () => profile,
      reset() {
        attempts = [];
        profile = null;
      },
    };
  }

  /* ======================================================================
   * 5. SCORING (verification logic, kept separate from enrollment)
   *
   * For every interval i we compare the typed time with the reference mean:
   *
   *   difference_i = |typed_i - reference_i|
   *   scale_i      = max(reference_i, 80 ms) + spread_i
   *   match_i      = 1 - min(1, difference_i / scale_i)
   *
   * The scale is the reference interval itself, widened by how much the
   * person varied at that spot during enrollment. Similarity is the average
   * match across all intervals, shown as a percentage.
   *
   * The tolerance slider does not change the similarity. It changes the
   * similarity required to be granted access, from 85% (strict) down to
   * 55% (lenient). The default sits in the middle at 70%.
   * ==================================================================== */
  function thresholdFor(tolerance) {
    const span = CONFIG.THRESHOLD_STRICT - CONFIG.THRESHOLD_LENIENT;
    return round1(CONFIG.THRESHOLD_STRICT - (span * tolerance) / 100);
  }

  function scoreRow(profile, i, value) {
    const ref = profile.mean[i];
    const spread = profile.spread[i];
    const diff = value - ref;
    const scale = Math.max(ref, CONFIG.REF_FLOOR_MS) + spread;
    const match = 1 - Math.min(1, Math.abs(diff) / scale);
    return { ref, spread, value, diff, match };
  }

  function scoreAttempt(profile, sample, tolerance) {
    const rows = sample.map((value, i) => scoreRow(profile, i, value));
    // Round first, then decide, so the number on screen is the number compared.
    const similarity = round1(mean(rows.map((r) => r.match)) * 100);
    const threshold = thresholdFor(tolerance);
    return {
      sample,
      rows,
      similarity,
      threshold,
      tolerance,
      granted: similarity >= threshold,
      meanDifference: mean(rows.map((r) => Math.abs(r.diff))),
      closeCount: rows.filter((r) => r.match >= CONFIG.CLOSE_INTERVAL).length,
    };
  }

  /* ======================================================================
   * 6. APPLICATION STATE AND VALIDATION
   * ==================================================================== */
  const enrollment = createEnrollment(CONFIG.ENROLL_ATTEMPTS);
  const recorder = createRecorder(els.input, {
    onChange: handleTyping,
    onBlocked: (message) => setStatus(message, 'error'),
  });

  let lastResult = null;   // most recent scored verification
  let history = [];        // newest first, capped at HISTORY_LIMIT
  let attemptNumber = 0;   // running count of scored verifications

  const phase = () => (enrollment.isComplete() ? 'verify' : 'enroll');

  /**
   * Shared validation for both phases. An attempt must be complete, correct,
   * unedited and typed in one steady pass before it can be used.
   * Returns { ok, message, clear }. `clear` means the field cannot be
   * repaired without editing, so it is wiped for a fresh attempt.
   */
  function validateTyped() {
    const typed = recorder.text();

    if (recorder.isEdited()) {
      return {
        ok: false, clear: true,
        message: 'This attempt included an edit (Backspace, Delete, cut or a selection), so it cannot be used. The field was cleared. Type the passphrase again without correcting anything.',
      };
    }
    if (typed.length === 0) {
      return { ok: false, clear: false, message: 'Nothing typed yet. Type the passphrase shown above, then submit.' };
    }
    if (typed.length < PASSPHRASE.length && PASSPHRASE.startsWith(typed)) {
      return {
        ok: false, clear: false,
        message: `Incomplete: ${typed.length} of ${PASSPHRASE.length} characters. Keep typing the passphrase, then submit.`,
      };
    }
    if (typed !== PASSPHRASE) {
      let firstWrong = 0;
      while (firstWrong < typed.length && typed[firstWrong] === PASSPHRASE[firstWrong]) firstWrong++;
      const detail = typed.length > PASSPHRASE.length && firstWrong === PASSPHRASE.length
        ? 'There are extra characters at the end.'
        : `Character ${firstWrong + 1} does not match.`;
      return {
        ok: false, clear: true,
        message: `Incorrect passphrase. ${detail} The field was cleared. Type it again exactly as shown.`,
      };
    }

    const gaps = recorder.intervals();
    const slowest = Math.max(...gaps);
    if (slowest > CONFIG.MAX_INTERVAL_MS) {
      const at = gaps.indexOf(slowest) + 1;
      return {
        ok: false, clear: true,
        message: `A pause of ${(slowest / 1000).toFixed(1)} s was detected after character ${at}. The field was cleared. Type the passphrase in one steady flow.`,
      };
    }
    return { ok: true };
  }

  /* ======================================================================
   * 7. RENDERING
   * ==================================================================== */
  let passphraseCaps = [];

  function buildPassphrase() {
    passphraseCaps = PASSPHRASE.split('').map((ch) => {
      const cap = el('span', 'pk', ch);
      cap.setAttribute('aria-hidden', 'true');
      return cap;
    });
    els.passphrase.replaceChildren(...passphraseCaps);
    els.passphrase.setAttribute('aria-label', `Passphrase to type: ${PASSPHRASE}`);
    // Keep everything that depends on the passphrase or attempt count tied to CONFIG.
    els.chart.style.setProperty('--n', String(INTERVAL_COUNT));
    els.enrollNote.textContent = `${CONFIG.ENROLL_ATTEMPTS} clean attempts build your reference rhythm.`;
    els.enrollKeys.replaceChildren(...Array.from({ length: CONFIG.ENROLL_ATTEMPTS }, (_, i) => {
      const li = el('li', 'enroll-key');
      li.dataset.state = i === 0 ? 'current' : 'pending';
      const caption = el('span', 'key-caption');
      caption.append(el('span', '', `Attempt ${i + 1}`), el('span', 'key-state', i === 0 ? 'in progress' : 'waiting'));
      li.append(el('span', 'key-top', String(i + 1)), caption);
      li.firstChild.setAttribute('aria-hidden', 'true');
      return li;
    }));
  }

  let lastStatus = '';
  function setStatus(message, state = 'info') {
    // Skip identical updates so screen readers are not re-announcing every keystroke.
    const key = `${state}|${message}`;
    if (key === lastStatus) return;
    lastStatus = key;
    els.status.textContent = message;
    els.status.dataset.state = state;
  }

  function idlePrompt() {
    return phase() === 'enroll'
      ? `Enrollment attempt ${enrollment.count() + 1} of ${CONFIG.ENROLL_ATTEMPTS}. Type the passphrase, then press Enter.`
      : 'Verification. Type the passphrase, then press Enter.';
  }

  /** Per-keystroke UI: keycaps, counters, live bars. */
  function renderTyping() {
    const typed = recorder.text();
    passphraseCaps.forEach((cap, i) => {
      cap.classList.toggle('is-ok', i < typed.length && typed[i] === PASSPHRASE[i]);
      cap.classList.toggle('is-bad', i < typed.length && typed[i] !== PASSPHRASE[i]);
      cap.classList.toggle('is-next', i === typed.length);
    });
    els.liveChars.textContent = `${recorder.length()} / ${PASSPHRASE.length}`;
    els.liveIntervals.textContent = String(Math.max(0, recorder.length() - 1));
    els.liveState.textContent = recorder.isEdited() ? 'Edited, invalid' : 'Clean';
    els.liveState.classList.toggle('is-bad', recorder.isEdited());
    renderChart();
    renderAnalysis();
  }

  function renderPhase() {
    const enrolling = phase() === 'enroll';
    const label = enrolling
      ? `Enrollment attempt ${enrollment.count() + 1} of ${CONFIG.ENROLL_ATTEMPTS}`
      : 'Verification attempt';
    els.phaseBadge.textContent = enrolling
      ? `Enrollment, attempt ${enrollment.count() + 1} of ${CONFIG.ENROLL_ATTEMPTS}`
      : 'Verification';
    els.inputLabel.textContent = label;
    els.submitLabel.textContent = enrolling ? 'Record attempt' : 'Verify rhythm';
  }

  function renderEnrollment() {
    const count = enrollment.count();
    const done = enrollment.isComplete();
    Array.from(els.enrollKeys.children).forEach((item, i) => {
      const state = i < count ? 'done' : i === count && !done ? 'current' : 'pending';
      item.dataset.state = state;
      item.querySelector('.key-state').textContent =
        state === 'done' ? 'recorded' : state === 'current' ? 'in progress' : 'waiting';
    });
    els.enrollCount.textContent = `${Math.min(count, CONFIG.ENROLL_ATTEMPTS)} of ${CONFIG.ENROLL_ATTEMPTS}`;

    const profile = enrollment.profile();
    els.profileSummary.textContent = profile
      ? `Reference built from ${profile.attempts} attempts. Mean interval ${Math.round(mean(profile.mean))} ms, typical spread ${Math.round(mean(profile.spread))} ms, total ${(profile.meanTotal / 1000).toFixed(2)} s.`
      : `${count} of ${CONFIG.ENROLL_ATTEMPTS} attempts recorded. The reference profile is built after the last one.`;
  }

  function renderVerification() {
    const ready = enrollment.isComplete();
    const tolerance = Number(els.tolerance.value);

    els.toleranceValue.textContent = String(tolerance);
    els.tolerance.setAttribute('aria-valuetext', `Tolerance ${tolerance}, requires ${thresholdFor(tolerance).toFixed(1)} percent similarity`);
    els.thresholdReadout.textContent = `Requires at least ${thresholdFor(tolerance).toFixed(1)}% similarity on the next attempt.`;
    els.verifyNote.textContent = ready
      ? 'Reference ready. Type the passphrase and verify.'
      : 'Locked until enrollment is complete.';

    if (lastResult) {
      els.plate.dataset.state = lastResult.granted ? 'granted' : 'denied';
      els.plateTitle.textContent = lastResult.granted ? 'ACCESS GRANTED' : 'ACCESS DENIED';
      els.plateDetail.textContent =
        `Similarity ${lastResult.similarity.toFixed(1)}% against ${lastResult.threshold.toFixed(1)}% required (tolerance ${lastResult.tolerance}).`;
      els.statSimilarity.textContent = `${lastResult.similarity.toFixed(1)}%`;
      els.statRequired.textContent = `${lastResult.threshold.toFixed(1)}%`;
      els.statDeviation.textContent = `${Math.round(lastResult.meanDifference)} ms`;
      els.statClose.textContent = `${lastResult.closeCount} of ${INTERVAL_COUNT}`;
    } else {
      els.plate.dataset.state = ready ? 'idle' : 'locked';
      els.plateTitle.textContent = ready ? 'READY' : 'LOCKED';
      els.plateDetail.textContent = ready
        ? 'No verification attempt yet.'
        : 'Finish enrollment to unlock verification.';
      [els.statSimilarity, els.statRequired, els.statDeviation, els.statClose]
        .forEach((node) => { node.textContent = 'n/a'; });
    }
  }

  /**
   * Chart and table. Shows, per interval position, the reference (if the
   * profile exists) next to what was typed: live while typing, otherwise
   * the last scored attempt. Every value is real captured data.
   */
  /** The intervals currently on show: live typing, else the last scored attempt, else nothing. */
  function currentSample() {
    if (recorder.length() > 0) return { values: recorder.intervals(), source: 'live' };
    if (lastResult) return { values: lastResult.sample, source: 'result' };
    return { values: [], source: 'none' };
  }

  function renderChart() {
    const profile = enrollment.profile();
    const { values, source } = currentSample();

    const refValues = profile ? profile.mean : [];
    const peak = Math.max(100, ...refValues, ...values);
    const scaleMax = Math.ceil(peak / 100) * 100;

    const makeBar = (kind, value, label) => {
      const bar = el('div', `bar ${kind}`);
      bar.style.height = `${Math.min(100, (value / scaleMax) * 100)}%`;
      bar.title = label;
      return bar;
    };

    const columns = [];
    for (let i = 0; i < INTERVAL_COUNT; i++) {
      const pair = `${PASSPHRASE[i]} then ${PASSPHRASE[i + 1]}`;
      const col = el('div', 'col');
      const bars = el('div', 'bars');

      bars.appendChild(profile
        ? makeBar('ref', refValues[i], `Reference, ${pair}: ${Math.round(refValues[i])} ms`)
        : el('div', 'bar spacer'));

      if (values[i] !== undefined) {
        let kind = 'you';
        if (profile) {
          kind += scoreRow(profile, i, values[i]).match >= CONFIG.CLOSE_INTERVAL ? ' close' : ' far';
        }
        bars.appendChild(makeBar(kind, values[i], `Yours, ${pair}: ${Math.round(values[i])} ms`));
      } else {
        bars.appendChild(el('div', 'bar spacer'));
      }

      const label = el('div', 'pair');
      label.appendChild(el('span', '', PASSPHRASE[i]));
      label.appendChild(el('span', '', PASSPHRASE[i + 1]));
      col.append(bars, label);
      columns.push(col);
    }
    els.chart.replaceChildren(...columns);

    // Caption and accessible description
    let caption;
    if (source === 'live') {
      caption = profile
        ? `Live bars: ${values.length} of ${INTERVAL_COUNT} intervals typed so far. Vertical scale 0 to ${scaleMax} ms.`
        : `Live bars: ${values.length} of ${INTERVAL_COUNT} intervals typed so far. The reference appears when enrollment is complete. Vertical scale 0 to ${scaleMax} ms.`;
    } else if (source === 'result') {
      caption = `Showing your last scored attempt against the reference. Vertical scale 0 to ${scaleMax} ms.`;
    } else {
      caption = profile
        ? `Showing the reference rhythm. Start typing to see your own bars. Vertical scale 0 to ${scaleMax} ms.`
        : 'Start typing to see your keystroke intervals as bars. The reference appears when enrollment is complete.';
    }
    els.chartCaption.textContent = caption;
    els.chart.setAttribute('aria-label',
      `Bar chart of ${INTERVAL_COUNT} keystroke intervals. ${caption} The data table below lists every value.`);

    renderTable(profile, values);
  }

  function renderTable(profile, values) {
    const rows = [];
    if (!profile || values.length === 0) {
      const tr = el('tr');
      const td = el('td', '', profile
        ? 'Type or verify to fill this table.'
        : 'The comparison table appears after enrollment.');
      td.colSpan = 7;
      td.style.textAlign = 'left';
      tr.appendChild(td);
      rows.push(tr);
    } else {
      values.forEach((value, i) => {
        const r = scoreRow(profile, i, value);
        const tr = el('tr');
        const diffText = `${r.diff >= 0 ? '+' : '-'}${Math.round(Math.abs(r.diff))}`;
        const cells = [
          String(i + 1),
          `${PASSPHRASE[i]}${PASSPHRASE[i + 1]}`,
          String(Math.round(r.ref)),
          `±${Math.round(r.spread)}`,
          String(Math.round(r.value)),
          diffText,
          `${Math.round(r.match * 100)}%`,
        ];
        cells.forEach((text, c) => {
          const td = el('td', c === 6 && r.match < CONFIG.CLOSE_INTERVAL ? 'low' : '', text);
          tr.appendChild(td);
        });
        rows.push(tr);
      });
    }
    els.dataBody.replaceChildren(...rows);
  }

  /**
   * Comparison & rhythm analysis panel: a compact overview that sits beside
   * the detailed interval chart. Every number comes from live state:
   * the enrollment profile, the recorder's intervals, or the last scored
   * attempt, compared with the same scoreRow() used for verification.
   * While typing only the intervals typed so far are compared, against the
   * same positions in the reference.
   */
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs || {}).forEach(([k, v]) => node.setAttribute(k, String(v)));
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderAnalysis() {
    const profile = enrollment.profile();
    const { values, source } = currentSample();
    const n = values.length;
    const hasData = n > 0;
    const edited = source === 'live' && recorder.isEdited();

    // Comparison figures (only possible once a reference exists and something was typed)
    let rows = [];
    let close = 0;
    let refAvg = null;
    let youAvg = hasData ? mean(values) : null;
    let pace = null;       // percent: positive = slower than the reference
    let widest = null;
    if (profile) {
      refAvg = mean(profile.mean);
      if (hasData) {
        rows = values.map((v, i) => scoreRow(profile, i, v));
        close = rows.filter((r) => r.match >= CONFIG.CLOSE_INTERVAL).length;
        pace = (mean(values) / mean(profile.mean.slice(0, n)) - 1) * 100;
        const worst = rows.reduce((best, r, i) => (Math.abs(r.diff) > Math.abs(rows[best].diff) ? i : best), 0);
        widest = { pair: `${PASSPHRASE[worst]}${PASSPHRASE[worst + 1]}`, diff: rows[worst].diff };
      }
    }

    // State pill
    let state = 'waiting';
    let pill = 'No reference';
    if (edited) { state = 'invalid'; pill = 'Edited, invalid'; }
    else if (hasData && source === 'live') { state = 'live'; pill = 'Live'; }
    else if (hasData && source === 'result') { state = 'result'; pill = 'Last attempt'; }
    else if (profile) { state = 'ready'; pill = 'Reference ready'; }
    els.anState.dataset.state = state;
    els.anState.textContent = pill;

    // Figures
    const ms = (v) => `${Math.round(v)} ms`;
    els.anRef.textContent = profile ? ms(refAvg) : 'n/a';
    els.anYou.textContent = hasData ? ms(youAvg) : 'n/a';
    els.anPace.textContent = pace === null ? 'n/a'
      : Math.abs(pace) < 1 ? 'On pace'
      : `${Math.abs(pace).toFixed(0)}% ${pace > 0 ? 'slower' : 'faster'}`;
    els.anClose.textContent = profile && hasData ? `${close} of ${n}` : 'n/a';

    // Interpretation, built only from the values above
    let summary;
    const paceWord = pace === null ? '' : Math.abs(pace) < 1 ? 'matches the reference pace' : `is ${Math.abs(pace).toFixed(0)}% ${pace > 0 ? 'slower' : 'faster'} than the reference`;
    if (!profile && !hasData) {
      const left = CONFIG.ENROLL_ATTEMPTS - enrollment.count();
      summary = enrollment.count() === 0
        ? `Waiting for a reference. Record ${CONFIG.ENROLL_ATTEMPTS} clean attempts and the comparison appears here.`
        : `${enrollment.count()} of ${CONFIG.ENROLL_ATTEMPTS} attempts recorded. ${left} more to build the reference.`;
    } else if (!profile) {
      summary = `${n} interval${n === 1 ? '' : 's'} captured so far, averaging ${ms(youAvg)}. There is nothing to compare against until the reference is built.`;
    } else if (!hasData) {
      summary = `Reference built from ${profile.attempts} attempts, averaging ${ms(refAvg)} per interval with a typical spread of ±${Math.round(mean(profile.spread))} ms. Type the passphrase to compare.`;
    } else {
      const lead = source === 'result'
        ? `Last scored attempt, ${lastResult.similarity.toFixed(1)}% similarity.`
        : n < INTERVAL_COUNT ? `${n} of ${INTERVAL_COUNT} intervals typed so far.` : `All ${INTERVAL_COUNT} intervals typed.`;
      const gap = `${Math.round(Math.abs(widest.diff))} ms ${widest.diff > 0 ? 'slower' : 'faster'}`;
      summary = `${lead} ${close} of ${n} intervals are close to the reference. Your rhythm ${paceWord}. Widest gap: keys ${widest.pair}, ${gap}.`
        + (edited ? ' This attempt contains an edit and will not be scored.' : '');
    }
    els.anSummary.textContent = summary;

    // Waveform overview
    const W = 320, H = 116, left = 8, right = 8, top = 16, bottom = 14;
    const plotW = W - left - right, plotH = H - top - bottom;
    const refValues = profile ? profile.mean : [];
    const scaleMax = Math.ceil(Math.max(100, ...refValues, ...values) / 100) * 100;
    const x = (i) => left + (plotW * i) / Math.max(1, INTERVAL_COUNT - 1);
    const y = (v) => top + plotH - (Math.min(v, scaleMax) / scaleMax) * plotH;
    const line = (list) => list.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');

    const parts = [];
    [0, 0.5, 1].forEach((f) => {
      const yy = top + plotH - plotH * f;
      parts.push(svgEl('line', { class: f === 0 ? 'base-line' : 'grid-line', x1: left, x2: W - right, y1: yy, y2: yy }));
    });
    parts.push(svgEl('text', { x: left, y: 10 }, `${scaleMax} ms`));
    parts.push(svgEl('text', { x: left, y: H - 3 }, `Intervals 1 to ${INTERVAL_COUNT}`));
    if (profile) {
      parts.push(svgEl('polygon', { class: 'ref-area', points: `${x(0)},${y(0)} ${line(refValues)} ${x(INTERVAL_COUNT - 1)},${y(0)}` }));
      parts.push(svgEl('polyline', { class: 'ref-line', points: line(refValues) }));
    }
    if (hasData) {
      if (n > 1) parts.push(svgEl('polyline', { class: 'you-line', points: line(values) }));
      values.forEach((v, i) => {
        const cls = profile ? (rows[i].match >= CONFIG.CLOSE_INTERVAL ? 'dot-close' : 'dot-far') : 'dot-plain';
        parts.push(svgEl('circle', { class: cls, cx: x(i).toFixed(1), cy: y(v).toFixed(1), r: 2.8 }));
      });
    }
    if (!profile && !hasData) {
      parts.push(svgEl('text', { class: 'empty-text', x: W / 2, y: H / 2 }, 'Reference appears after enrollment'));
    } else if (profile && !hasData) {
      parts.push(svgEl('text', { class: 'empty-text', x: W / 2, y: top + 10 }, 'Type to overlay your rhythm'));
    }
    els.anWave.replaceChildren(...parts);
    els.anWave.setAttribute('aria-label', profile
      ? `Line overview of the reference rhythm${hasData ? ` and your ${n} typed intervals` : ''}. ${summary}`
      : `Line overview of your typed intervals. ${summary}`);
  }

  function renderHistory() {
    els.historyEmpty.hidden = history.length > 0;
    const items = history.map((entry) => {
      const li = el('li');
      li.append(
        el('span', 'h-num', `#${entry.number}`),
        el('span', 'h-time', entry.time),
        el('span', 'h-score', `${entry.similarity.toFixed(1)}%`),
        el('span', 'h-limit', `needed ${entry.threshold.toFixed(1)}%`),
        el('span', `h-verdict ${entry.granted ? 'granted' : 'denied'}`,
          entry.granted ? 'ACCESS GRANTED' : 'ACCESS DENIED'),
      );
      return li;
    });
    els.historyList.replaceChildren(...items);
  }

  function renderAll() {
    renderPhase();
    renderEnrollment();
    renderVerification();
    renderHistory();
    renderTyping();
  }

  /* ======================================================================
   * 8. ACTIONS AND EVENT WIRING
   * ==================================================================== */

  /** Called by the recorder after every text change. */
  function handleTyping() {
    if (recorder.isEdited()) {
      setStatus('Edit detected, so this attempt cannot be used. Press Esc to clear and start again.', 'error');
    } else if (recorder.text() === PASSPHRASE) {
      setStatus('Passphrase complete. Press Enter to submit.', 'ok');
    } else {
      setStatus(idlePrompt(), 'info');
    }
    renderTyping();
  }

  function handleSubmit() {
    const check = validateTyped();
    if (!check.ok) {
      if (check.clear) recorder.reset();
      setStatus(check.message, 'error');
      renderTyping();
      els.input.focus();
      return;
    }

    const intervals = recorder.intervals();
    recorder.reset();

    if (phase() === 'enroll') {
      enrollment.add(intervals);
      const total = (intervals.reduce((sum, v) => sum + v, 0) / 1000).toFixed(2);
      if (enrollment.isComplete()) {
        setStatus('Enrollment complete. Your reference rhythm is ready. Type the passphrase again to verify.', 'ok');
      } else {
        setStatus(`Attempt ${enrollment.count()} of ${CONFIG.ENROLL_ATTEMPTS} recorded (${total} s). Type it again for attempt ${enrollment.count() + 1}.`, 'ok');
      }
    } else {
      const tolerance = Number(els.tolerance.value);
      lastResult = scoreAttempt(enrollment.profile(), intervals, tolerance);
      attemptNumber += 1;
      history = [{
        number: attemptNumber,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        similarity: lastResult.similarity,
        threshold: lastResult.threshold,
        granted: lastResult.granted,
      }, ...history].slice(0, CONFIG.HISTORY_LIMIT);

      setStatus(
        `${lastResult.granted ? 'ACCESS GRANTED' : 'ACCESS DENIED'}: similarity ${lastResult.similarity.toFixed(1)}% against ${lastResult.threshold.toFixed(1)}% required.`,
        lastResult.granted ? 'ok' : 'error');
    }
    renderAll();
    els.input.focus();
  }

  function handleClear() {
    recorder.reset();
    setStatus(idlePrompt(), 'info');
    renderTyping();
    els.input.focus();
  }

  function handleReset() {
    enrollment.reset();
    recorder.reset();
    lastResult = null;
    history = [];
    attemptNumber = 0;
    setStatus(`Reset complete. Enrollment attempt 1 of ${CONFIG.ENROLL_ATTEMPTS}. Type the passphrase, then press Enter.`, 'info');
    renderAll();
    els.input.focus();
  }

  els.input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleClear();
    }
  });

  els.submitBtn.addEventListener('click', handleSubmit);
  els.clearBtn.addEventListener('click', handleClear);
  els.resetBtn.addEventListener('click', handleReset);
  els.tolerance.addEventListener('input', renderVerification);

  /* ---------- Keycap press feedback for keyboard use ----------
   Mouse and touch are handled by CSS :active. This adds the same pressed look
   when a key is activated from the keyboard: Enter or Space on a focused key,
   and Enter / Esc typed in the passphrase field (which trigger Submit / Clear).
   It only toggles a class, so none of the handlers above are affected. */
  const keycaps = [els.submitBtn, els.clearBtn, els.resetBtn, els.themeToggle];
  const setPressed = (btn, on) => btn.classList.toggle('is-pressed', on);
  keycaps.forEach((btn) => {
    btn.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) setPressed(btn, true);
    });
    btn.addEventListener('keyup', () => setPressed(btn, false));
    btn.addEventListener('blur', () => setPressed(btn, false));
  });
  els.input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.repeat) return;
    if (e.key === 'Enter') setPressed(els.submitBtn, true);
    else if (e.key === 'Escape') setPressed(els.clearBtn, true);
  });
  els.input.addEventListener('keyup', (e) => {
    if (e.key === 'Enter') setPressed(els.submitBtn, false);
    else if (e.key === 'Escape') setPressed(els.clearBtn, false);
  });
  window.addEventListener('blur', () => keycaps.forEach((btn) => setPressed(btn, false)));

  /* ---------- Start ---------- */
  els.tolerance.value = String(CONFIG.DEFAULT_TOLERANCE);
  buildPassphrase();
  setStatus(idlePrompt(), 'info');
  renderAll();
  els.input.focus();
})();