import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus, Search, SlidersHorizontal, ShieldCheck, Pencil, Trash2, X, Check, KeyRound, Copy, Power, RotateCcw, Eye, EyeOff
} from 'lucide-react';
import gsap from 'gsap';
import { MOCK_ACCOUNTS, readMergedUsers } from '../../auth/authAccounts';
import { useAuth } from '../../auth/hooks/useAuth';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { prefersReducedMotion, runArchitecturalMotion } from '../../../lib/smoothScroll';
import { normalizePicCodes, readMasterPicCatalog } from '../../kpi/kpiSchema';
import { syncActiveKpiFormUnits } from '../../kpi/kpiWorkflowStore';
import { deleteUserViaBackend, flushPendingStorePushNow, getAccessToken, saveUserViaBackend } from '../../../lib/realtimeSync';
import { writeScopedJson } from '../../../lib/scopedStorage';
import { generateTemporaryPassword, minimumPasswordLength, notifyAdminUpdated, readAudit, readOrganization, resetUserPassword, saveOrganization, writeAudit } from '../adminStore';
import './Users.css';

const usersList = MOCK_ACCOUNTS;

const roleLabels = {
  all: 'Semua peran',
  kpi_only: 'Unit Kerja KPI (PIC Utama)',
  pimpinan: 'Pimpinan / Rektorat (Hanya Lihat)',
  spi: 'Satuan Pengawasan Internal (SPI)',
  superadmin_prp: 'Admin (Superadmin Tunggal)',
};

const PIMPINAN_PRESETS = [
  { label: 'Rektor ITPLN (R)', shortName: 'Rektor', avatar: 'REKT', unit: 'Rektorat ITPLN (R)', badge: 'PIMPINAN · R' },
  { label: 'Wakil Rektor I (WR 1)', shortName: 'WR 1', avatar: 'WR1', unit: 'Wakil Rektor I (WR 1)', badge: 'PIMPINAN · WR 1' },
  { label: 'Wakil Rektor II (WR 2)', shortName: 'WR 2', avatar: 'WR2', unit: 'Wakil Rektor II (WR 2)', badge: 'PIMPINAN · WR 2' },
  { label: 'Wakil Rektor III (WR 3)', shortName: 'WR 3', avatar: 'WR3', unit: 'Wakil Rektor III (WR 3)', badge: 'PIMPINAN · WR 3' },
  { label: 'Wakil Rektor IV (WR 4)', shortName: 'WR 4', avatar: 'WR4', unit: 'Wakil Rektor IV (WR 4)', badge: 'PIMPINAN · WR 4' },
];

const ROLE_GOVERNANCE_RULES = [
  {
    role: 'superadmin_prp',
    title: 'Admin (Superadmin Tunggal)',
    scope: 'Otoritas Penuh Sistem & Tata Kelola',
    rule: 'Wajib tepat 1 akun aktif (tidak boleh ganda) agar tidak terjadi bentrok data, perubahan struktur tabel, maupun konfigurasi.',
  },
  {
    role: 'pimpinan',
    title: 'Pimpinan / Rektorat (R, WR 1 - WR 4)',
    scope: 'Dashboard Eksekutif & Skor Institusi (Hanya Lihat)',
    rule: 'Dapat ditambahkan untuk jajaran pimpinan. Tanpa menu inputan, tanpa rincian isian/eviden, tanpa buku panduan; fokus pantau status Hijau/Kuning/Merah.',
  },
  {
    role: 'kpi_only',
    title: 'Unit Kerja KPI (PIC Utama)',
    scope: 'Input Realisasi & Bukti Eviden per Kode PIC',
    rule: 'Wajib memiliki minimal 1 Kode PIC Penanggung Jawab. Terisolasi penuh per unit kerja dan mendukung unggah dokumen maks. 2 MB atau tautan.',
  },
  {
    role: 'spi',
    title: 'Satuan Pengawasan Internal (SPI)',
    scope: 'Pemeriksaan Rekap Tervalidasi & Input Mandiri SPI',
    rule: 'Hanya melihat data unit lain yang sudah disahkan Admin serta mengisi indikator KPI mandiri unit SPI.',
  },
];

const readUsers = () => {
  const auditLogs = readAudit();
  const lastLoginByEmail = new Map();
  (Array.isArray(auditLogs) ? auditLogs : []).forEach((entry) => {
    if (entry?.action !== 'LOGIN_BERHASIL' || !entry.actor || !entry.at) return;
    const key = String(entry.actor).trim().toLowerCase();
    if (!lastLoginByEmail.has(key)) {
      lastLoginByEmail.set(key, entry.at);
    }
  });
  return readMergedUsers().map((user) => {
    const emailKey = String(user.email || '').trim().toLowerCase();
    const loginAt = lastLoginByEmail.get(emailKey) || user.lastLoginAt || null;
    const formattedLogin = loginAt && Number.isFinite(Date.parse(loginAt))
      ? `Login terakhir: ${new Date(loginAt).toLocaleString('id-ID')}`
      : (user.lastActivity || 'Belum tercatat');
    return {
      ...user,
      picCodes: (user.role === 'superadmin_prp' || user.role === 'pimpinan') ? [] : (Array.isArray(user.picCodes) ? user.picCodes : []),
      roleLabel: roleLabels[user.role] || user.role,
      accessScope: user.role === 'superadmin_prp'
        ? 'OTORITAS PENUH KPI (SUPERADMIN TUNGGAL)'
        : user.role === 'pimpinan'
          ? 'DASHBOARD EKSEKUTIF · HANYA LIHAT (VIEW-ONLY)'
          : user.role === 'spi'
            ? 'REKAP TERVALIDASI & INPUT MANDIRI SPI'
            : 'PORTAL KPI UNIT',
      lastLoginAt: loginAt,
      lastActivity: formattedLogin,
    };
  });
};

