import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getVisitEligibility } from "../visit.js";
import {
  solveOpenPathFromMatrix,
  readValhallaCostMatrix,
  optimizeWalkingStopOrder,
  getWalkingRoute,
  clearWalkingRouteCache,
} from "../routing.js";
import { PLACES } from "../data.js";

const root = resolve(new URL("..", import.meta.url).pathname);

// 1. Visit geofence checks
{
  const now = 1_000_000;
  assert.deepEqual(getVisitEligibility(30, 20, now - 5_000, now), { eligible: true, reason: "near" });
  assert.deepEqual(getVisitEligibility(40, 26, now - 1_000, now), { eligible: false, reason: "too-far" });
  assert.deepEqual(getVisitEligibility(5, 36, now - 1_000, now), { eligible: false, reason: "inaccurate" });
  assert.deepEqual(getVisitEligibility(10, 10, now - 16_000, now), { eligible: false, reason: "stale" });
  assert.deepEqual(getVisitEligibility(-1, 10, now, now), { eligible: false, reason: "no-fix" });
  assert.deepEqual(getVisitEligibility(NaN, 10, now, now), { eligible: false, reason: "no-fix" });
}

// 2. Held-Karp solver & Valhalla cost matrix parsing
{
  const cost = [
    [0, 50, 10, 100],
    [50, 0, 10, 10],
    [10, 10, 0, 100],
    [100, 10, 100, 0],
  ];
  assert.deepEqual(solveOpenPathFromMatrix(cost), [2, 1, 3]);
  assert.equal(solveOpenPathFromMatrix([[0, 10, Infinity], [10, 0, Infinity], [Infinity, Infinity, 0]]), null);
  assert.deepEqual(
    readValhallaCostMatrix({ sources_to_targets: { durations: [[0, 120], [130, 0]] } }, 2),
    [[0, 120], [130, 0]],
  );
}

// 3. Valhalla Matrix uses POST with X-Client-Id header
{
  clearWalkingRouteCache();
  let capturedUrl = "";
  let capturedInit = null;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        sources_to_targets: {
          durations: [
            [0, 400, 150],
            [400, 0, 120],
            [150, 120, 0],
          ],
        },
      }),
    };
  };
  const result = await optimizeWalkingStopOrder(
    { lat: 55.7558, lon: 37.6176 },
    [PLACES[0], PLACES[1]],
  );
  assert.equal(capturedInit.method, "POST", "Valhalla matrix should use POST to avoid long GET URLs");
  assert.equal(capturedUrl, "https://valhalla1.openstreetmap.de/sources_to_targets");
  assert.equal(capturedInit.headers["X-Client-Id"], "pushkin-nearby-mobile");
  assert.equal(result.method, "pedestrian-time");
  assert.deepEqual(result.ids, [PLACES[1].id, PLACES[0].id]);
}

// 4. map.js preserves guidance, snappedWaypoints, sourceUrl & rejects placeholder "API" key
function encodePolyline6(coords) {
  let prevLat = 0;
  let prevLon = 0;
  let out = "";
  const enc = (value) => {
    let shifted = value < 0 ? ~(value << 1) : (value << 1);
    while (shifted >= 0x20) {
      out += String.fromCharCode((0x20 | (shifted & 0x1f)) + 63);
      shifted >>= 5;
    }
    out += String.fromCharCode(shifted + 63);
  };
  for (const [lon, lat] of coords) {
    const la = Math.round(lat * 1e6);
    const lo = Math.round(lon * 1e6);
    enc(la - prevLat);
    enc(lo - prevLon);
    prevLat = la;
    prevLon = lo;
  }
  return out;
}

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.style = {};
    this.clientWidth = 390;
    this.clientHeight = 844;
    this.classList = {
      values: new Set(),
      add: (...names) => names.forEach((n) => this.classList.values.add(n)),
      remove: (...names) => names.forEach((n) => this.classList.values.delete(n)),
      contains: (n) => this.classList.values.has(n),
      toggle: (n, force) => {
        const next = force === undefined ? !this.classList.values.has(n) : Boolean(force);
        if (next) this.classList.values.add(n);
        else this.classList.values.delete(n);
        return next;
      },
    };
  }
  append(...nodes) { this.children.push(...nodes); }
  addEventListener() {}
  setAttribute(k, v) { this.attributes[k] = String(v); }
  remove() {}
}

