import bcrypt from 'bcryptjs';
import { withActorTransaction } from '../db/tx.js';
import { findExactHub } from './geoService.js';
import {
  DRIVER_STATUSES,
  EXPENSE_CATEGORIES,
  FUEL_TYPES,
  MAINT_CATEGORIES,
  RECORD_FUEL_TYPES,
  SAFETY_RECORD_TYPES,
  SAFETY_SEVERITIES,
  VALID_ROLES,
  VEHICLE_STATUSES,
  VEHICLE_TYPES,
  assertDateISO,
  assertEmail,
  assertEnum,
  assertNonEmptyString,
  assertNumber,
  assertPassword,
  assertUuid,
  optionalDateISO,
  optionalNumber,
  optionalString,
} from '../utils/validators.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';

const BCRYPT_ROUNDS = 12;

const ACTIVITY_ENTITY_SCOPE = {
  Manager: null,
  Dispatcher: ['vehicle', 'driver', 'trip', 'location'],
  'Safety Officer': ['vehicle', 'driver', 'safety_record', 'trip', 'maintenance', 'location'],
  'Financial Analyst': ['vehicle', 'maintenance', 'fuel', 'expense'],
};

/* ---------------- DASHBOARD, ACTIVITY, NOTIFICATIONS ---------------- */

export async function getDashboardSummary(pool, actorId, { region, vehicleType }) {
  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      'SELECT public.get_dashboard_summary($1, $2) AS summary',
      [region || null, vehicleType || null],
    );
    return rows[0]?.summary || {};
  });
}

export async function listActivityLogs(pool, role, limit = 20) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const scope = ACTIVITY_ENTITY_SCOPE[role];
  if (scope === null) {
    const { rows } = await pool.query(
      `SELECT id, actor_id, actor_email, actor_role, action, entity_type, entity_id, summary, metadata, created_at
       FROM public.activity_logs
       ORDER BY created_at DESC
       LIMIT $1`,
      [safeLimit],
    );
    return rows;
  }
  const { rows } = await pool.query(
    `SELECT id, actor_id, actor_email, actor_role, action, entity_type, entity_id, summary, metadata, created_at
     FROM public.activity_logs
     WHERE entity_type = ANY($1::text[])
     ORDER BY created_at DESC
     LIMIT $2`,
    [scope, safeLimit],
  );
  return rows;
}

export async function listNotifications(pool, userId, role, limit = 20) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  if (role === 'Manager') {
    const { rows } = await pool.query(
      `SELECT id, user_id, target_role, severity, title, message, entity_type, entity_id, is_read, created_at
       FROM public.notifications
       ORDER BY created_at DESC
       LIMIT $1`,
      [safeLimit],
    );
    return rows;
  }
  const { rows } = await pool.query(
    `SELECT id, user_id, target_role, severity, title, message, entity_type, entity_id, is_read, created_at
     FROM public.notifications
     WHERE user_id = $1 OR (user_id IS NULL AND (target_role IS NULL OR target_role = $2))
     ORDER BY created_at DESC
     LIMIT $3`,
    [userId, role, safeLimit],
  );
  return rows;
}

export async function markAllNotificationsRead(pool, userId, role) {
  if (role === 'Manager') {
    const { rowCount } = await pool.query('UPDATE public.notifications SET is_read = true WHERE is_read = false');
    return { updated: rowCount };
  }
  const { rowCount } = await pool.query(
    `UPDATE public.notifications
     SET is_read = true
     WHERE is_read = false
       AND (user_id = $1 OR (user_id IS NULL AND (target_role IS NULL OR target_role = $2)))`,
    [userId, role],
  );
  return { updated: rowCount };
}

/* ---------------- VEHICLES ---------------- */

