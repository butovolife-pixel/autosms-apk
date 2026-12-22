import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const base = path.resolve(here, '..', '..', 'project', 'Avtosms-1.62.2', 'src', 'app', 'src', 'main', 'java', 'ru', 'ot', 'autosms');
const read = (name) => fs.readFileSync(path.join(base, name), 'utf8');
let bad = 0;
function need(name, re, text) {
  if (re.test(text)) { console.log('ok  ' + name); }
  else { console.log('FAIL ' + name); bad++; }
}
const sms = read('SmsSender.kt');
const broadcast = read('BroadcastActivity.kt');
const dispatch = read('MessengerDispatcher.kt');
const cloud = read('CloudLink.kt');
const service = read('MessengerAutoService.kt');
need('SMS receiver EXPORTED', /ContextCompat\.RECEIVER_EXPORTED/, sms);
if (/ContextCompat\.RECEIVER_NOT_EXPORTED/.test(sms)) { console.log('FAIL SMS receiver NOT_EXPORTED still present'); bad++; }
need('SMS permission preflight', /SmsSender\.hasPermission\(this\)/, broadcast);
need('Master toggles respected', /val messengerEnabled = Prefs\.messengerEnabled/, broadcast);
need('No silent no-channel send', /disabledParts\.isNotEmpty\(\) && \(!wantSms && !channelMessenger\)/, broadcast);
need('SMS Stats success', /Stats\.inc\(Stats\.SMS_SENT\)/, broadcast);
need('SMS SendStats success', /SendStats\.record\(app, SendStats\.SMS\)/, broadcast);
need('SMS error stats', /SendStats\.record\(app, SendStats\.ERRORS\)/, broadcast);
need('SMS journal result', /Journal\.append\(app, Journal\.ACTION_SMS, Journal\.RESULT_(OK|ERROR)/, broadcast);
need('Broadcast job has batch', /batch = broadcastId/, broadcast);
need('Broadcast job queue', /PendingQueue\.addUnique\(app, job\)/, broadcast);
need('Broadcast job alarm', /MessengerDispatcher\.schedule\(app, merged \?: job\)/, broadcast);
need('Manual batch bypass running', /!Prefs\.running && job\.batch\.isBlank\(\)/, dispatch);
need('Manual batch bypass skipProcessed', /Prefs\.skipProcessed && job\.batch\.isBlank\(\)/, dispatch);
need('Manual batch bypass cached chat', /Prefs\.skipIfChatExists && !job\.scan && job\.batch\.isBlank\(\)/, dispatch);
need('Manual batch bypass live chat', /if \(Prefs\.skipIfChatExists && job\.batch\.isBlank\(\)\)/, dispatch);
need('Journal sends newest entries', /fresh\.takeLast\(300\)/, cloud);
need('Dispatcher passes batch to automation', /putExtra\(EXTRA_BATCH, job\.batch\)/, dispatch);
need('Automation keeps batch window open', /if \(req\.batch\.isNotBlank\(\)\)/, service);
need('Deletion only for own message', /удалить у себя/i, service);
console.log(bad === 0 ? 'BROADCAST VERIFY OK' : ('BROADCAST VERIFY FAILED: ' + bad));
process.exit(bad === 0 ? 0 : 1);