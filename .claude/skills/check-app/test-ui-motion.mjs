import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const app = await readFile(new URL('../../../app.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../../../style.css', import.meta.url), 'utf8');

test('dialog open and close functions are idempotent while already in that state', () => {
  assert.match(app, /function openSearch\(\)\s*\{\s*if \(!searchOverlay\.hidden\) return;/);
  assert.match(app, /function closeSearch\(\)\s*\{\s*if \(searchOverlay\.hidden\) return;/);
  assert.match(app, /function openQuiz\(place\)\s*\{\s*const item = QUIZ\[place\.id\]; if \(!item \|\| quiz\.classList\.contains\("on"\)\) return;/);
  assert.match(app, /function closeQuiz\(\)\s*\{\s*if \(!quiz\.classList\.contains\("on"\)\) return;/);
});

test('persistent sheet contents do not replay an entrance animation on every rerender', () => {
  assert.doesNotMatch(css, /#sheetScroll\s*>\s*:first-child\s*\{[^}]*animation/i);
  assert.doesNotMatch(css, /@keyframes\s+content-in/i);
});

test('planner selects places only and does not expose manual stop ordering', () => {
  assert.match(app, /Очерёдность и путь по улицам приложение подберёт само/);
  assert.match(app, /PLACES\.filter\(\(place\) => state\.routeSelection\.includes\(place\.id\)\)/);
  assert.doesNotMatch(app, /function moveStop\(/);
  assert.doesNotMatch(app, /function beginStopDrag\(/);
  assert.doesNotMatch(app, /route-stop__drag/);
  assert.match(app, /function beginSheetRender\(viewKey\)[\s\S]*lastSheetView !== viewKey/);
});

test('planner exposes a persistent GPS-origin opt-out and explains routing privacy', () => {
  assert.match(app, /ROUTE_ORIGIN_KEY = "pushkin-nearby-route-origin-gps-v1"/);
  assert.match(app, /localStorage\.setItem\(ROUTE_ORIGIN_KEY, String\(state\.useGpsOrigin\)\)/);
  assert.match(app, /координаты старта и выбранных мест передаются публичному сервису маршрутизации/);
  assert.match(app, /GPS выключен — маршрут начинается от центра Москвы/);
});

test('planner action is in the scrollable planner and stays accessible while browsing places', () => {
  assert.match(app, /sheetScroll\.append\(selectedList\);[\s\S]{0,1200}sheetScroll\.append\(build\);/);
  assert.doesNotMatch(app, /sheetFooter/);
  assert.match(css, /\.route-build\s*\{[^}]*position:\s*sticky/);
});

test('visit confirmation requires a nearby and reliable GPS fix', () => {
  assert.match(app, /const canMark = state\.nearId === place\.id && arrival\.eligible && state\.watchId !== null/);
  assert.match(app, /arrived\.disabled = !canMark/);
  assert.match(app, /state\.nearId !== id \|\| !arrival\.eligible/);
  assert.match(app, /startLocationTracking\(\{ quiet: true, toggle: false \}\);[\s\S]{0,100}renderActiveWalk\(\)/);
});