globalThis.HTMLElement = FakeElement;
globalThis.window = { setTimeout, clearTimeout, innerWidth: 390, innerHeight: 844 };
globalThis.document = {
  createElement: (tag) => new FakeElement(tag),
  querySelectorAll: () => [],
  head: { append: () => {} },
};

const { loadYandexMapsApi, createYandexMap } = await import("../map.js");

// Check placeholder "API" key rejection when ymaps3 is not preloaded
delete globalThis.ymaps3;
await assert.rejects(
  () => loadYandexMapsApi(),
  (error) => error?.code === "YANDEX_KEY_MISSING",
  "Placeholder 'API' key in config.js must trigger YANDEX_KEY_MISSING",
);

// Check buildWalkingRoute forwards guidance, snappedWaypoints and sourceUrl
globalThis.ymaps3 = {
  ready: Promise.resolve(),
  YMap: class {
    constructor() { this.children = []; }
    addChild(c) { this.children.push(c); return this; }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return this; }
    update() {}
    setMargin() {}
    setZoomRange() {}
    destroy() {}
  },
  YMapDefaultSchemeLayer: class {},
  YMapDefaultFeaturesLayer: class {},
  YMapMarker: class {},
  YMapFeature: class {},
  YMapListener: class {},
};

const p1 = [37.5858, 55.7475];
const p2 = [37.5954, 55.7577];
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({
    trip: {
      status: 0,
      summary: { length: 1.4, time: 1100 },
      locations: [{ side_of_street: "right" }, { side_of_street: "left" }],
      legs: [{
        shape: encodePolyline6([p1, p2]),
        maneuvers: [{
          instruction: "Поверните направо на ул. Арбат",
          length: 0.4,
          time: 300,
          street_names: ["ул. Арбат"],
          type: 10,
        }],
      }],
    },
  }),
});

clearWalkingRouteCache();
const controller = await createYandexMap(new FakeElement("div"));
const route = await controller.buildWalkingRoute([p1, p2]);
assert.equal(route.guidance.length, 1, "map.js must forward route guidance");
assert.equal(route.guidance[0][0].instruction, "Поверните направо на ул. Арбат");
assert.equal(route.snappedWaypoints.length, 2, "map.js must forward snappedWaypoints");
assert.equal(route.snappedWaypoints[1].sideOfStreet, "left");
assert.equal(route.sourceUrl, "https://valhalla.openstreetmap.de/");
controller.destroy();

// 5. Fallback chain: Valhalla fails -> FOSSGIS OSRM succeeds
clearWalkingRouteCache();
const seenProviders = [];
globalThis.fetch = async (url) => {
  const s = String(url);
  if (s.includes("valhalla")) {
    seenProviders.push("valhalla");
    return { ok: false, status: 503, json: async () => ({ error: "temporarily unavailable" }) };
  }
  if (s.includes("routing.openstreetmap.de")) {
    seenProviders.push("osrm");
    return {
      ok: true,
      status: 200,
      json: async () => ({
        code: "Ok",
        routes: [{
          distance: 1350,
          duration: 1080,
          geometry: { type: "LineString", coordinates: [p1, p2] },
          legs: [{
            steps: [
              { maneuver: { type: "depart" }, name: "ул. Арбат", distance: 400, duration: 300 },
              { maneuver: { type: "arrive" }, name: "", distance: 0, duration: 0 },
            ],
          }],
        }],
        waypoints: [{ distance: 4 }, { distance: 6 }],
      }),
    };
  }
  throw new Error(`Unexpected URL: ${s}`);
};
const fallbackRoute = await getWalkingRoute([p1, p2]);
assert.deepEqual(seenProviders, ["valhalla", "osrm"]);
assert.match(fallbackRoute.source, /FOSSGIS OSRM/);
assert.equal(fallbackRoute.guidance[0].length, 2);

// 6. DOM IDs referenced in app.js exist in index.html
{
  const appSource = readFileSync(resolve(root, "app.js"), "utf8");
  const htmlSource = readFileSync(resolve(root, "index.html"), "utf8");
  const ids = [...new Set([...appSource.matchAll(/\$\("#([^"]+)"\)/g)].map((m) => m[1]))];
  const missing = ids.filter((id) => !htmlSource.includes(`id="${id}"`));
  assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(", ")}`);
}

console.log("routing, visit geofence, map forwarding, fallback and DOM ID checks passed");
