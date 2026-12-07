import { loadYandexMapsApi } from "./map.js";

const $ = (selector) => document.querySelector(selector);
const button = $("#runTest");
let testMap = null;

function setState(id, value) { $(id).textContent = value; }
function showStatus(message, kind = "") {
  const status = $("#status");
  status.className = `status ${kind}`.trim();
  status.textContent = message;
}

$("#origin").textContent = location.origin;

async function runTest() {
  button.disabled = true;
  showStatus("Проверяем config.js и подключаем API…");
  const report = {
    page: location.href,
    origin: location.origin,
    apiUrl: "https://api-maps.yandex.ru/v3/",
    config: "",
    keyDetected: false,
    ymaps3Ready: false,
    mapCreated: false,
    errorCode: "",
    error: "",
    hint: "",
  };
  setState("#configState", "проверяем");
  setState("#keyState", "проверяем");
  setState("#apiState", "загружаем");
  $("#diagnostics").textContent = "Проверка выполняется…";
  if (testMap) { testMap.destroy(); testMap = null; }
  $("#testMap").replaceChildren();

  try {
    const config = await import(`./config.js?diagnostic=${Date.now()}`);
    report.config = "config.js прочитан";
    report.keyDetected = Boolean(String(config.YANDEX_MAPS_API_KEY || "").trim());
    setState("#configState", "доступен");
    setState("#keyState", report.keyDetected ? "найден (значение скрыто)" : "пустой");

    const ymaps3 = await loadYandexMapsApi();
    report.ymaps3Ready = true;
    setState("#apiState", "ymaps3.ready выполнен");

    if (typeof ymaps3.YMap !== "function" || typeof ymaps3.YMapDefaultSchemeLayer !== "function") {
      throw Object.assign(new Error("API загрузился, но YMap или YMapDefaultSchemeLayer отсутствует."), { code: "YANDEX_COMPONENT_MISSING" });
    }

    testMap = new ymaps3.YMap($("#testMap"), {
      location: { center: [37.6176, 55.7558], zoom: 11 },
      mode: "auto",
      behaviors: ["drag", "scrollZoom", "dblClick", "pinchZoom"],
    });
    testMap.addChild(new ymaps3.YMapDefaultSchemeLayer());
    report.mapCreated = true;
    report.hint = "API загружен, ymaps3.ready выполнен, объект YMap создан и слой схемы добавлен.";
    showStatus("Успех: API подключился и тестовая карта создана. Значит, ключ и базовая загрузка работают.", "ok");
  } catch (error) {
    report.errorCode = error?.code || "UNCLASSIFIED_ERROR";
    report.error = error?.message || String(error);
    report.hint = report.errorCode === "YANDEX_SCRIPT_LOAD"
      ? "Скрипт API не скачался: проверь сеть/VPN, блокировщик рекламы, антивирус и доступность api-maps.yandex.ru."
      : report.errorCode === "YANDEX_KEY_MISSING"
        ? "В config.js пустой YANDEX_MAPS_API_KEY. Проверь, что редактируешь config.js именно из папки, с которой запущен этот сервер."
        : report.errorCode === "YANDEX_READY_TIMEOUT" || report.errorCode === "YANDEX_READY_FAILED"
          ? "Скрипт API начал загружаться, но не завершил инициализацию. Проверь ошибки в Console и ограничения ключа на localhost."
          : "Смотри код и текст ошибки; они помогут определить точный этап сбоя.";
    setState("#apiState", "ошибка");
    showStatus(`${report.errorCode}: ${report.error}`, "bad");
  } finally {
    $("#diagnostics").textContent = JSON.stringify(report, null, 2);
    button.disabled = false;
  }
}

button.addEventListener("click", runTest);
runTest();