export async function listVehicles(pool, { search, vehicleType, status } = {}) {
  const conditions = [];
  const params = [];

  if (search) {
    params.push(`%${String(search).trim().toLowerCase()}%`);
    conditions.push(`(lower(registration_number) LIKE $${params.length} OR lower(model) LIKE $${params.length} OR lower(region) LIKE $${params.length})`);
  }
  if (vehicleType) {
    assertEnum(vehicleType, VEHICLE_TYPES, 'vehicle_type');
    params.push(vehicleType);
    conditions.push(`vehicle_type = $${params.length}`);
  }
  if (status) {
    assertEnum(status, VEHICLE_STATUSES, 'status');
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await pool.query(
    `SELECT * FROM public.vehicles ${where} ORDER BY created_at DESC`,
    params,
  );
  return rows;
}

export async function getVehicleDetails(pool, id, role) {
  const vehicleId = assertUuid(id, 'vehicle id');
  const { rows } = await pool.query('SELECT * FROM public.vehicles WHERE id = $1 LIMIT 1', [vehicleId]);
  if (rows.length === 0) throw notFound('Vehicle not found.');

  const vehicle = rows[0];
  const canMaintenance = role !== 'Dispatcher';
  const canTelemetry = ['Manager', 'Safety Officer', 'Dispatcher'].includes(role);

  const [maintRes, locRes] = await Promise.all([
    canMaintenance
      ? pool.query(
          'SELECT * FROM public.maintenance_records WHERE vehicle_id = $1 ORDER BY service_date DESC LIMIT 10',
          [vehicleId],
        )
      : Promise.resolve({ rows: [] }),
    canTelemetry
      ? pool.query(
          'SELECT * FROM public.vehicle_locations WHERE vehicle_id = $1 ORDER BY recorded_at DESC LIMIT 8',
          [vehicleId],
        )
      : Promise.resolve({ rows: [] }),
  ]);

  return {
    vehicle,
    maintenance_history: maintRes.rows,
    locations: locRes.rows,
  };
}

export async function createVehicle(pool, actorId, payload) {
  const reg = assertNonEmptyString(payload?.registration_number, 'Registration number', 3, 40).toUpperCase();
  const model = assertNonEmptyString(payload?.model, 'Model', 2, 120);
  const vehicleType = assertEnum(payload?.vehicle_type, VEHICLE_TYPES, 'vehicle_type');
  const fuelType = payload?.fuel_type ? assertEnum(payload.fuel_type, FUEL_TYPES, 'fuel_type') : 'Diesel';
  const capacityKg = assertNumber(payload?.capacity_kg, 'capacity_kg', { min: 1, max: 500000 });
  const odometerKm = assertNumber(payload?.odometer_km ?? 0, 'odometer_km', { min: 0, max: 10000000 });
  const acquisitionCost = assertNumber(payload?.acquisition_cost ?? 0, 'acquisition_cost', { min: 0, max: 1000000000 });
  const region = assertNonEmptyString(payload?.region ?? 'Hyderabad', 'Region', 2, 100);
  const notes = optionalString(payload?.notes, 1000);

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO public.vehicles
         (registration_number, model, vehicle_type, fuel_type, capacity_kg, odometer_km, acquisition_cost, region, status, is_active, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Available', true, $9, $10)
       RETURNING *`,
      [reg, model, vehicleType, fuelType, capacityKg, odometerKm, acquisitionCost, region, notes, actorId],
    );
    const vehicle = rows[0];

    const hub = findExactHub(region);
    if (hub) {
      await client.query(
        'SELECT public.record_simulated_location($1, NULL, $2, $3, 0, 0, $4)',
        [vehicle.id, hub.lat, hub.lng, `${hub.short_name} Base Hub (Simulated)`],
      );
    }

    await client.query(
      `SELECT public.log_activity('VEHICLE_REGISTERED', 'vehicle', $1, $2, '{}'::jsonb)`,
      [vehicle.id, `Registered ${vehicle.registration_number} (${vehicle.model})`],
    );
    return vehicle;
  });
}

export async function updateVehicle(pool, actorId, id, payload) {
  const vehicleId = assertUuid(id, 'vehicle id');
  return withActorTransaction(pool, actorId, async (client) => {
    const existingRes = await client.query('SELECT * FROM public.vehicles WHERE id = $1 FOR UPDATE', [vehicleId]);
    if (existingRes.rows.length === 0) throw notFound('Vehicle not found.');
    const cur = existingRes.rows[0];

    const reg =
      payload?.registration_number !== undefined
        ? assertNonEmptyString(payload.registration_number, 'Registration number', 3, 40).toUpperCase()
        : cur.registration_number;
    const model =
      payload?.model !== undefined ? assertNonEmptyString(payload.model, 'Model', 2, 120) : cur.model;
    const vehicleType =
      payload?.vehicle_type !== undefined
        ? assertEnum(payload.vehicle_type, VEHICLE_TYPES, 'vehicle_type')
        : cur.vehicle_type;
    const fuelType =
      payload?.fuel_type !== undefined ? assertEnum(payload.fuel_type, FUEL_TYPES, 'fuel_type') : cur.fuel_type;
    const capacityKg =
      payload?.capacity_kg !== undefined
        ? assertNumber(payload.capacity_kg, 'capacity_kg', { min: 1, max: 500000 })
        : Number(cur.capacity_kg);
    const odometerKm =
      payload?.odometer_km !== undefined
        ? assertNumber(payload.odometer_km, 'odometer_km', { min: 0, max: 10000000 })
        : Number(cur.odometer_km);
    const acquisitionCost =
      payload?.acquisition_cost !== undefined
        ? assertNumber(payload.acquisition_cost, 'acquisition_cost', { min: 0, max: 1000000000 })
        : Number(cur.acquisition_cost);
    const region =
      payload?.region !== undefined ? assertNonEmptyString(payload.region, 'Region', 2, 100) : cur.region;
    const notes = payload?.notes !== undefined ? optionalString(payload.notes, 1000) : cur.notes;

    const { rows } = await client.query(
      `UPDATE public.vehicles
       SET registration_number = $2, model = $3, vehicle_type = $4, fuel_type = $5,
           capacity_kg = $6, odometer_km = $7, acquisition_cost = $8, region = $9, notes = $10
       WHERE id = $1
       RETURNING *`,
      [vehicleId, reg, model, vehicleType, fuelType, capacityKg, odometerKm, acquisitionCost, region, notes],
    );

    await client.query(
      `SELECT public.log_activity('VEHICLE_UPDATED', 'vehicle', $1, $2, '{}'::jsonb)`,
      [vehicleId, `Updated vehicle ${rows[0].registration_number}`],
    );
    return rows[0];
  });
}

export async function setVehicleLifecycleStatus(pool, actorId, id, action) {
  const vehicleId = assertUuid(id, 'vehicle id');
  return withActorTransaction(pool, actorId, async (client) => {
    const existingRes = await client.query('SELECT * FROM public.vehicles WHERE id = $1 FOR UPDATE', [vehicleId]);
    if (existingRes.rows.length === 0) throw notFound('Vehicle not found.');
    const cur = existingRes.rows[0];

    if (action === 'retire') {
      if (cur.status === 'On Trip' || cur.status === 'In Shop') {
        throw conflict(`Cannot retire ${cur.registration_number} while ${cur.status}. Complete trip or maintenance first.`);
      }
      const { rows } = await client.query(
        `UPDATE public.vehicles SET status = 'Retired', is_active = false WHERE id = $1 RETURNING *`,
        [vehicleId],
      );
      await client.query(
        `SELECT public.log_activity('VEHICLE_RETIRED', 'vehicle', $1, $2, '{}'::jsonb)`,
        [vehicleId, `Retired vehicle ${cur.registration_number}`],
      );
      return rows[0];
    }

    if (action === 'reactivate') {
      if (cur.status !== 'Retired') {
        throw conflict(`Only Retired vehicles can be reactivated (current status: ${cur.status}).`);
      }
      const { rows } = await client.query(
        `UPDATE public.vehicles SET status = 'Available', is_active = true WHERE id = $1 RETURNING *`,
        [vehicleId],
      );
      await client.query(
        `SELECT public.log_activity('VEHICLE_REACTIVATED', 'vehicle', $1, $2, '{}'::jsonb)`,
        [vehicleId, `Reactivated vehicle ${cur.registration_number}`],
      );
      return rows[0];
    }

    throw badRequest('Unsupported lifecycle action.');
  });
}

export async function deleteVehicle(pool, actorId, id) {
  const vehicleId = assertUuid(id, 'vehicle id');
  return withActorTransaction(pool, actorId, async (client) => {
    const existingRes = await client.query('SELECT registration_number FROM public.vehicles WHERE id = $1', [vehicleId]);
    if (existingRes.rows.length === 0) throw notFound('Vehicle not found.');

    await client.query('DELETE FROM public.vehicles WHERE id = $1', [vehicleId]);
    await client.query(
      `SELECT public.log_activity('VEHICLE_DELETED', 'vehicle', $1, $2, '{}'::jsonb)`,
      [vehicleId, `Deleted vehicle ${existingRes.rows[0].registration_number}`],
    );
    return { deleted: true, id: vehicleId };
  });
}

/* ---------------- DRIVERS & SAFETY ---------------- */

export async function listDrivers(pool, { search, status } = {}) {
  const conditions = [];
  const params = [];
  if (search) {
    params.push(`%${String(search).trim().toLowerCase()}%`);
    conditions.push(`(lower(d.full_name) LIKE $${params.length} OR lower(d.license_number) LIKE $${params.length} OR lower(d.region) LIKE $${params.length})`);
  }
  if (status) {
    assertEnum(status, DRIVER_STATUSES, 'status');
    params.push(status);
    conditions.push(`d.status = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await pool.query(
    `SELECT d.*,
       COALESCE((
         SELECT count(*)::int
         FROM public.driver_safety_records s
         WHERE s.driver_id = d.id AND s.record_type IN ('Violation', 'Incident')
       ), 0) AS violation_count
     FROM public.drivers d
     ${where}
     ORDER BY d.created_at DESC`,
    params,
  );
  return rows;
}

export async function getDriverDetails(pool, id) {
  const driverId = assertUuid(id, 'driver id');
  const { rows } = await pool.query('SELECT * FROM public.drivers WHERE id = $1 LIMIT 1', [driverId]);
  if (rows.length === 0) throw notFound('Driver not found.');

  const [safetyRes, tripsRes] = await Promise.all([
    pool.query('SELECT * FROM public.driver_safety_records WHERE driver_id = $1 ORDER BY occurred_at DESC', [driverId]),
    pool.query(
      `SELECT t.id, t.trip_code, t.source, t.destination, t.planned_distance_km, t.actual_distance_km,
              t.scheduled_date, t.status, v.registration_number AS vehicle_registration
       FROM public.trips t
       LEFT JOIN public.vehicles v ON v.id = t.vehicle_id
       WHERE t.driver_id = $1
       ORDER BY t.scheduled_date DESC
       LIMIT 15`,
      [driverId],
    ),
  ]);

  return {
    driver: rows[0],
    safety_records: safetyRes.rows,
    trips: tripsRes.rows,
  };
}

export async function createDriver(pool, actorId, payload) {
  const fullName = assertNonEmptyString(payload?.full_name, 'Full name', 2, 120);
  const licenseNumber = assertNonEmptyString(payload?.license_number, 'License number', 4, 40).toUpperCase();
  const licenseCategory = assertNonEmptyString(payload?.license_category ?? 'Heavy Vehicle', 'License category', 2, 60);
  const licenseExpiry = assertDateISO(payload?.license_expiry, 'license_expiry');
  const phone = assertNonEmptyString(payload?.phone, 'Phone', 5, 30);
  const email = payload?.email ? assertEmail(payload.email) : null;
  const region = assertNonEmptyString(payload?.region ?? 'Hyderabad', 'Region', 2, 100);
  const safetyScore = assertNumber(payload?.safety_score ?? 95, 'safety_score', { min: 0, max: 100 });
  const status = payload?.status ? assertEnum(payload.status, DRIVER_STATUSES, 'status') : 'Available';

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO public.drivers
         (full_name, license_number, license_category, license_expiry, phone, email, region, safety_score, status, is_active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10)
       RETURNING *`,
      [fullName, licenseNumber, licenseCategory, licenseExpiry, phone, email, region, safetyScore, status, actorId],
    );
    await client.query(
      `SELECT public.log_activity('DRIVER_REGISTERED', 'driver', $1, $2, '{}'::jsonb)`,
      [rows[0].id, `Registered driver ${rows[0].full_name} (${rows[0].license_number})`],
    );
    return rows[0];
  });
}

export async function updateDriver(pool, actorId, id, payload) {
  const driverId = assertUuid(id, 'driver id');
  return withActorTransaction(pool, actorId, async (client) => {
    const existingRes = await client.query('SELECT * FROM public.drivers WHERE id = $1 FOR UPDATE', [driverId]);
    if (existingRes.rows.length === 0) throw notFound('Driver not found.');
    const cur = existingRes.rows[0];

    const fullName = payload?.full_name !== undefined ? assertNonEmptyString(payload.full_name, 'Full name', 2, 120) : cur.full_name;
    const licenseNumber =
      payload?.license_number !== undefined
        ? assertNonEmptyString(payload.license_number, 'License number', 4, 40).toUpperCase()
        : cur.license_number;
    const licenseCategory =
      payload?.license_category !== undefined
        ? assertNonEmptyString(payload.license_category, 'License category', 2, 60)
        : cur.license_category;
    const licenseExpiry =
      payload?.license_expiry !== undefined ? assertDateISO(payload.license_expiry, 'license_expiry') : cur.license_expiry;
    const phone = payload?.phone !== undefined ? assertNonEmptyString(payload.phone, 'Phone', 5, 30) : cur.phone;
    const email = payload?.email !== undefined ? (payload.email ? assertEmail(payload.email) : null) : cur.email;
    const region = payload?.region !== undefined ? assertNonEmptyString(payload.region, 'Region', 2, 100) : cur.region;
    const safetyScore =
      payload?.safety_score !== undefined
        ? assertNumber(payload.safety_score, 'safety_score', { min: 0, max: 100 })
        : Number(cur.safety_score);
    const status = payload?.status !== undefined ? assertEnum(payload.status, DRIVER_STATUSES, 'status') : cur.status;

    const { rows } = await client.query(
      `UPDATE public.drivers
       SET full_name = $2, license_number = $3, license_category = $4, license_expiry = $5,
           phone = $6, email = $7, region = $8, safety_score = $9, status = $10
       WHERE id = $1
       RETURNING *`,
      [driverId, fullName, licenseNumber, licenseCategory, licenseExpiry, phone, email, region, safetyScore, status],
    );
    await client.query(
      `SELECT public.log_activity('DRIVER_UPDATED', 'driver', $1, $2, '{}'::jsonb)`,
      [driverId, `Updated driver profile for ${rows[0].full_name}`],
    );
    return rows[0];
  });
}

export async function recordDriverSafetyEvent(pool, actorId, driverIdRaw, payload) {
  const driverId = assertUuid(driverIdRaw, 'driver id');
  const recordType = assertEnum(payload?.record_type, SAFETY_RECORD_TYPES, 'record_type');
  const severity = payload?.severity ? assertEnum(payload.severity, SAFETY_SEVERITIES, 'severity') : 'Medium';
  const title = assertNonEmptyString(payload?.title, 'Title', 2, 180);
  const description = optionalString(payload?.description, 1000);
  const scoreDelta = assertNumber(payload?.score_delta ?? 0, 'score_delta', { min: -100, max: 100 });
  const occurredAt = optionalDateISO(payload?.occurred_at, 'occurred_at');

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM public.record_driver_safety_event($1, $2, $3, $4, $5, $6, COALESCE($7::date, CURRENT_DATE))`,
      [driverId, recordType, severity, title, description, scoreDelta, occurredAt],
    );
    return rows[0];
  });
}

