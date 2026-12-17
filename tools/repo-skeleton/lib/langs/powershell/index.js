'use strict';

const ID = 'powershell';
const EXTENSIONS = ['.ps1', '.psm1', '.psd1'];

const PS_CONTROL_KEYWORDS = new Set([
  'if',
  'elseif',
  'else',
  'switch',
  'while',
  'for',
  'foreach',
  'do',
  'until',
  'try',
  'catch',
  'finally',
  'trap',
  'param',
  'begin',
  'process',
  'end',
  'dynamicparam',
  'clean',
  'return',
  'throw',
  'data',
  'inlinescript',
  'parallel',
  'sequence',
]);

function preprocessPowerShellLines(lines) {
  const result = new Array(lines.length);
  const ctxStack = [];
  let inBlockComment = false;
  let hereString = null;
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const braceStart = braceDepth;
    const out = [];
    let lineCommentCol = -1;
    let k = 0;

    if (hereString !== null) {
      if (raw.startsWith(`${hereString}@`)) {
        hereString = null;
        out.push('  ');
        k = 2;
      } else {
        result[i] = {
          raw,
          clean: ' '.repeat(raw.length),
          lineCommentCol: -1,
          braceStart,
          braceEnd: braceDepth,
          braceEvents: [],
        };
        continue;
      }
    }

    for (; k < raw.length; k++) {
      const ch = raw[k];

      if (inBlockComment) {
        if (ch === '#' && raw[k + 1] === '>') {
          inBlockComment = false;
          out.push('  ');
          k++;
        } else {
          out.push(' ');
        }
        continue;
      }

      const top = ctxStack.length > 0 ? ctxStack[ctxStack.length - 1] : null;

      if (top && top.type === 'single') {
        if (ch === "'") {
          if (raw[k + 1] === "'") {
            out.push('  ');
            k++;
            continue;
          }
          ctxStack.pop();
        }
        out.push(' ');
        continue;
      }

      if (top && top.type === 'double') {
        if (ch === '`' && k + 1 < raw.length) {
          out.push('  ');
          k++;
          continue;
        }
        if (ch === '"') {
          if (raw[k + 1] === '"') {
            out.push('  ');
            k++;
            continue;
          }
          ctxStack.pop();
          out.push(' ');
          continue;
        }
        if (ch === '$' && raw[k + 1] === '(') {
          ctxStack.push({ type: 'subexpr', parens: 1 });
          out.push('  ');
          k++;
          continue;
        }
        out.push(' ');
        continue;
      }

      const inSubExpr = top && top.type === 'subexpr';

      if (ch === '<' && raw[k + 1] === '#') {
        inBlockComment = true;
        out.push('  ');
        k++;
        continue;
      }

      if (ch === '#') {
        if (!inSubExpr && lineCommentCol === -1) {
          lineCommentCol = k;
        }
        while (k < raw.length) {
          out.push(' ');
          k++;
        }
        break;
      }

      if (ch === '@' && (raw[k + 1] === '"' || raw[k + 1] === "'") && /^[ \t]*$/.test(raw.slice(k + 2))) {
        hereString = raw[k + 1];
        while (k < raw.length) {
          out.push(' ');
          k++;
        }
        break;
      }

      if (ch === '`') {
        if (k + 1 < raw.length) {
          out.push('  ');
          k++;
        } else {
          out.push(' ');
        }
        continue;
      }

      if (ch === "'") {
        ctxStack.push({ type: 'single' });
        out.push(' ');
        continue;
      }

      if (ch === '"') {
        ctxStack.push({ type: 'double' });
        out.push(' ');
        continue;
      }

      if (inSubExpr) {
        if (ch === '(') {
          top.parens++;
        } else if (ch === ')') {
          top.parens--;
          if (top.parens === 0) ctxStack.pop();
        }
        out.push(' ');
        continue;
      }

      out.push(ch);
    }

    const clean = out.join('');
    const braceEvents = [];
    for (let c = 0; c < clean.length; c++) {
      if (clean[c] === '{') {
        braceDepth++;
        braceEvents.push({ col: c, type: 'open', depthAfter: braceDepth });
      } else if (clean[c] === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        braceEvents.push({ col: c, type: 'close', depthAfter: braceDepth });
      }
    }

    result[i] = {
      raw,
      clean,
      lineCommentCol,
      braceStart,
      braceEnd: braceDepth,
      braceEvents,
    };
  }

  return result;
}

function findMatchingParen(analyzed, startLine, startCol) {
  let depth = 0;
  for (let i = startLine; i < analyzed.length; i++) {
    const clean = analyzed[i].clean;
    const from = i === startLine ? startCol : 0;
    for (let c = from; c < clean.length; c++) {
      if (clean[c] === '(') {
        depth++;
      } else if (clean[c] === ')') {
        depth--;
        if (depth === 0) return { line: i, col: c };
      }
    }
  }
  return null;
}

