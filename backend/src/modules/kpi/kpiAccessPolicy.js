/**
 * Modul Keamanan & Sinkronisasi Struktur Domain KPI (Backend).
 * Menegakkan otorisasi baris berbasis PIC (Row-Level Security), mencegah pemalsuan status verifikasi,
 * serta menyinkronkan penambahan/perubahan baris indikator ke formulir aktif seluruh unit secara realtime.
 */
import { appendAuditLog } from '../../services/database.js';
import { classifyEvidenceLink } from '../reports/pdfReportGenerator.js';
import {
  clampInstitutionTotalScore,
  computeKpiItem,
  normalizeKpiSections,
  resolveItemPicRoles,
  validateKpiSubrowValue,
} from '../../../../src/features/kpi/kpiSchema.js';
import { KPI_SECTIONS_CONFIG } from '../../../../src/features/kpi/kpiTemplateConfig.js';

export function normalizePicList(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(/(?:,|\/|&|\bdan\b)+/i);
  const seen = new Set();
  const out = [];
  list.forEach((entry) => {
    const clean = String(entry ?? '').trim().toUpperCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  });
  return out;
}

export function resolveRowPrimaryPic(item) {
  const explicit = String(item?.primaryPic ?? '').trim().toUpperCase();
  if (explicit) return explicit;
  const list = normalizePicList(item?.pics ?? item?.picDisplay ?? []);
  return list[0] || '';
}

export function canCallerEditKpiRow(item, callerUser) {
  if (!callerUser || callerUser.status === 'Nonaktif') return false;
  if (callerUser.role === 'superadmin_prp') return true;
  const primaryPic = resolveRowPrimaryPic(item);
  // Akun SPI hanya berwenang mengisi indikator milik unit SPI sendiri (primaryPic === 'SPI') apabila memiliki picCodes SPI.
  if (callerUser.role === 'spi') {
    if (!primaryPic || primaryPic !== 'SPI') return false;
    const spiPics = new Set(normalizePicList(callerUser.picCodes || []));
    return spiPics.has('SPI');
  }
  if (callerUser.role !== 'kpi_only' && callerUser.role !== 'dual') return false;
  if (!primaryPic) return false;
  const userPics = new Set(normalizePicList(callerUser.picCodes || []));
  return userPics.has(primaryPic);
}

function splitFormAndEmailKey(entryKey) {
  const raw = String(entryKey || '');
  const idx = raw.lastIndexOf(':');
  if (idx === -1) return { formId: raw, email: '' };
  return {
    formId: raw.slice(0, idx),
    email: raw.slice(idx + 1).trim().toLowerCase(),
  };
}

function keyEmailLabel(entryKey) {
  const { email } = splitFormAndEmailKey(entryKey);
  return email || String(entryKey || '');
}

/**
 * Ketika Superadmin PRP menerbitkan atau menyinkronkan prp_kpi_config,
 * perbarui sections pada formulir aktif di prp_kpi_distribution_v1 tanpa menghapus submission/draf/bukti unit.
 */
export function syncActiveFormWithPublishedSections(
  existingWorkflow,
  nextSections,
  actorEmail = 'Admin',
  options = {},
) {
  if (!Array.isArray(nextSections) || nextSections.length === 0) return null;
  const base = existingWorkflow && typeof existingWorkflow === 'object'
    ? existingWorkflow
    : { forms: [], submissions: {}, evidence: {}, drafts: {} };
  if (!Array.isArray(base.forms) || base.forms.length === 0) return null;

  const targetPeriod = String(options?.period || '').trim();
  let targetIdx = -1;
  if (targetPeriod) {
    for (let i = base.forms.length - 1; i >= 0; i -= 1) {
      if (doesServerFormMatchPeriodObj(base.forms[i], { id: targetPeriod, label: targetPeriod })) {
        targetIdx = i;
        break;
      }
    }
    // Bila periode diterbitkan secara eksplisit (mis. draf 2027) namun belum punya form di workflow,
    // JANGAN timpa formulir periode aktif lain (mis. 2026).
    if (targetIdx < 0) return null;
  } else {
    const activeIdx = base.activeFormId
      ? base.forms.findIndex((f) => String(f?.id) === String(base.activeFormId))
      : -1;
    targetIdx = activeIdx >= 0 ? activeIdx : base.forms.length - 1;
  }
  const latestForm = base.forms[targetIdx];
  const nextTableConfig = options?.tableConfig && typeof options.tableConfig === 'object'
    ? options.tableConfig
    : (latestForm.tableConfig || undefined);
  const sameSections = JSON.stringify(latestForm.sections || []) === JSON.stringify(nextSections);
  const sameTableCfg = JSON.stringify(latestForm.tableConfig || null) === JSON.stringify(nextTableConfig || null);
  if (sameSections && sameTableCfg) {
    return null;
  }

  const updatedForm = {
    ...latestForm,
    sections: nextSections,
    ...(nextTableConfig ? { tableConfig: nextTableConfig } : {}),
    structureRevision: (Number(latestForm.structureRevision) || 1) + 1,
    updatedAt: new Date().toISOString(),
    updatedBy: actorEmail,
  };
  return {
    ...base,
    forms: base.forms.map((f, idx) => (idx === targetIdx ? updatedForm : f)),
  };
}

function periodYearTokens(raw) {
  const matches = String(raw || '').match(/\b(20\d{2})\b/g);
  return matches ? [...new Set(matches)] : [];
}

function doesBackendFormPeriodMatch(formA, formB) {
  const pA = String(formA?.period || '').trim().toLowerCase();
  const pB = String(formB?.period || '').trim().toLowerCase();
  if (!pA || !pB) return false;
  if (pA === pB) return true;
  const yA = periodYearTokens(pA);
  const yB = periodYearTokens(pB);
  return yA.length > 0 && yB.length > 0 && yA.some((y) => yB.includes(y));
}

function findUnitEntryWithFormFallback(mapObj, form, callerEmail, incomingForms = [], totalBaseForms = 1) {
  if (!mapObj || typeof mapObj !== 'object') return { present: false, exactMatch: false, value: undefined };
  const exactKey = `${form.id}:${callerEmail}`;
  if (Object.prototype.hasOwnProperty.call(mapObj, exactKey)) {
    return { present: true, exactMatch: true, value: mapObj[exactKey] };
  }
  const suffix = `:${callerEmail}`;
  const incFormById = new Map((Array.isArray(incomingForms) ? incomingForms : []).map((f) => [String(f?.id || ''), f]));
  for (const [k, val] of Object.entries(mapObj)) {
    if (!k.toLowerCase().endsWith(suffix)) continue;
    const altFormId = k.slice(0, k.lastIndexOf(':'));
    const incForm = incFormById.get(altFormId);
    if ((incForm && doesBackendFormPeriodMatch(incForm, form)) || (totalBaseForms === 1 && incFormById.size <= 1)) {
      return { present: true, exactMatch: false, value: val };
    }
  }
  return { present: false, exactMatch: false, value: undefined };
}

