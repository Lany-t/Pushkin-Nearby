// Yandex Maps JavaScript API 3.0 adapter.
// Yandex Maps provides the basemap and map interactions. Pedestrian routing is
// calculated by Valhalla first, with curb-aware OSRM and BRouter fallbacks over OSM.

import { MAP_DEFAULTS } from "./config.js";
import { PLACES } from "./data.js";
import { getWalkingRoute } from "./routing.js";

const API_URL = "https://api-maps.yandex.ru/v3/";
// Yandex LngLatBounds order is SOUTH-WEST first, then NORTH-EAST.
// The region keeps the map focused on Moscow and nearby Pushkin locations
// (including Ostafyevo), while leaving enough room to pan on desktop screens.
// It is intentionally regional rather than a city-centre-only box.
const MAP_BOUNDS = [[36.50, 55.10], [38.75, 56.42]];
const MAP_MAX_ZOOM = 22;
const MAP_ZOOM_EDGE_PADDING_PX = 18;
const WEB_MERCATOR_RADIUS = 6378137;

function mercatorY(latitude) {
  const radians = latitude * Math.PI / 180;
  return WEB_MERCATOR_RADIUS * Math.log(Math.tan(Math.PI / 4 + radians / 2));
}

// Calculate the minimum zoom from the actual map viewport and the restricted
// geographic area. This is not a preset zoom cap: it is the point at which the
// visible viewport would otherwise become larger than the allowed region.
export function getMinimumMapZoom(bounds, viewportWidth, viewportHeight, edgePadding = MAP_ZOOM_EDGE_PADDING_PX) {
  const [[west, south], [east, north]] = bounds;
  const widthMeters = WEB_MERCATOR_RADIUS * (east - west) * Math.PI / 180;
  const heightMeters = mercatorY(north) - mercatorY(south);
  const width = Math.max(1, Number(viewportWidth) - edgePadding * 2);
  const height = Math.max(1, Number(viewportHeight) - edgePadding * 2);
  if (!(widthMeters > 0) || !(heightMeters > 0)) return 0;

  const worldPixels = 256;
  const widthZoom = Math.log2((width * 2 * Math.PI * WEB_MERCATOR_RADIUS) / (worldPixels * widthMeters));
  const heightZoom = Math.log2((height * 2 * Math.PI * WEB_MERCATOR_RADIUS) / (worldPixels * heightMeters));
  // A small 0.12-level safety margin prevents floating-point edge leakage.
  return Math.max(0, Math.min(MAP_MAX_ZOOM, Math.max(widthZoom, heightZoom) + 0.12));
}

// Keep useful map context, but de-emphasize generic POI, transport stops and
// building detail. The app's own Pushkin markers remain visually dominant.
const MAP_CUSTOMIZATION = [
  // Generic POI stay discoverable, but are noticeably quieter than app markers.
  { tags: { all: ["poi"] }, elements: "label.icon", stylers: [{ zoom: [12, 20], opacity: 0.30, scale: 0.68 }] },
  { tags: { all: ["poi"] }, elements: "label.text", stylers: [{ zoom: [13, 20], opacity: 0.43 }] },
  // Restaurants and cafés cause most of the visual noise in central Moscow.
  { tags: { all: ["poi", "food_and_drink"] }, elements: "label.icon", stylers: [{ zoom: [12, 20], opacity: 0.12, scale: 0.52 }] },
  { tags: { all: ["poi", "food_and_drink"] }, elements: "label.text", stylers: [{ zoom: [13, 20], opacity: 0.28 }] },
  // Keep major sights clear enough to work as orientation points.
  { tags: { all: ["poi", "major_landmark"] }, elements: "label.icon", stylers: [{ zoom: [11, 20], opacity: 0.92, scale: 0.94 }] },
  { tags: { all: ["poi", "major_landmark"] }, elements: "label.text", stylers: [{ zoom: [12, 20], opacity: 0.82 }] },
  // Metro entrances and bus stops are present, but no longer dominate the map.
  { tags: { all: ["transit_location"] }, elements: "label.icon", stylers: [{ zoom: [12, 20], opacity: 0.18, scale: 0.56 }] },
  { tags: { all: ["transit_location"] }, elements: "label.text", stylers: [{ zoom: [13, 20], opacity: 0.34 }] },
  // De-emphasize building blocks at street level without hiding their outlines.
  { tags: { all: ["structure", "building"] }, elements: "geometry", stylers: [{ zoom: [15, 20], opacity: 0.20 }] },
];
let apiPromise;

function mapError(code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function withTimeout(promise, timeoutMs, code, message) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = window.setTimeout(() => reject(mapError(code, message)), timeoutMs);
    }),
  ]).finally(() => window.clearTimeout(timer));
}

