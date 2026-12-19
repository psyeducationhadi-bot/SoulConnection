'use strict';
const http = require('http');

// Measures real round-trip latency through the local HTTP proxy inbound,
// i.e. the latency actually experienced by traffic going through the tunnel.
// `host`/credentials come from the user's Network settings -- probing the
// wrong address, or omitting configured proxy auth, measures nothing useful
// (an unauthenticated request is answered locally with a 407 in microseconds).
const DEFAULT_PROBE_URL = 'http://www.gstatic.com/generate_204';
const FALLBACK_PROBE_URLS = [
  'http://www.gstatic.com/generate_204',
  'http://cp.cloudflare.com/generate_204',
];

function parseProbeUrl(raw) {
  try {
    const u = new URL(raw || DEFAULT_PROBE_URL);
    if (u.protocol === 'http:') return { url: u.toString(), hostHeader: u.host };
  } catch { /* fallback below */ }
  return { url: DEFAULT_PROBE_URL, hostHeader: 'www.gstatic.com' };
}

function proxyPing({ host = '127.0.0.1', port, username, password, probeUrl } = {}, timeoutMs = 12000) {
  const probe = parseProbeUrl(probeUrl);
  return new Promise((resolve) => {
    const start = Date.now();
    let settled = false;
    const finish = (ms) => {
      if (settled) return;
      settled = true;
      resolve(ms);
    };

    const headers = { Host: probe.hostHeader, Connection: 'close' };
    if (username) {
      const token = Buffer.from(`${username}:${password || ''}`, 'utf8').toString('base64');
      headers['Proxy-Authorization'] = `Basic ${token}`;
    }

    const req = http.request({
      host,
      port,
      method: 'GET',
      path: probe.url,
      headers,
      timeout: timeoutMs,
    }, (res) => {
      res.resume();
      // Anything the proxy rejects locally (407 auth, 403 routing block) never
      // crossed the tunnel, so its timing is meaningless -- report "no answer"
      // rather than a flattering sub-millisecond number.
      const rejectedLocally = res.statusCode === 407 || res.statusCode === 403;
      res.on('end', () => finish(rejectedLocally ? -1 : Date.now() - start));
      res.on('error', () => finish(-1));
    });

    req.on('timeout', () => { req.destroy(); finish(-1); });
    req.on('error', () => finish(-1));
    req.end();
  });
}

module.exports = { proxyPing, DEFAULT_PROBE_URL, FALLBACK_PROBE_URLS };
