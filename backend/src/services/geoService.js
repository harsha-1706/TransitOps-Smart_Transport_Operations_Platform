import { badRequest } from '../utils/errors.js';

const USER_AGENT =
  'TransitOps-SmartTransportPlatform/2.0 (https://github.com/harsha-1706/TransitOps-Smart_Transport_Operations_Platform)';

export const INDIAN_HUBS = [
  { name: 'Hyderabad, Telangana', short_name: 'Hyderabad', lat: 17.385044, lng: 78.486671 },
  { name: 'Vijayawada, Andhra Pradesh', short_name: 'Vijayawada', lat: 16.506174, lng: 80.648015 },
  { name: 'Visakhapatnam, Andhra Pradesh', short_name: 'Visakhapatnam', lat: 17.686815, lng: 83.218482 },
  { name: 'Bengaluru, Karnataka', short_name: 'Bengaluru', lat: 12.971599, lng: 77.594566 },
  { name: 'Chennai, Tamil Nadu', short_name: 'Chennai', lat: 13.08268, lng: 80.270718 },
  { name: 'Pune, Maharashtra', short_name: 'Pune', lat: 18.52043, lng: 73.856744 },
  { name: 'Mumbai, Maharashtra', short_name: 'Mumbai', lat: 19.075984, lng: 72.877656 },
  { name: 'Warangal, Telangana', short_name: 'Warangal', lat: 17.968901, lng: 79.594054 },
  { name: 'Suryapet, Telangana', short_name: 'Suryapet', lat: 17.140499, lng: 79.623871 },
  { name: 'Tirupati, Andhra Pradesh', short_name: 'Tirupati', lat: 13.628756, lng: 79.419179 },
  { name: 'Guntur, Andhra Pradesh', short_name: 'Guntur', lat: 16.306652, lng: 80.43654 },
  { name: 'Kurnool, Andhra Pradesh', short_name: 'Kurnool', lat: 15.828126, lng: 78.037279 },
  { name: 'Nizamabad, Telangana', short_name: 'Nizamabad', lat: 18.672505, lng: 78.094087 },
  { name: 'Karimnagar, Telangana', short_name: 'Karimnagar', lat: 18.438555, lng: 79.128841 },
  { name: 'Delhi NCR, Delhi', short_name: 'Delhi', lat: 28.613939, lng: 77.209021 },
  { name: 'Jaipur, Rajasthan', short_name: 'Jaipur', lat: 26.912434, lng: 75.787271 },
  { name: 'Ahmedabad, Gujarat', short_name: 'Ahmedabad', lat: 23.022505, lng: 72.571362 },
  { name: 'Nagpur, Maharashtra', short_name: 'Nagpur', lat: 21.1458, lng: 79.088155 },
  { name: 'Kolkata, West Bengal', short_name: 'Kolkata', lat: 22.572646, lng: 88.363895 },
  { name: 'Kochi, Kerala', short_name: 'Kochi', lat: 9.931233, lng: 76.267304 },
];

const CACHE_TTL_MS = 5 * 60 * 1000;
const geoCache = new Map();

