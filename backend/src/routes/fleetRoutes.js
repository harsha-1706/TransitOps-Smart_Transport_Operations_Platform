import { Router } from 'express';
import { requireManager, requireRole } from '../middleware/auth.js';
import {
  buildAnalyticsCsv,
  cancelTrip,
  completeMaintenance,
  completeTrip,
  createDriver,
  createExpenseRecord,
  createFuelRecord,
  createOrDispatchTrip,
  createVehicle,
  deleteExpenseRecord,
  deleteFuelRecord,
  deleteVehicle,
  dispatchDraftTrip,
  getAnalyticsReport,
  getDashboardSummary,
  getDriverDetails,
  getFinanceOverview,
  getFinanceTripOptions,
  getTripDetails,
  getVehicleDetails,
  listActivityLogs,
  listDrivers,
  listExpenseRecords,
  listFuelRecords,
  listMaintenanceRecords,
  listManagedUsers,
  listNotifications,
  listTrips,
  listVehicleLocations,
  listVehicles,
  markAllNotificationsRead,
  provisionManagedUser,
  recordDriverSafetyEvent,
  recordSimulatedLocation,
  setVehicleLifecycleStatus,
  startMaintenance,
  updateDriver,
  updateManagedUserRole,
  updateOwnProfile,
  updateVehicle,
} from '../services/fleetService.js';
import { calculateEstimatedRoute, geocodeIndia } from '../services/geoService.js';

const ALL_ROLES = ['Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst'];
const OPS_ROLES = ['Manager', 'Safety Officer', 'Dispatcher'];
const SAFETY_ROLES = ['Manager', 'Safety Officer'];
const MAINT_READ_ROLES = ['Manager', 'Safety Officer', 'Financial Analyst'];
const FINANCE_ROLES = ['Manager', 'Financial Analyst'];

