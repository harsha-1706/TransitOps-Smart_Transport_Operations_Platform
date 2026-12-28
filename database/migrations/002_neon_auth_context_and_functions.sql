-- TransitOps Smart Transport Operations Platform
-- Neon Migration 002: Transaction-Local Actor Context, Trusted RBAC Functions, and Transactional Business Logic

-- Read current authenticated user UUID set per transaction by the Express API (`SET LOCAL app.current_user_id = '...'`)
CREATE OR REPLACE FUNCTION public.app_current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$;

-- Trusted role lookup (verifies active profile + role)
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT ur.role
  FROM public.user_roles ur
  JOIN public.profiles p ON p.id = ur.user_id
  WHERE ur.user_id = public.app_current_user_id()
    AND p.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.has_any_role(p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(public.current_user_role() = ANY(p_roles), false);
$$;

CREATE OR REPLACE FUNCTION public.is_manager()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(public.current_user_role() = 'Manager', false);
$$;

-- Prevent non-managers from elevating/modifying their own activation or email
CREATE OR REPLACE FUNCTION public.guard_profile_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF public.app_current_user_id() IS NOT NULL AND NOT public.is_manager() THEN
    IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      RAISE EXCEPTION 'Only Managers can change account activation status.';
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email THEN
      RAISE EXCEPTION 'Email changes must be handled through Account Auth.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_update ON public.profiles;
CREATE TRIGGER trg_profiles_guard_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_update();

-- Provision profile and least-privileged default role ('Dispatcher') on new public.users insert
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''), split_part(COALESCE(NEW.email, 'User'), '@', 1))
  )
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'Dispatcher')
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_public_user_created ON public.users;
CREATE TRIGGER on_public_user_created
  AFTER INSERT ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Activity logging helper
