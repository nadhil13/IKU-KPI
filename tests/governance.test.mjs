import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MOCK_ACCOUNTS } from '../src/features/auth/authAccounts.js';

const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const scopedStorageUrl = new URL('../src/lib/scopedStorage.js', import.meta.url).href;
const adminSource = (await readFile(new URL('../src/features/internal/adminStore.js', import.meta.url), 'utf8'))
  .replace(/['"]\.\.\/\.\.\/lib\/scopedStorage(?:\.js)?['"]/g, JSON.stringify(scopedStorageUrl));
const adminUrl = moduleUrl(adminSource);
const admin = await import(adminUrl);
const apiConfigUrl = new URL('../src/lib/apiConfig.js', import.meta.url).href;
const sessionIsoSource = (await readFile(new URL('../src/lib/sessionIsolation.js', import.meta.url), 'utf8'))
  .replace(/['"]\.\/apiConfig(?:\.js)?['"]/g, JSON.stringify(apiConfigUrl));
const sessionIsoUrl = moduleUrl(sessionIsoSource);
const sessionIso = await import(sessionIsoUrl);

const localMemory = new Map();
const sessionMemory = new Map();

function makeStorage(map) {
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  };
}

const unitActor = { email: 'prp.unit@itpln.ac.id', role: 'kpi_only', unit: 'Unit PRP' };
const adminActor = { email: 'admin@itpln.ac.id', role: 'superadmin_prp' };

beforeEach(() => {
  localMemory.clear();
  sessionMemory.clear();
  globalThis.localStorage = makeStorage(localMemory);
  globalThis.sessionStorage = makeStorage(sessionMemory);
  globalThis.window = new EventTarget();
});

test('organization persists independently and writes actor-attributed audit/events', () => {
  assert.deepEqual(admin.readOrganization(), { units: [], faculties: [], bureaus: [], teams: [] });
  let events = 0;
  let lastEventDetail = null;
  window.addEventListener('prp-admin-updated', (evt) => {
    events++;
    lastEventDetail = evt?.detail || null;
  });
  const organization = { units: ['Unit A'], faculties: ['Faculty A'], bureaus: ['Bureau A'], teams: ['Team A'] };
  assert.deepEqual(admin.saveOrganization(organization, adminActor.email), organization);
  organization.units.push('Not saved');
  assert.deepEqual(admin.readOrganization().units, ['Unit A']);
  const [entry] = admin.readAudit();
  assert.equal(entry.action, 'STRUKTUR_ORGANISASI');
  assert.equal(entry.actor, adminActor.email);
  assert.ok(Number.isFinite(Date.parse(entry.at)));
  assert.equal(events, 1);
  assert.deepEqual(lastEventDetail?.keys, ['prp_organization']);
  for (let i = 0; i < 501; i++) admin.writeAudit('TEST', String(i), unitActor.email);
  assert.equal(admin.readAudit().length, 500);
  assert.equal(admin.readAudit()[0].detail, '500');
});

test('settings merge, persist maintenance message & metadata, clamp password length, and tolerate malformed storage', () => {
  assert.equal(admin.readSystemConfig().evidenceRequired, true);
  assert.equal(typeof admin.readSystemConfig().maintenanceMessage, 'string');
  admin.saveSystemConfig(
    {
      institutionName: 'Institut Teknologi PLN',
      minimumPasswordLength: 100,
      maintenanceMode: true,
      maintenanceMessage: 'Pembaruan terjadwal sedang berlangsung.',
    },
    adminActor.email,
  );
  const config = admin.saveSystemConfig({ evidenceRequired: false }, adminActor.email);
  assert.equal(config.institutionName, 'Institut Teknologi PLN');
  assert.equal(config.maintenanceMode, true);
  assert.equal(config.maintenanceMessage, 'Pembaruan terjadwal sedang berlangsung.');
  assert.equal(config.updatedBy, adminActor.email);
  assert.ok(Number.isFinite(Date.parse(config.updatedAt)));
  assert.deepEqual(admin.readSystemConfig(), config);
  assert.equal(admin.minimumPasswordLength(), 64);
  admin.saveSystemConfig({ minimumPasswordLength: 2 });
  assert.equal(admin.minimumPasswordLength(), 8);
  assert.equal(admin.readAudit()[0].action, 'KONFIGURASI_SISTEM');
  for (const key of ['prp_system_config', 'prp_organization', 'prp_audit']) localStorage.setItem(key, '{');
  assert.equal(admin.readSystemConfig().maintenanceMode, false);
  assert.deepEqual(admin.readOrganization().units, []);
  assert.deepEqual(admin.readAudit(), []);
});

test('strict role separation in KPI-only account catalog: Admin, Unit PRP, and SPI are separate entities with zero IKU roles', () => {
  assert.ok(MOCK_ACCOUNTS.length >= 18);
  assert.equal(MOCK_ACCOUNTS.some((a) => a.role === 'iku_only' || a.role === 'dual'), false);

  const superAdmin = MOCK_ACCOUNTS.find((a) => a.email === 'admin@itpln.ac.id');
  const prpUnit = MOCK_ACCOUNTS.find((a) => a.email === 'prp.unit@itpln.ac.id');
  const spiUnit = MOCK_ACCOUNTS.find((a) => a.email === 'spi@itpln.ac.id');

  assert.ok(superAdmin);
  assert.equal(superAdmin.role, 'superadmin_prp');
  assert.equal(superAdmin.name, 'Admin');
  assert.equal(superAdmin.roleTitle, 'Admin');
  assert.deepEqual(superAdmin.picCodes, []);

  assert.ok(prpUnit);
  assert.equal(prpUnit.role, 'kpi_only');
  assert.deepEqual(prpUnit.picCodes, ['PRP']);
  assert.notEqual(prpUnit.email, superAdmin.email);

  assert.ok(spiUnit);
  assert.equal(spiUnit.role, 'spi');
  assert.deepEqual(spiUnit.picCodes, ['SPI']);
});

test('per-tab session isolation prevents cross-tab account eviction while detecting same-account concurrent logins', () => {
  const tab1Session = new Map();
  const tab2Session = new Map();

  // Tab 1 logs in as Unit PRP
  globalThis.sessionStorage = makeStorage(tab1Session);
  const tab1Id = sessionIso.getTabSessionId();
  sessionIso.writeTabSessionUser({ id: 'u-prp', email: 'prp.unit@itpln.ac.id', role: 'kpi_only', name: 'Unit PRP' });
  sessionIso.writeTabAccessToken('token-unit-tab1');
  sessionIso.registerTabPresence({ email: 'prp.unit@itpln.ac.id', role: 'kpi_only', name: 'Unit PRP' }, '');
  assert.equal(sessionIso.countLocalTabsForEmail('prp.unit@itpln.ac.id'), 1);

  // Tab 2 logs in as Admin in the same browser (shared localStorage, separate sessionStorage)
  globalThis.sessionStorage = makeStorage(tab2Session);
  const tab2Id = sessionIso.getTabSessionId();
  assert.notEqual(tab1Id, tab2Id);
  sessionIso.writeTabSessionUser({ id: 'u-adm', email: 'admin@itpln.ac.id', role: 'superadmin_prp', name: 'Admin' });
  sessionIso.writeTabAccessToken('token-admin-tab2');
  sessionIso.registerTabPresence({ email: 'admin@itpln.ac.id', role: 'superadmin_prp', name: 'Admin' }, '');
  assert.equal(sessionIso.countLocalTabsForEmail('admin@itpln.ac.id'), 1);

  // Switching back to Tab 1: Unit PRP is STILL logged in and was NOT kicked out by Tab 2's Admin login
  globalThis.sessionStorage = makeStorage(tab1Session);
  assert.equal(sessionIso.readTabSessionUser()?.email, 'prp.unit@itpln.ac.id');
  assert.equal(sessionIso.readTabAccessToken(), 'token-unit-tab1');
  assert.equal(sessionIso.getConcurrentSessionAlert(), null);

  // Tab 3 logs in with the SAME account as Tab 1 (prp.unit@itpln.ac.id) -> immediately detects 2 concurrent sessions & emits alert
  const tab3Session = new Map();
  globalThis.sessionStorage = makeStorage(tab3Session);
  sessionIso.getTabSessionId();
  sessionIso.writeTabSessionUser({ id: 'u-prp', email: 'prp.unit@itpln.ac.id', role: 'kpi_only', name: 'Unit PRP' });
  sessionIso.registerTabPresence({ email: 'prp.unit@itpln.ac.id', role: 'kpi_only', name: 'Unit PRP' }, '');
  assert.equal(sessionIso.countLocalTabsForEmail('prp.unit@itpln.ac.id'), 2);
  assert.equal(sessionIso.countLocalTabsForEmail('admin@itpln.ac.id'), 1);
  assert.equal(sessionIso.getConcurrentSessionAlert()?.email, 'prp.unit@itpln.ac.id');
  assert.equal(sessionIso.getConcurrentSessionAlert()?.activeCount, 2);
  sessionIso.clearTabPresence();
  globalThis.sessionStorage = makeStorage(tab2Session);
  sessionIso.clearTabPresence();
  globalThis.sessionStorage = makeStorage(tab1Session);
  sessionIso.clearTabPresence();
});

test('Regresi Temuan 6: seluruh 22 entitas Master PIC memiliki akun 1-to-1 terpisah tanpa salah pemetaan BKM/BSAR/BPAD/BSDM/Akuntansi', async () => {
  const { MASTER_KPI_PICS } = await import('../src/features/kpi/kpiSchema.js');
  const { MOCK_ACCOUNTS } = await import('../src/features/auth/authAccounts.js');
  const { DEFAULT_ITPLN_ORGANIZATION } = await import('../src/features/internal/adminStore.js');

  assert.equal(MASTER_KPI_PICS.length, 22);
  assert.equal(MOCK_ACCOUNTS.length, 28, 'Harus ada tepat 1 Admin + 22 akun unit/SPI + 5 akun Pimpinan (Rektor, WR 1-4)');

  for (const pic of MASTER_KPI_PICS) {
    const owners = MOCK_ACCOUNTS.filter((acc) => Array.isArray(acc.picCodes) && acc.picCodes.includes(pic.code));
    assert.equal(owners.length, 1, `Kode PIC ${pic.code} harus dimiliki tepat 1 akun resmi`);
  }

  assert.equal(MOCK_ACCOUNTS.find((a) => a.picCodes.includes('BKM'))?.email, 'bkm@itpln.ac.id');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.picCodes.includes('BSAR'))?.email, 'bsar@itpln.ac.id');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.picCodes.includes('BPAD'))?.email, 'bpad@itpln.ac.id');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.picCodes.includes('BSDM'))?.email, 'bsdm@itpln.ac.id');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.picCodes.includes('Akuntansi'))?.email, 'akuntansi@itpln.ac.id');

  // Pastikan nama tim PRP dan SPI seragam secara kanonis
  assert.ok(DEFAULT_ITPLN_ORGANIZATION.teams.includes('Pusat Perencanaan dan Pengembangan (PRP)'));
  assert.ok(DEFAULT_ITPLN_ORGANIZATION.teams.includes('Satuan Pengawasan Internal (SPI)'));

  // Regresi B12 & B15: monogram avatar 100% unik (BPKA != BPIK, dll.) dan shortName konsisten
  const avatars = MOCK_ACCOUNTS.map((a) => a.avatar);
  assert.equal(new Set(avatars).size, MOCK_ACCOUNTS.length, 'Setiap akun wajib memiliki monogram avatar unik tanpa bentrok');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.email === 'bpka@itpln.ac.id')?.avatar, 'BPKA');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.email === 'bpik@itpln.ac.id')?.avatar, 'BPIK');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.email === 'bkai@itpln.ac.id')?.avatar, 'BKAI');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.email === 'bkan@itpln.ac.id')?.avatar, 'BKAN');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.email === 'bpti@itpln.ac.id')?.avatar, 'BPTI');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.email === 'lppm@itpln.ac.id')?.avatar, 'LPPM');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.email === 'prp.unit@itpln.ac.id')?.shortName, 'PRP');
  assert.equal(MOCK_ACCOUNTS.find((a) => a.email === 'fak@itpln.ac.id')?.shortName, 'FAK');
});

