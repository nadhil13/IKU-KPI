export const ACHIEVEMENT_COLORS = Object.freeze([
  {
    key: 'green',
    tone: 'green',
    name: 'Hijau (Tercapai)',
    range: '100% ke atas',
    meaning: 'Target indikator sudah tercapai atau melampaui standar periode.',
  },
  {
    key: 'yellow',
    tone: 'yellow',
    name: 'Kuning (Perhatian)',
    range: '90% sampai di bawah 100%',
    meaning: 'Capaian mendekati target dan perlu pemantauan agar tidak turun.',
  },
  {
    key: 'red',
    tone: 'red',
    name: 'Merah (Di Bawah Target)',
    range: 'Di bawah 90%',
    meaning: 'Capaian masih di bawah standar dan memerlukan evaluasi atau tindak lanjut.',
  },
  {
    key: 'empty',
    tone: 'neutral',
    name: 'Belum Diisi',
    range: 'Belum ada angka',
    meaning: 'PIC Utama belum mengisi angka realisasi pada periode tersebut.',
  },
]);

export const SUBMISSION_STATUSES = Object.freeze([
  {
    key: 'NOT_STARTED',
    tone: 'neutral',
    label: 'Belum Mengirim / Belum Diisi',
    where: 'Tampil sebagai "Belum Mengirim" di Dashboard KPI Unit dan "Belum Diisi" di Inputan KPI.',
    meaning: 'Unit belum mulai mengisi angka atau belum menyimpan draf pada periode ini.',
  },
  {
    key: 'DRAFT',
    tone: 'navy',
    label: 'Sedang Dikerjakan',
    where: 'Tampil di Inputan KPI dan Dashboard KPI Unit.',
    meaning: 'Draf angka tersimpan otomatis, tetapi belum dikirim ke Admin. PIC Utama masih bebas mengubah angka dan bukti.',
  },
  {
    key: 'SUBMITTED',
    tone: 'navy',
    label: 'Menunggu Review Admin',
    where: 'Tampil setelah PIC Utama menekan Submit ke Sistem Pusat.',
    meaning: 'Pengajuan sudah masuk ke Admin. Kotak isian terkunci sampai Admin meminta revisi.',
  },
  {
    key: 'NEEDS_REVISION',
    tone: 'yellow',
    label: 'Perlu Revisi',
    where: 'Tampil disertai catatan pemeriksaan dari Admin.',
    meaning: 'Admin meminta perbaikan angka atau bukti. Lembar input terbuka kembali agar PIC Utama bisa memperbaiki dan mengirim ulang.',
  },
  {
    key: 'REJECTED',
    tone: 'red',
    label: 'Ditolak',
    where: 'Tampil apabila Admin menolak pengajuan untuk diperbaiki ulang.',
    meaning: 'Baca catatan Admin di Inputan KPI, lengkapi perbaikannya, lalu kirim ulang.',
  },
  {
    key: 'APPROVED',
    tone: 'green',
    label: 'Disahkan Admin',
    where: 'Tampil setelah Admin menyetujui pengajuan unit.',
    meaning: 'Data unit sudah disahkan dan mulai tampil di Dashboard Rekapitulasi milik SPI.',
  },
  {
    key: 'LOCKED',
    tone: 'green',
    label: 'Dikunci Final',
    where: 'Tahap akhir setelah pemeriksaan selesai.',
    meaning: 'Data dan bukti tersimpan tetap untuk periode ini dan tidak bisa diubah lagi oleh unit.',
  },
  {
    key: 'OVERDUE',
    tone: 'red',
    label: 'Terlambat',
    where: 'Tampil bila tenggat pengisian periode sudah lewat.',
    meaning: 'Formulir terkunci otomatis karena melewati batas waktu. Hubungi Admin bila masih perlu melengkapi data.',
  },
]);

export const SPI_INSPECTION_STATUSES = Object.freeze([
  {
    tone: 'neutral',
    label: 'Belum Diperiksa',
    meaning: 'Data sudah disahkan Admin, tetapi SPI belum memberi penilaian pemeriksaan.',
  },
  {
    tone: 'green',
    label: 'Sesuai Bukti',
    meaning: 'Angka realisasi unit sudah cocok dengan dokumen atau tautan bukti pendukung.',
  },
  {
    tone: 'yellow',
    label: 'Perlu Klarifikasi',
    meaning: 'Ada keterangan atau dokumen yang perlu ditanyakan lebih lanjut kepada unit atau Admin.',
  },
  {
    tone: 'red',
    label: 'Temuan Audit',
    meaning: 'Terdapat ketidaksesuaian angka atau bukti yang dicatat sebagai temuan pemeriksaan SPI.',
  },
]);

