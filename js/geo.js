import { invokeFunction } from './supabaseClient.js';

// Curated Indian cities & logistics hubs for instant lookup + offline fallback
export const INDIAN_HUBS = [
  { name: 'Hyderabad, Telangana', short_name: 'Hyderabad', lat: 17.385044, lng: 78.486671 },
  { name: 'Vijayawada, Andhra Pradesh', short_name: 'Vijayawada', lat: 16.506174, lng: 80.648015 },
  { name: 'Visakhapatnam, Andhra Pradesh', short_name: 'Visakhapatnam', lat: 17.686815, lng: 83.218482 },
  { name: 'Bengaluru, Karnataka', short_name: 'Bengaluru', lat: 12.971599, lng: 77.594566 },
  { name: 'Chennai, Tamil Nadu', short_name: 'Chennai', lat: 13.082680, lng: 80.270718 },
  { name: 'Pune, Maharashtra', short_name: 'Pune', lat: 18.520430, lng: 73.856744 },
  { name: 'Mumbai, Maharashtra', short_name: 'Mumbai', lat: 19.075984, lng: 72.877656 },
  { name: 'Warangal, Telangana', short_name: 'Warangal', lat: 17.968901, lng: 79.594054 },
  { name: 'Suryapet, Telangana', short_name: 'Suryapet', lat: 17.140499, lng: 79.623871 },
  { name: 'Tirupati, Andhra Pradesh', short_name: 'Tirupati', lat: 13.628756, lng: 79.419179 },
  { name: 'Guntur, Andhra Pradesh', short_name: 'Guntur', lat: 16.306652, lng: 80.436540 },
  { name: 'Kurnool, Andhra Pradesh', short_name: 'Kurnool', lat: 15.828126, lng: 78.037279 },
  { name: 'Nizamabad, Telangana', short_name: 'Nizamabad', lat: 18.672505, lng: 78.094087 },
  { name: 'Karimnagar, Telangana', short_name: 'Karimnagar', lat: 18.438555, lng: 79.128841 },
  { name: 'Delhi NCR, Delhi', short_name: 'Delhi', lat: 28.613939, lng: 77.209021 },
  { name: 'Gurugram, Haryana', short_name: 'Gurugram', lat: 28.459497, lng: 77.026638 },
  { name: 'Jaipur, Rajasthan', short_name: 'Jaipur', lat: 26.912434, lng: 75.787271 },
  { name: 'Ahmedabad, Gujarat', short_name: 'Ahmedabad', lat: 23.022505, lng: 72.571362 },
  { name: 'Surat, Gujarat', short_name: 'Surat', lat: 21.170240, lng: 72.831062 },
  { name: 'Vadodara, Gujarat', short_name: 'Vadodara', lat: 22.307159, lng: 73.181219 },
  { name: 'Nagpur, Maharashtra', short_name: 'Nagpur', lat: 21.145800, lng: 79.088155 },
  { name: 'Nashik, Maharashtra', short_name: 'Nashik', lat: 19.997453, lng: 73.789802 },
  { name: 'Kolkata, West Bengal', short_name: 'Kolkata', lat: 22.572646, lng: 88.363895 },
  { name: 'Bhubaneswar, Odisha', short_name: 'Bhubaneswar', lat: 20.296059, lng: 85.824539 },
  { name: 'Kochi, Kerala', short_name: 'Kochi', lat: 9.931233, lng: 76.267304 },
  { name: 'Coimbatore, Tamil Nadu', short_name: 'Coimbatore', lat: 11.016844, lng: 76.955832 },
  { name: 'Madurai, Tamil Nadu', short_name: 'Madurai', lat: 9.925201, lng: 78.119775 },
  { name: 'Mysuru, Karnataka', short_name: 'Mysuru', lat: 12.295810, lng: 76.639381 },
  { name: 'Hubballi, Karnataka', short_name: 'Hubballi', lat: 15.364708, lng: 75.123955 },
  { name: 'Indore, Madhya Pradesh', short_name: 'Indore', lat: 22.719569, lng: 75.857726 },
  { name: 'Bhopal, Madhya Pradesh', short_name: 'Bhopal', lat: 23.259933, lng: 77.412615 },
  { name: 'Lucknow, Uttar Pradesh', short_name: 'Lucknow', lat: 26.846694, lng: 80.946166 },
  { name: 'Chandigarh, Punjab', short_name: 'Chandigarh', lat: 30.733315, lng: 76.779418 },
  { name: 'Patna, Bihar', short_name: 'Patna', lat: 25.594095, lng: 85.137565 },
  { name: 'Guwahati, Assam', short_name: 'Guwahati', lat: 26.144517, lng: 91.736237 },
];

export function matchLocalHub(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  return INDIAN_HUBS.filter(
    (h) => h.short_name.toLowerCase().includes(q) || h.name.toLowerCase().includes(q),
  ).slice(0, 6);
}

export function findExactHub(name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return null;
  return (
    INDIAN_HUBS.find((h) => h.short_name.toLowerCase() === q || h.name.toLowerCase() === q) ||
    INDIAN_HUBS.find((h) => q.startsWith(h.short_name.toLowerCase())) ||
    null
  );
}

export async function geocodeLocation(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const localMatches = matchLocalHub(q);

  try {
    const res = await invokeFunction('geo-route', { action: 'geocode', query: q });
    const remote = Array.isArray(res?.results) ? res.results : [];
    const seen = new Set(remote.map((r) => r.short_name.toLowerCase()));
    return [...remote, ...localMatches.filter((m) => !seen.has(m.short_name.toLowerCase()))].slice(0, 6);
  } catch {
    return localMatches;
  }
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}

export async function fetchEstimatedRoute(from, to) {
  if (!from || !to || !Number.isFinite(from.lat) || !Number.isFinite(to.lat)) {
    return null;
  }
  try {
    const res = await invokeFunction('geo-route', { action: 'route', from, to });
    if (res?.geometry) {
      return {
        distance_km: res.distance_km,
        duration_min: res.duration_min,
        geometry: res.geometry,
        is_estimated: true,
        source: 'OSRM (Estimated road route, non-live traffic)',
      };
    }
  } catch {
    // Fallback below
  }

  const straightKm = haversineKm(from.lat, from.lng, to.lat, to.lng);
  const estimatedRoadKm = Math.round(straightKm * 1.18 * 10) / 10;
  const estimatedMin = Math.round((estimatedRoadKm / 55) * 60);
  return {
    distance_km: estimatedRoadKm,
    duration_min: estimatedMin,
    geometry: {
      type: 'LineString',
      coordinates: [
        [from.lng, from.lat],
        [to.lng, to.lat],
      ],
    },
    is_estimated: true,
    fallback: true,
    source: 'Estimated corridor (straight-line approximation, non-live traffic)',
  };
}
