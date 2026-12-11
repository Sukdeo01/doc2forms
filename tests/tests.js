import { parseQuestionsFromText } from '../src/parsers/questionParser.js';
import { generateQuestionsFromStudyGuide } from '../src/parsers/studyGuideGenerator.js';
import {
  normalizeAIFormOutput,
  buildGeminiCandidateModels,
  isTransientOverloadError,
  resolveEffectiveAIProvider
} from '../src/parsers/aiParser.js';
import { extractDocxText } from '../src/parsers/docxParser.js';
import { extractPdfTextFallback } from '../src/parsers/pdfFallback.js';
import { extractPdfText } from '../src/parsers/pdfParser.js';
import { extractRtf, extractHtml } from '../src/parsers/textFormats.js';
import { buildBatchUpdateRequests, sanitizeSingleLine } from '../src/services/googleForms.js';
import { buildAnswerSheetData, generateAnswerSheetHtml } from '../src/services/answerSheet.js';
import { generateAppsScript } from '../src/services/appsScriptGen.js';
import { parseFirebaseConfigInput } from '../src/services/firebaseAuth.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || 'Mismatch'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZip(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBytes = encoder.encode(name);
    const dataBytes = encoder.encode(content);
    const crc = crc32(dataBytes);

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, dataBytes);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    cdParts.push(cdh);
    offset += lfh.length + dataBytes.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const all = [...localParts, ...cdParts, eocd];
  const total = all.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of all) {
    out.set(part, pos);
    pos += part.length;
  }
  return out.buffer;
}