export function validateAndMergeKpiWorkflowForUnit(existingWorkflow, incomingWorkflow, callerUser, ip, options = {}) {
  const callerEmail = callerUser.email.toLowerCase();
  const checkPeriodClosed = typeof options?.checkPeriodClosed === 'function' ? options.checkPeriodClosed : null;
  const assertFormOpenForUnit = (form) => {
    if (!checkPeriodClosed || !form) return;
    const pCheck = checkPeriodClosed(form);
    if (pCheck?.closed) {
      const detail = `Percobaan tulis/kirim KPI pada periode terkunci/lampau (${form.periodLabel || form.period || form.id}) oleh ${callerEmail}`;
      appendAuditLog('SECURITY_VIOLATION', detail, callerEmail, ip);
      throw Object.assign(
        new Error(pCheck.reason || 'Periode KPI sedang terkunci atau telah berakhir.'),
        { status: 403, securityViolationDetail: detail },
      );
    }
  };
  const base = existingWorkflow && typeof existingWorkflow === 'object'
    ? existingWorkflow
    : { forms: [], submissions: {}, evidence: {}, drafts: {} };

  const incoming = incomingWorkflow && typeof incomingWorkflow === 'object'
    ? incomingWorkflow
    : { forms: [], submissions: {}, evidence: {}, drafts: {} };

  // Non-Admin tidak boleh menyuntikkan struktur form saat server belum memiliki form aktif
  const forms = Array.isArray(base.forms) && base.forms.length > 0
    ? base.forms
    : [];

  const nextSubmissions = { ...(base.submissions || {}) };
  const nextEvidence = { ...(base.evidence || {}) };
  const nextDrafts = { ...(base.drafts || {}) };

  const activeForm = forms[forms.length - 1];
  if (!activeForm) {
    return { forms, submissions: nextSubmissions, evidence: nextEvidence, drafts: nextDrafts };
  }

  // Cek apakah ada upaya memodifikasi key milik unit lain
  const checkForeignKeyTampering = (incomingMap, baseMap, mapLabel) => {
    for (const [entryKey, incomingVal] of Object.entries(incomingMap || {})) {
      const { email: keyEmail } = splitFormAndEmailKey(entryKey);
      if (keyEmail && keyEmail !== callerEmail) {
        const prevJson = JSON.stringify(baseMap?.[entryKey] ?? null);
        const nextJson = JSON.stringify(incomingVal ?? null);
        if (prevJson !== nextJson) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan modifikasi ${mapLabel} lintas unit (${entryKey}) oleh ${callerEmail} ditolak.`,
            callerEmail,
            ip,
          );
          throw Object.assign(
            new Error(`Pelanggaran hak akses: Akun ${callerEmail} dilarang memodifikasi data milik unit lain (${keyEmailLabel(entryKey)}).`),
            { status: 403 },
          );
        }
      }
    }
  };

  checkForeignKeyTampering(incoming.submissions, base.submissions, 'submission KPI');
  checkForeignKeyTampering(incoming.evidence, base.evidence, 'bukti capaian KPI');
  checkForeignKeyTampering(incoming.drafts, base.drafts, 'draf KPI');

  for (const form of forms) {
    const editableItemIds = new Set();
    const editableSubKeys = new Set();
    (form.sections || []).forEach((sec) => {
      (sec.items || []).forEach((item) => {
        if (canCallerEditKpiRow(item, callerUser)) {
          editableItemIds.add(item.id);
          (item.subrows || []).forEach((sub) => editableSubKeys.add(sub.key));
        }
      });
    });

    const unitKey = `${form.id}:${callerEmail}`;
    const incomingForms = Array.isArray(incoming.forms) ? incoming.forms : [];
    const clearedDraftKeysLower = new Set(
      Array.isArray(incoming._clearedDraftKeys)
        ? incoming._clearedDraftKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
        : [],
    );
    const matchesClearedDraftForForm = () => {
      if (clearedDraftKeysLower.has(unitKey.toLowerCase())) return true;
      const formPeriodNorm = String(form.period || '').trim().toLowerCase();
      for (const incForm of incomingForms) {
        if (!incForm?.id) continue;
        if (String(incForm.period || '').trim().toLowerCase() === formPeriodNorm) {
          if (clearedDraftKeysLower.has(`${incForm.id}:${callerEmail}`.toLowerCase())) return true;
        }
      }
      if (forms.length === 1 && incomingForms.length <= 1) {
        for (const ck of clearedDraftKeysLower) {
          if (ck.endsWith(`:${callerEmail.toLowerCase()}`)) return true;
        }
      }
      return false;
    };
    const clearedEvidenceKeysLower = new Set(
      Array.isArray(incoming._clearedEvidenceKeys)
        ? incoming._clearedEvidenceKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
        : [],
    );
    const matchesClearedEvidenceForForm = () => {
      if (clearedEvidenceKeysLower.has(unitKey.toLowerCase())) return true;
      const formPeriodNorm = String(form.period || '').trim().toLowerCase();
      for (const incForm of incomingForms) {
        if (!incForm?.id) continue;
        if (String(incForm.period || '').trim().toLowerCase() === formPeriodNorm) {
          if (clearedEvidenceKeysLower.has(`${incForm.id}:${callerEmail}`.toLowerCase())) return true;
        }
      }
      if (forms.length === 1 && incomingForms.length <= 1) {
        for (const ck of clearedEvidenceKeysLower) {
          if (ck.endsWith(`:${callerEmail.toLowerCase()}`)) return true;
        }
      }
      return false;
    };
    const prevSubForUnit = base.submissions?.[unitKey];
    const isUnitSubmissionLocked = Boolean(
      prevSubForUnit && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(prevSubForUnit.status),
    );
    const draftLookup = findUnitEntryWithFormFallback(incoming.drafts, form, callerEmail, incomingForms, forms.length);
    const prevDraftForUnit = base.drafts?.[unitKey];

    if (draftLookup.present) {
      const rawDraft = draftLookup.value;
      if (!rawDraft) {
        if (prevDraftForUnit !== undefined) {
          if (isUnitSubmissionLocked) {
            appendAuditLog(
              'SECURITY_VIOLATION',
              `Percobaan hapus draf setelah pengajuan berstatus ${prevSubForUnit.status} pada ${unitKey} oleh ${callerEmail}`,
              callerEmail,
              ip,
            );
            throw Object.assign(
              new Error(`Pengajuan unit pada periode ini sudah berstatus ${prevSubForUnit.status} sehingga draf tidak dapat diubah.`),
              { status: 403 },
            );
          }
          assertFormOpenForUnit(form);
          delete nextDrafts[unitKey];
        }
      } else {
        const cleanValues = {};
        for (const [k, v] of Object.entries(rawDraft.values || {})) {
          if (!editableSubKeys.has(k) && String(v ?? '').trim() !== '') {
            appendAuditLog(
              'SECURITY_VIOLATION',
              `Percobaan pengisian draf pada sub-baris ${k} di luar otoritas PIC (${(callerUser.picCodes || []).join(',')}) oleh ${callerEmail}`,
              callerEmail,
              ip,
            );
            throw Object.assign(
              new Error(`Akses ditolak: Anda tidak memiliki hak input PIC pada kolom ${k}.`),
              { status: 403 },
            );
          }
          if (editableSubKeys.has(k)) cleanValues[k] = v;
        }
        const cleanNotes = {};
        for (const [itemId, noteText] of Object.entries(rawDraft.notes || {})) {
          if (editableItemIds.has(itemId)) cleanNotes[itemId] = String(noteText ?? '');
        }
        const draftChanged = !prevDraftForUnit
          || JSON.stringify(prevDraftForUnit.values || {}) !== JSON.stringify(cleanValues)
          || JSON.stringify(prevDraftForUnit.notes || {}) !== JSON.stringify(cleanNotes)
          || Boolean(prevDraftForUnit.clearedExplicitly) !== Boolean(rawDraft.clearedExplicitly);
        const hasDraftContent = Object.values(cleanValues).some((v) => String(v ?? '').trim() !== '')
          || Object.values(cleanNotes).some((v) => String(v ?? '').trim() !== '');
        if (isUnitSubmissionLocked) {
          if (hasDraftContent || (prevDraftForUnit && draftChanged)) {
            appendAuditLog(
              'SECURITY_VIOLATION',
              `Percobaan ubah draf setelah pengajuan berstatus ${prevSubForUnit.status} pada ${unitKey} oleh ${callerEmail}`,
              callerEmail,
              ip,
            );
            throw Object.assign(
              new Error(`Pengajuan unit pada periode ini sudah berstatus ${prevSubForUnit.status} sehingga draf tidak dapat diubah.`),
              { status: 403 },
            );
          }
        } else if (draftChanged) {
          assertFormOpenForUnit(form);
          nextDrafts[unitKey] = {
            formId: form.id,
            email: callerEmail,
            picCodes: callerUser.picCodes || [],
            values: cleanValues,
            notes: cleanNotes,
            ...(rawDraft.clearedExplicitly ? { clearedExplicitly: true } : {}),
            updatedAt: new Date().toISOString(),
          };
        }
      }
    } else if (!isUnitSubmissionLocked) {
      const incomingSubStatus = findUnitEntryWithFormFallback(incoming.submissions, form, callerEmail, incomingForms, forms.length).value?.status;
      if (
        matchesClearedDraftForForm()
        || ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(incomingSubStatus)
      ) {
        if (prevDraftForUnit !== undefined) {
          if (matchesClearedDraftForForm()) {
            assertFormOpenForUnit(form);
          }
          delete nextDrafts[unitKey];
        }
      }
    }

    const evLookup = findUnitEntryWithFormFallback(incoming.evidence, form, callerEmail, incomingForms, forms.length);

    if (evLookup.present) {
      if (isUnitSubmissionLocked) {
        nextEvidence[unitKey] = base.evidence?.[unitKey] || [];
      } else {
        const rawEvList = Array.isArray(evLookup.value) ? evLookup.value : [];
        const prevEvList = (base.evidence && base.evidence[unitKey]) || [];
        const prevEvById = new Map(prevEvList.map((e) => [e.id, e]));
        const seenEvIds = new Set();
        const cleanEvList = [];
        for (const ev of rawEvList) {
          if (!ev || typeof ev !== 'object') continue;
          if (!editableItemIds.has(ev.indicatorId)) {
            appendAuditLog(
              'SECURITY_VIOLATION',
              `Percobaan unggah bukti pada indikator ${ev.indicatorId} milik PIC lain oleh ${callerEmail}`,
              callerEmail,
              ip,
            );
            throw Object.assign(
              new Error(`Akses ditolak: Indikator ${ev.indicatorId} bukan tanggung jawab PIC akun Anda.`),
              { status: 403 },
            );
          }
          const evId = String(ev.id || `${ev.indicatorId}_${cleanEvList.length + 1}`);
          if (seenEvIds.has(evId)) continue;
          seenEvIds.add(evId);
          const storedEv = prevEvById.get(evId);
          const evUrlStr = String(ev.url || '').trim();
          const isStoredLink = Boolean(storedEv?.url)
            && storedEv.indicatorId === ev.indicatorId
            && String(storedEv.url) === evUrlStr;
          const isServerFilePathUrl = evUrlStr.startsWith('/api/v1/evidence/file/');
          const isDeclaredFile = ev.kind === 'file' && (!evUrlStr || isServerFilePathUrl);
          if (!isStoredLink && (!isDeclaredFile || (evUrlStr && !isServerFilePathUrl))) {
            const linkCheck = classifyEvidenceLink(evUrlStr, 'link', ev.fileName || '');
            if (!linkCheck.valid) {
              throw Object.assign(
                new Error(linkCheck.reason || 'Tautan bukti capaian tidak valid.'),
                { status: 400 },
              );
            }
          }
          const prevEv = prevEvById.get(evId);
          const isUnchangedEvidence = Boolean(prevEv)
            && prevEv.indicatorId === ev.indicatorId
            && String(prevEv.url || '') === String(ev.url || '')
            && String(prevEv.dataUrl || '') === String(ev.dataUrl || '')
            && String(prevEv.fileId || '') === String(ev.fileId || '')
            && String(prevEv.sha256 || '') === String(ev.sha256 || '')
            && String(prevEv.fileName || '') === String(ev.fileName || '');
          const preservedStatus = isUnchangedEvidence && (prevEv.status === 'VERIFIED' || prevEv.status === 'REJECTED')
            ? prevEv.status
            : 'PENDING';
          const {
            signedUrl: _dropSignedUrl,
            adminComment: _dropAdminComment,
            reviewedBy: _dropReviewedBy,
            reviewedAt: _dropReviewedAt,
            ...safeEv
          } = ev;
          cleanEvList.push({
            ...safeEv,
            id: evId,
            kind: isDeclaredFile ? 'file' : 'link',
            owner: callerEmail,
            ownerUnit: callerUser.unit || callerUser.name,
            picCodes: callerUser.picCodes || [],
            status: preservedStatus,
            ...(isUnchangedEvidence && prevEv?.adminComment ? { adminComment: prevEv.adminComment } : {}),
            ...(isUnchangedEvidence && prevEv?.reviewedBy ? { reviewedBy: prevEv.reviewedBy } : {}),
            ...(isUnchangedEvidence && prevEv?.reviewedAt ? { reviewedAt: prevEv.reviewedAt } : {}),
          });
        }
        const evChanged = JSON.stringify(prevEvList) !== JSON.stringify(cleanEvList);
        if (evChanged) {
          assertFormOpenForUnit(form);
        }
        if (cleanEvList.length > 0) {
          nextEvidence[unitKey] = cleanEvList;
        } else {
          delete nextEvidence[unitKey];
        }
      }
    } else if (matchesClearedEvidenceForForm() && !isUnitSubmissionLocked) {
      const prevEvList = (base.evidence && base.evidence[unitKey]) || [];
      const prevVerifiedOnly = prevEvList.filter((e) => e?.status === 'VERIFIED');
      if (prevVerifiedOnly.length !== prevEvList.length) {
        assertFormOpenForUnit(form);
      }
      if (prevVerifiedOnly.length > 0) {
        nextEvidence[unitKey] = prevVerifiedOnly;
      } else {
        delete nextEvidence[unitKey];
      }
    }

    const subLookup = findUnitEntryWithFormFallback(incoming.submissions, form, callerEmail, incomingForms, forms.length);
    if (subLookup.present) {
      const rawSub = subLookup.value;
      const prevSub = base.submissions?.[unitKey];
      const isPrevFinalLocked = prevSub && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(prevSub.status);
      if (!rawSub) {
        if (!isUnitSubmissionLocked && prevSub !== undefined) {
          assertFormOpenForUnit(form);
          delete nextSubmissions[unitKey];
        }
      } else {
        if (['APPROVED', 'LOCKED'].includes(rawSub.status) && prevSub?.status !== rawSub.status) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan manipulasi status submission ke ${rawSub.status} oleh ${callerEmail}`,
            callerEmail,
            ip,
          );
          throw Object.assign(
            new Error('Pelanggaran keamanan: Hanya Admin yang berhak menyetujui atau mengunci submission.'),
            { status: 403 },
          );
        }
        if (isPrevFinalLocked) {
          nextSubmissions[unitKey] = prevSub;
        } else {
          const cleanSubValues = {};
          for (const [k, v] of Object.entries(rawSub.values || {})) {
            if (!editableSubKeys.has(k)) {
              if (String(v ?? '').trim() !== '') {
                appendAuditLog(
                  'SECURITY_VIOLATION',
                  `Percobaan submit nilai pada sub-baris ${k} milik PIC lain oleh ${callerEmail}`,
                  callerEmail,
                  ip,
                );
                throw Object.assign(
                  new Error(`Pelanggaran hak akses PIC: Anda tidak berhak mengisi sub-baris ${k}.`),
                  { status: 403 },
                );
              }
              continue;
            }
            cleanSubValues[k] = v;
          }
          const cleanSubNotes = {};
          for (const [itemId, noteText] of Object.entries(rawSub.notes || {})) {
            if (editableItemIds.has(itemId)) {
              cleanSubNotes[itemId] = String(noteText ?? '');
            }
          }
          const nextStatus = rawSub.status === 'SUBMITTED'
            ? 'SUBMITTED'
            : (prevSub && ['NEEDS_REVISION', 'REJECTED'].includes(prevSub.status) && rawSub.status === prevSub.status
              ? prevSub.status
              : 'DRAFT');
          if (nextStatus === 'SUBMITTED') {
            for (const sec of (form.sections || [])) {
              for (const item of (sec.items || [])) {
                if (!editableItemIds.has(item.id)) continue;
                for (const sub of (item.subrows || [])) {
                  const val = cleanSubValues[sub.key];
                  const check = validateKpiSubrowValue(item, sub, val);
                  if (!check.valid) {
                    throw Object.assign(
                      new Error(`Nilai tidak valid pada indikator ${sec.code}.${item.no} (${sub.label || sub.key}): ${check.error}`),
                      { status: 400 },
                    );
                  }
                }
              }
            }
          }
          const subChanged = !prevSub
            || prevSub.status !== nextStatus
            || JSON.stringify(prevSub.values || {}) !== JSON.stringify(cleanSubValues)
            || JSON.stringify(prevSub.notes || {}) !== JSON.stringify(cleanSubNotes);
          if (subChanged) {
            assertFormOpenForUnit(form);
            const nowIso = new Date().toISOString();
            nextSubmissions[unitKey] = {
              formId: form.id,
              email: callerEmail,
              unit: callerUser.unit || callerUser.name || callerEmail,
              name: callerUser.name || callerUser.unit || callerEmail,
              picCodes: callerUser.picCodes || [],
              status: nextStatus,
              values: cleanSubValues,
              notes: cleanSubNotes,
              submittedAt: nextStatus === 'SUBMITTED'
                ? (prevSub?.status === 'SUBMITTED' && prevSub.submittedAt ? prevSub.submittedAt : nowIso)
                : (prevSub?.submittedAt || null),
              updatedAt: nowIso,
              ...(prevSub?.reviewNote !== undefined ? { reviewNote: prevSub.reviewNote } : {}),
              ...(prevSub?.reviewedBy !== undefined ? { reviewedBy: prevSub.reviewedBy } : {}),
              ...(prevSub?.reviewedAt !== undefined ? { reviewedAt: prevSub.reviewedAt } : {}),
              ...(prevSub?.approvedAt !== undefined ? { approvedAt: prevSub.approvedAt } : {}),
              ...(prevSub?.approvedBy !== undefined ? { approvedBy: prevSub.approvedBy } : {}),
              ...(prevSub?.lockedAt !== undefined ? { lockedAt: prevSub.lockedAt } : {}),
              ...(prevSub?.lockedBy !== undefined ? { lockedBy: prevSub.lockedBy } : {}),
            };
          }
        }
      }
    }
  }

  return {
    ...base,
    forms,
    formsByPeriod: base.formsByPeriod || {},
    adminOverrides: base.adminOverrides || {},
    revisions: base.revisions || {},
    submissions: nextSubmissions,
    evidence: nextEvidence,
    drafts: nextDrafts,
  };
}

