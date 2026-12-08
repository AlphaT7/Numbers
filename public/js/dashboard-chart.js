const PX_PER_DAY = 100;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function mountDashboardChart({ canvas, axis, scroll, zoom, getTarget }) {
  let chart, chartData, overview = false, detailedScroll = 0, firstDraw = true;
  const bandPlugin = {
    id: 'targetBand',
    beforeDatasetsDraw({ ctx, chartArea, scales: { y } }) {
      const { low, high } = getTarget();
      const top = y.getPixelForValue(high), bottom = y.getPixelForValue(low);
      ctx.save(); ctx.globalAlpha = 0.16; ctx.fillStyle = css('--range');
      ctx.fillRect(chartArea.left, top, chartArea.right - chartArea.left, bottom - top); ctx.restore();
    }
  };

  function draw(labels, points) {
    chartData = { labels, points };
    chart?.destroy();
    const width = overview ? Math.max(scroll.clientWidth, 1) : labels.length * PX_PER_DAY;
    canvas.width = width; canvas.height = 320;
    canvas.style.width = width + 'px'; canvas.style.height = '320px';
    const base = { showLine: true, tension: 0.25, borderWidth: 3, pointRadius: 4, pointHoverRadius: 6 };
    chart = new Chart(canvas, {
      type: 'scatter',
      data: { labels, datasets: [
        { ...base, label: 'Morning', data: points.am, borderColor: css('--am'), backgroundColor: css('--am') },
        { ...base, label: 'Evening', data: points.pm, borderColor: css('--pm'), backgroundColor: css('--pm'), borderDash: [8, 5], pointStyle: 'rectRot' }
      ] },
      options: {
        responsive: false, maintainAspectRatio: false, animation: false,
        scales: {
          y: { suggestedMin: 50, suggestedMax: 220, title: { display: true, text: 'mg/dL', color: css('--muted') },
            grid: { color: css('--line') }, ticks: { color: css('--muted') } },
          x: {
            type: 'linear', min: 0, max: labels.length,
            afterBuildTicks(scale) {
              const count = overview ? Math.min(labels.length, Math.max(2, Math.floor(width / 75))) : labels.length;
              scale.ticks = Array.from({ length: count }, (_, index) => ({
                value: (count === 1 ? 0 : Math.round(index * (labels.length - 1) / (count - 1))) + 0.5
              }));
            },
            grid: { display: false },
            ticks: { color: css('--muted'), autoSkip: false, maxRotation: 0, callback: (value) => labels[Math.floor(value)] ?? '' }
          }
        },
        plugins: { legend: { display: false }, tooltip: { callbacks: {
          title: (items) => items[0]?.raw.measuredAt
            ? new Date(items[0].raw.measuredAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '',
          label: (context) => `${context.dataset.label}: ${context.parsed.y} mg/dL`
        } } }
      },
      plugins: [bandPlugin]
    });
    if (!overview) {
      const plotWidth = chart.chartArea.right - chart.chartArea.left;
      chart.resize(Math.ceil(chart.width + width - plotWidth), 320);
      chart.update();
      const missingWidth = width - (chart.chartArea.right - chart.chartArea.left);
      if (missingWidth > 0) {
        chart.resize(Math.ceil(chart.width + missingWidth), 320);
        chart.update();
      }
      chart.config.options.layout = { padding: { right: chart.width - chart.chartArea.left - width } };
      chart.update();
    }
    const axisWidth = Math.ceil(chart.chartArea.left);
    const scale = canvas.width / chart.width;
    axis.width = Math.ceil(axisWidth * scale);
    axis.height = canvas.height;
    axis.style.width = axisWidth + 'px';
    axis.style.height = chart.height + 'px';
    axis.style.marginRight = -axisWidth + 'px';
    axis.getContext('2d').drawImage(canvas, 0, 0, axis.width, axis.height, 0, 0, axis.width, axis.height);
    zoom.disabled = false;
  }

  function toggle() {
    if (!overview) detailedScroll = scroll.scrollLeft;
    overview = !overview;
    zoom.setAttribute('aria-pressed', String(overview));
    scroll.setAttribute('aria-label', overview ? 'Blood sugar chart, all 30 days' : 'Blood sugar chart, scrolls sideways');
    draw(chartData.labels, chartData.points);
    scroll.scrollLeft = overview ? 0 : detailedScroll;
  }
  zoom.addEventListener('click', toggle);
  const resizeObserver = new ResizeObserver(() => {
    if (overview && chartData && chart.width !== Math.max(scroll.clientWidth, 1)) draw(chartData.labels, chartData.points);
  });
  resizeObserver.observe(scroll);

  return {
    update(labels, points) {
      const previousScroll = scroll.scrollLeft;
      draw(labels, points);
      scroll.scrollLeft = firstDraw ? scroll.scrollWidth : previousScroll;
      firstDraw = false;
    },
    destroy() {
      zoom.removeEventListener('click', toggle);
      resizeObserver.disconnect();
      chart?.destroy();
    }
  };
}
