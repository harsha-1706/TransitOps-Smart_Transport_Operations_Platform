import { getSupabase } from '../supabaseClient.js';
import { PERMS } from '../permissions.js';
import { findExactHub } from '../geo.js';
import { badge, closeModal, confirmDialog, esc, formatDate, money, notify, num, openModal, setBusyButton } from '../utils.js';

let searchTerm = '';
let typeFilter = '';
let statusFilter = '';

export async function renderVehicles(ctx) {
  const sb = getSupabase();
  const canEdit = PERMS.editVehicles(ctx.role);
  const canDelete = PERMS.deleteVehicles(ctx.role);
  const canTelemetry = PERMS.viewTelemetry(ctx.role);

  const { data: vehicles, error } = await sb
    .from('vehicles')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) throw error;

  const filterRows = () => {
    const q = searchTerm.trim().toLowerCase();
    return (vehicles || []).filter((v) => {
      const matchQ = !q || `${v.registration_number} ${v.model} ${v.region}`.toLowerCase().includes(q);
      const matchType = !typeFilter || v.vehicle_type === typeFilter;
      const matchStatus = !statusFilter || v.status === statusFilter;
      return matchQ && matchType && matchStatus;
    });
  };

  const renderRowsHtml = (rows) =>
    rows
      .map(
        (v) => `
      <tr>
        <td><b>${esc(v.registration_number)}</b><br><small class="muted">${esc(v.region)}</small></td>
        <td>${esc(v.model)}<br><small class="muted">${esc(v.vehicle_type)} · ${esc(v.fuel_type)}</small></td>
        <td>${num(v.capacity_kg)} kg</td>
        <td>${num(v.odometer_km)} km</td>
        <td>${money(v.acquisition_cost)}</td>
        <td>${badge(v.status)}</td>
        <td>
          <div class="actions">
            <button type="button" data-veh-view="${v.id}">View</button>
            ${canEdit ? `<button type="button" data-veh-edit="${v.id}">Edit</button>` : ''}
            ${canEdit && v.status !== 'Retired' ? `<button type="button" class="danger" data-veh-retire="${v.id}">Retire</button>` : ''}
            ${canEdit && v.status === 'Retired' ? `<button type="button" class="accent" data-veh-reactivate="${v.id}">Reactivate</button>` : ''}
            ${canDelete ? `<button type="button" class="danger" data-veh-delete="${v.id}">Delete</button>` : ''}
          </div>
        </td>
      </tr>`,
      )
      .join('') || '<tr><td colspan="7" class="empty">No vehicles match the current filters.</td></tr>';

  const openVehicleForm = (v = null) => {
    openModal(v ? `Edit Vehicle · ${v.registration_number}` : 'Register New Vehicle', `
      <form id="vehicleForm" class="form-grid">
        <div class="field">
          <label for="vehReg">Registration Number *</label>
          <input id="vehReg" name="registration_number" required placeholder="e.g. TS 09 UA 1234" value="${esc(v?.registration_number || '')}">
        </div>
        <div class="field">
          <label for="vehModel">Vehicle Name / Model *</label>
          <input id="vehModel" name="model" required placeholder="e.g. Tata Prima 5530" value="${esc(v?.model || '')}">
        </div>
        <div class="field">
          <label for="vehType">Vehicle Type *</label>
          <select id="vehType" name="vehicle_type">
            ${['Bus', 'Truck', 'Van', 'Mini Truck', 'Trailer'].map((t) => `<option ${v?.vehicle_type === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="vehFuel">Fuel Type</label>
          <select id="vehFuel" name="fuel_type">
            ${['Diesel', 'Petrol', 'CNG', 'Electric', 'Hybrid'].map((f) => `<option ${v?.fuel_type === f ? 'selected' : ''}>${f}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="vehCap">Max Load Capacity (kg) *</label>
          <input id="vehCap" name="capacity_kg" type="number" min="1" step="1" required value="${esc(v?.capacity_kg || 1000)}">
        </div>
        <div class="field">
          <label for="vehOdo">Current Odometer (km) *</label>
          <input id="vehOdo" name="odometer_km" type="number" min="0" step="1" required value="${esc(v?.odometer_km ?? 0)}">
        </div>
        <div class="field">
          <label for="vehAcq">Acquisition Cost (₹) *</label>
          <input id="vehAcq" name="acquisition_cost" type="number" min="0" step="1" required value="${esc(v?.acquisition_cost ?? 0)}">
        </div>
        <div class="field">
          <label for="vehRegion">Operating Region / City *</label>
          <input id="vehRegion" name="region" required value="${esc(v?.region || 'Hyderabad')}">
        </div>
        <div class="field wide">
          <label for="vehNotes">Operational Notes</label>
          <textarea id="vehNotes" name="notes" placeholder="Permit details, body type, special equipment...">${esc(v?.notes || '')}</textarea>
        </div>
        <div class="form-actions wide">
          <button type="button" class="secondary" id="vehCancelBtn">Cancel</button>
          <button type="submit" class="primary" id="vehSaveBtn">${v ? 'Save Changes' : 'Register Vehicle'}</button>
        </div>
      </form>
    `);

    document.getElementById('vehCancelBtn')?.addEventListener('click', closeModal);
    document.getElementById('vehicleForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('vehSaveBtn');
      setBusyButton(saveBtn, true, 'Saving...');
      try {
        const fd = Object.fromEntries(new FormData(e.target).entries());
        const payload = {
          registration_number: fd.registration_number.trim().toUpperCase(),
          model: fd.model.trim(),
          vehicle_type: fd.vehicle_type,
          fuel_type: fd.fuel_type,
          capacity_kg: Number(fd.capacity_kg),
          odometer_km: Number(fd.odometer_km),
          acquisition_cost: Number(fd.acquisition_cost),
          region: fd.region.trim(),
          notes: fd.notes.trim() || null,
        };

        if (v) {
          const { error: upErr } = await sb.from('vehicles').update(payload).eq('id', v.id);
          if (upErr) throw upErr;
          await sb.rpc('log_activity', {
            p_action: 'VEHICLE_UPDATED',
            p_entity_type: 'vehicle',
            p_entity_id: v.id,
            p_summary: `Updated vehicle ${payload.registration_number}`,
          });
          notify('Vehicle updated.');
        } else {
          payload.status = 'Available';
          payload.created_by = ctx.user.id;
          const { data: inserted, error: inErr } = await sb.from('vehicles').insert(payload).select().single();
          if (inErr) throw inErr;

          const hub = findExactHub(payload.region);
          if (hub && canTelemetry) {
            await sb.rpc('record_simulated_location', {
              p_vehicle_id: inserted.id,
              p_latitude: hub.lat,
              p_longitude: hub.lng,
              p_speed_kmh: 0,
              p_label: `${hub.short_name} Base Hub (Simulated)`,
            });
          }

          await sb.rpc('log_activity', {
            p_action: 'VEHICLE_REGISTERED',
            p_entity_type: 'vehicle',
            p_entity_id: inserted.id,
            p_summary: `Registered ${payload.registration_number} (${payload.model})`,
          });
          notify('Vehicle registered successfully.');
        }
        closeModal();
        ctx.reload();
      } catch (err) {
        if (err.code === '23505') {
          notify('A vehicle with this registration number already exists.', 'error');
        } else {
          notify(err.message || 'Could not save vehicle.', 'error');
        }
      } finally {
        setBusyButton(saveBtn, false);
      }
    });
  };

  const openVehicleDetails = async (v) => {
    openModal(`Vehicle Profile · ${v.registration_number}`, '<div class="empty">Loading maintenance &amp; telemetry history...</div>');
    try {
      const canMaint = ctx.role !== 'Dispatcher';
      const [maintRes, locRes] = await Promise.all([
        canMaint
          ? sb.from('maintenance_records').select('*').eq('vehicle_id', v.id).order('service_date', { ascending: false }).limit(10)
          : Promise.resolve({ data: [] }),
        canTelemetry
          ? sb.from('vehicle_locations').select('*').eq('vehicle_id', v.id).order('recorded_at', { ascending: false }).limit(8)
          : Promise.resolve({ data: [] }),
      ]);

      const maints = maintRes.data || [];
      const locs = locRes.data || [];

      document.getElementById('modalBody').innerHTML = `
        <div class="grid two-equal" style="margin-bottom:14px">
          <div class="list-item">
            <div class="split"><b>${esc(v.model)}</b>${badge(v.status)}</div>
            <small>Type: ${esc(v.vehicle_type)} · Fuel: ${esc(v.fuel_type)}</small>
            <small>Region: ${esc(v.region)}</small>
          </div>
          <div class="list-item">
            <div><b>Capacity:</b> ${num(v.capacity_kg)} kg</div>
            <div><b>Odometer:</b> ${num(v.odometer_km)} km</div>
            <div><b>Acquisition:</b> ${money(v.acquisition_cost)}</div>
          </div>
        </div>
        ${v.notes ? `<div class="notice subtle">${esc(v.notes)}</div>` : ''}

        ${canMaint ? `
          <h3 style="margin:14px 0 8px">Maintenance History</h3>
          <div class="list">
            ${maints.map((m) => `
              <div class="list-item">
                <div class="split"><b>${esc(m.category)} — ${esc(m.issue_description)}</b>${badge(m.status)}</div>
                <small>Service: ${formatDate(m.service_date)} · Cost: ${money(m.cost)}${m.completion_date ? ` · Completed: ${formatDate(m.completion_date)}` : ''}</small>
              </div>
            `).join('') || '<div class="empty" style="padding:14px">No maintenance history recorded.</div>'}
          </div>` : ''}

        ${canTelemetry ? `
          <div class="split" style="margin:16px 0 8px">
            <h3 style="margin:0">Simulated GPS Checkpoints</h3>
            <span class="badge warn">Simulated Telemetry</span>
          </div>
          <div class="list">
            ${locs.map((l) => `
              <div class="list-item">
                <div class="split"><b>${esc(l.location_label || 'GPS Ping')}</b><span>${Number(l.speed_kmh)} km/h</span></div>
                <small class="mono">${Number(l.latitude).toFixed(5)}, ${Number(l.longitude).toFixed(5)} · ${new Date(l.recorded_at).toLocaleString('en-IN')}</small>
              </div>
            `).join('') || '<div class="empty" style="padding:14px">No simulated GPS pings recorded.</div>'}
          </div>` : ''}
      `;
    } catch (err) {
      document.getElementById('modalBody').innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  };

  const bindRowActions = () => {
    document.querySelectorAll('[data-veh-view]').forEach((b) => {
      b.onclick = () => {
        const v = vehicles.find((x) => x.id === b.dataset.vehView);
        if (v) openVehicleDetails(v);
      };
    });
    document.querySelectorAll('[data-veh-edit]').forEach((b) => {
      b.onclick = () => {
        const v = vehicles.find((x) => x.id === b.dataset.vehEdit);
        if (v) openVehicleForm(v);
      };
    });
    document.querySelectorAll('[data-veh-retire]').forEach((b) => {
      b.onclick = async () => {
        const v = vehicles.find((x) => x.id === b.dataset.vehRetire);
        if (!v) return;
        if (v.status === 'On Trip' || v.status === 'In Shop') {
          notify(`Cannot retire ${v.registration_number} while ${v.status}. Complete trip or maintenance first.`, 'error');
          return;
        }
        const ok = await confirmDialog({
          title: 'Retire Vehicle',
          message: `Retire ${v.registration_number} (${v.model})? Retired vehicles cannot be dispatched to new trips.`,
          confirmText: 'Retire Vehicle',
          danger: true,
        });
        if (!ok) return;
        const { error: err } = await sb.from('vehicles').update({ status: 'Retired', is_active: false }).eq('id', v.id);
        if (err) return notify(err.message, 'error');
        await sb.rpc('log_activity', { p_action: 'VEHICLE_RETIRED', p_entity_type: 'vehicle', p_entity_id: v.id, p_summary: `Retired vehicle ${v.registration_number}` });
        notify('Vehicle retired.');
        ctx.reload();
      };
    });
    document.querySelectorAll('[data-veh-reactivate]').forEach((b) => {
      b.onclick = async () => {
        const v = vehicles.find((x) => x.id === b.dataset.vehReactivate);
        if (!v) return;
        const { error: err } = await sb.from('vehicles').update({ status: 'Available', is_active: true }).eq('id', v.id);
        if (err) return notify(err.message, 'error');
        await sb.rpc('log_activity', { p_action: 'VEHICLE_REACTIVATED', p_entity_type: 'vehicle', p_entity_id: v.id, p_summary: `Reactivated vehicle ${v.registration_number}` });
        notify('Vehicle restored to Available.');
        ctx.reload();
      };
    });
    document.querySelectorAll('[data-veh-delete]').forEach((b) => {
      b.onclick = async () => {
        const v = vehicles.find((x) => x.id === b.dataset.vehDelete);
        if (!v) return;
        const ok = await confirmDialog({
          title: 'Permanently Delete Vehicle',
          message: `Delete ${v.registration_number}? Vehicles with existing trips, maintenance, or fuel logs cannot be hard-deleted (retire them instead).`,
          confirmText: 'Delete',
          danger: true,
        });
        if (!ok) return;
        const { error: err } = await sb.from('vehicles').delete().eq('id', v.id);
        if (err) {
          notify('Vehicle has linked operational records and cannot be deleted. Use Retire instead.', 'error');
          return;
        }
        notify('Vehicle deleted.');
        ctx.reload();
      };
    });
  };

  const html = `
    <section class="panel">
      <div class="toolbar">
        <div class="field">
          <label for="vehSearch">Search Fleet</label>
          <input id="vehSearch" placeholder="Registration, model, or region" value="${esc(searchTerm)}">
        </div>
        <div class="field small">
          <label for="vehFilterType">Type</label>
          <select id="vehFilterType">
            <option value="">All types</option>
            ${['Bus', 'Truck', 'Van', 'Mini Truck', 'Trailer'].map((t) => `<option ${typeFilter === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>
        <div class="field small">
          <label for="vehFilterStatus">Status</label>
          <select id="vehFilterStatus">
            <option value="">All statuses</option>
            ${['Available', 'On Trip', 'In Shop', 'Retired'].map((s) => `<option ${statusFilter === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        ${canEdit ? '<button type="button" class="primary" id="addVehicleBtn">+ Add Vehicle</button>' : ''}
      </div>

      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Registration</th>
              <th>Model / Type</th>
              <th>Capacity</th>
              <th>Odometer</th>
              <th>Acquisition</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="vehicleRows">${renderRowsHtml(filterRows())}</tbody>
        </table>
      </div>
    </section>
  `;

  return {
    html,
    mount() {
      const applyFilter = () => {
        document.getElementById('vehicleRows').innerHTML = renderRowsHtml(filterRows());
        bindRowActions();
      };
      document.getElementById('vehSearch')?.addEventListener('input', (e) => {
        searchTerm = e.target.value;
        applyFilter();
      });
      document.getElementById('vehFilterType')?.addEventListener('change', (e) => {
        typeFilter = e.target.value;
        applyFilter();
      });
      document.getElementById('vehFilterStatus')?.addEventListener('change', (e) => {
        statusFilter = e.target.value;
        applyFilter();
      });
      document.getElementById('addVehicleBtn')?.addEventListener('click', () => openVehicleForm());
      bindRowActions();
    },
  };
}
