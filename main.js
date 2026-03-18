import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Earcut } from 'three/src/extras/Earcut.js';

const GLOBE_R = 100;
const D2R = Math.PI / 180;
const BORDER_R = GLOBE_R + 0.35;
const FILL_R = GLOBE_R + 0.5;
const MARKER_R = GLOBE_R + 3;

const COLORS = {
  border: 0xff6b57,
  hover: 0x57d4ff,
  selected: 0xffb703,
  mine: 0x57d4ff,
  mineMuted: 0x7a8aab,
  mineSelected: 0xffb703,
};

const LAYER_META = {
  none: {
    title: 'Country Overview',
    description: 'Country selection mode. Click countries or use search to inspect mining summaries.',
    supported: true,
  },
  mines: {
    title: 'Mines Layer',
    description: 'Country-level mine markers are rendered from your current mineral dataset.',
    supported: true,
  },
  planes: {
    title: 'Planes Layer',
    description: 'Layer scaffold is ready. Add a planes dataset or API feed to render it.',
    supported: false,
  },
  boats: {
    title: 'Boats Layer',
    description: 'Layer scaffold is ready. Add a vessel dataset or API feed to render it.',
    supported: false,
  },
  trades: {
    title: 'Trades Layer',
    description: 'Layer scaffold is ready. Add route and trade-volume data to render it.',
    supported: false,
  },
  sites: {
    title: 'Sites Layer',
    description: 'Layer scaffold is ready. Add site coordinates and metadata to render it.',
    supported: false,
  },
  weather: {
    title: 'Weather Layer',
    description: 'Layer scaffold is ready. Add weather locations and live feeds to render it.',
    supported: false,
  },
};

const globeRoot = document.getElementById('globe-root');
const tooltip = document.getElementById('tooltip');
const panelContent = document.getElementById('panel-content');
const clearSelectionButton = document.getElementById('clear-selection');
const layerSelect = document.getElementById('layer-select');
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const searchDock = document.getElementById('search-dock');
const searchInput = document.getElementById('country-search');
const searchResults = document.getElementById('search-results');

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x060816, 0.0018);

const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 2000);
camera.position.set(0, 0, 290);

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
globeRoot.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.rotateSpeed = 0.45;
controls.minDistance = 150;
controls.maxDistance = 420;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.26;
controls.target.set(0, 0, 0);
controls.update();

const globeGroup = new THREE.Group();
scene.add(globeGroup);

scene.add(new THREE.AmbientLight(0xffffff, 0.78));
const sun = new THREE.DirectionalLight(0xffffff, 1.35);
sun.position.set(3.5, 2.1, 2);
scene.add(sun);
const rimLight = new THREE.PointLight(0x57d4ff, 0.9, 540);
rimLight.position.set(-200, 40, 210);
scene.add(rimLight);
const emberLight = new THREE.PointLight(0xff6b57, 1.2, 520);
emberLight.position.set(170, -20, 120);
scene.add(emberLight);

const globeMesh = new THREE.Mesh(
  new THREE.SphereGeometry(GLOBE_R, 64, 64),
  new THREE.MeshPhongMaterial({
    color: 0x08111f,
    emissive: 0x030913,
    shininess: 18,
    specular: 0x2a4c64,
  }),
);
globeGroup.add(globeMesh);

globeGroup.add(new THREE.Mesh(
  new THREE.SphereGeometry(GLOBE_R * 1.055, 40, 40),
  new THREE.MeshPhongMaterial({
    color: 0x57d4ff,
    emissive: 0x082945,
    side: THREE.BackSide,
    transparent: true,
    opacity: 0.12,
  }),
));

const markerGroup = new THREE.Group();
globeGroup.add(markerGroup);

scene.add(createStarField());

const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2(-9, -9);
const mouseDown = new THREE.Vector2();
const pointerClient = { x: 0, y: 0 };
const hitPoint = new THREE.Vector3();
const targetQuaternion = new THREE.Quaternion();
const worldUp = new THREE.Vector3(0, 1, 0);
const globeNorth = new THREE.Vector3(0, 1, 0);
const focusCameraDirection = new THREE.Vector3();
const focusNorthWorld = new THREE.Vector3();
const focusNorthProjected = new THREE.Vector3();
const focusUpProjected = new THREE.Vector3();
const focusCross = new THREE.Vector3();
const rollCorrection = new THREE.Quaternion();
const focusDesiredQuaternion = new THREE.Quaternion();
const MULTI_FOCUS_MAX_STEP = THREE.MathUtils.degToRad(34);
const selectionColorScratch = new THREE.Color();

