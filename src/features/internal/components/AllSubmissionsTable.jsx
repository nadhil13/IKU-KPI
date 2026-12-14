import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PenLine, Plus, RotateCcw, Search, Undo2, X } from 'lucide-react';
import { useAuth } from '../../auth/hooks/useAuth';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import {
  doesFormMatchPeriod,
  formatPeriodDisplayName,
  getEditableItemsForUser,
  getFormForPeriod,
  listKpiPeriodsWithStatus,
  readKpiWorkflow,
  readUnitDraft,
  readUnitEvidence,
  readUnitSubmission,
  subscribeKpiWorkflow,
  unapproveUnitKpi,
} from '../../kpi/kpiWorkflowStore';
import { formatIndonesianNumber } from '../../kpi/kpiSchema';
import { readMergedUsers } from '../../auth/authAccounts';
import { readSystemConfig } from '../adminStore';

const STATUS = {
  EMPTY: 'Belum Mengirim',
  COPIC_ONLY: 'Co-PIC Kolaborasi',
  DRAFT: 'Belum Mengirim (Draft)',
  SUBMITTED: 'Menunggu review',
  NEEDS_REVISION: 'Perlu revisi',
  APPROVED: 'Disahkan Admin',
  REJECTED: 'Ditolak',
  LOCKED: 'Dikunci final',
};

const BADGE_CLASS = {
  SUBMITTED: 'ent-badge ent-badge-submitted',
  APPROVED: 'ent-badge ent-badge-approved',
  NEEDS_REVISION: 'ent-badge ent-badge-revision',
  REJECTED: 'ent-badge ent-badge-rejected',
  LOCKED: 'ent-badge ent-badge-locked',
  DRAFT: 'ent-badge',
  COPIC_ONLY: 'ent-badge',
  EMPTY: 'ent-badge',
};

