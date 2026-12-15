import { isConfigured } from './config.js';
import { getSupabase } from './supabaseClient.js';
import { NAV_ITEMS, canAccessModule } from './permissions.js';
import { destroyAllCharts } from './charts.js';
import { badge, esc, formatDateTime, notify, setLoading } from './utils.js';
import { bindAuthUI, fetchSessionContext } from './modules/auth.js';
import { renderDashboard } from './modules/dashboard.js';
import { renderVehicles } from './modules/vehicles.js';
import { renderDrivers } from './modules/drivers.js';
import { renderTrips } from './modules/trips.js';
import { renderMaintenance } from './modules/maintenance.js';
import { renderFinance } from './modules/finance.js';
import { renderReports } from './modules/reports.js';
import { renderSettings } from './modules/settings.js';

const MODULE_META = {
  dashboard: { title: 'Operations Dashboard', sub: 'Real-time fleet health, KPIs, and live map', render: renderDashboard },
  vehicles: { title: 'Vehicle Registry', sub: 'Manage fleet assets, capacity, odometers, and lifecycle', render: renderVehicles },
  drivers: { title: 'Drivers & Safety Profiles', sub: 'Driver compliance, license validity, and safety scorecards', render: renderDrivers },
  trips: { title: 'Trip Dispatcher', sub: 'Assign vehicles & drivers with route visualization and locking', render: renderTrips },
  maintenance: { title: 'Maintenance Workshop', sub: 'Track repairs and automatically isolate vehicles from dispatch', render: renderMaintenance },
  finance: { title: 'Fuel & Expenses', sub: 'Log fuel, mileage, tolls, and operational expenses', render: renderFinance },
  reports: { title: 'Reports & Analytics', sub: 'Fleet utilization, fuel efficiency, cost trends, and ROI', render: renderReports },
  settings: { title: 'Settings & RBAC', sub: 'Profile, password security, preferences, and role access', render: renderSettings },
};

let sessionCtx = null;
let currentView = 'dashboard';
let currentUnmount = null;
let authControls = null;

function showAuthView(mode = 'login') {
  if (currentUnmount) {
    currentUnmount();
    currentUnmount = null;
  }
  destroyAllCharts();
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('authShell').classList.remove('hidden');
  authControls?.switchMode(mode);
}

function showAppShell() {
  document.getElementById('authShell').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
}

function renderSidebarNav() {
  const navEl = document.getElementById('nav');
  const allowedItems = NAV_ITEMS.filter((item) => canAccessModule(sessionCtx.role, item.id));
  navEl.innerHTML = allowedItems
    .map(
      (item) =>
        `<button type="button" data-nav-view="${item.id}" class="${currentView === item.id ? 'active' : ''}">
          <span aria-hidden="true">${item.icon}</span>
          <span>${esc(item.label)}</span>
        </button>`,
    )
    .join('');

  navEl.querySelectorAll('[data-nav-view]').forEach((btn) => {
    btn.onclick = () => {
      closeMobileDrawer();
      navigate(btn.dataset.navView);
    };
  });

  document.getElementById('sideRoleBadge').innerHTML = badge(sessionCtx.role);
  document.getElementById('sideUserEmail').textContent = sessionCtx.profile.email || '';
  document.getElementById('roleName').textContent = sessionCtx.role;
  const initial = (sessionCtx.profile.full_name || sessionCtx.profile.email || 'U').trim()[0]?.toUpperCase() || 'U';
  document.getElementById('avatar').textContent = initial;
}

async function refreshNotifications() {
  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from('notifications')
      .select('id, severity, title, message, is_read, created_at')
      .order('created_at', { ascending: false })
      .limit(15);
    if (error) return;

    const list = data || [];
    const unreadCount = list.filter((n) => !n.is_read).length;
    const badgeEl = document.getElementById('notifBadge');
    badgeEl.textContent = String(unreadCount);
    badgeEl.classList.toggle('hidden', unreadCount === 0);

    document.getElementById('notifList').innerHTML =
      list
        .map(
          (n) => `
        <div class="notif-item ${n.is_read ? '' : 'unread'}">
          <div class="split"><b>${esc(n.title)}</b>${badge(n.severity === 'danger' ? 'Critical' : n.severity === 'warning' ? 'In Progress' : 'Available')}</div>
          <small>${esc(n.message)}</small>
          <small>${esc(formatDateTime(n.created_at))}</small>
        </div>`,
        )
        .join('') || '<div class="empty" style="padding:16px">No notifications.</div>';
  } catch {
    // non-fatal
  }
}

