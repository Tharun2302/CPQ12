import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CalendarClock,
  Eye,
  FileText,
  Loader2,
  Search,
  X,
  XCircle,
  ArrowLeft,
  PenLine,
  Bell,
  RotateCcw,
  MoreVertical,
  Copy,
  Lock,
  Download,
  Upload,
  Trash2,
} from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useApprovalWorkflows } from '../hooks/useApprovalWorkflows';
import { BACKEND_URL } from '../config/api';
import { getDocumentFileInlineUrl, iframeSrcFromDocumentPreview } from '../utils/documentPreviewUrl';
import { authAwareError, getAuthHeaders } from '../utils/authUtils';
import { redlineSaveMessage } from '../utils/redlineSaveMessage';
import { formatStepActor } from '../utils/approvalActor';
import PdfCanvasViewer from './PdfCanvasViewer';
import EditDatesModal from './EditDatesModal';
import OnlyOfficeEditor from './OnlyOfficeEditor';
import { SUPPRESS_PII } from '../analytics/privacy';
import {
  computeApprovalTiming,
  decisionTimeMs,
  stepTimingTooltip,
  timingForStep,
} from '../utils/approvalTiming';
import { StepTimeLabel, TotalTimeLabel } from './approval/ApprovalStepTime';
import { saveAs } from 'file-saver';
import {
  approvalCsvFileName,
  buildApprovalCsv,
  inMonth,
  inPendingStage,
  monthLabel,
  monthOptions,
  PENDING_STAGE_LABELS,
  pendingStageOf,
  visibleStepNumbers,
  type PendingStage,
} from '../utils/approvalMonthExport';

const PENDING_STAGES = Object.keys(PENDING_STAGE_LABELS) as PendingStage[];
const FILTER_SELECT_CLASS =
  'h-full min-h-[2.5rem] w-full sm:w-auto rounded-lg bg-white border border-gray-200 px-3 py-2.5 text-base leading-snug text-gray-900 sm:px-4';

type ViewKey = 'dashboard' | 'pending' | 'approved' | 'rejected';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

/** Parse `YYYY-MM-DD` from a date input as a local calendar day. */
const parseDateInputLocal = (s: string): Date | null => {
  const parts = s.trim().split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [y, m, d] = parts;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return new Date(y, m - 1, d);
};

const badgeClass = (status: string) => {
  switch (status) {
    case 'approved':
      return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200/80';
    case 'denied':
      return 'bg-rose-50 text-rose-800 ring-1 ring-rose-200/80';
    case 'in_progress':
      return 'bg-teal-50 text-teal-800 ring-1 ring-teal-200/80';
    case 'pending':
    default:
      return 'bg-amber-50 text-amber-900 ring-1 ring-amber-200/80';
  }
};