/**
 * Mengevaluasi apakah proses validasi data KPI dari Renbang (PRP) pada satu formulir periode telah selesai 100%.
 * Digunakan untuk membuka kunci otomatis Tabel Audit KPI (Read-Only) pada akun SPI.
 */
export function evaluateRenbangValidationForForm(form, workflow) {
  if (!form || typeof form !== 'object') {
    return {
      isValidated100: false,
      totalUnits: 0,
      validatedUnits: 0,
      pendingUnits: 0,
      progressPercent: 0,
      statusLabel: 'Akses masih tertutup',
    };
  }
  const formId = String(form.id || '');
  const submissions = workflow?.submissions || {};
  const drafts = workflow?.drafts || {};

  const allSectionItems = (form.sections || []).flatMap((sec) => sec.items || []);
  const requiredPrimaryPics = new Set();
  allSectionItems.forEach((item) => {
    const primary = resolveRowPrimaryPic(item);
    if (primary) requiredPrimaryPics.add(primary);
  });

  const activeUnits = Array.isArray(form.units)
    ? form.units.filter((u) => {
        if (!u || u.role === 'pimpinan' || u.role === 'superadmin_prp') return false;
        if (u.status === 'Nonaktif' || u._deleted || u.deleted) return false;
        return Boolean(String(u.email || '').trim());
      })
    : [];

  let totalUnits = 0;
  let validatedUnits = 0;

  if (requiredPrimaryPics.size > 0 && activeUnits.length > 0) {
    // Hitung berbasis unit PIC Utama unik (bukan jumlah akun pengguna duplikat ber-PIC sama)
    const unitBuckets = new Map();
    activeUnits.forEach((u) => {
      const email = String(u.email || '').trim().toLowerCase();
      const isSpiUnit = email === 'spi@itpln.ac.id';
      const unitPics = normalizePicList(u.picCodes || (isSpiUnit ? ['SPI'] : []));
      const matchedPrimaryPics = unitPics.filter((p) => requiredPrimaryPics.has(p));
      if (matchedPrimaryPics.length > 0) {
        matchedPrimaryPics.forEach((picCode) => {
          if (!unitBuckets.has(picCode)) unitBuckets.set(picCode, new Set());
          unitBuckets.get(picCode).add(email);
        });
      } else if (unitPics.length === 0 && !isSpiUnit && allSectionItems.length === 0) {
        if (!unitBuckets.has(email)) unitBuckets.set(email, new Set());
        unitBuckets.get(email).add(email);
      }
    });
    // Sertakan pula submission resmi milik PIC Utama aktif apabila belum tercakup di form.units
    const prefix = `${formId}:`;
    for (const [subKey, subVal] of Object.entries(submissions)) {
      if (!subKey.startsWith(prefix) || !subVal) continue;
      const subEmail = subKey.slice(prefix.length).trim().toLowerCase();
      const subPics = normalizePicList(subVal.picCodes || (subEmail === 'spi@itpln.ac.id' ? ['SPI'] : []));
      subPics.filter((p) => requiredPrimaryPics.has(p)).forEach((picCode) => {
        if (!unitBuckets.has(picCode)) unitBuckets.set(picCode, new Set());
        unitBuckets.get(picCode).add(subEmail);
      });
    }
    totalUnits = unitBuckets.size;
    for (const emailsInUnit of unitBuckets.values()) {
      const isUnitValidated = [...emailsInUnit].some((em) => {
        const sub = submissions[`${formId}:${em}`];
        return Boolean(sub && (sub.status === 'APPROVED' || sub.status === 'LOCKED'));
      });
      if (isUnitValidated) validatedUnits += 1;
    }
  } else {
    const candidateEmails = new Set();
    if (activeUnits.length > 0) {
      activeUnits.forEach((u) => {
        const email = String(u.email || '').trim().toLowerCase();
        if (email) candidateEmails.add(email);
      });
    } else {
      const prefix = `${formId}:`;
      Object.keys(submissions).forEach((k) => {
        if (k.startsWith(prefix)) {
          const email = k.slice(prefix.length).toLowerCase();
          if (email && email !== 'spi@itpln.ac.id') candidateEmails.add(email);
        }
      });
      Object.keys(drafts).forEach((k) => {
        if (k.startsWith(prefix)) {
          const email = k.slice(prefix.length).toLowerCase();
          if (email && email !== 'spi@itpln.ac.id') candidateEmails.add(email);
        }
      });
    }
    const requiredEmails = [...candidateEmails];
    totalUnits = requiredEmails.length;
    requiredEmails.forEach((email) => {
      const sub = submissions[`${formId}:${email}`];
      if (sub && (sub.status === 'APPROVED' || sub.status === 'LOCKED')) {
        validatedUnits += 1;
      }
    });
  }

  const isExplicitlyLocked = Boolean(form.renbangExplicitlyLocked);
  const renbangValidatedFinal = Boolean(form.renbangValidatedFinal && !isExplicitlyLocked);
  const isValidated100 = !isExplicitlyLocked && totalUnits > 0 && validatedUnits === totalUnits;
  const spiValidatedUnits = isExplicitlyLocked ? 0 : validatedUnits;
  const progressPercent = isExplicitlyLocked
    ? 0
    : (isValidated100
      ? 100
      : (totalUnits > 0 ? Math.min(99, Math.floor((validatedUnits / totalUnits) * 100)) : 0));

  return {
    formId,
    period: form.period || '2026',
    isValidated100,
    renbangValidatedFinal,
    renbangExplicitlyLocked: isExplicitlyLocked,
    renbangValidatedAt: form.renbangValidatedAt || null,
    renbangValidatedBy: form.renbangValidatedBy || null,
    totalUnits,
    validatedUnits,
    spiValidatedUnits,
    pendingUnits: Math.max(0, totalUnits - validatedUnits),
    progressPercent,
    statusLabel: isValidated100
      ? 'Tervalidasi Final 100% oleh Renbang (Akses Terbuka)'
      : isExplicitlyLocked
        ? 'Rekapitulasi Periode Dikunci Admin (Menunggu Pengesahan Ulang)'
        : renbangValidatedFinal
          ? `Pengajuan Terkirim Disahkan (${validatedUnits}/${totalUnits} Unit)`
          : 'Akses masih tertutup',
  };
}

