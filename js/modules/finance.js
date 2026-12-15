import { getSupabase } from '../supabaseClient.js';
import { PERMS } from '../permissions.js';
import { badge, confirmDialog, esc, formatDate, money, notify, num, setBusyButton, todayISO } from '../utils.js';

let activeTab = 'fuel';

export async function renderFinance(ctx) {
  const sb = getSupabase();
  const canManage = PERMS.manageFinance(ctx.role);

  const [vehRes, tripRes, fuelRes, expRes, maintRes] = await Promise.all([
    sb.from('vehicles').select('id, registration_number, model, fuel_type, odometer_km').order('registration_number'),
    sb.rpc('get_finance_trip_options'),
    sb.from('fuel_records').select('*, vehicle:vehicles(registration_number)').order('fueled_at', { ascending: false }).limit(100),
    sb.from('expense_records').select('*, vehicle:vehicles(registration_number)').order('expense_date', { ascending: false }).limit(100),
    sb.from('maintenance_records').select('vehicle_id, cost, status').neq('status', 'Cancelled'),
  ]);

  if (vehRes.error) throw vehRes.error;
  if (fuelRes.error) throw fuelRes.error;
  if (expRes.error) throw expRes.error;

  const vehicles = vehRes.data || [];
  const trips = tripRes.data || [];
  const fuels = fuelRes.data || [];
  const expenses = expRes.data || [];
  const maints = maintRes.data || [];

  const totalFuel = fuels.reduce((a, f) => a + Number(f.total_cost || 0), 0);
  const totalLitres = fuels.reduce((a, f) => a + Number(f.litres || 0), 0);
  const totalMaint = maints.reduce((a, m) => a + Number(m.cost || 0), 0);
  const totalOther = expenses.reduce((a, e) => a + Number(e.amount || 0), 0);
  const totalDist = trips
    .filter((t) => ['Completed', 'Dispatched'].includes(t.status))
    .reduce((a, t) => a + Number(t.actual_distance_km || t.planned_distance_km || 0), 0);
  const fleetMileage = totalLitres > 0 ? (totalDist / totalLitres).toFixed(2) : '0.00';

  const tripLookup = new Map(trips.map((t) => [t.id, t]));

  const vehicleSummaryHtml = vehicles
    .map((v) => {
      const vf = fuels.filter((x) => x.vehicle_id === v.id);
      const vm = maints.filter((x) => x.vehicle_id === v.id);
      const ve = expenses.filter((x) => x.vehicle_id === v.id);
      const vt = trips.filter((x) => x.vehicle_id === v.id && ['Completed', 'Dispatched'].includes(x.status));

      const fCost = vf.reduce((a, x) => a + Number(x.total_cost || 0), 0);
      const fLitres = vf.reduce((a, x) => a + Number(x.litres || 0), 0);
      const mCost = vm.reduce((a, x) => a + Number(x.cost || 0), 0);
      const oCost = ve.reduce((a, x) => a + Number(x.amount || 0), 0);
      const km = vt.reduce((a, x) => a + Number(x.actual_distance_km || x.planned_distance_km || 0), 0);
      const mileage = fLitres > 0 ? `${(km / fLitres).toFixed(1)} km/L` : '—';

      return `
        <div class="list-item">
          <div class="split">
            <b>${esc(v.registration_number)} <span class="muted small-text">(${esc(v.model)})</span></b>
            <b>${money(fCost + mCost + oCost)}</b>
          </div>
          <small>Fuel: ${money(fCost)} (${num(fLitres, 1)} L) · Maintenance: ${money(mCost)} · Expenses: ${money(oCost)} · Mileage: <b>${mileage}</b></small>
        </div>`;
    })
    .join('') || '<div class="empty">No vehicles registered.</div>';

  const fuelRowsHtml =
    fuels
      .map((f) => {
        const tr = f.trip_id ? tripLookup.get(f.trip_id) : null;
        return `
          <tr>
            <td><b>${esc(f.vehicle?.registration_number || '—')}</b><br><small class="muted">${formatDate(f.fueled_at)}</small></td>
            <td>${badge(f.fuel_type)}</td>
            <td>${num(f.litres, 2)} L × ${money(f.price_per_litre)}</td>
            <td><b>${money(f.total_cost)}</b></td>
            <td>${tr ? `<span class="mono small-text">${esc(tr.trip_code)}</span>` : '<span class="muted">General</span>'}</td>
            <td>${f.odometer_km ? `${num(f.odometer_km)} km` : '—'}</td>
            <td>${canManage ? `<button type="button" class="danger" data-del-fuel="${f.id}">Delete</button>` : ''}</td>
          </tr>`;
      })
      .join('') || '<tr><td colspan="7" class="empty">No fuel logs recorded yet.</td></tr>';

  const expenseRowsHtml =
    expenses
      .map((e) => {
        const tr = e.trip_id ? tripLookup.get(e.trip_id) : null;
        return `
          <tr>
            <td><b>${esc(e.vehicle?.registration_number || '—')}</b><br><small class="muted">${formatDate(e.expense_date)}</small></td>
            <td>${badge(e.category)}</td>
            <td><b>${money(e.amount)}</b></td>
            <td>${tr ? `<span class="mono small-text">${esc(tr.trip_code)}</span>` : '<span class="muted">Fleet</span>'}</td>
            <td>${esc(e.description || '—')}</td>
            <td>${canManage ? `<button type="button" class="danger" data-del-exp="${e.id}">Delete</button>` : ''}</td>
          </tr>`;
      })
      .join('') || '<tr><td colspan="6" class="empty">No operational expenses recorded yet.</td></tr>';

  const html = `
    <section class="grid kpis">
      <div class="card"><div class="kpi-label">Total Fuel Spend</div><div class="kpi">${money(totalFuel)}</div><div class="kpi-sub">${num(totalLitres, 1)} L logged</div></div>
      <div class="card"><div class="kpi-label">Maintenance Spend</div><div class="kpi">${money(totalMaint)}</div><div class="kpi-sub">Active &amp; completed</div></div>
      <div class="card"><div class="kpi-label">Tolls &amp; Allowances</div><div class="kpi">${money(totalOther)}</div><div class="kpi-sub">${expenses.length} entries</div></div>
      <div class="card"><div class="kpi-label">Total Operating Cost</div><div class="kpi">${money(totalFuel + totalMaint + totalOther)}</div><div class="kpi-sub">All categories</div></div>
      <div class="card"><div class="kpi-label">Fleet Avg Mileage</div><div class="kpi">${fleetMileage} km/L</div><div class="kpi-sub">${num(totalDist)} km tracked</div></div>
    </section>

    <section class="grid two">
      <div class="panel">
        <h2>Record Fuel or Operational Expense</h2>
        <div class="subtabs">
          <button type="button" class="subtab ${activeTab === 'fuel' ? 'active' : ''}" data-fin-mode="fuel">⛽ Fuel Entry</button>
          <button type="button" class="subtab ${activeTab === 'expense' ? 'active' : ''}" data-fin-mode="expense">🧾 Operational Expense</button>
        </div>

        <form id="fuelEntryForm" class="form-grid ${activeTab !== 'fuel' ? 'hidden' : ''}">
          <div class="field">
            <label for="fVehicle">Vehicle *</label>
            <select id="fVehicle" name="vehicle_id" required>
              ${vehicles.map((v) => `<option value="${v.id}">${esc(v.registration_number)} (${esc(v.model)})</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="fTrip">Associated Trip (Optional)</label>
            <select id="fTrip" name="trip_id">
              <option value="">General / Unlinked</option>
              ${trips.map((t) => `<option value="${t.id}">${esc(t.trip_code)} · ${esc(t.source)} → ${esc(t.destination)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="fType">Fuel Type *</label>
            <select id="fType" name="fuel_type">
              <option>Diesel</option>
              <option>Petrol</option>
              <option>CNG</option>
              <option>Electric</option>
            </select>
          </div>
          <div class="field">
            <label for="fDate">Refuel Date *</label>
            <input id="fDate" name="fueled_at" type="date" required value="${todayISO()}">
          </div>
          <div class="field">
            <label for="fLitres">Quantity (Litres / Units) *</label>
            <input id="fLitres" name="litres" type="number" min="0.1" step="0.01" required placeholder="40">
          </div>
          <div class="field">
            <label for="fPrice">Price per Litre (₹) *</label>
            <input id="fPrice" name="price_per_litre" type="number" min="0" step="0.01" required value="97.50">
          </div>
          <div class="field">
            <label for="fTotalPreview">Computed Total Cost (₹)</label>
            <input id="fTotalPreview" readonly value="₹0">
          </div>
          <div class="field">
            <label for="fOdo">Odometer at Refuel (km)</label>
            <input id="fOdo" name="odometer_km" type="number" min="0" step="1" placeholder="Optional">
          </div>
          <div class="field wide">
            <label for="fStation">Fuel Station / Notes</label>
            <input id="fStation" name="station_name" placeholder="e.g. HPCL Highway Pump">
          </div>
          <div class="form-actions wide">
            ${canManage ? '<button type="submit" class="primary" id="saveFuelBtn">Save Fuel Log</button>' : ''}
          </div>
        </form>

        <form id="expenseEntryForm" class="form-grid ${activeTab !== 'expense' ? 'hidden' : ''}">
          <div class="field">
            <label for="eVehicle">Vehicle *</label>
            <select id="eVehicle" name="vehicle_id" required>
              ${vehicles.map((v) => `<option value="${v.id}">${esc(v.registration_number)} (${esc(v.model)})</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="eTrip">Associated Trip (Optional)</label>
            <select id="eTrip" name="trip_id">
              <option value="">General / Unlinked</option>
              ${trips.map((t) => `<option value="${t.id}">${esc(t.trip_code)} · ${esc(t.source)} → ${esc(t.destination)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="eCategory">Expense Category *</label>
            <select id="eCategory" name="category">
              <option>Toll</option>
              <option>Driver Allowance</option>
              <option>Parking</option>
              <option>Permit &amp; Tax</option>
              <option>Insurance</option>
              <option>Loading/Unloading</option>
              <option>Other</option>
            </select>
          </div>
          <div class="field">
            <label for="eAmount">Amount (₹) *</label>
            <input id="eAmount" name="amount" type="number" min="1" step="0.01" required placeholder="1200">
          </div>
          <div class="field">
            <label for="eDate">Expense Date *</label>
            <input id="eDate" name="expense_date" type="date" required value="${todayISO()}">
          </div>
          <div class="field">
            <label for="eDesc">Description</label>
            <input id="eDesc" name="description" placeholder="FASTag toll, bata, permit...">
          </div>
          <div class="form-actions wide">
            ${canManage ? '<button type="submit" class="primary" id="saveExpBtn">Save Expense</button>' : ''}
          </div>
        </form>
      </div>

      <div class="panel">
        <h2>Per-Vehicle Cost &amp; Mileage Summary</h2>
        <div class="list">${vehicleSummaryHtml}</div>
      </div>
    </section>

    <section class="panel" style="margin-bottom:18px">
      <div class="panel-head">
        <h2>Fuel Transaction History</h2>
        <span class="muted small-text">${fuels.length} entries</span>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>Vehicle / Date</th><th>Fuel</th><th>Quantity × Rate</th><th>Total Cost</th><th>Trip</th><th>Odometer</th><th></th></tr>
          </thead>
          <tbody>${fuelRowsHtml}</tbody>
        </table>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Operational Expense History</h2>
        <span class="muted small-text">${expenses.length} entries</span>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>Vehicle / Date</th><th>Category</th><th>Amount</th><th>Trip</th><th>Description</th><th></th></tr>
          </thead>
          <tbody>${expenseRowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;

  return {
    html,
    mount() {
      const updateFuelPreview = () => {
        const l = Number(document.getElementById('fLitres')?.value || 0);
        const p = Number(document.getElementById('fPrice')?.value || 0);
        const prev = document.getElementById('fTotalPreview');
        if (prev) prev.value = money(l * p);
      };
      document.getElementById('fLitres')?.addEventListener('input', updateFuelPreview);
      document.getElementById('fPrice')?.addEventListener('input', updateFuelPreview);

      document.querySelectorAll('[data-fin-mode]').forEach((btn) => {
        btn.onclick = () => {
          activeTab = btn.dataset.finMode;
          document.querySelectorAll('[data-fin-mode]').forEach((b) => b.classList.toggle('active', b === btn));
          document.getElementById('fuelEntryForm')?.classList.toggle('hidden', activeTab !== 'fuel');
          document.getElementById('expenseEntryForm')?.classList.toggle('hidden', activeTab !== 'expense');
        };
      });

      document.getElementById('fuelEntryForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('saveFuelBtn');
        setBusyButton(btn, true, 'Saving...');
        try {
          const fd = Object.fromEntries(new FormData(e.target).entries());
          const litres = Number(fd.litres);
          const price = Number(fd.price_per_litre);
          const payload = {
            vehicle_id: fd.vehicle_id,
            trip_id: fd.trip_id || null,
            fuel_type: fd.fuel_type,
            litres,
            price_per_litre: price,
            total_cost: Math.round(litres * price * 100) / 100,
            odometer_km: fd.odometer_km ? Number(fd.odometer_km) : null,
            station_name: fd.station_name.trim() || null,
            fueled_at: fd.fueled_at,
            created_by: ctx.user.id,
          };
          const { data: ins, error } = await sb.from('fuel_records').insert(payload).select().single();
          if (error) throw error;
          await sb.rpc('log_activity', {
            p_action: 'FUEL_LOGGED',
            p_entity_type: 'fuel',
            p_entity_id: ins.id,
            p_summary: `Logged ${litres} L ${payload.fuel_type} (${money(payload.total_cost)})`,
          });
          notify('Fuel entry saved.');
          ctx.reload();
        } catch (err) {
          notify(err.message || 'Could not save fuel log.', 'error');
        } finally {
          setBusyButton(btn, false);
        }
      });

      document.getElementById('expenseEntryForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('saveExpBtn');
        setBusyButton(btn, true, 'Saving...');
        try {
          const fd = Object.fromEntries(new FormData(e.target).entries());
          const payload = {
            vehicle_id: fd.vehicle_id,
            trip_id: fd.trip_id || null,
            category: fd.category,
            amount: Number(fd.amount),
            expense_date: fd.expense_date,
            description: fd.description.trim() || null,
            created_by: ctx.user.id,
          };
          const { data: ins, error } = await sb.from('expense_records').insert(payload).select().single();
          if (error) throw error;
          await sb.rpc('log_activity', {
            p_action: 'EXPENSE_LOGGED',
            p_entity_type: 'expense',
            p_entity_id: ins.id,
            p_summary: `Recorded ${payload.category} expense (${money(payload.amount)})`,
          });
          notify('Operational expense saved.');
          ctx.reload();
        } catch (err) {
          notify(err.message || 'Could not save expense.', 'error');
        } finally {
          setBusyButton(btn, false);
        }
      });

      document.querySelectorAll('[data-del-fuel]').forEach((b) => {
        b.onclick = async () => {
          const ok = await confirmDialog({ title: 'Delete Fuel Record', message: 'Remove this fuel log permanently?', confirmText: 'Delete', danger: true });
          if (!ok) return;
          const { error } = await sb.from('fuel_records').delete().eq('id', b.dataset.delFuel);
          if (error) return notify(error.message, 'error');
          notify('Fuel record deleted.');
          ctx.reload();
        };
      });

      document.querySelectorAll('[data-del-exp]').forEach((b) => {
        b.onclick = async () => {
          const ok = await confirmDialog({ title: 'Delete Expense Record', message: 'Remove this expense record permanently?', confirmText: 'Delete', danger: true });
          if (!ok) return;
          const { error } = await sb.from('expense_records').delete().eq('id', b.dataset.delExp);
          if (error) return notify(error.message, 'error');
          notify('Expense record deleted.');
          ctx.reload();
        };
      });
    },
  };
}
