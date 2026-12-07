import assert from 'node:assert/strict';

class FakeElement {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.attributes = {};
    this.className = ''; this.textContent = ''; this.style = {};
    this.clientWidth = 390; this.clientHeight = 844;
    this.classList = {
      values: new Set(),
      add: (...names) => names.forEach((name) => this.classList.values.add(name)),
      remove: (...names) => names.forEach((name) => this.classList.values.delete(name)),
      contains: (name) => this.classList.values.has(name),
      toggle: (name, force) => {
        const next = force === undefined ? !this.classList.values.has(name) : Boolean(force);
        if (next) this.classList.values.add(name); else this.classList.values.delete(name);
        return next;
      },
    };
  }
  append(...nodes) { this.children.push(...nodes); }
  addEventListener() {}
  setAttribute(name, value) { this.attributes[name] = String(value); }
  remove() {}
}
class FakeMap {
  constructor(container, options) { this.container = container; this.options = options; this.children = []; this.updates = []; this.margins = []; }
  addChild(child) { this.children.push(child); return this; }
  removeChild(child) { this.children = this.children.filter((x) => x !== child); return this; }
  update(options) { this.updates.push(options); }
  setMargin(margin) { this.margins.push(margin); }
  setZoomRange(range) { this.zoomRange = range; this.zoomRangeUpdates = (this.zoomRangeUpdates || 0) + 1; }
  destroy() {}
}
class FakeMarker {
  constructor(options, element) { this.options = options; this.element = element; this.updates = []; }
  update(options) { this.updates.push(options); this.options = { ...this.options, ...options }; }
}
class FakeFeature { constructor(options) { Object.assign(this, options); } }
class FakeLayer { constructor(options) { this.options = options; } }
class FakeMapListener { constructor(options) { this.options = options; } }

globalThis.HTMLElement = FakeElement;
globalThis.window = { setTimeout, clearTimeout, innerWidth: 390, innerHeight: 844 };
globalThis.document = { createElement: (tag) => new FakeElement(tag) };
const mapInstances = [];
globalThis.ymaps3 = {
  ready: Promise.resolve(),
  YMap: class extends FakeMap { constructor(...args) { super(...args); mapInstances.push(this); } },
  YMapDefaultSchemeLayer: FakeLayer,
  YMapDefaultFeaturesLayer: FakeLayer,
  YMapMarker: FakeMarker,
  YMapFeature: FakeFeature,
  YMapListener: FakeMapListener,
};
globalThis.fetch = async () => ({
  ok: true, status: 200,
  json: async () => ({ features: [{
    geometry: { type: 'LineString', coordinates: [[37.5840,55.7400],[37.5847,55.7406],[37.5854,55.7412],[37.5861,55.7418]] },
    properties: { 'track-length': 650, 'total-time': 520 },
  }] }),
});

const { createYandexMap, getMinimumMapZoom } = await import('../map.js');
const { PLACES } = await import('../data.js');
const controller = await createYandexMap(new FakeElement('div'));
const map = mapInstances[0];
assert.deepEqual(map.options.restrictMapArea, [[36.50,55.10],[38.75,56.42]], 'regional bounds use Yandex SW/NE order');
assert.ok(map.options.restrictMapArea[0][0] < map.options.restrictMapArea[1][0]);
assert.ok(map.options.restrictMapArea[0][1] < map.options.restrictMapArea[1][1]);
assert.ok(PLACES.every((place) => place.lon >= map.options.restrictMapArea[0][0]
  && place.lon <= map.options.restrictMapArea[1][0]
  && place.lat >= map.options.restrictMapArea[0][1]
  && place.lat <= map.options.restrictMapArea[1][1]), 'all places fit the allowed Moscow/Ostafyevo region');
assert.ok(map.options.zoomRange.min > 0 && map.options.zoomRange.min < map.options.zoomRange.max, "minimum zoom is derived from the regional map edge");
assert.equal(map.options.zoomRange.max, 22, "detail zoom remains available");
assert.equal(map.options.location.zoom, 11.2, "initial city zoom remains unchanged on a phone-sized viewport");
const phoneMin = getMinimumMapZoom(map.options.restrictMapArea, 390, 844);
const wideMin = getMinimumMapZoom(map.options.restrictMapArea, 1440, 900);
assert.ok(Number.isFinite(phoneMin) && Number.isFinite(wideMin));
assert.ok(wideMin > phoneMin, "wider viewports need a zoom floor based on their larger visible extent");
const resizeListener = map.children.find((child) => child instanceof FakeMapListener);
assert.ok(resizeListener, "map listens for viewport resize to recalculate the edge zoom");
map.container.clientWidth = 1440;
map.container.clientHeight = 900;
resizeListener.options.onResize({ size: [1440, 900] });
assert.ok(map.zoomRangeUpdates >= 1);
assert.equal(map.zoomRange.min, getMinimumMapZoom(map.options.restrictMapArea, 1440, 900));
assert.deepEqual(map.options.worldOptions, { cycledX: false, cycledY: false });
assert.deepEqual(map.options.location.center, [37.6176,55.7558], 'initial view is central Moscow');
assert.ok(map.options.behaviors.includes('drag'), 'map dragging remains enabled');
assert.equal(map.options.mode, 'vector');
assert.equal(map.options.hotspotsStrategy, 'forPointerPosition');
assert.equal(map.children.filter((child) => child instanceof FakeMarker).length, PLACES.length);
const schemeLayer = map.children.find((child) => child instanceof FakeLayer && child.options?.customization);
assert.ok(schemeLayer, 'scheme layer has custom POI styles');
assert.ok(schemeLayer.options.customization.some((rule) => rule.tags?.all?.includes('food_and_drink')));
assert.ok(schemeLayer.options.customization.some((rule) => rule.tags?.all?.includes('transit_location')));
assert.equal(controller.hasRoute(), false);
assert.equal(controller.fitRoute(), false);
const route = await controller.buildWalkingRoute([[37.584,55.740],[37.5861,55.7418]]);
assert.ok(route.displayedPointCount >= 2);
assert.equal(controller.hasRoute(), true);
const features = map.children.filter((child) => child instanceof FakeFeature);
assert.equal(features.length, 2, 'route casing and violet center are separate features');
const casing = features.find((feature) => feature.style.stroke[0].color === '#3F394F');
const center = features.find((feature) => feature.style.stroke[0].color === '#6D5DF5');
assert.ok(casing && center, 'dark casing and violet center both exist');
assert.ok(casing.style.stroke[0].width > center.style.stroke[0].width);
assert.ok(center.style.zIndex > casing.style.zIndex, 'violet line draws above casing');
assert.equal(controller.fitRoute(), true);
const fit = map.updates.at(-1).location.bounds;
assert.ok(fit[0][0] < fit[1][0], 'route bounds west before east');
assert.ok(fit[0][1] < fit[1][1], 'route bounds use south before north');
assert.ok(fit[0][0] >= map.options.restrictMapArea[0][0]);
assert.ok(fit[1][0] <= map.options.restrictMapArea[1][0]);
assert.ok(fit[0][1] >= map.options.restrictMapArea[0][1]);
assert.ok(fit[1][1] <= map.options.restrictMapArea[1][1]);
controller.setUiMargins(80, 180);
assert.deepEqual(map.margins.at(-1), [80,12,180,12]);
controller.destroy();
console.log("map integration checks passed (dynamic zoom floor, viewport resize, route bounds, map layers)");