/**
 * Isolasi Data Antar-Unit (Data Privacy) & Penguncian Akses Tabel Audit SPI:
 * - Akun unit (kpi_only / dual) hanya boleh menerima submissions, drafts, dan evidence milik unitnya sendiri.
 * - Admin PRP (superadmin_prp) dapat melihat seluruh data lintas unit.
 * - Auditor SPI (spi) HANYA dapat memantau data KPI pada formulir yang sudah tervalidasi final 100% oleh Renbang.
 *   Selama validasi Renbang belum 100%, data unit yang baru terisi sebagian disembunyikan ("Akses masih tertutup").
 */
export function filterKpiWorkflowForCaller(workflow, callerUser, periodsList = null) {
  if (!workflow || typeof workflow !== 'object') return workflow;
  if (!callerUser) {
    return {
      ...workflow,
      submissions: {},
      evidence: {},
      drafts: {},
      adminOverrides: {},
      revisions: {},
    };
  }
  if (callerUser.role === 'superadmin_prp') {
    return workflow;
  }
  if (callerUser.role === 'pimpinan') {
    // Akun Pimpinan (Rektor, WR 1-4): hanya menerima ringkasan eksekutif (skor institusi, progres capaian,
    // serta status indikator merah/kuning/hijau) tanpa detail angka realisasi mentah, draf, catatan, maupun berkas eviden.
    // Periode berstatus Draft tidak pernah dibocorkan ke Pimpinan.
    const draftPeriodTokens = new Set();
    if (Array.isArray(periodsList)) {
      periodsList.forEach((p) => {
        if (!p || String(p.status || '').trim().toLowerCase() !== 'draft') return;
        [p.id, p.year, p.label, p.name].forEach((tok) => {
          const clean = String(tok || '').trim().toLowerCase();
          if (clean) draftPeriodTokens.add(clean);
        });
      });
    }
    const isDraftForm = (form) => {
      if (!form) return true;
      if (String(form.status || '').trim().toLowerCase() === 'draft') return true;
      if (draftPeriodTokens.size === 0) return false;
      return [form.periodId, form.period, form.periodLabel].some((tok) => {
        const clean = String(tok || '').trim().toLowerCase();
        return Boolean(clean && draftPeriodTokens.has(clean));
      });
    };
    const forms = (Array.isArray(workflow.forms) ? workflow.forms : []).filter((f) => !isDraftForm(f));
    const executiveForms = forms.map((form) => {
      const sections = normalizeKpiSections(Array.isArray(form?.sections) ? form.sections : []);
      const prefix = `${form.id}:`;
      const mergedValues = {};
      const contributingUnits = new Set();

      for (const [entryKey, draftVal] of Object.entries(workflow.drafts || {})) {
        if (!entryKey.startsWith(prefix) || !draftVal?.values) continue;
        const existingSubForDraft = workflow.submissions?.[entryKey];
        if (existingSubForDraft && ['APPROVED', 'LOCKED'].includes(existingSubForDraft.status)) continue;
        const { email } = splitFormAndEmailKey(entryKey);
        const hasVal = Object.values(draftVal.values).some((v) => String(v ?? '').trim() !== '');
        if (hasVal && email) contributingUnits.add(email);
        for (const [k, v] of Object.entries(draftVal.values)) {
          if (String(v ?? '').trim() !== '') mergedValues[k] = v;
        }
      }
      for (const [entryKey, subVal] of Object.entries(workflow.submissions || {})) {
        if (!entryKey.startsWith(prefix) || !subVal) continue;
        const { email } = splitFormAndEmailKey(entryKey);
        if (email && subVal.status && !['BELUM_MENGISI', 'COPIC_ONLY', 'EMPTY'].includes(subVal.status)) {
          contributingUnits.add(email);
        }
        for (const [k, v] of Object.entries(subVal.values || {})) {
          if (String(v ?? '').trim() !== '') mergedValues[k] = v;
        }
      }
      const adminOvr = workflow.adminOverrides?.[form.id];
      if (adminOvr?.values) {
        for (const [k, v] of Object.entries(adminOvr.values)) {
          if (String(v ?? '').trim() !== '') mergedValues[k] = v;
        }
      }

      const perspectiveSummaries = sections.map((sec) => {
        const secCode = sec.code || 'A';
        const rows = (sec.items || []).map((item) => {
          const computed = computeKpiItem(item, mergedValues, Boolean(sec.isPenaltySection), sections);
          const { primaryPic, coPics } = resolveItemPicRoles(item);
          const parsedSubs = computed.parsedSubs || [];
          const hasFilledSubRow = parsedSubs.some((sr) => sr.isFilled);
          const isFilled = hasFilledSubRow && computed.ratioPercent !== null && Number.isFinite(computed.ratioPercent);
          return {
            id: item.id,
            sectionId: secCode,
            sectionCode: secCode,
            isPenaltySection: Boolean(sec.isPenaltySection),
            code: `${secCode}.${item.no}`,
            indikator: item.indikator,
            primaryPic,
            coPics,
            bobot: item.bobot,
            ratioPercent: isFilled ? computed.ratioPercent : null,
            weightedScore: isFilled ? (computed.weightedScore || 0) : 0,
            isFilled,
          };
        });
        const secTotalWeight = rows.reduce((acc, r) => acc + (r.bobot || 0), 0);
        const secTotalScore = rows.reduce((acc, r) => acc + (r.weightedScore || 0), 0);
        const filledSecRows = rows.filter((r) => r.isFilled && r.ratioPercent !== null);
        const secAvgRatio = filledSecRows.length
          ? filledSecRows.reduce((acc, r) => acc + r.ratioPercent, 0) / filledSecRows.length
          : null;
        return {
          id: secCode,
          code: secCode,
          title: sec.title,
          isPenaltySection: Boolean(sec.isPenaltySection),
          totalItems: rows.length,
          filledItems: filledSecRows.length,
          totalWeight: secTotalWeight,
          totalScore: secTotalScore,
          avgRatio: secAvgRatio,
          rows,
        };
      });

      const allRows = perspectiveSummaries.flatMap((s) => s.rows);
      const positiveScore = allRows.filter((r) => !r.isPenaltySection).reduce((acc, r) => acc + (r.weightedScore || 0), 0);
      const penaltyScore = allRows.filter((r) => r.isPenaltySection).reduce((acc, r) => acc + (r.weightedScore || 0), 0);
      const totalWeightPositive = allRows.filter((r) => !r.isPenaltySection && r.bobot > 0).reduce((acc, r) => acc + r.bobot, 0);
      const filledRows = allRows.filter((r) => r.isFilled && r.ratioPercent !== null);
      const institutionScore = Number(
        clampInstitutionTotalScore(positiveScore + penaltyScore, totalWeightPositive || 100).toFixed(2),
      );
      const avgRatioPercent = filledRows.length
        ? filledRows.reduce((acc, r) => acc + r.ratioPercent, 0) / filledRows.length
        : null;

      return {
        id: form.id,
        version: form.version || 1,
        period: form.period,
        periodId: form.periodId || '',
        periodLabel: form.periodLabel || '',
        renbangExplicitlyLocked: Boolean(form.renbangExplicitlyLocked),
        renbangValidatedFinal: Boolean(form.renbangValidatedFinal),
        executiveSnapshot: {
          contributingUnitCount: contributingUnits.size,
          institutionScore,
          positiveScore,
          penaltyScore,
          totalWeightPositive: totalWeightPositive || 100,
          totalIndicators: allRows.length,
          filledCount: filledRows.length,
          avgRatioPercent,
          perspectiveSummaries,
        },
        sections: sections.map((sec) => ({
          code: sec.code,
          title: sec.title,
          totalWeight: sec.totalWeight,
          isPenaltySection: Boolean(sec.isPenaltySection),
          items: (sec.items || []).map((it) => ({
            id: it.id,
            no: it.no,
            indikator: it.indikator,
            primaryPic: it.primaryPic,
            coPics: it.coPics,
            bobot: it.bobot,
          })),
        })),
      };
    });

    return {
      activeFormId: workflow.activeFormId || '',
      forms: executiveForms,
      submissions: {},
      evidence: {},
      drafts: {},
      adminOverrides: {},
      revisions: {},
    };
  }
  if (callerUser.role === 'spi') {
    const forms = Array.isArray(workflow.forms) ? workflow.forms : [];
    const formsById = new Map(forms.map((f) => [String(f.id), f]));
    const validationByFormId = {};
    const annotatedForms = forms.map((form) => {
      const valStatus = evaluateRenbangValidationForForm(form, workflow);
      validationByFormId[form.id] = valStatus;
      return {
        ...form,
        renbangValidationSummary: valStatus,
      };
    });

    // Penyembunyian Data Sebelum Validasi Admin:
    // Akun SPI HANYA menerima submissions & berkas eviden milik unit lain SETELAH disahkan oleh Admin (status APPROVED / LOCKED).
    // Untuk indikator milik unit SPI sendiri (spi@itpln.ac.id), SPI tetap menerima draf/submission/eviden miliknya.
    const spiEmail = String(callerUser.email || 'spi@itpln.ac.id').toLowerCase();
    const filteredSubmissions = {};
    const filteredEvidence = {};
    const filteredDrafts = {};
    const filteredOverrides = {};

    for (const [entryKey, subVal] of Object.entries(workflow.submissions || {})) {
      const { formId, email: keyEmail } = splitFormAndEmailKey(entryKey);
      if (keyEmail === spiEmail) {
        filteredSubmissions[entryKey] = subVal;
        continue;
      }
      const formObj = formsById.get(String(formId));
      const isApprovedByAdmin = subVal && (subVal.status === 'APPROVED' || subVal.status === 'LOCKED');
      if (isApprovedByAdmin && !formObj?.renbangExplicitlyLocked) {
        filteredSubmissions[entryKey] = subVal;
      }
    }

    for (const [entryKey, evList] of Object.entries(workflow.evidence || {})) {
      const { formId, email: keyEmail } = splitFormAndEmailKey(entryKey);
      if (keyEmail === spiEmail) {
        filteredEvidence[entryKey] = evList;
        continue;
      }
      const formObj = formsById.get(String(formId));
      const subVal = workflow.submissions?.[entryKey];
      const isApprovedByAdmin = subVal && (subVal.status === 'APPROVED' || subVal.status === 'LOCKED');
      if (isApprovedByAdmin && !formObj?.renbangExplicitlyLocked) {
        filteredEvidence[entryKey] = evList;
      }
    }

    for (const [entryKey, draftVal] of Object.entries(workflow.drafts || {})) {
      const { email: keyEmail } = splitFormAndEmailKey(entryKey);
      if (keyEmail === spiEmail) {
        filteredDrafts[entryKey] = draftVal;
      }
    }

    for (const [fId, ovrVal] of Object.entries(workflow.adminOverrides || {})) {
      const formObj = formsById.get(String(fId));
      const valStatus = validationByFormId[fId];
      if ((formObj?.renbangValidatedFinal || valStatus?.isValidated100) && !formObj?.renbangExplicitlyLocked) {
        filteredOverrides[fId] = ovrVal;
      }
    }

    const filteredRevisions = {};
    for (const form of forms) {
      const formRev = workflow.revisions?.[form.id];
      if (!formRev || typeof formRev !== 'object') continue;
      const approvedEmails = new Set([spiEmail]);
      const approvedPics = new Set(normalizePicList(callerUser.picCodes || ['SPI']));
      if (!form.renbangExplicitlyLocked) {
        const prefix = `${form.id}:`;
        const unitsByEmail = new Map(
          (Array.isArray(form.units) ? form.units : [])
            .filter((u) => u?.email)
            .map((u) => [String(u.email).trim().toLowerCase(), u]),
        );
        for (const [entryKey, subVal] of Object.entries(workflow.submissions || {})) {
          if (!entryKey.startsWith(prefix) || !subVal) continue;
          if (!['APPROVED', 'LOCKED'].includes(subVal.status)) continue;
          const em = entryKey.slice(prefix.length).trim().toLowerCase();
          approvedEmails.add(em);
          const uMeta = unitsByEmail.get(em);
          normalizePicList(
            (Array.isArray(subVal.picCodes) && subVal.picCodes.length > 0)
              ? subVal.picCodes
              : (uMeta?.picCodes || []),
          ).forEach((p) => approvedPics.add(p));
        }
      }
      const allowedItemIds = new Set();
      const allowedSecCodes = new Set();
      (form.sections || []).forEach((sec) => {
        (sec.items || []).forEach((item) => {
          const primary = resolveRowPrimaryPic(item);
          if (canCallerEditKpiRow(item, callerUser) || (primary && approvedPics.has(primary))) {
            if (item?.id) allowedItemIds.add(item.id);
            if (sec?.code) allowedSecCodes.add(sec.code);
          }
        });
      });
      const safeItems = {};
      for (const [itemId, revVal] of Object.entries(formRev.items || {})) {
        const revEmail = String(revVal?.targetEmail || '').trim().toLowerCase();
        if (allowedItemIds.has(itemId) && (!revEmail || approvedEmails.has(revEmail))) {
          safeItems[itemId] = revVal;
        }
      }
      const safeSections = {};
      for (const [secCode, revVal] of Object.entries(formRev.sections || {})) {
        const revEmail = String(revVal?.targetEmail || '').trim().toLowerCase();
        if (allowedSecCodes.has(secCode) && (!revEmail || approvedEmails.has(revEmail))) {
          safeSections[secCode] = revVal;
        }
      }
      if (Object.keys(safeItems).length > 0 || Object.keys(safeSections).length > 0) {
        filteredRevisions[form.id] = { items: safeItems, sections: safeSections };
      }
    }

    return {
      ...workflow,
      forms: annotatedForms,
      validationByFormId,
      submissions: filteredSubmissions,
      evidence: filteredEvidence,
      drafts: filteredDrafts,
      adminOverrides: filteredOverrides,
      revisions: filteredRevisions,
    };
  }
  const callerEmail = String(callerUser.email || '').toLowerCase();
  const callerPics = new Set(normalizePicList(callerUser.picCodes || []));
  const filterByOwnEmail = (mapObj) => {
    const out = {};
    for (const [entryKey, val] of Object.entries(mapObj || {})) {
      const { email: keyEmail } = splitFormAndEmailKey(entryKey);
      if (keyEmail && keyEmail === callerEmail) {
        out[entryKey] = val;
      }
    }
    return out;
  };

  // Siapkan nilai, catatan, bukti, & status kontributor lintas-baris (khusus evaluasi rumus koordinat Excel,
  // kolaborasi Co-PIC Read-Only pasca-disahkan Admin, serta override Admin pada baris PIC milik unit sendiri)
  // tanpa mengekspos draf mentah atau pengajuan unit lain yang belum disahkan.
  const scopedAdminOverrides = {};
  const scopedRevisions = {};
  const sanitizedForms = (Array.isArray(workflow.forms) ? workflow.forms : []).map((form) => {
    const sharedValues = {};
    const sharedNotes = {};
    const sharedEvidenceByItem = {};
    const sharedContributorsByItem = {};
    const coPicSubKeys = new Set();
    const coPicItemIds = new Set();
    const coPicPrimaryPicByItemId = new Map();
    const ownEditableSubKeys = new Set();
    const ownEditableItemIds = new Set();
    const ownEditableSectionCodes = new Set();
    const allCustomFormulaSubKeys = new Set();
    const subKeyByCoord = new Map();
    let rowCursor = 2;
    (form.sections || []).forEach((sec) => {
      rowCursor += 1;
      (sec.items || []).forEach((item) => {
        const primary = resolveRowPrimaryPic(item);
        const allRowPics = normalizePicList(item?.coPics?.length ? [primary, ...item.coPics] : (item?.pics ?? item?.picDisplay ?? []));
        const isCallerCoPic = allRowPics.some((p) => p !== primary && callerPics.has(p));
        const isOwnEditable = canCallerEditKpiRow(item, callerUser);
        if (isCallerCoPic && item?.id) {
          coPicItemIds.add(item.id);
          if (primary) coPicPrimaryPicByItemId.set(item.id, primary);
        }
        if (isOwnEditable && item?.id) {
          ownEditableItemIds.add(item.id);
          if (sec?.code) ownEditableSectionCodes.add(sec.code);
        }
        const subs = item.subrows || item.inputs || [];
        subs.forEach((sub, idx) => {
          const rNum = rowCursor + idx;
          if (sub?.key) {
            subKeyByCoord.set(`E${rNum}`, sub.key);
            if (isCallerCoPic) coPicSubKeys.add(sub.key);
            if (isOwnEditable) ownEditableSubKeys.add(sub.key);
          }
        });
        rowCursor += Math.max(1, subs.length);
      });
    });
    (form.sections || []).forEach((sec) => {
      (sec.items || []).forEach((item) => {
        if (item.calcType === 'custom' && item.formulaExpr && canCallerEditKpiRow(item, callerUser)) {
          const matches = String(item.formulaExpr).toUpperCase().match(/\bE\d+\b/g) || [];
          matches.forEach((coord) => {
            const k = subKeyByCoord.get(coord);
            if (k) allCustomFormulaSubKeys.add(k);
          });
        }
      });
    });

    const allowedSharedKeys = new Set([...coPicSubKeys, ...allCustomFormulaSubKeys]);
    const formUnitsByEmail = new Map(
      (Array.isArray(form.units) ? form.units : [])
        .filter((u) => u?.email)
        .map((u) => [String(u.email).trim().toLowerCase(), u]),
    );
    if ((allowedSharedKeys.size > 0 || coPicItemIds.size > 0) && !form.renbangExplicitlyLocked) {
      for (const [entryKey, subRec] of Object.entries(workflow.submissions || {})) {
        const { formId, email: subEmail } = splitFormAndEmailKey(entryKey);
        if (formId !== form.id || !subRec) continue;
        if (!['APPROVED', 'LOCKED'].includes(subRec.status)) continue;
        const unitMeta = formUnitsByEmail.get(subEmail) || null;
        const subPics = normalizePicList(
          (Array.isArray(subRec.picCodes) && subRec.picCodes.length > 0)
            ? subRec.picCodes
            : (unitMeta?.picCodes || (subEmail === 'spi@itpln.ac.id' ? ['SPI'] : [])),
        );
        if (subRec.values) {
          for (const [k, v] of Object.entries(subRec.values)) {
            if (allowedSharedKeys.has(k) && String(v ?? '').trim() !== '') {
              sharedValues[k] = v;
            }
          }
        }
        if (coPicItemIds.size > 0) {
          const matchedCoPicItems = [...coPicItemIds].filter((indId) => {
            const reqPrimary = coPicPrimaryPicByItemId.get(indId);
            return !reqPrimary || subPics.includes(reqPrimary);
          });
          matchedCoPicItems.forEach((indId) => {
            const prevContrib = sharedContributorsByItem[indId];
            if (!prevContrib || (subRec.status === 'LOCKED' && prevContrib.status !== 'LOCKED')) {
              sharedContributorsByItem[indId] = {
                unit: subRec.unit || unitMeta?.name || subEmail,
                status: subRec.status,
                timestamp: subRec.reviewedAt || subRec.submittedAt || '',
                picCodes: subPics,
              };
            }
            const rawNote = String(subRec.notes?.[indId] ?? '').trim();
            if (rawNote) {
              sharedNotes[indId] = rawNote;
            }
          });
          const unitEvList = Array.isArray(workflow.evidence?.[entryKey]) ? workflow.evidence[entryKey] : [];
          unitEvList.forEach((ev) => {
            if (!ev || typeof ev !== 'object') return;
            const evIndId = String(ev.indicatorId || ev.itemId || '');
            if (!evIndId || !matchedCoPicItems.includes(evIndId)) return;
            if (!sharedEvidenceByItem[evIndId]) sharedEvidenceByItem[evIndId] = [];
            if (!sharedEvidenceByItem[evIndId].some((existingEv) => existingEv.id === ev.id)) {
              sharedEvidenceByItem[evIndId].push({
                id: ev.id,
                indicatorId: evIndId,
                kind: ev.kind || (ev.fileId || ev.fileUrl ? 'file' : 'link'),
                label: ev.label || ev.fileName || 'Bukti Capaian',
                url: ev.url || '',
                fileName: ev.fileName || '',
                mimeType: ev.mimeType || '',
                fileSize: ev.fileSize || 0,
                fileId: ev.fileId || '',
                fileUrl: ev.fileUrl || '',
                folderPath: ev.folderPath || '',
                status: ev.status || 'VERIFIED',
                ownerUnit: subRec.unit || unitMeta?.name || ev.ownerUnit || '',
                unitName: subRec.unit || unitMeta?.name || ev.ownerUnit || '',
                submissionStatus: subRec.status,
              });
            }
          });
        }
      }
    }

    const adminOvr = workflow.adminOverrides?.[form.id];
    if (adminOvr && (adminOvr.values || adminOvr.notes)) {
      const ownOvrValues = {};
      for (const [k, v] of Object.entries(adminOvr.values || {})) {
        if (String(v ?? '').trim() === '') continue;
        if (allowedSharedKeys.has(k)) {
          sharedValues[k] = v;
        }
        if (ownEditableSubKeys.has(k)) {
          ownOvrValues[k] = v;
        }
      }
      const ownOvrNotes = {};
      for (const [itemId, noteVal] of Object.entries(adminOvr.notes || {})) {
        const cleanNote = String(noteVal ?? '').trim();
        if (!cleanNote) continue;
        if (ownEditableItemIds.has(itemId)) {
          ownOvrNotes[itemId] = cleanNote;
        }
        if (coPicItemIds.has(itemId) && !form.renbangExplicitlyLocked) {
          sharedNotes[itemId] = cleanNote;
        }
      }
      if (Object.keys(ownOvrValues).length > 0 || Object.keys(ownOvrNotes).length > 0) {
        scopedAdminOverrides[form.id] = {
          ...adminOvr,
          values: ownOvrValues,
          notes: ownOvrNotes,
        };
      }
    }
    const formRev = workflow.revisions?.[form.id];
    if (formRev && typeof formRev === 'object') {
      const safeRevItems = {};
      for (const [itemId, revVal] of Object.entries(formRev.items || {})) {
        const revEmail = String(revVal?.targetEmail || '').trim().toLowerCase();
        if (ownEditableItemIds.has(itemId) && (!revEmail || revEmail === callerEmail)) {
          safeRevItems[itemId] = revVal;
        }
      }
      const safeRevSections = {};
      for (const [secCode, revVal] of Object.entries(formRev.sections || {})) {
        const revEmail = String(revVal?.targetEmail || '').trim().toLowerCase();
        if (ownEditableSectionCodes.has(secCode) && (!revEmail || revEmail === callerEmail)) {
          safeRevSections[secCode] = revVal;
        }
      }
      if (Object.keys(safeRevItems).length > 0 || Object.keys(safeRevSections).length > 0) {
        scopedRevisions[form.id] = { items: safeRevItems, sections: safeRevSections };
      }
    }

    const hasSharedExtra = Object.keys(sharedValues).length > 0
      || Object.keys(sharedNotes).length > 0
      || Object.keys(sharedEvidenceByItem).length > 0
      || Object.keys(sharedContributorsByItem).length > 0;
    return hasSharedExtra
      ? {
          ...form,
          ...(Object.keys(sharedValues).length > 0 ? { sharedValues } : {}),
          ...(Object.keys(sharedNotes).length > 0 ? { sharedNotes } : {}),
          ...(Object.keys(sharedEvidenceByItem).length > 0 ? { sharedEvidenceByItem } : {}),
          ...(Object.keys(sharedContributorsByItem).length > 0 ? { sharedContributorsByItem } : {}),
        }
      : form;
  });

  return {
    ...workflow,
    forms: sanitizedForms,
    submissions: filterByOwnEmail(workflow.submissions),
    evidence: filterByOwnEmail(workflow.evidence),
    drafts: filterByOwnEmail(workflow.drafts),
    adminOverrides: scopedAdminOverrides,
    revisions: scopedRevisions,
  };
}

