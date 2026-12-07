import assert from "node:assert/strict";
import { createYandexMap } from "../../../map.js";
import { PLACES } from "../../../data.js";

class FakeElement {
  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.className = "";
    this.textContent = "";
    this.clientWidth = 390;
    this.clientHeight = 800;
    this.classList = {
      contains: (name) => this.className.split(/\s+/).includes(name),
      toggle: (name, force) => {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        const shouldAdd = force === undefined ? !names.has(name) : Boolean(force);
        if (shouldAdd) names.add(name); else names.delete(name);
        this.className = [...names].join(" ");
      },
      add: (name) => this.classList.toggle(name, true),
      remove: (name) => this.classList.toggle(name, false),
    };
  }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener() {}
  querySelector(selector) {
    const wanted = selector.startsWith(".") ? selector.slice(1) : selector;
    return this.children.find((child) => child.className?.split(/\s+/).includes(wanted)) || null;
  }
}

class FakeYMap {
  constructor(container, options) { this.container = container; this.options = options; this.children = []; }
  addChild(child) { this.children.push(child); }
  removeChild(child) { this.children = this.children.filter((item) => item !== child); }
  update(options) { this.lastUpdate = options; }
  setMargin(margin) { this.margin = margin; }
  destroy() { this.destroyed = true; }
}
class FakeMarker {
  constructor(options, element) { this.options = options; this.element = element; }
  update(options) { this.options = { ...this.options, ...options }; }
}
class FakeFeature { constructor(options) { this.options = options; } }

const originalFetch = globalThis.fetch;
const originalYm = globalThis.ymaps3;
const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalHTMLElement = globalThis.HTMLElement;

globalThis.HTMLElement = FakeElement;
globalThis.window = { setTimeout, clearTimeout, innerWidth: 390, innerHeight: 800 };
globalThis.document = { createElement: (tag) => new FakeElement(tag) };
globalThis.ymaps3 = {
  ready: Promise.resolve(),
  YMap: FakeYMap,
  YMapDefaultSchemeLayer: class {},
  YMapDefaultFeaturesLayer: class {},
  YMapMarker: FakeMarker,
  YMapFeature: FakeFeature,
  YMapListener: class { constructor(options) { this.options = options; } },
};
function encodePolyline6(points) {
  let lastLat = 0; let lastLon = 0; let result = "";
  const add = (delta) => {
    let value = delta < 0 ? ~(delta << 1) : delta << 1;
    while (value >= 0x20) { result += String.fromCharCode((0x20 | (value & 0x1f)) + 63); value >>= 5; }
    result += String.fromCharCode(value + 63);
  };
  for (const [lon, lat] of points) {
    const nextLat = Math.round(lat * 1e6); const nextLon = Math.round(lon * 1e6);
    add(nextLat - lastLat); add(nextLon - lastLon); lastLat = nextLat; lastLon = nextLon;
  }
  return result;
}

let expectedCoordinates = [];
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(String(url)).hostname, "valhalla1.openstreetmap.de");
  assert.equal(options.method, "POST");
  const requestBody = JSON.parse(options.body);
  assert.equal(requestBody.locations[0].preferred_side, "same");
  assert.equal(requestBody.directions_type, "instructions");
  const start = [37.6053, 55.7653];
  const end = [37.5954, 55.7577];
  const coordinates = Array.from({ length: 48 }, (_, index) => {
    const ratio = index / 47;
    return [Number((start[0] + (end[0] - start[0]) * ratio).toFixed(6)), Number((start[1] + (end[1] - start[1]) * ratio).toFixed(6))];
  });
  expectedCoordinates = coordinates;
  return new Response(JSON.stringify({
    trip: {
      status: 0,
      summary: { length: 0.94, time: 720 },
      locations: [{ side_of_street: "right" }, { side_of_street: "left" }],
      legs: [{
        shape: encodePolyline6(coordinates),
        maneuvers: [{ instruction: "Иди прямо по улице.", length: 0.94, time: 720, type: 8 }],
      }],
    },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
};

try {
  const controller = await createYandexMap(new FakeElement("div"));
  const result = await controller.buildWalkingRoute([[37.6053, 55.7653], [37.5954, 55.7577]]);
  assert.equal(result.length, 940);
  assert.equal(result.duration, 720);
  assert.equal(result.geometry.type, "LineString");
  assert.equal(result.originalPointCount, 48);
  assert.equal(result.displayedPointCount, result.originalPointCount, "the displayed route must retain every provider vertex, including sidewalk and crossing geometry");
  assert.deepEqual(result.geometry.coordinates, expectedCoordinates, "the renderer must receive the exact provider geometry without point reduction");
  const routeFeatures = controller.raw.children.filter((child) => child instanceof FakeFeature);
  assert.equal(routeFeatures.length, 2, "the route should use separate casing and center features for deterministic layer order");
  const [outlineFeature, centerFeature] = routeFeatures;
  assert.deepEqual(outlineFeature.options.style.stroke, [{ color: "#3F394F", width: 9 }]);
  assert.deepEqual(centerFeature.options.style.stroke, [{ color: "#6D5DF5", width: 6 }]);
  assert.notEqual(outlineFeature.options.style.stroke[0].color, "#000");
  assert.equal(outlineFeature.options.style.interactive, false, "route casing should not capture map gestures");
  assert.equal(centerFeature.options.style.interactive, false, "route center should not capture map gestures");
  assert.equal(routeFeatures[0], outlineFeature, "the dark casing must be added before the violet center");
  assert.equal(routeFeatures[1], centerFeature, "the violet center must render above the casing");
  assert.equal(controller.raw.lastUpdate, undefined, "building a route must preserve the current camera");
  controller.setMarkerState(PLACES[0].id, { selected: true });
  const firstPin = controller.raw.children.find((child) => child instanceof FakeMarker && child.options.coordinates[0] === PLACES[0].lon && child.options.coordinates[1] === PLACES[0].lat);
  assert.ok(firstPin.element.classList.contains("is-selected"), "selected places should be highlighted on the map");
  assert.equal(firstPin.element.attributes["aria-pressed"], "true", "selected marker state should be exposed to assistive technology");
  controller.setMarkerState(PLACES[0].id, { selected: false });
  assert.ok(!firstPin.element.classList.contains("is-selected"), "deselecting a place should immediately clear its map highlight");
  assert.equal(firstPin.element.attributes["aria-pressed"], "false", "deselected marker state should be exposed to assistive technology");
  controller.setRouteOrder([PLACES[1].id, PLACES[0].id]);
  const secondPin = controller.raw.children.find((child) => child instanceof FakeMarker && child.options.coordinates[0] === PLACES[1].lon && child.options.coordinates[1] === PLACES[1].lat);
  assert.equal(firstPin.element.children[0].textContent, "2", "marker labels should reflect the newly applied route order");
  assert.equal(secondPin.element.children[0].textContent, "1", "route order labels should be applied after the order map changes");
  assert.match(secondPin.element.attributes["aria-label"], /^Остановка 1:/, "screen-reader labels should follow optimized route order too");
  controller.fitRoute();
  assert.ok(controller.raw.lastUpdate?.location?.bounds, "explicit fitRoute action should frame the route bounds");
  controller.destroy();
  console.log("OK: walking route preserves full provider geometry, draws a dark casing and violet center, applies stop order, highlights stops, preserves camera until fitRoute, and destroys cleanly.");
} finally {
  globalThis.fetch = originalFetch;
  globalThis.ymaps3 = originalYm;
  globalThis.window = originalWindow;
  globalThis.document = originalDocument;
  globalThis.HTMLElement = originalHTMLElement;
}
