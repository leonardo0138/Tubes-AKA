(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.GroupCountAlgorithms = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MOD = 1000000007n;
  const MOD_NUM = 1000000007;
  const MAX_LIMIT = 20000;
  const DATASET_LIMIT = 1000;
  const CONFIRM_THRESHOLD = 10000;

  /**
   * Menghitung nilai eksak binomial C(a, b) secara iteratif.
   * Perkalian dilakukan sebelum pembagian agar hasil selalu bilangan bulat.
   */
  function binomIter(a, b) {
    if (b < 0 || b > a) return 0n;
    const k = b > a - b ? a - b : b;
    let r = 1n;
    const start = a - k;
    for (let i = 1; i <= k; i++) {
      r = (r * BigInt(start + i)) / BigInt(i);
    }
    return r;
  }

  /**
   * Menghitung T(n, k) eksak secara iteratif dengan ruang stack O(1).
   */
  function groupIter(n, k) {
    if (k === 1 || k >= n) return 1n;
    const s = n % k;
    const m = (n - s) / k;
    let acc = 1n;
    for (let j = 1; j <= m; j++) {
      acc *= binomIter(j * k - 1, k - 1);
    }
    if (s > 0) {
      acc *= binomIter(n, s);
    }
    return acc;
  }

  /**
   * Helper rekursif binomial dengan b sudah diminimumkan (b <= a - b).
   */
  function binomRecInner(a, b) {
    if (b === 0) return 1n;
    return (binomRecInner(a - 1, b - 1) * BigInt(a)) / BigInt(b);
  }

  /**
   * Menghitung nilai eksak binomial C(a, b) secara rekursif.
   */
  function binomRec(a, b) {
    if (b < 0 || b > a) return 0n;
    const k = b > a - b ? a - b : b;
    return binomRecInner(a, k);
  }

  /**
   * Rekurens partisi untuk t kelipatan k:
   * P(0) = 1, P(t) = P(t - k) * C(t - 1, k - 1).
   * partRec dipanggil lebih dulu agar koefisien besar tidak tertahan di frame stack.
   */
  function partRec(t, k) {
    if (t === 0) return 1n;
    return partRec(t - k, k) * binomRec(t - 1, k - 1);
  }

  /**
   * Menghitung T(n, k) eksak secara rekursif.
   */
  function groupRec(n, k) {
    if (k === 1 || k >= n) return 1n;
    const s = n % k;
    const r = partRec(n - s, k);
    return s > 0 ? r * binomRec(n, s) : r;
  }

  /**
   * Menyiapkan tabel invers modular 1..maxN modulo p = 1.000.000.007.
   * Dipanggil di luar pengukuran waktu (SKPL Bab 3.1).
   */
  function buildModInverses(maxN, mod = MOD) {
    const p = Number(mod);
    const inv =
      typeof BigInt64Array !== 'undefined'
        ? new BigInt64Array(maxN + 1)
        : new Array(maxN + 1).fill(0n);
    if (maxN >= 1) inv[1] = 1n;
    for (let i = 2; i <= maxN; i++) {
      const q = BigInt(Math.floor(p / i));
      inv[i] = (mod - ((q * inv[p % i]) % mod)) % mod;
    }
    return inv;
  }

  function binomIterMod(a, b, inv, mod = MOD) {
    if (b < 0 || b > a) return 0n;
    const k = b > a - b ? a - b : b;
    let r = 1n;
    const start = a - k;
    for (let i = 1; i <= k; i++) {
      r = (((r * BigInt(start + i)) % mod) * inv[i]) % mod;
    }
    return r;
  }

  function groupIterMod(n, k, inv, mod = MOD) {
    if (k === 1 || k >= n) return 1n;
    const table = inv || buildModInverses(Math.max(n, k), mod);
    const s = n % k;
    const m = (n - s) / k;
    let acc = 1n;
    for (let j = 1; j <= m; j++) {
      acc = (acc * binomIterMod(j * k - 1, k - 1, table, mod)) % mod;
    }
    if (s > 0) {
      acc = (acc * binomIterMod(n, s, table, mod)) % mod;
    }
    return acc;
  }

  function binomRecModInner(a, b, inv, mod) {
    if (b === 0) return 1n;
    return (((binomRecModInner(a - 1, b - 1, inv, mod) * BigInt(a)) % mod) * inv[b]) % mod;
  }

  function binomRecMod(a, b, inv, mod = MOD) {
    if (b < 0 || b > a) return 0n;
    const k = b > a - b ? a - b : b;
    return binomRecModInner(a, k, inv, mod);
  }

  function partRecMod(t, k, inv, mod) {
    if (t === 0) return 1n;
    return (partRecMod(t - k, k, inv, mod) * binomRecMod(t - 1, k - 1, inv, mod)) % mod;
  }

  function groupRecMod(n, k, inv, mod = MOD) {
    if (k === 1 || k >= n) return 1n;
    const table = inv || buildModInverses(Math.max(n, k), mod);
    const s = n % k;
    const r = partRecMod(n - s, k, table, mod);
    return s > 0 ? (r * binomRecMod(n, s, table, mod)) % mod : r;
  }

  /**
   * Menghitung jumlah operasi dasar kali-bagi binomial N(n, k) (SKPL Bab 3.5).
   */
  function countOperations(n, k) {
    if (k === 1 || k >= n) return 0;
    const s = n % k;
    const m = (n - s) / k;
    return (m - 1) * (k - 1) + Math.min(s, n - s);
  }

  /**
   * Memperkirakan kedalaman rekursi d (SKPL Bab 2.5 & Tabel 3.7).
   */
  function estimateDepth(n, k) {
    if (k === 1 || k >= n) return 1;
    const m = Math.floor(n / k);
    return m + (k - 1);
  }

  /**
   * Menghitung kedalaman stack puncak aktual dari pemanggilan partRec + binomRec.
   */
  function exactPeakDepth(n, k) {
    if (k === 1 || k >= n) return 1;
    const s = n % k;
    const m = (n - s) / k;
    let peak = m + 1;
    for (let j = 1; j <= m; j++) {
      const a = j * k - 1;
      const b = Math.min(k - 1, a - (k - 1));
      const frameDepth = m - j + 1;
      const total = frameDepth + b + 1;
      if (total > peak) peak = total;
    }
    if (s > 0) {
      const remDepth = Math.min(s, n - s) + 2;
      if (remDepth > peak) peak = remDepth;
    }
    return peak;
  }

  /**
   * Memformat angka dengan pemisah ribuan titik ala Indonesia.
   */
  function formatIntegerString(rawDigits) {
    return rawDigits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  /**
   * Memformat hasil BigInt menjadi metadata tampilan.
   * > 40 digit ditampilkan sebagai notasi ilmiah (SKPL Bab 4.3).
   */
  function formatBigIntResult(value, threshold = 40) {
    const raw = typeof value === 'string' ? value : value.toString();
    const digits = raw.length;
    if (digits <= threshold) {
      return {
        raw,
        digits,
        display: formatIntegerString(raw),
        isScientific: false
      };
    }
    const lead = raw.slice(0, 4).padEnd(4, '0');
    const mantissa = lead[0] + ',' + lead.slice(1);
    const exponent = digits - 1;
    return {
      raw,
      digits,
      display: `${mantissa} × 10^${exponent}`,
      isScientific: true
    };
  }

  /**
   * Memformat waktu (ms) ke 3 angka penting (SKPL Bab 6.3).
   */
  function formatTimeMs(ms) {
    if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
    if (ms === 0) return '0,00';
    return Number(ms)
      .toPrecision(3)
      .replace('.', ',');
  }

  /**
   * Format angka desimal umum ke 3 angka penting untuk speedup/selisih.
   */
  function formatSigFig(val, digits = 3) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    if (val === 0) return '0';
    const abs = Math.abs(val);
    if (abs >= 1000) return val.toFixed(0);
    return Number(val)
      .toPrecision(digits)
      .replace('.', ',');
  }

  /**
   * Memvalidasi satu pasangan input (n, k) sesuai aturan SKPL Bab 4.2.
   */
  function validatePair(rawN, rawK) {
    const warnings = [];
    const nStr = String(rawN ?? '').trim();
    const kStr = String(rawK ?? '').trim();

    if (nStr === '' || kStr === '') {
      return {
        valid: false,
        message: 'n dan k harus bilangan bulat positif.',
        warnings
      };
    }

    if (!/^-?\d+$/.test(nStr) || !/^-?\d+$/.test(kStr)) {
      return {
        valid: false,
        message: 'n dan k harus bilangan bulat positif.',
        warnings
      };
    }

    const n = Number(nStr);
    const k = Number(kStr);

    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(k) || n < 1 || k < 1) {
      return {
        valid: false,
        message: 'n dan k harus bilangan bulat positif.',
        warnings
      };
    }

    if (n > MAX_LIMIT) {
      return {
        valid: false,
        message: 'n melebihi batas aplikasi (20.000).',
        warnings
      };
    }

    if (k > MAX_LIMIT) {
      return {
        valid: false,
        message: 'k melebihi batas aplikasi (20.000).',
        warnings
      };
    }

    const needsConfirm = n > CONFIRM_THRESHOLD;
    if (needsConfirm) {
      warnings.push('Data sintetis besar; proses dapat lebih lama.');
    }
    if (n > DATASET_LIMIT) {
      warnings.push('Di luar ukuran dataset asli (sintetis).');
    }
    if (k >= n) {
      warnings.push('Hanya satu kelompok yang mungkin.');
    }

    return {
      valid: true,
      n,
      k,
      isSynthetic: n > DATASET_LIMIT,
      needsConfirm,
      warnings
    };
  }

  /**
   * Menghitung statistik median, min, max dari array angka.
   */
  function summarizeSamples(samples) {
    if (!samples || samples.length === 0) {
      return { median: null, min: null, max: null, samples: [] };
    }
    const sorted = samples.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2 === 1
        ? sorted[mid]
        : (sorted[mid - 1] + sorted[mid]) / 2;
    return {
      median,
      min: sorted[0],
      max: sorted[sorted.length - 1],
      samples: sorted
    };
  }

  /**
   * Nilai acuan resmi dari SKPL Bab 7.1 untuk k = 5.
   */
  const REFERENCE_VALUES_K5 = [
    { n: 1, k: 5, exact: '1', digits: 1, mod: '1' },
    { n: 10, k: 5, exact: '126', digits: 3, mod: '126' },
    { n: 20, k: 5, exact: '488864376', digits: 9, mod: '488864376' },
    { n: 50, k: 5, digits: 38, mod: '874356194' },
    { n: 100, k: 5, digits: 99, mod: '237919751' },
    { n: 200, k: 5, digits: 244, mod: '795334723' },
    { n: 500, k: 5, digits: 769, mod: '959940923' },
    { n: 1000, k: 5, digits: 1777, mod: '662482267' },
    { n: 2000, k: 5, digits: 4036, mod: '666814768' },
    { n: 5000, k: 5, digits: 11679, mod: '916165773' },
    { n: 10000, k: 5, digits: 25766, mod: '839606067' }
  ];

  const PRESET_N = [1, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
  const PRESET_K_SWEEP_10K = [1, 2, 5, 8, 10, 100, 1000, 2000, 3333, 5000, 7000, 10000];

  return {
    MOD,
    MOD_NUM,
    MAX_LIMIT,
    DATASET_LIMIT,
    CONFIRM_THRESHOLD,
    PRESET_N,
    PRESET_K_SWEEP_10K,
    REFERENCE_VALUES_K5,
    binomIter,
    groupIter,
    binomRec,
    partRec,
    groupRec,
    buildModInverses,
    binomIterMod,
    groupIterMod,
    binomRecMod,
    partRecMod,
    groupRecMod,
    countOperations,
    estimateDepth,
    exactPeakDepth,
    formatIntegerString,
    formatBigIntResult,
    formatTimeMs,
    formatSigFig,
    validatePair,
    summarizeSamples
  };
});