function getCached(key) {
  const entry = geoCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    geoCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value) {
  if (geoCache.size > 200) {
    const oldestKey = geoCache.keys().next().value;
    if (oldestKey) geoCache.delete(oldestKey);
  }
  geoCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

export function matchLocalHubs(query) {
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

export async function geocodeIndia(rawQuery, fetchFn = fetch) {
  const q = String(rawQuery || '').trim();
  if (q.length < 2) return { results: [], attribution: 'Input too short' };
  if (q.length > 120) {
    throw badRequest('Location query must be 120 characters or fewer.');
  }
  if (/^https?:\/\//i.test(q)) {
    throw badRequest('Location query must be a place name, not a URL.');
  }

  const cacheKey = `geo:${q.toLowerCase()}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  // 1. Nominatim (India)
  try {
    const nomUrl = new URL('https://nominatim.openstreetmap.org/search');
    nomUrl.searchParams.set('q', q);
    nomUrl.searchParams.set('format', 'jsonv2');
    nomUrl.searchParams.set('countrycodes', 'in');
    nomUrl.searchParams.set('limit', '5');
    nomUrl.searchParams.set('addressdetails', '1');

    const res = await fetchFn(nomUrl.toString(), {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = await res.json();
      const results = (Array.isArray(data) ? data : []).map((item) => ({
        name: item.display_name,
        short_name: item.name || item.display_name?.split(',')[0] || q,
        lat: Number(item.lat),
        lng: Number(item.lon),
      }));
      if (results.length > 0) {
        const out = { results, attribution: 'OpenStreetMap Nominatim' };
        setCached(cacheKey, out);
        return out;
      }
    }
  } catch {
    // Fall through
  }

  // 2. Photon OSM Geocoder biased to India
  try {
    const photonUrl = new URL('https://photon.komoot.io/api/');
    photonUrl.searchParams.set('q', `${q}, India`);
    photonUrl.searchParams.set('limit', '5');
    photonUrl.searchParams.set('lat', '20.5937');
    photonUrl.searchParams.set('lon', '78.9629');

    const res = await fetchFn(photonUrl.toString(), {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = await res.json();
      const features = Array.isArray(data?.features) ? data.features : [];
      const results = features
        .map((f) => {
          const props = f.properties || {};
          const coords = f.geometry?.coordinates || [];
          const parts = [props.name, props.city || props.county, props.state, props.country].filter(Boolean);
          return {
            name: parts.join(', ') || q,
            short_name: props.name || props.city || q,
            lat: Number(coords[1]),
            lng: Number(coords[0]),
          };
        })
        .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
      if (results.length > 0) {
        const out = { results, attribution: 'OpenStreetMap / Photon' };
        setCached(cacheKey, out);
        return out;
      }
    }
  } catch {
    // Fall through
  }

  // 3. Open-Meteo Geocoding API
  try {
    const omUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
    omUrl.searchParams.set('name', q);
    omUrl.searchParams.set('count', '6');
    omUrl.searchParams.set('language', 'en');
    omUrl.searchParams.set('format', 'json');

    const res = await fetchFn(omUrl.toString(), {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = await res.json();
      const list = Array.isArray(data?.results) ? data.results : [];
      const indian = list.filter((item) => item.country_code === 'IN');
      const picked = (indian.length ? indian : list).map((item) => ({
        name: [item.name, item.admin1, item.country].filter(Boolean).join(', '),
        short_name: item.name,
        lat: Number(item.latitude),
        lng: Number(item.longitude),
      }));
      if (picked.length > 0) {
        const out = { results: picked, attribution: 'Open-Meteo / GeoNames' };
        setCached(cacheKey, out);
        return out;
      }
    }
  } catch {
    // Fall through to local hubs
  }

  return {
    results: matchLocalHubs(q),
    attribution: 'Local Indian Transport Hub Fallback',
  };
}

export async function calculateEstimatedRoute(from, to, fetchFn = fetch) {
  const fromLat = Number(from?.lat);
  const fromLng = Number(from?.lng);
  const toLat = Number(to?.lat);
  const toLng = Number(to?.lng);

  if (
    ![fromLat, fromLng, toLat, toLng].every((n) => Number.isFinite(n)) ||
    fromLat < -90 ||
    fromLat > 90 ||
    toLat < -90 ||
    toLat > 90 ||
    fromLng < -180 ||
    fromLng > 180 ||
    toLng < -180 ||
    toLng > 180
  ) {
    throw badRequest('Valid origin and destination coordinates (lat -90..90, lng -180..180) are required.');
  }

  const cacheKey = `route:${fromLat.toFixed(4)},${fromLng.toFixed(4)}->${toLat.toFixed(4)},${toLng.toFixed(4)}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  try {
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
    const res = await fetchFn(osrmUrl, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const data = await res.json();
      const route = data?.routes?.[0];
      if (route) {
        const out = {
          distance_km: Math.round((route.distance / 1000) * 10) / 10,
          duration_min: Math.round(route.duration / 60),
          geometry: route.geometry,
          is_estimated: true,
          fallback: false,
          attribution: 'OpenStreetMap / OSRM Demo Routing (Estimated, non-live traffic)',
        };
        setCached(cacheKey, out);
        return out;
      }
    }
  } catch {
    // Fall through to corridor estimate
  }

  const straightKm = haversineKm(fromLat, fromLng, toLat, toLng);
  const estimatedKm = Math.round(straightKm * 1.18 * 10) / 10;
  return {
    distance_km: estimatedKm,
    duration_min: Math.round((estimatedKm / 55) * 60),
    geometry: {
      type: 'LineString',
      coordinates: [
        [fromLng, fromLat],
        [toLng, toLat],
      ],
    },
    is_estimated: true,
    fallback: true,
    attribution: 'Estimated Corridor (Straight-line 1.18x approximation, non-live traffic)',
  };
}
