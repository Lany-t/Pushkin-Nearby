import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PLACES } from "../data.js";
import { QUIZ } from "../quiz.js";

const root = resolve(new URL("..", import.meta.url).pathname);
const photoRoot = resolve(root, "assets/photos");
assert.equal(PLACES.length, 9, "В путеводителе должно быть ровно девять мест.");
assert.equal(new Set(PLACES.map((place) => place.id)).size, PLACES.length, "ID мест должны быть уникальными.");
assert.deepEqual(Object.keys(QUIZ).sort(), PLACES.map((place) => place.id).sort(), "У каждого места должен быть ровно один мини-тест.");

const required = ["name", "address", "years", "tag", "teaser", "what", "story", "lookFor", "miniTask", "walkPrompt", "quote", "from", "photoNote", "sourceUrl", "sourceLabel"];
for (const place of PLACES) {
  for (const field of required) {
    assert.ok(typeof place[field] === "string" && place[field].trim(), `${place.id}: поле ${field} должно быть заполнено.`);
  }
  assert.ok(place.story.length >= 1050 && place.story.length <= 1700, `${place.id}: рассказ должен содержать несколько содержательных абзацев.`);
  assert.ok(place.story.split(/\n\s*\n/).filter(Boolean).length >= 3, `${place.id}: история должна иметь связное развитие, а не один абзац.`);
  assert.ok(place.teaser.length <= 100, `${place.id}: тизер слишком длинный для карточки.`);
  assert.ok(place.miniTask.length <= 330, `${place.id}: наблюдение для прогулки должно быть компактным.`);
  assert.ok(new URL(place.sourceUrl).protocol === "https:", `${place.id}: основной источник должен использовать HTTPS.`);
  assert.ok(Array.isArray(place.sourceLinks) && place.sourceLinks.length >= 2, `${place.id}: добавь дополнительные проверяемые источники.`);
  for (const source of place.sourceLinks) {
    assert.ok(source.label && source.label.trim(), `${place.id}: дополнительный источник должен иметь подпись.`);
    assert.equal(new URL(source.url).protocol, "https:", `${place.id}: дополнительный источник должен использовать HTTPS.`);
  }
  if (place.quoteSourceUrl) {
    assert.equal(new URL(place.quoteSourceUrl).protocol, "https:", `${place.id}: источник цитаты должен использовать HTTPS.`);
    assert.ok(place.quoteSourceLabel, `${place.id}: у источника цитаты должна быть подпись.`);
  }
  assert.ok(place.photo || place.remotePhoto, `${place.id}: используй реальную фотографию или оставь честную заглушку.`);
  assert.ok(place.photoKind !== "illustration", `${place.id}: в путеводителе не должно быть нарисованных иллюстраций.`);
  if (place.photo) {
    assert.ok(!place.photo.toLowerCase().endsWith(".svg"), `${place.id}: SVG-заглушки и самодельные иллюстрации запрещены.`);
    assert.ok(existsSync(resolve(photoRoot, place.photo)), `${place.id}: не найден локальный снимок ${place.photo}.`);
  }
  if (place.remotePhoto) {
    assert.equal(new URL(place.remotePhoto).protocol, "https:", `${place.id}: внешняя фотография должна использовать HTTPS.`);
    assert.match(new URL(place.remotePhoto).hostname, /wikimedia\.org$/, `${place.id}: внешние изображения должны быть с проверяемого фотохранилища Wikimedia.`);
    assert.ok(place.photoCredit && /CC BY/i.test(place.photoCredit), `${place.id}: для внешнего фото обязательны автор и лицензия.`);
    assert.ok(place.photoSourceUrl?.startsWith("https://commons.wikimedia.org/wiki/File:"), `${place.id}: нужна ссылка на страницу оригинала и лицензии.`);
  }
  if (place.photo2) assert.ok(existsSync(resolve(photoRoot, place.photo2)), `${place.id}: нет второго реального изображения ${place.photo2}.`);
  assert.ok(place.quoteContext, `${place.id}: контекст цитаты должен объяснять связь с местом или отсутствие прямой связи.`);
}

const photoFiles = readdirSync(photoRoot);
assert.equal(photoFiles.filter((name) => name.toLowerCase().endsWith(".svg")).length, 0, "Каталог фотографий не должен содержать прежних нарисованных SVG.");

