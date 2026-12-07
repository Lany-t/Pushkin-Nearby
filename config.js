// Единственная настройка, которую нужно заполнить перед запуском.
// Получи ключ для «JavaScript API» в кабинете разработчика Яндекса.
// Для JS API 3.0 у ключа должно быть включено ограничение по HTTP Referer.
export const YANDEX_MAPS_API_KEY = "da6ae01d-9cbf-4f5a-898e-00b67be30f28";

export const MAP_DEFAULTS = Object.freeze({
  center: [37.6176, 55.7558], // [долгота, широта] — центр Москвы
  zoom: 11.2,
  placeZoom: 15.2,
  estateZoom: 14.5,
});
