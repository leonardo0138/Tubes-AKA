(function (root) {
  'use strict';

  const alg = root.GroupCountAlgorithms;
  const instances = new Map();
  const fallbackStates = new Map();

  const whiteBgPlugin = {
    id: 'groupCountWhiteBg',
    beforeDraw: function (chart) {
      const ctx = chart.ctx;
      ctx.save();
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, chart.width, chart.height);
      ctx.restore();
    }
  };

  function safePositive(val, isLog) {
    if (val === null || val === undefined || !Number.isFinite(val)) return null;
    if (isLog && val <= 0) return null;
    return val;
  }

  function formatTickValue(val) {
    if (!Number.isFinite(val)) return '';
    if (val === 0) return '0';
    const abs = Math.abs(val);
    if (abs >= 1000) {
      if (abs % 1000 === 0) return `${abs / 1000}k`;
      return Math.round(val).toLocaleString('id-ID');
    }
    if (abs >= 1) return Number(val.toPrecision(3)).toString().replace('.', ',');
    return Number(val.toPrecision(2)).toString().replace('.', ',');
  }

  function buildDatasets(points, opts) {
    const { axisX, scaleX, scaleY } = opts;
    const logX = scaleX === 'log';
    const logY = scaleY === 'log';

    const sorted = points.slice().sort((a, b) => {
      const ax = axisX === 'n' ? a.n : a.k;
      const bx = axisX === 'n' ? b.n : b.k;
      return ax - bx;
    });

    const iterData = [];
    const recData = [];

    for (const row of sorted) {
      const rawX = axisX === 'n' ? row.n : row.k;
      if (logX && rawX <= 0) continue;

      const iterY = safePositive(row.iter ? row.iter.median : null, logY);
      const recY = safePositive(row.rec ? row.rec.median : null, logY);

      iterData.push({ x: rawX, y: iterY, meta: row });
      recData.push({ x: rawX, y: recY, meta: row });
    }

    return { iterData, recData };
  }

  function renderWithChartJs(canvas, points, opts) {
    const key = canvas.id || 'default';
    const { axisX, scaleX, scaleY } = opts;
    const { iterData, recData } = buildDatasets(points, opts);

    const prev = instances.get(key);
    if (prev) {
      prev.destroy();
      instances.delete(key);
    }

    const ctx = canvas.getContext('2d');
    const chart = new root.Chart(ctx, {
      type: 'line',
      data: {
        datasets: [
          {
            label: 'Iteratif',
            data: iterData,
            borderColor: '#2563eb',
            backgroundColor: '#2563eb',
            borderWidth: 2.3,
            pointStyle: 'circle',
            pointRadius: 4.5,
            pointHoverRadius: 6.5,
            pointBorderColor: '#2563eb',
            pointBackgroundColor: '#2563eb',
            spanGaps: false,
            tension: 0.28
          },
          {
            label: 'Rekursif',
            data: recData,
            borderColor: '#14b8a6',
            backgroundColor: '#14b8a6',
            borderWidth: 2.3,
            borderDash: [5, 3],
            pointStyle: 'rectRot',
            pointRadius: 4.8,
            pointHoverRadius: 7,
            pointBorderColor: '#0d9488',
            pointBackgroundColor: '#5eead4',
            spanGaps: false,
            tension: 0.28
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: {
          mode: 'nearest',
          intersect: false
        },
        plugins: {
          title: { display: false },
          legend: {
            display: true,
            position: 'top',
            labels: {
              usePointStyle: true,
              boxWidth: 9,
              padding: 14,
              color: '#334866',
              font: { size: 12, weight: '600' }
            }
          },
          tooltip: {
            backgroundColor: '#ffffff',
            titleColor: '#0b2149',
            bodyColor: '#334866',
            borderColor: '#d5e2f4',
            borderWidth: 1,
            padding: 11,
            cornerRadius: 10,
            displayColors: false,
            titleFont: { size: 12.5, weight: '700' },
            bodyFont: { size: 12, weight: '500' },
            callbacks: {
              title: function (items) {
                if (!items.length || !items[0].raw || !items[0].raw.meta) return '';
                const r = items[0].raw.meta;
                return `n = ${r.n.toLocaleString('id-ID')}, k = ${r.k.toLocaleString('id-ID')}`;
              },
              label: function () {
                return null;
              },
              afterBody: function (items) {
                if (!items.length || !items[0].raw || !items[0].raw.meta) return [];
                const r = items[0].raw.meta;
                const lines = [];
                lines.push(
                  `Iteratif: ${r.iter && r.iter.median !== null ? alg.formatTimeMs(r.iter.median) + ' ms' : '—'}`
                );
                lines.push(
                  `Rekursif: ${r.rec && r.rec.median !== null ? alg.formatTimeMs(r.rec.median) + ' ms' : '—'}`
                );
                lines.push(
                  `Speedup: ${r.speedup !== null ? alg.formatSigFig(r.speedup, 3) + '×' : '—'}`
                );
                if (r.status !== 'OK') lines.push(`Status: ${r.status}`);
                if (r.isSynthetic) lines.push('Data sintetis (n > 1.000)');
                return lines;
              }
            }
          }
        },
        scales: {
          x: {
            type: scaleX === 'log' ? 'logarithmic' : 'linear',
            title: {
              display: true,
              text: axisX === 'n' ? 'n' : 'k',
              color: '#0b2149',
              font: { size: 12.5, weight: '700' }
            },
            ticks: {
              color: '#475f82',
              callback: formatTickValue
            },
            grid: {
              color: '#e6eef8'
            }
          },
          y: {
            type: scaleY === 'log' ? 'logarithmic' : 'linear',
            beginAtZero: scaleY !== 'log',
            title: {
              display: true,
              text: 'Waktu (ms)',
              color: '#0b2149',
              font: { size: 12.5, weight: '700' }
            },
            ticks: {
              color: '#475f82',
              callback: formatTickValue
            },
            grid: {
              color: '#e6eef8'
            }
          }
        }
      },
      plugins: [whiteBgPlugin]
    });

    instances.set(key, chart);
  }

  function drawFallbackCanvas(canvas, points, opts) {
    const tooltip = opts.tooltipEl || null;
    const parent = canvas.parentElement;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(260, parent ? parent.clientWidth : 460);
    const h = Math.max(220, parent ? parent.clientHeight : 300);

    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const { axisX, scaleX, scaleY } = opts;
    const logX = scaleX === 'log';
    const logY = scaleY === 'log';
    const { iterData, recData } = buildDatasets(points, opts);

    // Legend
    ctx.font = '600 12px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    const legX = w / 2 - 74;
    const legY = 18;
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.arc(legX, legY - 4, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#334866';
    ctx.fillText('Iteratif', legX + 9, legY);

    ctx.fillStyle = '#5eead4';
    ctx.strokeStyle = '#0d9488';
    ctx.lineWidth = 1.6;
    const legX2 = legX + 82;
    ctx.beginPath();
    ctx.moveTo(legX2, legY - 9);
    ctx.lineTo(legX2 + 5, legY - 4);
    ctx.lineTo(legX2, legY + 1);
    ctx.lineTo(legX2 - 5, legY - 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#334866';
    ctx.fillText('Rekursif', legX2 + 9, legY);

    const padL = 56;
    const padR = 18;
    const padT = 34;
    const padB = 42;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);

    const xVals = [];
    const yVals = [];
    for (const p of iterData.concat(recData)) {
      if (p.x !== null && (!logX || p.x > 0)) xVals.push(p.x);
      if (p.y !== null && (!logY || p.y > 0)) yVals.push(p.y);
    }

    if (!xVals.length || !yVals.length) {
      ctx.fillStyle = '#5d708c';
      ctx.textAlign = 'center';
      ctx.font = '500 12px system-ui, sans-serif';
      ctx.fillText('Tidak ada titik positif untuk skala ini.', w / 2, h / 2);
      fallbackStates.set(canvas.id, []);
      return;
    }

    const tx = (v) => (logX ? Math.log10(v) : v);
    const ty = (v) => (logY ? Math.log10(v) : v);

    let minX = Math.min(...xVals.map(tx));
    let maxX = Math.max(...xVals.map(tx));
    let minY = logY ? Math.min(...yVals.map(ty)) : 0;
    let maxY = Math.max(...yVals.map(ty));

    if (minX === maxX) {
      minX -= 0.5;
      maxX += 0.5;
    }
    if (minY === maxY) {
      minY -= logY ? 0.5 : 0;
      maxY += logY ? 0.5 : 0.5;
    } else {
      maxY += (maxY - minY) * 0.1;
      if (logY) minY -= (maxY - minY) * 0.06;
    }

    const px = (v) => padL + ((tx(v) - minX) / (maxX - minX)) * plotW;
    const py = (v) => padT + plotH - ((ty(v) - minY) / (maxY - minY)) * plotH;

    // Grid & ticks
    ctx.strokeStyle = '#e6eef8';
    ctx.lineWidth = 1;
    ctx.font = '500 11px ui-monospace, Menlo, monospace';
    ctx.fillStyle = '#475f82';

    const ticks = 4;
    ctx.textAlign = 'right';
    for (let i = 0; i <= ticks; i++) {
      const f = i / ticks;
      const y = padT + plotH - f * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      const val = logY ? Math.pow(10, minY + f * (maxY - minY)) : minY + f * (maxY - minY);
      ctx.fillText(formatTickValue(val), padL - 8, y + 4);
    }

    ctx.textAlign = 'center';
    for (let i = 0; i <= ticks; i++) {
      const f = i / ticks;
      const x = padL + f * plotW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      const val = logX ? Math.pow(10, minX + f * (maxX - minX)) : minX + f * (maxX - minX);
      ctx.fillText(formatTickValue(val), x, padT + plotH + 17);
    }

    // Axes
    ctx.strokeStyle = '#b9cbe3';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, padT + plotH);
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.stroke();

    ctx.fillStyle = '#0b2149';
    ctx.font = '700 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(axisX === 'n' ? 'n' : 'k', padL + plotW / 2, h - 6);

    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Waktu (ms)', 0, 0);
    ctx.restore();

    const hitPoints = [];

    function drawSeries(data, color, isRec) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      if (isRec) ctx.setLineDash([5, 3]);
      let down = false;
      ctx.beginPath();
      for (const p of data) {
        if (p.y === null) {
          down = false;
          continue;
        }
        const x = px(p.x);
        const y = py(p.y);
        if (!down) {
          ctx.moveTo(x, y);
          down = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);

      for (const p of data) {
        if (p.y === null) continue;
        const x = px(p.x);
        const y = py(p.y);
        if (isRec) {
          ctx.fillStyle = '#5eead4';
          ctx.strokeStyle = '#0d9488';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(x, y - 5);
          ctx.lineTo(x + 5, y);
          ctx.lineTo(x, y + 5);
          ctx.lineTo(x - 5, y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(x, y, 4.2, 0, Math.PI * 2);
          ctx.fill();
        }
        hitPoints.push({ x, y, meta: p.meta });
      }
      ctx.restore();
    }

    drawSeries(iterData, '#2563eb', false);
    drawSeries(recData, '#14b8a6', true);
    fallbackStates.set(canvas.id, hitPoints);

    if (!canvas.dataset.fbHover) {
      canvas.dataset.fbHover = '1';
      canvas.addEventListener('mousemove', function (ev) {
        if (!tooltip || root.Chart) return;
        const list = fallbackStates.get(canvas.id) || [];
        const rect = canvas.getBoundingClientRect();
        const mx = ev.clientX - rect.left;
        const my = ev.clientY - rect.top;
        let best = null;
        let dist = 24;
        for (const hp of list) {
          const d = Math.hypot(hp.x - mx, hp.y - my);
          if (d < dist) {
            dist = d;
            best = hp;
          }
        }
        if (!best) {
          tooltip.classList.add('hidden');
          return;
        }
        const r = best.meta;
        tooltip.innerHTML =
          `<strong>n = ${r.n.toLocaleString('id-ID')}, k = ${r.k.toLocaleString('id-ID')}</strong><br>` +
          `Iteratif: ${r.iter && r.iter.median !== null ? alg.formatTimeMs(r.iter.median) + ' ms' : '—'}<br>` +
          `Rekursif: ${r.rec && r.rec.median !== null ? alg.formatTimeMs(r.rec.median) + ' ms' : '—'}<br>` +
          `Speedup: ${r.speedup !== null ? alg.formatSigFig(r.speedup, 3) + '×' : '—'}`;
        tooltip.style.left = Math.min(rect.width - 190, Math.max(8, best.x + 12)) + 'px';
        tooltip.style.top = Math.max(8, best.y - 44) + 'px';
        tooltip.classList.remove('hidden');
      });
      canvas.addEventListener('mouseleave', function () {
        if (tooltip) tooltip.classList.add('hidden');
      });
    }
  }

  function render(canvas, points, opts) {
    const emptyEl = opts.emptyEl || null;
    const engineBadge = document.getElementById('chartEngineBadge');
    const hasChartJs = typeof root.Chart !== 'undefined';

    if (engineBadge) {
      engineBadge.textContent = hasChartJs ? 'Chart.js v4' : 'Canvas Fallback (Offline)';
    }

    if (!points || points.length === 0) {
      const prev = instances.get(canvas.id || 'default');
      if (prev) {
        prev.destroy();
        instances.delete(canvas.id || 'default');
      }
      if (emptyEl) emptyEl.classList.remove('hidden');
      return false;
    }

    if (emptyEl) emptyEl.classList.add('hidden');

    if (hasChartJs) {
      if (opts.tooltipEl) opts.tooltipEl.classList.add('hidden');
      renderWithChartJs(canvas, points, opts);
    } else {
      drawFallbackCanvas(canvas, points, opts);
    }
    return true;
  }

  function exportPng(canvas, filename) {
    const chart = instances.get(canvas.id || 'default');
    const url = chart ? chart.toBase64Image('image/png', 1) : canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'groupcount-grafik.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  root.GroupCountChart = {
    render,
    exportPng
  };
})(window);
