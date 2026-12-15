import { getSupabase } from '../supabaseClient.js';
import { PERMS } from '../permissions.js';
import { badge, esc, formatDateTime, notify } from '../utils.js';
import { renderDoughnutChart } from '../charts.js';
import { createFleetMap, destroyMap } from '../map.js';

let regionFilter = '';
let typeFilter = '';
let mapCtrl = null;

export async function renderDashboard(ctx) {
  const sb = getSupabase();
  const canTelemetry = PERMS.viewTelemetry(ctx.role);

  const [summaryRes, vehiclesRes, logsRes, locsRes] = await Promise.all([
    sb.rpc('get_dashboard_summary', { p_region: regionFilter || null, p_vehicle_type: typeFilter || null }),
    sb.from('vehicles').select('id, registration_number, model, vehicle_type, region, status').order('registration_number'),
    sb.from('activity_logs').select('id, action, entity_type, summary, actor_role, created_at').order('created_at', { ascending: false }).limit(8),
    canTelemetry
      ? sb.from('vehicle_locations').select('id, vehicle_id, latitude, longitude, speed_kmh, location_label, is_simulated, recorded_at').order('recorded_at', { ascending: false }).limit(100)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (summaryRes.error) throw summaryRes.error;
  if (vehiclesRes.error) throw vehiclesRes.error;

  const s = summaryRes.data || {};
  const vehicles = vehiclesRes.data || [];
  const regions = [...new Set(vehicles.map((v) => v.region).filter(Boolean))].sort();
  const logs = logsRes.data || [];

  const filteredVehicles = vehicles.filter(
    (v) => (!regionFilter || v.region === regionFilter) && (!typeFilter || v.vehicle_type === typeFilter),
  );

  const latestByVehicle = new Map();
  for (const loc of locsRes.data || []) {
    if (!latestByVehicle.has(loc.vehicle_id)) {
      latestByVehicle.set(loc.vehicle_id, loc);
    }
  }

  const mapPanelHtml = canTelemetry
    ? `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Fleet Live Operations Map</h2>
            <small class="muted">Vehicle positions &amp; telemetry status</small>
          </div>
          <div class="actions">
            <select id="dashMapVehicleJump" style="background:#0b1424;color:#eef6ff;border:1px solid #263650;border-radius:8px;padding:6px 10px;">
              <option value="">Locate vehicle...</option>
              ${filteredVehicles.map((v) => `<option value="${v.id}">${esc(v.registration_number)} (${esc(v.status)})</option>`).join('')}
            </select>
            <button type="button" id="dashMapFitBtn">Fit all</button>
          </div>
        </div>
        <div id="dashboardMap" class="map-box"></div>
        <div class="map-meta">
          <span><span class="badge warn">Simulated GPS Mode</span> Live hardware telematics inactive — positions reflect recorded simulation checkpoints.</span>
          <span>Tiles: &copy; OpenStreetMap</span>
        </div>
      </div>`
    : `
      <div class="panel">
        <h2>Fleet Summary by Region</h2>
        <div class="list">
          ${regions.map((r) => {
            const count = vehicles.filter((v) => v.region === r).length;
            const avail = vehicles.filter((v) => v.region === r && v.status === 'Available').length;
            return `<div class="list-item"><div class="split"><b>${esc(r)}</b><span>${count} vehicles</span></div><small>${avail} available for dispatch</small></div>`;
          }).join('') || '<div class="empty">No vehicles registered yet.</div>'}
        </div>
      </div>`;

  const html = `
    <section class="panel" style="margin-bottom:18px;padding:14px 18px;">
      <div class="toolbar" style="margin-bottom:0">
        <div class="field small">
          <label for="dashRegionFilter">Filter by Region</label>
          <select id="dashRegionFilter">
            <option value="">All Regions</option>
            ${regions.map((r) => `<option value="${esc(r)}" ${regionFilter === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
          </select>
        </div>
        <div class="field small">
          <label for="dashTypeFilter">Filter by Vehicle Type</label>
          <select id="dashTypeFilter">
            <option value="">All Types</option>
            ${['Bus', 'Truck', 'Van', 'Mini Truck', 'Trailer'].map((t) => `<option ${typeFilter === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>
        <button type="button" class="secondary" id="dashRefreshBtn">Refresh Live Data</button>
      </div>
    </section>

    <section class="grid kpis">
      <div class="card"><div class="kpi-label">Total Vehicles</div><div class="kpi">${s.total_vehicles ?? 0}</div><div class="kpi-sub">${s.retired_vehicles ?? 0} retired</div></div>
      <div class="card"><div class="kpi-label">Available Vehicles</div><div class="kpi">${s.available_vehicles ?? 0}</div><div class="kpi-sub">Ready for dispatch</div></div>
      <div class="card"><div class="kpi-label">Vehicles On Trip</div><div class="kpi">${s.on_trip_vehicles ?? 0}</div><div class="kpi-sub">${s.fleet_utilization_pct ?? 0}% active utilization</div></div>
      <div class="card"><div class="kpi-label">Under Maintenance</div><div class="kpi">${s.in_shop_vehicles ?? 0}</div><div class="kpi-sub">Locked from dispatch</div></div>
      <div class="card"><div class="kpi-label">Total Drivers</div><div class="kpi">${s.total_drivers ?? 0}</div><div class="kpi-sub">${s.expired_licenses ?? 0} expired licenses</div></div>
      <div class="card"><div class="kpi-label">Available Drivers</div><div class="kpi">${s.available_drivers ?? 0}</div><div class="kpi-sub">${s.on_trip_drivers ?? 0} on duty</div></div>
      <div class="card"><div class="kpi-label">Active Trips</div><div class="kpi">${s.active_trips ?? 0}</div><div class="kpi-sub">${s.draft_trips ?? 0} scheduled drafts</div></div>
      <div class="card"><div class="kpi-label">Completed Trips</div><div class="kpi">${s.completed_trips ?? 0}</div><div class="kpi-sub">${s.cancelled_trips ?? 0} cancelled</div></div>
    </section>

    <section class="grid two">
      <div class="panel">
        <div class="panel-head">
          <h2>Fleet Status Distribution</h2>
          <span class="badge info">${s.fleet_utilization_pct ?? 0}% Utilization</span>
        </div>
        <div class="chart-box">
          <canvas id="dashStatusChart"></canvas>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h2>Recent Activity Feed</h2>
          <span class="muted small-text">Live audit trail</span>
        </div>
        <div class="list">
          ${logs.map((l) => `
            <div class="list-item">
              <div class="split">
                <b>${esc(l.action.replaceAll('_', ' '))}</b>
                ${badge(l.actor_role || 'System')}
              </div>
              <small>${esc(l.summary)}</small>
              <small>${esc(formatDateTime(l.created_at))}</small>
            </div>
          `).join('') || '<div class="empty">No recent activity logged.</div>'}
        </div>
      </div>
    </section>

    <section class="grid" style="grid-template-columns:1fr">
      ${mapPanelHtml}
    </section>
  `;

  return {
    html,
    mount() {
      renderDoughnutChart(
        'dashStatusChart',
        ['Available', 'On Trip', 'In Shop', 'Retired'],
        [s.available_vehicles ?? 0, s.on_trip_vehicles ?? 0, s.in_shop_vehicles ?? 0, s.retired_vehicles ?? 0],
        ['#19e6af', '#5da9ff', '#ffc857', '#ff6b7a'],
      );

      if (canTelemetry) {
        mapCtrl = createFleetMap('dashboardMap');
        mapCtrl?.renderVehicles(filteredVehicles, latestByVehicle);

        document.getElementById('dashMapVehicleJump')?.addEventListener('change', (e) => {
          const id = e.target.value;
          if (!id) return;
          if (!mapCtrl?.focusVehicle(id)) {
            notify('No simulated GPS position recorded yet for this vehicle.', 'warn');
          }
        });
        document.getElementById('dashMapFitBtn')?.addEventListener('click', () => mapCtrl?.fitAll());
      }

      document.getElementById('dashRegionFilter')?.addEventListener('change', (e) => {
        regionFilter = e.target.value;
        ctx.reload();
      });
      document.getElementById('dashTypeFilter')?.addEventListener('change', (e) => {
        typeFilter = e.target.value;
        ctx.reload();
      });
      document.getElementById('dashRefreshBtn')?.addEventListener('click', () => ctx.reload());
    },
    unmount() {
      destroyMap('dashboardMap');
      mapCtrl = null;
    },
  };
}