let baseBorderLine = null;
let searchKeyboardIndex = -1;
let needsPick = true;

const state = {
  ready: false,
  activeLayer: 'none',
  selectionMode: 'single',
  countries: [],
  countriesById: new Map(),
  mapFeatureById: new Map(),
  featureIds: [],
  featureIndexById: new Map(),
  featureBBoxes: [],
  featureFills: [],
  hoveredCountryId: null,
  selectedCountryIds: [],
  searchMatches: [],
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeName(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.'’]/g, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function getSelectionColor(id) {
  if (!id || state.selectionMode !== 'multi') return COLORS.selected;
  const hash = hashString(id);
  const hue = hash % 360;
  const saturation = 0.68 + (((hash >>> 8) % 14) / 100);
  const lightness = 0.5 + (((hash >>> 16) % 10) / 100);
  selectionColorScratch.setHSL(hue / 360, saturation, lightness);
  return selectionColorScratch.getHex();
}

function toCssHex(hex) {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

function ll2v3(lat, lng, radius = GLOBE_R) {
  const phi = (90 - lat) * D2R;
  const theta = (lng + 180) * D2R;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  );
}

function v3ToLL(vector) {
  const radius = vector.length();
  const lat = 90 - Math.acos(THREE.MathUtils.clamp(vector.y / radius, -1, 1)) / D2R;
  let lng = (Math.atan2(vector.z, -vector.x) / D2R) - 180;
  if (lng < -180) lng += 360;
  return { lat, lng };
}

function bboxOf(geom) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const visit = ring => {
    ring.forEach(([x, y]) => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    });
  };
  if (geom.type === 'Polygon') geom.coordinates.forEach(visit);
  else geom.coordinates.forEach(poly => poly.forEach(visit));
  return [x0, y0, x1, y1];
}

function inRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses = ((yi > lat) !== (yj > lat)) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

function inFeature(lat, lng, bbox, geom) {
  const wraps = (bbox[2] - bbox[0]) > 180;
  if (!wraps && (lng < bbox[0] || lat < bbox[1] || lng > bbox[2] || lat > bbox[3])) return false;
  const test = coords => inRing(lng, lat, coords[0]) && !coords.slice(1).some(hole => inRing(lng, lat, hole));
  if (geom.type === 'Polygon') return test(geom.coordinates);
  if (geom.type === 'MultiPolygon') return geom.coordinates.some(test);
  return false;
}

function triangulateRing(points3d) {
  if (points3d.length < 3) return null;
  const centroidDir = new THREE.Vector3();
  points3d.forEach(point => centroidDir.add(point.clone().normalize()));
  centroidDir.normalize();
  const cosLimit = Math.cos(55 * D2R);
  for (const point of points3d) {
    if (centroidDir.dot(point.clone().normalize()) < cosLimit) return null;
  }
  const centroid = new THREE.Vector3();
  points3d.forEach(point => centroid.add(point));
  centroid.divideScalar(points3d.length);
  const up = Math.abs(centroidDir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const tx = new THREE.Vector3().crossVectors(up, centroidDir).normalize();
  const ty = new THREE.Vector3().crossVectors(centroidDir, tx).normalize();
  const flat = new Float32Array(points3d.length * 2);
  for (let i = 0; i < points3d.length; i += 1) {
    const delta = new THREE.Vector3().copy(points3d[i]).sub(centroid);
    flat[i * 2] = delta.dot(tx);
    flat[i * 2 + 1] = delta.dot(ty);
  }
  const triangles = Earcut.triangulate(flat, null, 2);
  return triangles.length ? triangles : null;
}

function buildFillMesh(geom) {
  const polygons = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  const positions = [];
  const indices = [];
  let base = 0;

  for (const rings of polygons) {
    const raw = rings[0];
    let hasEast = false;
    let hasWest = false;
    let minLng = Infinity;
    let maxLng = -Infinity;
    raw.forEach(([lng]) => {
      if (lng > 170) hasEast = true;
      if (lng < -170) hasWest = true;
      minLng = Math.min(minLng, lng);
      maxLng = Math.max(maxLng, lng);
    });
    if ((hasEast && hasWest) || (maxLng - minLng > 120)) continue;
    const points = raw.map(([lng, lat]) => ll2v3(lat, lng, FILL_R));
    if (points.length > 1 && points[0].distanceTo(points.at(-1)) < 0.01) points.pop();
    if (points.length < 3) continue;
    const triangles = triangulateRing(points);
    if (!triangles) continue;
    points.forEach(point => positions.push(point.x, point.y, point.z));
    triangles.forEach(index => indices.push(index + base));
    base += points.length;
  }

  if (!indices.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
  }));
}

