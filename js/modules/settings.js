import { api } from '../apiClient.js';
import { NAV_ITEMS, PERMS, ROLES, canAccessModule } from '../permissions.js';
import { badge, esc, formatDate, notify, setBusyButton } from '../utils.js';

export async function renderSettings(ctx) {
  const isManager = PERMS.manageUsers(ctx.role);
  const prefs = ctx.profile?.notification_prefs || {
    license_expiry: true,
    maintenance_alerts: true,
    trip_updates: true,
    email_digest: false,
  };

  let managedUsers = [];
  let userLoadError = '';
  if (isManager) {
    try {
      managedUsers = (await api.get('/users')) || [];
    } catch (err) {
      userLoadError = err.message || 'Could not load managed user accounts.';
    }
  }

  const adminUsersSection = isManager
    ? `
      <section class="panel" style="margin-top:18px">
        <div class="panel-head">
          <div>
            <h2>Administrator User &amp; Role Management</h2>
            <small class="muted">Provision accounts and assign RBAC roles securely via Express API &amp; PostgreSQL validation.</small>
          </div>
        </div>
        ${userLoadError ? `<div class="notice warn">User directory notice: ${esc(userLoadError)}</div>` : ''}

        <form id="provisionUserForm" class="form-grid" style="margin-bottom:18px;padding:14px;border:1px solid var(--line);border-radius:12px;background:#0d1728">
          <div class="field">
            <label for="newUserName">Full Name *</label>
            <input id="newUserName" name="full_name" required placeholder="e.g. Ananya Rao">
          </div>
          <div class="field">
            <label for="newUserEmail">Email Address *</label>
            <input id="newUserEmail" name="email" type="email" required placeholder="ananya@company.com">
          </div>
          <div class="field">
            <label for="newUserPassword">Temporary Password *</label>
            <input id="newUserPassword" name="password" type="password" required minlength="8" placeholder="Min 8 characters">
          </div>
          <div class="field">
            <label for="newUserRole">Assigned Role *</label>
            <select id="newUserRole" name="role">
              ${ROLES.map((r) => `<option value="${r}">${r}</option>`).join('')}
            </select>
          </div>
          <div class="form-actions wide" style="margin-top:4px">
            <button type="submit" class="primary" id="provisionUserBtn">+ Provision Account</button>
          </div>
        </form>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>User</th><th>Role</th><th>Status</th><th>Joined</th><th>Action</th></tr>
            </thead>
            <tbody>
              ${managedUsers.map((u) => `
                <tr>
                  <td><b>${esc(u.full_name || 'User')}</b><br><small class="muted">${esc(u.email)}</small></td>
                  <td>
                    <select data-role-select="${u.id}" style="background:#0b1424;color:#eef6ff;border:1px solid #263650;border-radius:8px;padding:6px 8px">
                      ${ROLES.map((r) => `<option ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}
                    </select>
                  </td>
                  <td>${u.is_active ? badge('Active') : badge('Inactive')}</td>
                  <td>${formatDate(u.created_at)}</td>
                  <td>
                    <div class="actions">
                      <button type="button" class="accent" data-save-user-role="${u.id}">Save Role</button>
                      ${u.id !== ctx.user.id ? `<button type="button" class="${u.is_active ? 'danger' : ''}" data-toggle-user-active="${u.id}" data-next-active="${!u.is_active}">${u.is_active ? 'Deactivate' : 'Activate'}</button>` : '<span class="muted small-text">You</span>'}
                    </div>
                  </td>
                </tr>
              `).join('') || '<tr><td colspan="5" class="empty">No user accounts loaded.</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>`
    : '';

  const html = `
    <section class="grid two">
      <div class="panel">
        <h2>My Profile &amp; Preferences</h2>
        <form id="profileForm" class="form-grid">
          <div class="field wide">
            <label>Account Email</label>
            <input value="${esc(ctx.profile.email)}" readonly>
          </div>
          <div class="field">
            <label for="profName">Full Name *</label>
            <input id="profName" name="full_name" required value="${esc(ctx.profile.full_name || '')}">
          </div>
          <div class="field">
            <label for="profPhone">Phone Number</label>
            <input id="profPhone" name="phone" placeholder="+91 ..." value="${esc(ctx.profile.phone || '')}">
          </div>
          <div class="field wide">
            <label>Notification Preferences</label>
            <div class="list">
              <label class="toggle-row"><span>License expiry alerts</span><input type="checkbox" name="license_expiry" ${prefs.license_expiry ? 'checked' : ''}></label>
              <label class="toggle-row"><span>Maintenance workshop alerts</span><input type="checkbox" name="maintenance_alerts" ${prefs.maintenance_alerts ? 'checked' : ''}></label>
              <label class="toggle-row"><span>Trip dispatch &amp; completion updates</span><input type="checkbox" name="trip_updates" ${prefs.trip_updates ? 'checked' : ''}></label>
              <label class="toggle-row"><span>Daily operations email digest</span><input type="checkbox" name="email_digest" ${prefs.email_digest ? 'checked' : ''}></label>
            </div>
          </div>
          <div class="form-actions wide">
            <button type="submit" class="primary" id="saveProfileBtn">Save Profile</button>
          </div>
        </form>

        <hr style="border:0;border-top:1px solid var(--line);margin:20px 0">
        <h3>Change Password</h3>
        <form id="changePasswordForm" class="form-grid">
          <div class="field">
            <label for="newPass">New Password *</label>
            <input id="newPass" name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="Minimum 8 characters">
          </div>
          <div class="field">
            <label for="confirmPass">Confirm New Password *</label>
            <input id="confirmPass" name="confirm" type="password" required minlength="8" autocomplete="new-password" placeholder="Repeat password">
          </div>
          <div class="form-actions wide">
            <button type="submit" class="secondary" id="changePassBtn">Update Password</button>
          </div>
        </form>
      </div>

      <div class="panel">
        <h2>Role &amp; Permission Matrix</h2>
        <div class="notice">
          Signed in as <b>${esc(ctx.role)}</b>. Permissions are enforced in Express RBAC middleware and PostgreSQL functions — not just the UI.
        </div>
        <div class="table-wrap">
          <table class="table" style="min-width:340px">
            <thead><tr><th>Application Module</th><th>Access</th></tr></thead>
            <tbody>
              ${NAV_ITEMS.map((item) => `
                <tr>
                  <td>${item.icon} ${esc(item.label)}</td>
                  <td>${canAccessModule(ctx.role, item.id) ? badge('Allowed') : badge('Restricted')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </section>

    ${adminUsersSection}
  `;

  return {
    html,
    mount() {
      document.getElementById('profileForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('saveProfileBtn');
        setBusyButton(btn, true, 'Saving...');
        try {
          const formEl = e.target;
          const notification_prefs = {
            license_expiry: formEl.license_expiry.checked,
            maintenance_alerts: formEl.maintenance_alerts.checked,
            trip_updates: formEl.trip_updates.checked,
            email_digest: formEl.email_digest.checked,
          };
          const full_name = formEl.full_name.value.trim();
          const phone = formEl.phone.value.trim() || null;

          const updated = await api.patch('/settings/profile', {
            full_name,
            phone,
            notification_prefs,
          });

          ctx.profile.full_name = updated?.full_name ?? full_name;
          ctx.profile.phone = updated?.phone ?? phone;
          ctx.profile.notification_prefs = updated?.notification_prefs ?? notification_prefs;
          const avatarEl = document.getElementById('avatar');
          if (avatarEl) {
            avatarEl.textContent = (ctx.profile.full_name || ctx.profile.email || 'U').trim()[0]?.toUpperCase() || 'U';
          }
          notify('Profile and notification preferences saved.');
        } catch (err) {
          notify(err.message || 'Could not update profile.', 'error');
        } finally {
          setBusyButton(btn, false);
        }
      });

      document.getElementById('changePasswordForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const pw = document.getElementById('newPass').value;
        const cf = document.getElementById('confirmPass').value;
        if (pw !== cf) return notify('New passwords do not match.', 'error');
        const btn = document.getElementById('changePassBtn');
        setBusyButton(btn, true, 'Updating...');
        try {
          await api.post('/auth/change-password', { new_password: pw });
          e.target.reset();
          notify('Password updated successfully.');
        } catch (err) {
          notify(err.message || 'Password update failed.', 'error');
        } finally {
          setBusyButton(btn, false);
        }
      });

      document.getElementById('provisionUserForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('provisionUserBtn');
        setBusyButton(btn, true, 'Provisioning...');
        try {
          const fd = Object.fromEntries(new FormData(e.target).entries());
          await api.post('/users', {
            full_name: fd.full_name.trim(),
            email: fd.email.trim(),
            password: fd.password,
            role: fd.role,
          });
          notify(`Provisioned ${fd.email} as ${fd.role}.`);
          ctx.reload();
        } catch (err) {
          notify(err.message || 'User provisioning failed.', 'error');
        } finally {
          setBusyButton(btn, false);
        }
      });

      document.querySelectorAll('[data-save-user-role]').forEach((btn) => {
        btn.onclick = async () => {
          const uid = btn.dataset.saveUserRole;
          const select = document.querySelector(`[data-role-select="${uid}"]`);
          const newRole = select?.value;
          setBusyButton(btn, true, 'Saving...');
          try {
            await api.patch(`/users/${uid}/role`, { role: newRole });
            notify(`Updated user role to ${newRole}.`);
            ctx.reload();
          } catch (err) {
            notify(err.message || 'Role update failed.', 'error');
          } finally {
            setBusyButton(btn, false);
          }
        };
      });

      document.querySelectorAll('[data-toggle-user-active]').forEach((btn) => {
        btn.onclick = async () => {
          const uid = btn.dataset.toggleUserActive;
          const nextActive = btn.dataset.nextActive === 'true';
          const select = document.querySelector(`[data-role-select="${uid}"]`);
          const role = select?.value || 'Dispatcher';
          try {
            await api.patch(`/users/${uid}/role`, { role, is_active: nextActive });
            notify(nextActive ? 'User activated.' : 'User deactivated.');
            ctx.reload();
          } catch (err) {
            notify(err.message || 'Could not update user status.', 'error');
          }
        };
      });
    },
  };
}
