import { getSupabase } from '../supabaseClient.js';
import { PERMS } from '../permissions.js';
import { badge, closeModal, confirmDialog, esc, formatDate, isExpired, isExpiringSoon, notify, openModal, setBusyButton, todayISO } from '../utils.js';

let searchTerm = '';
let statusFilter = '';

export async function renderDrivers(ctx) {
  const sb = getSupabase();
  const canEdit = PERMS.editDrivers(ctx.role);
  const canSafety = PERMS.manageSafety(ctx.role);

  const [{ data: drivers, error }, { data: safetyCounts }] = await Promise.all([
    sb.from('drivers').select('*').order('created_at', { ascending: false }),
    sb.from('driver_safety_records').select('id, driver_id, record_type'),
  ]);

  if (error) throw error;

  const violationsByDriver = new Map();
  for (const r of safetyCounts || []) {
    if (r.record_type === 'Violation' || r.record_type === 'Incident') {
      violationsByDriver.set(r.driver_id, (violationsByDriver.get(r.driver_id) || 0) + 1);
    }
  }

  const filterRows = () => {
    const q = searchTerm.trim().toLowerCase();
    return (drivers || []).filter((d) => {
      const matchQ = !q || `${d.full_name} ${d.license_number} ${d.region}`.toLowerCase().includes(q);
      const matchS = !statusFilter || d.status === statusFilter;
      return matchQ && matchS;
    });
  };

  const renderRowsHtml = (rows) =>
    rows
      .map((d) => {
        const expired = isExpired(d.license_expiry);
        const soon = !expired && isExpiringSoon(d.license_expiry, 45);
        const vCount = violationsByDriver.get(d.id) || 0;
        return `
        <tr>
          <td><b>${esc(d.full_name)}</b><br><small class="muted">${esc(d.license_category)} · ${esc(d.region)}</small></td>
          <td class="mono">${esc(d.license_number)}</td>
          <td>${esc(d.license_expiry)} ${expired ? badge('Expired') : soon ? badge('Expiring Soon') : ''}</td>
          <td>${esc(d.phone)}</td>
          <td><b>${Number(d.safety_score).toFixed(0)}%</b><br><small class="muted">${vCount} violation${vCount === 1 ? '' : 's'}</small></td>
          <td>${badge(d.status)}</td>
          <td>
            <div class="actions">
              <button type="button" data-drv-profile="${d.id}">Safety &amp; Trips</button>
              ${canEdit ? `<button type="button" data-drv-edit="${d.id}">Edit</button>` : ''}
            </div>
          </td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="7" class="empty">No drivers found.</td></tr>';

  const openDriverForm = (d = null) => {
    openModal(d ? `Edit Driver · ${d.full_name}` : 'Register Driver', `
      <form id="driverForm" class="form-grid">
        <div class="field">
          <label for="drvName">Full Name *</label>
          <input id="drvName" name="full_name" required value="${esc(d?.full_name || '')}">
        </div>
        <div class="field">
          <label for="drvLicense">License Number *</label>
          <input id="drvLicense" name="license_number" required placeholder="e.g. TS12345678" value="${esc(d?.license_number || '')}">
        </div>
        <div class="field">
          <label for="drvCat">License Category *</label>
          <select id="drvCat" name="license_category">
            ${['Heavy Vehicle', 'Light Vehicle', 'Passenger Bus', 'Hazardous Cargo'].map((c) => `<option ${d?.license_category === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="drvExpiry">License Expiry Date *</label>
          <input id="drvExpiry" name="license_expiry" type="date" required value="${esc(d?.license_expiry || '')}">
        </div>
        <div class="field">
          <label for="drvPhone">Contact Phone *</label>
          <input id="drvPhone" name="phone" required placeholder="+91 9876543210" value="${esc(d?.phone || '')}">
        </div>
        <div class="field">
          <label for="drvRegion">Base Region *</label>
          <input id="drvRegion" name="region" required value="${esc(d?.region || 'Hyderabad')}">
        </div>
        <div class="field">
          <label for="drvScore">Safety Score (0-100)</label>
          <input id="drvScore" name="safety_score" type="number" min="0" max="100" step="1" required value="${esc(d?.safety_score ?? 95)}">
        </div>
        <div class="field">
          <label for="drvStatus">Availability Status</label>
          <select id="drvStatus" name="status">
            ${['Available', 'On Trip', 'Off Duty', 'Suspended'].map((s) => `<option ${d?.status === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="form-actions wide">
          <button type="button" class="secondary" id="drvCancelBtn">Cancel</button>
          <button type="submit" class="primary" id="drvSaveBtn">${d ? 'Save Driver' : 'Add Driver'}</button>
        </div>
      </form>
    `);

    document.getElementById('drvCancelBtn')?.addEventListener('click', closeModal);
    document.getElementById('driverForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('drvSaveBtn');
      setBusyButton(btn, true, 'Saving...');
      try {
        const fd = Object.fromEntries(new FormData(e.target).entries());
        const payload = {
          full_name: fd.full_name.trim(),
          license_number: fd.license_number.trim().toUpperCase(),
          license_category: fd.license_category,
          license_expiry: fd.license_expiry,
          phone: fd.phone.trim(),
          region: fd.region.trim(),
          safety_score: Number(fd.safety_score),
          status: fd.status,
        };

        if (d) {
          const { error: err } = await sb.from('drivers').update(payload).eq('id', d.id);
          if (err) throw err;
          await sb.rpc('log_activity', {
            p_action: 'DRIVER_UPDATED',
            p_entity_type: 'driver',
            p_entity_id: d.id,
            p_summary: `Updated driver profile for ${payload.full_name}`,
          });
          notify('Driver profile updated.');
        } else {
          payload.created_by = ctx.user.id;
          const { data: created, error: err } = await sb.from('drivers').insert(payload).select().single();
          if (err) throw err;
          await sb.rpc('log_activity', {
            p_action: 'DRIVER_REGISTERED',
            p_entity_type: 'driver',
            p_entity_id: created.id,
            p_summary: `Registered driver ${payload.full_name} (${payload.license_number})`,
          });
          notify('Driver registered successfully.');
        }
        closeModal();
        ctx.reload();
      } catch (err) {
        if (err.code === '23505') {
          notify('A driver with this license number already exists.', 'error');
        } else {
          notify(err.message || 'Could not save driver.', 'error');
        }
      } finally {
        setBusyButton(btn, false);
      }
    });
  };

  const openSafetyProfile = async (d) => {
    openModal(`Safety & Trip Profile · ${d.full_name}`, '<div class="empty">Loading safety logs and trip history...</div>');
    try {
      const [safetyRes, tripsRes] = await Promise.all([
        sb.from('driver_safety_records').select('*').eq('driver_id', d.id).order('occurred_at', { ascending: false }),
        sb.from('trips').select('id, trip_code, source, destination, planned_distance_km, scheduled_date, status, vehicle:vehicles(registration_number)').eq('driver_id', d.id).order('scheduled_date', { ascending: false }).limit(12),
      ]);
      if (safetyRes.error) throw safetyRes.error;
      if (tripsRes.error) throw tripsRes.error;

      const records = safetyRes.data || [];
      const trips = tripsRes.data || [];

      document.getElementById('modalBody').innerHTML = `
        <div class="grid two-equal" style="margin-bottom:14px">
          <div class="list-item">
            <div class="split"><b>${esc(d.full_name)}</b>${badge(d.status)}</div>
            <small>License: <span class="mono">${esc(d.license_number)}</span> (${esc(d.license_category)})</small>
            <small>Expiry: ${esc(d.license_expiry)} ${isExpired(d.license_expiry) ? badge('Expired') : ''}</small>
          </div>
          <div class="list-item">
            <div class="kpi-label">Current Safety Score</div>
            <div class="kpi" style="font-size:28px">${Number(d.safety_score).toFixed(1)}%</div>
            <small>${records.length} safety records logged</small>
          </div>
        </div>

        ${canSafety ? `
          <form id="safetyEventForm" class="panel" style="padding:14px;margin-bottom:14px">
            <h3 style="margin:0 0 10px">Log Safety Record / Violation</h3>
            <div class="form-grid">
              <div class="field">
                <label>Record Type</label>
                <select name="record_type" id="safetyType">
                  <option value="Violation">Violation</option>
                  <option value="Incident">Incident</option>
                  <option value="Inspection">Inspection</option>
                  <option value="Training">Training</option>
                  <option value="Commendation">Commendation</option>
                </select>
              </div>
              <div class="field">
                <label>Severity</label>
                <select name="severity">
                  <option>Low</option>
                  <option selected>Medium</option>
                  <option>High</option>
                  <option>Critical</option>
                </select>
              </div>
              <div class="field">
                <label>Title *</label>
                <input name="title" required placeholder="e.g. Harsh braking or Speed alert">
              </div>
              <div class="field">
                <label>Score Delta (-100 to +100)</label>
                <input name="score_delta" id="safetyDelta" type="number" min="-50" max="50" step="1" value="-5" required>
              </div>
              <div class="field">
                <label>Occurred On</label>
                <input name="occurred_at" type="date" value="${todayISO()}" required>
              </div>
              <div class="field">
                <label>Notes</label>
                <input name="description" placeholder="Details or corrective action">
              </div>
              <div class="form-actions wide">
                <button type="submit" class="primary" id="safetySaveBtn">Record Safety Event</button>
              </div>
            </div>
          </form>
        ` : ''}

        <h3 style="margin:12px 0 8px">Safety &amp; Violation History</h3>
        <div class="list" style="margin-bottom:16px">
          ${records.map((r) => `
            <div class="list-item">
              <div class="split">
                <span>${badge(r.record_type)} <b>${esc(r.title)}</b></span>
                <span>${badge(r.severity)} <b>${Number(r.score_delta) > 0 ? '+' : ''}${r.score_delta}</b></span>
              </div>
              <small>${formatDate(r.occurred_at)}${r.description ? ` · ${esc(r.description)}` : ''}</small>
            </div>
          `).join('') || '<div class="empty" style="padding:14px">No safety records logged for this driver.</div>'}
        </div>

        <h3 style="margin:12px 0 8px">Driver Trip History</h3>
        <div class="list">
          ${trips.map((t) => `
            <div class="list-item">
              <div class="split"><b>${esc(t.trip_code)}: ${esc(t.source)} → ${esc(t.destination)}</b>${badge(t.status)}</div>
              <small>${esc(t.vehicle?.registration_number || '')} · ${t.planned_distance_km} km · ${formatDate(t.scheduled_date)}</small>
            </div>
          `).join('') || '<div class="empty" style="padding:14px">No trips assigned to this driver yet.</div>'}
        </div>
      `;

      document.getElementById('safetyType')?.addEventListener('change', (e) => {
        const delta = document.getElementById('safetyDelta');
        if (!delta) return;
        delta.value = ['Commendation', 'Training'].includes(e.target.value) ? '3' : '-5';
      });

      document.getElementById('safetyEventForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('safetySaveBtn');
        setBusyButton(btn, true, 'Saving...');
        try {
          const fd = Object.fromEntries(new FormData(e.target).entries());
          const { error: rpcErr } = await sb.rpc('record_driver_safety_event', {
            p_driver_id: d.id,
            p_record_type: fd.record_type,
            p_severity: fd.severity,
            p_title: fd.title.trim(),
            p_description: fd.description.trim() || null,
            p_score_delta: Number(fd.score_delta),
            p_occurred_at: fd.occurred_at,
          });
          if (rpcErr) throw rpcErr;
          notify('Safety event recorded and driver score updated.');
          closeModal();
          ctx.reload();
        } catch (err) {
          notify(err.message || 'Failed to record safety event.', 'error');
        } finally {
          setBusyButton(btn, false);
        }
      });
    } catch (err) {
      document.getElementById('modalBody').innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  };

  const bindRowActions = () => {
    document.querySelectorAll('[data-drv-edit]').forEach((b) => {
      b.onclick = () => {
        const d = drivers.find((x) => x.id === b.dataset.drvEdit);
        if (d) openDriverForm(d);
      };
    });
    document.querySelectorAll('[data-drv-profile]').forEach((b) => {
      b.onclick = () => {
        const d = drivers.find((x) => x.id === b.dataset.drvProfile);
        if (d) openSafetyProfile(d);
      };
    });
  };

  const html = `
    <section class="panel">
      <div class="toolbar">
        <div class="field">
          <label for="drvSearch">Search Drivers</label>
          <input id="drvSearch" placeholder="Name, license number, or region" value="${esc(searchTerm)}">
        </div>
        <div class="field small">
          <label for="drvFilterStatus">Status</label>
          <select id="drvFilterStatus">
            <option value="">All statuses</option>
            ${['Available', 'On Trip', 'Off Duty', 'Suspended'].map((s) => `<option ${statusFilter === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        ${canEdit ? '<button type="button" class="primary" id="addDriverBtn">+ Add Driver</button>' : ''}
      </div>

      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Driver</th>
              <th>License</th>
              <th>Expiry</th>
              <th>Contact</th>
              <th>Safety Score</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="driverRows">${renderRowsHtml(filterRows())}</tbody>
        </table>
      </div>
    </section>
  `;

  return {
    html,
    mount() {
      const applyFilter = () => {
        document.getElementById('driverRows').innerHTML = renderRowsHtml(filterRows());
        bindRowActions();
      };
      document.getElementById('drvSearch')?.addEventListener('input', (e) => {
        searchTerm = e.target.value;
        applyFilter();
      });
      document.getElementById('drvFilterStatus')?.addEventListener('change', (e) => {
        statusFilter = e.target.value;
        applyFilter();
      });
      document.getElementById('addDriverBtn')?.addEventListener('click', () => openDriverForm());
      bindRowActions();
    },
  };
}
