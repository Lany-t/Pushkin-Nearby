// «Пушкин рядом» — мобильный литературный путеводитель.
// Yandex Maps JS API 3.0 renders the map; side-aware pedestrian routing uses Valhalla, curb-aware OSRM and BRouter fallback over OpenStreetMap.

import { PLACES } from "./data.js";
import { QUIZ } from "./quiz.js";
import { createYandexMap } from "./map.js";
import { MAP_DEFAULTS } from "./config.js";
import { optimizeWalkingStopOrder } from "./routing.js";
import { VISIT_RADIUS_METERS, getVisitEligibility } from "./visit.js";
import { isDownwardSheetSwipe, shouldCaptureDownwardSheetGesture } from "./sheet-gesture.js";
import { getSheetScrollHeight } from "./sheet-layout.js";

const $ = (selector, root = document) => root.querySelector(selector);
const ROUTE_KEY = "pushkin-nearby-route-selection-v2";
const ROUTE_ORIGIN_KEY = "pushkin-nearby-route-origin-gps-v1";
const WALK_KEY = "pushkin-nearby-active-walk-v2";
const DB_NAME = "pushkin-nearby";
const DB_VERSION = 1;
const LOCAL_PROGRESS_KEY = "pushkin-nearby-progress";
const LOCAL_META_KEY = "pushkin-nearby-meta";
const DEFAULT_ROUTE = [];
const MAX_ROUTE_STOPS = 9;
const MAX_MOSCOW_START_DISTANCE_METERS = 65000;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function icon(name) {
  const paths = {
    pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8 18h3a3 3 0 0 0 3-3v-3a3 3 0 0 1 3-3h1"/>',
    arrow: '<path d="M5 12h14M13 5l7 7-7 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    location: '<circle cx="12" cy="12" r="7.2"/><circle cx="12" cy="12" r="2.1"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22"/>',
    walk: '<path d="m13 5 2 2-2 3 2 3 3 2M8 21l2-5 2-3M8 10l2-2 3 1M5 14l3-4"/><circle cx="13" cy="3.5" r="1.5"/>',
    grip: '<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" stroke-width="2.8"/>',
    up: '<path d="m6 14 6-6 6 6"/>',
    down: '<path d="m6 10 6 6 6-6"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21zM4 5.5V21M8 7h8M8 11h8"/>',
    eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
    spark: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3ZM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>',
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = paths[name] || paths.arrow;
  return svg;
}

function safeJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function readRouteSelection() {
  const saved = safeJson(localStorage.getItem(ROUTE_KEY) || "null", null);
  if (Array.isArray(saved)) {
    return saved.filter((id) => PLACES.some((place) => place.id === id)).slice(0, PLACES.length);
  }
  return DEFAULT_ROUTE.filter((id) => PLACES.some((place) => place.id === id));
}

function readWalk() {
  const saved = safeJson(localStorage.getItem(WALK_KEY) || "null", null);
  if (!saved || !Array.isArray(saved.ids)) return null;
  const ids = saved.ids.filter((id) => PLACES.some((place) => place.id === id));
  if (!ids.length || saved.currentIndex >= ids.length) return null;
  return { ...saved, ids, currentIndex: Math.max(0, Number(saved.currentIndex) || 0) };
}

const state = {
  done: new Set(),
  visited: new Set(),
  progress: new Map(),
  activeId: null,
  view: "list",
  userName: "",
  watchId: null,
  currentQuiz: null,
  streak: 0,
  lastFocus: null,
  lastLocation: null,
  locationAccuracy: null,
  locationTimestamp: null,
  visitEligibilityReason: "no-fix",
  nearId: null,
  distanceToNext: null,
  routeSelection: readRouteSelection(),
  useGpsOrigin: localStorage.getItem(ROUTE_ORIGIN_KEY) !== "false",
  walk: readWalk(),
  lastWalkSummary: null,
  isBuildingRoute: false,
  routeStage: "",
  routeError: null,
};

let mapController = null;
let sheet;
let sheetScroll;
let quiz;
let nearbyButton;
let searchOverlay;
let searchInput;
let searchResults;
let toastTimer;
let sheetDrag = null;
let sheetContentDrag = null;
let suppressGripClick = false;
let locationNoticeFor = null;
let lastSheetView = null;
let sheetAnimationTimer = null;

function orderOf(id) { return PLACES.findIndex((place) => place.id === id) + 1; }
function getPlace(id) { return PLACES.find((place) => place.id === id); }
function placeIsDone(place) { return state.visited.has(place.id) || state.done.has(place.id); }
function placeZoomFor(place) { return place?.id === "ostafyevo" ? MAP_DEFAULTS.estateZoom : MAP_DEFAULTS.placeZoom; }

function appendRouteAttribution(container, routeSource = "") {
  const note = el("p", "route-attribution");
  const sourceText = String(routeSource || "");
  const providers = [
    { name: "BRouter", url: "https://brouter.de/" },
    { name: "Valhalla", url: "https://valhalla.openstreetmap.de/" },
    { name: "FOSSGIS OSRM", url: "https://routing.openstreetmap.de/about.html" },
  ];
  const selected = providers.find((provider) => sourceText.includes(provider.name));
  const shownProviders = selected ? [selected] : providers;

  note.append(document.createTextNode("Пешеходный маршрут: "));
  shownProviders.forEach((provider, index) => {
    if (index) note.append(document.createTextNode(" / "));
    const link = el("a", null, provider.name);
    link.href = provider.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    note.append(link);
  });
  note.append(document.createTextNode(" · данные © "));
  const contributors = el("a", null, "OpenStreetMap contributors");
  contributors.href = "https://www.openstreetmap.org/copyright";
  contributors.target = "_blank";
  contributors.rel = "noopener noreferrer";
  note.append(contributors, document.createTextNode(" · "));
  const fix = el("a", null, "исправить карту");
  fix.href = "https://www.openstreetmap.org/fixthemap";
  fix.target = "_blank";
  fix.rel = "noopener noreferrer";
  note.append(fix);
  container.append(note);
}

/* IndexedDB with a localStorage fallback, preserving the existing app's progress. */
let dbPromise;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("IndexedDB недоступна"));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("progress")) db.createObjectStore("progress", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "k" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Не удалось открыть хранилище"));
    request.onblocked = () => reject(new Error("Хранилище заблокировано другой вкладкой"));
  });
  return dbPromise;
}
function dbAction(storeName, mode, action) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = action(transaction.objectStore(storeName));
    let result;
    if (request) {
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error || transaction.error);
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error("Ошибка хранилища"));
    transaction.onabort = () => reject(transaction.error || new Error("Операция отменена"));
  }));
}
function readLocalProgress() {
  const rows = safeJson(localStorage.getItem(LOCAL_PROGRESS_KEY) || "[]", []);
  return Array.isArray(rows) ? rows : [];
}
function writeLocalProgress(record) {
  const rows = readLocalProgress().filter((item) => item.id !== record.id);
  rows.push(record);
  localStorage.setItem(LOCAL_PROGRESS_KEY, JSON.stringify(rows));
}
async function readAllProgress() {
  try { return (await dbAction("progress", "readonly", (store) => store.getAll())) || []; }
  catch { return readLocalProgress(); }
}
async function saveProgress(record) {
  try { await dbAction("progress", "readwrite", (store) => store.put(record)); }
  catch { try { writeLocalProgress(record); } catch { /* private mode */ } }
}
async function readMeta(key) {
  try {
    const row = await dbAction("meta", "readonly", (store) => store.get(key));
    if (row) return row.v;
  } catch { /* localStorage fallback */ }
  const data = safeJson(localStorage.getItem(LOCAL_META_KEY) || "{}", {});
  return data[key];
}
async function writeMeta(key, value) {
  try { await dbAction("meta", "readwrite", (store) => store.put({ k: key, v: value })); }
  catch {
    try {
      const data = safeJson(localStorage.getItem(LOCAL_META_KEY) || "{}", {});
      data[key] = value;
      localStorage.setItem(LOCAL_META_KEY, JSON.stringify(data));
    } catch { /* no persistent storage */ }
  }
}
function updateProgressState(records) {
  state.done.clear();
  state.visited.clear();
  state.progress.clear();
  for (const record of records) {
    if (!record || !PLACES.some((place) => place.id === record.id)) continue;
    state.progress.set(record.id, record);
    if (record.correct) state.done.add(record.id);
    if (record.visited) state.visited.add(record.id);
  }
}