export function getUnitNextStep({ statusKey, primaryItems = [], isCoPicOnly = false, isSpi = false }) {
  if (isCoPicOnly) {
    return {
      summary: 'Pantau perkembangan indikator yang melibatkan unit Anda dari Dashboard KPI Unit atau tab Info Kolaborasi Co-PIC.',
      ctaLabel: 'Buka Dashboard KPI Unit',
      ctaTo: '/internal/dashboard',
    };
  }
  const inputRoute = isSpi ? '/internal/spi-kpi' : '/internal/kpi';
  const inputLabel = isSpi ? 'Buka Input Mandiri KPI SPI' : 'Buka Inputan KPI';
  const dashRoute = isSpi ? '/internal/spi-rekap' : '/internal/dashboard';
  const dashLabel = isSpi ? 'Buka Dashboard Rekapitulasi' : 'Buka Dashboard KPI Unit';

  if (primaryItems.length === 0) {
    return {
      summary: 'Belum ada indikator PIC Utama yang ditetapkan untuk unit Anda pada periode ini. Hubungi Admin bila penetapan PIC perlu diperbarui.',
      ctaLabel: dashLabel,
      ctaTo: dashRoute,
    };
  }
  const firstCode = primaryItems[0].code;
  const isDateFirst = ['D.1', 'D.2', 'D.3'].includes(firstCode);

  switch (statusKey) {
    case 'NEEDS_REVISION':
      return {
        summary: 'Admin meminta perbaikan. Baca catatannya, lalu kirim ulang.',
        ctaLabel: 'Lihat catatan revisi',
        ctaTo: inputRoute,
      };
    case 'REJECTED':
      return {
        summary: 'Pengajuan sebelumnya ditolak untuk diperbaiki. Baca catatan Admin, perbaiki data atau bukti, lalu kirim ulang.',
        ctaLabel: 'Perbaiki pengajuan',
        ctaTo: inputRoute,
      };
    case 'SUBMITTED':
      return {
        summary: 'Pengajuan sudah terkirim. Tidak ada yang perlu dikerjakan sekarang.',
        ctaLabel: dashLabel,
        ctaTo: dashRoute,
      };
    case 'APPROVED':
    case 'LOCKED':
      return {
        summary: 'Pengajuan selesai untuk periode ini.',
        ctaLabel: dashLabel,
        ctaTo: dashRoute,
      };
    case 'OVERDUE':
      return {
        summary: 'Tenggat pengisian periode ini sudah lewat sehingga formulir terkunci. Hubungi Admin bila unit Anda masih perlu melengkapi data.',
        ctaLabel: dashLabel,
        ctaTo: dashRoute,
      };
    case 'DRAFT':
      return {
        summary: `Draf Anda sudah tersimpan otomatis. Lanjutkan pengisian mulai dari indikator ${firstCode}, lengkapi buktinya, lalu kirim ke Admin.`,
        ctaLabel: inputLabel,
        ctaTo: inputRoute,
      };
    default:
      return {
        summary: `Mulai dari indikator ${firstCode}. ${isDateFirst ? 'Isi tanggalnya' : 'Isi angkanya'}, lalu lampirkan bukti.`,
        ctaLabel: inputLabel,
        ctaTo: inputRoute,
      };
  }
}

