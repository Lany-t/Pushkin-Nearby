// Free pedestrian routing using independent OpenStreetMap-based providers.
// Order: Valhalla (side-aware pedestrian routing) -> FOSSGIS OSRM foot (curb approach) -> BRouter fallback.
// Requests contain waypoint coordinates; public services may log them. Be polite:
// one request per 1.1s, short timeouts, deduplication and a 15-minute in-memory cache.

const BROUTER_URL = "https://brouter.de/brouter";
const VALHALLA_URL = "https://valhalla1.openstreetmap.de/route";
const VALHALLA_MATRIX_URL = "https://valhalla1.openstreetmap.de/sources_to_targets";
const FOSSGIS_OSRM_BASE_URL = "https://routing.openstreetmap.de/routed-foot/route/v1/driving";

const MIN_REQUEST_INTERVAL_MS = 1100;
const BROUTER_TIMEOUT_MS = 6500;
const VALHALLA_TIMEOUT_MS = 8000;
const FOSSGIS_TIMEOUT_MS = 5500;
const WAYPOINT_SNAP_RADIUS_METERS = 40;
const WAYPOINT_SEARCH_CUTOFF_METERS = 100;
const STREET_SIDE_TOLERANCE_METERS = 2;
const STREET_SIDE_MAX_DISTANCE_METERS = 60;
const MAX_ROUTE_ENDPOINT_GAP_METERS = 80;
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 32;

const routeCache = new Map();
const inFlightRoutes = new Map();
const matrixCache = new Map();
let lastRequestStartedAt = 0;
let requestQueue = Promise.resolve();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePoints(points) {
  if (!Array.isArray(points) || points.length < 2) {
    throw new Error("Для построения прогулки нужны как минимум две точки.");
  }
  if (points.length > 10) {
    throw new Error("В одном пешем маршруте можно использовать не более десяти точек, включая начало.");
  }

  const normalized = points.map((point, index) => {
    if (!Array.isArray(point) || point.length < 2) {
      throw new Error(`Некорректные координаты точки №${index + 1}.`);
    }
    const lon = Number(point[0]);
    const lat = Number(point[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) {
      throw new Error(`Некорректные координаты точки №${index + 1}.`);
    }
    // Number#toFixed always uses a dot decimal separator, independent of locale.
    return [Number(lon.toFixed(6)), Number(lat.toFixed(6))];
  });

  return normalized.filter((point, index) => index === 0
    || point[0] !== normalized[index - 1][0]
    || point[1] !== normalized[index - 1][1]);
}

function cacheKey(points) {
  return points.map(([lon, lat]) => `${lon},${lat}`).join(";");
}

async function throttledFetch(url, options, timeoutMs, providerName) {
  const wait = Math.max(0, MIN_REQUEST_INTERVAL_MS - (Date.now() - lastRequestStartedAt));
  if (wait > 0) await delay(wait);
  lastRequestStartedAt = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      mode: "cors",
      credentials: "omit",
      referrerPolicy: "strict-origin-when-cross-origin",
      ...options,
      signal: controller.signal,
    });
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`${providerName}: сервер вернул нечитаемый ответ (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      const message = payload?.error || payload?.message || `HTTP ${response.status}`;
      throw new Error(`${providerName}: ${message}`);
    }
    return payload;
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error(`${providerName}: тайм-аут ${Math.round(timeoutMs / 1000)} с.`);
    }
    const message = String(error?.message || "ошибка соединения");
    if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(message)) {
      throw new Error(`${providerName}: сервер недоступен из этой сети.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function assertLineString(geometry, providerName) {
  if (geometry?.type !== "LineString" || !Array.isArray(geometry.coordinates) || geometry.coordinates.length < 2) {
    throw new Error(`${providerName}: не получена геометрия маршрута.`);
  }
  const coordinates = geometry.coordinates.map((point) => [Number(point[0]), Number(point[1])]);
  if (coordinates.some(([lon, lat]) => !Number.isFinite(lon) || !Number.isFinite(lat))) {
    throw new Error(`${providerName}: в геометрии обнаружены некорректные координаты.`);
  }
  return { type: "LineString", coordinates };
}

function geometryLengthMeters(coordinates) {
  const toRad = (value) => value * Math.PI / 180;
  let meters = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    const [lon1, lat1] = coordinates[index - 1];
    const [lon2, lat2] = coordinates[index];
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2
      + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    meters += 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  return meters;
}

