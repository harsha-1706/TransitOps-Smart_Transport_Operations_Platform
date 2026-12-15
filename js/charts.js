const chartInstances = new Map();

export function destroyChart(canvasId) {
  const existing = chartInstances.get(canvasId);
  if (existing) {
    existing.destroy();
    chartInstances.delete(canvasId);
  }
}

export function destroyAllCharts() {
  for (const chart of chartInstances.values()) {
    chart.destroy();
  }
  chartInstances.clear();
}

function baseTooltip() {
  return {
    backgroundColor: '#0b1424',
    titleColor: '#eef6ff',
    bodyColor: '#cbd8e8',
    borderColor: '#263650',
    borderWidth: 1,
    padding: 10,
  };
}

export function renderDoughnutChart(canvasId, labels, data, colors) {
  destroyChart(canvasId);
  const canvas = document.getElementById(canvasId);
  if (!canvas || !window.Chart) return null;

  const chart = new window.Chart(canvas, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          data,
          backgroundColor: colors,
          borderColor: '#111c2e',
          borderWidth: 2,
          hoverOffset: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '64%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: '#cbd8e8', boxWidth: 12, padding: 14, font: { size: 12 } },
        },
        tooltip: baseTooltip(),
      },
    },
  });
  chartInstances.set(canvasId, chart);
  return chart;
}

export function renderMonthlyFinancialChart(canvasId, monthlyRows) {
  destroyChart(canvasId);
  const canvas = document.getElementById(canvasId);
  if (!canvas || !window.Chart) return null;

  const labels = monthlyRows.map((m) => m.month_key);
  const chart = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Revenue (₹)',
          data: monthlyRows.map((m) => Number(m.revenue || 0)),
          backgroundColor: '#19e6afcc',
          borderRadius: 6,
        },
        {
          label: 'Fuel (₹)',
          data: monthlyRows.map((m) => Number(m.fuel_cost || 0)),
          backgroundColor: '#5da9ffcc',
          borderRadius: 6,
        },
        {
          label: 'Maintenance (₹)',
          data: monthlyRows.map((m) => Number(m.maintenance_cost || 0)),
          backgroundColor: '#ffc857cc',
          borderRadius: 6,
        },
        {
          label: 'Other Expenses (₹)',
          data: monthlyRows.map((m) => Number(m.other_cost || 0)),
          backgroundColor: '#ff6b7acc',
          borderRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: {
          ticks: { color: '#9aabc1' },
          grid: { color: '#1d2b42' },
        },
        y: {
          ticks: {
            color: '#9aabc1',
            callback: (v) => '₹' + Number(v).toLocaleString('en-IN'),
          },
          grid: { color: '#1d2b42' },
        },
      },
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: '#cbd8e8', boxWidth: 12, padding: 14 },
        },
        tooltip: baseTooltip(),
      },
    },
  });
  chartInstances.set(canvasId, chart);
  return chart;
}

export function renderHorizontalBarChart(canvasId, labels, values, label, color = '#5da9ff') {
  destroyChart(canvasId);
  const canvas = document.getElementById(canvasId);
  if (!canvas || !window.Chart) return null;

  const chart = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label,
          data: values,
          backgroundColor: color,
          borderRadius: 6,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { ticks: { color: '#9aabc1' }, grid: { color: '#1d2b42' } },
        y: { ticks: { color: '#cbd8e8' }, grid: { display: false } },
      },
      plugins: {
        legend: { display: false },
        tooltip: baseTooltip(),
      },
    },
  });
  chartInstances.set(canvasId, chart);
  return chart;
}
