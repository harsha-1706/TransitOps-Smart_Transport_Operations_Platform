-- TransitOps Smart Transport Operations Platform
-- Neon Migration 001: Core Normalized PostgreSQL 17 Schema (Application-Owned Auth + 13 Domain Tables)

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Shared updated_at trigger function
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 0. Application-Owned Users Table (replaces Supabase auth.users)
CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  email_verified boolean NOT NULL DEFAULT false,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_users_email_nonempty CHECK (length(trim(email)) >= 3)
);

CREATE INDEX IF NOT EXISTS idx_users_email_lower ON public.users (lower(email));

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Password Reset Tokens Table (replaces Supabase Auth recovery emails)
CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_user ON public.password_reset_tokens (user_id, expires_at DESC);

-- 1. User Profiles (1:1 with public.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  full_name text NOT NULL DEFAULT '',
  phone text,
  avatar_url text,
  notification_prefs jsonb NOT NULL DEFAULT jsonb_build_object(
    'license_expiry', true,
    'maintenance_alerts', true,
    'trip_updates', true,
    'email_digest', false
  ),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. Trusted Role Assignment Table
CREATE TABLE IF NOT EXISTS public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst')),
  assigned_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_roles_role ON public.user_roles (role);

CREATE TRIGGER trg_user_roles_updated_at
  BEFORE UPDATE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3. Vehicles Registry
CREATE TABLE IF NOT EXISTS public.vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_number text NOT NULL UNIQUE,
  model text NOT NULL,
  vehicle_type text NOT NULL CHECK (vehicle_type IN ('Bus', 'Truck', 'Van', 'Mini Truck', 'Trailer')),
  capacity_kg numeric(12,2) NOT NULL CHECK (capacity_kg > 0),
  odometer_km numeric(12,2) NOT NULL DEFAULT 0 CHECK (odometer_km >= 0),
  acquisition_cost numeric(14,2) NOT NULL DEFAULT 0 CHECK (acquisition_cost >= 0),
  region text NOT NULL DEFAULT 'Hyderabad',
  fuel_type text NOT NULL DEFAULT 'Diesel' CHECK (fuel_type IN ('Diesel', 'Petrol', 'CNG', 'Electric', 'Hybrid')),
  status text NOT NULL DEFAULT 'Available' CHECK (status IN ('Available', 'On Trip', 'In Shop', 'Retired')),
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_vehicles_reg_nonempty CHECK (length(trim(registration_number)) >= 3),
  CONSTRAINT chk_vehicles_model_nonempty CHECK (length(trim(model)) >= 2)
);

CREATE INDEX IF NOT EXISTS idx_vehicles_status ON public.vehicles (status);
CREATE INDEX IF NOT EXISTS idx_vehicles_type ON public.vehicles (vehicle_type);
CREATE INDEX IF NOT EXISTS idx_vehicles_region ON public.vehicles (region);

CREATE OR REPLACE FUNCTION public.normalize_vehicle_row()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.registration_number := upper(regexp_replace(trim(NEW.registration_number), '\s+', ' ', 'g'));
  NEW.model := trim(NEW.model);
  NEW.region := COALESCE(NULLIF(trim(NEW.region), ''), 'Hyderabad');
  IF NEW.status = 'Retired' THEN
    NEW.is_active := false;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_vehicles_normalize
  BEFORE INSERT OR UPDATE ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.normalize_vehicle_row();

CREATE TRIGGER trg_vehicles_updated_at
  BEFORE UPDATE ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. Drivers Registry
CREATE TABLE IF NOT EXISTS public.drivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL,
  license_number text NOT NULL UNIQUE,
  license_category text NOT NULL DEFAULT 'Heavy Vehicle',
  license_expiry date NOT NULL,
  phone text NOT NULL,
  email text,
  region text NOT NULL DEFAULT 'Hyderabad',
  safety_score numeric(5,2) NOT NULL DEFAULT 95.00 CHECK (safety_score >= 0 AND safety_score <= 100),
  status text NOT NULL DEFAULT 'Available' CHECK (status IN ('Available', 'On Trip', 'Off Duty', 'Suspended')),
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_drivers_name_nonempty CHECK (length(trim(full_name)) >= 2),
  CONSTRAINT chk_drivers_license_nonempty CHECK (length(trim(license_number)) >= 4)
);

CREATE INDEX IF NOT EXISTS idx_drivers_status ON public.drivers (status);
CREATE INDEX IF NOT EXISTS idx_drivers_expiry ON public.drivers (license_expiry);
CREATE INDEX IF NOT EXISTS idx_drivers_region ON public.drivers (region);

CREATE OR REPLACE FUNCTION public.normalize_driver_row()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.full_name := trim(NEW.full_name);
  NEW.license_number := upper(regexp_replace(trim(NEW.license_number), '\s+', '', 'g'));
  NEW.phone := trim(NEW.phone);
  NEW.region := COALESCE(NULLIF(trim(NEW.region), ''), 'Hyderabad');
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_drivers_normalize
  BEFORE INSERT OR UPDATE ON public.drivers
  FOR EACH ROW EXECUTE FUNCTION public.normalize_driver_row();