const tests = [
  {
    name: 'questionParser: parses multi-type quiz, sections, points, and trailing answer key',
    fn: () => {
      const sample = [
        'Science Quiz',
        'Answer all questions.',
        '',
        'Section 1: Basics',
        '1. Capital of France? (2 pts)',
        'A) London',
        'B) Paris',
        'C) Berlin',
        '',
        '2. Select all prime numbers:',
        '[ ] 2',
        '[ ] 3',
        '[ ] 4',
        '',
        '3. Rate this quiz on a scale of 1 to 5 (1 = Poor, 5 = Great)',
        '4. What is your date of birth?',
        '5. Explain photosynthesis in your own words.',
        '6. Short answer: What is H2O?',
        '',
        'Answer Key',
        '1. B (2 pts)',
        '2. 2, 3',
        '6. Water'
      ].join('\n');

      const form = parseQuestionsFromText(sample);
      assertEqual(form.title, 'Science Quiz', 'Title');
      assertEqual(form.isQuiz, true, 'Quiz mode auto-enabled');
      assertEqual(form.items.length, 7, '6 questions + 1 section');
      assertEqual(form.items[0].type, 'PAGE_BREAK', 'Section type');
      assertEqual(form.items[1].type, 'RADIO', 'Q1 type');
      assertEqual(form.items[1].points, 2, 'Q1 points');
      assertEqual(form.items[1].correctAnswers[0], 'Paris', 'Q1 answer');
      assertEqual(form.items[2].type, 'CHECKBOX', 'Q2 checkbox');
      assertEqual(form.items[2].correctAnswers.length, 2, 'Q2 2 answers');
      assertEqual(form.items[3].type, 'SCALE', 'Q3 scale');
      assertEqual(form.items[4].type, 'DATE', 'Q4 date');
      assertEqual(form.items[5].type, 'PARAGRAPH', 'Q5 paragraph');
      assertEqual(form.items[6].type, 'SHORT_TEXT', 'Q6 short text');
      assertEqual(form.items[6].correctAnswers[0], 'Water', 'Q6 answer');
    }
  },
  {
    name: 'docxParser: extracts paragraphs and numbered lists from synthetic DOCX ZIP',
    fn: async () => {
      const numberingXml = `<?xml version="1.0" encoding="UTF-8"?>
        <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:abstractNum w:abstractNumId="10">
            <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl>
          </w:abstractNum>
          <w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num>
        </w:numbering>`;
      const docXml = `<?xml version="1.0" encoding="UTF-8"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>Unit 1 Test</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>What is 2+2?</w:t></w:r></w:p>
          </w:body>
        </w:document>`;
      const zipBuf = buildStoredZip([
        { name: 'word/document.xml', content: docXml },
        { name: 'word/numbering.xml', content: numberingXml }
      ]);
      const text = await extractDocxText(zipBuf);
      assert(text.includes('Unit 1 Test'), 'Contains doc title');
      assert(text.includes('1. What is 2+2?'), 'Reconstructs auto-number prefix');
    }
  },
  {
    name: 'pdfFallback: extracts BT/Tj/TJ text from synthetic PDF stream',
    fn: async () => {
      const pdfStr = `%PDF-1.4
1 0 obj << /Type /Page >> endobj
2 0 obj << /Length 90 >>
stream
BT
/F1 12 Tf
72 720 Td
(1. What is the boiling point of water?) Tj
0 -20 Td
[(A\\) 100C) -250 (B\\) 50C)] TJ
ET
endstream
endobj`;
      const bytes = new TextEncoder().encode(pdfStr).buffer;
      const res = await extractPdfTextFallback(bytes);
      assert(res.text.includes('1. What is the boiling point of water?'), 'Extracted Tj line');
      assert(res.text.includes('A) 100C'), 'Extracted TJ array');
    }
  },
  {
    name: 'textFormats: extracts RTF and HTML cleanly',
    fn: () => {
      const rtf = '{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}1. Sample Question?\\par A) Yes\\par B) No}';
      const rtfOut = extractRtf(rtf);
      assert(rtfOut.includes('1. Sample Question?'), 'RTF question');
      assert(rtfOut.includes('A) Yes'), 'RTF option');

      const html = '<html><body><h1>Survey</h1><ol><li>How are you?</li></ol></body></html>';
      const htmlOut = extractHtml(html);
      assert(htmlOut.includes('## Survey'), 'HTML heading');
      assert(htmlOut.includes('1. How are you?'), 'HTML list item');
    }
  },
  {
    name: 'googleForms.buildBatchUpdateRequests: sanitizes newlines, deduplicates options, validates grading',
    fn: () => {
      assertEqual(sanitizeSingleLine('Line 1\nLine 2\r\n  End'), 'Line 1 Line 2 End', 'Sanitize newlines');
      const { infoAndSettingsRequests, itemRequests } = buildBatchUpdateRequests({
        title: 'My\nForm',
        description: 'Desc line 1\nDesc line 2',
        isQuiz: true,
        items: [
          {
            included: true,
            type: 'RADIO',
            title: 'Pick\none',
            options: ['Red\n1', 'Red 1', 'Blue'],
            correctAnswers: ['Red 1', 'NonExistent'],
            points: 3,
            required: true
          },
          { included: false, type: 'SHORT_TEXT', title: 'Excluded item' },
          { included: true, type: 'SCALE', title: 'Rate', scaleLow: 0, scaleHigh: 99 }
        ]
      });

      assertEqual(infoAndSettingsRequests.length, 2, 'Info + Quiz settings');
      assertEqual(itemRequests.length, 2, 'Excluded item omitted');
      const q1 = itemRequests[0].createItem.item;
      assertEqual(q1.title, 'Pick one', 'Title single-line');
      assertEqual(q1.questionItem.question.choiceQuestion.options.length, 2, 'Options deduplicated');
      assertEqual(q1.questionItem.question.grading.correctAnswers.answers.length, 1, 'Filtered invalid answer');
      const q2 = itemRequests[1].createItem.item;
      assertEqual(q2.questionItem.question.scaleQuestion.high, 10, 'Scale clamped to 10');
    }
  },
  {
    name: 'appsScriptGen: produces valid JS without DocumentApp when createAnswerSheet is false',
    fn: () => {
      const code = generateAppsScript({
        title: 'Quiz "One"\nLine 2',
        description: "Student's info",
        isQuiz: true,
        createAnswerSheet: false,
        items: [
          {
            included: true,
            type: 'RADIO',
            title: 'Pick "A"',
            options: ['Alpha', 'Beta'],
            correctAnswers: ['Alpha'],
            points: 2,
            required: true
          }
        ]
      });
      new Function(code);
      assert(code.includes('function createGoogleForm()'), 'Has entry function');
      assert(code.includes('form.setIsQuiz(true);'), 'Sets quiz mode');
      assert(!code.includes('DocumentApp.create'), 'Omits Answer Sheet doc when disabled');
    }
  },
  {
    name: 'studyGuideGenerator: generates requested counts of MC, Checkbox, T/F, Short & Long Answer with rubrics',
    fn: () => {
      const guide = [
        'Biology Review',
        'Section 1: Cell Energy',
        'Glycolysis: Splits glucose into two pyruvate molecules in the cytoplasm.',
        'Mitochondria: Organelle where the Krebs cycle and electron transport chain occur.',
        'ATP: Primary energy-carrying molecule used by cells.',
        'Fermentation: Anaerobic process that regenerates NAD+ without oxygen.',
        'Oxygen acts as the final electron acceptor in the electron transport chain.'
      ].join('\n');

      const form = generateQuestionsFromStudyGuide(guide, {
        title: 'Bio Guide',
        config: {
          multipleChoice: 2,
          checkbox: 1,
          trueFalse: 1,
          shortAnswer: 1,
          longAnswer: 1,
          gradeLevel: 'High School',
          difficulty: 'Medium'
        },
        createAnswerSheet: true,
        keepStudentFormAnswerFree: true
      });

      assertEqual(form.isQuiz, false, 'Student form stays answer-free when requested');
      assertEqual(form.createAnswerSheet, true, 'Answer sheet enabled');
      assertEqual(form.items.length, 6, 'Generates 2 MC + 1 CB + 1 T/F + 1 SA + 1 LA');
      assert(form.items.every((i) => i.explanation && i.explanation.length > 10), 'All items include teacher explanation/rubric');
    }
  },
  {
    name: 'answerSheet: builds totals, escapes HTML, and includes rubrics',
    fn: () => {
      const model = {
        title: 'Quiz <1>',
        gradeLevel: 'High School',
        difficulty: 'Medium',
        items: [
          { included: true, type: 'PAGE_BREAK', title: 'Part A' },
          {
            included: true,
            type: 'RADIO',
            title: '2 + 2 = ?',
            options: ['3', '4'],
            correctAnswers: ['4'],
            explanation: 'Basic addition.',
            points: 2
          },
          {
            included: true,
            type: 'PARAGRAPH',
            title: 'Explain <why>.',
            explanation: 'Rubric: 5 pts for full explanation.',
            points: 5
          },
          { included: false, type: 'SHORT_TEXT', title: 'Skipped', points: 10 }
        ]
      };

      const data = buildAnswerSheetData(model);
      assertEqual(data.totalQuestions, 2, 'Counts included non-section questions');
      assertEqual(data.totalPoints, 7, 'Sums points of included questions');

      const html = generateAnswerSheetHtml(model);
      assert(html.includes('Quiz &lt;1&gt;'), 'Escapes HTML title');
      assert(html.includes('B) 4'), 'Formats quick-scan letter + option');
      assert(html.includes('Rubric: 5 pts for full explanation.'), 'Includes paragraph rubric');
      assert(!html.includes('Skipped'), 'Excludes unchecked items');
    }
  },
  {
    name: 'appsScriptGen: includes DocumentApp Teacher Answer Sheet when createAnswerSheet is true',
    fn: () => {
      const code = generateAppsScript({
        title: 'Unit 2 Quiz',
        isQuiz: false,
        createAnswerSheet: true,
        items: [
          {
            included: true,
            type: 'RADIO',
            title: 'Pick one',
            options: ['Yes', 'No'],
            correctAnswers: ['Yes'],
            explanation: 'Yes is correct.',
            points: 2
          }
        ]
      });
      new Function(code);
      assert(code.includes('DocumentApp.create("Unit 2 Quiz — Teacher Answer Sheet")'), 'Creates separate answer sheet doc');
    }
  },
  {
    name: 'aiParser.normalizeAIFormOutput: preserves explanation, createAnswerSheet, and answer-free student flag',
    fn: () => {
      const normalized = normalizeAIFormOutput(
        {
          title: 'History Review',
          isQuiz: true,
          items: [
            {
              type: 'PARAGRAPH',
              title: 'Analyze the causes.',
              explanation: 'Model answer covers economic and political causes.',
              points: 5
            }
          ]
        },
        {
          provider: 'gemini',
          createAnswerSheet: true,
          keepStudentFormAnswerFree: true
        }
      );
      assertEqual(normalized.isQuiz, false, 'Student form answer-free override');
      assertEqual(normalized.createAnswerSheet, true, 'Preserves createAnswerSheet');
      assertEqual(normalized.items[0].explanation, 'Model answer covers economic and political causes.', 'Preserves explanation');
    }
  },
  {
    name: 'pdfParser.extractPdfText: keeps caller ArrayBuffer attached after extraction',
    fn: async () => {
      const pdfStr = `%PDF-1.4
1 0 obj << /Type /Page >> endobj
2 0 obj << /Length 48 >>
stream
BT
/F1 12 Tf
72 720 Td
(1. Test PDF question?) Tj
ET
endstream
endobj`;
      const buf = new TextEncoder().encode(pdfStr).buffer;
      const originalLen = buf.byteLength;
      const res = await extractPdfText(buf);
      assertEqual(buf.byteLength, originalLen, 'Caller ArrayBuffer remains attached');
      assertEqual(new Uint8Array(buf).length, originalLen, 'Can construct Uint8Array after extractPdfText');
      assert(res.text.includes('1. Test PDF question?'), 'Extracts PDF text');
    }
  },
  {
    name: 'firebaseAuth.parseFirebaseConfigInput: parses JS snippet and JSON and rejects incomplete config',
    fn: () => {
      const jsSnippet = `
        const firebaseConfig = {
          apiKey: "AIzaSyExampleKey123",
          authDomain: "doc2form.firebaseapp.com",
          projectId: "doc2form",
          appId: "1:999:web:abc123"
        };
      `;
      const parsedJs = parseFirebaseConfigInput(jsSnippet);
      assert(parsedJs !== null, 'Parsed JS snippet');
      assertEqual(parsedJs.projectId, 'doc2form', 'Extracted projectId');
      assertEqual(parsedJs.apiKey, 'AIzaSyExampleKey123', 'Extracted apiKey');

      const parsedJson = parseFirebaseConfigInput('{"apiKey":"k","authDomain":"a","projectId":"p","appId":"id"}');
      assertEqual(parsedJson.appId, 'id', 'Parsed JSON config');

      const invalid = parseFirebaseConfigInput('{"apiKey":"onlyOne"}');
      assertEqual(invalid, null, 'Rejects incomplete config');
    }
  },
  {
    name: 'aiParser.buildGeminiCandidateModels: prioritizes selected model and deduplicates fallback chain',
    fn: () => {
      const list1 = buildGeminiCandidateModels('models/gemini-3.5-flash');
      assertEqual(list1[0], 'gemini-3.5-flash', 'Selected model comes first without models/ prefix');
      assert(list1.includes('gemini-3.5-flash-lite'), 'Includes fallback model');
      assertEqual(new Set(list1).size, list1.length, 'No duplicates in fallback chain');

      const list2 = buildGeminiCandidateModels('gemini-2.5-flash');
      assertEqual(list2[0], 'gemini-3.5-flash-lite', 'Migrates deprecated gemini-2.5-flash');
    }
  },
  {
    name: 'aiParser.isTransientOverloadError: flags 503/429/high demand and ignores 401/400',
    fn: () => {
      assertEqual(isTransientOverloadError(503, 'This model is currently experiencing high demand'), true, 'Detects 503 high demand');
      assertEqual(isTransientOverloadError(429, 'Quota exceeded'), true, 'Detects 429');
      assertEqual(isTransientOverloadError(200, 'model overloaded, please try again'), true, 'Detects overloaded text');
      assertEqual(isTransientOverloadError(401, 'Invalid API key'), false, 'Does not retry invalid API key');
      assertEqual(isTransientOverloadError(400, 'Bad request'), false, 'Does not retry bad request');
    }
  },
  {
    name: 'aiParser.resolveEffectiveAIProvider: supports server AI, Groq, OpenRouter, Gemini, OpenAI',
    fn: () => {
      const serverAI = { available: true, provider: 'gemini', model: 'gemini-3.5-flash-lite' };
      const autoServer = resolveEffectiveAIProvider({ aiProvider: 'none', aiApiKey: '' }, serverAI);
      assertEqual(autoServer.kind, 'server', 'Auto uses server AI when available');

      const groqDirect = resolveEffectiveAIProvider({ aiProvider: 'groq', aiApiKey: 'gsk_123' }, serverAI);
      assertEqual(groqDirect.kind, 'direct', 'Uses direct Groq with personal key');
      assertEqual(groqDirect.provider, 'groq', 'Provider is groq');

      const openRouterDirect = resolveEffectiveAIProvider({ aiProvider: 'openrouter', aiApiKey: 'sk-or-1' }, null);
      assertEqual(openRouterDirect.provider, 'openrouter', 'Provider is openrouter');

      const noneAvailable = resolveEffectiveAIProvider({ aiProvider: 'gemini', aiApiKey: '' }, { available: false });
      assertEqual(noneAvailable, null, 'Returns null when no key and no server AI');
    }
  }
];

async function runAll() {
  const resultsEl = document.getElementById('results');
  const summaryEl = document.getElementById('summary');
  let passed = 0;

  for (const t of tests) {
    const card = document.createElement('div');
    try {
      await t.fn();
      passed++;
      card.className = 'case pass';
      card.textContent = `✅ PASS: ${t.name}`;
    } catch (err) {
      card.className = 'case fail';
      card.textContent = `❌ FAIL: ${t.name}`;
      const pre = document.createElement('pre');
      pre.textContent = err?.stack || err?.message || String(err);
      card.appendChild(pre);
    }
    resultsEl.appendChild(card);
  }

  summaryEl.textContent = `${passed} / ${tests.length} tests passed`;
  summaryEl.className = `summary ${passed === tests.length ? 'pass' : 'fail'}`;
}

runAll();
