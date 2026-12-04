import { store } from './storage.js';

const view = document.querySelector('#view');
const nav = document.querySelectorAll('nav a');
const practiceMusic = document.querySelector('#practice-music');
const concerns = {
  thoughts: 'Мысли крутятся по кругу',
  day: 'Трудно переключиться после дня',
  breathing: 'Спокойное дыхание',
};
const eveningSteps = [
  ['Заметь', 'Устройся удобно. Отметь про себя, что занимает внимание прямо сейчас. Можно сказать себе: «Сейчас я замечаю эту мысль». Можно просто заметить её и идти дальше.'],
  ['Переключись', 'Выбери что-то спокойное рядом: мягкость одеяла, ощущение опоры или тихий звук. Побудь с этим ощущением столько, сколько захочешь.'],
  ['Оставь до завтра', 'Если мысль возвращается, попробуй назвать её одним словом и отложить до завтра. Ещё раз обрати внимание на выбранное ощущение и заверши паузу, когда будешь готов.'],
];
const breathingSteps = [
  ['Устройся удобно', 'Сядь или ляг так, чтобы было удобно. Расслабь плечи и начни с нескольких обычных вдохов и выдохов.'],
  ['Спокойное дыхание', 'Дыши мягко, в привычном для тебя ритме. Можно мысленно считать на вдохе и выдохе, если это удобно. Дыши свободно, без задержек и усилий. При дискомфорте или головокружении остановись и вернись к обычному дыханию.'],
  ['Заверши в своём темпе', 'Обрати внимание на то, как ты себя сейчас чувствуешь. Когда будешь готов, заверши упражнение.'],
];
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const percentFormat = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 0 });

let page;
let revision = 0;
let phase = 'choose';
let step = 0;
let run;
let startAttempt;
let saving = false;

document.querySelector('#storage-label').textContent = store.label;

function show(html, focus = true, busy = false) {
  view.innerHTML = html;
  view.setAttribute('aria-busy', String(busy));
  if (focus) view.querySelector('h1')?.focus();
}

function heading(title, className = 'flow-title') {
  return `<h1 class="${className}" tabindex="-1">${title}</h1>`;
}

function error(message, form) {
  const alert = form.querySelector('[role="alert"]');
  alert.textContent = message;
  alert.hidden = false;
}

function choice(name, value, label) {
  return `<label class="choice"><input type="radio" name="${name}" value="${value}"><span>${label}</span></label>`;
}

function updateMusicButton() {
  const button = view.querySelector('#music-toggle');
  if (button) button.textContent = practiceMusic.paused ? 'Включить музыку' : 'Поставить музыку на паузу';
}

async function toggleMusic() {
  const status = view.querySelector('#music-status');
  status.textContent = '';
  if (!practiceMusic.paused) {
    practiceMusic.pause();
    return;
  }
  if (practiceMusic.error) practiceMusic.load();
  try {
    await practiceMusic.play();
  } catch (error) {
    if (error.name === 'AbortError') return;
    const currentStatus = view.querySelector('#music-status');
    if (currentStatus) currentStatus.textContent = 'Музыка не загрузилась. Можно повторить попытку.';
  }
  updateMusicButton();
}

function stopMusic() {
  practiceMusic.pause();
  if (practiceMusic.currentTime > 0) practiceMusic.currentTime = 0;
}

async function save(form, submit, failure) {
  if (saving) return;
  saving = true;
  const controls = [...form.elements];
  const submitButton = form.querySelector('button[type="submit"]');
  const originalText = submitButton.textContent;
  controls.filter(control => control !== submitButton).forEach(control => { control.disabled = true; });
  submitButton.setAttribute('aria-disabled', 'true');
  submitButton.textContent = 'Сохраняем…';
  form.querySelector('[role="alert"]').hidden = true;
  let saved = false;
  try {
    await submit();
    saved = true;
  } catch {
    const currentForm = view.querySelector('form');
    if (currentForm?.id === form.id) error(failure, currentForm);
  } finally {
    saving = false;
    controls.filter(control => control !== submitButton).forEach(control => { control.disabled = false; });
    submitButton.removeAttribute('aria-disabled');
    submitButton.textContent = originalText;
    if (saved && page === 'practice') renderPractice();
  }
}

