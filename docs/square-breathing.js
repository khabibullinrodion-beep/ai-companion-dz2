const phases = [
  { label: 'Вдох', from: [0, 0], to: [100, 0], tone: 523.25 },
  { label: 'Пауза', from: [100, 0], to: [100, 100], tone: 440 },
  { label: 'Выдох', from: [100, 100], to: [0, 100], tone: 392 },
  { label: 'Пауза', from: [0, 100], to: [0, 0], tone: 440 },
];
const phaseMs = 4000;

export const squareMarkup = `
  <section class="panel narrow square-practice">
    <h1 class="flow-title" tabindex="-1">Дыхание по квадрату</h1>
    <p class="muted">Вдох, пауза, выдох и пауза. Каждая фаза длится 4 секунды. Если появится дискомфорт, заверши упражнение и вернись к обычному дыханию.</p>
    <div class="square-track">
      <span class="square-dot" aria-hidden="true"></span>
      <div class="square-prompt">
        <span id="square-phase" role="status">Готовы?</span>
        <span class="square-count" aria-hidden="true">4</span>
        <span class="muted">секунд</span>
      </div>
    </div>
    <div class="square-sound">
      <label for="square-sound">Подсказки</label>
      <select id="square-sound">
        <option value="tone">Мягкий сигнал</option>
        <option value="voice" hidden>Сигнал и голос</option>
        <option value="off">Без звука</option>
      </select>
      <p id="square-audio-status" class="muted" role="status"></p>
    </div>
    <div class="actions">
      <button type="button" id="square-toggle" class="button primary">Начать упражнение</button>
      <button type="button" id="square-end" class="button secondary">Завершить</button>
    </div>
  </section>`;

export function mountSquareBreathing(view, onFinish) {
  const dot = view.querySelector('.square-dot');
  const label = view.querySelector('#square-phase');
  const count = view.querySelector('.square-count');
  const toggle = view.querySelector('#square-toggle');
  const sound = view.querySelector('#square-sound');
  const status = view.querySelector('#square-audio-status');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const speech = window.speechSynthesis;
  let voice;
  let speaking = false;
  let audio;
  let oscillator;
  let elapsed = 0;
  let startedAt = null;
  let frame;
  let activePhase = -1;
  let disposed = false;

  function updateVoices() {
    voice = speech?.getVoices().find(item => item.localService && /^ru(?:-|$)/i.test(item.lang));
    sound.options[1].hidden = !voice;
    if (!voice && sound.value === 'voice') sound.value = 'tone';
  }

  function stopSound() {
    if (oscillator) {
      oscillator.stop();
      oscillator = undefined;
    }
    if (speaking) {
      speech.cancel();
      speaking = false;
    }
  }

  function cue(phase) {
    if (sound.value === 'off') return;
    if (audio?.state === 'running') {
      const note = audio.createOscillator();
      const gain = audio.createGain();
      const now = audio.currentTime;
      note.type = 'sine';
      note.frequency.setValueAtTime(phase.tone, now);
      gain.gain.setValueAtTime(.001, now);
      gain.gain.exponentialRampToValueAtTime(.13, now + .08);
      gain.gain.exponentialRampToValueAtTime(.001, now + .48);
      note.connect(gain).connect(audio.destination);
      note.onended = () => {
        note.disconnect();
        gain.disconnect();
        if (oscillator === note) oscillator = undefined;
      };
      oscillator = note;
      note.start(now);
      note.stop(now + .5);
    }
    if (sound.value === 'voice' && voice) {
      const prompt = new SpeechSynthesisUtterance(phase.label);
      prompt.voice = voice;
      prompt.lang = voice.lang;
      prompt.rate = .9;
      speaking = true;
      speech.speak(prompt);
    }
  }

  function paint(time, announce) {
    const index = Math.floor(time / phaseMs) % phases.length;
    const phase = phases[index];
    const within = time % phaseMs;
    const fraction = reduceMotion.matches ? 0 : within / phaseMs;
    const [x, y] = phase.from.map((coordinate, axis) => coordinate + (phase.to[axis] - coordinate) * fraction);
    dot.style.left = `${x}%`;
    dot.style.top = `${y}%`;
    const remaining = String(Math.ceil((phaseMs - within) / 1000));
    if (count.textContent !== remaining) count.textContent = remaining;
    if (announce && index !== activePhase) {
      activePhase = index;
      label.textContent = phase.label;
      stopSound();
      cue(phase);
    }
  }

  function tick(now) {
    if (startedAt === null || disposed) return;
    paint(elapsed + Math.max(0, now - startedAt), true);
    frame = requestAnimationFrame(tick);
  }

  function pause() {
    if (startedAt === null) return;
    elapsed += performance.now() - startedAt;
    startedAt = null;
    cancelAnimationFrame(frame);
    stopSound();
    paint(elapsed, false);
    label.textContent = `Приостановлено · ${phases[Math.floor(elapsed / phaseMs) % phases.length].label.toLowerCase()}`;
    toggle.textContent = 'Продолжить';
  }

  async function enableAudio() {
    if (sound.value === 'off') return;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      audio ??= new Audio();
      await audio.resume();
    } catch {
      if (!disposed) status.textContent = 'Звуковой сигнал недоступен в этом браузере. Ориентируйся на экран.';
    }
  }

  toggle.addEventListener('click', async () => {
    if (startedAt !== null) {
      pause();
      return;
    }
    const audioReady = enableAudio();
    // Start on the same user interaction that unlocks sound.
    startedAt = performance.now();
    const sessionStart = startedAt;
    toggle.textContent = 'Пауза';
    await Promise.race([audioReady, new Promise(resolve => setTimeout(resolve, 200))]);
    if (disposed || startedAt !== sessionStart) return;
    startedAt = performance.now();
    label.textContent = phases[Math.floor(elapsed / phaseMs) % phases.length].label;
    tick(startedAt);
  });

  sound.addEventListener('change', () => {
    stopSound();
    status.textContent = '';
    void enableAudio();
  });
  view.querySelector('#square-end').addEventListener('click', onFinish);
  const pauseWhenHidden = () => { if (document.hidden) pause(); };
  document.addEventListener('visibilitychange', pauseWhenHidden);
  window.addEventListener('pagehide', pause);
  speech?.addEventListener('voiceschanged', updateVoices);
  updateVoices();

  return () => {
    disposed = true;
    cancelAnimationFrame(frame);
    stopSound();
    if (audio) void audio.close().catch(() => {});
    document.removeEventListener('visibilitychange', pauseWhenHidden);
    window.removeEventListener('pagehide', pause);
    speech?.removeEventListener('voiceschanged', updateVoices);
  };
}
