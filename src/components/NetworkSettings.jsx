import React, { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { Section, Toggle, TextField, PasswordField, PortField, BypassField, isValidHost } from './settingsPrimitives.jsx';
import { ConfirmModal } from './ManageModals.jsx';

const PROTO_DEFAULTS = {
  socks: { host: '127.0.0.1', port: 10808, username: '', password: '' },
  http: { host: '127.0.0.1', port: 10809, username: '', password: '' },
};

const PROTO_LABEL = { socks: 'SOCKS5', http: 'HTTP' };

const hostValidate = (v) => (isValidHost(v) ? null : 'آدرس IP یا دامنه معتبر نیست');

// Tunnel-mode resolvers. Only plain IPv4 is accepted: these are handed to the
// Windows adapter and re-issued by xray over DoH, and a hostname there would
// need resolving by the very resolver being configured.
const IPV4_ONLY = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function dnsValidate(v) {
  const parts = String(v || '').split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null; // empty falls back to the built-in defaults
  if (parts.length > 4) return 'حداکثر ۴ آدرس';
  for (const p of parts) {
    const m = p.match(IPV4_ONLY);
    if (!m || !m.slice(1).every((o) => Number(o) >= 0 && Number(o) <= 255)) {
      return `«${p}» آدرس IPv4 معتبر نیست`;
    }
  }
  return null;
}

function TestResult({ state }) {
  if (!state || state.status === 'idle') return null;
  if (state.status === 'testing') {
    return <span className="net-test-result testing"><span className="spin" aria-hidden="true" /> در حال تست…</span>;
  }
  if (state.status === 'ok') {
    return <span className="net-test-result ok"><Icon name="check" size={12} /> متصل{state.ms != null ? ` — ${state.ms}ms` : ''}</span>;
  }
  return <span className="net-test-result fail"><Icon name="info" size={12} /> {state.message || 'ناموفق'}</span>;
}

function ProxyLogFeed({ logs }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [logs.length]);
  if (!logs.length) {
    return <div className="net-log-empty">هنوز رویدادی ثبت نشده — پس از اتصال به یک سرور، لاگ‌های زنده‌ی پروکسی اینجا نمایش داده می‌شوند.</div>;
  }
  // `l.seq` (assigned once, on arrival) rather than the array index: the feed
  // is a sliding window, so every index shifts as a line arrives and React
  // rebuilds all eighty rows instead of appending one -- visible as the whole
  // feed flickering on every event during a busy connect.
  return (
    <div className="feed net-log-feed" ref={ref}>
      {logs.slice(-80).map((l) => (
        <div key={l.seq} className="feed-line net-log-line">
          <span className="feed-dot" aria-hidden="true" />
          <span className="feed-t mono">{new Date(l.t).toLocaleTimeString('fa-IR-u-nu-latn', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
          <span className="feed-msg mono">{l.text}</span>
        </div>
      ))}
    </div>
  );
}

// The live system-proxy readout. Every line here comes from a fresh read of the
// Windows registry in the main process -- intent and reality are shown
// separately on purpose, because the whole class of bug this replaces was the
// UI reporting one while the machine was in the other.
function SystemProxyRow({ status, connectionMode, busy, onSetDesired, onSync }) {
  const s = status || {};
  const tunIdle = connectionMode === 'tun' && !s.active && !s.foreign && !s.lastError && !s.pending;
  const tone = s.active ? 'connected' : s.pending || s.lastError ? 'connecting' : tunIdle ? 'na' : '';

  let hint;
  if (s.lastError) {
    hint = s.lastError;
  } else if (s.active) {
    hint = `فعال — ویندوز از ${s.host}:${s.port} استفاده می‌کند`;
  } else if (s.foreign) {
    hint = `پروکسی دیگری روی سیستم فعال است (${s.server || '—'}) — دست نخورده باقی می‌ماند`;
  } else if (s.pending && !s.tunnelUp) {
    hint = 'در انتظار اتصال — به‌محض وصل‌شدن به سرور، خودکار اعمال می‌شود';
  } else if (s.pending) {
    hint = 'در حال اعمال…';
  } else if (connectionMode === 'tun') {
    hint = 'غیرفعال — در حالت تانل کامل، ترافیک مستقیماً از تانل عبور می‌کند';
  } else {
    hint = 'غیرفعال — ترافیک ویندوز از تانل عبور نمی‌کند';
  }

  return (
    <div className="setting-row">
      <div className="setting-text">
        <span className="setting-label net-status-label">
          <span className={`status-dot ${tone}`} />
          پروکسی سیستم ویندوز
          {s.active && <span className="net-verified" title="این وضعیت از رجیستری ویندوز خوانده شده است"><Icon name="check" size={11} /> تأییدشده</span>}
        </span>
        <span className={`setting-hint ${s.lastError ? 'error' : ''}`}>{hint}</span>
        {s.pac && (
          <span className="setting-hint error">
            یک اسکریپت PAC روی ویندوز تنظیم شده و بر پروکسی دستی اولویت دارد
          </span>
        )}
      </div>
      <div className="net-btn-row">
        <button className="btn icon-inline-btn" onClick={onSync} disabled={busy} title="خواندن دوباره‌ی وضعیت واقعی از ویندوز">
          <Icon name="refresh" size={13} /> بررسی
        </button>
        {/* The switch is intent. It stays where the user put it even with no
            tunnel up -- the hint above explains what is actually happening. */}
        <button
          className={`switch ${s.desired ? 'on' : ''}`}
          onClick={() => onSetDesired(!s.desired)}
          disabled={busy}
          role="switch"
          aria-checked={!!s.desired}
          aria-label="پروکسی سیستم ویندوز"
          type="button"
        >
          <span className="knob" />
        </button>
      </div>
    </div>
  );
}

export default function NetworkSettings({
  settings, connectionState, connectionMode, systemProxy, killSwitchBlocking,
  onUpdate, onUpdateChecked, onSystemProxySetDesired, onSystemProxySync, onOpenProxyFolder, onResetNetworkDefaults,
}) {
  const [proto, setProto] = useState('socks');
  const [testState, setTestState] = useState({ socks: { status: 'idle' }, http: { status: 'idle' } });
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState([]);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [resources, setResources] = useState(null);
  const [resourcesBusy, setResourcesBusy] = useState(false);
  const [leakResult, setLeakResult] = useState(null);
  const [leakBusy, setLeakBusy] = useState(false);
  const portsLocked = connectionState !== 'disconnected';
  const localProxyRunning = connectionState === 'connected';

  // Log lines carry no id of their own, and two events can share a millisecond,
  // so identity is minted here -- once, on arrival -- and the feed keys on it.
  const seqRef = useRef(0);
  const stamp = useCallback((entry) => ({ ...entry, seq: (seqRef.current += 1) }), []);

  useEffect(() => {
    let cancelled = false;
    window.soul.getRecentProxyLogs?.()
      .then((initial) => { if (!cancelled) setLogs((initial || []).map(stamp)); })
      .catch(() => {});
    const off = window.soul.onProxyLog?.((entry) => {
      setLogs((prev) => [...prev, stamp(entry)].slice(-300));
    });
    return () => { cancelled = true; off && off(); };
  }, [stamp]);

  // The "back to idle" timer has to be cancellable: leaving the Settings tab
  // (or switching protocol) three seconds after a test used to leave it running
  // against a component that had gone, and firing it would resurrect an idle
  // state over whatever the user had started since.
  const resetTimers = useRef({});
  useEffect(() => () => { Object.values(resetTimers.current).forEach(clearTimeout); }, []);

  async function handleTest(p) {
    if (resetTimers.current[p]) clearTimeout(resetTimers.current[p]);
    setTestState((s) => ({ ...s, [p]: { status: 'testing' } }));
    try {
      const res = await window.soul.testProxyConnection(p);
      setTestState((s) => ({ ...s, [p]: { status: res.ok ? 'ok' : 'fail', message: res.message, ms: res.ms } }));
    } catch (err) {
      setTestState((s) => ({ ...s, [p]: { status: 'fail', message: err.message } }));
    } finally {
      resetTimers.current[p] = setTimeout(() => {
        delete resetTimers.current[p];
        setTestState((s) => ({ ...s, [p]: { status: 'idle' } }));
      }, 3000);
    }
  }

  async function handleResetProto(p) {
    const d = PROTO_DEFAULTS[p];
    const prefix = p === 'socks' ? 'socks' : 'http';
    try {
      await onUpdateChecked({
        [`${prefix}Host`]: d.host,
        [`${prefix}Port`]: d.port,
        [`${prefix}Username`]: d.username,
        [`${prefix}Password`]: d.password,
      });
    } catch {
      /* toast already shown by onUpdateChecked */
    }
  }

  async function handleSetDesired(v) {
    setBusy(true);
    try { await onSystemProxySetDesired(v); } finally { setBusy(false); }
  }
  async function handleSync() {
    setBusy(true);
    try { await onSystemProxySync(); } finally { setBusy(false); }
  }

  async function handleCheckResources() {
    setResourcesBusy(true);
    try {
      const res = await window.soul.getNetworkResources?.();
      setResources(res || { running: false });
    } catch {
      setResources({ running: false });
    } finally {
      setResourcesBusy(false);
    }
  }

  async function handleLeakTest() {
    setLeakBusy(true);
    try {
      const res = await window.soul.runLeakTest?.();
      setLeakResult(res || null);
    } catch (err) {
      setLeakResult({ error: err.message || 'تست ناموفق بود' });
    } finally {
      setLeakBusy(false);
    }
  }

  const prefix = proto === 'socks' ? 'socks' : 'http';

  return (
    <>
      <Section
        title="Kill Switch"
        icon="shield"
        description="جلوگیری کامل از نشت ترافیک هنگام قطع‌شدن VPN"
      >
        <Toggle
          label="فعال‌سازی Kill Switch"
          hint={killSwitchBlocking
            ? 'فعال — در حال حاضر تمام ترافیک اینترنت مسدود است چون تانل وصل نیست'
            : 'با قطع‌شدن ناگهانی اتصال، تغییر کانفیگ یا هر نوع افت اتصال، تمام ترافیک اینترنت سیستم مسدود می‌شود تا هیچ داده‌ای بیرون از تانل ارسال نشود؛ فعال‌سازی نیاز به دسترسی مدیر (UAC) دارد.'}
          checked={!!settings.killSwitchEnabled}
          onChange={(v) => onUpdate({ killSwitchEnabled: v })}
        />
        {killSwitchBlocking && (
          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-label killswitch-active-label">
                <span className="status-dot blocking" />
                در حال مسدودسازی ترافیک
              </span>
              <span className="setting-hint">برای بازگرداندن فوری اینترنت، Kill Switch را خاموش کن یا دوباره به یک سرور وصل شو.</span>
            </div>
          </div>
        )}
      </Section>

      <Section title="وضعیت شبکه" icon="signal" description="پروکسی محلی و پروکسی سیستم ویندوز">
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label net-status-label">
              <span className={`status-dot ${localProxyRunning ? 'connected' : ''}`} />
              سرویس پروکسی محلی
            </span>
            <span className="setting-hint">{localProxyRunning ? 'در حال اجرا' : 'متوقف — برای اجرا به یک سرور وصل شو'}</span>
          </div>
        </div>
        <SystemProxyRow
          status={systemProxy}
          connectionMode={connectionMode}
          busy={busy}
          onSetDesired={handleSetDesired}
          onSync={handleSync}
        />
      </Section>

      <Section title="پروکسی محلی — تنظیم دستی" icon="wifi" description="آدرس، پورت و احراز هویت اختیاری برای SOCKS5 و HTTP">
        <div className="tabs net-proto-tabs">
          <button className={`tab ${proto === 'socks' ? 'active' : ''}`} onClick={() => setProto('socks')}>SOCKS5</button>
          <button className={`tab ${proto === 'http' ? 'active' : ''}`} onClick={() => setProto('http')}>HTTP</button>
        </div>

        <TextField
          label="آدرس Host/IP"
          value={settings[`${prefix}Host`]}
          disabled={portsLocked}
          placeholder="127.0.0.1"
          hint="می‌تواند IP یا دامنه باشد؛ 0.0.0.0 یعنی در شبکه‌ی محلی هم قابل‌دسترس باشد"
          validate={hostValidate}
          onCommit={(v) => onUpdateChecked({ [`${prefix}Host`]: v })}
        />
        <PortField
          label={`پورت ${PROTO_LABEL[proto]}`}
          value={settings[`${prefix}Port`]}
          disabled={portsLocked}
          onCommit={(v) => onUpdateChecked({ [`${prefix}Port`]: v })}
        />
        <TextField
          label="نام کاربری (اختیاری)"
          value={settings[`${prefix}Username`]}
          disabled={portsLocked}
          placeholder="—"
          onCommit={(v) => onUpdateChecked({ [`${prefix}Username`]: v })}
        />
        <PasswordField
          label="رمز عبور (اختیاری)"
          value={settings[`${prefix}Password`]}
          disabled={portsLocked}
          onCommit={(v) => onUpdateChecked({ [`${prefix}Password`]: v })}
        />
        {portsLocked && (
          <p className="setting-hint settings-note">
            برای تغییر این تنظیمات، اول قطع اتصال کن.
          </p>
        )}

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">آزمایش اتصال</span>
            <TestResult state={testState[proto]} />
          </div>
          <div className="net-btn-row">
            <button className="btn icon-inline-btn" disabled={!localProxyRunning || testState[proto].status === 'testing'} onClick={() => handleTest(proto)}>
              <Icon name="target" size={13} /> تست اتصال
            </button>
            <button className="btn icon-inline-btn" onClick={() => handleResetProto(proto)} disabled={portsLocked}>
              <Icon name="refresh" size={13} /> بازنشانی این پروتکل
            </button>
          </div>
        </div>
      </Section>

      <Section title="DNS حالت تانل و منابع" icon="globe" description="سرورهای نام، MTU و سقف حافظه Xray">
        <TextField
          label="سرورهای DNS"
          value={settings.tunDns}
          disabled={portsLocked}
          placeholder="1.1.1.1, 8.8.8.8"
          hint="فقط در «تانل کامل» اثر دارد. با ویرگول یا فاصله جدا کن؛ خالی یعنی پیش‌فرض برنامه. پرس‌وجوها از داخل تانل و روی DoH فرستاده می‌شوند، نه UDP."
          validate={dnsValidate}
          onCommit={(v) => onUpdateChecked({ tunDns: v })}
        />
        <Toggle
          label="Split DNS دامنه‌های ایرانی (.ir)"
          hint="در حالت تانل کامل، دامنه‌های .ir مستقیم از DNS محلی و بقیه‌ی دامنه‌ها از DoH داخل تانل پاسخ می‌گیرند."
          checked={!!settings.tunSplitDns}
          disabled={portsLocked}
          onChange={(v) => onUpdateChecked({ tunSplitDns: v })}
        />
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">TUN MTU</span>
            <span className="setting-hint">اندازه بسته آداپتور تانل (پیش‌فرض ۱۴۰۰، بازه ۱۲۸۰ تا ۱۵۰۰)</span>
          </div>
          <select
            className="setting-select mono"
            value={settings.tunMtu || 1400}
            disabled={portsLocked}
            onChange={(e) => onUpdateChecked({ tunMtu: Number(e.target.value) })}
          >
            <option value={1280}>1280</option>
            <option value={1360}>1360</option>
            <option value={1400}>1400</option>
            <option value={1420}>1420</option>
            <option value={1500}>1500</option>
          </select>
        </div>
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">سقف حافظه Xray (<bdi>GOMEMLIMIT</bdi>)</span>
            <span className="setting-hint">محدودیت نرم حافظه برای هسته Xray — مقدار کمتر یعنی رم آزادتر روی سیستم‌های کم‌رم</span>
          </div>
          <select
            className="setting-select mono"
            value={settings.xrayMemLimitMb || 128}
            disabled={portsLocked}
            onChange={(e) => onUpdateChecked({ xrayMemLimitMb: Number(e.target.value) })}
          >
            <option value={64}>64 MiB</option>
            <option value={96}>96 MiB</option>
            <option value={128}>128 MiB</option>
            <option value={192}>192 MiB</option>
            <option value={256}>256 MiB</option>
            <option value={512}>512 MiB</option>
          </select>
        </div>
      </Section>

      <Section title="سلامت، منابع و تست نشت" icon="signal" description="بررسی لحظه‌ای مصرف منابع Xray و تست نشت DNS/IPv6 (فقط در زمان کلیک)">
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">مصرف منابع هسته Xray</span>
            <span className="setting-hint mono" dir="ltr">
              {!resources
                ? 'برای اندازه‌گیری روی دکمه بزن (هیچ polling پس‌زمینه‌ای وجود ندارد)'
                : resources.running
                  ? `RAM: ${resources.wsMb} MB (Private: ${resources.privateMb} MB) | Handles: ${resources.handles} | UDP: ${resources.udp} | TCP: ${resources.tcp}`
                  : 'Xray در حال اجرا نیست'}
            </span>
          </div>
          <button className="btn icon-inline-btn" onClick={handleCheckResources} disabled={resourcesBusy}>
            <Icon name="refresh" size={13} /> {resourcesBusy ? 'در حال بررسی…' : 'بررسی منابع'}
          </button>
        </div>
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">تست نشت DNS / IPv6</span>
            <span className="setting-hint">
              {!leakResult
                ? 'نمایش IP خروجی IPv4/IPv6 از طریق تانل و لیست DNS سرورهای فعال ویندوز'
                : leakResult.error
                  ? leakResult.error
                  : (
                    <span dir="ltr" className="mono">
                      IPv4: {leakResult.ipv4 || '—'} | IPv6: {leakResult.ipv6 || 'مسدود/غیرفعال'} | DNS: {(leakResult.dns || []).map((d) => `${d.iface}: ${d.servers.join(',')}`).join(' ; ') || '—'}
                    </span>
                  )}
            </span>
          </div>
          <button className="btn icon-inline-btn" onClick={handleLeakTest} disabled={leakBusy}>
            <Icon name="shield" size={13} /> {leakBusy ? 'در حال تست…' : 'تست نشت'}
          </button>
        </div>
      </Section>

      <Section title="مسیرهای Bypass" icon="filter" description="آدرس‌هایی که همیشه بدون پروکسی، مستقیم باز می‌شوند">
        <BypassField value={settings.customBypass} onCommit={(v) => onUpdate({ customBypass: v })} />
      </Section>

      <Section title="گزارش زنده‌ی پروکسی" icon="history" description="آخرین رویدادهای پروکسی محلی">
        <ProxyLogFeed logs={logs} />
      </Section>

      <Section title="فایل‌ها و بازنشانی شبکه" icon="sliders" description="پوشه‌ی پروکسی و بازگرداندن تنظیمات شبکه">
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">پوشه‌ی پروکسی</span>
            <span className="setting-hint">کانفیگ فعال و لاگ‌های خام Xray</span>
          </div>
          <button className="btn icon-inline-btn" onClick={onOpenProxyFolder}>
            <Icon name="folder" size={14} />
            باز کردن
          </button>
        </div>
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">بازنشانی همه‌ی تنظیمات شبکه</span>
            {/* `bdi` isolates the Latin run: written inline in RTL text it was
                reordered across the line break and rendered as «I/Host/Port». */}
            <span className="setting-hint">
              آدرس، پورت و احراز هویت هر دو پروتکل (<bdi>SOCKS5</bdi> و <bdi>HTTP</bdi>) و لیست <bdi>bypass</bdi> به حالت پیش‌فرض برمی‌گردند
            </span>
          </div>
          <button className="btn icon-inline-btn danger-ghost" disabled={portsLocked} onClick={() => setConfirmResetAll(true)}>
            <Icon name="trash" size={14} />
            بازنشانی همه
          </button>
        </div>
      </Section>

      {confirmResetAll && (
        <ConfirmModal
          title="بازنشانی تنظیمات شبکه"
          message="همه‌ی تنظیمات دستی SOCKS5 و HTTP (آدرس، پورت، احراز هویت) و لیست bypass به حالت پیش‌فرض بازمی‌گردند. ادامه می‌دهی؟"
          confirmLabel="بازنشانی"
          onClose={() => setConfirmResetAll(false)}
          onConfirm={onResetNetworkDefaults}
        />
      )}
    </>
  );
}
