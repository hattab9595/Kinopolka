'use strict';

// Только фильмы с открытой лицензией или в общественном достоянии.
// id — идентификатор на archive.org. Перед добавлением проверяйте права.
const FREE_FILMS = [
  { id: 'BigBuckBunny_124', title: 'Big Buck Bunny', year: 2008, license: 'CC BY 3.0 · Blender Foundation',
    overview: 'Добродушный кролик-великан придумывает, как проучить трёх лесных хулиганов.' },
  { id: 'Sintel', title: 'Синтел', year: 2010, license: 'CC BY 3.0 · Blender Foundation',
    overview: 'Девушка по имени Синтел отправляется в долгий путь на поиски дракончика, с которым подружилась.' },
  { id: 'Night.Of.The.Living.Dead_1080p', title: 'Ночь живых мертвецов', year: 1968, license: 'Общественное достояние (США)',
    overview: 'Несколько человек укрываются в сельском доме от оживших мертвецов. Фильм Джорджа Ромеро.' },
  { id: 'his_girl_friday', title: 'Его девушка Пятница', year: 1940, license: 'Общественное достояние (США)',
    overview: 'Редактор газеты пытается удержать бывшую жену, свою лучшую журналистку, от нового замужества. Комедия Говарда Хоукса.' },
];

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const VIEWS = {
  trending: { path: '/trending/all/week' },
  movies: { path: '/movie/now_playing', type: 'movie', regional: true },
  series: { path: '/tv/on_the_air', type: 'tv' },
};

const $ = (selector) => document.querySelector(selector);

const store = {
  get(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : JSON.parse(value);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* хранилище недоступно */ }
  },
};

// Всё из внешних API вставляется как текст и атрибуты, без innerHTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

/* ---------- TMDB ---------- */

async function tmdb(path, params = {}) {
  const key = store.get('tmdbKey', '');
  const url = new URL(API + path);
  const query = { language: 'ru-RU', ...params };
  const options = {};
  // Длинный токен v4 передаётся в заголовке, короткий ключ v3 — в адресе.
  if (key.startsWith('eyJ')) options.headers = { Authorization: `Bearer ${key}` };
  else query.api_key = key;
  url.search = new URLSearchParams(query);

  let response;
  try { response = await fetch(url, options); }
  catch { throw new Error('Не удалось связаться с TMDB. Проверьте соединение.'); }
  if (response.status === 401) throw new Error('TMDB не принял ключ. Проверьте его в настройках.');
  if (!response.ok) throw new Error(`TMDB ответил ошибкой ${response.status}.`);
  return response.json();
}

function normalize(raw, fallbackType) {
  const type = raw.media_type || fallbackType;
  if (type !== 'movie' && type !== 'tv') return null;
  return {
    type,
    id: raw.id,
    title: raw.title || raw.name || 'Без названия',
    year: (raw.release_date || raw.first_air_date || '').slice(0, 4),
    score: raw.vote_count ? raw.vote_average.toFixed(1) : '',
    poster: raw.poster_path ? `${IMG}w342${raw.poster_path}` : '',
    overview: raw.overview || '',
  };
}

/* ---------- Каталог ---------- */

const state = { view: 'trending', query: '', page: 1, request: 0 };

function setStatus(text, action) {
  const status = $('#status');
  status.hidden = !text;
  status.textContent = text || '';
  if (action) status.append(' ', action);
}

function card({ title, meta, poster, onclick }) {
  return el('button', { type: 'button', class: 'card', onclick },
    poster ? el('img', { src: poster, alt: '', loading: 'lazy' }) : el('div', { class: 'noposter' }, 'Нет постера'),
    el('strong', {}, title),
    el('span', {}, meta));
}

function tmdbCard(item) {
  const mine = store.get('ratings', {})[`${item.type}:${item.id}`];
  const meta = [item.year, item.score && `★ ${item.score}`, mine && `моя: ${mine}`].filter(Boolean).join(' · ');
  const node = card({ ...item, meta, onclick: () => openDetails(item) });
  node.dataset.key = `${item.type}:${item.id}`;
  return node;
}

function freeCard(film) {
  return card({
    title: film.title,
    meta: `${film.year} · смотреть`,
    poster: `https://archive.org/services/img/${encodeURIComponent(film.id)}`,
    onclick: () => openFree(film),
  });
}

