(function () {
  'use strict';

  const alg = window.GroupCountAlgorithms;
  const chartApi = window.GroupCountChart;
  const testsApi = window.GroupCountTests;

  const SAMPLE_TIMEOUT_MS = 10500;

  // ==================== ENVIRONMENT METADATA (NFR-10) ====================
  function detectBrowserInfo() {
    const ua = navigator.userAgent || '';
    let browser = 'Browser';
    if (ua.includes('Edg/')) {
      const m = ua.match(/Edg\/([\d.]+)/);
      browser = `Edge ${m ? m[1].split('.')[0] : ''}`.trim();
    } else if (ua.includes('Chrome/')) {
      const m = ua.match(/Chrome\/([\d.]+)/);
      browser = `Chrome ${m ? m[1].split('.')[0] : ''}`.trim();
    } else if (ua.includes('Firefox/')) {
      const m = ua.match(/Firefox\/([\d.]+)/);
      browser = `Firefox ${m ? m[1].split('.')[0] : ''}`.trim();
    } else if (ua.includes('Safari/') && ua.includes('Version/')) {
      const m = ua.match(/Version\/([\d.]+)/);
      browser = `Safari ${m ? m[1].split('.')[0] : ''}`.trim();
    }

    let os = 'OS tidak dikenal';
    if (ua.includes('Windows')) os = 'Windows';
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

  // ==================== APPLICATION STATE ====================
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
    results: [],
    lastSingleResult: null,
    sortKey: 'n',
    sortDir: 'asc',
    chartAxisX: 'n',
    scaleX: 'linear',
    scaleY: 'linear',
    filterK: '__all__',
    filterN: '__all__',
    lastSamplesUsed: 7
  };

  // ==================== DOM HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function getRadioVal(name) {
    const el = document.querySelector(`input[name="${name}"]:checked`);
    return el ? el.value : '';
  }

  function showToast(text, durationMs = 2600) {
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
      showToast('Gagal menyalin ke clipboard.');
    }
    ta.remove();
  }

  function showConfirmModal(message) {
    return new Promise((resolve) => {
      const modal = $('confirmModal');
      const text = $('confirmText');
      const okBtn = $('confirmOkBtn');
      const cancelBtn = $('confirmCancelBtn');

      text.textContent = message;
      modal.classList.remove('hidden');

      const cleanup = (ans) => {
        modal.classList.add('hidden');
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        resolve(ans);
      };
      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);

      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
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
      renderChartAndAnalysis();
    }
  }

  // ==================== WORKER MANAGEMENT ====================
  function setWorkerBanner(mode, text) {
    const dot = $('workerStatusDot');
    const lbl = $('workerStatusText');
    if (dot) {
      dot.className = 'status-dot ' + (
        mode === 'ready' ? 'dot-ready' :
        mode === 'busy' ? 'dot-busy' :
        mode === 'err' ? 'dot-err' : 'dot-loading'
      );
    }
    if (lbl) lbl.textContent = text;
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
    setWorkerBanner('loading', 'Mengkalibrasi Web Worker & batas rekursi…');

    try {
      const worker = new Worker('benchmark.worker.js');
      state.worker = worker;

      worker.addEventListener('message', handleWorkerMessage);
      worker.addEventListener('error', function (ev) {
        state.workerError = ev.message || 'Gagal memuat Web Worker.';
        setWorkerBanner('err', 'Worker gagal dimuat. Jalankan lewat server lokal (bukan file://).');
        const tile = $('homeCalibValue');
        if (tile) tile.textContent = 'Worker gagal';
      });

      worker.postMessage({ type: 'calibrate' });
    } catch (err) {
      state.workerError = String(err && err.message ? err.message : err);
      setWorkerBanner('err', 'Web Worker tidak tersedia. Jalankan lewat server HTTP lokal.');
      const tile = $('homeCalibValue');
      if (tile) tile.textContent = 'Tidak tersedia';
    }
  }

  function handleWorkerMessage(ev) {
    const msg = ev.data || {};

    if (msg.type === 'calibrated') {
      state.workerReady = true;
      state.dMax = msg.dMax;
      state.dSafe = msg.dSafe;
      const cappedNote = msg.capped ? '+' : '';
      setWorkerBanner(
        'ready',
        `Worker siap · D_maks = ${msg.dMax.toLocaleString('id-ID')}${cappedNote} · D_aman = ${msg.dSafe.toLocaleString('id-ID')}`
      );
      const tile = $('homeCalibValue');
      if (tile) {
        tile.textContent = `D_maks ${msg.dMax.toLocaleString('id-ID')}${cappedNote} · D_aman ${msg.dSafe.toLocaleString('id-ID')}`;
      }
      updateSingleEstimate();
      updateBenchEstimate();

      // Jika sebelumnya antrean tertunda menunggu kalibrasi setelah timeout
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

      const row = {
        ...msg.data,
        seriesTag: job.seriesTag
      };

      if (job.context === 'single') {
        state.lastSingleResult = row;
        renderSingleResult(row);
        finishRun();
      } else {
        state.results.push(row);
        renderTable();
        state.queueIndex++;
        updateProgressUI();
        if (state.activeSection === 'grafik') {
          refreshChartControls();
          renderChartAndAnalysis();
        }
        if (state.queueIndex < state.queue.length) {
          dispatchNextJob();
        } else {
          finishRun();
          refreshChartControls();
          renderChartAndAnalysis();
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
        state.lastSingleResult = errRow;
        renderSingleResult(errRow);
        finishRun();
      } else {
        state.results.push(errRow);
        renderTable();
        state.queueIndex++;
        updateProgressUI();
        if (state.queueIndex < state.queue.length) {
          dispatchNextJob();
        } else {
          finishRun();
          refreshChartControls();
          renderChartAndAnalysis();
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
        state.lastSingleResult = errRow;
        renderSingleResult(errRow);
        finishRun();
        destroyAndCreateWorker();
        showToast('Perhitungan timeout (> 10 dtk). Worker dibuat ulang.', 3600);
      } else {
        state.results.push(errRow);
        renderTable();
        state.queueIndex++;
        updateProgressUI();
        destroyAndCreateWorker();
        showToast(`Timeout pada (${timedJob.n}, ${timedJob.k}). Worker dibuat ulang.`, 3200);
        if (state.queueIndex >= state.queue.length) {
          finishRun();
          refreshChartControls();
          renderChartAndAnalysis();
        }
      }
    }, SAMPLE_TIMEOUT_MS);
  }

  function getEffectiveDSafe() {
    const overrideRaw = ($('overrideDSafe') ? $('overrideDSafe').value : '').trim();
    if (overrideRaw !== '') {
      const val = Number(overrideRaw);
      if (Number.isInteger(val) && val > 0) return val;
    }
    return state.dSafe || 3500;
  }

  function dispatchNextJob() {
    if (!state.running || state.queueIndex >= state.queue.length) return;
    if (!state.worker) {
      destroyAndCreateWorker();
      return;
    }
    const job = state.queue[state.queueIndex];
    job.jobId = ++state.jobSeq;
    job.dSafe = getEffectiveDSafe();
    state.activeJob = job;

    setWorkerBanner('busy', `Memproses (${job.n.toLocaleString('id-ID')}, ${job.k.toLocaleString('id-ID')}) · ${state.queueIndex + 1}/${state.queue.length}`);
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

    if (!isRunning) {
      if (state.workerReady && state.dMax) {
        setWorkerBanner(
          'ready',
          `Worker siap · D_maks = ${state.dMax.toLocaleString('id-ID')} · D_aman = ${state.dSafe.toLocaleString('id-ID')}`
        );
      }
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
    clearWatchdog();
    state.activeJob = null;
    state.queue = [];
    setRunningUI(false, null);
    destroyAndCreateWorker();
    updateExportButtons();
    showToast('Eksekusi dibatalkan. Worker direset.');
  }

  // ==================== SINGLE CALCULATION (HITUNG) ====================
  function updateSingleEstimate() {
    const box = $('singleEstimateBox');
    const msgBox = $('singleValidationMsg');
    const v = alg.validatePair($('singleN').value, $('singleK').value);

    if (!v.valid) {
      box.className = 'estimate-box';
      box.textContent = 'Perkiraan kedalaman akan tampil setelah n dan k valid.';
      msgBox.textContent = v.message;
      msgBox.className = 'msg-box';
      return;
    }

    const d = alg.estimateDepth(v.n, v.k);
    const dSafe = getEffectiveDSafe();
    const ops = alg.countOperations(v.n, v.k);
    const safe = d <= dSafe;

    box.className = safe ? 'estimate-box' : 'estimate-box warn';
    box.innerHTML =
      `Perkiraan: kedalaman rekursi <strong>${d.toLocaleString('id-ID')}</strong> ` +
      `(${safe ? 'aman' : `melebihi D_aman ${dSafe.toLocaleString('id-ID')} — rekursif dilewati`}) · ` +
      `Operasi N(n,k) = <strong>${ops.toLocaleString('id-ID')}</strong>`;

    if (v.warnings.length) {
      msgBox.textContent = v.warnings.join(' ');
      msgBox.className = 'msg-box warn';
    } else {
      msgBox.classList.add('hidden');
    }
  }

  async function handleSingleSubmit(ev) {
    ev.preventDefault();
    if (state.running) return;

    const v = alg.validatePair($('singleN').value, $('singleK').value);
    const msgBox = $('singleValidationMsg');
    if (!v.valid) {
      msgBox.textContent = v.message;
      msgBox.className = 'msg-box';
      return;
    }

    if (v.needsConfirm) {
      const ok = await showConfirmModal('Data sintetis besar; proses dapat lebih lama. Lanjutkan perhitungan?');
      if (!ok) return;
    }

    const mode = getRadioVal('singleMode');
    const arithmetic = getRadioVal('singleArith');
    const samples = Math.max(1, Math.min(25, Number($('singleSamples').value) || 7));
    const targetMs = Math.max(5, Math.min(200, Number($('targetSampleMs').value) || 20));
    state.lastSamplesUsed = samples;

    $('singleStatusBadge').className = 'status-pill status-warn';
    $('singleStatusBadge').textContent = 'Menghitung…';

    state.queue = [
      {
        context: 'single',
        rowId: ++state.rowSeq,
        n: v.n,
        k: v.k,
        seriesTag: `k = ${v.k}`,
        mode,
        arithmetic,
        samples,
        targetMs,
        timeoutMs: 10000
      }
    ];
    state.queueIndex = 0;
    setRunningUI(true, 'single');
    dispatchNextJob();
  }

  function statusMeta(status) {
    switch (status) {
      case 'OK':
        return { cls: 'status-ok', icon: '✓', rowCls: '' };
      case 'DILEWATI_STACK':
        return { cls: 'status-warn', icon: '⚠', rowCls: 'row-warn' };
      case 'STACK_OVERFLOW':
        return { cls: 'status-warn', icon: '⚠', rowCls: 'row-warn' };
      case 'TIMEOUT':
        return { cls: 'status-err', icon: '⏱', rowCls: 'row-err' };
      case 'MEMORI':
        return { cls: 'status-err', icon: '⛔', rowCls: 'row-err' };
      case 'TIDAK_COCOK':
        return { cls: 'status-err', icon: '✕', rowCls: 'row-err' };
      default:
        return { cls: 'status-idle', icon: '•', rowCls: '' };
    }
  }

  function renderSingleResult(row) {
    $('singleResultEmpty').classList.add('hidden');
    $('singleResultContent').classList.remove('hidden');

    const sm = statusMeta(row.status);
    $('singleStatusBadge').className = `status-pill ${sm.cls}`;
    $('singleStatusBadge').textContent = `${sm.icon} ${row.status}`;

    const badges = [];
    badges.push(`<span class="chip chip-neutral">${row.arithmetic === 'mod' ? 'Modulo 1.000.000.007' : 'Eksak BigInt'}</span>`);
    if (row.isSynthetic) {
      badges.push('<span class="chip chip-synth">Data sintetis (n &gt; 1.000)</span>');
    }
    if (row.k >= row.n) {
      badges.push('<span class="chip chip-neutral">Hanya satu kelompok yang mungkin</span>');
    }
    $('singleMetaBadges').innerHTML = badges.join('');

    $('singleResultLabel').textContent =
      row.arithmetic === 'mod'
        ? `T(${row.n.toLocaleString('id-ID')}, ${row.k.toLocaleString('id-ID')}) mod 1.000.000.007`
        : `T(${row.n.toLocaleString('id-ID')}, ${row.k.toLocaleString('id-ID')})`;

    $('singleResultValue').textContent = row.resultDisplay || '—';
    $('singleResultSub').textContent =
      row.digits > 0
        ? `${row.digits.toLocaleString('id-ID')} digit${row.resultScientific ? ' · ditampilkan dalam notasi ilmiah (> 40 digit)' : ''}`
        : 'Tidak ada hasil numerik.';
    $('singleCopyBtn').disabled = !row.resultRaw;

    $('singleIterTime').textContent = row.iter.median !== null ? `${alg.formatTimeMs(row.iter.median)} ms` : '—';
    $('singleIterRange').textContent =
      row.iter.min !== null
        ? `min ${alg.formatTimeMs(row.iter.min)} · maks ${alg.formatTimeMs(row.iter.max)}`
        : 'tidak diukur';

    $('singleRecTime').textContent = row.rec.median !== null ? `${alg.formatTimeMs(row.rec.median)} ms` : '—';
    $('singleRecRange').textContent =
      row.rec.min !== null
        ? `min ${alg.formatTimeMs(row.rec.min)} · maks ${alg.formatTimeMs(row.rec.max)}`
        : 'tidak diukur';

    $('singleDiff').textContent = row.diffMs !== null ? `${alg.formatSigFig(row.diffMs, 3)} ms` : '—';
    $('singleSpeedup').textContent =
      row.speedup !== null ? `Speedup: ${alg.formatSigFig(row.speedup, 3)}×` : 'Speedup: —';

    $('singleOps').textContent = `N = ${row.opsCount.toLocaleString('id-ID')}`;
    $('singleDepth').textContent = `d ≈ ${row.depth.toLocaleString('id-ID')}`;

    const noteEl = $('singleNote');
    if (row.statusNote) {
      noteEl.textContent = row.statusNote;
      noteEl.classList.remove('hidden');
    } else {
      noteEl.classList.add('hidden');
    }
  }

  // ==================== BENCHMARK PARSING & EXECUTION ====================
  function parseBenchPairs() {
    const rawNList = ($('benchN').value || '').split(',').map((s) => s.trim()).filter(Boolean);
    const rawKList = ($('benchKList').value || '').split(',').map((s) => s.trim()).filter(Boolean);

    if (rawNList.length === 0 || rawKList.length === 0) {
      return { valid: false, message: 'n dan k harus bilangan bulat positif.' };
    }

    const ns = [];
    for (const nsRaw of rawNList) {
      const check = alg.validatePair(nsRaw, '1');
      if (!check.valid) return { valid: false, message: check.message };
      if (!ns.includes(check.n)) ns.push(check.n);
    }

    const seen = new Set();
    const pairs = [];
    let needsConfirm = false;
    let hasSynthetic = false;

    for (const n of ns) {
      if (n > alg.CONFIRM_THRESHOLD) needsConfirm = true;
      if (n > alg.DATASET_LIMIT) hasSynthetic = true;

      for (const kToken of rawKList) {
        let kVal;
        let seriesTag;
        if (kToken.toLowerCase() === 'n/3' || kToken === '⌊n/3⌋') {
          kVal = Math.max(1, Math.floor(n / 3));
          seriesTag = 'k = ⌊n/3⌋';
        } else {
          const checkK = alg.validatePair(String(n), kToken);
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

    return { valid: true, pairs, needsConfirm, hasSynthetic };
  }

  function updateBenchEstimate() {
    const box = $('benchEstimateBox');
    const msgBox = $('benchValidationMsg');
    const parsed = parseBenchPairs();

    if (!parsed.valid) {
      box.className = 'estimate-box';
      box.textContent = 'Perbaiki daftar n atau k untuk melihat perkiraan antrean benchmark.';
      msgBox.textContent = parsed.message;
      msgBox.className = 'msg-box';
      return;
    }

    const dSafe = getEffectiveDSafe();
    let maxD = 0;
    let skipped = 0;
    for (const p of parsed.pairs) {
      const d = alg.estimateDepth(p.n, p.k);
      if (d > maxD) maxD = d;
      if (d > dSafe) skipped++;
    }

    const warns = [];
    if (parsed.needsConfirm) warns.push('Data sintetis besar; proses dapat lebih lama.');
    if (parsed.hasSynthetic) warns.push('Nilai n > 1.000 diberi label sintetis.');
    if (skipped > 0) warns.push(`${skipped} pasangan melebihi D_aman (${dSafe.toLocaleString('id-ID')}) sehingga rekursif akan dilewati.`);

    box.className = skipped > 0 ? 'estimate-box warn' : 'estimate-box';
    box.innerHTML =
      `Total antrean: <strong>${parsed.pairs.length} pasangan (n, k)</strong> · ` +
      `Kedalaman rekursi maks ≈ <strong>${maxD.toLocaleString('id-ID')}</strong> ` +
      `(D_aman = ${dSafe.toLocaleString('id-ID')})`;

    if (warns.length) {
      msgBox.textContent = warns.join(' ');
      msgBox.className = 'msg-box warn';
    } else {
      msgBox.classList.add('hidden');
    }
  }

  function updateProgressUI() {
    const total = state.queue.length;
    const done = Math.min(state.queueIndex, total);
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    $('benchProgressBar').style.width = `${pct}%`;
    $('benchProgressText').textContent = `Progres: ${done}/${total}`;
  }

  async function handleBenchSubmit(ev) {
    ev.preventDefault();
    if (state.running) return;

    const parsed = parseBenchPairs();
    const msgBox = $('benchValidationMsg');
    if (!parsed.valid) {
      msgBox.textContent = parsed.message;
      msgBox.className = 'msg-box';
      return;
    }

    if (parsed.needsConfirm) {
      const ok = await showConfirmModal(
        'Data sintetis besar (n > 10.000); proses dapat lebih lama. Lanjutkan benchmark?'
      );
      if (!ok) return;
    }

    const mode = getRadioVal('benchMode');
    const arithmetic = getRadioVal('benchArith');
    const samples = Math.max(1, Math.min(25, Number($('benchSamples').value) || 7));
    const targetMs = Math.max(5, Math.min(200, Number($('targetSampleMs').value) || 20));
    state.lastSamplesUsed = samples;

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
    updateProgressUI();
    setRunningUI(true, 'bench');
    dispatchNextJob();
  }

  // ==================== RESULTS TABLE (FR-04) ====================
  function sortValue(row, key) {
    switch (key) {
      case 'iterMedian':
        return row.iter.median;
      case 'recMedian':
        return row.rec.median;
      default:
        return row[key];
    }
  }

  function renderTable() {
    const tbody = $('resultsTbody');
    if (!state.results.length) {
      tbody.innerHTML =
        '<tr><td colspan="10" class="empty-cell">Belum ada data benchmark. Pilih preset atau masukkan nilai lalu klik <strong>Jalankan</strong>.</td></tr>';
      $('quickInsightStrip').classList.add('hidden');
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
        const synthBadge = r.isSynthetic ? '<span class="chip-synth" title="Di luar ukuran dataset asli (sintetis)">sintetis</span>' : '';
        const copyBtn = r.resultRaw
          ? `<button type="button" class="copy-inline-btn" data-copy-rowid="${r.rowId}" title="Salin nilai lengkap">Salin</button>`
          : '';
        const tooltip = r.statusNote ? ` title="${escapeAttr(r.statusNote)}"` : '';
        return (
          `<tr class="${sm.rowCls}">` +
          `<td class="mono">${r.n.toLocaleString('id-ID')}${synthBadge}</td>` +
          `<td class="mono">${r.k.toLocaleString('id-ID')}</td>` +
          `<td class="mono">${escapeHtml(r.resultDisplay || '—')}${copyBtn}</td>` +
          `<td class="mono">${r.digits > 0 ? r.digits.toLocaleString('id-ID') : '—'}</td>` +
          `<td class="mono">${r.iter.median !== null ? alg.formatTimeMs(r.iter.median) : '—'}</td>` +
          `<td class="mono">${r.rec.median !== null ? alg.formatTimeMs(r.rec.median) : '—'}</td>` +
          `<td class="mono">${r.diffMs !== null ? alg.formatSigFig(r.diffMs, 3) : '—'}</td>` +
          `<td class="mono">${r.speedup !== null ? alg.formatSigFig(r.speedup, 3) + '×' : '—'}</td>` +
          `<td class="mono">${r.depth.toLocaleString('id-ID')}</td>` +
          `<td><span class="status-pill ${sm.cls}"${tooltip}>${sm.icon} ${r.status}</span></td>` +
          `</tr>`
        );
      })
      .join('');

    // Sort indicator headers
    document.querySelectorAll('#resultsTable thead th[data-sort]').forEach((th) => {
      th.classList.toggle('sort-asc', th.dataset.sort === state.sortKey && state.sortDir === 'asc');
      th.classList.toggle('sort-desc', th.dataset.sort === state.sortKey && state.sortDir === 'desc');
    });

    renderQuickInsights();
    updateExportButtons();
  }

  function renderQuickInsights() {
    const strip = $('quickInsightStrip');
    const measured = state.results.filter((r) => r.iter.median !== null || r.rec.median !== null);
    if (!measured.length) {
      strip.classList.add('hidden');
      return;
    }

    const withSpeedup = state.results.filter((r) => r.speedup !== null);
    const slowest = measured.reduce((best, r) => {
      const t = Math.max(r.iter.median || 0, r.rec.median || 0);
      const bt = Math.max(best.iter.median || 0, best.rec.median || 0);
      return t > bt ? r : best;
    }, measured[0]);

    const pills = [
      `<span class="insight-pill">Baris terukur: <strong>${measured.length}</strong>/${state.results.length}</span>`,
      `<span class="insight-pill">Titik terlambat: <strong>(${slowest.n.toLocaleString('id-ID')}, ${slowest.k.toLocaleString('id-ID')})</strong> · ${alg.formatTimeMs(Math.max(slowest.iter.median || 0, slowest.rec.median || 0))} ms</span>`
    ];

    if (withSpeedup.length) {
      const avg = withSpeedup.reduce((s, r) => s + r.speedup, 0) / withSpeedup.length;
      pills.push(`<span class="insight-pill">Rata-rata Speedup (Rek/Iter): <strong>${alg.formatSigFig(avg, 3)}×</strong></span>`);
    }

    const skippedCount = state.results.filter((r) => r.status === 'DILEWATI_STACK' || r.status === 'STACK_OVERFLOW').length;
    if (skippedCount > 0) {
      pills.push(`<span class="insight-pill">Batas stack tercapai: <strong>${skippedCount} baris</strong></span>`);
    }

    strip.innerHTML = pills.join('');
    strip.classList.remove('hidden');
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function escapeAttr(s) {
    return escapeHtml(s).replace(/"/g, '&quot;');
  }

  function updateExportButtons() {
    const has = state.results.length > 0;
    $('exportCsvBtn').disabled = !has;
    $('exportCsvFromChartBtn').disabled = !has;
    $('exportPngBtn').disabled = !has;
  }

  // ==================== CHART & ANALYSIS (FR-05, FR-06, BAB 7.3) ====================
  function refreshChartControls() {
    const filterKWrap = $('filterKWrap');
    const filterNWrap = $('filterNWrap');
    const filterK = $('chartFilterK');
    const filterN = $('chartFilterN');

    filterKWrap.classList.toggle('hidden', state.chartAxisX !== 'n');
    filterNWrap.classList.toggle('hidden', state.chartAxisX !== 'k');

    // Populasi seri k unik (utamakan seriesTag agar k=⌊n/3⌋ rapi)
    const kTags = Array.from(new Set(state.results.map((r) => r.seriesTag || `k = ${r.k}`)));
    const prevK = state.filterK;
    filterK.innerHTML = kTags.map((t) => `<option value="${escapeAttr(t)}">${escapeHtml(t)}</option>`).join('');
    if (kTags.length > 0) {
      if (kTags.includes(prevK)) state.filterK = prevK;
      else if (kTags.includes('k = 5')) state.filterK = 'k = 5';
      else state.filterK = kTags[0];
      filterK.value = state.filterK;
    }

    // Populasi nilai n unik (urut turun agar n=10.000 otomatis terpilih untuk uji worst case)
    const nVals = Array.from(new Set(state.results.map((r) => r.n))).sort((a, b) => b - a);
    const prevN = state.filterN;
    filterN.innerHTML = nVals
      .map((n) => `<option value="${n}">n = ${n.toLocaleString('id-ID')}</option>`)
      .join('');
    if (nVals.length > 0) {
      if (nVals.map(String).includes(String(prevN))) state.filterN = String(prevN);
      else state.filterN = String(nVals[0]);
      filterN.value = state.filterN;
    }
  }

  function getFilteredChartPoints() {
    if (!state.results.length) return [];
    if (state.chartAxisX === 'n') {
      return state.results.filter((r) => (r.seriesTag || `k = ${r.k}`) === state.filterK);
    }
    return state.results.filter((r) => String(r.n) === String(state.filterN));
  }

  function renderChartAndAnalysis() {
    const canvas = $('benchmarkChart');
    const points = getFilteredChartPoints();
    const arithLabel =
      points.length > 0
        ? points[0].arithmetic === 'mod'
          ? 'Modulo 1.000.000.007'
          : 'Eksak (BigInt)'
        : 'Eksak';
    const focusLabel =
      state.chartAxisX === 'n'
        ? state.filterK || 'k'
        : `n = ${Number(state.filterN || 0).toLocaleString('id-ID')}`;
    const title = `Running Time Iteratif vs Rekursif (${focusLabel} · ${arithLabel} · ${envInfo.browser})`;

    chartApi.render(canvas, points, {
      title,
      axisX: state.chartAxisX,
      scaleX: state.scaleX,
      scaleY: state.scaleY
    });

    renderAnalysisCards();
  }

  function computeLogLogSlope(points) {
    const valid = points
      .filter((r) => r.n > 10 && r.iter.median !== null && r.iter.median > 0)
      .sort((a, b) => a.n - b.n);
    if (valid.length < 2) return null;
    const p1 = valid[valid.length - 2];
    const p2 = valid[valid.length - 1];
    if (p2.n === p1.n || p2.iter.median <= 0 || p1.iter.median <= 0) return null;
    const slope = Math.log(p2.iter.median / p1.iter.median) / Math.log(p2.n / p1.n);
    return { slope, p1, p2 };
  }

  function renderAnalysisCards() {
    const grid = $('analysisGrid');
    const rows = state.results;
    if (!rows.length) {
      grid.innerHTML =
        '<div class="analysis-card"><h3>Menunggu data benchmark</h3><p>Jalankan preset Pertumbuhan n (TC-05) dan Sapu k (TC-04) untuk mengisi analisis perbandingan otomatis.</p></div>';
      return;
    }

    // 1. Orde waktu (kemiringan log-log pada seri n)
    const nSeries = rows.filter((r) => (r.seriesTag || `k = ${r.k}`) === state.filterK);
    const slopeInfo = computeLogLogSlope(nSeries);
    const c1Val = slopeInfo ? `m ≈ ${alg.formatSigFig(slopeInfo.slope, 3)}` : 'Data belum cukup';
    const c1Desc = slopeInfo
      ? `Kemiringan log–log iteratif antara n=${slopeInfo.p1.n.toLocaleString('id-ID')} dan n=${slopeInfo.p2.n.toLocaleString('id-ID')} (${state.filterK}).`
      : 'Butuh ≥ 2 titik n > 10 pada seri k yang sama.';

    // 2. Siapa lebih cepat (Speedup)
    const spRows = rows.filter((r) => r.speedup !== null);
    let c2Val = '—';
    let c2Desc = 'Jalankan mode Keduanya untuk menghitung rasio speedup (Rekursif / Iteratif).';
    if (spRows.length) {
      const avg = spRows.reduce((s, r) => s + r.speedup, 0) / spRows.length;
      const maxR = spRows.reduce((a, b) => (b.speedup > a.speedup ? b : a), spRows[0]);
      c2Val = `Rata-rata ${alg.formatSigFig(avg, 3)}×`;
      c2Desc = `${avg > 1 ? 'Iteratif cenderung lebih cepat.' : 'Keduanya hampir setara / rekursif sedikit lebih cepat.'} Puncak speedup ${alg.formatSigFig(maxR.speedup, 3)}× pada (${maxR.n}, ${maxR.k}).`;
    }

    // 3. Eksak vs Modulo
    const hasExact = rows.some((r) => r.arithmetic === 'exact');
    const hasMod = rows.some((r) => r.arithmetic === 'mod');
    const c3Val = hasExact && hasMod ? 'Keduanya tersedia' : hasMod ? 'Mode Modulo' : 'Mode Eksak';
    const c3Desc =
      hasExact && hasMod
        ? 'Bandingkan baris Eksak dan Modulo: operand kecil pada modulo memperjelas overhead pemanggilan fungsi rekursif.'
        : 'Tambahkan pengujian dengan mode aritmetika lainnya untuk melihat pengaruh ukuran operand BigInt.';

    // 4. Worst case empiris (sapu k)
    const byN = new Map();
    for (const r of rows) {
      if (!byN.has(r.n)) byN.set(r.n, []);
      byN.get(r.n).push(r);
    }
    let bestSweepN = null;
    for (const [n, arr] of byN.entries()) {
      if (!bestSweepN || arr.length > byN.get(bestSweepN).length) bestSweepN = n;
    }
    let c4Val = '—';
    let c4Desc = 'Jalankan Preset Sapu k (n = 10.000) untuk mengidentifikasi worst case empiris.';
    if (bestSweepN !== null && byN.get(bestSweepN).length >= 3) {
      const arr = byN.get(bestSweepN).filter((r) => r.iter.median !== null);
      if (arr.length) {
        const slowest = arr.reduce((a, b) => (b.iter.median > a.iter.median ? b : a), arr[0]);
        const maxOps = arr.reduce((a, b) => (b.opsCount > a.opsCount ? b : a), arr[0]);
        c4Val = `k = ${slowest.k.toLocaleString('id-ID')} (${alg.formatTimeMs(slowest.iter.median)} ms)`;
        c4Desc = `Pada n=${bestSweepN.toLocaleString('id-ID')}, N(n,k) tertinggi di k=${maxOps.k.toLocaleString('id-ID')} (${maxOps.opsCount.toLocaleString('id-ID')}), ${slowest.k === maxOps.k ? 'sama dengan' : 'berbeda dari'} titik terlambat karena ukuran operand BigInt.`;
      }
    }

    // 5. Batas rekursi & stack
    const maxDepthRow = rows.reduce((a, b) => (b.depth > a.depth ? b : a), rows[0]);
    const stackIssues = rows.filter((r) => r.status === 'DILEWATI_STACK' || r.status === 'STACK_OVERFLOW').length;
    const c5Val = stackIssues > 0 ? `${stackIssues} titik dibatasi` : `Aman s/d d ≈ ${maxDepthRow.depth.toLocaleString('id-ID')}`;
    const c5Desc = `Batas aman worker D_aman = ${(state.dSafe || 0).toLocaleString('id-ID')}. Rekursif ringkas mengikuti rekurens, tetapi dibatasi call stack.`;

    grid.innerHTML = [
      { title: '1. Apakah orde waktunya sama?', val: c1Val, desc: c1Desc },
      { title: '2. Siapa lebih cepat?', val: c2Val, desc: c2Desc },
      { title: '3. Eksak vs Modulo', val: c3Val, desc: c3Desc },
      { title: '4. Worst case nyata (empiris)', val: c4Val, desc: c4Desc },
      { title: '5. Kapan memilih rekursif?', val: c5Val, desc: c5Desc }
    ]
      .map(
        (c) =>
          `<div class="analysis-card"><h3>${c.title}</h3><div class="analysis-val">${c.val}</div><p>${c.desc}</p></div>`
      )
      .join('');
  }

  // ==================== CSV & PNG EXPORT (FR-06, NFR-10) ====================
  function csvCell(val) {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function exportCsv() {
    if (!state.results.length) return;
    const meta = [
      `# GroupCount Analyzer - Ekspor Benchmark`,
      `# Tanggal: ${new Date().toISOString()}`,
      `# Browser: ${envInfo.browser}`,
      `# Sistem Operasi: ${envInfo.os}`,
      `# Jumlah Inti CPU: ${envInfo.cores}`,
      `# Sampel: ${state.lastSamplesUsed}`,
      `# crossOriginIsolated: ${envInfo.crossOriginIsolated}`,
      `# D_maks: ${state.dMax ?? '—'}`,
      `# D_aman: ${state.dSafe ?? '—'}`
    ];

    const header = [
      'n',
      'k',
      'aritmetika',
      'sintetis',
      'hasil_tampilan',
      'digit',
      'operasi_N',
      'iteratif_median_ms',
      'iteratif_min_ms',
      'iteratif_maks_ms',
      'rekursif_median_ms',
      'rekursif_min_ms',
      'rekursif_maks_ms',
      'selisih_ms',
      'speedup',
      'kedalaman_d',
      'status',
      'catatan'
    ];

    const lines = state.results.map((r) =>
      [
        r.n,
        r.k,
        r.arithmetic,
        r.isSynthetic ? 'ya' : 'tidak',
        r.resultDisplay,
        r.digits,
        r.opsCount,
        r.iter.median !== null ? r.iter.median.toPrecision(5) : '',
        r.iter.min !== null ? r.iter.min.toPrecision(5) : '',
        r.iter.max !== null ? r.iter.max.toPrecision(5) : '',
        r.rec.median !== null ? r.rec.median.toPrecision(5) : '',
        r.rec.min !== null ? r.rec.min.toPrecision(5) : '',
        r.rec.max !== null ? r.rec.max.toPrecision(5) : '',
        r.diffMs !== null ? r.diffMs.toPrecision(5) : '',
        r.speedup !== null ? r.speedup.toPrecision(5) : '',
        r.depth,
        r.status,
        r.statusNote || ''
      ]
        .map(csvCell)
        .join(',')
    );

    const content = meta.concat([header.join(',')], lines).join('\n');
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `groupcount-benchmark-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('CSV berhasil diunduh beserta metadata uji.');
  }

  function exportPng() {
    if (!state.results.length) return;
    const canvas = $('benchmarkChart');
    const name = `groupcount-grafik-${state.chartAxisX}-${new Date().toISOString().slice(0, 10)}.png`;
    chartApi.exportPng(canvas, name);
    showToast('Grafik PNG berhasil diunduh.');
  }

  // ==================== IN-BROWSER TEST RUNNER (BAB 7) ====================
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
      summary.innerHTML =
        `<strong>${report.passed}/${report.total} lulus</strong>, ${report.failed} gagal (${ms} ms).`;
      wrap.innerHTML = report.results
        .map((r) => {
          const badge = r.ok
            ? '<span class="status-pill status-ok">PASS</span>'
            : '<span class="status-pill status-err">FAIL</span>';
          return `<div class="test-row">${badge}<div><strong>${escapeHtml(r.id)}</strong> — ${escapeHtml(r.name)}<br><span class="mono-subtle">${escapeHtml(r.detail)}</span></div></div>`;
        })
        .join('');
      wrap.classList.remove('hidden');
      btn.disabled = false;
    }, 20);
  }

  // ==================== EVENT BINDINGS & INIT ====================
  function bindEvents() {
    // Nav buttons & data-goto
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

    // Single calc events
    $('singleForm').addEventListener('submit', handleSingleSubmit);
    $('singleCancelBtn').addEventListener('click', cancelRun);
    $('singleN').addEventListener('input', updateSingleEstimate);
    $('singleK').addEventListener('input', updateSingleEstimate);
    document.querySelectorAll('[data-single-pair]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const [n, k] = chip.dataset.singlePair.split(',');
        $('singleN').value = n;
        $('singleK').value = k;
        updateSingleEstimate();
      });
    });
    $('singleCopyBtn').addEventListener('click', () => {
      if (state.lastSingleResult) copyText(state.lastSingleResult.resultRaw);
    });
    $('singleAddToTableBtn').addEventListener('click', () => {
      if (!state.lastSingleResult) return;
      state.results.push({ ...state.lastSingleResult, rowId: ++state.rowSeq });
      renderTable();
      refreshChartControls();
      showToast('Hasil ditambahkan ke Tabel Benchmark.');
    });

    // Benchmark events
    $('benchForm').addEventListener('submit', handleBenchSubmit);
    $('benchCancelBtn').addEventListener('click', cancelRun);
    $('benchClearBtn').addEventListener('click', () => {
      if (state.running) return;
      state.results = [];
      state.queue = [];
      state.queueIndex = 0;
      updateProgressUI();
      renderTable();
      refreshChartControls();
      renderChartAndAnalysis();
      showToast('Tabel hasil dibersihkan.');
    });
    $('benchN').addEventListener('input', updateBenchEstimate);
    $('benchKList').addEventListener('input', updateBenchEstimate);
    $('overrideDSafe').addEventListener('input', () => {
      updateSingleEstimate();
      updateBenchEstimate();
    });

    document.querySelectorAll('[data-bench-n]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('benchN').value = chip.dataset.benchN;
        updateBenchEstimate();
      });
    });

    $('presetGrowthBtn').addEventListener('click', () => {
      $('benchN').value = alg.PRESET_N.join(', ');
      $('benchKList').value = '2, 5, n/3';
      updateBenchEstimate();
      showToast('Preset Pertumbuhan n (TC-05) dimuat.');
    });

    $('presetSweepKBtn').addEventListener('click', () => {
      $('benchN').value = '10000';
      $('benchKList').value = alg.PRESET_K_SWEEP_10K.join(', ');
      updateBenchEstimate();
      showToast('Preset Sapu k pada n=10.000 (TC-04) dimuat.');
    });

    $('presetEdgeBtn').addEventListener('click', () => {
      $('benchN').value = '11, 1000, 10000';
      $('benchKList').value = '1, 2, 3, 7, 5000, 10000';
      updateBenchEstimate();
      showToast('Preset Kasus Ekstrem & Sisa dimuat.');
    });

    // Table sorting & inline copy delegation
    document.querySelectorAll('#resultsTable thead th[data-sort]').forEach((th) => {
      const trigger = () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortKey = key;
          state.sortDir = 'asc';
        }
        renderTable();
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
      const id = Number(btn.dataset.copyRowid);
      const row = state.results.find((r) => r.rowId === id);
      if (row && row.resultRaw) copyText(row.resultRaw);
    });

    // Chart controls
    document.querySelectorAll('input[name="chartAxisX"]').forEach((r) => {
      r.addEventListener('change', () => {
        state.chartAxisX = getRadioVal('chartAxisX');
        refreshChartControls();
        renderChartAndAnalysis();
      });
    });
    document.querySelectorAll('input[name="scaleX"]').forEach((r) => {
      r.addEventListener('change', () => {
        state.scaleX = getRadioVal('scaleX');
        renderChartAndAnalysis();
      });
    });
    document.querySelectorAll('input[name="scaleY"]').forEach((r) => {
      r.addEventListener('change', () => {
        state.scaleY = getRadioVal('scaleY');
        renderChartAndAnalysis();
      });
    });
    $('chartFilterK').addEventListener('change', () => {
      state.filterK = $('chartFilterK').value;
      renderChartAndAnalysis();
    });
    $('chartFilterN').addEventListener('change', () => {
      state.filterN = $('chartFilterN').value;
      renderChartAndAnalysis();
    });

    // Exports & tests
    $('exportCsvBtn').addEventListener('click', exportCsv);
    $('exportCsvFromChartBtn').addEventListener('click', exportCsv);
    $('exportPngBtn').addEventListener('click', exportPng);
    $('runTestsBtn').addEventListener('click', runBrowserTests);

    // Resize redraw (especially helpful for canvas fallback)
    window.addEventListener('resize', () => {
      if (state.activeSection === 'grafik' && state.results.length) {
        renderChartAndAnalysis();
      }
    });
  }

  function init() {
    $('envIsolationText').textContent = `${envInfo.browser} · ${envInfo.os} · ${envInfo.cores} inti · Timer ${envInfo.crossOriginIsolated ? '~5 µs (isolated)' : '~100 µs'}`;
    $('footerMeta').textContent = `${envInfo.browser} · ${envInfo.os} · isolated: ${envInfo.crossOriginIsolated}`;

    bindEvents();
    updateSingleEstimate();
    updateBenchEstimate();
    renderAnalysisCards();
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
