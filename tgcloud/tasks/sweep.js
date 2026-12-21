import { sweepCommands } from '../lib/store.js';

// Каждые 15 минут: команды, которые устройство так и не забрало/не подтвердило,
// помечаются ошибкой, чтобы панель не показывала вечное «в работе».
export default async function (input, ctx) {
  const failed = await sweepCommands();
  if (failed) console.log('sweep: closed stale commands', failed);
}