export function buildUnitPrimarySteps(sampleItem, { isSpi = false } = {}) {
  const code = sampleItem?.code || 'D.3';
  const menuName = isSpi ? 'Input Mandiri KPI SPI' : 'Inputan KPI';
  const hasB3OrB4 = code === 'B.3' || code === 'B.4';
  const isSectionD = code.startsWith('D.');

  const formatNote = hasB3OrB4
    ? 'Gunakan tanda koma untuk desimal (contoh: 3,5). Tulis angka ribuan tanpa titik (contoh: 1500, bukan 1.500). Indikator B.3 memakai skala 0 sampai 4, sedangkan B.4 memakai skala 0 sampai 5.'
    : isSectionD
      ? 'Bagian D adalah pengurang nilai; penalti 0 berarti patuh penuh. Bila diminta tanggal kirim, tulis dengan format contoh 28-Nov-26. Untuk angka desimal, gunakan tanda koma (contoh: 3,5). Tulis angka ribuan tanpa titik (contoh: 1500, bukan 1.500).'
      : 'Gunakan tanda koma untuk angka desimal (contoh: 3,5). Tulis angka ribuan tanpa titik (contoh: 1500, bukan 1.500). Bila ada kolom tanggal, isi dengan format contoh 28-Nov-26.';

  return [
    {
      number: '01',
      title: `Buka menu ${menuName}`,
      action: `Pilih ${menuName} pada daftar menu di sisi kiri layar. Pastikan periode aktif di bagian atas sudah sesuai dan tab Tugas PIC Utama sedang aktif.`,
      successSign: `Indikator tugas unit Anda (diawali ${code}) tampil lengkap beserta kotak isian yang bisa diketik.`,
      commonMistake: 'Membuka periode arsip tahun sebelumnya yang terkunci, atau membuka tab Info Kolaborasi Co-PIC yang memang hanya untuk melihat.',
      snippetType: 'unit-open',
    },
    {
      number: '02',
      title: 'Isi angka pada kolom Isian',
      action: `Ketik angka realisasi sesuai label di setiap baris indikator Anda. ${formatNote} Draf tersimpan otomatis begitu Anda berhenti mengetik.`,
      successSign: 'Angka persentase capaian dan warna status langsung terhitung di sisi kanan baris tanpa perlu tombol simpan manual.',
      commonMistake: 'Menulis ribuan dengan titik seperti 1.500, mengisi angka penyebut dengan 0, atau melewati salah satu sub-baris pada indikator yang punya dua isian.',
      snippetType: 'unit-fill',
    },
    {
      number: '03',
      title: 'Lampirkan bukti pendukung',
      action: `Pada kolom Bukti Eviden & Catatan di baris ${code}, tekan Unggah PDF/Gambar untuk berkas PDF, PNG, JPG, atau WEBP maksimal 2 MB. Jika berkas lebih besar dari 2 MB, tekan Tautkan Link Bukti lalu tempel alamat dari Google Drive, OneDrive, SharePoint, Dropbox, atau itpln.ac.id. Tekan Simpan Bukti Baris ${code}.`,
      successSign: 'Judul berkas atau tautan langsung muncul pada daftar bukti baris tersebut.',
      commonMistake: 'Menempel tautan dari layanan di luar daftar yang disetujui, mengunggah berkas di atas 2 MB, atau lupa mengatur izin tautan agar bisa dibuka Admin dan SPI.',
      snippetType: 'unit-evidence',
    },
    {
      number: '04',
      title: 'Periksa ulang seluruh baris tugas',
      action: 'Tekan Lompat ke Isian Kosong untuk memastikan tidak ada angka wajib yang terlewat. Periksa apakah setiap indikator PIC Utama sudah memiliki bukti pendukung dan tambahkan keterangan singkat bila perlu.',
      successSign: 'Penghitung indikator terisi menunjukkan semua indikator PIC Utama sudah lengkap beserta buktinya.',
      commonMistake: 'Mengira catatan keterangan menggantikan bukti pendukung, atau menekan Kosongkan Draf padahal hanya ingin mengubah satu angka.',
      snippetType: 'unit-check',
    },
    {
      number: '05',
      title: 'Tekan Submit ke Sistem Pusat',
      action: 'Tekan tombol Submit ke Sistem Pusat, lalu setujui jendela konfirmasi pengiriman. Setelah dikirim, kotak isian terkunci sampai Admin meminta revisi.',
      successSign: 'Status di bagian atas berubah menjadi Menunggu Review Admin dan tombol kirim berubah menjadi status terkunci.',
      commonMistake: 'Berhenti setelah draf tersimpan otomatis tanpa menekan Submit ke Sistem Pusat, sehingga pengajuan belum masuk ke daftar pemeriksaan Admin.',
      snippetType: 'unit-submit',
    },
  ];
}

export const UNIT_REVISION_STEPS = Object.freeze([
  'Buka ikon lonceng di pojok kanan atas atau langsung buka Inputan KPI saat status berubah menjadi Perlu Revisi.',
  'Baca kotak catatan pemeriksaan dari Admin di bagian atas lembar dan pada baris bukti yang berstatus Ditolak.',
  'Ubah angka yang diminta atau hapus bukti yang ditolak lalu unggah berkas pengganti. Bukti yang sudah berstatus Terverifikasi tidak perlu diunggah ulang.',
  'Setelah semua catatan selesai diperbaiki, tekan Submit ke Sistem Pusat sekali lagi agar pengajuan kembali diperiksa Admin.',
]);

