declare module 'pdf-parse/lib/pdf-parse.js' {
  interface PdfParseResult {
    text: string;
    numpages: number;
    info: Record<string, unknown>;
  }
  interface PdfPageData {
    getTextContent(options?: { normalizeWhitespace?: boolean; disableCombineTextItems?: boolean }): Promise<{
      items: { str: string; transform: number[] }[];
    }>;
  }
  interface PdfParseOptions {
    /** 逐页渲染：extract.ts 用它把每页文本单独留下来，供「学到哪一页」使用 */
    pagerender?: (pageData: PdfPageData) => Promise<string>;
    max?: number;
    version?: string;
  }
  function pdfParse(data: Buffer, options?: PdfParseOptions): Promise<PdfParseResult>;
  export default pdfParse;
}
