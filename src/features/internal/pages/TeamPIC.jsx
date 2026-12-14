import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Building2, Check, Database, GitBranch, Pencil, Plus, RotateCcw, Search, ShieldCheck, Trash2, Users, X } from 'lucide-react';
import { readMergedUsers } from '../../auth/authAccounts';
import { useAuth } from '../../auth/hooks/useAuth';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { runArchitecturalMotion } from '../../../lib/smoothScroll';
import { MASTER_KPI_PICS, extractPicCodeFromOrgEntry, readMasterPicCatalog } from '../../kpi/kpiSchema';
import { readOrganization, saveOrganization } from '../adminStore';
import { syncActiveKpiFormUnits } from '../../kpi/kpiWorkflowStore';
import { flushPendingStorePushNow } from '../../../lib/realtimeSync';
import './TeamPIC.css';

const TYPES = { units: 'Unit Kerja', faculties: 'Fakultas', bureaus: 'Biro', teams: 'Tim Kerja' };
const blank = (type = 'units') => ({ type, name: '', code: '', parentId: '', picEmail: '' });
const createOrgId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? `org-${crypto.randomUUID()}`
  : `org-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`);

const DEFAULT_PIC_EMAIL_BY_CODE = {
  PPA: 'ppa@itpln.ac.id',
  BAKT: 'bakt@itpln.ac.id',
  BAG: 'bag@itpln.ac.id',
  BKU: 'bku@itpln.ac.id',
  PJM: 'pjm@itpln.ac.id',
  PRP: 'prp.unit@itpln.ac.id',
  BPKA: 'bpka@itpln.ac.id',
  BKK: 'bkk@itpln.ac.id',
  BKAI: 'bkai@itpln.ac.id',
  BPIK: 'bpik@itpln.ac.id',
  BKM: 'bkm@itpln.ac.id',
  BSAR: 'bsar@itpln.ac.id',
  BPAD: 'bpad@itpln.ac.id',
  FAK: 'fak@itpln.ac.id',
  LPPM: 'lppm@itpln.ac.id',
  SDM: 'sdm@itpln.ac.id',
  BSDM: 'bsdm@itpln.ac.id',
  BKAN: 'bkan@itpln.ac.id',
  BPTI: 'bpti@itpln.ac.id',
  SPI: 'spi@itpln.ac.id',
  Akuntansi: 'akuntansi@itpln.ac.id',
  WBS: 'wbs@itpln.ac.id',
};

const LEGACY_ORG_PIC_FIX = {
  BKM: { old: 'bpik@itpln.ac.id', next: 'bkm@itpln.ac.id' },
  BSAR: { old: 'bpik@itpln.ac.id', next: 'bsar@itpln.ac.id' },
  BPAD: { old: 'bpik@itpln.ac.id', next: 'bpad@itpln.ac.id' },
  BSDM: { old: 'sdm@itpln.ac.id', next: 'bsdm@itpln.ac.id' },
  Akuntansi: { old: 'wbs@itpln.ac.id', next: 'akuntansi@itpln.ac.id' },
};

const LEGACY_ORG_NAME_FIX = {
  'Direktorat Perencanaan & Pengembangan (PRP)': 'Pusat Perencanaan dan Pengembangan (PRP)',
  'Satuan Pengawasan Intern (SPI)': 'Satuan Pengawasan Internal (SPI)',
  'Whistleblowing System (WBS)': 'Unit Kepatuhan & Whistleblowing System (WBS)',
};

const normalizeOrgItem = (entry, idx, type) => {
  if (entry && typeof entry === 'object') {
    const code = String(entry.code || '');
    const rawName = String(entry.name || '');
    const rawEmail = String(entry.picEmail || '').trim().toLowerCase();
    const picFix = LEGACY_ORG_PIC_FIX[code];
    const resolvedEmail = picFix && (!rawEmail || rawEmail === picFix.old)
      ? picFix.next
      : (rawEmail || DEFAULT_PIC_EMAIL_BY_CODE[code] || '');
    return {
      id: entry.id || `org-${type}-${idx}`,
      name: LEGACY_ORG_NAME_FIX[rawName] || rawName,
      code,
      parentId: String(entry.parentId || ''),
      picEmail: resolvedEmail,
    };
  }
  const rawLabel = String(entry || '').trim();
  const label = LEGACY_ORG_NAME_FIX[rawLabel] || rawLabel;
  const extractedCode = extractPicCodeFromOrgEntry(label);
  return {
    id: `org-${type}-${idx}-${extractedCode || 'item'}`,
    name: label,
    code: extractedCode,
    parentId: '',
    picEmail: DEFAULT_PIC_EMAIL_BY_CODE[extractedCode] || '',
  };
};

