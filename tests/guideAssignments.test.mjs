import test from 'node:test';
import assert from 'node:assert/strict';
import { MOCK_ACCOUNTS } from '../src/features/auth/authAccounts.js';
import { KPI_SECTIONS_CONFIG } from '../src/features/kpi/kpiTemplateConfig.js';
import { getGuideAssignments } from '../src/features/internal/guide/guideAssignments.js';

const EXPECTED = {
  PPA: ['A.1a', ''],
  BAKT: ['A.1b A.2 A.3 A.4 D.2', ''],
  BAG: ['D.1', 'A.1b A.2 A.3 A.4'],
  BKU: ['A.5', ''],
  PJM: ['A.6 B.3 B.4', 'C.1 C.2g D.5'],
  PRP: ['D.3', 'A.6 B.3 B.4'],
  BPKA: ['B.1a B.1b', ''],
  BKK: ['B.2', ''],
  BKAI: ['B.5', ''],
  BPIK: ['B.6', ''],
  FAK: ['C.1 C.2g', 'C.2a C.2b C.2c C.2d C.2e C.2f'],
  LPPM: ['C.2a C.2b C.2c C.2d C.2e C.2f', ''],
  SDM: ['C.3', ''],
  BKAN: ['C.4', ''],
  BPTI: ['D.4', ''],
  WBS: ['D.5', 'D.6'],
  SPI: ['D.6', 'D.5'],
  BKM: ['', 'B.6'],
  BSAR: ['', 'B.6'],
  BPAD: ['', 'B.6'],
  BSDM: ['', 'D.4'],
  Akuntansi: ['', 'D.5'],
};
const codes = (list) => list.map((item) => item.code).join(' ');

test('Panduan menampilkan indikator yang tepat untuk setiap unit', () => {
  const units = MOCK_ACCOUNTS.filter((account) => ['kpi_only', 'spi'].includes(account.role));
  assert.equal(units.length, Object.keys(EXPECTED).length);
  units.forEach((account) => {
    const result = getGuideAssignments(KPI_SECTIONS_CONFIG, account);
    const [primary, collaboration] = EXPECTED[account.picCodes[0]];
    assert.equal(codes(result.primary), primary, account.email);
    assert.equal(codes(result.collaboration), collaboration, account.email);
    result.primary.forEach((item) => {
      assert.ok(item.name && item.help && item.fields.length > 0, item.code);
    });
  });
});

test('Setiap indikator punya tepat satu PIC Utama, akun tanpa PIC tidak mendapat tugas', () => {
  const units = MOCK_ACCOUNTS.filter((account) => ['kpi_only', 'spi'].includes(account.role));
  const all = units.flatMap((account) => getGuideAssignments(KPI_SECTIONS_CONFIG, account).primary.map((item) => item.code));
  assert.equal(all.length, 30);
  assert.equal(new Set(all).size, 30);
  const leader = MOCK_ACCOUNTS.find((account) => account.role === 'pimpinan');
  assert.deepEqual(getGuideAssignments(KPI_SECTIONS_CONFIG, leader), { primary: [], collaboration: [] });
});