/* ---------------- TRIPS & DISPATCH ---------------- */

export async function listTrips(pool, { status, limit = 80 } = {}) {
  const safeLimit = Math.min(250, Math.max(1, Number(limit) || 80));
  const params = [];
  let where = '';
  if (status && status !== 'all') {
    assertEnum(status, ['Draft', 'Dispatched', 'Completed', 'Cancelled'], 'status');
    params.push(status);
    where = 'WHERE t.status = $1';
  }
  params.push(safeLimit);

  const { rows } = await pool.query(
    `SELECT t.*,
       json_build_object('registration_number', v.registration_number, 'model', v.model, 'capacity_kg', v.capacity_kg) AS vehicle,
       json_build_object('full_name', d.full_name, 'license_number', d.license_number) AS driver
     FROM public.trips t
     JOIN public.vehicles v ON v.id = t.vehicle_id
     JOIN public.drivers d ON d.id = t.driver_id
     ${where}
     ORDER BY t.created_at DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows;
}

export async function getTripDetails(pool, id) {
  const tripId = assertUuid(id, 'trip id');
  const { rows } = await pool.query(
    `SELECT t.*,
       json_build_object('registration_number', v.registration_number, 'model', v.model, 'capacity_kg', v.capacity_kg) AS vehicle,
       json_build_object('full_name', d.full_name, 'license_number', d.license_number) AS driver
     FROM public.trips t
     JOIN public.vehicles v ON v.id = t.vehicle_id
     JOIN public.drivers d ON d.id = t.driver_id
     WHERE t.id = $1
     LIMIT 1`,
    [tripId],
  );
  if (rows.length === 0) throw notFound('Trip not found.');

  const [assignRes, locRes] = await Promise.all([
    pool.query('SELECT * FROM public.trip_assignments WHERE trip_id = $1 ORDER BY created_at DESC', [tripId]),
    pool.query('SELECT * FROM public.vehicle_locations WHERE trip_id = $1 ORDER BY recorded_at ASC', [tripId]),
  ]);

  return {
    trip: rows[0],
    assignments: assignRes.rows,
    locations: locRes.rows,
  };
}

export async function createOrDispatchTrip(pool, actorId, payload) {
  const vehicleId = assertUuid(payload?.vehicle_id, 'vehicle_id');
  const driverId = assertUuid(payload?.driver_id, 'driver_id');
  const source = assertNonEmptyString(payload?.source, 'source', 2, 160);
  const destination = assertNonEmptyString(payload?.destination, 'destination', 2, 160);
  const cargoType = assertNonEmptyString(payload?.cargo_type ?? 'General Cargo', 'cargo_type', 2, 80);
  const cargoWeight = assertNumber(payload?.cargo_weight_kg ?? 0, 'cargo_weight_kg', { min: 0, max: 500000 });
  const plannedDist = assertNumber(payload?.planned_distance_km, 'planned_distance_km', { min: 0.1, max: 100000 });
  const scheduledDate = optionalDateISO(payload?.scheduled_date, 'scheduled_date');
  const dispatchNow = payload?.dispatch_now !== false && payload?.dispatch_now !== 'false';
  const revenue = assertNumber(payload?.revenue ?? 0, 'revenue', { min: 0, max: 1000000000 });
  const sourceLat = optionalNumber(payload?.source_lat, 'source_lat', { min: -90, max: 90 });
  const sourceLng = optionalNumber(payload?.source_lng, 'source_lng', { min: -180, max: 180 });
  const destLat = optionalNumber(payload?.dest_lat, 'dest_lat', { min: -90, max: 90 });
  const destLng = optionalNumber(payload?.dest_lng, 'dest_lng', { min: -180, max: 180 });
  const notes = optionalString(payload?.notes, 1000);

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM public.create_or_dispatch_trip(
        $1, $2, $3, $4, $5, $6, $7, COALESCE($8::date, CURRENT_DATE), $9, $10, $11, $12, $13, $14, $15
      )`,
      [
        vehicleId,
        driverId,
        source,
        destination,
        cargoType,
        cargoWeight,
        plannedDist,
        scheduledDate,
        dispatchNow,
        revenue,
        sourceLat,
        sourceLng,
        destLat,
        destLng,
        notes,
      ],
    );
    return rows[0];
  });
}