const loadOrganization = () => {
  const value = readOrganization() || {};
  return Object.fromEntries(
    Object.keys(TYPES).map((type) => [
      type,
      Array.isArray(value[type]) ? value[type].map((entry, idx) => normalizeOrgItem(entry, idx, type)) : [],
    ]),
  );
};

const loadAccounts = () => readMergedUsers();

const flatten = (organization) => Object.entries(organization).flatMap(([type, items]) => items.map((item) => ({ ...item, type })));
const keyOf = (item) => `${item.type}:${item.id}`;

export default function TeamPIC() {
  const pageRef = useRef(null);
  const { currentUser } = useAuth();
  const canEdit = currentUser?.role === 'superadmin_prp';
  const [organization, setOrganization] = useState(loadOrganization);
  const [accounts, setAccounts] = useState(loadAccounts);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [editor, setEditor] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(40);
  const deleteCancelBtnRef = useRef(null);

  useEffect(() => {
    const sync = (event) => {
      if (!event.key || event.key === 'prp_organization') setOrganization(loadOrganization());
      if (!event.key || event.key === 'prp_users') setAccounts(loadAccounts());
    };
    const local = () => sync({});
    window.addEventListener('storage', sync);
    window.addEventListener('prp-admin-updated', local);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('prp-admin-updated', local);
    };
  }, []);

  useEffect(() => {
    if (!editor && !pendingDelete) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (pendingDelete) setPendingDelete(null);
        else if (editor) setEditor(null);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [editor, pendingDelete]);

  useEffect(() => {
    if (!pendingDelete) return undefined;
    const raf = requestAnimationFrame(() => {
      deleteCancelBtnRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [pendingDelete]);

  useEffect(() => {
    if (!pageRef.current) return undefined;
    return runArchitecturalMotion(pageRef.current, {
      heroSelector: '.tp-anim-head',
      revealGroups: [
        { selector: '.tp-stat', stagger: 0.05 },
        { selector: '.tp-reveal-panel, .tp-directory', stagger: 0.06 },
      ],
    });
  }, []);

  const rows = useMemo(() => flatten(organization), [organization]);
  const parentOf = (item) => rows.find((candidate) => keyOf(candidate) === item.parentId);
  const picOf = (item) => {
    if (!item) return null;
    const itemEmailLower = String(item.picEmail || '').trim().toLowerCase();
    if (itemEmailLower) {
      const byEmail = accounts.find((account) => String(account?.email || '').trim().toLowerCase() === itemEmailLower);
      if (byEmail) return byEmail;
    }
    const itemCodeLower = String(item.code || '').trim().toLowerCase();
    if (itemCodeLower) {
      const byCode = accounts.find(
        (account) => account?.role !== 'pimpinan'
          && Array.isArray(account?.picCodes)
          && account.picCodes.some((c) => String(c || '').trim().toLowerCase() === itemCodeLower),
      );
      if (byCode) return byCode;
    }
    const itemNameLower = String(item.name || '').trim().toLowerCase();
    if (itemNameLower) {
      const byUnit = accounts.find(
        (account) => account?.role !== 'pimpinan'
          && (
            String(account?.unit || '').trim().toLowerCase() === itemNameLower
            || String(account?.name || '').trim().toLowerCase() === itemNameLower
          ),
      );
      if (byUnit) return byUnit;
    }
    return null;
  };
  const editingKey = editor?.id == null ? null : keyOf(editor);

  const isDescendant = (candidate, target, list = rows) => {
    const visited = new Set();
    let item = candidate;
    while (item?.parentId && !visited.has(keyOf(item))) {
      visited.add(keyOf(item));
      if (item.parentId === target) return true;
      item = list.find((entry) => keyOf(entry) === item.parentId);
    }
    return false;
  };

  const parents = rows.filter((item) => keyOf(item) !== editingKey && !isDescendant(item, editingKey));
  const visible = rows.filter((item) => {
    const text = [item.name, item.code, TYPES[item.type], parentOf(item)?.name, picOf(item)?.name, item.picEmail]
      .join(' ')
      .toLowerCase();
    return (filter === 'all' || item.type === filter) && text.includes(query.trim().toLowerCase());
  });

  const openEditor = (item) => {
    if (!canEdit) return;
    setAccounts(loadAccounts());
    setEditor(item ? { ...blank(item.type), ...item } : blank(filter === 'all' ? 'units' : filter));
    setErrors({});
    setMessage('');
  };

  const activePicCatalog = useMemo(() => {
    const masterCodeSet = new Set(MASTER_KPI_PICS.map((m) => m.code.toLowerCase()));
    const map = new Map(readMasterPicCatalog().map((entry) => [
      entry.code.toLowerCase(),
      { ...entry, isCustom: !masterCodeSet.has(entry.code.toLowerCase()) },
    ]));
    flatten(organization).forEach((item) => {
      const code = String(item.code || '').trim() || extractPicCodeFromOrgEntry(item.name);
      if (!code) return;
      const key = code.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          code,
          name: item.name || code,
          category: item.type || 'units',
          isCustom: !masterCodeSet.has(key),
        });
      }
    });
    return [...map.values()];
  }, [organization]);
  const customPicCount = useMemo(
    () => activePicCatalog.filter((entry) => entry.isCustom).length,
    [activePicCatalog],
  );

  const handleSeedMasterPics = () => {
    if (!canEdit) return;
    const latest = loadOrganization();
    const existingCodes = new Set(flatten(latest).map((item) => String(item.code || '').toLowerCase()).filter(Boolean));
    const next = {
      units: [...latest.units],
      faculties: [...latest.faculties],
      bureaus: [...latest.bureaus],
      teams: [...latest.teams],
    };
    let addedCount = 0;
    MASTER_KPI_PICS.forEach((pic) => {
      if (existingCodes.has(pic.code.toLowerCase())) return;
      const category = TYPES[pic.category] ? pic.category : 'units';
      next[category].push({
        id: `org-master-${pic.code.toLowerCase()}`,
        name: pic.name,
        code: pic.code,
        parentId: '',
        picEmail: DEFAULT_PIC_EMAIL_BY_CODE[pic.code] || '',
      });
      existingCodes.add(pic.code.toLowerCase());
      addedCount += 1;
    });
    saveOrganization(next, currentUser?.email || currentUser?.name || 'Admin');
    flushPendingStorePushNow().catch(() => undefined);
    setOrganization(next);
    setMessage(
      addedCount > 0
        ? `${addedCount} master unit & kode PIC resmi ITPLN berhasil disinkronkan ke direktori.`
        : `Seluruh ${MASTER_KPI_PICS.length} master unit & kode PIC resmi ITPLN sudah terdaftar dalam direktori.`,
    );
  };

  const updateField = (name, value) => {
    setEditor((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: '' }));
  };

  const submit = (event) => {
    event.preventDefault();
    if (!editor || !canEdit) return;
    const latest = loadOrganization();
    const list = flatten(latest);
    const trimmedCode = editor.code.trim();
    const canonicalMaster = MASTER_KPI_PICS.find((m) => m.code.toLowerCase() === trimmedCode.toLowerCase());
    const normalized = {
      ...editor,
      name: editor.name.trim(),
      code: canonicalMaster ? canonicalMaster.code : trimmedCode.toUpperCase(),
    };
    const nextErrors = {};
    if (!normalized.name) nextErrors.name = 'Nama organisasi wajib diisi.';
    if (normalized.name.length > 120) nextErrors.name = 'Nama maksimal 120 karakter.';
    if (list.some((item) => keyOf(item) !== editingKey && item.type === editor.type && item.name?.toLowerCase() === normalized.name.toLowerCase())) {
      nextErrors.name = 'Nama sudah digunakan dalam kategori ini.';
    }
    if (normalized.code && !/^[A-Za-z0-9._-]{1,24}$/.test(normalized.code)) nextErrors.code = 'Kode organisasi tidak valid.';
    if (normalized.code && list.some((item) => keyOf(item) !== editingKey && item.code?.toLowerCase() === normalized.code.toLowerCase())) {
      nextErrors.code = 'Kode organisasi sudah digunakan.';
    }
    const parent = list.find((item) => keyOf(item) === normalized.parentId);
    if (normalized.parentId && (!parent || keyOf(parent) === editingKey || isDescendant(parent, editingKey, list))) {
      nextErrors.parentId = 'Induk tidak valid atau menyebabkan siklus hierarki.';
    }
    if (normalized.picEmail && !loadAccounts().some((account) => account.email === normalized.picEmail && account.status !== 'Nonaktif')) {
      nextErrors.picEmail = 'Pilih akun PIC yang masih aktif.';
    }
    if (editingKey && !list.some((item) => keyOf(item) === editingKey)) {
      nextErrors.name = 'Organisasi telah dihapus. Tutup formulir dan coba kembali.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    const { type, ...record } = normalized;
    record.id = editor.id || createOrgId();
    const next = {
      ...latest,
      [type]: editingKey
        ? latest[type].map((item) => (String(item.id) === String(record.id) ? record : item))
        : [...latest[type], record],
    };
    try {
      saveOrganization(next, currentUser.email || currentUser.name);
      syncActiveKpiFormUnits();
      flushPendingStorePushNow().catch(() => undefined);
      setOrganization(next);
      setEditor(null);
      setMessage(editingKey ? 'Struktur organisasi & kode PIC berhasil diperbarui.' : 'Entitas organisasi & kode PIC baru berhasil ditambahkan.');
    } catch {
      setMessage('Penyimpanan gagal. Periksa penyimpanan browser lalu coba kembali.');
    }
  };

  const remove = (item) => {
    if (!canEdit) return;
    const latest = loadOrganization();
    if (flatten(latest).some((child) => child.parentId === keyOf(item))) {
      setMessage('Pindahkan atau hapus organisasi anak sebelum menghapus induknya.');
      return;
    }
    setPendingDelete(item);
  };

  const confirmDelete = () => {
    if (!pendingDelete || !canEdit) return;
    const latest = loadOrganization();
    if (flatten(latest).some((child) => child.parentId === keyOf(pendingDelete))) {
      setPendingDelete(null);
      setMessage('Pindahkan atau hapus organisasi anak sebelum menghapus induknya.');
      return;
    }
    const next = {
      ...latest,
      [pendingDelete.type]: latest[pendingDelete.type].filter((entry) => String(entry.id) !== String(pendingDelete.id)),
    };
    try {
      saveOrganization(next, currentUser.email || currentUser.name);
      syncActiveKpiFormUnits();
      flushPendingStorePushNow().catch(() => undefined);
      setOrganization(next);
      if (editingKey === keyOf(pendingDelete)) setEditor(null);
      setPendingDelete(null);
      setMessage('Organisasi berhasil dihapus.');
    } catch {
      setPendingDelete(null);
      setMessage('Penghapusan gagal. Periksa penyimpanan browser lalu coba kembali.');
    }
  };

  return (
    <section ref={pageRef} className="team-pic-page">
      <header className="tp-heading">
        <div className="tp-anim-head">
          <span className="ent-eyebrow"><GitBranch size={12} /> DIREKTORI & OTORITAS / MASTER PIC UNIT KERJA</span>
          <h1>Struktur Organisasi & Master PIC</h1>
          <p>Master data unit kerja, fakultas, biro, dan tim pelaksana yang tersinkronisasi langsung dengan kolom PIC pada Desainer Tabel KPI.</p>
        </div>
        {canEdit && (
          <div className="tp-anim-head" style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <button type="button" className="tp-secondary" onClick={handleSeedMasterPics}>
              <Database size={15} /> Sinkronkan {MASTER_KPI_PICS.length} Master PIC Baku
            </button>
            <button type="button" className="tp-primary" onClick={() => openEditor()}>
              <Plus size={16} /> Tambah Entitas / PIC
            </button>
          </div>
        )}
      </header>

      <div className="tp-stats" role="group" aria-label="Filter kategori struktur organisasi">
        {Object.entries(TYPES).map(([type, label]) => (
          <button
            key={type}
            type="button"
            aria-pressed={filter === type}
            className={`tp-stat ${filter === type ? 'is-selected' : ''}`}
            onClick={() => setFilter(filter === type ? 'all' : type)}
          >
            <span className="tp-stat-icon"><Building2 size={18} /></span>
            <span>
              {label}
              <strong>{String(organization[type].length).padStart(2, '0')}</strong>
            </span>
          </button>
        ))}
      </div>

      <div
        className="tp-reveal-panel"
        style={{
          background: '#FFFFFF',
          border: '1px solid #D8E4EA',
          borderRadius: '8px',
          padding: '0.95rem 1.15rem',
          marginBottom: '1rem',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.55rem' }}>
          <strong style={{ fontSize: '0.8rem', color: '#072534', fontFamily: 'Outfit, sans-serif' }}>
            {customPicCount > 0
              ? `Katalog Kode PIC Tabel KPI ITPLN (${activePicCatalog.length} Kode: ${MASTER_KPI_PICS.length} Master + ${customPicCount} Organisasi Baru)`
              : `Katalog Kode PIC Resmi Tabel KPI ITPLN (${activePicCatalog.length} Kode Master)`}
          </strong>
          <span style={{ fontSize: '0.73rem', color: '#475569' }}>
            Setiap kode organisasi baru yang ditambahkan di halaman ini langsung masuk ke katalog dan tersedia pada kolom PIC Desainer Tabel KPI.
          </span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem 0.85rem' }}>
          {activePicCatalog.map((entry) => (
            <strong
              key={entry.code}
              title={entry.isCustom ? `${entry.name} (Kode Organisasi Baru)` : entry.name}
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.72rem',
                fontWeight: 800,
                color: entry.isCustom ? '#166534' : '#094E68',
              }}
            >
              {entry.code}{entry.isCustom ? ' (Baru)' : ''}
            </strong>
          ))}
        </div>
      </div>

      {!canEdit && (
        <div className="tp-readonly">
          <ShieldCheck size={16} /> Mode baca direktori. Pengelolaan struktur organisasi dikhususkan bagi otoritas Admin.
        </div>
      )}

      {message && <div className="tp-success" role="status">{message}</div>}

      {canEdit && editor && (
        <form className="tp-editor" onSubmit={submit} noValidate>
          <div className="tp-editor-heading">
            <div>
              <h2>{editingKey ? 'Perbarui Entitas Organisasi & Kode PIC' : 'Registrasi Entitas Organisasi & Kode PIC Baru'}</h2>
              <p>Kode Organisasi berfungsi sebagai kode PIC pada Desainer Tabel KPI serta hak akses input lembar kerja unit.</p>
            </div>
            <button type="button" className="tp-icon" aria-label="Tutup editor" onClick={() => setEditor(null)}>
              <X size={17} />
            </button>
          </div>
          <div className="tp-fields">
            <label htmlFor="tp-org-type">
              Kategori *
              <select id="tp-org-type" name="org_type" value={editor.type} disabled={!!editingKey} onChange={(event) => updateField('type', event.target.value)}>
                {Object.entries(TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label htmlFor="tp-org-name">
              Nama Organisasi *
              <input id="tp-org-name" name="org_name" autoFocus maxLength={120} placeholder="Contoh: Biro Akuntansi (BAKT)" value={editor.name} onChange={(event) => updateField('name', event.target.value)} />
              {errors.name && <small className="tp-field-error">{errors.name}</small>}
            </label>
            <label htmlFor="tp-org-code">
              Kode PIC / Organisasi
              <input id="tp-org-code" name="org_code" maxLength={24} placeholder="Contoh: BAKT" value={editor.code} onChange={(event) => updateField('code', event.target.value)} />
              {errors.code && <small className="tp-field-error">{errors.code}</small>}
            </label>
            <label htmlFor="tp-org-parent">
              Organisasi Induk
              <select id="tp-org-parent" name="org_parent" value={editor.parentId} onChange={(event) => updateField('parentId', event.target.value)}>
                <option value="">Tingkat Utama (Tanpa Induk)</option>
                {parents.map((item) => <option key={keyOf(item)} value={keyOf(item)}>{TYPES[item.type]} · {item.name}</option>)}
              </select>
              {errors.parentId && <small className="tp-field-error">{errors.parentId}</small>}
            </label>
            <label htmlFor="tp-org-pic" className="tp-wide">
              Akun Penanggung Jawab (PIC)
              <select id="tp-org-pic" name="org_pic" value={editor.picEmail} onChange={(event) => updateField('picEmail', event.target.value)}>
                <option value="">Belum ditugaskan</option>
                {accounts.map((account) => (
                  <option key={account.email} value={account.email} disabled={account.status === 'Nonaktif'}>
                    {account.name || account.email} · {account.email}{account.picCodes?.length ? ` (PIC: ${account.picCodes.join(', ')})` : ''}
                  </option>
                ))}
              </select>
              {errors.picEmail && <small className="tp-field-error">{errors.picEmail}</small>}
            </label>
          </div>
          <div className="tp-form-actions">
            <button type="button" className="tp-secondary" onClick={() => setEditor(null)}>
              <X size={15} /> Batal
            </button>
            <button type="submit" className="tp-primary">
              <Check size={15} /> Simpan Organisasi
            </button>
          </div>
        </form>
      )}

      <div className="tp-directory">
        <div className="tp-toolbar">
          <label className="tp-search" htmlFor="tp-search-input">
            <Search size={16} color="#475569" />
            <input
              id="tp-search-input"
              name="org_search"
              aria-label="Cari organisasi atau PIC"
              placeholder="Cari nama organisasi, kode PIC, atau email akun..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <select id="tp-filter-select" name="org_filter" aria-label="Filter kategori organisasi" value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">Semua kategori</option>
            {Object.entries(TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <span className="tp-toolbar-count">{visible.length} dari {rows.length} entitas</span>
        </div>

        <HorizontalTableViewport className="tp-table-scroll" panLabel="Geser tabel organisasi & unit PIC">
          <table>
            <thead>
              <tr>
                <th>Entitas Organisasi</th>
                <th>Kode PIC</th>
                <th>Kategori</th>
                <th>Hierarki Induk</th>
                <th>Akun Penanggung Jawab</th>
                {canEdit && <th>Aksi</th>}
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, visibleLimit).map((item) => {
                const pic = picOf(item);
                const children = rows.filter((child) => child.parentId === keyOf(item)).length;
                return (
                  <tr key={keyOf(item)}>
                    <td>
                      <div className="tp-identity">
                        <span className="tp-avatar"><Building2 size={17} /></span>
                        <div>
                          <strong>{item.name}</strong>
                          <small>{TYPES[item.type]}</small>
                        </div>
                      </div>
                    </td>
                    <td>
                      {item.code ? (
                        <strong
                          style={{
                            fontFamily: 'var(--ent-mono)',
                            fontSize: '0.74rem',
                            fontWeight: 800,
                            color: '#094E68',
                          }}
                        >
                          {item.code}
                        </strong>
                      ) : (
                        <span style={{ color: '#475569', fontSize: '0.76rem' }}>Tanpa kode</span>
                      )}
                    </td>
                    <td>
                      <span className={`tp-badge tp-${item.type}`}>{TYPES[item.type]}</span>
                    </td>
                    <td style={{ color: '#334155' }}>{parentOf(item)?.name || 'Tingkat Utama'}</td>
                    <td>
                      {item.picEmail || pic?.email ? (
                        <div className="tp-pic">
                          <strong>{pic?.name || 'Akun terdaftar'}</strong>
                          <small>{pic?.email || item.picEmail}</small>
                        </div>
                      ) : (
                        <span className="tp-unassigned"><Users size={14} /> Belum ditugaskan</span>
                      )}
                    </td>
                    {canEdit && (
                      <td>
                        <div style={{ display: 'flex', gap: '0.35rem' }}>
                          <button type="button" className="tp-icon" aria-label={`Edit organisasi ${item.name}`} title="Edit organisasi" onClick={() => openEditor(item)}>
                            <Pencil size={14} />
                          </button>
                          <button type="button" className="tp-icon tp-danger" aria-label={`Hapus organisasi ${item.name}`} title="Hapus organisasi" disabled={children > 0} onClick={() => remove(item)}>
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </HorizontalTableViewport>

        {visible.length > visibleLimit && (
          <div style={{ padding: '0.85rem 1.2rem', borderTop: '1px solid #D8E4EA', background: '#F7FAFB', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
            <span style={{ fontSize: '0.76rem', color: '#475569', fontWeight: 600 }}>
              Menampilkan {Math.min(visibleLimit, visible.length)} dari {visible.length} entitas organisasi
            </span>
            <button
              type="button"
              className="tp-secondary"
              style={{ minHeight: '44px' }}
              onClick={() => setVisibleLimit((prev) => prev + 40)}
            >
              <Plus size={15} /> Tampilkan Lebih Banyak ({visible.length - visibleLimit} tersisa)
            </button>
          </div>
        )}

        {!visible.length && (
          <div className="tp-empty">
            <GitBranch size={30} color="#475569" style={{ margin: '0 auto' }} />
            <h2>{rows.length ? 'Tidak ada entitas yang cocok' : 'Direktori organisasi masih kosong'}</h2>
            <p>
              {rows.length
                ? 'Gunakan kata kunci pencarian yang berbeda atau atur ulang filter kategori struktur organisasi.'
                : canEdit
                  ? 'Gunakan tombol di bawah untuk memuat seluruh 22 master unit kerja dan kode PIC resmi ITPLN.'
                  : 'Struktur organisasi dan penugasan master PIC belum dipublikasikan oleh Admin.'}
            </p>
            {rows.length > 0 && (query || filter !== 'all') && (
              <div style={{ marginTop: '0.9rem' }}>
                <button
                  type="button"
                  className="tp-secondary"
                  style={{ minHeight: '44px' }}
                  onClick={() => {
                    setQuery('');
                    setFilter('all');
                  }}
                >
                  <RotateCcw size={15} /> Reset Pencarian &amp; Filter
                </button>
              </div>
            )}
            {rows.length === 0 && canEdit && (
              <div style={{ marginTop: '0.9rem' }}>
                <button type="button" className="tp-primary" style={{ minHeight: '44px' }} onClick={handleSeedMasterPics}>
                  <Database size={15} /> Muat 22 Master PIC ITPLN
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {pendingDelete && createPortal(
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="tp-delete-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setPendingDelete(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1350,
            background: 'rgba(6, 44, 61, 0.56)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
        >
          <div
            style={{
              width: 'min(440px, 100%)',
              background: '#FFFFFF',
              borderRadius: '8px',
              border: '1px solid #094E68',
              boxShadow: '0 24px 48px rgba(7, 37, 52, 0.22)',
              padding: '1.35rem',
            }}
          >
            <h2
              id="tp-delete-title"
              style={{ margin: '0 0 0.5rem', fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}
            >
              Hapus Entitas Organisasi
            </h2>
            <p style={{ margin: '0 0 1.15rem', fontSize: '0.84rem', lineHeight: 1.55, color: '#334155' }}>
              Hapus {TYPES[pendingDelete.type]?.toLowerCase()} <strong>"{pendingDelete.name}"</strong>? Tindakan ini akan memperbarui direktori master PIC unit kerja.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
              <button ref={deleteCancelBtnRef} type="button" className="tp-secondary" style={{ minHeight: '44px' }} onClick={() => setPendingDelete(null)}>
                <X size={14} /> Batal
              </button>
              <button
                type="button"
                className="tp-primary"
                style={{ minHeight: '44px', background: '#991B1B', borderColor: '#991B1B' }}
                onClick={confirmDelete}
              >
                <Trash2 size={14} /> Ya, Hapus Entitas
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </section>
  );
}
