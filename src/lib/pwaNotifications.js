/**
 * Manajer PWA (Android / iPhone / Desktop) & Notifikasi Sistem Layar Kunci (OS Push Notification).
 * Memungkinkan instalasi aplikasi ke layar utama HP dan pengiriman notifikasi bergaya media sosial
 * ke bilah status / layar kunci perangkat selama pengguna masih dalam sesi login aktif.
 */

import { readTabSessionUser, readTabAccessToken } from './sessionIsolation.js';
import { apiUrl } from './apiConfig.js';

const PWA_STATE_EVENT = 'performa-pwa-state-updated';
const APP_UPDATE_EVENT = 'performa-app-update-available';
const NOTIF_PREF_KEY = 'performa_os_notif_enabled';
const SEEN_NOTIF_IDS_KEY = 'performa_seen_notif_ids_v1';
const AUTO_RELOADED_BUILD_KEY = 'performa_auto_reloaded_build_v2';
const PWA_UPDATE_CHANNEL = 'performa_pwa_update_bus_v1';
const BEFORE_AUTO_UPDATE_EVENT = 'performa-before-auto-update';
const MAX_AUTO_RELOAD_ATTEMPTS_PER_BUILD = 2;
const CURRENT_BUILD_ID = typeof __PERFORMA_BUILD_ID__ !== 'undefined' ? __PERFORMA_BUILD_ID__ : 'dev';

let deferredInstallPrompt = null;
let swRegistration = null;
let initialized = false;
let updateAvailableInfo = null;
let pendingPermissionRequest = null;
let navigateFromNotificationHandler = null;
let hadControllerOnBoot = false;
let autoReloadTimer = null;
let deferredBlurHandler = null;
let reloadingNow = false;
let pwaUpdateChannel = null;
let watcherRefCount = 0;
let watcherCleanupFn = null;

function emitPwaState() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PWA_STATE_EVENT, { detail: getPwaAndNotificationState() }));
}

export function isRunningStandalone() {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches
    || window.matchMedia?.('(display-mode: fullscreen)').matches
    || window.navigator?.standalone === true,
  );
}

export function detectMobilePlatform() {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = String(navigator.userAgent || '').toLowerCase();
  const isIos = /iphone|ipad|ipod/.test(ua)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIos) return 'ios';
  if (/android/.test(ua)) return 'android';
  return 'desktop';
}