/* Map UI state and sheet helpers. */
function refreshPins() {
  if (!mapController) return;
  for (const place of PLACES) {
    mapController.setMarkerState(place.id, {
      done: placeIsDone(place),
      active: state.activeId === place.id,
      near: state.nearId === place.id,
      selected: state.routeSelection.includes(place.id),
    });
  }
}
function updateMapMargins() {
  if (!mapController || !sheet) return;
  const viewportHeight = window.visualViewport?.height || window.innerHeight;
  const top = $("#topbar").getBoundingClientRect().bottom + 8;
  const sheetTop = sheet.getBoundingClientRect().top;
  const bottom = Math.max(20, viewportHeight - sheetTop + 12);
  mapController.setUiMargins(top, bottom);

  const visibleMapHeight = sheetTop - top;
  const controls = $(".map-controls");
  if (controls) {
    const visibleButtons = [...controls.children].filter((button) => !button.hidden).length;
    const requiredControlHeight = Math.max(112, visibleButtons * 48 + Math.max(0, visibleButtons - 1) * 8 + 18);
    controls.hidden = visibleMapHeight < requiredControlHeight;
    const middle = top + Math.max(20, visibleMapHeight / 2) - 22;
    document.documentElement.style.setProperty("--map-controls-top", `${Math.round(middle)}px`);
  }
}
let sheetVisibleHeight = null;
let previousSheetHeight = 0;
let sheetMarginsFrame = 0;
function sheetPeekHeight() {
  const configured = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sheet-peek"));
  return Number.isFinite(configured) && configured > 0 ? configured : 228;
}
function sheetMinimumHeight() {
  const gripHeight = Math.max(30, $("#grip")?.getBoundingClientRect().height || 30);
  return Math.min(sheet?.getBoundingClientRect().height || 100, gripHeight + 14);
}
function scheduleMapMargins() {
  if (sheetMarginsFrame) return;
  sheetMarginsFrame = window.requestAnimationFrame(() => {
    sheetMarginsFrame = 0;
    updateMapMargins();
  });
}
function applySheetVisibleHeight(value, { animate = true } = {}) {
  if (!sheet) return;
  const height = sheet.getBoundingClientRect().height;
  if (!height) return;
  const min = Math.min(height, sheetMinimumHeight());
  sheetVisibleHeight = Math.max(min, Math.min(height, Number(value) || min));
  sheet.classList.toggle("is-dragging", !animate);
  const gripHeight = Math.max(30, $("#grip")?.getBoundingClientRect().height || 34);
  const sheetStyle = getComputedStyle(sheet);
  const verticalBorders = (Number.parseFloat(sheetStyle.borderTopWidth) || 0)
    + (Number.parseFloat(sheetStyle.borderBottomWidth) || 0);
  const scrollViewportHeight = getSheetScrollHeight(sheetVisibleHeight, gripHeight, verticalBorders);
  sheet.style.setProperty("--sheet-scroll-height", `${scrollViewportHeight}px`);
  const translate = Math.max(0, height - sheetVisibleHeight);
  sheet.style.transform = `translate3d(0, ${Math.round(translate)}px, 0)`;
  previousSheetHeight = height;
  scheduleMapMargins();
}
function setSheet(open) {
  // open=true expands fully; false returns to the normal preview height.
  // The user can drag continuously anywhere between both extremes.
  const height = sheet?.getBoundingClientRect().height || 0;
  if (!height) return;
  applySheetVisibleHeight(open ? height : Math.min(height, sheetPeekHeight()));
}
function handleSheetViewportResize() {
  if (!sheet) return;
  const height = sheet.getBoundingClientRect().height;
  if (!height) return;
  const wasFullyOpen = previousSheetHeight > 0 && sheetVisibleHeight >= previousSheetHeight - 4;
  const target = wasFullyOpen ? height : Math.min(sheetVisibleHeight ?? sheetPeekHeight(), height);
  applySheetVisibleHeight(target, { animate: false });
  sheet.classList.remove("is-dragging");
}

function beginSheetRender(viewKey) {
  const animate = lastSheetView !== null && lastSheetView !== viewKey;
  lastSheetView = viewKey;
  sheetScroll.classList.remove("is-view-entering");
  sheetScroll.dataset.view = viewKey.split(":", 1)[0];
  sheetScroll.replaceChildren();
  window.clearTimeout(sheetAnimationTimer);
  if (animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    sheetScroll.classList.add("is-view-entering");
    sheetAnimationTimer = window.setTimeout(() => sheetScroll.classList.remove("is-view-entering"), 460);
  }
}
function announce(message) { $("#aria-announce").textContent = message; }
function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("on");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("on"), 3300);
}
function renderGlobalProgress() {
  const completed = new Set([...state.done, ...state.visited]).size;
  const percent = Math.round((completed / PLACES.length) * 100);
  const ring = $(".progress-ring");
  if (ring) {
    ring.style.setProperty("--progress", `${percent}%`);
    ring.querySelector("strong").textContent = `${completed}/${PLACES.length}`;
  }
  const copy = $(".progress-card__copy");
  if (copy) {
    copy.querySelector("strong").textContent = completed
      ? `${completed} из ${PLACES.length} мест отмечено`
      : (state.userName ? `${state.userName}, твоя прогулка начинается здесь` : "Твоя прогулка начинается здесь");
    copy.querySelector("small").textContent = state.visited.size || state.done.size ? `${state.visited.size} посещено · ${state.done.size} заданий пройдено` : "Открывай истории и отмечай места по пути";
  }
}
function photoSource(place) {
  if (place?.photo) return `assets/photos/${place.photo}`;
  return place?.remotePhoto || null;
}

function appendPhotoCaption(figure, place) {
  if (!place.photoNote && !(place.remotePhoto && place.photoCredit)) return;
  const caption = el("figcaption", "detail-photo__caption");
  if (place.photoNote) caption.append(el("span", null, place.photoNote));
  if (place.remotePhoto && place.photoCredit && place.photoSourceUrl) {
    const credit = el("a", "detail-photo__credit", `Фото: ${place.photoCredit}`);
    credit.href = place.photoSourceUrl;
    credit.target = "_blank";
    credit.rel = "noopener noreferrer";
    caption.append(credit);
  }
  figure.append(caption);
}

function showPhotoFallback(container, place, compact = false) {
  container.classList.add(compact ? "place-thumb--missing" : "detail-photo--empty");
  container.replaceChildren(el("span", compact ? "place-thumb__fallback" : "detail-photo__fallback", compact ? String(orderOf(place.id)) : "Фотография временно недоступна"));
  if (!compact && place.photoSourceUrl) {
    const link = el("a", "detail-photo__fallback-link", "Открыть фотографию в источнике");
    link.href = place.photoSourceUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    container.append(link);
  }
}

function thumbnail(place, className = "place-thumb") {
  const box = el("span", className);
  const src = photoSource(place);
  if (src) {
    const img = el("img");
    img.src = src;
    img.alt = "";
    img.loading = "lazy";
    if (place.remotePhoto) img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => showPhotoFallback(box, place, true), { once: true });
    box.append(img);
  } else {
    box.append(el("span", "place-thumb__fallback", String(orderOf(place.id))));
  }
  return box;
}

function renderList() {
  state.view = "list";
  const fitRouteButton = $("#fitRoute");
  if (fitRouteButton) fitRouteButton.hidden = true;
  sheetScroll.scrollTop = 0;
  state.activeId = null;
  $("#recenter").setAttribute("aria-label", "Вернуться к центру Москвы");
  refreshPins();
  beginSheetRender("list");

  const hero = el("section", "hero-intro");
  const heroTop = el("div", "hero-intro__top");
  heroTop.append(el("span", "eyebrow", "МОСКВА И ОСТАФЬЕВО · ПУШКИН"));
  heroTop.append(el("span", "hero-count", "9 историй"));
  hero.append(heroTop, el("h2", null, "Москва глазами Пушкина"));
  hero.append(el("p", null, "От детских впечатлений и семейных адресов до усадьбы друзей. Выбирай места, читай истории и собирай свою прогулку."));
  const heroActions = el("div", "hero-intro__actions");
  const routeAction = el("button", "hero-intro__action");
  routeAction.type = "button";
  routeAction.append(icon("walk"), document.createTextNode("Собрать маршрут"));
  routeAction.addEventListener("click", showRoutePlanner);
  heroActions.append(routeAction);
  hero.append(heroActions);
  sheetScroll.append(hero);

  const progressCard = el("div", "progress-card");
  const ring = el("span", "progress-ring");
  ring.append(el("strong", null, "0/9"));
  const progressCopy = el("span", "progress-card__copy");
  progressCopy.append(el("strong", null, "Твоя прогулка начинается здесь"));
  progressCopy.append(el("small", null, "Истории, цитаты и наблюдения по пути"));
  progressCard.append(ring, progressCopy);
  sheetScroll.append(progressCard);

  const section = el("section");
  section.id = "placesSection";
  const completed = new Set([...state.done, ...state.visited]).size;
  const sectionHeading = el("div", "section-heading");
  sectionHeading.append(el("h3", null, "Места на карте"), el("span", null, `${completed}/${PLACES.length} отмечено`));
  section.append(sectionHeading);
  const list = el("ul", "place-list");
  PLACES.forEach((place, index) => {
    const item = el("li");
    const button = el("button", "place-row");
    button.type = "button";
    button.style.setProperty("--item-index", index);
    button.append(thumbnail(place));
    const content = el("span", "place-row__content");
    content.append(el("span", "nm", place.name));
    content.append(el("span", "ad", place.address));
    if (place.teaser) content.append(el("span", "teaser", place.teaser));
    const statusText = state.visited.has(place.id) ? "Посещено" : state.done.has(place.id) ? "Изучено" : state.routeSelection.includes(place.id) ? "В плане" : place.tag;
    const statusClass = state.visited.has(place.id) || state.done.has(place.id) ? "place-row__status is-done" : state.routeSelection.includes(place.id) ? "place-row__status is-selected" : "place-row__status";
    button.append(content, el("span", statusClass, statusText), el("span", "place-row__chevron", "›"));
    button.addEventListener("click", () => selectPlace(place.id));
    item.append(button);
    list.append(item);
  });
  section.append(list);
  sheetScroll.append(section);
  renderGlobalProgress();
}

function selectPlace(id) {
  const place = getPlace(id);
  if (!place) return;
  mapController?.focus(place, placeZoomFor(place));
  showPlace(id);
}

