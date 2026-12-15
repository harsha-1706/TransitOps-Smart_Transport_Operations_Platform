import { createClient } from 'npm:@supabase/supabase-js@2.49.4';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const USER_AGENT = 'TransitOps-SmartTransportPlatform/1.0 (https://github.com/harsha-1706/TransitOps-Smart_Transport_Operations_Platform)';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const authHeader = req.headers.get('Authorization') ?? '';

    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) {
      return jsonResponse({ error: 'Invalid or expired session.' }, 401);
    }

    const payload = await req.json();
    const action = String(payload?.action ?? '');

    if (action === 'geocode') {
      const q = String(payload?.query ?? '').trim();
      if (q.length < 2) {
        return jsonResponse({ results: [] });
      }

      // Primary: OpenStreetMap Nominatim (India)
      try {
        const nomUrl = new URL('https://nominatim.openstreetmap.org/search');
        nomUrl.searchParams.set('q', q);
        nomUrl.searchParams.set('format', 'jsonv2');
        nomUrl.searchParams.set('countrycodes', 'in');
        nomUrl.searchParams.set('limit', '5');
        nomUrl.searchParams.set('addressdetails', '1');

        const res = await fetch(nomUrl.toString(), {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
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
            return jsonResponse({ results, attribution: 'OpenStreetMap Nominatim' });
          }
        }
      } catch {
        // Fall through to Photon OSM geocoder
      }

      // Fallback: Komoot Photon OSM Geocoder biased to India
      try {
        const photonUrl = new URL('https://photon.komoot.io/api/');
        photonUrl.searchParams.set('q', `${q}, India`);
        photonUrl.searchParams.set('limit', '5');
        photonUrl.searchParams.set('lat', '20.5937');
        photonUrl.searchParams.set('lon', '78.9629');

        const res = await fetch(photonUrl.toString(), {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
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
          return jsonResponse({ results, attribution: 'OpenStreetMap / Photon' });
        }
      } catch {
        // Return empty array gracefully so client falls back to local Indian hubs
      }

      // Fallback 2: Open-Meteo Geocoding API (covers Indian cities/towns reliably from cloud IPs)
      try {
        const omUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
        omUrl.searchParams.set('name', q);
        omUrl.searchParams.set('count', '6');
        omUrl.searchParams.set('language', 'en');
        omUrl.searchParams.set('format', 'json');

        const res = await fetch(omUrl.toString(), {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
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
            return jsonResponse({ results: picked, attribution: 'Open-Meteo / GeoNames' });
          }
        }
      } catch {
        // Return empty array gracefully so client falls back to local Indian hubs
      }

      return jsonResponse({ results: [], attribution: 'Local Indian Hub Fallback' });
    }

    if (action === 'route') {
      const fromLat = Number(payload?.from?.lat);
      const fromLng = Number(payload?.from?.lng);
      const toLat = Number(payload?.to?.lat);
      const toLng = Number(payload?.to?.lng);

      if ([fromLat, fromLng, toLat, toLng].some((n) => !Number.isFinite(n))) {
        return jsonResponse({ error: 'Valid origin and destination coordinates are required.' }, 400);
      }

      try {
        const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
        const res = await fetch(osrmUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        });
        if (res.ok) {
          const data = await res.json();
          const route = data?.routes?.[0];
          if (route) {
            return jsonResponse({
              distance_km: Math.round((route.distance / 1000) * 10) / 10,
              duration_min: Math.round(route.duration / 60),
              geometry: route.geometry,
              is_estimated: true,
              attribution: 'OpenStreetMap / OSRM Demo Routing (Estimated, non-live traffic)',
            });
          }
        }
      } catch {
        // Fall through to estimated corridor fallback
      }

      const straightKm = haversineKm(fromLat, fromLng, toLat, toLng);
      const estimatedKm = Math.round(straightKm * 1.18 * 10) / 10;
      return jsonResponse({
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
        attribution: 'Estimated Corridor (Non-live traffic)',
      });
    }

    return jsonResponse({ error: `Unsupported action: ${action}` }, 400);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : 'Geocoding/routing failed.' }, 500);
  }
});