function buildBBoxFill(geom) {
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  const visit = ring => {
    let hasEast = false;
    let hasWest = false;
    ring.forEach(([lng]) => {
      if (lng > 170) hasEast = true;
      if (lng < -170) hasWest = true;
    });
    ring.forEach(([lng, lat]) => {
      const normalized = (hasEast && hasWest && lng < 0) ? lng + 360 : lng;
      minLng = Math.min(minLng, normalized);
      maxLng = Math.max(maxLng, normalized);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    });
  };
  if (geom.type === 'Polygon') geom.coordinates.forEach(visit);
  else geom.coordinates.forEach(poly => poly.forEach(visit));
  if (!Number.isFinite(minLng)) return null;

  const steps = 26;
  const positions = [];
  const indices = [];
  for (let y = 0; y <= steps; y += 1) {
    for (let x = 0; x <= steps; x += 1) {
      const lng = minLng + ((maxLng - minLng) * x) / steps;
      const lat = minLat + ((maxLat - minLat) * y) / steps;
      const point = ll2v3(lat, lng, FILL_R);
      positions.push(point.x, point.y, point.z);
    }
  }
  for (let y = 0; y < steps; y += 1) {
    for (let x = 0; x < steps; x += 1) {
      const a = y * (steps + 1) + x;
      const b = a + 1;
      const c = a + steps + 1;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
  }));
}

function getFeatureId(feature) {
  const props = feature.properties ?? {};
  for (const key of ['ISO_A3', 'ADM0_A3', 'GU_A3', 'SU_A3', 'WB_A3']) {
    const value = String(props[key] ?? '').trim();
    if (value && value !== '-99') return value.toUpperCase();
  }
  return normalizeName(props.NAME || props.NAME_LONG || props.GEOUNIT || 'country').replace(/\s+/g, '-').toUpperCase();
}

function buildFallbackCountry(feature, id) {
  const props = feature.properties;
  return {
    id,
    iso3: id.length === 3 ? id : null,
    name: props.NAME_LONG || props.NAME || props.GEOUNIT,
    displayName: props.NAME_LONG || props.NAME || props.GEOUNIT,
    aliases: [],
    governmentUrl: null,
    currentlyMined: [],
    foundMinerals: [],
    potentialMinerals: [],
    hasData: false,
    hasMapFeature: true,
    labelLng: props.LABEL_X ?? 0,
    labelLat: props.LABEL_Y ?? 0,
    continent: props.CONTINENT ?? null,
    subregion: props.SUBREGION ?? null,
    mapName: props.NAME ?? null,
    fullMapName: props.NAME_LONG ?? props.NAME ?? null,
  };
}