async function render({ append = false } = {}) {
  const request = ++state.request;
  const grid = $('#grid');
  if (!append) { grid.replaceChildren(); state.page = 1; }
  $('#more').hidden = true;
  $('#filesPanel').hidden = Boolean(state.query) || state.view !== 'files';
  document.querySelectorAll('#tabs button').forEach((button) => {
    button.classList.toggle('active', !state.query && button.dataset.view === state.view);
  });
  setStatus('');

  if (!state.query && state.view === 'files') return;
  if (!state.query && state.view === 'free') {
    grid.append(...FREE_FILMS.map(freeCard));
    return;
  }
  if (!store.get('tmdbKey', '')) {
    setStatus('Для каталога нужен бесплатный ключ TMDB. «Свободное кино» и «Мои файлы» работают без него.',
      el('button', { type: 'button', onclick: openSettings }, 'Ввести ключ'));
    return;
  }

  setStatus('Загрузка…');
  const view = VIEWS[state.view] || VIEWS.trending;
  const params = { page: state.page };
  if (state.query) params.query = state.query;
  else if (view.regional) params.region = store.get('region', 'RU');

  try {
    const data = await tmdb(state.query ? '/search/multi' : view.path, params);
    if (request !== state.request) return; // пришёл устаревший ответ
    const items = data.results.map((raw) => normalize(raw, state.query ? null : view.type)).filter(Boolean);
    grid.append(...items.map(tmdbCard));
    setStatus(grid.children.length ? '' : 'Ничего не найдено.');
    $('#more').hidden = data.page >= data.total_pages;
  } catch (error) {
    if (request !== state.request) return;
    setStatus(error.message);
    // При ошибке подгрузки оставляем кнопку, чтобы повторить.
    if (append) { state.page -= 1; $('#more').hidden = false; }
  }
}

/* ---------- Карточка фильма ---------- */

let detailsRequest = 0;

function showDetails(...nodes) {
  $('#detailsBody').replaceChildren(...nodes);
  if (!$('#details').open) $('#details').showModal();
}

async function openDetails(item) {
  const request = ++detailsRequest;
  showDetails(el('p', {}, 'Загрузка…'));
  try {
    const data = await tmdb(`/${item.type}/${item.id}`, {
      append_to_response: 'videos,watch/providers',
      include_video_language: 'ru,en,null',
    });
    // Если русского описания нет, берём английское.
    if (!data.overview) data.overview = (await tmdb(`/${item.type}/${item.id}`, { language: 'en-US' })).overview;
    if (request !== detailsRequest) return;
    showDetails(...detailsNodes(item, data));
  } catch (error) {
    if (request === detailsRequest) showDetails(el('p', {}, error.message));
  }
}

function detailsNodes(item, data) {
  const genres = (data.genres || []).map((genre) => genre.name).join(', ');
  const length = item.type === 'movie'
    ? data.runtime && `${data.runtime} мин`
    : data.number_of_seasons && `сезонов: ${data.number_of_seasons}`;
  const score = data.vote_count ? `★ ${data.vote_average.toFixed(1)} из 10 (голосов: ${data.vote_count})` : 'Оценок пока нет';

  return [
    el('h2', {}, `${item.title}${item.year ? ` (${item.year})` : ''}`),
    item.poster && el('img', { class: 'poster', src: item.poster, alt: '' }),
    el('p', { class: 'muted' }, [genres, length].filter(Boolean).join(' · ')),
    el('p', {}, score),
    el('p', {}, data.overview || 'Описания нет.'),
    ratingControl(item),
    trailerBlock(data.videos?.results || []),
    providersBlock(data['watch/providers']?.results?.[store.get('region', 'RU')]),
  ];
}

function ratingControl(item) {
  const key = `${item.type}:${item.id}`;
  const select = el('select', {}, el('option', { value: '' }, 'нет'),
    ...Array.from({ length: 10 }, (_, i) => el('option', { value: i + 1 }, String(i + 1))));
  select.value = store.get('ratings', {})[key] || '';
  select.addEventListener('change', () => {
    const ratings = store.get('ratings', {});
    if (select.value) ratings[key] = Number(select.value);
    else delete ratings[key];
    store.set('ratings', ratings);
    // Обновляем только эту карточку, чтобы не сбросить подгруженные страницы.
    document.querySelector(`.card[data-key="${key}"]`)?.replaceWith(tmdbCard(item));
  });
  return el('label', { class: 'block' }, 'Моя оценка ', select);
}

