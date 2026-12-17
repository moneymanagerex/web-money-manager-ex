/**
 * Simple SVG chart primitives for PocketMMEX Reports.
 *
 * Generates inline SVG strings — no external dependencies.
 * Charts are responsive via viewBox and scale with their container.
 */

/**
 * Render a grouped bar chart (e.g. Income vs Expenses by month).
 *
 * @param {object} data - From buildMonthlyChartData()
 * @param {string} data.type - "grouped-bar"
 * @param {Array<{ name: string, color: string, data: number[] }>} data.series
 * @param {string[]} data.labels
 * @param {object} data.currency
 * @returns {string} SVG HTML
 */
function renderGroupedBarChart(data) {
  const { series, labels, currency } = data;
  if (!labels.length || !series.length) return '<p class="muted hint">No data to display.</p>';

  const width = 800;
  const height = 300;
  const padding = { top: 20, right: 20, bottom: 60, left: 60 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;

  // Find max value across all series
  let maxVal = 0;
  for (const s of series) {
    for (const v of s.data) {
      if (Number.isFinite(v) && v > maxVal) maxVal = v;
    }
  }
  if (maxVal === 0) maxVal = 1;

  const barGroupWidth = chartWidth / labels.length;
  const barWidth = Math.min(barGroupWidth * 0.35, 40);
  const barGap = 2;

  let svg = `<svg viewBox="0 0 ${width} ${height}" class="report-chart" role="img" aria-label="${series.map(s => s.name).join(" vs ")} chart">`;

  // Y-axis grid lines
  const gridLines = 5;
  for (let i = 0; i <= gridLines; i++) {
    const y = padding.top + (chartHeight / gridLines) * i;
    const value = maxVal * (1 - i / gridLines);
    svg += `<line x1="${padding.left}" y1="${y}" x2="${width - padding.right}" y2="${y}" stroke="var(--line)" stroke-width="1" stroke-dasharray="4,4"/>`;
    svg += `<text x="${padding.left - 8}" y="${y + 4}" text-anchor="end" fill="var(--muted)" font-size="11">${formatAxisValue(value, currency)}</text>`;
  }

  // Bars
  for (let i = 0; i < labels.length; i++) {
    const groupX = padding.left + barGroupWidth * i + barGroupWidth / 2;

    for (let j = 0; j < series.length; j++) {
      const value = series[j].data[i] || 0;
      const barHeight = (value / maxVal) * chartHeight;
      const x = groupX - (series.length * barWidth + (series.length - 1) * barGap) / 2 + j * (barWidth + barGap);
      const y = padding.top + chartHeight - barHeight;

      svg += `<rect x="${x}" y="${y}" width="${barWidth}" height="${barHeight}" fill="${series[j].color}" rx="2">`;
      svg += `<title>${series[j].name}: ${formatReportValue(value, currency)}</title>`;
      svg += `</rect>`;
    }

    // X-axis label
    const labelX = groupX;
    const labelY = height - padding.bottom + 20;
    svg += `<text x="${labelX}" y="${labelY}" text-anchor="middle" fill="var(--muted)" font-size="11">${escapeXml(labels[i])}</text>`;
  }

  // Legend
  let legendX = padding.left;
  for (const s of series) {
    svg += `<rect x="${legendX}" y="${height - 15}" width="12" height="12" fill="${s.color}" rx="2"/>`;
    svg += `<text x="${legendX + 16}" y="${height - 5}" fill="var(--muted)" font-size="11">${escapeXml(s.name)}</text>`;
    legendX += s.name.length * 7 + 40;
  }

  svg += `</svg>`;
  return svg;
}

/**
 * Render a horizontal bar chart (e.g. top categories).
 *
 * @param {object} data
 * @param {Array<{ label: string, value: number, color: string }>} data.items
 * @param {object} data.currency
 * @returns {string} SVG HTML
 */
function renderHorizontalBarChart(data) {
  const { items, currency } = data;
  if (!items.length) return '<p class="muted hint">No data to display.</p>';

  const barHeight = 28;
  const gap = 8;
  const labelWidth = 150;
  const width = 700;
  const height = items.length * (barHeight + gap) + 20;
  const chartWidth = width - labelWidth - 80;

  const maxVal = Math.max(...items.map(i => i.value), 1);
  const total = items.reduce((sum, i) => sum + i.value, 0);

  let svg = `<svg viewBox="0 0 ${width} ${height}" class="report-chart" role="img" aria-label="Horizontal bar chart">`;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const y = i * (barHeight + gap) + 10;
    const barW = (item.value / maxVal) * chartWidth;
    const pct = total > 0 ? ((item.value / total) * 100).toFixed(1) : "0";

    // Label
    svg += `<text x="${labelWidth - 8}" y="${y + barHeight / 2 + 4}" text-anchor="end" fill="var(--muted)" font-size="12">${escapeXml(truncate(item.label, 20))}</text>`;

    // Bar
    svg += `<rect x="${labelWidth}" y="${y}" width="${barW}" height="${barHeight}" fill="${item.color || "#315fce"}" rx="4">`;
    svg += `<title>${escapeXml(item.label)}: ${formatReportValue(item.value, currency)} (${pct}%)</title>`;
    svg += `</rect>`;

    // Value label
    svg += `<text x="${labelWidth + barW + 8}" y="${y + barHeight / 2 + 4}" fill="var(--muted)" font-size="11">${formatReportValue(item.value, currency)}</text>`;
  }

  svg += `</svg>`;
  return svg;
}