export function createFleetRouter({ pool, requireAuth, csrfGuard, geoLimiter, fetchFn = fetch }) {
  const router = Router();

  router.use(requireAuth, csrfGuard);

  /* ---- Dashboard, Activity Logs, Notifications ---- */
  router.get('/dashboard/summary', requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const data = await getDashboardSummary(pool, req.auth.userId, {
        region: req.query.region ? String(req.query.region) : null,
        vehicleType: req.query.vehicle_type ? String(req.query.vehicle_type) : null,
      });
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/activity-logs', requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const rows = await listActivityLogs(pool, req.auth.role, req.query.limit);
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.get('/notifications', requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const rows = await listNotifications(pool, req.auth.userId, req.auth.role, req.query.limit);
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/notifications/read-all', requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const data = await markAllNotificationsRead(pool, req.auth.userId, req.auth.role);
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  /* ---- Vehicles ---- */
  router.get('/vehicles', requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const rows = await listVehicles(pool, {
        search: req.query.search,
        vehicleType: req.query.vehicle_type,
        status: req.query.status,
      });
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.get('/vehicles/:id', requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const data = await getVehicleDetails(pool, req.params.id, req.auth.role);
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/vehicles', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const vehicle = await createVehicle(pool, req.auth.userId, req.body);
      res.status(201).json({ ok: true, data: vehicle });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/vehicles/:id', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const vehicle = await updateVehicle(pool, req.auth.userId, req.params.id, req.body);
      res.json({ ok: true, data: vehicle });
    } catch (err) {
      next(err);
    }
  });

  router.post('/vehicles/:id/retire', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const vehicle = await setVehicleLifecycleStatus(pool, req.auth.userId, req.params.id, 'retire');
      res.json({ ok: true, data: vehicle });
    } catch (err) {
      next(err);
    }
  });

  router.post('/vehicles/:id/reactivate', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const vehicle = await setVehicleLifecycleStatus(pool, req.auth.userId, req.params.id, 'reactivate');
      res.json({ ok: true, data: vehicle });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/vehicles/:id', requireManager, async (req, res, next) => {
    try {
      const data = await deleteVehicle(pool, req.auth.userId, req.params.id);
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  /* ---- Drivers & Safety ---- */
  router.get('/drivers', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const rows = await listDrivers(pool, { search: req.query.search, status: req.query.status });
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.get('/drivers/:id', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const data = await getDriverDetails(pool, req.params.id);
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/drivers', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const driver = await createDriver(pool, req.auth.userId, req.body);
      res.status(201).json({ ok: true, data: driver });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/drivers/:id', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const driver = await updateDriver(pool, req.auth.userId, req.params.id, req.body);
      res.json({ ok: true, data: driver });
    } catch (err) {
      next(err);
    }
  });

  router.post('/drivers/:id/safety-records', requireRole(SAFETY_ROLES), async (req, res, next) => {
    try {
      const rec = await recordDriverSafetyEvent(pool, req.auth.userId, req.params.id, req.body);
      res.status(201).json({ ok: true, data: rec });
    } catch (err) {
      next(err);
    }
  });

  /* ---- Trips & Dispatch ---- */
  router.get('/trips', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const rows = await listTrips(pool, { status: req.query.status, limit: req.query.limit });
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.get('/trips/:id', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const data = await getTripDetails(pool, req.params.id);
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/trips', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const trip = await createOrDispatchTrip(pool, req.auth.userId, req.body);
      res.status(201).json({ ok: true, data: trip });
    } catch (err) {
      next(err);
    }
  });

  router.post('/trips/:id/dispatch', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const trip = await dispatchDraftTrip(pool, req.auth.userId, req.params.id);
      res.json({ ok: true, data: trip });
    } catch (err) {
      next(err);
    }
  });

  router.post('/trips/:id/complete', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const trip = await completeTrip(pool, req.auth.userId, req.params.id, req.body);
      res.json({ ok: true, data: trip });
    } catch (err) {
      next(err);
    }
  });

  router.post('/trips/:id/cancel', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const trip = await cancelTrip(pool, req.auth.userId, req.params.id, req.body);
      res.json({ ok: true, data: trip });
    } catch (err) {
      next(err);
    }
  });

  /* ---- Vehicle Locations (Simulated GPS Telemetry) ---- */
  router.get('/locations', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const rows = await listVehicleLocations(pool, {
        vehicleId: req.query.vehicle_id,
        tripId: req.query.trip_id,
        limit: req.query.limit,
      });
      res.json({
        ok: true,
        data: rows,
        meta: { simulated_mode: true, disclaimer: 'Positions reflect simulated GPS checkpoints, not live hardware telematics.' },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/locations/simulate', requireRole(OPS_ROLES), async (req, res, next) => {
    try {
      const loc = await recordSimulatedLocation(pool, req.auth.userId, req.body);
      res.status(201).json({ ok: true, data: loc });
    } catch (err) {
      next(err);
    }
  });

  /* ---- Maintenance ---- */
  router.get('/maintenance', requireRole(MAINT_READ_ROLES), async (req, res, next) => {
    try {
      const rows = await listMaintenanceRecords(pool, { status: req.query.status, limit: req.query.limit });
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/maintenance/start', requireRole(SAFETY_ROLES), async (req, res, next) => {
    try {
      const rec = await startMaintenance(pool, req.auth.userId, req.body);
      res.status(201).json({ ok: true, data: rec });
    } catch (err) {
      next(err);
    }
  });

  router.post('/maintenance/:id/complete', requireRole(SAFETY_ROLES), async (req, res, next) => {
    try {
      const rec = await completeMaintenance(pool, req.auth.userId, req.params.id, req.body);
      res.json({ ok: true, data: rec });
    } catch (err) {
      next(err);
    }
  });

  /* ---- Fuel & Operational Expenses ---- */
  router.get('/finance/overview', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const data = await getFinanceOverview(pool, req.auth.userId);
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/finance/trip-options', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const rows = await getFinanceTripOptions(pool, req.auth.userId);
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.get('/finance/fuel', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const rows = await listFuelRecords(pool, req.query.limit);
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/finance/fuel', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const rec = await createFuelRecord(pool, req.auth.userId, req.body);
      res.status(201).json({ ok: true, data: rec });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/finance/fuel/:id', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const data = await deleteFuelRecord(pool, req.auth.userId, req.params.id);
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/finance/expenses', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const rows = await listExpenseRecords(pool, req.query.limit);
      res.json({ ok: true, data: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/finance/expenses', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const rec = await createExpenseRecord(pool, req.auth.userId, req.body);
      res.status(201).json({ ok: true, data: rec });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/finance/expenses/:id', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const data = await deleteExpenseRecord(pool, req.auth.userId, req.params.id);
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  /* ---- Reports & Analytics ---- */
  router.get('/reports/analytics', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const report = await getAnalyticsReport(pool, req.auth.userId, {
        startDate: req.query.start_date,
        endDate: req.query.end_date,
        vehicleId: req.query.vehicle_id,
      });
      res.json({ ok: true, data: report });
    } catch (err) {
      next(err);
    }
  });

  router.get('/reports/export', requireRole(FINANCE_ROLES), async (req, res, next) => {
    try {
      const report = await getAnalyticsReport(pool, req.auth.userId, {
        startDate: req.query.start_date,
        endDate: req.query.end_date,
        vehicleId: req.query.vehicle_id,
      });
      const csv = buildAnalyticsCsv(report);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="transitops-analytics.csv"');
      res.send('\uFEFF' + csv);
    } catch (err) {
      next(err);
    }
  });

  /* ---- Settings & Manager User Management ---- */
  router.get('/settings/profile', requireRole(ALL_ROLES), (req, res) => {
    res.json({
      ok: true,
      data: {
        profile: req.auth.profile,
        role: req.auth.role,
      },
    });
  });

  router.patch('/settings/profile', requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const profile = await updateOwnProfile(pool, req.auth.userId, req.body);
      res.json({ ok: true, data: profile });
    } catch (err) {
      next(err);
    }
  });

  router.get('/users', requireManager, async (_req, res, next) => {
    try {
      const users = await listManagedUsers(pool);
      res.json({ ok: true, data: users });
    } catch (err) {
      next(err);
    }
  });

  router.post('/users', requireManager, async (req, res, next) => {
    try {
      const user = await provisionManagedUser(pool, req.auth.userId, req.body);
      res.status(201).json({ ok: true, data: user });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/users/:id/role', requireManager, async (req, res, next) => {
    try {
      const updated = await updateManagedUserRole(pool, req.auth.userId, req.params.id, req.body);
      res.json({ ok: true, data: updated });
    } catch (err) {
      next(err);
    }
  });

  /* ---- Geo & Routing Proxy ---- */
  router.post('/geo/geocode', geoLimiter, requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const result = await geocodeIndia(req.body?.query, fetchFn);
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/geo/route', geoLimiter, requireRole(ALL_ROLES), async (req, res, next) => {
    try {
      const result = await calculateEstimatedRoute(req.body?.from, req.body?.to, fetchFn);
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
