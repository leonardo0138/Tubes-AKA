/* global importScripts, GroupCountAlgorithms */
'use strict';

importScripts('algorithms.js');

const alg = GroupCountAlgorithms;

let cachedInv = null;
let cachedInvMax = 0;

function ensureModInverses(maxN) {
  if (!cachedInv || cachedInvMax < maxN) {
    cachedInv = alg.buildModInverses(maxN, alg.MOD);
    cachedInvMax = maxN;
  }
  return cachedInv;
}

/**
 * Mengukur kedalaman rekursi maksimum di dalam Web Worker menggunakan frame
 * yang mendekati profil binomRec (argumen Number + BigInt).
 */
function probeDepth(target) {
  function recurse(a, b, acc) {
    if (b <= 0) return acc;
    return recurse(a - 1, b - 1, acc + 1n);
  }
  try {
    recurse(target, target, 0n);
    return true;
  } catch (err) {
    if (err && err.name === 'RangeError') {
      return false;
    }
    return false;
  }
}

function calibrateStackDepth() {
  let low = 1;
  let high = 500;
  const hardCap = 200000;

  while (high < hardCap && probeDepth(high)) {
    low = high;
    high = Math.min(hardCap, high * 2);
  }

  if (high === hardCap && probeDepth(high)) {
    return {
      dMax: hardCap,
      dSafe: Math.floor(0.7 * hardCap),
      capped: true
    };
  }

  // Binary search antara low (sukses) dan high (overflow)
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (probeDepth(mid)) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return {
    dMax: low,
    dSafe: Math.floor(0.7 * low),
    capped: false
  };
}

function isMemoryError(err) {
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  return (
    err.name === 'InternalError' ||
    msg.includes('out of memory') ||
    msg.includes('allocation') ||
    msg.includes('maximum bigint size') ||
    msg.includes('bigint size') ||
    msg.includes('cannot allocate')
  );
}

/**
 * Mengukur satu sampel dengan pengulangan berkelompok sampai total >= targetMs
 * sehingga galat kuantisasi timer browser (100 µs) turun sekitar 0,5% (NFR-01).
 */
function measureSingleSample(fn, targetMs, timeoutMs) {
  let batch = 1;
  let totalCalls = 0;
  let lastResult = 0n;
  const t0 = performance.now();

  while (true) {
    for (let i = 0; i < batch; i++) {
      lastResult = fn();
    }
    totalCalls += batch;
    const elapsed = performance.now() - t0;

    if (elapsed >= timeoutMs) {
      return {
        ms: elapsed / totalCalls,
        elapsed,
        loops: totalCalls,
        result: lastResult,
        timedOut: true
      };
    }

    if (elapsed >= targetMs) {
      return {
        ms: elapsed / totalCalls,
        elapsed,
        loops: totalCalls,
        result: lastResult,
        timedOut: false
      };
    }

    // Skala ukuran batch berikutnya agar mendekati targetMs tanpa overshoot besar
    if (elapsed < 0.05) {
      batch = Math.min(200000, batch * 8);
    } else {
      const perCall = elapsed / totalCalls;
      const needed = Math.ceil((targetMs - elapsed) / Math.max(perCall, 1e-6));
      batch = Math.max(1, Math.min(200000, Math.min(needed, batch * 4)));
    }
  }
}

