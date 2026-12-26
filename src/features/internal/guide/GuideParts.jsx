import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronDown,
  ChevronUp,
  List,
  Printer,
  TriangleAlert,
} from 'lucide-react';

export function GuideToc({ items = [], activeId = '', onSelect, onPrint }) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLinkClick = (event, id) => {
    event.preventDefault();
    setMobileOpen(false);
    onSelect?.(id);
  };

  return (
    <>
      <div className="guide-mobile-toc guide-print-hide">
        <button
          type="button"
          className="guide-mobile-toc-toggle"
          aria-expanded={mobileOpen}
          aria-controls="guide-mobile-toc-list"
          onClick={() => setMobileOpen((prev) => !prev)}
        >
          <span className="guide-mobile-toc-label">
            <List size={16} aria-hidden="true" />
            <span>Daftar isi</span>
          </span>
          {mobileOpen ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
        </button>
        {mobileOpen && (
          <nav id="guide-mobile-toc-list" aria-label="Daftar isi panduan" className="guide-mobile-toc-panel">
            <ol className="guide-toc-list">
              {items.map((item) => (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    className={`guide-toc-link ${activeId === item.id ? 'is-active' : ''}`}
                    aria-current={activeId === item.id ? 'location' : undefined}
                    onClick={(event) => handleLinkClick(event, item.id)}
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        )}
      </div>

      <aside className="guide-toc guide-print-hide">
        <nav aria-label="Daftar isi panduan" className="guide-toc-sticky">
          <div className="guide-toc-heading">Daftar isi</div>
          <ol className="guide-toc-list">
            {items.map((item) => (
              <li key={item.id}>
                <a
                  href={`#${item.id}`}
                  className={`guide-toc-link ${activeId === item.id ? 'is-active' : ''}`}
                  aria-current={activeId === item.id ? 'location' : undefined}
                  onClick={(event) => handleLinkClick(event, item.id)}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ol>
          <div className="guide-toc-actions">
            <button type="button" className="guide-btn-secondary" onClick={onPrint}>
              <Printer size={15} aria-hidden="true" />
              <span>Cetak panduan</span>
            </button>
          </div>
        </nav>
      </aside>
    </>
  );
}

export function GuideAssignmentList({
  primary = [],
  collaboration = [],
  isCoPicOnly = false,
  isSpi = false,
}) {
  return (
    <div className="guide-assignments">
      {!isCoPicOnly && (
        <div className="guide-assign-group">
          <h3 className="guide-subheading">
            {isSpi
              ? `Indikator yang diisi sendiri oleh SPI (${primary.length} indikator)`
              : `Tugas PIC Utama Anda (${primary.length} indikator)`}
          </h3>
          {primary.length > 0 ? (
            <div className="guide-ledger" role="region" aria-label="Daftar indikator PIC Utama">
              <div className="guide-ledger-head" aria-hidden="true">
                <span>Kode</span>
                <span>Indikator dan Target</span>
                <span>Isian yang Diminta</span>
                <span>Cara Mengisi</span>
              </div>
              {primary.map((item) => (
                <div className="guide-ledger-row" key={item.id || item.code}>
                  <div className="guide-ledger-cell guide-ledger-code" data-label="Kode">
                    <strong>{item.code}</strong>
                    {item.weight && (
                      <span className="guide-ledger-weight">
                        {item.code.startsWith('D.') ? `Penalti maks. ${item.weight}` : `Bobot ${item.weight}`}
                      </span>
                    )}
                  </div>
                  <div className="guide-ledger-cell" data-label="Indikator dan Target">
                    <div className="guide-ledger-name">{item.name}</div>
                    {(item.target || item.unit) && (
                      <div className="guide-ledger-meta">
                        Target: {item.target || '-'}{item.unit && item.unit !== '-' ? ` ${item.unit}` : ''}
                      </div>
                    )}
                  </div>
                  <div className="guide-ledger-cell" data-label="Isian yang Diminta">
                    {item.fields.length > 0 ? (
                      <ul className="guide-field-list">
                        {item.fields.map((fieldLabel, idx) => (
                          <li key={`${item.code}-f-${idx}`}>{fieldLabel}</li>
                        ))}
                      </ul>
                    ) : (
                      <span>Sesuai baris formulir</span>
                    )}
                  </div>
                  <div className="guide-ledger-cell" data-label="Cara Mengisi">
                    {item.help}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="guide-body-text">
              Belum ada indikator PIC Utama yang ditetapkan ke kode PIC unit Anda pada formulir periode aktif. Hubungi Admin bila penetapan PIC perlu diperbarui.
            </p>
          )}
        </div>
      )}

      {collaboration.length > 0 && (
        <div className="guide-assign-group">
          {!isCoPicOnly && (
            <h3 className="guide-subheading">
              Indikator yang dipantau sebagai Co-PIC ({collaboration.length} indikator)
            </h3>
          )}
          <p className="guide-muted-note">
            Daftar di bawah hanya untuk dipantau. Anda tidak perlu mengisi angka atau mengunggah bukti karena pengisian dilakukan oleh unit PIC Utama masing-masing.
          </p>
          <div className="guide-ledger guide-ledger-compact" role="region" aria-label="Daftar indikator Co-PIC yang dipantau">
            <div className="guide-ledger-head" aria-hidden="true">
              <span>Kode</span>
              <span>Indikator</span>
              <span>PIC Utama Pengisi</span>
            </div>
            {collaboration.map((item) => (
              <div className="guide-ledger-row" key={item.id || item.code}>
                <div className="guide-ledger-cell guide-ledger-code" data-label="Kode">
                  <strong>{item.code}</strong>
                </div>
                <div className="guide-ledger-cell" data-label="Indikator">
                  <div className="guide-ledger-name">{item.name}</div>
                </div>
                <div className="guide-ledger-cell" data-label="Keterangan">
                  Hanya dipantau, diisi oleh <strong>{item.primaryPic || 'PIC Utama'}</strong>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function GuideVisualSnippet({ type, sampleItem, unitLabel = '', isSpi = false }) {
  const code = sampleItem?.code || (isSpi ? 'D.6' : 'D.3');
  const name = sampleItem?.name || 'Indikator KPI unit Anda';
  const field1 = sampleItem?.fields?.[0] || 'Realisasi indikator';
  const field2 = sampleItem?.fields?.[1] || '';
  const target = sampleItem?.target ? `${sampleItem.target}${sampleItem.unit && sampleItem.unit !== '-' ? ` ${sampleItem.unit}` : ''}` : '100%';
  const primaryPic = sampleItem?.primaryPic || 'PIC Utama';
  const isDateField = code === 'D.1' || code === 'D.2' || code === 'D.3';

  if (type === 'unit-open') {
    const activeTabLabel = isSpi ? 'Tugas PIC Utama (1)' : 'Tugas PIC Utama';
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-bar">
            <span className="guide-mock-item">
              <span className="guide-pin">1</span>
              <span className="guide-mock-select">Periode: Tahun Akademik Aktif</span>
            </span>
            <span className="guide-mock-tabs">
              <span className="guide-pin">2</span>
              <span className="guide-mock-tab is-on">{activeTabLabel}</span>
              <span className="guide-mock-tab">Info Kolaborasi Co-PIC</span>
            </span>
          </div>
          <div className="guide-mock-row-preview">
            <span className="guide-mock-code">{code}</span>
            <span className="guide-mock-title">{name}</span>
            <span className="guide-mock-note">
              <span className="guide-pin">3</span>
              Siap diisi
            </span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Pastikan periode aktif yang dipilih sudah benar dan berstatus terbuka.</li>
          <li>Pastikan tab Tugas PIC Utama aktif agar baris yang bisa diisi muncul.</li>
          <li>Baris indikator milik unit Anda (contoh: {code}) siap diisi langsung di kolom Isian.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'unit-fill') {
    const isSectionD = code.startsWith('D.');
    const placeholder1 = isDateField ? 'Contoh: 28-Nov-26' : (code === 'B.3' || code === 'B.4' ? 'Contoh: 3,5' : 'Ketik angka realisasi');
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-grid">
            <div className="guide-mock-col">
              <div className="guide-mock-th">Indikator</div>
              <div className="guide-mock-code">{code}</div>
              <div className="guide-mock-title">{name}</div>
              <div className="guide-mock-sub">Target: {target}</div>
            </div>
            <div className="guide-mock-col">
              <div className="guide-mock-th">Isian <span className="guide-pin">1</span></div>
              <div className="guide-mock-field-label">{field1}</div>
              <div className="guide-mock-input">{placeholder1}</div>
              {field2 && (
                <>
                  <div className="guide-mock-field-label">{field2}</div>
                  <div className="guide-mock-input">{isDateField ? 'Contoh: 22-Jan-27' : 'Ketik angka kedua'}</div>
                </>
              )}
            </div>
            <div className="guide-mock-col">
              <div className="guide-mock-th">Capaian <span className="guide-pin">2</span></div>
              <div className="guide-mock-score">{isSectionD ? 'Contoh: Penalti 0' : 'Contoh: 100%'}</div>
              <div className="guide-mock-status-green">{isSectionD ? 'Patuh penuh' : 'Hijau (Tercapai)'}</div>
              <div className="guide-mock-sub"><span className="guide-pin">3</span> Tersimpan otomatis</div>
            </div>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Ketik angka realisasi (desimal pakai koma) atau tanggal kirim sesuai label baris {code}.</li>
          <li>Persentase capaian dan warna status terhitung langsung saat angka diisi.</li>
          <li>Draf tersimpan otomatis sehingga aman bila Anda berpindah halaman sementara.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'unit-evidence') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-ev-actions">
            <span className="guide-mock-btn"><span className="guide-pin">1</span> Unggah PDF/Gambar</span>
            <span className="guide-mock-btn is-selected"><span className="guide-pin">2</span> Tautkan Link Bukti</span>
          </div>
          <div className="guide-mock-composer">
            <div className="guide-mock-composer-head">
              <span>Tautkan Link Bukti (Google Drive, OneDrive, SharePoint, Dropbox, atau itpln.ac.id)</span>
              <span className="guide-mock-btn-sm">Batal</span>
            </div>
            <div className="guide-mock-input">Judul bukti: Dokumen pendukung {code}</div>
            <div className="guide-mock-input">https://drive.google.com/file/d/...</div>
            <div className="guide-mock-btn-primary"><span className="guide-pin">3</span> Simpan Bukti Baris {code}</div>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Pilih Unggah PDF/Gambar untuk berkas PDF, PNG, JPG, atau WEBP maksimal 2 MB.</li>
          <li>Pilih Tautkan Link Bukti untuk berkas di atas 2 MB dari 5 layanan yang disetujui.</li>
          <li>Tekan Simpan Bukti Baris {code} agar bukti menempel pada indikator ini.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'unit-check') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-bar">
            <span className="guide-mock-item">
              <span className="guide-pin">1</span>
              <span className="guide-mock-title">Indikator {code} terisi lengkap · 1 bukti terpasang</span>
            </span>
            <span className="guide-mock-ev-actions">
              <span className="guide-mock-btn"><span className="guide-pin">2</span> Lompat ke Isian Kosong</span>
              <span className="guide-mock-btn"><span className="guide-pin">3</span> Kosongkan Draf</span>
            </span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Pastikan semua baris tugas sudah punya angka capaian dan bukti pendukung.</li>
          <li>Tekan Lompat ke Isian Kosong untuk melompat cepat ke sel wajib yang masih kosong.</li>
          <li>Jangan tekan Kosongkan Draf kecuali Anda memang ingin menghapus seluruh draf.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'unit-submit') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-bar">
            <span className="guide-mock-btn-primary"><span className="guide-pin">1</span> Submit ke Sistem Pusat</span>
            <span className="guide-mock-item">
              <span className="guide-pin">2</span>
              <span className="guide-mock-status-navy">Status: Menunggu Review Admin</span>
            </span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Tekan Submit ke Sistem Pusat setelah semua angka dan bukti selesai diperiksa.</li>
          <li>Begitu status berubah menjadi Menunggu Review Admin, pengiriman sudah tercatat dan isian terkunci.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'copic-monitor') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-bar">
            <span className="guide-mock-tab is-on"><span className="guide-pin">1</span> Info Kolaborasi Co-PIC</span>
            <span className="guide-mock-sub">Hanya lihat ({unitLabel || 'Unit Co-PIC'})</span>
          </div>
          <div className="guide-mock-row-preview">
            <span className="guide-mock-code">{code}</span>
            <span className="guide-mock-title">{name}</span>
            <span className="guide-mock-status-green">
              <span className="guide-pin">2</span> PIC Utama ({primaryPic}): Disahkan Admin
            </span>
          </div>
          <div className="guide-mock-sub" style={{ marginTop: '0.5rem' }}>
            <span className="guide-pin">3</span> Bukti dan catatan resmi dari {primaryPic} tampil di baris ini setelah disahkan Admin.
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Buka Dashboard KPI Unit atau tab Info Kolaborasi Co-PIC di menu Inputan KPI.</li>
          <li>Pantau status pengesahan dari unit PIC Utama ({primaryPic}).</li>
          <li>Setelah berstatus Disahkan Admin, angka capaian, catatan, dan bukti dapat dibuka dari baris tersebut.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'spi-review') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-bar">
            <span className="guide-mock-select"><span className="guide-pin">1</span> Periode: Tahun Akademik Aktif</span>
            <span className="guide-mock-select"><span className="guide-pin">2</span> Filter PIC: Semua PIC</span>
            <span className="guide-mock-select"><span className="guide-pin">3</span> Status: Semua Status Pemeriksaan</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Pilih periode yang sedang diaudit pada pemilih periode.</li>
          <li>Saring daftar berdasarkan kode PIC unit jika ingin memeriksa satu unit per sesi.</li>
          <li>Gunakan filter status pemeriksaan untuk menemukan indikator yang masih Belum Diperiksa.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'spi-status') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-row-preview">
            <span className="guide-mock-code">A.1a</span>
            <span className="guide-mock-btn-sm"><span className="guide-pin">1</span> Pratinjau Bukti</span>
            <span className="guide-mock-select"><span className="guide-pin">2</span> Sesuai Bukti</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Buka pratinjau berkas atau tautan bukti untuk mencocokkan angka realisasi unit.</li>
          <li>Pilih status pemeriksaan: Belum Diperiksa, Sesuai Bukti, Perlu Klarifikasi, atau Temuan Audit.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'spi-export') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-ev-actions">
            <span className="guide-mock-btn-primary"><span className="guide-pin">1</span> Ekspor Excel (.xlsx)</span>
            <span className="guide-mock-btn">Ekspor PDF (.pdf)</span>
            <span className="guide-mock-btn"><span className="guide-pin">2</span> Manifest Eviden (.csv)</span>
            <span className="guide-mock-btn"><span className="guide-pin">3</span> Unduh Berkas Eviden (.zip)</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Unduh rekap angka dan status pemeriksaan dalam format Excel atau PDF resmi.</li>
          <li>Unduh Manifest Eviden (.csv) untuk daftar seluruh dokumen tervalidasi.</li>
          <li>Tekan Unduh Berkas Eviden (.zip) untuk mengunduh semua berkas fisik sekaligus beserta manifestnya.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'admin-prepare') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-ev-actions">
            <span className="guide-mock-btn"><span className="guide-pin">1</span> Tambah Periode Baru</span>
            <span className="guide-mock-btn"><span className="guide-pin">2</span> Sinkronkan Master Tabel</span>
            <span className="guide-mock-btn-primary"><span className="guide-pin">3</span> Buka &amp; Kirim</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Buat periode dan tetapkan tenggat di menu Periode &amp; Tenggat.</li>
          <li>Sesuaikan baris, rumus, dan PIC di Desainer Tabel KPI lalu simpan dengan Sinkronkan Master Tabel.</li>
          <li>Tekan Buka &amp; Kirim saat periode siap dibuka ke seluruh unit kerja.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'admin-broadcast') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-bar">
            <span className="guide-mock-btn-primary"><span className="guide-pin">1</span> Siaran Realtime</span>
            <span className="guide-mock-sub"><span className="guide-pin">2</span> Sasaran: Semua Unit / PIC Tertentu</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Tekan Siaran Realtime di bilah atas halaman internal.</li>
          <li>Pilih sasaran seluruh unit atau unit PIC tertentu yang belum mengirim, lalu pantau konfirmasi bacanya.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'admin-review') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-ev-actions">
            <span className="guide-mock-btn"><span className="guide-pin">1</span> Tinjau, Edit &amp; Revisi</span>
            <span className="guide-mock-btn"><span className="guide-pin">2</span> Verifikasi Semua Bukti</span>
            <span className="guide-mock-btn"><span className="guide-pin">3</span> Minta Revisi</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Buka pengajuan unit yang masuk di Pusat Review &amp; Pengesahan.</li>
          <li>Periksa berkas dan tekan Verifikasi Semua Bukti bila seluruh dokumen sudah sesuai.</li>
          <li>Tulis catatan perbaikan yang jelas lalu tekan Minta Revisi jika unit harus memperbaiki datanya.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'admin-approve') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-ev-actions">
            <span className="guide-mock-btn-primary"><span className="guide-pin">1</span> Sahkan Pengajuan</span>
            <span className="guide-mock-btn"><span className="guide-pin">2</span> Sahkan Seluruh Pengajuan Terkirim</span>
            <span className="guide-mock-btn"><span className="guide-pin">3</span> Batal Sahkan</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Tekan Sahkan Pengajuan untuk menyetujui satu unit agar tampil di SPI.</li>
          <li>Gunakan Sahkan Seluruh Pengajuan Terkirim untuk mengesahkan semua pengajuan siap sah sekaligus.</li>
          <li>Gunakan Batal Sahkan apabila unit masih perlu memperbaiki data sebelum dikunci final.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'admin-final') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-ev-actions">
            <span className="guide-mock-btn-primary"><span className="guide-pin">1</span> Kunci Final</span>
            <span className="guide-mock-btn"><span className="guide-pin">2</span> Ekspor Excel</span>
            <span className="guide-mock-btn"><span className="guide-pin">3</span> Ekspor PDF</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Tekan Kunci Final setelah pemeriksaan SPI selesai agar data unit tidak bisa diubah lagi.</li>
          <li>Unduh rekap angka lengkap dengan rumus melalui Ekspor Excel (.xlsx).</li>
          <li>Unduh dokumen resmi bertanggal cetak dan nama pencetak melalui Ekspor PDF (.pdf).</li>
        </ol>
      </figure>
    );
  }

  if (type === 'pimpinan-score') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-grid">
            <div className="guide-mock-col">
              <div className="guide-mock-th">Skor Institusi <span className="guide-pin">1</span></div>
              <div className="guide-mock-score">Contoh: 84,50 / 100</div>
              <div className="guide-mock-sub">Positif A-C dikurangi Penalti D</div>
            </div>
            <div className="guide-mock-col">
              <div className="guide-mock-th">Sebaran Warna <span className="guide-pin">2</span></div>
              <div className="guide-mock-status-green">Hijau: contoh 18</div>
              <div className="guide-mock-status-yellow">Kuning: contoh 4</div>
              <div className="guide-mock-status-red">Merah: contoh 3</div>
            </div>
            <div className="guide-mock-col">
              <div className="guide-mock-th">Keterisian <span className="guide-pin">3</span></div>
              <div className="guide-mock-title">Contoh: 25 / 30 indikator</div>
              <div className="guide-mock-sub">Skor bersifat sementara</div>
            </div>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Skor institusi menggabungkan poin positif Bagian A, B, C dan faktor pengurang Bagian D.</li>
          <li>Sebaran warna memudahkan Anda langsung melihat jumlah indikator yang sudah tercapai atau di bawah target.</li>
          <li>Selama indikator terisi belum lengkap atau belum disahkan seluruhnya, skor masih bersifat sementara.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'pimpinan-filter') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-bar">
            <span className="guide-mock-select"><span className="guide-pin">1</span> Periode: Tahun Akademik Aktif</span>
            <span className="guide-mock-select"><span className="guide-pin">2</span> Perspektif: Semua Perspektif (A-D)</span>
            <span className="guide-mock-select"><span className="guide-pin">3</span> Status Warna: Merah (&lt; 90%)</span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Pilih periode aktif atau arsip tahun sebelumnya.</li>
          <li>Saring ke salah satu perspektif A, B, C, atau D bila ingin melihat fokus tertentu.</li>
          <li>Pilih Status Warna Merah (&lt; 90%) untuk melihat seluruh indikator yang memerlukan tindak lanjut.</li>
        </ol>
      </figure>
    );
  }

  if (type === 'pimpinan-mode') {
    return (
      <figure className="guide-snippet" aria-hidden="true">
        <div className="guide-snippet-mock">
          <div className="guide-mock-bar">
            <span className="guide-mock-tabs">
              <span className="guide-mock-tab is-on"><span className="guide-pin">1</span> Matriks Indikator</span>
              <span className="guide-mock-tab"><span className="guide-pin">2</span> Ringkasan Agregat</span>
            </span>
          </div>
        </div>
        <ol className="guide-callouts">
          <li>Matriks Indikator menampilkan daftar indikator beserta PIC penanggung jawab, capaian, dan warna statusnya.</li>
          <li>Ringkasan Agregat menampilkan rekap per perspektif A sampai D secara ringkas.</li>
        </ol>
      </figure>
    );
  }

  return null;
}

