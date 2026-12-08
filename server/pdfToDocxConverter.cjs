const { randomUUID } = require('node:crypto');
const { applyDocxFixups } = require('./docxFixups.cjs');

const SOURCE_TTL_MS = 5 * 60 * 1000;
const CONVERT_TIMEOUT_MS = 120 * 1000;
const MAX_CONCURRENT = 3;
const MAX_DOCX_BYTES = 50 * 1024 * 1024;

class PdfToDocxError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function isPdf(buffer) {
  return !!buffer && buffer.length > 4 && buffer.subarray(0, 4).toString('latin1') === '%PDF';
}

function isZip(buffer) {
  return !!buffer && buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

// OnlyOffice reports the result under its own public address; the internal address is tried first.
// The reported address is only a fallback when it is our own configured OnlyOffice host, so a
// forged result address can never make the server fetch an arbitrary host.
function downloadCandidates(fileUrl, internalUrl, publicUrl) {
  const parsed = new URL(fileUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PdfToDocxError('CONVERT_FAILED', 'OnlyOffice returned an unusable result address');
  }
  const internal = `${String(internalUrl).replace(/\/+$/, '')}${parsed.pathname}${parsed.search}`;
  if (internal === fileUrl) return [fileUrl];
  const trustedPublic = !!publicUrl && hostOf(publicUrl) === parsed.host;
  return trustedPublic ? [internal, fileUrl] : [internal];
}

function createPdfToDocxConverter({ axios, jwt, callbackBaseUrl, internalUrl, publicUrl, jwtSecret, logger = console }) {
  // The PDF is served to OnlyOffice under a one-time unguessable token and dropped right after
  const sources = new Map();
  let active = 0;

  function getSource(token) {
    return sources.get(token) || null;
  }

  // Lets the route refuse before it buffers an upload into memory
  function isBusy() {
    return active >= MAX_CONCURRENT;
  }

  async function requestConversion(token) {
    const body = {
      async: false,
      filetype: 'pdf',
      outputtype: 'docx',
      key: `pdf2docx_${token}`,
      title: 'upload.pdf',
      url: `${String(callbackBaseUrl).replace(/\/+$/, '')}/api/onlyoffice/convert-source/${token}`,
    };
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (jwtSecret) {
      body.token = jwt.sign(body, jwtSecret, { expiresIn: '5m' });
      headers.Authorization = `Bearer ${body.token}`;
    }
    const resp = await axios.post(`${String(internalUrl).replace(/\/+$/, '')}/ConvertService.ashx`, body, {
      headers,
      timeout: CONVERT_TIMEOUT_MS,
    });
    const data = resp && resp.data;
    if (!data || data.error || !data.endConvert || !data.fileUrl) {
      throw new PdfToDocxError('CONVERT_FAILED', `OnlyOffice could not convert the PDF (code ${data && data.error})`);
    }
    return data.fileUrl;
  }

  async function download(fileUrl) {
    let lastError = null;
    for (const url of downloadCandidates(fileUrl, internalUrl, publicUrl)) {
      try {
        const resp = await axios.get(url, {
          responseType: 'arraybuffer',
          timeout: 60000,
          maxRedirects: 0,
          maxContentLength: MAX_DOCX_BYTES,
        });
        const docx = Buffer.from(resp.data);
        if (!isZip(docx)) throw new PdfToDocxError('CONVERT_FAILED', 'OnlyOffice returned an invalid Word file');
        return docx;
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError;
  }

  // A cleanup problem must never cost the user their Word copy, so the untouched file is the fallback
  function tidy(docx) {
    try {
      return applyDocxFixups(docx);
    } catch (e) {
      logger.error(`Word cleanup skipped: ${e && e.message}`);
      return docx;
    }
  }

  async function convert(pdfBuffer) {
    if (!isPdf(pdfBuffer)) throw new PdfToDocxError('NOT_PDF', 'The file is not a PDF');
    if (isBusy()) throw new PdfToDocxError('BUSY', 'Too many conversions are running');

    active += 1;
    const token = randomUUID();
    sources.set(token, pdfBuffer);
    const expiry = setTimeout(() => sources.delete(token), SOURCE_TTL_MS);
    if (expiry.unref) expiry.unref();

    try {
      const fileUrl = await requestConversion(token);
      return tidy(await download(fileUrl));
    } catch (e) {
      logger.error(`PDF to Word conversion failed: ${e && e.message}`);
      throw e instanceof PdfToDocxError ? e : new PdfToDocxError('CONVERT_FAILED', 'Could not convert the PDF');
    } finally {
      clearTimeout(expiry);
      sources.delete(token);
      active -= 1;
    }
  }

  return { convert, getSource, isBusy };
}

module.exports = { createPdfToDocxConverter, PdfToDocxError, isPdf, MAX_CONCURRENT };
