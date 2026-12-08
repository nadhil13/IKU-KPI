/**
 * Penyimpanan Notifikasi In-App Realtime & Rekam Jejak Email (Email Audit Trail) PERFORMA ITPLN.
 * Menangani pemberitahuan revisi per item/bagian, siaran admin (broadcast), sinkronisasi struktur tabel,
 * serta perubahan status periode lengkap dengan tautan tujuan (deep-link) dan log pengiriman email.
 */
import { readMergedUsers } from '../auth/authAccounts.js';
import { getUserPicCodes, normalizePicCodes } from '../kpi/kpiSchema.js';
import { dispatchOsNotification } from '../../lib/pwaNotifications.js';
import {
  readTabSessionUser,
  readTabAccessToken,
  readTabScopedRaw,
  writeTabScopedRaw,
} from '../../lib/sessionIsolation.js';
import { apiUrl } from '../../lib/apiConfig.js';

export const NOTIFICATIONS_STORAGE_KEY = 'prp_notifications_v1';
export const EMAIL_OUTBOX_STORAGE_KEY = 'prp_email_outbox_v1';
export const NOTIFICATIONS_EVENT = 'prp-notifications-updated';

const readJSON = (key, fallback) => {
  try {
    const raw = readTabScopedRaw(key);
    return raw ? (JSON.parse(raw) ?? fallback) : fallback;
  } catch {
    return fallback;
  }
};

const writeJSON = (key, value) => {
  try {
    writeTabScopedRaw(key, JSON.stringify(value));
  } catch {
    // Abaikan kuota penyimpanan penuh
  }
};

export function readAllNotifications() {
  const list = readJSON(NOTIFICATIONS_STORAGE_KEY, []);
  return Array.isArray(list) ? list : [];
}

export const readNotifications = readAllNotifications;

export function readEmailOutboxLogs() {
  const list = readJSON(EMAIL_OUTBOX_STORAGE_KEY, []);
  return Array.isArray(list) ? list : [];
}

export const readEmailOutbox = readEmailOutboxLogs;

