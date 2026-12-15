-- TransitOps Smart Transport Operations Platform
-- Migration 0004: Idempotent Operational Seed Data (No Auth Passwords/Hardcoded Users)

INSERT INTO public.vehicles (id, registration_number, model, vehicle_type, capacity_kg, odometer_km, acquisition_cost, region, fuel_type, status, is_active, notes)
VALUES
  ('11111111-1111-4111-8111-000000000001', 'TS 08 HK 2058', 'Ashok Leyland Viking', 'Bus', 5000, 84500, 3200000, 'Hyderabad', 'Diesel', 'On Trip', true, 'Intercity highway coach'),
  ('11111111-1111-4111-8111-000000000002', 'AP 09 XY 4521', 'Tata 407 Gold', 'Truck', 5000, 62400, 1800000, 'Vijayawada', 'Diesel', 'Available', true, 'Regional freight carrier'),
  ('11111111-1111-4111-8111-000000000003', 'TS 10 AB 7788', 'Force Traveller Van-05', 'Van', 1200, 12400, 950000, 'Hyderabad', 'Diesel', 'Available', true, 'Urban express cargo van'),
  ('11111111-1111-4111-8111-000000000004', 'KA 01 MN 1212', 'Eicher Pro 3015', 'Truck', 9000, 110200, 2800000, 'Bengaluru', 'Diesel', 'In Shop', true, 'Scheduled brake & axle service'),
  ('11111111-1111-4111-8111-000000000005', 'MH 12 PQ 8890', 'BharatBenz 1923C', 'Truck', 12000, 48900, 3650000, 'Pune', 'Diesel', 'Available', true, 'Heavy corridor logistics'),
  ('11111111-1111-4111-8111-000000000006', 'TN 09 CD 3341', 'Tata Ace EV', 'Mini Truck', 750, 9150, 1050000, 'Chennai', 'Electric', 'Available', true, 'Zero-emission last mile unit')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.drivers (id, full_name, license_number, license_category, license_expiry, phone, email, region, safety_score, status, is_active)
