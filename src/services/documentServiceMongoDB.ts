/**
 * Document Service - MongoDB Backend Version
 * Saves PDFs to MongoDB via API endpoints
 */
import { BACKEND_URL } from '../config/api';
import { getAuthHeaders } from '../utils/authUtils';

export type DealDocumentsApprovalFilter = 'all' | 'in_workflow' | 'no_workflow';
export type DocumentListScope = 'all' | 'own';
export interface DocumentLinks { approvals: number; esign: number }

export interface SavedDocument {
  id: string;
  fileName: string;
  fileData: string; // base64 encoded PDF
  fileSize: number;
  docxFileData?: string; // base64 encoded DOCX (optional, for Word downloads)
  docxFileName?: string; // DOCX filename (optional)
  clientName: string;
  clientEmail?: string;
  company: string;
  templateName?: string;
  generatedDate: string;
  createdAt?: string;
  status?: string;
  quoteId?: string;
  metadata?: {
    totalCost?: number;
    duration?: number;
    migrationType?: string;
    numberOfUsers?: number;
  };
  // Snapshot fields used by EditDatesModal to re-render the document with new dates
  // after the agreement has been sent for approval or signature.
  dates?: {
    projectStartDate?: string | null;
    effectiveDate?: string | null;
    quoteExpiryDate?: string | null;
  } | null;
  templateData?: Record<string, string> | null;
  templateId?: string | null;
  templateTags?: string[] | null;
  customLineItems?: Array<{ name: string; description: string; price: number }>;
}

class DocumentServiceMongoDB {
  private baseUrl: string = `${BACKEND_URL}/api`;
  private apiUrl = `${this.baseUrl}/documents`;

  /**
   * Save a PDF document to MongoDB
   */
  async saveDocument(document: Omit<SavedDocument, 'id'>): Promise<string> {
    try {
      console.log('💾 Saving document to MongoDB...');
      
      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify(document),
      });

      if (!response.ok) {
        let details = '';
        try { details = await response.text(); } catch {}
        throw new Error(`HTTP error! status: ${response.status}${details ? ` - ${details}` : ''}`);
      }

      const data = await response.json();
      
      if (!data.success) {
        throw new Error(data.error || 'Failed to save document');
      }

