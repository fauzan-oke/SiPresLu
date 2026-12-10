import { haversineMeters } from './api.js';

const mapInstances = new WeakMap();

export function destroyMap(container) {
  const existing = mapInstances.get(container);
  if (existing && typeof existing.remove === 'function') {
    existing.remove();
  }
  mapInstances.delete(container);
  if (container) container.innerHTML = '';
}

/**
 * Render an interactive map with geofence circle and user marker.
 * Uses Leaflet + OpenStreetMap when available, and seamlessly falls back to
 * an interactive Canvas Coordinate Radar Map when offline.
 */
export function renderGeofenceMap(container, opts) {
  if (!container) return;
  const {
    targetLat,
    targetLon,
    radiusMeters = 100,
    userLat = null,
    userLon = null,
    targetLabel = 'Titik Penataan',
    interactivePick = false,
    onPick = null,
  } = opts;

  if (window.L) {
    renderLeafletGeofence(container, opts);
    return;
  }

  // Offline / Fallback Canvas Geofence Radar
  destroyMap(container);
  const canvas = document.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.style.cursor = interactivePick ? 'crosshair' : 'default';
  container.appendChild(canvas);

  const rect = container.getBoundingClientRect();
  const w = Math.max(300, Math.floor(rect.width || 480));
  const h = Math.max(220, Math.floor(rect.height || 290));
  canvas.width = w * window.devicePixelRatio;
  canvas.height = h * window.devicePixelRatio;
  const ctx = canvas.getContext('2d');
  ctx.scale(window.devicePixelRatio, window.devicePixelRatio);

  // Dark radar background
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);

  // Subtle coordinate grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 32) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }
  for (let y = 0; y < h; y += 32) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }

  const cx = w / 2;
  const cy = h / 2;
  const maxPxRadius = Math.min(w, h) * 0.34;
  const dist = userLat !== null && userLon !== null
    ? haversineMeters(targetLat, targetLon, userLat, userLon)
    : 0;
  const scaleMeters = Math.max(radiusMeters * 1.4, dist * 1.25, 100);
  const pxPerMeter = maxPxRadius / scaleMeters;
  const fencePx = Math.max(24, radiusMeters * pxPerMeter);

  // Geofence circle
  ctx.beginPath();
  ctx.arc(cx, cy, fencePx, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 118, 110, 0.22)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = '#34d399';
  ctx.stroke();
  ctx.setLineDash([]);

  // Target pin
  ctx.beginPath();
  ctx.arc(cx, cy, 7, 0, Math.PI * 2);
  ctx.fillStyle = '#10b981';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 11px sans-serif';
  ctx.fillText(`${targetLabel} (r=${radiusMeters}m)`, cx + 10, cy - 8);

  if (userLat !== null && userLon !== null) {
    const metersPerLat = 111320;
    const metersPerLon = 111320 * Math.cos((targetLat * Math.PI) / 180);
    const dx = (userLon - targetLon) * metersPerLon * pxPerMeter;
    const dy = -(userLat - targetLat) * metersPerLat * pxPerMeter;
    const ux = Math.max(18, Math.min(w - 18, cx + dx));
    const uy = Math.max(18, Math.min(h - 18, cy + dy));

    const inside = dist <= radiusMeters;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(ux, uy);
    ctx.strokeStyle = inside ? '#38bdf8' : '#f87171';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(ux, uy, 7, 0, Math.PI * 2);
    ctx.fillStyle = inside ? '#0284c7' : '#ef4444';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#fff';
    ctx.fillText(`Anda (${dist}m)`, ux + 10, uy + 4);
  }

  ctx.fillStyle = 'rgba(2, 6, 23, 0.72)';
  ctx.fillRect(8, h - 28, w - 16, 22);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 11px monospace';
  ctx.fillText(
    `Radar Koordinat Offline • ${targetLat.toFixed(5)}, ${targetLon.toFixed(5)}`,
    14,
    h - 13
  );

  if (interactivePick && typeof onPick === 'function') {
    canvas.addEventListener('click', (ev) => {
      const b = canvas.getBoundingClientRect();
      const clickX = ev.clientX - b.left - cx;
      const clickY = -(ev.clientY - b.top - cy);
      const metersPerLat = 111320;
      const metersPerLon = 111320 * Math.cos((targetLat * Math.PI) / 180);
      const newLat = targetLat + clickY / pxPerMeter / metersPerLat;
      const newLon = targetLon + clickX / pxPerMeter / metersPerLon;
      onPick(Number(newLat.toFixed(6)), Number(newLon.toFixed(6)));
    });
  }
}

function attachBaseMapLayer(map) {
  const esriStreet = window.L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri',
    }
  );

  const esriSatellite = window.L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {
      maxZoom: 19,
      attribution: 'Imagery &copy; Esri',
    }
  );

  const osm = window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  });

  let switched = false;
  esriStreet.on('tileerror', () => {
    if (!switched) {
      switched = true;
      map.removeLayer(esriStreet);
      osm.addTo(map);
    }
  });

  esriStreet.addTo(map);
  window.L.control.layers(
    {
      'Peta Jalan (Esri)': esriStreet,
      'Satelit (Esri)': esriSatellite,
      OpenStreetMap: osm,
    },
    null,
    { position: 'topright' }
  ).addTo(map);
}

