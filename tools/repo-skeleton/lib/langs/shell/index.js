'use strict';

const ID = 'shell';
const EXTENSIONS = ['.sh', '.bash', '.zsh', '.ksh', '.dash'];

const SHELL_RESERVED_WORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'in',
  'do',
  'done',
  'while',
  'until',
  'case',
  'esac',
  'select',
  'time',
  'coproc',
  'function',
]);

function parseHeredocSpec(raw, startIdx) {
  let k = startIdx + 2; // past '<<'
  if (raw[k] === '<') return null; // here-string '<<<'
  let stripTabs = false;
  if (raw[k] === '-') {
    stripTabs = true;
    k++;
  }
  while (k < raw.length && (raw[k] === ' ' || raw[k] === '\t')) {
    k++;
  }
  if (k >= raw.length) return null;

  let delimiter = '';
  while (k < raw.length) {
    const ch = raw[k];
    if (/[\s;|&<>()#]/.test(ch)) break;
    if (ch === "'" || ch === '"') {
      const quote = ch;
      k++;
      while (k < raw.length && raw[k] !== quote) {
        if (quote === '"' && raw[k] === '\\' && k + 1 < raw.length) {
          delimiter += raw[k + 1];
          k += 2;
          continue;
        }
        delimiter += raw[k];
        k++;
      }
      if (k < raw.length && raw[k] === quote) k++;
      continue;
    }
    if (ch === '\\' && k + 1 < raw.length) {
      delimiter += raw[k + 1];
      k += 2;
      continue;
    }
    delimiter += ch;
    k++;
  }

  if (!delimiter) return null;
  return { delimiter, stripTabs, nextIdx: k };
}

function isBlockOpenBrace(clean, idx) {
  const prev = idx > 0 ? clean[idx - 1] : '';
  const next = idx + 1 < clean.length ? clean[idx + 1] : '';
  const prevOk = idx === 0 || /[\s;|&)({]/.test(prev);
  const nextOk = idx + 1 === clean.length || /[\s]/.test(next);
  return prevOk && nextOk;
}

function isBlockCloseBrace(clean, idx) {
  const prev = idx > 0 ? clean[idx - 1] : '';
  const next = idx + 1 < clean.length ? clean[idx + 1] : '';
  const prevOk = idx === 0 || /[\s;|&]/.test(prev);
  const nextOk = idx + 1 === clean.length || /[\s;|&><)}]/.test(next);
  return prevOk && nextOk;
}

function preprocessShellLines(lines) {
  const result = new Array(lines.length);
  const ctxStack = [];
  const heredocQueue = [];
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];

    if (heredocQueue.length > 0) {
      const active = heredocQueue[0];
      const candidate = active.stripTabs ? raw.replace(/^\t+/, '') : raw;
      if (candidate === active.delimiter) {
        heredocQueue.shift();
      }
      result[i] = {
        raw,
        clean: ' '.repeat(raw.length),
        isHeredoc: true,
        braceStart: braceDepth,
        braceEnd: braceDepth,
        braceEvents: [],
      };
      continue;
    }

    const out = [];
    const pendingHeredocs = [];
    const braceStart = braceDepth;

    for (let k = 0; k < raw.length; k++) {
      const ch = raw[k];
      const top = ctxStack.length > 0 ? ctxStack[ctxStack.length - 1] : null;

      if (top && top.type === 'single') {
        if (ch === "'") ctxStack.pop();
        out.push(' ');
        continue;
      }

      if (top && top.type === 'ansi-single') {
        if (ch === '\\' && k + 1 < raw.length) {
          out.push('  ');
          k++;
          continue;
        }
        if (ch === "'") ctxStack.pop();
        out.push(' ');
        continue;
      }

      if (top && top.type === 'backtick') {
        if (ch === '\\' && k + 1 < raw.length) {
          out.push('  ');
          k++;
          continue;
        }
        if (ch === '`') ctxStack.pop();
        out.push(' ');
        continue;
      }

      if (top && top.type === 'double') {
        if (ch === '\\' && k + 1 < raw.length) {
          out.push('  ');
          k++;
          continue;
        }
        if (ch === '"') {
          ctxStack.pop();
          out.push(' ');
          continue;
        }
        if (ch === '$' && raw[k + 1] === '(') {
          ctxStack.push({ type: 'cmdsub', parens: 1 });
          out.push('  ');
          k++;
          continue;
        }
        if (ch === '$' && raw[k + 1] === '{') {
          ctxStack.push({ type: 'param' });
          out.push('  ');
          k++;
          continue;
        }
        out.push(' ');
        continue;
      }

      if (top && top.type === 'param') {
        if (ch === '\\' && k + 1 < raw.length) {
          out.push('  ');
          k++;
          continue;
        }
        if (ch === '$' && raw[k + 1] === "'") {
          ctxStack.push({ type: 'ansi-single' });
          out.push('  ');
          k++;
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
        if (ch === '$' && raw[k + 1] === '{') {
          ctxStack.push({ type: 'param' });
          out.push('  ');
          k++;
          continue;
        }
        if (ch === '$' && raw[k + 1] === '(') {
          ctxStack.push({ type: 'cmdsub', parens: 1 });
          out.push('  ');
          k++;
          continue;
        }
        if (ch === '}') {
          ctxStack.pop();
          out.push(' ');
          continue;
        }
        out.push(' ');
        continue;
      }

      // Top-level code or inside $(...) command substitution or ((...)) arithmetic
      const inCmdSub = top && top.type === 'cmdsub';
      const inArith = top && top.type === 'arith';

      if (inArith) {
        if (ch === '(') {
          top.parens++;
        } else if (ch === ')') {
          top.parens--;
          if (top.parens === 0) ctxStack.pop();
        }
        out.push(' ');
        continue;
      }

      if (ch === '\\') {
        if (k + 1 < raw.length) {
          out.push('  ');
          k++;
        } else {
          out.push(' ');
        }
        continue;
      }

      if (ch === '#' && (k === 0 || /[\s;|&({]/.test(raw[k - 1]))) {
        while (k < raw.length) {
          out.push(' ');
          k++;
        }
        break;
      }

      if (ch === '$' && raw[k + 1] === "'") {
        ctxStack.push({ type: 'ansi-single' });
        out.push('  ');
        k++;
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
      if (ch === '`') {
        ctxStack.push({ type: 'backtick' });
        out.push(' ');
        continue;
      }
      if (ch === '$' && raw[k + 1] === '{') {
        ctxStack.push({ type: 'param' });
        out.push('  ');
        k++;
        continue;
      }
      if (ch === '$' && raw[k + 1] === '(') {
        ctxStack.push({ type: 'cmdsub', parens: 1 });
        out.push('  ');
        k++;
        continue;
      }

      if (inCmdSub) {
        if (ch === '(') {
          top.parens++;
        } else if (ch === ')') {
          top.parens--;
          if (top.parens === 0) ctxStack.pop();
        }
        out.push(' ');
        continue;
      }

      if (ch === '(' && raw[k + 1] === '(') {
        ctxStack.push({ type: 'arith', parens: 2 });
        out.push('  ');
        k++;
        continue;
      }

      if (ch === '<' && raw[k + 1] === '<') {
        if (raw[k + 2] === '<') {
          out.push('<<<');
          k += 2;
          continue;
        }
        const spec = parseHeredocSpec(raw, k);
        if (spec) {
          pendingHeredocs.push({ delimiter: spec.delimiter, stripTabs: spec.stripTabs });
          for (let j = k; j < spec.nextIdx; j++) {
            out.push(' ');
          }
          k = spec.nextIdx - 1;
          continue;
        }
      }

      out.push(ch);
    }

    if (pendingHeredocs.length > 0) {
      heredocQueue.push(...pendingHeredocs);
    }

    const clean = out.join('');
    const braceEvents = [];
    for (let c = 0; c < clean.length; c++) {
      if (clean[c] === '{' && isBlockOpenBrace(clean, c)) {
        braceDepth++;
        braceEvents.push({ col: c, type: 'open', depthAfter: braceDepth });
      } else if (clean[c] === '}' && isBlockCloseBrace(clean, c)) {
        braceDepth = Math.max(0, braceDepth - 1);
        braceEvents.push({ col: c, type: 'close', depthAfter: braceDepth });
      }
    }

    result[i] = {
      raw,
      clean,
      isHeredoc: false,
      braceStart,
      braceEnd: braceDepth,
      braceEvents,
    };
  }

  return result;
}

function findNextNonEmptyLine(analyzed, startLine) {
  for (let i = startLine; i < analyzed.length; i++) {
    if (analyzed[i].isHeredoc) continue;
    const trimmed = analyzed[i].clean.trim();
    if (trimmed) return i;
  }
  return -1;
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
        if (depth === 0) return i;
      }
    }
  }
  return analyzed.length - 1;
}

