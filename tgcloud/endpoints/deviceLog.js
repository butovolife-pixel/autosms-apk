import { EndpointError } from 'sdk';
import { findDevice, addLogs } from '../lib/store.js';
import { isAdmin, sanitizeKey, sanitizeText } from '../lib/config.js';

export default async function (input, ctx) {
  if (!(await isAdmin(ctx?.initData?.user?.id))) {
    throw new EndpointError('Доступ только администраторам', { code: 'FORBIDDEN' });
  }
  const key = sanitizeKey(input?.device_key);
  const token = sanitizeText(input?.token, 128);
  if (!key) throw new EndpointError('Нет ключа устройства', { code: 'BAD_DEVICE_KEY' });
  const device = await findDevice(key);
  if (!device) throw new EndpointError('Устройство не найдено', { code: 'DEVICE_NOT_FOUND' });
  if (device.token && device.token !== token) {
    throw new EndpointError('Токен устройства не совпадает', { code: 'DEVICE_TOKEN' });
  }
  const count = await addLogs(key, input?.items);
  return { ok: true, saved: count };
}
