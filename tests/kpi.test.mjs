import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluateKpiFormula, validateKpiFormula } from '../src/features/kpi/formulaEngine.js';
import { KPI_SECTIONS_CONFIG } from '../src/features/kpi/kpiTemplateConfig.js';

// Muat modul aplikasi tanpa bundler; mock hanya akun/auth dan API browser.
const engineUrl = new URL('../src/features/kpi/formulaEngine.js', import.meta.url).href;
const scopedStorageUrl = new URL('../src/lib/scopedStorage.js', import.meta.url).href;
const schemaSource = (await readFile(new URL('../src/features/kpi/kpiSchema.js', import.meta.url), 'utf8'))
  .replace(/['"]\.\/formulaEngine(?:\.js)?['"]/g, JSON.stringify(engineUrl))
  .replace(/['"]\.\.\/\.\.\/lib\/scopedStorage(?:\.js)?['"]/g, JSON.stringify(scopedStorageUrl));
const schemaUrl = `data:text/javascript;base64,${Buffer.from(schemaSource).toString('base64')}`;
const {
  computeKpiItem,
  buildKpiCellDirectory,
  validateKpiSections,
  canUserEditKpiItem,
  normalizePicCodes,
  saveKpiValidationRules,
  validateKpiSubrowValue,
  formatPresetExcelFormula,
  renumberSectionItems,
  remapFormulasOnStructureChange,
  remapDuplicatedFormulaExpr,
} = await import(schemaUrl);

test('validasi bobot akurat: Σ baris per bagian, total 100, tanpa noise float', () => {
  const item = (id, bobot) => ({ id, no: id, label: id, bobot, formula: 'A1', inputs: [{ key: `${id}_a`, label: 'a' }], deadlines: [] });
  const sections = [
    { code: 'A', title: 'A', totalWeight: 25, isPenaltySection: false, items: [item('a1', 20), item('a2', 15)] },
    { code: 'B', title: 'B', totalWeight: 75, isPenaltySection: false, items: [item('b1', 0.1), item('b2', 0.2), item('b3', 74.7)] },
    { code: 'C', title: 'C', totalWeight: -5, isPenaltySection: true, items: [item('c1', -5)] },
  ];
  const { sectionSummaries, positiveTotal, penaltyTotal, issues } = validateKpiSections(sections);
  assert.equal(sectionSummaries[0].itemSum, 35);
  assert.equal(sectionSummaries[0].diff, 10);
  assert.equal(sectionSummaries[1].matches, true); // 0,1 + 0,2 + 74,7 = 75 tepat
  assert.equal(sectionSummaries[2].matches, true); // penalti dibandingkan secara absolut
  assert.equal(positiveTotal, 110);
  assert.equal(penaltyTotal, 5);
  assert.ok(issues.some((i) => i.sectionCode === 'A' && i.level === 'warn'));
  assert.ok(!issues.some((i) => i.sectionCode === 'B' && /bobot/.test(i.message)));
});
const apiConfigUrl = new URL('../src/lib/apiConfig.js', import.meta.url).href;
const reportClientUrl = new URL('../src/lib/reportClient.js', import.meta.url).href;
const storeSource = (await readFile(new URL('../src/features/kpi/kpiWorkflowStore.js', import.meta.url), 'utf8'))
  .replace("import { MOCK_ACCOUNTS } from '../auth/authAccounts';", `const MOCK_ACCOUNTS = [
    {email:'one@test.id',name:'Satu',role:'kpi_only'},
    {email:'two@test.id',name:'Dua',role:'kpi_only'},
    {email:'ppa@itpln.ac.id',name:'Operator PPA',unit:'Pusat Pelayanan Akademik (PPA)',role:'kpi_only',picCodes:['PPA']},
    {email:'bakt@itpln.ac.id',name:'Operator BAKT',unit:'Biro Akuntansi (BAKT)',role:'kpi_only',picCodes:['BAKT']}];`)
  .replace(/['"]\.\.\/\.\.\/lib\/apiConfig(?:\.js)?['"]/g, JSON.stringify(apiConfigUrl))
  .replace(/['"]\.\.\/\.\.\/lib\/reportClient(?:\.js)?['"]/g, JSON.stringify(reportClientUrl))
  .replace(/['"]\.\.\/\.\.\/lib\/scopedStorage(?:\.js)?['"]/g, JSON.stringify(scopedStorageUrl))
  .replace("'./kpiSchema'", JSON.stringify(schemaUrl));
const store = await import(`data:text/javascript;base64,${Buffer.from(storeSource).toString('base64')}`);
const memory = new Map();
globalThis.localStorage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
globalThis.window = new EventTarget();
const item = { id: 'a1', no: '1', indikator: 'Uji', calcType: 'custom', formulaExpr: 'I1/T*100', targetNum: 100, bobot: 10, subrows: [{ key: 'value', label: 'Realisasi' }] };
const sections = [{ code: 'A', title: 'Uji', totalWeight: 10, items: [item] }];

test('rumus aman, fungsi malas, angka hilang, dan referensi isian', () => {
  assert.equal(evaluateKpiFormula('SUM(I1;I2)/T*100', { inputs: [20, 30], target: 100 }).value, 50);
  assert.equal(evaluateKpiFormula('IF(I1=0;100;I2/I1)', { inputs: [0, null] }).value, 100);
  assert.equal(evaluateKpiFormula('I1/I2', { inputs: [1, 0] }).value, null);
  assert.equal(evaluateKpiFormula('I1+I2', { inputs: [1, null] }).value, null);
  assert.ok(validateKpiFormula('I3/T', 2));
  assert.ok(validateKpiFormula('alert(1)', 1));
  assert.equal(evaluateKpiFormula('2^3^2', {}).value, 512);
});
test('capaian dibatasi dan penalti konsisten', () => {
  assert.equal(computeKpiItem(item, { value: '150' }, false).weightedScore, 10);
  assert.equal(computeKpiItem({ ...item, bobot: -10 }, { value: '75' }, true).weightedScore, -2.5);
});
test('referensi sel lintas baris ala Excel', () => {
  // Baris A.1b memakai isian A.1a dan target baris lain.
  const rowA = { id: 'x1', no: '1a', calcType: 'ratio_two', targetNum: 80, bobot: 5, subrows: [{ key: 'xa', label: 'Pembilang' }] };
  const rowB = { id: 'x2', no: '1b', calcType: 'custom', formulaExpr: '=A1A_I1/I1*100', targetNum: 0, bobot: 10, subrows: [{ key: 'xb', label: 'Penyebut' }] };
  const grid = [{ code: 'A', title: 'Lintas', totalWeight: 15, items: [rowA, rowB] }];
  const { allowedRefs, cells } = buildKpiCellDirectory(grid, { xa: '30', xb: '60' });
  assert.equal(cells.A1A_I1, 30);
  assert.equal(cells.A1A_T, 80);
  assert.equal(validateKpiFormula('A1A_I1/I1*100', 1, allowedRefs), null);
  assert.ok(validateKpiFormula('Z9_I1/I1', 1, allowedRefs));
  const result = computeKpiItem(rowB, { xa: '30', xb: '60' }, false, grid);
  assert.equal(result.ratioPercent, 50);
  assert.equal(result.weightedScore, 5);
});
test('snapshot, isolasi unit, revisi dan versi baru', () => {
  memory.clear();
  const form = store.distributeKpiForm(sections, { period: '2027' });
  sections[0].items[0].targetNum = 200;
  assert.equal(store.getUnitKpiForm('one@test.id').sections[0].items[0].targetNum, 100);
  const user = { email: 'one@test.id', name: 'Satu' };
  assert.throws(() => store.submitUnitKpi(form.id, user, { value: '' }));
  assert.equal(store.submitUnitKpi(form.id, user, { value: '75' }).totalScore, 7.5);
  assert.equal(store.readUnitSubmission(form.id, 'two@test.id'), null);
  assert.throws(() => store.submitUnitKpi(form.id, user, { value: '80' }));
  store.reviewUnitKpi(form.id, user.email, 'NEEDS_REVISION', 'Perbaiki');
  assert.equal(store.submitUnitKpi(form.id, user, { value: '80' }).totalScore, 8);
  store.reviewUnitKpi(form.id, user.email, 'APPROVED');
  assert.throws(() => store.submitUnitKpi(form.id, user, { value: '90' }));
  const next = store.distributeKpiForm(sections, { period: '2028' });
  assert.equal(store.getUnitKpiForm(user.email).id, next.id);
  assert.equal(store.readUnitSubmission(form.id, user.email).status, 'APPROVED');
  assert.equal(store.readUnitSubmission(next.id, user.email), null);
});

test('otorisasi PIC ketat per baris, bukti berkas/tautan per baris, keterangan, dan papan integrasi pusat PRP', () => {
  memory.clear();
  assert.deepEqual(normalizePicCodes('PJM dan PRP'), ['PJM', 'PRP']);
  assert.deepEqual(normalizePicCodes('SPI, PJM, Akuntansi, WBS'), ['SPI', 'PJM', 'Akuntansi', 'WBS']);

  const rowPpa = {
    id: 'A_1a',
    no: '1a',
    indikator: 'Pendapatan Vertikal Mahasiswa',
    calcType: 'single_target',
    targetNum: 2000,
    bobot: 10,
    pics: ['PPA'],
    picDisplay: 'PPA',
    subrows: [{ key: 'maba_real', label: 'Realisasi Mahasiswa Baru' }],
  };
  const rowBakt = {
    id: 'A_1b',
    no: '1b',
    indikator: 'Realisasi Pendapatan Mahasiswa',
    calcType: 'single_target',
    targetNum: 100,
    bobot: 10,
    pics: ['BAKT', 'BAG'],
    picDisplay: 'BAKT, BAG',
    subrows: [{ key: 'rev_real', label: 'Realisasi Pendapatan (Miliar)' }],
  };
  const picSections = [{ code: 'A', title: 'Perspektif Keberlanjutan', totalWeight: 20, items: [rowPpa, rowBakt] }];
  const prpAdmin = { email: 'admin@itpln.ac.id', name: 'Superadmin PRP', role: 'superadmin_prp', status: 'Aktif' };
  const userPpa = { email: 'ppa@itpln.ac.id', name: 'Operator PPA', unit: 'Pusat Pelayanan Akademik (PPA)', role: 'kpi_only', picCodes: ['PPA'] };
  const userBakt = { email: 'bakt@itpln.ac.id', name: 'Operator BAKT', unit: 'Biro Akuntansi (BAKT)', role: 'kpi_only', picCodes: ['BAKT'] };

  assert.equal(canUserEditKpiItem(rowPpa, userPpa), true);
  assert.equal(canUserEditKpiItem(rowBakt, userPpa), false);
  assert.equal(canUserEditKpiItem(rowBakt, userBakt), true);
  assert.equal(canUserEditKpiItem(rowPpa, userBakt), false);

  const form = store.distributeKpiForm(picSections, { period: '2026', actor: prpAdmin });

  // BAKT dilarang mengisi nilai, keterangan, atau mengunggah bukti pada baris milik PPA.
  assert.throws(() => store.submitUnitKpi(form.id, userBakt, { maba_real: '1800', rev_real: '90' }), /hak input pada indikator A\.1a/i);
  assert.throws(() => store.addUnitEvidence(form.id, userBakt, {
    indicatorId: 'A_1a',
    kind: 'link',
    label: 'Bukti salah kamar',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2ppa1/view',
  }), /milik PIC lain/i);

  // Bukti wajib dilampirkan pada tiap baris PIC sebelum submit ke sistem pusat.
  assert.throws(() => store.submitUnitKpi(form.id, userBakt, { rev_real: '90' }), /Bukti capaian \(evidence\) wajib/i);

  // Unggah bukti berkas PDF langsung (base64 dataUrl) pada baris BAKT + simpan draf keterangan.
  const samplePdfDataUrl = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 laporan realisasi').toString('base64')}`;
  const evFile = store.addUnitEvidence(form.id, userBakt, {
    indicatorId: 'A_1b',
    kind: 'file',
    label: 'Rekap Buku Besar Pendapatan Mahasiswa',
    fileName: 'rekap-bakt-2026.pdf',
    mimeType: 'application/pdf',
    fileSize: 256,
    dataUrl: samplePdfDataUrl,
  });
  assert.equal(evFile.kind, 'file');
  assert.equal(evFile.fileName, 'rekap-bakt-2026.pdf');

  store.saveUnitKpiDraft(form.id, userBakt, {
    values: { rev_real: '90', maba_real: '9999' },
    notes: { A_1b: 'Sudah diaudit internal triwulan III', A_1a: 'Harus diabaikan' },
  });
  const savedDraft = store.readUnitDraft(form.id, userBakt.email);
  assert.equal(savedDraft.values.rev_real, '90');
  assert.equal(savedDraft.values.maba_real, undefined);
  assert.equal(savedDraft.notes.A_1a, undefined);

  const subBakt = store.submitUnitKpi(form.id, userBakt, { rev_real: '90' }, { notes: { A_1b: 'Realisasi 90 Miliar sesuai RKA' } });
  assert.equal(subBakt.totalScore, 9);
  assert.equal(store.readUnitDraft(form.id, userBakt.email), null);

  // PPA melampirkan bukti tautan HTTPS Google Drive pada baris A_1a lalu submit.
  const evLink = store.addUnitEvidence(form.id, userPpa, {
    indicatorId: 'A_1a',
    kind: 'link',
    label: 'SK Rektor Penetapan Mahasiswa Baru',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74SkMaba26/view',
  });
  assert.equal(evLink.kind, 'link');
  const subPpa = store.submitUnitKpi(form.id, userPpa, { maba_real: '1600' }, { notes: { A_1a: 'Gelombang 1 s.d. 3 terverifikasi' } });
  assert.equal(subPpa.totalScore, 8);

  // Sistem pusat menggabungkan capaian PPA (8) + BAKT (9) = 17 secara transparan lintas unit.
  const board = store.readIntegratedKpiBoard(form.id);
  assert.equal(board.filledIndicatorCount, 2);
  assert.equal(board.totalScore, 17);
  assert.equal(board.values.maba_real, '1600');
  assert.equal(board.values.rev_real, '90');
  assert.equal(board.notes.A_1a, 'Gelombang 1 s.d. 3 terverifikasi');
  assert.equal(board.notes.A_1b, 'Realisasi 90 Miliar sesuai RKA');
  assert.equal(board.evidenceByItem.A_1b[0].kind, 'file');
  assert.equal(board.evidenceByItem.A_1a[0].kind, 'link');

  // Superadmin PRP wajib memverifikasi bukti baris sebelum menyetujui pengajuan unit.
  assert.throws(() => store.reviewUnitKpi(form.id, userBakt.email, 'APPROVED', '', prpAdmin), /bukti/i);
  store.reviewUnitEvidence(form.id, userBakt.email, evFile.id, 'VERIFIED', 'Dokumen PDF sesuai buku besar', prpAdmin);
  const approvedBakt = store.reviewUnitKpi(form.id, userBakt.email, 'APPROVED', 'Capaian BAKT disetujui PRP', prpAdmin);
  assert.equal(approvedBakt.status, 'APPROVED');
});

test('pengaturan aturan validasi struktur oleh Admin PRP bekerja dinamis', () => {
  memory.clear();
  const prpAdmin = { email: 'admin@itpln.ac.id', name: 'Superadmin PRP', role: 'superadmin_prp', status: 'Aktif' };
  const sampleSections = [{
    code: 'A',
    title: 'Bagian Uji',
    totalWeight: 25,
    items: [{
      id: 'u1',
      no: '1',
      indikator: 'Indikator Tanpa PIC',
      calcType: 'single_target',
      targetNum: 100,
      bobot: 25,
      pics: [],
      subrows: [{ key: 'u1_v', label: 'Nilai' }],
    }],
  }];

  // Default: total bobot 25 != 100 hanya menghasilkan peringatan ('warn') dan distribusi diizinkan.
  const initialCheck = validateKpiSections(sampleSections);
  assert.ok(initialCheck.issues.some((i) => i.level === 'warn'));
  assert.equal(initialCheck.issues.some((i) => i.level === 'error'), false);

  // Admin PRP mengubah kebijakan wajib PIC menjadi 'error' -> distribusi diblokir sampai PIC diisi.
  saveKpiValidationRules({ requirePicPolicy: 'error', totalWeightPolicy: 'off' }, 'admin@itpln.ac.id');
  const strictPicCheck = validateKpiSections(sampleSections);
  assert.ok(strictPicCheck.issues.some((i) => i.level === 'error' && /PIC/i.test(i.message)));
  assert.throws(() => store.distributeKpiForm(sampleSections, { period: '2026', actor: prpAdmin }), /aturan struktur wajib/i);

  // Setelah PIC ditetapkan, distribusi berhasil.
  sampleSections[0].items[0].pics = ['PPA'];
  const distributed = store.distributeKpiForm(sampleSections, { period: '2026', actor: prpAdmin });
  assert.equal(distributed.sections[0].items[0].pics[0], 'PPA');

  // Penambahan baris baru secara realtime tanpa meriset draf/submission yang sudah ada.
  const expandedSections = JSON.parse(JSON.stringify(sampleSections));
  expandedSections[0].items.push({
    id: 'A_2_rt',
    no: '2',
    indikator: 'Indikator Tambahan Realtime',
    formula: '[a_2_rt_val]',
    pics: ['BAKT'],
    bobot: 25,
    targetNum: 100,
    satuan: '%',
    subrows: [{ key: 'a_2_rt_val', label: 'Capaian Tambahan' }],
  });
  const syncedForm = store.syncActiveKpiFormSections(expandedSections, { actor: prpAdmin });
  assert.equal(syncedForm.id, distributed.id);
  assert.equal(syncedForm.sections[0].items.length, 2);
  assert.equal(syncedForm.sections[0].items[1].id, 'A_2_rt');
});

test('peran dual memiliki hak edit KPI berbasis PIC yang konsisten dengan kpi_only', () => {
  const dualBakt = { email: 'dual.bakt@itpln.ac.id', role: 'dual', picCodes: ['BAKT'], status: 'Aktif' };
  const spiAuditor = { email: 'spi@itpln.ac.id', role: 'spi', picCodes: [], status: 'Aktif' };
  const rowBakt = { id: 'r_bakt', pics: ['BAKT'] };
  const rowPpa = { id: 'r_ppa', pics: ['PPA'] };
  const rowUmum = { id: 'r_umum', pics: [] };

  assert.equal(canUserEditKpiItem(rowBakt, dualBakt), true);
  assert.equal(canUserEditKpiItem(rowPpa, dualBakt), false);
  assert.equal(canUserEditKpiItem(rowUmum, dualBakt), true);
  assert.equal(canUserEditKpiItem(rowBakt, { role: 'dual', picCodes: ['BAKT'], status: 'Nonaktif' }), false);
  assert.equal(canUserEditKpiItem(rowBakt, spiAuditor), false);
  assert.equal(canUserEditKpiItem(rowUmum, spiAuditor), false);
});

test('sinkronisasi master tabel lintas periode menjaga keutuhan data historis, override Admin PRP, serta revisi & notifikasi email', () => {
  memory.clear();
  const prpAdmin = { email: 'admin@itpln.ac.id', name: 'Superadmin PRP', role: 'superadmin_prp', status: 'Aktif' };
  const userPpa = { email: 'ppa@itpln.ac.id', name: 'Pusat Pelayanan Akademik', unit: 'PPA', role: 'kpi_only', picCodes: ['PPA'], status: 'Aktif' };

  const sections2026 = [{
    code: 'B',
    title: 'PERSPEKTIF MAHASISWA 2026',
    totalWeight: 100,
    items: [{
      id: 'B_1a',
      no: '1',
      indikator: 'Tracer Study 2026',
      calcType: 'single_target',
      targetNum: 65,
      bobot: 100,
      pics: ['PPA'],
      subrows: [{ key: 'b_1a_val', label: 'Tracer 2026' }],
    }],
  }];

  const form2026 = store.syncPeriodMasterTable(sections2026, {
    period: '2026 / 2027',
    actor: prpAdmin,
    openPeriod: true,
    lockPreviousPeriods: false,
  });
  assert.equal(form2026.period, '2026 / 2027');

  // Unit PPA mengisi dan mengirim data pada periode 2026 / 2027
  store.addUnitEvidence(form2026.id, userPpa, {
    indicatorId: 'B_1a',
    kind: 'link',
    label: 'Bukti Tracer 2026',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74Tracer26/view',
  });
  store.submitUnitKpi(form2026.id, userPpa, { b_1a_val: '65' }, { notes: { B_1a: 'Target 2026 tercapai 100%' } });

  // Transisi ke periode baru 2027 / 2028 dengan struktur baris baru + kunci periode sebelumnya
  const sections2027 = [{
    code: 'B',
    title: 'PERSPEKTIF MAHASISWA 2027',
    totalWeight: 100,
    items: [
      {
        id: 'B_1a',
        no: '1',
        indikator: 'Tracer Study 2027',
        calcType: 'single_target',
        targetNum: 75,
        bobot: 60,
        pics: ['PPA'],
        subrows: [{ key: 'b_1a_val', label: 'Tracer 2027' }],
      },
      {
        id: 'B_new_2027',
        no: '2',
        indikator: 'Sertifikasi Kompetensi Internasional 2027',
        calcType: 'single_target',
        targetNum: 100,
        bobot: 40,
        pics: ['PPA'],
        subrows: [{ key: 'b_cert_val', label: 'Sertifikasi 2027' }],
      },
    ],
  }];

  const form2027 = store.syncPeriodMasterTable(sections2027, {
    period: '2027 / 2028',
    actor: prpAdmin,
    openPeriod: true,
    lockPreviousPeriods: true,
  });
  assert.equal(form2027.period, '2027 / 2028');
  assert.equal(form2027.sections[0].items.length, 2);

  // Pastikan struktur & nilai historis 2026 / 2027 tetap utuh 1 baris dengan skor 100
  const historicalForm2026 = store.getFormForPeriod('2026 / 2027');
  assert.equal(historicalForm2026.id, form2026.id);
  assert.equal(historicalForm2026.sections[0].items.length, 1);
  const board2026 = store.readIntegratedKpiBoard(historicalForm2026.id);
  assert.equal(board2026.totalScore, 100);
  assert.equal(board2026.values.b_1a_val, '65');

  // Cek status periode: 2026 Terkunci (inputOpen: false), 2027 Aktif (inputOpen: true)
  const periodsStatus = store.listKpiPeriodsWithStatus();
  const p2026 = periodsStatus.find((p) => p.year === '2026');
  const p2027 = periodsStatus.find((p) => p.year === '2027');
  assert.equal(p2026?.inputOpen, false);
  assert.equal(p2027?.inputOpen, true);

  // Admin PRP melakukan Override Edit langsung pada periode 2027 / 2028
  store.saveAdminKpiOverride(form2027.id, prpAdmin, {
    values: { b_1a_val: '75', b_cert_val: '50' },
    notes: { B_1a: 'Diisi oleh Admin PRP karena mendekati tenggat waktu' },
  });
  const board2027 = store.readIntegratedKpiBoard(form2027.id);
  assert.equal(board2027.values.b_1a_val, '75');
  assert.equal(board2027.values.b_cert_val, '50');
  assert.equal(board2027.totalScore, 80);

  // Admin PRP mengirim catatan revisi per item dan per bagian -> memicu notifikasi in-app & log email
  store.saveKpiRevisionComment(form2027.id, prpAdmin, {
    scope: 'ITEM',
    targetId: 'B_new_2027',
    comment: 'Mohon lampirkan daftar nama mahasiswa penerima sertifikasi internasional.',
  });
  store.saveKpiRevisionComment(form2027.id, prpAdmin, {
    scope: 'SECTION',
    targetId: 'B',
    comment: 'Rekapitulasi Perspektif Mahasiswa perlu paraf Kepala Biro.',
  });

  const revisions = store.readKpiRevisions(form2027.id);
  assert.ok(revisions.items.B_new_2027);
  assert.ok(revisions.sections.B);

  const notifs = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  const emails = JSON.parse(memory.get('prp_email_outbox_v1') || '[]');
  assert.ok(notifs.some((n) => n.kind === 'REVISION' && n.meta?.targetId === 'B_new_2027'));
  assert.ok(emails.some((e) => e.kind === 'REVISION' && e.toEmails.includes('ppa@itpln.ac.id')));
});

test('Admin PRP dapat mengedit unit sebelum & sesudah kirim, revisi per kolom/unit, serta filter tabel final terkonfirmasi', () => {
  memory.clear();
  const prpAdmin = { email: 'admin@itpln.ac.id', name: 'Superadmin PRP', role: 'superadmin_prp', status: 'Aktif' };
  const ppaUser = { email: 'ppa@itpln.ac.id', name: 'Operator PPA', unit: 'PPA', role: 'kpi_only', picCodes: ['PPA'], status: 'Aktif' };

  const multiUnitSections = [{
    code: 'A',
    title: 'PERSPEKTIF KEBERLANJUTAN & AKADEMIK',
    totalWeight: 100,
    items: [
      {
        id: 'A_bakt_1',
        no: '1',
        indikator: 'Pendapatan BAKT',
        calcType: 'single_target',
        targetNum: 100,
        bobot: 40,
        pics: ['BAKT'],
        subrows: [{ key: 'a_bakt_val', label: 'Realisasi BAKT' }],
      },
      {
        id: 'A_ppa_1',
        no: '2',
        indikator: 'Akreditasi PPA',
        calcType: 'single_target',
        targetNum: 100,
        bobot: 60,
        pics: ['PPA'],
        subrows: [{ key: 'a_ppa_val', label: 'Realisasi PPA' }],
      },
    ],
  }];

  const form = store.distributeKpiForm(multiUnitSections, { period: '2026' });

  // 1. Admin PRP mengedit unit BAKT sebelum BAKT mengirim apa pun (status EMPTY -> DRAFT + isolasi PIC BAKT)
  const draftRes = store.saveUnitKpiByAdmin(form.id, 'bakt@itpln.ac.id', prpAdmin, {
    values: { a_bakt_val: '50', a_ppa_val: '999' }, // a_ppa_val harus terfilter karena bukan PIC BAKT
    notes: { A_bakt_1: 'Diinput awal oleh Admin PRP untuk simulasi', A_ppa_1: 'Seharusnya tidak tersimpan di BAKT' },
  });
  assert.equal(draftRes.record, null);
  assert.equal(draftRes.draft?.values?.a_bakt_val, '50');
  assert.equal(draftRes.draft?.values?.a_ppa_val, undefined);
  assert.equal(draftRes.draft?.notes?.A_ppa_1, undefined);

  // Admin menambahkan bukti dukung untuk unit PPA lalu unit submit dan Admin edit + verifikasi bukti sebelum menyetujui
  const ppaEv = store.addUnitEvidenceByAdmin(form.id, 'ppa@itpln.ac.id', prpAdmin, {
    indicatorId: 'A_ppa_1',
    kind: 'link',
    label: 'SK Akreditasi Resmi',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74Akred26/view',
  });
  store.submitUnitKpi(form.id, ppaUser, { a_ppa_val: '100' }, { notes: { A_ppa_1: 'Akreditasi unggul 100%' } });
  // Admin edit ulang nilai PPA sebelum approve dan memverifikasi bukti setelah submission
  store.saveUnitKpiByAdmin(form.id, 'ppa@itpln.ac.id', prpAdmin, {
    values: { a_ppa_val: '80' },
    notes: { A_ppa_1: 'Penyesuaian verifikasi Admin PRP' },
  });
  store.reviewUnitEvidence(form.id, 'ppa@itpln.ac.id', ppaEv.id, 'VERIFIED', 'Bukti sah dan sesuai', prpAdmin);
  store.reviewUnitKpi(form.id, 'ppa@itpln.ac.id', 'APPROVED', 'Terverifikasi final PRP', prpAdmin);

  // Cek perbedaan Papan Live (memuat draft BAKT + approved PPA) vs Tabel Final Terkonfirmasi (hanya PPA)
  const liveBoard = store.readIntegratedKpiBoard(form.id, store.readKpiWorkflow(), { confirmedOnly: false });
  assert.equal(liveBoard.values.a_bakt_val, '50');
  assert.equal(liveBoard.values.a_ppa_val, '80');

  const finalBoard = store.readIntegratedKpiBoard(form.id, store.readKpiWorkflow(), { confirmedOnly: true });
  assert.equal(finalBoard.values.a_bakt_val, undefined);
  assert.equal(finalBoard.values.a_ppa_val, '80');
  assert.equal(finalBoard.totalScore, 48); // 80% * 60 = 48

  // Admin meminta revisi spesifik kolom 'Isian Capaian' hanya untuk unit BAKT (PPA tetap APPROVED)
  store.saveUnitKpiByAdmin(form.id, 'bakt@itpln.ac.id', prpAdmin, {
    values: { a_bakt_val: '50' },
    statusTransition: 'SUBMITTED',
  });
  const revResult = store.saveKpiRevisionComment(form.id, prpAdmin, {
    scope: 'ITEM',
    targetId: 'A_bakt_1',
    targetColumn: 'Isian Capaian',
    targetEmail: 'bakt@itpln.ac.id',
    comment: 'Mohon sesuaikan angka realisasi pendapatan BAKT dengan neraca audit.',
  });
  assert.deepEqual(revResult.notifiedEmails, ['bakt@itpln.ac.id']);
  assert.equal(revResult.items.A_bakt_1.targetColumn, 'Isian Capaian');
  assert.equal(store.readUnitSubmission(form.id, 'bakt@itpln.ac.id')?.status, 'NEEDS_REVISION');
  assert.equal(store.readUnitSubmission(form.id, 'ppa@itpln.ac.id')?.status, 'APPROVED');
});

test('Admin PRP dapat meminta revisi gambar/bukti (NEEDS_REVISION + notif + email) dan mengedit bukti unit', () => {
  memory.clear();
  const prpAdmin = { email: 'admin@itpln.ac.id', name: 'Superadmin PRP', role: 'superadmin_prp', status: 'Aktif' };
  const baktUser = { email: 'bakt@itpln.ac.id', name: 'Operator BAKT', unit: 'BAKT', role: 'kpi_only', picCodes: ['BAKT'], status: 'Aktif' };

  const imgSections = [{
    code: 'A',
    title: 'PERSPEKTIF KEUANGAN',
    totalWeight: 100,
    items: [{
      id: 'A_bakt_img',
      no: '1',
      indikator: 'Bukti Realisasi BAKT',
      calcType: 'single_target',
      targetNum: 100,
      bobot: 100,
      pics: ['BAKT'],
      subrows: [{ key: 'a_bakt_real', label: 'Realisasi BAKT' }],
    }],
  }];

  const form = store.distributeKpiForm(imgSections, { period: '2026' });
  const pngBytesV1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const pngBytesV2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9QzwAEjDAGNzYAAIoaB/5tU3uLAAAAAElFTkSuQmCC';

  // Unit mengunggah bukti gambar lalu mengirim submission KPI
  store.addUnitEvidence(form.id, baktUser, {
    indicatorId: 'A_bakt_img',
    kind: 'file',
    label: 'Foto Kwitansi Awal',
    fileName: 'kwitansi-v1.png',
    mimeType: 'image/png',
    fileSize: 120,
    dataUrl: pngBytesV1,
    description: 'Foto awal dari unit',
  });
  store.submitUnitKpi(form.id, baktUser, { a_bakt_real: '90' }, { notes: { A_bakt_img: 'Siap dicek' } });
  const initialEvidence = store.readUnitEvidence(form.id, 'bakt@itpln.ac.id');
  assert.equal(initialEvidence.length, 1);
  const evId = initialEvidence[0].id;
  assert.equal(initialEvidence[0].status, 'PENDING');

  // 1. Wajib menyertakan catatan saat meminta revisi gambar/bukti
  assert.throws(() => {
    store.reviewUnitEvidence(form.id, 'bakt@itpln.ac.id', evId, 'NEEDS_REVISION', '   ', prpAdmin);
  }, /Catatan .*wajib diisi/i);

  // 2. Admin PRP meminta revisi bukti gambar -> status bukti & submission jadi NEEDS_REVISION + marker indikator + notif + email
  const revEv = store.reviewUnitEvidence(
    form.id,
    'bakt@itpln.ac.id',
    evId,
    'NEEDS_REVISION',
    'Foto kwitansi buram dan belum ada stempel resmi.',
    prpAdmin,
  );
  assert.equal(revEv.status, 'NEEDS_REVISION');
  assert.equal(revEv.note, 'Foto kwitansi buram dan belum ada stempel resmi.');
  assert.equal(store.readUnitSubmission(form.id, 'bakt@itpln.ac.id')?.status, 'NEEDS_REVISION');

  const revisionsAfterEvRev = store.readKpiRevisions(form.id);
  assert.equal(revisionsAfterEvRev.items.A_bakt_img?.targetColumn, 'Bukti / Gambar Capaian');
  assert.ok(revisionsAfterEvRev.items.A_bakt_img?.comment?.includes('Foto kwitansi buram'));

  const notifs = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  const emails = JSON.parse(memory.get('prp_email_outbox_v1') || '[]');
  assert.ok(notifs.some((n) => n.kind === 'REVISION' && n.meta?.evidenceId === evId && n.meta?.status === 'NEEDS_REVISION'));
  assert.ok(emails.some((e) => e.kind === 'REVISION' && e.toEmails.includes('bakt@itpln.ac.id') && e.body.includes('Foto kwitansi buram')));

  // 3. Admin PRP mengedit langsung label, keterangan, dan mengganti file gambar bukti
  const editedFileEv = store.updateUnitEvidenceByAdmin(form.id, 'bakt@itpln.ac.id', prpAdmin, evId, {
    label: 'Foto Kwitansi Stempel Basah',
    description: 'Diganti Admin PRP dengan scan resolusi tinggi',
    kind: 'file',
    fileName: 'kwitansi-v2-resmi.png',
    mimeType: 'image/png',
    fileSize: 240,
    dataUrl: pngBytesV2,
  });
  assert.equal(editedFileEv.label, 'Foto Kwitansi Stempel Basah');
  assert.equal(editedFileEv.fileName, 'kwitansi-v2-resmi.png');
  assert.equal(editedFileEv.dataUrl, pngBytesV2);

  // Admin juga bisa mengubah bukti menjadi tautan HTTPS lalu mengembalikannya ke file gambar
  const editedLinkEv = store.updateUnitEvidenceByAdmin(form.id, 'bakt@itpln.ac.id', prpAdmin, evId, {
    label: 'Tautan Arsip Drive BAKT',
    kind: 'link',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74Kwitansi/view',
  });
  assert.equal(editedLinkEv.kind, 'link');
  assert.equal(editedLinkEv.url, 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74Kwitansi/view');
  assert.equal(editedLinkEv.dataUrl, '');

  const subHistory = store.readUnitSubmission(form.id, 'bakt@itpln.ac.id')?.history || [];
  assert.ok(subHistory.some((h) => /diperbarui oleh Admin/i.test(h.note || '')));
  const notifsAfterEdit = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  assert.ok(notifsAfterEdit.some((n) => n.kind === 'WORKFLOW' && n.meta?.evidenceId === evId));

  // 4. Setelah Admin memverifikasi bukti tersebut, penanda revisi bukti pada indikator bersih otomatis
  const verifiedEv = store.reviewUnitEvidence(form.id, 'bakt@itpln.ac.id', evId, 'VERIFIED', 'Arsip resmi sudah valid', prpAdmin);
  assert.equal(verifiedEv.status, 'VERIFIED');
  assert.equal(store.readKpiRevisions(form.id).items.A_bakt_img, undefined);
});


test('Reject bukti otomatis membuka NEEDS_REVISION, kirim ulang mempertahankan VERIFIED, rumus lintas-unit Admin PRP akurat, dan periode kustom nonaktif mengunci input', async () => {
  const assert = (await import('node:assert/strict')).default;
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { pathToFileURL } = await import('node:url');

  const toDataModule = (relPath, replacements = {}) => {
    let code = fs.readFileSync(path.resolve(relPath), 'utf8');
    for (const [from, to] of Object.entries(replacements)) {
      code = code.replace(from, to);
    }
    return `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  };
  const formulaUrl = pathToFileURL(path.resolve('src/features/kpi/formulaEngine.js')).href;
  const authUrl = pathToFileURL(path.resolve('src/features/auth/authAccounts.js')).href;
  const schemaDataUrl = toDataModule('src/features/kpi/kpiSchema.js', {
    "'./formulaEngine.js'": JSON.stringify(formulaUrl),
    "'./formulaEngine'": JSON.stringify(formulaUrl),
    "'../../lib/scopedStorage.js'": JSON.stringify(scopedStorageUrl),
    "'../../lib/scopedStorage'": JSON.stringify(scopedStorageUrl),
  });
  const workflowDataUrl = toDataModule('src/features/kpi/kpiWorkflowStore.js', {
    "'../auth/authAccounts'": JSON.stringify(authUrl),
    "'../../lib/apiConfig'": JSON.stringify(apiConfigUrl),
    "'../../lib/reportClient'": JSON.stringify(reportClientUrl),
    "'../../lib/scopedStorage.js'": JSON.stringify(scopedStorageUrl),
    "'../../lib/scopedStorage'": JSON.stringify(scopedStorageUrl),
    "'./kpiSchema'": JSON.stringify(schemaDataUrl),
  });
  const {
    syncPeriodMasterTable,
    addUnitEvidence,
    submitUnitKpi,
    reviewUnitEvidence,
    readUnitEvidence,
    readKpiWorkflow,
    saveUnitKpiByAdmin,
    listKpiPeriodsWithStatus,
  } = await import(workflowDataUrl);

  ['prp_kpi_distribution_v1', 'prp_periods', 'prp_kpi_config', 'prp_kpi_validation_rules', 'prp_system_config', 'prp_notifications_v1', 'prp_email_outbox_v1'].forEach((k) => {
    localStorage.setItem(k, 'null');
  });

  const adminActor = {
    email: 'prp@itpln.ac.id',
    name: 'Admin PRP',
    role: 'superadmin_prp',
    status: 'Aktif',
  };
  const unitBpti = {
    email: 'bpti@itpln.ac.id',
    name: 'BPTI',
    unit: 'Biro Pengembangan Teknologi Informasi (BPTI)',
    role: 'kpi_only',
    status: 'Aktif',
    picCodes: ['BPTI'],
  };
  const unitBkan = {
    email: 'bkan@itpln.ac.id',
    name: 'BKAN',
    unit: 'Biro Kerja Sama Akademik Nasional (BKAN)',
    role: 'kpi_only',
    status: 'Aktif',
    picCodes: ['BKAN'],
  };

  const sections = [
    {
      code: 'A',
      title: 'Bagian A',
      totalWeight: 100,
      items: [
        {
          id: 'item-bpti',
          no: 1,
          indikator: 'Indikator BPTI',
          bobot: 50,
          targetNum: 100,
          pics: ['BPTI'],
          picDisplay: 'BPTI',
          calcType: 'custom',
          formulaExpr: 'I1',
          subrows: [{ key: 'a1_bpti', label: 'Capaian BPTI', value: '' }],
        },
        {
          id: 'item-bkan',
          no: 2,
          indikator: 'Indikator BKAN Lintas Unit',
          bobot: 50,
          targetNum: 100,
          pics: ['BKAN'],
          picDisplay: 'BKAN',
          calcType: 'custom',
          formulaExpr: 'A1_I1 + I1',
          subrows: [{ key: 'a2_bkan', label: 'Capaian BKAN', value: '' }],
        },
      ],
    },
  ];

  const form = syncPeriodMasterTable(sections, { period: '2026', actor: adminActor, openPeriod: true });

  const evVerified = addUnitEvidence(form.id, unitBpti, {
    indicatorId: 'item-bpti',
    kind: 'link',
    label: 'Dokumen Bukti 1 Valid',
    url: 'https://itpln.ac.id/bukti-valid-1',
  });
  const evRejected = addUnitEvidence(form.id, unitBpti, {
    indicatorId: 'item-bpti',
    kind: 'link',
    label: 'Dokumen Bukti 2 Salah',
    url: 'https://itpln.ac.id/bukti-salah-2',
  });

  submitUnitKpi(form.id, unitBpti, { a1_bpti: '60' }, { 'item-bpti': 'Catatan awal BPTI' });

  reviewUnitEvidence(form.id, unitBpti.email, evVerified.id, 'VERIFIED', 'Bukti 1 sah', adminActor);
  reviewUnitEvidence(form.id, unitBpti.email, evRejected.id, 'REJECTED', 'Bukti 2 tidak sesuai periode', adminActor);

  const stateAfterReject = readKpiWorkflow();
  const subKeyBpti = `${form.id}:${unitBpti.email}`;
  assert.equal(stateAfterReject.submissions[subKeyBpti].status, 'NEEDS_REVISION');
  assert.ok(stateAfterReject.drafts[subKeyBpti], 'Draft unit harus disiapkan saat bukti ditolak');

  const evReplacement = addUnitEvidence(form.id, unitBpti, {
    indicatorId: 'item-bpti',
    kind: 'link',
    label: 'Dokumen Bukti 2 Perbaikan',
    url: 'https://itpln.ac.id/bukti-perbaikan-2',
  });

  submitUnitKpi(form.id, unitBpti, { a1_bpti: '60' }, { 'item-bpti': 'Kirim ulang setelah perbaikan bukti' });

  const evListAfterResubmit = readUnitEvidence(form.id, unitBpti.email);
  const afterVerified = evListAfterResubmit.find((e) => e.id === evVerified.id);
  const afterRejected = evListAfterResubmit.find((e) => e.id === evRejected.id);
  const afterReplacement = evListAfterResubmit.find((e) => e.id === evReplacement.id);

  assert.equal(afterVerified.status, 'VERIFIED', 'Bukti yang sudah VERIFIED tidak boleh di-reset ke PENDING saat kirim ulang');
  assert.equal(afterVerified.note, 'Bukti 1 sah');
  assert.equal(afterRejected.status, 'PENDING');
  assert.equal(afterReplacement.status, 'PENDING');

  // Uji perhitungan rumus lintas-unit pada saveUnitKpiByAdmin (A1_1 dari BPTI = 60, A2_1 dari BKAN = 40 -> total 100 -> skor penuh 50)
  const adminSaveResult = saveUnitKpiByAdmin(form.id, unitBkan.email, adminActor, {
    values: { a2_bkan: '40' },
    notes: { 'item-bkan': 'Diisi Admin PRP' },
    statusTransition: 'SUBMITTED',
  });
  assert.equal(adminSaveResult.totalScore, 50, 'saveUnitKpiByAdmin harus menyertakan nilai lintas-unit dari papan integrasi');

  // Uji periode kustom Periode-* dan penguncian input saat dinonaktifkan
  localStorage.setItem(
    'prp_periods',
    JSON.stringify([
      {
        id: 'Periode-1790000000',
        name: 'Periode Evaluasi Khusus 2026',
        start: '2026-01-01',
        end: '2026-12-31',
        status: 'Inactive',
        inputOpen: false,
      },
    ]),
  );

  const periodsMeta = listKpiPeriodsWithStatus();
  const customPeriodMeta = periodsMeta.find((p) => p.id === 'Periode-1790000000');
  assert.ok(customPeriodMeta, 'listKpiPeriodsWithStatus harus mengenali ID Periode-* kustom');
  assert.equal(customPeriodMeta.name, 'Periode Evaluasi Khusus 2026');
  assert.equal(customPeriodMeta.inputOpen, false);

  assert.throws(
    () => submitUnitKpi(form.id, unitBkan, { a2_bkan: '45' }),
    /Periode pengisian ditutup/,
    'inputAllowed harus memblokir submit saat periode kustom tahun terkait berstatus Inactive',
  );
});

test('Verifikasi SPI ketat Read-Only (tanpa wewenang edit/status/umpan balik) namun dapat membaca komprehensif seperti Admin', () => {
  memory.clear();
  const {
    distributeKpiForm,
    evaluateRenbangValidationStatus,
    setRenbangFinalValidation,
    saveUnitKpiDraft,
    submitUnitKpi,
    addUnitEvidence,
    saveSpiAuditHeader,
    saveSpiIndicatorAudit,
    readIntegratedKpiBoard,
  } = store;

  const adminPrp = { email: 'admin@itpln.ac.id', name: 'Admin Renbang PRP', role: 'superadmin_prp', status: 'Aktif' };
  const spiUser = { email: 'spi@itpln.ac.id', name: 'Verifikasi SPI ITPLN', role: 'spi', status: 'Aktif', picCodes: [] };
  const ppaUser = { email: 'ppa@itpln.ac.id', name: 'Unit PPA', role: 'kpi_only', status: 'Aktif', picCodes: ['PPA'] };

  const form = distributeKpiForm(
    [
      {
        code: 'A',
        title: 'Keberlanjutan',
        totalWeight: 100,
        isPenaltySection: false,
        items: [
          {
            id: 'A_1a',
            no: '1a',
            indikator: 'Kesesuaian Kurikulum',
            bobot: 50,
            targetNum: 100,
            primaryPic: 'PPA',
            coPics: [],
            pics: ['PPA'],
            picDisplay: 'PPA',
            formulaExpr: 'I1/T*100',
            subrows: [{ key: 'a1_val', label: 'Realisasi' }],
          },
          {
            id: 'A_1b',
            no: '1b',
            indikator: 'Laporan Keuangan',
            bobot: 50,
            targetNum: 100,
            primaryPic: 'BAKT',
            coPics: ['BAG'],
            pics: ['BAKT', 'BAG'],
            picDisplay: 'BAKT',
            formulaExpr: 'I1/T*100',
            subrows: [{ key: 'a1b_val', label: 'Realisasi' }],
          },
        ],
      },
    ],
    { period: '2026', actor: adminPrp },
  );

  // PPA mengisi dan mengunggah bukti
  saveUnitKpiDraft(form.id, ppaUser, { values: { a1_val: '114' }, notes: { A_1a: 'Melampaui target 114%' } });
  addUnitEvidence(form.id, ppaUser, {
    indicatorId: 'A_1a',
    kind: 'link',
    label: 'SK Kurikulum',
    url: 'https://drive.itpln.ac.id/sk-kurikulum',
  });
  submitUnitKpi(form.id, ppaUser, { a1_val: '114' }, { notes: { A_1a: 'Melampaui target 114%' } });

  // SPI dapat membaca papan terintegrasi beserta bukti dukung unit
  const board = readIntegratedKpiBoard(form.id, undefined, { confirmedOnly: false });
  assert.equal(board.values.a1_val, '114');
  assert.equal(board.evidenceByItem.A_1a.length, 1);

  // Validasi Renbang tercatat rapi dengan progres jujur (1 dari 2 PIC Utama baru mengirim)
  const initialVal = evaluateRenbangValidationStatus(form.id);
  assert.equal(initialVal.isValidated100, false);
  const unlockedVal = setRenbangFinalValidation(form.id, true, adminPrp, { note: 'Pengajuan terkirim tervalidasi Renbang' });
  assert.equal(unlockedVal.renbangValidatedFinal, true);
  assert.equal(unlockedVal.validatedUnits, 1);
  assert.equal(unlockedVal.totalUnits, 2);
  assert.equal(unlockedVal.progressPercent, 50);
  assert.equal(unlockedVal.isValidated100, false);

  // SPI dilarang keras mengedit data, mengunggah bukti, maupun mengisi form umpan balik audit
  assert.throws(
    () => saveUnitKpiDraft(form.id, spiUser, { values: { a1_val: '50' } }),
    /Read-Only/i,
  );
  assert.throws(
    () => submitUnitKpi(form.id, spiUser, { a1_val: '50' }),
    /Read-Only/i,
  );
  assert.throws(
    () => addUnitEvidence(form.id, spiUser, { indicatorId: 'A_1a', kind: 'link', url: 'https://itpln.ac.id/x' }),
    /Read-Only/i,
  );
  assert.throws(
    () => saveSpiIndicatorAudit(form.id, spiUser, 'D_5', { auditNote: 'Tidak diizinkan' }),
    /Read-Only/i,
  );
  assert.throws(
    () => saveSpiAuditHeader(form.id, spiUser, { generalSummary: 'Tidak diizinkan' }),
    /Read-Only/i,
  );
});

test('capaian >100% tidak dikunci, ambang warna Hijau/Kuning/Merah, sinkronisasi koordinat Excel E/F/G, PIC Utama vs Co-PIC, dan penalti D_5 WBS', async () => {
  memory.clear();
  const {
    parseIndonesianNumber,
    getKpiAchievementMeta,
    computeKpiExcelRowMap,
    canUserEditKpiItem,
    isUserCoPicOnKpiItem,
    normalizeKpiSections,
  } = await import(schemaUrl);
  const { KPI_SECTIONS_CONFIG } = await import('../src/features/kpi/kpiTemplateConfig.js');

  assert.equal(parseIndonesianNumber('0.125'), 0.125);
  assert.equal(parseIndonesianNumber('1.250'), 1.25);
  assert.equal(parseIndonesianNumber('1.250.000'), 1250000);
  assert.equal(parseIndonesianNumber('1.250,5'), 1250.5);

  const normalizedSections = normalizeKpiSections(KPI_SECTIONS_CONFIG);
  const tplCheck = validateKpiSections(normalizedSections);
  assert.equal(tplCheck.sectionSummaries[0].itemSum, 25);
  assert.equal(tplCheck.positiveTotal, 100);

  // 1. Batas maksimal capaian riil TIDAK dikunci di 100% (misal 114%), sedangkan skor tetap dibatasi bobot baris
  const itemA1a = normalizedSections[0].items.find((i) => i.id === 'A_1a');
  const overAchieved = computeKpiItem(
    {
      ...itemA1a,
      bobot: 4,
      targetNum: 100,
      calcType: 'custom',
      formulaExpr: 'I1/T*100',
      subrows: [{ key: 'val_114', label: 'Realisasi' }],
    },
    { val_114: '114' },
    false,
  );
  assert.equal(overAchieved.ratioPercent, 114);
  assert.equal(overAchieved.weightedScore, 4);

  // 2. Logika pewarnaan status ambang batas: >=100% Hijau (#166534), 90-99% Kuning (#92400E), <90% Merah (#B91C1C)
  assert.equal(getKpiAchievementMeta(114).tier, 'green');
  assert.equal(getKpiAchievementMeta(100).color, '#166534');
  assert.equal(getKpiAchievementMeta(95).tier, 'yellow');
  assert.equal(getKpiAchievementMeta(90).color, '#92400E');
  assert.equal(getKpiAchievementMeta(89.9).tier, 'red');
  assert.equal(getKpiAchievementMeta(89.9).color, '#B91C1C');

  // 3. Pemetaan koordinat baris/kolom Excel (E=Isian, F=Bobot, G=Target, serta rentang SUM(E3:E4))
  const excelSampleSections = normalizeKpiSections([
    {
      id: 'S_EX',
      code: 'A',
      title: 'Tes Koordinat Excel',
      totalWeight: 10,
      items: [
        {
          id: 'EX_1',
          no: '1',
          indikator: 'Indikator Rentang Excel',
          bobot: 10,
          targetNum: 100,
          primaryPic: 'PPA',
          calcType: 'custom',
          formulaExpr: 'SUM(E3:E4)/G3*100',
          subrows: [
            { key: 'ex_k1', label: 'Semester Ganjil' },
            { key: 'ex_k2', label: 'Semester Genap' },
          ],
        },
      ],
    },
  ]);
  const excelMap = computeKpiExcelRowMap(excelSampleSections);
  assert.equal(excelMap.sectionRowById.get('S_EX'), 2);
  assert.equal(excelMap.itemStartRowById.get('EX_1'), 3);
  assert.deepEqual(excelMap.itemSubRowsById.get('EX_1'), [3, 4]);
  const excelComputed = computeKpiItem(
    excelSampleSections[0].items[0],
    { ex_k1: '60', ex_k2: '54' },
    false,
    excelSampleSections,
  );
  assert.equal(excelComputed.ratioPercent, 114);
  assert.equal(excelComputed.weightedScore, 10);

  // 4. Pemisahan PIC Utama vs Co-PIC pada indikator kolaborasi (A_1b: primaryPic BAKT, coPics BAG)
  const itemA1b = normalizedSections[0].items.find((i) => i.id === 'A_1b');
  const baktUser = { email: 'bakt@itpln.ac.id', name: 'Unit BAKT', role: 'kpi_only', status: 'Aktif', picCodes: ['BAKT'] };
  const bagUser = { email: 'bag@itpln.ac.id', name: 'Unit BAG', role: 'kpi_only', status: 'Aktif', picCodes: ['BAG'] };
  const spiUser = { email: 'spi@itpln.ac.id', name: 'Verifikasi SPI', role: 'spi', status: 'Aktif', picCodes: [] };
  assert.equal(canUserEditKpiItem(itemA1b, baktUser), true);
  assert.equal(canUserEditKpiItem(itemA1b, bagUser), false);
  assert.equal(isUserCoPicOnKpiItem(itemA1b, bagUser), true);
  assert.equal(canUserEditKpiItem(itemA1b, spiUser), false);

  // 5. Efisiensi biaya A_3 dan penalti negatif D_5 oleh PIC Utama WBS + kompresi history base64
  const itemA3 = normalizedSections[0].items.find((i) => i.id === 'A_3');
  const efficientA3 = computeKpiItem(itemA3, { a_3_num: '85', a_3_den: '100' }, false);
  assert.equal(efficientA3.ratioPercent, 100);
  assert.equal(efficientA3.weightedScore, 3);
  const inefficientA3 = computeKpiItem(itemA3, { a_3_num: '100', a_3_den: '100' }, false);
  assert.equal(inefficientA3.ratioPercent, 90);
  assert.equal(inefficientA3.weightedScore, 2.7);

  const adminPrp = { email: 'admin@itpln.ac.id', name: 'Admin PRP', role: 'superadmin_prp', status: 'Aktif' };
  const wbsUser = { email: 'wbs@itpln.ac.id', name: 'Unit WBS', unit: 'Whistleblowing System (WBS)', role: 'kpi_only', status: 'Aktif', picCodes: ['WBS'] };
  localStorage.setItem('prp_users', JSON.stringify([wbsUser]));
  const form = store.distributeKpiForm(normalizedSections, { period: '2026', actor: adminPrp });

  store.saveUnitKpiDraft(form.id, wbsUser, {
    values: { d_5_un: '5', d_5_tot: '10' },
    notes: { D_5: '5 dari 10 rekomendasi tindak lanjut berjalan' },
  });
  const wbsEv = store.addUnitEvidence(form.id, wbsUser, {
    indicatorId: 'D_5',
    kind: 'file',
    label: 'Rekap Tindak Lanjut WBS',
    fileName: 'tindak-lanjut-wbs.pdf',
    mimeType: 'application/pdf',
    fileSize: 512,
    dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 wbs').toString('base64')}`,
  });
  assert.ok(wbsEv.id);

  const wbsSub = store.submitUnitKpi(
    form.id,
    wbsUser,
    { d_5_un: '5', d_5_tot: '10' },
    { notes: { D_5: '5 dari 10 rekomendasi belum selesai' } },
  );
  assert.equal(wbsSub.totalScore, -1.25);

  store.reviewUnitEvidence(form.id, wbsUser.email, wbsEv.id, 'VERIFIED', 'Dokumen WBS valid', adminPrp);
  const subWithHistory = store.readUnitSubmission(form.id, wbsUser.email);
  const snapEv = subWithHistory.history.at(-1)?.snapshot?.evidence?.[0];
  assert.equal(snapEv.dataUrl, undefined);
  assert.equal(snapEv.hasBinaryData, true);

  // 6. Rumus murni koordinat Excel (A..K & 1..N): preset E3/E4*100, konversi otomatis, remap baris saat sisip, referensi J/K, dan distribusi ulang non-destruktif
  const {
    formatPresetExcelFormula,
    toExcelFormulaExpr,
    remapFormulasOnStructureChange,
    buildKpiCellDirectory,
  } = await import(schemaUrl);

  const fullRowMap = computeKpiExcelRowMap(normalizedSections);
  const a1aMeta = fullRowMap.itemRowInfo.get('A_1a');
  const a1bMeta = fullRowMap.itemRowInfo.get('A_1b');
  assert.equal(formatPresetExcelFormula('ratio_two', a1aMeta), 'E3/E4*100');
  assert.equal(formatPresetExcelFormula('ratio_two', a1bMeta), 'E5/E6*100');
  assert.equal(toExcelFormulaExpr('=I1/I2*100', a1bMeta), 'E5/E6*100');
  assert.equal(toExcelFormulaExpr('=I1/T*100', { startRow: 25, subRows: [25] }), 'E25/G25*100');

  // Remap otomatis saat baris disisipkan di atas (seperti Microsoft Excel: E5/E6 bergeser ke E6/E7)
  const beforeInsert = [
    {
      code: 'A',
      title: 'Bagian A',
      totalWeight: 20,
      items: [
        { id: 'r1', no: '1', bobot: 10, targetNum: 100, calcType: 'single_target', subrows: [{ key: 'k1', label: 'Satu' }] },
        { id: 'r2', no: '2', bobot: 10, targetNum: 100, calcType: 'custom', formulaExpr: 'E4/G4*100', subrows: [{ key: 'k2', label: 'Dua' }] },
      ],
    },
  ];
  const afterInsertRaw = [
    {
      ...beforeInsert[0],
      items: [
        {
          ...beforeInsert[0].items[0],
          subrows: [{ key: 'k1', label: 'Satu' }, { key: 'k1_extra', label: 'Tambahan' }],
        },
        beforeInsert[0].items[1],
      ],
    },
  ];
  const remapped = remapFormulasOnStructureChange(beforeInsert, afterInsertRaw);
  assert.equal(remapped[0].items[1].formulaExpr, 'E5/G5*100');

  // Referensi lintas bagian SUM(E3:E7) melewati baris header bagian & referensi J3/K3 valid
  const multiSec = normalizeKpiSections([
    {
      code: 'A',
      title: 'Sec A',
      totalWeight: 10,
      items: [
        { id: 'm1', no: '1', bobot: 10, targetNum: 100, calcType: 'single_target', subrows: [{ key: 'mk1', label: 'A1' }] },
      ],
    },
    {
      code: 'B',
      title: 'Sec B',
      totalWeight: 10,
      items: [
        { id: 'm2', no: '1', bobot: 10, targetNum: 100, calcType: 'custom', formulaExpr: 'SUM(E3:E5) + J3*0 + K3*0', subrows: [{ key: 'mk2', label: 'B1' }] },
      ],
    },
  ]);
  const dirCheck = buildKpiCellDirectory(multiSec, { mk1: '40', mk2: '60' });
  assert.equal(dirCheck.cells.J3, 40);
  assert.equal(dirCheck.cells.K3, 4);
  const crossComputed = computeKpiItem(multiSec[1].items[0], { mk1: '40', mk2: '60' }, false, multiSec);
  assert.equal(crossComputed.ratioPercent, 100);

  // Distribusi ulang pada periode yang sama memperbarui form tanpa menghapus submission unit WBS
  const redistributed = store.distributeKpiForm(normalizedSections, { period: '2026', actor: adminPrp });
  assert.equal(redistributed.id, form.id);
  assert.equal(store.readUnitSubmission(form.id, wbsUser.email)?.totalScore, -1.25);
});

test('Pemisahan Unit PRP vs Admin, Notifikasi Submit Otomatis, Batal Sahkan, Penyembunyian Data SPI Sebelum Validasi, Input Mandiri KPI SPI (D_6), dan Penundaan Periode 2027', async () => {
  memory.clear();
  const { KPI_SECTIONS_CONFIG } = await import('../src/features/kpi/kpiTemplateConfig.js');
  const { normalizeKpiSections, computeKpiExcelRowMap } = await import(schemaUrl);
  const sections = normalizeKpiSections(KPI_SECTIONS_CONFIG);

  const adminActor = {
    email: 'admin@itpln.ac.id',
    name: 'Admin',
    role: 'superadmin_prp',
    status: 'Aktif',
    picCodes: [],
  };
  const prpUnitActor = {
    email: 'prp.unit@itpln.ac.id',
    name: 'PIC Unit Perencanaan & Pengembangan (PRP)',
    unit: 'Bagian Perencanaan dan Pengembangan (PRP)',
    role: 'kpi_only',
    status: 'Aktif',
    picCodes: ['PRP'],
  };
  const spiSelfActor = {
    email: 'spi@itpln.ac.id',
    name: 'Satuan Pengawasan Intern (SPI)',
    unit: 'Satuan Pengawasan Intern (SPI)',
    role: 'spi',
    status: 'Aktif',
    picCodes: ['SPI'],
  };
  const bptiActor = {
    email: 'bpti@itpln.ac.id',
    name: 'Biro Pengembangan Teknologi Informasi (BPTI)',
    unit: 'Biro Pengembangan Teknologi Informasi (BPTI)',
    role: 'kpi_only',
    status: 'Aktif',
    picCodes: ['BPTI'],
  };

  // 1. Periode default menunda 2027 dan fokus pada 2025/2026
  localStorage.setItem('prp_users', JSON.stringify([prpUnitActor, spiSelfActor, bptiActor]));
  const defaultPeriods = store.listKpiPeriodsWithStatus();
  assert.equal(defaultPeriods.some((p) => String(p.id).includes('2027')), false);
  assert.equal(defaultPeriods.some((p) => String(p.id).includes('2026')), true);

  const form = store.distributeKpiForm(sections, { period: '2026', actor: adminActor });

  // 2. Unit PRP mengisi indikator miliknya (D_3: Ketepatan waktu pelaporan manajemen) & submit -> notifikasi otomatis masuk ke Admin
  store.addUnitEvidence(form.id, prpUnitActor, {
    indicatorId: 'D_3',
    kind: 'link',
    label: 'Bukti Kirim Laporan Manajemen PRP',
    url: 'https://drive.itpln.ac.id/laporan-prp-2026',
  });
  const prpSub = store.submitUnitKpi(
    form.id,
    prpUnitActor,
    { d_3_sem1: '20-Jul-26', d_3_sem2: '22-Jan-27' },
    { notes: { D_3: 'Laporan manajemen PRP tepat waktu' } },
  );
  assert.equal(prpSub.status, 'SUBMITTED');

  // Unit BPTI mengisi D_4 dengan simulasi capaian 75% (< 100% Perlu Evaluasi)
  store.addUnitEvidence(form.id, bptiActor, {
    indicatorId: 'D_4',
    kind: 'link',
    label: 'Laporan Integrasi Siakad BPTI',
    url: 'https://drive.itpln.ac.id/integrasi-bpti-2026',
  });
  store.submitUnitKpi(form.id, bptiActor, { d_4_val: '75' }, { notes: { D_4: 'Simulasi capaian 75%' } });

  const notifsAfterSubmit = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  const submitNotif = notifsAfterSubmit.find(
    (n) => n.kind === 'SUBMISSION_STATUS' && n.meta?.status === 'SUBMITTED' && n.meta?.email === 'prp.unit@itpln.ac.id',
  );
  assert.ok(submitNotif, 'Submit KPI unit wajib memicu notifikasi otomatis ke Admin');
  assert.equal(submitNotif.includeSuperadmin, true);

  // 3. Sebelum disahkan Admin, papan rekapitulasi SPI (confirmedOnly: true) BELUM menampilkan capaian & eviden Unit PRP maupun BPTI
  const spiBoardBeforeApproval = store.readIntegratedKpiBoard(form.id, undefined, { confirmedOnly: true });
  assert.equal(spiBoardBeforeApproval.values.d_3_sem1, undefined);
  assert.equal(spiBoardBeforeApproval.values.d_4_val, undefined);
  assert.equal((spiBoardBeforeApproval.evidenceByItem.D_3 || []).length, 0);

  // 4. Admin mengesahkan pengajuan Unit PRP & BPTI -> kini tampil di papan SPI (confirmedOnly: true) & capaian 75% terukur akurat
  const prpEvList = store.readUnitEvidence(form.id, prpUnitActor.email);
  store.reviewUnitEvidence(form.id, prpUnitActor.email, prpEvList[0].id, 'VERIFIED', 'Eviden PRP valid', adminActor);
  const approvedPrp = store.reviewUnitKpi(form.id, prpUnitActor.email, 'APPROVED', 'Disahkan oleh Admin', adminActor);
  assert.equal(approvedPrp.status, 'APPROVED');

  const bptiEvList = store.readUnitEvidence(form.id, bptiActor.email);
  store.reviewUnitEvidence(form.id, bptiActor.email, bptiEvList[0].id, 'VERIFIED', 'Eviden BPTI valid', adminActor);
  store.reviewUnitKpi(form.id, bptiActor.email, 'APPROVED', 'Disahkan oleh Admin', adminActor);

  const spiBoardAfterApproval = store.readIntegratedKpiBoard(form.id, undefined, { confirmedOnly: true });
  assert.equal(spiBoardAfterApproval.values.d_3_sem1, '20-Jul-26');
  assert.equal(spiBoardAfterApproval.values.d_4_val, '75');
  assert.equal((spiBoardAfterApproval.evidenceByItem.D_3 || []).length, 1);
  const d4Item = form.sections.flatMap((s) => s.items).find((it) => it.id === 'D_4');
  const d4Calc = computeKpiItem(d4Item, spiBoardAfterApproval.values, true, form.sections);
  assert.equal(d4Calc.ratioPercent, 75);

  // 5. Fitur Batal Sahkan: Admin membatalkan pengesahan Unit PRP -> status kembali NEEDS_REVISION, data kembali tersembunyi dari SPI, & unit menerima notifikasi
  const unapprovedPrp = store.unapproveUnitKpi(
    form.id,
    prpUnitActor.email,
    'Lampiran sertifikat halaman ke-2 belum terunggah, mohon perbaiki.',
    adminActor,
  );
  assert.equal(unapprovedPrp.status, 'NEEDS_REVISION');
  assert.ok(store.readUnitDraft(form.id, prpUnitActor.email), 'Draf unit wajib dipulihkan saat Batal Sahkan');

  const spiBoardAfterUnapprove = store.readIntegratedKpiBoard(form.id, undefined, { confirmedOnly: true });
  assert.equal(spiBoardAfterUnapprove.values.d_3_sem1, undefined);
  assert.equal((spiBoardAfterUnapprove.evidenceByItem.D_3 || []).length, 0);
  // Sedangkan BPTI yang tetap APPROVED masih tampil di SPI
  assert.equal(spiBoardAfterUnapprove.values.d_4_val, '75');

  const notifsAfterUnapprove = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  assert.ok(
    notifsAfterUnapprove.some(
      (n) => n.kind === 'REVISION' && n.meta?.unapproved === true && n.targetValue === 'prp.unit@itpln.ac.id',
    ),
  );

  // 6. Input Mandiri KPI SPI: akun SPI dapat mengisi & mengirim indikator D_6 miliknya sendiri, tetapi tetap ditolak pada indikator unit lain
  const d6Item = form.sections.flatMap((s) => s.items).find((it) => it.id === 'D_6');
  assert.ok(d6Item, 'Template KPI wajib menyediakan indikator D_6 khusus unit SPI');
  assert.equal(d6Item.primaryPic, 'SPI');

  assert.throws(
    () => store.saveUnitKpiDraft(form.id, spiSelfActor, { values: { a_1a_num: '999' } }),
    /Read-Only/i,
    'SPI wajib ditolak saat mencoba mengubah nilai indikator milik unit kerja lain',
  );

  store.saveUnitKpiDraft(form.id, spiSelfActor, {
    values: { d_6_spi_val: '100' },
    notes: { D_6: 'Seluruh penugasan PKPT SPI tuntas 100%' },
  });
  store.addUnitEvidence(form.id, spiSelfActor, {
    indicatorId: 'D_6',
    kind: 'link',
    label: 'Laporan PKPT Tahunan SPI',
    url: 'https://drive.itpln.ac.id/laporan-pkpt-spi-2026',
  });
  const spiSub = store.submitUnitKpi(
    form.id,
    spiSelfActor,
    { d_6_spi_val: '100' },
    { notes: { D_6: 'PKPT tuntas 100%' } },
  );
  assert.equal(spiSub.status, 'SUBMITTED');

  // 7. Regresi koordinat endRow, PDF bukti 1.4 valid, penalti preset 100% = 0, dan alur REJECTED -> SUBMITTED
  const rowMapCheck = computeKpiExcelRowMap(form.sections);
  const itemA1aInfo = rowMapCheck.itemRowInfo.get('A_1a');
  assert.ok(itemA1aInfo && Number.isFinite(itemA1aInfo.endRow) && itemA1aInfo.endRow >= itemA1aInfo.startRow);

  const validPdfUrl = store.buildValidKpiPdfDataUrl('Bukti Uji Regresi KPI');
  assert.match(validPdfUrl, /^data:application\/pdf;base64,/);
  const pdfRaw = Buffer.from(validPdfUrl.split(',')[1], 'base64').toString('latin1');
  assert.ok(pdfRaw.startsWith('%PDF-1.4') && pdfRaw.includes('xref') && pdfRaw.includes('%%EOF'));

  const penaltyPreset100 = computeKpiItem(
    {
      id: 'D_PEN_TEST',
      no: '99',
      indikator: 'Kepatuhan Preset Penalti',
      bobot: -2.5,
      targetNum: 100,
      calcType: 'single_target',
      subrows: [{ key: 'pen_val', label: 'Kepatuhan' }],
    },
    { pen_val: '100' },
    true,
  );
  assert.equal(penaltyPreset100.ratioPercent, 100);
  assert.equal(penaltyPreset100.weightedScore, 0);

  const rejectedSpi = store.reviewUnitKpi(form.id, spiSelfActor.email, 'REJECTED', 'Lengkapi lampiran halaman tanda tangan', adminActor);
  assert.equal(rejectedSpi.status, 'REJECTED');
  store.saveUnitKpiDraft(form.id, spiSelfActor, {
    values: { d_6_spi_val: '100' },
    notes: { D_6: 'Lampiran tanda tangan telah dilengkapi' },
  });
  const resubmittedAfterReject = store.submitUnitKpi(
    form.id,
    spiSelfActor,
    { d_6_spi_val: '100' },
    { notes: { D_6: 'Lampiran tanda tangan telah dilengkapi' } },
  );
  assert.equal(resubmittedAfterReject.status, 'SUBMITTED');
});

test('Regresi Temuan 5 & B2/B5: validasi rentang kewajaran angka KPI (anti-99T, anti-huruf, skala IPK/EDOM/persen, penyebut nol) dan pencocokan periode garis miring', () => {
  // 1. Angka ekstrem 99.999.999.999.999 pada A_1a (target 2000) wajib invalid & tidak dihitung 124 triliun persen
  const a1a = KPI_SECTIONS_CONFIG[0].items.find((it) => it.id === 'A_1a');
  const extremeCheck = validateKpiSubrowValue(a1a, a1a.subrows[0], '99999999999999');
  assert.equal(extremeCheck.valid, false);
  const extremeComputed = computeKpiItem(a1a, { a_1a_num: '99999999999999', a_1a_den: '2000' }, false);
  assert.equal(extremeComputed.hasValidationError, true);
  assert.equal(extremeComputed.ratioPercent, null);
  assert.equal(extremeComputed.weightedScore, null);

  // 2. Input teks non-angka ("abc") pada simulasi / lembar input wajib invalid
  const alphaCheck = validateKpiSubrowValue(a1a, a1a.subrows[0], 'abc');
  assert.equal(alphaCheck.valid, false);
  const alphaComputed = computeKpiItem(a1a, { a_1a_num: 'abc', a_1a_den: '2000' }, false);
  assert.equal(alphaComputed.hasValidationError, true);
  assert.equal(alphaComputed.ratioPercent, null);

  // 3. Nilai negatif wajib invalid
  assert.equal(validateKpiSubrowValue(a1a, a1a.subrows[0], '-10').valid, false);

  // 4. Skala khusus: B_3 (EDOM 0-4) dan B_4 (Kepuasan 0-5)
  const b3 = KPI_SECTIONS_CONFIG[1].items.find((it) => it.id === 'B_3');
  const b4 = KPI_SECTIONS_CONFIG[1].items.find((it) => it.id === 'B_4');
  assert.equal(validateKpiSubrowValue(b3, b3.subrows[0], '5').valid, false);
  assert.equal(validateKpiSubrowValue(b3, b3.subrows[0], '3.8').valid, true);
  assert.equal(validateKpiSubrowValue(b4, b4.subrows[0], '6').valid, false);
  assert.equal(validateKpiSubrowValue(b4, b4.subrows[0], '4.5').valid, true);

  // 5. Persentase kepatuhan Bagian D (0-100%) dan D_5 (tidak ditindaklanjuti <= total temuan)
  const d4 = KPI_SECTIONS_CONFIG[3].items.find((it) => it.id === 'D_4');
  const d5 = KPI_SECTIONS_CONFIG[3].items.find((it) => it.id === 'D_5');
  assert.equal(validateKpiSubrowValue(d4, d4.subrows[0], '120').valid, false);
  assert.equal(validateKpiSubrowValue(d4, d4.subrows[0], '100').valid, true);
  const d5Invalid = computeKpiItem(d5, { d_5_un: '12', d_5_tot: '10' }, true);
  assert.equal(d5Invalid.hasValidationError, true);
  assert.equal(d5Invalid.ratioPercent, null);

  // 6. Penyebut nol pada indikator rasio wajib invalid
  const zeroDenComputed = computeKpiItem(a1a, { a_1a_num: '100', a_1a_den: '0' }, false);
  assert.equal(zeroDenComputed.hasValidationError, true);
  assert.equal(zeroDenComputed.ratioPercent, null);

  // 7. Pencocokan periode "2025/2026" <-> "2026"
  assert.equal(store.doesFormMatchPeriod({ period: '2026' }, '2025/2026'), true);
  assert.equal(store.doesFormMatchPeriod({ period: '2025/2026' }, '2026'), true);
  assert.equal(store.doesFormMatchPeriod({ period: '2024/2025' }, '2026'), false);

  // 8. Regresi B10: getUnitKpiForm({ fallbackToLatest: false }) tidak boleh bocor ke 2026 saat membuka arsip 2024/2025
  const only2026Wf = {
    forms: [{ id: 'form_kpi_2026', period: '2026', units: [{ email: 'pjm@itpln.ac.id', picCodes: ['PJM'] }], sections: KPI_SECTIONS_CONFIG }],
    submissions: {},
    evidence: {},
    drafts: {},
  };
  assert.equal(store.getUnitKpiForm('pjm@itpln.ac.id', only2026Wf, '2024/2025', { fallbackToLatest: false }), null);
  assert.equal(store.getUnitKpiForm('pjm@itpln.ac.id', only2026Wf, '2026', { fallbackToLatest: false })?.id, 'form_kpi_2026');

  // 9. Regresi B13, B14, B15: target rapi, tanpa placeholder "0", C_2c punya Co-PIC FAK, tanpa salah ketik, & rumus D_4 non-trivial
  const allTemplateItems = KPI_SECTIONS_CONFIG.flatMap((s) => s.items || []);
  const b1b = allTemplateItems.find((i) => i.id === 'B_1b');
  const b6 = allTemplateItems.find((i) => i.id === 'B_6');
  const c2c = allTemplateItems.find((i) => i.id === 'C_2c');
  const c2g = allTemplateItems.find((i) => i.id === 'C_2g');
  const d3 = allTemplateItems.find((i) => i.id === 'D_3');
  assert.equal(b1b.targetDisplay, '100');
  assert.equal(d3.targetDisplay, 'Juli 2026 / Januari 2027');
  assert.deepEqual(d3.subrowTargets, ['Juli 2026', 'Januari 2027']);
  assert.ok(c2c.pics.includes('FAK'), 'C_2c Sitasi wajib mencantumkan Co-PIC FAK seperti C_2a/b/d/e/f');
  assert.ok(!/Ikker\b/.test(b6.formula), 'Rumus B_6 tidak boleh mengandung typo Ikker');
  assert.ok(!/assesment/i.test(`${c2g.formula} ${c2g.subrows[0].label}`), 'C_2g tidak boleh mengandung typo assesment');
  for (const it of allTemplateItems) {
    for (const sub of (it.subrows || [])) {
      assert.notEqual(sub.placeholder, '0', `Subrow ${sub.key} tidak boleh memakai placeholder "0"`);
    }
  }
  const d4Formula = formatPresetExcelFormula('compliance_integration_pct', { startRow: 51, subRows: [51] });
  assert.equal(d4Formula, 'MIN(100;MAX(0;E51))');
});

test('Regresi Revisi C4 & C5: anti entri audit hantu APPROVED -> LOCKED saat write tidak terkait & pangkas unit yatim di syncActiveKpiFormUnits', async () => {
  memory.clear();
  const { normalizeKpiSections } = await import(schemaUrl);
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin PRP', role: 'superadmin_prp', status: 'Aktif' };
  const bkuUser = { email: 'bku@itpln.ac.id', name: 'Biro Keuangan', unit: 'Biro Keuangan', role: 'kpi_only', status: 'Aktif', picCodes: ['BKU'] };
  const qaUser = { email: 'qatest@itpln.ac.id', name: 'Unit QA Test', unit: 'Unit QA', role: 'kpi_only', status: 'Aktif', picCodes: ['QAT'] };

  localStorage.setItem('prp_users', JSON.stringify([bkuUser, qaUser]));
  localStorage.setItem('prp_periods', JSON.stringify([
    { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
  ]));

  const form = store.distributeKpiForm(normalizeKpiSections(KPI_SECTIONS_CONFIG), { period: '2026', actor: adminUser });
  assert.ok(form.units.some((u) => u.email === 'qatest@itpln.ac.id'));

  // BKU melampirkan bukti, mengirim, disahkan, lalu dikunci final
  const ev = store.addUnitEvidence(form.id, bkuUser, {
    indicatorId: 'A_5',
    kind: 'link',
    label: 'Laporan Kas BKU',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74BkuA5v26/view',
  });
  store.submitUnitKpi(form.id, bkuUser, { a_5_num: '89', a_5_den: '100' }, { notes: { A_5: 'Terpenuhi' } });
  store.reviewUnitEvidence(form.id, bkuUser.email, ev.id, 'VERIFIED', 'Sesuai', adminUser);
  store.reviewUnitKpi(form.id, bkuUser.email, 'APPROVED', 'Disahkan', adminUser);
  store.reviewUnitKpi(form.id, bkuUser.email, 'LOCKED', 'Dikunci final', adminUser);

  const countLockAudits = () => {
    const entries = JSON.parse(localStorage.getItem('prp_audit') || '[]');
    return entries.filter((e) => String(e.detail || '').includes('APPROVED -> LOCKED')).length;
  };
  assert.equal(countLockAudits(), 1, 'Harus ada tepat 1 entri APPROVED -> LOCKED setelah kunci final');

  // C4: Simulasikan entri audit lain mendarat di puncak (mis. LOGIN_BERHASIL), lalu lakukan write tidak terkait (override & sync)
  const existingAudit = JSON.parse(localStorage.getItem('prp_audit') || '[]');
  localStorage.setItem('prp_audit', JSON.stringify([
    { id: 'audit_login_test', action: 'LOGIN_BERHASIL', detail: 'Login admin', actor: 'admin@itpln.ac.id', at: new Date().toISOString() },
    ...existingAudit,
  ]));
  store.saveAdminKpiOverride(form.id, adminUser, { values: { a_5_num: '89' }, notes: {} });
  store.syncActiveKpiFormUnits();
  assert.equal(countLockAudits(), 1, 'C4: Write tidak terkait TIDAK BOLEH menggandakan entri hantu APPROVED -> LOCKED');

  // C5: Hapus qatest@itpln.ac.id dari prp_users lalu jalankan syncActiveKpiFormUnits -> QAT tanpa data wajib terpangkas, BKU dengan data tetap terjaga
  localStorage.setItem('prp_users', JSON.stringify([bkuUser]));
  const updatedForm = store.syncActiveKpiFormUnits();
  assert.equal(updatedForm.units.some((u) => u.email === 'qatest@itpln.ac.id'), false, 'C5: Unit QAT terhapus tanpa data wajib terpangkas dari form.units');
  assert.equal(updatedForm.units.some((u) => u.email === 'bku@itpln.ac.id'), true);
});

test('Regresi Batch 3 (F1 & F5): penolakan MIME berkas .txt/.html/.svg/.exe & stripping dataUrl server-file', async () => {
  const { normalizeEvidenceMimeType, ALLOWED_EVIDENCE_MIME_TYPES } = await import('../src/lib/evidenceClient.js');

  // F1: Format yang diizinkan
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('sk-rektor.pdf', 'application/pdf')), true);
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('sk-rektor.pdf', 'application/octet-stream')), true);
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('foto.png', 'image/png')), true);
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('foto.jpg', 'image/jpeg')), true);
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('foto.webp', 'image/webp')), true);

  // F1: Format ilegal (.txt, .html, .svg, .exe, .js) wajib ditolak
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('catatan.txt', 'text/plain')), false);
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('catatan.txt', '')), false);
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('xss.html', 'text/html')), false);
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('vector.svg', 'image/svg+xml')), false);
  assert.equal(ALLOWED_EVIDENCE_MIME_TYPES.includes(normalizeEvidenceMimeType('payload.exe', 'application/octet-stream')), false);

  // R10: readKpiWorkflow membuang dataUrl base64 yang berlebihan pada bukti server-file agar storage tetap ringan
  memory.clear();
  localStorage.setItem('prp_kpi_distribution_v1', JSON.stringify({
    forms: [],
    submissions: {},
    drafts: {},
    evidence: {
      'form_kpi_2026:bku@itpln.ac.id': [{
        id: 'ev-heavy-1',
        indicatorId: 'A_5',
        kind: 'file',
        fileId: 'evf_0123456789abcdef0123456789abcdef',
        fileUrl: '/api/v1/evidence/file/evf_0123456789abcdef0123456789abcdef',
        dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK',
      }],
    },
  }));
  const wf = store.readKpiWorkflow();
  const stripped = wf.evidence['form_kpi_2026:bku@itpln.ac.id'][0];
  assert.equal(stripped.dataUrl, '', 'R10: dataUrl base64 wajib dihapus dari cache lokal untuk berkas server-file');
  assert.equal(stripped.storageMode, 'server-file');
});