export default function Users() {
  const { currentUser } = useAuth();
  const pageRef = useRef(null);
  const modalRef = useRef(null);
  const confirmCancelRef = useRef(null);
  const resetDoneRef = useRef(null);
  const [users, setUsers] = useState(readUsers);
  const [picCatalog, setPicCatalog] = useState(readMasterPicCatalog);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterRole, setFilterRole] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [editing, setEditing] = useState(null);
  const [showPassword, setShowPassword] = useState(false);
  const [modalError, setModalError] = useState('');
  const [pageNotice, setPageNotice] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null);
  const [resetResult, setResetResult] = useState(null);
  const [newPicCodeInput, setNewPicCodeInput] = useState('');
  const [newPicNameInput, setNewPicNameInput] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(30);

  const [savingUser, setSavingUser] = useState(false);

  useEffect(() => {
    const refresh = (event) => {
      if (event?.type === 'storage' && event.key && !['prp_users', 'prp_audit', 'prp_organization'].includes(event.key)) {
        return;
      }
      setUsers(readUsers());
      setPicCatalog(readMasterPicCatalog());
    };
    window.addEventListener('prp-admin-updated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('prp-admin-updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  useEffect(() => {
    if (!editing && !confirmAction && !resetResult) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (confirmAction) setConfirmAction(null);
        else if (resetResult) setResetResult(null);
        else if (editing) {
          setEditing(null);
          setShowPassword(false);
          setModalError('');
        }
        return;
      }
      if (event.key === 'Tab' && editing && !confirmAction && modalRef.current) {
        const focusables = [...modalRef.current.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [editing, confirmAction, resetResult]);

  const editingId = editing?.id || null;
  useEffect(() => {
    if (!editingId || !modalRef.current) return undefined;
    const modalEl = modalRef.current;
    const firstInput = modalEl.querySelector('input:not([disabled]), select:not([disabled])');
    firstInput?.focus();
    if (prefersReducedMotion()) {
      gsap.set(modalEl, { opacity: 1, clearProps: 'transform' });
      return undefined;
    }
    const tween = gsap.fromTo(
      modalEl,
      { opacity: 0, y: 10 },
      {
        opacity: 1,
        y: 0,
        duration: 0.24,
        ease: 'expo.out',
        clearProps: 'transform',
        overwrite: 'auto',
      },
    );
    return () => {
      tween.kill();
    };
  }, [editingId]);

  useEffect(() => {
    if (!confirmAction) return undefined;
    const raf = requestAnimationFrame(() => {
      confirmCancelRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [confirmAction]);

  useEffect(() => {
    if (!resetResult) return undefined;
    const raf = requestAnimationFrame(() => {
      resetDoneRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [resetResult]);

  const deriveUserMonogram = (role, picCodes = [], name = '', currentAvatar = '') => {
    const raw = String(currentAvatar || '').trim().toUpperCase();
    if (raw && raw !== 'PIC') return raw.slice(0, 4);
    if (role === 'superadmin_prp') return 'ADM';
    if (role === 'pimpinan') return 'PIMP';
    if (role === 'spi') return 'SPI';
    if (Array.isArray(picCodes) && picCodes.length > 0 && picCodes[0]) {
      return String(picCodes[0]).trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'UNIT';
    }
    const initials = String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => part[0])
      .join('')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    return initials.slice(0, 3) || 'UNIT';
  };

  const persist = (next, { skipPushFlush = false } = {}) => {
    setUsers(next);
    writeScopedJson('prp_users', next);
    syncActiveKpiFormUnits({ silent: skipPushFlush });
    notifyAdminUpdated({ localOnly: skipPushFlush, keys: ['prp_users'] });
    if (!skipPushFlush) {
      flushPendingStorePushNow().catch(() => undefined);
    }
  };

  const openCreate = () => {
    setPicCatalog(readMasterPicCatalog());
    setModalError('');
    setShowPassword(false);
    const nextId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `user-${crypto.randomUUID()}`
      : `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    setEditing({
      id: nextId,
      name: '',
      unit: '',
      email: '',
      password: '',
      role: 'kpi_only',
      picCodes: ['BAKT'],
      status: 'Aktif',
      avatar: '',
    });
  };

  const togglePicSelection = (code) => {
    setEditing((prev) => {
      if (!prev) return prev;
      const current = normalizePicCodes(prev.picCodes || []);
      const exists = current.some((c) => c.toLowerCase() === code.toLowerCase());
      const nextPics = exists
        ? current.filter((c) => c.toLowerCase() !== code.toLowerCase())
        : [...current, code];
      return { ...prev, picCodes: nextPics };
    });
  };

  const saveUser = async () => {
    if (savingUser) return;
    const latest = readUsers();
    const original = latest.find((item) => item.id === editing.id);
    const email = editing.email.trim().toLowerCase();
    const minLen = minimumPasswordLength();
    if (
      !editing.name.trim()
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || (!original && !editing.password)
      || (editing.password && editing.password.length < minLen)
    ) {
      setModalError(`Nama, email valid, dan kata sandi minimal ${minLen} karakter wajib diisi (kata sandi saat edit boleh dikosongkan).`);
      return;
    }
    const needsPic = editing.role === 'kpi_only';
    const cleanPicCodes = needsPic
      ? normalizePicCodes(editing.picCodes || [])
      : (editing.role === 'spi' ? ['SPI'] : []);
    if (needsPic && cleanPicCodes.length === 0) {
      setModalError('Pilih minimal satu Kode PIC Penanggung Jawab untuk akun Unit Kerja KPI.');
      return;
    }
    if (latest.some((item) => item.email.toLowerCase() === email && item.id !== editing.id)) {
      setModalError('Alamat email tersebut sudah digunakan oleh akun lain.');
      return;
    }
    if (original?.email === currentUser?.email && (email !== original.email || editing.role !== original.role || editing.status !== original.status)) {
      setModalError('Email, peran, dan status akun sesi aktif sendiri tidak dapat diubah.');
      return;
    }
    if (original && usersList.some((base) => base.id === original.id) && email !== original.email) {
      setModalError('Email akun bawaan sistem tidak dapat diubah.');
      return;
    }
    if (
      editing.role === 'superadmin_prp'
      && latest.some((item) => item.id !== editing.id && item.role === 'superadmin_prp')
    ) {
      setModalError('Aturan Tata Kelola: Akun Superadmin hanya boleh dimiliki oleh satu pihak tunggal agar tidak terjadi bentrok data dan konfigurasi.');
      return;
    }
    if (
      original?.role === 'superadmin_prp'
      && original.status === 'Aktif'
      && (editing.role !== 'superadmin_prp' || editing.status !== 'Aktif')
      && !latest.some((item) => item.id !== original.id && item.role === 'superadmin_prp' && item.status === 'Aktif')
    ) {
      setModalError('Minimal satu akun Superadmin aktif harus tetap tersedia.');
      return;
    }

    const badgeText = editing.role === 'kpi_only'
      ? `PIC UTAMA: ${cleanPicCodes.join(', ')}`
      : editing.role === 'pimpinan'
        ? (String(editing.badge || '').trim() || `PIMPINAN · ${String(editing.shortName || 'REKTORAT').trim().toUpperCase()}`)
        : editing.role === 'spi'
          ? 'SPI · REKAP & INPUT MANDIRI'
          : 'ADMIN';

    const titleText = editing.role === 'kpi_only'
      ? `PIC Utama Unit ${cleanPicCodes.join(', ')}`
      : editing.role === 'pimpinan'
        ? `Pimpinan · ${editing.name.trim()}`
        : editing.role === 'spi'
          ? 'Satuan Pengawasan Internal (SPI)'
          : 'Admin';

    const scopeText = editing.role === 'spi'
      ? 'Rekapitulasi Tervalidasi & Input Mandiri KPI SPI'
      : editing.role === 'pimpinan'
        ? 'Dashboard Eksekutif & Skor Institusi (Hanya Lihat)'
        : editing.role === 'superadmin_prp'
          ? 'Otoritas Penuh Seluruh Unit KPI (Superadmin Tunggal)'
          : `KPI (${cleanPicCodes.join(', ')})`;

    const derivedAvatar = deriveUserMonogram(
      editing.role,
      cleanPicCodes,
      editing.name,
      editing.avatar && editing.avatar !== 'PIC' ? editing.avatar : '',
    );
    const derivedShortName = String(editing.shortName || '').trim()
      || (editing.role === 'kpi_only' && cleanPicCodes[0]
        ? cleanPicCodes[0]
        : editing.role === 'pimpinan'
          ? editing.name.trim()
          : derivedAvatar);

    const normalized = {
      ...original,
      ...editing,
      password: editing.password || original?.password,
      passwordUpdatedByAdmin: Boolean(editing.password),
      email,
      name: editing.name.trim(),
      shortName: derivedShortName,
      avatar: derivedAvatar,
      unit: (editing.unit || editing.name).trim(),
      picCodes: cleanPicCodes,
      badge: badgeText,
      roleTitle: titleText,
      roleLabel: roleLabels[editing.role] || editing.role,
      accessScope: scopeText,
    };
    const exists = !!original;

    setSavingUser(true);
    try {
      const hasBackendSession = Boolean(getAccessToken());
      const serverRes = await saveUserViaBackend(normalized);
      if (serverRes.handled && !serverRes.ok) {
        setModalError(serverRes.error || 'Server menolak penyimpanan akun pengguna.');
        return;
      }
      if (hasBackendSession && !serverRes.handled) {
        setModalError(serverRes.error || 'Server backend tidak dapat mengonfirmasi penyimpanan akun. Coba simpan ulang saat koneksi stabil.');
        return;
      }
      if (serverRes.handled && serverRes.ok) {
        syncActiveKpiFormUnits({ silent: true });
        setUsers(readUsers());
        notifyAdminUpdated({ localOnly: true });
      } else {
        persist(exists ? latest.map((item) => (item.id === normalized.id ? normalized : item)) : [...latest, normalized]);
        writeAudit(
          exists ? 'EDIT_AKUN' : 'TAMBAH_AKUN',
          `Akun ${email}: ${normalized.role}${cleanPicCodes.length ? ` [PIC: ${cleanPicCodes.join(', ')}]` : ''}, ${normalized.status}`,
          currentUser?.email,
        );
      }
      // Tautkan otomatis picEmail pada entitas organisasi yang memiliki kode PIC cocok namun belum bertaut email
      if (cleanPicCodes.length > 0 && normalized.role !== 'pimpinan') {
        try {
          const currentOrg = readOrganization();
          const codeSet = new Set(cleanPicCodes.map((c) => String(c).toLowerCase()));
          let orgChanged = false;
          const patchOrgBucket = (arr) => (Array.isArray(arr) ? arr : []).map((entry) => {
            if (typeof entry === 'string') {
              const codeMatch = entry.match(/\(([A-Za-z0-9_-]{2,20})\)\s*$/);
              const extractedCode = codeMatch ? codeMatch[1] : '';
              if (extractedCode && codeSet.has(extractedCode.toLowerCase())) {
                orgChanged = true;
                return {
                  id: `org-auto-${extractedCode.toLowerCase()}`,
                  name: entry.replace(/\s*\([A-Za-z0-9_-]{2,20}\)\s*$/, '').trim() || entry,
                  code: extractedCode,
                  parentId: '',
                  picEmail: email,
                };
              }
              return entry;
            }
            if (entry && typeof entry === 'object') {
              const entryCode = String(entry.code || '').trim().toLowerCase();
              if (entryCode && codeSet.has(entryCode) && !String(entry.picEmail || '').trim()) {
                orgChanged = true;
                return { ...entry, picEmail: email };
              }
            }
            return entry;
          });
          const nextOrg = {
            faculties: patchOrgBucket(currentOrg?.faculties),
            departments: patchOrgBucket(currentOrg?.departments),
            units: patchOrgBucket(currentOrg?.units),
          };
          if (orgChanged) {
            saveOrganization(nextOrg, currentUser?.email || 'Admin');
            flushPendingStorePushNow().catch(() => undefined);
          }
        } catch {
          // Abaikan bila struktur organisasi tidak tersedia
        }
      }
      setModalError('');
      setShowPassword(false);
      setEditing(null);
      setPageNotice({
        type: 'ok',
        text: exists ? `Akun ${email} berhasil diperbarui.` : `Akun baru ${email} berhasil ditambahkan.`,
      });
    } finally {
      setSavingUser(false);
    }
  };

  const requestRemoveUser = (target) => {
    const latest = readUsers();
    if (!target || target.email === currentUser?.email || usersList.some((base) => base.id === target.id)) {
      setPageNotice({ type: 'error', text: 'Akun sesi sendiri atau akun bawaan sistem tidak dapat dihapus.' });
      return;
    }
    if (target.role === 'superadmin_prp' && target.status === 'Aktif' && !latest.some((item) => item.id !== target.id && item.role === 'superadmin_prp' && item.status === 'Aktif')) {
      setPageNotice({ type: 'error', text: 'Superadmin aktif terakhir tidak dapat dihapus.' });
      return;
    }
    setConfirmAction({ type: 'delete', user: target });
  };

  const toggleUser = (user) => {
    if (user.email === currentUser?.email) {
      setPageNotice({ type: 'error', text: 'Akun sesi aktif tidak dapat dinonaktifkan sendiri.' });
      return;
    }
    const nextStatus = user.status === 'Aktif' ? 'Nonaktif' : 'Aktif';
    const latest = readUsers();
    if (user.role === 'superadmin_prp' && nextStatus === 'Nonaktif' && !latest.some((item) => item.id !== user.id && item.role === 'superadmin_prp' && item.status === 'Aktif')) {
      setPageNotice({ type: 'error', text: 'Superadmin aktif terakhir tidak dapat dinonaktifkan.' });
      return;
    }
    setConfirmAction({ type: 'toggle', user, nextStatus });
  };

  const executeConfirmAction = async () => {
    if (!confirmAction?.user) return;
    const target = confirmAction.user;
    const hasBackendSession = Boolean(getAccessToken());
    if (confirmAction.type === 'delete') {
      const serverRes = await deleteUserViaBackend(target.email);
      if (serverRes.handled && !serverRes.ok) {
        setPageNotice({ type: 'error', text: serverRes.error || `Gagal menghapus akun ${target.email} di server.` });
        setConfirmAction(null);
        return;
      }
      if (hasBackendSession && !serverRes.handled) {
        setPageNotice({ type: 'error', text: `Server tidak dapat mengonfirmasi penghapusan akun ${target.email}. Coba lagi.` });
        setConfirmAction(null);
        return;
      }
      const latest = readUsers();
      persist(
        latest.filter((item) => item.id !== target.id && item.email?.toLowerCase() !== target.email?.toLowerCase()),
        { skipPushFlush: Boolean(serverRes.handled && serverRes.ok) },
      );
      if (!serverRes.handled) {
        writeAudit('HAPUS_AKUN', `Akun ${target.email} dihapus`, currentUser?.email);
      }
      setPageNotice({ type: 'ok', text: `Akun ${target.email} berhasil dihapus dari daftar akses.` });
    } else if (confirmAction.type === 'toggle') {
      const nextStatus = confirmAction.nextStatus || (target.status === 'Aktif' ? 'Nonaktif' : 'Aktif');
      const latest = readUsers();
      if (target.role === 'superadmin_prp' && nextStatus === 'Nonaktif' && !latest.some((item) => item.id !== target.id && item.role === 'superadmin_prp' && item.status === 'Aktif')) {
        setPageNotice({ type: 'error', text: 'Superadmin aktif terakhir tidak dapat dinonaktifkan.' });
        setConfirmAction(null);
        return;
      }
      const updatedUser = { ...target, status: nextStatus };
      const serverRes = await saveUserViaBackend(updatedUser);
      if (serverRes.handled && !serverRes.ok) {
        setPageNotice({ type: 'error', text: serverRes.error || `Gagal mengubah status akun ${target.email}.` });
        setConfirmAction(null);
        return;
      }
      if (hasBackendSession && !serverRes.handled) {
        setPageNotice({ type: 'error', text: serverRes.error || `Server tidak dapat mengonfirmasi perubahan status akun ${target.email}.` });
        setConfirmAction(null);
        return;
      }
      if (serverRes.handled && serverRes.ok) {
        syncActiveKpiFormUnits({ silent: true });
        setUsers(readUsers());
        notifyAdminUpdated({ localOnly: true });
      } else {
        persist(latest.map((item) => (item.id === target.id ? updatedUser : item)));
        writeAudit(nextStatus === 'Aktif' ? 'AKTIFKAN_AKUN' : 'NONAKTIFKAN_AKUN', `Akun ${target.email} diubah menjadi ${nextStatus}`, currentUser?.email);
      }
      setPageNotice({ type: 'ok', text: `Status akun ${target.email} diubah menjadi ${nextStatus}.` });
    } else if (confirmAction.type === 'reset') {
      const temporaryPassword = generateTemporaryPassword();
      const serverRes = await saveUserViaBackend({
        ...target,
        password: temporaryPassword,
        mustChangePassword: true,
        passwordUpdatedByAdmin: true,
      });
      if (serverRes.handled && !serverRes.ok) {
        setPageNotice({ type: 'error', text: serverRes.error || `Gagal menyimpan reset kata sandi untuk ${target.email}.` });
        setConfirmAction(null);
        return;
      }
      if (hasBackendSession && !serverRes.handled) {
        setPageNotice({ type: 'error', text: serverRes.error || `Server tidak dapat mengonfirmasi reset kata sandi untuk ${target.email}.` });
        setConfirmAction(null);
        return;
      }
      if (serverRes.handled && serverRes.ok) {
        resetUserPassword(target, currentUser?.email, { localOnly: true, temporaryPasswordOverride: temporaryPassword });
      } else {
        writeScopedJson('prp_users', readUsers());
        resetUserPassword(target, currentUser?.email, { localOnly: false, temporaryPasswordOverride: temporaryPassword });
      }
      setUsers(readUsers());
      setResetResult({ email: target.email, temporaryPassword, copied: false });
      setPageNotice({ type: 'ok', text: `Kata sandi sementara dibuat dan disimpan ke server untuk ${target.email}.` });
    }
    setConfirmAction(null);
  };

  const filteredUsers = useMemo(() => users.filter((user) => {
    const query = searchQuery.toLowerCase();
    const picText = (user.picCodes || []).join(' ').toLowerCase();
    const unitText = String(user.unit || '').toLowerCase();
    const matchesSearch = user.name.toLowerCase().includes(query)
      || user.email.toLowerCase().includes(query)
      || unitText.includes(query)
      || picText.includes(query);
    const matchesRole = filterRole === 'all' || user.role === filterRole;
    const matchesStatus = filterStatus === 'all' || String(user.status || 'Aktif') === filterStatus;
    return matchesSearch && matchesRole && matchesStatus;
  }), [users, searchQuery, filterRole, filterStatus]);

  useEffect(() => {
    if (!pageRef.current) return undefined;
    return runArchitecturalMotion(pageRef.current, {
      heroSelector: '.users-head-anim',
      revealGroups: [
        { selector: '.users-stat', stagger: 0.05 },
        { selector: '.users-table-card', stagger: 0.06 },
      ],
    });
  }, []);

  const activeTotalCount = users.filter((item) => item.status !== 'Nonaktif').length;
  const inactiveTotalCount = users.length - activeTotalCount;
  const kpiActiveCount = users.filter((item) => (item.role === 'kpi_only' || item.role === 'dual') && item.status === 'Aktif').length;
  const pimpinanActiveCount = users.filter((item) => item.role === 'pimpinan' && item.status === 'Aktif').length;
  const spiCount = users.filter((item) => item.role === 'spi' && item.status === 'Aktif').length;
  const hasOtherSuperadminForModal = Boolean(
    editing && users.some((item) => item.id !== editing.id && item.role === 'superadmin_prp'),
  );

  return (
    <section ref={pageRef} className="users-page">
      <div className="users-heading">
        <div className="users-header-copy users-head-anim">
          <div className="ent-eyebrow">
            <ShieldCheck size={12} /> KELOMPOK MENU AKUN · MANAJEMEN PENGGUNA KPI
          </div>
          <h1 className="users-title">Manajemen Pengguna</h1>
          <p className="users-description">
            Kelola akun Portal KPI ITPLN, jajaran Pimpinan / Rektorat (R, WR 1-4) berstatus Hanya Lihat, aturan Superadmin tunggal, penugasan Kode PIC unit kerja, akses SPI, serta timestamp login terakhir.
          </p>
        </div>
        <button className="users-action users-head-anim" type="button" onClick={openCreate}>
          <Plus size={16} /> Tambah Akun Baru
        </button>
      </div>

      {pageNotice && (
        <div
          role={pageNotice.type === 'error' ? 'alert' : 'status'}
          style={{
            marginBottom: '1rem',
            padding: '0.8rem 1rem',
            borderRadius: '8px',
            border: pageNotice.type === 'error' ? '1px solid #FCA5A5' : '1px solid #B8CAD4',
            background: pageNotice.type === 'error' ? '#FEF2F2' : '#EDF3F6',
            color: pageNotice.type === 'error' ? '#B91C1C' : '#072534',
            fontSize: '0.8rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
          }}
        >
          <span>{pageNotice.text}</span>
          <button
            type="button"
            onClick={() => setPageNotice(null)}
            aria-label="Tutup pemberitahuan"
            style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', minWidth: '44px', minHeight: '44px', display: 'grid', placeItems: 'center' }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      <div className="users-stats" aria-label="Ringkasan pengguna">
        <div className="users-stat">
          <span>Total Akun</span>
          <strong>{users.length.toString().padStart(2, '0')}</strong>
          <small>{activeTotalCount} Aktif · {inactiveTotalCount} Nonaktif</small>
        </div>
        <button
          type="button"
          className="users-stat"
          style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit' }}
          aria-pressed={filterRole === 'pimpinan'}
          onClick={() => setFilterRole((role) => (role === 'pimpinan' ? 'all' : 'pimpinan'))}
        >
          <span>Akun Pimpinan (R &amp; WR 1-4)</span>
          <strong>{pimpinanActiveCount.toString().padStart(2, '0')}</strong>
          <small>
            Hanya Lihat Eksekutif ·{' '}
            {filterRole === 'pimpinan' ? 'klik untuk semua akun' : 'klik untuk saring pimpinan'}
          </small>
        </button>
        <div className="users-stat">
          <span>Akun Unit PIC &amp; SPI Aktif</span>
          <strong>{(kpiActiveCount + spiCount).toString().padStart(2, '0')}</strong>
          <small>{kpiActiveCount} Unit PIC + {spiCount} Unit SPI aktif</small>
        </div>
        <button
          type="button"
          className="users-stat"
          style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit' }}
          aria-pressed={filterRole === 'superadmin_prp'}
          onClick={() => setFilterRole((role) => (role === 'superadmin_prp' ? 'all' : 'superadmin_prp'))}
        >
          <span>Superadmin Tunggal</span>
          <strong>{users.filter((item) => item.role === 'superadmin_prp').length.toString().padStart(2, '0')}</strong>
          <small>
            Maks. 1 akun aktif ·{' '}
            {filterRole === 'superadmin_prp' ? 'klik untuk semua akun' : 'tidak boleh ganda'}
          </small>
        </button>
      </div>

      {/* Pengaturan Role & Aturan Penambahan Akun */}
      <section
        aria-label="Pengaturan Role dan Aturan Penambahan Akun"
        style={{
          marginBottom: '1.25rem',
          border: '1px solid #CBD5E1',
          borderRadius: '8px',
          background: '#FFFFFF',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '0.85rem 1.15rem',
            background: '#F7FAFB',
            borderBottom: '1px solid #D8E4EA',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.5rem',
          }}
        >
          <div>
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 800, color: '#0E7480', letterSpacing: '0.07em', textTransform: 'uppercase' }}>
              PENGATURAN ROLE &amp; ATURAN PENAMBAHAN AKUN
            </div>
            <h2 style={{ margin: '0.15rem 0 0', fontFamily: 'Outfit, sans-serif', fontSize: '1rem', fontWeight: 800, color: '#072534' }}>
              Matriks Hak Akses &amp; Kebijakan Superadmin Tunggal
            </h2>
          </div>
          <span
            style={{
              fontFamily: 'var(--ent-mono)',
              fontSize: '0.67rem',
              fontWeight: 800,
              color: '#094E68',
              background: '#EDF3F6',
              border: '1px solid #B8CAD4',
              borderRadius: '6px',
              padding: '0.3rem 0.65rem',
            }}
          >
            SUPERADMIN AKTIF: {users.filter((item) => item.role === 'superadmin_prp' && item.status === 'Aktif').length}/1 (TUNGGAL)
          </span>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 250px), 1fr))',
            gap: '0.75rem',
            padding: '0.95rem 1.15rem',
          }}
        >
          {ROLE_GOVERNANCE_RULES.map((item) => (
            <div
              key={item.role}
              style={{
                padding: '0.8rem 0.9rem',
                borderRadius: '6px',
                border: item.role === 'superadmin_prp' ? '1.5px solid #094E68' : '1px solid #D8E4EA',
                background: item.role === 'superadmin_prp' ? '#F7FAFB' : '#FFFFFF',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.3rem',
              }}
            >
              <strong style={{ fontSize: '0.82rem', color: '#072534' }}>{item.title}</strong>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.65rem', fontWeight: 700, color: '#0E7480' }}>
                {item.scope}
              </span>
              <p style={{ margin: '0.15rem 0 0', fontSize: '0.74rem', color: '#334155', lineHeight: 1.48 }}>
                {item.rule}
              </p>
            </div>
          ))}
        </div>
      </section>

      <div className="users-table-card">
        <div className="users-toolbar">
          <div className="users-search">
            <Search size={15} />
            <input
              id="users-search-input"
              name="users_search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Cari nama unit, email, atau kode PIC (mis. BAKT, LPPM)..."
              aria-label="Cari pengguna"
            />
          </div>
          <label className="users-filter" htmlFor="users-role-filter">
            <SlidersHorizontal size={14} />
            <span className="sr-only">Filter peran</span>
            <select
              id="users-role-filter"
              name="users_role_filter"
              value={filterRole}
              onChange={(event) => setFilterRole(event.target.value)}
              aria-label="Filter peran"
            >
              {Object.entries(roleLabels).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label className="users-filter" htmlFor="users-status-filter">
            <Power size={14} />
            <span className="sr-only">Filter status akun</span>
            <select
              id="users-status-filter"
              name="users_status_filter"
              value={filterStatus}
              onChange={(event) => setFilterStatus(event.target.value)}
              aria-label="Filter status akun"
            >
              <option value="all">Semua status</option>
              <option value="Aktif">Status: Aktif</option>
              <option value="Nonaktif">Status: Nonaktif</option>
            </select>
          </label>
          <span className="users-result-count">{filteredUsers.length.toString().padStart(2, '0')} AKUN</span>
        </div>

        <HorizontalTableViewport className="users-table-wrap" panLabel="Geser tabel akun pengguna">
          <table className="users-table">
            <thead>
              <tr>
                <th>Identitas Pengguna &amp; Unit</th>
                <th>Peran Otoritas</th>
                <th>Hak Input PIC / Cakupan</th>
                <th>Waktu Login Terakhir</th>
                <th>Status &amp; Tindakan</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.slice(0, visibleLimit).map((user) => {
                const isCurrent = currentUser?.email === user.email;
                return (
                  <tr className={`users-row ${isCurrent ? 'is-current' : ''}`} key={user.id}>
                    <td>
                      <div className="user-identity">
                        <span className="user-avatar">{user.avatar}</span>
                        <span>
                          <strong>{user.name}</strong>
                          <small>{user.email}{user.unit ? ` · ${user.unit}` : ''}{isCurrent ? ' · Sesi Aktif Anda' : ''}</small>
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="user-role"><i />{user.roleLabel}</span>
                    </td>
                    <td className="user-scope">
                      <div>{user.accessScope}</div>
                      {(user.role === 'kpi_only' || user.role === 'dual') && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginTop: '0.25rem' }}>
                          {(user.picCodes?.length ? user.picCodes : ['Belum dipetakan']).map((code) => (
                            <strong
                              key={code}
                              style={{
                                fontFamily: 'var(--ent-mono)',
                                fontSize: '0.68rem',
                                fontWeight: 800,
                                color: '#094E68',
                              }}
                            >
                              PIC Utama: {code}
                            </strong>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="user-activity">{user.lastActivity}</td>
                    <td>
                      <span className={`user-status ${user.status === 'Aktif' ? 'is-active' : 'is-inactive'}`}>
                        <i />{user.status}
                      </span>
                      <div className="user-row-actions">
                        <button
                          type="button"
                          className="user-mini-btn"
                          title="Edit pengguna dan kode PIC"
                          onClick={() => {
                            setPicCatalog(readMasterPicCatalog());
                            setModalError('');
                            setShowPassword(false);
                            setEditing({ ...user, picCodes: user.picCodes || [], password: '' });
                          }}
                        >
                          <Pencil size={12} /> Edit
                        </button>
                        <button
                          type="button"
                          className="user-mini-btn"
                          title="Reset kata sandi"
                          onClick={() => setConfirmAction({ type: 'reset', user })}
                        >
                          <KeyRound size={12} /> Reset
                        </button>
                        <button type="button" className="user-mini-btn" title="Aktifkan atau nonaktifkan akun" onClick={() => toggleUser(user)}>
                          <Power size={12} /> {user.status === 'Aktif' ? 'Nonaktifkan' : 'Aktifkan'}
                        </button>
                        {!usersList.some((base) => base.email === user.email) && (
                          <button type="button" className="user-mini-btn danger" title="Hapus user" onClick={() => requestRemoveUser(user)}>
                            <Trash2 size={12} /> Hapus
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {filteredUsers.length > visibleLimit && (
            <div style={{ padding: '0.85rem 1.2rem', borderTop: '1px solid #D8E4EA', background: '#F7FAFB', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
              <span style={{ fontSize: '0.76rem', color: '#475569', fontWeight: 600 }}>
                Menampilkan {Math.min(visibleLimit, filteredUsers.length)} dari {filteredUsers.length} akun
              </span>
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px' }}
                onClick={() => setVisibleLimit((prev) => prev + 30)}
              >
                <Plus size={14} />
                <span>Tampilkan Lebih Banyak ({filteredUsers.length - visibleLimit} tersisa)</span>
              </button>
            </div>
          )}
          {filteredUsers.length === 0 && (
            <div className="users-empty">
              <div>Tidak ada pengguna yang sesuai dengan kata kunci pencarian atau filter peran.</div>
              {(searchQuery || filterRole !== 'all' || filterStatus !== 'all') && (
                <div style={{ marginTop: '0.85rem' }}>
                  <button
                    type="button"
                    className="ent-btn"
                    style={{ minHeight: '44px' }}
                    onClick={() => {
                      setSearchQuery('');
                      setFilterRole('all');
                      setFilterStatus('all');
                    }}
                  >
                    <RotateCcw size={14} />
                    <span>Reset Pencarian &amp; Filter</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </HorizontalTableViewport>

        <footer className="users-footer">
          <span>ACCESS GOVERNANCE · INTERNAL ITPLN</span>
          <span>Seluruh perubahan hak akses PIC dan reset kredensial tercatat otomatis dalam Audit Trail</span>
        </footer>
      </div>

      {editing && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tambah atau edit pengguna"
          data-lenis-prevent
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setEditing(null);
              setShowPassword(false);
              setModalError('');
            }
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1350,
            background: 'rgba(6, 44, 61, 0.56)',
            display: 'grid',
            placeItems: 'center',
            padding: '1rem',
            overflowY: 'auto',
          }}
        >
          <div
            ref={modalRef}
            style={{
              width: 'min(580px, 100%)',
              maxHeight: '92dvh',
              overflowY: 'auto',
              background: '#FFFFFF',
              border: '1px solid #B8CAD4',
              borderRadius: '8px',
              boxShadow: '0 20px 48px rgba(7, 37, 52, 0.2)',
              padding: 'clamp(1.15rem, 3vw, 1.75rem)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '1.25rem' }}>
              <div>
                <div className="ent-eyebrow" style={{ marginBottom: '0.35rem' }}>KONFIGURASI AKUN & HAK INPUT PIC</div>
                <h2 style={{ margin: 0, fontSize: '1.2rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
                  {users.some((u) => u.id === editing.id) ? 'Edit Identitas & Kode PIC Pengguna' : 'Tambah Akun Unit / PIC Baru'}
                </h2>
              </div>
              <button
                type="button"
                aria-label="Tutup modal pengguna"
                onClick={() => {
                  setEditing(null);
                  setShowPassword(false);
                  setModalError('');
                }}
                className="ent-btn"
                style={{ minWidth: '44px', minHeight: '44px', padding: '0.45rem' }}
              >
                <X size={17} />
              </button>
            </div>

            {modalError && (
              <div
                role="alert"
                style={{
                  marginBottom: '0.9rem',
                  padding: '0.7rem 0.9rem',
                  borderRadius: '6px',
                  border: '1px solid #FCA5A5',
                  background: '#FEF2F2',
                  color: '#B91C1C',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                }}
              >
                {modalError}
              </div>
            )}

            <div style={{ display: 'grid', gap: '0.9rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: '0.75rem' }}>
                <label htmlFor="user-modal-name" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>
                  Nama Lengkap / Operator
                  <input
                    id="user-modal-name"
                    name="user_name"
                    className="ent-input"
                    style={{ minHeight: '44px' }}
                    aria-label="Nama pengguna"
                    placeholder="Contoh: Biro Akuntansi ITPLN"
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  />
                </label>

                <label htmlFor="user-modal-unit" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>
                  Nama Unit Kerja
                  <input
                    id="user-modal-unit"
                    name="user_unit"
                    className="ent-input"
                    style={{ minHeight: '44px' }}
                    aria-label="Unit kerja pengguna"
                    placeholder="Contoh: Biro Keuangan & Akuntansi"
                    value={editing.unit || ''}
                    onChange={(e) => setEditing({ ...editing, unit: e.target.value })}
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: '0.75rem' }}>
                <label htmlFor="user-modal-email" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>
                  Alamat Email Institusi
                  <input
                    id="user-modal-email"
                    name="user_email"
                    className="ent-input"
                    style={{ minHeight: '44px' }}
                    aria-label="Email login"
                    disabled={(users.some((user) => user.id === editing.id) && editing.email.trim().toLowerCase() === currentUser?.email?.toLowerCase()) || usersList.some((base) => base.id === editing.id)}
                    type="email"
                    placeholder="nama.unit@itpln.ac.id"
                    value={editing.email}
                    onChange={(e) => setEditing({ ...editing, email: e.target.value })}
                  />
                </label>

                <label htmlFor="user-modal-password" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>
                  Kata Sandi
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <input
                      id="user-modal-password"
                      name="user_password"
                      className="ent-input"
                      style={{ minHeight: '44px', paddingRight: '3rem' }}
                      aria-label="Password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={minimumPasswordLength()}
                      required={!users.some((user) => user.id === editing.id)}
                      placeholder={`Min. ${minimumPasswordLength()} karakter`}
                      value={editing.password || ''}
                      onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                      title={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                      onClick={() => setShowPassword((prev) => !prev)}
                      style={{
                        position: 'absolute',
                        right: '0px',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        width: '44px',
                        height: '44px',
                        background: 'transparent',
                        border: 'none',
                        color: '#475569',
                        cursor: 'pointer',
                        display: 'inline-grid',
                        placeItems: 'center',
                        borderRadius: '6px',
                      }}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '0.75rem' }}>
                <label htmlFor="user-modal-role" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>
                  Peran Otoritas
                  <select
                    id="user-modal-role"
                    name="user_role"
                    className="ent-select"
                    style={{ minHeight: '44px' }}
                    aria-label="Peran"
                    disabled={editing.email === currentUser?.email}
                    value={editing.role}
                    onChange={(e) => {
                      const nextRole = e.target.value;
                      setEditing((prev) => {
                        if (!prev) return prev;
                        if (nextRole === 'pimpinan') {
                          return { ...prev, role: 'pimpinan', picCodes: [], badge: prev.badge || 'PIMPINAN' };
                        }
                        if (nextRole === 'spi') {
                          return { ...prev, role: 'spi', picCodes: ['SPI'] };
                        }
                        return { ...prev, role: nextRole };
                      });
                    }}
                  >
                      <option value="kpi_only">Unit Kerja KPI (PIC Utama)</option>
                      <option value="pimpinan">Pimpinan / Rektorat (Hanya Lihat)</option>
                      <option value="spi">Satuan Pengawasan Internal (SPI)</option>
                      <option value="superadmin_prp" disabled={hasOtherSuperadminForModal}>
                        {hasOtherSuperadminForModal
                          ? 'Admin / Superadmin (Terkunci: Hanya 1 Akun)'
                          : 'Admin (Superadmin Tunggal)'}
                      </option>
                  </select>
                  {hasOtherSuperadminForModal && (
                    <span style={{ fontSize: '0.68rem', color: '#475569', fontWeight: 500, lineHeight: 1.4 }}>
                      Peran Superadmin dikunci pada satu akun aktif agar tidak terjadi bentrok data.
                    </span>
                  )}
                </label>

                <label htmlFor="user-modal-status" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>
                  Status Akun
                  <select
                    id="user-modal-status"
                    name="user_status"
                    className="ent-select"
                    style={{ minHeight: '44px' }}
                    aria-label="Status"
                    disabled={editing.email === currentUser?.email}
                    value={editing.status}
                    onChange={(e) => setEditing({ ...editing, status: e.target.value })}
                  >
                    <option>Aktif</option>
                    <option>Nonaktif</option>
                  </select>
                </label>
              </div>

              {editing.role === 'pimpinan' && (
                <div
                  style={{
                    border: '1px solid #D8E4EA',
                    borderRadius: '8px',
                    padding: '0.85rem',
                    background: '#F7FAFB',
                    display: 'grid',
                    gap: '0.6rem',
                  }}
                >
                  <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
                    Konfigurasi Jabatan &amp; Label Pimpinan (Rektor / WR 1 - WR 4)
                  </div>
                  <p style={{ margin: 0, fontSize: '0.73rem', color: '#475569', lineHeight: 1.45 }}>
                    Akun Pimpinan memiliki hak akses <strong>Hanya Lihat (View-Only)</strong> khusus Dashboard Eksekutif serta Capaian &amp; Skor Institusi tanpa menu inputan, tanpa berkas eviden, dan tanpa buku panduan.
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                    {PIMPINAN_PRESETS.map((preset) => (
                      <button
                        key={preset.shortName}
                        type="button"
                        onClick={() => setEditing((prev) => (prev ? {
                          ...prev,
                          name: preset.label,
                          shortName: preset.shortName,
                          unit: preset.unit,
                          avatar: preset.avatar,
                          badge: preset.badge,
                        } : prev))}
                        style={{
                          minHeight: '38px',
                          padding: '0.3rem 0.65rem',
                          borderRadius: '6px',
                          border: editing.shortName === preset.shortName ? '1.5px solid #094E68' : '1px solid #94A3B8',
                          background: editing.shortName === preset.shortName ? '#094E68' : '#FFFFFF',
                          color: editing.shortName === preset.shortName ? '#FFFFFF' : '#072534',
                          fontFamily: 'var(--ent-mono)',
                          fontSize: '0.7rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {preset.shortName}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: '0.65rem' }}>
                    <label htmlFor="user-modal-shortname" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>
                      Label Singkat (mis. Rektor, WR 1)
                      <input
                        id="user-modal-shortname"
                        name="user_shortname"
                        className="ent-input"
                        style={{ minHeight: '42px' }}
                        placeholder="Contoh: WR 1"
                        value={editing.shortName || ''}
                        onChange={(e) => setEditing({ ...editing, shortName: e.target.value })}
                      />
                    </label>
                    <label htmlFor="user-modal-avatar" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>
                      Kode Inisial (maks. 4 huruf)
                      <input
                        id="user-modal-avatar"
                        name="user_avatar"
                        className="ent-input"
                        style={{ minHeight: '42px' }}
                        maxLength={4}
                        placeholder="Contoh: WR1"
                        value={editing.avatar || ''}
                        onChange={(e) => setEditing({ ...editing, avatar: e.target.value.toUpperCase() })}
                      />
                    </label>
                  </div>
                </div>
              )}

              {(editing.role === 'kpi_only' || editing.role === 'dual') && (
                <div
                  style={{
                    border: '1px solid #D8E4EA',
                    borderRadius: '8px',
                    padding: '0.85rem',
                    background: '#F7FAFB',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.45rem' }}>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
                      Kode PIC Penanggung Jawab KPI (Isolasi Data &amp; Hak Input Unit)
                    </span>
                    <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', color: '#0E7480', fontWeight: 700 }}>
                      {(editing.picCodes || []).length} dipilih
                    </span>
                  </div>
                  <p style={{ margin: '0 0 0.6rem', fontSize: '0.73rem', color: '#475569', lineHeight: 1.45 }}>
                    Setiap akun unit hanya dapat mengakses, melihat, mengisi, dan mengekspor baris indikator KPI yang sesuai dengan kode PIC miliknya sendiri (terisolasi dari unit lain).
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', maxHeight: '160px', overflowY: 'auto' }}>
                    {picCatalog.map((entry) => {
                      const active = (editing.picCodes || []).some((c) => c.toLowerCase() === entry.code.toLowerCase());
                      return (
                        <button
                          key={entry.code}
                          type="button"
                          aria-pressed={active}
                          title={entry.name}
                          onClick={() => togglePicSelection(entry.code)}
                          style={{
                            minHeight: '44px',
                            padding: '0.35rem 0.72rem',
                            borderRadius: '6px',
                            border: active ? '1px solid #094E68' : '1px solid #64748B',
                            background: active ? '#094E68' : '#FFFFFF',
                            color: active ? '#FFFFFF' : '#072534',
                            fontFamily: 'var(--ent-mono)',
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.3rem',
                          }}
                        >
                          {active ? <Check size={12} /> : <Plus size={12} />}
                          <span>{entry.code}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div style={{ marginTop: '0.7rem', paddingTop: '0.65rem', borderTop: '1px solid #D8E4EA', display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                    <input
                      type="text"
                      name="new_pic_code"
                      aria-label="Kode Bagian PIC Baru"
                      className="ent-input"
                      placeholder="Kode Bagian Baru (mis. BBTI)"
                      value={newPicCodeInput}
                      onChange={(e) => setNewPicCodeInput(e.target.value)}
                      style={{ flex: '1 1 130px', minHeight: '44px', fontSize: '0.74rem' }}
                    />
                    <input
                      type="text"
                      name="new_pic_name"
                      aria-label="Nama Unit Bagian PIC Baru"
                      className="ent-input"
                      placeholder="Nama Unit/Bagian Baru"
                      value={newPicNameInput}
                      onChange={(e) => setNewPicNameInput(e.target.value)}
                      style={{ flex: '2 1 180px', minHeight: '44px', fontSize: '0.74rem' }}
                    />
                    <button
                      type="button"
                      className="ent-btn"
                      style={{ minHeight: '44px', fontSize: '0.72rem', fontWeight: 700 }}
                      onClick={() => {
                        const code = newPicCodeInput.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
                        if (!code) return;
                        const label = newPicNameInput.trim() ? `${newPicNameInput.trim()} (${code})` : `Bagian ${code} (${code})`;
                        const org = readOrganization();
                        const nextUnits = [...new Set([...(org.units || []), label])];
                        saveOrganization({ ...org, units: nextUnits }, currentUser?.email || 'Superadmin PRP');
                        setPicCatalog(readMasterPicCatalog());
                        togglePicSelection(code);
                        if (!editing.unit) {
                          setEditing((prev) => (prev ? { ...prev, unit: label } : prev));
                        }
                        setNewPicCodeInput('');
                        setNewPicNameInput('');
                      }}
                    >
                      <Plus size={13} /> Tambah Bagian/PIC Baru
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '0.6rem', marginTop: '1.5rem' }}>
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px' }}
                onClick={() => {
                  setEditing(null);
                  setShowPassword(false);
                  setModalError('');
                }}
              >
                <X size={15} />
                <span>Batal</span>
              </button>
              <button className="users-action" type="button" style={{ minHeight: '44px' }} onClick={saveUser}>
                <Check size={15} /> Simpan Pengguna
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {confirmAction && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="users-confirm-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setConfirmAction(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1400,
            background: 'rgba(6, 44, 61, 0.56)',
            display: 'grid',
            placeItems: 'center',
            padding: '1rem',
          }}
        >
          <div style={{ width: 'min(440px, 100%)', background: '#FFFFFF', borderRadius: '8px', border: '1px solid #094E68', padding: '1.35rem', boxShadow: '0 20px 48px rgba(7, 37, 52, 0.22)' }}>
            <h2 id="users-confirm-title" style={{ margin: '0 0 0.5rem', fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
              {confirmAction.type === 'delete'
                ? 'Hapus Akun Pengguna?'
                : confirmAction.type === 'toggle'
                  ? (confirmAction.nextStatus === 'Nonaktif' ? 'Nonaktifkan Akun Pengguna?' : 'Aktifkan Kembali Akun Pengguna?')
                  : 'Reset Kata Sandi Akun?'}
            </h2>
            <p style={{ margin: '0 0 1.15rem', fontSize: '0.82rem', color: '#334155', lineHeight: 1.55 }}>
              {confirmAction.type === 'delete'
                ? `Akun ${confirmAction.user.email} akan dihapus permanen dari daftar akses PERFORMA ITPLN.`
                : confirmAction.type === 'toggle'
                  ? (confirmAction.nextStatus === 'Nonaktif'
                    ? `Akun ${confirmAction.user.email} akan dinonaktifkan sementara sehingga tidak dapat masuk ke portal hingga diaktifkan kembali.`
                    : `Akun ${confirmAction.user.email} akan diaktifkan kembali sehingga dapat mengakses portal KPI sesuai hak PIC.`)
                  : `Sistem akan membuat kata sandi sementara untuk ${confirmAction.user.email} dan mewajibkan penggantian pada login berikutnya.`}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', flexWrap: 'wrap' }}>
              <button ref={confirmCancelRef} type="button" className="ent-btn" style={{ minHeight: '44px' }} onClick={() => setConfirmAction(null)}>
                <X size={15} />
                <span>Batal</span>
              </button>
              <button
                type="button"
                className="ent-btn ent-btn-primary"
                style={{
                  minHeight: '44px',
                  ...(confirmAction.type === 'delete' || (confirmAction.type === 'toggle' && confirmAction.nextStatus === 'Nonaktif')
                    ? { background: '#B91C1C', borderColor: '#B91C1C' }
                    : {}),
                }}
                onClick={executeConfirmAction}
              >
                {confirmAction.type === 'delete' ? <Trash2 size={15} /> : confirmAction.type === 'toggle' ? <Power size={15} /> : <KeyRound size={15} />}
                <span>
                  {confirmAction.type === 'delete'
                    ? 'Ya, Hapus Akun'
                    : confirmAction.type === 'toggle'
                      ? (confirmAction.nextStatus === 'Nonaktif' ? 'Ya, Nonaktifkan' : 'Ya, Aktifkan')
                      : 'Buat Kata Sandi Baru'}
                </span>
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {resetResult && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="users-reset-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setResetResult(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1400,
            background: 'rgba(6, 44, 61, 0.56)',
            display: 'grid',
            placeItems: 'center',
            padding: '1rem',
          }}
        >
          <div style={{ width: 'min(450px, 100%)', background: '#FFFFFF', borderRadius: '8px', border: '1px solid #094E68', padding: '1.35rem', boxShadow: '0 20px 48px rgba(7, 37, 52, 0.22)' }}>
            <h2 id="users-reset-title" style={{ margin: '0 0 0.5rem', fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
              Kata Sandi Sementara Dibuat
            </h2>
            <p style={{ margin: '0 0 0.75rem', fontSize: '0.82rem', color: '#334155', lineHeight: 1.55 }}>
              Salin kredensial sementara untuk <strong>{resetResult.email}</strong> dan serahkan secara privat kepada pemilik akun:
            </p>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', padding: '0.7rem 0.9rem', background: '#EDF3F6', border: '1px solid #64748B', borderRadius: '6px', marginBottom: '1.1rem' }}>
              <code style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.92rem', fontWeight: 700, color: '#072534', wordBreak: 'break-all' }}>
                {resetResult.temporaryPassword}
              </code>
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px' }}
                onClick={async () => {
                  try {
                    await navigator.clipboard?.writeText(resetResult.temporaryPassword);
                    setResetResult((prev) => (prev ? { ...prev, copied: true } : prev));
                  } catch {
                    // Clipboard API mungkin tidak tersedia di konteks non-HTTPS
                  }
                }}
              >
                <Copy size={14} /> {resetResult.copied ? 'Tersalin' : 'Salin'}
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button ref={resetDoneRef} type="button" className="ent-btn ent-btn-primary" style={{ minHeight: '44px' }} onClick={() => setResetResult(null)}>
                <Check size={15} />
                <span>Selesai</span>
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </section>
  );
}