test('Persyaratan #1: 5 akun Pimpinan (Rektor, WR 1-4) tersedia dengan role pimpinan, monogram unik, dan tanpa picCodes input', async () => {
  const { MOCK_ACCOUNTS, portalsForRole } = await import('../src/features/auth/authAccounts.js');
  const pimpinanEmails = [
    ['rektor@itpln.ac.id', 'REKT', 'Rektor'],
    ['wr1@itpln.ac.id', 'WR1', 'WR 1'],
    ['wr2@itpln.ac.id', 'WR2', 'WR 2'],
    ['wr3@itpln.ac.id', 'WR3', 'WR 3'],
    ['wr4@itpln.ac.id', 'WR4', 'WR 4'],
  ];
  const pimpinanAccounts = MOCK_ACCOUNTS.filter((a) => a.role === 'pimpinan');
  assert.equal(pimpinanAccounts.length, 5, 'Harus ada tepat 5 akun pimpinan (Rektor + WR 1-4)');
  assert.equal(MOCK_ACCOUNTS.filter((a) => a.role === 'superadmin_prp').length, 1, 'Superadmin harus tunggal (tidak ganda)');

  for (const [email, avatar, shortName] of pimpinanEmails) {
    const acc = MOCK_ACCOUNTS.find((a) => a.email === email);
    assert.ok(acc, `Akun ${email} wajib tersedia`);
    assert.equal(acc.role, 'pimpinan');
    assert.equal(acc.avatar, avatar);
    assert.equal(acc.shortName, shortName);
    assert.deepEqual(acc.picCodes, [], `Akun pimpinan ${email} tidak boleh memiliki hak input PIC`);
  }

  assert.deepEqual(portalsForRole('pimpinan'), ['kpi']);
});
