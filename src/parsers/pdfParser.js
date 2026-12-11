import { extractPdfTextFallback } from './pdfFallback.js';

let cachedPdfJs = null;

async function loadPdfJs() {
  if (cachedPdfJs) return cachedPdfJs;

  const pdfjsLib = await import('../../lib/pdf.min.mjs');
  if (pdfjsLib?.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../../lib/pdf.worker.min.mjs', import.meta.url).href;
  }
  cachedPdfJs = pdfjsLib;
  return pdfjsLib;
}

function reconstructLinesFromItems(items) {
  const rows = [];
  const Y_TOLERANCE = 3.2;

  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    const str = item.str;
    if (!str && !item.hasEOL) continue;

    const transform = item.transform || [1, 0, 0, 1, 0, 0];
    const x = transform[4] || 0;
    const y = transform[5] || 0;
    const width = item.width || 0;

    let targetRow = rows.find((r) => Math.abs(r.y - y) <= Y_TOLERANCE);
    if (!targetRow) {
      targetRow = { y, chunks: [] };
      rows.push(targetRow);
    }
    targetRow.chunks.push({ x, width, str });
  }

  rows.sort((a, b) => b.y - a.y);

  const lines = [];
  for (const row of rows) {
    row.chunks.sort((a, b) => a.x - b.x);
    let line = '';
    let prevEnd = null;
    for (const chunk of row.chunks) {
      const text = chunk.str;
      if (!text) continue;
      if (prevEnd !== null && chunk.x - prevEnd > 2.5 && !line.endsWith(' ') && !text.startsWith(' ')) {
        line += ' ';
      }
      line += text;
      prevEnd = chunk.x + (chunk.width || text.length * 4);
    }
    const trimmed = line.replace(/\s{2,}/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
  }

  return lines.join('\n');
}

export async function extractPdfText(arrayBuffer) {
  if (typeof location !== 'undefined' && location.protocol === 'file:') {
    const fallbackResult = await extractPdfTextFallback(arrayBuffer);
    return { ...fallbackResult, engine: 'fallback' };
  }

  let timeoutId;
  try {
    const pdfjsLib = await loadPdfJs();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer.slice(0)),
      useSystemFonts: true
    });
    const pdf = await Promise.race([
      loadingTask.promise,
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('PDF.js worker timed out')), 12000);
      })
    ]);
    const pageCount = pdf.numPages || 0;
    const pageTexts = [];

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();
      const pageStr = reconstructLinesFromItems(content.items || []);
      if (pageStr) pageTexts.push(pageStr);
    }

    const text = pageTexts.join('\n\n').trim();
    const isLikelyScanned = pageCount > 0 && text.replace(/\s+/g, '').length < 40;
    return { text, pageCount, isLikelyScanned, engine: 'pdfjs' };
  } catch (err) {
    console.warn('Doc2Form: PDF.js failed, using built-in fallback extractor', err);
    const fallbackResult = await extractPdfTextFallback(arrayBuffer);
    return { ...fallbackResult, engine: 'fallback' };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}