export async function dispatchDraftTrip(pool, actorId, tripIdRaw) {
  const tripId = assertUuid(tripIdRaw, 'trip id');
  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query('SELECT * FROM public.dispatch_draft_trip($1)', [tripId]);
    return rows[0];
  });
}

export async function completeTrip(pool, actorId, tripIdRaw, payload) {
  const tripId = assertUuid(tripIdRaw, 'trip id');
  const endOdo = optionalNumber(payload?.end_odometer_km, 'end_odometer_km', { min: 0, max: 10000000 });
  const actualDist = optionalNumber(payload?.actual_distance_km, 'actual_distance_km', { min: 0, max: 100000 });
  const fuelConsumed = assertNumber(payload?.fuel_consumed_l ?? 0, 'fuel_consumed_l', { min: 0, max: 100000 });
  const revenue = optionalNumber(payload?.revenue, 'revenue', { min: 0, max: 1000000000 });
  const notes = optionalString(payload?.notes, 1000);

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM public.complete_trip($1, $2, $3, $4, $5, $6)',
      [tripId, endOdo, actualDist, fuelConsumed, revenue, notes],
    );
    return rows[0];
  });
}

export async function cancelTrip(pool, actorId, tripIdRaw, payload) {
  const tripId = assertUuid(tripIdRaw, 'trip id');
  const reason = optionalString(payload?.reason, 500);
  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query('SELECT * FROM public.cancel_trip($1, $2)', [tripId, reason]);
    return rows[0];
  });
}

