import { uploadFileToDrive } from './googleDrive.js';

const TYPE_LABELS = {
  SHORT_TEXT: 'Short Answer',
  PARAGRAPH: 'Long Answer',
  RADIO: 'Multiple Choice',
  CHECKBOX: 'Checkboxes',
  DROP_DOWN: 'Dropdown',
  SCALE: 'Linear Scale',
  DATE: 'Date',
  TIME: 'Time',
  PAGE_BREAK: 'Section'
};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildAnswerSheetData(formModel) {
  const title = String(formModel?.title || '').trim() || 'Untitled Assessment';
  const gradeLevel = String(formModel?.gradeLevel || '').trim();
  const difficulty = String(formModel?.difficulty || '').trim();
  const included = (formModel?.items || []).filter((item) => item && item.included !== false);

  let qNum = 0;
  let totalPoints = 0;
  const entries = [];

  for (const item of included) {
    const type = item.type || 'SHORT_TEXT';
    if (type === 'PAGE_BREAK') {
      entries.push({
        isSection: true,
        title: String(item.title || '').trim() || 'Section',
        description: String(item.description || '').trim()
      });
      continue;
    }

    qNum++;
    const pts = Math.max(0, Math.round(Number(item.points ?? 1) || 0));
    totalPoints += pts;

    const options = Array.isArray(item.options) ? item.options.filter(Boolean) : [];
    const correctAnswers = Array.isArray(item.correctAnswers) ? item.correctAnswers.filter(Boolean) : [];
    const explanation = String(item.explanation || '').trim();

    let quickAnswer = '';
    if (correctAnswers.length > 0) {
      if (options.length > 0) {
        const letters = correctAnswers.map((ans) => {
          const idx = options.indexOf(ans);
          if (idx >= 0 && idx < 26) {
            return `${String.fromCharCode(65 + idx)}) ${ans}`;
          }
          return ans;
        });
        quickAnswer = letters.join('; ');
      } else {
        quickAnswer = correctAnswers.join(' / ');
      }
    } else if (type === 'PARAGRAPH' || type === 'SHORT_TEXT') {
      quickAnswer = explanation ? 'See Rubric / Model Answer' : 'Teacher-graded open response';
    } else if (type === 'SCALE') {
      quickAnswer = `Scale (${item.scaleLow ?? 1}–${item.scaleHigh ?? 5})`;
    } else {
      quickAnswer = 'Open / Unkeyed';
    }

    entries.push({
      isSection: false,
      number: qNum,
      type,
      typeLabel: TYPE_LABELS[type] || type,
      title: String(item.title || '').trim() || `Question ${qNum}`,
      description: String(item.description || '').trim(),
      options,
      correctAnswers,
      explanation,
      points: pts,
      quickAnswer
    });
  }

  return {
    title,
    subtitle: [gradeLevel, difficulty ? `${difficulty} Difficulty` : ''].filter(Boolean).join(' · '),
    generatedAt: new Date().toLocaleDateString(),
    totalQuestions: qNum,
    totalPoints,
    entries
  };
}