export function sanitizeAuditLogsForCaller(auditList, caller, workflow = null) {
  if (!Array.isArray(auditList) || !caller) return [];
  if (caller.role === 'superadmin_prp') return auditList;
  if (caller.role === 'pimpinan') return [];
  const callerEmail = String(caller.email || '').trim().toLowerCase();
  if (caller.role !== 'spi') {
    return auditList.filter((entry) => String(entry?.actor || '').trim().toLowerCase() === callerEmail);
  }

  // Untuk Auditor SPI, samarkan ID berkas [evf_*] dan nama file pada unggahan bukti unit yang belum disahkan
  const approvedFileIds = new Set();
  const wf = workflow && typeof workflow === 'object' ? workflow : {};
  const formsById = new Map(
    (Array.isArray(wf.forms) ? wf.forms : []).map((f) => [String(f?.id || ''), f]),
  );
  for (const [entryKey, evList] of Object.entries(wf.evidence || {})) {
    if (!Array.isArray(evList)) continue;
    const { formId, email: keyEmail } = splitFormAndEmailKey(entryKey);
    const formObj = formsById.get(String(formId));
    const subVal = wf.submissions?.[entryKey];
    const isVisibleToSpi = keyEmail === callerEmail
      || (subVal && ['APPROVED', 'LOCKED'].includes(subVal.status) && !formObj?.renbangExplicitlyLocked);
    if (!isVisibleToSpi) continue;
    for (const ev of evList) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.fileId) approvedFileIds.add(String(ev.fileId).trim().toLowerCase());
      if (typeof ev.fileUrl === 'string') {
        const m = ev.fileUrl.match(/\b(evf_[a-f0-9]{16,64})\b/i);
        if (m) approvedFileIds.add(m[1].toLowerCase());
      }
    }
  }

  return auditList.map((entry) => {
    if (!entry || entry.action !== 'EVIDENCE_FILE_UPLOADED') return entry;
    const actorLower = String(entry.actor || '').trim().toLowerCase();
    if (actorLower === callerEmail) return entry;
    const detailStr = String(entry.detail || '');
    const idMatch = detailStr.match(/\b(evf_[a-f0-9]{16,64})\b/i);
    if (idMatch && approvedFileIds.has(idMatch[1].toLowerCase())) {
      return entry;
    }
    return {
      ...entry,
      detail: 'Unggahan berkas bukti unit (tersembunyi hingga pengajuan disahkan Admin)',
    };
  });
}