/**
 * Render a donut chart (e.g. category breakdown).
 *
 * @param {object} data
 * @param {Array<{ label: string, value: number, color: string }>} data.segments
 * @param {number} data.total
 * @param {object} data.currency
 * @returns {string} SVG HTML
 */
function renderDonutChart(data) {
  const { segments, total, currency } = data;
  if (!segments.length || total <= 0) return '<p class="muted hint">No data to display.</p>';

  const size = 300;
  const centerX = size / 2;
  const centerY = size / 2;
  const outerRadius = 120;
  const innerRadius = 70;

  let svg = `<svg viewBox="0 0 ${size} ${size}" class="report-chart donut-chart" role="img" aria-label="Donut chart">`;

  let currentAngle = -90; // Start from top

  for (const segment of segments) {
    const sliceAngle = (segment.value / total) * 360;
    const startAngle = currentAngle;
    const endAngle = currentAngle + sliceAngle;

    const startRad = (startAngle * Math.PI) / 180;
    const endRad = (endAngle * Math.PI) / 180;

    const x1Outer = centerX + outerRadius * Math.cos(startRad);
    const y1Outer = centerY + outerRadius * Math.sin(startRad);
    const x2Outer = centerX + outerRadius * Math.cos(endRad);
    const y2Outer = centerY + outerRadius * Math.sin(endRad);

    const x1Inner = centerX + innerRadius * Math.cos(endRad);
    const y1Inner = centerY + innerRadius * Math.sin(endRad);
    const x2Inner = centerX + innerRadius * Math.cos(startRad);
    const y2Inner = centerY + innerRadius * Math.sin(startRad);

    const largeArc = sliceAngle > 180 ? 1 : 0;

    const pct = ((segment.value / total) * 100).toFixed(1);

    svg += `<path d="M ${x1Outer} ${y1Outer} A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${x2Outer} ${y2Outer} L ${x1Inner} ${y1Inner} A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${x2Inner} ${y2Inner} Z" fill="${segment.color}" stroke="var(--surface)" stroke-width="2">`;
    svg += `<title>${escapeXml(segment.label)}: ${formatReportValue(segment.value, currency)} (${pct}%)</title>`;
    svg += `</path>`;

    currentAngle = endAngle;
  }

  // Center text
  svg += `<text x="${centerX}" y="${centerY - 8}" text-anchor="middle" fill="var(--muted)" font-size="12">Total</text>`;
  svg += `<text x="${centerX}" y="${centerY + 12}" text-anchor="middle" fill="CanvasText" font-size="16" font-weight="600">${formatReportValue(total, currency)}</text>`;

  svg += `</svg>`;
  return svg;
}

