function createId() {
  return `q_${Math.random().toString(36).slice(2, 10)}`;
}

const SECTION_RE = /^\s*(?:#{1,3}\s+(.+)|(?:Section|Part)\s+[A-Z0-9]+\s*[:\-–.]\s*(.+))$/i;
const BRACKET_SECTION_RE = /^\s*\[([A-Za-z][^\]]{2,60})\]\s*$/;
const ANSWER_KEY_HEADER_RE = /^\s*(?:#{1,3}\s*)?(?:Answer\s+Key|Answer\s+Sheet|Correct\s+Answers|Solutions)\s*:?\s*$/i;
const EXPLICIT_Q_RE = /^\s*(?:(?:Question|Problem|Q)\s*(\d+)\s*[.):\-]\s*(.+)|(\d{1,3})\s*[.)]\s+(.+))$/i;
const LETTER_OPT_RE = /^\s*(\*?)\s*(?:\(([A-Ha-h])\)|([A-Ha-h])[.)])\s+(.+)$/;
const CHECK_OPT_RE = /^\s*(\[ ?([xX✓✔ ]) ?\]|([☐☑☒]))\s+(.+)$/;
const BULLET_OPT_RE = /^\s*[○●•◦▪▫-]\s+(.+)$/;
const ANSWER_LINE_RE = /^\s*(?:Correct\s+Answers?|Answers?|Ans|Key)\s*[:\-]\s*(.+)$/i;
const POINTS_TAG_RE = /[\(\[]\s*(\d+)\s*(?:pts?|points?|marks?)\s*[\)\]]/i;
const REQUIRED_TAG_RE = /\s*(?:\(required\)|\[required\])\s*$/i;
const SCALE_HINT_RE = /\b(?:on a scale (?:of|from)|scale\s*(?:of|from)?|rate\s*(?:from)?)\s*(0|1)\s*(?:to|-|–)\s*(\d{1,2})\b/i;
const SCALE_PAREN_RE = /[\(\[]\s*(0|1)\s*(?:-|to|–)\s*(\d{1,2})\s*[\)\]]/i;
const SCALE_LABELS_RE = /\b(?:0|1)\s*[=:]\s*([^,;)\]]+)[,;]\s*(?:\d{1,2})\s*[=:]\s*([^)\]]+)/i;
const CHECKBOX_CUE_RE = /\b(?:select all(?: that apply)?|check all(?: that apply)?|choose all(?: that apply)?|mark all|all that apply|multiple answers?)\b/i;
const DROPDOWN_CUE_RE = /\b(?:drop[\s-]?down|select from (?:the )?list)\b/i;
const DATE_CUE_RE = /\b(?:date of birth|birth\s*date|enter (?:the )?date|select (?:a )?date|mm\/dd\/yyyy|yyyy-mm-dd)\b|^date\s*[:?]?\s*$/i;
const TIME_CUE_RE = /\b(?:what time|enter (?:the )?time|select (?:a )?time|hh:mm)\b|^time\s*[:?]?\s*$/i;
const PARAGRAPH_CUE_RE = /\b(?:explain|describe|elaborate|essay|in your own words|summarize|paragraph|long answer|discuss|justify|why do you|how would you)\b/i;

function splitInlineOptions(line) {
  // Detect lines like "A) Yes  B) No  C) Maybe" or "(A) Red (B) Blue"
  const markerRe = /(?:^|\s)(\*?(?:\([A-Ha-h]\)|[A-Ha-h][.)]))\s+/g;
  const matches = [...line.matchAll(markerRe)];
  if (matches.length < 2) return null;

  const results = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : line.length;
    const text = line.slice(start, end).trim();
    const isStarred = matches[i][1].startsWith('*');
    const letterMatch = matches[i][1].match(/[A-Ha-h]/);
    if (text && letterMatch) {
      results.push({
        letter: letterMatch[0].toUpperCase(),
        text,
        isStarred
      });
    }
  }
  return results.length >= 2 ? results : null;
}

function cleanOptionAndDetectCorrect(rawText, initialCorrect = false) {
  let text = rawText.trim();
  let isCorrect = initialCorrect;

  if (text.startsWith('*')) {
    isCorrect = true;
    text = text.slice(1).trim();
  }
  if (/\s*\*$/.test(text)) {
    isCorrect = true;
    text = text.replace(/\s*\*$/, '').trim();
  }
  if (/\s*[\(\[]\s*(?:correct|answer)\s*[\)\]]\s*$/i.test(text)) {
    isCorrect = true;
    text = text.replace(/\s*[\(\[]\s*(?:correct|answer)\s*[\)\]]\s*$/i, '').trim();
  }
  if (/[✓✔]\s*$/.test(text)) {
    isCorrect = true;
    text = text.replace(/[✓✔]\s*$/, '').trim();
  }

  return { text, isCorrect };
}