function buildFormIdForPeriod(periodObj) {
  const raw = String(periodObj?.id || periodObj?.label || 'periode')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `form_kpi_${raw || Date.now().toString(36)}`;
}

export function doesServerFormMatchPeriodObj(form, periodObj) {
  if (!form || !periodObj) return false;
  const pId = String(periodObj.id || '').trim().toLowerCase();
  const pLabel = String(periodObj.label || '').trim().toLowerCase();
  const fPid = String(form.periodId || '').trim().toLowerCase();
  const fPer = String(form.period || '').trim().toLowerCase();
  const fLab = String(form.periodLabel || '').trim().toLowerCase();
  if (pId && (fPid === pId || fPer === pId)) return true;
  if (pLabel && (fLab === pLabel || fPer === pLabel)) return true;
  // Kompatibilitas mundur hanya untuk form bawaan tanpa periodId yang tahunnya identik (mis. form_kpi_2026 & PER-2026, atau PER-2027 & 2027)
  if (!fPid) {
    const idYearMatch = pId.match(/^per-(20\d{2})$/i);
    if (idYearMatch) {
      const yr = idYearMatch[1];
      if (fPer === yr || fPer.includes(yr)) return true;
    }
    if (/^20\d{2}$/.test(pId) && (fPer === pId || fPer.includes(pId))) return true;
  }
  return false;
}

