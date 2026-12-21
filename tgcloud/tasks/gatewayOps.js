// Точка входа для Cloudflare Worker через manage /run.
import runGateway from '../lib/gatewayOps.js';

export default async function (input) {
  return runGateway(input);
}
