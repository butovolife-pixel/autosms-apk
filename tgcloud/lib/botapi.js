import { fetch } from 'sdk';
import { getSecret } from './secrets.js';

/**
 * Прямой вызов Telegram Bot API.
 *
 * Почему не sdk-обёртка api: платформа хранит старый токен @savediscbot после
 * перевыпуска, и её webhook/api отвечают Unauthorized. Актуальный токен лежит
 * в meta (secret:bot_token), засеивается tools/seed-secrets.mjs до деплоя.
 * В исходниках токена нет. Когда Serverless в BotFather перепривяжут, можно
 * вернуться на sdk api.
 *
 * Токен никогда не пишется в сообщения ошибок и логи.
 */

let cachedToken = null;

async function botToken() {
  if (cachedToken) return cachedToken;
  const token = await getSecret('bot_token');
  if (!token) {
    const err = new Error('Не задан секрет bot_token. Выполните tools/seed-secrets.mjs до деплоя.');
    err.code = 'NO_BOT_TOKEN';
    throw err;
  }
  cachedToken = token;
  return token;
}

export async function call(method, params = {}) {
  const token = await botToken();
  let res;
  try {
    res = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
  } catch (e) {
    const err = new Error('Bot API ' + method + ': сеть недоступна');
    err.code = 'NETWORK';
    throw err;
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    const err = new Error('Bot API ' + method + ': некорректный ответ HTTP ' + res.status);
    err.code = res.status;
    throw err;
  }
  if (!data || !data.ok) {
    const err = new Error((data && data.description) || ('Bot API ' + method + ' failed'));
    err.code = data && data.error_code;
    err.parameters = data && data.parameters;
    throw err;
  }
  return data.result;
}

export const sendMessage = (params) => call('sendMessage', params);
export const editMessageText = (params) => call('editMessageText', params);
export const answerCallbackQuery = (params) => call('answerCallbackQuery', params);
export const sendDocument = (params) => call('sendDocument', params);
export const setChatMenuButton = (params) => call('setChatMenuButton', params);
export const setMyCommands = (params) => call('setMyCommands', params);
export const getUpdates = (params) => call('getUpdates', params);
export const getMe = () => call('getMe', {});
// Намеренно НЕТ setWebhook/deleteWebhook: webhook трогает только платформа/lead.