/* ---------------- LOCATIONS (SIMULATED GPS TELEMETRY) ---------------- */

export async function listVehicleLocations(pool, { vehicleId, tripId, limit = 120 } = {}) {
  const safeLimit = Math.min(300, Math.max(1, Number(limit) || 120));
  const conds = [];
  const params = [];
  if (vehicleId) {
    params.push(assertUuid(vehicleId, 'vehicle_id'));
    conds.push(`vehicle_id = $${params.length}`);
  }
  if (tripId) {
    params.push(assertUuid(tripId, 'trip_id'));
    conds.push(`trip_id = $${params.length}`);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  params.push(safeLimit);

  const { rows } = await pool.query(
    `SELECT * FROM public.vehicle_locations ${where} ORDER BY recorded_at DESC LIMIT $${params.length}`,
    params,
  );
  return rows;
}

export async function recordSimulatedLocation(pool, actorId, payload) {
  const vehicleId = assertUuid(payload?.vehicle_id, 'vehicle_id');
  const tripId = payload?.trip_id ? assertUuid(payload.trip_id, 'trip_id') : null;
  const lat = assertNumber(payload?.latitude, 'latitude', { min: -90, max: 90 });
  const lng = assertNumber(payload?.longitude, 'longitude', { min: -180, max: 180 });
  const speed = assertNumber(payload?.speed_kmh ?? 45, 'speed_kmh', { min: 0, max: 300 });
  const heading = assertNumber(payload?.heading_deg ?? 0, 'heading_deg', { min: 0, max: 360 });
  const label = optionalString(payload?.location_label ?? payload?.label, 180);

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM public.record_simulated_location($1, $2, $3, $4, $5, $6, $7)',
      [vehicleId, tripId, lat, lng, speed, heading, label],
    );
    return rows[0];
  });
}