function createStarField() {
  const geometry = new THREE.BufferGeometry();
  const positions = [];
  for (let i = 0; i < 1200; i += 1) {
    const radius = THREE.MathUtils.randFloat(360, 660);
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(THREE.MathUtils.randFloatSpread(2));
    positions.push(
      radius * Math.sin(phi) * Math.cos(theta),
      radius * Math.cos(phi),
      radius * Math.sin(phi) * Math.sin(theta),
    );
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Points(geometry, new THREE.PointsMaterial({
    color: 0xb9d8ff,
    size: 1.2,
    transparent: true,
    opacity: 0.65,
    sizeAttenuation: true,
  }));
}

function isSelected(id) {
  return state.selectedCountryIds.includes(id);
}

function setBodyPanelState() {
  const shouldOpen = state.selectedCountryIds.length > 0 || !LAYER_META[state.activeLayer].supported;
  document.body.classList.toggle('panel-open', shouldOpen);
}

function renderTags(values, tone) {
  if (!values.length) return '<p class="empty-copy">No data available.</p>';
  return `<div class="chip-row">${values.map(value => `<span class="chip ${tone}">${escapeHtml(value)}</span>`).join('')}</div>`;
}

function renderCountryCard(country) {
  return `
    <article class="country-card">
      <div class="selection-header">
        <p class="eyebrow">${escapeHtml(country.continent ?? 'Country')}</p>
        <h3>${escapeHtml(country.displayName)}</h3>
        <div class="meta-row">
          ${country.subregion ? `<span class="meta-pill">${escapeHtml(country.subregion)}</span>` : ''}
          <span class="meta-pill">${country.hasData ? 'Mining data ready' : 'No mining data'}</span>
          <span class="meta-pill">${country.hasMapFeature ? 'Map-linked' : 'Search-only'}</span>
        </div>
      </div>
      <p>${country.hasData ? `${country.currentlyMined.length} current minerals, ${country.foundMinerals.length} found, ${country.potentialMinerals.length} future.` : 'No mineral summary available yet for this feature.'}</p>
      <div class="country-card-links">
        ${country.governmentUrl ? `<a class="country-link" href="${escapeHtml(country.governmentUrl)}" target="_blank" rel="noreferrer">Government Website</a>` : ''}
      </div>
      <div class="chip-group"><h4>Currently Mined</h4>${renderTags(country.currentlyMined, 'is-accent')}</div>
      <div class="chip-group"><h4>Found Minerals</h4>${renderTags(country.foundMinerals, 'is-warm')}</div>
      <div class="chip-group"><h4>Potential Future</h4>${renderTags(country.potentialMinerals, 'is-danger')}</div>
    </article>
  `;
}

function renderPanel() {
  const layer = LAYER_META[state.activeLayer];
  const selectedCountries = state.selectedCountryIds.map(id => state.countriesById.get(id)).filter(Boolean);

  if (!selectedCountries.length && layer.supported) {
    panelContent.innerHTML = `
      <div class="empty-state">
        <p class="eyebrow">${escapeHtml(layer.title)}</p>
        <h2 class="panel-title">Full-screen globe ready.</h2>
        <p class="empty-copy">${escapeHtml(layer.description)}</p>
        <p class="empty-copy"><strong>Tip:</strong> choose ${state.activeLayer === 'mines' ? 'countries to filter the visible mine markers.' : 'a country or switch to the Mines layer to show map markers.'}</p>
      </div>
    `;
      setBodyPanelState();
      return;
  }

  const selectionChips = selectedCountries.map(country => `
    <span class="selection-chip" style="--selection-chip:${toCssHex(getSelectionColor(country.id))};">
      ${escapeHtml(country.displayName)}
      <button type="button" data-remove-country="${escapeHtml(country.id)}">×</button>
    </span>
  `).join('');

  panelContent.innerHTML = `
    <div class="panel-section">
      <div class="selection-header">
        <p class="eyebrow">${escapeHtml(layer.title)}</p>
        <h2 class="panel-title">${selectedCountries.length ? `${selectedCountries.length} selected ${selectedCountries.length === 1 ? 'country' : 'countries'}` : 'Layer ready'}</h2>
        <p class="panel-copy">${escapeHtml(layer.description)}</p>
        ${selectionChips ? `<div class="selection-chips">${selectionChips}</div>` : ''}
      </div>

      ${!layer.supported ? `<div class="layer-note"><p>${escapeHtml(layer.description)}</p></div>` : ''}
      ${state.activeLayer === 'mines' ? `<div class="layer-note"><p>Current implementation uses country-level mine summary markers based on your mineral dataset. Exact mine-site flags need a dedicated mines dataset with coordinates.</p></div>` : ''}
      <div class="country-stack">${selectedCountries.map(renderCountryCard).join('')}</div>
    </div>
  `;

  setBodyPanelState();
}

function refreshFeatureVisual(id) {
  const index = state.featureIndexById.get(id);
  if (index == null) return;
  const fill = state.featureFills[index];
  if (!fill) return;

  if (isSelected(id)) {
    fill.material.color.setHex(getSelectionColor(id));
    fill.material.opacity = 0.38;
    return;
  }

  if (state.hoveredCountryId === id) {
    fill.material.color.setHex(COLORS.hover);
    fill.material.opacity = 0.22;
    return;
  }

  fill.material.opacity = 0;
}

function clearMarkers() {
  while (markerGroup.children.length) {
    const marker = markerGroup.children[markerGroup.children.length - 1];
    markerGroup.remove(marker);
    marker.geometry.dispose();
    marker.material.dispose();
  }
}

function syncMarkers() {
  clearMarkers();
  if (state.activeLayer !== 'mines') return;

  const hasSelection = state.selectedCountryIds.length > 0;
  state.countries.forEach(country => {
    if (!country.hasData || !Number.isFinite(country.labelLat) || !Number.isFinite(country.labelLng)) return;
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(1.15 + Math.min(country.currentlyMined.length, 8) * 0.18, 12, 12),
      new THREE.MeshBasicMaterial({
        color: isSelected(country.id) ? getSelectionColor(country.id) : (hasSelection ? COLORS.mineMuted : COLORS.mine),
        transparent: true,
        opacity: isSelected(country.id) ? 1 : (hasSelection ? 0.45 : 0.78),
      }),
    );
    marker.position.copy(ll2v3(country.labelLat, country.labelLng, MARKER_R));
    marker.userData.countryId = country.id;
    markerGroup.add(marker);
  });
}