export const UNIT_PRIMARY_FAQS = Object.freeze([
  {
    q: 'Saya tidak bisa mengetik di kolom isian. Kenapa?',
    a: 'Periksa tiga hal: pastikan Anda berada di tab Tugas PIC Utama (bukan Info Kolaborasi Co-PIC), pastikan periode yang dipilih adalah periode aktif, dan pastikan status pengajuan belum Menunggu Review Admin, Disahkan Admin, atau Dikunci Final.',
  },
  {
    q: 'Tombol Submit ke Sistem Pusat ditolak saat saya tekan.',
    a: 'Baca pesan merah di bagian atas lembar untuk melihat indikator mana yang masih kosong atau belum memiliki bukti. Tekan Lompat ke Indikator Belum Lengkap agar layar langsung menuju baris yang perlu dilengkapi.',
  },
  {
    q: 'Tautan bukti saya ditolak oleh halaman.',
    a: 'Halaman hanya menerima tautan HTTPS dari Google Drive, OneDrive, SharePoint, Dropbox, atau itpln.ac.id. Untuk Google Drive, salin alamat berbagi lengkap agar ID berkas terbaca benar.',
  },
  {
    q: 'Berkas PDF atau gambar saya ukurannya lebih dari 2 MB.',
    a: 'Kecilkan ukuran berkas agar tidak melebihi 2 MB, atau simpan berkas di Google Drive, OneDrive, SharePoint, Dropbox, atau situs itpln.ac.id lalu tempel alamatnya lewat tombol Tautkan Link Bukti.',
  },
  {
    q: 'Admin atau SPI mengabarkan tidak bisa membuka tautan bukti saya.',
    a: 'Pengaturan izin akses berada di layanan penyimpanan Anda, bukan di aplikasi ini. Buka pengaturan berbagi berkas di Google Drive, OneDrive, atau Dropbox lalu ubah izinnya agar siapa saja yang memiliki tautan dapat melihat.',
  },
  {
    q: 'Saya sudah terlanjur menekan Submit ke Sistem Pusat, tetapi ada angka yang salah.',
    a: 'Setelah dikirim, isian terkunci otomatis agar tidak berubah saat diperiksa. Hubungi Admin supaya pengajuan unit Anda dikembalikan ke status Perlu Revisi, lalu perbaiki dan kirim ulang.',
  },
  {
    q: 'Tenggat pengisian sudah lewat dan formulir terkunci.',
    a: 'Formulir memang terkunci otomatis saat tenggat berakhir dan status menjadi Terlambat. Hubungi Admin jika unit Anda masih perlu waktu tambahan untuk melengkapi isian.',
  },
  {
    q: 'Saya lupa kata sandi akun unit.',
    a: 'Hubungi Admin untuk meminta reset kata sandi. Setelah mendapat kata sandi sementara, masuk seperti biasa lalu buat kata sandi baru saat layar memintanya.',
  },
]);

export const UNIT_COPIC_FAQS = Object.freeze([
  {
    q: 'Kenapa unit saya tidak punya kolom isian yang bisa diketik?',
    a: 'Pada periode ini seluruh indikator yang melibatkan unit Anda berstatus Co-PIC. Hanya unit PIC Utama yang mengisi angka dan melampirkan bukti.',
  },
  {
    q: 'Kapan angka capaian dan bukti dari PIC Utama bisa saya lihat?',
    a: 'Angka capaian, catatan resmi, dan bukti pendukung dari PIC Utama muncul di layar Anda setelah pengajuan PIC Utama berstatus Disahkan Admin atau Dikunci Final.',
  },
  {
    q: 'Bagaimana kalau saya melihat angka PIC Utama perlu perbaikan?',
    a: 'Anda tidak bisa mengedit isian milik PIC Utama secara langsung. Sampaikan masukan ke PIC Utama terkait atau ke Admin agar diperbaiki sebelum dikunci final.',
  },
  {
    q: 'Saya lupa kata sandi akun unit.',
    a: 'Hubungi Admin untuk meminta reset kata sandi. Gunakan kata sandi sementara tersebut untuk masuk, lalu ganti dengan kata sandi baru milik unit Anda.',
  },
]);