export function isOsNotificationEnabledByUser() {
  try {
    return localStorage.getItem(NOTIF_PREF_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setOsNotificationEnabledByUser(enabled) {
  try {
    localStorage.setItem(NOTIF_PREF_KEY, String(Boolean(enabled)));
  } catch {
    // Penyimpanan diblokir pada mode privat
  }
  emitPwaState();
}

export function getNotificationPermissionState() {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission; // 'default' | 'granted' | 'denied'
}

export function getPwaAndNotificationState() {
  return {
    standalone: isRunningStandalone(),
    platform: detectMobilePlatform(),
    canPromptInstall: Boolean(deferredInstallPrompt),
    swReady: Boolean(swRegistration),
    notificationPermission: getNotificationPermissionState(),
    osNotifEnabled: isOsNotificationEnabledByUser(),
    updateAvailable: Boolean(updateAvailableInfo),
    autoUpdating: Boolean(updateAvailableInfo?.autoUpdating),
    deferredForTyping: Boolean(updateAvailableInfo?.deferredForTyping),
    latestBuildId: updateAvailableInfo?.buildId || CURRENT_BUILD_ID,
    currentBuildId: CURRENT_BUILD_ID,
  };
}

function isUserActivelyEditing() {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return false;
  if (active.isContentEditable) return true;
  const tag = String(active.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = String(active.getAttribute('type') || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file'].includes(type);
  }
  return false;
}

function stripCacheBusterParamFromUrl() {
  if (typeof window === 'undefined' || !window.location || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('_pwa_v')) return;
    url.searchParams.delete('_pwa_v');
    const clean = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(null, '', clean || '/');
  } catch {
    // Abaikan apabila URL tidak dapat dimodifikasi
  }
}

function readAutoReloadAttemptMap() {
  try {
    const raw = sessionStorage.getItem(AUTO_RELOADED_BUILD_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function getAutoReloadAttempts(buildId) {
  if (!buildId) return 0;
  const map = readAutoReloadAttemptMap();
  return Number(map[String(buildId)]) || 0;
}

function incrementAutoReloadAttempts(buildId) {
  if (!buildId) return;
  try {
    const map = readAutoReloadAttemptMap();
    const key = String(buildId);
    map[key] = (Number(map[key]) || 0) + 1;
    sessionStorage.setItem(AUTO_RELOADED_BUILD_KEY, JSON.stringify(map));
  } catch {
    // Abaikan pada mode penyimpanan terbatas
  }
}

function detachDeferredBlurListener() {
  if (deferredBlurHandler && typeof document !== 'undefined') {
    document.removeEventListener('focusout', deferredBlurHandler, true);
    deferredBlurHandler = null;
  }
}

function scheduleAutoApplyUpdate(nextBuildId, builtAt = '', source = 'version-check', { broadcastToTabs = true } = {}) {
  if (typeof window === 'undefined' || !nextBuildId || reloadingNow) return false;
  const cleanBuildId = String(nextBuildId).trim();
  if (!cleanBuildId) return false;

  const attempts = getAutoReloadAttempts(cleanBuildId);
  if (attempts >= MAX_AUTO_RELOAD_ATTEMPTS_PER_BUILD) {
    return false;
  }

  const activelyTyping = isUserActivelyEditing();

  updateAvailableInfo = {
    buildId: cleanBuildId,
    builtAt: builtAt || new Date().toISOString(),
    source,
    autoUpdating: true,
    deferredForTyping: activelyTyping,
  };
  emitPwaState();
  window.dispatchEvent(new CustomEvent(APP_UPDATE_EVENT, { detail: updateAvailableInfo }));

  if (broadcastToTabs && pwaUpdateChannel) {
    try {
      pwaUpdateChannel.postMessage({
        type: 'APP_VERSION_OUTDATED',
        buildId: cleanBuildId,
        builtAt: updateAvailableInfo.builtAt,
      });
    } catch {
      // Abaikan jika channel tertutup
    }
  }

  if (activelyTyping) {
    detachDeferredBlurListener();
    deferredBlurHandler = () => {
      window.setTimeout(() => {
        if (!isUserActivelyEditing() && !reloadingNow && updateAvailableInfo?.buildId === cleanBuildId) {
          detachDeferredBlurListener();
          applyPwaUpdateNow(cleanBuildId);
        }
      }, 240);
    };
    document.addEventListener('focusout', deferredBlurHandler, true);
    return true;
  }

  if (autoReloadTimer) {
    window.clearTimeout(autoReloadTimer);
  }
  autoReloadTimer = window.setTimeout(() => {
    autoReloadTimer = null;
    if (isUserActivelyEditing()) {
      scheduleAutoApplyUpdate(cleanBuildId, builtAt, source, { broadcastToTabs: false });
      return;
    }
    applyPwaUpdateNow(cleanBuildId);
  }, 300);

  return true;
}

export function handleRemoteBuildId(remoteBuildId, builtAt = '', source = 'realtime') {
  if (typeof window === 'undefined' || !remoteBuildId) return false;
  const cleanId = String(remoteBuildId).trim();
  if (!cleanId || CURRENT_BUILD_ID === 'dev') return false;
  if (cleanId === String(CURRENT_BUILD_ID)) return false;
  swRegistration?.update?.().catch(() => undefined);
  return scheduleAutoApplyUpdate(cleanId, builtAt, source);
}

export function subscribePwaState(callback) {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback(getPwaAndNotificationState());
  window.addEventListener(PWA_STATE_EVENT, handler);
  return () => window.removeEventListener(PWA_STATE_EVENT, handler);
}

export async function initPwaAndNotifications(onNavigateFromNotification) {
  if (typeof window === 'undefined') return null;

  if (typeof onNavigateFromNotification === 'function') {
    navigateFromNotificationHandler = onNavigateFromNotification;
  }

  if (!initialized) {
    initialized = true;
    stripCacheBusterParamFromUrl();

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      emitPwaState();
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      emitPwaState();
    });

    if ('serviceWorker' in navigator) {
      hadControllerOnBoot = Boolean(navigator.serviceWorker.controller);

      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'NOTIFICATION_CLICK_NAVIGATE' && event.data?.url) {
          navigateFromNotificationHandler?.(event.data.url);
        } else if (event.data?.type === 'SW_ACTIVATED' && hadControllerOnBoot) {
          checkForAppUpdate().then((found) => {
            if (!found && CURRENT_BUILD_ID !== 'dev') {
              scheduleAutoApplyUpdate(
                `sw-${event.data?.cacheName || Date.now().toString(36)}`,
                new Date().toISOString(),
                'sw-activated',
              );
            }
          });
        }
      });

      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadControllerOnBoot || reloadingNow) return;
        const targetId = updateAvailableInfo?.buildId || `sw-ctrl-${CURRENT_BUILD_ID}`;
        scheduleAutoApplyUpdate(targetId, new Date().toISOString(), 'sw-controllerchange');
      });
    }

    if (typeof BroadcastChannel !== 'undefined' && !pwaUpdateChannel) {
      try {
        pwaUpdateChannel = new BroadcastChannel(PWA_UPDATE_CHANNEL);
        pwaUpdateChannel.onmessage = (event) => {
          const msg = event.data;
          if (msg?.type === 'APP_VERSION_OUTDATED' && msg.buildId) {
            if (CURRENT_BUILD_ID !== 'dev' && String(msg.buildId) !== String(CURRENT_BUILD_ID)) {
              scheduleAutoApplyUpdate(msg.buildId, msg.builtAt, 'tab-broadcast', { broadcastToTabs: false });
            }
          }
        };
      } catch {
        pwaUpdateChannel = null;
      }
    }
  }

  if ('serviceWorker' in navigator && !swRegistration) {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      swRegistration = reg;
      reg.update().catch(() => undefined);
      if (reg.waiting && navigator.serviceWorker.controller) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      reg.addEventListener?.('updatefound', () => {
        const nextWorker = reg.installing;
        if (!nextWorker) return;
        nextWorker.addEventListener('statechange', () => {
          if (nextWorker.state === 'installed' && navigator.serviceWorker.controller) {
            try {
              nextWorker.postMessage({ type: 'SKIP_WAITING' });
            } catch {
              // Worker segera aktif otomatis
            }
            checkForAppUpdate().then((found) => {
              if (!found && CURRENT_BUILD_ID !== 'dev') {
                scheduleAutoApplyUpdate(`sw-${Date.now().toString(36)}`, new Date().toISOString(), 'sw-updatefound');
              }
            });
          }
        });
      });
      emitPwaState();
    } catch {
      // Service worker dapat gagal pada lingkungan file://
    }
  }

  return swRegistration;
}