export async function loadYandexMapsApi() {
  if (globalThis.ymaps3?.ready) {
    return withTimeout(
      globalThis.ymaps3.ready.then(() => globalThis.ymaps3),
      30000,
      "YANDEX_READY_TIMEOUT",
      "Яндекс Карты не завершили инициализацию за 30 секунд. Проверь подключение и настройки ключа."
    );
  }
  if (apiPromise) return apiPromise;

  apiPromise = (async () => {
    let config;
    try {
      config = await import(`./config.js?key-check=${Date.now()}`);
    } catch (error) {
      throw mapError("YANDEX_CONFIG_LOAD", "Не удалось прочитать config.js. Проверь, что сервер запущен из папки pushkin-nearby.", error);
    }

    const key = String(config.YANDEX_MAPS_API_KEY || "").trim();
    const placeholderKeys = new Set(["API", "YOUR_API_KEY", "PASTE_YANDEX_MAPS_API_KEY_HERE", "ТВОЙ_API_КЛЮЧ"]);
    if (!key || placeholderKeys.has(key)) {
      throw mapError("YANDEX_KEY_MISSING", "В config.js не найден API-ключ. Вставь ключ в YANDEX_MAPS_API_KEY.");
    }
    if (/\s/.test(key)) {
      throw mapError("YANDEX_KEY_FORMAT", "В API-ключе обнаружены пробелы или переносы строк.");
    }

    document.querySelectorAll('script[data-yandex-maps-api="3"]').forEach((node) => node.remove());

    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      let settled = false;
      let timer;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        script.remove();
        reject(error);
      };

      script.src = `${API_URL}?apikey=${encodeURIComponent(key)}&lang=ru_RU`;
      script.async = true;
      script.dataset.yandexMapsApi = "3";
      script.addEventListener("load", async () => {
        if (!globalThis.ymaps3?.ready) {
          fail(mapError("YANDEX_GLOBAL_MISSING", "Скрипт Яндекса загрузился, но объект ymaps3 не появился."));
          return;
        }
        try {
          const api = await withTimeout(
            globalThis.ymaps3.ready.then(() => globalThis.ymaps3),
            30000,
            "YANDEX_READY_TIMEOUT",
            "ymaps3.ready не завершился за 30 секунд."
          );
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve(api);
          }
        } catch (error) {
          fail(error.code ? error : mapError("YANDEX_READY_FAILED", `Ошибка инициализации Яндекс Карт: ${error.message || error}`, error));
        }
      }, { once: true });
      script.addEventListener("error", () => {
        fail(mapError("YANDEX_SCRIPT_LOAD", `Не удалось загрузить ${API_URL}. Проверь доступность api-maps.yandex.ru и ограничения ключа для ${location.origin}.`));
      }, { once: true });
      timer = window.setTimeout(() => {
        fail(mapError("YANDEX_SCRIPT_TIMEOUT", "Яндекс Карты не ответили за 30 секунд."));
      }, 30000);
      document.head.append(script);
    });
  })().catch((error) => {
    apiPromise = null;
    throw error;
  });

  return apiPromise;
}


function distanceMetersBetween(a, b) {
  const toRadians = (value) => value * Math.PI / 180;
  const lat1 = toRadians(a[1]);
  const lat2 = toRadians(b[1]);
  const dLat = lat2 - lat1;
  const dLon = toRadians(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}


function createPlaceMarker(YMapMarker, place, index, onSelect) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "map-marker";
  button.dataset.placeId = place.id;
  button.setAttribute("aria-label", `Место ${index + 1}: ${place.name}, ${place.address}`);
  button.setAttribute("aria-pressed", "false");
  button.title = place.name;
  const number = document.createElement("span");
  number.className = "map-marker__number";
  number.textContent = String(index + 1);
  button.append(number);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onSelect(place);
  });
  const marker = new YMapMarker({ coordinates: [place.lon, place.lat], zIndex: 1200 + index }, button);
  return { marker, element: button, number };
}

