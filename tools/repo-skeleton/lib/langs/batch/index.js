'use strict';

const ID = 'batch';
const EXTENSIONS = ['.bat', '.cmd'];

function updateBatchParenDepth(raw, parenDepth) {
  let depth = parenDepth;
  let inDouble = false;

  for (let k = 0; k < raw.length; k++) {
    const ch = raw[k];
    if (ch === '^' && !inDouble && k + 1 < raw.length) {
      k++;
      continue;
    }
    if (ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (inDouble) continue;

    if (ch === '(') {
      const prev = k > 0 ? raw[k - 1] : '';
      const next = k + 1 < raw.length ? raw[k + 1] : '';
      const prevOk = k === 0 || /[\s)&|]/.test(prev);
      const nextOk = k + 1 === raw.length || /[\s&|]/.test(next);
      if (prevOk && nextOk) {
        depth++;
      }
    } else if (ch === ')') {
      const prev = k > 0 ? raw[k - 1] : '';
      const next = k + 1 < raw.length ? raw[k + 1] : '';
      const prevOk = k === 0 || /[\s(&|]/.test(prev);
      const nextOk = k + 1 === raw.length || /[\s&|]/.test(next);
      if (prevOk && nextOk) {
        depth = Math.max(0, depth - 1);
      }
    }
  }

  return depth;
}

function parse(lines, ext = '.bat', options = {}) {
  if (ext && typeof ext === 'object') {
    options = ext;
    ext = '.bat';
  }
  const lineOffset = options.lineOffset || 0;
  const labels = [];
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Skip :: and REM / @REM comment lines
    if (trimmed.startsWith('::') || /^@?rem(?:\s|$)/i.test(trimmed)) {
      continue;
    }

    if (parenDepth === 0) {
      const labelMatch = trimmed.match(/^:([^\s:;,=+<>|&()]+)/);
      if (labelMatch) {
        const name = labelMatch[1];
        if (name.toLowerCase() !== 'eof') {
          labels.push({ name, startIdx: i });
        }
        continue;
      }
    }

    parenDepth = updateBatchParenDepth(raw, parenDepth);
  }

  if (labels.length === 0) return [];

  return labels.map((label, idx) => {
    let endIdx = idx + 1 < labels.length ? labels[idx + 1].startIdx - 1 : lines.length - 1;
    while (endIdx > label.startIdx && !lines[endIdx].trim()) {
      endIdx--;
    }
    return {
      kind: 'label',
      name: label.name,
      extraAliases: [`:${label.name}`],
      signature: `:${label.name}`,
      startLine: label.startIdx + 1 + lineOffset,
      endLine: endIdx + 1 + lineOffset,
      depth: 0,
    };
  });
}

module.exports = {
  id: ID,
  extensions: EXTENSIONS,
  parse,
};
