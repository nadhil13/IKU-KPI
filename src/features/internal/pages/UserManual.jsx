import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Printer } from 'lucide-react';
import { useAuth } from '../../auth/hooks/useAuth';
import { MOCK_ACCOUNTS, readMergedUsers } from '../../auth/authAccounts';
import { KPI_SECTIONS_CONFIG } from '../../kpi/kpiTemplateConfig';
import { getUserPicCodes } from '../../kpi/kpiSchema';
import {
  formatPeriodDisplayName,
  getFormForPeriod,
  getUnitKpiForm,
  listKpiPeriodsWithStatus,
  readKpiWorkflow,
  readUnitSubmission,
  subscribeKpiWorkflow,
} from '../../kpi/kpiWorkflowStore';
import { getGuideAssignments } from '../guide/guideAssignments';
import {
  ACHIEVEMENT_COLORS,
  ADMIN_CYCLE_STEPS,
  ADMIN_FAQS,
  ADMIN_HIGH_RISK_WARNINGS,
  ADMIN_OCCASIONAL_TASKS,
  PIMPINAN_FAQS,
  PIMPINAN_GUIDE_STEPS,
  SPI_FAQS,
  SPI_INSPECTION_STATUSES,
  SPI_REVIEW_STEPS,
  SUBMISSION_STATUSES,
  UNIT_COPIC_FAQS,
  UNIT_PRIMARY_FAQS,
  UNIT_REVISION_STEPS,
  buildAccountSecurityItems,
  buildUnitPrimarySteps,
  getUnitNextStep,
} from '../guide/guideContent';
import {
  GuideAssignmentList,
  GuideFaqList,
  GuideLinkRow,
  GuideStatusLegend,
  GuideStepList,
  GuideToc,
  GuideVisualSnippet,
  GuideWarningList,
} from '../guide/GuideParts';
import '../guide/guide.css';