/**
 * Menghapus formulir distribusi KPI (beserta draf/pengajuan/eviden terkait) yang periodenya telah dihapus
 * dari daftar prp_periods agar periode terhapus tidak muncul kembali sebagai opsi basi di pemilih periode PIC.
 */
export function pruneDeletedPeriodFormsFromWorkflow(existingWorkflow, previousPeriods = [], nextPeriods = []) {
  if (!existingWorkflow || typeof existingWorkflow !== 'object') return null;
  if (!Array.isArray(previousPeriods) || previousPeriods.length === 0 || !Array.isArray(nextPeriods)) return null;

  const nextIds = new Set(nextPeriods.map((p) => String(p?.id || '').trim().toLowerCase()).filter(Boolean));
  const nextLabels = new Set(nextPeriods.map((p) => String(p?.label || '').trim().toLowerCase()).filter(Boolean));
  const deletedPeriods = previousPeriods.filter((prev) => {
    if (!prev) return false;
    const prevId = String(prev.id || '').trim().toLowerCase();
    const prevLabel = String(prev.label || '').trim().toLowerCase();
    return (!prevId || !nextIds.has(prevId)) && (!prevLabel || !nextLabels.has(prevLabel));
  });
  if (deletedPeriods.length === 0) return null;

  const forms = Array.isArray(existingWorkflow.forms) ? existingWorkflow.forms : [];
  const removedFormIds = new Set();
  const remainingForms = forms.filter((f) => {
    const matchesDeleted = deletedPeriods.some((dp) => doesServerFormMatchPeriodObj(f, dp));
    const stillInNext = nextPeriods.some((np) => doesServerFormMatchPeriodObj(f, np));
    if (matchesDeleted && !stillInNext) {
      if (f?.id) removedFormIds.add(String(f.id));
      return false;
    }
    return true;
  });
  if (removedFormIds.size === 0) return null;

  const isRemovedKey = (k) => {
    const sep = String(k).lastIndexOf(':');
    const fId = sep > 0 ? String(k).slice(0, sep) : String(k);
    return removedFormIds.has(fId);
  };
  const nextActiveFormId = removedFormIds.has(String(existingWorkflow.activeFormId || ''))
    ? (remainingForms[remainingForms.length - 1]?.id || '')
    : existingWorkflow.activeFormId;

  return {
    ...existingWorkflow,
    activeFormId: nextActiveFormId,
    forms: remainingForms,
    drafts: Object.fromEntries(Object.entries(existingWorkflow.drafts || {}).filter(([k]) => !isRemovedKey(k))),
    submissions: Object.fromEntries(Object.entries(existingWorkflow.submissions || {}).filter(([k]) => !isRemovedKey(k))),
    evidence: Object.fromEntries(Object.entries(existingWorkflow.evidence || {}).filter(([k]) => !isRemovedKey(k))),
    adminOverrides: Object.fromEntries(Object.entries(existingWorkflow.adminOverrides || {}).filter(([fId]) => !removedFormIds.has(fId))),
    revisions: Object.fromEntries(Object.entries(existingWorkflow.revisions || {}).filter(([fId]) => !removedFormIds.has(fId))),
  };
}

