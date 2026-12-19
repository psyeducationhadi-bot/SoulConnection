'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildXrayConfig, TUN_MTU } = require('../electron/lib/xrayConfig.cjs');
const { Telemetry } = require('../electron/vpn/telemetry.cjs');
const { createSession } = require('../electron/vpn/session.cjs');
const { DEFAULT_PROBE_URL, FALLBACK_PROBE_URLS } = require('../electron/lib/proxyPing.cjs');
const { parseMany } = require('../electron/lib/parsers.cjs');
const { pruneLegacyUpdaterCache } = require('../electron/lib/update/paths.cjs');
const { getProfile } = require('../electron/lib/shield/profiles.cjs');
const { ReconnectPolicy } = require('../electron/vpn/reconnect.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const vlessProfile = {
  id: 'opt-1',
  name: 'OptServer',
  address: 'example.com',
  port: 443,
  protocol: 'vless',
  uuid: '11111111-2222-3333-4444-555555555555',
  network: 'tcp',
  security: 'tls',
  sni: 'example.com',
};

test('xrayConfig sets tuned policy.levels[0] even without apiPort', () => {
  const cfg = buildXrayConfig(vlessProfile, { mode: 'tun' });
  assert.ok(cfg.policy && cfg.policy.levels && cfg.policy.levels[0]);
  assert.equal(cfg.policy.levels[0].connIdle, 60);
  assert.equal(cfg.policy.levels[0].handshake, 4);
  assert.equal(cfg.policy.levels[0].uplinkOnly, 1);
  assert.equal(cfg.policy.levels[0].downlinkOnly, 2);
});

test('xrayConfig keeps policy.levels[0] when apiPort adds policy.system', () => {
  const cfg = buildXrayConfig(vlessProfile, { mode: 'tun', apiPort: 10810 });
  assert.equal(cfg.policy.levels[0].connIdle, 60);
  assert.equal(cfg.policy.system.statsOutboundUplink, true);
  assert.equal(cfg.policy.system.statsOutboundDownlink, true);
});

test('xrayConfig uses TUN_MTU 1400, routeOnly sniffing, reject nonIPQuery, and blocks noisy UDP ports', () => {
  assert.equal(TUN_MTU, 1400);
  const cfg = buildXrayConfig(vlessProfile, { mode: 'tun' });
  const tun = cfg.inbounds.find((i) => i.protocol === 'tun');
  assert.equal(tun.settings.MTU, 1400);
  assert.equal(tun.sniffing.routeOnly, true);

  const dnsOut = cfg.outbounds.find((o) => o.tag === 'dns-out');
  assert.equal(dnsOut.settings.nonIPQuery, 'reject');

  const blockRule = cfg.routing.rules.find((r) => r.outboundTag === 'block' && r.network === 'udp');
  assert.ok(blockRule && String(blockRule.port).includes('443') && String(blockRule.port).includes('5353'));
});

test('xrayConfig adds sockopt tuning and preserves dialerProxy', () => {
  const cfg = buildXrayConfig(vlessProfile, { mode: 'proxy', shield: 'tlshello-fine' });
  const proxy = cfg.outbounds.find((o) => o.tag === 'proxy');
  assert.equal(proxy.streamSettings.sockopt.tcpNoDelay, true);
  assert.equal(proxy.streamSettings.sockopt.tcpKeepAliveIdle, 30);
  assert.equal(proxy.streamSettings.sockopt.tcpKeepAliveInterval, 15);
  assert.equal(proxy.streamSettings.sockopt.dialerProxy, 'shield-dialer');
});

test('xrayConfig skipGeoRules avoids geoip rules and uses AsIs domainStrategy', () => {
  const cfg = buildXrayConfig(vlessProfile, { mode: 'proxy', skipGeoRules: true });
  assert.equal(cfg.routing.rules.length, 0);
  assert.equal(cfg.routing.domainStrategy, 'AsIs');
});

test('xrayConfig splitDns uses domain:ir and dnsFallback appends secondary DoH', () => {
  const cfg = buildXrayConfig(vlessProfile, {
    mode: 'tun',
    dnsServers: ['9.9.9.9'],
    dnsFallback: true,
    splitDns: true,
  });
  const doh = cfg.dns.servers.filter((s) => typeof s === 'string');
  assert.deepEqual(doh, ['https://9.9.9.9/dns-query', 'https://8.8.8.8/dns-query']);
  const irRule = cfg.dns.servers.find((s) => typeof s === 'object' && Array.isArray(s.domains) && s.domains.includes('domain:ir'));
  assert.ok(irRule);
  assert.equal(irRule.address, 'localhost');
});

test('Telemetry setHidden pauses and resumes trafficPoller cleanly without losing session', () => {
  const telemetry = new Telemetry({
    getSettings: () => ({ httpHost: '127.0.0.1', httpUsername: '', httpPassword: '' }),
    proxyPing: async () => 50,
    createStatsClient: () => ({
      queryOutboundTraffic: async () => ({ uplink: 100, downlink: 200 }),
      close: () => {},
    }),
    getLifetimeBytes: () => 0,
    emit: () => {},
  });
  const s = createSession({
    profileId: 'p1',
    mode: 'proxy',
    ports: { socksPort: 10808, httpPort: 10809, apiPort: 10810, probeHttpPort: 10809 },
  });
  telemetry.attach(s);
  assert.ok(telemetry.trafficPoller.timer);
  telemetry.setHidden(true);
  assert.equal(telemetry.trafficPoller.timer, null);
  telemetry.setHidden(false);
  assert.ok(telemetry.trafficPoller.timer);
  telemetry.detach();
});