export function generateAnswerSheetHtml(formModel, { forGoogleDoc = false } = {}) {
  const data = buildAnswerSheetData(formModel);

  const quickRows = data.entries
    .filter((e) => !e.isSection)
    .map(
      (e) => `
      <tr>
        <td style="padding:6px 10px;border:1px solid #d1d5db;font-weight:600;">Q${e.number}</td>
        <td style="padding:6px 10px;border:1px solid #d1d5db;color:#4b5563;">${escapeHtml(e.typeLabel)}</td>
        <td style="padding:6px 10px;border:1px solid #d1d5db;font-weight:600;color:#065f46;">${escapeHtml(e.quickAnswer)}</td>
        <td style="padding:6px 10px;border:1px solid #d1d5db;text-align:center;">${e.points}</td>
      </tr>`
    )
    .join('\n');

  const detailBlocks = data.entries
    .map((e) => {
      if (e.isSection) {
        return `<div style="margin:18px 0 8px;padding:8px 12px;background:#eef2ff;border-left:4px solid #4f46e5;font-weight:700;font-size:15px;">
          ${escapeHtml(e.title)}
          ${e.description ? `<div style="font-weight:400;font-size:13px;color:#4b5563;margin-top:2px;">${escapeHtml(e.description)}</div>` : ''}
        </div>`;
      }

      const correctSet = new Set(e.correctAnswers);
      const optsHtml = e.options.length
        ? `<ul style="list-style:none;padding-left:0;margin:6px 0 8px;">${e.options
            .map((opt, idx) => {
              const letter = String.fromCharCode(65 + idx);
              const isCorrect = correctSet.has(opt);
              return `<li style="padding:3px 8px;margin-bottom:3px;border-radius:4px;${
                isCorrect ? 'background:#ecfdf5;color:#065f46;font-weight:700;' : 'color:#374151;'
              }">${isCorrect ? '✓ ' : ''}${letter}) ${escapeHtml(opt)}</li>`;
            })
            .join('')}</ul>`
        : '';

      const keyText = e.options.length === 0 && e.correctAnswers.length
        ? `<div style="margin:6px 0;color:#065f46;font-weight:600;">Expected Answer: ${escapeHtml(e.correctAnswers.join(' / '))}</div>`
        : '';

      const expHtml = e.explanation
        ? `<div style="margin-top:6px;padding:8px 10px;background:#f5f3ff;border-left:3px solid #673ab7;font-size:13px;color:#1f2937;">
            <strong>Explanation / Rubric:</strong> ${escapeHtml(e.explanation)}
          </div>`
        : '';

      return `<div style="margin-bottom:14px;padding:12px;border:1px solid #e5e7eb;border-radius:6px;">
        <div style="font-weight:700;margin-bottom:4px;">
          Q${e.number}. ${escapeHtml(e.title)}
          <span style="font-weight:500;color:#6b7280;font-size:12px;">(${escapeHtml(e.typeLabel)} · ${e.points} pt${e.points === 1 ? '' : 's'})</span>
        </div>
        ${optsHtml}
        ${keyText}
        ${expHtml}
      </div>`;
    })
    .join('\n');

  const bodyStyles = forGoogleDoc
    ? 'font-family:Arial,sans-serif;color:#1f2937;line-height:1.5;'
    : 'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#1f2937;line-height:1.5;max-width:820px;margin:24px auto;padding:0 16px;';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(data.title)} — Teacher Answer Sheet</title>
</head>
<body style="${bodyStyles}">
  <div style="border-bottom:3px solid #673ab7;padding-bottom:12px;margin-bottom:16px;">
    <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#673ab7;letter-spacing:0.5px;">Teacher Answer Sheet &amp; Grading Key</div>
    <h1 style="margin:4px 0 6px;font-size:22px;">${escapeHtml(data.title)}</h1>
    <div style="font-size:13px;color:#4b5563;">
      ${data.subtitle ? `${escapeHtml(data.subtitle)} · ` : ''}${data.totalQuestions} Questions · ${data.totalPoints} Total Points · Generated ${escapeHtml(data.generatedAt)}
    </div>
  </div>

  <h2 style="font-size:16px;margin:0 0 8px;">Quick-Scan Answer Key</h2>
  <table style="width:100%;border-collapse:collapse;margin-bottom:20px;font-size:13px;">
    <thead>
      <tr style="background:#f3f4f6;">
        <th style="padding:6px 10px;border:1px solid #d1d5db;text-align:left;">#</th>
        <th style="padding:6px 10px;border:1px solid #d1d5db;text-align:left;">Type</th>
        <th style="padding:6px 10px;border:1px solid #d1d5db;text-align:left;">Correct Answer / Key</th>
        <th style="padding:6px 10px;border:1px solid #d1d5db;text-align:center;">Pts</th>
      </tr>
    </thead>
    <tbody>
      ${quickRows}
    </tbody>
  </table>

  <h2 style="font-size:16px;margin:0 0 10px;">Detailed Key, Explanations &amp; Rubrics</h2>
  ${detailBlocks}
</body>
</html>`;
}

export function generateAnswerSheetPlainText(formModel) {
  const data = buildAnswerSheetData(formModel);
  const lines = [
    `${data.title} — TEACHER ANSWER SHEET`,
    [data.subtitle, `${data.totalQuestions} Questions`, `${data.totalPoints} Total Points`].filter(Boolean).join(' | '),
    '='.repeat(60),
    ''
  ];

  for (const e of data.entries) {
    if (e.isSection) {
      lines.push(`\n[SECTION: ${e.title}]`);
      if (e.description) lines.push(e.description);
      continue;
    }
    lines.push(`Q${e.number}. ${e.title} (${e.typeLabel}, ${e.points} pt${e.points === 1 ? '' : 's'})`);
    if (e.options.length) {
      const correctSet = new Set(e.correctAnswers);
      e.options.forEach((opt, idx) => {
        const letter = String.fromCharCode(65 + idx);
        const mark = correctSet.has(opt) ? '[✓] ' : '    ';
        lines.push(`  ${mark}${letter}) ${opt}`);
      });
    } else if (e.correctAnswers.length) {
      lines.push(`  Answer: ${e.correctAnswers.join(' / ')}`);
    }
    if (e.explanation) {
      lines.push(`  Explanation / Rubric: ${e.explanation}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

export async function createTeacherAnswerSheetGoogleDoc(formModel) {
  const data = buildAnswerSheetData(formModel);
  const html = generateAnswerSheetHtml(formModel, { forGoogleDoc: true });
  const docName = `${data.title} — Teacher Answer Sheet`;
  const file = new File([html], `${docName}.html`, { type: 'text/html' });

  const uploaded = await uploadFileToDrive(file, { convertToGoogleDoc: true });
  return {
    id: uploaded.id,
    name: uploaded.name || docName,
    editUrl: `https://docs.google.com/document/d/${uploaded.id}/edit`
  };
}