CREATE TRIGGER trg_drivers_updated_at
  BEFORE UPDATE ON public.drivers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5. Driver Safety Records & Violations
CREATE TABLE IF NOT EXISTS public.driver_safety_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id uuid NOT NULL REFERENCES public.drivers(id) ON DELETE CASCADE,
  record_type text NOT NULL CHECK (record_type IN ('Violation', 'Incident', 'Inspection', 'Commendation', 'Training')),
  severity text NOT NULL DEFAULT 'Medium' CHECK (severity IN ('Low', 'Medium', 'High', 'Critical')),
  title text NOT NULL,
  description text,
  score_delta numeric(5,2) NOT NULL DEFAULT 0 CHECK (score_delta >= -100 AND score_delta <= 100),
  occurred_at date NOT NULL DEFAULT CURRENT_DATE,
  resolved boolean NOT NULL DEFAULT false,
  recorded_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_safety_records_driver ON public.driver_safety_records (driver_id, occurred_at DESC);

CREATE TRIGGER trg_safety_records_updated_at
  BEFORE UPDATE ON public.driver_safety_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 6. Trips
CREATE SEQUENCE IF NOT EXISTS public.trip_code_seq START WITH 1001 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS public.trips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_code text NOT NULL UNIQUE,
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  driver_id uuid NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
  source text NOT NULL,
  destination text NOT NULL,
  source_lat numeric(9,6),
  source_lng numeric(9,6),
  dest_lat numeric(9,6),
  dest_lng numeric(9,6),
  cargo_type text NOT NULL DEFAULT 'General Cargo',
  cargo_weight_kg numeric(12,2) NOT NULL DEFAULT 0 CHECK (cargo_weight_kg >= 0),
  planned_distance_km numeric(10,2) NOT NULL CHECK (planned_distance_km > 0),
  actual_distance_km numeric(10,2) CHECK (actual_distance_km >= 0),
  scheduled_date date NOT NULL DEFAULT CURRENT_DATE,
  dispatched_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  start_odometer_km numeric(12,2) CHECK (start_odometer_km >= 0),
  end_odometer_km numeric(12,2) CHECK (end_odometer_km >= 0),
  fuel_consumed_l numeric(10,2) NOT NULL DEFAULT 0 CHECK (fuel_consumed_l >= 0),
  revenue numeric(14,2) NOT NULL DEFAULT 0 CHECK (revenue >= 0),
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Dispatched', 'Completed', 'Cancelled')),
  cancellation_reason text,
  notes text,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_trips_odometer CHECK (end_odometer_km IS NULL OR start_odometer_km IS NULL OR end_odometer_km >= start_odometer_km)
);

CREATE INDEX IF NOT EXISTS idx_trips_status ON public.trips (status);
CREATE INDEX IF NOT EXISTS idx_trips_vehicle ON public.trips (vehicle_id, scheduled_date DESC);
CREATE INDEX IF NOT EXISTS idx_trips_driver ON public.trips (driver_id, scheduled_date DESC);
CREATE INDEX IF NOT EXISTS idx_trips_date ON public.trips (scheduled_date DESC);

CREATE OR REPLACE FUNCTION public.assign_trip_code()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.trip_code IS NULL OR length(trim(NEW.trip_code)) = 0 THEN
    NEW.trip_code := 'TRP-' || to_char(COALESCE(NEW.scheduled_date, CURRENT_DATE), 'YYYY') || '-' || lpad(nextval('public.trip_code_seq')::text, 4, '0');
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_trips_assign_code
  BEFORE INSERT ON public.trips
  FOR EACH ROW EXECUTE FUNCTION public.assign_trip_code();

CREATE TRIGGER trg_trips_updated_at
  BEFORE UPDATE ON public.trips
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 7. Trip Assignments (concurrency-safe allocation ledger)
CREATE TABLE IF NOT EXISTS public.trip_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  driver_id uuid NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
  assignment_status text NOT NULL DEFAULT 'Scheduled' CHECK (assignment_status IN ('Scheduled', 'Active', 'Completed', 'Cancelled')),
  assigned_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_trip_assignments_active_vehicle
  ON public.trip_assignments (vehicle_id)
  WHERE assignment_status = 'Active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_trip_assignments_active_driver
  ON public.trip_assignments (driver_id)
  WHERE assignment_status = 'Active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_trip_assignments_trip_open
  ON public.trip_assignments (trip_id)
  WHERE assignment_status IN ('Scheduled', 'Active');

CREATE TRIGGER trg_trip_assignments_updated_at
  BEFORE UPDATE ON public.trip_assignments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 8. Vehicle Locations (telemetry / clearly flagged simulated GPS history)
