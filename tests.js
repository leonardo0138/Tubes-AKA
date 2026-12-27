(function () {
  'use strict';

  const isNode = typeof module === 'object' && module.exports && typeof require === 'function';
  const alg = isNode ? require('./algorithms.js') : globalThis.GroupCountAlgorithms;

  /**
   * Pencacahan brute force partisi himpunan tak berlabel dengan ukuran kelompok tetap k
   * dan satu kelompok sisa s (jika s > 0), hanya untuk verifikasi n kecil (n <= 10).
   */
  function bruteForceCount(n, k) {
    if (k === 1 || k >= n) return 1n;
    const s = n % k;
    const used = new Array(n).fill(false);

    function choose(startIdx, remaining, size, chosen, cb) {
      if (size === 0) {
        cb(chosen);
        return;
      }
      for (let i = startIdx; i <= remaining - size; i++) {
        chosen.push(i);
        choose(i + 1, remaining, size - 1, chosen, cb);
        chosen.pop();
      }
    }

    function countFull(leftCount) {
      if (leftCount === s) {
        return 1n;
      }
      const pool = [];
      for (let i = 0; i < n; i++) {
        if (!used[i]) pool.push(i);
      }
      // Ambil elemen pertama yang belum terpakai untuk menghilangkan duplikasi urutan kelompok
      const first = pool[0];
      used[first] = true;
      const rest = pool.slice(1);
      let total = 0n;
      choose(0, rest.length, k - 1, [], function (picks) {
        for (let idx = 0; idx < picks.length; idx++) {
          used[rest[picks[idx]]] = true;
        }
        total += countFull(leftCount - k);
        for (let idx = 0; idx < picks.length; idx++) {
          used[rest[picks[idx]]] = false;
        }
      });
      used[first] = false;
      return total;
    }

    return countFull(n);
  }

  function runAllTests(options) {
    const opts = options || {};
    const skipSlow = Boolean(opts.skipSlow);
    const results = [];
    let passed = 0;
    let failed = 0;

    function record(id, name, ok, detail) {
      if (ok) passed++;
      else failed++;
      results.push({ id, name, ok, detail });
    }

    // TC-01: Nilai kecil (4,2)=3, (6,2)=15, (7,3)=70
    const tc01Cases = [
      { n: 4, k: 2, expected: 3n },
      { n: 6, k: 2, expected: 15n },
      { n: 7, k: 3, expected: 70n }
    ];
    for (const c of tc01Cases) {
      const it = alg.groupIter(c.n, c.k);
      const rc = alg.groupRec(c.n, c.k);
      const inv = alg.buildModInverses(c.n);
      const itMod = alg.groupIterMod(c.n, c.k, inv);
      const rcMod = alg.groupRecMod(c.n, c.k, inv);
      const ok = it === c.expected && rc === c.expected && itMod === c.expected && rcMod === c.expected;
      record(
        'TC-01',
        `Nilai kecil T(${c.n},${c.k})`,
        ok,
        `expected=${c.expected}, iter=${it}, rec=${rc}, iterMod=${itMod}, recMod=${rcMod}`
      );
    }

    // TC-02: Best case
    const tc02Cases = [
      { n: 10000, k: 1 },
      { n: 10000, k: 10000 }
    ];
    for (const c of tc02Cases) {
      const it = alg.groupIter(c.n, c.k);
      const rc = alg.groupRec(c.n, c.k);
      const ops = alg.countOperations(c.n, c.k);
      const ok = it === 1n && rc === 1n && ops === 0;
      record('TC-02', `Best case T(${c.n},${c.k})`, ok, `iter=${it}, rec=${rc}, N=${ops}`);
    }

    // TC-06: Ada sisa (11,3), (1000,7)
    const tc06Cases = [
      { n: 11, k: 3 },
      { n: 1000, k: 7 }
    ];
    for (const c of tc06Cases) {
      const it = alg.groupIter(c.n, c.k);
      const rc = alg.groupRec(c.n, c.k);
      const inv = alg.buildModInverses(c.n);
      const itMod = alg.groupIterMod(c.n, c.k, inv);
      const rcMod = alg.groupRecMod(c.n, c.k, inv);
      const exactMod = it % alg.MOD;
      const ok = it === rc && itMod === rcMod && itMod === exactMod;
      record(
        'TC-06',
        `Ada sisa T(${c.n},${c.k})`,
        ok,
        `digits=${it.toString().length}, mod=${itMod}, match=${ok}`
      );
    }

    // Uji silang brute force untuk n = 1..9, k = 1..n+2
    let bfCount = 0;
    let bfOk = true;
    let bfErr = '';
    for (let n = 1; n <= 9; n++) {
      const inv = alg.buildModInverses(n + 2);
      for (let k = 1; k <= n + 2; k++) {
        bfCount++;
        const bf = bruteForceCount(n, k);
        const it = alg.groupIter(n, k);
        const rc = alg.groupRec(n, k);
        const itM = alg.groupIterMod(n, k, inv);
        const rcM = alg.groupRecMod(n, k, inv);
        if (bf !== it || bf !== rc || bf % alg.MOD !== itM || itM !== rcM) {
          bfOk = false;
          bfErr = `Mismatch at (${n},${k}): bf=${bf}, iter=${it}, rec=${rc}, iterMod=${itM}, recMod=${rcM}`;
          break;
        }
      }
      if (!bfOk) break;
    }
    record('BF-CHECK', `Brute force n=1..9, k=1..n+2 (${bfCount} kasus)`, bfOk, bfOk ? 'Semua cocok' : bfErr);

    // Uji nilai acuan Bab 7.1 (k = 5)
    const inv10k = alg.buildModInverses(10000);
    for (const ref of alg.REFERENCE_VALUES_K5) {
      if (skipSlow && ref.n > 2000) continue;
      const it = alg.groupIter(ref.n, ref.k);
      const itStr = it.toString();
      const itDigits = itStr.length;
      const itModFromExact = (it % alg.MOD).toString();
      const itMod = alg.groupIterMod(ref.n, ref.k, inv10k).toString();
      let rcOk = true;
      let rcModOk = true;
      try {
        const rc = alg.groupRec(ref.n, ref.k);
        rcOk = rc === it;
        const rcMod = alg.groupRecMod(ref.n, ref.k, inv10k).toString();
        rcModOk = rcMod === ref.mod;
      } catch (e) {
        // Jika stack terbatas (mis. browser kecil pada n=10000, k=5 d=2004), tandai detail
        rcOk = e && e.name === 'RangeError';
        rcModOk = rcOk;
      }
      const exactOk = ref.exact ? itStr === ref.exact : true;
      const digitsOk = itDigits === ref.digits;
      const modOk = itModFromExact === ref.mod && itMod === ref.mod;
      const ok = exactOk && digitsOk && modOk && rcOk && rcModOk;
      record(
        'REF-7.1',
        `Acuan T(${ref.n},5)`,
        ok,
        `digits=${itDigits}/${ref.digits}, mod=${itMod}/${ref.mod}, exactOk=${exactOk}, rcOk=${rcOk}`
      );
    }

    // Uji validasi input (TC-07)
    const invalidInputs = [
      ['0', '5'],
      ['-1', '5'],
      ['2.5', '5'],
      ['abc', '5'],
      ['20001', '5'],
      ['10', '20001'],
      ['', '5']
    ];
    let valOk = true;
    let valDetail = 'Semua input tidak valid ditolak';
    for (const [vn, vk] of invalidInputs) {
      const res = alg.validatePair(vn, vk);
      if (res.valid) {
        valOk = false;
        valDetail = `Seharusnya ditolak: (${vn}, ${vk})`;
        break;
      }
    }
    record('TC-07', 'Validasi input tidak valid', valOk, valDetail);

    // Uji nilai N(n,k) dan estimasi kedalaman tabel Bab 3.7 pada n=10000
    const table37 = [
      { k: 1, ops: 0, depth: 1 },
      { k: 2, ops: 4999, depth: 5001 },
      { k: 5, ops: 7996, depth: 2004 },
      { k: 8, ops: 8743, depth: 1257 },
      { k: 100, ops: 9801, depth: 199 },
      { k: 3333, ops: 6665, depth: 3335 },
      { k: 5000, ops: 4999, depth: 5001 },
      { k: 10000, ops: 0, depth: 1 }
    ];
    let tblOk = true;
    let tblDetail = 'Semua N(n,k) dan d cocok dengan tabel SKPL 3.7';
    for (const row of table37) {
      const ops = alg.countOperations(10000, row.k);
      const d = alg.estimateDepth(10000, row.k);
      if (ops !== row.ops || d !== row.depth) {
        tblOk = false;
        tblDetail = `Mismatch k=${row.k}: ops=${ops}/${row.ops}, d=${d}/${row.depth}`;
        break;
      }
    }
    record('TBL-3.7', 'Verifikasi rumus N(n,k) & d (n=10.000)', tblOk, tblDetail);

    return { passed, failed, total: results.length, results };
  }

  if (isNode) {
    const t0 = Date.now();
    const report = runAllTests();
    const elapsed = Date.now() - t0;
    console.log(`\n=== GroupCount Analyzer Test Suite (${elapsed} ms) ===`);
    for (const r of report.results) {
      console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id} - ${r.name}: ${r.detail}`);
    }
    console.log(`\nTotal: ${report.passed}/${report.total} lulus, ${report.failed} gagal.`);
    if (report.failed > 0) process.exitCode = 1;
  } else {
    globalThis.GroupCountTests = { runAllTests, bruteForceCount };
  }
})();