function routeEndpointDistanceMeters(actual, requested) {
  return geometryLengthMeters([actual, requested]);
}

function assertRouteLegEndpoints(legCoordinates, points, legIndex) {
  const requestedStart = points[legIndex];
  const requestedEnd = points[legIndex + 1];
  const startGap = routeEndpointDistanceMeters(legCoordinates[0], requestedStart);
  const endGap = routeEndpointDistanceMeters(legCoordinates.at(-1), requestedEnd);
  if (startGap > MAX_ROUTE_ENDPOINT_GAP_METERS || endGap > MAX_ROUTE_ENDPOINT_GAP_METERS) {
    const badPoint = startGap > endGap ? legIndex + 1 : legIndex + 2;
    const gap = Math.round(Math.max(startGap, endGap));
    throw new Error(`Valhalla: остановка №${badPoint} привязалась к пешеходной сети слишком далеко (${gap} м). Пробуем другой маршрутизатор.`);
  }
  return { startGap, endGap };
}

function makeRouteResult({ geometry, length, duration, source, sourceUrl, guidance = [], snappedWaypoints = [] }) {
  const normalizedGeometry = assertLineString(geometry, source);
  const numericLength = Number(length);
  const numericDuration = Number(duration);
  const resolvedLength = Number.isFinite(numericLength) && numericLength > 0
    ? numericLength : geometryLengthMeters(normalizedGeometry.coordinates);
  const resolvedDuration = Number.isFinite(numericDuration) && numericDuration > 0
    ? numericDuration : (resolvedLength / 1000 / 4.5) * 3600;
  return {
    geometry: normalizedGeometry,
    length: resolvedLength,
    duration: resolvedDuration,
    guidance: Array.isArray(guidance) ? guidance : [],
    snappedWaypoints: Array.isArray(snappedWaypoints) ? snappedWaypoints : [],
    source,
    sourceUrl,
  };
}

async function requestBRouter(points) {
  const url = new URL(BROUTER_URL);
  url.search = new URLSearchParams({
    lonlats: points.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join("|"),
    profile: "shortest", // BRouter's default foot_fast/foot_short profile mapping.
    alternativeidx: "0",
    format: "geojson",
    timode: "0",
  }).toString();

  const payload = await throttledFetch(url.toString(), {
    method: "GET",
    headers: { Accept: "application/geo+json, application/json" },
  }, BROUTER_TIMEOUT_MS, "BRouter");

  const feature = payload?.features?.find((item) => item?.geometry?.type === "LineString");
  if (!feature) {
    const serverMessage = payload?.message || payload?.error;
    throw new Error(serverMessage ? `BRouter: ${serverMessage}` : "BRouter: в ответе нет линии маршрута.");
  }
  const props = feature.properties || {};
  const trackLength = Number(props["track-length"]);
  const totalTime = Number(props["total-time"]);
  return makeRouteResult({
    geometry: feature.geometry,
    length: trackLength,
    duration: totalTime,
    source: "BRouter · резервный пеший маршрут · точность стороны не гарантируется · OpenStreetMap",
    sourceUrl: "https://brouter.de/",
  });
}

function decodePolyline6(encoded) {
  if (typeof encoded !== "string" || !encoded.length) {
    throw new Error("Valhalla: пустая геометрия маршрута.");
  }
  let index = 0;
  let latitude = 0;
  let longitude = 0;
  const coordinates = [];

  const readDelta = () => {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      if (index >= encoded.length || shift > 30) throw new Error("Valhalla: повреждена polyline6 геометрия.");
      byte = encoded.charCodeAt(index) - 63;
      index += 1;
      if (byte < 0 || byte > 63) throw new Error("Valhalla: некорректный символ polyline6.");
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return (result & 1) ? ~(result >> 1) : (result >> 1);
  };

  while (index < encoded.length) {
    latitude += readDelta();
    longitude += readDelta();
    coordinates.push([longitude / 1e6, latitude / 1e6]);
  }
  if (coordinates.length < 2) throw new Error("Valhalla: маршрут содержит слишком мало точек.");
  return { type: "LineString", coordinates };
}