function renderLeafletGeofence(container, opts) {
  const {
    targetLat,
    targetLon,
    radiusMeters = 100,
    userLat = null,
    userLon = null,
    targetLabel = 'Titik Penataan',
    interactivePick = false,
    onPick = null,
  } = opts;

  let instance = mapInstances.get(container);
  if (!instance || !container._leaflet_id) {
    destroyMap(container);
    const map = window.L.map(container, { zoomControl: true }).setView([targetLat, targetLon], 16);
    attachBaseMapLayer(map);

    const layerGroup = window.L.layerGroup().addTo(map);
    instance = {
      map,
      layerGroup,
      remove: () => map.remove(),
    };
    mapInstances.set(container, instance);

    if (interactivePick && typeof onPick === 'function') {
      map.on('click', (e) => {
        onPick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
      });
    }
  }

  const { map, layerGroup } = instance;
  layerGroup.clearLayers();

  const targetCircle = window.L.circle([targetLat, targetLon], {
    color: '#0f766e',
    fillColor: '#14b8a6',
    fillOpacity: 0.2,
    radius: radiusMeters,
    weight: 2,
  }).addTo(layerGroup);

  window.L.circleMarker([targetLat, targetLon], {
    radius: 8,
    color: '#ffffff',
    weight: 2,
    fillColor: '#0f766e',
    fillOpacity: 1,
  })
    .bindPopup(`<b>${targetLabel}</b><br/>Radius: ${radiusMeters} m`)
    .addTo(layerGroup);

  if (userLat !== null && userLon !== null) {
    const dist = haversineMeters(targetLat, targetLon, userLat, userLon);
    const inside = dist <= radiusMeters;
    const userMarker = window.L.circleMarker([userLat, userLon], {
      radius: 8,
      color: '#ffffff',
      weight: 2,
      fillColor: inside ? '#0284c7' : '#dc2626',
      fillOpacity: 1,
    })
      .bindPopup(`<b>Posisi Anda</b><br/>Jarak: ${dist} m (${inside ? 'Dalam Radius' : 'Luar Radius'})`)
      .addTo(layerGroup);

    window.L.polyline(
      [
        [targetLat, targetLon],
        [userLat, userLon],
      ],
      { color: inside ? '#0284c7' : '#dc2626', weight: 2, dashArray: '5,6' }
    ).addTo(layerGroup);

    const bounds = window.L.latLngBounds([
      [targetLat, targetLon],
      [userLat, userLon],
    ]).extend(targetCircle.getBounds());
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 17 });
    userMarker.openPopup();
  } else {
    map.setView([targetLat, targetLon], 16);
  }

  setTimeout(() => map.invalidateSize(), 120);
}

export function renderOverviewMap(container, { assignments = [], logs = [] }) {
  if (!container) return;
  if (!window.L) {
    const first = assignments[0] || { latitude: -6.90248, longitude: 107.61881, radius_meters: 150, location_name: 'Area Penataan' };
    renderGeofenceMap(container, {
      targetLat: first.latitude,
      targetLon: first.longitude,
      radiusMeters: first.radius_meters,
      targetLabel: first.location_name,
    });
    return;
  }

  destroyMap(container);
  const center = assignments[0]
    ? [assignments[0].latitude, assignments[0].longitude]
    : [-6.9175, 107.6191];

  const map = window.L.map(container).setView(center, 13);
  attachBaseMapLayer(map);

  const boundsPoints = [];
  for (const a of assignments) {
    boundsPoints.push([a.latitude, a.longitude]);
    window.L.circle([a.latitude, a.longitude], {
      color: '#0f766e',
      fillColor: '#14b8a6',
      fillOpacity: 0.16,
      radius: a.radius_meters,
    }).addTo(map);
    window.L.circleMarker([a.latitude, a.longitude], {
      radius: 7,
      color: '#fff',
      weight: 2,
      fillColor: '#0f766e',
      fillOpacity: 1,
    })
      .bindPopup(`<b>${a.code} — ${a.location_name}</b><br/>Periode: ${a.start_date} s.d. ${a.end_date}<br/>Radius: ${a.radius_meters}m`)
      .addTo(map);
  }

  for (const l of logs) {
    boundsPoints.push([l.latitude, l.longitude]);
    window.L.circleMarker([l.latitude, l.longitude], {
      radius: 6,
      color: '#fff',
      weight: 1.5,
      fillColor: l.within_radius ? '#0284c7' : '#dc2626',
      fillOpacity: 0.95,
    })
      .bindPopup(
        `<b>${l.employee_name}</b> (${l.type.toUpperCase()})<br/>${l.recorded_time} WIB • Jarak ${l.distance_meters}m<br/>Status: ${l.status}`
      )
      .addTo(map);
  }

  if (boundsPoints.length > 0) {
    map.fitBounds(window.L.latLngBounds(boundsPoints), { padding: [30, 30], maxZoom: 15 });
  }
  mapInstances.set(container, { map, remove: () => map.remove() });
  setTimeout(() => map.invalidateSize(), 120);
}
