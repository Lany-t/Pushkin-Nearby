#!/usr/bin/env node
// Проверка приложения «Пушкин рядом» перед коммитом.
//
// Запуск из корня pushkin-nearby:
//   node .claude/skills/check-app/check.js
//   node .claude/skills/check-app/check.js --quiet     только проблемы
//
// Код возврата: 0 — всё в порядке, 1 — есть проблемы (они перечислены).
// Зависимостей нет: только встроенные модули Node.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const QUIET = process.argv.includes("--quiet");

const problems = [];
const notes = [];
const ok = (msg) => { if (!QUIET) notes.push("  ок   " + msg); };
const bad = (msg) => problems.push(msg);

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const exists = (f) => fs.existsSync(path.join(ROOT, f));

/* 1. Синтаксис: модули и классический скрипт проверяются по-разному. */
function checkSyntax() {
  for (const f of ["app.js", "map.js", "routing.js", "data.js"]) {
    try {
      execFileSync(process.execPath, ["--input-type=module", "--check"], {
        input: read(f), stdio: ["pipe", "pipe", "pipe"],
      });
      ok(`${f} — синтаксис модуля`);
    } catch (e) {
      bad(`${f}: синтаксическая ошибка\n${(e.stderr || "").toString().split("\n").slice(0, 4).join("\n")}`);
    }
  }
  try {
    execFileSync(process.execPath, ["--check", path.join(ROOT, "sw.js")], { stdio: "pipe" });
    ok("sw.js — синтаксис классического скрипта");
  } catch (e) {
    bad(`sw.js: синтаксическая ошибка (он не модуль — export/import здесь сломают установку)\n${(e.stderr || "").toString().split("\n").slice(0, 4).join("\n")}`);
  }
}

/* 2. Вложенность HTML: стек открытых тегов. */
function checkHtml() {
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link",
    "meta", "source", "track", "wbr", "path", "circle", "rect", "line", "ellipse",
    "polyline", "use", "stop"]);
  const src = read("index.html");
  const stack = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>/g;
  let m;
  while ((m = re.exec(src))) {
    const [, slash, tag, selfClose] = m;
    const t = tag.toLowerCase();
    if (VOID.has(t) || selfClose === "/") continue;
    if (slash) {
      const top = stack.pop();
      if (top !== t) bad(`index.html: </${t}> закрывает <${top}>`);
    } else stack.push(t);
  }
  if (stack.length) bad(`index.html: не закрыты теги — ${stack.join(", ")}`);
  else ok("index.html — вложенность корректна");
}

/* 3. CSS: баланс блоков и висячая запятая в @font-face. */
function checkCss() {
  const s = read("style.css");
  const open = (s.match(/{/g) || []).length;
  const close = (s.match(/}/g) || []).length;
  if (open !== close) bad(`style.css: { ${open} против } ${close} — незакрытый блок`);
  else ok(`style.css — скобки сбалансированы (${open})`);

  const dangling = (s.match(/format\([^)]*\)\s*,;/g) || []).length;
  if (dangling) bad(`style.css: ${dangling} висячих запятых после format(...) — браузер отбросит всю строку, шрифт упадёт на системный`);
  else ok("style.css — в @font-face нет висячих запятых");
}

