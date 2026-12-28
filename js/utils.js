export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function money(n) {
  return '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

export function num(n, digits = 0) {
  return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });
}

export function toDateInputValue(dateStr) {
  if (!dateStr) return '';
  const str = String(dateStr).trim();
  const isoMatch = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

export function isExpired(dateStr) {
  const ymd = toDateInputValue(dateStr);
  if (!ymd) return true;
  return new Date(`${ymd}T23:59:59`) < new Date();
}

export function isExpiringSoon(dateStr, days = 45) {
  const ymd = toDateInputValue(dateStr);
  if (!ymd) return false;
  const target = new Date(`${ymd}T23:59:59`);
  const now = new Date();
  const cutoff = new Date(now.getTime() + days * 86400000);
  return target >= now && target <= cutoff;
}

export function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatDateTime(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

export function badge(status) {
  const s = String(status ?? '');
  let cls = 'info';
  if (['Available', 'Completed', 'Closed', 'Allowed', 'Active', 'Commendation', 'Training'].includes(s)) cls = 'good';
  else if (['In Shop', 'In Progress', 'Draft', 'Scheduled', 'Off Duty', 'Expiring Soon', 'Medium', 'Inspection'].includes(s)) cls = 'warn';
  else if (['Cancelled', 'Suspended', 'Retired', 'Expired', 'Restricted', 'Inactive', 'Critical', 'High', 'Violation', 'Incident'].includes(s)) cls = 'bad';
  return `<span class="badge ${cls}">${esc(s)}</span>`;
}

let toastTimer = null;
export function notify(message, type = 'good') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = String(message);
  if (type === 'error' || type === false) {
    el.style.background = '#511d2b';
    el.style.color = '#ffd8dd';
    el.style.borderColor = '#ff6b7a66';
  } else if (type === 'warn') {
    el.style.background = '#47360a';
    el.style.color = '#ffe599';
    el.style.borderColor = '#ffc85766';
  } else {
    el.style.background = '#0c473c';
    el.style.color = '#9ff5dc';
    el.style.borderColor = '#19e6af55';
  }
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
}

export function setLoading(isLoading) {
  const bar = document.getElementById('loadingBar');
  if (bar) bar.classList.toggle('hidden', !isLoading);
}

export function openModal(title, bodyHtml, options = {}) {
  const modal = document.getElementById('modal');
  const narrowCls = options.narrow ? ' narrow' : '';
  modal.innerHTML = `
    <div class="modal-box${narrowCls}">
      <div class="modal-head">
        <h2>${esc(title)}</h2>
        <button type="button" class="close" id="modalCloseBtn" aria-label="Close modal">×</button>
      </div>
      <div id="modalBody">${bodyHtml}</div>
    </div>`;
  modal.classList.remove('hidden');
  const closeFn = () => closeModal();
  document.getElementById('modalCloseBtn')?.addEventListener('click', closeFn);
  modal.onclick = (e) => {
    if (e.target === modal) closeModal();
  };
  return modal;
}

export function closeModal() {
  const modal = document.getElementById('modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.innerHTML = '';
}

export function confirmDialog({ title, message, confirmText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const modal = openModal(
      title,
      `
      <p class="muted" style="margin-top:0">${esc(message)}</p>
      <div class="form-actions">
        <button type="button" class="secondary" id="confirmCancelBtn">Cancel</button>
        <button type="button" class="${danger ? 'danger-btn' : 'primary'}" id="confirmOkBtn">${esc(confirmText)}</button>
      </div>`,
      { narrow: true },
    );

    const finish = (val) => {
      closeModal();
      resolve(val);
    };
    document.getElementById('confirmCancelBtn')?.addEventListener('click', () => finish(false));
    document.getElementById('confirmOkBtn')?.addEventListener('click', () => finish(true));
    document.getElementById('modalCloseBtn')?.addEventListener('click', () => finish(false));
    modal.onclick = (e) => {
      if (e.target === modal) finish(false);
    };
  });
}

export function downloadCSV(filename, rows) {
  const csv = rows
    .map((r) => r.map((cell) => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(','))
    .join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(filename, blob);
}

export function downloadExcelXml(filename, sheetName, headers, rows) {
  const escapeXml = (v) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const headerXml = headers.map((h) => `<Cell><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`).join('');
  const rowsXml = rows
    .map(
      (r) =>
        '<Row>' +
        r
          .map((cell) => {
            const isNum = typeof cell === 'number' && Number.isFinite(cell);
            return `<Cell><Data ss:Type="${isNum ? 'Number' : 'String'}">${escapeXml(cell)}</Data></Cell>`;
          })
          .join('') +
        '</Row>',
    )
    .join('');

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="${escapeXml(sheetName)}">
  <Table>
   <Row>${headerXml}</Row>
   ${rowsXml}
  </Table>
 </Worksheet>
</Workbook>`;
  const blob = new Blob([xml], { type: 'application/vnd.ms-excel' });
  triggerDownload(filename, blob);
}

function triggerDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

export function setBusyButton(btn, busy, busyLabel = 'Working...') {
  if (!btn) return;
  if (busy) {
    btn.dataset.origText = btn.textContent;
    btn.textContent = busyLabel;
    btn.disabled = true;
  } else {
    btn.textContent = btn.dataset.origText || btn.textContent;
    btn.disabled = false;
  }
}
