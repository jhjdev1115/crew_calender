import { t } from "./i18n";
// legacy 빌드를 쓴다. 기본 빌드는 Promise.withResolvers·URL.parse·Promise.try를 그대로 불러서 iOS 18.2 미만에서 PDF를 못 읽는다.
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import {
  analyzeRosterTokens,
  type LocalRosterAnalysis,
  type PdfToken,
} from "./roster-token-parser";

export type { LocalRosterAnalysis } from "./roster-token-parser";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

function wipeBytes(bytes: Uint8Array) {
  try {
    // PDF.js transfers this buffer to its worker and may detach it. Detached
    // typed arrays are already unavailable to this page and cannot be filled.
    if (bytes.byteLength > 0 && bytes.buffer.byteLength > 0) bytes.fill(0);
  } catch {
    // Treat an already-detached buffer as successfully released.
  }
}

export async function analyzeRosterPdfLocally(file: File): Promise<LocalRosterAnalysis> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (new TextDecoder("latin1").decode(bytes.slice(0, 5)) !== "%PDF-") {
    wipeBytes(bytes);
    throw new Error(t("올바른 PDF 파일인지 확인해주세요."));
  }

  const task = getDocument({ data: bytes, isEvalSupported: false });
  const tokens: PdfToken[] = [];
  try {
    const document = await task.promise;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      for (const raw of content.items) {
        if (!("str" in raw) || !raw.str.trim()) continue;
        tokens.push({
          page: pageNumber,
          text: raw.str,
          x: raw.transform[4],
          y: raw.transform[5],
          width: raw.width,
        });
      }
      page.cleanup();
    }
    return analyzeRosterTokens(tokens);
  } finally {
    tokens.length = 0;
    try {
      await task.destroy();
    } finally {
      wipeBytes(bytes);
    }
  }
}