function updateVisuals() {
  state.featureIds.forEach(refreshFeatureVisual);
  syncMarkers();
}

function setHoveredCountry(id, event) {
  if (state.hoveredCountryId === id) {
    if (id) {
      const x = event?.clientX ?? pointerClient.x;
      const y = event?.clientY ?? pointerClient.y;
      tooltip.style.left = `${x + 14}px`;
      tooltip.style.top = `${y + 14}px`;
    }
    return;
  }

  const prev = state.hoveredCountryId;
  state.hoveredCountryId = id;
  if (prev) refreshFeatureVisual(prev);
  if (id) refreshFeatureVisual(id);

  if (!id) {
    tooltip.style.display = 'none';
    document.body.style.cursor = 'default';
    return;
  }

  const country = state.countriesById.get(id);
  const label = state.activeLayer === 'mines' && country?.hasData
    ? `${country.displayName} · ${country.currentlyMined.length} current`
    : country?.displayName ?? id;
  tooltip.textContent = label;
  tooltip.style.display = 'block';
  const x = event?.clientX ?? pointerClient.x;
  const y = event?.clientY ?? pointerClient.y;
  tooltip.style.left = `${x + 14}px`;
  tooltip.style.top = `${y + 14}px`;
  document.body.style.cursor = 'pointer';
}

function keepGlobeNorthUp(quaternion, cameraDirection) {
  focusNorthWorld.copy(globeNorth).applyQuaternion(quaternion);
  focusNorthProjected
    .copy(focusNorthWorld)
    .addScaledVector(cameraDirection, -focusNorthWorld.dot(cameraDirection));
  focusUpProjected
    .copy(worldUp)
    .addScaledVector(cameraDirection, -worldUp.dot(cameraDirection));

  if (focusNorthProjected.lengthSq() < 1e-8 || focusUpProjected.lengthSq() < 1e-8) return;

  focusNorthProjected.normalize();
  focusUpProjected.normalize();
  focusCross.crossVectors(focusNorthProjected, focusUpProjected);
  const roll = Math.atan2(
    cameraDirection.dot(focusCross),
    focusNorthProjected.dot(focusUpProjected),
  );
  rollCorrection.setFromAxisAngle(cameraDirection, roll);
  quaternion.premultiply(rollCorrection);
}

function setFocusTarget(desiredQuaternion) {
  if (state.selectionMode !== 'multi' || state.selectedCountryIds.length < 2) {
    targetQuaternion.copy(desiredQuaternion);
    return;
  }

  const alignment = THREE.MathUtils.clamp(
    Math.abs(globeGroup.quaternion.dot(desiredQuaternion)),
    0,
    1,
  );
  const angle = 2 * Math.acos(alignment);
  if (angle <= MULTI_FOCUS_MAX_STEP) {
    targetQuaternion.copy(desiredQuaternion);
    return;
  }
  targetQuaternion.copy(globeGroup.quaternion).slerp(desiredQuaternion, MULTI_FOCUS_MAX_STEP / angle);
}

