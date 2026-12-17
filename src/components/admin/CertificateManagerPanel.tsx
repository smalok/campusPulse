import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Award, Eye, Mail, Save, Sparkles, Upload } from 'lucide-react';
import { apiRequest, getMemorySessionToken } from '../../lib/api.ts';
import { auth } from '../../lib/firebase.ts';
import type {
  CertificateNameLayout,
  EventCertificateItem,
  PresentStudentRow,
} from '../../types/index.ts';
import { DEFAULT_CERTIFICATE_LAYOUT } from '../../utils/attendance.ts';

interface CertificateManagerPanelProps {
  eventId: number;
  eventTitle: string;
  templateDataUrl?: string | null;
  savedLayout?: CertificateNameLayout | null;
  presentStudents: PresentStudentRow[];
  totalEligibleCount: number;
  certificates: EventCertificateItem[];
  onUpdated: () => void | Promise<void>;
}

interface RowCertificateUiState {
  statusLabel: string;
  detailLabel: string | null;
  statusClass: string;
  buttonText: string;
  buttonClass: string;
  buttonDisabled: boolean;
  tooltip?: string;
}

function getRowCertificateUiState(
  cert: EventCertificateItem | undefined,
  isSending: boolean,
  canIssue: boolean,
): RowCertificateUiState {
  if (isSending || cert?.deliveryMode === 'SENDING') {
    return {
      statusLabel: 'Sending...',
      detailLabel: 'Generating PDF & delivering notice',
      statusClass: 'text-blue-700 font-semibold',
      buttonText: 'Sending...',
      buttonClass: 'text-white bg-blue-500 cursor-wait',
      buttonDisabled: true,
    };
  }
  if (cert?.emailedAt) {
    return {
      statusLabel: 'Sent Successfully',
      detailLabel: cert.deliveryMode === 'SMTP' ? 'Email + Portal PDF' : 'Portal Notice PDF',
      statusClass: 'text-emerald-700 font-semibold',
      buttonText: 'Sent Successfully (Resend)',
      buttonClass: 'text-emerald-800 bg-emerald-50 border border-emerald-300 hover:bg-emerald-100',
      buttonDisabled: !canIssue,
      tooltip: 'Already sent. Click to send individually again.',
    };
  }
  if (cert?.emailError) {
    return {
      statusLabel: 'Send Failed',
      detailLabel: 'Portal PDF ready · Email error',
      statusClass: 'text-red-700 font-semibold',
      buttonText: 'Retry Send',
      buttonClass: 'text-white bg-red-600 hover:bg-red-700',
      buttonDisabled: !canIssue,
    };
  }
  if (cert) {
    return {
      statusLabel: 'Name Placed · Ready to Send',
      detailLabel: 'Auto-generated from placement',
      statusClass: 'text-indigo-700 font-semibold',
      buttonText: 'Send Individual',
      buttonClass: 'text-white bg-blue-700 hover:bg-blue-800',
      buttonDisabled: !canIssue,
    };
  }
  return {
    statusLabel: 'Ready to issue',
    detailLabel: null,
    statusClass: 'text-slate-500',
    buttonText: 'Send Individual',
    buttonClass: 'text-white bg-blue-700 hover:bg-blue-800',
    buttonDisabled: !canIssue,
  };
}

