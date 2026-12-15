import { getSupabase } from '../supabaseClient.js';
import { renderDoughnutChart, renderHorizontalBarChart, renderMonthlyFinancialChart } from '../charts.js';
import { badge, downloadCSV, downloadExcelXml, esc, money, notify, num, todayISO } from '../utils.js';

function defaultStartDate() {
  const d = new Date();
  d.setDate(d.getDate() - 180);
  return d.toISOString().slice(0, 10);
}

let startDate = defaultStartDate();
let endDate = todayISO();
let selectedVehicleId = '';

export async function renderReports(ctx) {
  const sb = getSupabase();

  const [vehRes, dashRes, repRes] = await Promise.all([
    sb.from('vehicles').select('id, registration_number, model').order('registration_number'),
    sb.rpc('get_dashboard_summary'),
    sb.rpc('get_analytics_report', {
      p_start_date: startDate || null,
      p_end_date: endDate || null,
      p_vehicle_id: selectedVehicleId || null,
    }),
  ]);

  if (vehRes.error) throw vehRes.error;
  if (repRes.error) throw repRes.error;

  const vehiclesList = vehRes.data || [];
  const dash = dashRes.data || {};
  const report = repRes.data || {};
  const s = report.summary || {};
  const perVehicle = report.vehicles || [];
  const monthly = report.monthly || [];
  const drivers = report.drivers || [];

  const avgRoi =
    perVehicle.length > 0
      ? perVehicle.reduce((acc, v) => {
          const totalCost = Number(v.fuel_cost || 0) + Number(v.maintenance_cost || 0) + Number(v.other_cost || 0);
          const acq = Number(v.acquisition_cost || 0);
          return acc + (acq > 0 ? ((Number(v.revenue || 0) - totalCost) / acq) * 100 : 0);
        }, 0) / perVehicle.length
      : 0;

  const html = `
    <section class="panel" style="margin-bottom:18px;padding:14px 18px">
      <div class="toolbar" style="margin-bottom:0">
        <div class="field small">
          <label for="repStart">From Date</label>
          <input id="repStart" type="date" value="${esc(startDate)}">
        </div>
        <div class="field small">
          <label for="repEnd">To Date</label>
          <input id="repEnd" type="date" value="${esc(endDate)}">
        </div>
        <div class="field">
          <label for="repVehicle">Vehicle Scope</label>
          <select id="repVehicle">
            <option value="">Entire Fleet</option>
            ${vehiclesList.map((v) => `<option value="${v.id}" ${selectedVehicleId === v.id ? 'selected' : ''}>${esc(v.registration_number)} · ${esc(v.model)}</option>`).join('')}
          </select>
        </div>
        <button type="button" class="primary" id="repApplyBtn">Apply Filters</button>
        <button type="button" class="secondary" id="repCsvBtn">Export CSV</button>
        <button type="button" class="secondary" id="repExcelBtn">Export Excel (.xls)</button>
      </div>
    </section>

    <section class="grid kpis">
      <div class="card"><div class="kpi-label">Fleet Utilization</div><div class="kpi">${dash.fleet_utilization_pct ?? 0}%</div><div class="kpi-sub">${s.completed_trips ?? 0} completed trips</div></div>
      <div class="card"><div class="kpi-label">Fuel Efficiency</div><div class="kpi">${Number(s.avg_fuel_efficiency_km_per_l || 0).toFixed(1)} km/L</div><div class="kpi-sub">${num(s.total_distance_km)} km / ${num(s.total_litres, 1)} L</div></div>
      <div class="card"><div class="kpi-label">Maintenance Expenditure</div><div class="kpi">${money(s.total_maintenance_cost)}</div><div class="kpi-sub">Service &amp; repairs</div></div>
      <div class="card"><div class="kpi-label">Total Operating Cost</div><div class="kpi">${money(s.total_operational_cost)}</div><div class="kpi-sub">Fuel + Maint + Other</div></div>
      <div class="card"><div class="kpi-label">Trip Revenue</div><div class="kpi">${money(s.total_revenue)}</div><div class="kpi-sub">Average ROI: ${avgRoi.toFixed(1)}%</div></div>
    </section>

    <section class="grid two">
      <div class="panel">
        <h2>Monthly Revenue vs Operational Expenses</h2>
        <div class="chart-box tall">
          <canvas id="repMonthlyChart"></canvas>
        </div>
      </div>
      <div class="panel">
        <h2>Cost Composition Breakdown</h2>
        <div class="chart-box tall">
          <canvas id="repCostChart"></canvas>
        </div>
      </div>
    </section>

    <section class="grid two">
      <div class="panel">
        <h2>Vehicle Distance Performance (km)</h2>
        <div class="chart-box">
          <canvas id="repDistanceChart"></canvas>
        </div>
      </div>
      <div class="panel">
        <h2>Driver Performance &amp; Safety</h2>
        <div class="table-wrap">
          <table class="table" style="min-width:460px">
            <thead><tr><th>Driver</th><th>Completed Trips</th><th>Distance</th><th>Safety Score</th><th>Status</th></tr></thead>
            <tbody>
              ${drivers.map((d) => `
                <tr>
                  <td><b>${esc(d.full_name)}</b></td>
                  <td>${d.completed_trips}</td>
                  <td>${num(d.distance_km)} km</td>
                  <td><b>${Number(d.safety_score).toFixed(1)}%</b></td>
                  <td>${badge(d.status)}</td>
                </tr>
              `).join('') || '<tr><td colspan="5" class="empty">No driver performance data.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Vehicle Efficiency &amp; ROI Ledger</h2>
        <span class="muted small-text">${esc(startDate)} to ${esc(endDate)}</span>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Vehicle</th>
              <th>Distance</th>
              <th>Fuel (L)</th>
              <th>Fuel Efficiency</th>
              <th>Fuel Cost</th>
              <th>Maintenance</th>
              <th>Other Exp.</th>
              <th>Revenue</th>
              <th>ROI</th>
            </tr>
          </thead>
          <tbody>
            ${perVehicle.map((v) => {
              const cost = Number(v.fuel_cost || 0) + Number(v.maintenance_cost || 0) + Number(v.other_cost || 0);
              const eff = Number(v.fuel_litres) > 0 ? (Number(v.distance_km) / Number(v.fuel_litres)).toFixed(1) : '0.0';
              const roi = Number(v.acquisition_cost) > 0 ? (((Number(v.revenue || 0) - cost) / Number(v.acquisition_cost)) * 100).toFixed(1) : '0.0';
              return `
                <tr>
                  <td><b>${esc(v.registration_number)}</b><br><small class="muted">${esc(v.model)}</small></td>
                  <td>${num(v.distance_km)} km</td>
                  <td>${num(v.fuel_litres, 1)} L</td>
                  <td>${eff} km/L</td>
                  <td>${money(v.fuel_cost)}</td>
                  <td>${money(v.maintenance_cost)}</td>
                  <td>${money(v.other_cost)}</td>
                  <td>${money(v.revenue)}</td>
                  <td><b>${roi}%</b></td>
                </tr>`;
            }).join('') || '<tr><td colspan="9" class="empty">No vehicle metrics in selected period.</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;

  return {
    html,
    mount() {
      renderMonthlyFinancialChart('repMonthlyChart', monthly);
      renderDoughnutChart(
        'repCostChart',
        ['Fuel', 'Maintenance', 'Other Expenses'],
        [Number(s.total_fuel_cost || 0), Number(s.total_maintenance_cost || 0), Number(s.total_other_expenses || 0)],
        ['#5da9ff', '#ffc857', '#ff6b7a'],
      );
      renderHorizontalBarChart(
        'repDistanceChart',
        perVehicle.map((v) => v.registration_number),
        perVehicle.map((v) => Number(v.distance_km || 0)),
        'Distance (km)',
        '#19e6af',
      );

      document.getElementById('repApplyBtn')?.addEventListener('click', () => {
        startDate = document.getElementById('repStart').value;
        endDate = document.getElementById('repEnd').value;
        selectedVehicleId = document.getElementById('repVehicle').value;
        ctx.reload();
      });

      const buildExportRows = () => {
        const headers = ['Vehicle', 'Model', 'Distance (km)', 'Fuel (L)', 'Efficiency (km/L)', 'Fuel Cost (INR)', 'Maintenance Cost (INR)', 'Other Expenses (INR)', 'Revenue (INR)', 'ROI (%)'];
        const rows = perVehicle.map((v) => {
          const cost = Number(v.fuel_cost || 0) + Number(v.maintenance_cost || 0) + Number(v.other_cost || 0);
          const eff = Number(v.fuel_litres) > 0 ? Number((Number(v.distance_km) / Number(v.fuel_litres)).toFixed(2)) : 0;
          const roi = Number(v.acquisition_cost) > 0 ? Number((((Number(v.revenue || 0) - cost) / Number(v.acquisition_cost)) * 100).toFixed(2)) : 0;
          return [
            v.registration_number,
            v.model,
            Number(v.distance_km || 0),
            Number(v.fuel_litres || 0),
            eff,
            Number(v.fuel_cost || 0),
            Number(v.maintenance_cost || 0),
            Number(v.other_cost || 0),
            Number(v.revenue || 0),
            roi,
          ];
        });
        return { headers, rows };
      };

      document.getElementById('repCsvBtn')?.addEventListener('click', () => {
        const { headers, rows } = buildExportRows();
        downloadCSV(`transitops-analytics-${startDate}-to-${endDate}.csv`, [headers, ...rows]);
        notify('CSV analytics report exported.');
      });

      document.getElementById('repExcelBtn')?.addEventListener('click', () => {
        const { headers, rows } = buildExportRows();
        downloadExcelXml(`transitops-analytics-${startDate}-to-${endDate}.xls`, 'TransitOps Analytics', headers, rows);
        notify('Excel-compatible report (.xls) exported.');
      });
    },
  };
}