function resolveAnswerTokens(answerExpr, options, letterMap) {
  const parts = String(answerExpr || '')
    .split(/\s*(?:,|;|\/|\band\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);

  const resolved = [];
  for (const part of parts) {
    const cleanLetter = part.replace(/^[(\[]|[.)\]]$/g, '').trim().toUpperCase();
    if (/^[A-H]$/.test(cleanLetter) && letterMap.has(cleanLetter)) {
      resolved.push(letterMap.get(cleanLetter));
      continue;
    }
    if (/^[A-H]$/.test(cleanLetter) && options.length > 0) {
      const idx = cleanLetter.charCodeAt(0) - 65;
      if (options[idx]) {
        resolved.push(options[idx]);
        continue;
      }
    }
    const exactMatch = options.find((opt) => opt.toLowerCase() === part.toLowerCase());
    if (exactMatch) {
      resolved.push(exactMatch);
    } else if (options.length === 0) {
      resolved.push(part);
    }
  }
  return [...new Set(resolved)];
}

function extractPointsAndRequired(rawTitle) {
  let title = rawTitle.trim();
  let points = 1;
  let hasExplicitPoints = false;
  let required = false;

  const ptsMatch = title.match(POINTS_TAG_RE);
  if (ptsMatch) {
    points = Math.max(0, parseInt(ptsMatch[1], 10) || 1);
    hasExplicitPoints = true;
    title = title.replace(POINTS_TAG_RE, '').trim();
  }

  if (REQUIRED_TAG_RE.test(title)) {
    required = true;
    title = title.replace(REQUIRED_TAG_RE, '').trim();
  } else if (/\S\s*\*$/.test(title) && !title.endsWith('**')) {
    required = true;
    title = title.replace(/\s*\*$/, '').trim();
  }

  // Strip trailing answer blank underscores like "Name: ________"
  title = title.replace(/[:\s]*_{3,}\s*$/, '').trim();

  return { title, points, hasExplicitPoints, required };
}

function finalizeQuestion(q) {
  const { title, points, hasExplicitPoints, required } = extractPointsAndRequired(q.rawTitle);
  const options = q.options.map((o) => o.text).filter(Boolean);
  let correctAnswers = [];

  for (const opt of q.options) {
    if (opt.isCorrect) correctAnswers.push(opt.text);
  }
  if (q.pendingAnswerExpr) {
    const resolved = resolveAnswerTokens(q.pendingAnswerExpr, options, q.letterMap);
    correctAnswers.push(...resolved);
  }
  correctAnswers = [...new Set(correctAnswers.filter(Boolean))];

  let type = q.forcedType || 'SHORT_TEXT';
  let scaleLow = 1;
  let scaleHigh = 5;
  let scaleLowLabel = '';
  let scaleHighLabel = '';

  const scaleMatch = title.match(SCALE_HINT_RE) || title.match(SCALE_PAREN_RE);
  if (scaleMatch && options.length === 0) {
    type = 'SCALE';
    scaleLow = Number(scaleMatch[1]) === 0 ? 0 : 1;
    scaleHigh = Math.max(scaleLow + 1, Math.min(10, parseInt(scaleMatch[2], 10) || 5));
    const labelsMatch = title.match(SCALE_LABELS_RE);
    if (labelsMatch) {
      scaleLowLabel = labelsMatch[1].trim();
      scaleHighLabel = labelsMatch[2].trim();
    }
  } else if (options.length > 0) {
    if (q.hasCheckboxSyntax || CHECKBOX_CUE_RE.test(title) || correctAnswers.length > 1) {
      type = 'CHECKBOX';
    } else if (DROPDOWN_CUE_RE.test(title)) {
      type = 'DROP_DOWN';
    } else {
      type = 'RADIO';
    }
  } else if (DATE_CUE_RE.test(title)) {
    type = 'DATE';
  } else if (TIME_CUE_RE.test(title)) {
    type = 'TIME';
  } else if (PARAGRAPH_CUE_RE.test(title)) {
    type = 'PARAGRAPH';
  } else {
    type = 'SHORT_TEXT';
  }

  return {
    id: createId(),
    included: true,
    type,
    title: title || 'Untitled Question',
    description: q.description.join('\n').trim(),
    required,
    options,
    correctAnswers,
    points,
    hasExplicitPoints,
    scaleLow,
    scaleHigh,
    scaleLowLabel,
    scaleHighLabel,
    _sourceNumber: q.sourceNumber || null,
    _letterMap: q.letterMap
  };
}

export function parseQuestionsFromText(rawText, { fallbackTitle = 'Converted Form', defaultQuizMode = 'auto' } = {}) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  let formTitle = '';
  const introLines = [];
  const rawItems = [];
  const answerKeyEntries = [];

  let currentQ = null;
  let inAnswerKey = false;
  let startedBody = false;

  const flushQuestion = () => {
    if (!currentQ) return;
    rawItems.push(finalizeQuestion(currentQ));
    currentQ = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (!line) {
      if (currentQ && currentQ.options.length === 0 && currentQ.rawTitle) {
        // Keep separation awareness
      }
      continue;
    }

    if (ANSWER_KEY_HEADER_RE.test(line)) {
      flushQuestion();
      inAnswerKey = true;
      startedBody = true;
      continue;
    }

    if (inAnswerKey) {
      const keyMatch = line.match(/^\s*(?:Q?\s*(\d+)\s*[.):\-]\s*|-\s*)(.+)$/i);
      if (keyMatch) {
        answerKeyEntries.push({
          number: keyMatch[1] ? parseInt(keyMatch[1], 10) : null,
          expr: keyMatch[2].trim()
        });
      }
      continue;
    }

    // Answer line attached to current question
    if (currentQ) {
      const ansMatch = line.match(ANSWER_LINE_RE);
      if (ansMatch) {
        const ptsMatch = ansMatch[1].match(POINTS_TAG_RE);
        if (ptsMatch) {
          currentQ.rawTitle += ` (${ptsMatch[1]} pts)`;
        }
        const cleanedExpr = ansMatch[1].replace(POINTS_TAG_RE, '').trim();
        currentQ.pendingAnswerExpr = currentQ.pendingAnswerExpr
          ? `${currentQ.pendingAnswerExpr}, ${cleanedExpr}`
          : cleanedExpr;
        continue;
      }
    }

    // Explicit numbered / Q-labeled question
    const qMatch = line.match(EXPLICIT_Q_RE);
    if (qMatch) {
      startedBody = true;
      flushQuestion();
      const qNum = parseInt(qMatch[1] || qMatch[3], 10);
      const qText = (qMatch[2] || qMatch[4] || '').trim();
      currentQ = {
        sourceNumber: Number.isFinite(qNum) ? qNum : null,
        rawTitle: qText,
        description: [],
        options: [],
        letterMap: new Map(),
        hasCheckboxSyntax: false,
        pendingAnswerExpr: ''
      };
      continue;
    }

    // Section headers (only if not a numbered question)
    const secMatch = line.match(SECTION_RE) || line.match(BRACKET_SECTION_RE);
    if (secMatch && !/^\[ ?[xX✓✔ ] ?\]/.test(line) && !POINTS_TAG_RE.test(line)) {
      const secTitle = (secMatch[1] || secMatch[2] || '').trim();
      if (!startedBody && !formTitle && line.startsWith('#')) {
        formTitle = secTitle;
        continue;
      }
      if (secTitle && !secTitle.endsWith('?')) {
        startedBody = true;
        flushQuestion();
        rawItems.push({
          id: createId(),
          included: true,
          type: 'PAGE_BREAK',
          title: secTitle,
          description: '',
          required: false,
          options: [],
          correctAnswers: [],
          points: 0,
          scaleLow: 1,
          scaleHigh: 5,
          scaleLowLabel: '',
          scaleHighLabel: ''
        });
        continue;
      }
    }

    // Options for current question
    if (currentQ) {
      const inlineOpts = splitInlineOptions(line);
      if (inlineOpts) {
        for (const opt of inlineOpts) {
          const cleaned = cleanOptionAndDetectCorrect(opt.text, opt.isStarred);
          currentQ.options.push(cleaned);
          currentQ.letterMap.set(opt.letter, cleaned.text);
        }
        continue;
      }

      const letterMatch = line.match(LETTER_OPT_RE);
      if (letterMatch) {
        const letter = (letterMatch[2] || letterMatch[3]).toUpperCase();
        const isStar = letterMatch[1] === '*';
        const cleaned = cleanOptionAndDetectCorrect(letterMatch[4], isStar);
        currentQ.options.push(cleaned);
        currentQ.letterMap.set(letter, cleaned.text);
        continue;
      }

      const checkMatch = line.match(CHECK_OPT_RE);
      if (checkMatch) {
        currentQ.hasCheckboxSyntax = true;
        const checkedChar = checkMatch[2] || checkMatch[3] || '';
        const isChecked = /[xX✓✔☑☒]/.test(checkedChar);
        const cleaned = cleanOptionAndDetectCorrect(checkMatch[4], isChecked);
        currentQ.options.push(cleaned);
        continue;
      }

      const bulletMatch = line.match(BULLET_OPT_RE);
      if (bulletMatch) {
        const cleaned = cleanOptionAndDetectCorrect(bulletMatch[1], false);
        currentQ.options.push(cleaned);
        continue;
      }

      if (/^(?:True\s*\/\s*False|T\s*\/\s*F)\s*[:.-]?\s*$/i.test(line)) {
        currentQ.options.push({ text: 'True', isCorrect: false }, { text: 'False', isCorrect: false });
        continue;
      }

      // If current question already has options and this new line ends with '?' -> new question!
      if (currentQ.options.length > 0 && line.endsWith('?')) {
        flushQuestion();
        currentQ = {
          sourceNumber: null,
          rawTitle: line,
          description: [],
          options: [],
          letterMap: new Map(),
          hasCheckboxSyntax: false,
          pendingAnswerExpr: ''
        };
        continue;
      }

      // Line separated by blank line after an open question that ends with '?'
      const prevBlank = i > 0 && !lines[i - 1].trim();
      if (prevBlank && line.endsWith('?')) {
        flushQuestion();
        currentQ = {
          sourceNumber: null,
          rawTitle: line,
          description: [],
          options: [],
          letterMap: new Map(),
          hasCheckboxSyntax: false,
          pendingAnswerExpr: ''
        };
        continue;
      }

      // Otherwise treat as continuation of question description or prompt
      if (currentQ.options.length === 0 && !prevBlank) {
        currentQ.rawTitle += ` ${line}`;
      } else {
        currentQ.description.push(line);
      }
      continue;
    }

    // No current question yet: check if standalone question ending with '?'
    if (line.endsWith('?') && line.length >= 4) {
      startedBody = true;
      currentQ = {
        sourceNumber: null,
        rawTitle: line,
        description: [],
        options: [],
        letterMap: new Map(),
        hasCheckboxSyntax: false,
        pendingAnswerExpr: ''
      };
      continue;
    }

    // Header title or intro description before questions begin
    if (!startedBody) {
      if (!formTitle) {
        formTitle = line.replace(/^title\s*:\s*/i, '').trim();
      } else if (introLines.length < 4) {
        introLines.push(line.replace(/^(?:description|instructions?)\s*:\s*/i, '').trim());
      }
    }
  }

  flushQuestion();

  // Apply trailing Answer Key section entries
  const questionsOnly = rawItems.filter((item) => item.type !== 'PAGE_BREAK');
  answerKeyEntries.forEach((entry, idx) => {
    let target = null;
    if (entry.number !== null) {
      target = questionsOnly.find((q) => q._sourceNumber === entry.number) || questionsOnly[entry.number - 1];
    } else {
      target = questionsOnly[idx];
    }
    if (!target) return;

    const ptsMatch = entry.expr.match(POINTS_TAG_RE);
    if (ptsMatch) {
      target.points = Math.max(0, parseInt(ptsMatch[1], 10) || 1);
      target.hasExplicitPoints = true;
    }
    const cleanedExpr = entry.expr.replace(POINTS_TAG_RE, '').trim();
    const resolved = resolveAnswerTokens(cleanedExpr, target.options, target._letterMap || new Map());
    if (resolved.length > 0) {
      target.correctAnswers = [...new Set([...target.correctAnswers, ...resolved])];
      if (target.type === 'RADIO' && target.correctAnswers.length > 1) {
        target.type = 'CHECKBOX';
      }
    }
  });

  // Clean internal helper fields
  let hasAnyAnswerKey = false;
  const cleanedItems = rawItems.map((item) => {
    if (item.correctAnswers?.length > 0 || item.hasExplicitPoints) {
      hasAnyAnswerKey = true;
    }
    const { _sourceNumber, _letterMap, hasExplicitPoints, ...rest } = item;
    return {
      explanation: '',
      ...rest
    };
  });

  let isQuiz = false;
  if (defaultQuizMode === 'on') isQuiz = true;
  else if (defaultQuizMode === 'off') isQuiz = false;
  else isQuiz = hasAnyAnswerKey;

  const cleanFallbackTitle = fallbackTitle
    .replace(/\.(pdf|docx?|txt|md|rtf|html?)$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();

  return {
    title: formTitle || cleanFallbackTitle || 'Converted Form',
    description: introLines.join('\n').trim(),
    isQuiz,
    createAnswerSheet: false,
    gradeLevel: '',
    difficulty: '',
    sourceName: fallbackTitle,
    parserUsed: 'offline',
    items: cleanedItems
  };
}