const Sparkline: React.FC<{ data: number[]; stroke: string; invisible?: boolean }> = ({
  data,
  stroke,
  invisible = false,
}) => {
  const w = 48;
  const h = 14;
  const pad = 2;
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const range = Math.max(max - min, 1);

  const points = data
    .map((v, i) => {
      const x = pad + (i * (w - pad * 2)) / Math.max(data.length - 1, 1);
      const y = h - pad - ((v - min) * (h - pad * 2)) / range;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      aria-hidden="true"
      className={invisible ? 'shrink-0 invisible' : 'shrink-0'}
    >
      <polyline points={points} fill="none" stroke={stroke} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" opacity="0.95" />
    </svg>
  );
};

const StatValue: React.FC<{ value: number; loading: boolean }> = ({ value, loading }) =>
  loading ? (
    <div className="h-6 w-10 rounded bg-gray-200 animate-pulse" aria-hidden="true" />
  ) : (
    <div className="text-2xl font-extrabold text-gray-900 tabular-nums leading-none">{value}</div>
  );

const getStep = (workflow: any, role: string) => {
  const steps = workflow?.workflowSteps || [];
  return steps.find((s: any) => s?.role === role);
};

const hasRole = (workflow: any, role: string) =>
  Array.isArray(workflow?.workflowSteps) && workflow.workflowSteps.some((s: any) => s?.role === role);

const labelFromRole = (role: string) => {
  switch (role) {
    case 'Team Approval':
      return 'Team';
    case 'Technical Team':
      return 'Tech';
    case 'Legal Team':
      return 'Legal';
    case 'Deal Desk':
      return 'Deal Desk';
    case 'Migration Manager':
      return 'MM';
    case 'Account Manager':
      return 'AM';
    default:
      return role || 'Step';
  }
};

const redlineBadgeTitle = (workflow: any): string => {
  const edits = Array.isArray(workflow?.redlineEdits) ? workflow.redlineEdits : [];
  const latest = edits[edits.length - 1];
  if (latest) {
    const approved = (latest.approvedStepsBefore || []).map(labelFromRole);
    return approved.length
      ? `Edited during approval, after ${approved.join(', ')} approved. Later approvers review the edited version.`
      : 'Edited during approval, before any step was approved.';
  }
  if (workflow?.redlineForked) {
    return 'A redline copy was saved from this agreement. The document under approval is unchanged.';
  }
  return 'This agreement was edited using Edit for RedLine';
};

const stepStatusLabel = (status?: string) => {
  if (!status) return 'pending';
  return status === 'denied' ? 'rejected' : status.replace('_', ' ');
};

const stepperDotClass = (idx: number, currentIdx: number, rawStatus?: string) => {
  const s = rawStatus || 'pending';
  if (s === 'denied') return 'bg-[#FCA5A5]';
  if (s === 'approved') return 'bg-[#86EFAC]';
  if (idx < currentIdx) return 'bg-[#86EFAC]';
  if (idx === currentIdx) return 'bg-[#FCD34D]';
  return 'bg-gray-300';
};

const stepperLabelClass = (idx: number, currentIdx: number, rawStatus?: string) => {
  const s = rawStatus || 'pending';
  if (s === 'denied') return 'text-[#991B1B]';
  if (s === 'approved') return 'text-[#166534]';
  if (idx === currentIdx) return 'text-gray-900 font-semibold';
  return 'text-gray-600';
};

const ApprovalDashboard: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const showStandaloneBackLink = location.pathname !== '/approval';
  const userIsApprovalAdmin = Boolean((user as any)?.isApprovalAdmin);
  const currentUserEmail = String((user as any)?.email || '').trim().toLowerCase();

  /** True when the signed-in user requested this approval; approval admins get the same actions. */
  const isWorkflowCreator = (workflow: any): boolean => {
    const me = (user?.email || '').trim().toLowerCase();
    const creator = String(workflow?.creatorEmail || workflow?.createdBy || '').trim().toLowerCase();
    return !!me && !!creator && me === creator;
  };

  const [activeView, setActiveView] = useState<ViewKey>('dashboard');
  const [query, setQuery] = useState('');
  // Filter the list to a single requester (the user who generated the agreement). '' = all.
  const [requesterFilter, setRequesterFilter] = useState('');
  // 'YYYY-MM' of the created date; '' = all months
  const [monthFilter, setMonthFilter] = useState('');
  const [stageFilter, setStageFilter] = useState<PendingStage | ''>('');
  const [selectedWorkflow, setSelectedWorkflow] = useState<any | null>(null);
  const [editDatesDocId, setEditDatesDocId] = useState<string | null>(null);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [documentPreviewUrl, setDocumentPreviewUrl] = useState<string | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  // Tracks which workflow is currently being prepared for eSign (loading state)
  const [processingEsignId, setProcessingEsignId] = useState<string | null>(null);
  // Tracks which workflow's eSign is being reset
  const [resettingEsignId, setResettingEsignId] = useState<string | null>(null);
  // Tracks which workflow reminder is being sent + per-workflow success flash
  const [sendingReminderId, setSendingReminderId] = useState<string | null>(null);

  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [cancelingApprovalId, setCancelingApprovalId] = useState<string | null>(null);
  const [deletingApprovalId, setDeletingApprovalId] = useState<string | null>(null);
  const [actionToast, setActionToast] = useState<string | null>(null);

  // "Edit for RedLine" — OnlyOffice Word-style editor opened from an approval card.
  const [redlineDocId, setRedlineDocId] = useState<string | null>(null);
  const [redlineSessionId, setRedlineSessionId] = useState<string | null>(null);
  const [redlineConfig, setRedlineConfig] = useState<any | null>(null);
  const [redlineEditorUrl, setRedlineEditorUrl] = useState<string>('');
  const [isStartingRedline, setIsStartingRedline] = useState<string | null>(null); // documentId being opened
  const [isFinalizingRedline, setIsFinalizingRedline] = useState(false);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null); // documentId being downloaded

  const {
    workflows,
    isLoading,
    refreshWorkflows,
    updateWorkflow,
    deleteWorkflow,
  } = useApprovalWorkflows();

  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  useEffect(() => {
    if (!isLoading) setHasLoadedOnce(true);
  }, [isLoading]);
  // Focus and post-action refreshes must keep the current list on screen instead of a spinner
  const isInitialLoading = isLoading && !hasLoadedOnce && workflows.length === 0;

  const flashToast = (msg: string) => {
    setActionToast(msg);
    window.setTimeout(() => setActionToast((m) => (m === msg ? null : m)), 3000);
  };

  const copyToClipboard = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  };

  const handleCopyApprovalLink = async (workflow: any) => {
    // Ask the backend for a secure portal link for the current pending step. This mints a
    // fresh token and points at /approval/:workflowId?role=..&token=.. (the role-based approval
    // portal). Building the URL client-side as /approval?id=.. would just reopen the dashboard,
    // and would lack the role+token the portal requires — so always go through the API.
    try {
      const res = await fetch(`${BACKEND_URL}/api/approval-workflows/${encodeURIComponent(workflow.id)}/portal-link`, {
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.link) {
        flashToast(authAwareError(res.status, data?.error, 'Could not generate approval link'));
        return;
      }
      await copyToClipboard(data.link);
      flashToast('Approval link copied');
    } catch {
      flashToast('Could not generate approval link');
    }
  };

  // Download the approval agreement as a PDF. Works for every workflow status:
  // documents under an active workflow 403 on the /file download endpoint, so we
  // pull the bytes via the preview dataUrl (or /file?inline=1) and save them client-side.
  const handleDownloadPdf = async (workflow: any) => {
    const docId = workflow?.documentId;
    if (!docId) {
      alert('No document is attached to this approval.');
      return;
    }
    setDownloadingPdfId(workflow.id);
    try {
      let blob: Blob | null = null;

      // 1) Preferred: preview endpoint returns a base64 dataUrl even while the
      //    workflow is pending (when /file downloads are blocked).
      try {
        const previewResp = await fetch(`${BACKEND_URL}/api/documents/${encodeURIComponent(docId)}/preview`);
        if (previewResp.ok) {
          const result = await previewResp.json();
          if (result?.success && typeof result.dataUrl === 'string' && result.dataUrl.startsWith('data:')) {
            blob = await (await fetch(result.dataUrl)).blob();
          }
        }
      } catch { /* fall through to the file stream */ }

      // 2) Fallback: binary PDF stream (inline=1 is always permitted).
      if (!blob) {
        const fileResp = await fetch(getDocumentFileInlineUrl(String(docId)));
        if (!fileResp.ok) throw new Error(`Download failed (${fileResp.status})`);
        blob = await fileResp.blob();
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${String(docId)}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      flashToast('Agreement PDF downloaded');
    } catch (e) {
      console.error('Failed to download agreement PDF:', e);
      alert('Could not download the agreement PDF. Please try again.');
    } finally {
      setDownloadingPdfId(null);
    }
  };

  const handleCancelApproval = async (workflow: any) => {
    if (!window.confirm(`Reject this approval for "${workflow.clientName || workflow.documentId || 'this item'}"?\n\nThe approval workflow will stop progressing and be marked as rejected.`)) {
      return;
    }
    setCancelingApprovalId(workflow.id);
    try {
      await updateWorkflow(workflow.id, { status: 'denied' });
      flashToast('Approval rejected');
    } catch {
      alert('Could not reject the approval. Please try again.');
    } finally {
      setCancelingApprovalId(null);
    }
  };

  // Permanently remove an approval request. Irreversible, so the confirm names the record;
  // the backend re-checks that the caller is the requester or an approval admin.
  const handleDeleteApproval = async (workflow: any) => {
    const label = workflow.dealName || workflow.clientName || workflow.documentId || 'this approval';
    if (!window.confirm(`Delete "${label}" permanently?\n\nThis removes the approval request and its progress. This cannot be undone.`)) {
      return;
    }
    setDeletingApprovalId(workflow.id);
    try {
      // deleteWorkflow prunes the local list itself, so no refetch is needed here.
      await deleteWorkflow(workflow.id);
      flashToast('Approval deleted');
      // The card is gone — close the menu and drop any modal bound to it.
      setOpenMenuId(null);
      setSelectedWorkflow((cur: any) => (cur?.id === workflow.id ? null : cur));
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not delete the approval. Please try again.');
    } finally {
      setDeletingApprovalId(null);
    }
  };

  // Open the OnlyOffice "Edit for RedLine" editor for an approval's document.
  const handleOpenRedline = async (documentId: string) => {
    if (!documentId) return;
    setIsStartingRedline(documentId);
    try {
      const resp = await fetch(
        `${BACKEND_URL}/api/onlyoffice/start-session-from-document/${encodeURIComponent(documentId)}`,
        { method: 'POST', headers: getAuthHeaders() },
      );
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.success) throw new Error(authAwareError(resp.status, data?.error || data?.message, 'Failed to open the editor'));
      setRedlineDocId(documentId);
      setRedlineSessionId(data.sessionId);
      setRedlineEditorUrl(data.editorUrl);
      setRedlineConfig(data.config);
    } catch (e) {
      alert(
        e instanceof Error
          ? e.message
          : 'Could not open the redline editor. Make sure OnlyOffice is running.',
      );
    } finally {
      setIsStartingRedline(null);
    }
  };

  const closeRedline = () => {
    setRedlineDocId(null);
    setRedlineSessionId(null);
    setRedlineConfig(null);
    setRedlineEditorUrl('');
  };

  // After the user clicks Done: force-save, wait for the edited DOCX+PDF, then overwrite the document.
  const handleFinalizeRedline = async () => {
    if (!redlineSessionId) return;
    setIsFinalizingRedline(true);
    try {
      try {
        await fetch(`${BACKEND_URL}/api/onlyoffice/force-save/${redlineSessionId}`, { method: 'POST' });
      } catch {
        /* still poll for any auto-saved version */
      }

      const start = Date.now();
      let data: any = null;
      while (Date.now() - start < 30000) {
        const r = await fetch(`${BACKEND_URL}/api/onlyoffice/result/${redlineSessionId}`);
        if (r.ok) {
          data = await r.json();
          if (data?.status === 'ready') break;
          if (data?.status === 'no-changes' || data?.status === 'editor-error' || data?.status === 'pdf-failed') break;
        }
        await new Promise((res) => setTimeout(res, 1500));
      }

      if (data?.status === 'ready') {
        const persist = await fetch(
          `${BACKEND_URL}/api/onlyoffice/persist-to-document/${redlineSessionId}`,
          { method: 'POST', headers: getAuthHeaders() },
        );
        const pdata = await persist.json().catch(() => null);
        if (!persist.ok || !pdata?.success) {
          throw new Error(authAwareError(persist.status, pdata?.error || pdata?.message, 'Failed to save the edited document'));
        }
        flashToast(redlineSaveMessage(pdata));
        closeRedline();
        // The backend just set hasRedlineEdit on the linked workflows; refetch so the
        // "Redline Agreement" badge appears without a page reload.
        await refreshWorkflows();
      } else if (data?.status === 'no-changes') {
        flashToast('No changes to save');
        closeRedline();
      } else {
        alert('Saving the edited document timed out. Click Save in the editor first, then try Done again.');
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not save the edited document.');
    } finally {
      setIsFinalizingRedline(false);
    }
  };

  /**
   * Creates an eSign document from the approved workflow's agreement and
   * navigates to the place-fields page so the creator can add recipients,
   * place signature fields, and send for e-signature.
   */
  const handleProceedToEsign = async (workflow: any) => {
    setProcessingEsignId(workflow.id);
    try {
      const res = await fetch(`${BACKEND_URL}/api/esign/documents/from-approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({
          documentId: workflow.documentId,
          uploaded_by: workflow.creatorEmail || 'approval-workflow',
          requested_by_name: workflow.creatorName || '',
          requested_by_email: workflow.creatorEmail || '',
          workflowId: workflow.id,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.document?.id) {
        throw new Error(data.error || 'Failed to create e-sign document');
      }
      // Clear pending-approval sessionStorage so the place-fields page shows
      // "Send for Signature" directly (approval is already complete)
      sessionStorage.removeItem('quotePendingApproval');
      // Go straight to place-fields, where recipients are added and signature fields placed.
      navigate(`/esign/${data.document.id}/place-fields`);
    } catch (err: any) {
      alert(err?.message || 'Failed to open e-sign. Please try again.');
    } finally {
      setProcessingEsignId(null);
    }
  };

  /**
   * Checks the current status of an existing eSign document and navigates
   * to the appropriate page:
   *   - 'draft'              → place-fields (add recipients/fields and send)
   *   - 'sent' / 'completed' → tracking/status page
   *   - not found / voided   → create a fresh document via handleProceedToEsign
   */
  const handleProceedToEsignWithCheck = async (workflow: any) => {
    const esignDocId = workflow.esignDocumentId;
    if (!esignDocId) {
      handleProceedToEsign(workflow);
      return;
    }
    setProcessingEsignId(workflow.id);
    try {
      const res = await fetch(`${BACKEND_URL}/api/esign/documents/${esignDocId}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.document) {
        const docStatus: string = data.document.status || 'draft';
        sessionStorage.removeItem('quotePendingApproval');
        if (docStatus === 'draft') {
          navigate(`/esign/${esignDocId}/place-fields`);
        } else {
          // sent, completed, denied, voided — show tracking page
          navigate(`/esign/${esignDocId}/status`);
        }
      } else {
        // Document not found or invalid — create a new one
        setProcessingEsignId(null);
        handleProceedToEsign(workflow);
      }
    } catch {
      // Network error — fall back to creating a new document
      setProcessingEsignId(null);
      handleProceedToEsign(workflow);
    } finally {
      setProcessingEsignId(null);
    }
  };

  /**
   * Resets the e-sign for a workflow by deleting the existing esign document
   * (recipients, fields, files) and clearing the reference so the user can
   * click "Proceed to e-Sign" again to start fresh.
   */
  const handleResetEsign = async (workflow: any) => {
    const confirmed = window.confirm(
      'Reset e-sign for this quote?\n\nThis will delete the current signing document, all recipients, and placed fields. You will be able to add recipients and fields again from scratch.\n\nThis cannot be undone.'
    );
    if (!confirmed) return;
    setResettingEsignId(workflow.id);
    try {
      const res = await fetch(`${BACKEND_URL}/api/approval-workflows/${encodeURIComponent(workflow.id)}/reset-esign`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(authAwareError(res.status, data.error, 'Failed to reset e-sign'));
      await refreshWorkflows();
    } catch (err: any) {
      alert(err?.message || 'Failed to reset e-sign. Please try again.');
    } finally {
      setResettingEsignId(null);
    }
  };

  /** Sends a reminder email to the current pending approver. */
  const handleSendReminder = async (workflowId: string) => {
    setSendingReminderId(workflowId);
    try {
      const res = await fetch(`${BACKEND_URL}/api/approval-workflows/${encodeURIComponent(workflowId)}/remind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(authAwareError(res.status, data.error, 'Failed to send reminder'));
      flashToast('Reminder sent to the current approver');
    } catch (err: any) {
      alert(err?.message || 'Failed to send reminder. Please try again.');
    } finally {
      setSendingReminderId(null);
    }
  };

  // Refetch workflows when user returns to this tab/window so Deal Desk "Email sent" shows after Legal approval
  const refreshRef = useRef(refreshWorkflows);
  refreshRef.current = refreshWorkflows;
  useEffect(() => {
    const onFocus = () => refreshRef.current();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const now = new Date();

  const normalized = query.trim().toLowerCase();

  const {
    all,
    pending,
    approved,
    rejected,
    sparkPending,
    sparkApproved,
    sparkRejected,
    sparkAll,
    stageCounts,
  } = useMemo(() => {
    const safe = (workflows || []).filter(Boolean);

    const isPending = (w: any) => w.status === 'pending' || w.status === 'in_progress';
    const isApproved = (w: any) => w.status === 'approved';
    const isRejected = (w: any) => w.status === 'denied';

    const matchesQuery = (w: any) => {
      if (!normalized) return true;
      const doc = String(w.documentId || '').toLowerCase();
      const client = String(w.clientName || '').toLowerCase();
      const creator = String(w.creatorEmail || '').toLowerCase();
      return doc.includes(normalized) || client.includes(normalized) || creator.includes(normalized);
    };

    // Helper function to sort by createdAt (descending - newest first)
    const sortByCreatedAt = (a: any, b: any) => {
      // Sort by createdAt (creation date) - descending order (newest first)
      // Ensure dates are treated as proper Date objects
      const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      
      // Handle invalid dates
      if (isNaN(dateA) && isNaN(dateB)) return 0;
      if (isNaN(dateA)) return 1; // Put invalid dates at the end
      if (isNaN(dateB)) return -1; // Put invalid dates at the end
      
      return dateB - dateA; // Descending order (newest first)
    };

    const inSelectedMonth = safe.filter((w) => inMonth(w, monthFilter));
    // Counted before the stage filter, so every stage keeps its own number in the dropdown
    const counts: Record<PendingStage, number> = { team: 0, technical: 0, legal: 0 };
    for (const w of inSelectedMonth.filter(matchesQuery)) {
      const stage = pendingStageOf(w);
      if (stage) counts[stage] += 1;
    }
    const inView = inSelectedMonth.filter((w) => inPendingStage(w, stageFilter));
    const pendingAll = inView.filter(isPending).filter(matchesQuery).sort(sortByCreatedAt);
    const approvedAll = inView.filter(isApproved).filter(matchesQuery).sort(sortByCreatedAt);
    const rejectedAll = inView.filter(isRejected).filter(matchesQuery).sort(sortByCreatedAt);

    // Dashboard list: show everything (pending + approved + rejected), sorted by createdAt (most recent first).
    const allSorted = inView
      .filter(matchesQuery)
      .sort(sortByCreatedAt);

    // 7-day sparklines (today inclusive)
    const dayKeys = Array.from({ length: 7 }, (_, i) => {
      const d = startOfDay(new Date(now));
      d.setDate(d.getDate() - (6 - i));
      return d.toISOString().slice(0, 10);
    });
    const idxFor = (isoDateKey: string) => dayKeys.indexOf(isoDateKey);
    const sparkP = new Array(7).fill(0);
    const sparkA = new Array(7).fill(0);
    const sparkR = new Array(7).fill(0);
    const sparkTot = new Array(7).fill(0);

    for (const w of safe) {
      const createdKey = w.createdAt ? startOfDay(new Date(w.createdAt)).toISOString().slice(0, 10) : null;
      const updatedKey = (w.updatedAt || w.createdAt) ? startOfDay(new Date(w.updatedAt || w.createdAt)).toISOString().slice(0, 10) : null;

      if (createdKey) {
        const idx = idxFor(createdKey);
        if (idx >= 0) {
          sparkTot[idx] += 1;
          if (isPending(w)) sparkP[idx] += 1;
        }
      }
      if (updatedKey) {
        const idx = idxFor(updatedKey);
        if (idx >= 0 && isApproved(w)) sparkA[idx] += 1;
        if (idx >= 0 && isRejected(w)) sparkR[idx] += 1;
      }
    }

    return {
      all: allSorted,
      pending: pendingAll,
      approved: approvedAll,
      rejected: rejectedAll,
      sparkPending: sparkP,
      sparkApproved: sparkA,
      sparkRejected: sparkR,
      sparkAll: sparkTot,
      stageCounts: counts,
    };
  }, [workflows, normalized, monthFilter, stageFilter]);

  const monthChoices = useMemo(() => {
    const options = monthOptions((workflows || []).filter(Boolean));
    // Keep the picked month listed after its last deal is deleted, so the dropdown never hides an active filter
    if (monthFilter && !options.some((opt) => opt.value === monthFilter)) {
      options.push({ value: monthFilter, label: monthLabel(monthFilter), count: 0 });
    }
    return options;
  }, [workflows, monthFilter]);

  const list = useMemo(() => {
    switch (activeView) {
      case 'pending':
        return pending;
      case 'approved':
        return approved;
      case 'rejected':
        return rejected;
      default:
        return all;
    }
  }, [activeView, all, pending, approved, rejected]);

  // Unique requesters (agreement generators) present in the current list, for the dropdown.
  const requesterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of list as any[]) {
      const key = String(w?.creatorEmail || w?.creatorName || '').trim().toLowerCase();
      if (!key) continue;
      const label = String(w?.creatorName || w?.creatorEmail || '').trim();
      if (!map.has(key)) map.set(key, label || key);
    }
    // Keep the picked requester listed when the month or tab has none of their deals, so the dropdown never hides an active filter
    if (requesterFilter && !map.has(requesterFilter)) {
      const owner = (workflows || []).find(
        (w: any) => String(w?.creatorEmail || w?.creatorName || '').trim().toLowerCase() === requesterFilter,
      );
      map.set(requesterFilter, String(owner?.creatorName || owner?.creatorEmail || requesterFilter).trim());
    }
    return Array.from(map.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [list, requesterFilter, workflows]);

  // Approved and rejected deals are never waiting at a stage, so a stage filter there would only empty the list
  useEffect(() => {
    if (activeView === 'approved' || activeView === 'rejected') setStageFilter('');
  }, [activeView]);

  const pickStage = (value: string) => {
    const stage = PENDING_STAGES.includes(value as PendingStage) ? (value as PendingStage) : '';
    setStageFilter(stage);
    if (stage) setActiveView('pending');
  };

  const filteredList = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list as any[]).filter((w) => {
      // Requester dropdown filter
      if (requesterFilter) {
        const key = String(w?.creatorEmail || w?.creatorName || '').trim().toLowerCase();
        if (key !== requesterFilter) return false;
      }
      // Free-text search across deal / quote ID / client / requester
      if (q) {
        const haystack = [
          w?.documentId,
          w?.clientName,
          w?.creatorName,
          w?.creatorEmail,
        ]
          .map((v) => String(v ?? '').toLowerCase())
          .join(' ');
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [list, query, requesterFilter]);

  const downloadMonthCsv = () => {
    const csv = buildApprovalCsv(filteredList, Date.now());
    saveAs(new Blob([csv], { type: 'text/csv;charset=utf-8' }), approvalCsvFileName(monthFilter, stageFilter));
  };

  // Use the existing "View Details" behavior by navigating to the modal in other dashboards.
  const revokeObjectUrlIfAny = () => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  };

  const closePreviewModal = () => {
    setShowPreviewModal(false);
    setSelectedWorkflow(null);
    setIsPreviewLoading(false);
    setPreviewError(null);
    setDocumentPreviewUrl(null);
    revokeObjectUrlIfAny();
  };

  const openAgreementPreview = async (workflow: any) => {
    setSelectedWorkflow(workflow);
    setShowPreviewModal(true);
    setIsPreviewLoading(true);
    setPreviewError(null);
    setDocumentPreviewUrl(null);
    revokeObjectUrlIfAny();

    const docId = workflow?.documentId;
    if (!docId) {
      setPreviewError('No document ID found for this workflow.');
      setIsPreviewLoading(false);
      return;
    }

    try {
      // 1) Preferred: preview endpoint returns a data URL for iframe
      const previewResp = await fetch(`${BACKEND_URL}/api/documents/${docId}/preview`);
      if (previewResp.ok) {
        const result = await previewResp.json();
        if (result?.success) {
          const src =
            iframeSrcFromDocumentPreview(result, docId) || getDocumentFileInlineUrl(docId);
          setDocumentPreviewUrl(src);
          setIsPreviewLoading(false);
          return;
        }
      }

      // 2) Fallback: binary PDF stream (avoid JSON /api/documents/:id in iframe — that showed raw text on mobile)
      setDocumentPreviewUrl(getDocumentFileInlineUrl(docId));
      setIsPreviewLoading(false);
    } catch (e) {
      console.error('Failed to load agreement preview:', e);
      setPreviewError('Failed to load the agreement. Please try again.');
      setIsPreviewLoading(false);
    }
  };

  const listSectionTitle =
    activeView === 'dashboard'
      ? 'All Approvals'
      : activeView === 'pending'
        ? 'Pending Approvals'
        : activeView === 'approved'
          ? 'Approved'
          : 'Rejected';

  return (
    <div
      className="w-full max-w-full min-w-0 bg-white text-slate-800"
      style={{ fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell', 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif" }}
    >
      {actionToast && (
        <div className="fixed bottom-6 right-6 z-[70] flex items-center gap-2 rounded-xl bg-slate-900 text-white px-4 py-3 shadow-lg">
          <Check className="h-4 w-4 text-emerald-400 shrink-0" />
          <span className="text-sm font-medium">{actionToast}</span>
        </div>
      )}
      {showStandaloneBackLink && (
        <button
          type="button"
          onClick={() => navigate('/deal')}
          className="fixed top-[4.5rem] left-2 z-50 inline-flex items-center gap-1.5 sm:gap-2 px-2.5 py-2 sm:top-4 sm:left-4 sm:px-3 rounded-lg bg-white text-gray-700 hover:bg-gray-50 border border-gray-300 shadow-lg transition-colors max-w-[calc(100vw-1rem)]"
          title="Back to home"
        >
          <ArrowLeft className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
          <span className="text-xs sm:text-sm font-medium truncate">Back to home</span>
        </button>
      )}

      <main className="w-full max-w-full min-w-0 box-border py-2 px-0 sm:px-1 sm:py-3">
          {/* Summary cards: white panels with colored top accent (reference layout) */}
          <div className="grid min-w-0 w-full grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={() => setActiveView('dashboard')}
                  className={`rounded-lg bg-white border border-gray-200 border-t-4 border-t-slate-500 px-2.5 sm:px-3 py-2.5 shadow-sm text-left w-full min-w-0 transition-all hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-0 ${
                    activeView === 'dashboard' ? 'shadow-md ring-1 ring-slate-200' : ''
                  }`}
                  aria-pressed={activeView === 'dashboard'}
                  aria-label={`All approvals: ${isInitialLoading ? 'loading' : `${all.length} items`}. Click to show the full list.`}
                >
                  <div className="flex items-center justify-between">
                    <div className="text-gray-500 text-xs font-semibold uppercase tracking-wide">All Approvals</div>
                  </div>
                  <div className="mt-1 flex items-end justify-between gap-2">
                    <StatValue value={all.length} loading={isInitialLoading} />
                    <Sparkline data={sparkAll} stroke="#64748B" invisible={isInitialLoading} />
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveView('approved')}
                  className={`rounded-lg bg-white border border-gray-200 border-t-4 border-t-emerald-500 px-2.5 sm:px-3 py-2.5 shadow-sm text-left w-full min-w-0 transition-all hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-0 ${
                    activeView === 'approved' ? 'shadow-md ring-1 ring-emerald-200' : ''
                  }`}
                  aria-pressed={activeView === 'approved'}
                  aria-label={`Approved: ${isInitialLoading ? 'loading' : `${approved.length} deals`}. Click to view all approved deals.`}
                >
                  <div className="flex items-center justify-between">
                    <div className="text-gray-500 text-xs font-semibold uppercase tracking-wide">Approved</div>
                  </div>
                  <div className="mt-1 flex items-end justify-between gap-2">
                    <StatValue value={approved.length} loading={isInitialLoading} />
                    <Sparkline data={sparkApproved} stroke="#059669" invisible={isInitialLoading} />
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveView('pending')}
                  className={`rounded-lg bg-white border border-gray-200 border-t-4 border-t-amber-400 px-2.5 sm:px-3 py-2.5 shadow-sm text-left w-full min-w-0 transition-all hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-0 ${
                    activeView === 'pending' ? 'shadow-md ring-1 ring-amber-200' : ''
                  }`}
                  aria-label={`Pending approvals: ${isInitialLoading ? 'loading' : `${pending.length} in queue`}. Click to view the pending list.`}
                >
                  <div className="flex items-center justify-between">
                    <div className="text-gray-500 text-xs font-semibold uppercase tracking-wide">Pending Approvals</div>
                  </div>
                  <div className="mt-1 flex items-end justify-between gap-2">
                    <StatValue value={pending.length} loading={isInitialLoading} />
                    <Sparkline data={sparkPending} stroke="#D97706" invisible={isInitialLoading} />
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveView('rejected')}
                  className={`rounded-lg bg-white border border-gray-200 border-t-4 border-t-rose-500 px-2.5 sm:px-3 py-2.5 shadow-sm text-left w-full min-w-0 transition-all hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:ring-offset-0 ${
                    activeView === 'rejected' ? 'shadow-md ring-1 ring-rose-200' : ''
                  }`}
                  aria-label="Show rejected workflows"
                >
                  <div className="flex items-center justify-between">
                    <div className="text-gray-500 text-xs font-semibold uppercase tracking-wide">Rejected</div>
                  </div>
                  <div className="mt-1 flex items-end justify-between gap-2">
                    <StatValue value={rejected.length} loading={isInitialLoading} />
                    <Sparkline data={sparkRejected} stroke="#f87171" invisible={isInitialLoading} />
                  </div>
                </button>
              </div>

          {/* List */}
          <div className="mt-3 min-w-0 max-w-full">
            <div
              className={`flex min-w-0 max-w-full flex-col gap-3 mb-3 lg:flex-row lg:items-center lg:gap-3 ${
                activeView === 'dashboard' ? '' : 'lg:justify-between'
              }`}
            >
              {activeView !== 'dashboard' && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div className="text-lg font-bold text-gray-900">{listSectionTitle}</div>
                  <button
                    type="button"
                    onClick={() => setActiveView('dashboard')}
                    className="text-sm font-semibold text-teal-700 hover:text-teal-800 underline underline-offset-2"
                  >
                    All approvals
                  </button>
                </div>
              )}
              <div
                className={`flex min-w-0 w-full max-w-full flex-wrap items-stretch gap-3 ${
                  activeView === 'dashboard' ? '' : 'lg:flex-1 lg:min-w-0'
                }`}
              >
                <div className="flex min-h-[2.5rem] min-w-[16rem] flex-1 basis-[20rem]">
                  <div className="flex h-full min-h-[2.5rem] min-w-0 w-full items-center gap-2.5 rounded-lg bg-white border border-gray-200 px-3 py-2.5 sm:px-4 lg:min-h-0">
                    <Search className="h-5 w-5 shrink-0 text-gray-400" aria-hidden />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search by deal / quote ID / client / requester..."
                      className="min-h-0 min-w-0 flex-1 bg-transparent py-0.5 text-base leading-snug text-gray-900 placeholder:text-gray-500"
                    />
                  </div>
                </div>
                <div className="flex min-h-[2.5rem] w-full sm:w-auto">
                  <select
                    value={requesterFilter}
                    onChange={(e) => setRequesterFilter(e.target.value)}
                    title="Filter by who generated the agreement"
                    className={FILTER_SELECT_CLASS}
                  >
                    <option value="">All requesters</option>
                    {requesterOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-h-[2.5rem] w-full sm:w-auto">
                  <select
                    value={monthFilter}
                    onChange={(e) => setMonthFilter(e.target.value)}
                    title="Show deals created in this month"
                    aria-label="Filter by month created"
                    className={FILTER_SELECT_CLASS}
                  >
                    <option value="">All months</option>
                    {monthChoices.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label} ({opt.count})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-h-[2.5rem] w-full sm:w-auto">
                  <select
                    value={stageFilter}
                    onChange={(e) => pickStage(e.target.value)}
                    title="Show only pending deals waiting at this approval stage"
                    aria-label="Filter pending deals by approval stage"
                    className={FILTER_SELECT_CLASS}
                  >
                    <option value="">All stages</option>
                    {PENDING_STAGES.map((stage) => (
                      <option key={stage} value={stage}>
                        Pending at {PENDING_STAGE_LABELS[stage]} ({stageCounts[stage]})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={downloadMonthCsv}
                  disabled={isInitialLoading || filteredList.length === 0}
                  title="Download the deals shown below with the time each approval step took"
                  className="inline-flex min-h-[2.5rem] items-center justify-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-base font-medium text-gray-800 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  <Download className="h-4 w-4 shrink-0" aria-hidden />
                  Download
                </button>
                <div className="ml-auto flex shrink-0 items-center justify-center text-sm text-gray-600 sm:text-base whitespace-nowrap">
                  {isInitialLoading ? (
                    'Loading…'
                  ) : (
                    <>
                      Showing <span className="text-gray-900 font-semibold tabular-nums mx-0.5">{filteredList.length}</span>
                      {(query.trim() || requesterFilter) && list.length !== filteredList.length && (
                        <span className="text-gray-500"> of {list.length}</span>
                      )}
                      {' '}items
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="grid min-w-0 max-w-full grid-cols-1 gap-2.5">
              {filteredList.map((workflow: any) => {
                const status = workflow.status || 'pending';
                const statusLabel = String(status).replace('_', ' ');
                const requestedBy = workflow.creatorName || workflow.creatorEmail || '—';
                const createdAt = workflow.createdAt ? new Date(workflow.createdAt) : null;
                // The server applies the same rule: the requester or an approval admin
                const canManage = isWorkflowCreator(workflow) || userIsApprovalAdmin;
                const canCopyLink = canManage;
                // Any signed-in user may redline an agreement; the server requires the login too
                const canRedline = Boolean(currentUserEmail);

                const teamStep = getStep(workflow, 'Team Approval');
                const technicalStep = getStep(workflow, 'Technical Team');
                const legalStep = getStep(workflow, 'Legal Team');
                const migrationManagerStep = getStep(workflow, 'Migration Manager');
                const accountManagerStep = getStep(workflow, 'Account Manager');

                return (
                  <div
                    key={workflow.id}
                    className="group min-w-0 max-w-full rounded-lg bg-white border border-gray-200 p-3.5 sm:p-4 shadow-sm hover:shadow-md hover:border-gray-300 transition-all"
                  >
                    <div className="flex min-w-0 max-w-full flex-col gap-2.5 xl:flex-row xl:items-stretch xl:justify-between xl:gap-3">
                      <div className="min-w-0 flex-1 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,10rem)_minmax(0,14rem)] gap-x-4 gap-y-2">
                        <div className="min-w-0 sm:col-span-2 xl:col-span-1">
                          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                            <div className="min-w-0 truncate text-sm font-semibold text-gray-900">
                              {workflow.documentId || 'Untitled Quote / SOW'}
                            </div>
                            <span
                              className={`inline-flex items-center justify-center rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${badgeClass(
                                status
                              )}`}
                              aria-label={`Status: ${statusLabel}`}
                            >
                              {statusLabel}
                            </span>
                            {workflow.isManualApproval && (
                              <span
                                className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2.5 py-0.5 text-xs font-bold text-violet-700 whitespace-nowrap"
                                title="This approval was started from a manually uploaded agreement"
                                aria-label="Uploaded agreement"
                              >
                                <Upload className="w-3 h-3 shrink-0" />
                                Uploaded Agreement
                              </span>
                            )}
                            {workflow.hasRedlineEdit && (
                              <span
                                className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-700 whitespace-nowrap"
                                title={redlineBadgeTitle(workflow)}
                                aria-label="Redline agreement"
                              >
                                <PenLine className="w-3 h-3 shrink-0" />
                                Redline Agreement
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-sm text-gray-700">
                            Requested by <span className="text-gray-900 font-semibold">{requestedBy}</span>
                          </div>
                          {workflow.reminderDays > 0 && (
                            <div className="mt-1.5 flex items-center gap-1">
                              <Bell className="w-3 h-3 text-amber-500 shrink-0" />
                              <span className="text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5 whitespace-nowrap">
                                Reminder every {workflow.reminderDays} day{workflow.reminderDays > 1 ? 's' : ''}
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="min-w-0">
                          <div className="text-sm font-semibold uppercase tracking-wide text-gray-500">Created</div>
                          <div className="mt-1 text-sm font-semibold text-gray-900 leading-snug">
                            {createdAt ? createdAt.toLocaleDateString('en-GB') : '—'}
                          </div>
                          <div className="text-xs text-gray-600 leading-snug">
                            {createdAt ? createdAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true }) : ''}
                          </div>
                        </div>

                        <div className="min-w-0">
                          <div className="text-sm font-semibold uppercase tracking-wide text-gray-500">Client</div>
                          <div {...SUPPRESS_PII} className="mt-1 text-base font-semibold text-gray-900 truncate" title={workflow.clientName || undefined}>
                            {workflow.clientName || '—'}
                          </div>
                        </div>
                      </div>

                      <div className="flex w-full shrink-0 items-center gap-2 self-stretch sm:w-auto sm:self-start lg:self-stretch">
                        {/* Primary: Proceed to e-Sign — approved only, requester or approval admin */}
                        {status === 'approved' && (
                          <button
                            type="button"
                            onClick={() => canManage
                              ? handleProceedToEsignWithCheck(workflow)
                              : alert('Only the requester or an approval admin can proceed to e-sign for this approval.')}
                            disabled={processingEsignId === workflow.id || resettingEsignId === workflow.id}
                            title={canManage ? 'Approval complete — add recipients, place fields and send for e-signature' : 'Only the requester or an approval admin can proceed to e-sign for this approval'}
                            className={`inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-md border px-3.5 py-2 text-sm font-semibold shadow-sm transition-all whitespace-nowrap ${
                              !canManage
                                ? 'bg-emerald-300 border-emerald-300 text-white/90 cursor-not-allowed'
                                : processingEsignId === workflow.id || resettingEsignId === workflow.id
                                  ? 'bg-emerald-600 border-emerald-600 text-white opacity-70 cursor-not-allowed'
                                  : 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700 hover:border-emerald-700'
                            }`}
                          >
                            {processingEsignId === workflow.id ? (
                              <>
                                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                <span>Opening…</span>
                              </>
                            ) : (
                              <>
                                <PenLine className="h-4 w-4 shrink-0" />
                                <span>e-Sign</span>
                              </>
                            )}
                          </button>
                        )}

                        {/* Preview — available to everyone */}
                        <button
                          type="button"
                          onClick={() => openAgreementPreview(workflow)}
                          title="Preview document"
                          aria-label="Preview document"
                          className="inline-flex items-center justify-center w-9 h-9 rounded-md bg-white border border-gray-300 text-gray-600 hover:bg-gray-50 hover:border-gray-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400/50 transition-all"
                        >
                          <Eye className="h-5 w-5 text-gray-500" />
                        </button>
                        {/* Same rule as the server: requester or approval admin */}
                        <button
                          type="button"
                          onClick={() => { if (!canCopyLink) { alert('Only the requester or an approval admin can copy the approval link.'); return; } handleCopyApprovalLink(workflow); }}
                          title={canCopyLink ? 'Copy approval link' : 'Only the requester or an approval admin can copy the approval link'}
                          aria-label="Copy approval link"
                          className={`inline-flex items-center justify-center w-9 h-9 rounded-md bg-white border border-gray-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400/50 transition-all ${canCopyLink ? 'text-gray-600 hover:bg-gray-50 hover:border-gray-400' : 'text-gray-400 cursor-not-allowed'}`}
                        >
                          <Copy className="h-5 w-5" />
                        </button>
                        {/* More Actions ⋮ — Reminder, Edit/View Dates, Cancel Approval, Reset (requester or approval admin) */}
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => setOpenMenuId(openMenuId === workflow.id ? null : workflow.id)}
                            title="More actions"
                            aria-label="More actions"
                            aria-expanded={openMenuId === workflow.id}
                            className="inline-flex items-center justify-center w-9 h-9 rounded-md border border-gray-300 bg-white text-gray-600 hover:bg-gray-50 hover:border-gray-400"
                          >
                            <MoreVertical className="h-5 w-5" />
                          </button>
                          {openMenuId === workflow.id && (() => {
                            const enabledItemCls = 'flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50';
                            const lockedItemCls = 'flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-gray-400 hover:bg-gray-50 cursor-not-allowed';
                            const itemCls = canManage ? enabledItemCls : lockedItemCls;
                            const lock = !canManage ? <Lock className="h-3 w-3 ml-auto shrink-0" /> : null;
                            return (
                              <>
                                <div className="fixed inset-0 z-40" aria-hidden onClick={() => setOpenMenuId(null)} />
                                <div className="absolute right-0 top-full mt-1 z-50 min-w-[190px] rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
                                  {(status === 'pending' || status === 'in_progress') && (
                                    <button
                                      type="button"
                                      onClick={() => { setOpenMenuId(null); if (!canManage) { alert('Only the requester or an approval admin can send reminders for this approval.'); return; } handleSendReminder(workflow.id); }}
                                      disabled={canManage && sendingReminderId === workflow.id}
                                      className={itemCls}
                                      title={canManage ? undefined : 'Only the requester or an approval admin can send reminders for this approval'}
                                    >
                                      {canManage && sendingReminderId === workflow.id ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Bell className="h-4 w-4 shrink-0" />}
                                      Reminder
                                      {lock}
                                    </button>
                                  )}
                                  {workflow.documentId && (
                                    <button
                                      type="button"
                                      onClick={() => { setOpenMenuId(null); handleDownloadPdf(workflow); }}
                                      disabled={downloadingPdfId === workflow.id}
                                      className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                                      title="Download the approval agreement as a PDF"
                                    >
                                      {downloadingPdfId === workflow.id
                                        ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                        : <Download className="h-4 w-4 shrink-0" />}
                                      Download PDF
                                    </button>
                                  )}
                                  {workflow.documentId && (
                                    <button
                                      type="button"
                                      onClick={() => { setOpenMenuId(null); if (!canManage) { alert('Only the requester or an approval admin can edit dates for this approval.'); return; } setEditDatesDocId(String(workflow.documentId)); }}
                                      className={itemCls}
                                      title={canManage ? 'Edit project start / effective / expiry dates' : 'Only the requester or an approval admin can edit dates for this approval'}
                                    >
                                      <CalendarClock className="h-4 w-4 shrink-0" />
                                      Edit Dates
                                      {lock}
                                    </button>
                                  )}
                                  {workflow.documentId && (
                                    <button
                                      type="button"
                                      onClick={() => { setOpenMenuId(null); if (!canRedline) { alert('Sign in to edit this document.'); return; } handleOpenRedline(String(workflow.documentId)); }}
                                      disabled={canRedline && isStartingRedline === String(workflow.documentId)}
                                      aria-disabled={!canRedline}
                                      className={canRedline ? enabledItemCls : lockedItemCls}
                                      title={canRedline ? 'Open the Word editor to redline this document' : 'Sign in to edit this document'}
                                    >
                                      {canRedline && isStartingRedline === String(workflow.documentId)
                                        ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                        : <PenLine className="h-4 w-4 shrink-0" />}
                                      Edit for RedLine
                                      {!canRedline && <Lock className="h-3 w-3 ml-auto shrink-0" />}
                                    </button>
                                  )}
                                  {status === 'approved' && workflow.esignDocumentId && (
                                    <button
                                      type="button"
                                      onClick={() => { setOpenMenuId(null); if (!canManage) { alert('Only the requester or an approval admin can reset e-sign for this approval.'); return; } handleResetEsign(workflow); }}
                                      disabled={canManage && (resettingEsignId === workflow.id || processingEsignId === workflow.id)}
                                      className={itemCls}
                                      title={canManage ? undefined : 'Only the requester or an approval admin can reset e-sign for this approval'}
                                    >
                                      {canManage && resettingEsignId === workflow.id ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <RotateCcw className="h-4 w-4 shrink-0" />}
                                      Reset e-Sign
                                      {lock}
                                    </button>
                                  )}
                                  {(status === 'pending' || status === 'in_progress') && (
                                    <button
                                      type="button"
                                      onClick={() => { setOpenMenuId(null); if (!canManage) { alert('Only the requester or an approval admin can cancel this approval.'); return; } handleCancelApproval(workflow); }}
                                      disabled={canManage && cancelingApprovalId === workflow.id}
                                      className={`${itemCls} ${canManage ? 'hover:bg-red-50 hover:text-red-600' : ''}`}
                                      title={canManage ? undefined : 'Only the requester or an approval admin can cancel this approval'}
                                    >
                                      {canManage && cancelingApprovalId === workflow.id ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <XCircle className="h-4 w-4 shrink-0" />}
                                      Cancel Approval
                                      {lock}
                                    </button>
                                  )}
                                  {/* Delete — requester or approval admin, any status. Separated and red-tinted
                                      because it is the only irreversible action in this menu. */}
                                  <div className="my-1 border-t border-gray-100" />
                                  <button
                                    type="button"
                                    onClick={() => { setOpenMenuId(null); if (!canManage) { alert('Only the requester or an approval admin can delete this approval.'); return; } handleDeleteApproval(workflow); }}
                                    disabled={canManage && deletingApprovalId === workflow.id}
                                    className={canManage
                                      ? 'flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50 disabled:opacity-50'
                                      : itemCls}
                                    title={canManage ? 'Permanently delete this approval request' : 'Only the requester or an approval admin can delete this approval'}
                                  >
                                    {canManage && deletingApprovalId === workflow.id
                                      ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                      : <Trash2 className="h-4 w-4 shrink-0" />}
                                    Delete
                                    {lock}
                                  </button>
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      </div>
                    </div>

                    {/* Approval step summary: Team, Tech, Legal, [Recipient 1, Recipient 2, ...] */}
                    {(() => {
                      const isStandard = hasRole(workflow, 'Team Approval');

                      // Core quote/SOW approval is Team → Tech → Legal. MM/AM only appear when
                      // those roles exist on this workflow (migration-style flows), not for every deal.
                      const steps = isStandard
                        ? [
                            { label: 'Team', step: teamStep, extra: teamStep ? [teamStep.group, teamStep.comments].filter(Boolean).join(' · ') : '' },
                            { label: 'Tech', step: technicalStep, extra: technicalStep?.comments || '' },
                            { label: 'Legal', step: legalStep, extra: legalStep?.comments || '' },
                            ...(hasRole(workflow, 'Migration Manager')
                              ? [{ label: 'MM', step: migrationManagerStep, extra: migrationManagerStep?.comments || '' }]
                              : []),
                            ...(hasRole(workflow, 'Account Manager')
                              ? [{ label: 'AM', step: accountManagerStep, extra: accountManagerStep?.comments || '' }]
                              : []),
                          ]
                        : (workflow?.workflowSteps || [])
                            .slice()
                            .sort((a: any, b: any) => Number(a?.step || 0) - Number(b?.step || 0))
                            .map((s: any) => ({
                              label: labelFromRole(String(s?.role || 'Step')),
                              step: s,
                              extra: s?.comments || '',
                            }));

                      const currentIdx = steps.findIndex((item: (typeof steps)[number]) => {
                        const raw = item.step?.status || 'pending';
                        return raw !== 'approved' && raw !== 'notified' && raw !== 'signed';
                      });
                      const resolvedCurrentIdx = currentIdx === -1 ? steps.length - 1 : currentIdx;
                      const currentItem = steps[resolvedCurrentIdx];
                      const currentExtra = currentItem?.extra
                        ? `${currentItem.label}: ${currentItem.extra}`
                        : `${currentItem?.label || 'Current'}: —`;

                      // Count stored steps excluding Deal Desk (it's no longer part of the visible
                      // approval chain) so existing workflows don't display "/ 4".
                      const storedNonDealDesk = Array.isArray(workflow.workflowSteps)
                        ? workflow.workflowSteps.filter((s: any) => s?.role !== 'Deal Desk').length
                        : 0;
                      const totalDisplayed = Math.max(storedNonDealDesk, steps.length);
                      const timing = computeApprovalTiming(workflow, visibleStepNumbers(workflow));

                      return (
                        <div className="mt-2.5 min-w-0 max-w-full overflow-x-auto rounded-lg bg-gray-50/80 border border-gray-200 px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-xs font-bold uppercase tracking-wide text-gray-600">Approvals</div>
                            <div className="text-xs tabular-nums text-gray-500">
                              Step {Math.min(workflow.currentStep || resolvedCurrentIdx + 1, totalDisplayed || steps.length || 1)} / {totalDisplayed || steps.length || 1}
                            </div>
                          </div>

                          <div className="mt-1 relative">
                            <div className="absolute left-0 right-0 top-[7px] h-px bg-gray-200" />
                            <div className="relative z-10 flex min-w-[520px] sm:min-w-0 items-start justify-between gap-0.5 sm:gap-1">
                              {steps.map((item: (typeof steps)[number], idx: number) => {
                                const raw = item.step?.status || 'pending';
                                const who = formatStepActor(item.step);
                                const grp = item.step?.group ? `Group: ${item.step.group}` : null;
                                const cmt = item.step?.comments ? `Comments: ${item.step.comments}` : null;
                                const decidedMs = decisionTimeMs(item.step);
                                const ts = decidedMs !== null ? `Time: ${new Date(decidedMs).toLocaleString()}` : null;
                                const stepTiming = timingForStep(timing, item.step);
                                const timeLine = stepTimingTooltip(stepTiming);
                                const statusLabel = raw === 'signed' ? 'Signed' : stepStatusLabel(raw);
                                const title = [
                                  `${item.label}: ${statusLabel}`,
                                  ...(item.extra ? [`Info: ${item.extra}`] : []),
                                  ...([who, grp, cmt, ts, timeLine].filter(Boolean) as string[]),
                                ].join('\n');

                                const completed =
                                  raw === 'approved' || raw === 'notified' || raw === 'signed' || (idx < resolvedCurrentIdx && raw !== 'denied');
                                const dotStatus = raw === 'signed' ? 'approved' : raw;
                                return (
                                  <div key={item.label} className="flex-1 min-w-0 flex flex-col items-center" title={title}>
                                    {completed ? (
                                      <div className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#86EFAC] ring-1 ring-white">
                                        <Check className="h-2.5 w-2.5 text-[#166534]" />
                                      </div>
                                    ) : (
                                      <div className={`h-3.5 w-3.5 rounded-full ring-1 ring-white ${stepperDotClass(idx, resolvedCurrentIdx, dotStatus)}`} />
                                    )}
                                    <div className={`mt-1 text-xs leading-snug truncate max-w-full ${stepperLabelClass(idx, resolvedCurrentIdx, dotStatus)}`}>{item.label}</div>
                                    <StepTimeLabel timing={stepTiming} />
                                  </div>
                                );
                              })}
                            </div>
                          </div>

                          <div className="mt-1.5 flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                            <div className="min-w-0 text-sm text-gray-600 sm:truncate" title={currentExtra}>
                              Current: <span className="font-semibold text-gray-900 break-words sm:break-normal">{currentExtra}</span>
                            </div>
                            <TotalTimeLabel total={timing.total} />
                          </div>
                        </div>
                      );
                    })()}

                    {status === 'denied' && (
                      <div className="mt-2">
                        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#991B1B]">
                          <XCircle className="h-4 w-4 shrink-0" /> Rejected
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}

              {isInitialLoading && (
                <div
                  role="status"
                  className="col-span-full rounded-2xl bg-white border border-gray-200 p-8 flex flex-col items-center justify-center text-gray-600"
                >
                  <Loader2 className="h-8 w-8 animate-spin text-teal-600" aria-hidden="true" />
                  <div className="mt-3 text-sm font-semibold">Loading approvals…</div>
                </div>
              )}

              {!isInitialLoading && filteredList.length === 0 && (
                <div className="col-span-full rounded-2xl bg-white border border-gray-200 p-8 text-center text-base text-gray-600">
                  No items found. Try clearing filters or searching with a different keyword.
                  {monthFilter && (
                    <>
                      {' '}Only deals created in {monthLabel(monthFilter)} are shown:{' '}
                      <button
                        type="button"
                        onClick={() => setMonthFilter('')}
                        className="font-semibold text-teal-700 hover:text-teal-800 underline underline-offset-2"
                      >
                        show all months
                      </button>
                      .
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
      </main>

      {/* Agreement Preview Modal */}
      {showPreviewModal && selectedWorkflow && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-6xl max-h-[100dvh] sm:max-h-[95vh] bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-gray-200 overflow-hidden flex flex-col">
            <div className="flex items-center justify-between gap-2 px-4 py-3 sm:px-6 sm:py-4 border-b border-gray-200 bg-gray-50 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <FileText className="h-5 w-5 text-teal-600" />
                  <h3 className="text-lg font-extrabold text-gray-900 truncate">
                    Document Preview
                  </h3>
                </div>
                <div className="mt-1 line-clamp-2 sm:truncate text-sm text-gray-600">
                  {selectedWorkflow.documentId} • <span {...SUPPRESS_PII}>{selectedWorkflow.clientName || 'Unknown Client'}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={closePreviewModal}
                className="inline-flex items-center justify-center h-9 w-9 rounded-lg hover:bg-gray-100 text-gray-600"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-3 sm:p-6 min-h-0 flex-1 overflow-y-auto">
              {isPreviewLoading && (
                <div className="h-[45vh] sm:h-[60vh] md:h-[70vh] flex flex-col items-center justify-center text-gray-600">
                  <Loader2 className="h-8 w-8 animate-spin text-teal-600" />
                  <div className="mt-3 text-sm font-semibold">Loading agreement…</div>
                </div>
              )}

              {!isPreviewLoading && previewError && (
                <div className="h-[45vh] sm:h-[60vh] md:h-[70vh] flex items-center justify-center">
                  <div className="max-w-lg w-full rounded-xl border border-rose-200 bg-rose-50 p-5">
                    <div className="text-rose-800 font-extrabold">Unable to load agreement</div>
                    <div className="text-rose-700 text-sm mt-2">{previewError}</div>
                  </div>
                </div>
              )}

              {!isPreviewLoading && !previewError && documentPreviewUrl && (
                <div className="rounded-xl border border-gray-200 overflow-hidden overflow-y-auto max-h-[45vh] sm:max-h-[60vh] md:max-h-[70vh]" style={{ WebkitOverflowScrolling: 'touch' }}>
                  <PdfCanvasViewer src={documentPreviewUrl} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {editDatesDocId && (() => {
        const editingWf = (workflows || []).find((w: any) => String(w?.documentId || '') === editDatesDocId);
        const wfCreator = String(editingWf?.creatorEmail || '').trim().toLowerCase();
        const canEdit = userIsApprovalAdmin || (currentUserEmail !== '' && wfCreator === currentUserEmail);
        return (
          <EditDatesModal
            documentId={editDatesDocId}
            source="document"
            actorEmail={user?.email || ''}
            canEdit={canEdit}
            onClose={() => setEditDatesDocId(null)}
            onSaved={() => { /* approval list doesn't show dates; nothing to refresh */ }}
          />
        );
      })()}

      {/* Edit for RedLine — OnlyOffice Word-style editor (overwrites the document on Done) */}
      {redlineConfig && redlineSessionId && (
        <div className="fixed inset-0 z-[100] bg-black/60 flex flex-col">
          <div className="bg-gradient-to-r from-blue-700 to-indigo-700 text-white px-4 py-2 flex items-center justify-between">
            <div className="flex flex-col">
              <span className="text-sm font-semibold">✏️ Edit for RedLine (Word editor)</span>
              <span className="text-xs text-blue-200">
                Make your edits, click <strong>File → Save</strong> in the editor, then click <strong>Done</strong>.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleFinalizeRedline}
                disabled={isFinalizingRedline}
                className="bg-green-500 hover:bg-green-600 disabled:opacity-60 text-white text-sm font-semibold rounded-md px-4 py-1.5 flex items-center gap-2"
                title="Apply your edits and overwrite the document"
              >
                {isFinalizingRedline ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                {isFinalizingRedline ? 'Saving…' : 'Done'}
              </button>
              <button
                type="button"
                onClick={() => { if (!isFinalizingRedline) closeRedline(); }}
                disabled={isFinalizingRedline}
                className="bg-white/15 hover:bg-white/25 disabled:opacity-60 text-white text-sm font-semibold rounded-md px-4 py-1.5 flex items-center gap-2"
                title="Close without applying"
              >
                <X className="h-4 w-4" /> Close
              </button>
            </div>
          </div>
          <div className="flex-1 bg-white">
            <OnlyOfficeEditor
              editorUrl={redlineEditorUrl}
              config={redlineConfig}
              onError={(msg) => alert('Editor error: ' + msg)}
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default ApprovalDashboard;