for (const [id, item] of Object.entries(QUIZ)) {
  assert.ok(PLACES.some((place) => place.id === id), `${id}: вопрос относится к неизвестному месту.`);
  assert.ok(item.q && item.fact && item.hint, `${id}: нужны вопрос, подсказка и развёрнутое объяснение.`);
  assert.match(item.q, /Ты |ты |Посетитель|В черновике|В черновом|На фотографии|В сцене|Как аккуратно/, `${id}: вопрос должен содержать сценарий или задачу интерпретации.`);
  assert.equal(item.a.length, 4, `${id}: должно быть четыре варианта ответа.`);
  assert.equal(new Set(item.a).size, 4, `${id}: варианты ответа не должны повторяться.`);
  assert.ok(Number.isInteger(item.right) && item.right >= 0 && item.right < item.a.length, `${id}: неверный индекс правильного ответа.`);
  assert.equal(item.why.length, item.a.length, `${id}: каждый вариант должен иметь собственное объяснение.`);
  assert.ok(item.why.every((reason) => typeof reason === "string" && reason.length >= 35), `${id}: объяснения не должны быть пустыми или формальными.`);
  assert.equal(new URL(item.sourceUrl).protocol, "https:", `${id}: тест должен вести к проверяемому источнику.`);
  assert.ok(item.sourceLabel, `${id}: источник теста должен иметь понятную подпись.`);
}

const allText = PLACES.map((place) => [place.years, place.what, place.story, place.factNote, place.quote, place.from].join(" ")).join(" ").toLowerCase();
assert.doesNotMatch(allText, /прожили[^.]*полгода|снимал[^.]*полгода[^.]*прожили|именно с этой сцены начинается трагедия/, "Удалены прежние исторические упрощения.");
assert.match(PLACES.find((place) => place.id === "arbat-53").story, /2 000 рублей/);
assert.match(PLACES.find((place) => place.id === "arbat-53").story, /мальчишник/);
assert.match(PLACES.find((place) => place.id === "voznesenie").story, /трапезной/);
assert.match(PLACES.find((place) => place.id === "prechistenka-12").factNote, /прямых свидетельств/);
assert.match(PLACES.find((place) => place.id === "monument-1880").story, /всенародный сбор/);
assert.match(PLACES.find((place) => place.id === "elokhovo").what, /запись № 73/);
assert.match(PLACES.find((place) => place.id === "haritonevsky-21").story, /по другую сторону переулка/);
assert.match(PLACES.find((place) => place.id === "basmannaya-36").story, /«Опасный сосед»/);
assert.match(PLACES.find((place) => place.id === "novodevichy").story, /Нет ли луку/);
assert.match(PLACES.find((place) => place.id === "novodevichy").story, /ребёнка/);
assert.match(PLACES.find((place) => place.id === "ostafyevo").story, /усадебная традиция/);
assert.match(PLACES.find((place) => place.id === "ostafyevo").story, /чёрный суконный жилет/);
assert.match(PLACES.find((place) => place.id === "haritonevsky-21").story, /средний жёлтый дом/);
assert.match(PLACES.find((place) => place.id === "basmannaya-36").story, /Василий Львович/);
assert.equal(PLACES.find((place) => place.id === "voznesenie").quote, "Я женат — и счастлив.");
assert.equal(PLACES.find((place) => place.id === "prechistenka-12").quoteSourceUrl, "https://rvb.ru/pushkin/01text/04onegin/01onegin/0836-07.htm");

const appSource = readFileSync(resolve(root, "app.js"), "utf8");
assert.match(appSource, /function photoSource\(place\)/);
assert.match(appSource, /place\.remotePhoto/);
assert.match(appSource, /detail-photo__credit/);
assert.match(appSource, /quiz-hint-toggle/);
assert.match(appSource, /quiz-source/);
assert.match(appSource, /Проверить себя/);
assert.match(appSource, /МИНИ-ТЕСТ/);
assert.match(appSource, /Дополнительно:/);
assert.match(appSource, /noopener noreferrer/);
const index = readFileSync(resolve(root, "index.html"), "utf8");
assert.match(index, /class="quiz-hint-toggle"/);
assert.match(index, /class="quiz-hint" hidden/);
const css = readFileSync(resolve(root, "style.css"), "utf8");
assert.match(css, /detail-story__body/);
assert.match(css, /quiz-hint/);
assert.match(css, /detail-photo__credit/);
const sw = readFileSync(resolve(root, "sw.js"), "utf8");
assert.match(sw, /v29-routing-guidance-fixes/);
assert.doesNotMatch(sw, /\.svg/);

console.log(`Editorial content test passed: ${PLACES.length} developed place stories, ${Object.keys(QUIZ).length} scenario-based quizzes, real photos, credits, primary sources and no generated SVG illustrations.`);