async function requestValhalla(points) {
  const body = {
    locations: points.map(([lon, lat]) => ({
      lat,
      lon,
      type: "break",
      radius: WAYPOINT_SNAP_RADIUS_METERS,
      search_cutoff: WAYPOINT_SEARCH_CUTOFF_METERS,
      rank_candidates: true,
      node_snap_tolerance: 2,
      street_side_tolerance: STREET_SIDE_TOLERANCE_METERS,
      street_side_max_distance: STREET_SIDE_MAX_DISTANCE_METERS,
      // Prefer arriving at and leaving a POI from the same side that its
      // coordinate occupies relative to the street. A tighter side tolerance
      // helps when POI coordinates sit just off the mapped road centreline.
      preferred_side: "same",
    })),
    costing: "pedestrian",
    costing_options: {
      pedestrian: {
        // Slightly prefer dedicated footways/sidewalks. Keep the bias modest:
        // map data may be incomplete and must not make a valid route impossible.
        walkway_factor: 0.85,
        sidewalk_factor: 0.85,
        alley_factor: 2.0,
        driveway_factor: 5.0,
        // Adds explicit crossing / stairs / bridge narration to the collapsed
        // turn-by-turn guide. It does not change the pedestrian route profile.
        type: "blind",
      },
    },
    units: "kilometers",
    language: "ru-RU",
    directions_type: "instructions",
    shape_format: "polyline6",
  };
  const payload = await throttledFetch(VALHALLA_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Client-Id": "pushkin-nearby-mobile",
    },
    body: JSON.stringify(body),
  }, VALHALLA_TIMEOUT_MS, "Valhalla");

  const trip = payload?.trip;
  if (!trip || (Number.isFinite(Number(trip.status)) && Number(trip.status) !== 0)) {
    throw new Error(`Valhalla: ${trip?.status_message || payload?.error || "не удалось построить пеший путь."}`);
  }
  const rawLegs = Array.isArray(trip.legs) ? trip.legs : [];
  if (rawLegs.length !== points.length - 1) {
    throw new Error(`Valhalla: ожидалось ${points.length - 1} участков маршрута, получено ${rawLegs.length}.`);
  }
  const coordinates = [];
  const guidance = [];
  const endpointGaps = [];
  for (const [legIndex, leg] of rawLegs.entries()) {
    const part = decodePolyline6(leg.shape).coordinates;
    const endpointGap = assertRouteLegEndpoints(part, points, legIndex);
    endpointGaps.push(endpointGap);
    for (const point of part) {
      const last = coordinates.at(-1);
      if (!last || last[0] !== point[0] || last[1] !== point[1]) coordinates.push(point);
    }
    const maneuvers = (Array.isArray(leg.maneuvers) ? leg.maneuvers : [])
      .map((maneuver) => ({
        instruction: String(maneuver.instruction || "").trim(),
        length: Number.isFinite(Number(maneuver.length)) ? Number(maneuver.length) * 1000 : null,
        time: Number.isFinite(Number(maneuver.time)) ? Number(maneuver.time) : null,
        streetNames: Array.isArray(maneuver.street_names)
          ? maneuver.street_names.map((name) => String(name).trim()).filter(Boolean).slice(0, 3)
          : [],
        type: Number.isFinite(Number(maneuver.type)) ? Number(maneuver.type) : null,
      }))
      .filter((maneuver) => maneuver.instruction);
    guidance.push(maneuvers);
  }
  const geometry = { type: "LineString", coordinates };
  const summary = trip.summary || {};
  const snappedWaypoints = (Array.isArray(trip.locations) ? trip.locations : []).map((location, index) => {
    const adjacentGaps = [];
    if (index > 0 && endpointGaps[index - 1]) adjacentGaps.push(endpointGaps[index - 1].endGap);
    if (index < endpointGaps.length && endpointGaps[index]) adjacentGaps.push(endpointGaps[index].startGap);
    return {
      index,
      sideOfStreet: String(location.side_of_street || "unknown"),
      snapDistanceMeters: adjacentGaps.length ? Math.max(...adjacentGaps) : null,
    };
  });
  return makeRouteResult({
    geometry,
    length: Number(summary.length) * 1000, // request units are kilometers
    duration: summary.time,
    guidance,
    snappedWaypoints,
    source: "Valhalla pedestrian · side-aware · OpenStreetMap",
    sourceUrl: "https://valhalla.openstreetmap.de/",
  });
}