/* ---------------- MAINTENANCE ---------------- */

export async function listMaintenanceRecords(pool, { status, limit = 100 } = {}) {
  const safeLimit = Math.min(250, Math.max(1, Number(limit) || 100));
  const params = [];
  let where = '';
  if (status && status !== 'all') {
    assertEnum(status, ['Scheduled', 'In Progress', 'Completed', 'Cancelled'], 'status');
    params.push(status);
    where = 'WHERE m.status = $1';
  }
  params.push(safeLimit);

  const { rows } = await pool.query(
    `SELECT m.*,
       json_build_object('registration_number', v.registration_number, 'model', v.model, 'status', v.status) AS vehicle
     FROM public.maintenance_records m
     JOIN public.vehicles v ON v.id = m.vehicle_id
     ${where}
     ORDER BY m.service_date DESC, m.created_at DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows;
}

export async function startMaintenance(pool, actorId, payload) {
  const vehicleId = assertUuid(payload?.vehicle_id, 'vehicle_id');
  const category = assertEnum(payload?.category ?? 'Preventive', MAINT_CATEGORIES, 'category');
  const issue = assertNonEmptyString(payload?.issue_description, 'issue_description', 2, 500);
  const cost = assertNumber(payload?.cost ?? 0, 'cost', { min: 0, max: 100000000 });
  const serviceDate = optionalDateISO(payload?.service_date, 'service_date');
  const vendor = optionalString(payload?.vendor_name, 160);
  const notes = optionalString(payload?.notes, 1000);

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM public.start_maintenance($1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), $6, $7)',
      [vehicleId, category, issue, cost, serviceDate, vendor, notes],
    );
    return rows[0];
  });
}

export async function completeMaintenance(pool, actorId, maintenanceIdRaw, payload) {
  const maintenanceId = assertUuid(maintenanceIdRaw, 'maintenance id');
  const finalCost = optionalNumber(payload?.cost ?? payload?.final_cost, 'cost', { min: 0, max: 100000000 });
  const completionDate = optionalDateISO(payload?.completion_date, 'completion_date');
  const notes = optionalString(payload?.notes, 1000);

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM public.complete_maintenance($1, $2, COALESCE($3::date, CURRENT_DATE), $4)',
      [maintenanceId, finalCost, completionDate, notes],
    );
    return rows[0];
  });
}

/* ---------------- FUEL & EXPENSES ---------------- */

export async function getFinanceTripOptions(pool, actorId) {
  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query('SELECT * FROM public.get_finance_trip_options()');
    return rows;
  });
}

export async function listFuelRecords(pool, limit = 100) {
  const safeLimit = Math.min(250, Math.max(1, Number(limit) || 100));
  const { rows } = await pool.query(
    `SELECT f.*, json_build_object('registration_number', v.registration_number) AS vehicle
     FROM public.fuel_records f
     JOIN public.vehicles v ON v.id = f.vehicle_id
     ORDER BY f.fueled_at DESC, f.created_at DESC
     LIMIT $1`,
    [safeLimit],
  );
  return rows;
}

export async function createFuelRecord(pool, actorId, payload) {
  const vehicleId = assertUuid(payload?.vehicle_id, 'vehicle_id');
  const tripId = payload?.trip_id ? assertUuid(payload.trip_id, 'trip_id') : null;
  const fuelType = assertEnum(payload?.fuel_type ?? 'Diesel', RECORD_FUEL_TYPES, 'fuel_type');
  const litres = assertNumber(payload?.litres, 'litres', { min: 0.01, max: 100000 });
  const pricePerLitre = assertNumber(payload?.price_per_litre ?? 0, 'price_per_litre', { min: 0, max: 10000 });
  const odometerKm = optionalNumber(payload?.odometer_km, 'odometer_km', { min: 0, max: 10000000 });
  const stationName = optionalString(payload?.station_name, 160);
  const fueledAt = optionalDateISO(payload?.fueled_at, 'fueled_at');
  const totalCost = Math.round(litres * pricePerLitre * 100) / 100;

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO public.fuel_records
         (vehicle_id, trip_id, fuel_type, litres, price_per_litre, total_cost, odometer_km, station_name, fueled_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::date, CURRENT_DATE), $10)
       RETURNING *`,
      [vehicleId, tripId, fuelType, litres, pricePerLitre, totalCost, odometerKm, stationName, fueledAt, actorId],
    );
    await client.query(
      `SELECT public.log_activity('FUEL_LOGGED', 'fuel', $1, $2, '{}'::jsonb)`,
      [rows[0].id, `Logged ${litres} L ${fuelType} (₹${rows[0].total_cost})`],
    );
    return rows[0];
  });
}