function focusSelection() {
  focusCameraDirection.copy(camera.position).sub(controls.target);
  if (focusCameraDirection.lengthSq() === 0) focusCameraDirection.set(0, 0, 1);
  focusCameraDirection.normalize();

  const selected = state.selectedCountryIds.map(id => state.countriesById.get(id)).filter(Boolean);
  if (!selected.length) {
    focusDesiredQuaternion.copy(globeGroup.quaternion);
    keepGlobeNorthUp(focusDesiredQuaternion, focusCameraDirection);
    setFocusTarget(focusDesiredQuaternion);
    return;
  }

  const center = new THREE.Vector3();
  selected.forEach(country => {
    if (Number.isFinite(country.labelLat) && Number.isFinite(country.labelLng)) {
      center.add(ll2v3(country.labelLat, country.labelLng, GLOBE_R).normalize());
    }
  });
  if (center.lengthSq() === 0) {
    focusDesiredQuaternion.copy(globeGroup.quaternion);
    keepGlobeNorthUp(focusDesiredQuaternion, focusCameraDirection);
    setFocusTarget(focusDesiredQuaternion);
    return;
  }
  center.normalize();
  focusDesiredQuaternion.setFromUnitVectors(center, focusCameraDirection);
  keepGlobeNorthUp(focusDesiredQuaternion, focusCameraDirection);
  setFocusTarget(focusDesiredQuaternion);
}

function applySelection(nextIds, source = 'map') {
  state.selectedCountryIds = nextIds;
  if (!nextIds.length) {
    controls.autoRotate = true;
  } else {
    controls.autoRotate = false;
  }
  updateVisuals();
  focusSelection();
  renderPanel();
  if (nextIds.length === 1) {
    const country = state.countriesById.get(nextIds[0]);
    if (country) searchInput.value = country.displayName;
  }
}

function toggleCountrySelection(id, source = 'map') {
  if (!id) return;
  if (state.selectionMode === 'single') {
    applySelection(isSelected(id) ? [] : [id], source);
    return;
  }
  const next = isSelected(id)
    ? state.selectedCountryIds.filter(entry => entry !== id)
    : [...state.selectedCountryIds, id];
  applySelection(next, source);
}

function clearSelection() {
  searchInput.value = '';
  hideSearchResults();
  applySelection([]);
}

function getMarkerHit() {
  if (state.activeLayer !== 'mines' || !markerGroup.children.length) return null;
  raycaster.setFromCamera(mouse, camera);
  const hits = raycaster.intersectObjects(markerGroup.children, false);
  return hits[0]?.object?.userData?.countryId ?? null;
}

function getCountryHit() {
  raycaster.setFromCamera(mouse, camera);
  const hits = raycaster.intersectObject(globeMesh);
  if (!hits.length) return null;
  hitPoint.copy(hits[0].point);
  globeGroup.worldToLocal(hitPoint);
  const { lat, lng } = v3ToLL(hitPoint);
  for (let i = 0; i < state.featureIds.length; i += 1) {
    const feature = state.mapFeatureById.get(state.featureIds[i]);
    if (feature && inFeature(lat, lng, state.featureBBoxes[i], feature.geometry)) {
      return state.featureIds[i];
    }
  }
  return null;
}

function getHoverTarget() {
  return getMarkerHit() ?? getCountryHit();
}

function formatSearchStatus(country) {
  if (state.activeLayer === 'mines' && country.hasData) return `${country.currentlyMined.length} mines+`;
  if (!country.hasData) return 'map only';
  if (!country.hasMapFeature) return 'search only';
  return 'ready';
}

function getSearchTokens(country) {
  return normalizeName([
    country.displayName,
    country.name,
    country.mapName,
    country.fullMapName,
    ...(country.aliases ?? []),
  ].filter(Boolean).join(' '));
}