function explainOsrmError(code, message = "") {
  const suffix = message ? ` ${String(message).trim()}` : "";
  switch (code) {
    case "NoRoute":
      return "Не найден непрерывный пешеходный путь.";
    case "NoSegment":
      return "Одна из точек не привязалась к пешеходной сети.";
    case "TooBig":
      return "Маршрут слишком сложный для одного запроса.";
    default:
      return `Ошибка OSRM ${code || "UnknownError"}.${suffix}`;
  }
}

async function requestFossgisOsrm(points) {
  const coordinates = points.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join(";");
  const query = new URLSearchParams({
    overview: "full",
    geometries: "geojson",
    steps: "true",
    generate_hints: "false",
    radiuses: points.map(() => WAYPOINT_SNAP_RADIUS_METERS).join(";"),
    approaches: points.map(() => "curb").join(";"),
  });
  const url = `${FOSSGIS_OSRM_BASE_URL}/${coordinates}?${query.toString()}`;
  const payload = await throttledFetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
  }, FOSSGIS_TIMEOUT_MS, "FOSSGIS OSRM");
  if (payload?.code !== "Ok") throw new Error(explainOsrmError(payload?.code, payload?.message));
  const route = payload.routes?.[0];
  if (!route?.geometry) throw new Error("FOSSGIS OSRM: в ответе нет геометрии маршрута.");
  const guidance = (Array.isArray(route.legs) ? route.legs : []).map((leg) => (
    (Array.isArray(leg.steps) ? leg.steps : []).map((step) => {
      const maneuver = step.maneuver || {};
      const modifier = String(maneuver.modifier || "");
      const directions = {
        left: "налево", right: "направо", straight: "прямо",
        "slight left": "немного левее", "slight right": "немного правее",
        "sharp left": "резко налево", "sharp right": "резко направо",
        uturn: "развернись",
      };
      const street = String(step.name || "").trim();
      const type = String(maneuver.type || "");
      let instruction = "";
      if (type === "depart") instruction = street ? `Начни движение по улице «${street}»` : "Начни движение по маршруту";
      else if (type === "arrive") instruction = "Ты у следующей точки";
      else if (type === "roundabout") instruction = `На круговом движении выбери ${maneuver.exit || "нужный"} съезд${street ? ` на «${street}»` : ""}`;
      else if (["turn", "continue", "new name", "merge", "on ramp", "off ramp", "fork"].includes(type)) {
        const action = directions[modifier] || (type === "continue" ? "прямо" : "по указателю");
        instruction = `${type === "continue" ? "Продолжай" : "Поверни"} ${action}${street ? ` на «${street}»` : ""}`;
      }
      return {
        instruction,
        length: Number.isFinite(Number(step.distance)) ? Number(step.distance) : null,
        time: Number.isFinite(Number(step.duration)) ? Number(step.duration) : null,
        streetNames: street ? [street] : [],
        type,
      };
    }).filter((maneuver) => maneuver.instruction)
  ));
  const snappedWaypoints = (Array.isArray(payload.waypoints) ? payload.waypoints : []).map((waypoint, index) => ({
    index,
    distance: Number.isFinite(Number(waypoint.distance)) ? Number(waypoint.distance) : null,
    snapDistanceMeters: Number.isFinite(Number(waypoint.distance)) ? Number(waypoint.distance) : null,
    approach: "curb",
  }));
  return makeRouteResult({
    geometry: route.geometry,
    length: route.distance,
    duration: route.duration,
    guidance,
    snappedWaypoints,
    source: "FOSSGIS OSRM foot · curb approach · OpenStreetMap",
    sourceUrl: "https://routing.openstreetmap.de/about.html",
  });
}

async function requestRouteWithFallback(points) {
  const providers = [requestValhalla, requestFossgisOsrm, requestBRouter];
  const failures = [];
  for (const provider of providers) {
    try {
      return await provider(points);
    } catch (error) {
      failures.push(String(error?.message || "неизвестная ошибка"));
    }
  }
  throw new Error(
    "Не удалось связаться ни с одним бесплатным пешеходным маршрутизатором. "
    + "Попробовали Valhalla, резервный FOSSGIS и BRouter. "
    + "Возможно, часть зарубежных серверов недоступна из твоей сети. "
    + `Подробности: ${failures.join(" · ")}`
  );
}


