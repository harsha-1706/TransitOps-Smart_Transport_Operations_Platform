import { esc, formatDateTime } from './utils.js';

const mapInstances = new Map();

const STATUS_COLORS = {
  Available: '#19e6af',
  'On Trip': '#5da9ff',
  'In Shop': '#ffc857',
  Retired: '#ff6b7a',
};

export function destroyMap(containerId) {
  const existing = mapInstances.get(containerId);
  if (existing) {
    existing.remove();
    mapInstances.delete(containerId);
  }
}

export function createFleetMap(containerId, options = {}) {
  destroyMap(containerId);
  const container = document.getElementById(containerId);
  if (!container || !window.L) return null;

  const center = options.center || [17.385044, 78.486671];
  const zoom = options.zoom || 6;

  const map = window.L.map(containerId, {
    center,
    zoom,
    zoomControl: true,
    scrollWheelZoom: true,
  });

  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const markerLayer = window.L.layerGroup().addTo(map);
  const routeLayer = window.L.layerGroup().addTo(map);
  const historyLayer = window.L.layerGroup().addTo(map);

  const ctrl = {
    map,
    markerLayer,
    routeLayer,
    historyLayer,
    vehicleMarkers: new Map(),

    renderVehicles(vehicles, latestLocationsByVehicle) {
      markerLayer.clearLayers();
      ctrl.vehicleMarkers.clear();
      const bounds = [];

      for (const v of vehicles) {
        const loc = latestLocationsByVehicle.get(v.id);
        if (!loc) continue;
        const lat = Number(loc.latitude);
        const lng = Number(loc.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const color = STATUS_COLORS[v.status] || '#9aabc1';
        const marker = window.L.circleMarker([lat, lng], {
          radius: 9,
          color: '#0b1220',
          weight: 2,
          fillColor: color,
          fillOpacity: 0.95,
        });

        const simTag = loc.is_simulated !== false ? '<span class="badge warn">Simulated GPS</span>' : '<span class="badge good">Hardware GPS</span>';
        marker.bindPopup(`
          <div>
            <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:6px">
              <strong>${esc(v.registration_number)}</strong>
              ${simTag}
            </div>
            <div>${esc(v.model)} (${esc(v.vehicle_type)})</div>
            <div>Status: <b>${esc(v.status)}</b> · Region: ${esc(v.region)}</div>
            <div>Speed: ${Number(loc.speed_kmh || 0)} km/h</div>
            <div style="color:#9aabc1;font-size:11px;margin-top:4px">${esc(loc.location_label || 'Recorded Position')} · ${esc(formatDateTime(loc.recorded_at))}</div>
          </div>
        `);

        marker.addTo(markerLayer);
        ctrl.vehicleMarkers.set(v.id, marker);
        bounds.push([lat, lng]);
      }

      if (bounds.length > 0 && !options.preserveView) {
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 11 });
      }
      return bounds.length;
    },

    focusVehicle(vehicleId) {
      const marker = ctrl.vehicleMarkers.get(vehicleId);
      if (!marker) return false;
      const ll = marker.getLatLng();
      map.setView(ll, 11, { animate: true });
      marker.openPopup();
      return true;
    },

    fitAll() {
      const layers = [...markerLayer.getLayers(), ...routeLayer.getLayers()];
      if (layers.length === 0) return;
      const fg = window.L.featureGroup(layers);
      map.fitBounds(fg.getBounds(), { padding: [36, 36], maxZoom: 11 });
    },

    renderRoute(from, to, routeInfo) {
      routeLayer.clearLayers();
      if (!from || !to) return;

      const originMarker = window.L.circleMarker([from.lat, from.lng], {
        radius: 8,
        color: '#062119',
        weight: 2,
        fillColor: '#19e6af',
        fillOpacity: 1,
      }).bindPopup(`<b>Origin:</b> ${esc(from.name || from.short_name || 'Source')}`);

      const destMarker = window.L.circleMarker([to.lat, to.lng], {
        radius: 8,
        color: '#2b0a14',
        weight: 2,
        fillColor: '#ff6b7a',
        fillOpacity: 1,
      }).bindPopup(`<b>Destination:</b> ${esc(to.name || to.short_name || 'Destination')}`);

      originMarker.addTo(routeLayer);
      destMarker.addTo(routeLayer);

      if (routeInfo?.geometry?.coordinates?.length) {
        const latLngs = routeInfo.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        window.L.polyline(latLngs, {
          color: '#5da9ff',
          weight: 4,
          opacity: 0.9,
          dashArray: routeInfo.fallback ? '8 8' : null,
        })
          .bindPopup(
            `<b>Estimated Route</b><br>${routeInfo.distance_km} km · ~${routeInfo.duration_min} min<br><small>${esc(routeInfo.source)}</small>`,
          )
          .addTo(routeLayer);
      }

      const fg = window.L.featureGroup(routeLayer.getLayers());
      map.fitBounds(fg.getBounds(), { padding: [40, 40], maxZoom: 11 });
    },

    renderLocationHistory(locations) {
      historyLayer.clearLayers();
      if (!locations || locations.length === 0) return;
      const ordered = [...locations].sort((a, b) => new Date(a.recorded_at) - new Date(b.recorded_at));
      const coords = ordered.map((l) => [Number(l.latitude), Number(l.longitude)]);

      if (coords.length > 1) {
        window.L.polyline(coords, { color: '#ffc857', weight: 3, dashArray: '5 5', opacity: 0.85 }).addTo(historyLayer);
      }
      ordered.forEach((l, idx) => {
        window.L.circleMarker([Number(l.latitude), Number(l.longitude)], {
          radius: idx === ordered.length - 1 ? 7 : 4,
          color: '#0b1220',
          weight: 1.5,
          fillColor: idx === ordered.length - 1 ? '#19e6af' : '#ffc857',
          fillOpacity: 0.95,
        })
          .bindPopup(`<b>${esc(l.location_label || 'Checkpoint')}</b><br>Speed: ${l.speed_kmh} km/h<br><small>${esc(formatDateTime(l.recorded_at))} (Simulated)</small>`)
          .addTo(historyLayer);
      });
    },
  };

  mapInstances.set(containerId, map);
  setTimeout(() => map.invalidateSize(), 120);
  return ctrl;
}
