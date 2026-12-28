import { api } from '../apiClient.js';
import { PERMS } from '../permissions.js';
import { badge, closeModal, esc, formatDate, isExpired, isExpiringSoon, notify, openModal, setBusyButton, toDateInputValue, todayISO } from '../utils.js';

let searchTerm = '';
let statusFilter = '';

export async function renderDrivers(ctx) {
  const canEdit = PERMS.editDrivers(ctx.role);
  const canSafety = PERMS.manageSafety(ctx.role);

  const drivers = (await api.get('/drivers')) || [];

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
        const vCount = Number(d.violation_count || 0);
        const expiryDisplay = toDateInputValue(d.license_expiry);
        return `
        <tr>
          <td><b>${esc(d.full_name)}</b><br><small class="muted">${esc(d.license_category)} · ${esc(d.region)}</small></td>
          <td class="mono">${esc(d.license_number)}</td>
          <td>${esc(expiryDisplay)} ${expired ? badge('Expired') : soon ? badge('Expiring Soon') : ''}</td>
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
          <input id="drvExpiry" name="license_expiry" type="date" required value="${esc(toDateInputValue(d?.license_expiry))}">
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
          await api.patch(`/drivers/${d.id}`, payload);
          notify('Driver profile updated.');
        } else {
          await api.post('/drivers', payload);
          notify('Driver registered successfully.');
        }
        closeModal();
        ctx.reload();
      } catch (err) {
        if (err.code === 'UNIQUE_VIOLATION' || err.status === 409) {
          notify(err.message || 'A driver with this license number already exists.', 'error');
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
      const details = await api.get(`/drivers/${d.id}`);
      const records = details?.safety_records || [];
      const trips = details?.trips || [];

      document.getElementById('modalBody').innerHTML = `
        <div class="grid two-equal" style="margin-bottom:14px">
          <div class="list-item">
            <div class="split"><b>${esc(d.full_name)}</b>${badge(d.status)}</div>
            <small>License: <span class="mono">${esc(d.license_number)}</span> (${esc(d.license_category)})</small>
            <small>Expiry: ${esc(toDateInputValue(d.license_expiry))} ${isExpired(d.license_expiry) ? badge('Expired') : ''}</small>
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
              <small>${esc(t.vehicle_registration || t.vehicle?.registration_number || '')} · ${t.planned_distance_km} km · ${formatDate(t.scheduled_date)}</small>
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
          await api.post(`/drivers/${d.id}/safety-records`, {
            record_type: fd.record_type,
            severity: fd.severity,
            title: fd.title.trim(),
            description: fd.description.trim() || null,
            score_delta: Number(fd.score_delta),
            occurred_at: fd.occurred_at,
          });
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