function findNextNonSpacePos(analyzed, startLine, startCol) {
  for (let i = startLine; i < analyzed.length; i++) {
    const clean = analyzed[i].clean;
    const from = i === startLine ? startCol : 0;
    for (let c = from; c < clean.length; c++) {
      if (!/\s/.test(clean[c])) {
        return { line: i, col: c, ch: clean[c] };
      }
    }
  }
  return null;
}

function findOpeningBraceForHeader(analyzed, startLine, startCol, maxLookaheadLines = 12) {
  const limit = Math.min(analyzed.length - 1, startLine + maxLookaheadLines);
  for (let i = startLine; i <= limit; i++) {
    const clean = analyzed[i].clean;
    const from = i === startLine ? startCol : 0;
    for (let c = from; c < clean.length; c++) {
      const ch = clean[c];
      if (ch === '{') {
        return { line: i, col: c };
      }
      if (ch === ';') {
        return null;
      }
    }
  }
  return null;
}

function findBlockEndLine(analyzed, openLine, openCol) {
  let depth = 0;
  for (let i = openLine; i < analyzed.length; i++) {
    const events = analyzed[i].braceEvents;
    for (let e = 0; e < events.length; e++) {
      const ev = events[e];
      if (i === openLine && ev.col < openCol) continue;
      if (ev.type === 'open') {
        depth++;
      } else {
        depth--;
        if (depth === 0) {
          return { endLine: i, closeCol: ev.col };
        }
      }
    }
  }
  return { endLine: analyzed.length - 1, closeCol: 0 };
}