test('parsers preserve ss:// plugin query param', () => {
  const creds = Buffer.from('aes-256-gcm:secretpass').toString('base64url');
  const [p] = parseMany(`ss://${creds}@1.2.3.4:8388/?plugin=obfs-local%3Bobfs%3Dhttp#MySS`);
  assert.ok(p);
  assert.equal(p.protocol, 'shadowsocks');
  assert.equal(p.plugin, 'obfs-local;obfs=http');
});

test('proxyPing exports default and fallback probe URLs', () => {
  assert.equal(DEFAULT_PROBE_URL, 'http://www.gstatic.com/generate_204');
  assert.ok(FALLBACK_PROBE_URLS.includes('http://cp.cloudflare.com/generate_204'));
});

test('xrayConfig respects custom tunMtu within bounds and falls back otherwise', () => {
  const valid = buildXrayConfig(vlessProfile, { mode: 'tun', tunMtu: 1360 });
  assert.equal(valid.inbounds.find((i) => i.protocol === 'tun').settings.MTU, 1360);

  const tooLow = buildXrayConfig(vlessProfile, { mode: 'tun', tunMtu: 500 });
  assert.equal(tooLow.inbounds.find((i) => i.protocol === 'tun').settings.MTU, TUN_MTU);

  const tooHigh = buildXrayConfig(vlessProfile, { mode: 'tun', tunMtu: 9000 });
  assert.equal(tooHigh.inbounds.find((i) => i.protocol === 'tun').settings.MTU, TUN_MTU);
});

test('pruneLegacyUpdaterCache removes stale updater artifacts safely', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-upd-'));
  const legacyDir = path.join(tmp, 'soul-connection-updater');
  fs.mkdirSync(path.join(legacyDir, 'pending'), { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'installer.exe'), 'dummy');
  fs.writeFileSync(path.join(legacyDir, 'installer.exe.blockmap'), 'dummy');
  fs.writeFileSync(path.join(legacyDir, 'keep.txt'), 'keep');

  const removed = pruneLegacyUpdaterCache(tmp);
  assert.equal(removed, 3);
  assert.equal(fs.existsSync(path.join(legacyDir, 'installer.exe')), false);
  assert.equal(fs.existsSync(path.join(legacyDir, 'pending')), false);
  assert.equal(fs.existsSync(path.join(legacyDir, 'keep.txt')), true);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('xrayConfig sets tls fingerprint fallback, grpc keep-alive, direct UseIPv4, and preserves ws ?ed=', () => {
  const tlsCfg = buildXrayConfig({ ...vlessProfile, fingerprint: '' }, { mode: 'proxy' });
  const tlsProxy = tlsCfg.outbounds.find((o) => o.tag === 'proxy');
  assert.equal(tlsProxy.streamSettings.tlsSettings.fingerprint, 'chrome');
  assert.equal(tlsCfg.outbounds.find((o) => o.tag === 'direct').settings.domainStrategy, 'UseIPv4');

  const grpcCfg = buildXrayConfig({ ...vlessProfile, network: 'grpc', serviceName: 'svc' }, { mode: 'proxy' });
  const grpcSettings = grpcCfg.outbounds.find((o) => o.tag === 'proxy').streamSettings.grpcSettings;
  assert.equal(grpcSettings.idle_timeout, 60);
  assert.equal(grpcSettings.health_check_timeout, 20);

  const wsCfg = buildXrayConfig({ ...vlessProfile, network: 'ws', path: '/ws?ed=2048' }, { mode: 'proxy' });
  assert.equal(wsCfg.outbounds.find((o) => o.tag === 'proxy').streamSettings.wsSettings.path, '/ws?ed=2048');
});

test('shield profiles include tlshello-mid balanced profile', () => {
  const mid = getProfile('tlshello-mid');
  assert.ok(mid);
  assert.deepEqual(mid.settings.fragment, { packets: 'tlshello', length: '50-100', interval: '5-10' });
});

test('ReconnectPolicy supports bounded jitter when enabled', () => {
  const low = new ReconnectPolicy({ baseDelayMs: 2000, jitter: 0.2, random: () => 0 });
  assert.equal(low.next().delayMs, 1600);
  const high = new ReconnectPolicy({ baseDelayMs: 2000, jitter: 0.2, random: () => 1 });
  assert.equal(high.next().delayMs, 2400);
});

test('buildDispatchConfig preserves custom tunMtu in tunnel mode', () => {
  const cfg = buildXrayConfig(vlessProfile, {
    mode: 'tun',
    tunMtu: 1380,
    dispatchPorts: { proxySocks: 20001, proxyHttp: 20002, directSocks: 20003, directHttp: 20004 },
  });
  const tun = cfg.inbounds.find((i) => i.protocol === 'tun');
  assert.ok(tun);
  assert.equal(tun.settings.MTU, 1380);
});