function collectRows(selectedPeriod = '') {
  const kpi = readKpiWorkflow();
  const activeEmails = new Set(
    readMergedUsers()
      .filter((u) => u?.email && u.status !== 'Nonaktif' && ['kpi_only', 'dual', 'spi'].includes(u.role))
      .map((u) => String(u.email).trim().toLowerCase()),
  );
  const activePeriods = listKpiPeriodsWithStatus(kpi);
  let targetForms = [];
  if (selectedPeriod && selectedPeriod !== 'ALL') {
    const exactForm = getFormForPeriod(selectedPeriod, kpi, { fallbackToLatest: false });
    if (exactForm) {
      targetForms = [exactForm];
    } else {
      const matched = (kpi.forms || []).filter((f) => doesFormMatchPeriod(f, selectedPeriod));
      if (matched.length > 0) targetForms = [matched[matched.length - 1]];
    }
  } else {
    targetForms = (kpi.forms || []).filter((form) => {
      if (activePeriods.length > 0) {
        return activePeriods.some((p) => doesFormMatchPeriod(form, p.year) || doesFormMatchPeriod(form, p.id) || doesFormMatchPeriod(form, p.label));
      }
      return true;
    });
  }

  const kpiRows = targetForms.flatMap((form) => {
    const matchedLivePeriod = activePeriods.find(
      (p) => doesFormMatchPeriod(form, p.id) || doesFormMatchPeriod(form, p.year) || doesFormMatchPeriod(form, p.label),
    );
    const livePeriodDisplay = formatPeriodDisplayName(matchedLivePeriod || form);
    const seenEmailsInForm = new Set();
    return (form.units || [])
      .filter((unit) => {
        if (unit?.role === 'pimpinan' || unit?.role === 'superadmin_prp') return false;
        const em = String(unit?.email || '').trim().toLowerCase();
        if (!em || seenEmailsInForm.has(em)) return false;
        seenEmailsInForm.add(em);
        if (activeEmails.has(em)) return true;
        // Hanya tampilkan akun yang telah dihapus jika memiliki pengajuan resmi (bukan draf yatim)
        const rec = readUnitSubmission(form.id, em, kpi);
        return Boolean(rec && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(rec.status));
      })
      .map((unit) => {
      const record = readUnitSubmission(form.id, unit.email, kpi);
      const draft = readUnitDraft(form.id, unit.email, kpi);
      const hasDraftValues = Boolean(
        draft
        && (
          Object.values(draft.values || {}).some((v) => String(v ?? '').trim() !== '')
          || Object.values(draft.notes || {}).some((v) => String(v ?? '').trim() !== '')
        ),
      );
      const evidence = readUnitEvidence(form.id, unit.email, kpi);
      const fileCount = evidence.filter((e) => e.kind === 'file').length;
      const linkCount = evidence.length - fileCount;
      const verifiedCount = evidence.filter((e) => e.status === 'VERIFIED').length;
      const picBadge = (record?.picCodes || unit.picCodes || []).join(', ');
      const isSpi = unit.email?.toLowerCase() === 'spi@itpln.ac.id';
      const assignedCount = getEditableItemsForUser(form, {
        role: isSpi ? 'spi' : 'kpi_only',
        status: 'Aktif',
        email: unit.email,
        picCodes: unit.picCodes || (isSpi ? ['SPI'] : []),
        unit: unit.name,
      }).length;
      const effectiveStatus = record?.status
        || (hasDraftValues || evidence.length > 0 ? 'DRAFT' : (assignedCount === 0 ? 'COPIC_ONLY' : 'EMPTY'));
      return {
        key: `kpi:${form.id}:${unit.email}`,
        unit: record?.unit || unit.name,
        picBadge,
        assignedCount,
        email: unit.email,
        period: `${livePeriodDisplay} · v${form.version ?? form.structureRevision ?? 1}`,
        status: effectiveStatus,
        updatedAt: record?.history?.at(-1)?.at || record?.submittedAt || draft?.updatedAt || '',
        filled: record
          ? `Skor ${formatIndonesianNumber(record.totalScore ?? 0, 2)}`
          : (hasDraftValues
              ? `${Object.keys(draft.values || {}).filter((k) => String(draft.values[k] ?? '').trim() !== '').length} isian draft`
              : (assignedCount === 0 ? 'Co-PIC Kolaborasi' : `${assignedCount} indikator PIC`)),
        evidence: evidence.length
          ? `${verifiedCount}/${evidence.length} terverifikasi (${fileCount ? `${fileCount} berkas` : ''}${fileCount && linkCount ? ', ' : ''}${linkCount ? `${linkCount} tautan` : ''})`
          : (assignedCount === 0 ? 'Kolaborasi (non-submit)' : 'Belum ada'),
        formId: form.id,
      };
    });
  });
  return kpiRows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export default function AllSubmissionsTable({
  onReviewKpi,
  selectedPeriod: controlledPeriod,
  onSelectedPeriodChange,
  statusFilter,
  onStatusFilterChange,
  searchQuery,
  onSearchQueryChange,
}) {
  const { currentUser } = useAuth();
  const [tick, setTick] = useState(0);
  const [internalPeriod, setInternalPeriod] = useState(() => {
    const pList = listKpiPeriodsWithStatus(readKpiWorkflow());
    const active = pList.find((p) => p.inputOpen || p.status === 'Active');
    return active?.year || active?.id || '2026';
  });
  const [internalStatus, setInternalStatus] = useState('');
  const [internalSearch, setInternalSearch] = useState('');
  const periodsWithStatus = useMemo(() => {
    void tick;
    return listKpiPeriodsWithStatus(readKpiWorkflow());
  }, [tick]);
  const rawPeriod = controlledPeriod !== undefined ? controlledPeriod : internalPeriod;
  const setPeriod = onSelectedPeriodChange || setInternalPeriod;
  const selectedPeriod = useMemo(() => {
    if (rawPeriod === 'ALL' || periodsWithStatus.length === 0) return rawPeriod;
    const stillExists = periodsWithStatus.some(
      (p) => String(p.year) === String(rawPeriod) || String(p.id) === String(rawPeriod),
    );
    if (stillExists) return rawPeriod;
    const fallback = periodsWithStatus.find((p) => p.inputOpen || p.status === 'Active') || periodsWithStatus[0];
    return fallback?.year || fallback?.id || rawPeriod;
  }, [periodsWithStatus, rawPeriod]);
  const status = statusFilter !== undefined ? statusFilter : internalStatus;
  const setStatus = onStatusFilterChange || setInternalStatus;
  const search = searchQuery !== undefined ? searchQuery : internalSearch;
  const setSearch = onSearchQueryChange || setInternalSearch;
  const [visibleLimit, setVisibleLimit] = useState(30);
  const [unapproveTarget, setUnapproveTarget] = useState(null);
  const [unapproveNote, setUnapproveNote] = useState('');
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const unapproveNoteRef = useRef(null);

  useEffect(() => {
    const refresh = () => setTick((n) => n + 1);
    const offKpi = subscribeKpiWorkflow(refresh);
    return () => { offKpi(); };
  }, []);

  useEffect(() => {
    if (!unapproveTarget) return undefined;
    const raf = requestAnimationFrame(() => {
      unapproveNoteRef.current?.focus();
    });
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setUnapproveTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [unapproveTarget]);

  const rows = useMemo(() => {
    void tick;
    return collectRows(selectedPeriod);
  }, [tick, selectedPeriod]);

  const unitCountsSummary = useMemo(() => {
    const picUtamaEmails = new Set();
    const coPicEmails = new Set();
    const periodIds = new Set();
    rows.forEach((r) => {
      const em = String(r.email || '').trim().toLowerCase();
      if (r.formId) periodIds.add(r.formId);
      if (r.assignedCount > 0) picUtamaEmails.add(em);
      else coPicEmails.add(em);
    });
    // Pastikan unit yang menjadi PIC Utama pada satu periode tidak ikut dihitung ganda sebagai Co-PIC di periode lain
    picUtamaEmails.forEach((em) => coPicEmails.delete(em));
    return {
      picUtamaCount: picUtamaEmails.size,
      coPicCount: coPicEmails.size,
      periodCount: periodIds.size,
    };
  }, [rows]);

  const visible = rows.filter((row) => (!status || row.status === status)
    && `${row.unit} ${row.picBadge || ''} ${row.email} ${row.period}`.toLowerCase().includes(search.trim().toLowerCase()));
  const count = (value) => rows.filter((row) => row.status === value).length;
  const deadline = readSystemConfig().submissionDeadline;
  const isAdmin = currentUser?.role === 'superadmin_prp';

  const confirmUnapprove = () => {
    if (!unapproveTarget || !currentUser) return;
    setError('');
    try {
      unapproveUnitKpi(
        unapproveTarget.formId,
        unapproveTarget.email,
        unapproveNote.trim() || 'Pengesahan dibatalkan oleh Admin untuk perbaikan berkas bukti dukung.',
        currentUser,
      );
      setFeedback(`Pengesahan unit ${unapproveTarget.unit} berhasil dibatalkan. Data disembunyikan dari SPI dan dibuka kembali untuk perbaikan unit.`);
      setUnapproveTarget(null);
      setUnapproveNote('');
      setTick((n) => n + 1);
    } catch (err) {
      setError(err.message || 'Gagal membatalkan pengesahan.');
    }
  };

  return (
    <div className="gov-table">
      <div className="gov-table-head">
        <div>
          <h2>Daftar Pengajuan KPI Seluruh Unit Kerja</h2>
          <span>
            {`${unitCountsSummary.picUtamaCount} unit PIC Utama · ${unitCountsSummary.coPicCount} unit Co-PIC${selectedPeriod === 'ALL' && unitCountsSummary.periodCount > 1 ? ` (${unitCountsSummary.periodCount} periode)` : ''} · ${count('SUBMITTED')} menunggu review · ${count('APPROVED') + count('LOCKED')} disahkan · ${count('NEEDS_REVISION')} perlu revisi${deadline ? ` · Tenggat global ${new Date(deadline).toLocaleString('id-ID')}` : ''}`}
          </span>
        </div>
      </div>

      {feedback && (
        <div role="status" style={{ margin: '0.85rem 1.3rem 0', padding: '0.7rem 0.95rem', borderRadius: '6px', background: '#F0FDF4', border: '1px solid #86EFAC', color: '#14532D', fontSize: '0.76rem', fontWeight: 600 }}>
          {feedback}
        </div>
      )}
      {error && (
        <div role="alert" style={{ margin: '0.85rem 1.3rem 0', padding: '0.7rem 0.95rem', borderRadius: '6px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#7F1D1D', fontSize: '0.76rem', fontWeight: 600 }}>
          {error}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
          gap: '0.65rem',
          padding: '0.9rem 1.3rem',
          background: '#F7FAFB',
          borderBottom: '1px solid #D8E4EA',
        }}
      >
        <div style={{ position: 'relative' }}>
          <Search size={14} color="#475569" style={{ position: 'absolute', left: '0.8rem', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
          <input
            id="all-submissions-search"
            name="submissions_search"
            className="gov-field"
            style={{ paddingLeft: '2.2rem' }}
            type="search"
            aria-label="Cari pengajuan KPI"
            placeholder="Cari unit kerja, kode PIC, email, atau periode..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          id="all-submissions-period"
          name="submissions_period"
          className="gov-field"
          aria-label="Filter periode pengajuan"
          value={selectedPeriod}
          onChange={(e) => setPeriod(e.target.value)}
        >
          {periodsWithStatus.map((p) => (
            <option key={p.id || p.year} value={p.year || p.id}>
              {p.label} {p.status === 'Draft' ? '(Draft)' : (p.inputOpen || p.status === 'Active') ? '(Aktif)' : '(Arsip/Terkunci)'}
            </option>
          ))}
          <option value="ALL">Semua Periode ({periodsWithStatus.length})</option>
        </select>
        <select
          id="all-submissions-status"
          name="submissions_status"
          className="gov-field"
          aria-label="Filter status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">Semua status pengajuan</option>
          {Object.entries(STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>

      <div className="resp-desktop-table">
        <HorizontalTableViewport panLabel="Geser kolom daftar pengajuan KPI">
          <table style={{ width: '100%', minWidth: '640px', borderCollapse: 'collapse', fontSize: '0.75rem' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: '#475569', background: '#F7FAFB', borderBottom: '1px solid #64748B' }}>
                {['Unit Kerja / PIC', 'Periode', 'Status', 'Capaian / Skor', 'Bukti Pendukung', 'Diperbarui', 'Aksi'].map((h, idx) => (
                  <th
                    key={h}
                    style={{
                      padding: '0.62rem 0.65rem',
                      fontSize: '0.65rem',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      whiteSpace: 'nowrap',
                      ...(idx === 6
                        ? {
                            position: 'sticky',
                            right: 0,
                            zIndex: 2,
                            background: '#F7FAFB',
                            borderLeft: '1px solid #64748B',
                            boxShadow: '-4px 0 10px rgba(7, 37, 52, 0.06)',
                            textAlign: 'right',
                          }
                        : null),
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, visibleLimit).map((row) => {
                const canUnapprove = isAdmin && (row.status === 'APPROVED' || row.status === 'LOCKED');
                return (
                  <tr
                    key={row.key}
                    style={{ borderTop: '1px solid #CBD5E1', background: '#FFFFFF', transition: 'background-color 0.18s ease' }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = '#F7FAFB'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = '#FFFFFF'; }}
                  >
                    <td style={{ padding: '0.62rem 0.65rem', minWidth: '170px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <strong style={{ color: '#072534', fontSize: '0.77rem' }}>{row.unit}</strong>
                        {row.picBadge && (
                          <strong
                            style={{
                              fontSize: '0.65rem',
                              fontWeight: 800,
                              fontFamily: 'JetBrains Mono, monospace',
                              color: '#094E68',
                            }}
                          >
                            · PIC: {row.picBadge}
                          </strong>
                        )}
                      </div>
                      <small style={{ color: '#475569', fontSize: '0.68rem' }}>{row.email}</small>
                    </td>
                    <td style={{ padding: '0.62rem 0.65rem', color: '#334155', whiteSpace: 'nowrap' }}>{row.period}</td>
                    <td style={{ padding: '0.62rem 0.65rem', whiteSpace: 'nowrap' }}>
                      <span className={BADGE_CLASS[row.status] || 'ent-badge'}>
                        <span className="ent-badge-dot" />
                        {STATUS[row.status] || row.status}
                      </span>
                    </td>
                    <td style={{ padding: '0.62rem 0.65rem', fontWeight: 600, color: '#334155', fontVariantNumeric: 'tabular-nums' }}>{row.filled}</td>
                    <td style={{ padding: '0.62rem 0.65rem', color: '#475569' }}>{row.evidence}</td>
                    <td style={{ padding: '0.62rem 0.65rem', color: '#475569', fontSize: '0.69rem', fontVariantNumeric: 'tabular-nums' }}>
                      {row.updatedAt ? new Date(row.updatedAt).toLocaleString('id-ID') : '-'}
                    </td>
                    <td
                      style={{
                        padding: '0.62rem 0.65rem',
                        whiteSpace: 'nowrap',
                        textAlign: 'right',
                        position: 'sticky',
                        right: 0,
                        zIndex: 1,
                        background: 'inherit',
                        borderLeft: '1px solid #64748B',
                        boxShadow: '-4px 0 10px rgba(7, 37, 52, 0.06)',
                      }}
                    >
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                        {canUnapprove && (
                          <button
                            type="button"
                            className="gov-button"
                            style={{ minHeight: '44px', borderColor: '#B91C1C', color: '#B91C1C', background: '#FEF2F2' }}
                            onClick={() => {
                              setUnapproveTarget(row);
                              setUnapproveNote('Berkas bukti dukung perlu dilengkapi dan diunggah ulang sebelum diteruskan ke SPI.');
                            }}
                          >
                            <Undo2 size={13} />
                            <span>Batal Sahkan</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="gov-button"
                          style={{ minHeight: '44px' }}
                          onClick={() => onReviewKpi?.({ formId: row.formId, email: row.email })}
                        >
                          <PenLine size={13} />
                          <span>
                            {row.status === 'COPIC_ONLY'
                              ? 'Lihat Info Co-PIC'
                              : row.status === 'EMPTY' || row.status === 'DRAFT'
                                ? 'Kelola Unit'
                                : 'Tinjau & Revisi'}
                          </span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {visible.length > visibleLimit && (
            <div style={{ padding: '0.8rem 1rem', borderTop: '1px solid #D8E4EA', background: '#F7FAFB', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
              <span style={{ fontSize: '0.75rem', color: '#475569', fontWeight: 600 }}>
                Menampilkan {Math.min(visibleLimit, visible.length)} dari {visible.length} rekaman pengajuan
              </span>
              <button
                type="button"
                className="gov-button"
                style={{ minHeight: '44px' }}
                onClick={() => setVisibleLimit((prev) => prev + 30)}
              >
                <Plus size={13} />
                <span>Tampilkan Lebih Banyak ({visible.length - visibleLimit} tersisa)</span>
              </button>
            </div>
          )}
          {!visible.length && (
            <div className="gov-placeholder" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.65rem' }}>
              <span>Tidak ada pengajuan unit yang sesuai dengan filter.</span>
              {(search || status) && (
                <button
                  type="button"
                  className="gov-button"
                  style={{ minHeight: '44px' }}
                  onClick={() => {
                    setSearch('');
                    setStatus('');
                  }}
                >
                  <RotateCcw size={13} />
                  <span>Reset Filter Pengajuan</span>
                </button>
              )}
            </div>
          )}
        </HorizontalTableViewport>
      </div>

      <div className="resp-mobile-cards">
        {!visible.length ? (
          <div className="gov-placeholder" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.65rem' }}>
            <span>Tidak ada pengajuan unit yang sesuai dengan filter.</span>
            {(search || status) && (
              <button
                type="button"
                className="gov-button"
                style={{ minHeight: '44px' }}
                onClick={() => {
                  setSearch('');
                  setStatus('');
                }}
              >
                <RotateCcw size={13} />
                <span>Reset Filter Pengajuan</span>
              </button>
            )}
          </div>
        ) : (
          visible.slice(0, visibleLimit).map((row) => {
            const canUnapprove = isAdmin && (row.status === 'APPROVED' || row.status === 'LOCKED');
            return (
              <article
                key={`mob-${row.key}`}
                style={{
                  padding: '0.95rem 1rem',
                  borderTop: '1px solid #D8E4EA',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.6rem',
                  background: '#FFFFFF',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.74rem', color: '#334155', fontWeight: 600 }}>{row.period}</span>
                  <span className={BADGE_CLASS[row.status] || 'ent-badge'}>
                    <span className="ent-badge-dot" />
                    {STATUS[row.status] || row.status}
                  </span>
                </div>

                <div>
                  <strong style={{ color: '#072534', fontSize: '0.84rem', display: 'block' }}>{row.unit}</strong>
                  <div style={{ fontSize: '0.73rem', color: '#475569', marginTop: '0.15rem', overflowWrap: 'anywhere' }}>
                    {row.email}{row.picBadge ? ` · PIC: ${row.picBadge}` : ''}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.73rem', color: '#334155', paddingTop: '0.45rem', borderTop: '1px solid #EDF3F6' }}>
                  <div>
                    <span style={{ display: 'block', fontSize: '0.63rem', color: '#475569', textTransform: 'uppercase', fontWeight: 700 }}>Capaian</span>
                    <strong>{row.filled}</strong>
                  </div>
                  <div>
                    <span style={{ display: 'block', fontSize: '0.63rem', color: '#475569', textTransform: 'uppercase', fontWeight: 700 }}>Bukti</span>
                    <span>{row.evidence}</span>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <small style={{ fontSize: '0.69rem', color: '#475569' }}>
                    Diperbarui: {row.updatedAt ? new Date(row.updatedAt).toLocaleString('id-ID') : '-'}
                  </small>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {canUnapprove && (
                      <button
                        type="button"
                        className="gov-button"
                        style={{ minHeight: '44px', borderColor: '#B91C1C', color: '#B91C1C', background: '#FEF2F2' }}
                        onClick={() => {
                          setUnapproveTarget(row);
                          setUnapproveNote('Berkas bukti dukung perlu dilengkapi dan diunggah ulang sebelum diteruskan ke SPI.');
                        }}
                      >
                        <Undo2 size={13} />
                        <span>Batal Sahkan</span>
                      </button>
                    )}
                    <button type="button" className="gov-button" style={{ minHeight: '44px' }} onClick={() => onReviewKpi?.({ formId: row.formId, email: row.email })}>
                      <PenLine size={13} />
                      <span>{row.status === 'EMPTY' || row.status === 'DRAFT' ? 'Kelola Unit' : 'Tinjau & Revisi'}</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>

      {unapproveTarget && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="unapprove-modal-title"
          onClick={(e) => { if (e.target === e.currentTarget) setUnapproveTarget(null); }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1500,
            background: 'rgba(7, 37, 52, 0.58)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
        >
          <div
            style={{
              width: 'min(480px, 100%)',
              background: '#FFFFFF',
              borderRadius: '8px',
              border: '1px solid #094E68',
              boxShadow: '0 24px 48px rgba(7, 37, 52, 0.22)',
              padding: '1.35rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.85rem',
            }}
          >
            <h3 id="unapprove-modal-title" style={{ margin: 0, fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
              Batal Sahkan Pengajuan KPI Unit
            </h3>
            <p style={{ margin: 0, fontSize: '0.82rem', lineHeight: 1.55, color: '#334155' }}>
              Batalkan status sah untuk <strong>{unapproveTarget.unit}</strong> ({unapproveTarget.email})? Data unit ini akan ditarik dari tampilan SPI dan dibuka kembali agar unit dapat mengunggah perbaikan bukti.
            </p>
            <label htmlFor="unapprove-note-field" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.76rem', fontWeight: 700, color: '#072534' }}>
              Catatan Perbaikan untuk Unit
              <textarea
                id="unapprove-note-field"
                name="unapprove_note"
                ref={unapproveNoteRef}
                className="ent-textarea"
                rows={3}
                value={unapproveNote}
                onChange={(e) => setUnapproveNote(e.target.value)}
                placeholder="Jelaskan berkas bukti atau isian yang perlu diperbaiki..."
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button type="button" className="ent-btn" style={{ minHeight: '44px' }} onClick={() => setUnapproveTarget(null)}>
                <X size={14} />
                <span>Batal</span>
              </button>
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px', background: '#B91C1C', borderColor: '#B91C1C', color: '#FFFFFF' }}
                onClick={confirmUnapprove}
              >
                <Undo2 size={14} />
                <span>Ya, Batal Sahkan</span>
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
