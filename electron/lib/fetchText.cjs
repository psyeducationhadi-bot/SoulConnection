'use strict';
const http = require('http');
const https = require('https');

// A subscription body is a list of config links. Even a very generous provider
// is a few hundred kilobytes; anything past this is either a mistake or a
// server feeding us something else entirely. Without a cap the response is
// concatenated into memory unbounded -- one wrong URL (a video, a log stream,
// a `/dev/urandom` endpoint) and the main process dies with an allocation
// failure, taking a live tunnel down with it. Enforced as the bytes arrive,
// not after, which is the only point at which it is still a limit.
const MAX_BYTES = 8 * 1024 * 1024;

const tls = require('tls');

// Everything thrown here reaches the renderer through a rejected invoke() and
// is shown to the user verbatim, so it is written in the language the UI is
// written in. These used to be English and were displayed as-is in a Persian
// dialog.
function readResponseBody(res, req, resolve, reject) {
  // Refuse before reading a byte when the server has told us how big it is.
  const declared = Number(res.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    res.resume();
    return reject(new Error('پاسخ ساب‌اسکریپشن بیش از حد بزرگ است'));
  }

  const chunks = [];
  let size = 0;
  res.on('data', (c) => {
    size += c.length;
    if (size > MAX_BYTES) {
      // destroy() ends the socket; the 'error' handler below would then
      // report the abort, so settle first and let the rejection stand.
      res.destroy();
      if (req) req.destroy();
      reject(new Error('پاسخ ساب‌اسکریپشن بیش از حد بزرگ است'));
      return;
    }
    chunks.push(c);
  });
  res.on('end', () => resolve({ text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
  res.on('error', () => reject(new Error('ارتباط با سرور ساب‌اسکریپشن قطع شد')));
}

function handleRedirect(res, target, timeoutMs, redirectsLeft, opts, resolve, reject) {
  res.resume();
  let next;
  try {
    next = new URL(res.headers.location, target);
  } catch {
    return reject(new Error('آدرس ساب‌اسکریپشن معتبر نیست'));
  }
  // A redirect is chosen by the server, not the user, so it gets checked
  // like any other untrusted input: without this an http(s) URL could
  // hand us a `file://` target and we would follow it.
  if (next.protocol !== 'http:' && next.protocol !== 'https:') {
    return reject(new Error('فقط آدرس‌های http و https پشتیبانی می‌شوند'));
  }
  fetchTextDirect(next.toString(), timeoutMs, redirectsLeft - 1, opts).then(resolve, reject);
}

function fetchViaHttpProxy(target, proxyPort, timeoutMs, redirectsLeft, opts) {
  return new Promise((resolve, reject) => {
    const port = Number(proxyPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return reject(new Error('اتصال به سرور ساب‌اسکریپشن برقرار نشد'));
    }
    const headers = { 'User-Agent': 'SoulConnection/1.0', Host: target.host };
    const reqOpts = { host: '127.0.0.1', port, timeout: timeoutMs };

    if (target.protocol === 'http:') {
      const req = http.request({ ...reqOpts, method: 'GET', path: target.toString(), headers }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
          return handleRedirect(res, target, timeoutMs, redirectsLeft, opts, resolve, reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`دریافت ساب‌اسکریپشن ناموفق بود (کد ${res.statusCode})`));
        }
        readResponseBody(res, req, resolve, reject);
      });
      req.on('timeout', () => req.destroy(new Error('زمان درخواست ساب‌اسکریپشن تمام شد')));
      req.on('error', (err) => reject(new Error(err.message === 'زمان درخواست ساب‌اسکریپشن تمام شد'
        ? err.message
        : 'اتصال به سرور ساب‌اسکریپشن برقرار نشد')));
      req.end();
      return;
    }

    const targetPort = target.port || '443';
    const connectReq = http.request({
      ...reqOpts,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
    });
    let settled = false;
    const fail = (msg) => {
      if (settled) return;
      settled = true;
      reject(new Error(msg));
    };
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return fail('اتصال به سرور ساب‌اسکریپشن برقرار نشد');
      }
      const tlsSocket = tls.connect({ socket, servername: target.hostname });
      const req = https.request({
        createConnection: () => tlsSocket,
        hostname: target.hostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers,
        timeout: timeoutMs,
      }, (resp) => {
        if (settled) return;
        if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location && redirectsLeft > 0) {
          settled = true;
          return handleRedirect(resp, target, timeoutMs, redirectsLeft, opts, resolve, reject);
        }
        if (resp.statusCode !== 200) {
          resp.resume();
          return fail(`دریافت ساب‌اسکریپشن ناموفق بود (کد ${resp.statusCode})`);
        }
        settled = true;
        readResponseBody(resp, req, resolve, reject);
      });
      req.on('timeout', () => req.destroy(new Error('زمان درخواست ساب‌اسکریپشن تمام شد')));
      req.on('error', (err) => fail(err.message === 'زمان درخواست ساب‌اسکریپشن تمام شد'
        ? err.message
        : 'اتصال به سرور ساب‌اسکریپشن برقرار نشد'));
      req.end();
    });
    connectReq.on('timeout', () => connectReq.destroy(new Error('زمان درخواست ساب‌اسکریپشن تمام شد')));
    connectReq.on('error', (err) => fail(err.message === 'زمان درخواست ساب‌اسکریپشن تمام شد'
      ? err.message
      : 'اتصال به سرور ساب‌اسکریپشن برقرار نشد'));
    connectReq.end();
  });
}

function fetchTextDirect(url, timeoutMs = 15000, redirectsLeft = 5, opts = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      return reject(new Error('آدرس ساب‌اسکریپشن معتبر نیست'));
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return reject(new Error('فقط آدرس‌های http و https پشتیبانی می‌شوند'));
    }
    if (opts && opts.useProxyOnly && opts.proxyPort) {
      return fetchViaHttpProxy(target, opts.proxyPort, timeoutMs, redirectsLeft, opts).then(resolve, reject);
    }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.get(target, { timeout: timeoutMs, headers: { 'User-Agent': 'SoulConnection/1.0' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
        return handleRedirect(res, target, timeoutMs, redirectsLeft, opts, resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`دریافت ساب‌اسکریپشن ناموفق بود (کد ${res.statusCode})`));
      }
      readResponseBody(res, req, resolve, reject);
    });
    req.on('timeout', () => req.destroy(new Error('زمان درخواست ساب‌اسکریپشن تمام شد')));
    req.on('error', (err) => reject(new Error(err.message === 'زمان درخواست ساب‌اسکریپشن تمام شد'
      ? err.message
      : 'اتصال به سرور ساب‌اسکریپشن برقرار نشد')));
  });
}

async function fetchText(url, timeoutMs = 15000, redirectsLeft = 5, opts = {}) {
  try {
    return await fetchTextDirect(url, timeoutMs, redirectsLeft, opts);
  } catch (err) {
    if (opts && opts.fallbackProxyPort && !opts.useProxyOnly) {
      return fetchTextDirect(url, timeoutMs, redirectsLeft, {
        ...opts,
        proxyPort: opts.fallbackProxyPort,
        useProxyOnly: true,
      });
    }
    throw err;
  }
}

module.exports = { fetchText, fetchViaHttpProxy, MAX_BYTES };
