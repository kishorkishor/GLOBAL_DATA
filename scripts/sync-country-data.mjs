import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const TXT_PATH = path.join(ROOT, 'mine info.txt');
const MAP_GEO_PATH = path.join(ROOT, 'public', 'countries_110m.geojson');
const FULL_GEO_PATH = path.join(ROOT, 'public', 'countries.geojson');
const OUTPUT_PATH = path.join(ROOT, 'public', 'country-info.json');
const REPORT_PATH = path.join(ROOT, 'reports', 'country-data-audit.json');

const MANUAL_ALIASES = {
  'Bahamas': { full: 'The Bahamas' },
  'Bosnia and Herzegovina': { map: 'Bosnia and Herz.' },
  'Central African Republic': { map: 'Central African Rep.' },
  'Congo (Congo-Brazzaville)': { map: 'Congo', full: 'Republic of the Congo' },
  "Côte d'Ivoire": { full: 'Ivory Coast' },
  'Czechia (Czech Republic)': { map: 'Czechia', full: 'Czechia' },
  'Democratic Republic of the Congo': { map: 'Dem. Rep. Congo' },
  'Dominican Republic': { map: 'Dominican Rep.' },
  'Equatorial Guinea': { map: 'Eq. Guinea' },
  'Eswatini (fmr. Swaziland)': { map: 'eSwatini', full: 'eSwatini' },
  'Holy See': { full: 'Vatican' },
  'Micronesia': { full: 'Federated States of Micronesia' },
  'Myanmar (formerly Burma)': { map: 'Myanmar', full: 'Myanmar' },
  'Palestine State': { map: 'Palestine', full: 'Palestine' },
  'Sao Tome and Principe': { full: 'São Tomé and Principe' },
  'Solomon Islands': { map: 'Solomon Is.' },
  'South Sudan': { map: 'S. Sudan', full: 'South Sudan' },
  'Timor-Leste': { full: 'East Timor' },
  'Tanzania': { full: 'United Republic of Tanzania' },
  'Serbia': { full: 'Republic of Serbia' },
};

function repairText(input) {
  const value = String(input ?? '').trim();
  if (!value) return '';

  if (/[ÃÂâ]/.test(value)) {
    try {
      const repaired = Buffer.from(value, 'latin1').toString('utf8').trim();
      if (repaired && repaired !== value) return repaired;
    } catch {
      return value;
    }
  }

  return value;
}