/* 4. id из app.js должны быть в index.html. */
function checkIds() {
  const app = read("app.js");
  const html = read("index.html");
  const wanted = new Set([...app.matchAll(/\$\("#([A-Za-z][\w-]*)"\)/g)].map((m) => m[1]));
  const have = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  // Some sections are intentionally created by render functions rather than static HTML.
  for (const match of app.matchAll(/\.id\s*=\s*["']([A-Za-z][\w-]*)["']/g)) have.add(match[1]);
  const missing = [...wanted].filter((x) => !have.has(x));
  if (missing.length) bad(`app.js ищет #${missing.join(", #")} — этого нет в index.html, boot() упадёт`);
  else ok(`все ${wanted.size} id из app.js есть в разметке`);
}

/* 5. Фирменные маркеры Yandex Maps должны иметь стили. */
function checkMapClasses() {
  const css = read("style.css");
  const before = problems.length;
  for (const selector of [".map-marker", ".map-marker__number", ".map-marker.is-selected", ".user-location-marker", ".map-status", ".map-controls"]) {
    if (!css.includes(selector)) bad(`style.css: отсутствует ${selector}`);
  }
  if (problems.length === before) ok("стили HTML-маркеров и статуса карты на месте");
}

/* 6. Файлы из офлайн-кэша должны существовать. */
function checkShellFiles() {
  const sw = read("sw.js");
  const block = sw.match(/const SHELL_FILES = \[([\s\S]*?)\];/);
  if (!block) return bad("sw.js: не найден список SHELL_FILES");
  const files = [...block[1].matchAll(/"\.\/([^"]*)"/g)].map((m) => m[1]).filter(Boolean);
  const missing = files.filter((f) => !exists(f));
  if (missing.length) bad(`sw.js кэширует несуществующее: ${missing.join(", ")} — офлайн-кэш соберётся неполным`);
  else ok(`все ${files.length} файлов из SHELL_FILES на месте`);
}

/* 7. Фотографии из данных должны существовать. */
function checkPhotos() {
  const src = read("data.js");
  const photos = [...src.matchAll(/photo\d?:\s*"([^"]+)"/g)].map((m) => m[1]);
  const missing = photos.filter((f) => !exists(path.join("assets", "photos", f)));
  if (missing.length) bad(`data.js ссылается на отсутствующие фото: ${missing.join(", ")}`);
  else ok(`все ${photos.length} фотографий из data.js на месте`);
}

/* 8. Координаты мест валидны для Yandex Maps (WGS84, [долгота, широта]). */
async function checkGeometry() {
  const dataUrl = pathToFileURL(path.join(ROOT, "data.js")).href;
  const { PLACES } = await import(dataUrl);
  const invalid = PLACES.filter((p) => !p.name || !p.address || !p.quote || !p.what
    || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)
    || p.lat < -90 || p.lat > 90 || p.lon < -180 || p.lon > 180);
  if (invalid.length) bad(`ошибочные данные/координаты: ${invalid.map((p) => p.id).join(", ")}`);
  else ok(`${PLACES.length} мест имеют полные данные и валидные координаты`);
}

/* 10. Покрытие подмножеств шрифтов. */
function checkFonts() {
  const subsets = ["dela.woff2", "golos-400.woff2", "golos-700.woff2"];
  const missing = subsets.filter((f) => !exists(path.join("assets", "fonts", f)));
  if (missing.length) return bad(`нет подмножеств шрифтов: ${missing.join(", ")}`);
  const empty = subsets.filter((f) => fs.statSync(path.join("assets", "fonts", f)).size < 1000);
  if (empty.length) bad(`подмножества шрифтов подозрительно малы: ${empty.join(", ")}`);
  else ok("подмножества шрифтов на месте");
}


/* 9. Mobile-first PWA with automatic pedestrian route planning over OSM. */
function checkMobileWalking() {
  const html = read("index.html");
  const css = read("style.css");
  const app = read("app.js");
  const map = read("map.js");
  const manifest = JSON.parse(read("manifest.webmanifest"));
  const requirements = [
    [html.includes('name="viewport"') && html.includes("viewport-fit=cover"), "index.html: отсутствует мобильный viewport / safe-area"],
    [manifest.orientation === "portrait-primary", "manifest.webmanifest: ориентация приложения должна быть portrait-primary"],
    [map.includes("getWalkingRoute(points)") && exists("routing.js"), "map.js/routing.js: отсутствует подключённый пешеходный маршрутизатор FOSSGIS"],
    [read("routing.js").includes("routed-foot/route/v1") && read("routing.js").includes("geometries: \"geojson\""), "routing.js: не найден FOSSGIS foot endpoint или GeoJSON"],
    [map.includes("new YMapFeature") && map.includes("route.geometry"), "map.js: геометрия маршрута не выводится на карту"],
    [map.includes("getMinimumMapZoom") && map.includes("setZoomRange") && map.includes("restrictMapArea: MAP_BOUNDS"), "map.js: минимальный масштаб должен вычисляться по границам карты и размеру viewport"],
    [app.includes("async function startWalkingRoute") && app.includes("async function markCurrentStop"), "app.js: отсутствует цикл начала/завершения остановок прогулки"],
    [app.includes('from "./visit.js"') && app.includes("getVisitEligibility") && app.includes("watchPosition")
      && read("visit.js").includes("VISIT_RADIUS_METERS = 65"), "app.js/visit.js: отсутствует проверяемая геозона посещения с учётом точности GPS"],
    [app.includes("state.nearId !== id || !arrival.eligible") && app.includes("arrived.disabled = !canMark"), "app.js: подтверждение посещения не блокируется за пределами геозоны"],
    [read("sw.js").includes('"./visit.js"'), "sw.js: новый модуль geofence не включён в офлайн-кэш"],
    [app.includes("localStorage.setItem(WALK_KEY") && app.includes("readWalk()"), "app.js: маршрут не сохраняется для восстановления"],
    [app.includes("state.routeSelection.includes(place.id)") && app.includes("Очерёдность и путь по улицам приложение подберёт само")
      && app.includes("optimizeWalkingStopOrder(origin, selectedPlaces)"), "app.js: пользователь должен выбирать места, а приложение — само оптимизировать порядок"],
    [app.includes("ROUTE_ORIGIN_KEY") && app.includes("localStorage.setItem(ROUTE_ORIGIN_KEY")
      && app.includes("GPS выключен — маршрут начинается от центра Москвы"), "app.js: переключатель старта без GPS не сохраняется или не работает"],
    [app.includes("координаты старта и выбранных мест передаются публичному сервису маршрутизации"), "app.js: нет ясного объяснения передачи координат внешнему сервису"],
    [app.includes('routeStage = "Подбираем кратчайшую последовательность…"')
      && app.includes('routeStage = "Строим пешеходный путь по улицам…"'), "app.js: этапы построения маршрута не объясняются пользователю"],
    [html.includes('id="nearby"') && html.includes('id="recenter"') && css.includes(".map-controls"), "index.html/style.css: нет отдельных кнопок геолокации и возврата к общему виду карты"],
    [html.includes('id="sheetScroll"') && app.includes("sheetScroll.append(build)") && !html.includes('id="sheetFooter"') && css.includes(".route-build") && css.includes("position: sticky"), "index.html/app.js/style.css: кнопка построения должна быть в планировщике и оставаться доступной при прокрутке"],
    [map.includes("selected: Boolean(selected && !done)") && !map.includes("simplifyLineCoordinates") && map.includes("Keep the routing service's full geometry"), "map.js: выбранные места не выделяются или исходная геометрия маршрута снова упрощается"],
    [read("routing.js").includes('preferred_side: "same"') && read("routing.js").includes("rank_candidates: true")
      && read("routing.js").includes("street_side_tolerance: STREET_SIDE_TOLERANCE_METERS")
      && read("routing.js").includes("node_snap_tolerance: 2") && read("routing.js").includes('type: "blind"')
      && read("routing.js").includes("walkway_factor: 0.85") && read("routing.js").includes('approaches: points.map(() => "curb")'), "routing.js: не настроены сторона улицы, приоритет тротуаров, crossing-инструкции или curb-side fallback"],
    [read("routing.js").indexOf("const providers = [requestValhalla, requestFossgisOsrm, requestBRouter]") >= 0, "routing.js: приоритет маршрутизаторов не соответствует точной пешеходной маршрутизации"],
    [read("routing.js").includes("assertRouteLegEndpoints") && read("routing.js").includes("MAX_ROUTE_ENDPOINT_GAP_METERS = 80"), "routing.js: дальняя привязка конца маршрута не отбрасывается"],
    [app.includes("appendWaypointPrecisionNotice") && app.includes("sideOfStreet") && app.includes("snapDistanceMeters"), "app.js: пользователь не получает предупреждение о неопределённой стороне улицы или далёкой привязке"],
    [app.includes("function bindSheetGestures") && app.includes('grip.addEventListener("pointerdown"') && app.includes("applySheetVisibleHeight") && app.includes("shouldCaptureDownwardSheetGesture") && app.includes("event.preventDefault()"), "app.js: нет непрерывно регулируемой панели с ранним и взаимоисключающим захватом свайпа"],
    [app.includes("FOSSGIS") && app.includes("OpenStreetMap contributors") && app.includes("fixthemap"), "app.js: отсутствует атрибуция FOSSGIS / OpenStreetMap и ссылка для исправления карты"],
    [read("routing.js").includes("MIN_REQUEST_INTERVAL_MS = 1100") && read("routing.js").includes("CACHE_TTL_MS = 15 * 60 * 1000"), "routing.js: не соблюдается лимит FOSSGIS или отсутствует кэш повторных маршрутов"],
    
    [css.includes(".route-stop") && css.includes(".route-origin__switch") && css.includes(".route-error") && css.includes("#sheet.is-dragging") && css.includes("#grip"), "style.css: нет оформления выбранных остановок, переключателя старта, перетаскивания панели или ошибки маршрута"],
    [css.includes("100dvh") && css.includes("safe-area-inset-bottom"), "style.css: нет поддержки мобильной высоты и safe area"],
    [css.includes("img { display: block; max-width: 100%; max-height: 340px; height: auto; }") && css.includes(".detail-photo img") && css.includes("object-fit: cover"), "style.css: изображения не ограничены шириной контейнера и могут раздвигать карточки"],
    [exists("start-mobile-test.bat"), "нет start-mobile-test.bat для доступа со смартфона"],
  ];
  for (const [valid, message] of requirements) if (!valid) bad(message);
  if (requirements.every(([valid]) => valid)) ok("адаптивный интерфейс, автоматическая оптимизация пешего маршрута, выбор старта и сохранение прогулки на месте");
}

/* Запуск */
console.log("Проверка pushkin-nearby\n");
checkSyntax();
checkHtml();
checkCss();
checkIds();
checkMapClasses();
checkShellFiles();
checkPhotos();
checkFonts();
checkMobileWalking();
await checkGeometry();

if (notes.length) console.log(notes.join("\n") + "\n");
if (problems.length) {
  console.log("ПРОБЛЕМЫ:\n");
  problems.forEach((p, i) => console.log(`${i + 1}. ${p}\n`));
  console.log(`всего проблем: ${problems.length}`);
  process.exit(1);
}
console.log("Всё в порядке.");
console.log("Отрисовку это не проверяет — откройте страницу в браузере.");