VALUES
  ('22222222-2222-4222-8222-000000000001', 'Ramesh Kumar', 'TS12345678', 'Heavy Vehicle', '2027-11-30', '+91 9876543210', 'ramesh.k@fleet.local', 'Hyderabad', 96.00, 'On Trip', true),
  ('22222222-2222-4222-8222-000000000002', 'Suresh Rao', 'TS56874512', 'Heavy Vehicle', '2027-08-15', '+91 9988776655', 'suresh.r@fleet.local', 'Vijayawada', 92.00, 'Available', true),
  ('22222222-2222-4222-8222-000000000003', 'Mahesh Verma', 'TS47896521', 'Light Vehicle', '2027-03-05', '+91 9000011111', 'mahesh.v@fleet.local', 'Hyderabad', 88.00, 'Available', true),
  ('22222222-2222-4222-8222-000000000004', 'Alex Johnson', 'DL99887766', 'Light Vehicle', '2028-03-20', '+91 9000099999', 'alex.j@fleet.local', 'Bengaluru', 94.00, 'Off Duty', true),
  ('22222222-2222-4222-8222-000000000005', 'Vikram Deshmukh', 'MH14902311', 'Heavy Vehicle', '2027-10-12', '+91 9823011223', 'vikram.d@fleet.local', 'Pune', 91.50, 'Available', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.driver_safety_records (id, driver_id, record_type, severity, title, description, score_delta, occurred_at, resolved)
VALUES
  ('33333333-3333-4333-8333-000000000001', '22222222-2222-4222-8222-000000000001', 'Commendation', 'Low', 'Zero-incident highway quarter', 'Completed 12,000 km with zero harsh braking alerts.', 2.00, CURRENT_DATE - 18, true),
  ('33333333-3333-4333-8333-000000000002', '22222222-2222-4222-8222-000000000003', 'Violation', 'Medium', 'Minor speed threshold alert', 'Exceeded 80 km/h corridor cap on NH-65 for 2 minutes.', -4.00, CURRENT_DATE - 10, true),
  ('33333333-3333-4333-8333-000000000003', '22222222-2222-4222-8222-000000000002', 'Training', 'Low', 'Defensive wet-weather driving', 'Completed annual monsoon safety refresher.', 1.50, CURRENT_DATE - 25, true)
ON CONFLICT (id) DO NOTHING;

-- Trips: 1 active Dispatched, 2 Completed, 1 Draft
INSERT INTO public.trips (
  id, trip_code, vehicle_id, driver_id, source, destination,
  source_lat, source_lng, dest_lat, dest_lng,
  cargo_type, cargo_weight_kg, planned_distance_km, actual_distance_km,
  scheduled_date, dispatched_at, completed_at, start_odometer_km, end_odometer_km,
  fuel_consumed_l, revenue, status, notes
)
VALUES
  (
    '44444444-4444-4444-8444-000000000001', 'TRP-2026-0901',
    '11111111-1111-4111-8111-000000000001', '22222222-2222-4222-8222-000000000001',
    'Hyderabad', 'Vijayawada', 17.385044, 78.486671, 16.506174, 80.648015,
    'Passengers', 3500, 275, NULL,
    CURRENT_DATE, now() - interval '3 hours', NULL, 84500, NULL,
    38, 34500, 'Dispatched', 'NH-65 Express Corridor'
  ),
  (
    '44444444-4444-4444-8444-000000000002', 'TRP-2026-0898',
    '11111111-1111-4111-8111-000000000002', '22222222-2222-4222-8222-000000000002',
    'Vijayawada', 'Visakhapatnam', 16.506174, 80.648015, 17.686815, 83.218482,
    'Electronics', 4200, 350, 354,
    CURRENT_DATE - 7, now() - interval '7 days', now() - interval '6 days', 62046, 62400,
    58, 48000, 'Completed', 'Delivered ahead of schedule'
  ),
  (
    '44444444-4444-4444-8444-000000000003', 'TRP-2026-0899',
    '11111111-1111-4111-8111-000000000005', '22222222-2222-4222-8222-000000000005',
    'Pune', 'Mumbai', 18.520430, 73.856744, 19.075984, 72.877656,
    'Medical Supplies', 6800, 150, 152,
    CURRENT_DATE - 3, now() - interval '3 days', now() - interval '2 days', 48748, 48900,
    29, 32000, 'Completed', 'Cold-chain priority freight'
  ),
  (
    '44444444-4444-4444-8444-000000000004', 'TRP-2026-0902',
    '11111111-1111-4111-8111-000000000003', '22222222-2222-4222-8222-000000000003',
    'Hyderabad', 'Warangal', 17.385044, 78.486671, 17.968901, 79.594054,
    'Food', 850, 148, NULL,
    CURRENT_DATE + 1, NULL, NULL, NULL, NULL,
    0, 16500, 'Draft', 'Scheduled morning dispatch'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.trip_assignments (id, trip_id, vehicle_id, driver_id, assignment_status, assigned_at, released_at)
VALUES
  ('55555555-5555-4555-8555-000000000001', '44444444-4444-4444-8444-000000000001', '11111111-1111-4111-8111-000000000001', '22222222-2222-4222-8222-000000000001', 'Active', now() - interval '3 hours', NULL),
  ('55555555-5555-4555-8555-000000000002', '44444444-4444-4444-8444-000000000002', '11111111-1111-4111-8111-000000000002', '22222222-2222-4222-8222-000000000002', 'Completed', now() - interval '7 days', now() - interval '6 days'),
  ('55555555-5555-4555-8555-000000000003', '44444444-4444-4444-8444-000000000003', '11111111-1111-4111-8111-000000000005', '22222222-2222-4222-8222-000000000005', 'Completed', now() - interval '3 days', now() - interval '2 days'),
  ('55555555-5555-4555-8555-000000000004', '44444444-4444-4444-8444-000000000004', '11111111-1111-4111-8111-000000000003', '22222222-2222-4222-8222-000000000003', 'Scheduled', now(), NULL)
ON CONFLICT (id) DO NOTHING;

-- Maintenance records
INSERT INTO public.maintenance_records (id, vehicle_id, category, issue_description, cost, service_date, completion_date, status, vendor_name, notes)
VALUES
  ('66666666-6666-4666-8666-000000000001', '11111111-1111-4111-8111-000000000004', 'Tire & Brake', 'Air brake valve replacement & rotor inspection', 18500, CURRENT_DATE - 1, NULL, 'In Progress', 'Bengaluru Heavy Motors', 'Parts installed; road test pending'),
  ('66666666-6666-4666-8666-000000000002', '11111111-1111-4111-8111-000000000002', 'Preventive', '10,000 km synthetic oil & filter service', 7200, CURRENT_DATE - 20, CURRENT_DATE - 19, 'Completed', 'Sri Sai Fleet Service', 'Passed multipoint check')
ON CONFLICT (id) DO NOTHING;

-- Fuel records
INSERT INTO public.fuel_records (id, vehicle_id, trip_id, fuel_type, litres, price_per_litre, total_cost, odometer_km, station_name, fueled_at)
VALUES
  ('77777777-7777-4777-8777-000000000001', '11111111-1111-4111-8111-000000000001', '44444444-4444-4444-8444-000000000001', 'Diesel', 38.00, 97.50, 3705.00, 84500, 'HPCL Suryapet Highway', CURRENT_DATE),
  ('77777777-7777-4777-8777-000000000002', '11111111-1111-4111-8111-000000000002', '44444444-4444-4444-8444-000000000002', 'Diesel', 58.00, 96.80, 5614.40, 62046, 'IOCL Vijayawada Bypass', CURRENT_DATE - 7),
  ('77777777-7777-4777-8777-000000000003', '11111111-1111-4111-8111-000000000005', '44444444-4444-4444-8444-000000000003', 'Diesel', 29.00, 94.20, 2731.80, 48748, 'BPCL Lonavala Expressway', CURRENT_DATE - 3)
ON CONFLICT (id) DO NOTHING;

-- Expense records
INSERT INTO public.expense_records (id, vehicle_id, trip_id, driver_id, category, amount, expense_date, description)
VALUES
  ('88888888-8888-4888-8888-000000000001', '11111111-1111-4111-8111-000000000001', '44444444-4444-4444-8444-000000000001', '22222222-2222-4222-8222-000000000001', 'Toll', 1200, CURRENT_DATE, 'NH-65 Pantangi & Korlapahad FASTag tolls'),
  ('88888888-8888-4888-8888-000000000002', '11111111-1111-4111-8111-000000000002', '44444444-4444-4444-8444-000000000002', '22222222-2222-4222-8222-000000000002', 'Driver Allowance', 1500, CURRENT_DATE - 6, 'Overnight corridor bata'),
  ('88888888-8888-4888-8888-000000000003', '11111111-1111-4111-8111-000000000005', '44444444-4444-4444-8444-000000000003', '22222222-2222-4222-8222-000000000005', 'Toll', 950, CURRENT_DATE - 3, 'Mumbai-Pune Expressway commercial toll')
ON CONFLICT (id) DO NOTHING;

-- Simulated vehicle GPS positions (explicitly flagged is_simulated = true)
INSERT INTO public.vehicle_locations (id, vehicle_id, trip_id, latitude, longitude, speed_kmh, heading_deg, location_label, is_simulated, recorded_at)
VALUES
  ('99999999-9999-4999-8999-000000000001', '11111111-1111-4111-8111-000000000001', '44444444-4444-4444-8444-000000000001', 17.132500, 79.620800, 62.5, 112, 'Suryapet NH-65 (Simulated En-Route)', true, now() - interval '15 minutes'),
  ('99999999-9999-4999-8999-000000000002', '11111111-1111-4111-8111-000000000002', NULL, 16.506174, 80.648015, 0.0, 0, 'Vijayawada Hub (Simulated)', true, now() - interval '2 hours'),
  ('99999999-9999-4999-8999-000000000003', '11111111-1111-4111-8111-000000000003', NULL, 17.385044, 78.486671, 0.0, 0, 'Hyderabad Depot (Simulated)', true, now() - interval '1 hour'),
  ('99999999-9999-4999-8999-000000000004', '11111111-1111-4111-8111-000000000004', NULL, 12.971599, 77.594566, 0.0, 0, 'Bengaluru Service Bay (Simulated)', true, now() - interval '4 hours'),
  ('99999999-9999-4999-8999-000000000005', '11111111-1111-4111-8111-000000000005', NULL, 18.520430, 73.856744, 0.0, 0, 'Pune Logistics Park (Simulated)', true, now() - interval '3 hours'),
  ('99999999-9999-4999-8999-000000000006', '11111111-1111-4111-8111-000000000006', NULL, 13.082680, 80.270718, 0.0, 0, 'Chennai Guindy Hub (Simulated)', true, now() - interval '1 hour')
ON CONFLICT (id) DO NOTHING;

-- Initial Activity Logs
INSERT INTO public.activity_logs (id, actor_email, actor_role, action, entity_type, entity_id, summary)
VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000001', 'system@transitops.app', 'Manager', 'TRIP_DISPATCHED', 'trip', '44444444-4444-4444-8444-000000000001', 'TRP-2026-0901: Hyderabad -> Vijayawada (TS 08 HK 2058, Ramesh Kumar)'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000002', 'system@transitops.app', 'Safety Officer', 'MAINTENANCE_STARTED', 'maintenance', '66666666-6666-4666-8666-000000000001', 'Started Tire & Brake maintenance for KA 01 MN 1212'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000003', 'system@transitops.app', 'Financial Analyst', 'FUEL_LOGGED', 'fuel', '77777777-7777-4777-8777-000000000001', 'Logged 38 L Diesel (₹3,705) for TS 08 HK 2058')
ON CONFLICT (id) DO NOTHING;