function handleRunJob(payload) {
  const {
    jobId,
    rowId,
    n,
    k,
    mode, // 'iter' | 'rec' | 'both'
    arithmetic, // 'exact' | 'mod'
    samples: sampleCount,
    targetMs = 20,
    timeoutMs = 10000,
    dSafe
  } = payload;

  const isMod = arithmetic === 'mod';
  const depthEst = alg.estimateDepth(n, k);
  const peakDepth = alg.exactPeakDepth(n, k);
  const opsCount = alg.countOperations(n, k);
  const effectiveDSafe = Number.isFinite(dSafe) && dSafe > 0 ? dSafe : 3500;

  let inv = null;
  if (isMod) {
    inv = ensureModInverses(Math.max(n, k));
  }

  const runIter = isMod ? () => alg.groupIterMod(n, k, inv, alg.MOD) : () => alg.groupIter(n, k);
  const runRec = isMod ? () => alg.groupRecMod(n, k, inv, alg.MOD) : () => alg.groupRec(n, k);

  let wantIter = mode === 'iter' || mode === 'both';
  let wantRec = mode === 'rec' || mode === 'both';

  let iterResult = null;
  let recResult = null;
  let iterSamples = [];
  let recSamples = [];
  let status = 'OK';
  let statusNote = '';
  let recSkippedByStack = false;
  let recOverflowed = false;
  let memoryFailed = false;
  let timedOut = false;

  // Periksa batas aman kedalaman rekursi (FR-03, Bab 2.5, Bab 4.3)
  if (wantRec && depthEst > effectiveDSafe) {
    wantRec = false;
    recSkippedByStack = true;
    status = 'DILEWATI_STACK';
    statusNote = `Estimasi kedalaman d = ${depthEst} melebihi batas aman D_aman = ${effectiveDSafe}.`;
  }

  // Pemanasan (warmup) di luar pengukuran (NFR-02)
  if (wantIter) {
    try {
      iterResult = runIter();
    } catch (err) {
      if (isMemoryError(err)) {
        memoryFailed = true;
        status = 'MEMORI';
        statusNote = 'Alokasi BigInt gagal saat menghitung iteratif. Coba n lebih kecil atau mode modulo.';
        wantIter = false;
        wantRec = false;
      } else {
        status = 'MEMORI';
        statusNote = String(err && err.message ? err.message : err);
        wantIter = false;
        wantRec = false;
      }
    }
  }

  if (wantRec && !memoryFailed) {
    try {
      recResult = runRec();
    } catch (err) {
      if (err && err.name === 'RangeError') {
        recOverflowed = true;
        wantRec = false;
        status = 'STACK_OVERFLOW';
        statusNote = `RangeError tertangkap saat rekursif pada n=${n}, k=${k}, d≈${depthEst}.`;
      } else if (isMemoryError(err)) {
        memoryFailed = true;
        status = 'MEMORI';
        statusNote = 'Alokasi BigInt gagal saat menghitung rekursif. Coba n lebih kecil atau mode modulo.';
        wantRec = false;
        wantIter = false;
      } else {
        status = 'MEMORI';
        statusNote = String(err && err.message ? err.message : err);
        wantRec = false;
      }
    }
  }

  // Pemeriksaan kesamaan hasil (jika mode Keduanya dan keduanya sukses)
  if (!memoryFailed && iterResult !== null && recResult !== null && iterResult !== recResult) {
    status = 'TIDAK_COCOK';
    statusNote = 'Hasil iteratif dan rekursif berbeda! Data waktu tidak digunakan.';
    wantIter = false;
    wantRec = false;
  }

  // Kirim heartbeat bahwa warmup selesai
  self.postMessage({
    type: 'sample_tick',
    jobId,
    rowId,
    sampleIndex: 0,
    totalSamples: sampleCount
  });

  // Pengukuran utama dengan urutan berselang-seling (NFR-03)
  if (!memoryFailed && status !== 'TIDAK_COCOK' && (wantIter || wantRec)) {
    const count = Math.max(1, Math.min(31, Number(sampleCount) || 7));
    for (let s = 0; s < count; s++) {
      const order = s % 2 === 0 ? ['iter', 'rec'] : ['rec', 'iter'];
      for (const algo of order) {
        if (algo === 'iter' && wantIter) {
          try {
            const m = measureSingleSample(runIter, targetMs, timeoutMs);
            iterSamples.push(m.ms);
            iterResult = m.result;
            if (m.timedOut) {
              timedOut = true;
              status = 'TIMEOUT';
              statusNote = 'Sampel iteratif melewati batas waktu 10 detik.';
              break;
            }
          } catch (err) {
            if (isMemoryError(err)) {
              memoryFailed = true;
              status = 'MEMORI';
              statusNote = 'Alokasi BigInt gagal saat iteratif. Coba n lebih kecil atau mode modulo.';
              wantIter = false;
              wantRec = false;
              break;
            }
            throw err;
          }
        } else if (algo === 'rec' && wantRec) {
          try {
            const m = measureSingleSample(runRec, targetMs, timeoutMs);
            recSamples.push(m.ms);
            recResult = m.result;
            if (m.timedOut) {
              timedOut = true;
              status = 'TIMEOUT';
              statusNote = 'Sampel rekursif melewati batas waktu 10 detik.';
              break;
            }
          } catch (err) {
            if (err && err.name === 'RangeError') {
              recOverflowed = true;
              wantRec = false;
              status = 'STACK_OVERFLOW';
              statusNote = `RangeError tertangkap saat rekursif pada n=${n}, k=${k}, d≈${depthEst}.`;
            } else if (isMemoryError(err)) {
              memoryFailed = true;
              status = 'MEMORI';
              statusNote = 'Alokasi BigInt gagal saat rekursif. Coba n lebih kecil atau mode modulo.';
              wantIter = false;
              wantRec = false;
              break;
            } else {
              throw err;
            }
          }
        }
      }

      self.postMessage({
        type: 'sample_tick',
        jobId,
        rowId,
        sampleIndex: s + 1,
        totalSamples: count
      });

      if (timedOut || memoryFailed) break;
    }
  }

  // Konversi hasil ke string di luar pengukuran waktu (NFR-03)
  let resultInfo = { raw: '', digits: 0, display: '—', isScientific: false };
  const chosenValue = iterResult !== null ? iterResult : recResult;
  if (chosenValue !== null && status !== 'TIDAK_COCOK') {
    resultInfo = alg.formatBigIntResult(chosenValue, 40);
  }

  // Jika TIDAK_COCOK atau TIMEOUT atau MEMORI, data waktu tidak dipakai secara menyesatkan
  const iterStats =
    status === 'TIDAK_COCOK' || memoryFailed
      ? { median: null, min: null, max: null, samples: [] }
      : alg.summarizeSamples(iterSamples);
  const recStats =
    status === 'TIDAK_COCOK' || memoryFailed || recSkippedByStack || recOverflowed
      ? { median: null, min: null, max: null, samples: [] }
      : alg.summarizeSamples(recSamples);

  const diffMs =
    iterStats.median !== null && recStats.median !== null
      ? recStats.median - iterStats.median
      : null;
  const speedup =
    iterStats.median !== null && recStats.median !== null && iterStats.median > 0
      ? recStats.median / iterStats.median
      : null;

  self.postMessage({
    type: 'row_done',
    jobId,
    rowId,
    data: {
      rowId,
      n,
      k,
      mode,
      arithmetic,
      isSynthetic: n > alg.DATASET_LIMIT,
      resultRaw: resultInfo.raw,
      resultDisplay: resultInfo.display,
      resultScientific: resultInfo.isScientific,
      digits: resultInfo.digits,
      opsCount,
      depth: depthEst,
      peakDepth,
      iter: iterStats,
      rec: recStats,
      diffMs,
      speedup,
      status,
      statusNote
    }
  });
}

self.addEventListener('message', function (ev) {
  const msg = ev.data || {};
  if (msg.type === 'calibrate') {
    const cal = calibrateStackDepth();
    self.postMessage({
      type: 'calibrated',
      ...cal
    });
  } else if (msg.type === 'run') {
    try {
      handleRunJob(msg.payload);
    } catch (err) {
      self.postMessage({
        type: 'row_error',
        jobId: msg.payload && msg.payload.jobId,
        rowId: msg.payload && msg.payload.rowId,
        error: String(err && err.message ? err.message : err)
      });
    }
  } else if (msg.type === 'reset_cache') {
    cachedInv = null;
    cachedInvMax = 0;
  }
});
