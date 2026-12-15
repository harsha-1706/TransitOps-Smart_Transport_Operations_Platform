-- TransitOps Smart Transport Operations Platform
-- Migration 0002: Authentication Triggers, Trusted RBAC Functions, and Row Level Security (RLS)

-- Trusted role lookup (SECURITY DEFINER avoids RLS recursion on user_roles/profiles)
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT ur.role
  FROM public.user_roles ur
  JOIN public.profiles p ON p.id = ur.user_id
  WHERE ur.user_id = auth.uid()
    AND p.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.has_any_role(p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT COALESCE(public.current_user_role() = ANY(p_roles), false);
$$;

CREATE OR REPLACE FUNCTION public.is_manager()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT COALESCE(public.current_user_role() = 'Manager', false);
$$;

-- Prevent non-managers from elevating/modifying their own activation or email arbitrarily via profile update
CREATE OR REPLACE FUNCTION public.guard_profile_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_manager() THEN
    IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      RAISE EXCEPTION 'Only Managers can change account activation status.';
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email THEN
      RAISE EXCEPTION 'Email changes must be handled through Supabase Auth.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_profiles_guard_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_update();

-- Provision profile and least-privileged default role ('Dispatcher') on new auth.users signup.
-- NEVER reads client-supplied metadata for role assignment to prevent privilege escalation.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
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

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Enable RLS on every application table
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_safety_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maintenance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fuel_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_logs ENABLE ROW LEVEL SECURITY;

-- 1. profiles policies
CREATE POLICY profiles_select_own_or_manager ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_manager());

CREATE POLICY profiles_update_own_or_manager ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid() OR public.is_manager())
  WITH CHECK (id = auth.uid() OR public.is_manager());

CREATE POLICY profiles_insert_manager ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (public.is_manager());

CREATE POLICY profiles_delete_manager ON public.profiles
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 2. user_roles policies (only Managers can modify roles; users can view their own role)
CREATE POLICY user_roles_select_own_or_manager ON public.user_roles
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_manager());

CREATE POLICY user_roles_insert_manager ON public.user_roles
  FOR INSERT TO authenticated
  WITH CHECK (public.is_manager());

CREATE POLICY user_roles_update_manager ON public.user_roles
  FOR UPDATE TO authenticated
  USING (public.is_manager())
  WITH CHECK (public.is_manager());

CREATE POLICY user_roles_delete_manager ON public.user_roles
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 3. vehicles policies (All 4 roles can read; Manager, Safety Officer, Dispatcher can create/edit; Manager can delete)
CREATE POLICY vehicles_select_authorized ON public.vehicles
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst']));

CREATE POLICY vehicles_insert_ops ON public.vehicles
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY vehicles_update_ops ON public.vehicles
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']))
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY vehicles_delete_manager ON public.vehicles
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 4. drivers policies (Manager, Safety Officer, Dispatcher only; Financial Analyst denied)
CREATE POLICY drivers_select_ops ON public.drivers
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY drivers_insert_ops ON public.drivers
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY drivers_update_ops ON public.drivers
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']))
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY drivers_delete_manager ON public.drivers
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 5. driver_safety_records policies
CREATE POLICY safety_records_select_ops ON public.driver_safety_records
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY safety_records_insert_safety ON public.driver_safety_records
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer']));

CREATE POLICY safety_records_update_safety ON public.driver_safety_records
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer']))
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer']));

CREATE POLICY safety_records_delete_manager ON public.driver_safety_records
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 6. trips policies (Manager, Safety Officer, Dispatcher)
CREATE POLICY trips_select_ops ON public.trips
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY trips_insert_ops ON public.trips
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY trips_update_ops ON public.trips
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']))
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY trips_delete_manager ON public.trips
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 7. trip_assignments policies
CREATE POLICY trip_assignments_select_ops ON public.trip_assignments
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY trip_assignments_insert_ops ON public.trip_assignments
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY trip_assignments_update_ops ON public.trip_assignments
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']))
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY trip_assignments_delete_manager ON public.trip_assignments
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 8. vehicle_locations policies
CREATE POLICY vehicle_locations_select_ops ON public.vehicle_locations
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY vehicle_locations_insert_ops ON public.vehicle_locations
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Dispatcher']));