export function CertificateManagerPanel({
  eventId,
  eventTitle,
  templateDataUrl,
  savedLayout,
  presentStudents,
  totalEligibleCount,
  certificates,
  onUpdated,
}: CertificateManagerPanelProps) {
  const [previewImgUrl, setPreviewImgUrl] = useState<string | null>(templateDataUrl ?? null);
  const [layout, setLayout] = useState<CertificateNameLayout>(
    savedLayout ?? { ...DEFAULT_CERTIFICATE_LAYOUT },
  );
  const [sampleName, setSampleName] = useState('Rahul Sharma');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(
    () => new Set(presentStudents.map((p) => p.eligibleStudentId)),
  );
  const [uploading, setUploading] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [savingLayout, setSavingLayout] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [bulkSendMode, setBulkSendMode] = useState<'ALL' | 'SELECTED' | 'PORTAL' | null>(null);
  const [sendingIds, setSendingIds] = useState<Set<number>>(() => new Set());
  const [optimisticCerts, setOptimisticCerts] = useState<Record<number, EventCertificateItem>>({});
  const [previewingPdf, setPreviewingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewBoxWidth, setPreviewBoxWidth] = useState(700);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const layoutDirtyRef = useRef(false);
  const lastServerLayoutKeyRef = useRef<string>(JSON.stringify(savedLayout ?? null));
  const initializedSelectionRef = useRef(false);
  const knownStudentIdsRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    setPreviewImgUrl(templateDataUrl ?? null);
  }, [templateDataUrl]);

  useEffect(() => {
    setOptimisticCerts({});
  }, [certificates]);

  useEffect(() => {
    const nextKey = JSON.stringify(savedLayout ?? null);
    if (nextKey !== lastServerLayoutKeyRef.current) {
      lastServerLayoutKeyRef.current = nextKey;
      if (savedLayout && !layoutDirtyRef.current) {
        setLayout(savedLayout);
      }
    }
  }, [savedLayout]);

  const certByStudentId = useMemo(() => {
    const map = new Map<number, EventCertificateItem>();
    for (const c of certificates) {
      map.set(c.eligibleStudentId, c);
    }
    for (const c of Object.values(optimisticCerts)) {
      map.set(c.eligibleStudentId, c);
    }
    return map;
  }, [certificates, optimisticCerts]);

  useEffect(() => {
    const currentIds = new Set(presentStudents.map((p) => p.eligibleStudentId));
    if (!initializedSelectionRef.current) {
      initializedSelectionRef.current = true;
      knownStudentIdsRef.current = currentIds;
      const unsentIds = presentStudents
        .filter((p) => !certByStudentId.get(p.eligibleStudentId)?.emailedAt)
        .map((p) => p.eligibleStudentId);
      setSelectedIds(new Set(unsentIds.length > 0 ? unsentIds : currentIds));
    } else {
      setSelectedIds((prev) => {
        const next = new Set<number>();
        for (const id of currentIds) {
          // Preserve explicit user choice for known IDs; auto-select newly checked-in unsent students
          if (
            prev.has(id) ||
            (!knownStudentIdsRef.current.has(id) && !certByStudentId.get(id)?.emailedAt)
          ) {
            next.add(id);
          }
        }
        return next;
      });
      knownStudentIdsRef.current = currentIds;
    }

    if (presentStudents.length > 0 && sampleName === 'Rahul Sharma') {
      setSampleName(presentStudents[0].studentName);
    }
  }, [presentStudents, sampleName, certByStudentId]);

  useEffect(() => {
    const el = containerRef.current;
    const updateSize = () => {
      if (el) {
        setPreviewBoxWidth(el.clientWidth || 700);
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateSize);
      observer.observe(el);
    }
    return () => {
      window.removeEventListener('resize', updateSize);
      observer?.disconnect();
    };
  }, [previewImgUrl]);

  const unsentPresentStudents = useMemo(
    () => presentStudents.filter((p) => !certByStudentId.get(p.eligibleStudentId)?.emailedAt),
    [presentStudents, certByStudentId],
  );

  const selectedUnsentIds = useMemo(
    () => Array.from(selectedIds).filter((id) => !certByStudentId.get(id)?.emailedAt),
    [selectedIds, certByStudentId],
  );

  const prepareTemplateDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the selected image file.'));
      reader.onload = () => {
        const rawDataUrl = String(reader.result || '');
        // Keep uploads comfortably below Vercel's 4.5 MB request body ceiling while preserving sharpness
        if (file.size <= 1.3 * 1024 * 1024) {
          resolve(rawDataUrl);
          return;
        }
        const img = new Image();
        img.onerror = () => resolve(rawDataUrl);
        img.onload = () => {
          const maxDim = 2000;
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(rawDataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const compressed = canvas.toDataURL('image/jpeg', 0.9);
          resolve(compressed.length < rawDataUrl.length ? compressed : rawDataUrl);
        };
        img.src = rawDataUrl;
      };
      reader.readAsDataURL(file);
    });

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);

    if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
      setError('Please upload a PNG or JPG certificate template image.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Certificate image file must be 10 MB or smaller.');
      return;
    }

    setUploading(true);
    try {
      const dataUrl = await prepareTemplateDataUrl(file);
      const res = await apiRequest<{ layout: CertificateNameLayout }>(
        `/api/admin/events/${eventId}/certificate/template`,
        {
          method: 'PUT',
          body: JSON.stringify({ templateDataUrl: dataUrl, layout }),
        },
      );
      layoutDirtyRef.current = false;
      lastServerLayoutKeyRef.current = JSON.stringify(res.layout);
      setPreviewImgUrl(dataUrl);
      setLayout(res.layout);
      setNotice(
        'Certificate template uploaded. Click "Auto-Detect Name Slot with Gemini" or click/adjust the box manually below.',
      );
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload template.');
    } finally {
      setUploading(false);
    }
  };

  const handleDetectWithGemini = async () => {
    setDetecting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ layout: CertificateNameLayout; modelUsed: string }>(
        `/api/admin/events/${eventId}/certificate/detect-slot`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      );
      layoutDirtyRef.current = false;
      lastServerLayoutKeyRef.current = JSON.stringify(res.layout);
      setLayout(res.layout);
      setNotice(
        `Gemini (${res.modelUsed}) detected the name placement slot. Fine-tune with clicks or sliders if needed.`,
      );
      onUpdated();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gemini auto-detection failed. You can position the name box manually below.',
      );
    } finally {
      setDetecting(false);
    }
  };

  const handleSaveLayout = async () => {
    setSavingLayout(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ layout: CertificateNameLayout }>(
        `/api/admin/events/${eventId}/certificate/layout`,
        {
          method: 'PUT',
          body: JSON.stringify(layout),
        },
      );
      layoutDirtyRef.current = false;
      lastServerLayoutKeyRef.current = JSON.stringify(res.layout);
      setLayout(res.layout);
      setNotice('Certificate name placement saved.');
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save placement.');
    } finally {
      setSavingLayout(false);
    }
  };

  const handlePreviewPdf = async (overrideName?: string) => {
    const nameToRender = (overrideName ?? sampleName).trim() || 'Rahul Sharma';
    if (overrideName) setSampleName(overrideName);
    setPreviewingPdf(true);
    setError(null);
    try {
      let token = getMemorySessionToken();
      if (!token) {
        await auth.authStateReady();
        token = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      }
      const res = await fetch(`/api/admin/events/${eventId}/certificate/preview`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ recipientName: nameToRender, layout }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Preview generation failed.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const win = window.open(url, '_blank', 'noopener,noreferrer');
      if (!win) {
        const a = document.createElement('a');
        a.href = url;
        a.download = `Preview_${nameToRender.replace(/[^a-zA-Z0-9_-]+/g, '_')}_Certificate.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 15000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open PDF preview.');
    } finally {
      setPreviewingPdf(false);
    }
  };

  const issueForTargets = async (
    targetIds: number[],
    sendEmail: boolean,
    options: {
      singleStudent?: PresentStudentRow;
      bulkMode?: 'ALL' | 'SELECTED' | 'PORTAL';
      onlyUnsent?: boolean;
      allowResend?: boolean;
    } = {},
  ) => {
    if (targetIds.length === 0) {
      setError(
        options.bulkMode === 'ALL' || options.bulkMode === 'SELECTED'
          ? 'All eligible attended participants have already received their certificates.'
          : 'Select at least one attended participant first.',
      );
      return;
    }

    setSendingIds((prev) => {
      const next = new Set(prev);
      for (const id of targetIds) next.add(id);
      return next;
    });
    if (!options.singleStudent) {
      setIssuing(true);
      setBulkSendMode(options.bulkMode ?? null);
    }
    setError(null);
    setNotice(null);

    try {
      const res = await apiRequest<{
        issuedCount: number;
        skippedNonAttended: number;
        skippedAlreadySent?: number;
        emailedCount: number;
        emailFailedCount: number;
        emailErrorSample?: string | null;
        certificates?: EventCertificateItem[];
      }>(`/api/admin/events/${eventId}/certificate/issue`, {
        method: 'POST',
        body: JSON.stringify({
          eligibleStudentIds: options.bulkMode === 'ALL' ? undefined : targetIds,
          sendEmail,
          onlyUnsent: options.onlyUnsent ?? false,
          allowResend: options.allowResend ?? false,
          layout,
        }),
      });
      layoutDirtyRef.current = false;
      lastServerLayoutKeyRef.current = JSON.stringify(layout);

      if (res.certificates && res.certificates.length > 0) {
        setOptimisticCerts((prev) => {
          const next = { ...prev };
          for (const cert of res.certificates || []) {
            next[cert.eligibleStudentId] = cert;
          }
          return next;
        });
      }

      await Promise.resolve(onUpdated());

      if (sendEmail && res.issuedCount === 0 && (res.skippedAlreadySent ?? 0) > 0) {
        setNotice(
          `Skipped ${res.skippedAlreadySent} participant(s) who already received their certificate. Use individual row buttons to resend if needed.`,
        );
      } else {
        const baseMsg = options.singleStudent
          ? `Certificate for "${options.singleStudent.studentName}" generated using the saved placement.`
          : `Issued ${res.issuedCount} certificate(s) for "${eventTitle}" with automatic name placement.`;
        const skipSuffix =
          (res.skippedAlreadySent ?? 0) > 0
            ? ` (Skipped ${res.skippedAlreadySent} already sent.)`
            : '';

        if (sendEmail && res.emailFailedCount > 0) {
          setError(
            `Portal certificates saved (${res.issuedCount}), but ${res.emailFailedCount} email(s) failed via SMTP${
              res.emailErrorSample ? `: ${res.emailErrorSample}` : '.'
            } Participants can still download them inside the app.`,
          );
        } else {
          setNotice(
            sendEmail
              ? `${baseMsg} Sent successfully to ${res.emailedCount} participant(s).${skipSuffix}`
              : `${baseMsg} Available now inside participants' CampusPulse portal.`,
          );
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue certificates.');
    } finally {
      setSendingIds((prev) => {
        const next = new Set(prev);
        for (const id of targetIds) next.delete(id);
        return next;
      });
      setIssuing(false);
      setBulkSendMode(null);
    }
  };

  const handleIssueCertificates = async (
    sendEmail: boolean,
    mode: 'ALL' | 'SELECTED' | 'PORTAL',
  ) => {
    if (mode === 'ALL') {
      await issueForTargets(
        unsentPresentStudents.map((s) => s.eligibleStudentId),
        sendEmail,
        { bulkMode: 'ALL', onlyUnsent: true },
      );
      return;
    }
    if (mode === 'SELECTED') {
      await issueForTargets(selectedUnsentIds, sendEmail, {
        bulkMode: 'SELECTED',
        onlyUnsent: true,
      });
      return;
    }
    await issueForTargets(Array.from(selectedIds), false, {
      bulkMode: 'PORTAL',
      allowResend: true,
    });
  };

  const handleImageClickPosition = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const clickXPct = ((e.clientX - rect.left) / rect.width) * 100;
    const clickYPct = ((e.clientY - rect.top) / rect.height) * 100;
    const newLeft = Math.max(0, Math.min(100 - layout.widthPct, clickXPct - layout.widthPct / 2));
    const newTop = Math.max(0, Math.min(100 - layout.heightPct, clickYPct - layout.heightPct / 2));
    layoutDirtyRef.current = true;
    setLayout((prev) => ({
      ...prev,
      xPct: Math.round(newLeft * 10) / 10,
      yPct: Math.round(newTop * 10) / 10,
      detectedBy: 'manual',
    }));
  };

  const updateLayoutManual = (updater: (prev: CertificateNameLayout) => CertificateNameLayout) => {
    layoutDirtyRef.current = true;
    setLayout(updater);
  };

  const scaledPreviewFontPx = Math.max(10, layout.fontSize * (previewBoxWidth / 1000));

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Award className="w-4 h-4 text-blue-700" aria-hidden="true" />
              <span>Certificate Template &amp; Blank-Space Name Placer</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload your PNG/JPG certificate with a blank name line. Auto-place with Gemini Vision
              or click anywhere on the preview &amp; tune sliders manually without AI.
            </p>
          </div>
          <label className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer">
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{uploading ? 'Uploading...' : previewImgUrl ? 'Replace Template' : 'Upload PNG / JPG'}</span>
            <input
              type="file"
              accept="image/png,image/jpeg"
              onChange={(e) => void handleFileUpload(e)}
              disabled={uploading}
              className="hidden"
            />
          </label>
        </div>

        {error && (
          <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
            {error}
          </div>
        )}
        {notice && (
          <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2.5">
            {notice}
          </div>
        )}

        {!previewImgUrl ? (
          <div className="border-2 border-dashed border-slate-300 rounded-xl p-10 text-center space-y-2 bg-slate-50">
            <p className="text-sm font-medium text-slate-700">No certificate template uploaded yet</p>
            <p className="text-xs text-slate-500">
              Upload a clean PNG or JPG certificate (up to 3 MB) leaving a blank line for the
              participant&apos;s name.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-8 space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>Click anywhere on the certificate to reposition the participant name</span>
                <span className="font-mono">
                  {layout.detectedBy === 'gemini' ? 'Placed by Gemini' : 'Manual position'}
                </span>
              </div>
              <div
                ref={containerRef}
                onClick={handleImageClickPosition}
                className="relative w-full border border-slate-300 rounded-lg overflow-hidden cursor-crosshair select-none bg-slate-100"
              >
                <img
                  src={previewImgUrl}
                  alt="Certificate template preview"
                  onLoad={() => {
                    if (containerRef.current) {
                      setPreviewBoxWidth(containerRef.current.clientWidth || 700);
                    }
                  }}
                  className="w-full h-auto block pointer-events-none"
                />
                <div
                  style={{
                    left: `${layout.xPct}%`,
                    top: `${layout.yPct}%`,
                    width: `${layout.widthPct}%`,
                    height: `${layout.heightPct}%`,
                    color: layout.colorHex,
                    fontSize: `${scaledPreviewFontPx}px`,
                    justifyContent:
                      layout.align === 'left'
                        ? 'flex-start'
                        : layout.align === 'right'
                          ? 'flex-end'
                          : 'center',
                  }}
                  className="absolute border-2 border-dashed border-blue-600 bg-blue-500/10 flex items-center px-1 font-bold leading-none whitespace-nowrap overflow-hidden pointer-events-none"
                >
                  {sampleName || 'Rahul Sharma'}
                </div>
              </div>
            </div>

            <div className="lg:col-span-4 space-y-3 bg-slate-50 border border-slate-200 rounded-lg p-4">
              <button
                type="button"
                disabled={detecting}
                onClick={() => void handleDetectWithGemini()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{detecting ? 'Analyzing Image...' : 'Auto-Detect Name Slot with Gemini'}</span>
              </button>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-[11px] font-medium text-slate-700">
                    Preview Participant Name
                  </label>
                  {presentStudents.length > 0 && (
                    <select
                      aria-label="Preview real participant name"
                      value={
                        presentStudents.some((p) => p.studentName === sampleName) ? sampleName : ''
                      }
                      onChange={(e) => {
                        if (e.target.value) setSampleName(e.target.value);
                      }}
                      className="text-[11px] px-1.5 py-0.5 bg-white border border-slate-300 rounded max-w-[140px]"
                    >
                      <option value="">Pick attended...</option>
                      {presentStudents.map((p) => (
                        <option key={p.eligibleStudentId} value={p.studentName}>
                          {p.studentName}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <input
                  type="text"
                  value={sampleName}
                  onChange={(e) => setSampleName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded"
                />
              </div>

              <div>
                <span className="block text-[11px] font-medium text-slate-700 mb-1">
                  Preset Location Snap
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { label: 'Upper', yPct: 36 },
                    { label: 'Center', yPct: 47 },
                    { label: 'Lower', yPct: 58 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
                        updateLayoutManual((prev) => ({
                          ...prev,
                          xPct: 12,
                          widthPct: 76,
                          yPct: preset.yPct,
                          align: 'center',
                          detectedBy: 'manual',
                        }))
                      }
                      className="px-2 py-1 text-[11px] font-medium bg-white border border-slate-300 hover:bg-slate-100 rounded text-slate-700"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                <div>
                  <label className="block font-medium text-slate-700 mb-0.5">
                    Left X ({layout.xPct}%)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={85}
                    step={0.5}
                    value={layout.xPct}
                    onChange={(e) =>
                      updateLayoutManual((prev) => ({
                        ...prev,
                        xPct: Number(e.target.value),
                        detectedBy: 'manual',
                      }))
                    }
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-0.5">
                    Top Y ({layout.yPct}%)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={90}
                    step={0.5}
                    value={layout.yPct}
                    onChange={(e) =>
                      updateLayoutManual((prev) => ({
                        ...prev,
                        yPct: Number(e.target.value),
                        detectedBy: 'manual',
                      }))
                    }
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-0.5">
                    Box Width ({layout.widthPct}%)
                  </label>
                  <input
                    type="range"
                    min={15}
                    max={100}
                    step={1}
                    value={layout.widthPct}
                    onChange={(e) =>
                      updateLayoutManual((prev) => ({
                        ...prev,
                        widthPct: Number(e.target.value),
                        detectedBy: 'manual',
                      }))
                    }
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-0.5">
                    Font Size ({layout.fontSize})
                  </label>
                  <input
                    type="range"
                    min={14}
                    max={96}
                    step={1}
                    value={layout.fontSize}
                    onChange={(e) =>
                      updateLayoutManual((prev) => ({
                        ...prev,
                        fontSize: Number(e.target.value),
                        detectedBy: 'manual',
                      }))
                    }
                    className="w-full"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    Text Color
                  </label>
                  <input
                    type="color"
                    value={layout.colorHex}
                    onChange={(e) =>
                      updateLayoutManual((prev) => ({
                        ...prev,
                        colorHex: e.target.value.toUpperCase(),
                      }))
                    }
                    className="h-8 w-full border border-slate-300 rounded cursor-pointer"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    Alignment
                  </label>
                  <select
                    value={layout.align}
                    onChange={(e) =>
                      updateLayoutManual((prev) => ({
                        ...prev,
                        align: e.target.value as 'left' | 'center' | 'right',
                      }))
                    }
                    className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded"
                  >
                    <option value="center">Center</option>
                    <option value="left">Left</option>
                    <option value="right">Right</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  disabled={savingLayout}
                  onClick={() => void handleSaveLayout()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg"
                >
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{savingLayout ? 'Saving...' : 'Save Placement'}</span>
                </button>
                <button
                  type="button"
                  disabled={previewingPdf}
                  onClick={() => void handlePreviewPdf()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg"
                >
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{previewingPdf ? 'Rendering PDF...' : 'Preview Sample PDF'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Attended-Only Issuance Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Attended Participants Eligible for Certificates ({presentStudents.length})
            </h3>
            <p className="text-xs text-slate-500">
              Certificates are issued strictly to verified <strong>PRESENT</strong> participants (
              {Math.max(0, totalEligibleCount - presentStudents.length)} non-attended registrant(s)
              excluded automatically).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!previewImgUrl || issuing || sendingIds.size > 0 || selectedIds.size === 0}
              onClick={() => void handleIssueCertificates(false, 'PORTAL')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg disabled:opacity-50"
            >
              {issuing && bulkSendMode === 'PORTAL' ? 'Updating...' : `Portal Only (${selectedIds.size})`}
            </button>
            {selectedIds.size > 0 && selectedIds.size < presentStudents.length && (
              <button
                type="button"
                disabled={
                  !previewImgUrl ||
                  issuing ||
                  sendingIds.size > 0 ||
                  selectedUnsentIds.length === 0
                }
                title={
                  selectedUnsentIds.length === 0
                    ? 'Selected participant(s) have already been sent. Use their individual row button to resend.'
                    : undefined
                }
                onClick={() => void handleIssueCertificates(true, 'SELECTED')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg disabled:opacity-50"
              >
                <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {issuing && bulkSendMode === 'SELECTED'
                    ? 'Sending...'
                    : selectedUnsentIds.length === 0
                      ? 'Selected Already Sent'
                      : `Send Selected (${selectedUnsentIds.length})`}
                </span>
              </button>
            )}
            <button
              type="button"
              disabled={
                !previewImgUrl ||
                issuing ||
                sendingIds.size > 0 ||
                presentStudents.length === 0 ||
                unsentPresentStudents.length === 0
              }
              title={
                presentStudents.length > 0 && unsentPresentStudents.length === 0
                  ? 'All attended participants already received their certificates. Use individual row buttons to resend.'
                  : undefined
              }
              onClick={() => void handleIssueCertificates(true, 'ALL')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
            >
              <Mail className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {issuing && bulkSendMode === 'ALL'
                  ? 'Sending...'
                  : presentStudents.length > 0 && unsentPresentStudents.length === 0
                    ? 'All Sent Successfully'
                    : `Send to All (${unsentPresentStudents.length})`}
              </span>
            </button>
          </div>
        </div>

        {(error || notice) && (
          <div className="px-5 pt-3 space-y-2">
            {error && (
              <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2">
                {error}
              </div>
            )}
            {notice && (
              <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2">
                {notice}
              </div>
            )}
          </div>
        )}

        {presentStudents.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No students have marked PRESENT attendance yet. Only attended participants appear here.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4">
                    <input
                      type="checkbox"
                      aria-label="Select all attended participants"
                      checked={selectedIds.size === presentStudents.length}
                      onChange={(e) =>
                        setSelectedIds(
                          e.target.checked
                            ? new Set(presentStudents.map((s) => s.eligibleStudentId))
                            : new Set(),
                        )
                      }
                      className="rounded accent-blue-700"
                    />
                  </th>
                  <th className="py-2.5 px-4 font-medium">Participant Name</th>
                  <th className="py-2.5 px-4 font-medium">Email</th>
                  <th className="py-2.5 px-4 font-medium">Certificate Status</th>
                  <th className="py-2.5 px-4 font-medium">Certificate ID</th>
                  <th className="py-2.5 px-4 font-medium text-right">Individual Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {presentStudents.map((st) => {
                  const cert = certByStudentId.get(st.eligibleStudentId);
                  const isSending = sendingIds.has(st.eligibleStudentId);
                  const ui = getRowCertificateUiState(
                    cert,
                    isSending,
                    Boolean(previewImgUrl && !issuing),
                  );
                  return (
                    <tr key={st.eligibleStudentId} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(st.eligibleStudentId)}
                          onChange={(e) => {
                            const next = new Set(selectedIds);
                            if (e.target.checked) next.add(st.eligibleStudentId);
                            else next.delete(st.eligibleStudentId);
                            setSelectedIds(next);
                          }}
                          className="rounded accent-blue-700"
                        />
                      </td>
                      <td className="py-2.5 px-4 font-medium text-slate-900">{st.studentName}</td>
                      <td className="py-2.5 px-4 text-slate-600">{st.email}</td>
                      <td className="py-2.5 px-4">
                        <div>
                          <span className={ui.statusClass}>{ui.statusLabel}</span>
                          {ui.detailLabel && (
                            <span className="text-[11px] text-slate-500 ml-1.5">
                              · {ui.detailLabel}
                            </span>
                          )}
                          {cert?.emailError && !isSending && (
                            <div
                              className="text-[11px] text-red-600 mt-0.5 max-w-xs truncate"
                              title={cert.emailError}
                            >
                              {cert.emailError}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        {cert?.certificateNumber || '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={!previewImgUrl || previewingPdf}
                            onClick={() => void handlePreviewPdf(st.studentName)}
                            className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded disabled:opacity-40"
                          >
                            Preview PDF
                          </button>
                          <button
                            type="button"
                            disabled={ui.buttonDisabled}
                            title={ui.tooltip}
                            onClick={() =>
                              void issueForTargets([st.eligibleStudentId], true, {
                                singleStudent: st,
                                allowResend: true,
                              })
                            }
                            className={`px-2.5 py-1 text-[11px] font-medium rounded disabled:opacity-50 ${ui.buttonClass}`}
                          >
                            {ui.buttonText}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