function hideSearchResults() {
  searchResults.hidden = true;
  state.searchMatches = [];
  searchKeyboardIndex = -1;
}

function renderSearchResults(matches) {
  state.searchMatches = matches;
  searchKeyboardIndex = -1;
  if (!matches.length) {
    searchResults.innerHTML = '<div class="search-result"><div><div class="search-result-title">No matching countries</div><div class="search-result-meta">Try a broader search term.</div></div></div>';
    searchResults.hidden = false;
    return;
  }

  searchResults.innerHTML = matches.map((country, index) => `
    <button class="search-result" type="button" data-index="${index}" data-id="${escapeHtml(country.id)}">
      <div>
        <div class="search-result-title">${escapeHtml(country.displayName)}</div>
        <div class="search-result-meta">${escapeHtml(country.continent ?? 'Unknown region')}${country.subregion ? ` · ${escapeHtml(country.subregion)}` : ''}</div>
      </div>
      <span class="search-result-status">${escapeHtml(formatSearchStatus(country))}</span>
    </button>
  `).join('');
  searchResults.hidden = false;
}

function updateSearch() {
  const query = normalizeName(searchInput.value);
  if (!query) {
    hideSearchResults();
    return;
  }
  const matches = state.countries.filter(country => country.searchText.includes(query)).slice(0, 10);
  renderSearchResults(matches);
}

function syncSearchKeyboard() {
  const buttons = [...searchResults.querySelectorAll('.search-result[data-index]')];
  buttons.forEach(button => button.classList.remove('is-active'));
  if (searchKeyboardIndex < 0 || searchKeyboardIndex >= buttons.length) return;
  buttons[searchKeyboardIndex].classList.add('is-active');
  buttons[searchKeyboardIndex].scrollIntoView({ block: 'nearest' });
}

function resizeRenderer() {
  const width = globeRoot.clientWidth || window.innerWidth;
  const height = globeRoot.clientHeight || window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  needsPick = true;
}

function renderLoading() {
  panelContent.innerHTML = `
    <div class="empty-state">
      <p class="eyebrow">Loading</p>
      <h2 class="panel-title">Preparing the globe.</h2>
      <p class="empty-copy">Loading normalized country data and map geometry.</p>
    </div>
  `;
}

