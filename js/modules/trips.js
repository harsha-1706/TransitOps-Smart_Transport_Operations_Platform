import { getSupabase } from '../supabaseClient.js';
import { PERMS } from '../permissions.js';
import { fetchEstimatedRoute, findExactHub, geocodeLocation } from '../geo.js';
import { createFleetMap, destroyMap } from '../map.js';
import {
  badge,
  closeModal,
  confirmDialog,
  esc,
  formatDate,
  isExpired,
  money,
  notify,
  num,
  openModal,
  setBusyButton,
  todayISO,
} from '../utils.js';

let statusTab = 'all';
let routeMapCtrl = null;
let selectedSourceCoords = findExactHub('Hyderabad');
let selectedDestCoords = findExactHub('Vijayawada');

export async function renderTrips(ctx) {
  const sb = getSupabase();
  const canManage = PERMS.manageTrips(ctx.role);

  const [vehiclesRes, driversRes, tripsRes, locsRes] = await Promise.all([
    sb.from('vehicles').select('*').order('registration_number'),
    sb.from('drivers').select('*').order('full_name'),
    sb.from('trips').select('*, vehicle:vehicles(registration_number, model, capacity_kg), driver:drivers(full_name, license_number)').order('created_at', { ascending: false }).limit(80),
    sb.from('vehicle_locations').select('*').order('recorded_at', { ascending: false }).limit(120),
  ]);

  if (vehiclesRes.error) throw vehiclesRes.error;
  if (driversRes.error) throw driversRes.error;
  if (tripsRes.error) throw tripsRes.error;

  const vehicles = vehiclesRes.data || [];
  const drivers = driversRes.data || [];
  const trips = tripsRes.data || [];
  const locations = locsRes.data || [];

  const eligibleVehicles = vehicles.filter((v) => v.status === 'Available' && v.is_active);
  const eligibleDrivers = drivers.filter((d) => d.status === 'Available' && d.is_active && !isExpired(d.license_expiry));

  const latestByVehicle = new Map();
  for (const loc of locations) {
    if (!latestByVehicle.has(loc.vehicle_id)) latestByVehicle.set(loc.vehicle_id, loc);
  }

  const filteredTrips = () =>
    trips.filter((t) => statusTab === 'all' || t.status === statusTab);

  const renderTripCards = (list) =>
    list
      .map((t) => {
        const vLabel = t.vehicle?.registration_number || 'Vehicle';
        const dLabel = t.driver?.full_name || 'Driver';
        return `
        <div class="list-item">
          <div class="split">
            <div>
              <span class="mono small-text muted">${esc(t.trip_code)}</span>
              <b> ${esc(t.source)} → ${esc(t.destination)}</b>
            </div>
            ${badge(t.status)}
          </div>
          <small>
            ${esc(vLabel)} · ${esc(dLabel)} · ${num(t.cargo_weight_kg)} kg (${esc(t.cargo_type)}) ·
            ${num(t.actual_distance_km || t.planned_distance_km)} km · ${formatDate(t.scheduled_date)}
            ${Number(t.revenue) > 0 ? ` · Rev: ${money(t.revenue)}` : ''}
          </small>
          <div class="actions" style="margin-top:9px">
            <button type="button" data-trip-map="${t.id}">Map &amp; Route</button>
            ${canManage && t.status === 'Draft' ? `<button type="button" class="accent" data-trip-dispatch="${t.id}">Dispatch Now</button>` : ''}
            ${canManage && t.status === 'Dispatched' ? `<button type="button" class="accent" data-trip-complete="${t.id}">Complete</button>` : ''}
            ${canManage && t.status === 'Dispatched' ? `<button type="button" data-trip-ping="${t.id}">Simulate GPS Ping</button>` : ''}
            ${canManage && ['Draft', 'Dispatched'].includes(t.status) ? `<button type="button" class="danger" data-trip-cancel="${t.id}">Cancel</button>` : ''}
          </div>
        </div>`;
      })
      .join('') || '<div class="empty">No trips in this status view.</div>';

  const setupLocationAutocomplete = (inputId, listId, onSelect) => {
    const input = document.getElementById(inputId);
    const listEl = document.getElementById(listId);
    if (!input || !listEl) return;

    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) {
        listEl.classList.add('hidden');
        return;
      }
      timer = setTimeout(async () => {
        const matches = await geocodeLocation(q);
        if (!matches.length) {
          listEl.classList.add('hidden');
          return;
        }
        listEl.innerHTML = matches
          .map(
            (m, i) =>
              `<button type="button" class="ac-item" data-ac-idx="${i}">${esc(m.name)}</button>`,
          )
          .join('');
        listEl.classList.remove('hidden');
        listEl.querySelectorAll('.ac-item').forEach((btn) => {
          btn.onclick = () => {
            const pick = matches[Number(btn.dataset.acIdx)];
            input.value = pick.short_name || pick.name;
            listEl.classList.add('hidden');
            onSelect(pick);
          };
        });
      }, 280);
    });

    document.addEventListener('click', (e) => {
      if (!listEl.contains(e.target) && e.target !== input) {
        listEl.classList.add('hidden');
      }
    });
  };

  const previewTripRouteOnMap = async (fromCoords, toCoords, vehicleId = null, tripId = null) => {
    if (!routeMapCtrl) return;
    const statusBanner = document.getElementById('tripRouteSummary');
    if (fromCoords && toCoords) {
      if (statusBanner) statusBanner.textContent = 'Calculating estimated driving route (OSRM / OpenStreetMap)...';
      const route = await fetchEstimatedRoute(fromCoords, toCoords);
      routeMapCtrl.renderRoute(fromCoords, toCoords, route);
      if (route && statusBanner) {
        statusBanner.textContent = `Estimated Route: ${route.distance_km} km · ~${route.duration_min} min (${route.source})`;
        const distInput = document.getElementById('tripDistanceInput');
        if (distInput && !tripId) {
          distInput.value = Math.max(1, Math.round(route.distance_km));
        }
      }
    }
    if (tripId) {
      const tripLocs = locations.filter((l) => l.trip_id === tripId);
      routeMapCtrl.renderLocationHistory(tripLocs);
    } else if (vehicleId) {
      const vehLocs = locations.filter((l) => l.vehicle_id === vehicleId);
      routeMapCtrl.renderLocationHistory(vehLocs);
    }
  };

  const openCompleteTripModal = (trip) => {
    const startOdo = Number(trip.start_odometer_km || 0);
    const estEnd = startOdo + Number(trip.planned_distance_km || 0);
    openModal(`Complete Trip · ${trip.trip_code}`, `
      <form id="completeTripForm" class="form-grid">
        <div class="notice wide">
          <b>${esc(trip.source)} → ${esc(trip.destination)}</b> (${esc(trip.vehicle?.registration_number || '')})
        </div>
        <div class="field">
          <label for="compEndOdo">Final Odometer (km) *</label>
          <input id="compEndOdo" name="end_odometer_km" type="number" min="${startOdo}" step="1" required value="${estEnd}">
        </div>
        <div class="field">
          <label for="compDist">Actual Distance (km) *</label>
          <input id="compDist" name="actual_distance_km" type="number" min="1" step="0.1" required value="${trip.planned_distance_km}">
        </div>
        <div class="field">
          <label for="compFuel">Fuel Consumed (Litres)</label>
          <input id="compFuel" name="fuel_consumed_l" type="number" min="0" step="0.1" value="${trip.fuel_consumed_l || 0}">
        </div>
        <div class="field">
          <label for="compRev">Trip Revenue (₹)</label>
          <input id="compRev" name="revenue" type="number" min="0" step="1" value="${trip.revenue || 0}">
        </div>
        <div class="field wide">
          <label for="compNotes">Completion Notes</label>
          <input id="compNotes" name="notes" placeholder="POD confirmed, on-time arrival..." value="${esc(trip.notes || '')}">
        </div>
        <div class="form-actions wide">
          <button type="button" class="secondary" id="compCancelBtn">Back</button>
          <button type="submit" class="primary" id="compSaveBtn">Mark Completed</button>
        </div>
      </form>
    `, { narrow: true });

    document.getElementById('compCancelBtn')?.addEventListener('click', closeModal);
    document.getElementById('completeTripForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('compSaveBtn');
      setBusyButton(btn, true, 'Completing...');
      try {
        const fd = Object.fromEntries(new FormData(e.target).entries());
        const { error } = await sb.rpc('complete_trip', {
          p_trip_id: trip.id,
          p_end_odometer_km: Number(fd.end_odometer_km),
          p_actual_distance_km: Number(fd.actual_distance_km),
          p_fuel_consumed_l: Number(fd.fuel_consumed_l || 0),
          p_revenue: Number(fd.revenue || 0),
          p_notes: fd.notes.trim() || null,
        });
        if (error) throw error;
        notify(`Trip ${trip.trip_code} completed. Vehicle and driver are now Available.`);
        closeModal();
        ctx.reload();
      } catch (err) {
        notify(err.message || 'Could not complete trip.', 'error');
      } finally {
        setBusyButton(btn, false);
      }
    });
  };

  const bindTripListActions = () => {
    document.querySelectorAll('[data-trip-map]').forEach((b) => {
      b.onclick = async () => {
        const t = trips.find((x) => x.id === b.dataset.tripMap);
        if (!t) return;
        const from =
          t.source_lat && t.source_lng
            ? { lat: Number(t.source_lat), lng: Number(t.source_lng), name: t.source }
            : findExactHub(t.source);
        const to =
          t.dest_lat && t.dest_lng
            ? { lat: Number(t.dest_lat), lng: Number(t.dest_lng), name: t.destination }
            : findExactHub(t.destination);
        if (from && to) {
          await previewTripRouteOnMap(from, to, t.vehicle_id, t.id);
          notify(`Showing route & telemetry trail for ${t.trip_code}.`);
        } else {
          notify('No coordinates saved for this route.', 'warn');
        }
      };
    });

    document.querySelectorAll('[data-trip-dispatch]').forEach((b) => {
      b.onclick = async () => {
        const t = trips.find((x) => x.id === b.dataset.tripDispatch);
        if (!t) return;
        const { error } = await sb.rpc('dispatch_draft_trip', { p_trip_id: t.id });
        if (error) return notify(error.message, 'error');
        notify(`${t.trip_code} dispatched! Vehicle & driver marked On Trip.`);
        ctx.reload();
      };
    });

    document.querySelectorAll('[data-trip-complete]').forEach((b) => {
      b.onclick = () => {
        const t = trips.find((x) => x.id === b.dataset.tripComplete);
        if (t) openCompleteTripModal(t);
      };
    });

    document.querySelectorAll('[data-trip-ping]').forEach((b) => {
      b.onclick = async () => {
        const t = trips.find((x) => x.id === b.dataset.tripPing);
        if (!t) return;
        const from = t.source_lat && t.source_lng ? { lat: Number(t.source_lat), lng: Number(t.source_lng) } : findExactHub(t.source);
        const to = t.dest_lat && t.dest_lng ? { lat: Number(t.dest_lat), lng: Number(t.dest_lng) } : findExactHub(t.destination);
        const progress = 0.25 + Math.random() * 0.55;
        const lat = from && to ? from.lat + (to.lat - from.lat) * progress : 17.385;
        const lng = from && to ? from.lng + (to.lng - from.lng) * progress : 78.486;
        const speed = Math.round(48 + Math.random() * 24);
        const { error } = await sb.rpc('record_simulated_location', {
          p_vehicle_id: t.vehicle_id,
          p_trip_id: t.id,
          p_latitude: Number(lat.toFixed(6)),
          p_longitude: Number(lng.toFixed(6)),
          p_speed_kmh: speed,
          p_label: `En-route ${t.source} -> ${t.destination} (Simulated)`,
        });
        if (error) return notify(error.message, 'error');
        notify(`Recorded simulated GPS ping (${speed} km/h) for ${t.trip_code}.`);
        ctx.reload();
      };
    });

    document.querySelectorAll('[data-trip-cancel]').forEach((b) => {
      b.onclick = async () => {
        const t = trips.find((x) => x.id === b.dataset.tripCancel);
        if (!t) return;
        const ok = await confirmDialog({
          title: `Cancel ${t.trip_code}`,
          message: 'Cancel this trip and release the assigned vehicle and driver back to Available?',
          confirmText: 'Cancel Trip',
          danger: true,
        });
        if (!ok) return;
        const { error } = await sb.rpc('cancel_trip', { p_trip_id: t.id, p_reason: 'Cancelled from Trip Dispatcher' });
        if (error) return notify(error.message, 'error');
        notify(`${t.trip_code} cancelled.`);
        ctx.reload();
      };
    });
  };

  const html = `
    <section class="grid two">
      <div class="panel">
        <h2>Create &amp; Dispatch Trip</h2>
        <div class="notice">
          Only <b>Available</b> vehicles and <b>Available</b> drivers with valid licenses can be assigned.
          PostgreSQL row locks &amp; unique active assignment indexes prevent concurrent double-booking.
        </div>

        <form id="tripForm" class="form-grid">
          <div class="field">
            <label for="tripVehicle">Vehicle *</label>
            <select id="tripVehicle" name="vehicle_id" required>
              ${eligibleVehicles.map((v) => `<option value="${v.id}" data-cap="${v.capacity_kg}">${esc(v.registration_number)} · ${esc(v.model)} (${num(v.capacity_kg)} kg)</option>`).join('') || '<option value="">No eligible vehicles available</option>'}
            </select>
          </div>
          <div class="field">
            <label for="tripDriver">Driver *</label>
            <select id="tripDriver" name="driver_id" required>
              ${eligibleDrivers.map((d) => `<option value="${d.id}">${esc(d.full_name)} · ${esc(d.license_number)} (${d.safety_score}%)</option>`).join('') || '<option value="">No eligible drivers available</option>'}
            </select>
          </div>
          <div class="field ac-wrap">
            <label for="tripSource">Source City / Hub *</label>
            <input id="tripSource" name="source" required value="Hyderabad" autocomplete="off" placeholder="Search Indian city or town">
            <div id="sourceAcList" class="ac-list hidden"></div>
          </div>
          <div class="field ac-wrap">
            <label for="tripDest">Destination City / Hub *</label>
            <input id="tripDest" name="destination" required value="Vijayawada" autocomplete="off" placeholder="Search Indian city or town">
            <div id="destAcList" class="ac-list hidden"></div>
          </div>
          <div class="field">
            <label for="tripCargo">Cargo Type</label>
            <select id="tripCargo" name="cargo_type">
              <option>Passengers</option>
              <option>Food</option>
              <option>Electronics</option>
              <option>Medical Supplies</option>
              <option>Industrial Freight</option>
              <option>General Cargo</option>
            </select>
          </div>
          <div class="field">
            <label for="tripWeight">Cargo Weight (kg) *</label>
            <input id="tripWeight" name="cargo_weight_kg" type="number" min="0" step="1" required placeholder="e.g. 2500">
          </div>
          <div class="field">
            <label for="tripDistanceInput">Planned Distance (km) *</label>
            <input id="tripDistanceInput" name="planned_distance_km" type="number" min="1" step="0.1" required value="275">
          </div>
          <div class="field">
            <label for="tripDate">Scheduled Date *</label>
            <input id="tripDate" name="scheduled_date" type="date" required value="${todayISO()}">
          </div>
          <div class="field">
            <label for="tripRev">Expected Revenue (₹)</label>
            <input id="tripRev" name="revenue" type="number" min="0" step="1" value="0">
          </div>
          <div class="field">
            <label for="tripDispatchMode">Execution Mode</label>
            <select id="tripDispatchMode" name="dispatch_now">
              <option value="true">Dispatch Immediately (On Trip)</option>
              <option value="false">Save as Scheduled Draft</option>
            </select>
          </div>
          <div class="form-actions wide">
            <button type="button" class="secondary" id="previewRouteBtn">Preview Route on Map</button>
            ${canManage ? '<button type="submit" class="primary" id="tripSubmitBtn">Create Trip</button>' : ''}
          </div>
        </form>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Route &amp; Fleet Visualization</h2>
            <small id="tripRouteSummary" class="muted">Select origin/destination or click "Map &amp; Route" on any trip</small>
          </div>
        </div>
        <div id="tripMap" class="map-box tall"></div>
        <div class="map-meta">
          <span><span class="badge warn">Estimated Route / Simulated GPS</span> Non-live traffic estimate</span>
          <span>&copy; OpenStreetMap / OSRM</span>
        </div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Trip Lifecycle &amp; History</h2>
        <div class="subtabs" style="margin-bottom:0">
          ${['all', 'Dispatched', 'Draft', 'Completed', 'Cancelled'].map((tab) => `
            <button type="button" class="subtab ${statusTab === tab ? 'active' : ''}" data-trip-tab="${tab}">${tab === 'all' ? 'All' : tab}</button>
          `).join('')}
        </div>
      </div>
      <div id="tripListContainer" class="list">${renderTripCards(filteredTrips())}</div>
    </section>
  `;

  return {
    html,
    mount() {
      routeMapCtrl = createFleetMap('tripMap', { preserveView: true });
      routeMapCtrl?.renderVehicles(vehicles, latestByVehicle);
      if (selectedSourceCoords && selectedDestCoords) {
        previewTripRouteOnMap(selectedSourceCoords, selectedDestCoords);
      }

      setupLocationAutocomplete('tripSource', 'sourceAcList', (pick) => {
        selectedSourceCoords = pick;
        previewTripRouteOnMap(selectedSourceCoords, selectedDestCoords);
      });
      setupLocationAutocomplete('tripDest', 'destAcList', (pick) => {
        selectedDestCoords = pick;
        previewTripRouteOnMap(selectedSourceCoords, selectedDestCoords);
      });

      document.getElementById('previewRouteBtn')?.addEventListener('click', async () => {
        const srcText = document.getElementById('tripSource').value.trim();
        const dstText = document.getElementById('tripDest').value.trim();
        selectedSourceCoords = findExactHub(srcText) || (await geocodeLocation(srcText))[0] || selectedSourceCoords;
        selectedDestCoords = findExactHub(dstText) || (await geocodeLocation(dstText))[0] || selectedDestCoords;
        await previewTripRouteOnMap(selectedSourceCoords, selectedDestCoords);
      });

      document.getElementById('tripForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('tripSubmitBtn');
        setBusyButton(btn, true, 'Validating & Dispatching...');
        try {
          const fd = Object.fromEntries(new FormData(e.target).entries());
          if (!fd.vehicle_id || !fd.driver_id) {
            throw new Error('Select an eligible vehicle and driver first.');
          }
          const selVeh = vehicles.find((v) => v.id === fd.vehicle_id);
          const weight = Number(fd.cargo_weight_kg);
          if (selVeh && weight > Number(selVeh.capacity_kg)) {
            throw new Error(`Cargo weight (${weight} kg) exceeds vehicle capacity (${selVeh.capacity_kg} kg).`);
          }

          const srcMatch = findExactHub(fd.source) || (await geocodeLocation(fd.source))[0] || selectedSourceCoords;
          const dstMatch = findExactHub(fd.destination) || (await geocodeLocation(fd.destination))[0] || selectedDestCoords;

          const { data: createdTrip, error } = await sb.rpc('create_or_dispatch_trip', {
            p_vehicle_id: fd.vehicle_id,
            p_driver_id: fd.driver_id,
            p_source: fd.source.trim(),
            p_destination: fd.destination.trim(),
            p_cargo_type: fd.cargo_type,
            p_cargo_weight_kg: weight,
            p_planned_distance_km: Number(fd.planned_distance_km),
            p_scheduled_date: fd.scheduled_date,
            p_dispatch_now: fd.dispatch_now === 'true',
            p_revenue: Number(fd.revenue || 0),
            p_source_lat: srcMatch?.lat ?? null,
            p_source_lng: srcMatch?.lng ?? null,
            p_dest_lat: dstMatch?.lat ?? null,
            p_dest_lng: dstMatch?.lng ?? null,
          });
          if (error) throw error;

          notify(
            fd.dispatch_now === 'true'
              ? `Trip ${createdTrip.trip_code} dispatched!`
              : `Trip ${createdTrip.trip_code} saved as Draft.`,
          );
          ctx.reload();
        } catch (err) {
          notify(err.message || 'Trip creation failed.', 'error');
        } finally {
          setBusyButton(btn, false);
        }
      });

      document.querySelectorAll('[data-trip-tab]').forEach((tabBtn) => {
        tabBtn.onclick = () => {
          statusTab = tabBtn.dataset.tripTab;
          document.querySelectorAll('[data-trip-tab]').forEach((b) => b.classList.toggle('active', b === tabBtn));
          document.getElementById('tripListContainer').innerHTML = renderTripCards(filteredTrips());
          bindTripListActions();
        };
      });

      bindTripListActions();
    },
    unmount() {
      destroyMap('tripMap');
      routeMapCtrl = null;
    },
  };
}
