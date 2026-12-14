/**
 * Isolasi Sesi Per-Tab & Deteksi Login Ganda Realtime.
 * Setiap tab browser menyimpan sesi dan token akses di sessionStorage tersendiri
 * sehingga akun berbeda (misal Tab 1 = Unit Kerja, Tab 2 = Admin) tidak saling menendang keluar.
 * Apabila satu akun yang SAMA login di tab/perangkat lain, kanal BroadcastChannel + SSE
 * langsung mengirim peringatan realtime ke seluruh sesi aktif akun tersebut.
 */

import { apiUrl } from './apiConfig.js';

const TAB_ID_KEY = 'performa_tab_id_v1';
const TAB_WIN_NAME_PREFIX = 'performa_tab_win_';
const TAB_USER_KEY = 'performa_tab_user_v1';
const TAB_TOKEN_KEY = 'performa_tab_token_v1';
const TAB_WORKSPACE_KEY = 'performa_tab_workspace_v1';
const TAB_CONTEXT_KEY = 'performa_tab_context_v1';

const LEGACY_USER_KEY = 'performa_user';
const LEGACY_TOKEN_KEY = 'performa_access_token';

const PRESENCE_STORAGE_KEY = 'performa_active_sessions_v1';
const PRESENCE_CHANNEL_NAME = 'performa_session_presence_v1';
const CONCURRENT_ALERT_EVENT = 'performa:concurrent-session-alert';
const SESSION_REVOKED_EVENT = 'performa:session-revoked';
const DISMISSED_ALERT_SIG_KEY = 'performa_dismissed_session_sig_v1';
const SCOPED_SESSION_PREFIX = 'performa_scoped_';
const PRESENCE_TTL_MS = 28000;

let presenceChannel = null;
let heartbeatTimer = null;
let currentAlertState = null;
let unloadBound = false;
let lastReconcileAt = 0;

function hasBrowserWindowName() {
  try {
    return typeof window !== 'undefined' && typeof window.name === 'string';
  } catch {
    return false;
  }
}

function hasSessionStorage() {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage !== null;
  } catch {
    return false;
  }
}

