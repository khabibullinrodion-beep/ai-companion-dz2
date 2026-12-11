const REMINDER_PROJECT_URL = 'https://bvbjmytzmtgfihmnbhjo.supabase.co';
const REMINDER_PUBLISHABLE_KEY = 'sb_publishable_ZsA5-OPKYaoNWm9s9ExdJw_stKddbc5';
const REMINDER_APP_URL = 'https://khabibullinrodion-beep.github.io/application-WellTech/';

function runPersonalReminders() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const properties = PropertiesService.getScriptProperties();
    const secret = properties.getProperty('INTEGRATION_KEY');
    const token = properties.getProperty('TG_BOT_TOKEN');
    if (!secret || !token) throw new Error('Не настроены свойства Telegram.');
    const key = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'personal-reminders-v1:' + secret)
      .map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
    let offset = Number(properties.getProperty('PERSONAL_REMINDER_OFFSET') || 0);
    const updates = reminderTelegram_(token, 'getUpdates', { offset, limit: 50, timeout: 0, allowed_updates: ['message'] });
    if (!updates.ok) throw new Error('Telegram не вернул список сообщений.');
    for (const update of updates.result) {
      const message = update.message;
      const match = message?.text?.match(/^\/start(?:@\w+)?\s+r_([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i);
      if (match && message.chat.type === 'private') {
        const binding = reminderRpc_(key, 'bind', {
          token: match[1], username: message.from?.username || null, chat_id: String(message.chat.id),
        });
        const responses = {
          linked: 'Напоминания подключены. Интервал можно изменить в профиле приложения «Вдох-выдох».',
          expired: 'Срок ссылки истёк. Открой профиль в приложении «Вдох-выдох» и запроси новую ссылку.',
          username_mismatch: 'Имя пользователя Telegram отличается от указанного в профиле приложения «Вдох-выдох».',
          chat_in_use: 'Этот чат уже привязан к другому профилю приложения «Вдох-выдох».',
        };
        if (responses[binding.state]) {
          reminderTelegram_(token, 'sendMessage', { chat_id: String(message.chat.id), text: responses[binding.state] });
        }
      }
      offset = update.update_id + 1;
      properties.setProperty('PERSONAL_REMINDER_OFFSET', String(offset));
    }
    const jobs = reminderRpc_(key, 'claim', {});
    for (const job of jobs) {
      const response = reminderTelegram_(token, 'sendMessage', {
        chat_id: job.chat_id,
        text: 'Если хочется сделать паузу, «Вдох-выдох» рядом.',
        reply_markup: { inline_keyboard: [[{ text: 'Открыть приложение', url: REMINDER_APP_URL }]] },
      });
      if (response.ok) continue;
      if (response.error_code === 403 || response.error_code === 400) {
        reminderRpc_(key, 'blocked', job);
      } else if (response.error_code === 429) {
        reminderRpc_(key, 'release', job);
      }
    }
    console.log('Проверка личных напоминаний завершена.');
  } finally {
    lock.releaseLock();
  }
}

function reminderRpc_(key, operation, payload) {
  let response;
  try {
    response = UrlFetchApp.fetch(REMINDER_PROJECT_URL + '/rest/v1/rpc/telegram_reminder_worker', {
      method: 'post',
      headers: { apikey: REMINDER_PUBLISHABLE_KEY },
      contentType: 'application/json',
      payload: JSON.stringify({ worker_key: key, operation, payload }),
      muteHttpExceptions: true,
      followRedirects: false,
    });
  } catch {
    throw new Error('Сервер напоминаний временно недоступен.');
  }
  if (response.getResponseCode() !== 200) {
    throw new Error('Сервер напоминаний отклонил операцию ' + operation + '.');
  }
  return JSON.parse(response.getContentText());
}

function reminderTelegram_(token, method, data) {
  try {
    const response = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(data),
      muteHttpExceptions: true,
      followRedirects: false,
    });
    return JSON.parse(response.getContentText());
  } catch {
    // The network can fail after Telegram has accepted the message.
    return { ok: false };
  }
}