function renderChoose(focus) {
  show(`<div class="start-layout">
    <section class="intro">
      <div class="orb" aria-hidden="true"></div>
      ${heading('Вечерняя пауза', '')}
      <p>Короткие практики перед сном для тех вечеров, когда трудно переключиться.</p>
    </section>
    <section class="panel start-panel" aria-labelledby="choose-title">
      <p class="eyebrow">2–3 минуты · в своём темпе</p>
      <h2 id="choose-title">Что тебе сейчас нужно?</h2>
      <form id="start-form">
        <fieldset><legend>Выбери один вариант</legend><div class="choices">
          ${Object.entries(concerns).map(([value, label]) => choice('concern', value, label)).join('')}
        </div></fieldset>
        <button type="submit" class="button primary">Начать практику</button>
        <p class="error" role="alert" hidden></p>
      </form>
    </section>
  </div>`, focus);
  const form = view.querySelector('form');
  if (startAttempt) form.elements.concern.value = startAttempt.concern;
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (saving) return;
    const concern = new FormData(form).get('concern');
    if (!Object.hasOwn(concerns, concern)) {
      error('Выбери вариант, чтобы начать практику.', form);
      form.querySelector('input').focus();
      return;
    }
    if (startAttempt?.concern !== concern) startAttempt = { id: crypto.randomUUID(), concern };
    save(form, async () => {
      run = await store.start(startAttempt.id, concern);
      startAttempt = undefined;
      step = 0;
      phase = run.completed_at ? 'saved' : 'step';
    }, 'Не удалось начать практику. Попробуй ещё раз.');
  });
}

function renderStep(focus) {
  const steps = run.concern === 'breathing' ? breathingSteps : eveningSteps;
  const [title, instruction] = steps[step];
  const text = step === 0 && run.concern === 'day'
    ? 'Устройся удобно. Выбери один момент прошедшего дня, к которому сейчас возвращается внимание. Заметь его и дай себе немного времени переключиться.'
    : instruction;
  const progress = steps.map((_, index) => `<span class="${index <= step ? 'done' : ''}"></span>`).join('');
  show(`<section class="panel narrow">
    <p class="eyebrow">Шаг ${step + 1} из ${steps.length}</p>
    ${heading(title)}
    <div class="steps" aria-hidden="true">${progress}</div>
    <p class="instruction">${text}</p>
    <div class="music-control">
      <button type="button" id="music-toggle" class="button secondary">Включить музыку</button>
      <span id="music-status" role="status" class="muted"></span>
    </div>
    <div class="actions">
      <button type="button" id="next-step" class="button primary">${step + 1 === steps.length ? 'Перейти к оценке' : 'Дальше'}</button>
      ${step > 0 ? '<button type="button" id="previous-step" class="button secondary">Назад</button>' : ''}
    </div>
  </section>`, focus);
  updateMusicButton();
  view.querySelector('#music-toggle').addEventListener('click', toggleMusic);
  view.querySelector('#next-step').addEventListener('click', () => {
    if (step + 1 === steps.length) phase = 'rating';
    else step++;
    renderPractice();
  });
  view.querySelector('#previous-step')?.addEventListener('click', () => {
    step--;
    renderPractice();
  });
}

function renderRating(focus) {
  show(`<section class="panel narrow">
    ${heading('Как прошла пауза?')}
    <form id="finish-form">
      <fieldset><legend>Практика была полезна?</legend><div class="choices">
        ${choice('helpful', 'yes', 'Да')}${choice('helpful', 'no', 'Нет')}${choice('helpful', 'skip', 'Пропустить оценку')}
      </div></fieldset>
      <button type="submit" class="button primary">Сохранить результат</button>
      <p class="error" role="alert" hidden></p>
    </form>
  </section>`, focus);
  const form = view.querySelector('form');
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (saving) return;
    const answer = new FormData(form).get('helpful');
    if (!['yes', 'no', 'skip'].includes(answer)) {
      error('Выбери ответ или пропусти оценку.', form);
      form.querySelector('input').focus();
      return;
    }
    save(form, async () => {
      run = await store.finish(run.id, answer === 'skip' ? null : answer === 'yes');
      phase = 'saved';
    }, 'Не удалось сохранить результат. Выбранный ответ остался на экране. Попробуй ещё раз.');
  });
}