CREATE TABLE IF NOT EXISTS public.vehicle_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  trip_id uuid REFERENCES public.trips(id) ON DELETE SET NULL,
  latitude numeric(9,6) NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude numeric(9,6) NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  speed_kmh numeric(6,2) NOT NULL DEFAULT 0 CHECK (speed_kmh >= 0),
  heading_deg numeric(5,2) NOT NULL DEFAULT 0 CHECK (heading_deg >= 0 AND heading_deg <= 360),
  location_label text,
  is_simulated boolean NOT NULL DEFAULT true,
  recorded_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vehicle_locations_vehicle_time
  ON public.vehicle_locations (vehicle_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_vehicle_locations_trip_time
  ON public.vehicle_locations (trip_id, recorded_at DESC);

-- 9. Maintenance Records
CREATE TABLE IF NOT EXISTS public.maintenance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  category text NOT NULL DEFAULT 'Preventive' CHECK (
    category IN ('Preventive', 'Repair', 'Inspection', 'Tire & Brake', 'Engine & Transmission', 'Electrical', 'Bodywork', 'Other')
  ),
  issue_description text NOT NULL,
  cost numeric(12,2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  service_date date NOT NULL DEFAULT CURRENT_DATE,
  completion_date date,
  status text NOT NULL DEFAULT 'In Progress' CHECK (status IN ('Scheduled', 'In Progress', 'Completed', 'Cancelled')),
  vendor_name text,
  notes text,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_maintenance_dates CHECK (completion_date IS NULL OR completion_date >= service_date)
);

CREATE INDEX IF NOT EXISTS idx_maintenance_vehicle_status
  ON public.maintenance_records (vehicle_id, status);
CREATE INDEX IF NOT EXISTS idx_maintenance_date
  ON public.maintenance_records (service_date DESC);

CREATE TRIGGER trg_maintenance_updated_at
  BEFORE UPDATE ON public.maintenance_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 10. Fuel Records
CREATE TABLE IF NOT EXISTS public.fuel_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  trip_id uuid REFERENCES public.trips(id) ON DELETE SET NULL,
  fuel_type text NOT NULL DEFAULT 'Diesel' CHECK (fuel_type IN ('Diesel', 'Petrol', 'CNG', 'Electric')),
  litres numeric(10,2) NOT NULL CHECK (litres > 0),
  price_per_litre numeric(10,2) NOT NULL DEFAULT 0 CHECK (price_per_litre >= 0),
  total_cost numeric(12,2) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  odometer_km numeric(12,2) CHECK (odometer_km >= 0),
  station_name text,
  fueled_at date NOT NULL DEFAULT CURRENT_DATE,
  notes text,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fuel_vehicle_date ON public.fuel_records (vehicle_id, fueled_at DESC);
CREATE INDEX IF NOT EXISTS idx_fuel_trip ON public.fuel_records (trip_id);

CREATE OR REPLACE FUNCTION public.compute_fuel_totals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.price_per_litre > 0 AND (NEW.total_cost IS NULL OR NEW.total_cost = 0 OR TG_OP = 'INSERT' OR NEW.litres IS DISTINCT FROM OLD.litres OR NEW.price_per_litre IS DISTINCT FROM OLD.price_per_litre) THEN
    NEW.total_cost := round(NEW.litres * NEW.price_per_litre, 2);
  ELSIF NEW.total_cost > 0 AND NEW.price_per_litre = 0 AND NEW.litres > 0 THEN
    NEW.price_per_litre := round(NEW.total_cost / NEW.litres, 2);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_fuel_compute_totals
  BEFORE INSERT OR UPDATE ON public.fuel_records
  FOR EACH ROW EXECUTE FUNCTION public.compute_fuel_totals();

CREATE TRIGGER trg_fuel_updated_at
  BEFORE UPDATE ON public.fuel_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 11. Operational Expense Records
CREATE TABLE IF NOT EXISTS public.expense_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  trip_id uuid REFERENCES public.trips(id) ON DELETE SET NULL,
  driver_id uuid REFERENCES public.drivers(id) ON DELETE SET NULL,
  category text NOT NULL CHECK (
    category IN ('Toll', 'Driver Allowance', 'Parking', 'Permit & Tax', 'Insurance', 'Loading/Unloading', 'Other')
  ),
  amount numeric(12,2) NOT NULL CHECK (amount >= 0),
  expense_date date NOT NULL DEFAULT CURRENT_DATE,
  description text,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_expense_vehicle_date ON public.expense_records (vehicle_id, expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_expense_category ON public.expense_records (category);

CREATE TRIGGER trg_expense_updated_at
  BEFORE UPDATE ON public.expense_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 12. Notifications
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  target_role text CHECK (target_role IN ('Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst')),
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'danger', 'success')),
  title text NOT NULL,
  message text NOT NULL,
  entity_type text,
  entity_id uuid,
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON public.notifications (user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_role_created
  ON public.notifications (target_role, created_at DESC);

-- 13. Activity Logs
CREATE TABLE IF NOT EXISTS public.activity_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  actor_email text,
  actor_role text,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  summary text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON public.activity_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_entity ON public.activity_logs (entity_type, entity_id);
