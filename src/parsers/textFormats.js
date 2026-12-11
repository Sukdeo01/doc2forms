export function extractTxtOrMd(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

export function extractRtf(rtfText) {
  const input = String(rtfText || '');
  const SKIP_GROUPS = new Set([
    'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object',
    'header', 'footer', 'headerl', 'headerr', 'headerf',
    'footerl', 'footerr', 'footerf', 'fldinst', 'datastore', 'themedata'
  ]);

  let out = '';
  const stack = [];
  let skipDepth = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (ch === '{') {
      stack.push(skipDepth > 0);
      if (skipDepth > 0) skipDepth++;
      continue;
    }

    if (ch === '}') {
      stack.pop();
      if (skipDepth > 0) skipDepth--;
      continue;
    }

    if (skipDepth > 0) continue;

    if (ch === '\\') {
      i++;
      if (i >= input.length) break;
      const next = input[i];

      if (next === '\\' || next === '{' || next === '}') {
        out += next;
        continue;
      }
      if (next === '*' && input[i + 1] === '\\') {
        // Destination group like {\*\...}
        skipDepth = 1;
        continue;
      }
      if (next === "'") {
        const hex = input.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 2;
        }
        continue;
      }
      if (next === '\n' || next === '\r') {
        out += '\n';
        continue;
      }

      // Control word
      const match = input.slice(i).match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (match) {
        const word = match[1];
        const param = match[2];
        i += match[0].length - 1;

        if (SKIP_GROUPS.has(word)) {
          skipDepth = 1;
        } else if (word === 'par' || word === 'line') {
          out += '\n';
        } else if (word === 'tab') {
          out += '\t';
        } else if (word === 'u' && param !== undefined) {
          let code = parseInt(param, 10);
          if (code < 0) code += 65536;
          out += String.fromCharCode(code);
          // Skip fallback replacement char (usually '?')
          if (input[i + 1] && input[i + 1] !== '\\' && input[i + 1] !== '{' && input[i + 1] !== '}') {
            i++;
          }
        }
      }
      continue;
    }

    if (ch === '\r' || ch === '\n') continue;
    out += ch;
  }

  return out.replace(/\n{3,}/g, '\n\n').trim();
}

export function extractHtml(htmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(htmlText || ''), 'text/html');
  doc.querySelectorAll('script, style, noscript, svg').forEach((el) => el.remove());

  const blocks = [];
  const blockTags = new Set(['H1', 'H2', 'H3', 'H4', 'P', 'LI', 'DIV', 'TR', 'BLOCKQUOTE']);

  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) {
        const tag = child.tagName;
        if (tag === 'OL' || tag === 'UL') {
          let idx = 1;
          for (const li of child.children) {
            if (li.tagName === 'LI') {
              const txt = (li.textContent || '').replace(/\s+/g, ' ').trim();
              if (txt) blocks.push(tag === 'OL' ? `${idx++}. ${txt}` : `- ${txt}`);
            }
          }
        } else if (blockTags.has(tag) && !child.querySelector('p, li, h1, h2, h3, h4, ol, ul')) {
          const txt = (child.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt) {
            if (/^H[1-3]$/.test(tag)) blocks.push(`## ${txt}`);
            else blocks.push(txt);
          }
        } else {
          walk(child);
        }
      }
    }
  };

  if (doc.body) walk(doc.body);
  return blocks.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