function renderPractice(focus = true) {
  if (phase !== 'step') stopMusic();
  switch (phase) {
    case 'step': return renderStep(focus);
    case 'rating': return renderRating(focus);
    case 'saved':
      show(`<section class="panel narrow">
        ${heading('Результат сохранён')}
        <p class="muted">Запись можно открыть в истории практик.</p>
        <div class="actions">
          <a href="#history" class="button primary">Открыть историю</a>
          <button type="button" id="start-over" class="button secondary">Новая практика</button>
        </div>
      </section>`, focus);
      view.querySelector('#start-over').addEventListener('click', () => {
        phase = 'choose';
        renderPractice();
      });
      break;
    default: renderChoose(focus);
  }
}

function historyContent(runs) {
  if (!runs.length) return '<p class="muted">Здесь появятся записи после первой практики.</p><div class="actions"><a class="button primary" href="#practice">Выбрать практику</a></div>';
  return `<ul class="history-list">${runs.map(entry => {
    const started = new Date(entry.started_at);
    const status = entry.completed_at ? 'Завершена' : 'Начата';
    const rating = entry.helpful === null ? '' : ` · ${entry.helpful ? 'Была полезна' : 'Не была полезна'}`;
    return `<li><div><strong>${concerns[entry.concern] ?? 'Вечерняя пауза'}</strong>
      <time datetime="${started.toISOString()}">${dateFormat.format(started)}</time></div>
      <span class="data-tag">${status}${rating} · учебная запись</span></li>`;
  }).join('')}</ul>`;
}

function ratio(numerator, denominator) {
  return denominator ? percentFormat.format(numerator / denominator) : '—';
}

function metricsContent(counts) {
  const started = Number(counts.started);
  const completed = Number(counts.completed);
  const rated = Number(counts.rated);
  const helpful = Number(counts.helpful);
  return `<p class="muted">${store.metricSource}. Показатели описывают прохождение сценария.</p>
    <section class="metric-grid" aria-label="Показатели сценария">
      <article class="panel"><h2>Начатые практики</h2><p class="metric-value">${started}</p><p class="muted">Число событий <code>practice_started</code>.</p></article>
      <article class="panel"><h2>Доля завершённых</h2><p class="metric-value">${ratio(completed, started)}</p><p class="muted">Завершено ${completed} из ${started}.</p></article>
      <article class="panel"><h2>Доля ответов «Да»</h2><p class="metric-value">${ratio(helpful, rated)}</p><p class="muted">«Да» — ${helpful} из ${rated} оценок.</p></article>
    </section>
    <section class="panel" aria-labelledby="events-title"><h2 id="events-title">Исходные события</h2>
      <div class="table-wrap" tabindex="0" aria-label="Таблица событий"><table>
        <thead><tr><th scope="col">Событие</th><th scope="col">Когда записывается</th><th scope="col">Кол-во</th></tr></thead>
        <tbody>
          <tr><td><code>practice_started</code></td><td>Практика начата</td><td>${started}</td></tr>
          <tr><td><code>practice_completed</code></td><td>Результат сохранён</td><td>${completed}</td></tr>
          <tr><td><code>helpfulness_recorded</code></td><td>Сохранена оценка «Да» или «Нет»</td><td>${rated}</td></tr>
        </tbody>
      </table></div>
    </section>`;
}

async function navigate(focus = true) {
  const route = location.hash.slice(1);
  page = ['history', 'metrics'].includes(route) ? route : 'practice';
  const request = ++revision;
  nav.forEach(link => {
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (page === 'practice') return renderPractice(focus);
  stopMusic();
  const history = page === 'history';
  const title = history ? 'История практик' : 'Метрики сценария';
  const header = `<div class="subheading">${heading(title)}</div>`;
  show(`${header}<p role="status" class="muted">Загружаем записи…</p>`, focus, true);
  try {
    const data = await (history ? store.history() : store.metrics());
    if (request !== revision) return;
    const content = history ? `<section class="panel">${historyContent(data)}</section>` : metricsContent(data);
    show(`${header}${content}`, document.activeElement === view.querySelector('h1'));
  } catch {
    if (request !== revision) return;
    show(`${header}<p role="alert" class="error">Не удалось загрузить записи.</p>
      <div class="actions"><button type="button" class="button secondary">Повторить</button></div>`, false);
    view.querySelector('button').addEventListener('click', () => navigate());
  }
}

for (const event of ['play', 'pause', 'ended']) practiceMusic.addEventListener(event, updateMusicButton);
window.addEventListener('pagehide', stopMusic);
window.addEventListener('hashchange', () => navigate());
navigate(false);