export const SPI_REVIEW_STEPS = Object.freeze([
  {
    number: '01',
    title: 'Buka Dashboard Rekapitulasi',
    action: 'Pilih menu Dashboard Rekapitulasi di sisi kiri. Pilih periode yang ingin diperiksa, lalu saring menurut PIC atau status pemeriksaan bila perlu.',
    successSign: 'Tabel rekapitulasi menampilkan daftar indikator beserta jumlah unit yang sudah disahkan Admin.',
    commonMistake: 'Mencari pengajuan unit yang masih berstatus Menunggu Review Admin. Data unit lain baru muncul di SPI setelah disahkan Admin.',
    snippetType: 'spi-review',
  },
  {
    number: '02',
    title: 'Periksa bukti dan tetapkan status pemeriksaan',
    action: 'Buka pratinjau berkas atau tautan bukti di baris indikator, lalu pilih status pemeriksaan: Belum Diperiksa, Sesuai Bukti, Perlu Klarifikasi, atau Temuan Audit.',
    successSign: 'Status pemeriksaan pada baris berubah dan jumlah indikator diperiksa di bagian atas bertambah.',
    commonMistake: 'Mencoba mengubah status pemeriksaan pada indikator milik unit yang sudah Dikunci Final atau pada periode arsip.',
    snippetType: 'spi-status',
  },
  {
    number: '03',
    title: 'Tulis catatan pemeriksaan dan unduh arsip',
    action: 'Tambahkan Catatan SPI pada indikator bila ada klarifikasi atau temuan; menyimpan catatan tidak mengubah status pemeriksaan. Gunakan Ekspor Excel (.xlsx), Ekspor PDF (.pdf), Manifest Eviden (.csv), atau Unduh Berkas Eviden (.zip) untuk dokumentasi.',
    successSign: 'Catatan tersimpan pada baris indikator dengan status pemeriksaan tetap, dan berkas ekspor terunduh ke perangkat Anda.',
    commonMistake: 'Mengira menulis Catatan SPI otomatis mengubah status pemeriksaan menjadi Sesuai Bukti atau Temuan Audit.',
    snippetType: 'spi-export',
  },
]);

export const SPI_FAQS = Object.freeze([
  {
    q: 'Kenapa data salah satu unit belum tampil di Dashboard Rekapitulasi?',
    a: 'Halaman SPI hanya menampilkan pengajuan yang sudah berstatus Disahkan Admin atau Dikunci Final. Jika unit belum mengirim atau Admin membatalkan pengesahan rekapitulasi, datanya disembunyikan otomatis.',
  },
  {
    q: 'Kenapa pilihan status pemeriksaan pada suatu baris tidak bisa diubah?',
    a: 'Status pemeriksaan terkunci apabila periode sudah diarsipkan, pengajuan unit sudah berstatus Dikunci Final oleh Admin, atau pengesahan rekapitulasi periode sedang dibuka kembali oleh Admin.',
  },
  {
    q: 'Apakah menulis atau menghapus Catatan SPI ikut mengubah status pemeriksaan?',
    a: 'Tidak. Catatan SPI disimpan terpisah sehingga status pemeriksaan tetap pada pilihan yang Anda tetapkan sebelumnya.',
  },
  {
    q: 'Bagaimana cara mengunduh seluruh bukti unit dalam satu berkas?',
    a: 'Tekan Unduh Berkas Eviden (.zip) di bagian atas Dashboard Rekapitulasi. Satu berkas ZIP akan terunduh berisi seluruh berkas bukti tervalidasi beserta daftar MANIFEST_EVIDEN.csv.',
  },
  {
    q: 'Di mana SPI mengisi indikator kinerja milik unit SPI sendiri?',
    a: 'Buka menu Input Mandiri KPI SPI. Gunakan tab Tugas PIC Utama untuk mengisi indikator D.6 dan melampirkan bukti, lalu tekan Submit ke Sistem Pusat. Tab Info Kolaborasi Co-PIC menampilkan pemantauan indikator D.5.',
  },
  {
    q: 'Saya lupa kata sandi akun SPI.',
    a: 'Hubungi Admin untuk meminta reset kata sandi. Masuk memakai kata sandi sementara lalu ubah kata sandi baru melalui layar penggantian kata sandi.',
  },
]);