export async function checkForAppUpdate() {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return false;
  try {
    await swRegistration?.update?.().catch(() => undefined);
  } catch {
    // Abaikan error update SW
  }
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return false;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return false;
    const data = await res.json();
    if (
      data?.buildId
      && CURRENT_BUILD_ID !== 'dev'
      && String(data.buildId) !== String(CURRENT_BUILD_ID)
    ) {
      return scheduleAutoApplyUpdate(String(data.buildId), data.builtAt || new Date().toISOString(), 'version-json');
    }
  } catch {
    // Abaikan saat offline
  }
  return false;
}

export function startPwaAutoUpdateWatcher() {
  if (typeof window === 'undefined') return () => {};
  watcherRefCount += 1;

  if (!watcherCleanupFn) {
    initPwaAndNotifications().catch(() => undefined);
    checkForAppUpdate().catch(() => undefined);

    const onTrigger = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      checkForAppUpdate().catch(() => undefined);
    };

    window.addEventListener('focus', onTrigger);
    window.addEventListener('online', onTrigger);
    window.addEventListener('pageshow', onTrigger);
    document.addEventListener('visibilitychange', onTrigger);

    const pollTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      checkForAppUpdate().catch(() => undefined);
    }, 30000);

    watcherCleanupFn = () => {
      window.clearInterval(pollTimer);
      window.removeEventListener('focus', onTrigger);
      window.removeEventListener('online', onTrigger);
      window.removeEventListener('pageshow', onTrigger);
      document.removeEventListener('visibilitychange', onTrigger);
      watcherCleanupFn = null;
    };
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    watcherRefCount = Math.max(0, watcherRefCount - 1);
    if (watcherRefCount === 0 && watcherCleanupFn) {
      watcherCleanupFn();
    }
  };
}