async function navigate(viewId) {
  if (!sessionCtx) return showAuthView('login');

  if (!canAccessModule(sessionCtx.role, viewId)) {
    notify(`Access denied: ${sessionCtx.role} does not have permission for ${viewId}.`, 'error');
    viewId = 'dashboard';
  }

  currentView = viewId;
  window.location.hash = `#/${viewId}`;
  renderSidebarNav();

  const meta = MODULE_META[viewId] || MODULE_META.dashboard;
  document.getElementById('pageTitle').textContent = meta.title;
  document.getElementById('pageSubtitle').textContent = meta.sub;

  if (currentUnmount) {
    currentUnmount();
    currentUnmount = null;
  }
  destroyAllCharts();

  const container = document.getElementById('views');
  setLoading(true);
  try {
    const result = await meta.render({
      user: sessionCtx.user,
      profile: sessionCtx.profile,
      role: sessionCtx.role,
      reload: () => navigate(currentView),
      navigate,
    });
    container.innerHTML = result.html;
    if (typeof result.mount === 'function') {
      result.mount();
    }
    if (typeof result.unmount === 'function') {
      currentUnmount = result.unmount;
    }
  } catch (err) {
    container.innerHTML = `
      <section class="panel">
        <h2>Unable to load module</h2>
        <div class="notice warn">${esc(err.message || 'An unexpected error occurred.')}</div>
        <button type="button" class="secondary" id="retryViewBtn">Retry</button>
      </section>`;
    document.getElementById('retryViewBtn')?.addEventListener('click', () => navigate(currentView));
  } finally {
    setLoading(false);
  }
}

function closeMobileDrawer() {
  document.getElementById('sidebar')?.classList.remove('open');
  document.getElementById('sidebarBackdrop')?.classList.add('hidden');
}

function openMobileDrawer() {
  document.getElementById('sidebar')?.classList.add('open');
  document.getElementById('sidebarBackdrop')?.classList.remove('hidden');
}

async function hydrateAuthenticatedSession() {
  try {
    setLoading(true);
    sessionCtx = await fetchSessionContext();
    if (!sessionCtx) {
      showAuthView('login');
      return;
    }
    showAppShell();
    const hashView = window.location.hash.replace(/^#\/?/, '').trim();
    const startView = hashView && MODULE_META[hashView] && canAccessModule(sessionCtx.role, hashView) ? hashView : 'dashboard';
    await navigate(startView);
    refreshNotifications();
  } catch (err) {
    showAuthView('login');
    authControls?.setError(err.message || 'Session verification failed.');
  } finally {
    setLoading(false);
  }
}

function bindShellEvents() {
  document.getElementById('mobileMenuBtn')?.addEventListener('click', openMobileDrawer);
  document.getElementById('mobileCloseBtn')?.addEventListener('click', closeMobileDrawer);
  document.getElementById('sidebarBackdrop')?.addEventListener('click', closeMobileDrawer);

  document.getElementById('logoutBtn')?.addEventListener('click', async () => {
    const sb = getSupabase();
    await sb.auth.signOut();
    sessionCtx = null;
    window.location.hash = '';
    showAuthView('login');
  });

  const notifBtn = document.getElementById('notifToggleBtn');
  const notifPop = document.getElementById('notifPopover');
  notifBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    notifPop?.classList.toggle('hidden');
    if (!notifPop?.classList.contains('hidden')) {
      refreshNotifications();
    }
  });
  document.addEventListener('click', (e) => {
    if (notifPop && !notifPop.contains(e.target) && e.target !== notifBtn) {
      notifPop.classList.add('hidden');
    }
  });

  document.getElementById('markAllReadBtn')?.addEventListener('click', async () => {
    const sb = getSupabase();
    await sb.from('notifications').update({ is_read: true }).eq('is_read', false);
    refreshNotifications();
  });

  window.addEventListener('hashchange', () => {
    if (!sessionCtx) return;
    const hashView = window.location.hash.replace(/^#\/?/, '').trim();
    if (hashView && MODULE_META[hashView] && hashView !== currentView) {
      navigate(hashView);
    }
  });
}

async function bootstrap() {
  authControls = bindAuthUI({
    onAuthenticated: hydrateAuthenticatedSession,
  });
  bindShellEvents();

  if (!isConfigured()) {
    authControls.setError(
      'Application configuration missing: SUPABASE_URL and SUPABASE_ANON_KEY must be injected via build.',
    );
    return;
  }

  const sb = getSupabase();
  sb.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      showAuthView('recovery');
    } else if (event === 'SIGNED_OUT') {
      sessionCtx = null;
      showAuthView('login');
    }
  });

  await hydrateAuthenticatedSession();
}

bootstrap();
