function makeId() {
  return `q_${Math.random().toString(36).slice(2, 10)}`;
}

function cleanLine(str) {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

function stripBullet(line) {
  return line.replace(/^\s*(?:[-*•◦▪]|\d+[.)])\s+/, '').trim();
}

function isHeadingLine(line) {
  if (!line || line.length > 90) return false;
  if (/^#{1,4}\s+/.test(line)) return true;
  if (/^(?:Section|Part|Chapter|Unit|Module|Topic)\s+[A-Z0-9]+/i.test(line)) return true;
  if (!/[.!?]$/.test(line) && line.split(/\s+/).length <= 7 && /^[A-Z]/.test(line) && !line.includes(':')) {
    return true;
  }
  return false;
}

function extractDocumentConcepts(rawText) {
  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let title = '';
  const headings = [];
  const definitions = []; // { term, def, section }
  const facts = []; // { text, section }
  let currentSection = 'Key Concepts';

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = stripBullet(raw);
    if (!line) continue;

    if (i === 0 && !line.includes('.') && line.length <= 90) {
      title = line.replace(/^#{1,4}\s+/, '').trim();
      continue;
    }

    if (isHeadingLine(raw)) {
      const h = raw.replace(/^#{1,4}\s+/, '').replace(/:$/, '').trim();
      currentSection = h;
      if (!headings.includes(h)) headings.push(h);
      continue;
    }

    // Pattern 1: "Term: definition" or "Term - definition"
    const colonMatch = line.match(/^([A-Za-z0-9][A-Za-z0-9\s/()'-]{1,45}?)\s*(?::|—|–|-)\s+(.{15,})$/);
    if (colonMatch) {
      const term = colonMatch[1].trim();
      const def = colonMatch[2].trim();
      if (term.split(/\s+/).length <= 6 && !/^(?:note|example|tip|summary|important)$/i.test(term)) {
        definitions.push({ term, def, section: currentSection });
      }
    }

    // Pattern 2: "X is defined as Y" / "X refers to Y" / "X is the Y"
    const verbMatch = line.match(/^([A-Z][A-Za-z0-9\s'-]{2,40}?)\s+(?:is defined as|refers to|means|is known as|is a process (?:that|where)|is the)\s+(.{15,}?)[.!?]?$/);
    if (verbMatch) {
      const term = verbMatch[1].trim();
      const def = verbMatch[2].trim();
      if (term.split(/\s+/).length <= 5 && !definitions.some((d) => d.term.toLowerCase() === term.toLowerCase())) {
        definitions.push({ term, def, section: currentSection });
      }
    }

    // Collect informative sentences
    const sentences = line.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 28);
    for (const s of sentences) {
      facts.push({ text: s, section: currentSection });
    }
    if (sentences.length === 0 && line.length >= 28) {
      facts.push({ text: line, section: currentSection });
    }
  }

  return { title, headings, definitions, facts };
}

function analyzeStyleReference(styleReferenceText) {
  const txt = String(styleReferenceText || '');
  if (!txt.trim()) {
    return { preferWhichOfTheFollowing: false, defaultMcPoints: 1, hasSections: false };
  }
  const ptsMatch = txt.match(/[\(\[]\s*(\d+)\s*(?:pts?|points?|marks?)\s*[\)\]]/i);
  return {
    preferWhichOfTheFollowing: /which of the following/i.test(txt),
    defaultMcPoints: ptsMatch ? Math.max(1, Math.min(10, parseInt(ptsMatch[1], 10) || 1)) : 1,
    hasSections: /(?:^|\n)\s*(?:section|part|#{1,3})\s+/i.test(txt)
  };
}

function shuffleDeterministic(arr, seed) {
  const copy = [...arr];
  let s = seed + 1;
  for (let i = copy.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = s % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildFalseStatement(sentence) {
  const swaps = [
    [/\bincreases?\b/i, 'decreases'],
    [/\bdecreases?\b/i, 'increases'],
    [/\brequires?\b/i, 'does not require'],
    [/\bproduces?\b/i, 'consumes instead of producing'],
    [/\balways\b/i, 'never'],
    [/\bprimary\b/i, 'unrelated secondary'],
    [/\bessential\b/i, 'unnecessary'],
    [/\bis\b/, 'is not'],
    [/\bare\b/, 'are not']
  ];
  for (const [re, rep] of swaps) {
    if (re.test(sentence)) {
      return sentence.replace(re, rep);
    }
  }
  return `Contrary to the reading, ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;
}

export function generateQuestionsFromStudyGuide(rawText, options = {}) {
  const {
    title: fallbackTitle = 'Study Guide Assessment',
    config = {},
    styleReferenceText = '',
    defaultQuizMode = 'auto',
    createAnswerSheet = true,
    keepStudentFormAnswerFree = false
  } = options;

  const counts = {
    multipleChoice: Math.max(0, parseInt(config.multipleChoice ?? 5, 10) || 0),
    checkbox: Math.max(0, parseInt(config.checkbox ?? 0, 10) || 0),
    trueFalse: Math.max(0, parseInt(config.trueFalse ?? 0, 10) || 0),
    shortAnswer: Math.max(0, parseInt(config.shortAnswer ?? 2, 10) || 0),
    longAnswer: Math.max(0, parseInt(config.longAnswer ?? 1, 10) || 0)
  };
  const gradeLevel = config.gradeLevel || 'High School';
  const difficulty = config.difficulty || 'Medium';

  const parsed = extractDocumentConcepts(rawText);
  const styleHints = analyzeStyleReference(styleReferenceText);
  const allTerms = parsed.definitions.map((d) => d.term);
  const items = [];

  const getDistractorTerms = (excludeTerm, seed) => {
    const pool = allTerms.filter((t) => t.toLowerCase() !== excludeTerm.toLowerCase());
    const fallbackPool = [
      'Passive diffusion',
      'Thermal equilibrium',
      'Structural adaptation',
      'Secondary catalyst',
      'Baseline hypothesis'
    ];
    const combined = [...new Set([...pool, ...fallbackPool])];
    return shuffleDeterministic(combined, seed).slice(0, 3);
  };

  // 1. Multiple Choice (RADIO)
  for (let i = 0; i < counts.multipleChoice; i++) {
    if (parsed.definitions.length > 0) {
      const defItem = parsed.definitions[i % parsed.definitions.length];
      const distractors = getDistractorTerms(defItem.term, i);
      const opts = shuffleDeterministic([defItem.term, ...distractors], i + 3);
      const shortDef = defItem.def.replace(/[.!?]+$/, '');
      const prompt = styleHints.preferWhichOfTheFollowing
        ? `Which of the following best matches: ${shortDef}?`
        : `Which term is described as: ${shortDef}?`;

      items.push({
        id: makeId(),
        included: true,
        type: 'RADIO',
        title: cleanLine(prompt),
        description: '',
        required: true,
        options: opts,
        correctAnswers: [defItem.term],
        explanation: `Correct answer: ${defItem.term}. From section "${defItem.section}": ${defItem.def}`,
        points: styleHints.defaultMcPoints,
        scaleLow: 1,
        scaleHigh: 5,
        scaleLowLabel: '',
        scaleHighLabel: ''
      });
    } else if (parsed.facts.length > 0) {
      const fact = parsed.facts[i % parsed.facts.length];
      const otherFacts = parsed.facts.filter((f) => f.text !== fact.text);
      const distractors = [
        otherFacts[0] ? buildFalseStatement(otherFacts[0].text) : 'It only occurs when all variables are removed.',
        buildFalseStatement(fact.text),
        'None of the concepts discussed in the reading support this.'
      ].map((s) => cleanLine(s).slice(0, 140));
      const correctOpt = cleanLine(fact.text).slice(0, 140);
      const opts = shuffleDeterministic([correctOpt, ...distractors], i + 5);

      items.push({
        id: makeId(),
        included: true,
        type: 'RADIO',
        title: `Based on "${fact.section}", which statement is accurate?`,
        description: '',
        required: true,
        options: opts,
        correctAnswers: [correctOpt],
        explanation: `Supported by the reading (${fact.section}): "${fact.text}"`,
        points: styleHints.defaultMcPoints,
        scaleLow: 1,
        scaleHigh: 5,
        scaleLowLabel: '',
        scaleHighLabel: ''
      });
    } else {
      items.push({
        id: makeId(),
        included: true,
        type: 'RADIO',
        title: `Question ${i + 1}: Which concept is emphasized in the study guide?`,
        description: '',
        required: true,
        options: ['Main concept from reading', 'Unrelated factor', 'Opposite claim', 'None of the above'],
        correctAnswers: ['Main concept from reading'],
        explanation: 'Review the primary theme of the uploaded document.',
        points: styleHints.defaultMcPoints,
        scaleLow: 1,
        scaleHigh: 5,
        scaleLowLabel: '',
        scaleHighLabel: ''
      });
    }
  }

  // 2. Checkboxes (CHECKBOX)
  for (let i = 0; i < counts.checkbox; i++) {
    const startIdx = i * 2;
    const correctPool = allTerms.length >= 2
      ? [allTerms[startIdx % allTerms.length], allTerms[(startIdx + 1) % allTerms.length]]
      : ['Core mechanism described in the reading', 'Key supporting detail from the guide'];
    const uniqueCorrect = [...new Set(correctPool)];
    const distractors = ['Unrelated external variable', 'Contradictory assumption', 'Outdated misconception']
      .filter((d) => !uniqueCorrect.includes(d))
      .slice(0, 2);
    const opts = shuffleDeterministic([...uniqueCorrect, ...distractors], i + 11);

    items.push({
      id: makeId(),
      included: true,
      type: 'CHECKBOX',
      title: `Select all concepts from the reading that apply to ${parsed.headings[i % Math.max(1, parsed.headings.length)] || 'the main topic'}:`,
      description: 'Check all that apply.',
      required: true,
      options: opts,
      correctAnswers: uniqueCorrect,
      explanation: `Correct selections (${uniqueCorrect.join(', ')}) are explicitly covered in the study guide.`,
      points: 2,
      scaleLow: 1,
      scaleHigh: 5,
      scaleLowLabel: '',
      scaleHighLabel: ''
    });
  }

  // 3. True / False (RADIO)
  for (let i = 0; i < counts.trueFalse; i++) {
    const fact = parsed.facts[(i + counts.multipleChoice) % Math.max(1, parsed.facts.length)];
    const makeTrue = i % 2 === 0;
    const baseSentence = fact ? fact.text : 'The uploaded document outlines key concepts for review.';
    const statement = makeTrue ? baseSentence : buildFalseStatement(baseSentence);

    items.push({
      id: makeId(),
      included: true,
      type: 'RADIO',
      title: cleanLine(`True or False: ${statement}`),
      description: '',
      required: true,
      options: ['True', 'False'],
      correctAnswers: [makeTrue ? 'True' : 'False'],
      explanation: makeTrue
        ? `True — directly stated in "${fact?.section || 'the reading'}": ${baseSentence}`
        : `False — the reading states: "${baseSentence}"`,
      points: 1,
      scaleLow: 1,
      scaleHigh: 5,
      scaleLowLabel: '',
      scaleHighLabel: ''
    });
  }

  // 4. Short Answer (SHORT_TEXT)
  for (let i = 0; i < counts.shortAnswer; i++) {
    if (parsed.definitions.length > 0) {
      const defItem = parsed.definitions[(i + counts.multipleChoice) % parsed.definitions.length];
      items.push({
        id: makeId(),
        included: true,
        type: 'SHORT_TEXT',
        title: cleanLine(`Briefly define "${defItem.term}" or explain its role in ${defItem.section}.`),
        description: '',
        required: true,
        options: [],
        correctAnswers: [defItem.term],
        explanation: `Model Answer: ${defItem.term} — ${defItem.def} (Award full credit for accurate core definition.)`,
        points: 2,
        scaleLow: 1,
        scaleHigh: 5,
        scaleLowLabel: '',
        scaleHighLabel: ''
      });
    } else {
      const fact = parsed.facts[i % Math.max(1, parsed.facts.length)];
      const topic = parsed.headings[i % Math.max(1, parsed.headings.length)] || 'this topic';
      items.push({
        id: makeId(),
        included: true,
        type: 'SHORT_TEXT',
        title: `In 1–2 sentences, identify one key takeaway about ${topic}.`,
        description: '',
        required: true,
        options: [],
        correctAnswers: [],
        explanation: `Model Answer / Criteria: Should accurately reference ${fact ? fact.text : 'a key fact from the reading'}.`,
        points: 2,
        scaleLow: 1,
        scaleHigh: 5,
        scaleLowLabel: '',
        scaleHighLabel: ''
      });
    }
  }

  // 5. Long Answer (PARAGRAPH)
  for (let i = 0; i < counts.longAnswer; i++) {
    const heading = parsed.headings[i % Math.max(1, parsed.headings.length)] || 'the main concepts';
    const relatedFacts = parsed.facts.filter((f) => f.section === heading).slice(0, 2);
    const refSummary = relatedFacts.map((f) => f.text).join(' ') || (parsed.facts[0]?.text || 'Key ideas from the reading.');

    items.push({
      id: makeId(),
      included: true,
      type: 'PARAGRAPH',
      title: cleanLine(`Explain ${heading} in detail, including how the key processes or ideas connect and why they matter.`),
      description: 'Write a complete paragraph using evidence from your study guide.',
      required: true,
      options: [],
      correctAnswers: [],
      explanation: `Rubric (5 pts): 2 pts for accurately explaining ${heading}; 2 pts for citing specific evidence (${refSummary}); 1 pt for clear reasoning and completeness.`,
      points: 5,
      scaleLow: 1,
      scaleHigh: 5,
      scaleLowLabel: '',
      scaleHighLabel: ''
    });
  }

  let isQuiz = defaultQuizMode !== 'off';
  if (keepStudentFormAnswerFree) {
    isQuiz = false;
  }

  const cleanFallback = String(fallbackTitle || 'Study Guide Assessment')
    .replace(/\.(pdf|docx?|txt|md|rtf|html?)$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();

  return {
    title: parsed.title || cleanFallback,
    description: `${gradeLevel} · ${difficulty} difficulty assessment generated from study material.`,
    isQuiz,
    createAnswerSheet: Boolean(createAnswerSheet),
    gradeLevel,
    difficulty,
    sourceName: fallbackTitle,
    parserUsed: 'offline',
    items
  };
}