const MATRIX_CACHE_TTL_MS = 15 * 60 * 1000;
const MATRIX_TIMEOUT_MS = 7500;

function coordinateKey(nodes) {
  return nodes.map(({ lon, lat }) => `${Number(lon).toFixed(5)},${Number(lat).toFixed(5)}`).join(";");
}

function finiteCost(value) {
  if (value === null || value === undefined || value === "") return Infinity;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : Infinity;
}

/** Convert Valhalla's concise sources_to_targets matrix to a square cost matrix. */
export function readValhallaCostMatrix(payload, nodeCount) {
  const matrix = payload?.sources_to_targets;
  const durations = matrix?.durations;
  const distances = matrix?.distances;
  const primary = Array.isArray(durations) ? durations : distances;
  if (!Array.isArray(primary) || primary.length !== nodeCount) {
    throw new Error("Valhalla не вернул матрицу пешеходных расстояний.");
  }
  return primary.map((row, rowIndex) => {
    if (!Array.isArray(row) || row.length !== nodeCount) {
      throw new Error("Valhalla вернул неполную матрицу маршрутов.");
    }
    return row.map((value, columnIndex) => rowIndex === columnIndex ? 0 : finiteCost(value));
  });
}

/**
 * Exact Held–Karp solver for an open path. Matrix index 0 is the fixed start;
 * every other node is visited exactly once, and the final node is unrestricted.
 * Returned indices refer to the original node array and exclude the start.
 */
export function solveOpenPathFromMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 2 || matrix.length > 10) return null;
  const size = matrix.length;
  if (matrix.some((row) => !Array.isArray(row) || row.length !== size)) return null;
  const stopCount = size - 1;
  const stateCount = 1 << stopCount;
  const dp = Array.from({ length: stateCount }, () => new Float64Array(stopCount).fill(Infinity));
  const previous = Array.from({ length: stateCount }, () => new Int8Array(stopCount).fill(-1));

  for (let stop = 0; stop < stopCount; stop += 1) {
    const cost = finiteCost(matrix[0][stop + 1]);
    if (Number.isFinite(cost)) dp[1 << stop][stop] = cost;
  }

  for (let mask = 1; mask < stateCount; mask += 1) {
    for (let last = 0; last < stopCount; last += 1) {
      const current = dp[mask][last];
      if (!Number.isFinite(current) || !(mask & (1 << last))) continue;
      for (let next = 0; next < stopCount; next += 1) {
        const bit = 1 << next;
        if (mask & bit) continue;
        const leg = finiteCost(matrix[last + 1][next + 1]);
        if (!Number.isFinite(leg)) continue;
        const nextMask = mask | bit;
        const candidate = current + leg;
        if (candidate < dp[nextMask][next]) {
          dp[nextMask][next] = candidate;
          previous[nextMask][next] = last;
        }
      }
    }
  }

  const fullMask = stateCount - 1;
  let last = -1;
  let best = Infinity;
  for (let stop = 0; stop < stopCount; stop += 1) {
    if (dp[fullMask][stop] < best) {
      best = dp[fullMask][stop];
      last = stop;
    }
  }
  if (last < 0 || !Number.isFinite(best)) return null;

  const order = new Array(stopCount);
  let mask = fullMask;
  for (let position = stopCount - 1; position >= 0; position -= 1) {
    order[position] = last + 1;
    const prior = previous[mask][last];
    mask ^= 1 << last;
    last = prior;
  }
  return order;
}