export async function createYandexMap(container, { onSelect } = {}) {
  if (!(container instanceof HTMLElement)) throw new TypeError("Не найден контейнер карты.");
  const ymaps3 = await loadYandexMapsApi();
  const { YMap, YMapDefaultSchemeLayer, YMapDefaultFeaturesLayer, YMapMarker, YMapFeature, YMapListener } = ymaps3;
  if (!YMap || !YMapDefaultSchemeLayer || !YMapDefaultFeaturesLayer || !YMapMarker || !YMapFeature || !YMapListener) {
    throw new Error("В загруженной версии Yandex Maps API не найдены необходимые компоненты.");
  }

  const mapZoomRange = {
    min: getMinimumMapZoom(MAP_BOUNDS, container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight),
    max: MAP_MAX_ZOOM,
  };
  const map = new YMap(container, {
    location: { center: MAP_DEFAULTS.center, zoom: Math.max(MAP_DEFAULTS.zoom, mapZoomRange.min) },
    zoomRange: mapZoomRange,
    // Vector-only avoids swapping raster placeholders for vector tiles mid-zoom.
    // Hotspots are requested at the pointer rather than for every visible tile.
    mode: "vector",
    hotspotsStrategy: "forPointerPosition",
    behaviors: ["drag", "scrollZoom", "dblClick", "pinchZoom"],
    margin: [96, 12, 270, 12],
    restrictMapArea: MAP_BOUNDS,
    worldOptions: { cycledX: false, cycledY: false },
  });
  map.addChild(new YMapDefaultSchemeLayer({ customization: MAP_CUSTOMIZATION }));
  map.addChild(new YMapDefaultFeaturesLayer());

  // The zoom floor follows the map's real viewport dimensions. This prevents
  // over-zooming beyond the regional map edge without imposing an arbitrary
  // fixed minimum; portrait/landscape and desktop layouts get their own limit.
  const resizeListener = new YMapListener({
    onResize: () => {
      const min = getMinimumMapZoom(MAP_BOUNDS, container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
      map.setZoomRange({ min, max: MAP_MAX_ZOOM });
    },
  });
  map.addChild(resizeListener);

  const markers = new Map();
  const routeOrder = new Map();
  PLACES.forEach((place, index) => {
    const view = createPlaceMarker(YMapMarker, place, index, onSelect || (() => {}));
    markers.set(place.id, { ...view, index, state: { done: false, active: false, near: false, selected: false } });
    map.addChild(view.marker);
  });

  let userMarker = null;
  let userMarkerPoint = null;
  let routeOutlineFeature = null;
  let routeFeature = null;
  let routeBounds = null;
  let lastMargins = null;

  const refreshMarkerLabel = (id) => {
    const item = markers.get(id);
    if (!item) return;
    const routeIndex = routeOrder.get(id);
    const place = PLACES[item.index];
    const label = item.state.done ? "✓" : (routeIndex ? String(routeIndex) : String(item.index + 1));
    if (item.number.textContent !== label) item.number.textContent = label;
    const accessibleOrder = item.state.done ? "Посещено" : routeIndex ? `Остановка ${routeIndex}` : `Место ${item.index + 1}`;
    item.element.setAttribute("aria-label", `${accessibleOrder}: ${place.name}, ${place.address}`);
    const isRoute = Boolean(routeIndex);
    if (item.element.classList.contains("is-route") !== isRoute) {
      item.element.classList.toggle("is-route", isRoute);
    }
  };

  const clearRoute = () => {
    if (routeFeature) map.removeChild(routeFeature);
    if (routeOutlineFeature) map.removeChild(routeOutlineFeature);
    routeFeature = null;
    routeOutlineFeature = null;
    routeBounds = null;
    routeOrder.clear();
    markers.forEach((_, id) => refreshMarkerLabel(id));
  };

  return {
    raw: map,

    focus(place, zoom = MAP_DEFAULTS.placeZoom) {
      if (!place) return;
      map.update({ location: { center: [place.lon, place.lat], zoom, duration: 520, easing: "ease-in-out" } });
    },

    recenter() {
      map.update({ location: { center: MAP_DEFAULTS.center, zoom: MAP_DEFAULTS.zoom, duration: 650, easing: "ease-in-out" } });
    },

    setMarkerState(id, { done = false, active = false, near = false, selected = false } = {}) {
      const item = markers.get(id);
      if (!item) return;
      const next = {
        done: Boolean(done),
        active: Boolean(active),
        near: Boolean(near && !done),
        selected: Boolean(selected && !done),
      };
      if (Object.keys(next).every((key) => item.state[key] === next[key])) return;
      for (const key of ["done", "active", "near", "selected"]) {
        if (item.state[key] !== next[key]) item.element.classList.toggle(`is-${key}`, next[key]);
      }
      if (item.state.selected !== next.selected) item.element.setAttribute("aria-pressed", String(next.selected));
      const doneChanged = item.state.done !== next.done;
      item.state = next;
      if (doneChanged) refreshMarkerLabel(id);
    },

    setRouteOrder(ids = []) {
      const nextOrder = new Map(ids.map((id, index) => [id, index + 1]));
      const changedIds = [];
      markers.forEach((_, id) => {
        if (routeOrder.get(id) !== nextOrder.get(id)) changedIds.push(id);
      });
      routeOrder.clear();
      nextOrder.forEach((index, id) => routeOrder.set(id, index));
      changedIds.forEach(refreshMarkerLabel);
    },

    async buildWalkingRoute(points) {
      if (!Array.isArray(points) || points.length < 2) {
        throw new Error("Для пешего маршрута нужны как минимум две точки.");
      }
      // Keep an already visible route until the new calculation succeeds.
      const route = await getWalkingRoute(points);
      const coordinates = route.geometry?.coordinates;
      if (!Array.isArray(coordinates) || coordinates.length < 2) {
        throw new Error("Маршрутизатор не вернул геометрию пешеходного маршрута.");
      }

      clearRoute();
      // Keep the routing service's full geometry. Even a small Douglas–Peucker
      // tolerance can cut across a narrow sidewalk, a corner or a mapped crossing.
      // The app draws one casing + one center line, so no point reduction is needed.
      const displayCoordinates = coordinates;
      const displayGeometry = { ...route.geometry, coordinates: displayCoordinates };
      // Draw the casing and the coloured route as separate map features.
      // YMapFeature renders a stroke stack differently across renderer builds;
      // separate features give us an explicit z-order so the dark casing can
      // never cover the violet center. Use a muted plum (not black) outline.
      routeOutlineFeature = new YMapFeature({
        geometry: displayGeometry,
        style: {
          interactive: false,
          zIndex: 980,
          stroke: [{ color: "#3F394F", width: 9 }],
        },
      });
      routeFeature = new YMapFeature({
        geometry: displayGeometry,
        style: {
          interactive: false,
          zIndex: 981,
          stroke: [{ color: "#6D5DF5", width: 6 }],
        },
      });
      map.addChild(routeOutlineFeature);
      map.addChild(routeFeature);

      let minLon = Infinity;
      let minLat = Infinity;
      let maxLon = -Infinity;
      let maxLat = -Infinity;
      for (const [lon, lat] of displayCoordinates) {
        minLon = Math.min(minLon, lon);
        minLat = Math.min(minLat, lat);
        maxLon = Math.max(maxLon, lon);
        maxLat = Math.max(maxLat, lat);
      }
      // Add breathing room and clamp the route to the regional map boundary.
      // Yandex bounds are SW -> NE (ascending longitude AND latitude).
      const lonPadding = Math.max(0.0025, (maxLon - minLon) * 0.10);
      const latPadding = Math.max(0.0020, (maxLat - minLat) * 0.10);
      const west = Math.max(MAP_BOUNDS[0][0], minLon - lonPadding);
      const south = Math.max(MAP_BOUNDS[0][1], minLat - latPadding);
      const east = Math.min(MAP_BOUNDS[1][0], maxLon + lonPadding);
      const north = Math.min(MAP_BOUNDS[1][1], maxLat + latPadding);
      routeBounds = [[west, south], [east, north]];
      // Do not move the map when a route is built. Camera movement is explicit
      // (fitRoute) so planning never steals the user's current map context.

      return {
        length: route.length,
        duration: route.duration,
        geometry: displayGeometry,
        guidance: Array.isArray(route.guidance) ? route.guidance : [],
        snappedWaypoints: Array.isArray(route.snappedWaypoints) ? route.snappedWaypoints : [],
        originalPointCount: coordinates.length,
        displayedPointCount: displayCoordinates.length,
        cached: route.cached,
        source: route.source,
        sourceUrl: route.sourceUrl,
      };
    },

    hasRoute() {
      return Boolean(routeBounds);
    },

    fitRoute() {
      if (!routeBounds) return false;
      map.update({ location: { bounds: routeBounds, duration: 620, easing: "ease-in-out" } });
      return true;
    },

    clearRoute,

    setUserLocation(point) {
      if (!point) {
        if (userMarker) map.removeChild(userMarker);
        userMarker = null;
        userMarkerPoint = null;
        return;
      }
      const coordinates = [point.lon, point.lat];
      if (userMarkerPoint && distanceMetersBetween(userMarkerPoint, coordinates) < 3) return;
      userMarkerPoint = coordinates;
      if (userMarker) {
        userMarker.update({ coordinates });
        return;
      }
      const element = document.createElement("div");
      element.className = "user-location-marker";
      element.setAttribute("aria-label", "Ваше местоположение");
      userMarker = new YMapMarker({ coordinates, zIndex: 3000 }, element);
      map.addChild(userMarker);
    },

    setUiMargins(top, bottom) {
      const next = [Math.max(0, Math.round(top)), 12, Math.max(0, Math.round(bottom)), 12];
      if (lastMargins && next.every((value, index) => Math.abs(value - lastMargins[index]) < 2)) return;
      lastMargins = next;
      map.setMargin(next);
    },

    destroy() {
      clearRoute();
      map.destroy();
      markers.clear();
      userMarker = null;
      userMarkerPoint = null;
      lastMargins = null;
    },
  };
}