function trailerBlock(videos) {
  const candidates = videos.filter((v) => v.site === 'YouTube' && ['Trailer', 'Teaser'].includes(v.type)
    && /^[\w-]{6,20}$/.test(v.key));
  const rank = (v) => (v.iso_639_1 === 'ru' ? 0 : 2) + (v.type === 'Trailer' ? 0 : 1);
  const video = candidates.sort((a, b) => rank(a) - rank(b))[0];
  if (!video) return null;
  const block = el('div', { class: 'block' });
  block.append(el('button', {
    type: 'button',
    class: 'primary',
    onclick: () => block.replaceChildren(el('iframe', {
      src: `https://www.youtube-nocookie.com/embed/${video.key}?autoplay=1`,
      title: 'Трейлер',
      allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture',
      allowfullscreen: true,
      referrerpolicy: 'strict-origin-when-cross-origin',
    })),
  }, 'Смотреть трейлер'));
  return block;
}

function providersBlock(offers) {
  const block = el('div', { class: 'block' }, el('h2', {}, 'Где посмотреть'));
  const groups = [['flatrate', 'По подписке'], ['free', 'Бесплатно'], ['ads', 'С рекламой'], ['rent', 'Аренда'], ['buy', 'Покупка']];
  for (const [field, label] of groups) {
    if (!offers?.[field]?.length) continue;
    block.append(el('p', { class: 'muted' }, label), el('ul', { class: 'providers' },
      ...offers[field].map((provider) => el('li', {},
        provider.logo_path && el('img', { src: `${IMG}w92${provider.logo_path}`, alt: '' }),
        provider.provider_name))));
  }
  if (block.children.length === 1) block.append(el('p', {}, 'Для вашего региона данных нет.'));
  else if (offers.link?.startsWith('https://')) {
    block.append(el('a', { href: offers.link, target: '_blank', rel: 'noopener' }, 'Открыть варианты просмотра'));
  }
  block.append(el('p', { class: 'muted' }, 'Источник: JustWatch'));
  return block;
}

/* ---------- Свободное кино ---------- */

// Подходящие для браузера файлы, лучшие для потока — первыми.
function playableFiles(files) {
  const order = ['h.264 IA', 'h.264', 'MPEG4', '512Kb MPEG4', 'WebM', 'Ogg Video'];
  const rank = (file) => {
    const index = order.indexOf(file.format);
    return index === -1 ? order.length : index;
  };
  return files
    .filter((file) => /\.(mp4|m4v|webm|ogv)$/i.test(file.name) && file.private !== 'true')
    .sort((a, b) => rank(a) - rank(b));
}

function fileUrl(id, name) {
  return `https://archive.org/download/${encodeURIComponent(id)}/${name.split('/').map(encodeURIComponent).join('/')}`;
}

async function openFree(film) {
  const request = ++detailsRequest;
  const playArea = el('p', {}, 'Ищем видеофайлы…');
  showDetails(
    el('h2', {}, `${film.title} (${film.year})`),
    el('p', {}, film.overview),
    el('p', { class: 'muted' }, film.license),
    playArea,
    el('p', {}, el('a', { href: `https://archive.org/details/${encodeURIComponent(film.id)}`, target: '_blank', rel: 'noopener' }, 'Страница в Internet Archive')));

  try {
    const response = await fetch(`https://archive.org/metadata/${encodeURIComponent(film.id)}`);
    if (!response.ok) throw new Error();
    const files = playableFiles((await response.json()).files || []);
    if (request !== detailsRequest) return;
    if (!files.length) { playArea.textContent = 'Подходящих видеофайлов не найдено.'; return; }
    const sources = files.map((file) => ({
      url: fileUrl(film.id, file.name),
      label: `${file.format || 'видео'}${file.size ? `, ${Math.round(file.size / 1048576)} МБ` : ''}`,
    }));
    playArea.replaceChildren(el('button', {
      type: 'button',
      class: 'primary',
      onclick: () => { $('#details').close(); play({ title: film.title, key: `ia:${film.id}`, sources }); },
    }, 'Смотреть'));
  } catch {
    if (request === detailsRequest) playArea.textContent = 'Не удалось получить список файлов. Откройте страницу архива.';
  }
}

/* ---------- Плеер ---------- */

const video = $('#video');
let currentKey = null;
let resumeAt = 0;
let localUrl = null;
let subtitleUrl = null;
let lastSaved = 0;

function savePosition() {
  if (!currentKey || !video.currentTime) return;
  const positions = store.get('positions', {});
  // Досмотренное начинаем сначала.
  if (video.duration && video.currentTime > video.duration - 30) delete positions[currentKey];
  else positions[currentKey] = Math.floor(video.currentTime);
  store.set('positions', positions);
}

