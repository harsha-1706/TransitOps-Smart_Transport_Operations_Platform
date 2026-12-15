-- TransitOps Smart Transport Operations Platform
-- Migration 0005: Restrict RPC EXECUTE privileges (revoke anon/public access)

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_profile_update() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;

REVOKE ALL ON FUNCTION public.has_any_role(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_any_role(text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.is_manager() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_manager() TO authenticated;

REVOKE ALL ON FUNCTION public.log_activity(text, text, uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_activity(text, text, uuid, text, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.create_or_dispatch_trip(uuid, uuid, text, text, text, numeric, numeric, date, boolean, numeric, numeric, numeric, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_or_dispatch_trip(uuid, uuid, text, text, text, numeric, numeric, date, boolean, numeric, numeric, numeric, numeric, numeric, text) TO authenticated;

REVOKE ALL ON FUNCTION public.dispatch_draft_trip(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_draft_trip(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.complete_trip(uuid, numeric, numeric, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_trip(uuid, numeric, numeric, numeric, numeric, text) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_trip(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_trip(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.start_maintenance(uuid, text, text, numeric, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_maintenance(uuid, text, text, numeric, date, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.complete_maintenance(uuid, numeric, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_maintenance(uuid, numeric, date, text) TO authenticated;

REVOKE ALL ON FUNCTION public.record_driver_safety_event(uuid, text, text, text, text, numeric, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_driver_safety_event(uuid, text, text, text, text, numeric, date) TO authenticated;

REVOKE ALL ON FUNCTION public.record_simulated_location(uuid, uuid, numeric, numeric, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_simulated_location(uuid, uuid, numeric, numeric, numeric, numeric, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_assign_user_role(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_assign_user_role(uuid, text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.get_dashboard_summary(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_dashboard_summary(text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_finance_trip_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_finance_trip_options() TO authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_report(date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_report(date, date, uuid) TO authenticated;