test('Regresi Batch 4 (#2 pesan file .txt & >5MB spesifik, #3 status pemeriksaan SPI lokal, #6 skor maksimum dinamis 102)', async () => {
  const { validateEvidenceFileSelection } = await import('../src/lib/evidenceClient.js');
  const { computeKpiMaxPositiveScore, clampInstitutionTotalScore } = await import(schemaUrl);

  // #2: Berkas .txt ditolak dengan pesan spesifik menyebut format tidak didukung (.txt)
  const txtCheck = validateEvidenceFileSelection({ name: 'catatan.txt', type: 'text/plain', size: 128 });
  assert.equal(txtCheck.valid, false);
  assert.equal(txtCheck.reason, 'unsupported_format');
  assert.match(txtCheck.error, /Format berkas tidak didukung \(\.txt\)/i);

  // #2 & Persyaratan #3: Berkas PDF > 2 MB (2,15 MB & 5,12 MB) ditolak dengan pesan menyebut kapasitas maksimal 2 MB + opsi Tautan (Link) Dokumen
  const over2MbBytes = Math.round(2.15 * 1024 * 1024);
  const over2Check = validateEvidenceFileSelection({ name: 'dokumen-2mb-lebih.pdf', type: 'application/pdf', size: over2MbBytes });
  assert.equal(over2Check.valid, false);
  assert.equal(over2Check.reason, 'oversize');
  assert.match(over2Check.error, /2,15 MB/);
  assert.match(over2Check.error, /kapasitas maksimal 2 MB/i);
  assert.match(over2Check.error, /Tautan \(Link\) Dokumen/i);

  const bigPdfBytes = Math.round(5.12 * 1024 * 1024);
  const oversizeCheck = validateEvidenceFileSelection({ name: 'lampiran-besar.pdf', type: 'application/pdf', size: bigPdfBytes });
  assert.equal(oversizeCheck.valid, false);
  assert.equal(oversizeCheck.reason, 'oversize');
  assert.match(oversizeCheck.error, /5,12 MB/);
  assert.match(oversizeCheck.error, /kapasitas maksimal 2 MB/i);

  // Tepat 2 MB (2 * 1024 * 1024 byte) masih diterima, 2 MB + 1 byte ditolak
  const exact2Mb = validateEvidenceFileSelection({ name: 'pas-2mb.pdf', type: 'application/pdf', size: 2 * 1024 * 1024 });
  assert.equal(exact2Mb.valid, true);
  const exact2MbPlusOne = validateEvidenceFileSelection({ name: 'lebih-1byte.pdf', type: 'application/pdf', size: 2 * 1024 * 1024 + 1 });
  assert.equal(exact2MbPlusOne.valid, false);
  assert.equal(exact2MbPlusOne.reason, 'oversize');

  // #2: Berkas PDF valid 1,2 MB lolos
  const okPdf = validateEvidenceFileSelection({ name: 'sk-valid.pdf', type: 'application/pdf', size: 1200000 });
  assert.equal(okPdf.valid, true);
  assert.equal(okPdf.mimeType, 'application/pdf');

  // #6: Skor maksimum dinamis 102 ketika indikator baru berbobot 2 ditambahkan
  const extraSections = [
    ...KPI_SECTIONS_CONFIG.map((sec, idx) => (idx === 0
      ? { ...sec, items: [...sec.items, { id: 'A_EXTRA_2', no: '99', indikator: 'Uji Bobot 2', bobot: 2, targetNum: 10 }] }
      : sec)),
  ];
  assert.equal(computeKpiMaxPositiveScore(KPI_SECTIONS_CONFIG), 100);
  assert.equal(computeKpiMaxPositiveScore(extraSections), 102);
  assert.equal(clampInstitutionTotalScore(101.5, 102), 101.5);

  // #3: Pembaruan Status Pemeriksaan SPI lokal hanya diizinkan untuk role spi
  memory.clear();
  const spiActor = { email: 'spi@itpln.ac.id', name: 'SPI ITPLN', role: 'spi' };
  const adminActor = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp' };
  assert.throws(
    () => store.updateSpiInspectionStatusLocally('form_kpi_2026', '2026', 'A_1b', { verificationStatus: 'SESUAI_BUKTI' }, adminActor),
    /Hanya akun Auditor SPI/i,
  );
  const spiRec = store.updateSpiInspectionStatusLocally(
    'form_kpi_2026',
    '2026',
    'A_1b',
    { verificationStatus: 'SESUAI_BUKTI', auditNote: 'Cocok dengan dokumen SK' },
    spiActor,
  );
  assert.equal(spiRec.items.A_1b.verificationStatus, 'SESUAI_BUKTI');
  assert.equal(store.readSpiAuditForForm('form_kpi_2026').items.A_1b.auditNote, 'Cocok dengan dokumen SK');
});