      console.log('✅ Document saved to MongoDB successfully:', data.documentId);
      return data.documentId;
    } catch (error) {
      console.error('❌ Error saving document to MongoDB:', error);
      throw error;
    }
  }

  /**
   * Get saved documents from MongoDB (metadata only). Requests the full list (`all=1`) for the Deal Documents UI.
   */
  async getAllDocuments(
    approvalFilter: DealDocumentsApprovalFilter = 'all'
  ): Promise<{
    documents: SavedDocument[];
    totalCount: number;
    approvalFilter: DealDocumentsApprovalFilter;
    scope?: DocumentListScope;
  }> {
    try {
      console.log('📥 Fetching documents from MongoDB...');

      const controller = new AbortController();
      const timeoutMs = 120000; // large libraries: long JSON payload
      const timeoutId = setTimeout(() => {
        console.warn(`⚠️ /api/documents request exceeded ${timeoutMs}ms, aborting`);
        controller.abort();
      }, timeoutMs);

      const params = new URLSearchParams();
      params.set('all', '1'); // ensure full list (server defaults to unlimited for this route; belt-and-suspenders)
      if (approvalFilter && approvalFilter !== 'all') {
        params.set('approvalFilter', approvalFilter);
      }
      const url = `${this.apiUrl}?${params.toString()}`;

      const response = await fetch(url, { signal: controller.signal, headers: getAuthHeaders() });
      clearTimeout(timeoutId);

      if (!response.ok) {
        let details = '';
        try { details = await response.text(); } catch {}
        throw new Error(`HTTP error! status: ${response.status}${details ? ` - ${details}` : ''}`);
      }

      const data = await response.json();
      
      if (!data.success) {
        throw new Error(data.error || 'Failed to fetch documents');
      }

      const totalCount =
        typeof data.totalCount === 'number' ? data.totalCount : (data.documents?.length ?? 0);

      const resolvedFilter: DealDocumentsApprovalFilter =
        data.approvalFilter === 'in_workflow' || data.approvalFilter === 'no_workflow'
          ? data.approvalFilter
          : approvalFilter;

      console.log('✅ Retrieved documents from MongoDB:', data.documents.length, '/', totalCount, 'total');
      const scope: DocumentListScope | undefined =
        data.scope === 'all' || data.scope === 'own' ? data.scope : undefined;
      return { documents: data.documents, totalCount, approvalFilter: resolvedFilter, scope };
    } catch (error) {
      console.error('❌ Error fetching documents from MongoDB:', error);
      throw error;
    }
  }

  /**
   * Get a specific document by ID from MongoDB
   */
  async getDocument(id: string): Promise<SavedDocument | null> {
    try {
      console.log('📥 Fetching document from MongoDB:', id);
      
      const response = await fetch(`${this.apiUrl}/${encodeURIComponent(id)}`, { headers: getAuthHeaders() });

      if (!response.ok) {
        if (response.status === 404) {
          return null;
        }
        let details = '';
        try { details = await response.text(); } catch {}
        throw new Error(`HTTP error! status: ${response.status}${details ? ` - ${details}` : ''}`);
      }

      const data = await response.json();
      
      if (!data.success) {
        throw new Error(data.error || 'Failed to fetch document');
      }

      console.log('✅ Retrieved document from MongoDB:', id);
      return data.document;
    } catch (error) {
      console.error('❌ Error fetching document from MongoDB:', error);
      return null;
    }
  }

  /**
   * Delete a document by ID from MongoDB
   */
  async deleteDocument(id: string): Promise<void> {
    try {
      const response = await fetch(`${this.apiUrl}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });

      if (!response.ok) {
        let details = '';
        try { details = await response.text(); } catch {}
        throw new Error(`HTTP error! status: ${response.status}${details ? ` - ${details}` : ''}`);
      }

      const data = await response.json();
      
      if (!data.success) {
        throw new Error(data.error || 'Failed to delete document');
      }
    } catch (error) {
      console.error('❌ Error deleting document from MongoDB:', error);
      throw error;
    }
  }

  /** Asks the server to turn a PDF into an editable Word file; returns it as base64. */
  async convertPdfToDocx(file: File): Promise<string> {
    const form = new FormData();
    form.append('file', file);
    const response = await fetch(`${this.apiUrl}/pdf-to-docx`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: form,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success || !data.docxBase64) {
      throw Object.assign(new Error(data?.error || `HTTP error! status: ${response.status}`), { status: response.status });
    }
    return data.docxBase64;
  }

  /** Admin-only: how many approvals and e-sign agreements still point at this document. */
  async getDocumentLinks(id: string): Promise<DocumentLinks> {
    const response = await fetch(`${this.apiUrl}/${encodeURIComponent(id)}/links`, { headers: getAuthHeaders() });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success || !data.links) {
      throw new Error(data?.error || `HTTP error! status: ${response.status}`);
    }
    return { approvals: Number(data.links.approvals) || 0, esign: Number(data.links.esign) || 0 };
  }

  /**
   * Convert Blob to base64 string
   */
  async blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64 = reader.result as string;
        resolve(base64.split(',')[1]); // Remove data:application/pdf;base64, prefix
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Convert base64 string to Blob
   */
  base64ToBlob(base64: string, type: string = 'application/pdf'): Blob {
    const byteCharacters = atob(base64);
    const byteNumbers = new Array(byteCharacters.length);
    
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    
    const byteArray = new Uint8Array(byteNumbers);
    return new Blob([byteArray], { type });
  }

  /**
   * Generate unique ID for document with client and company names
   */
  generateDocumentId(clientName?: string, company?: string): string {
    const sanitizeForId = (str: string) => {
      if (!str) return 'Unknown';
      return str
        .replace(/[^a-zA-Z0-9]/g, '') // Remove special characters
        .substring(0, 20) // Limit length
        .replace(/^[0-9]/, 'C$&'); // Ensure doesn't start with number
    };
    
    const sanitizedCompany = sanitizeForId(company || 'UnknownCompany');
    const sanitizedClient = sanitizeForId(clientName || 'UnknownClient');
    const timestamp = Date.now().toString().slice(-5); // Keep only last 5 digits
    
    return `${sanitizedCompany}_${sanitizedClient}_${timestamp}`;
  }
}

// Export singleton instance
export const documentServiceMongoDB = new DocumentServiceMongoDB();