function normalizeName(input) {
  return repairText(input)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.'’]/g, '')
    .replace(/\(.*?\)/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitList(input) {
  const value = repairText(input);
  if (!value || value.toLowerCase() === 'none') return [];

  const parts = [];
  let current = '';
  let depth = 0;

  for (const char of value) {
    if (char === '(') depth += 1;
    if (char === ')') depth = Math.max(0, depth - 1);

    if (char === ',' && depth === 0) {
      const token = current.trim();
      if (token) parts.push(token);
      current = '';
      continue;
    }

    current += char;
  }

  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function safeUrl(input) {
  const value = repairText(input);
  if (!value) return null;

  try {
    return new URL(value).toString();
  } catch {
    try {
      return new URL(`https://${value}`).toString();
    } catch {
      return null;
    }
  }
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function computeBBoxCenter(geometry) {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  const visit = coord => {
    const [lng, lat] = coord;
    minLng = Math.min(minLng, lng);
    minLat = Math.min(minLat, lat);
    maxLng = Math.max(maxLng, lng);
    maxLat = Math.max(maxLat, lat);
  };

  const walk = coords => {
    if (typeof coords[0] === 'number') {
      visit(coords);
      return;
    }

    coords.forEach(walk);
  };

  walk(geometry.coordinates);

  if (!Number.isFinite(minLng)) return { lng: 0, lat: 0 };
  return {
    lng: (minLng + maxLng) / 2,
    lat: (minLat + maxLat) / 2,
  };
}

function getFeatureId(feature) {
  if (!feature) return null;

  const props = feature.properties ?? {};
  const candidates = [
    props.ISO_A3,
    props.ADM0_A3,
    props['ISO3166-1-Alpha-3'],
    props.GU_A3,
    props.SU_A3,
    props.WB_A3,
    props.POSTAL,
  ];

  for (const candidate of candidates) {
    const value = repairText(candidate);
    if (!value || value === '-99') continue;
    return value.toUpperCase();
  }

  return normalizeName(
    props.NAME ||
    props.NAME_LONG ||
    props.ADMIN ||
    props.GEOUNIT ||
    props.name ||
    'country'
  ).replace(/\s+/g, '-').toUpperCase();
}

function getMapFeatureNames(feature) {
  const props = feature.properties ?? {};
  return [
    props.NAME,
    props.NAME_LONG,
    props.GEOUNIT,
    props.BRK_NAME,
    props.NAME_CIAWF,
    props.NAME_EN,
    props.FORMAL_EN,
  ].map(repairText).filter(Boolean);
}

function getFullFeatureNames(feature) {
  return [feature.properties?.name].map(repairText).filter(Boolean);
}

function indexFeatures(features, nameCollector) {
  const exact = new Map();
  const normalized = new Map();

  for (const feature of features) {
    for (const name of nameCollector(feature)) {
      exact.set(name, feature);
      normalized.set(normalizeName(name), feature);
    }
  }

  return { exact, normalized };
}

function resolveFeature(name, index, aliasName) {
  const manualName = aliasName ? repairText(aliasName) : null;
  const exactCandidates = [manualName, repairText(name)].filter(Boolean);

  for (const candidate of exactCandidates) {
    const exact = index.exact.get(candidate);
    if (exact) return exact;
  }

  const normalizedCandidates = [
    manualName ? normalizeName(manualName) : null,
    normalizeName(name),
  ].filter(Boolean);

  for (const candidate of normalizedCandidates) {
    const normalized = index.normalized.get(candidate);
    if (normalized) return normalized;
  }

  return null;
}

function parseRows() {
  const raw = fs.readFileSync(TXT_PATH, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean).slice(2);

  return lines.map(line => {
    const [name, governmentWebsite, currentlyMined, foundMinerals, potentialFutureMinerals] =
      line.split('\t');

    const displayName = repairText(name);

    return {
      sourceName: displayName,
      governmentUrl: safeUrl(governmentWebsite),
      currentlyMined: splitList(currentlyMined),
      foundMinerals: splitList(foundMinerals),
      potentialMinerals: splitList(potentialFutureMinerals),
    };
  });
}

const mapGeo = readJson(MAP_GEO_PATH);
const fullGeo = readJson(FULL_GEO_PATH);
const rows = parseRows();
const mapIndex = indexFeatures(mapGeo.features, getMapFeatureNames);
const fullIndex = indexFeatures(fullGeo.features, getFullFeatureNames);

const aliasMatches = [];
const unresolvedRows = [];
const fullOnlyRows = [];

const countryInfo = rows.map(row => {
  const manual = MANUAL_ALIASES[row.sourceName] ?? null;
  const mapFeature = resolveFeature(row.sourceName, mapIndex, manual?.map);
  const fullFeature = resolveFeature(row.sourceName, fullIndex, manual?.full ?? manual?.map);

  if (manual?.map || manual?.full) {
    aliasMatches.push({
      sourceName: row.sourceName,
      mapAlias: manual?.map ?? null,
      fullAlias: manual?.full ?? null,
    });
  }

  if (!mapFeature && !fullFeature) {
    unresolvedRows.push(row.sourceName);
  }

  if (!mapFeature && fullFeature) {
    fullOnlyRows.push(row.sourceName);
  }

  const labelLng = mapFeature?.properties?.LABEL_X ?? computeBBoxCenter((fullFeature ?? mapFeature)?.geometry ?? { coordinates: [[[0, 0]]] }).lng;
  const labelLat = mapFeature?.properties?.LABEL_Y ?? computeBBoxCenter((fullFeature ?? mapFeature)?.geometry ?? { coordinates: [[[0, 0]]] }).lat;
  const id = getFeatureId(mapFeature ?? fullFeature) ?? normalizeName(row.sourceName).replace(/\s+/g, '-').toUpperCase();

  return {
    id,
    iso3: id.length === 3 ? id : null,
    name: row.sourceName,
    displayName: row.sourceName,
    aliases: [manual?.map, manual?.full].map(repairText).filter(Boolean),
    governmentUrl: row.governmentUrl,
    currentlyMined: row.currentlyMined,
    foundMinerals: row.foundMinerals,
    potentialMinerals: row.potentialMinerals,
    hasData: true,
    hasMapFeature: Boolean(mapFeature),
    labelLng,
    labelLat,
    continent: mapFeature?.properties?.CONTINENT ?? null,
    subregion: mapFeature?.properties?.SUBREGION ?? null,
    mapName: mapFeature?.properties?.NAME ?? null,
    fullMapName: fullFeature?.properties?.name ?? null,
  };
}).sort((a, b) => a.displayName.localeCompare(b.displayName));

const matchedIds = new Set(countryInfo.map(entry => entry.id));
const mapFeaturesWithoutData = mapGeo.features
  .filter(feature => !matchedIds.has(getFeatureId(feature)))
  .map(feature => repairText(feature.properties?.NAME || feature.properties?.ADMIN || feature.properties?.NAME_LONG))
  .sort((a, b) => a.localeCompare(b));

const report = {
  generatedAt: new Date().toISOString(),
  totals: {
    dataRows: rows.length,
    mapFeatures: mapGeo.features.length,
    fullFeatures: fullGeo.features.length,
    matchedToMap: countryInfo.filter(entry => entry.hasMapFeature).length,
    matchedToFullOnly: fullOnlyRows.length,
    unresolvedRows: unresolvedRows.length,
    mapFeaturesWithoutData: mapFeaturesWithoutData.length,
  },
  unresolvedRows,
  fullOnlyRows,
  mapFeaturesWithoutData,
  aliasMatches,
};

fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
fs.writeFileSync(OUTPUT_PATH, JSON.stringify(countryInfo, null, 2));
fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));

console.log(`Generated ${countryInfo.length} country records -> ${path.relative(ROOT, OUTPUT_PATH)}`);
console.log(`Wrote audit report -> ${path.relative(ROOT, REPORT_PATH)}`);
console.log(JSON.stringify(report.totals, null, 2));