CREATE POLICY vehicle_locations_delete_manager ON public.vehicle_locations
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 9. maintenance_records policies (Manager, Safety Officer write; Financial Analyst read-only; Dispatcher denied)
CREATE POLICY maintenance_select_authorized ON public.maintenance_records
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer', 'Financial Analyst']));

CREATE POLICY maintenance_insert_safety ON public.maintenance_records
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer']));

CREATE POLICY maintenance_update_safety ON public.maintenance_records
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Safety Officer']))
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Safety Officer']));

CREATE POLICY maintenance_delete_manager ON public.maintenance_records
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 10. fuel_records policies (Manager & Financial Analyst only; Dispatcher & Safety Officer denied)
CREATE POLICY fuel_select_finance ON public.fuel_records
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Financial Analyst']));

CREATE POLICY fuel_insert_finance ON public.fuel_records
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Financial Analyst']));

CREATE POLICY fuel_update_finance ON public.fuel_records
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Financial Analyst']))
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Financial Analyst']));

CREATE POLICY fuel_delete_finance ON public.fuel_records
  FOR DELETE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Financial Analyst']));

-- 11. expense_records policies (Manager & Financial Analyst only; Dispatcher & Safety Officer denied)
CREATE POLICY expense_select_finance ON public.expense_records
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Financial Analyst']));

CREATE POLICY expense_insert_finance ON public.expense_records
  FOR INSERT TO authenticated
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Financial Analyst']));

CREATE POLICY expense_update_finance ON public.expense_records
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Financial Analyst']))
  WITH CHECK (public.has_any_role(ARRAY['Manager', 'Financial Analyst']));

CREATE POLICY expense_delete_finance ON public.expense_records
  FOR DELETE TO authenticated
  USING (public.has_any_role(ARRAY['Manager', 'Financial Analyst']));

-- 12. notifications policies
CREATE POLICY notifications_select_target ON public.notifications
  FOR SELECT TO authenticated
  USING (
    public.is_manager()
    OR user_id = auth.uid()
    OR (user_id IS NULL AND (target_role IS NULL OR target_role = public.current_user_role()))
  );

CREATE POLICY notifications_update_target ON public.notifications
  FOR UPDATE TO authenticated
  USING (
    public.is_manager()
    OR user_id = auth.uid()
    OR (user_id IS NULL AND (target_role IS NULL OR target_role = public.current_user_role()))
  )
  WITH CHECK (
    public.is_manager()
    OR user_id = auth.uid()
    OR (user_id IS NULL AND (target_role IS NULL OR target_role = public.current_user_role()))
  );

CREATE POLICY notifications_insert_manager ON public.notifications
  FOR INSERT TO authenticated
  WITH CHECK (public.is_manager());

CREATE POLICY notifications_delete_manager ON public.notifications
  FOR DELETE TO authenticated
  USING (public.is_manager());

-- 13. activity_logs policies (scoped by role domain)
CREATE POLICY activity_logs_select_scoped ON public.activity_logs
  FOR SELECT TO authenticated
  USING (
    public.is_manager()
    OR (public.current_user_role() = 'Dispatcher' AND entity_type IN ('vehicle', 'driver', 'trip', 'location'))
    OR (public.current_user_role() = 'Safety Officer' AND entity_type IN ('vehicle', 'driver', 'safety_record', 'trip', 'maintenance', 'location'))
    OR (public.current_user_role() = 'Financial Analyst' AND entity_type IN ('vehicle', 'maintenance', 'fuel', 'expense'))
  );

CREATE POLICY activity_logs_insert_authenticated ON public.activity_logs
  FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role() IS NOT NULL);