export async function applyPwaUpdateNow(targetBuildId = '') {
  if (typeof window === 'undefined' || reloadingNow) return;
  reloadingNow = true;
  detachDeferredBlurListener();
  if (autoReloadTimer) {
    window.clearTimeout(autoReloadTimer);
    autoReloadTimer = null;
  }
  const resolvedBuild = String(targetBuildId || updateAvailableInfo?.buildId || Date.now().toString(36)).trim();
  if (resolvedBuild) {
    incrementAutoReloadAttempts(resolvedBuild);
  }

  // Beri kesempatan realtimeSync mendorong antrean simpan KPI sebelum muat ulang otomatis
  try {
    window.dispatchEvent(new CustomEvent(BEFORE_AUTO_UPDATE_EVENT, { detail: { buildId: resolvedBuild } }));
  } catch {
    // Abaikan
  }

  try {
    if (swRegistration?.waiting) {
      swRegistration.waiting.postMessage({ type: 'CLEAR_ALL_CACHES' });
      swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
    } else if (swRegistration?.active) {
      swRegistration.active.postMessage({ type: 'CLEAR_ALL_CACHES' });
    }
  } catch {
    // Worker sudah tidak dalam status waiting
  }
  try {
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((key) => window.caches.delete(key)));
    }
  } catch {
    // Abaikan kegagalan hapus cache browser
  }
  try {
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set('_pwa_v', resolvedBuild);
    window.location.replace(nextUrl.toString());
  } catch {
    window.location.reload();
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = typeof window !== 'undefined' && typeof window.atob === 'function'
    ? window.atob(base64)
    : '';
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

let lastPushSyncAt = 0;

export async function syncWebPushSubscription({ force = false } = {}) {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return null;
  if (Notification.permission !== 'granted') return null;
  if (!force && Date.now() - lastPushSyncAt < 300000) return null;

  try {
    const token = readTabAccessToken();
    const activeUser = readTabSessionUser();
    if (!token || !activeUser?.email) return null;

    let reg = swRegistration;
    if (!reg && 'serviceWorker' in navigator) {
      reg = await navigator.serviceWorker.ready;
      swRegistration = reg;
    }
    if (!reg?.pushManager) return null;

    const keyRes = await fetch(apiUrl('/api/v1/push/vapid-public-key'), {
      headers: { Accept: 'application/json' },
    });
    if (!keyRes.ok) return null;
    const keyData = await keyRes.json();
    const publicKey = String(keyData?.publicKey || '').trim();
    if (!publicKey) return null;

    const applicationServerKey = urlBase64ToUint8Array(publicKey);
    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }

    const subJson = typeof subscription.toJSON === 'function' ? subscription.toJSON() : subscription;
    await fetch(apiUrl('/api/v1/push/subscribe'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ subscription: subJson }),
    });

    lastPushSyncAt = Date.now();
    emitPwaState();
    return subJson;
  } catch {
    return null;
  }
}

export async function unsubscribeWebPushOnLogout(tokenOverride = '') {
  if (typeof window === 'undefined') return false;
  const token = tokenOverride || readTabAccessToken();
  lastPushSyncAt = 0;
  try {
    const reg = swRegistration || (await navigator.serviceWorker?.getRegistration?.());
    const sub = await reg?.pushManager?.getSubscription?.();
    const endpoint = String(sub?.endpoint || '').trim();
    if (endpoint && typeof fetch === 'function') {
      await fetch(apiUrl('/api/v1/push/unsubscribe'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Tab-Isolated': '1',
        },
        body: JSON.stringify({ endpoint }),
      }).catch(() => undefined);
    }
    if (sub && typeof sub.unsubscribe === 'function') {
      await sub.unsubscribe().catch(() => undefined);
    }
    emitPwaState();
    return Boolean(endpoint);
  } catch {
    return false;
  }
}

export function bindAutomaticNotificationActivation() {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return () => {};

  const syncIfAlreadyGranted = () => {
    try {
      const activeUser = readTabSessionUser();
      if (!activeUser?.email) return;
      if (Notification.permission === 'granted' && isOsNotificationEnabledByUser()) {
        syncWebPushSubscription();
      }
    } catch {
      // Abaikan
    }
  };

  syncIfAlreadyGranted();
  window.addEventListener('focus', syncIfAlreadyGranted);
  return () => {
    window.removeEventListener('focus', syncIfAlreadyGranted);
  };
}

export async function triggerPwaInstallPrompt() {
  if (!deferredInstallPrompt) {
    return { outcome: 'manual-instructions', platform: detectMobilePlatform() };
  }
  try {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    if (choice?.outcome === 'accepted') {
      deferredInstallPrompt = null;
    }
    emitPwaState();
    return { outcome: choice?.outcome || 'dismissed', platform: detectMobilePlatform() };
  } catch {
    return { outcome: 'manual-instructions', platform: detectMobilePlatform() };
  }
}

