import { getSupabase } from '../supabaseClient.js';
import { PERMS } from '../permissions.js';
import { badge, closeModal, esc, formatDate, money, notify, openModal, setBusyButton, todayISO } from '../utils.js';

let maintFilter = 'all';

export async function renderMaintenance(ctx) {
  const sb = getSupabase();
  const canManage = PERMS.manageMaintenance(ctx.role);

  const [vehiclesRes, maintRes] = await Promise.all([
    sb.from('vehicles').select('id, registration_number, model, status').order('registration_number'),
    sb.from('maintenance_records').select('*, vehicle:vehicles(registration_number, model, status)').order('service_date', { ascending: false }).limit(100),
  ]);

  if (vehiclesRes.error) throw vehiclesRes.error;
  if (maintRes.error) throw maintRes.error;

  const vehicles = vehiclesRes.data || [];
  const records = maintRes.data || [];
  const eligibleVehicles = vehicles.filter((v) => !['Retired', 'On Trip'].includes(v.status));

  const filtered = () => records.filter((m) => maintFilter === 'all' || m.status === maintFilter);

  const renderListHtml = (list) =>
    list
      .map(
        (m) => `
      <div class="list-item">
        <div class="split">
          <div>
            <b>${esc(m.vehicle?.registration_number || 'Unknown')}</b>
            <span class="muted small-text"> · ${esc(m.category)}</span>
          </div>
          ${badge(m.status)}
        </div>
        <small>${esc(m.issue_description)} · Cost: <b>${money(m.cost)}</b> · Service: ${formatDate(m.service_date)}${m.completion_date ? ` · Completed: ${formatDate(m.completion_date)}` : ''}</small>
        ${m.vendor_name ? `<small>Vendor: ${esc(m.vendor_name)}</small>` : ''}
        ${canManage && m.status === 'In Progress' ? `
          <div class="actions" style="margin-top:8px">
            <button type="button" class="accent" data-maint-complete="${m.id}">Complete Maintenance</button>
          </div>` : ''}
      </div>`,
      )
      .join('') || '<div class="empty">No maintenance records found.</div>';

  const openCompleteModal = (m) => {
    openModal(`Complete Maintenance · ${m.vehicle?.registration_number || ''}`, `
      <form id="completeMaintForm" class="form-grid">
        <div class="notice wide">
          Completing this maintenance record will restore the vehicle to <b>Available</b> (unless other repairs are still In Progress).
        </div>
        <div class="field">
          <label for="cmCost">Final Invoice Cost (₹) *</label>
          <input id="cmCost" name="cost" type="number" min="0" step="1" required value="${Number(m.cost || 0)}">
        </div>
        <div class="field">
          <label for="cmDate">Completion Date *</label>
          <input id="cmDate" name="completion_date" type="date" min="${m.service_date}" required value="${todayISO()}">
        </div>
        <div class="field wide">
          <label for="cmNotes">Technician Notes</label>
          <textarea id="cmNotes" name="notes" placeholder="Parts replaced, inspection sign-off...">${esc(m.notes || '')}</textarea>
        </div>
        <div class="form-actions wide">
          <button type="button" class="secondary" id="cmCancelBtn">Cancel</button>
          <button type="submit" class="primary" id="cmSaveBtn">Close &amp; Restore Vehicle</button>
        </div>
      </form>
    `, { narrow: true });

    document.getElementById('cmCancelBtn')?.addEventListener('click', closeModal);
    document.getElementById('completeMaintForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('cmSaveBtn');
      setBusyButton(btn, true, 'Completing...');
      try {
        const fd = Object.fromEntries(new FormData(e.target).entries());
        const { error } = await sb.rpc('complete_maintenance', {
          p_maintenance_id: m.id,
          p_final_cost: Number(fd.cost),
          p_completion_date: fd.completion_date,
          p_notes: fd.notes.trim() || null,
        });
        if (error) throw error;
        notify('Maintenance completed and vehicle restored to Available.');
        closeModal();
        ctx.reload();
      } catch (err) {
        notify(err.message || 'Could not complete maintenance.', 'error');
      } finally {
        setBusyButton(btn, false);
      }
    });
  };

  const bindListActions = () => {
    document.querySelectorAll('[data-maint-complete]').forEach((b) => {
      b.onclick = () => {
        const m = records.find((x) => x.id === b.dataset.maintComplete);
        if (m) openCompleteModal(m);
      };
    });
  };

  const formHtml = canManage
    ? `
      <div class="panel">
        <h2>Log Vehicle Maintenance</h2>
        <div class="notice">
          Starting maintenance automatically marks the vehicle <b>In Shop</b> and removes it from Trip Dispatcher selection.
          Vehicles currently <b>On Trip</b> cannot enter maintenance until their trip finishes.
        </div>
        <form id="maintenanceForm" class="form-grid">
          <div class="field">
            <label for="mVehicle">Vehicle *</label>
            <select id="mVehicle" name="vehicle_id" required>
              ${eligibleVehicles.map((v) => `<option value="${v.id}">${esc(v.registration_number)} (${esc(v.status)})</option>`).join('') || '<option value="">No eligible vehicles</option>'}
            </select>
          </div>
          <div class="field">
            <label for="mCategory">Category *</label>
            <select id="mCategory" name="category">
              ${['Preventive', 'Repair', 'Inspection', 'Tire & Brake', 'Engine & Transmission', 'Electrical', 'Bodywork', 'Other'].map((c) => `<option>${c}</option>`).join('')}
            </select>
          </div>
          <div class="field wide">
            <label for="mIssue">Issue / Service Description *</label>
            <input id="mIssue" name="issue_description" required placeholder="e.g. 20,000 km oil change & brake pad check">
          </div>
          <div class="field">
            <label for="mCost">Estimated Cost (₹) *</label>
            <input id="mCost" name="cost" type="number" min="0" step="1" required value="0">
          </div>
          <div class="field">
            <label for="mDate">Service Start Date *</label>
            <input id="mDate" name="service_date" type="date" required value="${todayISO()}">
          </div>
          <div class="field wide">
            <label for="mVendor">Workshop / Vendor</label>
            <input id="mVendor" name="vendor_name" placeholder="Authorized service center">
          </div>
          <div class="form-actions wide">
            <button type="submit" class="primary" id="maintStartBtn">Start Maintenance</button>
          </div>
        </form>
      </div>`
    : `
      <div class="panel">
        <h2>Maintenance Overview (Read-Only)</h2>
        <div class="notice subtle">Your role has read-only access to maintenance costs and service history.</div>
        <div class="grid kpis" style="grid-template-columns:1fr 1fr">
          <div class="card"><div class="kpi-label">Active Repairs</div><div class="kpi">${records.filter((r) => r.status === 'In Progress').length}</div></div>
          <div class="card"><div class="kpi-label">Total Maintenance Spend</div><div class="kpi">${money(records.reduce((s, r) => s + Number(r.cost || 0), 0))}</div></div>
        </div>
      </div>`;

  const html = `
    <section class="grid two">
      ${formHtml}
      <div class="panel">
        <div class="panel-head">
          <h2>Service History</h2>
          <div class="subtabs" style="margin-bottom:0">
            ${['all', 'In Progress', 'Completed'].map((t) => `
              <button type="button" class="subtab ${maintFilter === t ? 'active' : ''}" data-maint-tab="${t}">${t === 'all' ? 'All' : t}</button>
            `).join('')}
          </div>
        </div>
        <div id="maintList" class="list">${renderListHtml(filtered())}</div>
      </div>
    </section>
  `;

  return {
    html,
    mount() {
      document.getElementById('maintenanceForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('maintStartBtn');
        setBusyButton(btn, true, 'Starting...');
        try {
          const fd = Object.fromEntries(new FormData(e.target).entries());
          if (!fd.vehicle_id) throw new Error('Select a valid vehicle.');
          const { error } = await sb.rpc('start_maintenance', {
            p_vehicle_id: fd.vehicle_id,
            p_category: fd.category,
            p_issue_description: fd.issue_description.trim(),
            p_cost: Number(fd.cost),
            p_service_date: fd.service_date,
            p_vendor_name: fd.vendor_name.trim() || null,
          });
          if (error) throw error;
          notify('Maintenance started; vehicle moved to In Shop.');
          ctx.reload();
        } catch (err) {
          notify(err.message || 'Could not start maintenance.', 'error');
        } finally {
          setBusyButton(btn, false);
        }
      });

      document.querySelectorAll('[data-maint-tab]').forEach((tab) => {
        tab.onclick = () => {
          maintFilter = tab.dataset.maintTab;
          document.querySelectorAll('[data-maint-tab]').forEach((b) => b.classList.toggle('active', b === tab));
          document.getElementById('maintList').innerHTML = renderListHtml(filtered());
          bindListActions();
        };
      });

      bindListActions();
    },
  };
}
