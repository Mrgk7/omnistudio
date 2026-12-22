(function () {
  'use strict';

  const PREFS_KEY = 'omnistudy_editor_prefs_v1';
  const FONTS = {
    sans: '"Plus Jakarta Sans", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
    serif: 'Georgia, "Iowan Old Style", "Palatino Linotype", "Times New Roman", serif',
    mono: '"IBM Plex Mono", Consolas, "Cascadia Code", monospace',
  };

  const SLASH_COMMANDS = [
    { cmd: '/h1', title: 'Heading 1', desc: 'Large section heading', insert: '# ', cursorOffset: 2 },
    { cmd: '/h2', title: 'Heading 2', desc: 'Subsection heading', insert: '## ', cursorOffset: 3 },
    { cmd: '/todo', title: 'Checklist Item', desc: 'Interactive task checkbox', insert: '- [ ] ', cursorOffset: 6 },
    { cmd: '/num', title: 'Numbered List', desc: 'Auto-incrementing list', insert: '1. ', cursorOffset: 3 },
    { cmd: '/qa', title: 'Collapsible Q&A', desc: 'Active recall toggle block', insert: '??? Question\nAnswer here...\n', cursorOffset: 4 },
    { cmd: '/trap', title: 'Exam Trap Alert', desc: 'Flag common misconception', insert: '### #trap ', cursorOffset: 10 },
    { cmd: '/formula', title: 'Formula Block', desc: 'Highlighted equation + units', insert: '### Formula\n`F = `\n- **Units:** \n', cursorOffset: 17 },
    { cmd: '/quote', title: 'Callout Quote', desc: 'Key rule or definition', insert: '> ', cursorOffset: 2 },
    { cmd: '/table', title: 'Visual Table', desc: 'Open Grid Designer to insert table', action: 'table' },
    { cmd: '/code', title: 'Code / Case Block', desc: 'Fenced monospace block', insert: '```\n\n```', cursorOffset: 4 },
    { cmd: '/divider', title: 'Divider Line', desc: 'Clean horizontal rule', insert: '\n---\n', cursorOffset: 5 },
    { cmd: '/time', title: 'Media Timestamp', desc: 'Insert [mm:ss] jump tag', action: 'timestamp' },
  ];

  const WRAP_PAIRS = {
    '*': ['*', '*'],
    '`': ['`', '`'],
    '(': ['(', ')'],
    '[': ['[', ']'],
    '"': ['"', '"'],
  };

  let prefs = loadPrefs();
  let sqliteSyncTimer = null;
  let lastSyncedPayload = '';
  let slashState = { open: false, startIdx: -1, query: '', activeIdx: 0, filtered: SLASH_COMMANDS };
  let findState = { open: false, matches: [], activeIdx: -1 };
  let isEditingTableCell = false;
  let isSyncingFromDoc = false;
  let docSyncTimer = null;
  let tableCellSyncTimer = null;

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      const mode = ['doc', 'markdown', 'split'].includes(saved.mode) ? saved.mode : 'doc';
      return {
        mode,
        font: FONTS[saved.font] ? saved.font : 'sans',
        size: Number(saved.size) >= 13 && Number(saved.size) <= 22 ? Number(saved.size) : 15,
      };
    } catch {
      return { mode: 'doc', font: 'sans', size: 15 };
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  }

  function getContextInfo() {
    try {
      const st = window.appState || {};
      const sub = st.activeSubjectId || 'sub_pom';
      const sec = st.activeSectionId || 'week_1';
      return { subjectId: sub, contextKey: sub + '::' + sec };
    } catch {
      return { subjectId: 'sub_pom', contextKey: 'sub_pom::week_1' };
    }
  }

  function toast(msg, type) {
    if (window.Omni && typeof window.Omni.Toast === 'function') {
      window.Omni.Toast(msg, type || 'info', 1400);
    }
  }

  function escHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function triggerSave() {
    if (typeof window.saveQuickPadDebounced === 'function') {
      window.saveQuickPadDebounced();
    }
    scheduleSqliteMirror();
  }

  function scheduleSqliteMirror(immediate) {
    clearTimeout(sqliteSyncTimer);
    const delay = immediate ? 10 : 1200;
    sqliteSyncTimer = setTimeout(syncToSqlite, delay);
  }

  function syncToSqlite() {
    const ta = document.getElementById('quickPadTextarea');
    if (!ta) return;
    const body = ta.value || '';
    const { subjectId, contextKey } = getContextInfo();
    const sig = contextKey + '::' + body;
    if (sig === lastSyncedPayload) return;
    lastSyncedPayload = sig;

    const badge = (document.getElementById('notesContextBadge')?.textContent || '').replace(/^Notes:\s*/i, '').trim();
    fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'quickpad::' + contextKey,
        contextKey,
        subjectId,
        title: badge ? 'Notes — ' + badge : 'Quick Notes — ' + contextKey,
        body,
      }),
    }).catch(() => {});
  }

  // Undo-safe text replacement in raw Markdown textarea
  function replaceRangeUndoSafe(ta, start, end, text, selectStartOffset, selectEndOffset) {
    ta.focus();
    ta.setSelectionRange(start, end);
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, text);
    } catch {
      inserted = false;
    }
    if (!inserted) {
      ta.setRangeText(text, start, end, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (typeof selectStartOffset === 'number') {
      const s = start + selectStartOffset;
      const e = typeof selectEndOffset === 'number' ? start + selectEndOffset : s;
      ta.setSelectionRange(s, e);
    }
    triggerSave();
    refreshLiveViews();
  }

  function wrapSelection(ta, prefix, suffix, placeholder) {
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const val = ta.value;
    const selected = val.slice(start, end);

    if (
      start >= prefix.length &&
      val.slice(start - prefix.length, start) === prefix &&
      val.slice(end, end + suffix.length) === suffix
    ) {
      replaceRangeUndoSafe(ta, start - prefix.length, end + suffix.length, selected, 0, selected.length);
      return;
    }

    if (selected.startsWith(prefix) && selected.endsWith(suffix) && selected.length >= prefix.length + suffix.length) {
      const inner = selected.slice(prefix.length, selected.length - suffix.length);
      replaceRangeUndoSafe(ta, start, end, inner, 0, inner.length);
      return;
    }

    const content = selected || placeholder || '';
    const nextText = prefix + content + suffix;
    replaceRangeUndoSafe(ta, start, end, nextText, prefix.length, prefix.length + content.length);
  }

  function toggleLinePrefix(ta, prefix) {
    const val = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    let lineEnd = val.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = val.length;

    const block = val.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    const allHavePrefix = lines.every((l) => l.startsWith(prefix));
    const updated = lines
      .map((l) => (allHavePrefix ? l.slice(prefix.length) : prefix + l))
      .join('\n');

    replaceRangeUndoSafe(ta, lineStart, lineEnd, updated, 0, updated.length);
  }

  function toggleNumberedList(ta) {
    const val = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    let lineEnd = val.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = val.length;

    const block = val.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    const allNumbered = lines.every((l) => /^\d+\.\s/.test(l));
    const updated = lines
      .map((l, idx) => (allNumbered ? l.replace(/^\d+\.\s/, '') : (idx + 1) + '. ' + l))
      .join('\n');

    replaceRangeUndoSafe(ta, lineStart, lineEnd, updated, 0, updated.length);
  }

  function indentLines(ta, outdent) {
    const val = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;

    if (!outdent && start === end) {
      replaceRangeUndoSafe(ta, start, end, '  ', 2, 2);
      return;
    }

    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    let lineEnd = val.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = val.length;

    const block = val.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    const updated = lines
      .map((l) => {
        if (!outdent) return '  ' + l;
        if (l.startsWith('  ')) return l.slice(2);
        if (l.startsWith('\t') || l.startsWith(' ')) return l.slice(1);
        return l;
      })
      .join('\n');

    replaceRangeUndoSafe(ta, lineStart, lineEnd, updated, 0, updated.length);
  }

  function handleSmartEnter(ta) {
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (start !== end) return false;

    const val = ta.value;
    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const lineText = val.slice(lineStart, start);

    const taskMatch = lineText.match(/^(\s*)- \[( |x|X)\] (.*)$/);
    const bulletMatch = lineText.match(/^(\s*)([-*]) (.*)$/);
    const numMatch = lineText.match(/^(\s*)(\d+)\. (.*)$/);
    const quoteMatch = lineText.match(/^(\s*)> (.*)$/);

    if (taskMatch) {
      if (!taskMatch[3].trim()) replaceRangeUndoSafe(ta, lineStart, start, '', 0, 0);
      else replaceRangeUndoSafe(ta, start, end, '\n' + taskMatch[1] + '- [ ] ', 6 + taskMatch[1].length + 1, 6 + taskMatch[1].length + 1);
      return true;
    }
    if (bulletMatch) {
      if (!bulletMatch[3].trim()) replaceRangeUndoSafe(ta, lineStart, start, '', 0, 0);
      else {
        const next = '\n' + bulletMatch[1] + bulletMatch[2] + ' ';
        replaceRangeUndoSafe(ta, start, end, next, next.length, next.length);
      }
      return true;
    }
    if (numMatch) {
      if (!numMatch[3].trim()) replaceRangeUndoSafe(ta, lineStart, start, '', 0, 0);
      else {
        const next = '\n' + numMatch[1] + (Number(numMatch[2]) + 1) + '. ';
        replaceRangeUndoSafe(ta, start, end, next, next.length, next.length);
      }
      return true;
    }
    if (quoteMatch) {
      if (!quoteMatch[2].trim()) replaceRangeUndoSafe(ta, lineStart, start, '', 0, 0);
      else {
        const next = '\n' + quoteMatch[1] + '> ';
        replaceRangeUndoSafe(ta, start, end, next, next.length, next.length);
      }
      return true;
    }
    return false;
  }

  function splitTableCells(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed
      .replace(/\\\|/g, '\u0000')
      .split('|')
      .map((c) => c.replace(/\u0000/g, '|').trim());
  }

  function isTableSeparatorRow(line) {
    const trimmed = line.trim();
    return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed) ||
      /^\|(\s*:?-{2,}:?\s*\|)+$/.test(trimmed);
  }

  function sanitizeCellText(txt) {
    return String(txt || '').replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').trim();
  }

  function serializeTableToMarkdown(headers, rows) {
    const cols = Math.max(2, headers.length);
    const normHeaders = Array.from({ length: cols }, (_, i) => sanitizeCellText(headers[i] || ('Col ' + (i + 1))) || ('Col ' + (i + 1)));
    const bodyRows = rows.length ? rows : [Array(cols).fill('')];
    const normRows = bodyRows.map((r) => Array.from({ length: cols }, (_, i) => sanitizeCellText(r[i] || '')));

    const lines = [];
    lines.push('| ' + normHeaders.join(' | ') + ' |');
    lines.push('| ' + normHeaders.map(() => '---').join(' | ') + ' |');
    normRows.forEach((r) => {
      lines.push('| ' + r.join(' | ') + ' |');
    });
    return lines.join('\n');
  }

  function findTableAtLine(lines, lineIdx) {
    if (lineIdx < 0 || lineIdx >= lines.length) return null;
    if (!lines[lineIdx].trim().includes('|')) return null;

    let start = lineIdx;
    while (start > 0 && lines[start - 1].trim().includes('|') && lines[start - 1].trim() !== '') start--;
    let end = lineIdx;
    while (end + 1 < lines.length && lines[end + 1].trim().includes('|') && lines[end + 1].trim() !== '') end++;
    if (end - start < 1 || !isTableSeparatorRow(lines[start + 1])) return null;

    const headers = splitTableCells(lines[start]);
    const rows = [];
    for (let i = start + 2; i <= end; i++) rows.push(splitTableCells(lines[i]));
    return { startLine: start, endLine: end, headers, rows };
  }

  function replaceLinesInTextarea(ta, startLine, endLine, newBlock, focusTextarea) {
    const lines = ta.value.split('\n');
    let charStart = 0;
    for (let i = 0; i < startLine; i++) charStart += lines[i].length + 1;
    let charEnd = charStart;
    for (let i = startLine; i <= endLine; i++) charEnd += lines[i].length + (i < endLine ? 1 : 0);

    if (focusTextarea) {
      replaceRangeUndoSafe(ta, charStart, charEnd, newBlock, newBlock.length, newBlock.length);
    } else {
      isEditingTableCell = true;
      ta.setRangeText(newBlock, charStart, charEnd, 'preserve');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      isEditingTableCell = false;
    }
  }

  function buildTableCardHtml(headers, rows, tStart, tEnd, readOnly) {
    if (readOnly) {
      let html = '<table><thead><tr>';
      headers.forEach((h) => { html += '<th>' + escHtml(h) + '</th>'; });
      html += '</tr></thead><tbody>';
      rows.forEach((cells) => {
        html += '<tr>';
        headers.forEach((_, cIdx) => { html += '<td>' + escHtml(cells[cIdx] || '') + '</td>'; });
        html += '</tr>';
      });
      return html + '</tbody></table>';
    }

    let cardHtml =
      '<div class="os-table-card" contenteditable="false" data-t-start="' + (tStart ?? 0) + '" data-t-end="' + (tEnd ?? 0) + '">' +
        '<div class="os-table-bar" contenteditable="false">' +
          '<span class="os-table-tag">⊞ Table · ' + headers.length + '×' + (rows.length + 1) + '</span>' +
          '<div class="os-table-actions">' +
            '<button type="button" class="os-tbl-btn" data-t-act="add-row">+ Row</button>' +
            '<button type="button" class="os-tbl-btn" data-t-act="add-col">+ Col</button>' +
            '<button type="button" class="os-tbl-btn" data-t-act="del-row">− Row</button>' +
            '<button type="button" class="os-tbl-btn" data-t-act="del-col">− Col</button>' +
            '<button type="button" class="os-tbl-btn" data-t-act="grid">⊞ Grid</button>' +
          '</div>' +
        '</div>' +
        '<div class="os-table-scroll"><table><thead><tr>';

    headers.forEach((h, cIdx) => {
      cardHtml += '<th contenteditable="true" data-r="-1" data-c="' + cIdx + '">' + escHtml(h) + '</th>';
    });
    cardHtml += '</tr></thead><tbody>';
    rows.forEach((cells, rIdx) => {
      cardHtml += '<tr>';
      headers.forEach((_, cIdx) => {
        cardHtml += '<td contenteditable="true" data-r="' + rIdx + '" data-c="' + cIdx + '">' + escHtml(cells[cIdx] || '') + '</td>';
      });
      cardHtml += '</tr>';
    });
    return cardHtml + '</tbody></table></div></div>';
  }

  // Upgraded Editorial Markdown & Structural Table Renderer
  function renderMarkdown(raw, opts) {
    const readOnly = Boolean(opts && opts.readOnly);
    const trimmedRaw = String(raw || '');
    if (!trimmedRaw.trim() && !readOnly && prefs.mode === 'doc') {
      return '';
    }

    const resId =
      (window.Omni && window.Omni.PdfReader && window.Omni.PdfReader.getCurrent().resourceId) || '';

    const inlineFormat = (txt) => {
      let s = escHtml(txt);
      s = s
        .replace(/&lt;u&gt;(.+?)&lt;\/u&gt;/g, '<u>$1</u>')
        .replace(/&lt;mark class=&quot;hl-(mint|rose|sky)&quot;&gt;(.+?)&lt;\/mark&gt;/g, '<mark class="hl-$1">$2</mark>');

      return s
        .replace(/==(.+?)==/g, '<mark>$1</mark>')
        .replace(/~~(.+?)~~/g, '<del>$1</del>')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\[p\.\s*(\d+)\]/g, (_, p) =>
          '<span class="omni-jump-badge" data-jump-pdf="' + resId + ':' + p + '">[p. ' + p + ']</span>'
        )
        .replace(/\[(\d{1,2}:\d{2})\]/g, (_, t) => {
          const parts = t.split(':').map(Number);
          const sec = parts[0] * 60 + parts[1];
          return '<span class="omni-jump-badge" data-jump-media=":' + sec + '">[' + t + ']</span>';
        });
    };

    const lines = trimmedRaw.split('\n');
    const out = [];
    let inDetails = false;
    let inCode = false;
    let codeBuf = [];
    let listType = null;
    let endedWithTable = false;

    const closeList = () => {
      if (listType === 'ul') out.push('</ul>');
      if (listType === 'ol') out.push('</ol>');
      listType = null;
    };

    const closeDetails = () => {
      if (inDetails) {
        out.push('</div></details>');
        inDetails = false;
      }
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      endedWithTable = false;

      if (line.trim().startsWith('```')) {
        closeList();
        if (!inCode) {
          inCode = true;
          codeBuf = [];
        } else {
          out.push('<pre><code>' + escHtml(codeBuf.join('\n')) + '</code></pre>');
          inCode = false;
        }
        continue;
      }

      if (inCode) {
        codeBuf.push(line);
        continue;
      }

      if (line.trim().includes('|') && i + 1 < lines.length && isTableSeparatorRow(lines[i + 1])) {
        closeList();
        closeDetails();
        const tStart = i;
        const headers = splitTableCells(line);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
          bodyRows.push(splitTableCells(lines[i]));
          i++;
        }
        const tEnd = i - 1;
        i--;
        out.push(buildTableCardHtml(headers, bodyRows, tStart, tEnd, readOnly));
        endedWithTable = true;
        continue;
      }

      if (line.startsWith('??? ')) {
        closeList();
        closeDetails();
        out.push('<details><summary>' + inlineFormat(line.slice(4)) + '</summary><div style="margin-top:6px;">');
        inDetails = true;
        continue;
      }

      if (inDetails && (line.trim() === '' || line.startsWith('#'))) closeDetails();

      if (/^---+$/.test(line.trim())) {
        closeList();
        out.push('<hr />');
        continue;
      }

      if (line.startsWith('### ')) {
        closeList();
        const cls = line.includes('#trap') ? ' class="os-trap-callout"' : '';
        out.push('<h4' + cls + '>' + inlineFormat(line.slice(4)) + '</h4>');
        continue;
      }
      if (line.startsWith('## ')) {
        closeList();
        out.push('<h3>' + inlineFormat(line.slice(3)) + '</h3>');
        continue;
      }
      if (line.startsWith('# ')) {
        closeList();
        out.push('<h2>' + inlineFormat(line.slice(2)) + '</h2>');
        continue;
      }

      if (line.startsWith('> ')) {
        closeList();
        out.push('<blockquote>' + inlineFormat(line.slice(2)) + '</blockquote>');
        continue;
      }

      const taskMatch = line.match(/^\s*- \[( |x|X)\] (.*)$/);
      if (taskMatch) {
        closeList();
        const checked = taskMatch[1].toLowerCase() === 'x';
        out.push(
          '<label class="os-md-task' + (checked ? ' checked' : '') + '">' +
            '<input type="checkbox" class="os-md-checkbox" data-line-index="' + i + '"' + (checked ? ' checked' : '') + ' />' +
            '<span>' + inlineFormat(taskMatch[2]) + '</span>' +
          '</label>'
        );
        continue;
      }

      const ulMatch = line.match(/^\s*[-*] (.*)$/);
      if (ulMatch) {
        if (listType !== 'ul') {
          closeList();
          out.push('<ul>');
          listType = 'ul';
        }
        out.push('<li>' + inlineFormat(ulMatch[1]) + '</li>');
        continue;
      }

      const olMatch = line.match(/^\s*\d+\. (.*)$/);
      if (olMatch) {
        if (listType !== 'ol') {
          closeList();
          out.push('<ol>');
          listType = 'ol';
        }
        out.push('<li>' + inlineFormat(olMatch[1]) + '</li>');
        continue;
      }

      closeList();
      if (line.includes('#trap')) {
        out.push('<div class="os-trap-callout">' + inlineFormat(line) + '</div>');
      } else if (!line.trim()) {
        out.push('<p><br></p>');
      } else {
        out.push('<p>' + inlineFormat(line) + '</p>');
      }
    }

    if (inCode) out.push('<pre><code>' + escHtml(codeBuf.join('\n')) + '</code></pre>');
    closeList();
    closeDetails();
    if (!readOnly && prefs.mode === 'doc' && endedWithTable) {
      out.push('<p><br></p>');
    }
    return out.join('');
  }

  // DOM -> Markdown Serializer for Visual Doc Mode
  function serializeInlineNode(node) {
    if (!node) return '';
    if (node.nodeType === 3) {
      return (node.nodeValue || '').replace(/\u00a0/g, ' ');
    }
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toUpperCase();
    if (tag === 'BR') return '\n';
    if (node.classList && node.classList.contains('omni-jump-badge')) {
      return node.textContent || '';
    }
    const inner = Array.from(node.childNodes).map(serializeInlineNode).join('');
    if (!inner && tag !== 'IMG') return '';

    switch (tag) {
      case 'STRONG':
      case 'B':
        return '**' + inner + '**';
      case 'EM':
      case 'I':
        return '*' + inner + '*';
      case 'U':
        return '<u>' + inner + '</u>';
      case 'DEL':
      case 'S':
      case 'STRIKE':
        return '~~' + inner + '~~';
      case 'MARK':
        if (node.classList.contains('hl-mint')) return '<mark class="hl-mint">' + inner + '</mark>';
        if (node.classList.contains('hl-rose')) return '<mark class="hl-rose">' + inner + '</mark>';
        if (node.classList.contains('hl-sky')) return '<mark class="hl-sky">' + inner + '</mark>';
        return '==' + inner + '==';
      case 'CODE':
        return '`' + inner + '`';
      default:
        return inner;
    }
  }

  function serializeDocToMarkdown(root) {
    const blocks = [];
    Array.from(root.childNodes).forEach((node) => {
      if (node.nodeType === 3) {
        const txt = (node.nodeValue || '').replace(/\u00a0/g, ' ').trim();
        if (txt) blocks.push(txt);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toUpperCase();

      if (node.classList && node.classList.contains('os-table-card')) {
        const headers = Array.from(node.querySelectorAll('thead th')).map((th) => th.innerText);
        const rows = Array.from(node.querySelectorAll('tbody tr')).map((tr) =>
          Array.from(tr.querySelectorAll('td')).map((td) => td.innerText)
        );
        blocks.push(serializeTableToMarkdown(headers, rows));
        return;
      }

      if (tag === 'TABLE') {
        const headers = Array.from(node.querySelectorAll('thead th')).map((th) => th.innerText);
        const rows = Array.from(node.querySelectorAll('tbody tr')).map((tr) =>
          Array.from(tr.querySelectorAll('td')).map((td) => td.innerText)
        );
        blocks.push(serializeTableToMarkdown(headers, rows));
        return;
      }

      if (tag === 'H1' || tag === 'H2') {
        blocks.push('# ' + serializeInlineNode(node).trim());
        return;
      }
      if (tag === 'H3') {
        blocks.push('## ' + serializeInlineNode(node).trim());
        return;
      }
      if (tag === 'H4') {
        const txt = serializeInlineNode(node).trim();
        if (node.classList.contains('os-trap-callout') && !txt.includes('#trap')) {
          blocks.push('### #trap ' + txt);
        } else {
          blocks.push('### ' + txt);
        }
        return;
      }
      if (tag === 'BLOCKQUOTE') {
        blocks.push('> ' + serializeInlineNode(node).trim());
        return;
      }
      if (tag === 'PRE') {
        blocks.push('```\n' + (node.textContent || '').replace(/\n+$/, '') + '\n```');
        return;
      }
      if (tag === 'HR') {
        blocks.push('---');
        return;
      }
      if (tag === 'DETAILS') {
        const sum = node.querySelector('summary');
        const bodyDiv = node.querySelector('div');
        const q = sum ? sum.innerText.trim() : 'Question';
        const ans = bodyDiv ? serializeDocToMarkdown(bodyDiv).trim() : '';
        blocks.push('??? ' + q + (ans ? '\n' + ans : ''));
        return;
      }
      if (tag === 'LABEL' && node.classList.contains('os-md-task')) {
        const cb = node.querySelector('input[type="checkbox"]');
        const span = node.querySelector('span');
        const txt = span ? serializeInlineNode(span).trim() : serializeInlineNode(node).trim();
        blocks.push((cb && cb.checked ? '- [x] ' : '- [ ] ') + txt);
        return;
      }
      if (tag === 'UL') {
        Array.from(node.children).forEach((li) => {
          blocks.push('- ' + serializeInlineNode(li).trim());
        });
        return;
      }
      if (tag === 'OL') {
        Array.from(node.children).forEach((li, idx) => {
          blocks.push((idx + 1) + '. ' + serializeInlineNode(li).trim());
        });
        return;
      }
      if (tag === 'P' || tag === 'DIV') {
        const inline = serializeInlineNode(node).replace(/\n+$/, '');
        blocks.push(inline.trim() ? inline : '');
        return;
      }
      const fallback = serializeInlineNode(node).trim();
      if (fallback) blocks.push(fallback);
    });

    while (blocks.length && blocks[blocks.length - 1] === '') blocks.pop();
    return blocks.join('\n');
  }

  function syncDocToTextarea(immediate) {
    const ta = document.getElementById('quickPadTextarea');
    const rv = document.getElementById('quickPadRendered');
    if (!ta || !rv || prefs.mode !== 'doc') return;

    const run = () => {
      const md = serializeDocToMarkdown(rv);
      if (md !== ta.value) {
        isSyncingFromDoc = true;
        ta.value = md;
        if (typeof window.saveQuickPadDebounced === 'function') {
          window.saveQuickPadDebounced();
        }
        scheduleSqliteMirror(Boolean(immediate));
        updateStatsDisplay(md, ta);
        isSyncingFromDoc = false;
      }
    };

    clearTimeout(docSyncTimer);
    if (immediate) run();
    else docSyncTimer = setTimeout(run, 160);
  }

  function updateStatsDisplay(text, ta) {
    const statsEl = document.getElementById('osEditorStats');
    const cursorEl = document.getElementById('osEditorCursor');
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const mins = Math.max(1, Math.ceil(words / 180));
    if (statsEl) {
      statsEl.textContent = words + ' words · ' + text.length + ' chars · ~' + (words ? mins : 0) + 'm read';
    }
    if (cursorEl) {
      if (prefs.mode === 'doc') {
        cursorEl.textContent = 'Visual Doc';
      } else if (ta) {
        const pos = ta.selectionStart || 0;
        const upToCursor = text.slice(0, pos);
        const lines = upToCursor.split('\n');
        cursorEl.textContent = 'Ln ' + lines.length + ', Col ' + (lines[lines.length - 1].length + 1);
      }
    }
  }

  // Slash Menu (for Markdown & Split modes)
  function updateSlashMenu(ta) {
    const menu = document.getElementById('osSlashMenu');
    if (!menu) return;
    const pos = ta.selectionStart;
    if (pos !== ta.selectionEnd) {
      closeSlashMenu();
      return;
    }

    const before = ta.value.slice(0, pos);
    const match = before.match(/(?:^|\s)(\/[a-z0-9]*)$/i);
    if (!match) {
      closeSlashMenu();
      return;
    }

    const query = match[1].toLowerCase();
    const filtered = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(query) || c.title.toLowerCase().includes(query.slice(1)));
    if (!filtered.length) {
      closeSlashMenu();
      return;
    }

    slashState = { open: true, startIdx: pos - match[1].length, query, activeIdx: 0, filtered };
    renderSlashMenu(menu, ta);
    menu.classList.add('open');
  }

  function renderSlashMenu(menu, ta) {
    menu.innerHTML = slashState.filtered
      .map(
        (item, idx) =>
          '<button type="button" class="os-slash-item' + (idx === slashState.activeIdx ? ' active' : '') + '" data-slash-idx="' + idx + '">' +
            '<div><div class="os-slash-title">' + item.title + '</div><div class="os-slash-desc">' + item.desc + '</div></div>' +
            '<span class="os-slash-cmd">' + item.cmd + '</span>' +
          '</button>'
      )
      .join('');

    menu.querySelectorAll('.os-slash-item').forEach((btn) => {
      btn.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        applySlashItem(ta, Number(btn.dataset.slashIdx));
      });
    });
  }

  function closeSlashMenu() {
    slashState.open = false;
    const menu = document.getElementById('osSlashMenu');
    if (menu) menu.classList.remove('open');
  }

  function applySlashItem(ta, idx) {
    const item = slashState.filtered[idx];
    if (!item) return;
    const start = slashState.startIdx;
    const end = ta.selectionStart;
    closeSlashMenu();

    if (item.action === 'timestamp') {
      replaceRangeUndoSafe(ta, start, end, '', 0, 0);
      if (window.Omni && typeof window.Omni.insertMediaTimestamp === 'function') window.Omni.insertMediaTimestamp();
      return;
    }
    if (item.action === 'table') {
      replaceRangeUndoSafe(ta, start, end, '', 0, 0);
      openTableDesigner(ta, null);
      return;
    }

    const off = typeof item.cursorOffset === 'number' ? item.cursorOffset : item.insert.length;
    replaceRangeUndoSafe(ta, start, end, item.insert, off, off);
  }

  // Visual Table Card In-Place Mutators
  function readTableCardData(card) {
    const headers = Array.from(card.querySelectorAll('thead th')).map((th) => th.innerText);
    const rows = Array.from(card.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.innerText)
    );
    return {
      card,
      startLine: Number(card.dataset.tStart),
      endLine: Number(card.dataset.tEnd),
      headers,
      rows,
    };
  }

  function updateTableCardBadge(card) {
    const cols = card.querySelectorAll('thead th').length;
    const rows = card.querySelectorAll('tbody tr').length + 1;
    const tag = card.querySelector('.os-table-tag');
    if (tag) tag.textContent = '⊞ Table · ' + cols + '×' + rows;
  }

  function mutateTableCardDom(card, action, focusNewCell) {
    const headTr = card.querySelector('thead tr');
    const tbody = card.querySelector('tbody');
    if (!headTr || !tbody) return;
    const colCount = headTr.children.length;

    if (action === 'add-row') {
      const rIdx = tbody.children.length;
      const tr = document.createElement('tr');
      for (let c = 0; c < colCount; c++) {
        const td = document.createElement('td');
        td.contentEditable = 'true';
        td.dataset.r = String(rIdx);
        td.dataset.c = String(c);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
      if (focusNewCell && tr.firstElementChild) tr.firstElementChild.focus();
    } else if (action === 'add-col') {
      const cIdx = colCount;
      const th = document.createElement('th');
      th.contentEditable = 'true';
      th.dataset.r = '-1';
      th.dataset.c = String(cIdx);
      th.textContent = 'Col ' + (cIdx + 1);
      headTr.appendChild(th);
      Array.from(tbody.children).forEach((tr, rIdx) => {
        const td = document.createElement('td');
        td.contentEditable = 'true';
        td.dataset.r = String(rIdx);
        td.dataset.c = String(cIdx);
        tr.appendChild(td);
      });
      if (focusNewCell) th.focus();
    } else if (action === 'del-row') {
      if (tbody.children.length > 1) tbody.removeChild(tbody.lastElementChild);
    } else if (action === 'del-col') {
      if (colCount > 2) {
        headTr.removeChild(headTr.lastElementChild);
        Array.from(tbody.children).forEach((tr) => {
          if (tr.lastElementChild) tr.removeChild(tr.lastElementChild);
        });
      }
    }
    updateTableCardBadge(card);
  }

  function syncTableCardToTextarea(ta, card) {
    if (prefs.mode === 'doc') {
      syncDocToTextarea(false);
      return;
    }
    const { startLine, endLine, headers, rows } = readTableCardData(card);
    if (Number.isNaN(startLine) || Number.isNaN(endLine)) return;
    const md = serializeTableToMarkdown(headers, rows);
    const newLineCount = md.split('\n').length;
    card.dataset.tEnd = String(startLine + newLineCount - 1);
    replaceLinesInTextarea(ta, startLine, endLine, md, false);
  }

  // Visual Table Designer Modal
  function ensureTableModalDom() {
    let backdrop = document.getElementById('osTableModalBackdrop');
    if (backdrop) return backdrop;

    backdrop = document.createElement('div');
    backdrop.className = 'os-table-modal-backdrop';
    backdrop.id = 'osTableModalBackdrop';
    backdrop.innerHTML =
      '<div class="os-table-modal" role="dialog" aria-label="Visual Table Designer">' +
        '<div class="os-table-modal-head">' +
          '<strong id="osTableModalTitle">⊞ Visual Table Designer</strong>' +
          '<button type="button" class="os-ed-btn" id="osTblModalClose">✕</button>' +
        '</div>' +
        '<div class="os-table-modal-body">' +
          '<div class="os-table-presets">' +
            '<span style="font-size:0.72rem;font-weight:700;color:var(--ink-muted);">Presets:</span>' +
            '<button type="button" class="os-tbl-btn" data-preset="compare2">2-Col Compare</button>' +
            '<button type="button" class="os-tbl-btn" data-preset="matrix3">3-Col Matrix</button>' +
            '<button type="button" class="os-tbl-btn" data-preset="proscons">Pros &amp; Cons</button>' +
            '<button type="button" class="os-tbl-btn" data-preset="formula">Formula Sheet</button>' +
            '<span style="flex:1;"></span>' +
            '<button type="button" class="os-tbl-btn" id="osGridAddRow">+ Row</button>' +
            '<button type="button" class="os-tbl-btn" id="osGridAddCol">+ Col</button>' +
            '<button type="button" class="os-tbl-btn" id="osGridDelRow">− Row</button>' +
            '<button type="button" class="os-tbl-btn" id="osGridDelCol">− Col</button>' +
          '</div>' +
          '<div class="os-grid-editor-wrap" id="osGridEditorWrap"></div>' +
        '</div>' +
        '<div class="os-table-modal-foot">' +
          '<span style="font-size:0.72rem;color:var(--ink-muted);">Tip: Press Tab between cells · Ctrl+Enter to save</span>' +
          '<div style="display:flex;gap:8px;">' +
            '<button type="button" class="os-ed-btn" id="osTblModalCancel">Cancel</button>' +
            '<button type="button" class="os-ed-btn active" id="osTblModalSave">Insert Table</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(backdrop);
    return backdrop;
  }

  function insertHtmlAtDocCaret(rv, htmlStr) {
    rv.focus();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !rv.contains(sel.anchorNode)) {
      rv.insertAdjacentHTML('beforeend', htmlStr);
      return;
    }
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const temp = document.createElement('div');
    temp.innerHTML = htmlStr;
    const frag = document.createDocumentFragment();
    let lastNode = null;
    while (temp.firstChild) {
      lastNode = frag.appendChild(temp.firstChild);
    }
    range.insertNode(frag);
    if (lastNode) {
      const r2 = document.createRange();
      r2.setStartAfter(lastNode);
      r2.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r2);
    }
  }

  function openTableDesigner(ta, existingRange) {
    const rv = document.getElementById('quickPadRendered');
    const backdrop = ensureTableModalDom();
    const wrap = document.getElementById('osGridEditorWrap');
    const titleEl = document.getElementById('osTableModalTitle');
    const saveBtn = document.getElementById('osTblModalSave');

    // In Doc mode, check if caret is inside an existing .os-table-card
    let docCard = existingRange && existingRange.card ? existingRange.card : null;
    if (!existingRange && prefs.mode === 'doc') {
      const sel = window.getSelection();
      const anchorEl = sel && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
      docCard = anchorEl && anchorEl.closest('.os-table-card');
      if (docCard) existingRange = readTableCardData(docCard);
    } else if (!existingRange && prefs.mode !== 'doc') {
      const lines = ta.value.split('\n');
      const cursorLine = ta.value.slice(0, ta.selectionStart).split('\n').length - 1;
      existingRange = findTableAtLine(lines, cursorLine);
    }

    let state = existingRange
      ? { headers: existingRange.headers.slice(), rows: existingRange.rows.map((r) => r.slice()), range: existingRange }
      : { headers: ['Dimension', 'Concept A', 'Concept B'], rows: [['Definition', '', ''], ['Key Difference', '', '']], range: null };

    titleEl.textContent = state.range ? '⊞ Edit Table in Grid' : '⊞ Visual Table Designer';
    saveBtn.textContent = state.range ? 'Update Table' : 'Insert Table';

    function escAttr(v) {
      return String(v || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function readGridInputs() {
      const thInputs = Array.from(wrap.querySelectorAll('thead input'));
      if (thInputs.length) state.headers = thInputs.map((inp) => inp.value);
      const trs = Array.from(wrap.querySelectorAll('tbody tr'));
      if (trs.length) state.rows = trs.map((tr) => Array.from(tr.querySelectorAll('input')).map((inp) => inp.value));
    }

    function renderGrid(focusRow, focusCol) {
      const cols = Math.max(2, state.headers.length);
      let html = '<table class="os-grid-editor"><thead><tr>';
      for (let c = 0; c < cols; c++) {
        html += '<th><input type="text" class="os-grid-cell-input" data-gr="-1" data-gc="' + c + '" value="' + escAttr(state.headers[c] || '') + '" placeholder="Header ' + (c + 1) + '" /></th>';
      }
      html += '</tr></thead><tbody>';
      state.rows.forEach((row, r) => {
        html += '<tr>';
        for (let c = 0; c < cols; c++) {
          html += '<td><input type="text" class="os-grid-cell-input" data-gr="' + r + '" data-gc="' + c + '" value="' + escAttr(row[c] || '') + '" placeholder="..." /></td>';
        }
        html += '</tr>';
      });
      html += '</tbody></table>';
      wrap.innerHTML = html;

      if (typeof focusRow === 'number' && typeof focusCol === 'number') {
        const target = wrap.querySelector('input[data-gr="' + focusRow + '"][data-gc="' + focusCol + '"]');
        if (target) {
          target.focus();
          target.select();
        }
      }
    }

    function closeModal() {
      backdrop.classList.remove('open');
      if (prefs.mode === 'doc' && rv) rv.focus();
      else if (prefs.mode !== 'doc') ta.focus();
    }

    function commitTable() {
      readGridInputs();
      backdrop.classList.remove('open');

      if (prefs.mode === 'doc' && rv) {
        const html = buildTableCardHtml(state.headers, state.rows, 0, 0, false);
        if (docCard) {
          const temp = document.createElement('div');
          temp.innerHTML = html;
          docCard.replaceWith(temp.firstElementChild);
        } else {
          insertHtmlAtDocCaret(rv, html + '<p><br></p>');
        }
        syncDocToTextarea(true);
      } else {
        const md = serializeTableToMarkdown(state.headers, state.rows);
        if (state.range) {
          replaceLinesInTextarea(ta, state.range.startLine, state.range.endLine, md, true);
        } else {
          const prefix = ta.value && !ta.value.endsWith('\n') ? '\n\n' : '';
          replaceRangeUndoSafe(ta, ta.selectionStart, ta.selectionEnd, prefix + md + '\n', (prefix + md + '\n').length, (prefix + md + '\n').length);
        }
      }
      toast(state.range ? 'Table updated' : 'Structured table inserted', 'success');
    }

    backdrop.onclick = (e) => { if (e.target === backdrop) closeModal(); };
    document.getElementById('osTblModalClose').onclick = closeModal;
    document.getElementById('osTblModalCancel').onclick = closeModal;
    saveBtn.onclick = commitTable;

    document.getElementById('osGridAddRow').onclick = () => {
      readGridInputs();
      state.rows.push(Array(state.headers.length).fill(''));
      renderGrid(state.rows.length - 1, 0);
    };
    document.getElementById('osGridAddCol').onclick = () => {
      readGridInputs();
      state.headers.push('Col ' + (state.headers.length + 1));
      state.rows.forEach((r) => r.push(''));
      renderGrid(-1, state.headers.length - 1);
    };
    document.getElementById('osGridDelRow').onclick = () => {
      readGridInputs();
      if (state.rows.length > 1) {
        state.rows.pop();
        renderGrid(state.rows.length - 1, 0);
      }
    };
    document.getElementById('osGridDelCol').onclick = () => {
      readGridInputs();
      if (state.headers.length > 2) {
        state.headers.pop();
        state.rows.forEach((r) => r.pop());
        renderGrid(-1, state.headers.length - 1);
      }
    };

    backdrop.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.onclick = () => {
        const p = btn.dataset.preset;
        if (p === 'compare2') {
          state.headers = ['Aspect', 'Option A', 'Option B'];
          state.rows = [['Meaning', '', ''], ['Example', '', '']];
        } else if (p === 'matrix3') {
          state.headers = ['Factor', 'Short Run', 'Long Run', 'Exam Tip'];
          state.rows = [['Cost', '', '', ''], ['Capacity', '', '', '']];
        } else if (p === 'proscons') {
          state.headers = ['Advantages (Pros)', 'Limitations (Cons)'];
          state.rows = [['', ''], ['', '']];
        } else if (p === 'formula') {
          state.headers = ['Term / Symbol', 'Meaning', 'Unit'];
          state.rows = [['', '', ''], ['', '', '']];
        }
        renderGrid(-1, 0);
      };
    });

    wrap.onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); commitTable(); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
      if (e.key === 'Tab') {
        const inputs = Array.from(wrap.querySelectorAll('.os-grid-cell-input'));
        if (inputs.indexOf(document.activeElement) === inputs.length - 1 && !e.shiftKey) {
          e.preventDefault();
          readGridInputs();
          state.rows.push(Array(state.headers.length).fill(''));
          renderGrid(state.rows.length - 1, 0);
        }
      }
    };

    renderGrid(-1, 0);
    backdrop.classList.add('open');
  }

  // Visual Doc Mode Formatting Commands
  function wrapDocSelectionTag(rv, tagName, className, placeholder) {
    rv.focus();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !rv.contains(sel.anchorNode)) return;
    const range = sel.getRangeAt(0);
    const el = document.createElement(tagName);
    if (className) el.className = className;
    if (range.collapsed) {
      el.textContent = placeholder || 'text';
      range.insertNode(el);
      const r2 = document.createRange();
      r2.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(r2);
    } else {
      const frag = range.extractContents();
      el.appendChild(frag);
      range.insertNode(el);
    }
    syncDocToTextarea(false);
  }

  function execDocFormat(fmt, ta, rv) {
    rv.focus();
    switch (fmt) {
      case 'undo': document.execCommand('undo'); syncDocToTextarea(false); break;
      case 'redo': document.execCommand('redo'); syncDocToTextarea(false); break;
      case 'h1': document.execCommand('formatBlock', false, 'h2'); syncDocToTextarea(false); break;
      case 'h2': document.execCommand('formatBlock', false, 'h3'); syncDocToTextarea(false); break;
      case 'bold': document.execCommand('bold'); syncDocToTextarea(false); break;
      case 'italic': document.execCommand('italic'); syncDocToTextarea(false); break;
      case 'underline': document.execCommand('underline'); syncDocToTextarea(false); break;
      case 'strike': document.execCommand('strikeThrough'); syncDocToTextarea(false); break;
      case 'highlight': wrapDocSelectionTag(rv, 'mark', '', 'highlight'); break;
      case 'hl-mint': wrapDocSelectionTag(rv, 'mark', 'hl-mint', 'key point'); break;
      case 'hl-rose': wrapDocSelectionTag(rv, 'mark', 'hl-rose', 'trap'); break;
      case 'hl-sky': wrapDocSelectionTag(rv, 'mark', 'hl-sky', 'definition'); break;
      case 'code': wrapDocSelectionTag(rv, 'code', '', 'code'); break;
      case 'bullet': document.execCommand('insertUnorderedList'); syncDocToTextarea(false); break;
      case 'num': document.execCommand('insertOrderedList'); syncDocToTextarea(false); break;
      case 'task':
        insertHtmlAtDocCaret(rv, '<label class="os-md-task"><input type="checkbox" class="os-md-checkbox" /><span>Task item</span></label><p><br></p>');
        syncDocToTextarea(false);
        break;
      case 'quote': document.execCommand('formatBlock', false, 'blockquote'); syncDocToTextarea(false); break;
      case 'qa':
        insertHtmlAtDocCaret(rv, '<details open><summary>Question</summary><div style="margin-top:6px;">Answer here...</div></details><p><br></p>');
        syncDocToTextarea(false);
        break;
      case 'trap':
        insertHtmlAtDocCaret(rv, '<h4 class="os-trap-callout">#trap Exam Trap</h4><p><br></p>');
        syncDocToTextarea(false);
        break;
      case 'table':
        openTableDesigner(ta, null);
        break;
    }
  }

  // Find & Replace Bar Logic
  function computeFindMatches(ta, query) {
    findState.matches = [];
    if (!query) {
      findState.activeIdx = -1;
      updateFindCount();
      return;
    }
    const hay = ta.value.toLowerCase();
    const needle = query.toLowerCase();
    let idx = 0;
    while ((idx = hay.indexOf(needle, idx)) !== -1) {
      findState.matches.push({ start: idx, end: idx + needle.length });
      idx += Math.max(1, needle.length);
    }
    if (findState.matches.length) {
      if (findState.activeIdx < 0 || findState.activeIdx >= findState.matches.length) findState.activeIdx = 0;
    } else {
      findState.activeIdx = -1;
    }
    updateFindCount();
  }

  function updateFindCount() {
    const el = document.getElementById('osFindCount');
    if (!el) return;
    const total = findState.matches.length;
    el.textContent = total ? (findState.activeIdx + 1) + '/' + total : '0/0';
  }

  function jumpToFindMatch(ta, delta) {
    const findInput = document.getElementById('osFindInput');
    if (!findInput || !findInput.value) return;
    if (prefs.mode === 'doc') {
      computeFindMatches(ta, findInput.value);
      if (findState.matches.length) {
        findState.activeIdx = (findState.activeIdx + delta + findState.matches.length) % findState.matches.length;
        updateFindCount();
      }
      window.find(findInput.value, false, delta < 0, true, false, false, false);
      return;
    }
    computeFindMatches(ta, findInput.value);
    const total = findState.matches.length;
    if (!total) return;

    findState.activeIdx = (findState.activeIdx + delta + total) % total;
    const m = findState.matches[findState.activeIdx];
    ta.focus();
    ta.setSelectionRange(m.start, m.end);
    updateFindCount();
  }

  function openFindBar(ta, focusReplace) {
    const bar = document.getElementById('osFindBar');
    const findInput = document.getElementById('osFindInput');
    const repInput = document.getElementById('osReplaceInput');
    if (!bar || !findInput) return;
    findState.open = true;
    bar.classList.add('open');

    let sel = '';
    if (prefs.mode === 'doc') {
      sel = String(window.getSelection() || '').trim();
    } else {
      sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    }
    if (sel && !sel.includes('\n') && sel.length < 80) findInput.value = sel;
    computeFindMatches(ta, findInput.value);
    if (focusReplace && repInput) {
      repInput.focus();
      repInput.select();
    } else {
      findInput.focus();
      findInput.select();
    }
  }

  function closeFindBar(ta) {
    const bar = document.getElementById('osFindBar');
    const rv = document.getElementById('quickPadRendered');
    findState.open = false;
    if (bar) bar.classList.remove('open');
    if (prefs.mode === 'doc' && rv) rv.focus();
    else if (prefs.mode !== 'doc' && ta) ta.focus();
  }

  function printNotes() {
    const ta = document.getElementById('quickPadTextarea');
    if (!ta || !ta.value.trim()) {
      toast('Write some notes before printing', 'warn');
      return;
    }
    const badge = (document.getElementById('notesContextBadge')?.textContent || 'OmniStudy Notes').trim();
    const htmlBody = renderMarkdown(ta.value, { readOnly: true });
    const win = window.open('', '_blank', 'width=900,height=720');
    if (!win) {
      toast('Allow popups to print study sheet', 'warn');
      return;
    }
    win.document.write(
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + badge + '</title>' +
      '<style>' +
        'body{font-family:"Segoe UI",system-ui,sans-serif;max-width:780px;margin:32px auto;padding:0 20px;color:#1b1e23;line-height:1.68;}' +
        'h1,h2,h3,h4{font-family:Georgia,serif;margin:18px 0 8px;}' +
        'h2{border-bottom:1px solid #d5cfc0;padding-bottom:4px;}' +
        'table{width:100%;border-collapse:collapse;margin:12px 0;}th,td{border:1px solid #d5cfc0;padding:8px 10px;text-align:left;}th{background:#f3efe4;}' +
        'blockquote{border-left:3px solid #3b5bdb;padding:6px 12px;background:#f8f5ec;margin:10px 0;}' +
        'mark{background:#fde68a;padding:0 3px;}' +
        'code{font-family:Consolas,monospace;background:#f3efe4;padding:1px 4px;border-radius:4px;}' +
        '.os-trap-callout{border:1px solid #c62828;background:#fef2f2;padding:8px 10px;border-radius:6px;}' +
        'details{border:1px solid #d5cfc0;padding:8px 10px;border-radius:6px;margin:8px 0;}' +
        '@media print{body{margin:10mm auto;}}' +
      '</style></head><body>' +
      '<div style="font-size:12px;color:#5a616e;margin-bottom:14px;">' + badge + '</div>' +
      htmlBody +
      '</body></html>'
    );
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 200);
  }

  function refreshLiveViews() {
    const ta = document.getElementById('quickPadTextarea');
    const rv = document.getElementById('quickPadRendered');
    if (!ta) return;

    const text = ta.value || '';
    updateStatsDisplay(text, ta);

    const tblBtn = document.getElementById('osTableEditPill');
    if (tblBtn && prefs.mode !== 'doc') {
      const pos = ta.selectionStart || 0;
      const ln = text.slice(0, pos).split('\n').length;
      const insideTbl = Boolean(findTableAtLine(text.split('\n'), ln - 1));
      tblBtn.classList.toggle('visible', insideTbl);
    } else if (tblBtn) {
      tblBtn.classList.remove('visible');
    }

    if (rv && prefs.mode !== 'markdown' && !isEditingTableCell && !isSyncingFromDoc) {
      rv.innerHTML = renderMarkdown(text);
    }

    if (findState.open) {
      const findInput = document.getElementById('osFindInput');
      if (findInput) computeFindMatches(ta, findInput.value);
    }
  }

  function applyEditorPrefs(vp, ta) {
    if (!vp || !ta) return;
    const rv = document.getElementById('quickPadRendered');
    vp.style.setProperty('--os-ed-font', FONTS[prefs.font] || FONTS.sans);
    vp.style.setProperty('--os-ed-size', prefs.size + 'px');

    const body = document.getElementById('osEditorBody');
    if (body) {
      body.classList.remove('mode-doc', 'mode-markdown', 'mode-split');
      body.classList.add('mode-' + prefs.mode);
    }

    if (rv) {
      const isDoc = prefs.mode === 'doc';
      rv.contentEditable = isDoc ? 'true' : 'false';
      rv.spellcheck = isDoc;
      rv.setAttribute('data-placeholder', 'Start typing your Word-style notes, or click ⊞ Table to insert a structured table...');
    }

    document.querySelectorAll('.os-ed-seg-btn[data-ed-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.edMode === prefs.mode);
    });

    const fontBtn = document.getElementById('osEdFontBtn');
    if (fontBtn) {
      const labels = { sans: 'Sans', serif: 'Serif', mono: 'Mono' };
      fontBtn.textContent = labels[prefs.font] || 'Sans';
    }

    refreshLiveViews();
  }

  function setMode(mode) {
    if (!['doc', 'markdown', 'split'].includes(mode)) return;
    if (prefs.mode === 'doc' && mode !== 'doc') {
      syncDocToTextarea(true);
    }
    prefs.mode = mode;
    savePrefs();
    const vp = document.getElementById('quickPadViewport');
    const ta = document.getElementById('quickPadTextarea');
    const rv = document.getElementById('quickPadRendered');
    applyEditorPrefs(vp, ta);
    if (mode === 'doc' && rv) rv.focus();
    else if (ta) ta.focus();
  }

  function toggleFocusMode(force) {
    const vp = document.getElementById('quickPadViewport');
    const btn = document.getElementById('osEdFocusBtn');
    if (!vp) return;
    const next = typeof force === 'boolean' ? force : !vp.classList.contains('os-editor-focus');
    vp.classList.toggle('os-editor-focus', next);
    if (btn) btn.classList.toggle('active', next);
    const ta = document.getElementById('quickPadTextarea');
    const rv = document.getElementById('quickPadRendered');
    if (prefs.mode === 'doc' && rv) rv.focus();
    else if (ta) ta.focus();
  }

  function exportMarkdown() {
    if (prefs.mode === 'doc') syncDocToTextarea(true);
    const ta = document.getElementById('quickPadTextarea');
    if (!ta || !ta.value.trim()) {
      toast('Write some notes before exporting', 'warn');
      return;
    }
    const { contextKey } = getContextInfo();
    const safeName = contextKey.replace(/[^a-z0-9_-]/gi, '_') + '_notes.md';
    const blob = new Blob([ta.value], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = safeName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast('Exported ' + safeName, 'success');
  }

  function initEditorStudio() {
    const vp = document.getElementById('quickPadViewport');
    const ta = document.getElementById('quickPadTextarea');
    const rv = document.getElementById('quickPadRendered');
    if (!vp || !ta || !rv || vp.dataset.studioMounted === '1') return;
    vp.dataset.studioMounted = '1';

    const oldTopRow = vp.firstElementChild;

    const header = document.createElement('div');
    header.className = 'os-editor-header';

    const topRow = document.createElement('div');
    topRow.className = 'os-editor-toprow';

    if (oldTopRow) {
      const legacyPreviewBtn = document.getElementById('btnToggleTextPreview');
      if (legacyPreviewBtn) legacyPreviewBtn.remove();
      while (oldTopRow.firstChild) topRow.appendChild(oldTopRow.firstChild);
      oldTopRow.remove();
    }

    const modeSwitcher = document.createElement('div');
    modeSwitcher.className = 'os-ed-segmented';
    modeSwitcher.innerHTML =
      '<button type="button" class="os-ed-seg-btn" data-ed-mode="doc" title="Visual Word-style Document (Ctrl+/)">Doc</button>' +
      '<button type="button" class="os-ed-seg-btn" data-ed-mode="markdown" title="Raw Markdown Source (Ctrl+/)">Markdown</button>' +
      '<button type="button" class="os-ed-seg-btn" data-ed-mode="split" title="Side-by-Side Split (Ctrl+/)">Split</button>';
    topRow.appendChild(modeSwitcher);

    const ribbon = document.createElement('div');
    ribbon.className = 'os-editor-ribbon';
    ribbon.innerHTML =
      '<button type="button" class="os-ed-btn" data-fmt="undo" title="Undo (Ctrl+Z)">↩</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="redo" title="Redo (Ctrl+Y)">↪</button>' +
      '<span class="os-ed-sep"></span>' +
      '<button type="button" class="os-ed-btn" data-fmt="h1" title="Heading 1">H1</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="h2" title="Heading 2">H2</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="bold" title="Bold (Ctrl+B)">B</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="italic" title="Italic (Ctrl+I)"><em>I</em></button>' +
      '<button type="button" class="os-ed-btn" data-fmt="underline" title="Underline (Ctrl+U)"><u>U</u></button>' +
      '<button type="button" class="os-ed-btn" data-fmt="strike" title="Strikethrough"><s>S</s></button>' +
      '<button type="button" class="os-ed-btn" data-fmt="highlight" title="Yellow Highlight (Ctrl+Shift+H)">==</button>' +
      '<span class="os-hl-swatches">' +
        '<button type="button" class="os-hl-dot" data-fmt="hl-mint" title="Mint Highlight" style="background:#34d399;"></button>' +
        '<button type="button" class="os-hl-dot" data-fmt="hl-rose" title="Rose Highlight" style="background:#fb7185;"></button>' +
        '<button type="button" class="os-hl-dot" data-fmt="hl-sky" title="Sky Highlight" style="background:#38bdf8;"></button>' +
      '</span>' +
      '<button type="button" class="os-ed-btn" data-fmt="code" title="Inline Code (Ctrl+E)">&lt;&gt;</button>' +
      '<span class="os-ed-sep"></span>' +
      '<button type="button" class="os-ed-btn" data-fmt="bullet" title="Bullet List">• List</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="num" title="Numbered List">1. List</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="task" title="Checklist (Ctrl+Shift+L)">☐ Task</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="table" title="Insert or Edit Visual Table">⊞ Table</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="quote" title="Quote Callout">❝</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="qa" title="Collapsible Q&A (Ctrl+Shift+Q)">???</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="trap" title="Exam Trap (#trap)">#trap</button>' +
      '<span class="os-ed-sep"></span>' +
      '<button type="button" class="os-ed-btn" data-fmt="find" title="Find & Replace (Ctrl+F)">🔍</button>' +
      '<button type="button" class="os-ed-btn" id="osEdFontBtn" title="Switch Editor Font">Sans</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="fontDown" title="Smaller Text">A-</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="fontUp" title="Larger Text">A+</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="print" title="Print / Save PDF">🖨</button>' +
      '<button type="button" class="os-ed-btn" data-fmt="export" title="Download Markdown (.md)">.md</button>' +
      '<button type="button" class="os-ed-btn" id="osEdFocusBtn" data-fmt="focus" title="Focus Writer (Alt+Z)">⛶ Focus</button>';

    const findBar = document.createElement('div');
    findBar.className = 'os-find-bar';
    findBar.id = 'osFindBar';
    findBar.innerHTML =
      '<input type="text" class="os-find-input" id="osFindInput" placeholder="Find in notes..." />' +
      '<span class="os-find-count" id="osFindCount">0/0</span>' +
      '<button type="button" class="os-ed-btn" id="osFindPrev" title="Previous (Shift+Enter)">↑</button>' +
      '<button type="button" class="os-ed-btn" id="osFindNext" title="Next (Enter)">↓</button>' +
      '<input type="text" class="os-find-input" id="osReplaceInput" placeholder="Replace with..." />' +
      '<button type="button" class="os-ed-btn" id="osReplaceOne">Replace</button>' +
      '<button type="button" class="os-ed-btn" id="osReplaceAll">All</button>' +
      '<button type="button" class="os-ed-btn" id="osFindClose" title="Close (Esc)">✕</button>';

    header.appendChild(topRow);
    header.appendChild(ribbon);
    header.appendChild(findBar);

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'os-editor-body mode-' + prefs.mode;
    bodyWrap.id = 'osEditorBody';
    bodyWrap.appendChild(ta);
    bodyWrap.appendChild(rv);

    const slashMenu = document.createElement('div');
    slashMenu.className = 'os-slash-menu';
    slashMenu.id = 'osSlashMenu';

    const statusBar = document.createElement('div');
    statusBar.className = 'os-editor-statusbar';
    statusBar.innerHTML =
      '<div class="os-status-group">' +
        '<span id="osEditorStats">0 words · 0 chars</span>' +
        '<button type="button" class="os-table-edit-pill" id="osTableEditPill" title="Edit this table in Visual Grid Designer">⊞ Edit Table in Grid</button>' +
        '<span><strong>Ctrl+B/I/U</strong> format · <strong>Ctrl+F</strong> find · <strong>Ctrl+S</strong> save</span>' +
      '</div>' +
      '<div class="os-status-group"><span id="osEditorCursor">Visual Doc</span></div>';

    vp.appendChild(header);
    vp.appendChild(bodyWrap);
    vp.appendChild(slashMenu);
    vp.appendChild(statusBar);

    ta.placeholder = 'Raw Markdown source...';

    modeSwitcher.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ed-mode]');
      if (btn) setMode(btn.dataset.edMode);
    });

    ribbon.addEventListener('mousedown', (e) => {
      if (e.target.closest('.os-ed-btn, .os-hl-dot')) e.preventDefault();
    });

    ribbon.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-fmt], #osEdFontBtn');
      if (!btn) return;
      if (btn.id === 'osEdFontBtn') {
        const order = ['sans', 'serif', 'mono'];
        prefs.font = order[(order.indexOf(prefs.font) + 1) % order.length];
        savePrefs();
        applyEditorPrefs(vp, ta);
        return;
      }
      const fmt = btn.dataset.fmt;
      if (fmt === 'find') {
        if (findState.open) closeFindBar(ta);
        else openFindBar(ta, false);
        return;
      }
      if (fmt === 'fontDown') {
        prefs.size = Math.max(13, prefs.size - 1);
        savePrefs();
        applyEditorPrefs(vp, ta);
        return;
      }
      if (fmt === 'fontUp') {
        prefs.size = Math.min(22, prefs.size + 1);
        savePrefs();
        applyEditorPrefs(vp, ta);
        return;
      }
      if (fmt === 'print') { printNotes(); return; }
      if (fmt === 'export') { exportMarkdown(); return; }
      if (fmt === 'focus') { toggleFocusMode(); return; }

      if (prefs.mode === 'doc') {
        execDocFormat(fmt, ta, rv);
        return;
      }

      switch (fmt) {
        case 'undo': ta.focus(); document.execCommand('undo'); refreshLiveViews(); break;
        case 'redo': ta.focus(); document.execCommand('redo'); refreshLiveViews(); break;
        case 'h1': toggleLinePrefix(ta, '# '); break;
        case 'h2': toggleLinePrefix(ta, '## '); break;
        case 'bold': wrapSelection(ta, '**', '**', 'bold'); break;
        case 'italic': wrapSelection(ta, '*', '*', 'italic'); break;
        case 'underline': wrapSelection(ta, '<u>', '</u>', 'underlined'); break;
        case 'strike': wrapSelection(ta, '~~', '~~', 'strikethrough'); break;
        case 'highlight': wrapSelection(ta, '==', '==', 'highlight'); break;
        case 'hl-mint': wrapSelection(ta, '<mark class="hl-mint">', '</mark>', 'key point'); break;
        case 'hl-rose': wrapSelection(ta, '<mark class="hl-rose">', '</mark>', 'trap'); break;
        case 'hl-sky': wrapSelection(ta, '<mark class="hl-sky">', '</mark>', 'definition'); break;
        case 'code': wrapSelection(ta, '`', '`', 'code'); break;
        case 'bullet': toggleLinePrefix(ta, '- '); break;
        case 'num': toggleNumberedList(ta); break;
        case 'task': toggleLinePrefix(ta, '- [ ] '); break;
        case 'table': openTableDesigner(ta, null); break;
        case 'quote': toggleLinePrefix(ta, '> '); break;
        case 'qa': replaceRangeUndoSafe(ta, ta.selectionStart, ta.selectionEnd, '??? Question\nAnswer...\n', 4, 12); break;
        case 'trap': toggleLinePrefix(ta, '### #trap '); break;
      }
    });

    // Find & Replace events
    const findInput = document.getElementById('osFindInput');
    const repInput = document.getElementById('osReplaceInput');
    findInput.addEventListener('input', () => {
      findState.activeIdx = 0;
      computeFindMatches(ta, findInput.value);
    });
    findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); jumpToFindMatch(ta, e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); closeFindBar(ta); }
    });
    repInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeFindBar(ta); }
    });
    document.getElementById('osFindPrev').addEventListener('click', () => jumpToFindMatch(ta, -1));
    document.getElementById('osFindNext').addEventListener('click', () => jumpToFindMatch(ta, 1));
    document.getElementById('osFindClose').addEventListener('click', () => closeFindBar(ta));
    document.getElementById('osReplaceOne').addEventListener('click', () => {
      const q = findInput.value;
      if (!q) return;
      if (prefs.mode === 'doc') syncDocToTextarea(true);
      computeFindMatches(ta, q);
      if (!findState.matches.length) return;
      const m = findState.matches[Math.max(0, findState.activeIdx)];
      replaceRangeUndoSafe(ta, m.start, m.end, repInput.value, repInput.value.length, repInput.value.length);
      computeFindMatches(ta, q);
      if (findState.matches.length) jumpToFindMatch(ta, 0);
    });
    document.getElementById('osReplaceAll').addEventListener('click', () => {
      const q = findInput.value;
      if (!q) return;
      if (prefs.mode === 'doc') syncDocToTextarea(true);
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const next = ta.value.replace(new RegExp(escaped, 'gi'), repInput.value);
      if (next !== ta.value) {
        replaceRangeUndoSafe(ta, 0, ta.value.length, next);
        computeFindMatches(ta, q);
        toast('Replaced all matches', 'success');
      }
    });

    const tblEditPill = document.getElementById('osTableEditPill');
    if (tblEditPill) tblEditPill.addEventListener('click', () => openTableDesigner(ta, null));

    // Visual Doc & Live Table Events on rv
    rv.addEventListener('input', (e) => {
      const cell = e.target.closest('th[contenteditable="true"], td[contenteditable="true"]');
      const card = cell && cell.closest('.os-table-card');
      if (cell && card) {
        clearTimeout(tableCellSyncTimer);
        tableCellSyncTimer = setTimeout(() => syncTableCardToTextarea(ta, card), 140);
        return;
      }
      if (prefs.mode === 'doc') {
        syncDocToTextarea(false);
      }
    });

    rv.addEventListener('focusout', (e) => {
      const cell = e.target.closest('th[contenteditable="true"], td[contenteditable="true"]');
      const card = cell && cell.closest('.os-table-card');
      if (cell && card) {
        clearTimeout(tableCellSyncTimer);
        syncTableCardToTextarea(ta, card);
        return;
      }
      if (prefs.mode === 'doc') {
        syncDocToTextarea(true);
      }
    });

    rv.addEventListener('keydown', (e) => {
      const cell = e.target.closest('th[contenteditable="true"], td[contenteditable="true"]');
      const card = cell && cell.closest('.os-table-card');

      if (cell && card) {
        if (e.key === 'Tab') {
          e.preventDefault();
          const cells = Array.from(card.querySelectorAll('th[contenteditable="true"], td[contenteditable="true"]'));
          const idx = cells.indexOf(cell);
          const nextIdx = e.shiftKey ? idx - 1 : idx + 1;
          if (nextIdx >= 0 && nextIdx < cells.length) {
            cells[nextIdx].focus();
          } else if (!e.shiftKey && idx === cells.length - 1) {
            mutateTableCardDom(card, 'add-row', true);
            syncTableCardToTextarea(ta, card);
          }
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const r = Number(cell.dataset.r);
          const c = Number(cell.dataset.c);
          const nextCell = card.querySelector('[data-r="' + (r + 1) + '"][data-c="' + c + '"]');
          if (nextCell) {
            nextCell.focus();
          } else {
            mutateTableCardDom(card, 'add-row', false);
            const targetCell = card.querySelector('tbody tr:last-child td[data-c="' + c + '"]');
            if (targetCell) targetCell.focus();
            syncTableCardToTextarea(ta, card);
          }
          return;
        }
      }

      if (prefs.mode === 'doc') {
        if (e.key === 'Escape') {
          if (findState.open) { e.preventDefault(); closeFindBar(ta); return; }
          if (vp.classList.contains('os-editor-focus')) { e.preventDefault(); toggleFocusMode(false); return; }
        }
        if (e.altKey && (e.key === 'z' || e.key === 'Z')) {
          e.preventDefault();
          toggleFocusMode();
          return;
        }
        const mod = e.ctrlKey || e.metaKey;
        if (mod) {
          const k = e.key.toLowerCase();
          if (k === 'b') { e.preventDefault(); e.stopPropagation(); execDocFormat('bold', ta, rv); return; }
          if (k === 'i') { e.preventDefault(); e.stopPropagation(); execDocFormat('italic', ta, rv); return; }
          if (k === 'u') { e.preventDefault(); e.stopPropagation(); execDocFormat('underline', ta, rv); return; }
          if (k === 'e') { e.preventDefault(); e.stopPropagation(); execDocFormat('code', ta, rv); return; }
          if (k === 'f') { e.preventDefault(); e.stopPropagation(); openFindBar(ta, false); return; }
          if (k === 'h' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); openFindBar(ta, true); return; }
          if (k === 'h' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); execDocFormat('highlight', ta, rv); return; }
          if (k === 'l' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); execDocFormat('task', ta, rv); return; }
          if (k === 'q' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); execDocFormat('qa', ta, rv); return; }
          if (k === 's') {
            e.preventDefault();
            e.stopPropagation();
            syncDocToTextarea(true);
            toast('Notes saved', 'success');
            return;
          }
          if (k === '/') {
            e.preventDefault();
            e.stopPropagation();
            const order = ['doc', 'markdown', 'split'];
            setMode(order[(order.indexOf(prefs.mode) + 1) % order.length]);
            return;
          }
        }
      }
    });

    rv.addEventListener('click', (e) => {
      const btn = e.target.closest('.os-tbl-btn[data-t-act]');
      if (!btn) return;
      e.preventDefault();
      const card = btn.closest('.os-table-card');
      if (!card) return;
      const act = btn.dataset.tAct;
      const data = readTableCardData(card);

      if (act === 'grid') {
        openTableDesigner(ta, data);
        return;
      }

      if (prefs.mode === 'doc') {
        mutateTableCardDom(card, act, true);
        syncDocToTextarea(true);
      } else {
        if (act === 'add-row') data.rows.push(Array(data.headers.length).fill(''));
        else if (act === 'add-col') { data.headers.push('Col ' + (data.headers.length + 1)); data.rows.forEach((r) => r.push('')); }
        else if (act === 'del-row' && data.rows.length > 1) data.rows.pop();
        else if (act === 'del-col' && data.headers.length > 2) { data.headers.pop(); data.rows.forEach((r) => r.pop()); }
        const md = serializeTableToMarkdown(data.headers, data.rows);
        replaceLinesInTextarea(ta, data.startLine, data.endLine, md, false);
        rv.innerHTML = renderMarkdown(ta.value);
      }
    });

    // Interactive checklist toggle in Doc / Split preview
    rv.addEventListener('change', (e) => {
      const cb = e.target.closest('.os-md-checkbox');
      if (!cb) return;
      const label = cb.closest('.os-md-task');
      if (label) label.classList.toggle('checked', cb.checked);
      if (prefs.mode === 'doc') {
        syncDocToTextarea(true);
        return;
      }
      const idx = Number(cb.dataset.lineIndex);
      const lines = ta.value.split('\n');
      if (Number.isNaN(idx) || idx < 0 || idx >= lines.length) return;
      lines[idx] = cb.checked
        ? lines[idx].replace(/^(\s*- )\[ \]/, '$1[x]')
        : lines[idx].replace(/^(\s*- )\[[xX]\]/, '$1[ ]');
      replaceRangeUndoSafe(ta, 0, ta.value.length, lines.join('\n'));
    });

    // Raw Markdown textarea keybindings (for Markdown & Split modes)
    ta.addEventListener('keydown', (e) => {
      if (slashState.open) {
        if (e.key === 'ArrowDown') { e.preventDefault(); slashState.activeIdx = (slashState.activeIdx + 1) % slashState.filtered.length; renderSlashMenu(slashMenu, ta); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); slashState.activeIdx = (slashState.activeIdx - 1 + slashState.filtered.length) % slashState.filtered.length; renderSlashMenu(slashMenu, ta); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applySlashItem(ta, slashState.activeIdx); return; }
        if (e.key === 'Escape') { e.preventDefault(); closeSlashMenu(); return; }
      }

      if (e.key === 'Escape') {
        if (findState.open) { e.preventDefault(); closeFindBar(ta); return; }
        if (vp.classList.contains('os-editor-focus')) { e.preventDefault(); toggleFocusMode(false); return; }
      }

      if (e.altKey && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); toggleFocusMode(); return; }
      if (e.key === 'Tab') { e.preventDefault(); indentLines(ta, e.shiftKey); return; }
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey && handleSmartEnter(ta)) { e.preventDefault(); return; }

      const mod = e.ctrlKey || e.metaKey;
      if (mod) {
        const k = e.key.toLowerCase();
        if (k === 'b') { e.preventDefault(); e.stopPropagation(); wrapSelection(ta, '**', '**', 'bold'); return; }
        if (k === 'i') { e.preventDefault(); e.stopPropagation(); wrapSelection(ta, '*', '*', 'italic'); return; }
        if (k === 'u') { e.preventDefault(); e.stopPropagation(); wrapSelection(ta, '<u>', '</u>', 'underlined'); return; }
        if (k === 'e') { e.preventDefault(); e.stopPropagation(); wrapSelection(ta, '`', '`', 'code'); return; }
        if (k === 'f') { e.preventDefault(); e.stopPropagation(); openFindBar(ta, false); return; }
        if (k === 'h' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); openFindBar(ta, true); return; }
        if (k === 'h' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); wrapSelection(ta, '==', '==', 'highlight'); return; }
        if (k === 'l' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); toggleLinePrefix(ta, '- [ ] '); return; }
        if (k === 'q' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); replaceRangeUndoSafe(ta, ta.selectionStart, ta.selectionEnd, '??? Question\nAnswer...\n', 4, 12); return; }
        if (k === 's') {
          e.preventDefault();
          e.stopPropagation();
          if (typeof window.saveQuickPadDebounced === 'function') window.saveQuickPadDebounced();
          scheduleSqliteMirror(true);
          toast('Notes saved', 'success');
          return;
        }
        if (k === '/') {
          e.preventDefault();
          e.stopPropagation();
          const order = ['doc', 'markdown', 'split'];
          setMode(order[(order.indexOf(prefs.mode) + 1) % order.length]);
          return;
        }
      }

      if (!mod && !e.altKey && WRAP_PAIRS[e.key] && ta.selectionStart !== ta.selectionEnd) {
        e.preventDefault();
        const [open, close] = WRAP_PAIRS[e.key];
        wrapSelection(ta, open, close, '');
      }
    });

    ta.addEventListener('input', () => {
      if (prefs.mode !== 'doc') updateSlashMenu(ta);
      refreshLiveViews();
      scheduleSqliteMirror(false);
    });

    ta.addEventListener('keyup', refreshLiveViews);
    ta.addEventListener('click', () => {
      closeSlashMenu();
      refreshLiveViews();
    });
    ta.addEventListener('blur', () => {
      setTimeout(closeSlashMenu, 140);
    });

    if (window.Omni) {
      window.Omni.toggleTextPreview = function (force) {
        const nextDoc = typeof force === 'boolean' ? force : prefs.mode !== 'doc';
        setMode(nextDoc ? 'doc' : 'markdown');
      };
    }

    window.OmniEditorStudio = {
      refresh: refreshLiveViews,
      renderMarkdown,
      setMode,
      toggleFocus: toggleFocusMode,
      insertText: (txt, offset) => {
        if (prefs.mode === 'doc') {
          // Insert via Markdown -> re-render into visual Doc cleanly
          const end = ta.value.length;
          ta.setRangeText(txt, ta.selectionStart || end, ta.selectionEnd || end, 'end');
          triggerSave();
          refreshLiveViews();
        } else {
          replaceRangeUndoSafe(ta, ta.selectionStart, ta.selectionEnd, txt, offset, offset);
        }
      },
    };

    applyEditorPrefs(vp, ta);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initEditorStudio);
  } else {
    initEditorStudio();
  }
})();