export async function requestOsNotificationPermission() {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission !== 'default') {
    if (Notification.permission === 'granted') {
      setOsNotificationEnabledByUser(true);
      syncWebPushSubscription();
    }
    emitPwaState();
    return Notification.permission;
  }
  if (pendingPermissionRequest) {
    return pendingPermissionRequest;
  }
  try {
    pendingPermissionRequest = Promise.resolve(Notification.requestPermission());
    const result = await pendingPermissionRequest;
    if (result === 'granted') {
      setOsNotificationEnabledByUser(true);
      syncWebPushSubscription();
    }
    emitPwaState();
    return result;
  } catch {
    return Notification.permission || 'default';
  } finally {
    pendingPermissionRequest = null;
  }
}

/**
 * Bunyi lonceng notifikasi lembut menggunakan Web Audio API tanpa ketergantungan berkas MP3 eksternal.
 */
export function playNotificationChime(priority = 'IMPORTANT') {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = priority === 'URGENT' ? [587.33, 880, 1174.66] : [523.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.25);
    });
    setTimeout(() => {
      ctx.close().catch(() => undefined);
    }, 900);
  } catch {
    // Abaikan jika kebijakan autoplay menahan audio sebelum interaksi pertama
  }
}

function readSeenNotificationIds() {
  const combined = [];
  const collect = (storage) => {
    try {
      const parsed = JSON.parse(storage?.getItem?.(SEEN_NOTIF_IDS_KEY) || '[]');
      if (Array.isArray(parsed)) parsed.forEach((id) => combined.push(id));
    } catch {
      // Abaikan
    }
  };
  if (typeof localStorage !== 'undefined') collect(localStorage);
  if (typeof sessionStorage !== 'undefined') collect(sessionStorage);
  return [...new Set(combined)];
}

function hasSeenNotificationId(dedupeId) {
  if (!dedupeId) return false;
  return readSeenNotificationIds().includes(dedupeId);
}

function markSeenNotificationId(dedupeId) {
  if (!dedupeId) return;
  const next = [dedupeId, ...readSeenNotificationIds().filter((id) => id !== dedupeId)].slice(0, 250);
  const serialized = JSON.stringify(next);
  try {
    localStorage?.setItem?.(SEEN_NOTIF_IDS_KEY, serialized);
  } catch {
    // Abaikan jika kuota penuh
  }
  try {
    sessionStorage?.setItem?.(SEEN_NOTIF_IDS_KEY, serialized);
  } catch {
    // Abaikan
  }
}

/**
 * Mengirim notifikasi tingkat sistem operasi (muncul di layar HP / bilah status di luar aplikasi)
 * selama pengguna masih dalam sesi login aktif.
 */
export async function dispatchOsNotification({
  id = '',
  title = 'PERFORMA ITPLN',
  body = '',
  priority = 'IMPORTANT',
  url = '/internal',
  actionLabel = 'Buka Portal Kinerja',
  force = false,
} = {}) {
  if (typeof window === 'undefined') return false;

  // Pastikan hanya mengirim notifikasi selama pengguna masih login (kecuali uji paksa)
  if (!force) {
    try {
      const activeUser = readTabSessionUser();
      if (!activeUser?.email) return false;
    } catch {
      return false;
    }
    if (!isOsNotificationEnabledByUser()) return false;
    if (id && hasSeenNotificationId(id)) return false;
  }

  if (id) markSeenNotificationId(id);

  // Getaran perangkat seluler (Android)
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(priority === 'URGENT' ? [220, 80, 220, 80, 300] : [160, 70, 180]);
    }
  } catch {
    // Abaikan
  }

  playNotificationChime(priority);

  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return false;
  }

  const tag = id || `performa-${Date.now()}`;
  const payload = {
    title,
    body,
    tag,
    priority,
    url,
    actionUrl: url,
    actionLabel,
  };

  try {
    const reg = swRegistration || (await navigator.serviceWorker?.getRegistration?.());
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(title, {
        body,
        icon: '/logo_pln.png',
        badge: '/logo_pln.png',
        tag,
        renotify: true,
        requireInteraction: priority === 'URGENT',
        vibrate: priority === 'URGENT' ? [260, 90, 260, 90, 340] : [180, 80, 220],
        data: { url, broadcastId: id || null },
        actions: [
          { action: 'open', title: actionLabel },
          { action: 'dismiss', title: 'Tutup' },
        ],
      });
      return true;
    }
    if (reg?.active) {
      reg.active.postMessage({ type: 'SHOW_OS_NOTIFICATION', payload });
      return true;
    }
  } catch {
    // Fallback ke konstruktor Notification standar
  }

  try {
    const n = new Notification(title, {
      body,
      icon: '/logo_pln.png',
       badge: '/logo_pln.png',
      tag,
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}