function showPlace(id) {
  const place = getPlace(id);
  if (!place) return;
  const fitRouteButton = $("#fitRoute");
  if (fitRouteButton) fitRouteButton.hidden = true;
  state.view = "place";
  state.activeId = id;
  refreshPins();
  setSheet(true);
  sheetScroll.scrollTop = 0;
  beginSheetRender(`place:${id}`);

  const done = placeIsDone(place);
  const head = el("div", "detail-top");
  const line = el("div", "detail-top__line");
  line.append(el("span", `detail-pill${done ? " detail-pill--done" : ""}`, state.visited.has(id) ? "Посещено" : state.done.has(id) ? "Вопрос пройден" : `Место ${orderOf(id)}`));
  head.append(line, el("h2", "detail-title", place.name));
  const address = el("div", "detail-address");
  address.append(icon("pin"), document.createTextNode(`${place.address} · ${place.years}`));
  head.append(address);
  sheetScroll.append(head);

  const photo = photoSource(place);
  const figure = el("figure", `detail-photo${photo ? "" : " detail-photo--empty"}`);
  if (photo) {
    const img = el("img");
    img.src = photo;
    img.alt = place.photoAlt || place.photoNote || place.name;
    img.loading = "eager";
    if (place.remotePhoto) img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => showPhotoFallback(figure, place), { once: true });
    figure.append(img);
    appendPhotoCaption(figure, place);
  } else {
    showPhotoFallback(figure, place);
  }
  sheetScroll.append(figure);
  if (place.photo2) {
    const second = el("figure", "detail-photo");
    second.style.height = "170px";
    const secondImage = el("img");
    secondImage.src = `assets/photos/${place.photo2}`;
    secondImage.alt = place.photoNote2 || place.name;
    secondImage.loading = "lazy";
    second.append(secondImage);
    if (place.photoNote2) second.append(el("figcaption", null, place.photoNote2));
    sheetScroll.append(second);
  }

  sheetScroll.append(el("p", "detail-copy", place.what));

  if (place.story) {
    const story = el("section", "detail-story");
    const storyHead = el("div", "content-card__head");
    storyHead.append(icon("book"), el("h3", null, "История места"));
    const storyBody = el("div", "detail-story__body");
    place.story.split(/\n\s*\n/).filter(Boolean).forEach((paragraph) => {
      storyBody.append(el("p", null, paragraph));
    });
    story.append(storyHead, storyBody);
    sheetScroll.append(story);
  }

  if (place.factNote) {
    const note = el("aside", "fact-note");
    const noteHead = el("div", "content-card__head");
    noteHead.append(icon("spark"), el("h3", null, "Важно знать"));
    note.append(noteHead, el("p", null, place.factNote));
    sheetScroll.append(note);
  }

  if (place.lookFor) {
    const look = el("section", "look-card");
    const lookHead = el("div", "content-card__head");
    lookHead.append(icon("eye"), el("h3", null, "На что обратить внимание"));
    look.append(lookHead, el("p", null, place.lookFor));
    sheetScroll.append(look);
  }

  const quote = el("blockquote", "quote-card");
  quote.append(el("p", null, `«${place.quote}»`), el("cite", null, place.from));
  if (place.quoteContext) quote.append(el("small", "quote-card__context", place.quoteContext));
  sheetScroll.append(quote);

  if (place.miniTask) {
    const task = el("details", "mini-task");
    const taskSummary = el("summary", "mini-task__summary");
    taskSummary.append(icon("spark"), el("span", null, "Вопрос для себя"), el("span", "mini-task__toggle", "+"));
    task.append(taskSummary, el("p", null, place.miniTask));
    sheetScroll.append(task);
  }

  const actions = el("div", "detail-actions");
  const inRoute = state.routeSelection.includes(id);
  const add = el("button", `button ${inRoute ? "button--dark" : "button--primary"}`);
  add.type = "button";
  add.append(icon(inRoute ? "check" : "plus"), document.createTextNode(inRoute ? "Убрать из маршрута" : "Добавить в маршрут"));
  add.setAttribute("aria-pressed", String(inRoute));
  add.addEventListener("click", () => {
    if (state.routeSelection.includes(id)) {
      state.routeSelection = state.routeSelection.filter((item) => item !== id);
      showToast("Убрали место из маршрута");
    } else {
      if (state.routeSelection.length >= MAX_ROUTE_STOPS) {
        showToast(`В маршруте уже максимум — ${MAX_ROUTE_STOPS} остановок.`);
        return;
      }
      state.routeSelection.push(id);
      showToast("Добавили место в маршрут");
    }
    persistRouteSelection();
    refreshPins();
    showPlace(id);
  });
  actions.append(add);
  const quizItem = QUIZ[id];
  if (quizItem) {
    const quizButton = el("button", "button button--light");
    quizButton.type = "button";
    quizButton.append(icon("book"), document.createTextNode(state.done.has(id) ? "Пройти мини-тест ещё раз" : "Проверить себя"));
    quizButton.addEventListener("click", () => openQuiz(place));
    actions.append(quizButton);
  }
  sheetScroll.append(actions);

  const sourceItems = [];
  if (place.sourceUrl) sourceItems.push({
    url: place.sourceUrl,
    prefix: "О месте: ",
    label: place.sourceLabel || "справочный материал",
  });
  if (place.quoteSourceUrl && place.quoteSourceUrl !== place.sourceUrl) sourceItems.push({
    url: place.quoteSourceUrl,
    prefix: "Текст: ",
    label: place.quoteSourceLabel || "первоисточник цитаты",
  });
  (place.sourceLinks || []).forEach((item) => {
    if (item?.url && !sourceItems.some((source) => source.url === item.url)) {
      sourceItems.push({ url: item.url, prefix: "Дополнительно: ", label: item.label || "материал по теме" });
    }
  });
  if (sourceItems.length) {
    const sources = el("section", "source-section");
    const sourcesHead = el("div", "content-card__head");
    sourcesHead.append(icon("book"), el("h3", null, "Документы и тексты"));
    const links = el("div", "source-links");
    sourceItems.forEach((item) => {
      const source = el("a", "source-link");
      source.href = item.url;
      source.target = "_blank";
      source.rel = "noopener noreferrer";
      source.append(el("span", null, item.prefix), el("strong", null, item.label), icon("external"));
      links.append(source);
    });
    sources.append(sourcesHead, links);
    sheetScroll.append(sources);
  }

  const record = state.progress.get(id);
  if (record?.attempts) sheetScroll.append(el("p", "attempt-note", `Ответов на вопрос: ${record.attempts}`));
}

function appendRouteGuidance(container, maneuvers) {
  const steps = Array.isArray(maneuvers)
    ? maneuvers.filter((step) => step && typeof step.instruction === "string" && step.instruction.trim())
    : [];
  if (!steps.length) return;

  const details = el("details", "walk-guidance");
  const summary = el("summary", "walk-guidance__summary", `Повороты и переходы · ${steps.length}`);
  details.append(summary);
  const list = el("ol", "walk-guidance__list");
  steps.forEach((step) => {
    const crossing = /(перейд|пересек|crosswalk|cross the|crossing)/i.test(step.instruction);
    const row = el("li", `walk-guidance__item${crossing ? " is-crossing" : ""}`);
    const copy = el("span", "walk-guidance__copy");
    copy.append(el("strong", null, step.instruction));
    const meta = [];
    if (Number.isFinite(step.length) && step.length >= 12) meta.push(formatDistance(step.length));
    if (Array.isArray(step.streetNames) && step.streetNames.length) meta.push(step.streetNames.join(", "));
    if (meta.length) copy.append(el("small", null, meta.join(" · ")));
    row.append(el("span", "walk-guidance__dot", crossing ? "↗" : "·"), copy);
    list.append(row);
  });
  details.append(list);
  container.append(details);
}

function appendWaypointPrecisionNotice(container, waypoint, source) {
  const side = String(waypoint?.sideOfStreet || "").toLowerCase();
  const snapDistance = Number(waypoint?.snapDistanceMeters);
  const hasSnapDistance = Number.isFinite(snapDistance) && snapDistance >= 0;
  const isBRouter = String(source || "").includes("BRouter");
  let message = "";

  if (isBRouter) {
    message = "Запасной маршрутизатор не определяет сторону подхода к точке. У самого места сверь вход и ближайший переход.";
  } else if (side === "right" || side === "left") {
    message = `Подход к точке выбран с ${side === "right" ? "правой" : "левой"} стороны по направлению движения.`;
  } else if (waypoint?.approach === "curb") {
    message = "Подход к точке рассчитан с учётом стороны улицы. Если вход расположен во дворе, проверь последний участок.";
  } else {
    message = "Сторону улицы у этой точки не удалось определить однозначно. У входа сверь ближайший переход.";
  }

  if (hasSnapDistance && snapDistance > 20) {
    message += ` Привязка к пешеходной сети — примерно ${Math.round(snapDistance)} м от координаты места; проверь последний участок.`;
  }
  if (!message) return;
  container.append(el("p", `walk-route-note${(isBRouter || (hasSnapDistance && snapDistance > 20) || (!side && waypoint?.approach !== "curb")) ? " is-caution" : ""}`, message));
}

