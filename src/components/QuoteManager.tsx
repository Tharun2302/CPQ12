import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Quote } from '../types/pricing';
import { BACKEND_URL } from '../config/api';
import OnlyOfficeEditor from './OnlyOfficeEditor';
import { formatCurrency } from '../utils/pricing';
import { authAwareError, getAuthHeaders } from '../utils/authUtils';
import { redlineSaveMessage } from '../utils/redlineSaveMessage';
import { getEffectiveDurationMonths } from '../utils/configDuration';
import {
  FileText,
  Download,
  Eye,
  Trash2,
  User,
  Building,
  Mail,
  DollarSign,
  CheckCircle,
  Clock,
  Send,
  AlertCircle,
  Palette,
  FileDown,
  Search,
  Edit,
  Upload
} from 'lucide-react';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { mergeQuoteIntoTemplate, mergeQuoteWithSowTemplate, downloadMergedPDF, createTemplatePreviewHTML } from '../utils/pdfMerger';
import { createTemplateFromPdf } from '../utils/pdfToTemplate';
import { sanitizeEmailInput } from '../utils/emojiSanitizer';
import {
  documentServiceMongoDB,
  SavedDocument,
  type DealDocumentsApprovalFilter,
  type DocumentListScope,
} from '../services/documentServiceMongoDB';
import { convertPdfToWord, downloadWordFile } from '../utils/pdfToWordConverter';
import { SUPPRESS_PII } from '../analytics/privacy';
import { getQuoteTotals } from '../utils/discount';
import DeleteDocumentDialog, { type DocumentLinksState } from './DeleteDocumentDialog';
import UploadDocumentDialog from './UploadDocumentDialog';


interface QuoteManagerProps {
  quotes: Quote[];
  onDeleteQuote?: (quoteId: string) => void;
  onUpdateQuoteStatus?: (quoteId: string, status: Quote['status']) => void;
  onUpdateQuote?: (quoteId: string, updates: Partial<Quote>) => void;
  templates?: any[];
  onEditInTemplateBuilder?: (template: any) => void;
}

// Helper function to convert number to word
const numberToWord = (num: number): string => {
  const words = [
    'Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen', 'Twenty'
  ];
  
  if (num <= 20) {
    return words[num];
  } else if (num < 100) {
    const tens = Math.floor(num / 10);
    const ones = num % 10;
    const tensWords = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    return ones === 0 ? tensWords[tens] : `${tensWords[tens]}-${words[ones]}`;
  } else {
    return num.toString();
  }
};