export const ADMIN_CYCLE_STEPS = Object.freeze([
  {
    number: '01',
    title: 'Siapkan periode, tenggat, dan tabel KPI',
    action: 'Buka Periode & Tenggat lalu tekan Tambah Periode Baru atau ubah jadwal tenggat lalu tekan Simpan Perubahan. Lanjutkan ke Desainer Tabel KPI untuk menyesuaikan indikator, bobot, rumus, dan PIC, lalu tekan Sinkronkan Master Tabel atau Buka & Kirim agar periode aktif terbuka bagi seluruh unit.',
    successSign: 'Status periode menjadi Aktif (Terbuka) dan seluruh akun unit menerima lembar formulir periode tersebut.',
    commonMistake: 'Menekan Buka & Kirim pada periode draft tanpa membaca dialog konfirmasi, padahal aksi tersebut akan mengarsipkan periode aktif sebelumnya.',
    snippetType: 'admin-prepare',
  },
  {
    number: '02',
    title: 'Pantau unit yang belum mengirim dan kirim Siaran Realtime',
    action: 'Buka Pusat Review & Pengesahan untuk melihat unit mana saja yang masih Belum Mengirim atau Sedang Dikerjakan. Bila perlu mengingatkan unit, tekan tombol Siaran Realtime di bilah atas, pilih sasaran semua unit atau unit tertentu, lalu kirim.',
    successSign: 'Pesan siaran muncul di layar unit sasaran dan daftar konfirmasi baca di jendela siaran mulai terisi.',
    commonMistake: 'Lupa menghentikan siaran lama setelah tenggat berlalu sehingga pesan pengumuman lama tetap terpasang di layar unit.',
    snippetType: 'admin-broadcast',
  },
  {
    number: '03',
    title: 'Periksa isian dan bukti, minta revisi bila perlu',
    action: 'Di Pusat Review & Pengesahan, buka baris unit yang berstatus Menunggu Review Admin lewat tombol Tinjau, Edit & Revisi. Periksa angka dan buka bukti pendukungnya, tekan Verifikasi Semua Bukti bila seluruh bukti cocok, atau tulis catatan lalu tekan Minta Revisi jika ada yang harus diperbaiki unit.',
    successSign: 'Status bukti berubah menjadi Terverifikasi, atau status unit berubah menjadi Perlu Revisi dan lembar unit terbuka kembali.',
    commonMistake: 'Menekan Minta Revisi tanpa menulis catatan yang menyebutkan nomor indikator atau dokumen mana yang perlu diperbaiki.',
    snippetType: 'admin-review',
  },
  {
    number: '04',
    title: 'Sahkan pengajuan supaya SPI bisa memeriksa',
    action: 'Tekan Sahkan Pengajuan pada unit yang sudah lengkap, atau tekan Sahkan Seluruh Pengajuan Terkirim untuk menyetujui seluruh pengajuan yang sudah masuk sekaligus. Jika masih ditemukan kesalahan, gunakan Batal Sahkan.',
    successSign: 'Status unit berubah menjadi Disahkan Admin dan datanya langsung muncul di Dashboard Rekapitulasi akun SPI.',
    commonMistake: 'Langsung menekan Kunci Final sebelum SPI selesai memeriksa bukti, padahal status Kunci Final menutup perubahan pemeriksaan SPI.',
    snippetType: 'admin-approve',
  },
  {
    number: '05',
    title: 'Kunci Final dan ekspor laporan akhir',
    action: 'Setelah pemeriksaan SPI selesai, tekan Kunci Final pada unit terkait agar data tidak berubah lagi. Buka Dashboard Eksekutif KPI atau Pusat Review & Pengesahan lalu tekan Ekspor Excel atau Ekspor PDF untuk mengunduh laporan resmi lengkap dengan keterangan pencetak serta waktu cetak.',
    successSign: 'Status unit menjadi Dikunci Final dan dokumen .xlsx atau .pdf resmi terunduh dengan skor konsolidasi yang cocok.',
    commonMistake: 'Mencetak laporan sebelum seluruh unit disahkan sehingga skor masih bersifat sementara.',
    snippetType: 'admin-final',
  },
]);

export const ADMIN_OCCASIONAL_TASKS = Object.freeze([
  {
    title: 'Mengelola pengguna dan mereset kata sandi',
    route: '/internal/users',
    routeLabel: 'Buka Manajemen Pengguna',
    body: 'Buka Manajemen Pengguna untuk menambah akun lewat Tambah Akun Baru, mengubah kode PIC lewat Edit, atau menonaktifkan akun lewat Nonaktifkan. Hanya boleh ada satu akun Admin aktif. Jika ada pengguna lupa sandi, tekan Reset pada baris akun tersebut lalu serahkan kata sandi sementara yang muncul sekali saja; pengguna akan diminta mengganti sandi saat login berikutnya.',
  },
  {
    title: 'Menyalakan atau mematikan Mode Pemeliharaan',
    route: '/internal/admin/governance?tab=settings',
    routeLabel: 'Buka Kebijakan Sistem',
    body: 'Buka Kebijakan Sistem, ubah pilihan Mode pemeliharaan sistem beserta pesannya, lalu tekan Simpan Kebijakan Sistem. Perubahan belum berlaku sebelum tombol Simpan Kebijakan Sistem ditekan. Saat aktif, hanya Admin yang bisa masuk dan sesi non-Admin yang sedang aktif dikeluarkan otomatis.',
  },
  {
    title: 'Menelusuri Audit Trail',
    route: '/internal/admin/governance?tab=audit',
    routeLabel: 'Buka Audit Trail',
    body: 'Buka Audit Trail untuk melihat riwayat login, perubahan tabel KPI, keputusan pengesahan, dan siaran. Saring menurut jenis aksi, pelaku, atau rentang tanggal (filter satu hari penuh berlaku dari awal sampai akhir tanggal), lalu tekan Unduh Log Audit CSV bila perlu arsip.',
  },
]);