export async function deleteFuelRecord(pool, actorId, id) {
  const fuelId = assertUuid(id, 'fuel record id');
  return withActorTransaction(pool, actorId, async (client) => {
    const { rowCount } = await client.query('DELETE FROM public.fuel_records WHERE id = $1', [fuelId]);
    if (rowCount === 0) throw notFound('Fuel record not found.');
    await client.query(
      `SELECT public.log_activity('FUEL_DELETED', 'fuel', $1, 'Deleted fuel record', '{}'::jsonb)`,
      [fuelId],
    );
    return { deleted: true, id: fuelId };
  });
}

export async function listExpenseRecords(pool, limit = 100) {
  const safeLimit = Math.min(250, Math.max(1, Number(limit) || 100));
  const { rows } = await pool.query(
    `SELECT e.*, json_build_object('registration_number', v.registration_number) AS vehicle
     FROM public.expense_records e
     JOIN public.vehicles v ON v.id = e.vehicle_id
     ORDER BY e.expense_date DESC, e.created_at DESC
     LIMIT $1`,
    [safeLimit],
  );
  return rows;
}

export async function createExpenseRecord(pool, actorId, payload) {
  const vehicleId = assertUuid(payload?.vehicle_id, 'vehicle_id');
  const tripId = payload?.trip_id ? assertUuid(payload.trip_id, 'trip_id') : null;
  const driverId = payload?.driver_id ? assertUuid(payload.driver_id, 'driver_id') : null;
  const category = assertEnum(payload?.category, EXPENSE_CATEGORIES, 'category');
  const amount = assertNumber(payload?.amount, 'amount', { min: 0, max: 100000000 });
  const expenseDate = optionalDateISO(payload?.expense_date, 'expense_date');
  const description = optionalString(payload?.description, 500);

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO public.expense_records
         (vehicle_id, trip_id, driver_id, category, amount, expense_date, description, created_by)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE), $7, $8)
       RETURNING *`,
      [vehicleId, tripId, driverId, category, amount, expenseDate, description, actorId],
    );
    await client.query(
      `SELECT public.log_activity('EXPENSE_LOGGED', 'expense', $1, $2, '{}'::jsonb)`,
      [rows[0].id, `Recorded ${category} expense (₹${rows[0].amount})`],
    );
    return rows[0];
  });
}

export async function deleteExpenseRecord(pool, actorId, id) {
  const expId = assertUuid(id, 'expense record id');
  return withActorTransaction(pool, actorId, async (client) => {
    const { rowCount } = await client.query('DELETE FROM public.expense_records WHERE id = $1', [expId]);
    if (rowCount === 0) throw notFound('Expense record not found.');
    await client.query(
      `SELECT public.log_activity('EXPENSE_DELETED', 'expense', $1, 'Deleted operational expense record', '{}'::jsonb)`,
      [expId],
    );
    return { deleted: true, id: expId };
  });
}

export async function getFinanceOverview(pool, actorId) {
  const [vehicles, trips, fuels, expenses, maintRes] = await Promise.all([
    pool.query('SELECT id, registration_number, model, fuel_type, odometer_km FROM public.vehicles ORDER BY registration_number'),
    getFinanceTripOptions(pool, actorId),
    listFuelRecords(pool, 100),
    listExpenseRecords(pool, 100),
    pool.query(`SELECT vehicle_id, cost, status FROM public.maintenance_records WHERE status <> 'Cancelled'`),
  ]);

  return {
    vehicles: vehicles.rows,
    trips,
    fuels,
    expenses,
    maintenance: maintRes.rows,
  };
}

/* ---------------- REPORTS & ANALYTICS ---------------- */

export async function getAnalyticsReport(pool, actorId, { startDate, endDate, vehicleId } = {}) {
  const start = optionalDateISO(startDate, 'start_date');
  const end = optionalDateISO(endDate, 'end_date');
  const vid = vehicleId ? assertUuid(vehicleId, 'vehicle_id') : null;

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      'SELECT public.get_analytics_report($1::date, $2::date, $3::uuid) AS report',
      [start, end, vid],
    );
    return rows[0]?.report || {};
  });
}

export function buildAnalyticsCsv(report) {
  const headers = [
    'Vehicle',
    'Model',
    'Distance (km)',
    'Fuel (L)',
    'Efficiency (km/L)',
    'Fuel Cost (INR)',
    'Maintenance Cost (INR)',
    'Other Expenses (INR)',
    'Revenue (INR)',
    'ROI (%)',
  ];
  const rows = (report?.vehicles || []).map((v) => {
    const cost = Number(v.fuel_cost || 0) + Number(v.maintenance_cost || 0) + Number(v.other_cost || 0);
    const eff = Number(v.fuel_litres) > 0 ? Number((Number(v.distance_km) / Number(v.fuel_litres)).toFixed(2)) : 0;
    const roi =
      Number(v.acquisition_cost) > 0
        ? Number((((Number(v.revenue || 0) - cost) / Number(v.acquisition_cost)) * 100).toFixed(2))
        : 0;
    return [
      v.registration_number,
      v.model,
      Number(v.distance_km || 0),
      Number(v.fuel_litres || 0),
      eff,
      Number(v.fuel_cost || 0),
      Number(v.maintenance_cost || 0),
      Number(v.other_cost || 0),
      Number(v.revenue || 0),
      roi,
    ];
  });
  return [headers, ...rows]
    .map((r) => r.map((cell) => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(','))
    .join('\n');
}

/* ---------------- SETTINGS & MANAGER USER MANAGEMENT ---------------- */

export async function updateOwnProfile(pool, actorId, payload) {
  const fullName = assertNonEmptyString(payload?.full_name, 'full_name', 2, 120);
  const phone = optionalString(payload?.phone, 40);
  const prefs = payload?.notification_prefs;
  if (prefs !== undefined && (typeof prefs !== 'object' || prefs === null || Array.isArray(prefs))) {
    throw badRequest('notification_prefs must be a JSON object.');
  }

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query(
      `UPDATE public.profiles
       SET full_name = $2,
           phone = $3,
           notification_prefs = COALESCE($4::jsonb, notification_prefs)
       WHERE id = $1
       RETURNING id, email, full_name, phone, avatar_url, notification_prefs, is_active`,
      [actorId, fullName, phone, prefs ? JSON.stringify(prefs) : null],
    );
    if (rows.length === 0) throw notFound('Profile not found.');
    return rows[0];
  });
}

export async function listManagedUsers(pool) {
  const { rows } = await pool.query(
    `SELECT p.id, p.email, p.full_name, p.phone, p.is_active, p.created_at, p.updated_at, ur.role
     FROM public.profiles p
     JOIN public.user_roles ur ON ur.user_id = p.id
     ORDER BY p.created_at DESC`,
  );
  return rows;
}

export async function provisionManagedUser(pool, actorId, payload) {
  const email = assertEmail(payload?.email);
  const password = assertPassword(payload?.password);
  const fullName = assertNonEmptyString(payload?.full_name || email.split('@')[0], 'full_name', 2, 120);
  const phone = optionalString(payload?.phone, 40);
  const role = assertEnum(payload?.role ?? 'Dispatcher', VALID_ROLES, 'role');
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  return withActorTransaction(pool, actorId, async (client) => {
    const dup = await client.query('SELECT id FROM public.users WHERE lower(email) = $1 LIMIT 1', [email]);
    if (dup.rows.length > 0) {
      throw conflict('An account with this email already exists.', 'DUPLICATE_EMAIL');
    }

    const userRes = await client.query(
      `INSERT INTO public.users (email, password_hash, email_verified, email_confirmed_at, raw_user_meta_data)
       VALUES ($1, $2, true, now(), $3::jsonb)
       RETURNING id, email, created_at`,
      [email, passwordHash, JSON.stringify({ full_name: fullName })],
    );
    const newUserId = userRes.rows[0].id;

    await client.query(
      `UPDATE public.profiles SET full_name = $2, phone = $3, is_active = true WHERE id = $1`,
      [newUserId, fullName, phone],
    );

    await client.query(
      `INSERT INTO public.user_roles (user_id, role, assigned_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, assigned_by = EXCLUDED.assigned_by`,
      [newUserId, role, actorId],
    );

    await client.query(
      `SELECT public.log_activity('USER_PROVISIONED', 'user_role', $1, $2, $3::jsonb)`,
      [newUserId, `Provisioned user ${email} with role ${role}`, JSON.stringify({ email, role })],
    );

    return {
      id: newUserId,
      email,
      full_name: fullName,
      phone,
      role,
      is_active: true,
      created_at: userRes.rows[0].created_at,
    };
  });
}

export async function updateManagedUserRole(pool, actorId, targetUserIdRaw, payload) {
  const targetUserId = assertUuid(targetUserIdRaw, 'user id');
  const role = assertEnum(payload?.role, VALID_ROLES, 'role');
  const isActive = typeof payload?.is_active === 'boolean' ? payload.is_active : null;

  return withActorTransaction(pool, actorId, async (client) => {
    const targetExists = await client.query('SELECT id FROM public.users WHERE id = $1', [targetUserId]);
    if (targetExists.rows.length === 0) throw notFound('Target user not found.');

    const { rows } = await client.query(
      'SELECT * FROM public.admin_assign_user_role($1, $2, $3)',
      [targetUserId, role, isActive],
    );

    if (isActive === false) {
      await client.query(
        'UPDATE public.auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
        [targetUserId],
      );
    }

    return rows[0];
  });
}