/**
 * Memastikan setiap periode berstatus Active di prp_periods memiliki formulir distribusi KPI aktif
 * pada prp_kpi_distribution_v1 sehingga seluruh akun unit kerja (PIC & SPI) dapat langsung mengisi
 * saat Admin mengaktifkan periode baru.
 */
export function ensureKpiFormsForActivePeriods(
  existingWorkflow,
  periodsList = [],
  kpiConfig = null,
  activeUsers = [],
  actorEmail = 'Admin',
) {
  if (!Array.isArray(periodsList) || periodsList.length === 0) return null;
  const activePeriods = periodsList.filter((p) => p && String(p.status || '') === 'Active');

  const base = existingWorkflow && typeof existingWorkflow === 'object'
    ? existingWorkflow
    : { forms: [], submissions: {}, evidence: {}, drafts: {}, revisions: {}, adminOverrides: {} };
  const forms = Array.isArray(base.forms) ? [...base.forms] : [];

  const templateSections = Array.isArray(kpiConfig?.sections) && kpiConfig.sections.length > 0
    ? kpiConfig.sections
    : (forms[forms.length - 1]?.sections?.length > 0 ? forms[forms.length - 1].sections : KPI_SECTIONS_CONFIG);
  const normalizedSections = normalizeKpiSections(JSON.parse(JSON.stringify(templateSections)));

  const kpiUnits = (Array.isArray(activeUsers) ? activeUsers : [])
    .filter((u) => u && u.status !== 'Nonaktif' && ['kpi_only', 'dual', 'spi'].includes(u.role))
    .map((u) => ({
      email: String(u.email || '').trim().toLowerCase(),
      name: u.name || u.unit || u.email,
      unit: u.unit || u.name || u.email,
      role: u.role,
      picCodes: normalizePicList(u.picCodes || (u.role === 'spi' ? ['SPI'] : [])),
    }));

  let changed = false;
  let nextActiveFormId = base.activeFormId || '';
  const nowIso = new Date().toISOString();

  // Sinkronkan perubahan nama (periodLabel), judul, dan tenggat ke formulir eksisting untuk SEMUA status periode (Draft, Active, Archived)
  for (const periodObj of periodsList) {
    if (!periodObj) continue;
    const existingIdx = forms.findIndex((f) => doesServerFormMatchPeriodObj(f, periodObj));
    if (existingIdx < 0) continue;
    const existing = forms[existingIdx];
    const nextLabel = String(periodObj.label || '').trim();
    const nextTitle = nextLabel ? `Lembar Evaluasi KPI ITPLN - ${nextLabel}` : existing.title;
    const nextDeadline = periodObj.submissionDeadline || periodObj.end || existing.deadline || '';
    const needMetaSync = (!existing.periodId && periodObj.id)
      || (nextLabel && existing.periodLabel !== nextLabel)
      || (nextTitle && existing.title !== nextTitle)
      || (nextDeadline && existing.deadline !== nextDeadline)
      || !existing.version;
    if (needMetaSync) {
      forms[existingIdx] = {
        ...existing,
        version: existing.version || existing.structureRevision || 1,
        periodId: existing.periodId || periodObj.id,
        periodLabel: nextLabel || existing.periodLabel || existing.period,
        ...(nextTitle ? { title: nextTitle } : {}),
        deadline: nextDeadline,
        updatedAt: nowIso,
      };
      changed = true;
    }
  }

  for (const periodObj of activePeriods) {
    const existingIdx = forms.findIndex((f) => doesServerFormMatchPeriodObj(f, periodObj));
    if (existingIdx >= 0) {
      if (String(nextActiveFormId) !== String(forms[existingIdx].id)) {
        nextActiveFormId = forms[existingIdx].id;
        changed = true;
      }
      continue;
    }

    let candidateId = buildFormIdForPeriod(periodObj);
    while (forms.some((f) => String(f?.id) === candidateId)) {
      candidateId = `${candidateId}_${Math.random().toString(36).slice(2, 5)}`;
    }
    const useBlankTemplate = String(periodObj.tableTemplate || '').toLowerCase() === 'blank';
    const formSectionsForNewPeriod = useBlankTemplate
      ? normalizeKpiSections([
          {
            code: 'A',
            title: 'PERSPEKTIF KINERJA UTAMA',
            totalWeight: 100,
            isPenaltySection: false,
            items: [
              {
                id: 'A_1',
                no: '1',
                excelNo: '1',
                indikator: 'Indikator Kinerja 1 (sesuaikan di Desainer Tabel KPI)',
                primaryPic: 'PRP',
                coPics: [],
                pics: ['PRP'],
                picDisplay: 'PRP',
                bobot: 100,
                targetNum: 100,
                targetDisplay: '100',
                satuan: '%',
                calcType: 'single_target',
                formula: 'Realisasi / Target x 100%',
                formulaExpr: '',
                subrows: [{ key: 'A_1_r1', label: 'Realisasi Capaian', placeholder: '0' }],
              },
            ],
          },
        ])
      : normalizedSections;
    const templateTableConfig = useBlankTemplate ? null : (kpiConfig?.tableConfig || forms[forms.length - 1]?.tableConfig || null);
    const newForm = {
      id: candidateId,
      version: 1,
      periodId: periodObj.id,
      period: periodObj.id || periodObj.label,
      periodLabel: periodObj.label || periodObj.id,
      title: `Lembar Evaluasi KPI ITPLN - ${periodObj.label || periodObj.id}`,
      deadline: periodObj.submissionDeadline || periodObj.end || '',
      sections: formSectionsForNewPeriod,
      ...(templateTableConfig ? { tableConfig: JSON.parse(JSON.stringify(templateTableConfig)) } : {}),
      units: kpiUnits,
      structureRevision: 1,
      publishedBy: actorEmail,
      publishedAt: nowIso,
      updatedAt: nowIso,
      updatedBy: actorEmail,
    };
    forms.push(newForm);
    nextActiveFormId = newForm.id;
    changed = true;
  }

  if (!changed) return null;
  return {
    ...base,
    activeFormId: nextActiveFormId || base.activeFormId,
    forms,
  };
}