CREATE OR REPLACE FUNCTION public.log_activity(
  p_action text,
  p_entity_type text,
  p_entity_id uuid,
  p_summary text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_email text;
  v_role text;
BEGIN
  v_uid := public.app_current_user_id();
  SELECT email INTO v_email FROM public.profiles WHERE id = v_uid;
  v_role := public.current_user_role();

  INSERT INTO public.activity_logs (actor_id, actor_email, actor_role, action, entity_type, entity_id, summary, metadata)
  VALUES (v_uid, v_email, v_role, p_action, p_entity_type, p_entity_id, p_summary, COALESCE(p_metadata, '{}'::jsonb));
END;
$$;

-- 1. Create or Dispatch Trip atomically with row locks (prevents double-booking & enforces capacity/license)
CREATE OR REPLACE FUNCTION public.create_or_dispatch_trip(
  p_vehicle_id uuid,
  p_driver_id uuid,
  p_source text,
  p_destination text,
  p_cargo_type text DEFAULT 'General Cargo',
  p_cargo_weight_kg numeric DEFAULT 0,
  p_planned_distance_km numeric DEFAULT 10,
  p_scheduled_date date DEFAULT CURRENT_DATE,
  p_dispatch_now boolean DEFAULT true,
  p_revenue numeric DEFAULT 0,
  p_source_lat numeric DEFAULT NULL,
  p_source_lng numeric DEFAULT NULL,
  p_dest_lat numeric DEFAULT NULL,
  p_dest_lng numeric DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS public.trips
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_vehicle public.vehicles;
  v_driver public.drivers;
  v_trip public.trips;
  v_status text;
BEGIN
  v_uid := public.app_current_user_id();
  v_role := public.current_user_role();
  IF v_role NOT IN ('Manager', 'Safety Officer', 'Dispatcher') THEN
    RAISE EXCEPTION 'Unauthorized: role % cannot create or dispatch trips.', COALESCE(v_role, 'none');
  END IF;

  IF p_planned_distance_km IS NULL OR p_planned_distance_km <= 0 THEN
    RAISE EXCEPTION 'Planned distance must be greater than 0 km.';
  END IF;

  IF p_cargo_weight_kg IS NULL OR p_cargo_weight_kg < 0 THEN
    RAISE EXCEPTION 'Cargo weight cannot be negative.';
  END IF;

  SELECT * INTO v_vehicle FROM public.vehicles WHERE id = p_vehicle_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vehicle not found.';
  END IF;

  SELECT * INTO v_driver FROM public.drivers WHERE id = p_driver_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Driver not found.';
  END IF;

  IF v_vehicle.status IN ('In Shop', 'Retired') OR NOT v_vehicle.is_active THEN
    RAISE EXCEPTION 'Vehicle % is % and cannot be assigned to a trip.', v_vehicle.registration_number, v_vehicle.status;
  END IF;

  IF p_dispatch_now AND v_vehicle.status <> 'Available' THEN
    RAISE EXCEPTION 'Vehicle % is currently % and unavailable for immediate dispatch.', v_vehicle.registration_number, v_vehicle.status;
  END IF;

  IF NOT p_dispatch_now AND v_vehicle.status NOT IN ('Available', 'On Trip') THEN
    RAISE EXCEPTION 'Vehicle % is not eligible for scheduling.', v_vehicle.registration_number;
  END IF;

  IF v_driver.status = 'Suspended' OR NOT v_driver.is_active THEN
    RAISE EXCEPTION 'Driver % is % and cannot be assigned.', v_driver.full_name, v_driver.status;
  END IF;

  IF p_dispatch_now AND v_driver.status <> 'Available' THEN
    RAISE EXCEPTION 'Driver % is currently % and unavailable for immediate dispatch.', v_driver.full_name, v_driver.status;
  END IF;

  IF v_driver.license_expiry < CURRENT_DATE THEN
    RAISE EXCEPTION 'Driver % has an expired license (%). Renew before assigning.', v_driver.full_name, v_driver.license_expiry;
  END IF;

  IF p_cargo_weight_kg > v_vehicle.capacity_kg THEN
    RAISE EXCEPTION 'Cargo weight (% kg) exceeds vehicle % capacity (% kg).', p_cargo_weight_kg, v_vehicle.registration_number, v_vehicle.capacity_kg;
  END IF;

  v_status := CASE WHEN p_dispatch_now THEN 'Dispatched' ELSE 'Draft' END;

  INSERT INTO public.trips (
    trip_code, vehicle_id, driver_id, source, destination,
    source_lat, source_lng, dest_lat, dest_lng,
    cargo_type, cargo_weight_kg, planned_distance_km, scheduled_date,
    dispatched_at, start_odometer_km, revenue, status, notes, created_by
  ) VALUES (
    '', p_vehicle_id, p_driver_id, trim(p_source), trim(p_destination),
    p_source_lat, p_source_lng, p_dest_lat, p_dest_lng,
    COALESCE(NULLIF(trim(p_cargo_type), ''), 'General Cargo'),
    p_cargo_weight_kg, p_planned_distance_km, COALESCE(p_scheduled_date, CURRENT_DATE),
    CASE WHEN p_dispatch_now THEN now() ELSE NULL END,
    v_vehicle.odometer_km, COALESCE(p_revenue, 0), v_status, p_notes, v_uid
  )
  RETURNING * INTO v_trip;

  INSERT INTO public.trip_assignments (
    trip_id, vehicle_id, driver_id, assignment_status, assigned_by, assigned_at
  ) VALUES (
    v_trip.id, p_vehicle_id, p_driver_id,
    CASE WHEN p_dispatch_now THEN 'Active' ELSE 'Scheduled' END,
    v_uid, now()
  );

  IF p_dispatch_now THEN
    UPDATE public.vehicles SET status = 'On Trip' WHERE id = p_vehicle_id;
    UPDATE public.drivers SET status = 'On Trip' WHERE id = p_driver_id;

    IF p_source_lat IS NOT NULL AND p_source_lng IS NOT NULL THEN
      INSERT INTO public.vehicle_locations (
        vehicle_id, trip_id, latitude, longitude, speed_kmh, location_label, is_simulated, recorded_by
      ) VALUES (
        p_vehicle_id, v_trip.id, p_source_lat, p_source_lng, 48, trim(p_source) || ' (Dispatch Origin)', true, v_uid
      );
    END IF;
  END IF;

  PERFORM public.log_activity(
    CASE WHEN p_dispatch_now THEN 'TRIP_DISPATCHED' ELSE 'TRIP_SCHEDULED' END,
    'trip',
    v_trip.id,
    format('%s: %s -> %s (%s, %s)', v_trip.trip_code, v_trip.source, v_trip.destination, v_vehicle.registration_number, v_driver.full_name),
    jsonb_build_object('trip_code', v_trip.trip_code, 'vehicle_id', p_vehicle_id, 'driver_id', p_driver_id, 'status', v_status)
  );

  RETURN v_trip;
END;
$$;

-- 2. Dispatch an existing Draft trip atomically
CREATE OR REPLACE FUNCTION public.dispatch_draft_trip(p_trip_id uuid)
RETURNS public.trips
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_trip public.trips;
  v_vehicle public.vehicles;
  v_driver public.drivers;
BEGIN
  v_uid := public.app_current_user_id();
  v_role := public.current_user_role();
  IF v_role NOT IN ('Manager', 'Safety Officer', 'Dispatcher') THEN
    RAISE EXCEPTION 'Unauthorized: role % cannot dispatch trips.', COALESCE(v_role, 'none');
  END IF;

  SELECT * INTO v_trip FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trip not found.';
  END IF;
  IF v_trip.status <> 'Draft' THEN
    RAISE EXCEPTION 'Only Draft trips can be dispatched (current status: %).', v_trip.status;
  END IF;

  SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_trip.vehicle_id FOR UPDATE;
  SELECT * INTO v_driver FROM public.drivers WHERE id = v_trip.driver_id FOR UPDATE;

  IF v_vehicle.status <> 'Available' OR NOT v_vehicle.is_active THEN
    RAISE EXCEPTION 'Vehicle % is % and cannot be dispatched.', v_vehicle.registration_number, v_vehicle.status;
  END IF;
  IF v_driver.status <> 'Available' OR NOT v_driver.is_active THEN
    RAISE EXCEPTION 'Driver % is % and cannot be dispatched.', v_driver.full_name, v_driver.status;
  END IF;
  IF v_driver.license_expiry < CURRENT_DATE THEN
    RAISE EXCEPTION 'Driver % license expired on %.', v_driver.full_name, v_driver.license_expiry;
  END IF;
  IF v_trip.cargo_weight_kg > v_vehicle.capacity_kg THEN
    RAISE EXCEPTION 'Cargo weight exceeds vehicle capacity.';
  END IF;

  UPDATE public.trips
  SET status = 'Dispatched',
      dispatched_at = now(),
      start_odometer_km = COALESCE(start_odometer_km, v_vehicle.odometer_km)
  WHERE id = p_trip_id
  RETURNING * INTO v_trip;

  UPDATE public.trip_assignments
  SET assignment_status = 'Active', assigned_at = now()
  WHERE trip_id = p_trip_id AND assignment_status = 'Scheduled';

  UPDATE public.vehicles SET status = 'On Trip' WHERE id = v_trip.vehicle_id;
  UPDATE public.drivers SET status = 'On Trip' WHERE id = v_trip.driver_id;

  IF v_trip.source_lat IS NOT NULL AND v_trip.source_lng IS NOT NULL THEN
    INSERT INTO public.vehicle_locations (
      vehicle_id, trip_id, latitude, longitude, speed_kmh, location_label, is_simulated, recorded_by
    ) VALUES (
      v_trip.vehicle_id, v_trip.id, v_trip.source_lat, v_trip.source_lng, 45, v_trip.source || ' (Dispatch Origin)', true, v_uid
    );
  END IF;

  PERFORM public.log_activity(
    'TRIP_DISPATCHED',
    'trip',
    v_trip.id,
    format('Dispatched %s: %s -> %s', v_trip.trip_code, v_trip.source, v_trip.destination),
    jsonb_build_object('trip_code', v_trip.trip_code)
  );

  RETURN v_trip;
END;
$$;

-- 3. Complete a Dispatched trip atomically
CREATE OR REPLACE FUNCTION public.complete_trip(
  p_trip_id uuid,
  p_end_odometer_km numeric DEFAULT NULL,
  p_actual_distance_km numeric DEFAULT NULL,
  p_fuel_consumed_l numeric DEFAULT 0,
  p_revenue numeric DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS public.trips
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_trip public.trips;
  v_vehicle public.vehicles;
  v_driver public.drivers;
  v_end_odo numeric;
  v_actual_dist numeric;
BEGIN
  v_uid := public.app_current_user_id();
  v_role := public.current_user_role();
  IF v_role NOT IN ('Manager', 'Safety Officer', 'Dispatcher') THEN
    RAISE EXCEPTION 'Unauthorized: role % cannot complete trips.', COALESCE(v_role, 'none');
  END IF;

  SELECT * INTO v_trip FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trip not found.';
  END IF;
  IF v_trip.status <> 'Dispatched' THEN
    RAISE EXCEPTION 'Only Dispatched trips can be completed (current status: %).', v_trip.status;
  END IF;

  SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_trip.vehicle_id FOR UPDATE;
  SELECT * INTO v_driver FROM public.drivers WHERE id = v_trip.driver_id FOR UPDATE;

  v_actual_dist := COALESCE(p_actual_distance_km, v_trip.planned_distance_km);
  v_end_odo := COALESCE(p_end_odometer_km, COALESCE(v_trip.start_odometer_km, v_vehicle.odometer_km) + v_actual_dist);

  IF v_trip.start_odometer_km IS NOT NULL AND v_end_odo < v_trip.start_odometer_km THEN
    RAISE EXCEPTION 'End odometer (% km) cannot be less than start odometer (% km).', v_end_odo, v_trip.start_odometer_km;
  END IF;

  UPDATE public.trips
  SET status = 'Completed',
      completed_at = now(),
      actual_distance_km = v_actual_dist,
      end_odometer_km = v_end_odo,
      fuel_consumed_l = COALESCE(p_fuel_consumed_l, fuel_consumed_l),
      revenue = COALESCE(p_revenue, revenue),
      notes = COALESCE(p_notes, notes)
  WHERE id = p_trip_id
  RETURNING * INTO v_trip;

  UPDATE public.trip_assignments
  SET assignment_status = 'Completed', released_at = now()
  WHERE trip_id = p_trip_id AND assignment_status IN ('Active', 'Scheduled');

  IF v_vehicle.status = 'On Trip' THEN
    UPDATE public.vehicles
    SET status = CASE WHEN is_active THEN 'Available' ELSE 'Retired' END,
        odometer_km = GREATEST(odometer_km, v_end_odo)
    WHERE id = v_vehicle.id;
  ELSE
    UPDATE public.vehicles
    SET odometer_km = GREATEST(odometer_km, v_end_odo)
    WHERE id = v_vehicle.id;
  END IF;

  IF v_driver.status = 'On Trip' THEN
    UPDATE public.drivers
    SET status = CASE WHEN is_active THEN 'Available' ELSE 'Off Duty' END
    WHERE id = v_driver.id;
  END IF;

  IF v_trip.dest_lat IS NOT NULL AND v_trip.dest_lng IS NOT NULL THEN
    INSERT INTO public.vehicle_locations (
      vehicle_id, trip_id, latitude, longitude, speed_kmh, location_label, is_simulated, recorded_by
    ) VALUES (
      v_trip.vehicle_id, v_trip.id, v_trip.dest_lat, v_trip.dest_lng, 0, v_trip.destination || ' (Completed)', true, v_uid
    );
  END IF;

  PERFORM public.log_activity(
    'TRIP_COMPLETED',
    'trip',
    v_trip.id,
    format('Completed %s: %s -> %s (%s km)', v_trip.trip_code, v_trip.source, v_trip.destination, v_actual_dist),
    jsonb_build_object('trip_code', v_trip.trip_code, 'actual_distance_km', v_actual_dist, 'revenue', v_trip.revenue)
  );

  RETURN v_trip;
END;
$$;

-- 4. Cancel a Draft or Dispatched trip atomically
CREATE OR REPLACE FUNCTION public.cancel_trip(
  p_trip_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS public.trips
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_trip public.trips;
  v_vehicle public.vehicles;
  v_driver public.drivers;
BEGIN
  v_role := public.current_user_role();
  IF v_role NOT IN ('Manager', 'Safety Officer', 'Dispatcher') THEN
    RAISE EXCEPTION 'Unauthorized: role % cannot cancel trips.', COALESCE(v_role, 'none');
  END IF;

  SELECT * INTO v_trip FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trip not found.';
  END IF;
  IF v_trip.status NOT IN ('Draft', 'Dispatched') THEN
    RAISE EXCEPTION 'Only Draft or Dispatched trips can be cancelled (current status: %).', v_trip.status;
  END IF;

  SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_trip.vehicle_id FOR UPDATE;
  SELECT * INTO v_driver FROM public.drivers WHERE id = v_trip.driver_id FOR UPDATE;

  UPDATE public.trips
  SET status = 'Cancelled',
      cancelled_at = now(),
      cancellation_reason = p_reason
  WHERE id = p_trip_id
  RETURNING * INTO v_trip;

  UPDATE public.trip_assignments
  SET assignment_status = 'Cancelled', released_at = now()
  WHERE trip_id = p_trip_id AND assignment_status IN ('Active', 'Scheduled');

  IF v_vehicle.status = 'On Trip' THEN
    UPDATE public.vehicles SET status = 'Available' WHERE id = v_vehicle.id;
  END IF;

  IF v_driver.status = 'On Trip' THEN
    UPDATE public.drivers SET status = 'Available' WHERE id = v_driver.id;
  END IF;

  PERFORM public.log_activity(
    'TRIP_CANCELLED',
    'trip',
    v_trip.id,
    format('Cancelled %s: %s -> %s', v_trip.trip_code, v_trip.source, v_trip.destination),
    jsonb_build_object('trip_code', v_trip.trip_code, 'reason', COALESCE(p_reason, ''))
  );

  RETURN v_trip;
END;
$$;

-- 5. Start Maintenance atomically
CREATE OR REPLACE FUNCTION public.start_maintenance(
  p_vehicle_id uuid,
  p_category text,
  p_issue_description text,
  p_cost numeric DEFAULT 0,
  p_service_date date DEFAULT CURRENT_DATE,
  p_vendor_name text DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS public.maintenance_records
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_vehicle public.vehicles;
  v_maint public.maintenance_records;
BEGIN
  v_uid := public.app_current_user_id();
  v_role := public.current_user_role();
  IF v_role NOT IN ('Manager', 'Safety Officer') THEN
    RAISE EXCEPTION 'Unauthorized: role % cannot start maintenance.', COALESCE(v_role, 'none');
  END IF;

  SELECT * INTO v_vehicle FROM public.vehicles WHERE id = p_vehicle_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vehicle not found.';
  END IF;

  IF v_vehicle.status = 'Retired' OR NOT v_vehicle.is_active THEN
    RAISE EXCEPTION 'Retired vehicle % cannot enter maintenance.', v_vehicle.registration_number;
  END IF;

  IF v_vehicle.status = 'On Trip' THEN
    RAISE EXCEPTION 'Vehicle % is currently On Trip. Complete or cancel the active trip before starting maintenance.', v_vehicle.registration_number;
  END IF;

  INSERT INTO public.maintenance_records (
    vehicle_id, category, issue_description, cost, service_date, status, vendor_name, notes, created_by
  ) VALUES (
    p_vehicle_id,
    COALESCE(NULLIF(trim(p_category), ''), 'Preventive'),
    trim(p_issue_description),
    COALESCE(p_cost, 0),
    COALESCE(p_service_date, CURRENT_DATE),
    'In Progress',
    p_vendor_name,
    p_notes,
    v_uid
  )
  RETURNING * INTO v_maint;

  UPDATE public.vehicles SET status = 'In Shop' WHERE id = p_vehicle_id;

  INSERT INTO public.notifications (target_role, severity, title, message, entity_type, entity_id)
  VALUES (
    'Dispatcher',
    'warning',
    'Vehicle Entered Maintenance',
    format('%s moved to In Shop (%s: %s).', v_vehicle.registration_number, v_maint.category, v_maint.issue_description),
    'maintenance',
    v_maint.id
  );

  PERFORM public.log_activity(
    'MAINTENANCE_STARTED',
    'maintenance',
    v_maint.id,
    format('Started %s maintenance for %s: %s', v_maint.category, v_vehicle.registration_number, v_maint.issue_description),
    jsonb_build_object('vehicle_id', p_vehicle_id, 'cost', v_maint.cost)
  );

  RETURN v_maint;
END;
$$;

-- 6. Complete Maintenance atomically
CREATE OR REPLACE FUNCTION public.complete_maintenance(
  p_maintenance_id uuid,
  p_final_cost numeric DEFAULT NULL,
  p_completion_date date DEFAULT CURRENT_DATE,
  p_notes text DEFAULT NULL
)
RETURNS public.maintenance_records
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_maint public.maintenance_records;
  v_vehicle public.vehicles;
  v_other_open integer;
BEGIN
  v_role := public.current_user_role();
  IF v_role NOT IN ('Manager', 'Safety Officer') THEN
    RAISE EXCEPTION 'Unauthorized: role % cannot complete maintenance.', COALESCE(v_role, 'none');
  END IF;

  SELECT * INTO v_maint FROM public.maintenance_records WHERE id = p_maintenance_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Maintenance record not found.';
  END IF;
  IF v_maint.status <> 'In Progress' THEN
    RAISE EXCEPTION 'Only In Progress maintenance records can be completed.';
  END IF;

  SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_maint.vehicle_id FOR UPDATE;

  UPDATE public.maintenance_records
  SET status = 'Completed',
      cost = COALESCE(p_final_cost, cost),
      completion_date = GREATEST(service_date, COALESCE(p_completion_date, CURRENT_DATE)),
      notes = COALESCE(p_notes, notes)
  WHERE id = p_maintenance_id
  RETURNING * INTO v_maint;

  SELECT count(*) INTO v_other_open
  FROM public.maintenance_records
  WHERE vehicle_id = v_vehicle.id AND status = 'In Progress' AND id <> p_maintenance_id;

  IF v_other_open = 0 AND v_vehicle.status = 'In Shop' AND v_vehicle.is_active THEN
    UPDATE public.vehicles SET status = 'Available' WHERE id = v_vehicle.id;
  END IF;

  PERFORM public.log_activity(
    'MAINTENANCE_COMPLETED',
    'maintenance',
    v_maint.id,
    format('Completed maintenance for %s (Cost: ₹%s)', v_vehicle.registration_number, v_maint.cost),
    jsonb_build_object('vehicle_id', v_vehicle.id, 'cost', v_maint.cost)
  );

  RETURN v_maint;
END;
$$;

-- 7. Record Driver Safety Event & adjust safety score atomically
CREATE OR REPLACE FUNCTION public.record_driver_safety_event(
  p_driver_id uuid,
  p_record_type text,
  p_severity text,
  p_title text,
  p_description text DEFAULT NULL,
  p_score_delta numeric DEFAULT 0,
  p_occurred_at date DEFAULT CURRENT_DATE
)
RETURNS public.driver_safety_records
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_driver public.drivers;
  v_rec public.driver_safety_records;
  v_new_score numeric;
BEGIN
  v_uid := public.app_current_user_id();
  v_role := public.current_user_role();
  IF v_role NOT IN ('Manager', 'Safety Officer') THEN
    RAISE EXCEPTION 'Unauthorized: role % cannot record safety events.', COALESCE(v_role, 'none');
  END IF;

  SELECT * INTO v_driver FROM public.drivers WHERE id = p_driver_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Driver not found.';
  END IF;

  INSERT INTO public.driver_safety_records (
    driver_id, record_type, severity, title, description, score_delta, occurred_at, recorded_by
  ) VALUES (
    p_driver_id, p_record_type, COALESCE(p_severity, 'Medium'), trim(p_title), p_description,
    COALESCE(p_score_delta, 0), COALESCE(p_occurred_at, CURRENT_DATE), v_uid
  )
  RETURNING * INTO v_rec;

  v_new_score := LEAST(100, GREATEST(0, v_driver.safety_score + COALESCE(p_score_delta, 0)));
  UPDATE public.drivers SET safety_score = v_new_score WHERE id = p_driver_id;

  IF p_severity = 'Critical' OR v_new_score < 70 THEN
    INSERT INTO public.notifications (target_role, severity, title, message, entity_type, entity_id)
    VALUES (
      'Safety Officer',
      'danger',
      'Driver Safety Alert',
      format('%s recorded "%s" (%s). Safety score is now %s%%.', v_driver.full_name, v_rec.title, p_severity, v_new_score),
      'safety_record',
      v_rec.id
    );
  END IF;

  PERFORM public.log_activity(
    'SAFETY_EVENT_RECORDED',
    'safety_record',
    v_rec.id,
    format('%s (%s) for %s: %s (Score %s -> %s)', p_record_type, p_severity, v_driver.full_name, v_rec.title, v_driver.safety_score, v_new_score),
    jsonb_build_object('driver_id', p_driver_id, 'score_delta', p_score_delta, 'new_score', v_new_score)
  );

  RETURN v_rec;
END;
$$;

-- 8. Record Simulated Vehicle Telemetry
CREATE OR REPLACE FUNCTION public.record_simulated_location(
  p_vehicle_id uuid,
  p_trip_id uuid DEFAULT NULL,
  p_latitude numeric DEFAULT NULL,
  p_longitude numeric DEFAULT NULL,
  p_speed_kmh numeric DEFAULT 45,
  p_heading_deg numeric DEFAULT 0,
  p_label text DEFAULT NULL
)
RETURNS public.vehicle_locations
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_loc public.vehicle_locations;
BEGIN
  v_uid := public.app_current_user_id();
  v_role := public.current_user_role();
  IF v_role NOT IN ('Manager', 'Safety Officer', 'Dispatcher') THEN
    RAISE EXCEPTION 'Unauthorized: role % cannot update simulated telemetry.', COALESCE(v_role, 'none');
  END IF;

  INSERT INTO public.vehicle_locations (
    vehicle_id, trip_id, latitude, longitude, speed_kmh, heading_deg, location_label, is_simulated, recorded_by
  ) VALUES (
    p_vehicle_id, p_trip_id, p_latitude, p_longitude, COALESCE(p_speed_kmh, 0), COALESCE(p_heading_deg, 0),
    COALESCE(p_label, 'Simulated GPS Ping'), true, v_uid
  )
  RETURNING * INTO v_loc;

  RETURN v_loc;
END;
$$;

-- 9. Manager-only Role Assignment RPC
CREATE OR REPLACE FUNCTION public.admin_assign_user_role(
  p_target_user_id uuid,
  p_new_role text,
  p_is_active boolean DEFAULT NULL
)
RETURNS public.user_roles
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_role_row public.user_roles;
  v_manager_count integer;
  v_target_current_role text;
BEGIN
  v_uid := public.app_current_user_id();
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Forbidden: only Managers can assign or modify user roles.';
  END IF;

  IF p_new_role NOT IN ('Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst') THEN
    RAISE EXCEPTION 'Invalid role: %', p_new_role;
  END IF;

  SELECT role INTO v_target_current_role FROM public.user_roles WHERE user_id = p_target_user_id;
  IF v_target_current_role = 'Manager' AND (p_new_role <> 'Manager' OR p_is_active = false) THEN
    SELECT count(*) INTO v_manager_count
    FROM public.user_roles ur
    JOIN public.profiles p ON p.id = ur.user_id
    WHERE ur.role = 'Manager' AND p.is_active = true;

    IF v_manager_count <= 1 THEN
      RAISE EXCEPTION 'Cannot demote or deactivate the last active Manager.';
    END IF;
  END IF;

  INSERT INTO public.user_roles (user_id, role, assigned_by)
  VALUES (p_target_user_id, p_new_role, v_uid)
  ON CONFLICT (user_id) DO UPDATE
    SET role = EXCLUDED.role,
        assigned_by = v_uid
  RETURNING * INTO v_role_row;

  IF p_is_active IS NOT NULL THEN
    UPDATE public.profiles SET is_active = p_is_active WHERE id = p_target_user_id;
  END IF;

  PERFORM public.log_activity(
    'USER_ROLE_UPDATED',
    'user_role',
    p_target_user_id,
    format('Updated user role to %s', p_new_role),
    jsonb_build_object('target_user_id', p_target_user_id, 'new_role', p_new_role)
  );

  RETURN v_role_row;
END;
$$;

-- 10. Real-time Database Dashboard Summary
CREATE OR REPLACE FUNCTION public.get_dashboard_summary(
  p_region text DEFAULT NULL,
  p_vehicle_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_res jsonb;
BEGIN
  v_role := public.current_user_role();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  WITH filtered_vehicles AS (
    SELECT *
    FROM public.vehicles
    WHERE (p_region IS NULL OR p_region = '' OR region = p_region)
      AND (p_vehicle_type IS NULL OR p_vehicle_type = '' OR vehicle_type = p_vehicle_type)
  ),
  vehicle_stats AS (
    SELECT
      count(*) AS total_vehicles,
      count(*) FILTER (WHERE status = 'Available') AS available_vehicles,
      count(*) FILTER (WHERE status = 'On Trip') AS on_trip_vehicles,
      count(*) FILTER (WHERE status = 'In Shop') AS in_shop_vehicles,
      count(*) FILTER (WHERE status = 'Retired') AS retired_vehicles
    FROM filtered_vehicles
  ),
  driver_stats AS (
    SELECT
      count(*) AS total_drivers,
      count(*) FILTER (WHERE status = 'Available' AND license_expiry >= CURRENT_DATE) AS available_drivers,
      count(*) FILTER (WHERE status = 'On Trip') AS on_trip_drivers,
      count(*) FILTER (WHERE status = 'Suspended') AS suspended_drivers,
      count(*) FILTER (WHERE license_expiry < CURRENT_DATE) AS expired_licenses
    FROM public.drivers
  ),
  trip_stats AS (
    SELECT
      count(*) FILTER (WHERE t.status = 'Dispatched') AS active_trips,
      count(*) FILTER (WHERE t.status = 'Draft') AS draft_trips,
      count(*) FILTER (WHERE t.status = 'Completed') AS completed_trips,
      count(*) FILTER (WHERE t.status = 'Cancelled') AS cancelled_trips,
      COALESCE(sum(t.revenue) FILTER (WHERE t.status = 'Completed'), 0) AS completed_revenue
    FROM public.trips t
    JOIN filtered_vehicles fv ON fv.id = t.vehicle_id
  )
  SELECT jsonb_build_object(
    'total_vehicles', vs.total_vehicles,
    'available_vehicles', vs.available_vehicles,
    'on_trip_vehicles', vs.on_trip_vehicles,
    'in_shop_vehicles', vs.in_shop_vehicles,
    'retired_vehicles', vs.retired_vehicles,
    'total_drivers', ds.total_drivers,
    'available_drivers', ds.available_drivers,
    'on_trip_drivers', ds.on_trip_drivers,
    'suspended_drivers', ds.suspended_drivers,
    'expired_licenses', ds.expired_licenses,
    'active_trips', ts.active_trips,
    'draft_trips', ts.draft_trips,
    'completed_trips', ts.completed_trips,
    'cancelled_trips', ts.cancelled_trips,
    'fleet_utilization_pct', CASE
      WHEN (vs.total_vehicles - vs.retired_vehicles) > 0
      THEN round((vs.on_trip_vehicles::numeric / (vs.total_vehicles - vs.retired_vehicles)::numeric) * 100, 1)
      ELSE 0
    END
  ) INTO v_res
  FROM vehicle_stats vs, driver_stats ds, trip_stats ts;

  RETURN v_res;
END;
$$;

-- 11. Minimal Trip Options for Financial Analyst
CREATE OR REPLACE FUNCTION public.get_finance_trip_options()
RETURNS TABLE (
  id uuid,
  trip_code text,
  vehicle_id uuid,
  source text,
  destination text,
  scheduled_date date,
  planned_distance_km numeric,
  actual_distance_km numeric,
  revenue numeric,
  status text
)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_any_role(ARRAY['Manager', 'Financial Analyst']) THEN
    RAISE EXCEPTION 'Unauthorized: financial trip lookup requires Manager or Financial Analyst role.';
  END IF;

  RETURN QUERY
  SELECT t.id, t.trip_code, t.vehicle_id, t.source, t.destination, t.scheduled_date,
         t.planned_distance_km, t.actual_distance_km, t.revenue, t.status
  FROM public.trips t
  ORDER BY t.scheduled_date DESC, t.created_at DESC
  LIMIT 250;
END;
$$;

-- 12. Comprehensive Analytics Report (Manager & Financial Analyst only)
CREATE OR REPLACE FUNCTION public.get_analytics_report(
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_vehicle_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_start date := COALESCE(p_start_date, CURRENT_DATE - 180);
  v_end date := COALESCE(p_end_date, CURRENT_DATE + 30);
  v_result jsonb;
BEGIN
  IF NOT public.has_any_role(ARRAY['Manager', 'Financial Analyst']) THEN
    RAISE EXCEPTION 'Unauthorized: analytics reports require Manager or Financial Analyst role.';
  END IF;

  WITH trip_agg AS (
    SELECT
      count(*) AS total_trips,
      count(*) FILTER (WHERE status = 'Completed') AS completed_trips,
      count(*) FILTER (WHERE status = 'Dispatched') AS active_trips,
      count(*) FILTER (WHERE status = 'Cancelled') AS cancelled_trips,
      COALESCE(sum(COALESCE(actual_distance_km, planned_distance_km)) FILTER (WHERE status IN ('Completed', 'Dispatched')), 0) AS total_distance_km,
      COALESCE(sum(revenue) FILTER (WHERE status IN ('Completed', 'Dispatched')), 0) AS total_revenue
    FROM public.trips
    WHERE scheduled_date BETWEEN v_start AND v_end
      AND (p_vehicle_id IS NULL OR vehicle_id = p_vehicle_id)
  ),
  fuel_agg AS (
    SELECT
      COALESCE(sum(litres), 0) AS total_litres,
      COALESCE(sum(total_cost), 0) AS total_fuel_cost
    FROM public.fuel_records
    WHERE fueled_at BETWEEN v_start AND v_end
      AND (p_vehicle_id IS NULL OR vehicle_id = p_vehicle_id)
  ),
  maint_agg AS (
    SELECT
      COALESCE(sum(cost), 0) AS total_maintenance_cost,
      count(*) AS maintenance_count
    FROM public.maintenance_records
    WHERE service_date BETWEEN v_start AND v_end
      AND status <> 'Cancelled'
      AND (p_vehicle_id IS NULL OR vehicle_id = p_vehicle_id)
  ),
  exp_agg AS (
    SELECT
      COALESCE(sum(amount), 0) AS total_other_expenses
    FROM public.expense_records
    WHERE expense_date BETWEEN v_start AND v_end
      AND (p_vehicle_id IS NULL OR vehicle_id = p_vehicle_id)
  ),
  per_vehicle AS (
    SELECT
      v.id,
      v.registration_number,
      v.model,
      v.vehicle_type,
      v.status,
      v.acquisition_cost,
      COALESCE((SELECT sum(COALESCE(t.actual_distance_km, t.planned_distance_km)) FROM public.trips t WHERE t.vehicle_id = v.id AND t.status IN ('Completed','Dispatched') AND t.scheduled_date BETWEEN v_start AND v_end), 0) AS distance_km,
      COALESCE((SELECT sum(t.revenue) FROM public.trips t WHERE t.vehicle_id = v.id AND t.status IN ('Completed','Dispatched') AND t.scheduled_date BETWEEN v_start AND v_end), 0) AS revenue,
      COALESCE((SELECT sum(f.litres) FROM public.fuel_records f WHERE f.vehicle_id = v.id AND f.fueled_at BETWEEN v_start AND v_end), 0) AS fuel_litres,
      COALESCE((SELECT sum(f.total_cost) FROM public.fuel_records f WHERE f.vehicle_id = v.id AND f.fueled_at BETWEEN v_start AND v_end), 0) AS fuel_cost,
      COALESCE((SELECT sum(m.cost) FROM public.maintenance_records m WHERE m.vehicle_id = v.id AND m.status <> 'Cancelled' AND m.service_date BETWEEN v_start AND v_end), 0) AS maintenance_cost,
      COALESCE((SELECT sum(e.amount) FROM public.expense_records e WHERE e.vehicle_id = v.id AND e.expense_date BETWEEN v_start AND v_end), 0) AS other_cost
    FROM public.vehicles v
    WHERE (p_vehicle_id IS NULL OR v.id = p_vehicle_id)
    ORDER BY v.registration_number
  ),
  monthly_series AS (
    SELECT
      to_char(m_month, 'YYYY-MM') AS month_key,
      COALESCE((SELECT sum(f.total_cost) FROM public.fuel_records f WHERE date_trunc('month', f.fueled_at) = m_month AND (p_vehicle_id IS NULL OR f.vehicle_id = p_vehicle_id)), 0) AS fuel_cost,
      COALESCE((SELECT sum(m.cost) FROM public.maintenance_records m WHERE date_trunc('month', m.service_date) = m_month AND m.status <> 'Cancelled' AND (p_vehicle_id IS NULL OR m.vehicle_id = p_vehicle_id)), 0) AS maintenance_cost,
      COALESCE((SELECT sum(e.amount) FROM public.expense_records e WHERE date_trunc('month', e.expense_date) = m_month AND (p_vehicle_id IS NULL OR e.vehicle_id = p_vehicle_id)), 0) AS other_cost,
      COALESCE((SELECT sum(t.revenue) FROM public.trips t WHERE date_trunc('month', t.scheduled_date) = m_month AND t.status IN ('Completed','Dispatched') AND (p_vehicle_id IS NULL OR t.vehicle_id = p_vehicle_id)), 0) AS revenue
    FROM generate_series(
      date_trunc('month', v_start::timestamp),
      date_trunc('month', v_end::timestamp),
      interval '1 month'
    ) AS m_month
    ORDER BY m_month
  ),
  driver_perf AS (
    SELECT
      d.id,
      d.full_name,
      d.safety_score,
      d.status,
      count(t.id) FILTER (WHERE t.status = 'Completed') AS completed_trips,
      COALESCE(sum(COALESCE(t.actual_distance_km, t.planned_distance_km)) FILTER (WHERE t.status = 'Completed'), 0) AS distance_km
    FROM public.drivers d
    LEFT JOIN public.trips t ON t.driver_id = d.id AND t.scheduled_date BETWEEN v_start AND v_end
    GROUP BY d.id, d.full_name, d.safety_score, d.status
    ORDER BY d.safety_score DESC, completed_trips DESC
  )
  SELECT jsonb_build_object(
    'start_date', v_start,
    'end_date', v_end,
    'summary', jsonb_build_object(
      'total_trips', ta.total_trips,
      'completed_trips', ta.completed_trips,
      'active_trips', ta.active_trips,
      'cancelled_trips', ta.cancelled_trips,
      'total_distance_km', ta.total_distance_km,
      'total_revenue', ta.total_revenue,
      'total_litres', fa.total_litres,
      'total_fuel_cost', fa.total_fuel_cost,
      'total_maintenance_cost', ma.total_maintenance_cost,
      'total_other_expenses', ea.total_other_expenses,
      'total_operational_cost', fa.total_fuel_cost + ma.total_maintenance_cost + ea.total_other_expenses,
      'avg_fuel_efficiency_km_per_l', CASE WHEN fa.total_litres > 0 THEN round(ta.total_distance_km / fa.total_litres, 2) ELSE 0 END
    ),
    'vehicles', COALESCE((SELECT jsonb_agg(row_to_json(pv)) FROM per_vehicle pv), '[]'::jsonb),
    'monthly', COALESCE((SELECT jsonb_agg(row_to_json(ms)) FROM monthly_series ms), '[]'::jsonb),
    'drivers', COALESCE((SELECT jsonb_agg(row_to_json(dp)) FROM driver_perf dp), '[]'::jsonb)
  ) INTO v_result
  FROM trip_agg ta, fuel_agg fa, maint_agg ma, exp_agg ea;

  RETURN v_result;
END;
$$;