function greatCircleMeters(a, b) {
  const rad = Math.PI / 180;
  const lat1 = a.lat * rad;
  const lat2 = b.lat * rad;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function buildStraightLineMatrix(nodes) {
  return nodes.map((from, row) => nodes.map((to, column) => row === column ? 0 : greatCircleMeters(from, to)));
}

async function requestWalkingCostMatrix(nodes) {
  const key = coordinateKey(nodes);
  const cached = matrixCache.get(key);
  if (cached && Date.now() - cached.savedAt < MATRIX_CACHE_TTL_MS) return cached.matrix;
  if (cached) matrixCache.delete(key);

  const makeMatrixLocation = ({ lat, lon }) => ({
    lat,
    lon,
    radius: WAYPOINT_SNAP_RADIUS_METERS,
    search_cutoff: WAYPOINT_SEARCH_CUTOFF_METERS,
    rank_candidates: true,
    node_snap_tolerance: 2,
    street_side_tolerance: STREET_SIDE_TOLERANCE_METERS,
    street_side_max_distance: STREET_SIDE_MAX_DISTANCE_METERS,
    preferred_side: "same",
  });
  const body = {
    sources: nodes.map(makeMatrixLocation),
    targets: nodes.map(makeMatrixLocation),
    costing: "pedestrian",
    units: "kilometers",
    verbose: false,
  };
  const payload = await throttledFetch(VALHALLA_MATRIX_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Client-Id": "pushkin-nearby-mobile",
    },
    body: JSON.stringify(body),
  }, MATRIX_TIMEOUT_MS, "Valhalla Matrix");
  const matrix = readValhallaCostMatrix(payload, nodes.length);
  matrixCache.set(key, { savedAt: Date.now(), matrix });
  while (matrixCache.size > MAX_CACHE_ENTRIES) matrixCache.delete(matrixCache.keys().next().value);
  return matrix;
}

/**
 * Sort selected places into the shortest walking-time order from a fixed origin.
 * Stops are never returned to the origin; the final destination is free.
 * On a matrix-server outage the same exact solver uses straight-line distances.
 */
export async function optimizeWalkingStopOrder(origin, places) {
  if (!origin || !Number.isFinite(Number(origin.lat)) || !Number.isFinite(Number(origin.lon))) {
    throw new Error("Для автоматического порядка нужна стартовая точка.");
  }
  const selected = Array.isArray(places) ? places.filter((place) =>
    place && place.id && Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lon))
  ) : [];
  if (!selected.length) throw new Error("Сначала выбери хотя бы одно место.");
  if (selected.length > 9) throw new Error("За одну прогулку можно выбрать не более девяти мест.");

  const nodes = [
    { lat: Number(origin.lat), lon: Number(origin.lon) },
    ...selected.map((place) => ({ lat: Number(place.lat), lon: Number(place.lon) })),
  ];

  try {
    const matrix = await requestWalkingCostMatrix(nodes);
    const order = solveOpenPathFromMatrix(matrix);
    if (!order) throw new Error("Не удалось связать все выбранные места пешими дорогами.");
    return { ids: order.map((index) => selected[index - 1].id), method: "pedestrian-time" };
  } catch (error) {
    const matrix = buildStraightLineMatrix(nodes);
    const order = solveOpenPathFromMatrix(matrix);
    if (!order) throw new Error("Не удалось подобрать порядок посещения выбранных мест.");
    return {
      ids: order.map((index) => selected[index - 1].id),
      method: "straight-line",
      warning: String(error?.message || "Пешеходная матрица недоступна."),
    };
  }
}

/** Build a real walking route through ordered [longitude, latitude] points. */
export async function getWalkingRoute(points) {
  const normalized = normalizePoints(points);
  if (normalized.length < 2) {
    throw new Error("Начальная точка совпадает с первой остановкой. Добавь ещё одну точку маршрута.");
  }

  const key = cacheKey(normalized);
  const cached = routeCache.get(key);
  if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
    return { ...cached.route, cached: true };
  }
  if (cached) routeCache.delete(key);
  if (inFlightRoutes.has(key)) return inFlightRoutes.get(key);

  const run = () => requestRouteWithFallback(normalized);
  const pending = requestQueue.then(run, run);
  requestQueue = pending.catch(() => {});

  const routePromise = pending.then((route) => {
    routeCache.set(key, { savedAt: Date.now(), route });
    while (routeCache.size > MAX_CACHE_ENTRIES) {
      routeCache.delete(routeCache.keys().next().value);
    }
    return { ...route, cached: false };
  }).finally(() => inFlightRoutes.delete(key));
  inFlightRoutes.set(key, routePromise);
  return routePromise;
}

export function clearWalkingRouteCache() {
  routeCache.clear();
  matrixCache.clear();
}

export const WALKING_ROUTING_INFO = Object.freeze({
  providers: ["Valhalla", "FOSSGIS OSRM", "BRouter"],
  data: "OpenStreetMap contributors",
  primary: VALHALLA_URL,
  fallback: [FOSSGIS_OSRM_BASE_URL, BROUTER_URL],
  minRequestIntervalMs: MIN_REQUEST_INTERVAL_MS,
  cacheTtlMs: CACHE_TTL_MS,
  publicDemo: true,
});
