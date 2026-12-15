export const ROLES = ['Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst'];

export const NAV_ITEMS = [
  { id: 'dashboard', icon: '📊', label: 'Dashboard' },
  { id: 'vehicles', icon: '🚍', label: 'Vehicle Registry' },
  { id: 'drivers', icon: '👨‍✈️', label: 'Drivers & Safety' },
  { id: 'trips', icon: '🗺️', label: 'Trip Dispatcher' },
  { id: 'maintenance', icon: '🔧', label: 'Maintenance' },
  { id: 'finance', icon: '⛽', label: 'Fuel & Expenses' },
  { id: 'reports', icon: '📈', label: 'Reports & Analytics' },
  { id: 'settings', icon: '⚙️', label: 'Settings' },
];

export const ROLE_MODULES = {
  Manager: ['dashboard', 'vehicles', 'drivers', 'trips', 'maintenance', 'finance', 'reports', 'settings'],
  'Safety Officer': ['dashboard', 'vehicles', 'drivers', 'trips', 'maintenance', 'settings'],
  Dispatcher: ['dashboard', 'vehicles', 'drivers', 'trips', 'settings'],
  'Financial Analyst': ['dashboard', 'vehicles', 'maintenance', 'finance', 'reports', 'settings'],
};

export function canAccessModule(role, moduleId) {
  return Boolean(ROLE_MODULES[role]?.includes(moduleId));
}

export const PERMS = {
  editVehicles: (r) => ['Manager', 'Safety Officer', 'Dispatcher'].includes(r),
  deleteVehicles: (r) => r === 'Manager',
  editDrivers: (r) => ['Manager', 'Safety Officer', 'Dispatcher'].includes(r),
  manageSafety: (r) => ['Manager', 'Safety Officer'].includes(r),
  manageTrips: (r) => ['Manager', 'Safety Officer', 'Dispatcher'].includes(r),
  manageMaintenance: (r) => ['Manager', 'Safety Officer'].includes(r),
  manageFinance: (r) => ['Manager', 'Financial Analyst'].includes(r),
  viewReports: (r) => ['Manager', 'Financial Analyst'].includes(r),
  manageUsers: (r) => r === 'Manager',
  viewTelemetry: (r) => ['Manager', 'Safety Officer', 'Dispatcher'].includes(r),
};