test('Regresi Batch 5 (#4 verifikasi massal 1 ringkasan tanpa self-notif, #5 reset bersihkan notif, #6 progres jujur, #8b hapus periode)', () => {
  memory.clear();
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin KPI', role: 'superadmin_prp', status: 'Aktif' };
  const baktUser = { email: 'bakt@itpln.ac.id', name: 'Biro Akuntansi', unit: 'BAKT', role: 'kpi_only', status: 'Aktif', picCodes: ['BAKT'] };
  const form = store.distributeKpiForm(
    [
      {
        code: 'A',
        title: 'Keberlanjutan',
        totalWeight: 100,
        isPenaltySection: false,
        items: [
          { id: 'A_1a', no: '1a', indikator: 'Indikator Satu', bobot: 50, targetNum: 100, primaryPic: 'BAKT', pics: ['BAKT'], formulaExpr: 'I1/T*100', subrows: [{ key: 'a1_v', label: 'Realisasi' }] },
          { id: 'A_1b', no: '1b', indikator: 'Indikator Dua', bobot: 50, targetNum: 100, primaryPic: 'PPA', pics: ['PPA'], formulaExpr: 'I1/T*100', subrows: [{ key: 'a2_v', label: 'Realisasi' }] },
        ],
      },
    ],
    { period: '2026', actor: adminUser },
  );

  // Unggah 5 bukti untuk BAKT
  for (let i = 1; i <= 5; i += 1) {
    store.addUnitEvidence(form.id, baktUser, {
      indicatorId: 'A_1a',
      kind: 'link',
      label: `eviden-uji-${i}`,
      url: `https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74Doc${i}v26/view`,
    });
  }
  store.submitUnitKpi(form.id, baktUser, { a1_v: '100' }, {});
  const notifsBeforeBulk = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  const bulkRes = store.verifyAllPendingUnitEvidence(form.id, baktUser.email, adminUser);
  assert.equal(bulkRes.verifiedCount, 5);
  const notifsAfterBulk = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  assert.equal(
    notifsAfterBulk.length - notifsBeforeBulk.length,
    1,
    '#4: Verifikasi Semua Bukti atas 5 berkas wajib menghasilkan tepat 1 notifikasi ringkasan ke PIC',
  );
  const summaryNotif = notifsAfterBulk[0];
  assert.match(summaryNotif.title, /5 Dokumen/i);
  assert.equal(summaryNotif.includeSuperadmin, false, '#4: Verifikasi bukti tidak boleh menotifikasi Admin sendiri');
  assert.ok(summaryNotif.readBy.includes('admin@itpln.ac.id'), '#4: Aktor otomatis ditandai sudah membaca aksinya sendiri');

  // #6: Sahkan massal dengan 1 dari 2 PIC Utama harus menampilkan progres jujur 1/2 (50%), bukan 2/2 (100%)
  const bulkVal = store.setRenbangFinalValidation(form.id, true, adminUser, { approveAllSubmitted: true });
  assert.equal(bulkVal.validatedUnits, 1);
  assert.equal(bulkVal.totalUnits, 2);
  assert.equal(bulkVal.progressPercent, 50);
  assert.equal(bulkVal.isValidated100, false);
  assert.equal(bulkVal.renbangValidatedFinal, true);

  // #5: Kunci Final lalu Reset Unit wajib menandai notifikasi LOCKED lama sebagai sudah dibaca
  store.reviewUnitKpi(form.id, baktUser.email, 'LOCKED', 'Kunci final uji', adminUser);
  store.resetUnitKpiByAdmin(form.id, baktUser.email, adminUser);
  const notifsAfterReset = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  const lockNotif = notifsAfterReset.find((n) => n.meta?.status === 'LOCKED');
  assert.ok(lockNotif, 'Notifikasi LOCKED historis ada di log');
  assert.ok(
    lockNotif.readBy.includes('bakt@itpln.ac.id'),
    '#5: Reset unit wajib menandai notifikasi status lama sebagai dibaca agar tidak muncul sebagai banner aktif',
  );

  // #8b: Hapus periode membersihkan form yatim dan listKpiPeriodsWithStatus tidak meregenerasi periode yang sudah dihapus
  memory.set('prp_periods', JSON.stringify([
    { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
  ]));
  const formOld = store.distributeKpiForm(form.sections, { period: '2024', actor: adminUser });
  assert.ok(store.readKpiWorkflow().forms.some((f) => f.id === formOld.id));
  const removed = store.removeKpiFormsForDeletedPeriod('2024', adminUser);
  assert.equal(removed, true);
  assert.equal(store.readKpiWorkflow().forms.some((f) => f.id === formOld.id), false);
  const periodsList = store.listKpiPeriodsWithStatus(store.readKpiWorkflow());
  assert.equal(periodsList.length, 1);
  assert.equal(periodsList[0].id, '2026');
});

test('Regresi Batch 6 (#1 ensureKpiFormForPeriod & listKpiPeriodsWithStatus, #7 dedupeKey resubmit, #12f filter draf yatim, #13 zipArchive PKZIP)', async () => {
  const path = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { buildZipBytes, sanitizeZipEntryPath } = await import(pathToFileURL(path.resolve('src/lib/zipArchive.js')).href);
  memory.clear();

  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp', status: 'Aktif' };
  const baktUser = { email: 'bakt@itpln.ac.id', name: 'BAKT', unit: 'Biro Akuntansi (BAKT)', role: 'kpi_only', status: 'Aktif', picCodes: ['BAKT'] };
  memory.set('prp_users', JSON.stringify([adminUser, baktUser]));

  const baseSections = [
    {
      id: 'sec_a',
      code: 'A',
      title: 'Keberlanjutan',
      totalWeight: 100,
      items: [
        { id: 'A_1a', no: '1a', indikator: 'Pendapatan', bobot: 100, targetNum: 100, primaryPic: 'BAKT', pics: ['BAKT'], calcType: 'single_target', subrows: [{ key: 'a1_v', label: 'Realisasi' }] },
      ],
    },
  ];
  store.distributeKpiForm(baseSections, { period: '2026', actor: adminUser });

  // #1: Aktifkan periode kustom baru "Periode Uji QA Batch 6" -> pastikan listKpiPeriodsWithStatus menempatkannya pertama & ensureKpiFormForPeriod mendistribusikan form aktif
  const qaPeriod = {
    id: 'PER-QA6',
    label: 'Periode Uji QA Batch 6',
    start: '2026-01-01',
    end: '2026-12-31',
    status: 'Active',
    inputOpen: true,
    submissionDeadline: '2026-12-31T23:59:00',
  };
  memory.set('prp_periods', JSON.stringify([
    { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Archived', inputOpen: false },
    qaPeriod,
  ]));
  const provisionedForm = store.ensureKpiFormForPeriod(qaPeriod, adminUser, baseSections);
  assert.ok(provisionedForm, '#1: ensureKpiFormForPeriod wajib menghasilkan form baru untuk PER-QA6');
  assert.equal(provisionedForm.periodId, 'PER-QA6');
  const periodList = store.listKpiPeriodsWithStatus(store.readKpiWorkflow());
  assert.equal(periodList[0].id, 'PER-QA6', '#1: Periode aktif baru wajib menjadi pilihan pertama');
  assert.equal(periodList[0].inputOpen, true, '#1: Periode aktif baru wajib terbuka untuk input PIC');
  const unitForm = store.getUnitKpiForm('bakt@itpln.ac.id', store.readKpiWorkflow(), 'PER-QA6', { fallbackToLatest: false });
  assert.equal(unitForm?.id, provisionedForm.id, '#1: Unit BAKT wajib menemukan form PER-QA6 tanpa fallback ke arsip');

  // #7: Submit pertama & submit ulang menghasilkan dedupeKey unik dan kedua notifikasi tercatat
  store.addUnitEvidence(provisionedForm.id, baktUser, { indicatorId: 'A_1a', kind: 'link', label: 'Bukti 1', url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74B6Doc1v/view' });
  const sub1 = store.submitUnitKpi(provisionedForm.id, baktUser, { a1_v: '80' }, {});
  store.reviewUnitKpi(provisionedForm.id, baktUser.email, 'NEEDS_REVISION', 'Perbaiki nilai', adminUser);
  await new Promise((r) => setTimeout(r, 15));
  const sub2 = store.submitUnitKpi(provisionedForm.id, baktUser, { a1_v: '100' }, {});
  assert.notEqual(sub1.submittedAt, sub2.submittedAt);
  const notifs = JSON.parse(memory.get('prp_notifications_v1') || '[]').filter((n) => n.kind === 'SUBMISSION_STATUS');
  assert.equal(notifs.length, 2, '#7: Kedua notifikasi submit & submit ulang wajib ada');
  assert.notEqual(notifs[0].dedupeKey, notifs[1].dedupeKey, '#7: dedupeKey submit pertama dan ulang wajib berbeda');
  assert.match(notifs[0].title, /Pengajuan KPI Ulang/i);

  // #12f: Draf yatim akun terhapus tidak boleh dihitung dalam board.unitStatuses
  const wfRaw = store.readKpiWorkflow();
  wfRaw.drafts[`${provisionedForm.id}:deleted_qa6@itpln.ac.id`] = {
    formId: provisionedForm.id,
    email: 'deleted_qa6@itpln.ac.id',
    values: { a1_v: '10' },
    updatedAt: new Date().toISOString(),
  };
  memory.set('prp_kpi_distribution_v1', JSON.stringify(wfRaw));
  const board = store.readIntegratedKpiBoard(provisionedForm.id);
  assert.equal(
    board.unitStatuses.some((u) => u.email === 'deleted_qa6@itpln.ac.id'),
    false,
    '#12f: Draf yatim akun terhapus tidak boleh muncul atau terhitung sebagai Draft di Pusat Review',
  );

  // #13: Utilitas zipArchive.js menghasilkan PKZIP valid, aman terhadap zip-slip, dan menduplikasi nama berkas dengan aman
  assert.equal(sanitizeZipEntryPath('../../etc/passwd'), 'etc/passwd');
  const zipBytes = buildZipBytes([
    { name: '2026/BAKT/A_1a_dokumen.pdf', data: new Uint8Array([37, 80, 68, 70]) },
    { name: '2026/BAKT/A_1a_dokumen.pdf', data: new Uint8Array([37, 80, 68, 70, 45]) },
    { name: '2026/MANIFEST_EVIDEN.csv', data: 'No,Nama\r\n1,Dokumen' },
  ]);
  const zipBuf = Buffer.from(zipBytes);
  assert.equal(zipBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');
  assert.ok(zipBuf.includes(Buffer.from('A_1a_dokumen (2).pdf', 'utf8')), '#13: Nama berkas ganda wajib dideduplikasi otomatis');
  assert.ok(zipBuf.includes(Buffer.from('MANIFEST_EVIDEN.csv', 'utf8')));
});

test('Regresi Batch 7 (#1 guard lokal SPI & renbangExplicitlyLocked, #2 verifikasi massal Bagian D BPTI/WBS, #5 reset lokal komprehensif, #6 konsistensi <100% A-D)', async () => {
  memory.clear();
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp', status: 'Aktif' };
  const spiUser = { email: 'spi@itpln.ac.id', name: 'SPI', role: 'spi', status: 'Aktif', picCodes: ['SPI'] };
  const bptiUser = { email: 'bpti@itpln.ac.id', name: 'BPTI', unit: 'BPTI', role: 'kpi_only', status: 'Aktif', picCodes: ['BPTI'] };
  const wbsUser = { email: 'wbs@itpln.ac.id', name: 'WBS', unit: 'WBS', role: 'kpi_only', status: 'Aktif', picCodes: ['WBS'] };
  memory.set('prp_users', JSON.stringify([adminUser, spiUser, bptiUser, wbsUser]));
  memory.set('prp_periods', JSON.stringify([{ id: '2026', label: 'Tahun Akademik 2025/2026', status: 'Active', inputOpen: true }]));

  const sections = [
    {
      id: 'sec_a',
      code: 'A',
      title: 'Keberlanjutan',
      totalWeight: 100,
      isPenaltySection: false,
      items: [
        { id: 'A_1', no: '1', indikator: 'Indikator A.1', bobot: 100, targetNum: 100, primaryPic: 'BPTI', pics: ['BPTI'], calcType: 'single_target', subrows: [{ key: 'a1_v', label: 'Realisasi' }] },
      ],
    },
    {
      id: 'sec_d',
      code: 'D',
      title: 'Kepatuhan (Compliance)',
      totalWeight: -5,
      isPenaltySection: true,
      items: [
        { id: 'D_4', no: '4', indikator: 'Integrasi Siakad & SimKug', bobot: -2.5, targetNum: 100, primaryPic: 'BPTI', pics: ['BPTI'], calcType: 'compliance_integration_pct', subrows: [{ key: 'd_4_val', label: 'Integrasi %' }] },
        { id: 'D_5', no: '5', indikator: 'Tindaklanjut Audit', bobot: -2.5, targetNum: 0, primaryPic: 'WBS', pics: ['WBS'], calcType: 'compliance_audit_ratio', subrows: [{ key: 'd_5_un', label: 'Belum' }, { key: 'd_5_tot', label: 'Total' }] },
      ],
    },
  ];
  const form = store.distributeKpiForm(sections, { period: '2026', actor: adminUser });

  // #2: Verifikasi Semua Bukti pada BPTI (A.1 + D.4) dan WBS (D.5) wajib mengubah status ke VERIFIED, menulis note/reviewedAt/verifiedAt/updatedAt, dan menghapus revisi bukti
  const evA1 = store.addUnitEvidence(form.id, bptiUser, { indicatorId: 'A_1', kind: 'link', label: 'Bukti A.1 BPTI', url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74BptiA1v/view' });
  const evD4 = store.addUnitEvidence(form.id, bptiUser, { indicatorId: 'D_4', kind: 'link', label: 'Bukti D.4 BPTI', url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74BptiD4v/view' });
  const evD5 = store.addUnitEvidence(form.id, wbsUser, { indicatorId: 'D_5', kind: 'link', label: 'Bukti D.5 WBS', url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74WbsD5v1/view' });
  store.submitUnitKpi(form.id, bptiUser, { a1_v: '85', d_4_val: '80' }, {});
  store.submitUnitKpi(form.id, wbsUser, { d_5_un: '1', d_5_tot: '4' }, {});

  store.reviewUnitEvidence(form.id, bptiUser.email, evD4.id, 'NEEDS_REVISION', 'Lampirkan tangkapan layar', adminUser);
  store.submitUnitKpi(form.id, bptiUser, { a1_v: '85', d_4_val: '80' }, {});
  const resBpti = store.verifyAllPendingUnitEvidence(form.id, bptiUser.email, adminUser);
  const resWbs = store.verifyAllPendingUnitEvidence(form.id, wbsUser.email, adminUser);
  assert.equal(resBpti.verifiedCount, 2);
  assert.ok(store.readUnitEvidence(form.id, bptiUser.email).find((e) => e.id === evA1.id)?.status === 'VERIFIED');
  assert.equal(resWbs.verifiedCount, 1);
  const bptiEvAfter = store.readUnitEvidence(form.id, bptiUser.email).find((e) => e.id === evD4.id);
  const wbsEvAfter = store.readUnitEvidence(form.id, wbsUser.email).find((e) => e.id === evD5.id);
  assert.equal(bptiEvAfter?.status, 'VERIFIED', '#2: Bukti D.4 BPTI wajib menjadi VERIFIED');
  assert.ok(bptiEvAfter?.note && bptiEvAfter?.reviewedAt && bptiEvAfter?.verifiedAt && bptiEvAfter?.updatedAt);
  assert.equal(wbsEvAfter?.status, 'VERIFIED', '#2: Bukti D.5 WBS wajib menjadi VERIFIED');
  assert.equal(store.readKpiWorkflow().revisions?.[form.id]?.items?.D_4, undefined, '#2: Revisi kolom bukti D.4 wajib bersih setelah verifikasi massal');

  // Sahkan BPTI (sudah SUBMITTED pasca revisi -> APPROVED) & WBS (APPROVED)
  store.reviewUnitKpi(form.id, bptiUser.email, 'APPROVED', 'Sah', adminUser);
  store.reviewUnitKpi(form.id, wbsUser.email, 'APPROVED', 'Sah', adminUser);

  // #6: Perhitungan indikator <100% menyertakan Bagian A-C (1) + Bagian D penalti (2: D_4=80%, D_5=75%) -> total 3 konsisten
  const boardConfirmed = store.readIntegratedKpiBoard(form.id, store.readKpiWorkflow(), { confirmedOnly: true });
  const computedRows = form.sections.flatMap((sec) => (sec.items || []).map((it) => ({
    isPenaltySection: Boolean(sec.isPenaltySection),
    res: computeKpiItem(it, boardConfirmed.values || {}, Boolean(sec.isPenaltySection), form.sections),
  })));
  const belowAll = computedRows.filter((r) => r.res.ratioPercent !== null && r.res.ratioPercent < 100);
  assert.equal(belowAll.length, 3, '#6: Total indikator <100% mencakup Bagian A-C dan Kepatuhan Bagian D');
  assert.equal(belowAll.filter((r) => !r.isPenaltySection).length, 1);
  assert.equal(belowAll.filter((r) => r.isPenaltySection).length, 2);

  // #1: SPI lokal boleh memeriksa indikator APPROVED, ditolak pada unit LOCKED dan saat renbangExplicitlyLocked=true
  const localSpiOk = store.updateSpiInspectionStatusLocally(form.id, '2026', 'D_4', { verificationStatus: 'SESUAI_BUKTI' }, spiUser);
  assert.equal(localSpiOk.items.D_4.verificationStatus, 'SESUAI_BUKTI');

  store.reviewUnitKpi(form.id, bptiUser.email, 'LOCKED', 'Kunci Final', adminUser);
  assert.throws(
    () => store.updateSpiInspectionStatusLocally(form.id, '2026', 'D_4', { verificationStatus: 'TEMUAN_AUDIT' }, spiUser),
    /dikunci final|LOCKED/i,
    '#1: Guard lokal SPI wajib menolak mutasi pada unit LOCKED',
  );

  // Batal sahkan rekapitulasi periode -> papan confirmedOnly SPI wajib kosong!
  store.setRenbangFinalValidation(form.id, false, adminUser);
  const boardAfterUnlock = store.readIntegratedKpiBoard(form.id, store.readKpiWorkflow(), { confirmedOnly: true });
  assert.equal(Object.keys(boardAfterUnlock.values || {}).length, 0, '#1: readIntegratedKpiBoard confirmedOnly wajib kosong saat renbangExplicitlyLocked=true');

  // #5: resetAllFormKpiData membersihkan flags renbang + SPI audit lokal
  store.resetAllFormKpiData(form.id, adminUser);
  const wfClean = store.readKpiWorkflow();
  const formClean = wfClean.forms.find((f) => f.id === form.id);
  assert.equal(formClean.renbangValidatedFinal, false);
  assert.equal(formClean.renbangExplicitlyLocked, false);
  assert.equal(Object.keys(wfClean.submissions || {}).length, 0);
  assert.equal(Object.keys(store.readSpiAuditForForm(form.id, wfClean)?.items || {}).length, 0, '#5: Cache SPI lokal wajib ikut bersih saat reset periode');
});

test('Regresi Batch 8 (#4 U2 progressPercent=0 saat rekap dikunci & SPI self-sub, #10 pisah Draft vs Perlu Revisi, #11e removeKpiFormsForDeletedPeriod multi-token, #12 lockedAt)', async () => {
  memory.clear();
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp', status: 'Aktif' };
  const baktUser = { email: 'bakt@itpln.ac.id', name: 'BAKT', unit: 'BAKT', role: 'kpi_only', status: 'Aktif', picCodes: ['BAKT'] };
  const bkuUser = { email: 'bku@itpln.ac.id', name: 'BKU', unit: 'BKU', role: 'kpi_only', status: 'Aktif', picCodes: ['BKU'] };
  const spiUser = { email: 'spi@itpln.ac.id', name: 'SPI', unit: 'SPI', role: 'spi', status: 'Aktif', picCodes: ['SPI'] };
  memory.set('prp_users', JSON.stringify([adminUser, baktUser, bkuUser, spiUser]));
  memory.set('prp_periods', JSON.stringify([{ id: '2026', label: 'Tahun Akademik 2025/2026', status: 'Active', inputOpen: true }]));

  const form = store.ensureDefaultKpiDistribution(KPI_SECTIONS_CONFIG, '2026', { silent: true });

  // #10: Unit DRAFT (bku) vs unit NEEDS_REVISION (bakt) harus dihitung terpisah
  const bkuFirstSubKey = store.getEditableItemsForUser(form, bkuUser)?.[0]?.item?.subrows?.[0]?.key || 'a_4_num';
  store.saveUnitKpiDraft(form.id, bkuUser, { values: { [bkuFirstSubKey]: '80' } });
  const baktItems = store.getEditableItemsForUser(form, baktUser);
  const baktVals = {};
  baktItems.forEach(({ item }) => {
    (item.subrows || []).forEach((sr) => {
      baktVals[sr.key] = sr.isTextInput ? '2026-11-28' : '100';
    });
    store.addUnitEvidence(form.id, baktUser, {
      indicatorId: item.id,
      kind: 'link',
      label: `Bukti ${item.id}`,
      url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74B8Bakt1/view',
    });
  });
  store.submitUnitKpi(form.id, baktUser, baktVals);
  store.reviewUnitKpi(form.id, baktUser.email, 'NEEDS_REVISION', 'Lengkapi lampiran', adminUser);

  const valMixed = store.evaluateRenbangValidationStatus(form.id);
  assert.equal(valMixed.draftUnits, 1, '#10: draftUnits hanya menghitung unit berstatus DRAFT');
  assert.equal(valMixed.revisionUnits, 1, '#10: revisionUnits menghitung unit berstatus NEEDS_REVISION secara terpisah');

  // #12: Kirim ulang BAKT, sahkan, lalu Kunci Final -> lockedAt tercatat dan terhapus saat Batal Sahkan
  store.submitUnitKpi(form.id, baktUser, baktVals);
  store.verifyAllPendingUnitEvidence(form.id, baktUser.email, adminUser);
  store.reviewUnitKpi(form.id, baktUser.email, 'APPROVED', 'Sah', adminUser);
  const afterApproved = store.readUnitSubmission(form.id, baktUser.email);
  assert.equal(afterApproved.lockedAt, null, '#12: APPROVED belum mengisi lockedAt');

  const lockedRec = store.reviewUnitKpi(form.id, baktUser.email, 'LOCKED', 'Kunci Final Batch 8', adminUser);
  assert.ok(lockedRec.lockedAt, '#12: LOCKED wajib mencatat stempel waktu lockedAt');
  assert.equal(lockedRec.lockedAt, lockedRec.reviewedAt);

  // #4 U2: Batal Sahkan Rekapitulasi Periode -> progressPercent wajib 0 (tidak 99% dan tidak 5% pada sisi SPI)
  store.setRenbangFinalValidation(form.id, false, adminUser);
  const valAfterPeriodUnlock = store.evaluateRenbangValidationStatus(form.id);
  assert.equal(valAfterPeriodUnlock.renbangExplicitlyLocked, true);
  assert.equal(valAfterPeriodUnlock.progressPercent, 0, '#4 U2: progressPercent wajib 0 saat renbangExplicitlyLocked=true');
  assert.equal(valAfterPeriodUnlock.spiValidatedUnits, 0, '#4 U2: spiValidatedUnits wajib 0 saat renbangExplicitlyLocked=true');

  // Simulasi state sisi SPI yang hanya menyimpan submission miliknya sendiri + serverSummary saat rekap dikunci
  const spiScopedState = {
    ...store.readKpiWorkflow(),
    forms: store.readKpiWorkflow().forms.map((f) => (
      f.id === form.id
        ? {
            ...f,
            renbangExplicitlyLocked: true,
            renbangValidationSummary: {
              totalUnits: 17,
              validatedUnits: 17,
              spiValidatedUnits: 0,
              progressPercent: 0,
              isValidated100: false,
              renbangExplicitlyLocked: true,
            },
          }
        : f
    )),
    submissions: {
      [`${form.id}:${spiUser.email}`]: { status: 'APPROVED', values: { d_6_spi_val: '100' } },
    },
  };
  const spiEval = store.evaluateRenbangValidationStatus(form.id, spiScopedState);
  assert.equal(spiEval.totalUnits, 17);
  assert.equal(spiEval.spiValidatedUnits, 0, '#4 U2: SPI tidak boleh menghitung self-submission menjadi 1/17 (5%)');
  assert.equal(spiEval.progressPercent, 0);

  // Batal sahkan unit LOCKED -> lockedAt dibersihkan menjadi null
  const unapprovedRec = store.unapproveUnitKpi(form.id, baktUser.email, 'Buka kembali untuk perbaikan', adminUser);
  assert.equal(unapprovedRec.lockedAt, null, '#12: unapproveUnitKpi wajib membersihkan lockedAt');

  // #11e: removeKpiFormsForDeletedPeriod mendukung pencocokan multi-token [id, label]
  const customForm = store.ensureKpiFormForPeriod(
    { id: 'PER-DEL-TEST', label: 'Periode Uji Hapus', start: '2026-01-01', end: '2026-12-31', status: 'Active', inputOpen: true },
    adminUser,
    KPI_SECTIONS_CONFIG,
  );
  assert.ok(store.readKpiWorkflow().forms.some((f) => f.id === customForm.id));
  const removed = store.removeKpiFormsForDeletedPeriod(['PER-DEL-TEST', 'Label Sudah Diubah'], adminUser);
  assert.equal(removed, true, '#11e: removeKpiFormsForDeletedPeriod harus cocok lewat periodId meski label berubah');
  assert.equal(store.readKpiWorkflow().forms.some((f) => f.id === customForm.id), false);
  assert.ok(memory.size > 0);
});

test('Persyaratan #3 & #6: Formula Engine (AVERAGE/COUNT/AND/OR/IFERROR/Unicode), Merge & Unmerge Multi-Kolom, serta Isolasi Tabel Dinamis Multi-Periode (2026 vs 2027)', async () => {
  const { evaluateKpiFormula } = await import('../src/features/kpi/formulaEngine.js');
  const { normalizeKpiTableConfig, normalizeKpiSections, DEFAULT_KPI_COLUMN_HEADERS } = await import(schemaUrl);

  // 1. Uji Formula Engine: AVERAGE, COUNT, AND, OR, IFERROR, operator Unicode (≤ ≥ ≠ −)
  const cells = { E3: 80, E4: 90, E5: 100, G3: 90 };
  assert.equal(evaluateKpiFormula('AVERAGE(E3:E5)', { cells }).value, 90);
  assert.equal(evaluateKpiFormula('COUNT(E3:E5)', { cells }).value, 3);
  assert.equal(evaluateKpiFormula('IF(AND(E3≥80; E4≤95); 100; 0)', { cells }).value, 100);
  assert.equal(evaluateKpiFormula('IF(OR(E3≠80; E5≥100); 75; 0)', { cells }).value, 75);
  assert.equal(evaluateKpiFormula('IFERROR(E3/0; 12)', { cells }).value, 12);
  assert.equal(evaluateKpiFormula('100 − 25', { cells }).value, 75);

  // 2. Uji normalizeKpiTableConfig (judul kolom fleksibel tetap menjaga struktur A..K)
  const customCfg = normalizeKpiTableConfig({
    columnHeaders: { B: 'Sasaran Strategis 2027', K: 'Nilai Akhir' },
  });
  assert.equal(customCfg.columnHeaders.B, 'Sasaran Strategis 2027');
  assert.equal(customCfg.columnHeaders.K, 'Nilai Akhir');
  assert.equal(customCfg.columnHeaders.A, DEFAULT_KPI_COLUMN_HEADERS.A);
  assert.equal(customCfg.columnHeaders.I, DEFAULT_KPI_COLUMN_HEADERS.I);

  // 3. Uji Merge Cell & Batal Merge Cell multi-kolom (A, B, C, F, G)
  const sampleSections = [
    {
      code: 'A',
      title: 'Perspektif Uji Dinamis',
      totalWeight: 20,
      isPenaltySection: false,
      items: [
        {
          id: 'UJI_1',
          no: '1a',
          indikator: 'Indikator Induk',
          pics: ['BAKT'],
          bobot: 10,
          targetNum: 100,
          satuan: '%',
          calcType: 'direct_ratio',
          subrows: [{ key: 'uji_1_v1', label: 'Realisasi 1' }],
        },
        {
          id: 'UJI_2',
          no: '1b',
          indikator: 'Indikator Induk',
          pics: ['BAKT'],
          bobot: 10,
          targetNum: 100,
          satuan: '%',
          calcType: 'direct_ratio',
          mergedUpCols: ['A', 'B', 'C', 'F', 'G'],
          subrows: [{ key: 'uji_2_v1', label: 'Realisasi 2' }, { key: 'uji_2_v2', label: 'Total 2', isDenominator: true }],
        },
      ],
    },
  ];
  const mergedNorm = normalizeKpiSections(sampleSections);
  const firstItem = mergedNorm[0].items[0];
  const secondItem = mergedNorm[0].items[1];
  assert.equal(firstItem.colRowSpans.A, 3, 'Span kolom A harus mencakup item 1 (1 subrow) + item 2 (2 subrow) = 3');
  assert.equal(firstItem.colRowSpans.B, 3);
  assert.equal(firstItem.colRowSpans.C, 3);
  assert.equal(firstItem.colRowSpans.F, 3);
  assert.equal(firstItem.colRowSpans.G, 3);
  assert.equal(secondItem.hideExcelNo, true);
  assert.equal(secondItem.hideIndikatorCell, true);
  assert.ok(secondItem.mergedUpCols.includes('C'));

  // Batal Merge Cell (Unmerge) -> span kembali ke jumlah subrow masing-masing
  const unmergedInput = mergedNorm.map((sec) => ({
    ...sec,
    items: sec.items.map((it) => ({ ...it, hideExcelNo: false, hideIndikatorCell: false, mergedUpCols: [] })),
  }));
  const unmergedNorm = normalizeKpiSections(unmergedInput);
  assert.equal(unmergedNorm[0].items[0].colRowSpans.A, 1);
  assert.equal(unmergedNorm[0].items[0].colRowSpans.C, 1);
  assert.equal(unmergedNorm[0].items[1].hideExcelNo, false);
  assert.deepEqual(unmergedNorm[0].items[1].mergedUpCols, []);

  // 4. Uji Isolasi Multi-Periode (2026 vs 2027) tanpa merusak data 2026
  memory.clear();
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin KPI', role: 'superadmin_prp', status: 'Aktif' };
  const baktUser = { email: 'bakt@itpln.ac.id', name: 'Biro Akuntansi', unit: 'BAKT', role: 'kpi_only', status: 'Aktif', picCodes: ['BAKT'] };
  const form2026 = store.syncPeriodMasterTable(sampleSections, {
    period: '2026',
    periodId: 'PER-2026',
    periodLabel: 'Periode Evaluasi KPI 2026',
    actor: adminUser,
    openPeriod: true,
    tableConfig: { columnHeaders: { B: 'Indikator 2026' } },
  });
  // 5. Uji addUnitEvidence menolak file > 2 MB secara eksplisit sebelum submit mengunci bukti
  assert.throws(
    () => store.addUnitEvidence(form2026.id, baktUser, {
      indicatorId: 'UJI_1',
      kind: 'file',
      label: 'Berkas Terlalu Besar',
      fileName: 'terlalu-besar.pdf',
      mimeType: 'application/pdf',
      fileSize: 2 * 1024 * 1024 + 512,
      dataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
    }),
    /kapasitas maksimal 2 MB/i,
  );

  store.addUnitEvidence(form2026.id, baktUser, {
    indicatorId: 'UJI_1',
    kind: 'link',
    label: 'Dokumen Uji 1',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74UjiDoc1/view',
  });
  store.addUnitEvidence(form2026.id, baktUser, {
    indicatorId: 'UJI_2',
    kind: 'link',
    label: 'Dokumen Uji 2',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74UjiDoc2/view',
  });
  store.submitUnitKpi(form2026.id, baktUser, { uji_1_v1: '95', uji_2_v1: '80', uji_2_v2: '100' });

  // syncActiveKpiFormSections untuk 2027 sebelum form 2027 dibuat TIDAK boleh menimpa 2026
  const prematureSync = store.syncActiveKpiFormSections(unmergedNorm, {
    period: '2027',
    actor: adminUser.email,
    tableConfig: customCfg,
  });
  assert.equal(prematureSync, null, 'Sync untuk periode 2027 yang belum dibuat tidak boleh menimpa form 2026');
  assert.equal(store.getFormForPeriod('2026')?.tableConfig?.columnHeaders?.B, 'Indikator 2026');

  // Buat periode 2027 dengan struktur & header berbeda; data & kiriman 2026 wajib utuh 100%
  const sections2027 = [
    ...unmergedNorm,
    {
      code: 'B',
      title: 'Perspektif Khusus 2027',
      totalWeight: 80,
      isPenaltySection: false,
      items: [
        {
          id: 'B2027_1',
          no: '1',
          indikator: 'Indikator Baru Tahun 2027',
          pics: ['BAKT'],
          bobot: 80,
          targetNum: 100,
          satuan: '%',
          calcType: 'direct_ratio',
          subrows: [{ key: 'b2027_1_v1', label: 'Capaian 2027' }],
        },
      ],
    },
  ];
  const form2027 = store.syncPeriodMasterTable(sections2027, {
    period: '2027',
    periodId: 'PER-2027',
    periodLabel: 'Periode Evaluasi KPI 2027',
    actor: adminUser,
    openPeriod: false,
    lockPreviousPeriods: false,
    tableConfig: customCfg,
  });
  assert.ok(form2027 && form2027.id !== form2026.id);
  const reloaded2026 = store.getFormForPeriod('2026');
  const reloaded2027 = store.getFormForPeriod('2027');
  assert.equal(reloaded2026.sections.length, 1, 'Struktur tabel 2026 wajib tetap 1 perspektif');
  assert.equal(reloaded2026.tableConfig.columnHeaders.B, 'Indikator 2026', 'Header 2026 tidak boleh berubah');
  assert.equal(store.readUnitSubmission(form2026.id, baktUser.email)?.values?.uji_1_v1, '95', 'Kiriman BAKT 2026 wajib tetap utuh');
  assert.equal(reloaded2027.sections.length, 2, 'Struktur tabel 2027 memiliki 2 perspektif dinamis');
  assert.equal(reloaded2027.tableConfig.columnHeaders.B, 'Sasaran Strategis 2027');

  // 6. Uji Reset Tabel (Kosongkan) menyisakan kerangka 11 kolom baku A..K + 1 perspektif awal, dan Balikkan Struktur Default memulihkan 30 indikator resmi
  const { buildBlankKpiTableStructure, KPI_COLUMN_LETTERS } = await import(schemaUrl);
  const blankReset = buildBlankKpiTableStructure();
  assert.equal(blankReset.sections.length, 1, 'Reset tabel harus menyisakan tepat 1 perspektif awal siap isi');
  assert.equal(blankReset.sections[0].code, 'A');
  assert.equal(blankReset.sections[0].totalWeight, 0);
  assert.equal(blankReset.sections[0].items.length, 1);
  assert.equal(blankReset.sections[0].items[0].bobot, 0);
  assert.deepEqual(blankReset.sections[0].items[0].mergedUpCols, []);
  for (const col of KPI_COLUMN_LETTERS) {
    assert.equal(blankReset.tableConfig.columnHeaders[col], DEFAULT_KPI_COLUMN_HEADERS[col], `Kolom baku ${col} wajib tetap disisakan`);
  }
  const restoredDefaults = normalizeKpiSections(KPI_SECTIONS_CONFIG);
  assert.equal(restoredDefaults.length, 4, 'Balikkan Struktur Default mengembalikan 4 perspektif resmi (A-D)');
  assert.equal(restoredDefaults.reduce((sum, s) => sum + s.items.length, 0), 30, 'Balikkan Struktur Default mengembalikan 30 indikator resmi ITPLN');

  // 7. Uji formatPeriodDisplayName tidak pernah menampilkan kode internal PER-... apabila label tersedia
  assert.equal(
    store.formatPeriodDisplayName({ id: 'PER-MXH8RFOV', year: 'PER-MXH8RFOV', label: 'TEST BARU', start: '2027-01-01', end: '2027-12-31' }),
    'TEST BARU',
    'Nama periode custom wajib tampil sebagai "TEST BARU" tanpa prefix ID internal PER-MXH8RFOV',
  );
  assert.equal(
    store.formatPeriodDisplayName({ id: '2026', year: '2026', label: 'Tahun Akademik 2025/2026' }),
    'Tahun Akademik 2025/2026',
  );
  assert.equal(
    store.formatPeriodDisplayName({ id: 'PER-MXH8RFOV', year: 'PER-MXH8RFOV', start: '2027-01-01', end: '2027-12-31' }),
    'Periode 2027',
    'Jika label kosong, fallback memakai tahun kalender, bukan kode acak PER-MXH8RFOV',
  );
});

test('Regresi Batch 11 (#5 Draft periode baru, #2 distribusi aktivasi prp_periods, #8 renumber sisip baris tengah 1-2-3 + remap rumus)', () => {
  // 1. #8: Penomoran sisip baris tengah wajib 1, 2, 3 (bukan 1, 3, 2) dan menjaga kelompok sub-indikator 1a, 1b
  const beforeInsert = [
    {
      code: 'A',
      title: 'Perspektif Utama',
      totalWeight: 100,
      isPenaltySection: false,
      items: [
        { id: 'A_1', no: '1', excelNo: '1', indikator: 'Indikator Pertama', pics: ['BAKT'], bobot: 40, targetNum: 100, calcType: 'single_target', subrows: [{ key: 's1', label: 'V1' }] },
        { id: 'A_2', no: '2', excelNo: '2', indikator: 'Indikator Kedua', pics: ['BAKT'], bobot: 60, targetNum: 100, calcType: 'custom', formulaExpr: 'E4/G4*100', subrows: [{ key: 's2', label: 'V2' }] },
      ],
    },
  ];
  const insertedRaw = [
    beforeInsert[0].items[0],
    { id: 'A_mid', no: '3', excelNo: '3', indikator: 'Indikator Sisipan Tengah', pics: ['BAKT'], bobot: 0, targetNum: 100, calcType: 'single_target', subrows: [{ key: 'smid', label: 'VMid' }] },
    beforeInsert[0].items[1],
  ];
  const renumbered = renumberSectionItems(insertedRaw);
  assert.deepEqual(renumbered.map((it) => it.no), ['1', '2', '3'], 'Penomoran hasil sisip tengah wajib berurutan 1, 2, 3');
  assert.deepEqual(renumbered.map((it) => it.excelNo), ['1', '2', '3']);

  const afterRemap = remapFormulasOnStructureChange(beforeInsert, [{ ...beforeInsert[0], items: renumbered }]);
  assert.equal(afterRemap[0].items[2].formulaExpr, 'E5/G5*100', 'Koordinat rumus baris yang bergeser ke bawah wajib ikut berpindah dari E4/G4 ke E5/G5');

  // Sub-indikator 1a, 1b tetap satu grup ketika baris baru disisipkan di atasnya
  const withSubGroups = renumberSectionItems([
    { id: 'x0', no: '9', excelNo: '9' },
    { id: 'x1a', no: '1a', excelNo: '1a' },
    { id: 'x1b', no: '1b', excelNo: '1b' },
    { id: 'x2', no: '2', excelNo: '2' },
  ]);
  assert.deepEqual(withSubGroups.map((it) => it.no), ['1', '2a', '2b', '3']);

  // 2. #5 + #2: Periode baru dari Desainer dengan openPeriod=false wajib berstatus Draft (bukan Archived)
  //    dan ketika didistribusikan (Buka & Kirim) otomatis beralih menjadi Active + mengarsipkan periode aktif lama.
  memory.clear();
  memory.set('prp_periods', JSON.stringify([
    { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
  ]));
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp', status: 'Aktif' };
  const adminEvents = [];
  const onAdminEvt = (evt) => adminEvents.push(evt.detail || {});
  window.addEventListener('prp-admin-updated', onAdminEvt);
  try {
    const simpleSections = [
      {
        code: 'A',
        title: 'Perspektif QA11',
        totalWeight: 100,
        isPenaltySection: false,
        items: [
          { id: 'QA11_1', no: '1', indikator: 'Indikator QA11', pics: ['BAKT'], bobot: 100, targetNum: 100, satuan: '%', calcType: 'single_target', subrows: [{ key: 'qa11_s1', label: 'Realisasi' }] },
        ],
      },
    ];
    store.syncPeriodMasterTable(simpleSections, {
      period: '2027',
      periodId: 'QA11-2027',
      periodLabel: 'Periode Uji QA11',
      actor: adminUser,
      openPeriod: false,
      lockPreviousPeriods: false,
    });
    const periodsAfterDraft = JSON.parse(memory.get('prp_periods') || '[]');
    const qaDraft = periodsAfterDraft.find((p) => p.id === 'QA11-2027');
    assert.ok(qaDraft, 'Periode baru wajib tersimpan di prp_periods');
    assert.equal(qaDraft.status, 'Draft', 'Periode buatan Desainer tanpa Buka Langsung wajib mulai sebagai Draft, bukan Archived');
    assert.equal(qaDraft.inputOpen, false);
    assert.ok(
      adminEvents.some((d) => d.localOnly === false && Array.isArray(d.keys) && d.keys.includes('prp_periods')),
      'syncPeriodMasterTable wajib memicu dorongan prp_periods (bukan localOnly)',
    );

    const listedPeriods = store.listKpiPeriodsWithStatus();
    assert.ok(listedPeriods.some((p) => p.id === 'QA11-2027' && p.status === 'Draft'), 'Periode Draft wajib tampil di daftar periode Desainer');

    // Sekarang klik Buka & Kirim (distributeKpiForm dengan syncPeriodRegistry: true) -> QA11 menjadi Active, 2026 menjadi Archived
    adminEvents.length = 0;
    store.distributeKpiForm(simpleSections, {
      period: '2027',
      periodId: 'QA11-2027',
      periodLabel: 'Periode Uji QA11',
      actor: adminUser,
      syncPeriodRegistry: true,
      lockPreviousPeriods: true,
    });
    const periodsAfterDist = JSON.parse(memory.get('prp_periods') || '[]');
    assert.equal(periodsAfterDist.find((p) => p.id === 'QA11-2027')?.status, 'Active', 'Buka & Kirim wajib mengaktifkan periode Draft yang sudah ada');
    assert.equal(periodsAfterDist.find((p) => p.id === 'QA11-2027')?.inputOpen, true);
    assert.equal(periodsAfterDist.find((p) => p.id === '2026')?.status, 'Archived', 'Periode aktif sebelumnya wajib diarsipkan');
    assert.ok(
      adminEvents.some((d) => d.localOnly === false && Array.isArray(d.keys) && d.keys.includes('prp_periods')),
      'distributeKpiForm wajib memicu sinkronisasi prp_periods ke server',
    );
  } finally {
    window.removeEventListener('prp-admin-updated', onAdminEvt);
  }
});

test('Regresi Batch 12 (#2 bebas periodsList crash di SPIAuditWorkspace & #5 periode blank mulai 1 indikator kosong)', async () => {
  const spiSrc = await readFile(new URL('../src/features/kpi/components/SPIAuditWorkspace.jsx', import.meta.url), 'utf8');
  assert.equal(/\bperiodsList\b/.test(spiSrc), false, 'SPIAuditWorkspace.jsx tidak boleh merujuk variabel tak terdefinisi periodsList');

  memory.clear();
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp', status: 'Aktif' };
  const blankForm = store.ensureKpiFormForPeriod(
    {
      id: 'PER-BLANK-2027',
      label: 'Periode Blank 2027',
      start: '2027-01-01',
      end: '2027-12-31',
      status: 'Active',
      inputOpen: true,
      tableTemplate: 'blank',
    },
    adminUser,
    KPI_SECTIONS_CONFIG,
    { useBlankTemplate: true },
  );
  assert.ok(blankForm, 'ensureKpiFormForPeriod wajib menghasilkan form baru untuk periode blank');
  const totalItems = (blankForm.sections || []).reduce((acc, s) => acc + (s.items || []).length, 0);
  assert.equal(totalItems, 1, 'Periode baru dengan tableTemplate=blank wajib mulai dengan 1 indikator kosong (bukan mewarisi 30 indikator)');
});

test('Regresi Batch 13 (#2 merge horizontal + validasi blok A-C/F-K, #5d catatan persetujuan tidak mendaur ulang teks revisi)', async () => {
  const {
    getHorizontalMergeBlockForCols,
    normalizeItemHorizontalMerges,
    normalizeKpiSections,
    computeKpiItem,
  } = await import(schemaUrl);

  // 1. Validasi blok merge horizontal (A-C dan F-K valid; menyeberang D/E ditolak)
  const blockAB = getHorizontalMergeBlockForCols(['A', 'B']);
  assert.ok(blockAB);
  assert.equal(blockAB.startCol, 'A');
  assert.equal(blockAB.endCol, 'B');
  const blockFGH = getHorizontalMergeBlockForCols(['F', 'H']);
  assert.ok(blockFGH);
  assert.deepEqual(blockFGH.cols, ['F', 'G', 'H']);
  assert.equal(getHorizontalMergeBlockForCols(['C', 'D']), null, 'Merge horizontal menyentuh kolom D wajib ditolak');
  assert.equal(getHorizontalMergeBlockForCols(['D', 'E']), null, 'Merge horizontal kolom D:E wajib ditolak');
  assert.equal(getHorizontalMergeBlockForCols(['C', 'F']), null, 'Merge horizontal menyeberang D dan E wajib ditolak');

  const normMerges = normalizeItemHorizontalMerges([
    { startCol: 'A', endCol: 'B' },
    { startCol: 'B', endCol: 'C' }, // tumpang tindih dengan A:B, wajib diabaikan
    { startCol: 'G', endCol: 'H' },
    { startCol: 'D', endCol: 'E' }, // tidak valid
  ]);
  assert.deepEqual(normMerges, [
    { startCol: 'A', endCol: 'B' },
    { startCol: 'G', endCol: 'H' },
  ]);

  const sections = normalizeKpiSections([
    {
      code: 'A',
      title: 'Perspektif Merge Horizontal',
      totalWeight: 100,
      items: [
        {
          id: 'MH_1',
          no: '1',
          indikator: 'Indikator Satu',
          primaryPic: 'PPA',
          bobot: 60,
          targetNum: 100,
          satuan: '%',
          calcType: 'single_target',
          horizontalMerges: [{ startCol: 'A', endCol: 'B' }, { startCol: 'G', endCol: 'H' }],
          subrows: [{ key: 'mh_in_1', label: 'Realisasi 1' }],
        },
        {
          id: 'MH_2',
          no: '2',
          indikator: 'Indikator Dua',
          primaryPic: 'PPA',
          bobot: 40,
          targetNum: 50,
          satuan: '%',
          calcType: 'single_target',
          mergedUpCols: ['A', 'B'],
          subrows: [{ key: 'mh_in_2', label: 'Realisasi 2' }],
        },
      ],
    },
  ]);

  const item1 = sections[0].items[0];
  const item2 = sections[0].items[1];
  assert.equal(item1.colSpans.A, 2, 'Kolom A wajib memiliki colSpan=2 untuk merge A:B');
  assert.equal(item1.colSpans.B, 0, 'Kolom B terserap ke A wajib memiliki colSpan=0');
  assert.equal(item1.colRowSpans.A, 2, 'Merge 2D (A:B x 2 baris) wajib menjaga rowSpan=2 pada kolom A');
  assert.equal(item1.colSpans.G, 2, 'Kolom G wajib memiliki colSpan=2 untuk merge G:H');
  assert.equal(item1.colSpans.H, 0, 'Kolom H terserap ke G wajib memiliki colSpan=0');
  assert.equal(item2.colRowSpans.A, 0);
  assert.equal(item2.colRowSpans.B, 0);

  // Perhitungan rumus tetap 100% akurat saat merge horizontal & 2D aktif
  const res1 = computeKpiItem(item1, { mh_in_1: '80', mh_in_2: '50' }, false, sections);
  const res2 = computeKpiItem(item2, { mh_in_1: '80', mh_in_2: '50' }, false, sections);
  assert.equal(res1.ratioPercent, 80);
  assert.equal(res1.weightedScore, 48);
  assert.equal(res2.ratioPercent, 100);
  assert.equal(res2.weightedScore, 40);

  // 2. reviewUnitKpi saat APPROVED tidak mendaur ulang catatan revisi lama
  memory.clear();
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp', status: 'Aktif' };
  const ppaUser = { email: 'ppa@itpln.ac.id', name: 'PPA', unit: 'PPA', role: 'kpi_only', status: 'Aktif', picCodes: ['PPA'] };
  localStorage.setItem('prp_users', JSON.stringify([adminUser, ppaUser]));
  const form = store.distributeKpiForm(sections, { period: '2026', actor: adminUser });
  const ev1 = store.addUnitEvidence(form.id, ppaUser, { indicatorId: 'MH_1', kind: 'link', label: 'Bukti 1', url: 'https://itpln.ac.id/1' });
  const ev2 = store.addUnitEvidence(form.id, ppaUser, { indicatorId: 'MH_2', kind: 'link', label: 'Bukti 2', url: 'https://itpln.ac.id/2' });
  store.submitUnitKpi(form.id, ppaUser, { mh_in_1: '80', mh_in_2: '50' });
  store.reviewUnitKpi(form.id, ppaUser.email, 'NEEDS_REVISION', 'Tolong perbaiki nilai A.1 dari 80 ke 90', adminUser);
  store.submitUnitKpi(form.id, ppaUser, { mh_in_1: '90', mh_in_2: '50' });
  store.reviewUnitEvidence(form.id, ppaUser.email, ev1.id, 'VERIFIED', 'Valid', adminUser);
  store.reviewUnitEvidence(form.id, ppaUser.email, ev2.id, 'VERIFIED', 'Valid', adminUser);

  // Simulasikan catatan revisi lama terbawa tanpa sengaja ke parameter note saat menyetujui
  store.reviewUnitKpi(form.id, ppaUser.email, 'APPROVED', 'Tolong perbaiki nilai A.1 dari 80 ke 90', adminUser);
  const approvedSub = store.readUnitSubmission(form.id, ppaUser.email);
  assert.equal(approvedSub.status, 'APPROVED');
  assert.equal(approvedSub.revisionNote, '', 'revisionNote wajib kosong setelah APPROVED');
  assert.equal(approvedSub.approvalNote, 'Disahkan dan terverifikasi oleh Admin', 'Catatan persetujuan tidak boleh mendaur ulang teks revisi lama');
  const latestHist = approvedSub.history[approvedSub.history.length - 1];
  assert.equal(latestHist.note, 'Disahkan dan terverifikasi oleh Admin');
});

test('Regresi Batch 14 (#4b nama periode pada banner distribusi & #4d konsolidasi notifikasi verifikasi+persetujuan)', () => {
  memory.clear();
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp', status: 'Aktif' };
  const ppaUser = { email: 'ppa@itpln.ac.id', name: 'PPA', unit: 'PPA', role: 'kpi_only', status: 'Aktif', picCodes: ['PPA'] };
  localStorage.setItem('prp_users', JSON.stringify([adminUser, ppaUser]));

  const sections = [
    {
      code: 'A',
      title: 'Perspektif QA14',
      totalWeight: 100,
      items: [
        {
          id: 'Q14_1',
          no: '1',
          indikator: 'Indikator QA14',
          primaryPic: 'PPA',
          bobot: 100,
          targetNum: 100,
          satuan: '%',
          calcType: 'single_target',
          subrows: [{ key: 'q14_in_1', label: 'Realisasi' }],
        },
      ],
    },
  ];

  // #4b: Distribusi memakai periodId kode internal PER-QA14 harus menampilkan nama periode manusiawi pada judul & pesan
  const form = store.distributeKpiForm(sections, {
    period: 'PER-QA14',
    periodId: 'PER-QA14',
    periodLabel: 'Periode Uji QA14',
    actor: adminUser,
  });
  const notifsAfterDist = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  const distNotif = notifsAfterDist.find((n) => n.kind === 'STRUCTURE_SYNC');
  assert.ok(distNotif, 'Notifikasi distribusi wajib dibuat');
  assert.ok(distNotif.title.includes('Periode Uji QA14'), `Judul notifikasi distribusi wajib menyebut nama periode, aktual: ${distNotif.title}`);
  assert.equal(distNotif.title.includes('PER-QA14'), false, 'Judul notifikasi distribusi tidak boleh menampilkan kode mentah PER-QA14');
  assert.equal(distNotif.message.includes('PER-QA14'), false, 'Pesan notifikasi distribusi tidak boleh menampilkan kode mentah PER-QA14');

  // #4d: Verifikasi Semua Bukti diikuti Setujui hanya menghasilkan 1 notifikasi belum dibaca untuk PIC (bukan dobel +2)
  memory.set('prp_notifications_v1', '[]');
  store.addUnitEvidence(form.id, ppaUser, { indicatorId: 'Q14_1', kind: 'link', label: 'Eviden QA14', url: 'https://itpln.ac.id/qa14' });
  store.submitUnitKpi(form.id, ppaUser, { q14_in_1: '90' });
  store.verifyAllPendingUnitEvidence(form.id, ppaUser.email, adminUser);

  const notifsAfterVerify = JSON.parse(memory.get('prp_notifications_v1') || '[]')
    .filter((n) => Array.isArray(n.targetEmails) && n.targetEmails.includes(ppaUser.email));
  assert.equal(notifsAfterVerify.length, 1, 'Verifikasi massal mandiri wajib mengirim tepat 1 notifikasi ringkas ke PIC');

  store.reviewUnitKpi(form.id, ppaUser.email, 'APPROVED', '', adminUser);
  const notifsForPicAfterApprove = JSON.parse(memory.get('prp_notifications_v1') || '[]')
    .filter((n) => Array.isArray(n.targetEmails) && n.targetEmails.includes(ppaUser.email));
  assert.equal(
    notifsForPicAfterApprove.length,
    1,
    'Persetujuan setelah Verifikasi Semua Bukti wajib mengonsolidasikan notifikasi PIC menjadi tepat 1 (bukan dobel +2)',
  );
  assert.ok(notifsForPicAfterApprove[0].title.includes('Disahkan Admin'));
});

test('Regresi Batch 15 (#2 clearUnitKpiDraft, #4a tableTemplate, #4b remapDuplicatedFormulaExpr, #6 COPIC_ONLY, #11 dedupe sync, #12 Drive ID validation)', async () => {
  memory.clear();
  const { verifyEvidenceLinkLocally } = await import(reportClientUrl);
  const adminUser = { email: 'admin@itpln.ac.id', name: 'Admin', role: 'superadmin_prp', status: 'Aktif' };
  const ppaUser = { email: 'ppa@itpln.ac.id', name: 'PPA', unit: 'PPA', role: 'kpi_only', status: 'Aktif', picCodes: ['PPA'] };
  const bkmUser = { email: 'bkm@itpln.ac.id', name: 'BKM', unit: 'BKM', role: 'kpi_only', status: 'Aktif', picCodes: ['BKM'] };
  localStorage.setItem('prp_users', JSON.stringify([adminUser, ppaUser, bkmUser]));

  // #4b: Duplikat bagian wajib menggeser rumus custom (E3/G3 -> E5/G5) sehingga simulasi kosong berskor 0
  const origSections = [
    {
      code: 'A',
      title: 'Perspektif Asli',
      totalWeight: 100,
      items: [
        {
          id: 'A_ORIG_1',
          no: '1',
          indikator: 'Indikator Asli',
          primaryPic: 'PPA',
          coPics: ['BKM'],
          pics: ['PPA', 'BKM'],
          bobot: 100,
          targetNum: 100,
          satuan: '%',
          calcType: 'custom',
          formulaExpr: 'E3/G3*100',
          subrows: [{ key: 'orig_sub_1', label: 'Realisasi' }],
        },
      ],
    },
  ];
  const dupSections = [
    ...origSections,
    {
      code: 'B',
      title: 'Perspektif Asli (Salinan)',
      totalWeight: 100,
      items: [
        {
          id: 'B_DUP_1',
          no: '1',
          indikator: 'Indikator Asli',
          primaryPic: 'PPA',
          coPics: ['BKM'],
          pics: ['PPA', 'BKM'],
          bobot: 100,
          targetNum: 100,
          satuan: '%',
          calcType: 'custom',
          formulaExpr: 'E3/G3*100',
          subrows: [{ key: 'dup_sub_1', label: 'Realisasi' }],
        },
      ],
    },
  ];
  const shifted = remapDuplicatedFormulaExpr(origSections, dupSections, [
    { sourceItemId: 'A_ORIG_1', targetItemId: 'B_DUP_1', subKeyPairs: [['orig_sub_1', 'dup_sub_1']] },
  ]);
  assert.equal(shifted[0].items[0].formulaExpr, 'E3/G3*100', 'Rumus bagian asli tetap menunjuk E3/G3');
  assert.equal(shifted[1].items[0].formulaExpr, 'E5/G5*100', 'Rumus bagian hasil duplikat wajib bergeser ke baris barunya E5/G5');
  const dupComputed = computeKpiItem(shifted[1].items[0], { orig_sub_1: '20' }, false, shifted);
  assert.equal(dupComputed.weightedScore, null, 'Simulasi kosong pada bagian duplikat tidak boleh mewarisi skor 20 dari baris asal');

  // #4a + #11: Periode Draft dari template mempertahankan tableTemplate='default' dan tidak memicu notifikasi ALL ganda
  store.syncPeriodMasterTable(origSections, {
    period: 'PER-QA15-TPL',
    periodId: 'PER-QA15-TPL',
    periodLabel: 'Periode Template QA15',
    actor: adminUser,
    openPeriod: false,
    tableTemplate: 'default',
    skipNotification: true,
  });
  const periodsMeta = store.listKpiPeriodsWithStatus();
  const tplPeriod = periodsMeta.find((p) => p.id === 'PER-QA15-TPL');
  assert.ok(tplPeriod, 'Periode Draft template wajib tercatat');
  assert.equal(tplPeriod.tableTemplate, 'default', 'tableTemplate wajib dipertahankan di listKpiPeriodsWithStatus');
  const notifsAfterDraft = JSON.parse(memory.get('prp_notifications_v1') || '[]');
  assert.equal(notifsAfterDraft.length, 0, 'Pembuatan Draft periode tidak boleh mengirim notifikasi Sinkronisasi ke unit');

  // #11: Sinkronisasi aktif diikuti Distribusi periode sama hanya menyisakan 1 notifikasi STRUCTURE_SYNC
  store.syncPeriodMasterTable(origSections, {
    period: 'PER-QA15-TPL',
    periodId: 'PER-QA15-TPL',
    periodLabel: 'Periode Template QA15',
    actor: adminUser,
    openPeriod: true,
    tableTemplate: 'default',
  });
  const activeForm = store.distributeKpiForm(origSections, {
    period: 'PER-QA15-TPL',
    periodId: 'PER-QA15-TPL',
    periodLabel: 'Periode Template QA15',
    actor: adminUser,
  });
  const syncNotifs = JSON.parse(memory.get('prp_notifications_v1') || '[]')
    .filter((n) => n.kind === 'STRUCTURE_SYNC');
  assert.equal(syncNotifs.length, 1, 'Sinkronisasi + Distribusi pada periode sama wajib terkonsolidasi menjadi 1 notifikasi');

  // #6: Unit Co-PIC-only (BKM) pada papan terintegrasi wajib berstatus COPIC_ONLY (bukan BELUM_MENGISI)
  const board = store.readIntegratedKpiBoard(activeForm.id);
  const bkmStatus = board.unitStatuses.find((u) => u.email === 'bkm@itpln.ac.id');
  assert.ok(bkmStatus, 'Unit BKM wajib ada di board unitStatuses');
  assert.equal(bkmStatus.assignedCount, 0);
  assert.equal(bkmStatus.coPicCount, 1);
  assert.equal(bkmStatus.status, 'COPIC_ONLY');

  // #2: clearUnitKpiDraft menghapus draf biasa + mencatat _clearedDraftTimestamps, dan pada NEEDS_REVISION menandai clearedExplicitly
  store.saveUnitKpiDraft(activeForm.id, ppaUser, { values: { orig_sub_1: '85' }, notes: { A_ORIG_1: 'Catatan uji' } });
  store.clearUnitKpiDraft(activeForm.id, ppaUser, { clearPendingEvidence: true });
  const wfAfterClear = store.readKpiWorkflow();
  assert.equal(wfAfterClear.drafts[`${activeForm.id}:ppa@itpln.ac.id`], undefined);
  assert.ok((wfAfterClear._clearedDraftKeys || []).includes(`${activeForm.id}:ppa@itpln.ac.id`));
  assert.ok(Number(wfAfterClear._clearedDraftTimestamps?.[`${activeForm.id}:ppa@itpln.ac.id`]) > 0);

  // #12: Validasi tautan Google Drive (tolak ID palsu/pendek & domain spoof, terima ID resmi >=25 karakter)
  assert.equal(verifyEvidenceLinkLocally('https://drive.google.com/file/d/fake123/view', 'link').valid, false);
  assert.equal(verifyEvidenceLinkLocally('https://drive.google.com/file/d/aaaaaaaaaaaaaaaaaaaaaaaaaaa/view', 'link').valid, false);
  assert.equal(verifyEvidenceLinkLocally('https://drive.google.com/file/d/dummy-placeholder-1234567890123/view', 'link').valid, false);
  assert.equal(verifyEvidenceLinkLocally('https://drive.google.com.evil.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/view', 'link').provider, 'Tautan Penyimpanan Web');
  const goodDrive = verifyEvidenceLinkLocally('https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/view', 'link');
  assert.equal(goodDrive.valid, true);
  assert.equal(goodDrive.driveIdValid, true);
  assert.throws(
    () => store.addUnitEvidence(activeForm.id, ppaUser, {
      indicatorId: 'A_ORIG_1',
      kind: 'link',
      label: 'Drive Palsu',
      url: 'https://drive.google.com/file/d/abc123/view',
    }),
    /ID Google Drive tidak valid/i,
  );
});

test('Regresi Batch 16 (#4 penghitung unit per periode tidak ganda 34/10 & #5 0 unit melapor meski 5 unit COPIC_ONLY atau draf kosong)', async () => {
  memory.clear();
  const { MOCK_ACCOUNTS: REAL_ACCOUNTS } = await import('../src/features/auth/authAccounts.js');
  memory.set('prp_users', JSON.stringify(REAL_ACCOUNTS));
  const adminUser = { email: 'admin@itpln.ac.id', role: 'superadmin_prp', name: 'Admin', unit: 'Admin' };
  const ppaUser = { email: 'ppa@itpln.ac.id', role: 'kpi_only', name: 'PPA', unit: 'PPA', picCodes: ['PPA'] };

  memory.set('prp_periods', JSON.stringify([
    { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
    { id: '2024/2025', label: 'Tahun Akademik 2024/2025', start: '2024-08-01', end: '2025-07-31', status: 'Archived', inputOpen: false },
  ]));

  const form2026 = store.distributeKpiForm(KPI_SECTIONS_CONFIG, {
    period: '2026',
    periodId: '2026',
    periodLabel: 'Tahun Akademik 2025/2026',
    actor: adminUser,
  });
  store.distributeKpiForm(KPI_SECTIONS_CONFIG, {
    period: '2024/2025',
    periodId: '2024/2025',
    periodLabel: 'Tahun Akademik 2024/2025',
    actor: adminUser,
  });

  // Simpan draf kosong (tidak berisi angka maupun catatan) untuk memastikan tidak dihitung melapor
  store.saveUnitKpiDraft(form2026.id, ppaUser, { values: { E3: '' }, notes: { A_1: '' } });

  const board = store.readIntegratedKpiBoard(form2026.id);
  const picUtamaUnits = board.unitStatuses.filter((u) => u.assignedCount > 0);
  const coPicOnlyUnits = board.unitStatuses.filter((u) => u.status === 'COPIC_ONLY');
  const reportingUnits = board.unitStatuses.filter(
    (u) => u.status && !['BELUM_MENGISI', 'COPIC_ONLY', 'EMPTY'].includes(u.status),
  );

  assert.equal(picUtamaUnits.length, 17, 'Satu periode aktif wajib memiliki 17 unit PIC Utama (bukan 34 lintas periode)');
  assert.equal(coPicOnlyUnits.length, 5, 'Satu periode aktif wajib memiliki 5 unit Co-PIC kolaborasi (bukan 10 lintas periode)');
  assert.equal(reportingUnits.length, 0, 'Saat 0 indikator terisi, unit kerja melapor wajib 0 (bukan 5 dari status COPIC_ONLY)');
  assert.equal(board.filledIndicatorCount, 0);
});

test('Regresi Batch 17 (#1 kosongkan draf catatan+eviden, #3 bobot 25/26/49, #5 dedup unit PIC ganda, #6 Co-PIC status/catatan/bukti, #7 label periode segar)', async () => {
  memory.clear();
  const { MOCK_ACCOUNTS: REAL_ACCOUNTS } = await import('../src/features/auth/authAccounts.js');
  const dupPpa = {
    id: 'usr-ppa-dup-17',
    email: 'ppa2@itpln.ac.id',
    name: 'PPA Staf Tambahan',
    unit: 'Bagian PPA (Staf)',
    role: 'kpi_only',
    status: 'Aktif',
    picCodes: ['PPA'],
  };
  memory.set('prp_users', JSON.stringify([...REAL_ACCOUNTS, dupPpa]));
  memory.set('prp_periods', JSON.stringify([
    { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
    { id: '2024/2025', label: 'Tahun Akademik 2024/2025', start: '2024-08-01', end: '2025-07-31', status: 'Archived', inputOpen: false },
  ]));

  // #3: Bobot perspektif pada konfigurasi resmi harus A=25, B=26, C=49, D=-15
  const secWeights = Object.fromEntries(KPI_SECTIONS_CONFIG.map((s) => [s.code, Number(s.totalWeight)]));
  assert.equal(secWeights.A, 25);
  assert.equal(secWeights.B, 26);
  assert.equal(secWeights.C, 49);
  assert.equal(secWeights.D, -15);

  const adminUser = { email: 'admin@itpln.ac.id', role: 'superadmin_prp', name: 'Admin', unit: 'Admin' };
  const ppaUser = { email: 'ppa@itpln.ac.id', role: 'kpi_only', name: 'PPA', unit: 'PPA', picCodes: ['PPA'] };
  const form = store.distributeKpiForm(KPI_SECTIONS_CONFIG, {
    period: '2026',
    periodId: '2026',
    periodLabel: 'Periode Evaluasi Baru (3)',
    actor: adminUser,
  });

  // #5: Meski ada 2 akun pengguna dengan kode PIC Utama PPA, total unit PIC Utama di penghitung validasi tetap 17 (bukan 18)
  const valWithDup = store.evaluateRenbangValidationStatus(form.id);
  assert.equal(valWithDup.totalUnits, 17, '#5: Akun pengguna PIC duplikat tidak boleh menggelembungkan total unit SPI/Admin menjadi 18');

  // #7: Sinkronisasi dengan nama periode baru harus menimpa periodLabel basi ("Periode Evaluasi Baru (3)")
  store.syncPeriodMasterTable(KPI_SECTIONS_CONFIG, {
    period: '2026',
    periodId: '2026',
    periodLabel: 'Tahun Akademik 2025/2026',
    actor: adminUser,
    openPeriod: true,
    lockPreviousPeriods: false,
  });
  const formAfterRename = store.getFormForPeriod('2026', undefined, { fallbackToLatest: false });
  assert.equal(formAfterRename.periodLabel, 'Tahun Akademik 2025/2026', '#7: periodLabel basi wajib diperbarui mengikuti nama periode aktif');

  // #1: Isi nilai + catatan + 2 bukti (1 VERIFIED, 1 PENDING) -> revisi -> Kosongkan Draf -> nilai, catatan, dan bukti belum terverifikasi wajib bersih setelah reload
  const ppaItem = store.getEditableItemsForUser(formAfterRename, ppaUser)[0].item;
  const subKey0 = ppaItem.subrows[0].key;
  const subKey1 = ppaItem.subrows[1]?.key;
  const vals = { [subKey0]: '1500', ...(subKey1 ? { [subKey1]: '2000' } : {}) };
  const evVerified = store.addUnitEvidence(formAfterRename.id, ppaUser, {
    indicatorId: ppaItem.id,
    kind: 'link',
    label: 'Bukti Terverifikasi',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74B17Ver1/view',
  });
  store.addUnitEvidence(formAfterRename.id, ppaUser, {
    indicatorId: ppaItem.id,
    kind: 'link',
    label: 'Bukti Pending Hapus',
    url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74B17Pen1/view',
  });
  store.submitUnitKpi(formAfterRename.id, ppaUser, vals, { notes: { [ppaItem.id]: 'Catatan lama PPA sebelum revisi' } });
  store.reviewUnitEvidence(formAfterRename.id, ppaUser.email, evVerified.id, 'VERIFIED', 'Sah', adminUser);
  store.reviewUnitKpi(formAfterRename.id, ppaUser.email, 'NEEDS_REVISION', 'Perbaiki angka', adminUser);

  // Kosongkan Draf pada kondisi NEEDS_REVISION
  store.clearUnitKpiDraft(formAfterRename.id, ppaUser, { clearPendingEvidence: true });
  const boardAfterClear = store.readIntegratedKpiBoard(formAfterRename.id);
  assert.equal(boardAfterClear.values[subKey0] ?? '', '', '#1: Nilai isian wajib kosong setelah Kosongkan Draf');
  assert.equal(boardAfterClear.notes[ppaItem.id] ?? '', '', '#1: Catatan unit wajib kosong setelah Kosongkan Draf (tidak bangkit dari submission lama)');
  const remainingPpaEv = store.readUnitEvidence(formAfterRename.id, ppaUser.email);
  assert.equal(remainingPpaEv.length, 1, '#1: Bukti PENDING wajib ikut terhapus saat Kosongkan Draf, bukti VERIFIED tetap aman');
  assert.equal(remainingPpaEv[0].status, 'VERIFIED');

  // #6: Board Co-PIC wajib menghidrasi sharedNotes, sharedEvidenceByItem, & sharedContributorsByItem dari server
  const fakeCoPicState = {
    ...store.readKpiWorkflow(),
    forms: store.readKpiWorkflow().forms.map((f) => (
      f.id === formAfterRename.id
        ? {
            ...f,
            sharedValues: { ...(f.sharedValues || {}), a_1b_num: '100', a_1b_den: '100' },
            sharedNotes: { A_1b: 'Catatan resmi BAKT disahkan' },
            sharedEvidenceByItem: {
              A_1b: [{ id: 'ev-shared-1', indicatorId: 'A_1b', kind: 'link', label: 'Bukti Resmi BAKT', url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74B17Co1/view', status: 'VERIFIED' }],
            },
            sharedContributorsByItem: {
              A_1b: { unit: 'BAKT', status: 'APPROVED', timestamp: new Date().toISOString(), picCodes: ['BAKT'] },
            },
          }
        : f
    )),
  };
  const coPicBoard = store.readIntegratedKpiBoard(formAfterRename.id, fakeCoPicState);
  assert.equal(coPicBoard.notes.A_1b, 'Catatan resmi BAKT disahkan', '#6: Catatan PIC Utama wajib tampil ke Co-PIC');
  assert.equal(coPicBoard.evidenceByItem.A_1b.length, 1, '#6: Bukti PIC Utama disahkan wajib tampil ke Co-PIC');
  assert.equal(coPicBoard.contributorsByItem.A_1b.status, 'APPROVED', '#6: Status Co-PIC wajib menampilkan status pengesahan PIC Utama');
});
