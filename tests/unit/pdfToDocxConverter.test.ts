import { describe, it, expect, vi } from 'vitest';
import converterModule from '../../server/pdfToDocxConverter.cjs';

const { createPdfToDocxConverter } = converterModule as any;

const PDF = Buffer.from('%PDF-1.4 sample');
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('word')]);
const silentLogger = { error: vi.fn() };

function make(overrides: Record<string, any> = {}) {
  const axios = {
    post: vi.fn().mockResolvedValue({ data: { endConvert: true, fileUrl: 'https://public.example:8443/cache/f/out.docx?md5=x' } }),
    get: vi.fn().mockResolvedValue({ data: DOCX }),
    ...overrides.axios,
  };
  const jwt = { sign: vi.fn().mockReturnValue('SIGNED') };
  const converter = createPdfToDocxConverter({
    axios,
    jwt,
    callbackBaseUrl: 'http://app:3001/',
    internalUrl: 'http://onlyoffice/',
    publicUrl: 'overridePublicUrl' in overrides ? overrides.overridePublicUrl : 'https://public.example:8443',
    jwtSecret: overrides.jwtSecret ?? '',
    logger: silentLogger,
  });
  return { converter, axios, jwt };
}

describe('pdfToDocxConverter', () => {
  it('returns the Word file OnlyOffice produces', async () => {
    const { converter, axios } = make();
    const docx = await converter.convert(PDF);
    expect(docx.equals(DOCX)).toBe(true);
    const [url, body] = axios.post.mock.calls[0];
    expect(url).toBe('http://onlyoffice/ConvertService.ashx');
    expect(body).toMatchObject({ async: false, filetype: 'pdf', outputtype: 'docx' });
    expect(body.url).toMatch(/^http:\/\/app:3001\/api\/onlyoffice\/convert-source\/[0-9a-f-]{36}$/);
  });

  it('serves the PDF to OnlyOffice during the conversion and drops it afterwards', async () => {
    let token = '';
    let servedDuring: Buffer | null = null;
    const { converter } = make({
      axios: {
        post: vi.fn(async (_url: string, body: any) => {
          token = body.url.split('/').pop();
          servedDuring = converter.getSource(token);
          return { data: { endConvert: true, fileUrl: 'http://x/out.docx' } };
        }),
      },
    });
    await converter.convert(PDF);
    expect(servedDuring).toBe(PDF);
    expect(converter.getSource(token)).toBeNull();
  });

  it('drops the PDF even when the conversion fails', async () => {
    let token = '';
    const { converter } = make({
      axios: {
        post: vi.fn(async (_url: string, body: any) => {
          token = body.url.split('/').pop();
          return { data: { error: -3 } };
        }),
      },
    });
    await expect(converter.convert(PDF)).rejects.toMatchObject({ code: 'CONVERT_FAILED' });
    expect(converter.getSource(token)).toBeNull();
  });

  it('signs the request when a JWT secret is set', async () => {
    const { converter, axios, jwt } = make({ jwtSecret: 'secret' });
    await converter.convert(PDF);
    expect(jwt.sign).toHaveBeenCalledWith(expect.objectContaining({ filetype: 'pdf' }), 'secret', { expiresIn: '5m' });
    const [, body, config] = axios.post.mock.calls[0];
    expect(body.token).toBe('SIGNED');
    expect(config.headers.Authorization).toBe('Bearer SIGNED');
  });

  it('downloads from the internal address first', async () => {
    const { converter, axios } = make();
    await converter.convert(PDF);
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(axios.get.mock.calls[0][0]).toBe('http://onlyoffice/cache/f/out.docx?md5=x');
  });

  it('falls back to the address OnlyOffice reported when the internal one fails', async () => {
    const get = vi.fn().mockRejectedValueOnce(new Error('unreachable')).mockResolvedValueOnce({ data: DOCX });
    const { converter } = make({ axios: { get } });
    await converter.convert(PDF);
    expect(get.mock.calls[1][0]).toBe('https://public.example:8443/cache/f/out.docx?md5=x');
  });

  it('never fetches a result address that is not the configured OnlyOffice host', async () => {
    const get = vi.fn().mockRejectedValue(new Error('unreachable'));
    const { converter } = make({ axios: { get }, overridePublicUrl: 'https://other.example' });
    await expect(converter.convert(PDF)).rejects.toBeDefined();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe('http://onlyoffice/cache/f/out.docx?md5=x');
  });

  it('rejects a result that is not a Word file', async () => {
    const { converter } = make({ axios: { get: vi.fn().mockResolvedValue({ data: Buffer.from('<html>error</html>') }) } });
    await expect(converter.convert(PDF)).rejects.toMatchObject({ code: 'CONVERT_FAILED' });
  });

  it('rejects files that are not PDFs without calling OnlyOffice', async () => {
    const { converter, axios } = make();
    await expect(converter.convert(Buffer.from('PK not a pdf'))).rejects.toMatchObject({ code: 'NOT_PDF' });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('refuses a fourth simultaneous conversion', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const { converter } = make({
      axios: { post: vi.fn(async () => { await gate; return { data: { endConvert: true, fileUrl: 'http://x/o.docx' } }; }) },
    });
    const running = [1, 2, 3].map(() => converter.convert(PDF));
    expect(converter.isBusy()).toBe(true);
    await expect(converter.convert(PDF)).rejects.toMatchObject({ code: 'BUSY' });
    release();
    await Promise.all(running);
    expect(converter.isBusy()).toBe(false);
  });
});
