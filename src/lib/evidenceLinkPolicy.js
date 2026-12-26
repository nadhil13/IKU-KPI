const APPROVED_EVIDENCE_PROVIDERS = [
  { provider: 'Microsoft OneDrive / SharePoint', domains: ['sharepoint.com', 'onedrive.live.com', '1drv.ms'] },
  { provider: 'Dropbox Cloud', domains: ['dropbox.com'] },
  { provider: 'Repositori Resmi ITPLN', domains: ['itpln.ac.id'] },
];

export const UNSUPPORTED_EVIDENCE_PROVIDER = 'Layanan Tidak Didukung';

export const UNSUPPORTED_EVIDENCE_REASON = 'Layanan penyimpanan ini belum didukung. Gunakan tautan Google Drive, OneDrive, SharePoint, Dropbox, atau situs itpln.ac.id, atau unggah berkasnya langsung (maksimal 2 MB).';

export function resolveApprovedEvidenceProvider(hostname = '') {
  const host = String(hostname || '').trim().toLowerCase();
  const match = APPROVED_EVIDENCE_PROVIDERS.find(({ domains }) => (
    domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
  ));
  return match ? match.provider : null;
}
