import { useState } from 'react';
import { Upload } from 'lucide-react';
import { documentServiceMongoDB } from '../services/documentServiceMongoDB';
import { templateService } from '../utils/templateService';
import {
  buildUploadedDocumentPayload,
  isDocxFile,
  validateUploadDocument,
  type UploadDocumentErrors,
  type UploadDocumentForm,
} from '../utils/uploadDocumentForm';

interface UploadDocumentDialogProps {
  onCancel: () => void;
  onSave: (payload: ReturnType<typeof buildUploadedDocumentPayload>) => Promise<void>;
  toBase64: (blob: Blob) => Promise<string>;
  toDocx?: (file: File) => Promise<string | null>;
  toPdf?: (file: File) => Promise<Blob>;
}

const EMPTY_FORM: UploadDocumentForm = { company: '', clientName: '', clientEmail: '', totalCost: '' };

const inputClass =
  'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-800 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500';

const convertWithServer = (file: File) => documentServiceMongoDB.convertPdfToDocx(file);
const convertWordWithServer = (file: File) => templateService.convertDocxToPdf(file);

function UploadDocumentDialog({
  onCancel,
  onSave,
  toBase64,
  toDocx = convertWithServer,
  toPdf = convertWordWithServer,
}: UploadDocumentDialogProps) {
  const [form, setForm] = useState<UploadDocumentForm>(EMPTY_FORM);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<UploadDocumentErrors>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const setField = (key: keyof UploadDocumentForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const found = validateUploadDocument(form, file);
    setErrors(found);
    if (Object.keys(found).length > 0 || !file) return;

    setSaving(true);
    setSaveError(null);
    try {
      if (isDocxFile(file)) {
        // The Word file is kept as the editable copy; the PDF is what the Documents page previews and sends
        let pdf: Blob;
        try {
          pdf = await toPdf(file);
        } catch {
          setSaveError('Could not make a PDF from this Word file. Check that it opens in Word, then try again.');
          setSaving(false);
          return;
        }
        const [pdfData, wordData] = await Promise.all([toBase64(pdf), toBase64(file)]);
        await onSave(buildUploadedDocumentPayload(form, file, pdfData, wordData, pdf.size));
        return;
      }

      const fileData = await toBase64(file);
      let docxData: string | null = null;
      try {
        docxData = await toDocx(file);
      } catch (conversionError) {
        // Busy or rate-limited is temporary, so ask the user to retry instead of saving a PDF without Word
        if ((conversionError as { status?: number })?.status === 429) {
          setSaveError((conversionError as Error).message || 'The Word converter is busy. Please try again in a minute.');
          setSaving(false);
          return;
        }
        // Any other failure must not block saving the PDF itself
      }
      await onSave(buildUploadedDocumentPayload(form, file, fileData, docxData));
    } catch {
      setSaveError('Could not upload this document. Please try again.');
      setSaving(false);
    }
  };

  const field = (key: keyof UploadDocumentForm, label: string, type = 'text', required = false) => (
    <div>
      <label htmlFor={`upload-doc-${key}`} className="block text-sm font-medium text-gray-700 mb-1">
        {label}
        {required && <span className="text-red-600"> *</span>}
      </label>
      <input
        id={`upload-doc-${key}`}
        type={type}
        value={form[key]}
        onChange={setField(key)}
        disabled={saving}
        className={inputClass}
        {...(type === 'number' ? { min: 0, step: '0.01' } : {})}
      />
      {errors[key] && <p className="mt-1 text-xs text-red-600" role="alert">{errors[key]}</p>}
    </div>
  );

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-document-title"
        className="bg-white rounded-2xl p-8 max-w-md w-full shadow-2xl space-y-4"
      >
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center">
            <Upload className="w-6 h-6 text-blue-600" />
          </div>
          <h2 id="upload-document-title" className="text-2xl font-bold text-gray-800">Upload document</h2>
        </div>

        <div>
          <label htmlFor="upload-doc-file" className="block text-sm font-medium text-gray-700 mb-1">
            PDF or Word file<span className="text-red-600"> *</span>
          </label>
          <input
            id="upload-doc-file"
            type="file"
            accept="application/pdf,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx"
            disabled={saving}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-gray-700 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-blue-700"
          />
          {errors.file && <p className="mt-1 text-xs text-red-600" role="alert">{errors.file}</p>}
        </div>

        {field('company', 'Company', 'text', true)}
        {field('clientName', 'Contact name', 'text', true)}
        {field('clientEmail', 'Contact email')}
        {field('totalCost', 'Total ($)', 'number')}

        {saveError && <p className="text-sm text-red-600" role="alert">{saveError}</p>}

        <div className="flex gap-3 pt-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="flex-1 px-4 py-3 border-2 border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors font-medium"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex-1 px-4 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors font-medium"
          >
            {saving ? 'Uploading…' : 'Upload'}
          </button>
        </div>
        {saving && <p className="text-xs text-gray-500 text-center">Preparing the document for Redline. This can take a few seconds.</p>}
      </form>
    </div>
  );
}

export default UploadDocumentDialog;