export function GuideStepList({ steps = [], sampleItem = null, unitLabel = '', isSpi = false }) {
  return (
    <ol className="guide-steps">
      {steps.map((step) => (
        <li className="guide-step" key={step.number}>
          <div className="guide-step-num" aria-hidden="true">{step.number}</div>
          <div className="guide-step-body">
            <h3 className="guide-step-title">{step.title}</h3>
            <p className="guide-body-text">{step.action}</p>
            <dl className="guide-step-notes">
              <div className="guide-step-note-row">
                <dt>Tanda berhasil</dt>
                <dd>{step.successSign}</dd>
              </div>
              <div className="guide-step-note-row">
                <dt>Kesalahan yang sering terjadi</dt>
                <dd>{step.commonMistake}</dd>
              </div>
            </dl>
            {step.snippetType && (
              <GuideVisualSnippet
                type={step.snippetType}
                sampleItem={sampleItem}
                unitLabel={unitLabel}
                isSpi={isSpi}
              />
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function GuideStatusLegend({ statuses = [], colors = [], statusHeading = 'Arti status pengajuan' }) {
  return (
    <div className="guide-legend-wrap">
      {statuses.length > 0 && (
        <div className="guide-legend-block">
          <h3 className="guide-subheading">{statusHeading}</h3>
          <dl className="guide-dl-list">
            {statuses.map((st) => (
              <div className="guide-dl-row" key={st.label}>
                <dt>
                  <span className={`guide-tone guide-tone-${st.tone || 'neutral'}`}>{st.label}</span>
                </dt>
                <dd>
                  <span>{st.meaning}</span>
                  {st.where && <span className="guide-dl-sub"> {st.where}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {colors.length > 0 && (
        <div className="guide-legend-block">
          {statuses.length > 0 && (
            <h3 className="guide-subheading">Arti warna capaian</h3>
          )}
          <dl className="guide-dl-list">
            {colors.map((item) => (
              <div className="guide-dl-row" key={item.key}>
                <dt>
                  <span className={`guide-tone guide-tone-${item.tone}`}>{item.name}</span>
                  <span className="guide-tone-range">{item.range}</span>
                </dt>
                <dd>{item.meaning}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

export function GuideFaqList({ items = [] }) {
  return (
    <div className="guide-faq-list">
      {items.map((item, idx) => (
        <details className="guide-faq-item" key={idx}>
          <summary className="guide-faq-summary">{item.q}</summary>
          <p className="guide-faq-answer">{item.a}</p>
        </details>
      ))}
    </div>
  );
}

export function GuideWarningList({ items = [] }) {
  return (
    <div className="guide-warning-group" role="region" aria-label="Peringatan tindakan sulit dibatalkan">
      <h3 className="guide-subheading guide-warning-heading">
        <TriangleAlert size={18} aria-hidden="true" />
        <span>Tindakan yang sulit dibatalkan</span>
      </h3>
      <ul className="guide-warning-list">
        {items.map((item) => (
          <li className="guide-warning-item" key={item.title}>
            <strong>{item.title}:</strong> {item.detail}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GuideLinkRow({ to, label }) {
  return (
    <p className="guide-inline-link-wrap guide-print-hide">
      <Link to={to} className="guide-inline-link">
        {label}
      </Link>
    </p>
  );
}
