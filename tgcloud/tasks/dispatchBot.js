import { fetch } from 'sdk';
import { getSecret } from '../lib/secrets.js';

// Серверный триггер GitHub Actions. Планировщик tgcloud иногда зависает на
// длинном getUpdates, поэтому бот вынесен в GitHub Actions, а эта задача
// только запускает workflow раз в 5 минут.
// PAT берётся из meta (secret:github_token), засеивается tools/seed-secrets.mjs.
const REPO = 'butovolife-pixel/autosms-apk';
const WORKFLOW = 'bot.yml';

export default async function () {
  const token = await getSecret('github_token');
  if (!token) {
    console.error('dispatchBot: не задан секрет github_token — выполните tools/seed-secrets.mjs до деплоя');
    return;
  }
  const res = await fetch('https://api.github.com/repos/' + REPO + '/actions/workflows/' + WORKFLOW + '/dispatches', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'autosms-dispatcher',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (!res.ok) {
    console.error('dispatchBot: GitHub HTTP ' + res.status + ' (токен не печатается)');
    return;
  }
  console.log('dispatch HTTP', res.status);
}