/**
 * Render a line chart (e.g. cash flow trend).
 *
 * @param {object} data
 * @param {Array<{ name: string, color: string, data: number[] }>} data.series
 * @param {string[]} data.labels
 * @param {object} data.currency
 * @returns {string} SVG HTML
 */
function renderLineChart(data) {
  const { series, labels, currency } = data;
  if (!labels.length || !series.length) return '<p class="muted hint">No data to display.</p>';

  const width = 800;
  const height = 300;
  const padding = { top: 20, right: 20, bottom: 60, left: 60 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;

  let maxVal = 0;
  let minVal = 0;
  for (const s of series) {
    for (const v of s.data) {
      if (!Number.isFinite(v)) continue;
      if (v > maxVal) maxVal = v;
      if (v < minVal) minVal = v;
    }
  }
  const range = maxVal - minVal || 1;

  let svg = `<svg viewBox="0 0 ${width} ${height}" class="report-chart" role="img" aria-label="Line chart">`;

  // Grid lines
  const gridLines = 5;
  for (let i = 0; i <= gridLines; i++) {
    const y = padding.top + (chartHeight / gridLines) * i;
    const value = maxVal - (range / gridLines) * i;
    svg += `<line x1="${padding.left}" y1="${y}" x2="${width - padding.right}" y2="${y}" stroke="var(--line)" stroke-width="1" stroke-dasharray="4,4"/>`;
    svg += `<text x="${padding.left - 8}" y="${y + 4}" text-anchor="end" fill="var(--muted)" font-size="11">${formatAxisValue(value, currency)}</text>`;
  }

  // Lines
  for (const s of series) {
    const points = s.data.map((v, i) => {
      const x = padding.left + (chartWidth / (labels.length - 1 || 1)) * i;
      const y = padding.top + chartHeight - ((v - minVal) / range) * chartHeight;
      return { x, y, value: v };
    });

    // Path
    const pathD = points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
    svg += `<path d="${pathD}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;

    // Points with tooltips
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      svg += `<circle cx="${p.x}" cy="${p.y}" r="4" fill="${s.color}" stroke="var(--surface)" stroke-width="2">`;
      svg += `<title>${escapeXml(s.name)} (${escapeXml(labels[i])}): ${formatReportValue(p.value, currency)}</title>`;
      svg += `</circle>`;
    }
  }

  // X-axis labels
  for (let i = 0; i < labels.length; i++) {
    const x = padding.left + (chartWidth / (labels.length - 1 || 1)) * i;
    svg += `<text x="${x}" y="${height - padding.bottom + 20}" text-anchor="middle" fill="var(--muted)" font-size="11">${escapeXml(labels[i])}</text>`;
  }

  // Legend
  let legendX = padding.left;
  for (const s of series) {
    svg += `<rect x="${legendX}" y="${height - 15}" width="12" height="12" fill="${s.color}" rx="2"/>`;
    svg += `<text x="${legendX + 16}" y="${height - 5}" fill="var(--muted)" font-size="11">${escapeXml(s.name)}</text>`;
    legendX += s.name.length * 7 + 40;
  }

  svg += `</svg>`;
  return svg;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function formatAxisValue(value, currency) {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  let str;
  if (abs >= 1000000) str = (value / 1000000).toFixed(1) + "M";
  else if (abs >= 1000) str = (value / 1000).toFixed(1) + "K";
  else str = value.toFixed(0);
  return str;
}

function formatReportValue(value, currency) {
  if (!Number.isFinite(value)) return "—";
  const sym = currency?.CURRENCY_SYMBOL || currency?.CURRENCYNAME || "";
  const formatted = value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sym ? `${sym} ${formatted}` : formatted;
}

function escapeXml(str) {
  return String(str ?? "").replace(/[<>&"']/g, c => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;"
  })[c]);
}

function truncate(str, maxLen) {
  const s = String(str ?? "");
  return s.length > maxLen ? s.slice(0, maxLen - 1) + "…" : s;
}

export {
  renderGroupedBarChart,
  renderHorizontalBarChart,
  renderDonutChart,
  renderLineChart
};