export const ADMIN_HIGH_RISK_WARNINGS = Object.freeze([
  {
    title: 'Reset Data Periode',
    detail: 'Menghapus permanen seluruh pengajuan, draf, dan bukti unit pada periode yang dipilih setelah Anda mengetik kata RESET. Gunakan hanya untuk pembersihan uji coba atau mengulang siklus dari kosong.',
  },
  {
    title: 'Kunci Final',
    detail: 'Mengunci pengajuan sehingga unit tidak bisa mengubahnya dan SPI tidak bisa mengubah status pemeriksaan. Pastikan pemeriksaan SPI selesai dulu. Bila terpaksa dibuka lagi, Admin dapat memakai Batal Sahkan.',
  },
  {
    title: 'Menghapus pengguna',
    detail: 'Menghapus akun tambahan secara permanen dari daftar pengguna. Bila akun hanya perlu dihentikan sementara, gunakan tombol Nonaktifkan.',
  },
]);

export const ADMIN_FAQS = Object.freeze([
  {
    q: 'Unit melapor tidak bisa mengisi indikatornya di Inputan KPI.',
    a: 'Periksa di Periode & Tenggat apakah periode berstatus Active dengan input terbuka dan tenggat belum lewat. Periksa juga di Manajemen Pengguna apakah kode PIC pada akun unit sudah cocok dengan kolom PIC Utama di Desainer Tabel KPI.',
  },
  {
    q: 'Saya sudah menyalakan Mode Pemeliharaan, tetapi unit masih bisa masuk.',
    a: 'Pastikan Anda sudah menekan tombol Simpan Kebijakan Sistem di bagian bawah halaman Kebijakan Sistem. Mengubah sakelar saja tanpa menyimpan belum menerapkan Mode Pemeliharaan.',
  },
  {
    q: 'Saya keliru mengesahkan pengajuan unit yang ternyata masih perlu revisi.',
    a: 'Buka Pusat Review & Pengesahan lalu tekan Batal Sahkan pada unit tersebut. Data unit akan ditarik dari tampilan SPI dan formulir unit terbuka kembali untuk diperbaiki.',
  },
  {
    q: 'Bagaimana cara melihat panduan seperti yang dilihat salah satu unit?',
    a: 'Gunakan pilihan "Lihat panduan sebagai" di bagian atas halaman ini. Tampilan panduan akan berganti menyesuaikan akun pilihan tanpa mengubah akun login Anda dan tanpa menampilkan data pengajuan asli unit tersebut.',
  },
  {
    q: 'Apakah menghapus atau mereset data periode bisa dibatalkan?',
    a: 'Tidak. Reset Data Periode membersihkan seluruh pengajuan, draf, dan berkas bukti pada periode terpilih secara permanen, sementara templat indikator dan daftar pengguna tetap dipertahankan.',
  },
]);

