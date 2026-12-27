(function () {
  'use strict';

  const alg = window.GroupCountAlgorithms;
  const chartApi = window.GroupCountChart;
  const testsApi = window.GroupCountTests;

  const SAMPLE_TIMEOUT_MS = 10500;
  const RING_CIRCUMFERENCE = 2 * Math.PI * 32; // ~201.06

  function detectBrowserInfo() {
    const ua = navigator.userAgent || '';
    let browser = 'Browser';
    if (ua.includes('Edg/')) {
      const m = ua.match(/Edg\/([\d.]+)/);
      browser = `Edge ${m ? m[1] : ''}`.trim();
    } else if (ua.includes('Chrome/')) {
      const m = ua.match(/Chrome\/([\d.]+)/);
      browser = `Chrome ${m ? m[1] : ''}`.trim();
    } else if (ua.includes('Firefox/')) {
      const m = ua.match(/Firefox\/([\d.]+)/);
      browser = `Firefox ${m ? m[1] : ''}`.trim();
    } else if (ua.includes('Safari/') && ua.includes('Version/')) {
      const m = ua.match(/Version\/([\d.]+)/);
      browser = `Safari ${m ? m[1] : ''}`.trim();
    }

    let os = 'OS';
    if (ua.includes('Windows NT 10')) os = 'Windows 10/11';
    else if (ua.includes('Windows')) os = 'Windows';
    else if (ua.includes('Mac OS X')) os = 'macOS';
    else if (ua.includes('Android')) os = 'Android';
    else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
    else if (ua.includes('Linux')) os = 'Linux';

    return {
      browser,
      os,
      cores: navigator.hardwareConcurrency || '?',
      crossOriginIsolated: Boolean(window.crossOriginIsolated)
    };
  }

  const envInfo = detectBrowserInfo();

  const state = {
    activeSection: 'beranda',
    worker: null,
    workerReady: false,
    workerError: '',
    dMax: null,
    dSafe: null,
    running: false,
    runContext: null, // 'single' | 'bench'
    jobSeq: 0,
    rowSeq: 0,
    queue: [],
    queueIndex: 0,
    watchdogTimer: null,
    activeJob: null,
    singleResults: [],
    results: [],
    sortKey: 'n',
    sortDir: 'asc',
    chartArith: 'exact',
    chartAxisMode: 'both',
    scaleX: 'linear',
    scaleY: 'linear',
    filterK: '__auto__',
    filterN: '__auto__',
    lastSamplesUsed: 7
  };

  const $ = (id) => document.getElementById(id);

  function getRadioVal(name) {
    const el = document.querySelector(`input[name="${name}"]:checked`);
    return el ? el.value : '';
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function escapeAttr(s) {
    return escapeHtml(s).replace(/"/g, '&quot;');
  }

  function showToast(text, durationMs = 2500) {
    const toast = $('toast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.add('hidden'), durationMs);
  }

  function copyText(text) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(`Nilai lengkap (${text.length} digit) disalin!`),
        () => fallbackCopy(text)
      );
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(`Nilai lengkap (${text.length} digit) disalin!`);
    } catch {
      showToast('Gagal menyalin.');
    }
    ta.remove();
  }

  function showConfirmModal(message) {
    return new Promise((resolve) => {
      const modal = $('confirmModal');
      $('confirmText').textContent = message;
      modal.classList.remove('hidden');

      const cleanup = (ans) => {
        modal.classList.add('hidden');
        $('confirmOkBtn').removeEventListener('click', onOk);
        $('confirmCancelBtn').removeEventListener('click', onCancel);
        resolve(ans);
      };
      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);

      $('confirmOkBtn').addEventListener('click', onOk);
      $('confirmCancelBtn').addEventListener('click', onCancel);
    });
  }

  // ==================== NAVIGATION ====================
  function switchSection(sectionId) {
    const valid = ['beranda', 'hitung', 'benchmark', 'grafik'];
    if (!valid.includes(sectionId)) sectionId = 'beranda';
    state.activeSection = sectionId;

    document.querySelectorAll('.page-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `section-${sectionId}`);
    });
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.section === sectionId);
    });

    if (location.hash !== `#${sectionId}`) {
      history.replaceState(null, '', `#${sectionId}`);
    }

    if (sectionId === 'grafik') {
      refreshChartControls();
      renderCharts();
    }
  }

  // ==================== WORKER MANAGEMENT ====================
  function setWorkerBadge(mode, shortText, detailTitle) {
    const badge = $('workerBadge');
    const dot = $('workerStatusDot');
    const lbl = $('workerStatusText');
    if (badge) {
      badge.className = 'worker-badge' + (
        mode === 'loading' ? ' badge-loading' :
        mode === 'busy' ? ' badge-busy' :
        mode === 'err' ? ' badge-err' : ''
      );
      if (detailTitle) badge.title = detailTitle;
    }
    if (dot) {
      dot.className = 'status-dot ' + (
        mode === 'loading' ? 'dot-loading' :
        mode === 'busy' ? 'dot-busy' :
        mode === 'err' ? 'dot-err' : 'dot-ready'
      );
    }
    if (lbl) lbl.textContent = shortText;
  }

  function clearWatchdog() {
    if (state.watchdogTimer) {
      clearTimeout(state.watchdogTimer);
      state.watchdogTimer = null;
    }
  }

  function destroyAndCreateWorker() {
    clearWatchdog();
    if (state.worker) {
      try {
        state.worker.terminate();
      } catch {
        // abaikan
      }
      state.worker = null;
    }

    state.workerReady = false;
    state.workerError = '';
    setWorkerBadge('loading', 'Kalibrasi…', 'Mengkalibrasi Web Worker & batas rekursi…');

    try {
      const worker = new Worker('benchmark.worker.js');
      state.worker = worker;
      worker.addEventListener('message', handleWorkerMessage);
      worker.addEventListener('error', function (ev) {
        state.workerError = ev.message || 'Gagal memuat Web Worker.';
        state.worker = null;
        setWorkerBadge(
          'err',
          'Worker gagal',
          'Jalankan melalui server HTTP lokal (bukan file://).'
        );
        const info = $('modalCalibInfo');
        if (info) info.textContent = 'Web Worker gagal dimuat. Jalankan lewat server HTTP lokal.';
      });
      worker.postMessage({ type: 'calibrate' });
    } catch (err) {
      state.workerError = String(err && err.message ? err.message : err);
      state.worker = null;
      setWorkerBadge('err', 'Worker nonaktif', 'Jalankan lewat server HTTP lokal (bukan file://).');
      const info = $('modalCalibInfo');
      if (info) info.textContent = 'Web Worker tidak tersedia (kemungkinan dibuka lewat file://).';
    }
  }

  function handleWorkerMessage(ev) {
    const msg = ev.data || {};

    if (msg.type === 'calibrated') {
      state.workerReady = true;
      state.dMax = msg.dMax;
      state.dSafe = msg.dSafe;
      const capped = msg.capped ? '+' : '';
      const detail = `D_maks = ${msg.dMax.toLocaleString('id-ID')}${capped} · D_aman = ${msg.dSafe.toLocaleString('id-ID')} · ${envInfo.crossOriginIsolated ? '~5 µs (isolated)' : '~100 µs'}`;
      setWorkerBadge('ready', 'Worker siap', detail);
      const info = $('modalCalibInfo');
      if (info) info.textContent = `Kalibrasi worker: ${detail}`;

      updateSingleEstimate();
      if (state.running && state.queueIndex < state.queue.length && !state.activeJob) {
        dispatchNextJob();
      }
      return;
    }

    if (msg.type === 'sample_tick') {
      if (state.activeJob && msg.jobId === state.activeJob.jobId) {
        armWatchdog();
      }
      return;
    }

    if (msg.type === 'row_done') {
      if (!state.activeJob || msg.jobId !== state.activeJob.jobId) return;
      clearWatchdog();
      const job = state.activeJob;
      state.activeJob = null;

      const row = { ...msg.data, seriesTag: job.seriesTag };

      if (job.context === 'single') {
        state.singleResults.push(row);
        renderSingleTable();
        state.queueIndex++;
        if (state.queueIndex < state.queue.length) {
          dispatchNextJob();
        } else {
          finishRun();
          const lastStatus = row.status;
          const sm = statusMeta(lastStatus);
          $('singleStatusBadge').className = `status-pill ${sm.cls}`;
          $('singleStatusBadge').textContent = `${sm.icon} ${lastStatus}`;
          $('singleAddToTableBtn').classList.remove('hidden');
        }
      } else {
        state.results.push(row);
        renderBenchTable();
        state.queueIndex++;
        updateBenchProgressUI();
        if (state.activeSection === 'grafik') {
          refreshChartControls();
          renderCharts();
        }
        if (state.queueIndex < state.queue.length) {
          dispatchNextJob();
        } else {
          finishRun();
          updateBenchProgressUI(true);
          refreshChartControls();
          renderCharts();
          showToast(`Benchmark selesai (${state.queue.length} baris).`);
        }
      }
      return;
    }

    if (msg.type === 'row_error') {
      if (!state.activeJob || msg.jobId !== state.activeJob.jobId) return;
      clearWatchdog();
      const job = state.activeJob;
      state.activeJob = null;
      const errRow = buildFallbackErrorRow(job, 'MEMORI', msg.error || 'Terjadi galat di worker.');
      if (job.context === 'single') {
        state.singleResults.push(errRow);
        renderSingleTable();
        state.queueIndex++;
        if (state.queueIndex < state.queue.length) dispatchNextJob();
        else finishRun();
      } else {
        state.results.push(errRow);
        renderBenchTable();
        state.queueIndex++;
        updateBenchProgressUI();
        if (state.queueIndex < state.queue.length) dispatchNextJob();
        else {
          finishRun();
          updateBenchProgressUI(true);
        }
      }
    }
  }

  function buildFallbackErrorRow(job, status, statusNote) {
    return {
      rowId: job.rowId,
      n: job.n,
      k: job.k,
      seriesTag: job.seriesTag,
      mode: job.mode,
      arithmetic: job.arithmetic,
      isSynthetic: job.n > alg.DATASET_LIMIT,
      resultRaw: '',
      resultDisplay: '—',
      resultScientific: false,
      digits: 0,
      opsCount: alg.countOperations(job.n, job.k),
      depth: alg.estimateDepth(job.n, job.k),
      peakDepth: alg.exactPeakDepth(job.n, job.k),
      iter: { median: null, min: null, max: null, samples: [] },
      rec: { median: null, min: null, max: null, samples: [] },
      diffMs: null,
      speedup: null,
      status,
      statusNote
    };
  }

  function armWatchdog() {
    clearWatchdog();
    state.watchdogTimer = setTimeout(() => {
      if (!state.running || !state.activeJob) return;
      const timedJob = state.activeJob;
      state.activeJob = null;

      const errRow = buildFallbackErrorRow(
        timedJob,
        'TIMEOUT',
        'Sampel melewati batas waktu 10 detik. Worker dihentikan dan dibuat ulang.'
      );

      if (timedJob.context === 'single') {
        state.singleResults.push(errRow);
        renderSingleTable();
        state.queueIndex++;
        destroyAndCreateWorker();
        if (state.queueIndex >= state.queue.length) {
          finishRun();
          $('singleStatusBadge').className = 'status-pill status-err';
          $('singleStatusBadge').textContent = '⏱ TIMEOUT';
        }
      } else {
        state.results.push(errRow);
        renderBenchTable();
        state.queueIndex++;
        updateBenchProgressUI();
        destroyAndCreateWorker();
        if (state.queueIndex >= state.queue.length) {
          finishRun();
          updateBenchProgressUI(true);
        }
      }
      showToast(`Timeout pada (${timedJob.n}, ${timedJob.k}). Worker dibuat ulang.`, 3200);
    }, SAMPLE_TIMEOUT_MS);
  }

  function getEffectiveDSafe() {
    const raw = ($('overrideDSafe') ? $('overrideDSafe').value : '').trim();
    if (raw !== '') {
      const val = Number(raw);
      if (Number.isInteger(val) && val > 0) return val;
    }
    return state.dSafe || 3500;
  }

  function dispatchNextJob() {
    if (!state.running || state.queueIndex >= state.queue.length) return;
    if (!state.worker) {
      destroyAndCreateWorker();
      if (!state.worker) {
        const msg =
          'Web Worker tidak tersedia. Jalankan aplikasi melalui server HTTP lokal (mis. http://127.0.0.1:8765/), bukan file:// secara langsung.';
        const isSingle = state.runContext === 'single';
        state.queue = [];
        finishRun();
        if (isSingle) {
          $('singleStatusBadge').className = 'status-pill status-err';
          $('singleStatusBadge').textContent = '✕ WORKER_ERROR';
          $('singleValidationMsg').textContent = msg;
          $('singleValidationMsg').className = 'msg-box';
        } else {
          $('benchValidationMsg').textContent = msg;
          $('benchValidationMsg').className = 'msg-box';
        }
        return;
      }
      return;
    }

    const job = state.queue[state.queueIndex];
    job.jobId = ++state.jobSeq;
    job.dSafe = getEffectiveDSafe();
    state.activeJob = job;

    setWorkerBadge('busy', `Menguji (${job.n}, ${job.k})`, `Progres ${state.queueIndex + 1}/${state.queue.length}`);
    if (job.context === 'bench') {
      $('benchProgressTitle').textContent = 'Pengujian berjalan...';
      $('benchProgressText').textContent =
        `Sedang menguji n = ${job.n.toLocaleString('id-ID')}, k = ${job.k.toLocaleString('id-ID')} (${state.queueIndex + 1} / ${state.queue.length})`;
    }
    armWatchdog();
    state.worker.postMessage({ type: 'run', payload: job });
  }

  function setRunningUI(isRunning, context) {
    state.running = isRunning;
    state.runContext = isRunning ? context : null;

    $('singleRunBtn').disabled = isRunning;
    $('benchRunBtn').disabled = isRunning;
    $('singleCancelBtn').disabled = !(isRunning && context === 'single');
    $('benchCancelBtn').disabled = !(isRunning && context === 'bench');

    if (!isRunning && state.workerReady && state.dMax) {
      setWorkerBadge(
        'ready',
        'Worker siap',
        `D_maks = ${state.dMax.toLocaleString('id-ID')} · D_aman = ${state.dSafe.toLocaleString('id-ID')}`
      );
    }
  }

  function finishRun() {
    clearWatchdog();
    state.activeJob = null;
    setRunningUI(false, null);
    updateExportButtons();
  }

  function cancelRun() {
    if (!state.running) return;
    const ctx = state.runContext;
    clearWatchdog();
    state.activeJob = null;
    state.queue = [];
    setRunningUI(false, null);
    destroyAndCreateWorker();
    if (ctx === 'single') {
      $('singleStatusBadge').className = 'status-pill status-idle';
      $('singleStatusBadge').textContent = 'Dibatalkan';
    } else {
      $('benchProgressTitle').textContent = 'Pengujian dibatalkan';
    }
    updateExportButtons();
    showToast('Eksekusi dibatalkan. Worker direset.');
  }

  function statusMeta(status) {
    switch (status) {
      case 'OK': return { cls: 'status-ok', icon: '✓', rowCls: '' };
      case 'DILEWATI_STACK': return { cls: 'status-warn', icon: '⚠', rowCls: 'row-warn' };
      case 'STACK_OVERFLOW': return { cls: 'status-warn', icon: '⚠', rowCls: 'row-warn' };
      case 'TIMEOUT': return { cls: 'status-err', icon: '⏱', rowCls: 'row-err' };
      case 'MEMORI': return { cls: 'status-err', icon: '⛔', rowCls: 'row-err' };
      case 'TIDAK_COCOK': return { cls: 'status-err', icon: '✕', rowCls: 'row-err' };
      default: return { cls: 'status-idle', icon: '•', rowCls: '' };
    }
  }

  // ==================== 2. HITUNG ====================
  function syncSinglePresetChips() {
    const val = ($('singleN').value || '').trim();
    document.querySelectorAll('[data-single-n]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.singleN === val);
    });
  }

  function updateSingleEstimate() {
    syncSinglePresetChips();
    const box = $('singleEstimateBox');
    const txt = $('singleEstimateText');
    const msgBox = $('singleValidationMsg');
    const v = alg.validatePair($('singleN').value, $('singleK').value);

    if (!v.valid) {
      box.className = 'estimate-strip warn';
      txt.textContent = 'Masukkan n dan k bulat positif (1 – 20.000).';
      msgBox.textContent = v.message;
      msgBox.className = 'msg-box';
      return;
    }

    const d = alg.estimateDepth(v.n, v.k);
    const dSafe = getEffectiveDSafe();
    const safe = d <= dSafe;

    box.className = safe ? 'estimate-strip safe' : 'estimate-strip warn';
    txt.textContent = safe
      ? `Estimasi kedalaman rekursi: ${d.toLocaleString('id-ID')} • Status: Aman`
      : `Estimasi kedalaman rekursi: ${d.toLocaleString('id-ID')} • Melebihi D_aman (${dSafe.toLocaleString('id-ID')})`;

    if (v.warnings.length) {
      msgBox.textContent = v.warnings.join(' ');
      msgBox.className = 'msg-box warn';
    } else {
      msgBox.classList.add('hidden');
    }
  }

  function renderSingleTable() {
    const tbody = $('singleResultsTbody');
    const noteEl = $('singleNote');
    if (!state.singleResults.length) {
      tbody.innerHTML =
        '<tr><td colspan="8" class="empty-cell">Tekan <strong>Jalankan</strong> untuk melihat hasil perhitungan <code>T(n, k)</code> dan waktu eksekusi.</td></tr>';
      noteEl.classList.add('hidden');
      return;
    }

    tbody.innerHTML = state.singleResults
      .map((r) => {
        const sm = statusMeta(r.status);
        const copyBtn = r.resultRaw
          ? `<button type="button" class="copy-inline-btn" data-copy-single="${r.rowId}" title="Salin nilai lengkap">Salin</button>`
          : '';
        const synth = r.isSynthetic ? '<span class="chip-synth" title="Data sintetis (n > 1.000)">sintetis</span>' : '';
        return (
          `<tr class="${sm.rowCls}">` +
          `<td class="mono">${escapeHtml(r.resultDisplay || '—')}${copyBtn}${synth}</td>` +
          `<td class="mono">${r.digits > 0 ? r.digits.toLocaleString('id-ID') : '—'}</td>` +
          `<td class="mono">${r.iter.median !== null ? alg.formatTimeMs(r.iter.median) : '—'}</td>` +
          `<td class="mono">${r.rec.median !== null ? alg.formatTimeMs(r.rec.median) : '—'}</td>` +
          `<td class="mono">${r.diffMs !== null ? alg.formatSigFig(r.diffMs, 3) : '—'}</td>` +
          `<td class="mono">${r.speedup !== null ? alg.formatSigFig(r.speedup, 3) + '×' : '—'}</td>` +
          `<td class="mono">${r.depth.toLocaleString('id-ID')}</td>` +
          `<td><span class="status-pill ${sm.cls}" title="${escapeAttr(r.statusNote || '')}">${sm.icon} ${r.status}</span></td>` +
          `</tr>`
        );
      })
      .join('');

    const notes = state.singleResults.map((r) => r.statusNote).filter(Boolean);
    if (notes.length) {
      noteEl.textContent = notes.join(' ');
      noteEl.classList.remove('hidden');
    } else {
      noteEl.classList.add('hidden');
    }
  }

  async function handleSingleSubmit(ev) {
    ev.preventDefault();
    if (state.running) return;

    const msgBox = $('singleValidationMsg');
    const vN = alg.validatePair($('singleN').value, '1');
    if (!vN.valid) {
      msgBox.textContent = vN.message;
      msgBox.className = 'msg-box';
      return;
    }

    const kListRaw = ($('singleKList').value || '').trim();
    const kTokens = kListRaw
      ? kListRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : [($('singleK').value || '').trim()];

    const pairs = [];
    for (const tok of kTokens) {
      if (tok.toLowerCase() === 'n/3' || tok === '⌊n/3⌋') {
        pairs.push({ n: vN.n, k: Math.max(1, Math.floor(vN.n / 3)), seriesTag: 'k = ⌊n/3⌋' });
      } else {
        const vk = alg.validatePair(String(vN.n), tok);
        if (!vk.valid) {
          msgBox.textContent = vk.message;
          msgBox.className = 'msg-box';
          return;
        }
        pairs.push({ n: vN.n, k: vk.k, seriesTag: `k = ${vk.k}` });
      }
    }

    if (vN.needsConfirm) {
      const ok = await showConfirmModal('Data sintetis besar; proses dapat lebih lama. Lanjutkan perhitungan?');
      if (!ok) return;
    }

    if (!state.worker || state.workerError) {
      msgBox.textContent =
        'Web Worker tidak tersedia. Jalankan aplikasi melalui server HTTP lokal (mis. http://127.0.0.1:8765/), bukan file:// secara langsung.';
      msgBox.className = 'msg-box';
      $('singleStatusBadge').className = 'status-pill status-err';
      $('singleStatusBadge').textContent = '✕ WORKER_ERROR';
      return;
    }

    const mode = getRadioVal('singleMode');
    const arithmetic = getRadioVal('singleArith');
    const samples = Math.max(1, Math.min(25, Number($('singleSamples').value) || 7));
    const targetMs = Math.max(5, Math.min(200, Number($('targetSampleMs').value) || 20));
    state.lastSamplesUsed = samples;
    state.singleResults = [];
    renderSingleTable();
    $('singleAddToTableBtn').classList.add('hidden');
    $('singleStatusBadge').className = 'status-pill status-warn';
    $('singleStatusBadge').textContent = 'Menghitung…';

    state.queue = pairs.map((p) => ({
      context: 'single',
      rowId: ++state.rowSeq,
      n: p.n,
      k: p.k,
      seriesTag: p.seriesTag,
      mode,
      arithmetic,
      samples,
      targetMs,
      timeoutMs: 10000
    }));
    state.queueIndex = 0;
    setRunningUI(true, 'single');
    dispatchNextJob();
  }

  // ==================== 3. BENCHMARK ====================
  function parseNumberToken(s) {
    // Mendukung format ribuan Indonesia mis. 10.000 -> 10000
    const cleaned = String(s || '').trim().replace(/\./g, '');
    return cleaned;
  }

  function parseBenchNList(raw) {
    const str = String(raw || '').trim();
    if (!str) return { valid: false, message: 'n dan k harus bilangan bulat positif.' };

    // Format rentang: "100 – 10.000" atau "100 - 10000"
    if (/^\s*[\d.]+\s*[-–—]\s*[\d.]+\s*$/.test(str)) {
      const parts = str.split(/[-–—]/).map(parseNumberToken);
      const lo = alg.validatePair(parts[0], '1');
      const hi = alg.validatePair(parts[1], '1');
      if (!lo.valid || !hi.valid) return { valid: false, message: lo.valid ? hi.message : lo.message };
      const minN = Math.min(lo.n, hi.n);
      const maxN = Math.max(lo.n, hi.n);
      const chosen = alg.PRESET_N.filter((v) => v >= minN && v <= maxN);
      if (!chosen.includes(minN)) chosen.unshift(minN);
      if (!chosen.includes(maxN)) chosen.push(maxN);
      chosen.sort((a, b) => a - b);
      return { valid: true, ns: Array.from(new Set(chosen)) };
    }

    const parts = str.split(',').map(parseNumberToken).filter(Boolean);
    if (!parts.length) return { valid: false, message: 'n dan k harus bilangan bulat positif.' };
    const ns = [];
    for (const p of parts) {
      const c = alg.validatePair(p, '1');
      if (!c.valid) return { valid: false, message: c.message };
      if (!ns.includes(c.n)) ns.push(c.n);
    }
    return { valid: true, ns };
  }

  function parseBenchPairs() {
    const nParsed = parseBenchNList($('benchN').value);
    if (!nParsed.valid) return nParsed;

    const rawKList = ($('benchKList').value || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!rawKList.length) return { valid: false, message: 'n dan k harus bilangan bulat positif.' };

    const seen = new Set();
    const pairs = [];
    let needsConfirm = false;

    for (const n of nParsed.ns) {
      if (n > alg.CONFIRM_THRESHOLD) needsConfirm = true;
      for (const tok of rawKList) {
        let kVal;
        let seriesTag;
        if (tok.toLowerCase() === 'n/3' || tok === '⌊n/3⌋') {
          kVal = Math.max(1, Math.floor(n / 3));
          seriesTag = 'k = ⌊n/3⌋';
        } else {
          const checkK = alg.validatePair(String(n), parseNumberToken(tok));
          if (!checkK.valid) return { valid: false, message: checkK.message };
          kVal = checkK.k;
          seriesTag = `k = ${kVal}`;
        }
        const key = `${n}:${kVal}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push({ n, k: kVal, seriesTag });
      }
    }

    return { valid: true, pairs, needsConfirm };
  }

  function updateBenchProgressUI(completed) {
    const total = state.queue.length;
    const done = Math.min(state.queueIndex, total);
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    $('benchProgressBar').style.width = `${pct}%`;
    $('benchProgressPct').textContent = `${pct}%`;
    const offset = RING_CIRCUMFERENCE * (1 - pct / 100);
    $('benchProgressRing').style.strokeDashoffset = String(offset);

    if (completed && total > 0) {
      $('benchProgressTitle').textContent = 'Pengujian selesai!';
      $('benchProgressText').textContent = `Selesai menguji ${done} / ${total} pasangan (n, k).`;
    } else if (total > 0) {
      $('benchProgressText').textContent = `Progres: ${done} / ${total} pasangan selesai`;
    } else {
      $('benchProgressTitle').textContent = 'Siap menjalankan benchmark';
      $('benchProgressText').textContent = 'Pilih rentang n dan variasi k, lalu klik Mulai Benchmark.';
    }
  }

  async function handleBenchSubmit(ev) {
    ev.preventDefault();
    if (state.running) return;

    const msgBox = $('benchValidationMsg');
    const parsed = parseBenchPairs();
    if (!parsed.valid) {
      msgBox.textContent = parsed.message;
      msgBox.className = 'msg-box';
      return;
    }

    if (parsed.needsConfirm) {
      const ok = await showConfirmModal('Data sintetis besar (n > 10.000); proses dapat lebih lama. Lanjutkan benchmark?');
      if (!ok) return;
    }

    if (!state.worker || state.workerError) {
      msgBox.textContent =
        'Web Worker tidak tersedia. Jalankan aplikasi melalui server HTTP lokal (mis. http://127.0.0.1:8765/), bukan file:// secara langsung.';
      msgBox.className = 'msg-box';
      return;
    }

    msgBox.classList.add('hidden');
    const mode = $('benchModeSelect').value;
    const arithmetic = $('benchArithSelect').value;
    const samples = Number($('benchMethod').value) || 7;
    const targetMs = Math.max(5, Math.min(200, Number($('targetSampleMs').value) || 20));
    state.lastSamplesUsed = samples;
    $('benchSummaryLine1').textContent = `Pemanasan: 1 kali | ${samples} sampel | Median`;

    state.results = [];
    renderBenchTable();
    state.queue = parsed.pairs.map((p) => ({
      context: 'bench',
      rowId: ++state.rowSeq,
      n: p.n,
      k: p.k,
      seriesTag: p.seriesTag,
      mode,
      arithmetic,
      samples,
      targetMs,
      timeoutMs: 10000
    }));
    state.queueIndex = 0;
    updateBenchProgressUI(false);
    setRunningUI(true, 'bench');
    dispatchNextJob();
  }

  function sortValue(row, key) {
    if (key === 'iterMedian') return row.iter.median;
    if (key === 'recMedian') return row.rec.median;
    return row[key];
  }

  function renderBenchTable() {
    const tbody = $('resultsTbody');
    if (!state.results.length) {
      tbody.innerHTML =
        '<tr><td colspan="10" class="empty-cell">Belum ada data benchmark. Klik <strong>Mulai Benchmark</strong> untuk memulai pengujian.</td></tr>';
      updateExportButtons();
      return;
    }

    const sorted = state.results.slice().sort((a, b) => {
      const av = sortValue(a, state.sortKey);
      const bv = sortValue(b, state.sortKey);
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      const cmp = typeof av === 'string' ? av.localeCompare(bv) : av - bv;
      return state.sortDir === 'asc' ? cmp : -cmp;
    });

    tbody.innerHTML = sorted
      .map((r) => {
        const sm = statusMeta(r.status);
        const synth = r.isSynthetic ? '<span class="chip-synth" title="Data sintetis (n > 1.000)">sintetis</span>' : '';
        const copyBtn = r.resultRaw
          ? `<button type="button" class="copy-inline-btn" data-copy-rowid="${r.rowId}" title="Salin nilai lengkap">Salin</button>`
          : '';
        return (
          `<tr class="${sm.rowCls}">` +
          `<td class="mono">${r.n.toLocaleString('id-ID')}${synth}</td>` +
          `<td class="mono">${r.k.toLocaleString('id-ID')}</td>` +
          `<td class="mono">${escapeHtml(r.resultDisplay || '—')}${copyBtn}</td>` +
          `<td class="mono">${r.digits > 0 ? r.digits.toLocaleString('id-ID') : '—'}</td>` +
          `<td class="mono">${r.iter.median !== null ? alg.formatTimeMs(r.iter.median) : '—'}</td>` +
          `<td class="mono">${r.rec.median !== null ? alg.formatTimeMs(r.rec.median) : '—'}</td>` +
          `<td class="mono">${r.diffMs !== null ? alg.formatSigFig(r.diffMs, 3) : '—'}</td>` +
          `<td class="mono">${r.speedup !== null ? alg.formatSigFig(r.speedup, 3) + '×' : '—'}</td>` +
          `<td class="mono">${r.depth.toLocaleString('id-ID')}</td>` +
          `<td><span class="status-pill ${sm.cls}" title="${escapeAttr(r.statusNote || '')}">${sm.icon} ${r.status}</span></td>` +
          `</tr>`
        );
      })
      .join('');

    document.querySelectorAll('#resultsTable thead th[data-sort]').forEach((th) => {
      th.classList.toggle('sort-asc', th.dataset.sort === state.sortKey && state.sortDir === 'asc');
      th.classList.toggle('sort-desc', th.dataset.sort === state.sortKey && state.sortDir === 'desc');
    });

    updateExportButtons();
  }

  function updateExportButtons() {
    const has = state.results.length > 0;
    $('exportCsvBtn').disabled = !has;
    $('exportCsvFromChartBtn').disabled = !has;
    $('exportPngBtn').disabled = !has;
  }

  // ==================== 4. GRAFIK (DUAL CHARTS) ====================
  function getArithFilteredResults() {
    if (state.chartArith === 'all') return state.results;
    const filtered = state.results.filter((r) => r.arithmetic === state.chartArith);
    // Jika filter belum punya data tapi results ada (mis. user menjalankan modulo), tampilkan semua agar tidak kosong
    return filtered.length ? filtered : state.results;
  }

  function refreshChartControls() {
    const rows = getArithFilteredResults();
    const selK = $('chartFilterK');
    const selN = $('chartFilterN');

    const kTags = Array.from(new Set(rows.map((r) => r.seriesTag || `k = ${r.k}`)));
    selK.innerHTML = kTags.map((t) => `<option value="${escapeAttr(t)}">${escapeHtml(t)}</option>`).join('');
    if (kTags.length) {
      if (kTags.includes(state.filterK)) selK.value = state.filterK;
      else if (kTags.includes('k = 5')) {
        state.filterK = 'k = 5';
        selK.value = 'k = 5';
      } else {
        state.filterK = kTags[0];
        selK.value = kTags[0];
      }
    }

    const nVals = Array.from(new Set(rows.map((r) => r.n))).sort((a, b) => b - a);
    selN.innerHTML = nVals.map((n) => `<option value="${n}">n = ${n.toLocaleString('id-ID')}</option>`).join('');
    if (nVals.length) {
      if (nVals.map(String).includes(String(state.filterN))) selN.value = String(state.filterN);
      else {
        state.filterN = String(nVals[0]);
        selN.value = String(nVals[0]);
      }
    }

    const grid = $('dualChartsGrid');
    const boxN = $('chartBoxN');
    const boxK = $('chartBoxK');
    if (state.chartAxisMode === 'n') {
      boxN.classList.remove('hidden');
      boxK.classList.add('hidden');
      grid.classList.add('single-col');
    } else if (state.chartAxisMode === 'k') {
      boxN.classList.add('hidden');
      boxK.classList.remove('hidden');
      grid.classList.add('single-col');
    } else {
      boxN.classList.remove('hidden');
      boxK.classList.remove('hidden');
      grid.classList.remove('single-col');
    }
  }

  function renderCharts() {
    const rows = getArithFilteredResults();

    const pointsN = state.filterK && state.filterK !== '__auto__'
      ? rows.filter((r) => (r.seriesTag || `k = ${r.k}`) === state.filterK)
      : [];
    const pointsK = state.filterN && state.filterN !== '__auto__'
      ? rows.filter((r) => String(r.n) === String(state.filterN))
      : [];

    $('chartTitleN').textContent = state.filterK && state.filterK !== '__auto__'
      ? `Waktu terhadap n (${state.filterK})`
      : 'Waktu terhadap n (k = 5)';
    $('chartTitleK').textContent = state.filterN && state.filterN !== '__auto__'
      ? `Waktu terhadap k (n = ${Number(state.filterN).toLocaleString('id-ID')})`
      : 'Waktu terhadap k (n = 10.000)';

    if (state.chartAxisMode !== 'k') {
      chartApi.render($('benchmarkChartN'), pointsN, {
        axisX: 'n',
        scaleX: state.scaleX,
        scaleY: state.scaleY,
        emptyEl: $('chartEmptyN'),
        tooltipEl: $('fallbackTooltipN')
      });
    }

    if (state.chartAxisMode !== 'n') {
      chartApi.render($('benchmarkChartK'), pointsK, {
        axisX: 'k',
        scaleX: state.scaleX,
        scaleY: state.scaleY,
        emptyEl: $('chartEmptyK'),
        tooltipEl: $('fallbackTooltipK')
      });
    }

    renderAnalysisCards(rows);
  }

  function renderAnalysisCards(rows) {
    const grid = $('analysisGrid');
    if (!rows.length) {
      grid.innerHTML =
        '<div class="analysis-card"><h3>Menunggu data benchmark</h3><p>Jalankan preset TC-05 (pertumbuhan n) dan TC-04 (sapu k) untuk mengisi analisis perbandingan otomatis.</p></div>';
      return;
    }

    // 1. Kemiringan log-log
    const nSeries = rows
      .filter((r) => (r.seriesTag || `k = ${r.k}`) === state.filterK && r.n > 10 && r.iter.median > 0)
      .sort((a, b) => a.n - b.n);
    let c1Val = 'Data belum cukup';
    let c1Desc = 'Butuh ≥ 2 titik n > 10 pada seri k yang sama.';
    if (nSeries.length >= 2) {
      const p1 = nSeries[nSeries.length - 2];
      const p2 = nSeries[nSeries.length - 1];
      const slope = Math.log(p2.iter.median / p1.iter.median) / Math.log(p2.n / p1.n);
      c1Val = `m ≈ ${alg.formatSigFig(slope, 3)}`;
      c1Desc = `Kemiringan log–log antara n=${p1.n.toLocaleString('id-ID')} dan n=${p2.n.toLocaleString('id-ID')} (${state.filterK}).`;
    }

    // 2. Speedup
    const spRows = rows.filter((r) => r.speedup !== null);
    let c2Val = '—';
    let c2Desc = 'Jalankan mode Keduanya untuk rasio speedup (Rekursif / Iteratif).';
    if (spRows.length) {
      const avg = spRows.reduce((s, r) => s + r.speedup, 0) / spRows.length;
      const maxR = spRows.reduce((a, b) => (b.speedup > a.speedup ? b : a), spRows[0]);
      c2Val = `Rata-rata ${alg.formatSigFig(avg, 3)}×`;
      c2Desc = `${avg > 1 ? 'Iteratif cenderung lebih cepat.' : 'Keduanya hampir setara.'} Puncak ${alg.formatSigFig(maxR.speedup, 3)}× di (${maxR.n}, ${maxR.k}).`;
    }

    // 3. Worst case empiris
    const kRows = rows.filter((r) => String(r.n) === String(state.filterN) && r.iter.median !== null);
    let c3Val = '—';
    let c3Desc = 'Jalankan Preset Sapu k (n = 10.000) untuk melihat worst case empiris.';
    if (kRows.length >= 2) {
      const slow = kRows.reduce((a, b) => (b.iter.median > a.iter.median ? b : a), kRows[0]);
      const maxOps = kRows.reduce((a, b) => (b.opsCount > a.opsCount ? b : a), kRows[0]);
      c3Val = `k = ${slow.k.toLocaleString('id-ID')} (${alg.formatTimeMs(slow.iter.median)} ms)`;
      c3Desc = `N(n,k) terbesar di k=${maxOps.k.toLocaleString('id-ID')} (${maxOps.opsCount.toLocaleString('id-ID')}). Ukuran operand BigInt ikut menentukan waktu.`;
    }

    // 4. Batas stack
    const maxD = rows.reduce((a, b) => (b.depth > a.depth ? b : a), rows[0]);
    const skips = rows.filter((r) => r.status === 'DILEWATI_STACK' || r.status === 'STACK_OVERFLOW').length;
    const c4Val = skips > 0 ? `${skips} titik dibatasi` : `Aman s/d d ≈ ${maxD.depth.toLocaleString('id-ID')}`;
    const c4Desc = `D_aman worker = ${(state.dSafe || 0).toLocaleString('id-ID')}.`;

    grid.innerHTML = [
      { title: '1. Orde waktu (log–log)', val: c1Val, desc: c1Desc },
      { title: '2. Speedup (Rek / Iter)', val: c2Val, desc: c2Desc },
      { title: '3. Worst case empiris', val: c3Val, desc: c3Desc },
      { title: '4. Batas rekursi & stack', val: c4Val, desc: c4Desc }
    ]
      .map(
        (c) => `<div class="analysis-card"><h3>${c.title}</h3><div class="analysis-val">${c.val}</div><p>${c.desc}</p></div>`
      )
      .join('');
  }

  // ==================== EXPORTS ====================
  function csvCell(val) {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function exportCsv() {
    if (!state.results.length) return;
    const meta = [
      `# GroupCount Analyzer - Ekspor Benchmark`,
      `# Tanggal: ${new Date().toISOString()}`,
      `# Browser: ${envInfo.browser}`,
      `# OS: ${envInfo.os}`,
      `# Inti CPU: ${envInfo.cores}`,
      `# Sampel: ${state.lastSamplesUsed}`,
      `# crossOriginIsolated: ${envInfo.crossOriginIsolated}`,
      `# D_maks: ${state.dMax ?? '—'}`,
      `# D_aman: ${state.dSafe ?? '—'}`
    ];
    const header = [
      'n', 'k', 'aritmetika', 'sintetis', 'hasil', 'digit', 'operasi_N',
      'iteratif_median_ms', 'iteratif_min_ms', 'iteratif_maks_ms',
      'rekursif_median_ms', 'rekursif_min_ms', 'rekursif_maks_ms',
      'selisih_ms', 'speedup', 'kedalaman_d', 'status', 'catatan'
    ];
    const lines = state.results.map((r) =>
      [
        r.n, r.k, r.arithmetic, r.isSynthetic ? 'ya' : 'tidak', r.resultDisplay, r.digits, r.opsCount,
        r.iter.median !== null ? r.iter.median.toPrecision(5) : '',
        r.iter.min !== null ? r.iter.min.toPrecision(5) : '',
        r.iter.max !== null ? r.iter.max.toPrecision(5) : '',
        r.rec.median !== null ? r.rec.median.toPrecision(5) : '',
        r.rec.min !== null ? r.rec.min.toPrecision(5) : '',
        r.rec.max !== null ? r.rec.max.toPrecision(5) : '',
        r.diffMs !== null ? r.diffMs.toPrecision(5) : '',
        r.speedup !== null ? r.speedup.toPrecision(5) : '',
        r.depth, r.status, r.statusNote || ''
      ].map(csvCell).join(',')
    );
    const blob = new Blob([meta.concat([header.join(',')], lines).join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `groupcount-benchmark-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('CSV berhasil diunduh beserta metadata.');
  }

  function exportPng() {
    if (!state.results.length) return;
    if (state.chartAxisMode === 'k') {
      chartApi.exportPng($('benchmarkChartK'), `groupcount-waktu-k.png`);
    } else {
      chartApi.exportPng($('benchmarkChartN'), `groupcount-waktu-n.png`);
      if (state.chartAxisMode === 'both') {
        setTimeout(() => chartApi.exportPng($('benchmarkChartK'), `groupcount-waktu-k.png`), 250);
      }
    }
    showToast('Grafik PNG diunduh.');
  }

  // ==================== HELP MODAL & TESTS ====================
  function openHelpModal() {
    $('helpModal').classList.remove('hidden');
  }

  function closeHelpModal() {
    $('helpModal').classList.add('hidden');
  }

  function runBrowserTests() {
    if (!testsApi) return;
    const btn = $('runTestsBtn');
    const summary = $('testSummary');
    const wrap = $('testResultsWrap');
    btn.disabled = true;
    summary.textContent = 'Menjalankan uji acuan & brute force…';

    setTimeout(() => {
      const t0 = performance.now();
      const report = testsApi.runAllTests();
      const ms = Math.round(performance.now() - t0);
      summary.innerHTML = `<strong>${report.passed}/${report.total} lulus</strong>, ${report.failed} gagal (${ms} ms).`;
      wrap.innerHTML = report.results
        .map((r) => {
          const badge = r.ok
            ? '<span class="status-pill status-ok">PASS</span>'
            : '<span class="status-pill status-err">FAIL</span>';
          return `<div class="test-row">${badge}<div><strong>${escapeHtml(r.id)}</strong> — ${escapeHtml(r.name)}<br><span class="muted small mono">${escapeHtml(r.detail)}</span></div></div>`;
        })
        .join('');
      wrap.classList.remove('hidden');
      btn.disabled = false;
    }, 20);
  }

  // ==================== EVENT BINDINGS & INIT ====================
  function bindEvents() {
    // Sidebar nav & goto buttons
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchSection(btn.dataset.section));
    });
    document.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => switchSection(btn.dataset.goto));
    });
    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        switchSection(el.dataset.nav);
      });
    });

    // Home card actions
    $('openDatasetInfoBtn').addEventListener('click', openHelpModal);
    $('tryExampleBtn').addEventListener('click', () => {
      $('singleN').value = '6';
      $('singleK').value = '2';
      $('singleKList').value = '';
      updateSingleEstimate();
      switchSection('hitung');
    });

    // Help modal
    $('helpBtn').addEventListener('click', openHelpModal);
    $('helpCloseBtn').addEventListener('click', closeHelpModal);
    $('helpModal').addEventListener('click', (e) => {
      if (e.target === $('helpModal')) closeHelpModal();
    });
    $('runTestsBtn').addEventListener('click', runBrowserTests);
    $('overrideDSafe').addEventListener('input', updateSingleEstimate);

    // Hitung form
    $('singleForm').addEventListener('submit', handleSingleSubmit);
    $('singleCancelBtn').addEventListener('click', cancelRun);
    $('singleN').addEventListener('input', updateSingleEstimate);
    $('singleK').addEventListener('input', updateSingleEstimate);
    document.querySelectorAll('[data-single-n]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('singleN').value = chip.dataset.singleN;
        updateSingleEstimate();
      });
    });
    $('singleResultsTbody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-copy-single]');
      if (!btn) return;
      const row = state.singleResults.find((r) => r.rowId === Number(btn.dataset.copySingle));
      if (row && row.resultRaw) copyText(row.resultRaw);
    });
    $('singleAddToTableBtn').addEventListener('click', () => {
      if (!state.singleResults.length) return;
      for (const r of state.singleResults) {
        state.results.push({ ...r, rowId: ++state.rowSeq });
      }
      renderBenchTable();
      refreshChartControls();
      showToast(`${state.singleResults.length} baris ditambahkan ke Benchmark.`);
    });

    // Benchmark form
    $('benchForm').addEventListener('submit', handleBenchSubmit);
    $('benchCancelBtn').addEventListener('click', cancelRun);
    $('benchMethod').addEventListener('change', () => {
      const s = Number($('benchMethod').value) || 7;
      $('benchSummaryLine1').textContent = `Pemanasan: 1 kali | ${s} sampel | Median`;
    });
    $('presetGrowthBtn').addEventListener('click', () => {
      $('benchN').value = alg.PRESET_N.join(', ');
      $('benchKList').value = '2, 5, n/3';
      showToast('Preset Pertumbuhan n (TC-05) dimuat.');
    });
    $('presetSweepKBtn').addEventListener('click', () => {
      $('benchN').value = '10000';
      $('benchKList').value = alg.PRESET_K_SWEEP_10K.join(', ');
      showToast('Preset Sapu k (n = 10.000, TC-04) dimuat.');
    });
    $('benchClearBtn').addEventListener('click', () => {
      if (state.running) return;
      state.results = [];
      state.queue = [];
      state.queueIndex = 0;
      updateBenchProgressUI(false);
      renderBenchTable();
      refreshChartControls();
      renderCharts();
      showToast('Tabel benchmark dibersihkan.');
    });

    // Benchmark table sorting & copy
    document.querySelectorAll('#resultsTable thead th[data-sort]').forEach((th) => {
      const trigger = () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        else {
          state.sortKey = key;
          state.sortDir = 'asc';
        }
        renderBenchTable();
      };
      th.addEventListener('click', trigger);
      th.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          trigger();
        }
      });
    });
    $('resultsTbody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-copy-rowid]');
      if (!btn) return;
      const row = state.results.find((r) => r.rowId === Number(btn.dataset.copyRowid));
      if (row && row.resultRaw) copyText(row.resultRaw);
    });

    // Grafik controls
    $('chartRefreshBtn').addEventListener('click', () => {
      state.chartArith = $('chartArithFilter').value;
      state.chartAxisMode = $('chartAxisXSelect').value;
      state.scaleX = $('scaleXSelect').value;
      state.scaleY = $('scaleYSelect').value;
      refreshChartControls();
      renderCharts();
    });
    $('chartArithFilter').addEventListener('change', () => {
      state.chartArith = $('chartArithFilter').value;
      refreshChartControls();
      renderCharts();
    });
    $('chartAxisXSelect').addEventListener('change', () => {
      state.chartAxisMode = $('chartAxisXSelect').value;
      refreshChartControls();
      renderCharts();
    });
    $('scaleXSelect').addEventListener('change', () => {
      state.scaleX = $('scaleXSelect').value;
      renderCharts();
    });
    $('scaleYSelect').addEventListener('change', () => {
      state.scaleY = $('scaleYSelect').value;
      renderCharts();
    });
    $('chartFilterK').addEventListener('change', () => {
      state.filterK = $('chartFilterK').value;
      renderCharts();
    });
    $('chartFilterN').addEventListener('change', () => {
      state.filterN = $('chartFilterN').value;
      renderCharts();
    });

    // Exports
    $('exportCsvBtn').addEventListener('click', exportCsv);
    $('exportCsvFromChartBtn').addEventListener('click', exportCsv);
    $('exportPngBtn').addEventListener('click', exportPng);

    // Resize redraw (canvas fallback)
    window.addEventListener('resize', () => {
      if (state.activeSection === 'grafik' && state.results.length) {
        renderCharts();
      }
    });
  }

  function init() {
    $('benchSummaryEnv').textContent = `Browser: ${envInfo.browser} | ${envInfo.os}`;
    bindEvents();
    updateSingleEstimate();
    updateBenchProgressUI(false);
    renderAnalysisCards([]);
    destroyAndCreateWorker();

    const hashSection = (location.hash || '').replace('#', '');
    if (['beranda', 'hitung', 'benchmark', 'grafik'].includes(hashSection)) {
      switchSection(hashSection);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