const QuoteManager: React.FC<QuoteManagerProps> = ({ 
  quotes, 
  onDeleteQuote, 
  onUpdateQuoteStatus,
  onUpdateQuote,
  templates = [],
  onEditInTemplateBuilder
}) => {
  const [documentsLoadError, setDocumentsLoadError] = useState<string | null>(null);
  const [dealDocumentsApprovalFilter, setDealDocumentsApprovalFilter] =
    useState<DealDocumentsApprovalFilter>('all');
  const [savedDocuments, setSavedDocuments] = useState<SavedDocument[]>([]);
  const [savedDocumentsTotalCount, setSavedDocumentsTotalCount] = useState(0);
  const [documentListScope, setDocumentListScope] = useState<DocumentListScope | undefined>(undefined);
  // Free-text search over the loaded saved documents (company, contact, email, template).
  const [documentSearchQuery, setDocumentSearchQuery] = useState('');
  const [loadingDocuments, setLoadingDocuments] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<Quote | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);
  const [templatesLastUpdated, setTemplatesLastUpdated] = useState<Date>(new Date());
  const [showTemplateSyncNotification, setShowTemplateSyncNotification] = useState(false);
  const [showEmailModal, setShowEmailModal] = useState<string | null>(null);
  const [sendingEmail, setSendingEmail] = useState<string | null>(null);
  const [emailForm, setEmailForm] = useState({
    to: '',
    subject: '',
    message: ''
  });
  const [signatureData, setSignatureData] = useState<{[key: string]: any}>({});
  const [loadingSignatures, setLoadingSignatures] = useState<{[key: string]: boolean}>({});
  const [templatePreviewHTML, setTemplatePreviewHTML] = useState<string>('');
  const [isLoadingTemplatePreview, setIsLoadingTemplatePreview] = useState<boolean>(false);
  const [mergingQuote, setMergingQuote] = useState<string | null>(null);
  const [showMergePreviewModal, setShowMergePreviewModal] = useState<string | null>(null);
  const [mergePreviewPdfBlob, setMergePreviewPdfBlob] = useState<Blob | null>(null);
  const [mergePreviewFileName, setMergePreviewFileName] = useState<string>('');
  const [showPdfViewer, setShowPdfViewer] = useState<boolean>(false);
  const [redlineDocId, setRedlineDocId] = useState<string | null>(null);
  const [redlineSessionId, setRedlineSessionId] = useState<string | null>(null);
  const [redlineEditorUrl, setRedlineEditorUrl] = useState<string>('');
  const [redlineConfig, setRedlineConfig] = useState<any>(null);
  const [isStartingRedline, setIsStartingRedline] = useState<string | null>(null);
  const [isFinalizingRedline, setIsFinalizingRedline] = useState(false);
  const [docPendingDelete, setDocPendingDelete] = useState<SavedDocument | null>(null);
  const [docDeleteLinks, setDocDeleteLinks] = useState<DocumentLinksState>('loading');
  const [isDeletingDoc, setIsDeletingDoc] = useState(false);
  const [docDeleteError, setDocDeleteError] = useState<string | null>(null);
  const [showUploadDialog, setShowUploadDialog] = useState(false);
  const pendingDeleteIdRef = useRef<string | null>(null);
  // The server sends scope 'all' only to document admins, the only people allowed to delete
  const canDeleteDocuments = documentListScope === 'all';

  const loadSavedDocuments = useCallback(async () => {
    setLoadingDocuments(true);
    setDocumentsLoadError(null);
    try {
      const { documents: docs, totalCount, scope } =
        await documentServiceMongoDB.getAllDocuments(dealDocumentsApprovalFilter);
      setSavedDocuments(docs);
      setSavedDocumentsTotalCount(totalCount);
      setDocumentListScope(scope);
      console.log('✅ Loaded saved documents from MongoDB:', docs.length, '/', totalCount, 'total');
    } catch (error) {
      console.error('❌ Error loading documents from MongoDB:', error);
      setDocumentsLoadError('Unable to load documents. Check that the server is running and MongoDB is connected.');
    } finally {
      setLoadingDocuments(false);
    }
  }, [dealDocumentsApprovalFilter]);

  // Debug template data on component mount and handle template updates
  useEffect(() => {
    console.log('🔍 QuoteManager mounted with templates:', {
      templatesCount: templates.length,
      templates: templates,
      quotesCount: quotes.length
    });
    
    // Update the last updated timestamp when templates change
    setTemplatesLastUpdated(new Date());
    console.log('📋 Templates updated in QuoteManager:', templates.length, 'templates available');
    
    // Show sync notification briefly
    setShowTemplateSyncNotification(true);
    setTimeout(() => setShowTemplateSyncNotification(false), 3000);
  }, [templates, quotes]);

  // Not keyed on quotes/templates: each new array re-downloaded the whole list
  useEffect(() => {
    loadSavedDocuments();
  }, [loadSavedDocuments]);
  
  // View a saved document
  const handleViewDocument = async (doc: SavedDocument) => {
    try {
      // Fetch full document with fileData if not already present
      let documentToView = doc;
      if (!doc.fileData) {
        const fullDoc = await documentServiceMongoDB.getDocument(doc.id);
        if (!fullDoc || !fullDoc.fileData) {
          alert('Unable to load document. File data not available.');
          return;
        }
        documentToView = fullDoc;
      }
      
      const blob = documentServiceMongoDB.base64ToBlob(documentToView.fileData);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch (error) {
      console.error('❌ Error viewing document:', error);
      alert('Error loading document. Please try again.');
    }
  };
  
  // Download a saved document
  const handleDownloadDocument = async (doc: SavedDocument) => {
    try {
      // Fetch full document with fileData if not already present
      let documentToDownload = doc;
      if (!doc.fileData) {
        const fullDoc = await documentServiceMongoDB.getDocument(doc.id);
        if (!fullDoc || !fullDoc.fileData) {
          alert('Unable to download document. File data not available.');
          return;
        }
        documentToDownload = fullDoc;
      }
      
      const blob = documentServiceMongoDB.base64ToBlob(documentToDownload.fileData);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = documentToDownload.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('❌ Error downloading document:', error);
      alert('Error downloading document. Please try again.');
    }
  };
  
  const handleUploadDocument = async (payload: Omit<SavedDocument, 'id'>) => {
    await documentServiceMongoDB.saveDocument(payload);
    setShowUploadDialog(false);
    await loadSavedDocuments();
    if (!payload.docxFileData) {
      alert('Uploaded as PDF only. A Word copy could not be made, so Redline and Word download will not work for it. Ask a document admin to delete it, then upload the PDF again to retry.');
    }
  };

  const openDeleteDocument = (doc: SavedDocument) => {
    setDocPendingDelete(doc);
    setDocDeleteError(null);
    setDocDeleteLinks('loading');
    pendingDeleteIdRef.current = doc.id;
    // A late answer for a dialog that was closed or reopened on another document is dropped
    const applyIfCurrent = (state: DocumentLinksState) => {
      if (pendingDeleteIdRef.current === doc.id) setDocDeleteLinks(state);
    };
    documentServiceMongoDB.getDocumentLinks(doc.id)
      .then(applyIfCurrent)
      .catch(() => applyIfCurrent('error'));
  };

  const closeDeleteDocument = () => {
    pendingDeleteIdRef.current = null;
    setDocPendingDelete(null);
  };

  const confirmDeleteDocument = async () => {
    if (!docPendingDelete) return;
    const deletedId = docPendingDelete.id;
    setIsDeletingDoc(true);
    setDocDeleteError(null);
    try {
      await documentServiceMongoDB.deleteDocument(deletedId);
      setSavedDocuments((docs) => docs.filter((d) => d.id !== deletedId));
      setSavedDocumentsTotalCount((n) => Math.max(0, n - 1));
      closeDeleteDocument();
    } catch {
      setDocDeleteError('Could not delete this document. Please try again.');
    } finally {
      setIsDeletingDoc(false);
    }
  };

  // Open a saved document for redlining in OnlyOffice
  const handleDownloadForRedline = async (doc: SavedDocument) => {
    if (!doc.id) return;
    setIsStartingRedline(doc.id);
    try {
      const resp = await fetch(
        `${BACKEND_URL}/api/onlyoffice/start-session-from-document/${encodeURIComponent(doc.id)}`,
        { method: 'POST', headers: getAuthHeaders() }
      );
      const data = await resp.json();
      if (!resp.ok || !data?.success) {
        throw new Error(authAwareError(resp.status, data?.message || data?.error, 'Failed to open the editor'));
      }
      setRedlineDocId(doc.id);
      setRedlineSessionId(data.sessionId);
      setRedlineEditorUrl(data.editorUrl);
      setRedlineConfig(data.config);
    } catch (e) {
      alert(
        e instanceof Error
          ? e.message
          : 'Could not open the redline editor. Make sure OnlyOffice is running.'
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

  // Save the redlined document changes back to MongoDB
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
          { method: 'POST', headers: getAuthHeaders() }
        );
        const pdata = await persist.json();
        if (!persist.ok || !pdata?.success) {
          throw new Error(authAwareError(persist.status, pdata?.error || pdata?.message, 'Failed to save the edited document'));
        }

        alert(`✅ ${redlineSaveMessage(pdata)}`);
        await loadSavedDocuments();
        closeRedline();
      } else if (data?.status === 'no-changes') {
        alert('No changes to save');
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

  // Download a saved document as Word format
  const handleDownloadWordDocument = async (doc: SavedDocument) => {
    try {
      // Fetch full document with fileData if not already present
      let documentToDownload = doc;
      if (!doc.fileData) {
        const fullDoc = await documentServiceMongoDB.getDocument(doc.id);
        if (!fullDoc || !fullDoc.fileData) {
          alert('Unable to download document. File data not available.');
          return;
        }
        documentToDownload = fullDoc;
      }
      
      // Check if we have stored DOCX file (preferred - original quality)
      if (documentToDownload.docxFileData && documentToDownload.docxFileName) {
        console.log('📥 Using stored DOCX file for download...');
        const docxBlob = documentServiceMongoDB.base64ToBlob(
          documentToDownload.docxFileData,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        );
        
        // Create download link for DOCX
        const url = URL.createObjectURL(docxBlob);
        const link = document.createElement('a');
        link.href = url;
        link.download = documentToDownload.docxFileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        
        console.log('✅ Word document downloaded successfully (original DOCX)');
        return;
      }
      
      // Fallback: Convert PDF to Word format (for older documents without DOCX)
      console.log('⚠️ No stored DOCX found, converting PDF to Word format...');
      
      try {
        const pdfBlob = documentServiceMongoDB.base64ToBlob(documentToDownload.fileData);
        
        // Create a File object from the blob for conversion
        const pdfFile = new File([pdfBlob], documentToDownload.fileName || 'document.pdf', {
          type: 'application/pdf'
        });
        
        // Convert PDF to Word format
        console.log('🔄 Converting PDF to Word format...');
        const wordFile = await convertPdfToWord(pdfFile);
        
        // Check if conversion produced a meaningful file (not just error message)
        if (wordFile.size < 1000) {
          // File is too small, likely just error message
          throw new Error('PDF to Word conversion produced an empty file. The PDF may contain only images or the conversion service is unavailable.');
        }
        
        // Generate filename with .docx extension
        const clientName = (documentToDownload.clientName || 'client').replace(/[^a-zA-Z0-9]/g, '_');
        const dateStr = new Date(documentToDownload.generatedDate).toISOString().split('T')[0];
        const wordFileName = documentToDownload.fileName 
          ? documentToDownload.fileName.replace(/\.pdf$/i, '.docx').replace(/\.(rtf|doc)$/i, '.docx')
          : `${clientName}_${dateStr}.docx`;
        
        // Download the Word file
        downloadWordFile(wordFile, wordFileName);
        console.log('✅ Word document downloaded successfully (converted from PDF)');
      } catch (conversionError: any) {
        console.error('❌ PDF to Word conversion failed:', conversionError);
        alert(
          'Unable to convert PDF to Word format.\n\n' +
          'This document was saved before Word format support was added.\n\n' +
          'Options:\n' +
          '1. Download the PDF version instead\n' +
          '2. Generate a new document from the Quote page (new documents include Word format)\n\n' +
          'Error: ' + (conversionError?.message || 'Unknown error')
        );
        throw conversionError;
      }
    } catch (error) {
      console.error('❌ Error downloading Word document:', error);
      alert('Error downloading Word document. Please try again.');
    }
  };

  const getStatusColor = (status: Quote['status']) => {
    switch (status) {
      case 'draft':
        return 'bg-gray-100 text-gray-700';
      case 'sent':
        return 'bg-blue-100 text-blue-700';
      case 'viewed':
        return 'bg-yellow-100 text-yellow-700';
      case 'accepted':
        return 'bg-green-100 text-green-700';
      case 'rejected':
        return 'bg-red-100 text-red-700';
      default:
        return 'bg-gray-100 text-gray-700';
    }
  };

  const getStatusIcon = (status: Quote['status']) => {
    switch (status) {
      case 'draft':
        return <Clock className="w-4 h-4" />;
      case 'sent':
        return <Send className="w-4 h-4" />;
      case 'viewed':
        return <Eye className="w-4 h-4" />;
      case 'accepted':
        return <CheckCircle className="w-4 h-4" />;
      case 'rejected':
        return <AlertCircle className="w-4 h-4" />;
      default:
        return <Clock className="w-4 h-4" />;
    }
  };




  const handleDownloadMergedPDF = () => {
    if (mergePreviewPdfBlob && mergePreviewFileName) {
      try {
        console.log('📥 Downloading merged PDF:', mergePreviewFileName);
        downloadMergedPDF(mergePreviewPdfBlob, mergePreviewFileName);
        
        // Show success message
        console.log('✅ Merged PDF downloaded successfully');
        
        // Show success notification
        setTimeout(() => {
          alert(`✅ Merged PDF downloaded successfully!\n\n📄 File: ${mergePreviewFileName}\n📏 Size: ${(mergePreviewPdfBlob.size / 1024).toFixed(1)} KB\n\nThe quote has been merged with your template and downloaded.`);
        }, 100);
        
        // Don't clear the PDF data - keep it available for future use
        // Don't close the modal - let user continue working with the preview
        
      } catch (error) {
        console.error('❌ Error downloading merged PDF:', error);
        alert('Error downloading PDF. Please try again.');
      }
    } else {
      console.error('❌ No merged PDF available for download');
      alert('No merged PDF available. Please try the merge process again.');
    }
  };

  const handleOpenPdfViewer = () => {
    if (mergePreviewPdfBlob) {
      console.log('🔍 Opening PDF viewer within application');
      setShowPdfViewer(true);
    } else {
      console.error('❌ No PDF blob available for viewing');
      alert('No PDF available to view. Please try the merge process again.');
    }
  };

  const handleEditInTemplateBuilder = async () => {
    console.log('🔄 Edit in Template Builder button clicked');
    console.log('📄 mergePreviewPdfBlob:', mergePreviewPdfBlob);
    console.log('📄 mergePreviewPdfBlob size:', mergePreviewPdfBlob?.size);
    console.log('📄 mergePreviewPdfBlob type:', mergePreviewPdfBlob?.type);
    console.log('📋 selectedQuote:', selectedQuote);
    console.log('📋 selectedQuote id:', selectedQuote?.id);
    console.log('📋 selectedQuote clientName:', selectedQuote?.clientName);
    
    if (!mergePreviewPdfBlob) {
      console.error('❌ No PDF blob available');
      alert('No PDF available to convert. Please try the merge process again.');
      return;
    }

    if (!selectedQuote) {
      console.error('❌ No selected quote available');
      alert('No quote selected. Please try the merge process again.');
      return;
    }

    try {
      console.log('🔄 Converting PDF to editable template...');
      
      // Create template from PDF
      const templateName = `Template from Quote - ${selectedQuote.clientName}`;
      console.log('📝 Template name:', templateName);
      
      const template = await createTemplateFromPdf(mergePreviewPdfBlob, templateName);
      
      console.log('✅ Template created:', template);
      console.log('✅ Template blocks count:', template.blocks?.length);
      
      // Call the callback to navigate to template builder
      if (onEditInTemplateBuilder) {
        console.log('🔄 Calling onEditInTemplateBuilder callback');
        onEditInTemplateBuilder(template);
      } else {
        console.error('❌ onEditInTemplateBuilder callback not provided');
        alert('Template Builder navigation not available. Please contact support.');
      }
      
      // Close the merge preview modal
      setShowMergePreviewModal(null);
      
    } catch (error) {
      console.error('❌ Error converting PDF to template:', error);
      alert('Error converting PDF to template. Please try again.');
    }
  };



  const handleMergeSubmit = async (quote: Quote, templateFile: File) => {
    console.log('🔄 Starting merge process...');
    setMergingQuote(quote.id);
    
    try {
      const quoteNumber = `CPQ-${quote.id.split('-')[1]}`;
      
      console.log('📄 Merging quote with template:', {
        quoteId: quote.id,
        quoteNumber: quoteNumber,
        templateName: templateFile.name,
        templateSize: templateFile.size
      });

      // Check if this is an SOW template (multi-page PDF) and use appropriate merge function
      let mergedPdfBlob;
      
      if (templateFile.name.toLowerCase().includes('sow') || templateFile.name.toLowerCase().includes('slacktoteams')) {
        // Use SOW template merge - replace specific page with quote content
        console.log('📄 Detected SOW template, using SOW merge function...');
        mergedPdfBlob = await mergeQuoteWithSowTemplate(templateFile, quote, quoteNumber, 0); // Replace first page
      } else {
        // Use regular template merge - preserve template structure
        console.log('📄 Using regular template merge function...');
        mergedPdfBlob = await mergeQuoteIntoTemplate(templateFile, quote, quoteNumber);
      }
      
      console.log('✅ Merge completed successfully');
      console.log('📄 Merged PDF size:', mergedPdfBlob.size, 'bytes');

      // Store the merged PDF for preview
      const fileName = `Quote-${quoteNumber}-${quote.clientName.replace(/\s+/g, '-')}.pdf`;
      setMergePreviewPdfBlob(mergedPdfBlob);
      setMergePreviewFileName(fileName);
      
      // Close merge modal and show preview modal
      // setShowMergeModal(null); // This variable doesn't exist, commenting out
      setMergingQuote(null);
      setShowMergePreviewModal(quote.id);
      
      console.log('📋 Showing merge preview modal');
      
    } catch (error) {
      console.error('❌ Error merging quote with template:', error);
      setMergingQuote(null);
      
      alert(`❌ Failed to merge quote with template:\n\n${error instanceof Error ? error.message : 'Unknown error'}\n\nPlease try again or contact support.`);
    }
  };

  const handleDeleteQuote = (quoteId: string) => {
    if (onDeleteQuote) {
      onDeleteQuote(quoteId);
    }
    setShowDeleteConfirm(null);
  };

  const handleUpdateStatus = (quoteId: string, newStatus: Quote['status']) => {
    if (onUpdateQuoteStatus) {
      onUpdateQuoteStatus(quoteId, newStatus);
    }
  };



  const getDefaultQuoteContent = (quote: Quote, quoteNumber: string) => {
    try {
    const currentDate = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/New_York' });
      
      // Helper function to safely escape HTML characters
      const escapeHtml = (text: string) => {
        if (typeof text !== 'string') return String(text);
        return text.replace(/[<>&"']/g, function(match) {
          const escapeMap: { [key: string]: string } = {'<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#x27;'};
          return escapeMap[match] || match;
        });
      };
      
      // Safely get values with fallbacks
      const clientName = escapeHtml(quote.clientName || 'N/A');
      const company = escapeHtml(quote.company || 'N/A');
      const clientEmail = escapeHtml(quote.clientEmail || 'N/A');
      const migrationType = escapeHtml(quote.configuration?.migrationType || 'N/A');
      const planName = escapeHtml(quote.selectedTier?.name || 'N/A');
      const numberOfUsers = Number(quote.configuration?.numberOfUsers) || 0;
      const dataSizeGB = Number(quote.configuration?.dataSizeGB) || 0;
      const instanceType = escapeHtml(quote.configuration?.instanceType || 'N/A');
      const numberOfInstances = Number(quote.configuration?.numberOfInstances) || 0;
      const duration = Number(quote.configuration?.duration) || 0;
    
    return `
      
      
      <!-- Agreement Title -->
      <div style="text-align: center; margin-bottom: 20px;">
        <h2 style="color: #1e40af; font-size: 24px; font-weight: bold; margin: 0;">CloudFuze Purchase Agreement for ${clientName}</h2>
      </div>
      
      <!-- Quote number and date -->
      <div style="display: flex; justify-content: space-between; margin-bottom: 20px;">
        <p style="color: #6b7280; font-size: 14px; margin: 0;">Quote #${quoteNumber}</p>
        <p style="color: #6b7280; font-size: 14px; margin: 0;">Date: ${currentDate}</p>
      </div>

      <!-- Bill To and From sections -->
      <div style="display: flex; justify-content: space-between; margin-bottom: 30px;">
        <div style="flex: 1;">
          <h3 style="color: #1e40af; margin-bottom: 10px;">Bill To:</h3>
          <p style="font-weight: bold; margin: 5px 0;">${clientName}</p>
          <p style="margin: 5px 0;">${company}</p>
          <p style="margin: 5px 0;">${clientEmail}</p>
        </div>
        <div style="flex: 1; text-align: right;">
          <h3 style="color: #1e40af; margin-bottom: 10px;">From:</h3>
          <p style="font-weight: bold; margin: 5px 0;">ZENOP Pro Solutions</p>
          <p style="margin: 5px 0;">123 Business Street</p>
          <p style="margin: 5px 0;">contact@cpqsolutions.com</p>
        </div>
      </div>

      <!-- Project Summary -->
      <div style="background-color: #f8fafc; padding: 15px; border-radius: 8px; margin-bottom: 20px;">
        <h3 style="color: #1e40af; font-weight: bold; margin-bottom: 15px;">Project Summary</h3>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px;">
          <div>
            <p style="margin: 5px 0;"><strong>Migration Type:</strong> ${migrationType}</p>
            <p style="margin: 5px 0;"><strong>Data Size:</strong> ${dataSizeGB} GB</p>
          </div>
          <div>
            <p style="margin: 5px 0;"><strong>Plan:</strong> ${planName}</p>
            <p style="margin: 5px 0;"><strong>Duration:</strong> ${duration} months</p>
            <p style="margin: 5px 0;"><strong>Users:</strong> ${numberOfUsers}</p>
            <p style="margin: 5px 0;"><strong>Total Cost:</strong> <span style="color: #1e40af; font-weight: bold;">${formatCurrency(getQuoteTotals(quote).finalTotal)}</span></p>
          </div>
        </div>
      </div>

      <!-- Services and Pricing Table -->
      <div style="background-color: #ffffff; padding: 15px; border-radius: 8px; border: 1px solid #e5e7eb; margin-bottom: 20px;">
        <h3 style="color: #1e40af; font-weight: bold; margin-bottom: 15px;">Services and Pricing</h3>
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
          <thead>
            <tr style="background-color: #6b7280; color: black;">
              <th style="padding: 12px; text-align: left; border: 1px solid #6b7280; font-weight: bold;">Job Requirement</th>
              <th style="padding: 12px; text-align: left; border: 1px solid #6b7280; font-weight: bold;">Description</th>
              <th style="padding: 12px; text-align: left; border: 1px solid #6b7280; font-weight: bold;">Migration Type</th>
              <th style="padding: 12px; text-align: right; border: 1px solid #6b7280; font-weight: bold;">Price(USD)</th>
            </tr>
          </thead>
          <tbody>
            <tr style="border-bottom: 1px solid #e5e7eb;">
              <td style="padding: 12px; border: 1px solid #e5e7eb; font-weight: 500;">CloudFuze Migrate</td>
              <td style="padding: 12px; border: 1px solid #e5e7eb;">
                ${migrationType} to Teams<br><br>
                Up to ${numberOfUsers} Users | All Channels and DMs
              </td>
              <td style="padding: 12px; border: 1px solid #e5e7eb;">Managed Migration<br>One-Time</td>
              <td style="padding: 12px; border: 1px solid #e5e7eb; text-align: right; font-weight: bold;">${formatCurrency(quote.calculation.migrationCost)}</td>
            </tr>
            <tr style="border-bottom: 1px solid #e5e7eb;">
              <td style="padding: 12px; border: 1px solid #e5e7eb; font-weight: 500;">Managed Migration<br>Service</td>
              <td style="padding: 12px; border: 1px solid #e5e7eb;">
                Fully Managed Migration | Assigned Project Manager | Pre-Migration Analysis | During Migration Consulting | Post-Migration Support and Data Reconciliation Support | End-to End Migration Assistance with 24*7 Premium Support
              </td>
              <td style="padding: 12px; border: 1px solid #e5e7eb;">Managed Migration<br>One-Time</td>
              <td style="padding: 12px; border: 1px solid #e5e7eb; text-align: right; font-weight: bold;">${formatCurrency(quote.calculation.userCost + quote.calculation.dataCost + quote.calculation.instanceCost)}</td>
            </tr>
          </tbody>
        </table>
        <div style="text-align: right; margin-top: 15px;">
          <p style="margin: 5px 0; font-size: 12px; color: #6b7280;">Valid for ${(() => {
            const d = getEffectiveDurationMonths(quote.configuration) || 1;
            return `${numberToWord(d)} Month${d > 1 ? 's' : ''}`;
          })()}</p>
          <p style="margin: 5px 0; font-size: 16px; font-weight: bold; color: #1e40af;">
            Total Price: ${formatCurrency(getQuoteTotals(quote).finalTotal)}
          </p>
        </div>
      </div>

      <!-- Included Features -->
      <div style="background-color: #f0f9ff; padding: 15px; border-radius: 8px; margin-bottom: 30px;">
        <h3 style="color: #1e40af; font-weight: bold; margin-bottom: 15px;">Included Features</h3>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
          ${quote.selectedTier.features && Array.isArray(quote.selectedTier.features) ? 
            quote.selectedTier.features.map(feature => `
            <div style="display: flex; align-items: center; margin-bottom: 8px;">
              <span style="color: #10b981; font-weight: bold; margin-right: 8px;">✓</span>
                <span>${String(feature).replace(/[<>&"']/g, function(match) {
                  const escapeMap: { [key: string]: string } = {'<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#x27;'};
                  return escapeMap[match] || match;
                })}</span>
            </div>
            `).join('') : '<p>No features available</p>'
          }
        </div>
      </div>

      <!-- Footer with CloudFuze Contact Information -->
      <div style="text-align: center; padding: 20px; background-color: #f9fafb; border-top: 1px solid #e5e7eb;">
                        <p style="color: #6b7280; font-size: 12px; margin: 5px 0;">CloudFuze, Inc.</p>
                <p style="color: #6b7280; font-size: 12px; margin: 5px 0;">600 Park Offices Dr, suite#LL-52 Durham, NC 27709</p>
                <p style="color: #1e40af; font-size: 12px; margin: 5px 0;">https://www.cloudfuze.com/</p>
                <p style="color: #6b7280; font-size: 12px; margin: 5px 0;">Phone: +1 252-558-9019</p>
                <p style="color: #1e40af; font-size: 12px; margin: 5px 0;">Email: sales@cloudfuze.com</p>
                <p style="color: #1e40af; font-size: 12px; margin: 5px 0;">support@cloudfuze.com</p>
        <p style="color: #9ca3af; font-size: 12px; font-weight: 500; margin: 5px 0;">Classification: Confidential</p>
        <p style="color: #9ca3af; font-size: 12px; margin: 5px 0;">Page 1 of 1</p>
      </div>
    `;
    } catch (error) {
      console.error('❌ Error generating default quote content:', error);
      return `
        <div style="padding: 40px; text-align: center;">
          <h1 style="color: #dc2626; font-size: 24px; margin-bottom: 20px;">Error Generating Quote</h1>
          <p style="color: #6b7280;">Unable to generate quote content. Please try again.</p>
          <p style="color: #6b7280; font-size: 12px; margin-top: 20px;">Error: ${error instanceof Error ? error.message : 'Unknown error'}</p>
        </div>
      `;
    }
  };

  // Generate professional quote preview HTML matching the QuoteGenerator format
  const generateProfessionalQuotePreview = async (quote: Quote): Promise<string> => {
    const quoteTotals = getQuoteTotals(quote);
    try {
      console.log('🎨 Generating professional quote preview for quote:', quote.id);
      
      // Helper function to format currency
      const formatCurrency = (amount: number) => {
        return new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: 'USD'
        }).format(amount);
      };

      // Get current date
      const currentDate = new Date().toLocaleDateString();
      const quoteNumber = quote.id || `Q-001`;

      // Generate the professional quote HTML matching the QuoteGenerator format
      const professionalQuoteHTML = `
        <div class="bg-gradient-to-br from-white via-slate-50/30 to-blue-50/20 p-10 border-2 border-blue-100 rounded-2xl shadow-2xl max-w-5xl mx-auto backdrop-blur-sm" style="min-height: 1000px; position: relative; font-size: 16px; line-height: 1.6;">
          <!-- Header -->
          <div class="flex justify-between items-start mb-10 pb-6 border-b-2 border-gradient-to-r from-blue-200 to-indigo-200">
            <div>
              <h1 class="text-5xl font-bold bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 bg-clip-text text-transparent mb-3">
                PROFESSIONAL QUOTE
              </h1>
              <p class="text-gray-700 font-semibold text-lg">Quote #Q-${quoteNumber.split('-')[1]}</p>
              <p class="text-gray-600 font-medium">${currentDate}</p>
            </div>
            <div class="text-right">
              <div class="bg-gradient-to-br from-blue-600 to-indigo-600 text-white p-6 rounded-2xl shadow-lg">
                <h2 class="text-2xl font-bold mb-2">ZENOP Pro Solutions</h2>
                <p class="opacity-90">123 Business St.</p>
                <p class="opacity-90">City, State 12345</p>
                <p class="opacity-90">contact@cpqsolutions.com</p>
              </div>
            </div>
          </div>

          <!-- Client Info -->
          <div class="bg-gradient-to-br from-blue-50 to-indigo-50 p-8 rounded-2xl mb-10 border border-blue-200">
            <h3 class="font-bold text-gray-900 mb-6 text-xl flex items-center gap-2">
              <svg class="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"></path>
              </svg>
              Bill To:
            </h3>
            <div class="space-y-2">
              <p class="font-bold text-lg text-gray-900">${quote.clientName || 'Not specified'}</p>
              <p class="text-gray-700 font-semibold">${quote.company || 'Not specified'}</p>
              <p class="text-gray-600 font-medium">${quote.clientEmail || 'Not specified'}</p>
            </div>
          </div>

          <!-- Deal Information -->
          ${quote.dealData && (quote.dealData.dealId || quote.dealData.dealName) ? `
          <div class="bg-gradient-to-br from-purple-50 to-indigo-50 p-8 rounded-2xl mb-10 border border-purple-200">
            <h3 class="font-bold text-gray-900 mb-6 text-xl flex items-center gap-2">
              <svg class="w-6 h-6 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"></path>
              </svg>
              Deal Information:
            </h3>
            <div class="grid grid-cols-2 gap-6">
              ${quote.dealData.dealId ? `
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Deal ID:</span>
                <span class="font-bold text-gray-900">${quote.dealData.dealId}</span>
              </div>
              ` : ''}
              ${quote.dealData.dealName ? `
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Deal Name:</span>
                <span class="font-bold text-gray-900">${quote.dealData.dealName}</span>
              </div>
              ` : ''}
            </div>
          </div>
          ` : ''}

          <!-- Project Details -->
          <div class="mb-10">
            <h3 class="font-bold text-gray-900 mb-6 text-xl flex items-center gap-2">
              <svg class="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
              </svg>
              Project Configuration:
            </h3>
            <div class="grid grid-cols-2 gap-6">
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Number of Users:</span>
                <span class="font-bold text-gray-900">${quote.configuration?.numberOfUsers || 'Not specified'}</span>
              </div>
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Instance Type:</span>
                <span class="font-bold text-gray-900">${quote.configuration?.instanceType || 'Not specified'}</span>
              </div>
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Number of Instances:</span>
                <span class="font-bold text-gray-900">${quote.configuration?.numberOfInstances || 'Not specified'}</span>
              </div>
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Duration:</span>
                <span class="font-bold text-gray-900">${quote.configuration?.duration || 'Not specified'} months</span>
              </div>
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Migration Type:</span>
                <span class="font-bold text-gray-900">${quote.configuration?.migrationType || 'Not specified'}</span>
              </div>
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Data Size:</span>
                <span class="font-bold text-gray-900">${quote.configuration?.dataSizeGB || 'Not specified'} GB</span>
              </div>
              <div class="flex justify-between items-center bg-white/60 p-4 rounded-xl">
                <span class="text-gray-700 font-semibold">Messages:</span>
                <span class="font-bold text-gray-900">${quote.configuration?.messages || '0'}</span>
              </div>
            </div>
          </div>

          <!-- Pricing Breakdown -->
          <div class="mb-10">
            <h3 class="font-bold text-gray-900 mb-6 text-xl flex items-center gap-2">
              <svg class="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"></path>
              </svg>
              Pricing Breakdown - ${quote.selectedTier?.name || 'Standard'} Plan:
            </h3>
            <div class="bg-white/80 rounded-2xl p-6 shadow-lg">
              <table class="w-full">
                <thead>
                  <tr class="border-b-2 border-blue-200">
                    <th class="text-left py-4 text-gray-800 font-bold text-lg">Description</th>
                    <th class="text-right py-4 text-gray-800 font-bold text-lg">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  <tr class="border-b border-gray-200">
                    <td class="py-4 text-gray-700 font-medium">
                      User costs (${quote.configuration?.numberOfUsers || 0} users × ${quote.configuration?.duration || 0} months)
                      <br />
                      <span class="text-sm text-gray-500 font-normal">
                        @ ${formatCurrency((quote.calculation?.userCost || 0) / ((quote.configuration?.numberOfUsers || 1) * (quote.configuration?.duration || 1)))}/user/month
                      </span>
                    </td>
                    <td class="text-right py-4 font-bold text-gray-900">${formatCurrency(quote.calculation?.userCost || 0)}</td>
                  </tr>
                  <tr class="border-b border-gray-200">
                    <td class="py-4 text-gray-700 font-medium">Data costs (${quote.configuration?.dataSizeGB || 0} GB)</td>
                    <td class="text-right py-4 font-bold text-gray-900">${formatCurrency(quote.calculation?.dataCost || 0)}</td>
                  </tr>
                  <tr class="border-b border-gray-200">
                    <td class="py-4 text-gray-700 font-medium">Migration services</td>
                    <td class="text-right py-4 font-bold text-gray-900">${formatCurrency(quote.calculation?.migrationCost || 0)}</td>
                  </tr>
                  <tr class="border-b border-gray-200">
                    <td class="py-4 text-gray-700 font-medium">Instance costs (${quote.configuration?.numberOfInstances || 0} instances)</td>
                    <td class="text-right py-4 font-bold text-gray-900">${formatCurrency(quote.calculation?.instanceCost || 0)}</td>
                  </tr>
                  ${quoteTotals.amount > 0 ? `<tr class="border-b border-gray-200">
                    <td class="py-4 text-gray-700 font-medium">Discount (${quoteTotals.percent}%)</td>
                    <td class="text-right py-4 font-bold text-gray-900">-${formatCurrency(quoteTotals.amount)}</td>
                  </tr>` : ''}
                  <tr class="border-t-2 border-blue-300 bg-gradient-to-r from-blue-50 to-indigo-50">
                    <td class="py-6 font-bold text-xl text-gray-900">Total Project Cost</td>
                    <td class="text-right py-6 font-bold text-2xl text-blue-600">${formatCurrency(quoteTotals.finalTotal)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

        </div>
      `;

      console.log('✅ Professional quote preview HTML generated successfully');
      return professionalQuoteHTML;
    } catch (error) {
      console.error('❌ Error generating professional quote preview:', error);
      return `
        <div class="bg-white p-8 rounded-xl shadow-lg text-center">
          <h2 class="text-2xl font-bold text-red-600 mb-4">Error Generating Preview</h2>
          <p class="text-gray-600">Unable to generate quote preview. Please try again.</p>
        </div>
      `;
    }
  };

  const handlePreviewQuote = async (quote: Quote) => {
    console.log('🔍 Preview button clicked for quote:', quote.id);
    console.log('📋 Quote data:', quote);
    console.log('🔍 Quote dealData:', quote.dealData);
    
    setSelectedQuote(quote);
    setIsLoadingTemplatePreview(true);
    setTemplatePreviewHTML(''); // Clear previous preview
    
    try {
      // Find the template used for this quote
      let template = null;
      console.log('🔍 Looking for template for quote:', quote.id);
      console.log('🔍 Quote templateUsed:', quote.templateUsed);
      console.log('🔍 Available templates:', templates);
      
      if (quote.templateUsed && quote.templateUsed.id !== 'default') {
        template = templates.find(t => t.id === quote.templateUsed?.id);
        console.log('📄 Found template:', template);
        if (template) {
          console.log('📄 Template content preview:', template.content?.substring(0, 200) + '...');
        }
      } else {
        console.log('📄 Using default template (no templateUsed or default template)');
        // Try to find any available template
        if (templates.length > 0) {
          template = templates[0];
          console.log('📄 Using first available template:', template.name);
        }
      }
      
      console.log('🔄 Generating template preview HTML...');
      console.log('🔄 Template being used:', template);
      
      // Generate professional quote preview HTML using the same format as QuoteGenerator
      const previewHTML = await generateProfessionalQuotePreview(quote);
      console.log('✅ Professional quote preview HTML generated successfully');
      console.log('📏 HTML length:', previewHTML.length);
      console.log('📄 Preview HTML preview:', previewHTML.substring(0, 300) + '...');
      
      setTemplatePreviewHTML(previewHTML);
    } catch (error) {
      console.error('❌ Error generating template preview:', error);
      console.error('❌ Error details:', error instanceof Error ? error.message : 'Unknown error');
      
      const quoteTotals = getQuoteTotals(quote);
      // Enhanced fallback preview with better styling
      const fallbackHTML = `
        <div class="template-preview bg-white border-2 border-gray-200 rounded-xl p-8 shadow-lg" style="min-height: 600px;">
          <div class="text-center mb-8">
            <div class="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg class="w-8 h-8 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
              </svg>
            </div>
            <h2 class="text-3xl font-bold text-gray-800 mb-2">Quote Preview</h2>
            <p class="text-gray-600 text-lg">Quote #CPQ-${quote.id.split('-')[1]}</p>
            <p class="text-gray-500">Generated on ${new Date().toLocaleDateString()}</p>
          </div>
          
          <div class="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
            <div class="bg-gradient-to-br from-blue-50 to-indigo-50 p-6 rounded-xl border border-blue-200">
              <h3 class="font-bold text-gray-800 mb-4 flex items-center gap-2 text-lg">
                <svg class="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"></path>
                </svg>
                Client Information
              </h3>
              <div class="space-y-2">
                <p><strong>Name:</strong> ${quote.clientName || 'Not specified'}</p>
                <p><strong>Company:</strong> ${quote.company || 'Not specified'}</p>
                <p><strong>Email:</strong> ${quote.clientEmail || 'Not specified'}</p>
              </div>
            </div>
            
                         ${quote.dealData ? `
            <div class="bg-gradient-to-br from-purple-50 to-pink-50 p-6 rounded-xl border border-purple-200">
              <h3 class="font-bold text-gray-800 mb-4 flex items-center gap-2 text-lg">
                <svg class="w-5 h-5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"></path>
                </svg>
                Deal Information
              </h3>
              <div class="space-y-2">
               ${quote.dealData.dealId ? `<p><strong>Deal ID:</strong> ${quote.dealData.dealId}</p>` : ''}
               ${quote.dealData.dealName ? `<p><strong>Deal Name:</strong> ${quote.dealData.dealName}</p>` : ''}
                ${quote.dealData.amount ? `<p><strong>Deal Amount:</strong> ${quote.dealData.amount}</p>` : ''}
                ${quote.dealData.stage ? `<p><strong>Stage:</strong> ${quote.dealData.stage}</p>` : ''}
              </div>
             </div>
             ` : ''}
          </div>
          
          <div class="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
            <div class="bg-gradient-to-br from-green-50 to-emerald-50 p-6 rounded-xl border border-green-200">
              <h3 class="font-bold text-gray-800 mb-4 flex items-center gap-2 text-lg">
                <svg class="w-5 h-5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"></path>
                </svg>
                Project Details
              </h3>
              <div class="space-y-2">
                <p><strong>Plan:</strong> ${quote.selectedTier?.name || 'Not specified'}</p>
                <p><strong>Users:</strong> ${quote.configuration?.numberOfUsers || 'Not specified'}</p>
                <p><strong>Data Size:</strong> ${quote.configuration?.dataSizeGB || 'Not specified'} GB</p>
                <p><strong>Duration:</strong> ${quote.configuration?.duration || 'Not specified'} months</p>
                <p><strong>Migration Type:</strong> ${quote.configuration?.migrationType || 'Not specified'}</p>
              </div>
            </div>
            
            <div class="bg-gradient-to-br from-orange-50 to-red-50 p-6 rounded-xl border border-orange-200">
              <h3 class="font-bold text-gray-800 mb-4 flex items-center gap-2 text-lg">
                <svg class="w-5 h-5 text-orange-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1"></path>
                </svg>
                Cost Summary
              </h3>
              <div class="space-y-2">
                <p><strong>User Cost:</strong> $${quote.calculation?.userCost || 0}</p>
                <p><strong>Data Cost:</strong> $${quote.calculation?.dataCost || 0}</p>
                <p><strong>Migration Cost:</strong> $${quote.calculation?.migrationCost || 0}</p>
                <p><strong>Instance Cost:</strong> $${quote.calculation?.instanceCost || 0}</p>
                ${quoteTotals.amount > 0 ? `<p><strong>Discount (${quoteTotals.percent}%):</strong> -$${quoteTotals.amount}</p>` : ''}
                <hr class="my-3 border-orange-200">
                <p class="text-xl font-bold text-orange-700"><strong>Total Cost:</strong> $${quoteTotals.finalTotal}</p>
              </div>
            </div>
          </div>
          
          <div class="mt-8 p-6 bg-gradient-to-r from-yellow-50 to-orange-50 rounded-xl border border-yellow-200">
            <div class="flex items-center gap-3 mb-3">
              <svg class="w-6 h-6 text-yellow-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
              </svg>
              <h4 class="font-bold text-gray-800">Preview Information</h4>
            </div>
            <p class="text-sm text-gray-600">
              <strong>Note:</strong> This is a basic preview. The full template preview could not be generated.
              This may be due to template loading issues or missing template data. 
              Please ensure templates are properly loaded in the Templates section.
            </p>
          </div>
        </div>
      `;
      
      setTemplatePreviewHTML(fallbackHTML);
    } finally {
      setIsLoadingTemplatePreview(false);
      console.log('✅ Preview loading completed');
    }
  };





  const handleSendEmail = (quote: Quote) => {
    // Pre-fill email form with quote details
    const quoteNumber = `CPQ-${quote.id.split('-')[1]}`;
    setEmailForm({
      to: quote.clientEmail || '',
      subject: `Quote #${quoteNumber} - ${quote.clientName}`,
      message: `Dear ${quote.clientName},

Thank you for your interest in our services. Please find attached your quote #${quoteNumber} for ${quote.company}.

Quote Summary:
- Total Cost: ${formatCurrency(getQuoteTotals(quote).finalTotal)}
- Plan: ${quote.selectedTier.name}
- Duration: ${(getEffectiveDurationMonths(quote.configuration) || 1)} months

Please review the attached quote and let us know if you have any questions or would like to proceed.

Best regards,
ZENOP Pro Solutions Team`
    });
    setShowEmailModal(quote.id);
  };

  const handleEmailSubmit = async (quote: Quote) => {
    setSendingEmail(quote.id);
    
    try {
      const quoteNumber = `CPQ-${quote.id.split('-')[1]}`;
      const backendUrl = BACKEND_URL;

      console.log('📧 Generating merged template PDF...');
      let pdfBlob: Blob;
      
      // Check if there's a selected template and try to use merged template
      if (quote.templateUsed && quote.templateUsed.id !== 'default') {
        console.log('📄 Attempting to use merged template approach...');
        
        try {
          // Prefer in-memory templates passed from App/TemplateManager
          let template: any | undefined;
          if (templates && templates.length > 0) {
            template = templates.find(t => t.id === quote.templateUsed?.id);
            console.log('📄 Using in-memory templates for email merge. Found:', !!template);
          }

          // Fallback 1: cpq_templates_cache_v2 (new cache format)
          if (!template) {
            try {
              const cachedRaw = localStorage.getItem('cpq_templates_cache_v2');
              if (cachedRaw) {
                const cached = JSON.parse(cachedRaw);
                if (Array.isArray(cached.templates)) {
                  template = cached.templates.find((t: any) => t.id === quote.templateUsed?.id);
                  console.log('📄 Fallback to cpq_templates_cache_v2. Found:', !!template);
                }
              }
            } catch (cacheError) {
              console.warn('⚠️ Error reading cpq_templates_cache_v2 for email merge:', cacheError);
            }
          }

          // Fallback 2: legacy localStorage "templates" key
          if (!template) {
            try {
              const legacyTemplates = JSON.parse(localStorage.getItem('templates') || '[]');
              template = legacyTemplates.find((t: any) => t.id === quote.templateUsed?.id);
              console.log('📄 Fallback to legacy templates key. Found:', !!template);
            } catch (legacyError) {
              console.warn('⚠️ Error reading legacy templates cache for email merge:', legacyError);
            }
          }

          // At this point we expect template.file to be a base64 PDF or we have a loadFile function
          if (template && template.file) {
            console.log('📄 Template file found in cache, using merged template...');
            
            // Convert base64 to file
            const templateFile = new File(
              [Uint8Array.from(atob(template.file.split(',')[1]), c => c.charCodeAt(0))],
              template.name || 'template.pdf',
              { type: 'application/pdf' }
            );
            
            // Use the mergeQuoteIntoTemplate function
            const { mergeQuoteIntoTemplate } = await import('../utils/pdfMerger');
            pdfBlob = await mergeQuoteIntoTemplate(templateFile, quote, quoteNumber);
            
            console.log('📧 Merged template PDF generated successfully, size:', pdfBlob.size);
          } else if (template && typeof template.loadFile === 'function') {
            console.log('📄 No cached base64 file, using loadFile() from templateService for email merge...');
            const fileFromBackend = await template.loadFile();
            if (!fileFromBackend) {
              throw new Error('Template file could not be loaded from backend');
            }
            const { mergeQuoteIntoTemplate } = await import('../utils/pdfMerger');
            pdfBlob = await mergeQuoteIntoTemplate(fileFromBackend, quote, quoteNumber);
            console.log('📧 Merged template PDF generated successfully from backend file, size:', pdfBlob.size);
          } else {
            throw new Error('Template file not available');
          }
        } catch (error) {
          console.warn(
            '⚠️ Could not use merged template for email, falling back to default:',
            error instanceof Error ? error.message : 'Unknown error'
          );
          
          // Fall back to default quote generation
          const pdfContainer = document.createElement('div');
          pdfContainer.style.position = 'absolute';
          pdfContainer.style.left = '-9999px';
          pdfContainer.style.top = '0';
          pdfContainer.style.width = '600px';
          pdfContainer.style.backgroundColor = 'white';
          pdfContainer.style.padding = '20px';
          pdfContainer.style.fontFamily = 'Arial, sans-serif';
          pdfContainer.style.fontSize = '10px';
          pdfContainer.style.lineHeight = '1.2';
          
          const defaultContent = getDefaultQuoteContent(quote, quoteNumber);
          pdfContainer.innerHTML = defaultContent;
          document.body.appendChild(pdfContainer);
          
          const canvas = await html2canvas(pdfContainer, { 
            scale: 1.0,
            useCORS: true, 
            allowTaint: true, 
            backgroundColor: '#ffffff',
            logging: false,
            removeContainer: true
          });
          
          document.body.removeChild(pdfContainer);
          const imgData = canvas.toDataURL('image/png', 0.6);
          const pdf = new jsPDF('p', 'mm', 'a4');
          const imgWidth = 210;
          const pageHeight = 295;
          const imgHeight = (canvas.height * imgWidth) / canvas.width;
          let heightLeft = imgHeight;
          let position = 0;
          
          pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
          heightLeft -= pageHeight;
          
          while (heightLeft >= 0) {
            position = heightLeft - imgHeight;
            pdf.addPage();
            pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
            heightLeft -= pageHeight;
          }
          
          pdfBlob = pdf.output('blob');
          console.log('📧 Default PDF generated successfully, size:', pdfBlob.size);
        }
      } else {
        // Use the default quote generation
        console.log('📄 Using default quote generation...');
        
        const pdfContainer = document.createElement('div');
        pdfContainer.style.position = 'absolute';
        pdfContainer.style.left = '-9999px';
        pdfContainer.style.top = '0';
        pdfContainer.style.width = '600px';
        pdfContainer.style.backgroundColor = 'white';
        pdfContainer.style.padding = '20px';
        pdfContainer.style.fontFamily = 'Arial, sans-serif';
        pdfContainer.style.fontSize = '10px';
        pdfContainer.style.lineHeight = '1.2';
        
        const defaultContent = getDefaultQuoteContent(quote, quoteNumber);
        pdfContainer.innerHTML = defaultContent;
        document.body.appendChild(pdfContainer);
        
        const canvas = await html2canvas(pdfContainer, { 
          scale: 1.0,
          useCORS: true, 
          allowTaint: true, 
          backgroundColor: '#ffffff',
          logging: false,
          removeContainer: true
        });
        
        document.body.removeChild(pdfContainer);
        const imgData = canvas.toDataURL('image/png', 0.6);
        const pdf = new jsPDF('p', 'mm', 'a4');
        const imgWidth = 210;
        const pageHeight = 295;
        const imgHeight = (canvas.height * imgWidth) / canvas.width;
        let heightLeft = imgHeight;
        let position = 0;
        
        pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
        heightLeft -= pageHeight;
        
        while (heightLeft >= 0) {
          position = heightLeft - imgHeight;
          pdf.addPage();
          pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
          heightLeft -= pageHeight;
        }
        
        pdfBlob = pdf.output('blob');
        console.log('📧 PDF generated successfully, size:', pdfBlob.size);
      }
      
      const formData = new FormData();
      formData.append('to', emailForm.to);
      formData.append('subject', emailForm.subject);

      const esignOrigin = window.location.origin.replace(/\/$/, '');
      const enhancedMessage = `${emailForm.message}

—
Formal digital signing: use CPQ e-sign at ${esignOrigin}/esign when you need signatures on the agreement PDF.

Best regards,
ZENOP Pro Solutions Team`;

      formData.append('message', enhancedMessage);
      
      const pdfFile = new File([pdfBlob], `Quote_${quoteNumber}.pdf`, { type: 'application/pdf' });
      formData.append('attachment', pdfFile);
      
      console.log('📧 Sending email with PDF and signature form link...');
      
      // Send email with PDF and signature form link
      const response = await fetch(`${backendUrl}/api/email/send`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: formData
      });
      
      console.log('📧 Response status:', response.status);
      
      if (!response.ok) {
        const errorText = await response.text();
        console.error('❌ Server error response:', errorText);
        throw new Error(`Server error: ${response.status} - ${errorText}`);
      }
      
      const result = await response.json();
      console.log('📧 Server response:', result);
      
      if (result.success) {
        // Update quote status to 'sent'
        if (onUpdateQuoteStatus) {
          onUpdateQuoteStatus(quote.id, 'sent');
        }
        
        setShowEmailModal(null);
        setEmailForm({ to: '', subject: '', message: '' });
        
        alert(`✅ Email sent successfully with PDF attachment.

📧 Message ID: ${result.messageId}`);
        
    } else {
        throw new Error(result.message || 'Failed to send email');
      }
      
    } catch (error) {
      console.error('❌ Error sending email:', error);
      
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      if (errorMessage.includes('Failed to fetch')) {
        alert('❌ Cannot connect to email server. Please check if the backend is running.');
      } else if (errorMessage.includes('Server error:')) {
        alert(`❌ Server error: ${errorMessage}`);
    } else {
        alert(`❌ Error sending email: ${errorMessage}`);
      }
    } finally {
      setSendingEmail(null);
    }
  };





  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  const handleDownloadQuotePreview = async () => {
    if (!selectedQuote) {
      alert('No quote selected for download.');
      return;
    }

    try {
      console.log('📥 Generating quote preview PDF for download...');
      
      // Find the template used for this quote
      let template = null;
      if (selectedQuote.templateUsed && selectedQuote.templateUsed.id !== 'default') {
        template = templates.find(t => t.id === selectedQuote.templateUsed?.id);
        console.log('📄 Found template for download:', template);
      } else {
        console.log('📄 Using default template for download');
      }
      
      // Generate the same HTML that's used in the preview
      const previewHTML = await createTemplatePreviewHTML(selectedQuote, template);
      
      // Convert HTML to PDF using html2canvas and jsPDF
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = previewHTML;
      tempDiv.style.position = 'absolute';
      tempDiv.style.left = '-9999px';
      tempDiv.style.top = '0';
      tempDiv.style.width = '800px'; // Set a fixed width for consistent rendering
      document.body.appendChild(tempDiv);
      
      // Wait for any images or fonts to load
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      // Convert to canvas
      const canvas = await html2canvas(tempDiv, {
        scale: 2, // Higher quality
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        width: 800,
        height: tempDiv.scrollHeight
      });
      
      // Remove the temporary div
      document.body.removeChild(tempDiv);
      
      // Convert canvas to PDF
      const imgData = canvas.toDataURL('image/png');
      const pdf = new jsPDF('p', 'mm', 'a4');
      
      const imgWidth = 210; // A4 width in mm
      const pageHeight = 295; // A4 height in mm
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      let heightLeft = imgHeight;
      let position = 0;
      
      // Add first page
      pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;
      
      // Add additional pages if needed
      while (heightLeft >= 0) {
        position = heightLeft - imgHeight;
        pdf.addPage();
        pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
        heightLeft -= pageHeight;
      }
      
      // Generate filename
      const quoteNumber = `CPQ-${selectedQuote.id.split('-')[1]}`;
      const fileName = `Quote-Preview-${quoteNumber}-${selectedQuote.clientName.replace(/\s+/g, '-')}.pdf`;
      
      // Download the PDF
      pdf.save(fileName);
      
      console.log('✅ Quote preview PDF downloaded successfully:', fileName);
      
      // Show success notification
      setTimeout(() => {
        alert(`✅ Quote preview downloaded successfully!\n\n📄 File: ${fileName}\n📏 The PDF matches exactly what you see in the preview.`);
      }, 100);
      
    } catch (error) {
      console.error('❌ Error generating quote preview PDF:', error);
      alert('Error generating quote preview PDF. Please try again.');
    }
  };

  // Apply the free-text search to the loaded documents (case-insensitive match on
  // company, contact name, email, and template/migration type).
  const normalizedDocSearch = documentSearchQuery.trim().toLowerCase();
  const filteredSavedDocuments = normalizedDocSearch
    ? savedDocuments.filter((doc) =>
        [doc.company, doc.clientName, doc.clientEmail, doc.templateName]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(normalizedDocSearch))
      )
    : savedDocuments;

  return (
    <div className="max-w-6xl mx-auto p-8">
      {/* Header */}
      <div className="text-center mb-8">
        <div className="flex items-center justify-center gap-3 mb-2">
          <div className="w-12 h-12 bg-gradient-to-br from-green-500 to-blue-600 rounded-2xl flex items-center justify-center shadow-lg">
            <FileText className="w-7 h-7 text-white" />
          </div>
          <h1 className="text-3xl font-bold text-gray-800">Deal Documents Manager</h1>
        </div>
        <p className="text-gray-600" data-testid="documents-scope-note">
          {documentListScope === 'all'
            ? 'Showing all Deal Documents (document admin)'
            : documentListScope === 'own'
              ? 'Showing Deal Documents you created'
              : 'Here you can see all your created Deal Documents'}
        </p>
      </div>

      {/* Saved Documents Section */}
      <div className="mb-12">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-2xl font-bold text-gray-900 flex items-center gap-3">
              <FileText className="w-7 h-7 text-blue-600" />
              Saved Documents ({savedDocumentsTotalCount})
            </h2>
            <p className="text-sm text-gray-500 mt-2 ml-10 max-w-xl">
              {dealDocumentsApprovalFilter === 'all' &&
                'All saved agreements (PDF/Word) in MongoDB.'}
              {dealDocumentsApprovalFilter === 'in_workflow' &&
                'Agreements linked to at least one team approval workflow (any status).'}
              {dealDocumentsApprovalFilter === 'no_workflow' &&
                'Saved agreements with no approval workflow started for that document.'}
            </p>
            {savedDocuments.length > 0 && savedDocumentsTotalCount > savedDocuments.length && (
              <p className="text-sm text-amber-700 mt-2 ml-10">
                Showing {savedDocuments.length} of {savedDocumentsTotalCount} for this filter (partial load).
              </p>
            )}
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <button
              type="button"
              onClick={() => setShowUploadDialog(true)}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium flex items-center justify-center gap-2 shadow-sm"
            >
              <Upload className="w-4 h-4" />
              <span>Upload PDF</span>
            </button>
            <div className="flex flex-col gap-1">
              <label htmlFor="deal-doc-search" className="text-xs font-medium text-gray-600">
                Search documents
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="deal-doc-search"
                  type="text"
                  value={documentSearchQuery}
                  onChange={(e) => setDocumentSearchQuery(e.target.value)}
                  placeholder="Company, contact, email, type…"
                  className="rounded-lg border border-gray-300 bg-white pl-9 pr-8 py-2 text-sm text-gray-800 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 min-w-[260px]"
                />
                {documentSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setDocumentSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-lg leading-none"
                    aria-label="Clear search"
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
            <div className="flex flex-col gap-1 sm:items-end">
              <label htmlFor="deal-doc-approval-filter" className="text-xs font-medium text-gray-600">
                Approval workflow
              </label>
              <select
                id="deal-doc-approval-filter"
                value={dealDocumentsApprovalFilter}
                onChange={(e) =>
                  setDealDocumentsApprovalFilter(e.target.value as DealDocumentsApprovalFilter)
                }
                className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-800 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 min-w-[220px]"
              >
                <option value="all">All documents</option>
                <option value="in_workflow">In approval workflow</option>
                <option value="no_workflow">No approval workflow</option>
              </select>
            </div>
          </div>
        </div>
        
          {loadingDocuments ? (
          <div className="text-center py-8">
            <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
            <p className="mt-4 text-gray-600">Loading documents...</p>
          </div>
        ) : documentsLoadError ? (
          <div className="bg-amber-50 rounded-xl p-8 text-center border border-amber-200">
            <FileText className="w-16 h-16 text-amber-400 mx-auto mb-4" />
            <p className="text-amber-800 font-medium mb-2">{documentsLoadError}</p>
            <p className="text-sm text-amber-700 mb-4">Make sure the server is running (e.g. <code className="bg-amber-100 px-1 rounded">npm run server</code>) and MongoDB is connected.</p>
            <button onClick={loadSavedDocuments} className="px-4 py-2 bg-amber-500 text-white rounded-lg hover:bg-amber-600 text-sm font-medium">
              Retry
            </button>
          </div>
        ) : savedDocuments.length === 0 ? (
          <div className="bg-gray-50 rounded-xl p-8 text-center">
            <FileText className="w-16 h-16 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-600">
              {dealDocumentsApprovalFilter === 'all' &&
                "You don't have any saved deal documents yet. Generate an agreement from the Quote flow and it will appear here."}
              {dealDocumentsApprovalFilter === 'in_workflow' &&
                'No saved documents are linked to an approval workflow. Start approval from the Quote agreement actions to see them here.'}
              {dealDocumentsApprovalFilter === 'no_workflow' &&
                'No saved agreements without a linked approval workflow (or there are no documents in the library yet).'}
            </p>
          </div>
        ) : filteredSavedDocuments.length === 0 ? (
          <div className="bg-gray-50 rounded-xl p-8 text-center">
            <Search className="w-16 h-16 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-600">
              No documents match "<span className="font-medium">{documentSearchQuery}</span>".
            </p>
            <button
              type="button"
              onClick={() => setDocumentSearchQuery('')}
              className="mt-3 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredSavedDocuments.map((doc, index) => (
              <div
                key={doc.id}
                className="bg-white rounded-xl shadow-md border border-gray-200 p-6 hover:shadow-lg transition-shadow"
              >
                <div className="flex items-start justify-between mb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 bg-red-100 rounded-lg flex items-center justify-center">
                      <FileText className="w-6 h-6 text-red-600" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-gray-900 text-sm">{doc.company}</h3>
                      <p className="text-xs text-gray-500">
                        {new Date(doc.generatedDate).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                  <span className="text-xs font-semibold text-gray-500 bg-gray-100 rounded-full px-2.5 py-1 flex-shrink-0">
                    #{index + 1}
                  </span>
                </div>

                <div className="space-y-2 mb-4">
                  <div className="flex items-center gap-2 text-sm">
                    <User className="w-4 h-4 text-gray-400" />
                    <span className="text-gray-700">{doc.clientName}</span>
                  </div>
                  <div className="flex items-center gap-2 text-sm">
                    <Mail className="w-4 h-4 text-gray-400" />
                    <span className="text-gray-600 truncate">{doc.clientEmail}</span>
                  </div>
                  <div className="flex items-center gap-2 text-sm">
                    <FileText className="w-4 h-4 text-gray-400" />
                    <span className="text-gray-600">{doc.templateName}</span>
                  </div>
                  {doc.metadata?.totalCost && (
                    <div className="flex items-center gap-2 text-sm">
                      <DollarSign className="w-4 h-4 text-gray-400" />
                      <span className="text-gray-700 font-semibold">{formatCurrency(doc.metadata.totalCost)}</span>
                    </div>
                  )}
                </div>
                
                <div className="flex flex-wrap gap-2 items-stretch">
                  <button
                    onClick={() => handleViewDocument(doc)}
                    className="flex-1 min-w-[80px] px-3 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium flex items-center justify-center gap-2"
                  >
                    <Eye className="w-4 h-4 flex-shrink-0" />
                    <span>View</span>
                  </button>
                  <button
                    onClick={() => handleDownloadDocument(doc)}
                    className="flex-1 min-w-[80px] px-3 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors text-sm font-medium flex items-center justify-center gap-2"
                  >
                    <Download className="w-4 h-4 flex-shrink-0" />
                    <span>PDF</span>
                  </button>
                  {/* Only show Word download button if DOCX data is available */}
                  {(doc.docxFileData || doc.docxFileName) && (
                    <button
                      onClick={() => handleDownloadWordDocument(doc)}
                      className="flex-1 min-w-[80px] px-3 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors text-sm font-medium flex items-center justify-center gap-2"
                      title="Download as Word document (.docx)"
                    >
                      <FileDown className="w-4 h-4 flex-shrink-0" />
                      <span>Word</span>
                    </button>
                  )}
                  <button
                    onClick={() => handleDownloadForRedline(doc)}
                    disabled={(isStartingRedline === doc.id) || (!!isStartingRedline && isStartingRedline !== doc.id) || (!!redlineSessionId && redlineDocId !== doc.id)}
                    className="flex-1 min-w-[80px] px-3 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors text-sm font-medium flex items-center justify-center gap-2"
                    title="Open in redline editor"
                  >
                    {isStartingRedline === doc.id ? (
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin flex-shrink-0"></div>
                    ) : (
                      <Edit className="w-4 h-4 flex-shrink-0" />
                    )}
                    <span>Redline</span>
                  </button>
                  {canDeleteDocuments && (
                    <button
                      type="button"
                      onClick={() => openDeleteDocument(doc)}
                      className="flex-1 min-w-[80px] px-3 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors text-sm font-medium flex items-center justify-center gap-2"
                      title="Delete this document (document admins only)"
                    >
                      <Trash2 className="w-4 h-4 flex-shrink-0" />
                      <span>Delete</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {showUploadDialog && (
        <UploadDocumentDialog
          onCancel={() => setShowUploadDialog(false)}
          onSave={handleUploadDocument}
          toBase64={(blob) => documentServiceMongoDB.blobToBase64(blob)}
        />
      )}

      {docPendingDelete && (
        <DeleteDocumentDialog
          doc={docPendingDelete}
          links={docDeleteLinks}
          deleting={isDeletingDoc}
          error={docDeleteError}
          onCancel={closeDeleteDocument}
          onConfirm={confirmDeleteDocument}
        />
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl p-8 max-w-md w-full mx-4 shadow-2xl">
            <div className="text-center">
              <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <Trash2 className="w-8 h-8 text-red-600" />
              </div>
              <h2 className="text-2xl font-bold text-gray-800 mb-2">Delete Quote</h2>
              <p className="text-gray-600 mb-6">
                Are you sure you want to delete this quote? This action cannot be undone.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => setShowDeleteConfirm(null)}
                  className="flex-1 px-4 py-3 border-2 border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleDeleteQuote(showDeleteConfirm)}
                  className="flex-1 px-4 py-3 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors font-medium"
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quote Preview Modal */}
      {selectedQuote && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-7xl max-h-[95vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-6 border-b border-gray-200 bg-gradient-to-r from-blue-50 to-indigo-50 rounded-t-2xl">
              <div>
              <h2 className="text-2xl font-bold text-gray-800">Quote Preview</h2>
                <p className="text-gray-600 mt-1">Quote #CPQ-{selectedQuote.id.split('-')[1]} - {selectedQuote.clientName}</p>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={handleDownloadQuotePreview}
                  className="px-4 py-2 bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg hover:from-blue-700 hover:to-purple-700 transition-all duration-300 font-semibold flex items-center gap-2 shadow-lg"
                >
                  <Download className="w-4 h-4" />
                  Download PDF
                </button>
                <button
                  onClick={() => {
                    setSelectedQuote(null);
                    setTemplatePreviewHTML('');
                  }}
                  className="p-2 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors"
                  title="Close Preview"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
            
            {/* Modal Content */}
            <div className="flex-1 overflow-y-auto p-6">
              {isLoadingTemplatePreview ? (
                <div className="flex items-center justify-center py-16">
                  <div className="text-center">
                    <div className="w-16 h-16 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
                    <h3 className="text-lg font-semibold text-gray-800 mb-2">Generating Preview</h3>
                    <p className="text-gray-600">Please wait while we generate your quote preview...</p>
                  </div>
                  </div>
              ) : templatePreviewHTML ? (
                <div 
                  className="template-preview-container bg-white border-2 border-gray-200 rounded-xl shadow-lg overflow-hidden"
                  style={{ 
                    minHeight: '600px',
                    maxHeight: 'none'
                  }}
                >
                  <div 
                    {...SUPPRESS_PII}
                    className="p-8"
                    dangerouslySetInnerHTML={{ __html: templatePreviewHTML }}
                  />
                </div>
              ) : (
                <div className="text-center py-16">
                  <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                    <AlertCircle className="w-8 h-8 text-gray-400" />
                  </div>
                  <h3 className="text-lg font-semibold text-gray-800 mb-2">Preview Not Available</h3>
                  <p className="text-gray-600 mb-4">Unable to generate template preview for this quote.</p>
                  <button
                    onClick={() => handlePreviewQuote(selectedQuote)}
                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-semibold"
                  >
                    Try Again
                  </button>
                </div>
              )}
              </div>
          </div>
        </div>
      )}

      {/* Email Modal */}
      {showEmailModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl p-8 max-w-2xl w-full mx-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-bold text-gray-800">Send Quote Email</h2>
              <button
                onClick={() => setShowEmailModal(null)}
                className="text-gray-500 hover:text-gray-700"
              >
                ✕
              </button>
                  </div>
            
            <div className="space-y-6">
                  <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  To Email Address
                </label>
                <input
                  type="email"
                  value={emailForm.to}
                  onChange={(e) => {
                    const sanitized = sanitizeEmailInput(e.target.value);
                    setEmailForm({ ...emailForm, to: sanitized });
                  }}
                  className="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
                  placeholder="customer@example.com"
                />
                  </div>

                  <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Subject
                </label>
                <input
                  type="text"
                  value={emailForm.subject}
                  onChange={(e) => setEmailForm({ ...emailForm, subject: e.target.value })}
                  className="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
                  placeholder="Quote Subject"
                />
                  </div>
              
                  <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Message
                </label>
                <textarea
                  value={emailForm.message}
                  onChange={(e) => setEmailForm({ ...emailForm, message: e.target.value })}
                  rows={8}
                  className="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-orange-500 resize-none"
                  placeholder="Email message..."
                />
              </div>

              <div className="bg-blue-50 p-4 rounded-lg border border-blue-200">
                <div className="flex items-start gap-3">
                  <div className="w-6 h-6 bg-blue-500 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                    <Send className="w-3 h-3 text-white" />
                  </div>
                  <div>
                    <h4 className="font-medium text-blue-800 mb-1">Direct Email Sending</h4>
                    <p className="text-sm text-blue-700">
                      This will send the email directly from your application with the quote attached as a PDF. 
                      The quote will be automatically generated using the selected template (if any) 
                      or the default template. No external email client needed!
                    </p>
                    {sendingEmail === showEmailModal && (
                      <div className="mt-3 p-3 bg-blue-100 rounded-lg">
                        <div className="flex items-center gap-2 text-blue-800">
                          <div className="w-3 h-3 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                          <span className="text-sm font-medium">Processing: Generating PDF and sending email...</span>
                  </div>
                        <p className="text-xs text-blue-600 mt-1">Please wait, this may take a few moments.</p>
                  </div>
                        )}
                  </div>
                  </div>
                </div>
              </div>

            <div className="flex gap-3 mt-8 pt-6 border-t border-gray-200">
                <button
                onClick={() => setShowEmailModal(null)}
                  className="flex-1 px-4 py-3 border-2 border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
                >
                  Cancel
                </button>
                <button
                onClick={() => {
                  const quote = quotes.find(q => q.id === showEmailModal);
                  if (quote) {
                    handleEmailSubmit(quote);
                  }
                }}
                disabled={sendingEmail === showEmailModal}
                className="flex-1 px-4 py-3 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:bg-orange-400 disabled:cursor-not-allowed transition-colors font-medium flex items-center justify-center gap-2"
              >
                {sendingEmail === showEmailModal ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    Generating PDF & Sending Email...
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    Send Email
                  </>
                )}
                </button>
            </div>
          </div>
        </div>
      )}





      {/* Merge Preview Modal */}
      {showMergePreviewModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl p-8 max-w-4xl w-full mx-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-bold text-gray-800">Merged Quote Preview</h2>
              <button
                onClick={() => {
                  setShowMergePreviewModal(null);
                  // Don't clear the PDF data - keep it available for future use
                }}
                className="text-gray-500 hover:text-gray-700"
              >
                ✕
              </button>
            </div>
            
            <div className="space-y-6">
              {mergingQuote === showMergePreviewModal ? (
                <div className="flex items-center justify-center py-12">
                  <div className="text-center">
                    <div className="w-16 h-16 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
                    <p className="text-gray-600">Generating merged PDF...</p>
                    <p className="text-sm text-gray-500 mt-2">This may take a few moments</p>
                  </div>
                </div>
              ) : mergePreviewPdfBlob ? (
                <div className="template-preview-container">
                  {/* Success Message */}
                  <div className="bg-green-50 border border-green-200 rounded-lg p-4 mb-6">
                    <div className="flex items-center gap-3">
                      <div className="w-6 h-6 bg-green-500 rounded-full flex items-center justify-center">
                        <CheckCircle className="w-3 h-3 text-white" />
                      </div>
                      <div>
                        <h4 className="font-medium text-green-800">Merged Quote Preview Generated Successfully!</h4>
                        <p className="text-sm text-green-700">Your quote has been merged with the template and is ready for download.</p>
                      </div>
                    </div>
                  </div>

                  {/* Quote Info */}
                  {(() => {
                    const quote = quotes.find(q => q.id === showMergePreviewModal);
                    if (quote) {
                      const quoteNumber = `CPQ-${quote.id.split('-')[1]}`;
                      return (
                        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
                          <h4 className="font-semibold text-blue-800 mb-2">Quote Information</h4>
                          <div className="grid grid-cols-2 gap-4 text-sm">
                            <div>
                              <span className="font-medium text-blue-700">Quote Number:</span>
                              <span className="ml-2 text-blue-600">{quoteNumber}</span>
                            </div>
                            <div>
                              <span className="font-medium text-blue-700">Client:</span>
                              <span className="ml-2 text-blue-600">{quote.clientName}</span>
                            </div>
                            <div>
                              <span className="font-medium text-blue-700">Company:</span>
                              <span className="ml-2 text-blue-600">{quote.company}</span>
                            </div>
                            <div>
                              <span className="font-medium text-blue-700">Total Cost:</span>
                              <span className="ml-2 text-blue-600">{formatCurrency(getQuoteTotals(quote).finalTotal)}</span>
                            </div>
                          </div>
                        </div>
                      );
                    }
                    return null;
                  })()}

                  {/* Download Section */}
                  <div className="bg-gradient-to-r from-blue-50 to-purple-50 border border-blue-200 rounded-lg p-6">
                    <div className="text-center mb-4">
                      <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-3">
                        <Download className="w-8 h-8 text-blue-600" />
                      </div>
                      <h3 className="text-xl font-bold text-gray-800 mb-2">Download Merged PDF</h3>
                      <p className="text-gray-600">Click the button below to download the merged PDF with your quote merged into the template.</p>
                    </div>
                    
                    {/* PDF Preview Information */}
                    <div className="bg-white border border-gray-200 rounded-lg p-4 mb-4">
                      <h4 className="font-semibold text-gray-800 mb-3">PDF Preview Contents:</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 bg-blue-500 rounded-full"></div>
                          <span className="text-gray-700">Professional header with company branding</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                          <span className="text-gray-700">Quote number and date</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 bg-purple-500 rounded-full"></div>
                          <span className="text-gray-700">Client and company information</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 bg-orange-500 rounded-full"></div>
                          <span className="text-gray-700">Project details and specifications</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 bg-red-500 rounded-full"></div>
                          <span className="text-gray-700">Cost breakdown and total pricing</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 bg-indigo-500 rounded-full"></div>
                          <span className="text-gray-700">Professional footer</span>
                        </div>
                      </div>
                    </div>
                    
                    <div className="flex justify-center gap-4 flex-wrap">
                      <button
                        onClick={handleDownloadMergedPDF}
                        className="px-6 py-3 bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg hover:from-blue-700 hover:to-purple-700 transition-all duration-300 font-semibold flex items-center gap-2 shadow-lg"
                      >
                        <Download className="w-5 h-5" />
                        Download Merged PDF
                      </button>
                      
                      <button
                        onClick={handleOpenPdfViewer}
                        className="px-6 py-3 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-all duration-300 font-semibold flex items-center gap-2"
                      >
                        <Eye className="w-5 h-5" />
                        Preview PDF
                      </button>

                      <button
                        onClick={handleEditInTemplateBuilder}
                        className="px-6 py-3 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-all duration-300 font-semibold flex items-center gap-2"
                      >
                        <Palette className="w-5 h-5" />
                        Edit in Template Builder
                      </button>
                    </div>
                    
                    <div className="mt-4 text-center">
                      <p className="text-sm text-gray-500">
                        File size: {(mergePreviewPdfBlob.size / 1024).toFixed(1)} KB
                      </p>
                      <p className="text-xs text-gray-400 mt-1">
                        This is a professional quote PDF ready for client review
                      </p>
                      <p className="text-xs text-blue-600 mt-1 font-medium">
                        💾 PDF data is preserved - you can preview and download multiple times
                      </p>
                    </div>
                  </div>

                  {/* Instructions */}
                  <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                    <h4 className="font-semibold text-yellow-800 mb-2">What's Next?</h4>
                    <ul className="text-sm text-yellow-700 space-y-1">
                      <li>• Download the merged PDF to review the final quote</li>
                      <li>• Check that all information is correct</li>
                      <li>• Use "Merge with Template" to create the final version</li>
                      <li>• Send the quote to your client via email</li>
                    </ul>
                  </div>
                </div>
              ) : (
                <div className="text-center py-12">
                  <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                    <AlertCircle className="w-8 h-8 text-gray-400" />
                  </div>
                  <h3 className="text-lg font-semibold text-gray-800 mb-2">Preview Not Available</h3>
                  <p className="text-gray-600">Unable to generate merged PDF for this quote. Please try again.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* PDF Viewer Modal */}
      {showPdfViewer && mergePreviewPdfBlob && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl p-6 max-w-6xl w-full mx-4 shadow-2xl max-h-[95vh] overflow-hidden">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-bold text-gray-800">PDF Preview</h2>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => handleDownloadMergedPDF()}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-all duration-300 font-semibold flex items-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  Download
                </button>
                <button
                  onClick={() => setShowPdfViewer(false)}
                  className="text-gray-500 hover:text-gray-700"
                >
                  ✕
                </button>
              </div>
            </div>
            
            <div className="bg-gray-100 rounded-lg p-4 h-[80vh] overflow-hidden">
              <iframe
                src={URL.createObjectURL(mergePreviewPdfBlob)}
                className="w-full h-full rounded-lg border border-gray-300"
                title="PDF Preview"
              />
            </div>
            
            <div className="mt-4 text-center">
              <p className="text-sm text-gray-600">
                File: <span {...SUPPRESS_PII}>{mergePreviewFileName}</span> | Size: {(mergePreviewPdfBlob.size / 1024).toFixed(1)} KB
              </p>
              <p className="text-xs text-gray-500 mt-1">
                Use the browser's built-in PDF controls to zoom, scroll, and navigate
              </p>
            </div>
          </div>
        </div>
      )}

      {/* OnlyOffice Redline Editor Modal */}
      {redlineDocId && redlineSessionId && (
        <div className="fixed inset-0 z-50 bg-white flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-orange-50 to-red-50">
              <div className="flex items-center gap-3">
                <FileText className="w-6 h-6 text-orange-600" />
                <div>
                  <h2 className="text-xl font-bold text-gray-900">Redline Editor</h2>
                  <p className="text-sm text-gray-600">Make edits using comments and track changes</p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeRedline}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
                title="Close Editor"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Editor Container */}
            <div className="flex-1 overflow-hidden bg-gray-50">
              {redlineConfig && redlineEditorUrl ? (
                <OnlyOfficeEditor
                  editorUrl={redlineEditorUrl}
                  config={redlineConfig}
                  onError={(msg) => alert(`Editor error: ${msg}`)}
                />
              ) : (
                <div className="flex items-center justify-center h-full">
                  <div className="text-center">
                    <div className="w-16 h-16 border-4 border-orange-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
                    <p className="text-gray-600 font-medium">Loading editor...</p>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-4 border-t border-gray-200 bg-gray-50 flex items-center justify-between gap-3">
              <p className="text-sm text-gray-600">
                Make your edits and click <strong>Save</strong> in the editor before clicking Done.
              </p>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={closeRedline}
                  className="px-5 py-2.5 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors font-semibold text-sm"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleFinalizeRedline}
                  disabled={isFinalizingRedline}
                  className="px-6 py-2.5 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors font-semibold text-sm flex items-center gap-2"
                >
                  {isFinalizingRedline ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      Saving Changes...
                    </>
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4" />
                      Done & Save
                    </>
                  )}
                </button>
              </div>
            </div>
        </div>
      )}
    </div>
  );
};

export default QuoteManager;