/* Route planner */
function persistRouteSelection() {
  try { localStorage.setItem(ROUTE_KEY, JSON.stringify(state.routeSelection)); } catch { /* storage may be unavailable */ }
}
function showRoutePlanner() {
  if (state.walk) { renderActiveWalk(); return; }
  if (state.view === "planner") { setSheet(true); return; }
  state.view = "planner";
  state.activeId = null;
  sheetScroll.scrollTop = 0;
  refreshPins();
  setSheet(true);
  renderRoutePlanner();
}
function renderRoutePlanner(focusSelector = null) {
  const fitRouteButton = $("#fitRoute");
  if (fitRouteButton) fitRouteButton.hidden = true;
  const previousScrollTop = sheetScroll.scrollTop;
  beginSheetRender("planner");

  const heading = el("div", "route-heading");
  heading.append(el("span", "eyebrow", "ПЕШИЙ МАРШРУТ"));
  heading.append(el("h2", null, "Куда отправимся?"));
  heading.append(el("p", "route-heading__hint", "Выбери места, которые хочешь увидеть. Очерёдность и путь по улицам приложение подберёт само."));
  sheetScroll.append(heading);

  const selectedPlaces = PLACES.filter((place) => state.routeSelection.includes(place.id));
  const summary = el("div", "planner-summary");
  const summaryIcon = el("span", "planner-summary__icon"); summaryIcon.append(icon("route"));
  const summaryCopy = el("span", "planner-summary__copy");
  summaryCopy.append(el("strong", null, selectedPlaces.length ? `${selectedPlaces.length} ${pluralStops(selectedPlaces.length)} выбрано` : "Пока нет остановок"));
  summaryCopy.append(el("small", null, selectedPlaces.length ? "Можно добавить ещё места — максимум девять" : "Отметь хотя бы одно место ниже"));
  summary.append(summaryIcon, summaryCopy, el("span", "planner-summary__count", `${selectedPlaces.length}/9`));
  sheetScroll.append(summary);

  const originOption = el("div", "route-origin");
  const originIcon = el("span", "route-origin__icon"); originIcon.append(icon("location"));
  const originCopy = el("span", "route-origin__copy");
  originCopy.append(el("strong", null, "Начать от моего местоположения"));
  originCopy.append(el("small", null, state.useGpsOrigin ? "GPS включён · при сборке запросим доступ" : "Выключено · старт от центра Москвы"));
  const originSwitch = el("button", "route-origin__switch");
  originSwitch.type = "button";
  originSwitch.setAttribute("role", "switch");
  originSwitch.setAttribute("aria-checked", String(state.useGpsOrigin));
  originSwitch.setAttribute("aria-label", "Начать маршрут от моего местоположения");
  originSwitch.disabled = state.isBuildingRoute;
  originSwitch.append(el("span", "route-origin__knob"));
  originSwitch.addEventListener("click", () => {
    state.useGpsOrigin = !state.useGpsOrigin;
    try { localStorage.setItem(ROUTE_ORIGIN_KEY, String(state.useGpsOrigin)); } catch { /* storage may be unavailable */ }
    renderRoutePlanner(".route-origin__switch");
    announce(state.useGpsOrigin ? "Старт от геопозиции включён" : "Старт от центра Москвы включён");
  });
  originOption.append(originIcon, originCopy, originSwitch);
  sheetScroll.append(originOption);
  const privacy = el("p", "route-privacy", "При включённом GPS координаты старта и выбранных мест передаются публичному сервису маршрутизации для расчёта пешего пути. Выключи GPS, чтобы не отправлять своё местоположение.");
  sheetScroll.append(privacy);

  if (state.routeError) {
    const errorCard = el("div", "route-error");
    errorCard.setAttribute("role", "alert");
    errorCard.append(el("strong", null, "Не удалось построить маршрут"));
    errorCard.append(el("p", null, state.routeError));
    sheetScroll.append(errorCard);
  }

  const sectionHead = el("div", "section-heading");
  sectionHead.append(el("h3", null, "Твои остановки"), el("span", null, `${selectedPlaces.length} / ${MAX_ROUTE_STOPS}`));
  sheetScroll.append(sectionHead);

  const selectedList = el("ol", "route-stops");
  if (!selectedPlaces.length) {
    selectedList.append(el("li", "route-empty", "Выбери интересные места в списке ниже — мы сами найдём удобную последовательность."));
  }
  selectedPlaces.forEach((place, index) => {
    const row = el("li", "route-stop");
    row.style.setProperty("--item-index", index);
    const check = el("span", "route-stop__check"); check.append(icon("check"));
    const copy = el("span", "route-stop__copy");
    copy.append(el("strong", null, place.name), el("small", null, place.address));
    const remove = el("button", "mini-button mini-button--remove");
    remove.type = "button";
    remove.disabled = state.isBuildingRoute;
    remove.append(icon("close"));
    remove.setAttribute("aria-label", `Убрать ${place.name}`);
    remove.addEventListener("click", () => removeStop(place.id));
    row.append(check, copy, remove);
    selectedList.append(row);
  });
  sheetScroll.append(selectedList);

  const build = el("button", "button button--primary route-build");
  build.type = "button";
  build.disabled = !selectedPlaces.length || state.isBuildingRoute;
  build.setAttribute("aria-busy", String(state.isBuildingRoute));
  build.setAttribute("aria-label", state.isBuildingRoute ? "Идёт построение маршрута" : `Построить маршрут: ${selectedPlaces.length} остановок`);
  if (state.isBuildingRoute) {
    const spinner = el("span", "route-build__spinner");
    build.append(spinner, document.createTextNode(state.routeStage || "Подбираем маршрут…"));
  } else {
    build.append(document.createTextNode(selectedPlaces.length ? `Построить маршрут · ${selectedPlaces.length}` : "Выбери хотя бы одно место"), icon("arrow"));
  }
  build.addEventListener("click", startWalkingRoute);
  // Keep the primary action inside the same scrollable planner. It remains
  // sticky at the bottom while the list of available places is browsed.
  sheetScroll.append(build);

  const remaining = PLACES.filter((place) => !state.routeSelection.includes(place.id));
  if (remaining.length) {
    const addHead = el("div", "section-heading route-add-heading");
    addHead.append(el("h3", null, "Добавить места"));
    sheetScroll.append(addHead);
    const addList = el("div", "route-add-list");
    remaining.forEach((place, index) => {
      const button = el("button", "route-add"); button.type = "button";
      button.disabled = state.isBuildingRoute || state.routeSelection.length >= MAX_ROUTE_STOPS;
      button.style.setProperty("--item-index", index);
      button.append(thumbnail(place, "route-add__thumb"));
      const copy = el("span", "route-add__copy");
      copy.append(el("strong", null, place.name), el("small", null, `${place.address} · ${place.tag}`));
      button.append(copy, el("span", "route-add__plus", "+"));
      button.addEventListener("click", () => {
        if (state.isBuildingRoute || state.routeSelection.includes(place.id) || state.routeSelection.length >= MAX_ROUTE_STOPS) return;
        state.routeSelection.push(place.id);
        state.routeError = null;
        persistRouteSelection();
        refreshPins();
        renderRoutePlanner();
      });
      addList.append(button);
    });
    sheetScroll.append(addList);
  }

  if (selectedPlaces.length && !state.isBuildingRoute) {
    const clear = el("button", "route-clear", "Очистить выбор");
    clear.type = "button";
    clear.addEventListener("click", () => {
      state.routeSelection = [];
      state.routeError = null;
      persistRouteSelection();
      refreshPins();
      renderRoutePlanner();
    });
    sheetScroll.append(clear);
  }
  sheetScroll.scrollTop = previousScrollTop;
  if (focusSelector) sheetScroll.querySelector(focusSelector)?.focus({ preventScroll: true });
}

function removeStop(id) {
  if (state.isBuildingRoute) return;
  state.routeSelection = state.routeSelection.filter((item) => item !== id);
  state.routeError = null;
  persistRouteSelection();
  refreshPins();
  renderRoutePlanner();
}

function pluralStops(count) { return count === 1 ? "остановка" : count >= 2 && count <= 4 ? "остановки" : "остановок"; }