function formatGuideDeadline(rawDate) {
  if (!rawDate) return 'Belum ditetapkan';
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return String(rawDate);
  const rawStr = String(rawDate);
  const hasClock = /T\d{2}:\d{2}/.test(rawStr);
  return parsed.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...(hasClock ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

function resolveUnitLiveStatus(form, email, workflow, activePeriod) {
  if (!email) return { key: 'NOT_STARTED', label: 'Belum Mengirim', tone: 'neutral' };
  const cleanEmail = String(email).trim().toLowerCase();
  const sub = form ? readUnitSubmission(form.id, cleanEmail, workflow) : null;
  if (sub?.status === 'LOCKED') return { key: 'LOCKED', label: 'Dikunci Final', tone: 'green' };
  if (sub?.status === 'APPROVED') return { key: 'APPROVED', label: 'Disahkan Admin', tone: 'green' };
  if (sub?.status === 'SUBMITTED') return { key: 'SUBMITTED', label: 'Menunggu Review Admin', tone: 'navy' };
  if (sub?.status === 'NEEDS_REVISION') return { key: 'NEEDS_REVISION', label: 'Perlu Revisi', tone: 'yellow' };
  if (sub?.status === 'REJECTED') return { key: 'REJECTED', label: 'Ditolak', tone: 'red' };

  const isExpired = Boolean(
    activePeriod
    && activePeriod.status === 'Active'
    && activePeriod.isLocked
    && activePeriod.lockReason === 'Tenggat Waktu Berakhir',
  );
  if (isExpired) return { key: 'OVERDUE', label: 'Terlambat', tone: 'red' };

  const draft = form ? workflow?.drafts?.[`${form.id}:${cleanEmail}`] : null;
  const hasDraft = Boolean(
    draft
    && (
      Object.values(draft.values || {}).some((val) => String(val ?? '').trim() !== '')
      || Object.values(draft.notes || {}).some((val) => String(val ?? '').trim() !== '')
    ),
  );
  if (hasDraft) return { key: 'DRAFT', label: 'Sedang Dikerjakan', tone: 'navy' };
  return { key: 'NOT_STARTED', label: 'Belum Mengirim', tone: 'neutral' };
}

export default function UserManual() {
  const { currentUser } = useAuth();
  const pageRef = useRef(null);
  const [dataTick, setDataTick] = useState(0);
  const [previewEmail, setPreviewEmail] = useState('');
  const [activeSectionId, setActiveSectionId] = useState('ringkasan');

  const isActualAdmin = currentUser?.role === 'superadmin_prp';

  useEffect(() => {
    const bump = () => setDataTick((prev) => prev + 1);
    const unsubWorkflow = subscribeKpiWorkflow(bump);
    const onStorage = (event) => {
      if (!event?.key || ['prp_kpi_distribution_v1', 'prp_periods', 'prp_users', 'prp_system_config'].includes(event.key)) {
        bump();
      }
    };
    window.addEventListener('prp-admin-updated', bump);
    window.addEventListener('storage', onStorage);
    return () => {
      unsubWorkflow();
      window.removeEventListener('prp-admin-updated', bump);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const previewableAccounts = useMemo(() => {
    void dataTick;
    if (!isActualAdmin) return [];
    const merged = readMergedUsers();
    const source = Array.isArray(merged) && merged.length > 0 ? merged : MOCK_ACCOUNTS;
    return source.filter((acc) => acc && acc.status !== 'Nonaktif' && acc.role !== 'superadmin_prp');
  }, [isActualAdmin, dataTick]);

  const viewedAccount = useMemo(() => {
    if (!isActualAdmin || !previewEmail) return currentUser;
    const match = previewableAccounts.find(
      (acc) => String(acc.email || '').toLowerCase() === String(previewEmail).toLowerCase(),
    );
    return match || currentUser;
  }, [isActualAdmin, previewEmail, previewableAccounts, currentUser]);

  const isAdminPreviewingOther = Boolean(isActualAdmin && previewEmail && viewedAccount?.email !== currentUser?.email);

  const guideData = useMemo(() => {
    void dataTick;
    const workflow = readKpiWorkflow();
    const periods = listKpiPeriodsWithStatus(workflow);
    const activePeriod = periods.find((p) => p.status === 'Active' || p.isOpenForInput) || periods[0] || null;
    const activePeriodKey = activePeriod?.year || activePeriod?.id || '';
    const activePeriodLabel = activePeriod ? formatPeriodDisplayName(activePeriod) : 'Periode aktif';
    const deadlineText = formatGuideDeadline(
      activePeriod?.submissionDeadline || activePeriod?.deadline || activePeriod?.end || '',
    );

    const role = viewedAccount?.role || 'kpi_only';
    const unitForm = viewedAccount?.email ? getUnitKpiForm(viewedAccount.email, workflow, activePeriod) : null;
    const fallbackForm = activePeriodKey ? getFormForPeriod(activePeriodKey, workflow, { fallbackToLatest: true }) : null;
    const effectiveForm = unitForm || fallbackForm || workflow?.forms?.[workflow.forms.length - 1] || null;
    const activeSections = effectiveForm?.sections?.length ? effectiveForm.sections : KPI_SECTIONS_CONFIG;

    const assignments = getGuideAssignments(activeSections, viewedAccount);
    const picCodes = getUserPicCodes(viewedAccount);
    const isUnitRole = role !== 'superadmin_prp' && role !== 'spi' && role !== 'pimpinan';
    const isCoPicOnly = isUnitRole && assignments.primary.length === 0 && assignments.collaboration.length > 0;

    const liveStatus = isAdminPreviewingOther || role === 'superadmin_prp' || role === 'pimpinan' || isCoPicOnly
      ? null
      : resolveUnitLiveStatus(effectiveForm, viewedAccount?.email, workflow, activePeriod);

    return {
      role,
      activePeriodLabel,
      deadlineText,
      assignments,
      picCodes,
      isUnitRole,
      isCoPicOnly,
      liveStatus,
      unitDisplayName: viewedAccount?.unit || viewedAccount?.name || 'Unit Kerja',
    };
  }, [viewedAccount, isAdminPreviewingOther, dataTick]);

  const {
    role,
    activePeriodLabel,
    deadlineText,
    assignments,
    picCodes,
    isCoPicOnly,
    liveStatus,
    unitDisplayName,
  } = guideData;

  const samplePrimaryItem = assignments.primary[0] || null;
  const sampleCollabItem = assignments.collaboration[0] || null;

  const tocItems = useMemo(() => {
    if (role === 'superadmin_prp') {
      return [
        { id: 'ringkasan', label: 'Ringkasan siklus' },
        { id: 'siklus-admin', label: 'Lima tahap satu siklus' },
        { id: 'pekerjaan-sesekali', label: 'Pekerjaan sesekali' },
        { id: 'status-warna', label: 'Arti status dan warna' },
        { id: 'masalah', label: 'Ada masalah?' },
        { id: 'akun-keamanan', label: 'Akun dan keamanan' },
      ];
    }
    if (role === 'pimpinan') {
      return [
        { id: 'ringkasan', label: 'Ringkasan pemantauan' },
        { id: 'cara-membaca', label: 'Cara membaca dashboard' },
        { id: 'status-warna', label: 'Arti warna capaian' },
        { id: 'masalah', label: 'Ada masalah?' },
        { id: 'akun-keamanan', label: 'Akun dan keamanan' },
      ];
    }
    if (role === 'spi') {
      return [
        { id: 'ringkasan', label: 'Ringkasan tugas SPI' },
        { id: 'memeriksa-unit', label: 'Memeriksa unit lain' },
        { id: 'mengisi-spi', label: 'Mengisi KPI SPI' },
        { id: 'tugas-anda', label: 'Daftar indikator SPI' },
        { id: 'revisi', label: 'Kalau diminta revisi' },
        { id: 'status-warna', label: 'Arti status dan warna' },
        { id: 'masalah', label: 'Ada masalah?' },
        { id: 'akun-keamanan', label: 'Akun dan keamanan' },
      ];
    }
    if (isCoPicOnly) {
      return [
        { id: 'ringkasan', label: 'Ringkasan peran Co-PIC' },
        { id: 'tugas-anda', label: 'Indikator yang dipantau' },
        { id: 'cara-memantau', label: 'Cara melihat hasil' },
        { id: 'status-warna', label: 'Arti status dan warna' },
        { id: 'masalah', label: 'Ada masalah?' },
        { id: 'akun-keamanan', label: 'Akun dan keamanan' },
      ];
    }
    return [
      { id: 'ringkasan', label: 'Ringkasan tugas' },
      { id: 'tugas-anda', label: 'Tugas unit Anda' },
      { id: 'langkah-pengisian', label: 'Lima langkah pengisian' },
      { id: 'revisi', label: 'Kalau diminta revisi' },
      { id: 'status-warna', label: 'Arti status dan warna' },
      { id: 'masalah', label: 'Ada masalah?' },
      { id: 'akun-keamanan', label: 'Akun dan keamanan' },
    ];
  }, [role, isCoPicOnly]);

  // Tandai bagian yang sedang dibaca di daftar isi desktop
  useEffect(() => {
    const rootEl = pageRef.current;
    if (!rootEl) return undefined;
    const scroller = rootEl.closest('.internal-main-scroll') || window;
    const sectionIds = tocItems.map((item) => item.id);

    const updateActive = () => {
      const threshold = 130;
      let current = sectionIds[0] || 'ringkasan';
      for (const id of sectionIds) {
        const el = rootEl.querySelector(`#${CSS.escape(id)}`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= threshold) {
          current = id;
        }
      }
      setActiveSectionId(current);
    };

    updateActive();
    scroller.addEventListener('scroll', updateActive, { passive: true });
    return () => scroller.removeEventListener('scroll', updateActive);
  }, [tocItems]);

  // Buka seluruh <details> saat mencetak agar tidak ada jawaban yang tertutup di PDF
  useEffect(() => {
    let closedBeforePrint = [];
    const onBeforePrint = () => {
      const rootEl = pageRef.current;
      if (!rootEl) return;
      const detailsList = Array.from(rootEl.querySelectorAll('details'));
      closedBeforePrint = detailsList.filter((el) => !el.open);
      closedBeforePrint.forEach((el) => {
        el.open = true;
      });
    };
    const onAfterPrint = () => {
      closedBeforePrint.forEach((el) => {
        el.open = false;
      });
      closedBeforePrint = [];
    };
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, []);

  const handlePrint = useCallback(() => {
    const rootEl = pageRef.current;
    const closedList = rootEl
      ? Array.from(rootEl.querySelectorAll('details')).filter((el) => !el.open)
      : [];
    closedList.forEach((el) => {
      el.open = true;
    });
    window.print();
    window.setTimeout(() => {
      closedList.forEach((el) => {
        el.open = false;
      });
    }, 300);
  }, []);

  const handleSelectToc = useCallback((id) => {
    const target = pageRef.current?.querySelector(`#${CSS.escape(id)}`);
    if (!target) return;
    target.scrollIntoView({ behavior: 'auto', block: 'start' });
    setActiveSectionId(id);
  }, []);

  const nextStepInfo = useMemo(() => {
    if (role === 'superadmin_prp') {
      return {
        summary: 'Ikuti lima tahap siklus di bawah untuk membuka periode, memantau kiriman unit, mengesahkan data ke SPI, hingga mengunci final.',
        ctaLabel: 'Buka Pusat Review & Pengesahan',
        ctaTo: '/internal/admin/governance?tab=submissions',
      };
    }
    if (role === 'pimpinan') {
      return {
        summary: 'Pantau skor institusi, keterisian indikator, serta sebaran warna Hijau, Kuning, dan Merah dari Dashboard Eksekutif KPI.',
        ctaLabel: 'Buka Dashboard Eksekutif KPI',
        ctaTo: '/internal/executive',
      };
    }
    if (role === 'spi') {
      if (isAdminPreviewingOther) {
        return {
          summary: 'SPI memiliki dua tugas: memeriksa bukti unit yang sudah disahkan Admin, dan mengisi indikator mandiri SPI.',
          ctaLabel: 'Buka Dashboard Rekapitulasi',
          ctaTo: '/internal/spi-rekap',
        };
      }
      return getUnitNextStep({
        statusKey: liveStatus?.key || 'NOT_STARTED',
        primaryItems: assignments.primary,
        isCoPicOnly: false,
        isSpi: true,
      });
    }
    if (isCoPicOnly) {
      return getUnitNextStep({
        statusKey: 'COPIC_ONLY',
        primaryItems: [],
        isCoPicOnly: true,
        isSpi: false,
      });
    }
    return getUnitNextStep({
      statusKey: isAdminPreviewingOther ? 'NOT_STARTED' : (liveStatus?.key || 'NOT_STARTED'),
      primaryItems: assignments.primary,
      isCoPicOnly: false,
      isSpi: false,
    });
  }, [role, isAdminPreviewingOther, liveStatus?.key, assignments.primary, isCoPicOnly]);

  const pageTitle = useMemo(() => {
    if (role === 'superadmin_prp') return 'Buku Panduan Admin';
    if (role === 'pimpinan') return `Buku Panduan Pimpinan (${viewedAccount?.shortName || viewedAccount?.name || 'Rektorat'})`;
    if (role === 'spi') return 'Buku Panduan Unit SPI';
    return `Buku Panduan ${unitDisplayName}`;
  }, [role, viewedAccount?.shortName, viewedAccount?.name, unitDisplayName]);

  const unitSteps = useMemo(
    () => buildUnitPrimarySteps(samplePrimaryItem, { isSpi: role === 'spi' }),
    [samplePrimaryItem, role],
  );

  const securityItems = useMemo(() => buildAccountSecurityItems(role), [role]);

  return (
    <div ref={pageRef} className="guide-page">
      {isActualAdmin && (
        <div className="guide-admin-switcher guide-print-hide">
          <div className="guide-admin-switcher-row">
            <label htmlFor="guide-view-as-select" className="guide-admin-switcher-label">
              Lihat panduan sebagai
            </label>
            <select
              id="guide-view-as-select"
              className="guide-admin-select"
              value={previewEmail}
              onChange={(event) => setPreviewEmail(event.target.value)}
            >
              <option value="">Admin (Panduan Anda)</option>
              {previewableAccounts.map((acc) => {
                const tag = acc.role === 'pimpinan'
                  ? `Pimpinan - ${acc.shortName || acc.name}`
                  : acc.role === 'spi'
                    ? 'SPI'
                    : (acc.picCodes?.[0] || acc.shortName || 'Unit');
                return (
                  <option key={acc.email} value={acc.email}>
                    {tag} ({acc.unit || acc.name})
                  </option>
                );
              })}
            </select>
          </div>
          {isAdminPreviewingOther && (
            <p className="guide-preview-notice" role="status">
              <span>
                Anda sedang melihat contoh panduan untuk {unitDisplayName}. Status pengajuan asli unit tidak ditampilkan dan akun Anda tetap Admin.
              </span>
              <button
                type="button"
                className="guide-btn-secondary"
                onClick={() => setPreviewEmail('')}
              >
                Kembali ke panduan Admin
              </button>
            </p>
          )}
        </div>
      )}

      <div className="guide-shell">
        <GuideToc
          items={tocItems}
          activeId={activeSectionId}
          onSelect={handleSelectToc}
          onPrint={handlePrint}
        />

        <article className="guide-main">
          {/* Pembuka */}
          <header id="ringkasan" className="guide-opening">
            <h1 className="guide-h1">{pageTitle}</h1>

            {isCoPicOnly && (
              <p className="guide-lead">
                Unit Anda tidak perlu mengisi angka KPI pada periode ini.
              </p>
            )}

            {role === 'pimpinan' && (
              <p className="guide-lead">
                Akun Pimpinan disiapkan khusus untuk memantau skor institusi, progres keterisian indikator, dan warna status capaian tanpa menu pengisian angka.
              </p>
            )}

            {role === 'spi' && (
              <p className="guide-lead">
                Unit SPI menjalankan dua pekerjaan terpisah: memeriksa bukti unit lain yang sudah disahkan Admin, serta mengisi indikator kinerja milik SPI sendiri.
              </p>
            )}

            {role === 'superadmin_prp' && (
              <p className="guide-lead">
                Admin mengelola satu siklus penuh KPI dari menyiapkan periode dan tabel, memeriksa serta mengesahkan kiriman unit, sampai mengunci final dan mencetak laporan akhir.
              </p>
            )}

            <dl className="guide-meta-strip">
              <div className="guide-meta-item">
                <dt>{role === 'pimpinan' ? 'Jabatan' : role === 'superadmin_prp' ? 'Peran' : 'Unit dan Kode PIC'}</dt>
                <dd>
                  {role === 'superadmin_prp'
                    ? 'Admin Sistem KPI'
                    : role === 'pimpinan'
                      ? (viewedAccount?.name || 'Pimpinan')
                      : (() => {
                          const missingCodes = picCodes.filter(
                            (code) => !unitDisplayName.toLowerCase().includes(`(${String(code).toLowerCase()})`),
                          );
                          return missingCodes.length
                            ? `${unitDisplayName} (${missingCodes.join(', ')})`
                            : unitDisplayName;
                        })()}
                </dd>
              </div>
              <div className="guide-meta-item">
                <dt>Periode aktif</dt>
                <dd>{activePeriodLabel}</dd>
              </div>
              {role !== 'pimpinan' && (
                <div className="guide-meta-item">
                  <dt>Tenggat pengisian</dt>
                  <dd>{deadlineText}</dd>
                </div>
              )}
              {liveStatus && (
                <div className="guide-meta-item">
                  <dt>Status saat ini</dt>
                  <dd>
                    <span className={`guide-tone guide-tone-${liveStatus.tone}`}>
                      {liveStatus.label}
                    </span>
                  </dd>
                </div>
              )}
            </dl>

            <div className="guide-next-box">
              <p className="guide-next-text">{nextStepInfo.summary}</p>
              <div className="guide-action-row guide-print-hide">
                {!isAdminPreviewingOther && (
                  <Link to={nextStepInfo.ctaTo} className="guide-btn-primary">
                    {nextStepInfo.ctaLabel}
                  </Link>
                )}
                <button type="button" className="guide-btn-secondary" onClick={handlePrint}>
                  <Printer size={16} aria-hidden="true" />
                  <span>Cetak panduan</span>
                </button>
              </div>
            </div>
          </header>

          {/* KONTEN KHUSUS: UNIT PIC UTAMA */}
          {role !== 'superadmin_prp' && role !== 'spi' && role !== 'pimpinan' && !isCoPicOnly && (
            <>
              <section id="tugas-anda" className="guide-section guide-section-first">
                <h2 className="guide-h2">Tugas unit Anda</h2>
                <p className="guide-body-text">
                  Daftar berikut diambil langsung dari formulir KPI periode aktif. Hanya PIC Utama yang mengisi angka dan melampirkan bukti; Co-PIC hanya memantau hasilnya.
                </p>
                <GuideAssignmentList
                  primary={assignments.primary}
                  collaboration={assignments.collaboration}
                />
              </section>

              <section id="langkah-pengisian" className="guide-section">
                <h2 className="guide-h2">Lima langkah mengisi dan mengirim KPI</h2>
                <GuideStepList
                  steps={unitSteps}
                  sampleItem={samplePrimaryItem}
                  unitLabel={unitDisplayName}
                />
              </section>

              <section id="revisi" className="guide-section">
                <h2 className="guide-h2">Kalau diminta revisi</h2>
                <p className="guide-body-text">
                  Jika ada angka yang belum cocok atau bukti yang kurang jelas, Admin akan mengembalikan pengajuan ke status Perlu Revisi.
                </p>
                <ol className="guide-plain-list">
                  {UNIT_REVISION_STEPS.map((line, idx) => (
                    <li key={idx}>{line}</li>
                  ))}
                </ol>
                {!isAdminPreviewingOther && (
                  <GuideLinkRow to="/internal/kpi" label="Buka Inputan KPI untuk memeriksa catatan revisi" />
                )}
              </section>

              <section id="status-warna" className="guide-section">
                <h2 className="guide-h2">Arti status dan warna</h2>
                <GuideStatusLegend statuses={SUBMISSION_STATUSES} colors={ACHIEVEMENT_COLORS} />
              </section>

              <section id="masalah" className="guide-section">
                <h2 className="guide-h2">Ada masalah?</h2>
                <GuideFaqList items={UNIT_PRIMARY_FAQS} />
              </section>
            </>
          )}

          {/* KONTEN KHUSUS: UNIT HANYA CO-PIC */}
          {isCoPicOnly && (
            <>
              <section id="tugas-anda" className="guide-section guide-section-first">
                <h2 className="guide-h2">
                  Indikator yang dipantau unit Anda ({assignments.collaboration.length} indikator)
                </h2>
                <GuideAssignmentList
                  primary={[]}
                  collaboration={assignments.collaboration}
                  isCoPicOnly
                />
              </section>

              <section id="cara-memantau" className="guide-section">
                <h2 className="guide-h2">Cara melihat hasil capaian</h2>
                <p className="guide-body-text">
                  Buka Dashboard KPI Unit untuk melihat ringkasan status pengesahan dari unit PIC Utama. Anda juga dapat membuka Inputan KPI pada tab Info Kolaborasi Co-PIC untuk melihat angka capaian, catatan resmi, serta bukti pendukung setelah pengajuan PIC Utama disahkan Admin.
                </p>
                <GuideVisualSnippet
                  type="copic-monitor"
                  sampleItem={sampleCollabItem}
                  unitLabel={unitDisplayName}
                />
                {!isAdminPreviewingOther && (
                  <GuideLinkRow to="/internal/dashboard" label="Buka Dashboard KPI Unit" />
                )}
              </section>

              <section id="status-warna" className="guide-section">
                <h2 className="guide-h2">Arti status dan warna</h2>
                <GuideStatusLegend statuses={SUBMISSION_STATUSES} colors={ACHIEVEMENT_COLORS} />
              </section>

              <section id="masalah" className="guide-section">
                <h2 className="guide-h2">Ada masalah?</h2>
                <GuideFaqList items={UNIT_COPIC_FAQS} />
              </section>
            </>
          )}

          {/* KONTEN KHUSUS: SPI */}
          {role === 'spi' && (
            <>
              <section id="memeriksa-unit" className="guide-section guide-section-first">
                <h2 className="guide-h2">Jalur 1: Memeriksa unit lain</h2>
                <p className="guide-body-text">
                  Buka Dashboard Rekapitulasi untuk memeriksa capaian dan bukti unit kerja lain. Data dan berkas unit baru terlihat di halaman ini setelah disahkan oleh Admin (status Disahkan Admin atau Dikunci Final).
                </p>
                <GuideStepList steps={SPI_REVIEW_STEPS} isSpi />
                {!isAdminPreviewingOther && (
                  <GuideLinkRow to="/internal/spi-rekap" label="Buka Dashboard Rekapitulasi" />
                )}
              </section>

              <section id="mengisi-spi" className="guide-section">
                <h2 className="guide-h2">Jalur 2: Mengisi KPI milik SPI</h2>
                <p className="guide-body-text">
                  Selain memeriksa unit lain, SPI mengisi indikator kinerja milik unit SPI sendiri melalui menu Input Mandiri KPI SPI. Alur pengisiannya sama seperti unit kerja: isi angka, lampirkan bukti, lalu tekan Submit ke Sistem Pusat.
                </p>
                <GuideStepList
                  steps={unitSteps}
                  sampleItem={samplePrimaryItem}
                  unitLabel={unitDisplayName}
                  isSpi
                />
                {!isAdminPreviewingOther && (
                  <GuideLinkRow to="/internal/spi-kpi" label="Buka Input Mandiri KPI SPI" />
                )}
              </section>

              <section id="tugas-anda" className="guide-section">
                <h2 className="guide-h2">Daftar indikator SPI</h2>
                <GuideAssignmentList
                  primary={assignments.primary}
                  collaboration={assignments.collaboration}
                  isSpi
                />
              </section>

              <section id="revisi" className="guide-section">
                <h2 className="guide-h2">Kalau pengajuan SPI diminta revisi</h2>
                <p className="guide-body-text">
                  Jika Admin meminta revisi pada Input Mandiri KPI SPI, perbaiki datanya dengan urutan berikut:
                </p>
                <ol className="guide-plain-list">
                  {UNIT_REVISION_STEPS.map((line, idx) => (
                    <li key={idx}>{line.replace('Inputan KPI', 'Input Mandiri KPI SPI')}</li>
                  ))}
                </ol>
              </section>

              <section id="status-warna" className="guide-section">
                <h2 className="guide-h2">Arti status dan warna</h2>
                <GuideStatusLegend
                  statuses={SPI_INSPECTION_STATUSES}
                  colors={ACHIEVEMENT_COLORS}
                  statusHeading="Status pemeriksaan SPI"
                />
              </section>

              <section id="masalah" className="guide-section">
                <h2 className="guide-h2">Ada masalah?</h2>
                <GuideFaqList items={SPI_FAQS} />
              </section>
            </>
          )}

          {/* KONTEN KHUSUS: ADMIN */}
          {role === 'superadmin_prp' && (
            <>
              <section id="siklus-admin" className="guide-section guide-section-first">
                <h2 className="guide-h2">Lima tahap mengelola satu siklus KPI</h2>
                <GuideStepList steps={ADMIN_CYCLE_STEPS} />
              </section>

              <section id="pekerjaan-sesekali" className="guide-section">
                <h2 className="guide-h2">Pekerjaan sesekali</h2>
                <div className="guide-topic-list">
                  {ADMIN_OCCASIONAL_TASKS.map((topic) => (
                    <div className="guide-topic-item" key={topic.title}>
                      <h3 className="guide-topic-title">{topic.title}</h3>
                      <p className="guide-body-text">{topic.body}</p>
                      <GuideLinkRow to={topic.route} label={topic.routeLabel} />
                    </div>
                  ))}
                </div>
                <GuideWarningList items={ADMIN_HIGH_RISK_WARNINGS} />
              </section>

              <section id="status-warna" className="guide-section">
                <h2 className="guide-h2">Arti status dan warna</h2>
                <GuideStatusLegend statuses={SUBMISSION_STATUSES} colors={ACHIEVEMENT_COLORS} />
              </section>

              <section id="masalah" className="guide-section">
                <h2 className="guide-h2">Ada masalah?</h2>
                <GuideFaqList items={ADMIN_FAQS} />
              </section>
            </>
          )}

          {/* KONTEN KHUSUS: PIMPINAN */}
          {role === 'pimpinan' && (
            <>
              <section id="cara-membaca" className="guide-section guide-section-first">
                <h2 className="guide-h2">Cara membaca Dashboard Eksekutif KPI</h2>
                <p className="guide-body-text">
                  Skor institusi dihitung dari total capaian Bagian A, B, dan C (maksimal 100 poin) dikurangi penalti kepatuhan Bagian D (penalti 0 berarti patuh penuh). Skor bersifat sementara selama masih ada pengajuan unit yang belum disahkan Admin.
                </p>
                <GuideStepList steps={PIMPINAN_GUIDE_STEPS} />
              </section>

              <section id="status-warna" className="guide-section">
                <h2 className="guide-h2">Arti warna capaian</h2>
                <GuideStatusLegend statuses={[]} colors={ACHIEVEMENT_COLORS} />
              </section>

              <section id="masalah" className="guide-section">
                <h2 className="guide-h2">Ada masalah?</h2>
                <GuideFaqList items={PIMPINAN_FAQS} />
              </section>
            </>
          )}

          {/* BAGIAN BERSAMA: AKUN DAN KEAMANAN */}
          <section id="akun-keamanan" className="guide-section">
            <h2 className="guide-h2">Akun dan keamanan</h2>
            <div className="guide-topic-list">
              {securityItems.map((item) => (
                <div className="guide-topic-item" key={item.title}>
                  <h3 className="guide-topic-title">{item.title}</h3>
                  <p className="guide-body-text">{item.body}</p>
                </div>
              ))}
            </div>
            {!isAdminPreviewingOther && (
              <GuideLinkRow
                to="/internal/profile"
                label={
                  role === 'superadmin_prp'
                    ? 'Buka Profil Admin'
                    : role === 'pimpinan'
                      ? 'Buka Profil Pimpinan'
                      : 'Buka Profil Unit'
                }
              />
            )}
          </section>
        </article>
      </div>
    </div>
  );
}
