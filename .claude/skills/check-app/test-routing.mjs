import assert from "node:assert/strict";
import { clearWalkingRouteCache, getWalkingRoute } from "../../../routing.js";

const originalFetch = globalThis.fetch;
const points = [[37.6053, 55.7653], [37.5954, 55.7577]];

function encodePolyline6(latLonPairs) {
  let previousLat = 0;
  let previousLon = 0;
  let result = "";
  const encodeDelta = (delta) => {
    let value = delta < 0 ? ~(delta << 1) : (delta << 1);
    while (value >= 0x20) {
      result += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    result += String.fromCharCode(value + 63);
  };
  for (const [lat, lon] of latLonPairs) {
    const scaledLat = Math.round(lat * 1e6);
    const scaledLon = Math.round(lon * 1e6);
    encodeDelta(scaledLat - previousLat);
    encodeDelta(scaledLon - previousLon);
    previousLat = scaledLat;
    previousLon = scaledLon;
  }
  return result;
}

const encoded = encodePolyline6([[55.7653, 37.6053], [55.7612, 37.6001], [55.7577, 37.5954]]);

try {
  // Primary: Valhalla pedestrian route with conservative sidewalk preference,
  // bounded snapping radius and same-side approach hints.
  clearWalkingRouteCache();
  let calls = [];
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(String(url));
    calls.push({ host: parsed.hostname, url: parsed, options });
    assert.equal(parsed.hostname, "valhalla1.openstreetmap.de");
    assert.equal(options.method, "POST");
    assert.equal(options.headers["X-Client-Id"], "pushkin-nearby-mobile");
    const body = JSON.parse(options.body);
    assert.equal(body.costing, "pedestrian");
    assert.equal(body.directions_type, "instructions");
    assert.equal(body.locations.length, 2);
    for (const location of body.locations) {
      assert.equal(location.type, "break");
      assert.equal(location.radius, 40);
      assert.equal(location.rank_candidates, true);
      assert.equal(location.search_cutoff, 100);
      assert.equal(location.node_snap_tolerance, 2);
      assert.equal(location.street_side_tolerance, 2);
      assert.equal(location.street_side_max_distance, 60);
      assert.equal(location.preferred_side, "same");
    }
    assert.equal(body.costing_options.pedestrian.walkway_factor, 0.85);
    assert.equal(body.costing_options.pedestrian.sidewalk_factor, 0.85);
    assert.equal(body.costing_options.pedestrian.type, "blind", "pedestrian instructions should announce crossings and other path features");
    return new Response(JSON.stringify({
      trip: {
        status: 0,
        summary: { length: 1.28, time: 930 },
        locations: [{ side_of_street: "right" }, { side_of_street: "left" }],
        legs: [{
          shape: encoded,
          maneuvers: [
            { instruction: "Продолжайте по улице.", length: 0.4, time: 280, type: 8, street_names: ["Тверская улица"] },
            { instruction: "Поверните направо.", length: 0.58, time: 420, type: 10, street_names: ["Пушкинская площадь"] },
            { instruction: "Перейдите улицу по пешеходному переходу.", length: 0.30, time: 230, type: 8, street_names: ["Тверская улица"] },
          ],
        }],
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const valhallaRoute = await getWalkingRoute(points);
  assert.equal(valhallaRoute.length, 1280);
  assert.equal(valhallaRoute.duration, 930);
  assert.deepEqual(valhallaRoute.geometry.coordinates, [[37.6053, 55.7653], [37.6001, 55.7612], [37.5954, 55.7577]]);
  assert.match(valhallaRoute.source, /Valhalla.*side-aware/);
  assert.deepEqual(valhallaRoute.snappedWaypoints.map((item) => item.snapDistanceMeters), [0, 0]);
  assert.equal(valhallaRoute.guidance.length, 1);
  assert.equal(valhallaRoute.guidance[0].length, 3);
  assert.equal(valhallaRoute.guidance[0][0].length, 400);
  assert.match(valhallaRoute.guidance[0][2].instruction, /пешеходному переходу/);
  assert.equal(valhallaRoute.guidance[0][0].streetNames[0], "Тверская улица");
  assert.deepEqual(valhallaRoute.snappedWaypoints.map((item) => item.sideOfStreet), ["right", "left"]);
  assert.equal(valhallaRoute.cached, false);
  const cached = await getWalkingRoute(points);
  assert.equal(cached.cached, true);
  assert.equal(calls.length, 1, "same route must be served from cache");

  // If Valhalla is down, OSRM uses the foot profile with curbside approaches
  // and a finite radius around each stop instead of an unbounded snap.
  clearWalkingRouteCache();
  calls = [];
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(String(url));
    calls.push({ host: parsed.hostname, url: parsed, options });
    if (parsed.hostname === "valhalla1.openstreetmap.de") {
      return new Response(JSON.stringify({ error: "temporarily unavailable" }), { status: 503 });
    }
    assert.equal(parsed.hostname, "routing.openstreetmap.de");
    assert.equal(options.method, "GET");
    assert.equal(parsed.searchParams.get("radiuses"), "40;40");
    assert.equal(parsed.searchParams.get("approaches"), "curb;curb");
    assert.equal(parsed.searchParams.get("steps"), "true");
    assert.equal(parsed.searchParams.get("overview"), "full");
    return new Response(JSON.stringify({
      code: "Ok",
      waypoints: [{ distance: 4.2 }, { distance: 7.1 }],
      routes: [{
        distance: 940,
        duration: 720,
        geometry: { type: "LineString", coordinates: [[37.6053, 55.7653], [37.6001, 55.7612], [37.5954, 55.7577]] },
        legs: [{ steps: [
          { name: "Арбат", distance: 120, duration: 95, maneuver: { type: "depart" } },
          { name: "Большая Никитская", distance: 820, duration: 625, maneuver: { type: "turn", modifier: "left" } },
        ] }],
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const osrmRoute = await getWalkingRoute(points);
  assert.equal(osrmRoute.length, 940);
  assert.match(osrmRoute.source, /FOSSGIS OSRM.*curb approach/);
  assert.equal(osrmRoute.guidance[0].length, 2);
  assert.match(osrmRoute.guidance[0][1].instruction, /налево/);
  assert.deepEqual(osrmRoute.snappedWaypoints.map((item) => item.distance), [4.2, 7.1]);
  assert.deepEqual(calls.map((call) => call.host), ["valhalla1.openstreetmap.de", "routing.openstreetmap.de"]);

  // Reject a Valhalla response whose first/last snapped endpoint is far from
  // the supplied point; do not display a route that leaves the visitor far away.
  clearWalkingRouteCache();
  calls = [];
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(String(url));
    calls.push(parsed.hostname);
    if (parsed.hostname === "valhalla1.openstreetmap.de") {
      const farShape = encodePolyline6([[55.7653, 37.6053], [55.7612, 37.6001], [55.7577, 37.5970]]);
      return new Response(JSON.stringify({
        trip: { status: 0, summary: { length: 1.1, time: 900 },
          locations: [{ side_of_street: "right" }, { side_of_street: "left" }],
          legs: [{ shape: farShape, maneuvers: [] }] },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    assert.equal(parsed.hostname, "routing.openstreetmap.de");
    return new Response(JSON.stringify({
      code: "Ok", waypoints: [{ distance: 3 }, { distance: 5 }],
      routes: [{ distance: 950, duration: 730,
        geometry: { type: "LineString", coordinates: [[37.6053, 55.7653], [37.6001, 55.7612], [37.5954, 55.7577]] },
        legs: [] }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const snappedFallback = await getWalkingRoute(points);
  assert.match(snappedFallback.source, /FOSSGIS OSRM/);
  assert.deepEqual(calls, ["valhalla1.openstreetmap.de", "routing.openstreetmap.de"]);

  // BRouter is the last fallback only; no curb-side controls are claimed for it.
  clearWalkingRouteCache();
  calls = [];
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(String(url));
    calls.push(parsed.hostname);
    if (parsed.hostname === "valhalla1.openstreetmap.de" || parsed.hostname === "routing.openstreetmap.de") {
      return new Response(JSON.stringify({ error: "offline" }), { status: 503 });
    }
    assert.equal(parsed.hostname, "brouter.de");
    assert.equal(options.method, "GET");
    assert.equal(parsed.searchParams.get("profile"), "shortest");
    assert.equal(parsed.searchParams.get("format"), "geojson");
    assert.equal(parsed.searchParams.get("lonlats"), "37.605300,55.765300|37.595400,55.757700");
    return new Response(JSON.stringify({
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        geometry: { type: "LineString", coordinates: [[37.6053, 55.7653], [37.6001, 55.7612], [37.5954, 55.7577]] },
        properties: { "track-length": "1280", "total-time": "930" },
      }],
    }), { status: 200, headers: { "Content-Type": "application/geo+json" } });
  };
  const brouterRoute = await getWalkingRoute(points);
  assert.equal(brouterRoute.length, 1280);
  assert.match(brouterRoute.source, /BRouter/);
  assert.deepEqual(calls, ["valhalla1.openstreetmap.de", "routing.openstreetmap.de", "brouter.de"]);

  console.log("OK: Valhalla side-aware pedestrian routing, full guidance, OSRM curb/radius fallback, BRouter last fallback, geometry decoding and caching.");
} finally {
  globalThis.fetch = originalFetch;
  clearWalkingRouteCache();
}