function load(url, time) {
  resumeAt = time;
  $('#playerError').hidden = true;
  video.src = url;
  video.playbackRate = Number($('#speed').value);
  video.defaultPlaybackRate = video.playbackRate;
  video.play().catch(() => { /* автозапуск запрещён — есть кнопка в плеере */ });
}

function clearSubtitles() {
  video.querySelectorAll('track').forEach((track) => track.remove());
  if (subtitleUrl) URL.revokeObjectURL(subtitleUrl);
  subtitleUrl = null;
  $('#subs').value = '';
}

function releaseLocalUrl() {
  if (localUrl) URL.revokeObjectURL(localUrl);
  localUrl = null;
}

function play({ title, key, sources }) {
  savePosition();
  clearSubtitles();
  if (sources[0].url !== localUrl) releaseLocalUrl();
  currentKey = key;
  $('#player').hidden = false;
  $('#playerTitle').textContent = title;
  $('#quality').replaceChildren(...sources.map((source) => el('option', { value: source.url }, source.label)));
  $('#qualityLabel').hidden = sources.length < 2;
  load(sources[0].url, store.get('positions', {})[key] || 0);
  $('#player').scrollIntoView({ behavior: 'smooth' });
}

function closePlayer() {
  savePosition();
  currentKey = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  clearSubtitles();
  releaseLocalUrl();
  $('#player').hidden = true;
}

function playLocal(file) {
  savePosition();
  releaseLocalUrl();
  localUrl = URL.createObjectURL(file);
  play({ title: file.name, key: `file:${file.name}:${file.size}`, sources: [{ url: localUrl, label: file.name }] });
}

function toVtt(text) {
  if (text.startsWith('WEBVTT')) return text;
  return `WEBVTT\n\n${text.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2')}`;
}

function decodeText(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('windows-1251').decode(buffer); } // частая кодировка русских .srt
}

video.addEventListener('loadedmetadata', () => {
  if (resumeAt > 10 && resumeAt < video.duration - 30) video.currentTime = resumeAt;
});
video.addEventListener('timeupdate', () => {
  if (Date.now() - lastSaved > 5000) { savePosition(); lastSaved = Date.now(); }
});
video.addEventListener('pause', savePosition);
video.addEventListener('error', () => {
  if (!video.getAttribute('src')) return;
  $('#playerError').textContent = 'Браузер не смог воспроизвести файл. Попробуйте другой вариант или формат MP4/WebM.';
  $('#playerError').hidden = false;
});
window.addEventListener('pagehide', savePosition);

$('#quality').addEventListener('change', (event) => load(event.target.value, video.currentTime || resumeAt));
$('#speed').addEventListener('change', (event) => {
  video.playbackRate = Number(event.target.value);
  video.defaultPlaybackRate = video.playbackRate;
});
$('#closePlayer').addEventListener('click', closePlayer);

$('#subs').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const text = decodeText(await file.arrayBuffer());
  clearSubtitles();
  subtitleUrl = URL.createObjectURL(new Blob([toVtt(text)], { type: 'text/vtt' }));
  const track = el('track', { kind: 'subtitles', label: file.name, src: subtitleUrl, default: true });
  video.append(track);
  track.track.mode = 'showing';
});

$('#files').addEventListener('change', (event) => {
  const files = [...event.target.files];
  if (!files.length) return;
  $('#playlist').replaceChildren(...files.map((file) =>
    el('li', {}, el('button', { type: 'button', onclick: () => playLocal(file) }, file.name))));
  playLocal(files[0]);
});

/* ---------- Навигация и настройки ---------- */

function openSettings() {
  $('#apiKey').value = store.get('tmdbKey', '');
  $('#region').value = store.get('region', 'RU');
  $('#settings').returnValue = '';
  $('#settings').showModal();
}

$('#openSettings').addEventListener('click', openSettings);
$('#settings').addEventListener('close', () => {
  if ($('#settings').returnValue !== 'save') return;
  store.set('tmdbKey', $('#apiKey').value.trim());
  store.set('region', $('#region').value);
  render();
});

$('#details .close').addEventListener('click', () => $('#details').close());
$('#details').addEventListener('close', () => {
  detailsRequest += 1;
  $('#detailsBody').replaceChildren(); // останавливает трейлер
});

$('#tabs').addEventListener('click', (event) => {
  const view = event.target.dataset.view;
  if (!view) return;
  state.view = view;
  state.query = '';
  $('#search').value = '';
  render();
});

$('#searchForm').addEventListener('submit', (event) => {
  event.preventDefault();
  state.query = $('#search').value.trim();
  render();
});

$('#more').addEventListener('click', () => {
  state.page += 1;
  render({ append: true });
});

render();
