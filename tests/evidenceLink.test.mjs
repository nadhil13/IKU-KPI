import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEvidenceLink } from '../backend/src/modules/reports/pdfReportGenerator.js';
import { validateAndMergeKpiWorkflowForUnit } from '../backend/src/modules/kpi/kpiAccessPolicy.js';
import { verifyEvidenceLinkLocally } from '../src/lib/reportClient.js';

const DRIVE_ID = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
const accepted = [
  `https://drive.google.com/file/d/${DRIVE_ID}/view`,
  `https://drive.google.com/drive/folders/${DRIVE_ID}`,
  `https://docs.google.com/spreadsheets/d/${DRIVE_ID}/edit`,
  'https://1drv.ms/b/s!AbCdEf',
  'https://onedrive.live.com/?id=ABC',
  'https://itpln-my.sharepoint.com/:b:/g/personal/x/abc',
  'https://www.dropbox.com/s/x/bukti.pdf',
  'https://itpln.ac.id/bukti',
  'https://drive.itpln.ac.id/bukti',
];
const rejected = [
  '',
  'bukan-url',
  'https://drive.google.com/file/d/abc/view',
  `http://drive.google.com/file/d/${DRIVE_ID}/view`,
  'https://user:rahasia@www.dropbox.com/s/x/bukti.pdf',
  'https://example.com/bukti.pdf',
  `https://drive.google.com.evil.example/file/d/${DRIVE_ID}/view`,
  'https://dropbox.com.evil.example/s/x',
  'https://evildropbox.com/s/x',
  'https://1drv.ms.evil.example/x',
  'https://fakeitpln.ac.id/x',
];

for (const [name, check] of [['server', classifyEvidenceLink], ['browser', verifyEvidenceLinkLocally]]) {
  test(`Tautan bukti (${name}): hanya layanan yang disetujui yang diterima`, () => {
    for (const url of accepted) assert.equal(check(url, 'link').valid, true, url);
    for (const url of rejected) {
      const result = check(url, 'link');
      assert.equal(result.valid, false, url);
      assert.ok(result.reason, url);
    }
  });
}

test('Bukti lama dari layanan lain tetap tersimpan, tautan baru dari layanan lain ditolak', () => {
  const email = 'bakt@itpln.ac.id';
  const key = `f1:${email}`;
  const user = { email, role: 'kpi_only', unit: 'BAKT', name: 'BAKT', picCodes: ['BAKT'] };
  const form = {
    id: 'f1',
    period: '2026',
    sections: [{ code: 'A', items: [{ id: 'A_1b', no: '1b', primaryPic: 'BAKT', pics: ['BAKT'], subrows: [] }] }],
  };
  const lama = { id: 'lama', indicatorId: 'A_1b', kind: 'link', label: 'Lama', url: 'https://example.com/lama.pdf', status: 'PENDING' };
  const base = { forms: [form], submissions: {}, drafts: {}, evidence: { [key]: [lama] } };
  const push = (list) => validateAndMergeKpiWorkflowForUnit(
    base,
    { ...base, evidence: { [key]: list } },
    user,
    '127.0.0.1',
  );

  const drive = { ...lama, id: 'baru', url: 'https://www.dropbox.com/s/x/baru.pdf' };
  assert.deepEqual(push([lama, drive]).evidence[key].map((e) => e.id), ['lama', 'baru']);
  assert.throws(() => push([lama, { ...drive, url: 'https://example.com/baru.pdf' }]), /belum didukung/);
  assert.throws(() => push([{ ...lama, url: 'https://example.com/diganti.pdf' }]), /belum didukung/);
});