function initializeCountries(geoData, dataset) {
  const borderPositions = [];
  const addRingBorder = ring => {
    const points = ring.map(([lng, lat]) => ll2v3(lat, lng, BORDER_R));
    for (let i = 0; i < points.length - 1; i += 1) {
      borderPositions.push(
        points[i].x, points[i].y, points[i].z,
        points[i + 1].x, points[i + 1].y, points[i + 1].z,
      );
    }
  };
  const addGeomBorder = geom => {
    if (geom.type === 'Polygon') geom.coordinates.forEach(addRingBorder);
    else geom.coordinates.forEach(poly => poly.forEach(addRingBorder));
  };

  dataset.forEach(country => state.countriesById.set(country.id, { ...country }));

  geoData.features.forEach((feature, index) => {
    const id = getFeatureId(feature);
    const fillMesh = buildFillMesh(feature.geometry) ?? buildBBoxFill(feature.geometry);
    if (fillMesh) globeGroup.add(fillMesh);
    const fallback = buildFallbackCountry(feature, id);
    state.countriesById.set(id, { ...fallback, ...(state.countriesById.get(id) ?? {}), hasMapFeature: true });
    state.featureIds[index] = id;
    state.featureIndexById.set(id, index);
    state.mapFeatureById.set(id, feature);
    state.featureBBoxes[index] = feature.bbox ?? bboxOf(feature.geometry);
    state.featureFills[index] = fillMesh;
    addGeomBorder(feature.geometry);
  });

  const borderGeometry = new THREE.BufferGeometry();
  borderGeometry.setAttribute('position', new THREE.Float32BufferAttribute(borderPositions, 3));
  baseBorderLine = new THREE.LineSegments(borderGeometry, new THREE.LineBasicMaterial({ color: COLORS.border }));
  globeGroup.add(baseBorderLine);

  state.countries = [...state.countriesById.values()]
    .map(country => ({ ...country, searchText: getSearchTokens(country) }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  state.countriesById = new Map(state.countries.map(country => [country.id, country]));
  state.ready = true;
  searchInput.disabled = false;
  searchInput.placeholder = `Search ${state.countries.length} countries`;
  renderPanel();
  updateVisuals();
}

async function load() {
  renderLoading();
  try {
    const [geoResponse, dataResponse] = await Promise.all([
      fetch('/countries_110m.geojson'),
      fetch('/country-info.json'),
    ]);
    if (!geoResponse.ok) throw new Error('Unable to load countries_110m.geojson');
    if (!dataResponse.ok) throw new Error('Unable to load country-info.json');
    const [geoData, dataset] = await Promise.all([geoResponse.json(), dataResponse.json()]);
    initializeCountries(geoData, dataset);
  } catch (error) {
    panelContent.innerHTML = `
      <div class="empty-state">
        <p class="eyebrow">Load Error</p>
        <h2 class="panel-title">The map data could not be loaded.</h2>
        <p class="empty-copy">${escapeHtml(error?.message ?? 'Unknown error')}</p>
      </div>
    `;
    document.body.classList.add('panel-open');
  }
}

function attachControlListeners() {
  clearSelectionButton.addEventListener('click', clearSelection);

  layerSelect.addEventListener('change', () => {
    state.activeLayer = layerSelect.value;
    updateVisuals();
    renderPanel();
    needsPick = true;
  });

  modeButtons.forEach(button => {
    button.addEventListener('click', () => {
      state.selectionMode = button.dataset.mode;
      modeButtons.forEach(entry => entry.classList.toggle('is-active', entry === button));
      if (state.selectionMode === 'single' && state.selectedCountryIds.length > 1) {
        applySelection([state.selectedCountryIds.at(-1)]);
      }
    });
  });

  searchInput.addEventListener('input', updateSearch);
  searchInput.addEventListener('keydown', event => {
    if (searchResults.hidden) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      searchKeyboardIndex = Math.min(state.searchMatches.length - 1, searchKeyboardIndex + 1);
      syncSearchKeyboard();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      searchKeyboardIndex = Math.max(0, searchKeyboardIndex - 1);
      syncSearchKeyboard();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const country = state.searchMatches[searchKeyboardIndex] ?? state.searchMatches[0];
      if (country) toggleCountrySelection(country.id, 'search');
      hideSearchResults();
      return;
    }
    if (event.key === 'Escape') hideSearchResults();
  });

  searchResults.addEventListener('click', event => {
    const button = event.target.closest('.search-result[data-id]');
    if (!button) return;
    toggleCountrySelection(button.dataset.id, 'search');
    hideSearchResults();
  });

  panelContent.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-country]');
    if (!remove) return;
    toggleCountrySelection(remove.dataset.removeCountry);
  });

  document.addEventListener('click', event => {
    if (searchDock.contains(event.target)) return;
    hideSearchResults();
  });
}

function attachPointerListeners() {
  renderer.domElement.addEventListener('pointermove', event => {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
    pointerClient.x = event.clientX;
    pointerClient.y = event.clientY;
    needsPick = true;
  });

  renderer.domElement.addEventListener('pointerleave', () => {
    mouse.set(-9, -9);
    setHoveredCountry(null);
  });

  renderer.domElement.addEventListener('pointerdown', event => {
    mouseDown.set(event.clientX, event.clientY);
  });

  renderer.domElement.addEventListener('pointerup', event => {
    const dx = event.clientX - mouseDown.x;
    const dy = event.clientY - mouseDown.y;
    if ((dx * dx) + (dy * dy) > 25) return;
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
    const id = getMarkerHit() ?? getCountryHit();
    if (id) toggleCountrySelection(id);
  });

  controls.addEventListener('change', () => { needsPick = true; });
}

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  globeGroup.quaternion.slerp(targetQuaternion, 0.08);

  if (needsPick && state.ready) {
    setHoveredCountry(getHoverTarget());
    needsPick = false;
  }

  renderer.render(scene, camera);
}

searchInput.disabled = true;
renderLoading();
attachControlListeners();
attachPointerListeners();

const resizeObserver = new ResizeObserver(() => resizeRenderer());
resizeObserver.observe(globeRoot);
window.addEventListener('resize', resizeRenderer);

resizeRenderer();
load();
animate();