function buildCompactHeader(analyzed, startLine, endLine, cutCol, maxLen = 140) {
  const parts = [];
  for (let i = startLine; i <= endLine; i++) {
    const info = analyzed[i];
    let limit = info.raw.length;
    if (i === endLine && typeof cutCol === 'number') {
      limit = Math.min(limit, cutCol);
    }
    if (info.lineCommentCol !== -1) {
      limit = Math.min(limit, info.lineCommentCol);
    }
    let seg = info.raw.slice(0, limit).replace(/<#[\s\S]*?#>/g, '').trim();
    seg = seg.replace(/\s*`$/, '').trim();
    if (seg) parts.push(seg);
  }
  let sig = parts.join(' ').replace(/\s+/g, ' ').replace(/\s*\(\s*/g, '(').replace(/\s*\)/g, ')').trim();
  if (sig.length > maxLen) {
    sig = `${sig.slice(0, maxLen - 3)}...`;
  }
  return sig;
}

function getBraceDepthAfter(analyzed, lineIdx, col) {
  const events = analyzed[lineIdx].braceEvents;
  for (let e = 0; e < events.length; e++) {
    if (events[e].col === col) return events[e].depthAfter;
  }
  return analyzed[lineIdx].braceEnd;
}

function parse(lines, ext = '.ps1', options = {}) {
  if (ext && typeof ext === 'object') {
    options = ext;
    ext = '.ps1';
  }
  const lineOffset = options.lineOffset || 0;
  const analyzed = preprocessPowerShellLines(lines);
  const items = [];
  const scopeStack = [];

  for (let i = 0; i < analyzed.length; i++) {
    while (scopeStack.length > 0 && scopeStack[scopeStack.length - 1].endIdx < i) {
      scopeStack.pop();
    }

    const info = analyzed[i];
    const clean = info.clean;
    const trimmed = clean.trim();
    if (!trimmed) continue;

    const leadingWs = clean.length - clean.trimStart().length;
    const topScope = scopeStack.length > 0 ? scopeStack[scopeStack.length - 1] : null;

    // 1. Class declaration
    const classMatch = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/i);
    if (classMatch) {
      const openPos = findOpeningBraceForHeader(analyzed, i, leadingWs + classMatch[0].length, 4);
      if (openPos) {
        const { endLine } = findBlockEndLine(analyzed, openPos.line, openPos.col);
        const signature = buildCompactHeader(analyzed, i, openPos.line, openPos.col);
        const bodyDepth = getBraceDepthAfter(analyzed, openPos.line, openPos.col);
        items.push({
          kind: 'class',
          name: classMatch[1],
          signature,
          startLine: i + 1 + lineOffset,
          endLine: endLine + 1 + lineOffset,
          depth: scopeStack.length,
        });
        if (endLine > i) {
          scopeStack.push({ kind: 'class', bodyDepth, endIdx: endLine });
        }
        continue;
      }
    }

    // 2. Enum declaration
    const enumMatch = trimmed.match(/^(?:\[[^\]]+\]\s*)*enum\s+([A-Za-z_][A-Za-z0-9_]*)\b/i);
    if (enumMatch) {
      const openPos = findOpeningBraceForHeader(analyzed, i, leadingWs + enumMatch[0].length, 4);
      if (openPos) {
        const { endLine } = findBlockEndLine(analyzed, openPos.line, openPos.col);
        const signature = buildCompactHeader(analyzed, i, openPos.line, openPos.col);
        items.push({
          kind: 'enum',
          name: enumMatch[1],
          signature,
          startLine: i + 1 + lineOffset,
          endLine: endLine + 1 + lineOffset,
          depth: scopeStack.length,
        });
        i = endLine;
        continue;
      }
    }

    // 3. Function / Filter / Workflow declaration
    const fnMatch = trimmed.match(
      /^(function|filter|workflow)\s+((?:(?:global|local|script|private):)?[A-Za-z_][A-Za-z0-9_.-]*)(?=\s|\(|{|\r|$)/i
    );
    if (fnMatch) {
      const rawKind = fnMatch[1].toLowerCase();
      const fullName = fnMatch[2];
      const afterNameCol = leadingWs + fnMatch[0].length;
      const nextTok = findNextNonSpacePos(analyzed, i, afterNameCol);
      if (nextTok && (nextTok.ch === '(' || nextTok.ch === '{')) {
        let openPos = null;
        if (nextTok.ch === '(') {
          const closeParen = findMatchingParen(analyzed, nextTok.line, nextTok.col);
          if (closeParen) {
            const afterParen = findNextNonSpacePos(analyzed, closeParen.line, closeParen.col + 1);
            if (afterParen && afterParen.ch === '{') {
              openPos = { line: afterParen.line, col: afterParen.col };
            }
          }
        } else {
          openPos = { line: nextTok.line, col: nextTok.col };
        }

        if (openPos) {
          const { endLine } = findBlockEndLine(analyzed, openPos.line, openPos.col);
          const signature = buildCompactHeader(analyzed, i, openPos.line, openPos.col);
          const bodyDepth = getBraceDepthAfter(analyzed, openPos.line, openPos.col);

          const colonIdx = fullName.indexOf(':');
          const name = colonIdx !== -1 ? fullName.slice(colonIdx + 1) : fullName;
          const item = {
            kind: rawKind,
            name,
            signature,
            startLine: i + 1 + lineOffset,
            endLine: endLine + 1 + lineOffset,
            depth: scopeStack.length,
          };
          if (colonIdx !== -1) {
            item.extraAliases = [fullName];
          }
          items.push(item);
          if (endLine > i) {
            scopeStack.push({ kind: rawKind, bodyDepth, endIdx: endLine });
          }
          continue;
        }
      }
    }

    // 4. Class method / constructor (only directly inside a class body)
    if (topScope && topScope.kind === 'class' && info.braceStart === topScope.bodyDepth) {
      const methodMatch = trimmed.match(
        /^(?:(?:static|hidden)\s+)*(?:\[(?:[^\[\]]|\[(?:[^\[\]]|\[[^\[\]]*\])*\])+\]\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/i
      );
      if (methodMatch && !PS_CONTROL_KEYWORDS.has(methodMatch[1].toLowerCase())) {
        const openParenCol = clean.indexOf('(', leadingWs + methodMatch[0].length - 1);
        if (openParenCol !== -1) {
          const closeParen = findMatchingParen(analyzed, i, openParenCol);
          if (closeParen) {
            const afterParen = findNextNonSpacePos(analyzed, closeParen.line, closeParen.col + 1);
            if (afterParen && afterParen.ch === '{') {
              const { endLine } = findBlockEndLine(analyzed, afterParen.line, afterParen.col);
              const signature = buildCompactHeader(analyzed, i, afterParen.line, afterParen.col);
              const bodyDepth = getBraceDepthAfter(analyzed, afterParen.line, afterParen.col);
              items.push({
                kind: 'method',
                name: methodMatch[1],
                signature,
                startLine: i + 1 + lineOffset,
                endLine: endLine + 1 + lineOffset,
                depth: scopeStack.length,
              });
              if (endLine > i) {
                scopeStack.push({ kind: 'method', bodyDepth, endIdx: endLine });
              }
              continue;
            }
          }
        }
      }
    }

    // 5. Top-level script param(...) block
    if (scopeStack.length === 0 && info.braceStart === 0 && /^param\s*\(/i.test(trimmed)) {
      const openParenCol = clean.indexOf('(', leadingWs);
      if (openParenCol !== -1) {
        const closeParen = findMatchingParen(analyzed, i, openParenCol);
        if (closeParen) {
          const signature = buildCompactHeader(analyzed, i, closeParen.line, closeParen.col + 1);
          items.push({
            kind: 'param',
            name: 'param',
            signature,
            startLine: i + 1 + lineOffset,
            endLine: closeParen.line + 1 + lineOffset,
            depth: 0,
          });
          i = closeParen.line;
          continue;
        }
      }
    }
  }

  return items;
}

module.exports = {
  id: ID,
  extensions: EXTENSIONS,
  parse,
};
