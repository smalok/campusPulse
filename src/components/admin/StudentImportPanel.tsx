import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Link2,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { EligibleStudentItem } from '../../types/index.ts';
import type { MappedStudentRow, SpreadsheetPreviewSummary } from '../../utils/spreadsheet.ts';
import { isValidEmail } from '../../utils/spreadsheet.ts';

interface StudentImportPanelProps {
  eventId: number;
  eligibleStudents: EligibleStudentItem[];
  onUpdated: () => void;
}

export function StudentImportPanel({
  eventId,
  eligibleStudents,
  onUpdated,
}: StudentImportPanelProps) {
  const [importTab, setImportTab] = useState<'file' | 'sheets' | 'manual'>('file');
  const [uploading, setUploading] = useState(false);
  const [sheetUrl, setSheetUrl] = useState('');
  const [previewFilename, setPreviewFilename] = useState<string | null>(null);
  const [previewRows, setPreviewRows] = useState<MappedStudentRow[]>([]);
  const [detectedColumns, setDetectedColumns] = useState<Record<string, string | null> | null>(null);
  const [importResult, setImportResult] = useState<{
    importedCount: number;
    skippedCount: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);

  // Manual Add form
  const [manualName, setManualName] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualReg, setManualReg] = useState('');
  const [manualDept, setManualDept] = useState('');
  const [manualYear, setManualYear] = useState('');
  const [manualSection, setManualSection] = useState('');
  const [manualSaving, setManualSaving] = useState(false);

  // Inline roster edit & confirmation
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState({
    studentName: '',
    email: '',
    registerNumber: '',
    department: '',
    year: '',
    section: '',
  });
  const [pendingDeleteStudent, setPendingDeleteStudent] = useState<EligibleStudentItem | null>(null);
  const [deletingStudent, setDeletingStudent] = useState(false);

  // Roster search, filter & pagination
  const [rosterSearch, setRosterSearch] = useState('');
  const [rosterSourceFilter, setRosterSourceFilter] = useState<'ALL' | 'import' | 'manual' | 'self_registration'>('ALL');
  const [rosterPage, setRosterPage] = useState(1);
  const ROSTER_PAGE_SIZE = 10;

  const existingEmailSet = useMemo(
    () => new Set(eligibleStudents.map((s) => s.email.toLowerCase())),
    [eligibleStudents],
  );

  const filteredRoster = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase();
    return eligibleStudents.filter((st) => {
      if (rosterSourceFilter !== 'ALL' && st.source !== rosterSourceFilter) return false;
      if (!q) return true;
      return (
        st.studentName.toLowerCase().includes(q) ||
        st.email.toLowerCase().includes(q) ||
        (st.registerNumber || '').toLowerCase().includes(q) ||
        (st.department || '').toLowerCase().includes(q)
      );
    });
  }, [eligibleStudents, rosterSearch, rosterSourceFilter]);

  const rosterTotalPages = Math.max(1, Math.ceil(filteredRoster.length / ROSTER_PAGE_SIZE));
  const pagedRoster = filteredRoster.slice(
    (rosterPage - 1) * ROSTER_PAGE_SIZE,
    rosterPage * ROSTER_PAGE_SIZE,
  );

  // Re-evaluate preview row statuses dynamically when the admin fixes cells inline
  const recomputedPreview = useMemo(() => {
    const seen = new Set<string>();
    let validCount = 0;
    let invalidCount = 0;
    let duplicateCount = 0;
    let enrolledCount = 0;

    const rows = previewRows.map((row) => {
      const name = row.studentName.trim();
      const email = row.email.trim().toLowerCase();
      const errs: string[] = [];
      if (!name) errs.push('Missing name');
      if (!email) errs.push('Missing email');
      else if (!isValidEmail(email)) errs.push('Invalid email');

      let status: MappedStudentRow['status'] = 'valid';
      if (errs.length > 0) {
        status = 'invalid';
        invalidCount++;
      } else if (seen.has(email)) {
        status = 'duplicate_in_file';
        errs.push('Duplicate in import');
        duplicateCount++;
      } else if (existingEmailSet.has(email)) {
        status = 'already_enrolled';
        errs.push('Already eligible');
        enrolledCount++;
      } else {
        seen.add(email);
        validCount++;
      }
      return { ...row, status, errors: errs };
    });

    return { rows, validCount, invalidCount, duplicateCount, enrolledCount };
  }, [previewRows, existingEmailSet]);

  const handleFileUpload = async (file: File) => {
    setError(null);
    setImportResult(null);
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await apiRequest<{ filename: string; preview: SpreadsheetPreviewSummary }>(
        `/api/admin/events/${eventId}/students/preview-upload`,
        {
          method: 'POST',
          body: formData,
        },
      );
      setPreviewFilename(res.filename);
      setDetectedColumns(res.preview.detectedColumns);
      setPreviewRows(res.preview.rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read spreadsheet file.');
    } finally {
      setUploading(false);
    }
  };

  const handleGoogleSheetPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setImportResult(null);
    setUploading(true);
    try {
      const res = await apiRequest<{ filename: string; preview: SpreadsheetPreviewSummary }>(
        `/api/admin/events/${eventId}/students/preview-google-sheet`,
        {
          method: 'POST',
          body: JSON.stringify({ sheetUrl }),
        },
      );
      setPreviewFilename(res.filename);
      setDetectedColumns(res.preview.detectedColumns);
      setPreviewRows(res.preview.rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch Google Sheet.');
    } finally {
      setUploading(false);
    }
  };

  const handleCommitImport = async () => {
    const validRows = recomputedPreview.rows.filter((r) => r.status === 'valid');
    if (validRows.length === 0) {
      setError('There are no valid new rows to import. Fix highlighted rows first.');
      return;
    }
    setError(null);
    setCommitting(true);
    try {
      const res = await apiRequest<{ importedCount: number; skippedCount: number }>(
        `/api/admin/events/${eventId}/students/import`,
        {
          method: 'POST',
          body: JSON.stringify({
            students: validRows.map((r) => ({
              studentName: r.studentName,
              email: r.email,
              registerNumber: r.registerNumber,
              department: r.department,
              year: r.year,
              section: r.section,
            })),
          }),
        },
      );
      setImportResult(res);
      setPreviewRows([]);
      setPreviewFilename(null);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setCommitting(false);
    }
  };

  const handleDownloadSampleCsv = () => {
    const csv = [
      'Student Name,Email,Register Number,Department,Year,Section',
      'Meenakshi Sundaram,meenakshi.s@college.edu,CS22B1041,Computer Science,3rd Year,A',
      'Rohan Verma,rohan.verma@college.edu,EC22B2044,Electronics & Comm.,3rd Year,B',
      'Invalid Email Demo,not-valid-email,IT22B3050,Information Tech.,3rd Year,A',
      'Duplicate Row Demo,meenakshi.s@college.edu,CS22B1041,Computer Science,3rd Year,A',
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample_eligible_students.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleManualAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setManualSaving(true);
    try {
      await apiRequest(`/api/admin/events/${eventId}/students`, {
        method: 'POST',
        body: JSON.stringify({
          studentName: manualName,
          email: manualEmail,
          registerNumber: manualReg,
          department: manualDept,
          year: manualYear,
          section: manualSection,
        }),
      });
      setManualName('');
      setManualEmail('');
      setManualReg('');
      setManualDept('');
      setManualYear('');
      setManualSection('');
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add student.');
    } finally {
      setManualSaving(false);
    }
  };

  const handleSaveEdit = async (studentId: number) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/events/${eventId}/students/${studentId}`, {
        method: 'PUT',
        body: JSON.stringify(editDraft),
      });
      setEditingId(null);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleRemoveStudent = async (student: EligibleStudentItem) => {
    setError(null);
    setDeletingStudent(true);
    try {
      await apiRequest(`/api/admin/events/${eventId}/students/${student.id}`, {
        method: 'DELETE',
      });
      setPendingDeleteStudent(null);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove student.');
    } finally {
      setDeletingStudent(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Importer Panel */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Add Eligible Students</h3>
            <p className="text-xs text-slate-500">
              Direct spreadsheet parsing (Excel .xlsx / CSV / public Google Sheets) with email
              validation and duplicate detection.
            </p>
          </div>
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setImportTab('file')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                importTab === 'file' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Excel / CSV Upload
            </button>
            <button
              type="button"
              onClick={() => setImportTab('sheets')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                importTab === 'sheets' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Google Sheets Link
            </button>
            <button
              type="button"
              onClick={() => setImportTab('manual')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                importTab === 'manual' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Add Manually
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {importResult && (
          <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2.5 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              Import complete: <strong>{importResult.importedCount}</strong> student(s) added to the
              eligible roster ({importResult.skippedCount} skipped).
            </span>
          </div>
        )}

        {importTab === 'file' && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-dashed border-slate-300 rounded-xl p-5 bg-slate-50/70">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                <FileSpreadsheet className="w-4 h-4 text-blue-700" aria-hidden="true" />
                <span>Upload Student Roster (.xlsx or .csv)</span>
              </div>
              <p className="text-xs text-slate-500">
                Required columns: Student Name, Email. Optional: Register Number, Department, Year,
                Section.
              </p>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleDownloadSampleCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sample CSV</span>
              </button>
              <label className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{uploading ? 'Parsing...' : 'Select File'}</span>
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  className="sr-only"
                  disabled={uploading}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFileUpload(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>
        )}

        {importTab === 'sheets' && (
          <form onSubmit={handleGoogleSheetPreview} className="flex flex-col sm:flex-row gap-3">
            <div className="flex-1">
              <label htmlFor="google-sheet-url" className="sr-only">
                Google Sheet URL
              </label>
              <input
                id="google-sheet-url"
                type="url"
                required
                value={sheetUrl}
                onChange={(e) => setSheetUrl(e.target.value)}
                placeholder="https://docs.google.com/spreadsheets/d/..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="submit"
              disabled={uploading}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{uploading ? 'Loading Sheet...' : 'Fetch & Preview'}</span>
            </button>
          </form>
        )}

        {importTab === 'manual' && (
          <form onSubmit={handleManualAdd} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
            <input
              aria-label="Student Name"
              type="text"
              required
              placeholder="Student Name *"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              aria-label="Student Email"
              type="email"
              required
              placeholder="Email Address *"
              value={manualEmail}
              onChange={(e) => setManualEmail(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              aria-label="Register Number"
              type="text"
              placeholder="Register No."
              value={manualReg}
              onChange={(e) => setManualReg(e.target.value)}
              className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
            <input
              aria-label="Department"
              type="text"
              placeholder="Department"
              value={manualDept}
              onChange={(e) => setManualDept(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              aria-label="Year"
              type="text"
              placeholder="Year (e.g. 3rd Year)"
              value={manualYear}
              onChange={(e) => setManualYear(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <input
              aria-label="Section"
              type="text"
              placeholder="Section (e.g. A)"
              value={manualSection}
              onChange={(e) => setManualSection(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <button
              type="submit"
              disabled={manualSaving}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{manualSaving ? 'Adding...' : 'Add Student'}</span>
            </button>
          </form>
        )}

        {/* Import Preview & Inline Error Correction */}
        {previewRows.length > 0 && (
          <div className="space-y-3 pt-2 border-t border-slate-200">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <h4 className="text-sm font-semibold text-slate-900">
                  Import Preview — {previewFilename}
                </h4>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
                  <span className="text-emerald-700 font-medium">
                    {recomputedPreview.validCount} Valid
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-red-700 font-medium">
                    {recomputedPreview.invalidCount} Invalid
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700 font-medium">
                    {recomputedPreview.duplicateCount} Duplicate
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{recomputedPreview.enrolledCount} Already Enrolled</span>
                </div>
                {detectedColumns && (
                  <p className="text-xs text-slate-500">
                    Mapped columns: Name → {detectedColumns.studentName || 'Unmatched'} · Email →{' '}
                    {detectedColumns.email || 'Unmatched'} · Reg No →{' '}
                    {detectedColumns.registerNumber || 'None'} · Dept →{' '}
                    {detectedColumns.department || 'None'}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPreviewRows([]);
                    setPreviewFilename(null);
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Discard
                </button>
                <button
                  type="button"
                  disabled={committing || recomputedPreview.validCount === 0}
                  onClick={() => void handleCommitImport()}
                  className="px-4 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50 whitespace-nowrap"
                >
                  {committing
                    ? 'Importing...'
                    : `Import ${recomputedPreview.validCount} Valid Student(s)`}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Row</th>
                    <th className="py-2.5 px-3 font-medium">Student Name</th>
                    <th className="py-2.5 px-3 font-medium">Email Address</th>
                    <th className="py-2.5 px-3 font-medium">Reg. No</th>
                    <th className="py-2.5 px-3 font-medium">Department</th>
                    <th className="py-2.5 px-3 font-medium">Year</th>
                    <th className="py-2.5 px-3 font-medium">Sec</th>
                    <th className="py-2.5 px-3 font-medium">Validation Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recomputedPreview.rows.map((row, idx) => {
                    const rowBg =
                      row.status === 'invalid'
                        ? 'bg-red-50/70'
                        : row.status === 'duplicate_in_file'
                          ? 'bg-amber-50/70'
                          : row.status === 'already_enrolled'
                            ? 'bg-slate-50'
                            : 'bg-white';
                    return (
                      <tr key={`${row.rowNumber}-${idx}`} className={rowBg}>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-500">
                          {row.rowNumber}
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            aria-label={`Row ${row.rowNumber} name`}
                            type="text"
                            value={row.studentName}
                            onChange={(e) => {
                              const next = [...previewRows];
                              next[idx] = { ...next[idx], studentName: e.target.value };
                              setPreviewRows(next);
                            }}
                            className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            aria-label={`Row ${row.rowNumber} email`}
                            type="text"
                            value={row.email}
                            onChange={(e) => {
                              const next = [...previewRows];
                              next[idx] = { ...next[idx], email: e.target.value };
                              setPreviewRows(next);
                            }}
                            className={`w-full px-2 py-1 text-xs bg-white border rounded ${
                              row.status === 'invalid' ? 'border-red-400' : 'border-slate-300'
                            }`}
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            aria-label={`Row ${row.rowNumber} register number`}
                            type="text"
                            value={row.registerNumber}
                            onChange={(e) => {
                              const next = [...previewRows];
                              next[idx] = { ...next[idx], registerNumber: e.target.value };
                              setPreviewRows(next);
                            }}
                            className="w-28 px-2 py-1 text-xs font-mono bg-white border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            aria-label={`Row ${row.rowNumber} department`}
                            type="text"
                            value={row.department}
                            onChange={(e) => {
                              const next = [...previewRows];
                              next[idx] = { ...next[idx], department: e.target.value };
                              setPreviewRows(next);
                            }}
                            className="w-28 px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            aria-label={`Row ${row.rowNumber} year`}
                            type="text"
                            value={row.year}
                            onChange={(e) => {
                              const next = [...previewRows];
                              next[idx] = { ...next[idx], year: e.target.value };
                              setPreviewRows(next);
                            }}
                            className="w-20 px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            aria-label={`Row ${row.rowNumber} section`}
                            type="text"
                            value={row.section}
                            onChange={(e) => {
                              const next = [...previewRows];
                              next[idx] = { ...next[idx], section: e.target.value };
                              setPreviewRows(next);
                            }}
                            className="w-14 px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-2 px-3">
                          {row.status === 'valid' ? (
                            <span className="text-emerald-700 font-medium">Valid</span>
                          ) : (
                            <span
                              className={
                                row.status === 'invalid'
                                  ? 'text-red-700 font-medium'
                                  : 'text-amber-700 font-medium'
                              }
                            >
                              {row.errors.join(', ')}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            aria-label={`Remove preview row ${row.rowNumber}`}
                            onClick={() =>
                              setPreviewRows((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-slate-400 hover:text-red-700 p-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Saved Eligible Roster Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Eligible Students Roster ({filteredRoster.length}
              {filteredRoster.length !== eligibleStudents.length ? ` of ${eligibleStudents.length}` : ''})
            </h3>
            <p className="text-xs text-slate-500">
              Only students listed here (via import, manual add, or verified self-registration) can
              mark attendance.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Search eligible students"
              type="text"
              value={rosterSearch}
              onChange={(e) => {
                setRosterSearch(e.target.value);
                setRosterPage(1);
              }}
              placeholder="Search name, email, reg no..."
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg w-48"
            />
            <select
              aria-label="Filter by enrollment source"
              value={rosterSourceFilter}
              onChange={(e) => {
                setRosterSourceFilter(
                  e.target.value as 'ALL' | 'import' | 'manual' | 'self_registration',
                );
                setRosterPage(1);
              }}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
            >
              <option value="ALL">All Sources</option>
              <option value="import">Imported</option>
              <option value="manual">Manual Add</option>
              <option value="self_registration">Self-Registered</option>
            </select>
          </div>
        </div>

        {pagedRoster.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            {eligibleStudents.length === 0
              ? 'No eligible students enrolled yet. Upload an Excel/CSV sheet or add students manually above.'
              : 'No eligible students match your current search or filter.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="py-3 px-4 font-medium">Student Name</th>
                  <th className="py-3 px-4 font-medium">Email</th>
                  <th className="py-3 px-4 font-medium">Reg. Number</th>
                  <th className="py-3 px-4 font-medium">Department</th>
                  <th className="py-3 px-4 font-medium">Year / Sec</th>
                  <th className="py-3 px-4 font-medium">Enrollment Source</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedRoster.map((st) => {
                  const isEditing = editingId === st.id;
                  return (
                    <tr key={st.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-medium text-slate-900">
                        {isEditing ? (
                          <input
                            aria-label="Edit student name"
                            value={editDraft.studentName}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, studentName: e.target.value })
                            }
                            className="w-full px-2 py-1 text-xs border border-slate-300 rounded"
                          />
                        ) : (
                          <div>
                            <div>{st.studentName}</div>
                            {st.customResponses && Object.keys(st.customResponses).length > 0 && (
                              <div className="text-[11px] font-normal text-slate-500 mt-0.5 space-x-2">
                                {Object.entries(st.customResponses).map(([k, v]) => (
                                  <span
                                    key={k}
                                    className="inline-block bg-slate-100 px-1.5 py-0.5 rounded"
                                  >
                                    {v}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">
                        {isEditing ? (
                          <input
                            aria-label="Edit student email"
                            value={editDraft.email}
                            onChange={(e) => setEditDraft({ ...editDraft, email: e.target.value })}
                            className="w-full px-2 py-1 text-xs border border-slate-300 rounded"
                          />
                        ) : (
                          st.email
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums">
                        {isEditing ? (
                          <input
                            aria-label="Edit register number"
                            value={editDraft.registerNumber}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, registerNumber: e.target.value })
                            }
                            className="w-28 px-2 py-1 text-xs font-mono border border-slate-300 rounded"
                          />
                        ) : (
                          st.registerNumber || '—'
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">
                        {isEditing ? (
                          <input
                            aria-label="Edit department"
                            value={editDraft.department}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, department: e.target.value })
                            }
                            className="w-28 px-2 py-1 text-xs border border-slate-300 rounded"
                          />
                        ) : (
                          st.department || '—'
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-600">
                        {isEditing ? (
                          <div className="flex gap-1">
                            <input
                              aria-label="Edit year"
                              placeholder="Year"
                              value={editDraft.year}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, year: e.target.value })
                              }
                              className="w-20 px-2 py-1 text-xs border border-slate-300 rounded"
                            />
                            <input
                              aria-label="Edit section"
                              placeholder="Sec"
                              value={editDraft.section}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, section: e.target.value })
                              }
                              className="w-12 px-2 py-1 text-xs border border-slate-300 rounded"
                            />
                          </div>
                        ) : (
                          [st.year, st.section].filter(Boolean).join(' · ') || '—'
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-500 capitalize">
                        {st.source.replace('_', ' ')}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleSaveEdit(st.id)}
                              className="text-xs font-medium text-blue-700 hover:underline"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="text-xs text-slate-500 hover:underline"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              aria-label={`Edit ${st.studentName}`}
                              onClick={() => {
                                setEditingId(st.id);
                                setEditDraft({
                                  studentName: st.studentName,
                                  email: st.email,
                                  registerNumber: st.registerNumber || '',
                                  department: st.department || '',
                                  year: st.year || '',
                                  section: st.section || '',
                                });
                              }}
                              className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
                            >
                              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${st.studentName}`}
                              onClick={() => setPendingDeleteStudent(st)}
                              className="p-1.5 text-slate-500 hover:text-red-700 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {rosterTotalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="tabular-nums">
              Page {rosterPage} of {rosterTotalPages}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={rosterPage <= 1}
                onClick={() => setRosterPage((p) => p - 1)}
                className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={rosterPage >= rosterTotalPages}
                onClick={() => setRosterPage((p) => p + 1)}
                className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {pendingDeleteStudent && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="remove-student-title"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 id="remove-student-title" className="text-base font-bold text-slate-900">
              Remove Student From Eligible Roster?
            </h3>
            <p className="text-sm text-slate-600">
              Removing <strong>{pendingDeleteStudent.studentName}</strong> ({pendingDeleteStudent.email})
              revokes their eligibility for this event and removes any linked attendance record for this
              event.
            </p>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setPendingDeleteStudent(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingStudent}
                onClick={() => void handleRemoveStudent(pendingDeleteStudent)}
                className="px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-lg disabled:opacity-50"
              >
                {deletingStudent ? 'Removing...' : 'Remove Student'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
