/* AutoSMS Mini App — панель парка. Без сборки, без npm. */
(function () {
  'use strict';

  var tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  var params = new URLSearchParams(location.search);
  var DEMO = params.has('demo') || !tg || !tg.initData;

  var state = {
    data: null,
    logs: [],
    selected: new Set(),
    scope: 'global',
    tab: 'overview',
    demo: DEMO,
    dirty: false,
    settingsInitial: null,
    logsFilter: '',
    busy: false,
  };

  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtDate(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d.getTime())) return '—';
    try {
      return d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', hour12: false });
    } catch (e) { return d.toLocaleString('ru-RU'); }
  }

  function ago(value) {
    if (!value) return 'никогда';
    var t = new Date(value).getTime();
    if (!isFinite(t)) return '—';
    var sec = Math.floor((Date.now() - t) / 1000);
    if (sec < 0) return 'только что';
    if (sec < 60) return sec + ' с назад';
    if (sec < 3600) return Math.floor(sec / 60) + ' мин назад';
    if (sec < 86400) return Math.floor(sec / 3600) + ' ч назад';
    return Math.floor(sec / 86400) + ' дн назад';
  }

  function toast(text, bad) {
    var el = $('#toast');
    el.textContent = text;
    el.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.className = 'toast'; }, 3200);
  }

  function setBusy(flag) {
    state.busy = flag;
    var btn = $('#refreshBtn');
    btn.textContent = flag ? '…' : '⟳';
    btn.disabled = flag;
  }

  function api(action, payload) {
    return new Promise(function (resolve, reject) {
      if (state.demo) {
        setTimeout(function () {
          try { resolve(demoApi(action, payload || {})); }
          catch (e) { reject(e); }
        }, 120);
        return;
      }
      var w = window.Telegram && window.Telegram.WebApp;
      if (!w || !w.Serverless || typeof w.Serverless.call !== 'function') {
        reject(new Error('Откройте панель внутри Telegram — без initData сервер недоступен.'));
        return;
      }
      w.Serverless.call('adminData', Object.assign({ action: action }, payload || {}), function (err, result) {
        if (err) {
          var msg = err.message || err.type || 'Ошибка сервера';
          if (err.type === 'UNAUTHORIZED') msg = 'Сервер не принял подпись Telegram. Откройте панель из бота заново.';
          reject(new Error(msg));
          return;
        }
        resolve(result);
      });
    });
  }

  // ---------- локальные копии правил каналов/предупреждений (для демо и фолбэка) ----------
  var CHANNEL_NAMES = { sms: 'SMS', whatsapp: 'WhatsApp', telegram: 'Telegram' };
  var BROADCAST_NAMES = { 0: 'только SMS', 1: 'WhatsApp', 2: 'Telegram', 3: 'SMS + WhatsApp', 4: 'SMS + Telegram', 5: 'SMS + оба мессенджера' };
  function channelName(c) { return CHANNEL_NAMES[c] || String(c || ''); }
  function normalizeOrder(value) {
    var parts = String(value == null ? '' : value).toLowerCase().split(/[^a-z]+/);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var n = p === 'wa' ? 'whatsapp' : p === 'tg' ? 'telegram' : (p === 'whatsapp' || p === 'telegram') ? p : '';
      if (n && out.indexOf(n) < 0) out.push(n);
    }
    return out.length ? out.join(',') : 'whatsapp,telegram';
  }
  function effectiveChannels(s) {
    var out = [];
    if (s.sms_enabled !== false) out.push('sms');
    if (s.messenger_enabled !== false) {
      var order = normalizeOrder(s.msg_order).split(',');
      if (s.msg_send_all) out = out.concat(order); else out.push(order[0]);
    }
    return out;
  }
  function deriveLegacyChannel(s) {
    var order = normalizeOrder(s.msg_order).split(',');
    var first = order[0] === 'telegram' ? 'telegram' : 'whatsapp';
    var sms = s.sms_enabled !== false;
    var msg = s.messenger_enabled !== false;
    if (sms && msg) return s.msg_send_all ? 'all' : 'sms+' + first;
    if (sms) return 'sms';
    if (msg) return first;
    return 'sms';
  }
  function localWarnings(s) {
    var out = [];
    var sms = s.sms_enabled !== false;
    var msg = s.messenger_enabled !== false;
    var bc = Number(s.broadcast_channel) || 0;
    var bcSms = [0, 3, 4, 5].indexOf(bc) >= 0;
    var bcMsg = [1, 2, 3, 4, 5].indexOf(bc) >= 0;
    if (!sms && !msg) out.push('SMS и мессенджеры выключены — после звонка ничего не будет отправляться.');
    if (!sms && bcSms) out.push('SMS выключены, но канал массовой рассылки включает SMS — SMS-рассылка работать не будет.');
    if (!msg && bcMsg) out.push('Мессенджеры выключены, но канал массовой рассылки включает мессенджеры — рассылка в мессенджеры работать не будет.');
    if (s.cleanup_mode !== 'OFF' && s.delete_after_send === false) out.push('Удаление после отправки выключено, но выбран режим удаления — сообщения не будут удаляться.');
      if (Number(s.min_call_sec) > Number(s.talked_threshold_sec)) out.push('Минимальная длительность звонка больше порога «поговорили» — короткие звонки не будут обработаны.');
    if (s.book_scan_on === false && s.book_scan_active === true) out.push('Сканер базы выключен, но «активные проверки в окно» включены — проверки выполняться не будут.');
    if (Number(s.book_scan_from) === Number(s.book_scan_to)) out.push('Окно сканера базы пустое: начало и конец совпадают.');
      if (Number(s.limit_sms_per_hour) > 0 && Number(s.limit_sms_per_day) > 0 && Number(s.limit_sms_per_hour) > Number(s.limit_sms_per_day)) out.push('Лимит SMS в час больше суточного лимита.');
    return out;
  }
  function settingsMeta(s) {
    var warnings = localWarnings(s);
    return { warnings: warnings, conflicts: warnings, effectiveChannels: effectiveChannels(s) };
  }

  // ---------- демо-данные для проверки интерфейса без Telegram ----------
  var demo = null;
  function demoSeed() {
    var now = Date.now();
    var devices = [
      { key: 'd7f3a91c', title: 'Samsung SM-A077F', model: 'Samsung SM-A077F', android: '16 (API 36)', abi: 'arm64-v8a', appVersion: '1.64.0', appCode: 109, battery: 84, queueLen: 3, sentTotal: 1284, errorsTotal: 7, running: true, online: true, lastError: '', lastSeen: new Date(now - 40 * 1000), note: '', groupName: 'all', sms_enabled: true, messenger_enabled: true, effectiveChannels: ['sms', 'whatsapp'] },
      { key: 'd2b64e10', title: 'Xiaomi Redmi 12', model: 'Xiaomi Redmi 12', android: '14 (API 34)', abi: 'arm64-v8a', appVersion: '1.63.0', appCode: 108, battery: 61, queueLen: 0, sentTotal: 642, errorsTotal: 19, running: true, online: true, lastError: 'WhatsApp: номер не найден', lastSeen: new Date(now - 3 * 60 * 1000), note: '', groupName: 'all', sms_enabled: false, messenger_enabled: true, effectiveChannels: ['telegram'] },
      { key: 'd91cc7b5', title: 'Samsung SM-A155F', model: 'Samsung SM-A155F', android: '15 (API 35)', abi: 'arm64-v8a', appVersion: '1.64.0', appCode: 109, battery: 22, queueLen: 17, sentTotal: 331, errorsTotal: 2, running: false, online: false, lastError: '', lastSeen: new Date(now - 52 * 60 * 1000), note: '', groupName: 'all', sms_enabled: true, messenger_enabled: false, effectiveChannels: ['sms'] },
    ];
    var logs = [
      { id: 41, deviceKey: 'd7f3a91c', action: 'sms', result: 'ok', phone: '+79263812878', channel: 'SMS', message: 'отправлено после звонка', createdAt: new Date(now - 2 * 60 * 1000) },
      { id: 40, deviceKey: 'd7f3a91c', action: 'cleanup', result: 'ok', phone: '+79263812878', channel: 'WhatsApp', message: 'сообщение удалено у себя', createdAt: new Date(now - 3 * 60 * 1000) },
      { id: 39, deviceKey: 'd2b64e10', action: 'messenger', result: 'error', phone: '+79001234567', channel: 'WhatsApp', message: 'номер не найден', createdAt: new Date(now - 8 * 60 * 1000) },
      { id: 38, deviceKey: 'd91cc7b5', action: 'service', result: 'ok', phone: '', channel: '', message: 'служба доступности подключена', createdAt: new Date(now - 47 * 60 * 1000) },
    ];
    var commands = [
      { id: 12, deviceKey: 'd7f3a91c', command: 'set_settings', status: 'done', result: 'ok', createdAt: new Date(now - 5 * 60 * 1000) },
      { id: 11, deviceKey: 'd2b64e10', command: 'install_version', status: 'delivered', result: '', createdAt: new Date(now - 12 * 60 * 1000) },
      { id: 10, deviceKey: 'd91cc7b5', command: 'status', status: 'error', result: 'нет ответа устройства', createdAt: new Date(now - 70 * 60 * 1000) },
    ];
    var settings = {
      running: true, sms_enabled: true, messenger_enabled: true, channel_after_call: 'sms+whatsapp', talked_threshold_sec: 30,
      short_talk_as_talked: true,
      text_out_noanswer: '{Привет! Это Антон. Не смог дозвониться — помогаю с охраной труда: обучение, документы, сопровождение. Когда удобно поговорить?|Привет! Это Антон, не дозвонился. Подскажу по пожарной безопасности: обучение и документы для ответственных. Напишите, когда удобно.}',
      text_out_talked: '{Спасибо за разговор! Как договорились, помогу с охраной труда: обучение, документы и сопровождение. Пишите, если появятся вопросы.|Спасибо за разговор! По пожарной безопасности подготовлю обучение и документы, как обсуждали. На связи.}',
      text_in_missed: '{Привет! Это Антон. Видел пропущенный звонок — помогаю с охраной труда. Напишите, когда удобно.|Привет! Это Антон, видел пропущенный. Подскажу по пожарной безопасности. Когда удобно поговорить?}',
      text_in_talked: '{Спасибо за разговор! Помогу с охраной труда: обучение, документы и сопровождение. Если появятся вопросы — пишите здесь.|Спасибо за разговор! Расскажу подробнее про антидрон-защиту и защиту объектов от БПЛА. Пишите.}',
      delete_after_send: true, cleanup_mode: 'FOR_ME', pause_sec: 5, msg_delay_min: 5, msg_timeout_s: 60, msg_retries: 1,
      process_missed: true, send_without_save: false, skip_processed: true, msg_send_all: false, msg_order: 'whatsapp,telegram',
      return_after_send: true, wake_messenger: true, book_scan_on: true, book_scan_interval: 30, book_scan_active: true,
      book_scan_from: 1, book_scan_to: 6, book_scan_max_hour: 40, autostart_boot: true, sms_retries: 1, min_call_sec: 0,
      sound_cue: true, vibrate_cue: true, prompt_quiet_hours: 24, radar_enabled: true, radar_silent: false,
      broadcast_channel: 0, broadcast_text: 'Привет! Это Антон. Помогаю с охраной труда, пожарной безопасностью, антидрон-защитой и подготовкой к Ростехнадзору. Есть и вкусные кешбеки для компаний. Что интересно — просто напишите!',
      update_channel: 'auto', limit_sms_per_hour: 0, limit_sms_per_day: 0, limit_msg_per_hour: 0,
    };
    return {
      devices: devices, logs: logs, commands: commands, settings: settings,
      versions: [{ id: 1, versionCode: 109, versionName: '1.64.0', url: 'https://app8948689086.tgcloud.ai/Avtosms-1.64.0-109.apk', sha256: '9f2c5b7e4a1d3c6f8e0b2d4a6c8e0f1a3b5d7c9e1f2a4b6c8d0e2f4a6b8c0d1e', size: 21500000, notes: 'Тумблеры SMS/мессенджеры; панель 24/7', mandatory: false, createdAt: new Date(now - 60 * 60 * 1000) }],
      stats: { devices: 3, online: 2, offline: 1, running: 2, queued: 20, sent: 2257, errors: 28, pendingCommands: 1, settingsRev: 7, serverTime: Math.floor(now / 1000) },
    };
  }

  function ensureDemo() {
    if (!demo) demo = demoSeed();
    return demo;
  }

  function demoOverview() {
    var d = ensureDemo();
    var meta = settingsMeta(d.settings);
    return {
      ...d.stats,
      devicesList: d.devices,
      versions: d.versions,
      settings: d.settings,
      warnings: meta.warnings,
      conflicts: meta.conflicts,
      effectiveChannels: meta.effectiveChannels,
      logs: d.logs.slice(0, 20),
      commands: d.commands.slice(0, 20),
      isAdmin: true, me: { id: 7660440345, name: 'Демо-админ' },
      serverTime: Math.floor(Date.now() / 1000),
    };
  }

  function demoApi(action, payload) {
    var d = ensureDemo();
    if (action === 'overview') return demoOverview();
    if (action === 'devices') return { devices: d.devices };
    if (action === 'logs') {
      var key = payload.device_key || '';
      return { logs: d.logs.filter(function (l) { return !key || l.deviceKey === key; }).slice(0, 200) };
    }
    if (action === 'commands') return { commands: d.commands };
    if (action === 'settings') {
      var metaS = settingsMeta(d.settings);
      return { settings: d.settings, warnings: metaS.warnings, conflicts: metaS.conflicts, effectiveChannels: metaS.effectiveChannels, rows: [] };
    }
    if (action === 'device') {
      var devD = d.devices.filter(function (x) { return x.key === payload.device_key; })[0];
      if (!devD) throw new Error('Устройство не найдено');
      var metaD = settingsMeta(d.settings);
      return {
        device: devD, settings: d.settings, globalSettings: d.settings,
        warnings: metaD.warnings, conflicts: metaD.conflicts, effectiveChannels: metaD.effectiveChannels,
        logs: d.logs.filter(function (l) { return l.deviceKey === devD.key; }),
        commands: d.commands.filter(function (c) { return c.deviceKey === devD.key; }),
      };
    }
    if (action === 'saveSettings') {
      var patch = payload.patch || {};
      Object.keys(patch).forEach(function (k) { d.settings[k] = patch[k]; });
      if (patch.msg_order != null) d.settings.msg_order = normalizeOrder(patch.msg_order);
      if (patch.sms_enabled != null || patch.messenger_enabled != null || patch.msg_send_all != null || patch.msg_order != null || patch.channel_after_call != null) {
        d.settings.channel_after_call = deriveLegacyChannel(d.settings);
      }
      d.stats.settingsRev++;
      var metaSaved = settingsMeta(d.settings);
      return { ok: true, applied: 1, errors: [], warnings: metaSaved.warnings, conflicts: metaSaved.conflicts, settings: d.settings, effectiveChannels: metaSaved.effectiveChannels, commandCount: d.devices.length };
    }
    if (action === 'command') {
      var n = 0;
      (payload.devices || []).forEach(function (key) {
        if (key === '*' || key === 'all') { d.devices.forEach(function (dev) { n++; d.commands.unshift({ id: Date.now() + n, deviceKey: dev.key, command: payload.command, status: 'pending', result: '', createdAt: new Date() }); }); }
        else { n++; d.commands.unshift({ id: Date.now() + n, deviceKey: key, command: payload.command, status: 'pending', result: '', createdAt: new Date() }); }
      });
      return { ok: true, count: n, devices: payload.devices || [] };
    }
    if (action === 'publish') {
      var v = {
        id: Date.now(), versionCode: Number(payload.version_code) || 0, versionName: payload.version_name || '',
        url: payload.url || '', sha256: payload.sha256 || '', size: Number(payload.size) || 0,
        notes: payload.notes || '', mandatory: !!payload.mandatory, createdAt: new Date(),
      };
      d.versions.unshift(v);
      d.stats.settingsRev++;
      return { ok: true, version: v, pushed: payload.push ? { count: d.devices.length } : null };
    }
    if (action === 'deleteVersion') {
      d.versions = d.versions.filter(function (v) { return v.id !== Number(payload.id); });
      return { ok: true };
    }
    if (action === 'renameDevice') {
      var dev = d.devices.filter(function (x) { return x.key === payload.device_key; })[0];
      if (dev) { if (payload.title != null) dev.title = payload.title; if (payload.note != null) dev.note = payload.note; }
      return { ok: true, device: dev };
    }
    if (action === 'deleteDevice') {
      d.devices = d.devices.filter(function (x) { return x.key !== payload.device_key; });
      d.stats.devices = d.devices.length;
      return { ok: true };
    }
    if (action === 'resetDeviceToken') return { ok: true };
    if (action === 'cancelCommand') {
      var c = d.commands.filter(function (x) { return x.id === Number(payload.id); })[0];
      if (c) { c.status = 'cancelled'; c.result = 'отменено'; }
      return { ok: true };
    }
    if (action === 'broadcast') {
      d.settings.broadcast_text = payload.text || d.settings.broadcast_text;
      return { ok: true, pushed: payload.apply ? { count: d.devices.length } : null };
    }
    throw new Error('Демо: неизвестное действие ' + action);
  }

  // ---------- рендер ----------
  function warningList(warnings) {
    if (!warnings || !warnings.length) return '';
    return '<div class="warn-box"><div class="warn-title">⚠️ Предупреждения (' + warnings.length + ')</div>' +
      warnings.map(function (w) { return '<div class="warn-item">' + esc(w) + '</div>'; }).join('') + '</div>';
  }

  function renderEffective() {
    var d = state.data || {};
    var s = d.settings || {};
    var warnings = d.warnings || d.conflicts || localWarnings(s);
    var eff = d.effectiveChannels || effectiveChannels(s);
    var smsOn = s.sms_enabled !== false;
    var msgOn = s.messenger_enabled !== false;
    var orderText = normalizeOrder(s.msg_order).split(',').map(channelName).join(' → ');
    var effText = eff.length ? eff.map(channelName).join(' + ') : 'ничего не отправляется';
    var bc = Number(s.broadcast_channel) || 0;
    var smsText = smsOn ? 'включены' : 'выключены';
    var msgText = msgOn ? 'включены' : 'выключены';
    var card = document.getElementById('effectiveCard');
    if (card) {
      card.innerHTML = '<div class="card-head"><h2>Что реально работает</h2></div>' +
        '<div class="effective-row"><span class="k">SMS (после звонка и рассылка)</span><span class="v ' + (smsOn ? 'on' : 'off') + '">' + smsText + '</span></div>' +
        '<div class="effective-row"><span class="k">Мессенджеры</span><span class="v ' + (msgOn ? 'on' : 'off') + '">' + msgText + (msgOn ? ' · ' + (s.msg_send_all ? 'во все доступные' : 'первый доступный') + ' · ' + esc(orderText) : '') + '</span></div>' +
        '<div class="effective-row"><span class="k">Каналы после звонка</span><span class="v">' + esc(effText) + '</span></div>' +
        '<div class="effective-row"><span class="k">Массовая рассылка</span><span class="v">' + esc(BROADCAST_NAMES[bc] || 'только SMS') + '</span></div>' +
        warningList(warnings);
    }
    var ow = document.getElementById('overviewWarnings');
    if (ow) {
      if (warnings.length) {
        ow.hidden = false;
        ow.innerHTML = '<div class="card-head"><h2>Что реально работает</h2><button class="link-btn" data-tab-jump="settings">Настройки →</button></div>' +
          '<div class="effective-row"><span class="k">SMS</span><span class="v ' + (smsOn ? 'on' : 'off') + '">' + smsText + '</span></div>' +
          '<div class="effective-row"><span class="k">Мессенджеры</span><span class="v ' + (msgOn ? 'on' : 'off') + '">' + msgText + '</span></div>' +
          '<div class="effective-row"><span class="k">Каналы после звонка</span><span class="v">' + esc(effText) + '</span></div>' +
          warningList(warnings);
      } else {
        ow.hidden = true;
        ow.innerHTML = '';
      }
    }
  }

  function statusPill(device) {
    if (!device.online) return '<span class="status-pill off">офлайн</span>';
    if (!device.running) return '<span class="status-pill warn">стоп</span>';
    return '<span class="status-pill">работает</span>';
  }

  function renderStats() {
    var d = state.data || {};
    var items = [
      { label: 'Устройства', value: d.devices || 0, sub: 'онлайн ' + (d.online || 0) + ' · офлайн ' + (d.offline || 0), cls: '' },
      { label: 'Очередь', value: d.queued || 0, sub: 'задач на отправку', cls: (d.queued || 0) > 0 ? 'warn' : '' },
      { label: 'Отправлено', value: d.sent || 0, sub: 'всего по парку', cls: 'ok' },
      { label: 'Ошибки', value: d.errors || 0, sub: 'требуют внимания', cls: (d.errors || 0) > 0 ? 'bad' : '' },
    ];
    $('#stats').innerHTML = items.map(function (x) {
      return '<div class="stat ' + x.cls + '"><div class="label">' + esc(x.label) + '</div><div class="value">' + esc(x.value) + '</div><div class="sub">' + esc(x.sub) + '</div></div>';
    }).join('');
    var online = d.online || 0;
    var total = d.devices || 0;
    var pill = $('#onlinePill');
    pill.textContent = total ? online + '/' + total + ' онлайн' : 'нет устройств';
    pill.className = 'pill ' + (total && online === total ? 'ok' : total ? 'bad' : '');
    $('#serverState').textContent = 'панель парка · ' + (d.serverTime ? 'обновлено ' + ago(new Date(d.serverTime * 1000)) : '24/7');
    $('#footerState').textContent = d.settingsRev ? 'настройки: ревизия ' + d.settingsRev : '—';
  }

  function deviceFlagsHtml(device) {
    if (typeof device.sms_enabled !== 'boolean' && typeof device.messenger_enabled !== 'boolean') return '';
    var sms = device.sms_enabled !== false;
    var msg = device.messenger_enabled !== false;
    var eff = Array.isArray(device.effectiveChannels) ? device.effectiveChannels : null;
    return '<div class="device-flags"><span class="' + (sms ? 'flag-on' : 'flag-off') + '">SMS: ' + (sms ? 'вкл' : 'выкл') + '</span>' +
      ' · <span class="' + (msg ? 'flag-on' : 'flag-off') + '">мессенджеры: ' + (msg ? 'вкл' : 'выкл') + '</span>' +
      (eff ? ' · каналы: ' + esc(eff.length ? eff.map(channelName).join(' + ') : 'ничего') : '') + '</div>';
  }

  function deviceRow(device, compact) {
    var checked = state.selected.has(device.key) ? ' checked' : '';
    var actions = compact ? '' :
      '<div class="device-actions">' +
        '<button class="mini-btn" data-dev-act="show" data-key="' + esc(device.key) + '">Карточка</button>' +
        '<button class="mini-btn" data-dev-act="on" data-key="' + esc(device.key) + '">Вкл</button>' +
        '<button class="mini-btn" data-dev-act="off" data-key="' + esc(device.key) + '">Выкл</button>' +
        '<button class="mini-btn" data-dev-act="identify" data-key="' + esc(device.key) + '">Звук</button>' +
      '</div>';
    return '<div class="device ' + (device.online ? '' : 'offline') + '">' +
      '<input class="check" type="checkbox" data-select="' + esc(device.key) + '"' + checked + ' aria-label="Выбрать">' +
      '<div class="device-main">' +
        '<div class="device-title"><span class="dot ' + (device.online ? 'on' : '') + '"></span>' + esc(device.title || device.model || device.key) + ' ' + statusPill(device) + '</div>' +
        '<div class="device-meta">' + esc(device.model || '—') + ' · Android ' + esc(device.android || '—') + ' · v' + esc(device.appVersion || '—') + ' · ' + ago(device.lastSeen) + '</div>' +
        '<div class="device-key">' + esc(device.key) + ' · очередь ' + esc(device.queueLen || 0) + ' · отправлено ' + esc(device.sentTotal || 0) + (device.errorsTotal ? ' · ошибок ' + esc(device.errorsTotal) : '') + '</div>' +
        deviceFlagsHtml(device) +
        (device.lastError ? '<div class="device-meta" style="color:var(--danger)">' + esc(device.lastError) + '</div>' : '') +
      '</div>' + actions + '</div>';
  }

  function filteredDevices() {
    var list = (state.data && state.data.devicesList) || [];
    var q = ($('#deviceSearch') && $('#deviceSearch').value || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter(function (d) {
      return [d.title, d.model, d.key, d.appVersion, d.android, d.note].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }

  function renderDevices() {
    var list = filteredDevices();
    var box = $('#devicesList');
    box.innerHTML = list.length ? list.map(function (d) { return deviceRow(d, false); }).join('') : '<div class="empty">Нет устройств по фильтру.</div>';
    var selected = state.selected.size;
    $('#selectedCount').textContent = 'Выбрано: ' + selected;
    $('#scopeSelectedCount').textContent = String(selected);
    $('#bulkbar').className = 'bulkbar' + (selected ? ' show' : '');
    $$('[data-select]').forEach(function (el) {
      el.addEventListener('change', function () {
        if (el.checked) state.selected.add(el.dataset.select); else state.selected.delete(el.dataset.select);
        renderDevices();
      });
    });
  }

  function renderOverviewDevices() {
    var list = (state.data && state.data.devicesList || []).slice(0, 5);
    $('#overviewDevices').innerHTML = list.length ? list.map(function (d) { return deviceRow(d, true).replace('<input class="check"', '<input class="check" style="visibility:hidden"'); }).join('') : '<div class="empty">Устройств пока нет.</div>';
  }

  function commandStatus(c) {
    if (c.status === 'done') return '<span class="log-tag ok">done</span>';
    if (c.status === 'error') return '<span class="log-tag err">error</span>';
    if (c.status === 'cancelled') return '<span class="log-tag">cancelled</span>';
    return '<span class="log-tag">' + esc(c.status || 'pending') + '</span>';
  }

  function renderCommands() {
    var list = (state.data && state.data.commands || []).slice(0, 12);
    $('#recentCommands').innerHTML = list.length ? list.map(function (c) {
      return '<div class="row-item"><div class="grow"><div class="title">' + esc(c.command) + ' ' + commandStatus(c) + '</div><div class="muted mono truncate">' + esc(c.deviceKey || '') + ' · #' + esc(c.id) + ' · ' + fmtDate(c.createdAt) + '</div>' + (c.result ? '<div class="muted truncate">' + esc(c.result) + '</div>' : '') + '</div></div>';
    }).join('') : '<div class="empty">Команд пока нет.</div>';
  }

  function logLine(l) {
    var tag = l.result === 'ok' ? 'ok' : (l.result === 'error' ? 'err' : '');
    return '<div class="log-line"><div class="log-time">' + fmtDate(l.createdAt) + '</div><div class="log-text">' +
      '<span class="log-tag ' + tag + '">' + esc(l.action || 'log') + '</span>' +
      (l.deviceKey ? '<span class="log-tag">' + esc(l.deviceKey) + '</span>' : '') +
      (l.phone ? '<span class="log-tag">' + esc(l.phone) + '</span>' : '') +
      (l.channel ? '<span class="log-tag">' + esc(l.channel) + '</span>' : '') +
      ' ' + esc(l.message || l.result || '') + '</div></div>';
  }

  function renderLogs() {
    var recent = (state.data && state.data.logs || []).slice(0, 8);
    $('#recentLogs').innerHTML = recent.length ? recent.map(logLine).join('') : '<div class="empty">Журнал пуст.</div>';
    var list = state.logs.length ? state.logs : (state.data && state.data.logs || []);
    $('#logsList').innerHTML = list.length ? list.map(logLine).join('') : '<div class="empty">Журнал пуст.</div>';
  }

  function renderVersions() {
    var versions = (state.data && state.data.versions) || [];
    var latestCode = versions.length ? Math.max.apply(null, versions.map(function (v) { return Number(v.versionCode) || 0; })) : 0;
    $('#versionsList').innerHTML = versions.length ? versions.map(function (v) {
      var current = Number(v.versionCode) === latestCode;
      return '<div class="version ' + (current ? 'current' : '') + '">' +
        '<div class="head"><div class="name">' + esc(v.versionName) + ' <span class="muted">(код ' + esc(v.versionCode) + ')</span></div>' + (current ? '<span class="status-pill">актуальная</span>' : '') + '</div>' +
        (v.url ? '<div class="url">' + esc(v.url) + '</div>' : '<div class="url" style="color:var(--danger)">ссылка не задана</div>') +
        (v.sha256 ? '<div class="url">SHA-256: ' + esc(v.sha256) + '</div>' : '') +
        (v.size ? '<div class="muted" style="font-size:12px">размер: ' + esc((Math.round(Number(v.size) / 1024 / 1024 * 10) / 10) + ' МБ') + '</div>' : '') +
        (v.notes ? '<div class="notes">' + esc(v.notes) + '</div>' : '') +
        '<div class="actions">' +
          '<button class="btn small" data-ver-act="pushAll" data-code="' + esc(v.versionCode) + '">Разослать всем</button>' +
          '<button class="btn small" data-ver-act="pushSelected" data-code="' + esc(v.versionCode) + '">Выбранным</button>' +
          '<button class="btn small danger" data-ver-act="delete" data-id="' + esc(v.id) + '">Удалить</button>' +
        '</div></div>';
    }).join('') : '<div class="empty">Версий пока нет. Опубликуйте APK ниже.</div>';
  }

  var GROUPS = [
    { title: 'Основное', fields: [
      { key: 'running', label: 'Рассылка включена', type: 'bool', desc: 'Главный выключатель на выбранных устройствах' },
      { key: 'sms_enabled', label: 'SMS после звонка и в рассылке', type: 'bool', desc: 'Мастер-тумблер SMS: при выключении SMS не отправляются ни после звонка, ни в массовой рассылке. Мессенджеры могут работать отдельно.' },
      { key: 'talked_threshold_sec', label: 'Порог «поговорили», секунды', type: 'number', min: 30, max: 60 },
      { key: 'short_talk_as_talked', label: 'Короткий разговор считать разговором', type: 'bool' },
      { key: 'update_channel', label: 'Обновления', type: 'select', options: [['auto','автоматически'],['manual','вручную']] },
    ]},
    { title: 'Тексты после звонка', fields: [
      { key: 'text_out_noanswer', label: 'Исходящий, не отвечен', type: 'textarea' },
      { key: 'text_out_talked', label: 'Исходящий, поговорили', type: 'textarea' },
      { key: 'text_in_missed', label: 'Входящий пропущенный', type: 'textarea' },
      { key: 'text_in_talked', label: 'Входящий, поговорили', type: 'textarea' },
    ]},
    { title: 'Мессенджеры и удаление', fields: [
      { key: 'messenger_enabled', label: 'Этап мессенджеров включён', type: 'bool', desc: 'Мастер-тумблер мессенджеров: WhatsApp/Telegram после звонка и в рассылке' },
      { key: 'msg_send_all', label: 'Писать во все мессенджеры, где есть аккаунт', type: 'bool', desc: 'Если выключено — используется только первый доступный мессенджер из порядка ниже' },
      { key: 'msg_order', label: 'Порядок мессенджеров', type: 'select', options: [['whatsapp,telegram','WhatsApp → Telegram'],['telegram,whatsapp','Telegram → WhatsApp']], desc: 'При выключенном «во все мессенджеры» используется первый доступный мессенджер в этом порядке' },
      { key: 'delete_after_send', label: 'Удалять своё сообщение после отправки', type: 'bool' },
      { key: 'cleanup_mode', label: 'Режим удаления', type: 'select', options: [['OFF','не удалять'],['FOR_ME','у себя']] },
      { key: 'pause_sec', label: 'Пауза перед удалением, секунды', type: 'number', min: 0, max: 3600 },
      { key: 'msg_delay_min', label: 'Задержка мессенджера после звонка, минут', type: 'number', min: 0, max: 1440 },
      { key: 'msg_timeout_s', label: 'Таймаут ожидания окна, секунды', type: 'number', min: 5, max: 120 },
      { key: 'msg_retries', label: 'Повторы отправки в мессенджер', type: 'number', min: 0, max: 5 },
      { key: 'return_after_send', label: 'Сворачивать мессенджер после отправки', type: 'bool' },
      { key: 'wake_messenger', label: 'Будить экран для автоматизации', type: 'bool' },
    ]},
    { title: 'Сканер базы', fields: [
      { key: 'book_scan_on', label: 'Сканер базы включён', type: 'bool' },
      { key: 'book_scan_active', label: 'Активные проверки в окно', type: 'bool' },
      { key: 'book_scan_interval', label: 'Период прохода, минут', type: 'number', min: 5, max: 720 },
      { key: 'book_scan_from', label: 'Окно с часа', type: 'number', min: 0, max: 23 },
      { key: 'book_scan_to', label: 'Окно до часа', type: 'number', min: 0, max: 24 },
      { key: 'book_scan_max_hour', label: 'Проверок в час', type: 'number', min: 1, max: 300 },
    ]},
    { title: 'Защита и лимиты', fields: [
      { key: 'skip_processed', label: 'Одному номеру — только один раз', type: 'bool' },
      { key: 'send_without_save', label: 'Слать без сохранения контакта', type: 'bool' },
      { key: 'process_missed', label: 'Обрабатывать пропущенные', type: 'bool' },
      { key: 'sms_retries', label: 'Повторы SMS', type: 'number', min: 0, max: 3 },
      { key: 'min_call_sec', label: 'Минимальная длительность звонка, секунды', type: 'number', min: 0, max: 3600 },
      { key: 'prompt_quiet_hours', label: 'Не спрашивать про контакт, часов', type: 'number', min: 0, max: 720 },
      { key: 'limit_sms_per_hour', label: 'Лимит SMS в час (0 — без лимита)', type: 'number', min: 0, max: 10000 },
      { key: 'limit_sms_per_day', label: 'Лимит SMS в сутки (0 — без лимита)', type: 'number', min: 0, max: 100000 },
      { key: 'limit_msg_per_hour', label: 'Лимит сообщений в мессенджеры в час', type: 'number', min: 0, max: 10000 },
    ]},
    { title: 'Массовая рассылка', fields: [
      { key: 'broadcast_channel', label: 'Канал рассылки', type: 'select', options: [['0','только SMS'],['1','WhatsApp'],['2','Telegram'],['3','SMS + WhatsApp'],['4','SMS + Telegram'],['5','SMS + оба']] },
      { key: 'broadcast_text', label: 'Текст массовой рассылки', type: 'textarea' },
    ]},
    { title: 'Прочее', fields: [
      { key: 'sound_cue', label: 'Звук окна контакта', type: 'bool' },
      { key: 'vibrate_cue', label: 'Вибрация окна контакта', type: 'bool' },
      { key: 'radar_enabled', label: 'Радар уведомлений', type: 'bool' },
      { key: 'radar_silent', label: 'Тихий радар', type: 'bool' },
      { key: 'autostart_boot', label: 'Автозапуск после перезагрузки', type: 'bool' },
    ]},
  ];

  function renderSettings() {
    var form = $('#settingsForm');
    if (!form.dataset.built) {
      form.innerHTML = GROUPS.map(function (g) {
        return '<div class="card settings-group"><div class="card-head"><h2>' + esc(g.title) + '</h2></div>' + g.fields.map(fieldHtml).join('') + '</div>';
      }).join('');
      form.dataset.built = '1';
      form.addEventListener('input', function (e) {
        if (e.target && e.target.dataset.setting) state.dirty = true;
      });
      form.addEventListener('change', function (e) {
        if (e.target && e.target.dataset.setting) state.dirty = true;
      });
    }
    if (!state.dirty) fillSettings();
  }

  function fieldHtml(f) {
    if (f.type === 'bool') {
      return '<div class="switch-row"><div><div class="name">' + esc(f.label) + '</div>' + (f.desc ? '<div class="desc">' + esc(f.desc) + '</div>' : '') + '</div>' +
        '<label class="switch"><input type="checkbox" data-setting="' + esc(f.key) + '" data-kind="bool"><span class="track"></span></label></div>';
    }
    if (f.type === 'select') {
      return '<label class="field"><span>' + esc(f.label) + '</span><select data-setting="' + esc(f.key) + '" data-kind="string">' +
        f.options.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join('') + '</select>' +
        (f.desc ? '<span class="help">' + esc(f.desc) + '</span>' : '') + '</label>';
    }
    if (f.type === 'textarea') {
      return '<label class="field"><span>' + esc(f.label) + '</span><textarea rows="3" data-setting="' + esc(f.key) + '" data-kind="string"></textarea></label>';
    }
    return '<label class="field"><span>' + esc(f.label) + '</span><input type="number" inputmode="numeric" data-setting="' + esc(f.key) + '" data-kind="number"' + (f.min != null ? ' min="' + f.min + '"' : '') + (f.max != null ? ' max="' + f.max + '"' : '') + '></label>';
  }

  function fillSettings() {
    var s = state.settingsInitial || (state.data && state.data.settings) || {};
    $$('[data-setting]').forEach(function (el) {
      var key = el.dataset.setting;
      var value = s[key];
      if (el.dataset.kind === 'bool') el.checked = !!value;
      else el.value = value == null ? '' : String(value);
    });
    state.dirty = false;
  }

  function readSettings() {
    var out = {};
    $$('[data-setting]').forEach(function (el) {
      var key = el.dataset.setting;
      if (el.dataset.kind === 'bool') out[key] = el.checked;
      else if (el.dataset.kind === 'number') out[key] = Number(el.value);
      else out[key] = el.value;
    });
    return out;
  }

  function settingsDiff() {
    var initial = state.settingsInitial || {};
    var now = readSettings();
    var patch = {};
    Object.keys(now).forEach(function (k) {
      if (String(now[k]) !== String(initial[k] == null ? '' : initial[k])) patch[k] = now[k];
    });
    return patch;
  }

  function renderAll() {
    renderStats();
    renderOverviewDevices();
    renderDevices();
    renderCommands();
    renderLogs();
    renderVersions();
    renderSettings();
    renderEffective();
    renderLatestVersion();
    renderLogFilter();
    bindActions();
  }

  function renderLatestVersion() {
    var v = state.data && state.data.versions && state.data.versions[0];
    var box = $('#latestVersionCard');
    if (!v) {
      box.innerHTML = '<div class="card-head"><h2>Версия APK</h2><button class="link-btn" data-tab-jump="updates">Опубликовать →</button></div><div class="empty">Версия ещё не опубликована.</div>';
    } else {
      box.innerHTML = '<div class="card-head"><h2>Версия APK</h2><button class="link-btn" data-tab-jump="updates">Все версии →</button></div>' +
        '<div class="version current"><div class="head"><div class="name">' + esc(v.versionName) + ' <span class="muted">(код ' + esc(v.versionCode) + ')</span></div><span class="status-pill">актуальная</span></div>' +
        (v.sha256 ? '<div class="url">SHA-256: ' + esc(v.sha256) + '</div>' : '') +
        (v.notes ? '<div class="notes">' + esc(v.notes) + '</div>' : '') +
        '<div class="actions"><button class="btn small" data-ver-act="pushAll" data-code="' + esc(v.versionCode) + '">Разослать всем</button>' +
        '<button class="btn small" data-ver-act="pushSelected" data-code="' + esc(v.versionCode) + '">Выбранным</button></div></div>';
    }
    bindActions();
  }

  function renderLogFilter() {
    var sel = $('#logDeviceFilter');
    var current = sel.value;
    var devices = (state.data && state.data.devicesList) || [];
    sel.innerHTML = '<option value="">Все устройства</option>' + devices.map(function (d) {
      return '<option value="' + esc(d.key) + '">' + esc(d.title || d.model || d.key) + '</option>';
    }).join('');
    sel.value = current;
  }

  // ---------- загрузка ----------
  function load() {
    if (state.busy) return;
    setBusy(true);
    api('overview').then(function (data) {
      var first = !state.data;
      state.data = data;
      // initial обновляем только если нет несохранённых правок (dirty)
      if (first || !state.settingsInitial || !state.dirty) {
        state.settingsInitial = Object.assign({}, data.settings || {});
      }
      renderAll();
      if (state.tab === 'logs') loadLogs();
    }).catch(function (e) {
      toast(e.message || String(e), true);
      $('#serverState').textContent = 'ошибка связи';
    }).finally(function () { setBusy(false); });
  }

  function loadLogs() {
    var key = state.logsFilter || ($('#logDeviceFilter') && $('#logDeviceFilter').value) || '';
    api('logs', { device_key: key, limit: 200 }).then(function (r) {
      state.logs = r.logs || [];
      renderLogs();
    }).catch(function (e) { toast(e.message || String(e), true); });
  }

  // ---------- действия ----------
  function sendCommand(keys, command) {
    if (!keys.length) { toast('Выберите устройства', true); return; }
    setBusy(true);
    api('command', { devices: keys, command: command }).then(function (r) {
      toast('Команда ' + command + ': ' + (r.count || keys.length) + ' устройств');
      load();
    }).catch(function (e) { toast(e.message || String(e), true); }).finally(function () { setBusy(false); });
  }

  function bulkAct(action) {
    var keys = Array.from(state.selected);
    if (!keys.length) { toast('Ничего не выбрано', true); return; }
    if (action === 'forget') {
      openModal('Удалить устройства?', '<p>Будут удалены настройки и история выбранных устройств (' + keys.length + '). Сами телефоны продолжат работать, но исчезнут из парка.</p>' +
        '<div class="row-actions"><button class="btn danger" id="confirmForget">Удалить</button><button class="btn ghost" id="cancelForget">Отмена</button></div>');
      $('#confirmForget').onclick = function () {
        closeModal();
        Promise.all(keys.map(function (k) { return api('deleteDevice', { device_key: k }); }))
          .then(function () { state.selected.clear(); toast('Удалено: ' + keys.length); load(); })
          .catch(function (e) { toast(e.message || String(e), true); });
      };
      $('#cancelForget').onclick = closeModal;
      return;
    }
    sendCommand(keys, action);
  }

  function showDevice(key) {
    var fallback = ((state.data && state.data.devicesList) || []).filter(function (x) { return x.key === key; })[0];
    if (!fallback) { toast('Устройство не найдено', true); return; }
    // Карточка запрашивает action='device': эффективные настройки именно этого устройства + warnings.
    api('device', { device_key: key }).then(function (res) {
      var dev = res.device || fallback;
      var s = res.settings || {};
      var warnings = res.warnings || res.conflicts || [];
      var eff = res.effectiveChannels || effectiveChannels(s);
      var smsOn = s.sms_enabled !== false;
      var msgOn = s.messenger_enabled !== false;
      var html = '<div class="device-main"><div class="device-title">' + esc(dev.title || dev.model || dev.key) + ' ' + statusPill(dev) + '</div>' +
        '<div class="device-meta">' + esc(dev.model || '—') + ' · Android ' + esc(dev.android || '—') + ' · ABI ' + esc(dev.abi || '—') + '</div>' +
        '<div class="device-meta">версия ' + esc(dev.appVersion || '—') + ' (' + esc(dev.appCode || 0) + ') · последний контакт ' + fmtDate(dev.lastSeen) + '</div>' +
        '<div class="device-key">' + esc(dev.key) + '</div></div>' +
        '<div class="stats" style="grid-template-columns:repeat(2,1fr);margin-top:12px">' +
          '<div class="stat"><div class="label">Очередь</div><div class="value">' + esc(dev.queueLen || 0) + '</div></div>' +
          '<div class="stat"><div class="label">Отправлено</div><div class="value">' + esc(dev.sentTotal || 0) + '</div></div>' +
          '<div class="stat"><div class="label">Ошибки</div><div class="value">' + esc(dev.errorsTotal || 0) + '</div></div>' +
          '<div class="stat"><div class="label">Батарея</div><div class="value">' + esc(dev.battery >= 0 ? dev.battery + '%' : '—') + '</div></div>' +
        '</div>' +
        '<div class="row-actions">' +
          '<button class="btn small" data-modal-cmd="on" data-key="' + esc(key) + '">Включить</button>' +
          '<button class="btn small" data-modal-cmd="off" data-key="' + esc(key) + '">Выключить</button>' +
          '<button class="btn small" data-modal-cmd="status" data-key="' + esc(key) + '">Статус</button>' +
          '<button class="btn small" data-modal-cmd="full_log" data-key="' + esc(key) + '">Лог</button>' +
          '<button class="btn small" data-modal-cmd="check_update" data-key="' + esc(key) + '">Обновление</button>' +
          '<button class="btn small" data-modal-cmd="identify" data-key="' + esc(key) + '">🔊 Звук</button>' +
          '<button class="btn small" data-modal-cmd="rename" data-key="' + esc(key) + '">✏️ Имя</button>' +
          '<button class="btn small" data-modal-cmd="deviceLogs" data-key="' + esc(key) + '">🧾 Аудит</button>' +
          '<button class="btn small danger" data-modal-cmd="resetDeviceToken" data-key="' + esc(key) + '">Сбросить токен</button>' +
        '</div>' +
        '<h3 style="font-size:14px;margin:16px 0 8px">Эффективные настройки устройства</h3>' +
        '<div class="effective-row"><span class="k">SMS</span><span class="v ' + (smsOn ? 'on' : 'off') + '">' + (smsOn ? 'включены' : 'выключены') + '</span></div>' +
        '<div class="effective-row"><span class="k">Мессенджеры</span><span class="v ' + (msgOn ? 'on' : 'off') + '">' + (msgOn ? 'включены' : 'выключены') + '</span></div>' +
        '<div class="effective-row"><span class="k">Каналы после звонка</span><span class="v">' + esc(eff.length ? eff.map(channelName).join(' + ') : 'ничего не отправляется') + '</span></div>' +
        '<div class="effective-row"><span class="k">Удаление / пауза</span><span class="v">' + esc((s.cleanup_mode || '—') + ' · ' + (s.pause_sec || 0) + ' с') + '</span></div>' +
        warningList(warnings) +
        '<h3 style="font-size:14px;margin:16px 0 8px">Команды</h3>' +
        ((res.commands || []).length ? res.commands.slice(0, 10).map(function (c) {
          return '<div class="row-item"><div class="grow"><div class="title">' + esc(c.command) + ' ' + commandStatus(c) + '</div><div class="muted mono">#' + esc(c.id) + ' · ' + fmtDate(c.createdAt) + '</div>' + (c.result ? '<div class="muted truncate">' + esc(c.result) + '</div>' : '') + '</div></div>';
        }).join('') : '<div class="empty">Команд нет.</div>');
      openModal('Карточка устройства', html);
      $$('[data-modal-cmd]').forEach(function (btn) {
        btn.onclick = function () {
          var cmd = btn.dataset.modalCmd;
          if (cmd === 'resetDeviceToken') {
            api('resetDeviceToken', { device_key: btn.dataset.key }).then(function () {
              toast('Токен сброшен — устройство перерегистрируется при следующей синхронизации');
            }).catch(function (e) { toast(e.message || String(e), true); });
            return;
          }
          if (cmd === 'identify') {
            api('identify', { devices: [btn.dataset.key], pattern: 1 }).then(function (r) {
              toast('Звук отправлен: ' + (r.count || 1));
            }).catch(function (e) { toast(e.message || String(e), true); });
            return;
          }
          if (cmd === 'rename') {
            var next = prompt('Новое имя устройства', dev.title || dev.model || dev.key);
            if (!next) return;
            api('rename', { device_key: btn.dataset.key, title: next }).then(function () {
              toast('Имя сохранено'); closeModal(); load();
            }).catch(function (e) { toast(e.message || String(e), true); });
            return;
          }
          if (cmd === 'deviceLogs') {
            api('deviceLogs', { device_key: btn.dataset.key, limit: 300 }).then(function (res2) {
              var body = (res2.logs || []).length ? res2.logs.map(logLine).join('') : '<div class="empty">Журнал пуст.</div>';
              openModal('Аудит устройства ' + btn.dataset.key, body);
            }).catch(function (e) { toast(e.message || String(e), true); });
            return;
          }
          sendCommand([btn.dataset.key], cmd);
          closeModal();
        };
      });
    }).catch(function (e) { toast(e.message || String(e), true); });
  }

  function publish(form) {
    var data = new FormData(form);
    var sha256 = String(data.get('sha256') || '').trim().toLowerCase();
    var payload = {
      version_code: Number(data.get('version_code')),
      version_name: String(data.get('version_name') || ''),
      url: String(data.get('url') || ''),
      sha256: sha256,
      notes: String(data.get('notes') || ''),
      mandatory: data.get('mandatory') === 'on',
      push: data.get('push') === 'on',
    };
    if (!payload.version_code || !payload.version_name) { toast('Укажите код и название версии', true); return; }
    if (sha256 && !/^[a-f0-9]{64}$/.test(sha256)) { toast('SHA-256 должен состоять из 64 hex-символов', true); return; }
    if (payload.url && !sha256) { toast('Для публикации по ссылке укажите SHA-256 APK (64 hex-символа)', true); return; }
    if (payload.url && !/^https?:\/\/\S+$/i.test(payload.url)) { toast('Ссылка на APK должна начинаться с http:// или https://', true); return; }
    if (payload.push && !payload.url) { toast('Для рассылки нужна публичная https-ссылка на APK', true); return; }
    if (payload.push) payload.devices = state.scope === 'selected' ? Array.from(state.selected) : ['*'];
    setBusy(true);
    api('publish', payload).then(function (r) {
      toast('Версия ' + payload.version_name + ' опубликована' + (r.pushed ? ', команд: ' + r.pushed.count : ''));
      form.reset();
      load();
    }).catch(function (e) { toast(e.message || String(e), true); }).finally(function () { setBusy(false); });
  }

  function saveSettings() {
    var patch = settingsDiff();
    if (!Object.keys(patch).length) { toast('Нет изменений'); return; }
    if (state.scope === 'selected' && !state.selected.size) { toast('Выберите устройства в разделе «Устройства»', true); return; }
    setBusy(true);
    api('saveSettings', {
      scope: state.scope,
      devices: state.scope === 'selected' ? Array.from(state.selected) : ['*'],
      patch: patch,
    }).then(function (r) {
      var errs = r.errors || [];
      var warns = r.warnings || r.conflicts || [];
      // Локально применяем только то, что принял сервер (r.settings), а не отправленный patch.
      if (r.settings) {
        if (!state.data) state.data = {};
        state.data.settings = r.settings;
        state.data.warnings = warns;
        state.data.conflicts = warns;
        state.data.effectiveChannels = r.effectiveChannels || effectiveChannels(r.settings);
        state.settingsInitial = Object.assign({}, r.settings);
      }
      state.dirty = false;
      renderEffective();
      var msg = 'Сохранено: применено ' + (r.applied != null ? r.applied : 1) + ' · команд ' + (r.commandCount || 0);
      if (errs.length) msg += ' · ошибок ' + errs.length;
      if (warns.length) msg += ' · предупреждений ' + warns.length;
      toast(msg, errs.length > 0);
      load();
    }).catch(function (e) {
      // Сервер отверг сохранение — правки в форме и initial не трогаем.
      toast(e.message || String(e), true);
    }).finally(function () { setBusy(false); });
  }

  function openModal(title, html) {
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = html;
    $('#modal').hidden = false;
  }
  function closeModal() { $('#modal').hidden = true; }

  // ---------- события ----------
  function bindTabs() {
    $$('#tabs .tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tab = btn.dataset.tab;
        state.tab = tab;
        $$('#tabs .tab').forEach(function (b) { b.classList.toggle('active', b === btn); });
        $$('.tab-panel').forEach(function (p) { p.classList.toggle('active', p.id === 'panel-' + tab); });
        if (tab === 'logs') loadLogs();
        if (tab === 'settings') { if (!state.dirty) fillSettings(); renderEffective(); }
      });
    });
    document.addEventListener('click', function (e) {
      var jump = e.target.closest('[data-tab-jump]');
      if (jump) {
        var tab = jump.dataset.tabJump;
        var btn = $$('#tabs .tab').filter(function (b) { return b.dataset.tab === tab; })[0];
        if (btn) btn.click();
      }
    });
  }

  function bindActions() {
    $$('[data-dev-act]').forEach(function (btn) {
      btn.onclick = function () {
        var act = btn.dataset.devAct;
        var key = btn.dataset.key;
        if (act === 'show') { showDevice(key); return; }
        sendCommand([key], act);
      };
    });
    $$('[data-bulk]').forEach(function (btn) {
      btn.onclick = function () { bulkAct(btn.dataset.bulk); };
    });
    $$('[data-ver-act]').forEach(function (btn) {
      btn.onclick = function () {
        var act = btn.dataset.verAct;
        if (act === 'delete') {
          openModal('Удалить версию?', '<p>Версия исчезнет из списка. Устройства, которые уже скачали APK, не пострадают.</p><div class="row-actions"><button class="btn danger" id="confirmDelVer">Удалить</button><button class="btn ghost" id="cancelDelVer">Отмена</button></div>');
          $('#confirmDelVer').onclick = function () {
            closeModal();
            api('deleteVersion', { id: Number(btn.dataset.id) }).then(function () { toast('Версия удалена'); load(); }).catch(function (e) { toast(e.message || String(e), true); });
          };
          $('#cancelDelVer').onclick = closeModal;
          return;
        }
        var keys = act === 'pushSelected' ? Array.from(state.selected) : ['*'];
        if (act === 'pushSelected' && !keys.length) { toast('Сначала выберите устройства', true); return; }
        setBusy(true);
        api('pushVersion', { version_code: Number(btn.dataset.code), devices: keys })
          .then(function (r) { toast('Обновление разослано: ' + ((r.pushed && r.pushed.count) || keys.length)); load(); })
          .catch(function (e) { toast(e.message || String(e), true); })
          .finally(function () { setBusy(false); });
      };
    });
    $$('[data-act="load"]').forEach(function (btn) { btn.onclick = load; });
  }

  function bindStatic() {
    $('#refreshBtn').onclick = load;
    $('#selectAllBtn').onclick = function () {
      var list = filteredDevices();
      var allSelected = list.every(function (d) { return state.selected.has(d.key); });
      list.forEach(function (d) { if (allSelected) state.selected.delete(d.key); else state.selected.add(d.key); });
      renderDevices();
    };
    $('#deviceSearch').addEventListener('input', renderDevices);
    $('#logDeviceFilter').addEventListener('change', function () { state.logsFilter = $('#logDeviceFilter').value; loadLogs(); });
    $$('#scopeSwitch .seg').forEach(function (btn) {
      btn.onclick = function () {
        state.scope = btn.dataset.scope;
        $$('#scopeSwitch .seg').forEach(function (b) { b.classList.toggle('active', b === btn); });
      };
    });
    $('#saveSettingsBtn').onclick = saveSettings;
    $('#resetSettingsBtn').onclick = function () {
      state.settingsInitial = Object.assign({}, (state.data && state.data.settings) || {});
      state.dirty = false;
      fillSettings();
      renderEffective();
      toast('Черновик сброшен');
    };
    $('#publishForm').addEventListener('submit', function (e) { e.preventDefault(); publish(e.target); });
    $('#modalClose').onclick = closeModal;
    $('#modal').addEventListener('click', function (e) { if (e.target === $('#modal')) closeModal(); });
    $$('[data-setting]').forEach(function (el) {
      // Значения подставляются в fillSettings.
    });
  }

  function init() {
    if (tg) {
      try { tg.ready(); } catch (e) {}
      try { tg.expand(); } catch (e) {}
      try { tg.setHeaderColor && tg.setHeaderColor('secondary_bg_color'); } catch (e) {}
      try { tg.setBackgroundColor && tg.setBackgroundColor('bg_color'); } catch (e) {}
    }
    bindTabs();
    bindStatic();
    load();
    if (state.demo) {
      var banner = document.createElement('div');
      banner.className = 'pill';
      banner.style.margin = '0 0 10px';
      banner.textContent = 'Демо-режим: данные из примера, сервер не вызывается';
      $('.content').prepend(banner);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();