function getCurrentPosition(timeout = 9000) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("Браузер не поддерживает геолокацию."));
    if (!window.isSecureContext) return reject(new Error("Для GPS нужен HTTPS или localhost."));
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ lat: position.coords.latitude, lon: position.coords.longitude }),
      (error) => reject(error),
      { enableHighAccuracy: true, maximumAge: 15000, timeout }
    );
  });
}
function distanceMeters(a, b) {
  const radius = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * radius * Math.asin(Math.sqrt(h));
}
function formatDistance(meters) {
  if (!Number.isFinite(meters)) return "—";
  return meters >= 1000 ? `${(meters / 1000).toFixed(1).replace(".", ",")} км` : `${Math.round(meters / 10) * 10} м`;
}
function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `~${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `~${hours} ч ${rest} мин` : `~${hours} ч`;
}
function routePoints(ids, origin) {
  const points = [];
  if (origin) points.push([origin.lon, origin.lat]);
  for (const id of ids) {
    const place = getPlace(id);
    if (place) points.push([place.lon, place.lat]);
  }
  return points;
}

async function startWalkingRoute() {
  if (state.isBuildingRoute || !state.routeSelection.length) return;
  state.isBuildingRoute = true;
  state.routeError = null;
  state.routeStage = "Определяем стартовую точку…";
  renderRoutePlanner();

  // Freeze the current selection for this calculation. The controls remain
  // disabled until the route is ready, so the preview and result cannot diverge.
  const selectedPlaces = PLACES.filter((place) => state.routeSelection.includes(place.id));
  let origin = null;
  let originUsed = false;
  let originMessage = "";
  const mapCenter = { lon: MAP_DEFAULTS.center[0], lat: MAP_DEFAULTS.center[1] };

  try {
    if (state.useGpsOrigin) {
      try {
        const current = await getCurrentPosition();
        const nearestMeters = Math.min(...selectedPlaces.map((place) => distanceMeters(current, place)));
        if (nearestMeters <= MAX_MOSCOW_START_DISTANCE_METERS) {
          origin = current;
          originUsed = true;
        } else {
          origin = mapCenter;
          originMessage = "Ты сейчас далеко от Москвы — порядок рассчитан от центра города.";
        }
      } catch {
        origin = mapCenter;
        originMessage = "GPS недоступен — маршрут начинается от центра Москвы. Проверь разрешение геопозиции, если нужен старт от себя.";
      }
    } else {
      origin = mapCenter;
      originMessage = "GPS выключен — маршрут начинается от центра Москвы.";
    }

    if (!mapController) throw new Error("Карта ещё загружается. Попробуй немного позже.");

    state.routeStage = "Подбираем кратчайшую последовательность…";
    renderRoutePlanner();
    const optimized = await optimizeWalkingStopOrder(origin, selectedPlaces);
    const orderedIds = optimized.ids;
    if (!orderedIds.length) throw new Error("Не получилось упорядочить выбранные места.");

    state.routeStage = "Строим пешеходный путь по улицам…";
    renderRoutePlanner();
    const points = routePoints(orderedIds, origin);
    let route = { length: 0, duration: 0, source: "" };
    // If the user is already standing at the only selected point, there is no
    // walking line to request. The point still becomes the active destination.
    const alreadyAtOnlyStop = orderedIds.length === 1 && distanceMeters(origin, getPlace(orderedIds[0])) <= 18;
    if (alreadyAtOnlyStop) {
      mapController.clearRoute();
    } else {
      route = await mapController.buildWalkingRoute(points);
    }

    state.walk = {
      ids: orderedIds,
      currentIndex: 0,
      startedAt: new Date().toISOString(),
      length: route.length,
      duration: route.duration,
      source: route.source || "",
      guidance: Array.isArray(route.guidance) ? route.guidance : [],
      snappedWaypoints: Array.isArray(route.snappedWaypoints) ? route.snappedWaypoints : [],
      origin,
      originUsed,
      optimization: optimized.method,
    };
    try { localStorage.setItem(WALK_KEY, JSON.stringify(state.walk)); } catch { /* session can continue */ }
    mapController.setRouteOrder(orderedIds);
    if (originUsed) {
      state.lastLocation = origin;
      mapController.setUserLocation(origin);
    }

    const notices = [];
    if (originMessage) notices.push(originMessage);
    if (optimized.method === "straight-line") {
      notices.push("Матрица пеших времён недоступна: порядок приблизительный, но сама линия построена по улицам.");
    }
    if (notices.length) showToast(notices.join(" "));
    else showToast(`${orderedIds.length} ${pluralStops(orderedIds.length)} · порядок рассчитан по пешеходной сети`);

    // GPS is required for visit verification even when the user chose a fixed route origin.
    startLocationTracking({ quiet: true, toggle: false });
    renderActiveWalk();
  } catch (error) {
    state.routeError = error?.message || "Не удалось построить пеший маршрут. Проверь подключение к интернету и попробуй ещё раз.";
    showToast("Не получилось построить маршрут. Подробности — в панели плана.");
  } finally {
    state.isBuildingRoute = false;
    state.routeStage = "";
    if (!state.walk && state.view === "planner") renderRoutePlanner();
  }
}

function saveWalk() {
  try {
    if (state.walk) localStorage.setItem(WALK_KEY, JSON.stringify(state.walk));
    else localStorage.removeItem(WALK_KEY);
  } catch { /* session remains in memory */ }
}
function updateWalkGpsUi() {
  if (!state.walk || state.view !== "walk") return;
  const place = getPlace(state.walk.ids[state.walk.currentIndex]);
  if (!place) return;

  const distanceLabel = $("[data-walk-distance]");
  if (distanceLabel) {
    distanceLabel.textContent = Number.isFinite(state.distanceToNext)
      ? `До точки по прямой · ${formatDistance(state.distanceToNext)}`
      : state.watchId === null ? "Геолокация выключена" : "Определяем расстояние до остановки…";
  }

  const arrival = getVisitEligibility(state.distanceToNext, state.locationAccuracy, state.locationTimestamp);
  const canMark = state.nearId === place.id && arrival.eligible && state.watchId !== null;
  const hint = $("[data-visit-hint]");
  if (hint) {
    hint.classList.toggle("is-ready", canMark);
    hint.textContent = state.watchId === null
      ? "Включи геолокацию, чтобы подтвердить посещение."
      : arrival.reason === "inaccurate"
        ? "GPS пока неточный. Подожди немного на открытом месте."
        : arrival.reason === "stale"
          ? "Ждём свежую геопозицию…"
          : arrival.reason === "too-far"
            ? `Подойди ближе: подтверждение доступно в радиусе ${VISIT_RADIUS_METERS} м с учётом точности GPS.`
            : arrival.reason === "no-fix"
              ? "Определяем местоположение…"
              : "GPS подтверждает, что ты рядом. Посещение можно отметить.";
  }

  const banner = $("[data-walk-near-banner]");
  if (banner) banner.hidden = !canMark;
  const status = $("[data-walk-status]");
  if (status) status.textContent = canMark ? "Ты рядом" : `Остановка ${state.walk.currentIndex + 1}`;
  const button = $("[data-visit-confirm]");
  if (button) {
    button.disabled = !canMark;
    const label = button.querySelector("[data-visit-label]");
    if (label) label.textContent = canMark ? "Я на месте · отметить"
      : state.watchId === null ? "Нужен GPS"
        : ["no-fix", "stale", "inaccurate"].includes(arrival.reason) ? "Уточняем GPS…" : "Подойди ближе";
  }
}

function renderActiveWalk() {
  if (!state.walk) { renderWalkComplete(); return; }
  state.view = "walk";
  const fitRouteButton = $("#fitRoute");
  if (fitRouteButton) fitRouteButton.hidden = !mapController?.hasRoute();
  sheetScroll.scrollTop = 0;
  state.activeId = state.walk.ids[state.walk.currentIndex] || null;
  $("#recenter").setAttribute("aria-label", state.lastLocation ? "К моему местоположению" : "К следующей остановке");
  refreshPins();
  setSheet(true);
  beginSheetRender(`walk:${state.walk.currentIndex}`);
  const count = state.walk.ids.length;
  const current = state.walk.currentIndex;
  const place = getPlace(state.walk.ids[current]);
  if (!place) { finishWalkingRoute(false); return; }

  const head = el("section", "walk-head");
  head.append(el("span", "eyebrow", "ПЕШКОМ"));
  head.append(el("h2", null, "Следующая точка"));
  sheetScroll.append(head);

  const stats = el("div", "walk-stats");
  for (const [value, label] of [[formatDistance(state.walk.length), "маршрут"], [formatDuration(state.walk.duration), "в пути"]]) {
    const stat = el("div", "walk-stat"); stat.append(el("strong", null, value), el("small", null, label)); stats.append(stat);
  }
  sheetScroll.append(stats);

  const progress = el("div", "walk-progress");
  const progressTop = el("div", "walk-progress__top");
  progressTop.append(el("strong", null, `${current} / ${count}`), el("span", null, "пройдено"));
  const track = el("div", "walk-progress__track");
  const fill = el("div", "walk-progress__fill"); fill.style.width = `${(current / count) * 100}%`; track.append(fill);
  progress.append(progressTop, track); sheetScroll.append(progress);

  const card = el("article", "next-stop");
  const photo = el("div", "next-stop__photo-wrap");
  const photoUrl = photoSource(place);
  if (photoUrl) {
    const img = el("img");
    img.src = photoUrl;
    img.alt = place.photoAlt || place.photoNote || place.name;
    if (place.remotePhoto) img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      img.remove();
      photo.classList.add("next-stop__photo--missing");
      photo.prepend(el("span", "next-stop__photo-fallback", "Фотография недоступна"));
    }, { once: true });
    photo.append(img);
  } else {
    photo.classList.add("next-stop__photo--missing");
    photo.append(el("span", "next-stop__photo-fallback", "Фотография не добавлена"));
  }
  photo.append(el("span", null, place.address));
  const body = el("div", "next-stop__body");
  const walkStatus = el("span", "eyebrow", state.nearId === place.id ? "Ты рядом" : `Остановка ${current + 1}`);
  walkStatus.dataset.walkStatus = "";
  body.append(walkStatus);
  body.append(el("h3", null, place.name));
  body.append(el("p", null, place.walkPrompt || place.what));
  if (place.lookFor) body.append(el("p", "next-stop__look", `Осмотрись: ${place.lookFor}`));
  const distanceNode = el("small", "next-stop__distance");
  distanceNode.dataset.walkDistance = "";
  distanceNode.textContent = Number.isFinite(state.distanceToNext)
    ? `До точки по прямой · ${formatDistance(state.distanceToNext)}`
    : state.watchId === null ? "Геолокация выключена" : "Определяем расстояние до остановки…";
  body.append(distanceNode);
  card.append(photo, body); sheetScroll.append(card);

  appendRouteGuidance(sheetScroll, state.walk.guidance?.[current]);
  appendWaypointPrecisionNotice(sheetScroll, state.walk.snappedWaypoints?.[current + 1], state.walk.source);

  const near = el("div", "near-banner");
  near.dataset.walkNearBanner = "";
  near.hidden = !(state.nearId === place.id && getVisitEligibility(state.distanceToNext, state.locationAccuracy, state.locationTimestamp).eligible && state.watchId !== null);
  near.append(icon("check"), document.createTextNode("Ты рядом"));
  sheetScroll.append(near);

  const stopHead = el("div", "section-heading"); stopHead.append(el("h3", null, "Остановки")); sheetScroll.append(stopHead);
  const list = el("ol", "walk-stop-list");
  state.walk.ids.forEach((id, index) => {
    const stop = getPlace(id);
    const row = el("li", `walk-stop${index < current ? " is-done" : ""}${index === current ? " is-current" : ""}`);
    const rowButton = el("button", "walk-stop__button");
    rowButton.type = "button";
    rowButton.append(
      el("span", "walk-stop__dot", index < current ? "✓" : String(index + 1)),
      el("span", "walk-stop__name", stop.name),
      el("span", "walk-stop__state", index < current ? "Пройдено" : index === current ? "Сейчас" : "Дальше"),
    );
    rowButton.addEventListener("click", () => { mapController?.focus(stop, placeZoomFor(stop)); });
    row.append(rowButton);
    list.append(row);
  });
  sheetScroll.append(list);
  appendRouteAttribution(sheetScroll, state.walk?.source);

  const arrival = getVisitEligibility(state.distanceToNext, state.locationAccuracy, state.locationTimestamp);
  const canMark = state.nearId === place.id && arrival.eligible && state.watchId !== null;
  const arrivalHint = state.watchId === null
    ? "Включи геолокацию, чтобы подтвердить посещение."
    : arrival.reason === "inaccurate"
      ? "GPS пока неточный. Подожди немного на открытом месте."
      : arrival.reason === "stale"
        ? "Ждём свежую геопозицию…"
        : arrival.reason === "too-far"
          ? `Подойди ближе: подтверждение доступно в радиусе ${VISIT_RADIUS_METERS} м с учётом точности GPS.`
          : arrival.reason === "no-fix"
            ? "Определяем местоположение…"
            : "GPS подтверждает, что ты рядом. Посещение можно отметить.";
  const visitHint = el("p", `visit-hint${canMark ? " is-ready" : ""}`, arrivalHint);
  visitHint.dataset.visitHint = "";
  sheetScroll.append(visitHint);

  const actions = el("div", "walk-actions");
  const buttonText = canMark ? "Я на месте · отметить"
    : state.watchId === null ? "Нужен GPS"
      : ["no-fix", "stale", "inaccurate"].includes(arrival.reason) ? "Уточняем GPS…"
        : "Подойди ближе";
  const arrived = el("button", "button button--primary");
  arrived.dataset.visitConfirm = "";
  arrived.type = "button";
  arrived.disabled = !canMark;
  arrived.append(el("span", null, buttonText), icon("check"));
  arrived.querySelector("span").dataset.visitLabel = "";
  arrived.addEventListener("click", markCurrentStop);
  const close = el("button", "button button--light", "Завершить прогулку"); close.type = "button"; close.addEventListener("click", () => finishWalkingRoute(true));
  actions.append(arrived, close); sheetScroll.append(actions);
}

async function markCurrentStop() {
  if (!state.walk) return;
  const id = state.walk.ids[state.walk.currentIndex];
  const place = getPlace(id);
  if (!place) return;

  // Always revalidate on click; a stale or inaccurate fix must never write progress.
  const arrival = getVisitEligibility(state.distanceToNext, state.locationAccuracy, state.locationTimestamp);
  if (state.watchId === null || state.nearId !== id || !arrival.eligible) {
    if (state.watchId === null) {
      showToast("Для подтверждения посещения включи геолокацию кнопкой GPS на карте.");
    } else if (arrival.reason === "inaccurate") {
      showToast("GPS пока неточный. Подожди немного на открытом месте.");
    } else if (arrival.reason === "stale" || arrival.reason === "no-fix") {
      showToast("Ждём свежую геопозицию. Попробуй ещё раз через несколько секунд.");
    } else {
      showToast(`Подойди ближе к месту: нужно быть примерно в ${VISIT_RADIUS_METERS} м от точки.`);
    }
    return;
  }

  const previous = state.progress.get(id) || { id, attempts: 0, correct: false };
  const record = { ...previous, id, visited: true, visitedAt: new Date().toISOString() };
  state.progress.set(id, record);
  state.visited.add(id);
  await saveProgress(record);
  state.walk.currentIndex += 1;
  const nextPlace = getPlace(state.walk.ids[state.walk.currentIndex]);
  if (nextPlace && state.lastLocation) {
    state.distanceToNext = distanceMeters(state.lastLocation, nextPlace);
    const nextArrival = getVisitEligibility(state.distanceToNext, state.locationAccuracy, state.locationTimestamp);
    state.nearId = nextArrival.eligible ? nextPlace.id : null;
    state.visitEligibilityReason = nextArrival.reason;
  } else {
    state.distanceToNext = null;
    state.nearId = null;
    state.visitEligibilityReason = "no-fix";
  }
  saveWalk();
  refreshPins();
  if (navigator.vibrate) navigator.vibrate([12, 30, 12]);
  if (state.walk.currentIndex >= state.walk.ids.length) {
    const summary = { count: state.walk.ids.length, startedAt: state.walk.startedAt, finishedAt: new Date().toISOString(), length: state.walk.length, duration: state.walk.duration };
    state.lastWalkSummary = summary;
    await writeMeta("lastWalk", summary);
    state.walk = null;
    saveWalk();
    stopLocationTracking({ silent: true });
    mapController?.clearRoute();
    mapController?.setRouteOrder([]);
    renderWalkComplete();
  } else {
    const next = getPlace(state.walk.ids[state.walk.currentIndex]);
    mapController?.focus(next, placeZoomFor(next));
    showToast(`Отлично! Следующая остановка — ${next.name}`);
    renderActiveWalk();
  }
}
function renderWalkComplete() {
  state.view = "complete";
  const fitRouteButton = $("#fitRoute");
  if (fitRouteButton) fitRouteButton.hidden = true;
  sheetScroll.scrollTop = 0;
  state.activeId = null;
  refreshPins();
  setSheet(true);
  beginSheetRender("complete");
  const summary = state.lastWalkSummary || { count: state.visited.size, length: null, duration: null };
  const card = el("section", "walk-complete");
  card.append(el("div", "walk-complete__star", "П"));
  card.append(el("span", "eyebrow eyebrow--light", "Прогулка завершена"));
  card.append(el("h2", null, state.userName ? `${state.userName}, ты прошёл по следам Пушкина` : "Ты прошёл по следам Пушкина"));
  card.append(el("p", null, `Отмечено остановок: ${summary.count}. Город стал чуточку ближе.`));
  sheetScroll.append(card);
  const stats = el("div", "walk-stats");
  for (const [value, label] of [[String(summary.count), "мест"], [formatDistance(summary.length), "путь"], [formatDuration(summary.duration), "в пути"]]) {
    const stat = el("div", "walk-stat"); stat.append(el("strong", null, value), el("small", null, label)); stats.append(stat);
  }
  sheetScroll.append(stats);
  const again = el("button", "button button--primary", "Спланировать новую прогулку"); again.type = "button"; again.addEventListener("click", showRoutePlanner); sheetScroll.append(again);
  const places = el("button", "route-reset", "Вернуться ко всем местам"); places.type = "button"; places.addEventListener("click", renderList); sheetScroll.append(places);
}
function finishWalkingRoute(showMessage) {
  state.walk = null;
  saveWalk();
  state.nearId = null;
  state.distanceToNext = null;
  stopLocationTracking({ silent: true });
  mapController?.clearRoute();
  mapController?.setRouteOrder([]);
  if (showMessage) showToast("Прогулка завершена. Прогресс сохранён.");
  renderList();
  setSheet(true);
}

/* Quiz */
function openQuiz(place) {
  const item = QUIZ[place.id]; if (!item || quiz.classList.contains("on")) return;
  state.currentQuiz = place;
  state.lastFocus = document.activeElement;
  quiz.querySelector(".crumb").textContent = `МИНИ-ТЕСТ · ${place.name}`;
  quiz.querySelector(".q").textContent = item.q;
  const hint = quiz.querySelector(".quiz-hint");
  const hintToggle = quiz.querySelector(".quiz-hint-toggle");
  hint.textContent = item.hint || "Сопоставь факты из истории места и подумай, что именно подтверждают источники.";
  hint.hidden = true;
  hintToggle.hidden = false;
  hintToggle.textContent = "Открыть подсказку";
  hintToggle.setAttribute("aria-expanded", "false");
  const options = quiz.querySelector(".opts"); options.replaceChildren();
  quiz.querySelector(".fact").classList.remove("on"); quiz.querySelector(".fact").replaceChildren();
  quiz.querySelector(".next").hidden = true;
  item.a.forEach((answerText, index) => {
    const button = el("button", "opt"); button.type = "button";
    button.append(el("span", "l", "АБВГ"[index]), el("span", null, answerText));
    button.addEventListener("click", () => answerQuiz(button, index, item)); options.append(button);
  });
  quiz.classList.add("on"); quiz.querySelector(".close").focus();
}
async function answerQuiz(selectedButton, selectedIndex, item) {
  if (selectedButton.disabled || !state.currentQuiz) return;
  const place = state.currentQuiz;
  const options = [...quiz.querySelectorAll(".opt")]; options.forEach((button) => { button.disabled = true; });
  const correct = selectedIndex === item.right;
  const previous = state.progress.get(place.id) || { id: place.id, attempts: 0, correct: false };
  const record = { ...previous, id: place.id, attempts: (previous.attempts || 0) + 1, lastAnswer: selectedIndex, lastAttemptAt: new Date().toISOString(), correct: Boolean(previous.correct || correct) };
  if (correct) {
    selectedButton.classList.add("ok"); state.streak += 1;
    record.completedAt = record.completedAt || new Date().toISOString(); record.answer = selectedIndex;
    state.done.add(place.id);
  } else {
    selectedButton.classList.add("no"); options[item.right].classList.add("ok"); state.streak = 0;
  }
  state.progress.set(place.id, record); await saveProgress(record);
  const fact = quiz.querySelector(".fact");
  const reason = item.why?.[selectedIndex] || item.fact;
  fact.replaceChildren(
    el("b", null, correct ? "Верно. " : `Не совсем. Правильный ответ: ${item.a[item.right]}. `),
    document.createTextNode(reason || "Сверь ответ с источником и историей места.")
  );
  if (item.fact) fact.append(el("p", "quiz-fact-extra", item.fact));
  const sourceUrl = item.sourceUrl || place.sourceUrl;
  if (sourceUrl) {
    const source = el("a", "quiz-source", `Проверить по источнику: ${item.sourceLabel || place.sourceLabel || "исторический материал"}`);
    source.href = sourceUrl;
    source.target = "_blank";
    source.rel = "noopener noreferrer";
    fact.append(source);
  }
  if (correct && state.streak > 1) fact.append(el("small", "quiz-streak", `Серия правильных ответов: ${state.streak}.`));
  fact.classList.add("on");
  quiz.querySelector(".next").hidden = false;
  quiz.querySelector(".next").textContent = correct ? "Вернуться к месту" : "Понятно";
  quiz.querySelector(".next").focus();
  refreshPins(); renderGlobalProgress();
  if (navigator.vibrate) navigator.vibrate(correct ? [12, 35, 12] : 24);
}

function closeQuiz() {
  if (!quiz.classList.contains("on")) return;
  quiz.classList.remove("on");
  const place = state.currentQuiz; state.currentQuiz = null;
  if (place) showPlace(place.id);
  else if (state.lastFocus?.isConnected) state.lastFocus.focus();
}

/* Search */
function normalizeSearch(value) { return value.toLocaleLowerCase("ru-RU").replace(/ё/g, "е").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim(); }
function renderSearchResults(query = "") {
  searchResults.replaceChildren();
  const term = normalizeSearch(query);
  const matches = PLACES.filter((place) => normalizeSearch([place.name, place.address, place.years, place.tag, place.teaser, place.what, place.story, place.factNote].join(" ")).includes(term));
  if (!matches.length) { searchResults.append(el("p", "search-empty", "Ничего не нашлось. Попробуй другое название или адрес.")); return; }
  if (!term) searchResults.append(el("p", "search-hint", "Название или адрес"));
  matches.forEach((place) => {
    const button = el("button", "search-result"); button.type = "button";
    button.append(el("span", "search-result__number", placeIsDone(place) ? "✓" : String(orderOf(place.id))));
    const content = el("span", "search-result__content"); content.append(el("strong", null, place.name), el("small", null, `${place.address} · ${place.years}`));
    button.append(content, el("span", "search-result__arrow", "›"));
    button.addEventListener("click", () => { closeSearch(); selectPlace(place.id); });
    searchResults.append(button);
  });
}
function openSearch() {
  if (!searchOverlay.hidden) return;
  searchOverlay.hidden = false; searchOverlay.setAttribute("aria-hidden", "false");
  renderSearchResults(searchInput.value); searchInput.focus();
}
function closeSearch() {
  if (searchOverlay.hidden) return;
  searchOverlay.hidden = true; searchOverlay.setAttribute("aria-hidden", "true");
  $("#searchBtn").focus();
}

/* Geolocation: starts during a user-requested walk, or from the map GPS control. */
function stopLocationTracking({ silent = false } = {}) {
  if (state.watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(state.watchId);
  state.watchId = null; state.nearId = null; state.distanceToNext = null;
  state.lastLocation = null; state.locationAccuracy = null; state.locationTimestamp = null;
  state.visitEligibilityReason = "no-fix";
  mapController?.setUserLocation(null);
  const distanceLabel = document.querySelector(".next-stop__distance");
  if (distanceLabel) distanceLabel.textContent = "Геолокация выключена";
  nearbyButton.classList.remove("is-active"); nearbyButton.setAttribute("aria-pressed", "false");
  refreshPins();
  updateWalkGpsUi();
  if (!silent) showToast("Геолокация выключена.");
}
function startLocationTracking({ quiet = false, toggle = true } = {}) {
  if (!navigator.geolocation) { showToast("Этот браузер не поддерживает геолокацию."); return; }
  if (state.watchId !== null && toggle) { stopLocationTracking(); return; }
  if (!window.isSecureContext) { showToast("Для GPS нужен HTTPS или localhost. На локальном IP карта работает, но геолокация может быть недоступна."); return; }
  if (state.watchId !== null) return;
  nearbyButton.classList.add("is-active"); nearbyButton.setAttribute("aria-pressed", "true");
  if (!quiet) showToast("Определяем местоположение… Разреши доступ к геопозиции.");
  state.watchId = navigator.geolocation.watchPosition((position) => {
    const here = { lat: position.coords.latitude, lon: position.coords.longitude };
    const accuracy = Number(position.coords.accuracy);
    const timestamp = Number(position.timestamp);
    const firstFix = state.lastLocation === null;
    state.lastLocation = here;
    state.locationAccuracy = accuracy;
    state.locationTimestamp = timestamp;
    mapController?.setUserLocation(here);
    // GPS updates only the location marker and visit state; they never move the
    // camera or rebuild the sheet, preserving the user's map and scroll context.
    if (firstFix && !quiet) announce("Местоположение найдено");
    const target = state.walk ? getPlace(state.walk.ids[state.walk.currentIndex]) : null;
    let nearest = null; let nearestDistance = Infinity;
    for (const place of (target ? [target] : PLACES)) {
      const distance = distanceMeters(here, place);
      if (distance < nearestDistance) { nearest = place; nearestDistance = distance; }
    }
    state.distanceToNext = target ? nearestDistance : null;
    const distanceLabel = document.querySelector(".next-stop__distance");
    if (distanceLabel && target) distanceLabel.textContent = `До точки по прямой · ${formatDistance(nearestDistance)}`;
    const arrival = getVisitEligibility(nearestDistance, accuracy, timestamp);
    const nextNearId = arrival.eligible ? nearest?.id || null : null;
    state.visitEligibilityReason = arrival.reason;
    const changed = nextNearId !== state.nearId;
    state.nearId = nextNearId; refreshPins();
    if (changed && nearest && nextNearId && locationNoticeFor !== nearest.id) {
      locationNoticeFor = nearest.id;
      showToast(`Ты рядом: ${nearest.name}. Открой прогулку, чтобы отметить остановку.`);
      if (navigator.vibrate) navigator.vibrate(20);
    }
    if (state.view === "walk" && state.walk) updateWalkGpsUi();
    if (!nextNearId) locationNoticeFor = null;
  }, (error) => {
    state.watchId = null;
    state.distanceToNext = null;
    state.lastLocation = null;
    state.locationAccuracy = null;
    state.locationTimestamp = null;
    state.visitEligibilityReason = "no-fix";
    state.nearId = null;
    mapController?.setUserLocation(null);
    nearbyButton.classList.remove("is-active"); nearbyButton.setAttribute("aria-pressed", "false");
    const message = error.code === error.PERMISSION_DENIED ? "Доступ к геопозиции запрещён. Включи его в настройках браузера." : error.code === error.POSITION_UNAVAILABLE ? "Не удалось определить местоположение." : "Геолокация не ответила. Попробуй ещё раз.";
    showToast(message);
    if (state.view === "walk" && state.walk) updateWalkGpsUi();
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
}

/* Initialize Yandex Maps and restore an in-progress walking session. */
async function initializeMap() {
  const status = $("#mapStatus"); const title = $("#mapStatusTitle"); const message = $("#mapStatusMessage"); const retry = $("#retryMap");
  retry.disabled = true; status.hidden = false; status.classList.add("is-loading");
  title.textContent = "Загружаем карту"; message.textContent = "Отмечаем места Пушкина…";
  try {
    if (mapController) mapController.destroy();
    mapController = null;
    mapController = await createYandexMap($("#mapCanvas"), { onSelect: (place) => { selectPlace(place.id); } });
    if (state.lastLocation) mapController.setUserLocation(state.lastLocation);
    if (state.walk) {
      const ids = state.walk.ids.slice(state.walk.currentIndex);
      const previousStop = state.walk.currentIndex > 0 ? getPlace(state.walk.ids[state.walk.currentIndex - 1]) : null;
      const origin = state.lastLocation || (previousStop ? { lat: previousStop.lat, lon: previousStop.lon } : state.walk.origin) || null;
      const points = routePoints(ids, origin);
      const alreadyAtOnlyStop = ids.length === 1 && origin && distanceMeters(origin, getPlace(ids[0])) <= 18;
      if (points.length >= 2 && !alreadyAtOnlyStop) {
        const route = await mapController.buildWalkingRoute(points);
        if (route.length) state.walk.length = route.length;
        if (route.duration) state.walk.duration = route.duration;
        if (route.source) state.walk.source = route.source;
        const completedGuidance = Array.from({ length: state.walk.currentIndex }, (_, index) => state.walk.guidance?.[index] || []);
        state.walk.guidance = [...completedGuidance, ...(Array.isArray(route.guidance) ? route.guidance : [])];
        const completedWaypoints = Array.from({ length: state.walk.currentIndex }, (_, index) => state.walk.snappedWaypoints?.[index] || null);
        state.walk.snappedWaypoints = [...completedWaypoints, ...(Array.isArray(route.snappedWaypoints) ? route.snappedWaypoints : [])];
        mapController.setRouteOrder(state.walk.ids);
        saveWalk();
      }
      startLocationTracking({ quiet: true, toggle: false });
      renderActiveWalk();
    } else if (state.activeId) {
      const place = getPlace(state.activeId); if (place) mapController.focus(place);
    }
    status.hidden = true; status.classList.remove("is-loading");
    refreshPins(); updateMapMargins();
  } catch (error) {
    status.hidden = false; status.classList.remove("is-loading"); retry.disabled = false;
    if (error?.code === "YANDEX_KEY_MISSING") {
      title.textContent = "Добавь ключ Яндекс Карт";
      message.textContent = "Открой config.js и вставь ключ в YANDEX_MAPS_API_KEY. После сохранения нажми «Повторить».";
    } else {
      title.textContent = "Не удалось открыть карту";
      message.textContent = `${error?.message || "Проверь интернет и настройки ключа."} Для ключа должен быть разрешён адрес этого сайта.`;
    }
  }
}

/* Continuous bottom-sheet drag: no detents, the user chooses any height.
   A downward swipe at the very top of the content is handed to the sheet. */
function bindSheetGestures() {
  const grip = $("#grip");
  grip.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    const height = sheet.getBoundingClientRect().height;
    const minVisible = sheetMinimumHeight();
    const visible = Math.max(minVisible, Math.min(height, sheetVisibleHeight ?? Math.min(height, sheetPeekHeight())));
    sheetDrag = { pointerId: event.pointerId, startY: event.clientY, startVisible: visible, height, minVisible, moved: false };
    try { grip.setPointerCapture(event.pointerId); } catch { /* capture is optional */ }
  });
  grip.addEventListener("pointermove", (event) => {
    if (!sheetDrag || event.pointerId !== sheetDrag.pointerId) return;
    const drag = sheetDrag;
    const delta = event.clientY - drag.startY;
    if (Math.abs(delta) > 3) drag.moved = true;
    if (!drag.moved) return;
    const visible = Math.max(drag.minVisible, Math.min(drag.height, drag.startVisible - delta));
    applySheetVisibleHeight(visible, { animate: false });
  });
  const finishGrip = (event) => {
    if (!sheetDrag || (event.pointerId !== undefined && event.pointerId !== sheetDrag.pointerId)) return;
    const moved = sheetDrag.moved;
    sheetDrag = null;
    sheet.classList.remove("is-dragging");
    if (moved) {
      suppressGripClick = true;
      window.setTimeout(() => { suppressGripClick = false; }, 220);
    }
    scheduleMapMargins();
  };
  grip.addEventListener("pointerup", finishGrip);
  grip.addEventListener("pointercancel", finishGrip);
  grip.addEventListener("lostpointercapture", finishGrip);

  // At the very top of the list, a downward finger movement cannot scroll the
  // content any further. Claim that gesture immediately (before the browser
  // starts overscroll), then move the sheet only after a deliberate threshold.
  // This makes the list and sheet mutually exclusive gesture owners.
  sheetScroll.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1 || sheetScroll.scrollTop > 1) {
      sheetContentDrag = null;
      return;
    }
    const touch = event.touches[0];
    const height = sheet.getBoundingClientRect().height;
    const minVisible = sheetMinimumHeight();
    const visible = Math.max(minVisible, Math.min(height, sheetVisibleHeight ?? Math.min(height, sheetPeekHeight())));
    sheetContentDrag = {
      identifier: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      startScrollTop: sheetScroll.scrollTop,
      startVisible: visible,
      height,
      minVisible,
      claimed: false,
      active: false,
    };
  }, { passive: true });

  sheetScroll.addEventListener("touchmove", (event) => {
    const drag = sheetContentDrag;
    if (!drag || event.touches.length !== 1) return;
    const touch = [...event.touches].find((item) => item.identifier === drag.identifier);
    if (!touch) return;
    const deltaY = touch.clientY - drag.startY;
    const gesture = {
      startX: drag.startX, startY: drag.startY,
      currentX: touch.clientX, currentY: touch.clientY,
      scrollTop: drag.startScrollTop,
    };

    if (!drag.claimed) {
      if (!shouldCaptureDownwardSheetGesture(gesture)) return;
      // Do not drag if the browser has already taken ownership of this move.
      // In that rare case, native scrolling wins and the panel stays still.
      if (!event.cancelable) return;
      event.preventDefault();
      if (!event.defaultPrevented) return;
      drag.claimed = true;
    } else if (event.cancelable) {
      event.preventDefault();
    }

    if (!drag.active) {
      if (!isDownwardSheetSwipe(gesture)) return;
      drag.active = true;
      sheet.classList.add("is-dragging");
    }
    const visible = Math.max(drag.minVisible, Math.min(drag.height, drag.startVisible - deltaY));
    applySheetVisibleHeight(visible, { animate: false });
  }, { passive: false });

  const finishContentDrag = () => {
    if (!sheetContentDrag) return;
    const moved = sheetContentDrag.active;
    sheetContentDrag = null;
    if (moved) {
      sheet.classList.remove("is-dragging");
      scheduleMapMargins();
    }
  };
  sheetScroll.addEventListener("touchend", finishContentDrag, { passive: true });
  sheetScroll.addEventListener("touchcancel", finishContentDrag, { passive: true });
}

async function boot() {
  sheet = $("#sheet"); sheetScroll = $("#sheetScroll"); quiz = $("#quiz");
  nearbyButton = $("#nearby"); searchOverlay = $("#searchOverlay");
  searchInput = $("#searchInput"); searchResults = $("#searchResults");
  const [records, introDone, oldName, lastWalk] = await Promise.all([
    readAllProgress(), readMeta("introDone"), readMeta("name"), readMeta("lastWalk"),
  ]);
  updateProgressState(records);
  if (typeof oldName === "string" && oldName.trim()) state.userName = oldName.trim().slice(0, 24);
  if (!state.walk && lastWalk) state.lastWalkSummary = lastWalk;
  if (introDone || state.userName) $("#hello").classList.add("off");

  $("#helloForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const enteredName = ($("#nameInput")?.value || "").trim().slice(0, 24);
    state.userName = enteredName;
    await Promise.all([
      writeMeta("introDone", true),
      enteredName ? writeMeta("name", enteredName) : Promise.resolve(),
    ]);
    renderGlobalProgress();
    $("#hello").classList.add("off");
    setSheet(true);
  });
  $("#brandHome").addEventListener("click", () => { if (state.walk) renderActiveWalk(); else { renderList(); setSheet(false); } });
  $("#routeBtn").addEventListener("click", showRoutePlanner);
  $("#searchBtn").addEventListener("click", openSearch);
  $("#searchClose").addEventListener("click", closeSearch);
  $("#recenter").addEventListener("click", (event) => {
    const button = event.currentTarget;
    if (state.walk) {
      const target = state.lastLocation || getPlace(state.walk.ids[state.walk.currentIndex]);
      if (target) mapController?.focus(target, state.lastLocation ? 16 : MAP_DEFAULTS.placeZoom);
      button.setAttribute("aria-label", state.lastLocation ? "К моему местоположению" : "К следующей остановке");
    } else {
      mapController?.recenter();
      button.setAttribute("aria-label", "Вернуться к центру Москвы");
    }
  });
  nearbyButton.addEventListener("click", () => {
    startLocationTracking();
    if (state.view === "walk" && state.walk) updateWalkGpsUi();
  });
  searchInput.addEventListener("input", () => renderSearchResults(searchInput.value));
  searchOverlay.addEventListener("click", (event) => { if (event.target === searchOverlay) closeSearch(); });
  quiz.querySelector(".close").addEventListener("click", closeQuiz);
  quiz.querySelector(".next").addEventListener("click", closeQuiz);
  quiz.querySelector(".quiz-hint-toggle").addEventListener("click", () => {
    const hint = quiz.querySelector(".quiz-hint");
    const show = hint.hidden;
    hint.hidden = !show;
    quiz.querySelector(".quiz-hint-toggle").textContent = show ? "Скрыть подсказку" : "Открыть подсказку";
    quiz.querySelector(".quiz-hint-toggle").setAttribute("aria-expanded", String(show));
  });
  $("#retryMap").addEventListener("click", initializeMap);
  $("#grip").addEventListener("click", (event) => {
    if (suppressGripClick) { event.preventDefault(); return; }
    const height = sheet.getBoundingClientRect().height;
    const min = sheetMinimumHeight();
    const current = sheetVisibleHeight ?? Math.min(height, sheetPeekHeight());
    applySheetVisibleHeight(current >= height - 48 ? min : height);
  });
  $("#fitRoute").addEventListener("click", () => {
    if (!mapController?.fitRoute()) showToast("Сначала построй маршрут прогулки.");
  });
  bindSheetGestures();
  sheet.addEventListener("transitionend", (event) => { if (event.target === sheet && event.propertyName === "transform") updateMapMargins(); });
  window.addEventListener("resize", handleSheetViewportResize);
  window.visualViewport?.addEventListener("resize", handleSheetViewportResize);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (quiz.classList.contains("on")) closeQuiz(); else if (!searchOverlay.hidden) closeSearch();
    }
  });

  renderList();
  if (state.walk) renderActiveWalk(); else setSheet(false);
  requestAnimationFrame(() => handleSheetViewportResize());
  void initializeMap();

  if (navigator.serviceWorker && window.isSecureContext) {
    navigator.serviceWorker.register("sw.js").catch(() => showToast("Офлайн-кэш не удалось включить."));
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
else boot();