function findSubshellEndLine(analyzed, openLine, openCol) {
  let depth = 0;
  for (let i = openLine; i < analyzed.length; i++) {
    const clean = analyzed[i].clean;
    const startCol = i === openLine ? openCol : 0;
    for (let c = startCol; c < clean.length; c++) {
      if (clean[c] === '(') {
        depth++;
      } else if (clean[c] === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return analyzed.length - 1;
}

function matchShellFunctionHeader(clean) {
  // Optional leading compound-clause keyword (e.g. `then foo() {` or `else foo() {`)
  const kwMatch = clean.match(
    /^(\s*(?:(?:then|else|do)\s+)?)(function)\s+([A-Za-z_][A-Za-z0-9_.:/-]*)(\s*\(\s*\))?\s*(.*)$/
  );
  if (kwMatch) {
    const name = kwMatch[3];
    if (!SHELL_RESERVED_WORDS.has(name)) {
      const hasParens = Boolean(kwMatch[4]);
      const rest = kwMatch[5] || '';
      const restStartCol = clean.length - rest.length;
      return {
        name,
        hasFunctionKw: true,
        hasParens,
        rest,
        restStartCol,
      };
    }
  }

  const posixMatch = clean.match(
    /^(\s*(?:(?:then|else|do)\s+)?)([A-Za-z_][A-Za-z0-9_.:/-]*)\s*\(\s*\)\s*(.*)$/
  );
  if (posixMatch) {
    const name = posixMatch[2];
    if (!SHELL_RESERVED_WORDS.has(name)) {
      const rest = posixMatch[3] || '';
      const restStartCol = clean.length - rest.length;
      return {
        name,
        hasFunctionKw: false,
        hasParens: true,
        rest,
        restStartCol,
      };
    }
  }

  return null;
}

function findBodyOpener(analyzed, headerLine, rest, restStartCol) {
  const trimmedRest = rest.trimStart();
  if (trimmedRest) {
    const offset = rest.length - trimmedRest.length;
    const col = restStartCol + offset;
    const first = trimmedRest[0];
    if (first === '{' && isBlockOpenBrace(analyzed[headerLine].clean, col)) {
      return { kind: 'brace', line: headerLine, col };
    }
    if (first === '(') {
      return { kind: 'subshell', line: headerLine, col };
    }
    return null;
  }

  const nextLine = findNextNonEmptyLine(analyzed, headerLine + 1);
  if (nextLine === -1) return null;
  const nextClean = analyzed[nextLine].clean;
  const nextTrimmed = nextClean.trimStart();
  const col = nextClean.length - nextTrimmed.length;
  if (nextTrimmed[0] === '{' && isBlockOpenBrace(nextClean, col)) {
    return { kind: 'brace', line: nextLine, col };
  }
  if (nextTrimmed[0] === '(') {
    return { kind: 'subshell', line: nextLine, col };
  }
  return null;
}

function parse(lines, ext = '.sh', options = {}) {
  if (ext && typeof ext === 'object') {
    options = ext;
    ext = '.sh';
  }
  const lineOffset = options.lineOffset || 0;
  const analyzed = preprocessShellLines(lines);
  const items = [];
  const scopeStack = [];

  for (let i = 0; i < analyzed.length; i++) {
    while (scopeStack.length > 0 && scopeStack[scopeStack.length - 1].endIdx < i) {
      scopeStack.pop();
    }

    const info = analyzed[i];
    if (info.isHeredoc) continue;
    const trimmed = info.clean.trim();
    if (!trimmed) continue;

    const header = matchShellFunctionHeader(info.clean);
    if (!header) continue;

    const opener = findBodyOpener(analyzed, i, header.rest, header.restStartCol);
    if (!opener) continue;

    const endIdx =
      opener.kind === 'brace'
        ? findBlockEndLine(analyzed, opener.line, opener.col)
        : findSubshellEndLine(analyzed, opener.line, opener.col);

    const signature = header.hasFunctionKw
      ? `function ${header.name}${header.hasParens ? '()' : ''}`
      : `${header.name}()`;

    items.push({
      kind: 'function',
      name: header.name,
      signature,
      startLine: i + 1 + lineOffset,
      endLine: endIdx + 1 + lineOffset,
      depth: scopeStack.length,
    });

    if (endIdx > i) {
      scopeStack.push({ endIdx });
    }
  }

  return items;
}

module.exports = {
  id: ID,
  extensions: EXTENSIONS,
  parse,
};
