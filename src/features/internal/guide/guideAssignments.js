import { getUserPicCodes, resolveItemPicRoles } from '../../kpi/kpiSchema.js';

export const INPUT_HELP = Object.freeze({
  single_target: 'Isi satu angka realisasi. Sistem membandingkannya dengan target.',
  ratio_two: 'Isi dua angka. Baris atas adalah realisasi, baris bawah adalah target atau rencana.',
  ratio_target_pct: 'Isi dua angka. Baris atas adalah bagian yang dihitung, baris bawah adalah jumlah seluruhnya.',
  ratio_inverse_target_pct: 'Isi dua angka. Untuk indikator ini, rasio yang lebih rendah lebih baik.',
  sum_two_target: 'Isi dua angka. Sistem menjumlahkannya, lalu membandingkannya dengan target.',
  tracer_study: 'Isi enam jumlah lulusan sesuai kategori, lalu jumlah responden.',
  primary_with_meta: 'Isi angka utama di baris atas dan data pendukung di baris bawah.',
  compliance_date_single: 'Isi tanggal dokumen dikirim, contoh: 28-Nov-26. Lewat tenggat berarti kena penalti.',
  compliance_date_dual: 'Isi dua tanggal kirim, satu untuk tiap semester. Contoh: 20-Jul-26.',
  compliance_integration_pct: 'Isi persentase antara 0 dan 100. Nilai 100 berarti tanpa penalti.',
  compliance_audit_ratio: 'Isi jumlah rekomendasi yang belum ditindaklanjuti, lalu jumlah seluruh rekomendasi.',
  custom: 'Isi sesuai label tiap baris. Capaian dihitung otomatis oleh sistem.',
});

export function getGuideAssignments(sections = [], user = null) {
  const codes = new Set(getUserPicCodes(user).map((code) => code.toLowerCase()));
  const primary = [];
  const collaboration = [];
  if (codes.size === 0) return { primary, collaboration };

  sections.forEach((section) => {
    (section.items || []).forEach((item) => {
      const { primaryPic, coPics } = resolveItemPicRoles(item);
      const entry = {
        id: item.id,
        code: `${section.code}.${item.no}`,
        name: item.indikator || '',
        primaryPic: primaryPic || '',
        target: item.targetDisplay || '',
        unit: item.satuan || '',
        weight: item.bobotDisplay || String(item.bobot ?? ''),
        fields: (item.subrows || []).map((sub) => sub.label),
        help: INPUT_HELP[item.calcType] || INPUT_HELP.custom,
      };
      if (primaryPic && codes.has(primaryPic.toLowerCase())) primary.push(entry);
      else if (coPics.some((code) => codes.has(code.toLowerCase()))) collaboration.push(entry);
    });
  });

  return { primary, collaboration };
}