function hasLocalStorage() {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

export function getTabSessionId() {
  if (!hasSessionStorage()) return 'node_test_tab';
  try {
    let id = sessionStorage.getItem(TAB_ID_KEY);
    const canTrackWindowName = hasBrowserWindowName();
    if (!id) {
      id = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
      sessionStorage.setItem(TAB_ID_KEY, id);
      if (canTrackWindowName) {
        window.name = `${TAB_WIN_NAME_PREFIX}${id}`;
      }
    } else if (canTrackWindowName && window.name !== `${TAB_WIN_NAME_PREFIX}${id}`) {
      // Browser "Duplicate Tab" menggandakan sessionStorage tetapi memberi window.name kosong pada tab baru.
      id = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
      sessionStorage.setItem(TAB_ID_KEY, id);
      window.name = `${TAB_WIN_NAME_PREFIX}${id}`;
    }
    return id;
  } catch {
    return 'fallback_tab';
  }
}

export function readTabSessionUser() {
  if (hasSessionStorage()) {
    try {
      const raw = sessionStorage.getItem(TAB_USER_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.email) return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (hasLocalStorage()) {
    try {
      const raw = localStorage.getItem(LEGACY_USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function writeTabSessionUser(user) {
  if (hasSessionStorage()) {
    try {
      if (user) {
        sessionStorage.setItem(TAB_USER_KEY, JSON.stringify(user));
      } else {
        sessionStorage.removeItem(TAB_USER_KEY);
      }
      // Bersihkan kunci legacy di localStorage agar tab lain tidak terpengaruh event storage lama
      if (hasLocalStorage()) {
        localStorage.removeItem(LEGACY_USER_KEY);
      }
      return;
    } catch {
      // Lanjut ke fallback
    }
  }
  if (hasLocalStorage()) {
    try {
      if (user) localStorage.setItem(LEGACY_USER_KEY, JSON.stringify(user));
      else localStorage.removeItem(LEGACY_USER_KEY);
    } catch {
      // Abaikan
    }
  }
}

export function readTabAccessToken() {
  if (hasSessionStorage()) {
    try {
      return sessionStorage.getItem(TAB_TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }
  if (hasLocalStorage()) {
    try {
      return localStorage.getItem(LEGACY_TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }
  return '';
}

export function writeTabAccessToken(token) {
  if (hasSessionStorage()) {
    try {
      if (token) sessionStorage.setItem(TAB_TOKEN_KEY, token);
      else sessionStorage.removeItem(TAB_TOKEN_KEY);
      if (hasLocalStorage()) {
        localStorage.removeItem(LEGACY_TOKEN_KEY);
        localStorage.removeItem('prp_access_token');
      }
      return;
    } catch {
      // Fallback
    }
  }
  if (hasLocalStorage()) {
    try {
      if (token) localStorage.setItem(LEGACY_TOKEN_KEY, token);
      else localStorage.removeItem(LEGACY_TOKEN_KEY);
    } catch {
      // Abaikan
    }
  }
}

export function readTabWorkspace() {
  if (hasSessionStorage()) {
    try {
      return sessionStorage.getItem(TAB_WORKSPACE_KEY) || 'kpi';
    } catch {
      return 'kpi';
    }
  }
  return 'kpi';
}

export function writeTabWorkspace(ws) {
  if (hasSessionStorage()) {
    try {
      if (ws) sessionStorage.setItem(TAB_WORKSPACE_KEY, ws);
      else sessionStorage.removeItem(TAB_WORKSPACE_KEY);
    } catch {
      // Abaikan
    }
  }
}

export function readTabContext() {
  if (hasSessionStorage()) {
    try {
      return sessionStorage.getItem(TAB_CONTEXT_KEY) || '';
    } catch {
      return '';
    }
  }
  return '';
}

export function writeTabContext(ctx) {
  if (hasSessionStorage()) {
    try {
      if (ctx) sessionStorage.setItem(TAB_CONTEXT_KEY, ctx);
      else sessionStorage.removeItem(TAB_CONTEXT_KEY);
    } catch {
      // Abaikan
    }
  }
}

export function readTabScopedRaw(key) {
  try {
    if (hasSessionStorage() && readTabAccessToken()) {
      return sessionStorage.getItem(`${SCOPED_SESSION_PREFIX}${key}`);
    }
    if (hasLocalStorage()) {
      return localStorage.getItem(key);
    }
  } catch {
    // Abaikan kesalahan akses storage
  }
  return null;
}

export function writeTabScopedRaw(key, serialized) {
  try {
    if (hasSessionStorage() && readTabAccessToken()) {
      sessionStorage.setItem(`${SCOPED_SESSION_PREFIX}${key}`, serialized);
      return;
    }
    if (hasLocalStorage()) {
      localStorage.setItem(key, serialized);
    }
  } catch {
    // Abaikan kuota storage penuh
  }
}

export function removeTabScopedRaw(key) {
  try {
    if (hasSessionStorage()) {
      sessionStorage.removeItem(`${SCOPED_SESSION_PREFIX}${key}`);
    }
    if (hasLocalStorage() && !readTabAccessToken()) {
      localStorage.removeItem(key);
    }
  } catch {
    // Abaikan
  }
}

export function extractJtiFromJwt(token) {
  if (!token || typeof token !== 'string') return '';
  const parts = token.split('.');
  if (parts.length !== 3) return '';
  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const json = typeof atob === 'function'
      ? atob(normalized + pad)
      : Buffer.from(normalized + pad, 'base64').toString('utf8');
    const payload = JSON.parse(json);
    return String(payload?.jti || '');
  } catch {
    return '';
  }
}

function readPresenceMap() {
  if (!hasLocalStorage()) return {};
  try {
    const raw = JSON.parse(localStorage.getItem(PRESENCE_STORAGE_KEY) || '{}');
    if (!raw || typeof raw !== 'object') return {};
    const now = Date.now();
    const cleaned = {};
    for (const [tId, entry] of Object.entries(raw)) {
      if (entry?.email && now - (Number(entry.lastSeenAt) || 0) <= PRESENCE_TTL_MS) {
        cleaned[tId] = entry;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

function writePresenceMap(mapObj) {
  if (!hasLocalStorage()) return;
  try {
    localStorage.setItem(PRESENCE_STORAGE_KEY, JSON.stringify(mapObj || {}));
  } catch {
    // Abaikan kuota penuh
  }
}

function buildAlertSignature(email, sessionJtis = [], activeCount = 2) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const sortedJtis = Array.isArray(sessionJtis)
    ? [...new Set(sessionJtis.map((v) => String(v || '').trim()).filter(Boolean))].sort()
    : [];
  if (sortedJtis.length > 0) {
    return `${cleanEmail}::${sortedJtis.join(',')}`;
  }
  return `${cleanEmail}::count_${Math.max(2, Number(activeCount) || 2)}`;
}

function readDismissedAlertSignature() {
  if (!hasSessionStorage()) return '';
  try {
    return sessionStorage.getItem(DISMISSED_ALERT_SIG_KEY) || '';
  } catch {
    return '';
  }
}

function writeDismissedAlertSignature(sig) {
  if (!hasSessionStorage()) return;
  try {
    if (sig) sessionStorage.setItem(DISMISSED_ALERT_SIG_KEY, sig);
    else sessionStorage.removeItem(DISMISSED_ALERT_SIG_KEY);
  } catch {
    // Abaikan
  }
}

export function getConcurrentSessionAlert() {
  return currentAlertState;
}

export function clearConcurrentSessionAlert({ persistDismiss = false } = {}) {
  if (persistDismiss && currentAlertState) {
    const sig = currentAlertState.signature
      || buildAlertSignature(currentAlertState.email, currentAlertState.sessionJtis, currentAlertState.activeCount);
    writeDismissedAlertSignature(sig);
  } else if (!persistDismiss) {
    writeDismissedAlertSignature('');
  }
  currentAlertState = null;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CONCURRENT_ALERT_EVENT, { detail: null }));
  }
}

export function emitConcurrentSessionAlert(detail) {
  if (!detail?.email) return;
  const activeUser = readTabSessionUser();
  if (!activeUser?.email || activeUser.email.toLowerCase() !== String(detail.email).toLowerCase()) {
    return;
  }
  const activeCount = Number(detail.activeCount) || 0;
  if (activeCount <= 1) {
    clearConcurrentSessionAlert({ persistDismiss: false });
    return;
  }
  const sessionJtis = Array.isArray(detail.sessionJtis)
    ? [...new Set(detail.sessionJtis.map((v) => String(v || '').trim()).filter(Boolean))].sort()
    : [];
  const signature = buildAlertSignature(activeUser.email, sessionJtis, activeCount);
  const dismissedSig = readDismissedAlertSignature();
  if (dismissedSig && dismissedSig === signature) {
    return;
  }
  const reasonText = detail.reason || detail.message || 'Akun ini terdeteksi sedang aktif pada sesi atau tab lain secara bersamaan.';
  currentAlertState = {
    id: detail.id || `conc_${Date.now()}`,
    email: activeUser.email.toLowerCase(),
    accountName: activeUser.name || activeUser.unit || activeUser.email,
    activeCount: Math.max(2, activeCount),
    sessionJtis,
    signature,
    otherDevice: detail.otherDevice || detail.userAgent || 'Browser / Perangkat Lain',
    otherIp: detail.otherIp || detail.ip || '',
    detectedAt: detail.detectedAt || detail.at || new Date().toISOString(),
    reason: reasonText,
    message: reasonText,
  };
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CONCURRENT_ALERT_EVENT, { detail: currentAlertState }));
  }
}

export async function reconcileConcurrentSessionsWithServer({ force = false } = {}) {
  const token = readTabAccessToken();
  const activeUser = readTabSessionUser();
  if (!token || !activeUser?.email || typeof fetch !== 'function') return null;
  const now = Date.now();
  if (!force && now - lastReconcileAt < 1200) return null;
  lastReconcileAt = now;
  try {
    const res = await fetch(apiUrl('/api/v1/auth/sessions'), {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Tab-Isolated': '1',
      },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.ok) return null;
    const liveSessions = Array.isArray(data.sessions) ? data.sessions : [];
    const liveJtis = Array.isArray(data.sessionJtis)
      ? data.sessionJtis
      : liveSessions.map((s) => s?.jti).filter(Boolean);
    const serverLiveCount = Math.max(liveSessions.length, Number(data.count) || 0);
    // Pertimbangkan juga tab saudara lokal di browser yang sama yang masih aktif agar tab baru tidak menghapus banner sesi ganda terlalu dini
    const myTabId = getTabSessionId();
    const cleanEmail = activeUser.email.toLowerCase();
    const localSiblings = Object.values(readPresenceMap()).filter(
      (entry) => entry && entry.tabId !== myTabId && entry.email === cleanEmail,
    );
    const localCount = localSiblings.length > 0 ? localSiblings.length + 1 : 1;
    const effectiveCount = Math.max(serverLiveCount, localCount);
    if (effectiveCount <= 1) {
      clearConcurrentSessionAlert({ persistDismiss: false });
      return { count: effectiveCount, sessionJtis: liveJtis };
    }
    const myJti = data.currentJti || extractJtiFromJwt(token);
    const mergedJtis = [...new Set([...liveJtis, myJti, ...localSiblings.map((e) => e.jti)].filter(Boolean))];
    const other = liveSessions.find((s) => s?.jti && s.jti !== myJti) || liveSessions[0] || null;
    const devLabel = other?.userAgent
      ? summarizeUserAgent(other.userAgent)
      : (localSiblings[0]?.userAgent ? `${summarizeUserAgent(localSiblings[0].userAgent)} · Tab Lain` : 'Browser / Perangkat Lain');
    emitConcurrentSessionAlert({
      email: activeUser.email,
      activeCount: effectiveCount,
      sessionJtis: mergedJtis,
      otherDevice: other?.ip ? `${devLabel} · IP ${other.ip}` : devLabel,
      otherIp: other?.ip || '',
      detectedAt: other?.createdAt || new Date().toISOString(),
      reason: `Akun ${activeUser.email} terdeteksi aktif bersamaan pada ${effectiveCount} sesi (${devLabel}).`,
    });
    return { count: effectiveCount, sessionJtis: mergedJtis };
  } catch {
    return null;
  }
}

export function subscribeConcurrentSessionAlert(callback) {
  if (typeof window === 'undefined') return () => {};
  const handler = (event) => callback(event.detail ?? currentAlertState);
  window.addEventListener(CONCURRENT_ALERT_EVENT, handler);
  return () => window.removeEventListener(CONCURRENT_ALERT_EVENT, handler);
}

export function subscribeSessionRevoked(callback) {
  if (typeof window === 'undefined') return () => {};
  const handler = (event) => callback(event.detail);
  window.addEventListener(SESSION_REVOKED_EVENT, handler);
  return () => window.removeEventListener(SESSION_REVOKED_EVENT, handler);
}

export function emitSessionRevoked(reason = 'Sesi ini telah diakhiri dari sesi atau perangkat lain.') {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SESSION_REVOKED_EVENT, { detail: { reason, at: new Date().toISOString() } }));
  }
}

function summarizeUserAgent(ua = '') {
  const raw = String(ua || '');
  if (!raw) return 'Tab / Perangkat Lain';
  const browser = /Edg\//i.test(raw)
    ? 'Microsoft Edge'
    : /Chrome\//i.test(raw)
      ? 'Google Chrome'
      : /Firefox\//i.test(raw)
        ? 'Mozilla Firefox'
        : /Safari\//i.test(raw)
          ? 'Apple Safari'
          : 'Browser Web';
  const os = /Windows/i.test(raw)
    ? 'Windows'
    : /Android/i.test(raw)
      ? 'Android'
      : /iPhone|iPad/i.test(raw)
        ? 'iOS'
        : /Mac OS/i.test(raw)
          ? 'macOS'
          : /Linux/i.test(raw)
            ? 'Linux'
            : '';
  return os ? `${browser} (${os})` : browser;
}

function ensurePresenceChannel() {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (presenceChannel) return presenceChannel;
  try {
    presenceChannel = new BroadcastChannel(PRESENCE_CHANNEL_NAME);
    presenceChannel.unref?.();
    presenceChannel.onmessage = (event) => {
      const msg = event.data;
      sleepBeaconSentForToken = '';
  const myTabId = getTabSessionId();
      if (!msg || msg.tabId === myTabId) return;
      const myUser = readTabSessionUser();
      if (!myUser?.email) return;
      const myEmail = myUser.email.toLowerCase();
      const incomingEmail = String(msg.email || '').toLowerCase();
      if (!incomingEmail || incomingEmail !== myEmail) return;

      if (msg.type === 'SESSION_HELLO') {
        const myJti = extractJtiFromJwt(readTabAccessToken());
        const sameTabs = Object.values(readPresenceMap()).filter((e) => String(e.email || '').toLowerCase() === myEmail);
        const tabJtis = [...new Set([myJti, msg.jti, ...sameTabs.map((e) => e.jti)].filter(Boolean))];
        const siblings = Math.max(sameTabs.length, tabJtis.length, 2);
        emitConcurrentSessionAlert({
          email: myEmail,
          activeCount: siblings,
          sessionJtis: tabJtis,
          otherDevice: `${summarizeUserAgent(msg.userAgent)} · Tab Berbeda`,
          detectedAt: msg.at || new Date().toISOString(),
          reason: `Login baru terdeteksi pada akun ${myEmail} di tab lain pada browser ini.`,
        });
        reconcileConcurrentSessionsWithServer({ force: true }).catch(() => undefined);
        presenceChannel.postMessage({
          type: 'SESSION_ALREADY_ACTIVE',
          tabId: myTabId,
          email: myEmail,
          jti: myJti,
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
          loginAt: msg.loginAt || new Date().toISOString(),
          activeCount: siblings,
          sessionJtis: tabJtis,
          at: new Date().toISOString(),
        });
      } else if (msg.type === 'SESSION_ALREADY_ACTIVE') {
        const myJti = extractJtiFromJwt(readTabAccessToken());
        const tabJtis = [...new Set([myJti, msg.jti, ...(Array.isArray(msg.sessionJtis) ? msg.sessionJtis : [])].filter(Boolean))];
        emitConcurrentSessionAlert({
          email: myEmail,
          activeCount: Math.max(2, Number(msg.activeCount) || tabJtis.length || 2),
          sessionJtis: tabJtis,
          otherDevice: `${summarizeUserAgent(msg.userAgent)} · Tab Aktif Sebelumnya`,
          detectedAt: msg.at || new Date().toISOString(),
          reason: `Akun ${myEmail} sudah sedang login dan aktif di tab lain.`,
        });
        reconcileConcurrentSessionsWithServer({ force: true }).catch(() => undefined);
      } else if (msg.type === 'SESSION_GOODBYE') {
        const siblings = countLocalTabsForEmail(myEmail);
        if (readTabAccessToken()) {
          reconcileConcurrentSessionsWithServer({ force: true }).catch(() => {
            if (siblings <= 1) clearConcurrentSessionAlert({ persistDismiss: false });
          });
        } else if (siblings <= 1) {
          clearConcurrentSessionAlert({ persistDismiss: false });
        }
      } else if (msg.type === 'SESSION_FORCE_REVOKE_OTHERS') {
        clearTabPresence({ notifySiblings: false });
        emitSessionRevoked('Sesi pada tab ini diakhiri karena Anda memilih memutus sesi lain dari tab utama.');
      }
    };
  } catch {
    presenceChannel = null;
  }
  return presenceChannel;
}

export function countLocalTabsForEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return 0;
  const map = readPresenceMap();
  return Object.values(map).filter((e) => String(e.email || '').toLowerCase() === clean).length;
}

export function countAnyActiveLocalTabs(excludeCurrentTab = false) {
  const map = readPresenceMap();
  if (!excludeCurrentTab) {
    return Object.keys(map).length;
  }
  sleepBeaconSentForToken = '';
  const myTabId = getTabSessionId();
  return Object.keys(map).filter((tId) => tId !== myTabId).length;
}

let sleepBeaconSentForToken = '';

function sendTabSleepBeacon() {
  const token = readTabAccessToken();
  if (!token || typeof fetch !== 'function') return;
  if (sleepBeaconSentForToken === token) return;
  sleepBeaconSentForToken = token;
  try {
    fetch(apiUrl('/api/v1/auth/sessions/sleep'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Tab-Isolated': '1',
      },
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Abaikan kegagalan beacon
  }
}

function handleBeforeUnloadPresenceCleanup() {
  sendTabSleepBeacon();
  clearTabPresence({ notifySiblings: true, preserveDismissed: true });
}

function handlePageShowPresenceReset() {
  sleepBeaconSentForToken = '';
}

export function registerTabPresence(user, token = '') {
  if (typeof window === 'undefined' || !user?.email) return;
  sleepBeaconSentForToken = '';
  const myTabId = getTabSessionId();
  const cleanEmail = user.email.toLowerCase();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const jti = extractJtiFromJwt(token || readTabAccessToken());

  const writeBeat = () => {
    const map = readPresenceMap();
    map[myTabId] = {
      tabId: myTabId,
      email: cleanEmail,
      name: user.name || user.email,
      role: user.role || 'kpi_only',
      jti,
      userAgent: ua,
      lastSeenAt: Date.now(),
    };
    writePresenceMap(map);
  };

  writeBeat();
  const existingSameEmailTabs = Object.values(readPresenceMap()).filter(
    (entry) => entry.tabId !== myTabId && entry.email === cleanEmail,
  );
  if (existingSameEmailTabs.length > 0) {
    const localJtis = [...new Set([jti, ...existingSameEmailTabs.map((e) => e.jti)].filter(Boolean))];
    emitConcurrentSessionAlert({
      email: cleanEmail,
      activeCount: existingSameEmailTabs.length + 1,
      sessionJtis: localJtis,
      otherDevice: `${summarizeUserAgent(existingSameEmailTabs[0].userAgent)} · Tab Lain`,
      detectedAt: new Date().toISOString(),
      reason: `Akun ${cleanEmail} sudah aktif pada ${existingSameEmailTabs.length} tab lain.`,
    });
  }

  const ch = ensurePresenceChannel();
  if (ch) {
    try {
      ch.postMessage({
        type: 'SESSION_HELLO',
        tabId: myTabId,
        email: cleanEmail,
        jti,
        userAgent: ua,
        at: new Date().toISOString(),
      });
    } catch {
      // Abaikan
    }
  }

  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(writeBeat, 10000);
  heartbeatTimer.unref?.();

  if (!unloadBound && typeof window.addEventListener === 'function') {
    unloadBound = true;
    window.addEventListener('pagehide', handleBeforeUnloadPresenceCleanup);
    window.addEventListener('beforeunload', handleBeforeUnloadPresenceCleanup);
    window.addEventListener('pageshow', handlePageShowPresenceReset);
  }
}

export function clearTabPresence({ notifySiblings = true, preserveDismissed = false } = {}) {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  const activeUser = readTabSessionUser();
  const cleanEmail = String(activeUser?.email || '').trim().toLowerCase();
  sleepBeaconSentForToken = '';
  const myTabId = getTabSessionId();
  if (!preserveDismissed) {
    clearConcurrentSessionAlert({ persistDismiss: false });
  }
  if (hasLocalStorage()) {
    const map = readPresenceMap();
    if (map[myTabId]) {
      delete map[myTabId];
      writePresenceMap(map);
    }
  }
  if (notifySiblings && cleanEmail) {
    const ch = ensurePresenceChannel();
    if (ch) {
      try {
        ch.postMessage({
          type: 'SESSION_GOODBYE',
          tabId: myTabId,
          email: cleanEmail,
          at: new Date().toISOString(),
        });
      } catch {
        // Abaikan
      }
    }
  }
}

export async function revokeOtherConcurrentSessions() {
  const user = readTabSessionUser();
  const token = readTabAccessToken();
  sleepBeaconSentForToken = '';
  const myTabId = getTabSessionId();
  if (!user?.email) return { ok: false, revokedCount: 0, revokedServerCount: 0, error: 'Sesi tidak ditemukan.' };

  const cleanEmail = user.email.toLowerCase();
  const ch = ensurePresenceChannel();
  if (ch) {
    try {
      ch.postMessage({
        type: 'SESSION_FORCE_REVOKE_OTHERS',
        tabId: myTabId,
        email: cleanEmail,
        at: new Date().toISOString(),
      });
    } catch {
      // Abaikan
    }
  }

  const map = readPresenceMap();
  let revokedLocalTabs = 0;
  for (const [tId, entry] of Object.entries(map)) {
    if (tId !== myTabId && entry.email === cleanEmail) {
      delete map[tId];
      revokedLocalTabs += 1;
    }
  }
  writePresenceMap(map);

  let revokedServerCount = 0;
  if (token && typeof fetch === 'function') {
    try {
      const res = await fetch(apiUrl('/api/v1/auth/sessions/revoke-others'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Tab-Isolated': '1',
        },
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};
      if (!res.ok || data?.ok === false) {
        return {
          ok: false,
          revokedCount: 0,
          revokedServerCount: 0,
          error: data?.error || `Gagal memutus sesi lain di server (HTTP ${res.status}).`,
        };
      }
      revokedServerCount = Number(data?.revokedLiveCount ?? data?.revokedCount) || 0;
    } catch {
      return {
        ok: false,
        revokedCount: 0,
        revokedServerCount: 0,
        error: 'Koneksi ke server terganggu saat memutus sesi lain. Silakan coba lagi.',
      };
    }
  }

  clearConcurrentSessionAlert({ persistDismiss: false });
  const totalRevoked = Math.max(revokedServerCount, revokedLocalTabs);
  return {
    ok: true,
    revokedCount: totalRevoked,
    revokedServerCount,
    revokedLocalTabs,
  };
}

export async function fetchActiveSessionsList() {
  const user = readTabSessionUser();
  const token = readTabAccessToken();
  if (!user?.email) return { ok: false, count: 0, sessions: [], currentJti: '' };
  if (token && typeof fetch === 'function') {
    try {
      const res = await fetch(apiUrl('/api/v1/auth/sessions'), {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Tab-Isolated': '1',
        },
        cache: 'no-store',
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};
      if (res.ok && data?.ok) {
        return {
          ok: true,
          count: Number(data.count || (Array.isArray(data.sessions) ? data.sessions.length : 1)),
          currentJti: String(data.currentJti || ''),
          sessions: Array.isArray(data.sessions) ? data.sessions : [],
        };
      }
    } catch {
      // Fallback ke tab lokal
    }
  }
  const cleanEmail = user.email.toLowerCase();
  const localMap = readPresenceMap();
  const localList = Object.entries(localMap)
    .filter(([, entry]) => entry?.email === cleanEmail)
    .map(([tabId, entry]) => ({
      jti: tabId,
      device: entry.device || summarizeUserAgent(),
      lastSeenAt: entry.at ? new Date(entry.at).toISOString() : new Date().toISOString(),
      isCurrent: tabId === getTabSessionId(),
    }));
  return {
    ok: true,
    count: Math.max(1, localList.length),
    currentJti: getTabSessionId(),
    sessions: localList,
  };
}

export async function revokeAllActiveSessions() {
  const user = readTabSessionUser();
  const token = readTabAccessToken();
  sleepBeaconSentForToken = '';
  const myTabId = getTabSessionId();
  if (!user?.email) return { ok: false, revokedCount: 0, error: 'Sesi tidak ditemukan.' };

  const cleanEmail = user.email.toLowerCase();
  const ch = ensurePresenceChannel();
  if (ch) {
    try {
      ch.postMessage({
        type: 'SESSION_FORCE_REVOKE_OTHERS',
        tabId: myTabId,
        email: cleanEmail,
        at: new Date().toISOString(),
      });
    } catch {
      // Abaikan
    }
  }

  const map = readPresenceMap();
  let revokedLocalTabs = 0;
  for (const [tId, entry] of Object.entries(map)) {
    if (entry.email === cleanEmail) {
      delete map[tId];
      revokedLocalTabs += 1;
    }
  }
  writePresenceMap(map);

  let revokedServerCount = 0;
  if (token && typeof fetch === 'function') {
    try {
      const res = await fetch(apiUrl('/api/v1/auth/sessions/revoke-all'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Tab-Isolated': '1',
        },
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};
      if (!res.ok || data?.ok === false) {
        return {
          ok: false,
          revokedCount: 0,
          error: data?.error || `Gagal mengakhiri semua sesi di server (HTTP ${res.status}).`,
        };
      }
      revokedServerCount = Number(data?.revokedLiveCount ?? data?.revokedCount) || 1;
    } catch {
      return {
        ok: false,
        revokedCount: 0,
        error: 'Koneksi ke server terganggu saat mengakhiri semua sesi. Silakan coba lagi.',
      };
    }
  }

  clearConcurrentSessionAlert({ persistDismiss: false });
  return {
    ok: true,
    revokedCount: Math.max(revokedServerCount, revokedLocalTabs, 1),
  };
}

export { summarizeUserAgent };