export function doesNotificationMatchUser(notif, user) {
  if (!notif || !user || !user.email) return false;
  const email = user.email.toLowerCase();
  const targetType = String(notif.targetType || 'ALL').toUpperCase();
  const targetValue = String(notif.targetValue || '').trim();
  if (user.createdAt && notif.createdAt && targetType !== 'USER' && user.role !== 'superadmin_prp') {
    const userCreatedMs = Date.parse(user.createdAt);
    const notifCreatedMs = Date.parse(notif.createdAt);
    if (Number.isFinite(userCreatedMs) && Number.isFinite(notifCreatedMs) && notifCreatedMs < userCreatedMs - 5000) {
      return false;
    }
  }
  if (user.role === 'superadmin_prp' && notif.includeSuperadmin) return true;

  if (targetType === 'ALL') return true;
  if (targetType === 'ROLE') {
    if (targetValue === 'kpi_only') return user.role === 'kpi_only' || user.role === 'dual';
    if (targetValue === 'iku_only') return user.role === 'iku_only' || user.role === 'dual';
    return user.role === targetValue;
  }
  if (targetType === 'PIC') {
    const targetPics = new Set(normalizePicCodes(targetValue).map((c) => c.toLowerCase()));
    const userPics = getUserPicCodes(user).map((c) => c.toLowerCase());
    return userPics.some((code) => targetPics.has(code));
  }
  if (targetType === 'USER') {
    const allowedEmails = targetValue
      .split(/[,;\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    return allowedEmails.includes(email);
  }
  return false;
}

export function resolveRecipientEmails(targetType = 'ALL', targetValue = '') {
  const users = readMergedUsers().filter((u) => u.status !== 'Nonaktif');
  const matched = users.filter((u) => doesNotificationMatchUser({ targetType, targetValue }, u));
  return [...new Set(matched.map((u) => u.email.toLowerCase()))];
}

export function recordEmailAuditDispatch({
  kind = 'REVISION',
  toEmails = [],
  recipientLabel = '',
  subject = '',
  body = '',
  actionUrl = '/internal',
  actorEmail = '',
  indicatorCode = '',
  period = '',
} = {}) {
  const sessionUser = readTabSessionUser();
  const effectiveActorEmail = actorEmail || sessionUser?.email || 'admin@itpln.ac.id';
  const cleanEmails = [...new Set((Array.isArray(toEmails) ? toEmails : [toEmails]).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
  const now = new Date().toISOString();
  const entry = {
    id: `email-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    messageId: `<${kind.toLowerCase()}-${Date.now()}@performa.itpln.ac.id>`,
    kind,
    toEmails: cleanEmails,
    recipientLabel: recipientLabel || cleanEmails.join(', ') || 'Unit Terkait',
    subject: subject || '[PERFORMA ITPLN] Pemberitahuan Sistem Kinerja',
    body: body || '',
    actionUrl: actionUrl || '/internal',
    actorEmail: effectiveActorEmail,
    indicatorCode: indicatorCode || '',
    period: period || '',
    sentAt: now,
    status: 'TERCATAT_OUTBOX_AUDIT',
    gatewayNote: 'Tercatat pada outbox audit sistem; status pengiriman gateway diperbarui sesuai respons server.',
  };

  const prev = readEmailOutboxLogs();
  const next = [entry, ...prev].slice(0, 250);
  writeJSON(EMAIL_OUTBOX_STORAGE_KEY, next);

  // Kirim juga ke endpoint backend apabila tersedia dan perbarui status gateway secara jujur
  if (typeof fetch === 'function') {
    const token = readTabAccessToken();
    if (token) {
      fetch(apiUrl('/api/v1/notifications/email'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Tab-Isolated': '1',
        },
        body: JSON.stringify(entry),
      })
        .then(async (res) => {
          const ct = res.headers.get('content-type') || '';
          if (!ct.includes('application/json')) return;
          const data = await res.json();
          const resolvedStatus = data?.deliveryStatus === 'SENT_GATEWAY'
            ? 'TERKIRIM_GATEWAY'
            : data?.deliveryStatus === 'FAILED_GATEWAY'
              ? 'GAGAL_GATEWAY'
              : 'TERCATAT_OUTBOX_AUDIT';
          const currentLogs = readEmailOutboxLogs();
          const updatedLogs = currentLogs.map((item) => (
            item?.id === entry.id
              ? { ...item, status: resolvedStatus, deliveryStatus: data?.deliveryStatus || item.deliveryStatus }
              : item
          ));
          writeJSON(EMAIL_OUTBOX_STORAGE_KEY, updatedLogs);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event(NOTIFICATIONS_EVENT));
          }
        })
        .catch(() => {});
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(NOTIFICATIONS_EVENT));
    window.dispatchEvent(new CustomEvent('prp-admin-updated', { detail: { localOnly: true } }));
  }
  return entry;
}

export function pushRealtimeNotification({
  kind = 'INFO',
  priority = '',
  title = '',
  message = '',
  targetType = 'ALL',
  targetValue = '',
  actionUrl = '/internal',
  actionLabel = 'Buka Halaman Terkait',
  actorEmail = '',
  actorName = '',
  senderEmail = '',
  senderName = '',
  indicatorCode = '',
  period = '',
  sendEmail = false,
  includeSuperadmin = false,
  suppressOsNotification = false,
} = {}) {
  if (!title.trim()) return null;
  const sessionActor = readTabSessionUser();
  const resolvedActorEmail = actorEmail || senderEmail || sessionActor?.email || 'admin@itpln.ac.id';
  const resolvedActorName = actorName || senderName || sessionActor?.unit || sessionActor?.name || 'Admin Sistem KPI';
  const resolvedPriority = String(priority || (kind === 'REVISION' ? 'URGENT' : 'IMPORTANT')).toUpperCase();
  const now = new Date().toISOString();
  const toEmails = resolveRecipientEmails(targetType, targetValue);

  let emailAudit = null;
  if (sendEmail) {
    emailAudit = recordEmailAuditDispatch({
      kind,
      toEmails,
      recipientLabel: `${targetType}: ${targetValue || 'Semua Unit'}`,
      subject: `[PERFORMA ITPLN - ${kind}] ${title.trim()}`,
      body: `${message.trim()}\n\nTautan Tindak Lanjut: ${actionUrl}\nWaktu: ${new Date(now).toLocaleString('id-ID')}\nPengirim: ${resolvedActorName} (${resolvedActorEmail})`,
      actionUrl,
      actorEmail: resolvedActorEmail,
      indicatorCode,
      period,
    });
  }

  const notif = {
    id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind,
    priority: resolvedPriority,
    title: title.trim(),
    message: message.trim(),
    targetType: String(targetType || 'ALL').toUpperCase(),
    targetValue: String(targetValue || '').trim(),
    actionUrl: actionUrl || '/internal',
    actionLabel: actionLabel || 'Buka Halaman Terkait',
    actorEmail: resolvedActorEmail,
    actorName: resolvedActorName,
    indicatorCode,
    period,
    includeSuperadmin: Boolean(includeSuperadmin),
    emailAuditId: emailAudit?.id || null,
    emailRecipients: toEmails,
    readBy: resolvedActorEmail ? [String(resolvedActorEmail).trim().toLowerCase()] : [],
    createdAt: now,
  };

  const existing = readAllNotifications();
  const next = [notif, ...existing].slice(0, 250);
  writeJSON(NOTIFICATIONS_STORAGE_KEY, next);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(NOTIFICATIONS_EVENT, { detail: notif }));
    window.dispatchEvent(new CustomEvent('prp-admin-updated', { detail: { localOnly: true } }));
    try {
      if (!suppressOsNotification) {
        const activeUser = readTabSessionUser();
        const isSelfActor = activeUser?.email
          && String(activeUser.email).toLowerCase() === String(resolvedActorEmail).toLowerCase();
        if (activeUser && !isSelfActor && doesNotificationMatchUser(notif, activeUser)) {
          dispatchOsNotification({
            id: notif.id,
            title: `[${notif.kind}] ${notif.title}`,
            body: notif.message,
            url: notif.actionUrl,
            actionLabel: notif.actionLabel,
            priority: resolvedPriority,
          });
        }
      }
    } catch {
      // Abaikan jika di luar konteks browser
    }
  }

  return notif;
}

export function getNotificationsForUser(user) {
  if (!user?.email) return [];
  const email = user.email.toLowerCase();
  const all = readAllNotifications();
  return all
    .filter((n) => doesNotificationMatchUser(n, user))
    .map((n) => {
      const isSelfActor = String(n.actorEmail || '').trim().toLowerCase() === email;
      const inReadBy = Array.isArray(n.readBy) && n.readBy.some((r) => String(r).toLowerCase() === email);
      return {
        ...n,
        isRead: isSelfActor || inReadBy,
      };
    });
}

export function markUnitSubmissionNotificationsRead(unitEmail, readerEmail) {
  const cleanUnit = String(unitEmail || '').trim().toLowerCase();
  const cleanReader = String(readerEmail || '').trim().toLowerCase();
  if (!cleanUnit || !cleanReader) return;
  const all = readAllNotifications();
  let changed = false;
  const next = all.map((n) => {
    const kind = String(n?.kind || '').toUpperCase();
    const title = String(n?.title || '').trim().toLowerCase();
    const actor = String(n?.actorEmail || '').trim().toLowerCase();
    const isUnitSubmit = (kind === 'SUBMISSION_STATUS' || kind === 'WORKFLOW')
      && title.startsWith('pengajuan kpi')
      && actor === cleanUnit;
    if (!isUnitSubmit) return n;
    const readBy = Array.isArray(n.readBy) ? n.readBy : [];
    if (readBy.some((r) => String(r).toLowerCase() === cleanReader)) return n;
    changed = true;
    return { ...n, readBy: [...readBy, cleanReader] };
  });
  if (changed) {
    writeJSON(NOTIFICATIONS_STORAGE_KEY, next);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(NOTIFICATIONS_EVENT));
    }
  }
}

export function markNotificationRead(notifId, userEmail) {
  if (!notifId || !userEmail) return;
  const email = userEmail.toLowerCase();
  const all = readAllNotifications();
  let changed = false;
  const next = all.map((n) => {
    if (n.id !== notifId) return n;
    const readBy = Array.isArray(n.readBy) ? n.readBy : [];
    if (readBy.some((r) => String(r).toLowerCase() === email)) return n;
    changed = true;
    return { ...n, readBy: [...readBy, email] };
  });
  if (changed) {
    writeJSON(NOTIFICATIONS_STORAGE_KEY, next);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(NOTIFICATIONS_EVENT));
    }
  }
}

export function markAllNotificationsRead(user) {
  if (!user?.email) return;
  const email = user.email.toLowerCase();
  const all = readAllNotifications();
  let changed = false;
  const next = all.map((n) => {
    const isVisibleToUser = doesNotificationMatchUser(n, user);
    if (!isVisibleToUser) return n;
    const readBy = Array.isArray(n.readBy) ? n.readBy : [];
    if (readBy.some((r) => String(r).toLowerCase() === email)) return n;
    changed = true;
    return { ...n, readBy: [...readBy, email] };
  });
  if (changed) {
    writeJSON(NOTIFICATIONS_STORAGE_KEY, next);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(NOTIFICATIONS_EVENT));
    }
  }
}

export function subscribeNotifications(callback) {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (event) => {
    // Saat terautentikasi, notifikasi diisolasi per tab di sessionStorage sehingga storage event tab lain diabaikan
    if (readTabAccessToken()) return;
    if (!event.key || event.key === NOTIFICATIONS_STORAGE_KEY || event.key === EMAIL_OUTBOX_STORAGE_KEY) {
      callback();
    }
  };
  window.addEventListener(NOTIFICATIONS_EVENT, callback);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(NOTIFICATIONS_EVENT, callback);
    window.removeEventListener('storage', onStorage);
  };
}

export function buildMailtoHref({ toEmails = [], subject = '', body = '' } = {}) {
  const recipients = (Array.isArray(toEmails) ? toEmails : [toEmails])
    .map((addr) => String(addr || '').trim())
    .filter(Boolean)
    .map((addr) => encodeURIComponent(addr))
    .join(',');
  return `mailto:${recipients}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