export const PIMPINAN_GUIDE_STEPS = Object.freeze([
  {
    number: '01',
    title: 'Baca skor institusi dan keterisian indikator',
    action: 'Buka Dashboard Eksekutif KPI untuk melihat skor total institusi (maksimal 100 poin dari Bagian A, B, dan C dikurangi penalti Bagian D) serta jumlah indikator yang sudah terisi.',
    successSign: 'Angka skor institusi, total positif A-C, penalti Bagian D, dan ringkasan jumlah indikator Hijau, Kuning, dan Merah tampil di bagian atas layar.',
    commonMistake: 'Menganggap skor saat siklus berjalan sudah final. Skor masih bersifat sementara selama masih ada unit yang belum mengirim atau belum disahkan Admin.',
    snippetType: 'pimpinan-score',
  },
  {
    number: '02',
    title: 'Saring menurut periode, perspektif, atau warna status',
    action: 'Gunakan pilihan Periode untuk membandingkan tahun berjalan dengan arsip sebelumnya. Gunakan filter Perspektif (A sampai D) dan Status Warna (Hijau, Kuning, Merah, atau Belum Diisi) untuk langsung menyorot indikator yang perlu perhatian.',
    successSign: 'Daftar indikator di bawah filter langsung mengerucut sesuai pilihan Anda.',
    commonMistake: 'Lupa mengembalikan filter Status Warna ke Semua Status setelah selesai meninjau indikator merah.',
    snippetType: 'pimpinan-filter',
  },
  {
    number: '03',
    title: 'Beralih antara Matriks Indikator dan Ringkasan Agregat',
    action: 'Pilih Matriks Indikator untuk melihat capaian dan warna status tiap indikator beserta PIC penanggung jawabnya, atau pilih Ringkasan Agregat untuk melihat rekap per perspektif A sampai D.',
    successSign: 'Tampilan tabel berganti antara rincian per indikator dan rekap per perspektif.',
    commonMistake: 'Mencari rincian angka isian atau berkas bukti di tampilan Pimpinan. Akun Pimpinan memang disiapkan ringkas hanya untuk pemantauan capaian dan warna status.',
    snippetType: 'pimpinan-mode',
  },
]);

export const PIMPINAN_FAQS = Object.freeze([
  {
    q: 'Kenapa skor institusi masih 0 atau masih berubah dari hari ke hari?',
    a: 'Skor institusi bersifat sementara selama periode evaluasi masih berjalan. Nilai akan terus bergerak seiring unit kerja mengirim capaian dan Admin mengesahkannya hingga seluruh pengajuan selesai dikunci final.',
  },
  {
    q: 'Kenapa tidak ada tombol ubah angka atau berkas bukti di akun Pimpinan?',
    a: 'Akun Pimpinan disiapkan khusus hanya lihat agar fokus memantau skor institusi, progres keterisian, dan sebaran indikator Hijau, Kuning, dan Merah. Pemeriksaan angka rincian dan berkas bukti ditangani oleh Admin dan SPI.',
  },
  {
    q: 'Bagaimana cara melihat indikator yang berstatus merah saja?',
    a: 'Di Dashboard Eksekutif KPI, ubah filter Status Warna menjadi Merah (< 90%). Daftar indikator di bawahnya akan langsung menampilkan indikator yang masih berada di bawah standar target.',
  },
  {
    q: 'Apa arti angka negatif pada Bagian D?',
    a: 'Bagian D adalah faktor pengurang nilai kepatuhan. Angka 0 berarti patuh penuh tanpa pengurangan, sedangkan angka negatif mengurangi total skor institusi.',
  },
  {
    q: 'Saya lupa kata sandi akun Pimpinan.',
    a: 'Hubungi Admin untuk meminta reset kata sandi. Gunakan kata sandi sementara tersebut untuk masuk, lalu buat kata sandi baru saat diminta.',
  },
]);

export function buildAccountSecurityItems(role) {
  const profileLabel = role === 'superadmin_prp'
    ? 'Profil Admin'
    : role === 'pimpinan'
      ? 'Profil Pimpinan'
      : 'Profil Unit';

  const items = [
    {
      title: 'Mengganti kata sandi sendiri',
      body: `Buka menu ${profileLabel} di sisi kiri layar, masuk ke bagian Ubah Kata Sandi, isi kata sandi lama dan kata sandi baru, lalu tekan Perbarui Kata Sandi.`,
    },
    {
      title: 'Keluar dari perangkat lain',
      body: `Jika Anda pernah masuk di komputer lain atau melihat peringatan sesi ganda, buka ${profileLabel} lalu tekan Akhiri Sesi Perangkat Lain. Perangkat yang sedang Anda pakai tetap masuk. Tekan Keluar dari Semua Sesi hanya bila Anda ingin keluar dari semua perangkat, termasuk yang ini.`,
    },
  ];

  if (role !== 'pimpinan') {
    items.push({
      title: 'Membaca notifikasi dan pengumuman',
      body: 'Pemberitahuan baru muncul beberapa detik di pojok layar dan tetap tersimpan pada ikon lonceng di kanan atas sampai Anda menandainya sudah dibaca. Jika ada pengumuman penting dari Admin di bagian atas layar, baca pesannya lalu tekan tombol konfirmasi baca.',
    });
  }

  return items;
}
