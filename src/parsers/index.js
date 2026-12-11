import { extractDocxText } from './docxParser.js';
import { extractLegacyDocText } from './docParser.js';
import { extractPdfText } from './pdfParser.js';
import { extractTxtOrMd, extractRtf, extractHtml } from './textFormats.js';
import { parseQuestionsFromText } from './questionParser.js';
import { parseWithAI, generateAssessmentWithAI, resolveEffectiveAIProvider } from './aiParser.js';
import { generateQuestionsFromStudyGuide } from './studyGuideGenerator.js';
import { downloadDriveFile, uploadAndConvertToGoogleDoc } from '../services/googleDrive.js';

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function getExt(name = '') {
  const m = String(name).toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function isImageFile(ext, mimeType = '') {
  return mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext);
}

function resolveImageMime(ext, mimeType = '') {
  if (mimeType && mimeType.startsWith('image/')) return mimeType;
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

export async function extractTextFromBuffer(arrayBuffer, { fileName = '', mimeType = '' } = {}) {
  const ext = getExt(fileName);

  if (ext === 'pdf' || mimeType === 'application/pdf') {
    const res = await extractPdfText(arrayBuffer);
    return {
      text: res.text,
      isLikelyScanned: res.isLikelyScanned,
      pageCount: res.pageCount,
      kind: 'pdf'
    };
  }

  if (
    ext === 'docx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const text = await extractDocxText(arrayBuffer);
    return { text, isLikelyScanned: false, kind: 'docx' };
  }

  if (ext === 'doc' || mimeType === 'application/msword') {
    const text = await extractLegacyDocText(arrayBuffer);
    return { text, isLikelyScanned: false, kind: 'doc' };
  }

  const decoded = new TextDecoder('utf-8').decode(arrayBuffer);

  if (ext === 'rtf' || mimeType === 'application/rtf' || mimeType === 'text/rtf' || decoded.startsWith('{\\rtf')) {
    return { text: extractRtf(decoded), isLikelyScanned: false, kind: 'rtf' };
  }

  if (ext === 'html' || ext === 'htm' || mimeType === 'text/html') {
    return { text: extractHtml(decoded), isLikelyScanned: false, kind: 'html' };
  }

  return { text: extractTxtOrMd(decoded), isLikelyScanned: false, kind: 'text' };
}

export async function extractReferenceText(fileOrDriveMeta) {
  if (!fileOrDriveMeta) return null;

  if (typeof fileOrDriveMeta.arrayBuffer === 'function') {
    const buf = await fileOrDriveMeta.arrayBuffer();
    const extracted = await extractTextFromBuffer(buf, {
      fileName: fileOrDriveMeta.name,
      mimeType: fileOrDriveMeta.type
    });
    return {
      name: fileOrDriveMeta.name,
      text: extracted.text
    };
  }

  const downloaded = await downloadDriveFile(fileOrDriveMeta);
  const extracted = await extractTextFromBuffer(downloaded.arrayBuffer, {
    fileName: downloaded.name,
    mimeType: downloaded.mimeType
  });
  return {
    name: downloaded.name,
    text: extracted.text
  };
}

export async function parseBufferWithMode(
  arrayBuffer,
  {
    fileName = 'Document',
    mimeType = '',
    mode = 'offline',
    taskMode = 'extract',
    generatorConfig = {},
    styleReference = null,
    createAnswerSheet = false,
    keepStudentFormAnswerFree = false,
    settings = {},
    serverAI = null,
    onStatus = null
  } = {}
) {
  const ext = getExt(fileName);
  const resolvedAI = mode === 'ai' ? resolveEffectiveAIProvider(settings, serverAI) : null;
  const useAI = Boolean(resolvedAI);
  const styleReferenceText = styleReference?.text || '';
  const styleReferenceName = styleReference?.name || '';

  if (isImageFile(ext, mimeType)) {
    if (!useAI) {
      throw new Error(
        'Images (PNG/JPG) require AI mode. Configure Cloudflare Server AI or enter a Gemini/OpenAI API key in Settings.'
      );
    }
    if (resolvedAI.provider === 'groq' || resolvedAI.provider === 'openrouter') {
      throw new Error(`${resolvedAI.provider} mode supports text/PDFs/DOCX; switch to Gemini or OpenAI in Settings for image uploads.`);
    }
    const commonArgs = {
      text: '',
      fileBase64: arrayBufferToBase64(arrayBuffer),
      mimeType: resolveImageMime(ext, mimeType),
      fileName,
      styleReferenceText,
      styleReferenceName,
      createAnswerSheet,
      keepStudentFormAnswerFree,
      settings,
      serverAI,
      onStatus
    };
    const form = taskMode === 'generate'
      ? await generateAssessmentWithAI({ ...commonArgs, config: generatorConfig })
      : await parseWithAI(commonArgs);
    return { form, rawText: '', warnings: [] };
  }

  const extracted = await extractTextFromBuffer(arrayBuffer.slice(0), { fileName, mimeType });
  const warnings = [];

  if (useAI) {
    const isPdf = extracted.kind === 'pdf';
    if (isPdf && resolvedAI.provider === 'gemini') {
      const commonArgs = {
        text: extracted.text,
        fileBase64: arrayBufferToBase64(arrayBuffer),
        mimeType: 'application/pdf',
        fileName,
        styleReferenceText,
        styleReferenceName,
        createAnswerSheet,
        keepStudentFormAnswerFree,
        settings,
        serverAI,
        onStatus
      };
      const form = taskMode === 'generate'
        ? await generateAssessmentWithAI({ ...commonArgs, config: generatorConfig })
        : await parseWithAI(commonArgs);
      return { form, rawText: extracted.text, warnings };
    }

    if (extracted.isLikelyScanned) {
      throw new Error(
        'This PDF appears to be a scanned image without selectable text. Use Gemini AI (Cloudflare or personal key) to process scanned PDFs.'
      );
    }

    const commonArgs = {
      text: extracted.text,
      fileName,
      styleReferenceText,
      styleReferenceName,
      createAnswerSheet,
      keepStudentFormAnswerFree,
      settings,
      serverAI,
      onStatus
    };
    const form = taskMode === 'generate'
      ? await generateAssessmentWithAI({ ...commonArgs, config: generatorConfig })
      : await parseWithAI(commonArgs);
    return { form, rawText: extracted.text, warnings };
  }

  if (extracted.isLikelyScanned) {
    warnings.push(
      'This PDF looks like a scanned image (very little selectable text). Switch Engine to AI Mode (with Gemini) to read scanned PDFs.'
    );
  }

  if (taskMode === 'generate') {
    const form = generateQuestionsFromStudyGuide(extracted.text, {
      title: fileName,
      config: generatorConfig,
      styleReferenceText,
      defaultQuizMode: settings?.defaultQuizMode || 'auto',
      createAnswerSheet,
      keepStudentFormAnswerFree
    });
    if (!extracted.text.trim()) {
      warnings.push('Little or no readable text was found in this document.');
    }
    return { form, rawText: extracted.text, warnings };
  }

  const form = parseQuestionsFromText(extracted.text, {
    fallbackTitle: fileName,
    defaultQuizMode: keepStudentFormAnswerFree ? 'off' : (settings?.defaultQuizMode || 'auto')
  });
  form.createAnswerSheet = Boolean(createAnswerSheet);

  if (form.items.length === 0 && !extracted.isLikelyScanned) {
    warnings.push(
      'No numbered questions were detected automatically. If this is a study guide or reading, switch to "Generate from Study Guide" or try AI Mode.'
    );
  }

  return { form, rawText: extracted.text, warnings };
}

export async function parseLocalFile(file, options = {}) {
  const { useDriveForDoc = false, ...rest } = options;
  const ext = getExt(file.name);
  if (useDriveForDoc && (ext === 'doc' || ext === 'docx' || ext === 'rtf')) {
    const converted = await uploadAndConvertToGoogleDoc(file, { keepInDrive: false });
    return parseBufferWithMode(converted.arrayBuffer, {
      fileName: converted.name,
      mimeType: converted.mimeType,
      ...rest
    });
  }

  const arrayBuffer = await file.arrayBuffer();
  return parseBufferWithMode(arrayBuffer, {
    fileName: file.name,
    mimeType: file.type,
    ...rest
  });
}

export async function parseDriveFile(fileMeta, options = {}) {
  const downloaded = await downloadDriveFile(fileMeta);
  return parseBufferWithMode(downloaded.arrayBuffer, {
    fileName: downloaded.name,
    mimeType: downloaded.mimeType,
    ...options
  });
}

export async function parseRawText(
  text,
  {
    title = 'Pasted Document',
    mode = 'offline',
    taskMode = 'extract',
    generatorConfig = {},
    styleReference = null,
    createAnswerSheet = false,
    keepStudentFormAnswerFree = false,
    settings = {},
    serverAI = null,
    onStatus = null
  } = {}
) {
  const useAI = mode === 'ai' && Boolean(resolveEffectiveAIProvider(settings, serverAI));
  const styleReferenceText = styleReference?.text || '';
  const styleReferenceName = styleReference?.name || '';
  const warnings = [];

  if (useAI) {
    const commonArgs = {
      text,
      fileName: title,
      styleReferenceText,
      styleReferenceName,
      createAnswerSheet,
      keepStudentFormAnswerFree,
      settings,
      serverAI,
      onStatus
    };
    const form = taskMode === 'generate'
      ? await generateAssessmentWithAI({ ...commonArgs, config: generatorConfig })
      : await parseWithAI(commonArgs);
    return { form, rawText: text, warnings };
  }

  if (taskMode === 'generate') {
    const form = generateQuestionsFromStudyGuide(text, {
      title,
      config: generatorConfig,
      styleReferenceText,
      defaultQuizMode: settings?.defaultQuizMode || 'auto',
      createAnswerSheet,
      keepStudentFormAnswerFree
    });
    return { form, rawText: text, warnings };
  }

  const form = parseQuestionsFromText(text, {
    fallbackTitle: title,
    defaultQuizMode: keepStudentFormAnswerFree ? 'off' : (settings?.defaultQuizMode || 'auto')
  });
  form.createAnswerSheet = Boolean(createAnswerSheet);

  if (form.items.length === 0) {
    warnings.push('No questions were detected automatically. If this is a study guide, try "Generate from Study Guide" or add items manually.');
  }
  return { form, rawText: text, warnings };
}
