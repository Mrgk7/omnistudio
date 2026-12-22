(function () {
  var wheelCards = [];
  var wheelIndex = 0;
  var wheelAngle = 0;
  var wheelFilter = 'all';
  var recallMode = false;
  var gazboardLoaded = false;
  var currentPadSize = 'compact';

  function getActiveContextKey() {
    try {
      var st = window.appState || (typeof appState !== 'undefined' ? appState : null);
      if (st && st.activeSubjectId && st.activeSectionId) {
        return st.activeSubjectId + '::' + st.activeSectionId;
      }
      if (window.Omni && window.Omni.State && window.Omni.State.subjectId && window.Omni.State.weekId) {
        return window.Omni.State.subjectId + '::' + window.Omni.State.weekId;
      }
    } catch (e) {}
    return 'sub_pom::week_1';
  }

  function getActiveSubjectId() {
    try {
      var st = window.appState || (typeof appState !== 'undefined' ? appState : null);
      if (st && st.activeSubjectId) return st.activeSubjectId;
      if (window.Omni && window.Omni.State && window.Omni.State.subjectId) return window.Omni.State.subjectId;
    } catch (e) {}
    return 'sub_pom';
  }

  function setSaveStatus(text, ok) {
    var dot = document.getElementById('saveDot');
    var lbl = document.getElementById('saveStatusText');
    if (lbl) lbl.textContent = text;
    if (dot) dot.style.background = ok ? '#10b981' : '#f59e0b';
  }

  // --- 1. GazBoard Mode in Column 3 ---
  window.openGazBoardMode = function () {
    var drawVp = document.getElementById('canvasViewport');
    var textVp = document.getElementById('quickPadViewport');
    var drawTb = document.getElementById('tabletDrawToolbar');
    var botBar = document.getElementById('tabletBottomBar');
    var gazVp = document.getElementById('gazboardViewport');
    if (!gazVp) return;

    if (drawVp) drawVp.style.display = 'none';
    if (textVp) textVp.style.display = 'none';
    if (drawTb) drawTb.style.display = 'none';
    if (botBar) botBar.style.display = 'none';
    gazVp.classList.add('active');

    ['padModeDrawBtn', 'padModeTextBtn', 'padModeGazBtn'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.classList.toggle('active', id === 'padModeGazBtn');
    });

    var iframe = document.getElementById('gazboardIframe');
    if (iframe && !gazboardLoaded) {
      iframe.src = '/gazboard/index.html?v=2';
      gazboardLoaded = true;
      iframe.addEventListener('load', syncGazBoardContext);
    } else {
      syncGazBoardContext();
    }
  };

  function syncGazBoardContext() {
    var iframe = document.getElementById('gazboardIframe');
    if (!iframe || !iframe.contentWindow) return;
    var ctx = getActiveContextKey();
    var badgeText = (document.getElementById('notesContextBadge')?.textContent || '').replace(/^Notes:\s*/i, '').trim();
    var niceTitle = badgeText || ('OmniStudy • ' + ctx);
    iframe.contentWindow.postMessage({
      type: 'load-board',
      boardId: ctx,
      title: niceTitle
    }, '*');
  }
  window.syncGazBoardContext = syncGazBoardContext;
  if (window.Omni && window.Omni.Bus) {
    window.Omni.Bus.on('context:changed', function () {
      if (gazboardLoaded) syncGazBoardContext();
    });
  }

  // Wrap existing setPadMode so Draw/Text hide GazBoard cleanly
  var origSetPadMode = window.setPadMode;
  window.setPadMode = function (mode) {
    var gazVp = document.getElementById('gazboardViewport');
    var gazBtn = document.getElementById('padModeGazBtn');
    if (mode === 'gazboard') {
      window.openGazBoardMode();
      return;
    }
    if (gazVp) gazVp.classList.remove('active');
    if (gazBtn) gazBtn.classList.remove('active');
    if (typeof origSetPadMode === 'function') origSetPadMode(mode);
  };

  window.cycleNotepadSize = function () {
    var panel = document.getElementById('tabletNotepadPanel');
    var btn = document.getElementById('btnPadSizeCycle');
    if (!panel) return;
    if (window.appState && window.appState.splitMode === 'notes-only' && typeof window.setSplitMode === 'function') {
      window.setSplitMode('dual', false);
    }
    panel.style.width = '';
    panel.classList.remove('size-compact', 'size-split', 'size-wide');
    if (currentPadSize === 'compact') currentPadSize = 'split';
    else if (currentPadSize === 'split') currentPadSize = 'wide';
    else currentPadSize = 'compact';
    panel.classList.add('size-' + currentPadSize);
    if (btn) btn.textContent = currentPadSize === 'compact' ? '460px' : (currentPadSize === 'split' ? '55%' : '90%');
  };

  window.toggleNotepadFullscreen = function () {
    if (typeof window.setSplitMode !== 'function') return;
    var panel = document.getElementById('tabletNotepadPanel');
    if (panel) {
      panel.classList.remove('size-compact', 'size-split', 'size-wide');
      panel.style.width = '';
    }
    var notesBtn = document.getElementById('btnSplitNotesOnly');
    var isNotesOnly = notesBtn && notesBtn.classList.contains('active');
    window.setSplitMode(isNotesOnly ? 'dual' : 'notes-only');
  };

  // Listen for GazBoard dirty events -> Save to /api/board + IndexedDB fallback
  window.addEventListener('message', function (ev) {
    var msg = ev.data || {};
    if (msg.type === 'gazboard-dirty') {
      var ctx = msg.boardId || getActiveContextKey();
      var payload = {
        contextKey: ctx,
        subjectId: getActiveSubjectId(),
        data: { title: msg.title || ctx, updatedAt: msg.updatedAt || Date.now() },
        thumbPng: msg.thumbPng || ''
      };
      try {
        localStorage.setItem('omnistudy_board_backup_' + ctx, JSON.stringify(payload));
      } catch (e) {}
      fetch('/api/board?id=' + encodeURIComponent(ctx), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d && d.ok) setSaveStatus('Saved to Disk', true);
          else setSaveStatus('Browser Only', false);
        })
        .catch(function () {
          setSaveStatus('Browser Only', false);
        });
    }
  });

  // --- 2. Top-Pinned Sticky Notes Bar ---
  window.toggleStickyBar = function () {
    var bar = document.getElementById('pinnedStickyBar');
    if (bar) bar.classList.toggle('collapsed');
  };

  window.refreshStickyBar = function () {
    var list = document.getElementById('stickyBarList');
    if (!list) return;
    fetch('/api/notes?pinned=1')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var notes = (d && d.notes) || [];
        if (!notes.length) {
          list.innerHTML = '<span style="font-size:0.74rem; color:var(--ink-muted);">No pinned stickies yet — click "+ Pin Sticky" to keep key formulas/traps at the top.</span>';
          return;
        }
        list.innerHTML = notes.map(function (n) {
          var cls = 'color-' + (n.pin_color || 'yellow');
          return '<div class="sticky-chip-card ' + cls + '" title="' + (n.body || '').replace(/"/g, '&quot;') + '">' +
            '<span class="sticky-chip-text" onclick="openStickyQuickView(\'' + n.id + '\')">' + (n.title || 'Sticky') + '</span>' +
            '<div class="sticky-chip-actions">' +
              '<button class="sticky-mini-btn" title="Make Flashcard" onclick="event.stopPropagation(); convertNoteToFlashcard(\'' + n.id + '\')">🃏</button>' +
              '<button class="sticky-mini-btn" title="Unpin" onclick="event.stopPropagation(); unpinSticky(\'' + n.id + '\')">✕</button>' +
            '</div>' +
          '</div>';
        }).join('');
      })
      .catch(function () {});
  };

  window.promptNewSticky = function () {
    var title = prompt('Sticky Note Title (e.g. "★ Exam Key: Opportunity Cost"):');
    if (!title) return;
    var body = prompt('Sticky Note Content:', '') || '';
    var color = prompt('Color tag? (yellow / coral / mint)', 'yellow') || 'yellow';
    fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context_key: getActiveContextKey(),
        subject_id: getActiveSubjectId(),
        title: title,
        body: body,
        is_pinned: true,
        pin_color: ['yellow', 'coral', 'mint'].indexOf(color) >= 0 ? color : 'yellow',
        tags: ['sticky']
      })
    }).then(function () {
      setSaveStatus('Sticky Saved', true);
      window.refreshStickyBar();
    });
  };

  window.unpinSticky = function (id) {
    fetch('/api/notes/pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id, is_pinned: false })
    }).then(window.refreshStickyBar);
  };

  window.openStickyQuickView = function (id) {
    fetch('/api/notes?pinned=1')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var found = ((d && d.notes) || []).find(function (x) { return x.id === id; });
        if (found) alert(found.title + '\n\n' + found.body + '\n\nContext: ' + found.context_key);
      });
  };

  window.convertNoteToFlashcard = function (noteId) {
    fetch('/api/notes')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var found = ((d && d.notes) || []).find(function (x) { return x.id === noteId; });
        if (!found) return;
        return fetch('/api/flashcards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subject_id: found.subject_id || getActiveSubjectId(),
            context_key: found.context_key || getActiveContextKey(),
            front: found.title,
            back: found.body || '(See whiteboard/notes)',
            source_note_id: found.id
          })
        });
      })
      .then(function () {
        setSaveStatus('Flashcard Added', true);
      });
  };

  // --- 3. Course Studios Launcher (DBB3114 & DBB3117) ---
  window.openStudiosModal = function () {
    var modal = document.getElementById('hubStudiosModal');
    var body = document.getElementById('hubStudiosBody');
    if (!modal || !body) return;
    modal.classList.add('open');
    fetch('/api/studios')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var list = (d && d.studios) || [];
        if (!list.length) {
          body.innerHTML = '<p>No mounted Course Studios found.</p>';
          return;
        }
        body.innerHTML = list.map(function (s) {
          return '<div class="search-result-row" onclick="launchCourseStudio(\'' + s.url + '\', \'' + s.name.replace(/'/g, "\\'") + '\')">' +
            '<div><strong>' + s.code + ' — ' + s.name + '</strong><div style="font-size:0.75rem; color:var(--ink-muted);">Opens inside OmniStudy Center Stage (keeps Notes & GazBoard side-by-side)</div></div>' +
            '<button class="hub-pill active">Open Studio</button>' +
          '</div>';
        }).join('');
      });
  };

  window.launchCourseStudio = function (url, title) {
    var modal = document.getElementById('hubStudiosModal');
    if (modal) modal.classList.remove('open');
    var shell = document.getElementById('activeViewerShell') || document.getElementById('centerStageBody');
    if (!shell) return;
    var content = document.getElementById('viewerShellContent') || shell;
    var badge = document.getElementById('viewerFmtBadge');
    var titleEl = document.getElementById('viewerTitleText');
    if (badge) badge.textContent = 'STUDIO';
    if (titleEl) titleEl.textContent = title || 'Full Subject Studio';
    shell.classList.add('open');
    document.getElementById('mediaWorkspaceWrapper')?.classList.add('reader-active');
    content.innerHTML = '<iframe class="stage-iframe" src="' + url + '" title="' + (title || 'Study Studio') + '" style="width:100%; height:100%; min-height:74vh; border:none;"></iframe>';
  };

  // --- 4. Spinning Wheel Browser (Alt+W) ---
  window.openWheelModal = function () {
    var modal = document.getElementById('hubWheelModal');
    if (!modal) return;
    modal.classList.add('open');
    window.loadWheelCards('all');
  };

  window.loadWheelCards = function (flt) {
    wheelFilter = flt || 'all';
    document.querySelectorAll('#wheelFilterRow .hub-pill').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-filter') === wheelFilter);
    });
    fetch('/api/wheel?filter=' + encodeURIComponent(wheelFilter))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        wheelCards = (d && d.cards) || [];
        wheelIndex = 0;
        renderWheelSpotlight();
      });
  };

  window.spinWheelRandom = function () {
    if (!wheelCards.length) return;
    wheelAngle += 360 + Math.floor(Math.random() * 360);
    var ring = document.getElementById('wheelRing');
    if (ring) ring.style.transform = 'rotate(' + wheelAngle + 'deg)';
    wheelIndex = Math.floor(Math.random() * wheelCards.length);
    setTimeout(renderWheelSpotlight, 450);
  };

  window.stepWheel = function (delta) {
    if (!wheelCards.length) return;
    wheelIndex = (wheelIndex + delta + wheelCards.length) % wheelCards.length;
    wheelAngle += delta * 45;
    var ring = document.getElementById('wheelRing');
    if (ring) ring.style.transform = 'rotate(' + wheelAngle + 'deg)';
    renderWheelSpotlight();
  };

  window.toggleRecallMask = function () {
    recallMode = !recallMode;
    var btn = document.getElementById('btnWheelRecall');
    if (btn) btn.classList.toggle('active', recallMode);
    renderWheelSpotlight();
  };

  function renderWheelSpotlight() {
    var spot = document.getElementById('wheelSpotlight');
    if (!spot) return;
    if (!wheelCards.length) {
      spot.innerHTML = '<div style="color:var(--ink-muted); font-size:0.85rem;">No saved items in this filter yet. Pin a sticky note, draw on GazBoard, or bookmark a timestamp!</div>';
      return;
    }
    var c = wheelCards[wheelIndex];
    var blurCls = recallMode ? 'wheel-recall-blur' : '';
    var thumbHtml = c.thumbUrl ? '<img src="' + c.thumbUrl + '" style="max-height:150px; border-radius:8px; border:1px solid var(--border-main);" />' : '';
    spot.innerHTML =
      '<div style="display:flex; justify-content:space-between; align-items:center;">' +
        '<span class="hub-pill active">' + c.kind.toUpperCase() + '</span>' +
        '<span style="font-size:0.74rem; color:var(--ink-muted);">' + (wheelIndex + 1) + ' / ' + wheelCards.length + ' • ' + (c.contextKey || '') + '</span>' +
      '</div>' +
      '<h4 style="margin:4px 0;">' + (c.title || 'Untitled') + '</h4>' +
      '<div class="' + blurCls + '" onclick="this.classList.add(\'revealed\')">' +
        thumbHtml +
        '<p style="margin:6px 0; font-size:0.85rem; white-space:pre-wrap;">' + (c.body || '') + '</p>' +
      '</div>' +
      '<div style="display:flex; gap:8px; margin-top:auto;">' +
        '<button class="hub-pill" onclick="stepWheel(-1)">◀ Prev</button>' +
        '<button class="hub-pill" onclick="stepWheel(1)">Next ▶</button>' +
        (c.kind === 'note' || c.kind === 'sticky' ? '<button class="hub-pill" onclick="convertNoteToFlashcard(\'' + c.id + '\')">➕ Make Flashcard</button>' : '') +
      '</div>';
  }

  // --- 5. Unified Search (Ctrl+K) ---
  window.openSearchModal = function () {
    var modal = document.getElementById('hubSearchModal');
    if (!modal) return;
    modal.classList.add('open');
    var inp = document.getElementById('hubSearchInput');
    if (inp) setTimeout(function () { inp.focus(); }, 60);
  };

  window.runHubSearch = function (q) {
    var resEl = document.getElementById('hubSearchResults');
    if (!resEl) return;
    if (!q || !q.trim()) {
      resEl.innerHTML = '<div style="color:var(--ink-muted); font-size:0.8rem;">Type to search notes, sticky notes, PDFs, transcripts, and vault files...</div>';
      return;
    }
    fetch('/api/search?q=' + encodeURIComponent(q.trim()))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var rows = (d && d.results) || [];
        if (!rows.length) {
          resEl.innerHTML = '<div style="color:var(--ink-muted); font-size:0.8rem;">No matches found.</div>';
          return;
        }
        resEl.innerHTML = rows.map(function (r) {
          return '<div class="search-result-row">' +
            '<div><strong>[' + r.kind + '] ' + r.title + '</strong><div style="font-size:0.75rem; color:var(--ink-muted);">' + (r.snippet || '') + '</div></div>' +
            '<span style="font-size:0.72rem; color:var(--ink-muted);">' + (r.contextKey || '') + '</span>' +
          '</div>';
        }).join('');
      });
  };

  // --- 6. Persistent NotebookLM Subject Connections ---
  var SUBJECT_LIST = [
    { id: 'sub_pom', name: 'DBB3111 • Production & Operations' },
    { id: 'sub_entrepreneurship', name: 'DBB3114 • Entrepreneurship' },
    { id: 'sub_sbm', name: 'DBB3115 • Small Business Mgmt' },
    { id: 'sub_consumer_behaviour', name: 'DBB3112 • Consumer Behaviour' },
    { id: 'sub_ecommerce', name: 'DBB3117 / DBB3113 • e-Commerce' },
    { id: 'sub_business_strategy', name: 'DBB2201 • Business Strategy' }
  ];

  window.openNotebookLMModal = function () {
    var modal = document.getElementById('hubNotebookModal');
    var body = document.getElementById('hubNotebookBody');
    if (!modal || !body) return;
    modal.classList.add('open');
    fetch('/api/notebooklm')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var map = {};
        ((d && d.links) || []).forEach(function (l) { map[l.subject_id] = l; });
        body.innerHTML =
          '<div style="font-size:0.8rem; color:var(--ink-muted);">Save each subject\'s NotebookLM URL once. It stays permanently connected across OmniStudy 2.0, DBB3114, and DBB3117.</div>' +
          SUBJECT_LIST.map(function (s) {
            var cur = map[s.id] || {};
            return '<div class="search-result-row" style="flex-direction:column; align-items:stretch; gap:6px;">' +
              '<strong>' + s.name + '</strong>' +
              '<div style="display:flex; gap:6px; flex-wrap:wrap;">' +
                '<input id="nlm_url_' + s.id + '" value="' + (cur.notebook_url || '').replace(/"/g, '&quot;') + '" placeholder="https://notebooklm.google.com/notebook/..." style="flex:1; min-width:220px; padding:6px 10px; border-radius:8px; border:1px solid var(--border-main);" />' +
                '<button type="button" class="hub-pill active" onclick="saveNotebookLMLink(\'' + s.id + '\')">Save Link</button>' +
                (cur.notebook_url ? '<button type="button" class="hub-pill" onclick="openSubjectNotebookLM(\'' + s.id + '\')">✨ Open ↗</button><button type="button" class="hub-pill" onclick="openSubjectNotebookLM(\'' + s.id + '\', true)">🌐 Edge</button>' : '') +
              '</div>' +
            '</div>';
          }).join('');
      });
  };

  window.saveNotebookLMLink = function (subId) {
    var inp = document.getElementById('nlm_url_' + subId);
    if (!inp) return;
    fetch('/api/notebooklm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject_id: subId, notebook_url: inp.value.trim() })
    }).then(function () {
      setSaveStatus('NotebookLM Saved', true);
      window.openNotebookLMModal();
    });
  };

  window.openSubjectNotebookLM = function (subId, useEdge) {
    fetch('/api/notebooklm?subject_id=' + encodeURIComponent(subId))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var link = d && d.link && d.link.notebook_url;
        if (!link) return;
        if (useEdge && window.Omni && typeof window.Omni.openInEdge === 'function') {
          window.Omni.openInEdge(link);
        } else {
          window.open(link, '_blank', 'noopener');
        }
      });
  };

  // --- 7. Hub Flashcards (with Playable Video/Audio Clips) ---
  var hubCards = [];
  var hubCardIdx = 0;
  var hubCardFlipped = false;

  window.openHubFlashcardsModal = function () {
    var modal = document.getElementById('hubFlashcardsModal');
    if (!modal) return;
    modal.classList.add('open');
    fetch('/api/flashcards')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        hubCards = (d && d.flashcards) || [];
        hubCardIdx = 0;
        hubCardFlipped = false;
        renderHubFlashcard();
      });
  };

  window.flipHubFlashcard = function () {
    hubCardFlipped = !hubCardFlipped;
    renderHubFlashcard();
  };

  window.stepHubFlashcard = function (delta) {
    if (!hubCards.length) return;
    hubCardIdx = (hubCardIdx + delta + hubCards.length) % hubCards.length;
    hubCardFlipped = false;
    renderHubFlashcard();
  };

  function renderHubFlashcard() {
    var body = document.getElementById('hubFlashcardsBody');
    if (!body) return;
    if (!hubCards.length) {
      body.innerHTML = '<div style="font-size:0.85rem; color:var(--ink-muted);">No Hub Flashcards yet. Pin a sticky note and click 🃏, or click <strong>🃏 + Flashcard at [mm:ss]</strong> on any video/audio in DBB3114 or DBB3117!</div>';
      return;
    }
    var c = hubCards[hubCardIdx];
    var mediaHtml = '';
    if (hubCardFlipped && c.media_url) {
      var src = c.media_url + (c.time_sec ? '#t=' + Math.floor(c.time_sec) : '');
      if (c.media_type === 'video') {
        mediaHtml = '<video controls autoplay src="' + src + '" style="width:100%; max-height:240px; border-radius:10px; background:#000; margin-top:8px;"></video>';
      } else if (c.media_type === 'audio') {
        mediaHtml = '<audio controls autoplay src="' + src + '" style="width:100%; margin-top:8px;"></audio>';
      }
    }
    body.innerHTML =
      '<div style="display:flex; justify-content:space-between; align-items:center;">' +
        '<span class="hub-pill active">' + (c.context_key || c.subject_id) + '</span>' +
        '<span style="font-size:0.78rem; color:var(--ink-muted);">Card ' + (hubCardIdx + 1) + ' of ' + hubCards.length + '</span>' +
      '</div>' +
      '<div class="wheel-spotlight" style="cursor:pointer;" onclick="flipHubFlashcard()">' +
        '<div style="font-size:0.72rem; font-weight:800; color:var(--ink-muted);">' + (hubCardFlipped ? 'ANSWER &amp; MEDIA CLIP (Click to show front)' : 'QUESTION / PROMPT (Click to reveal answer &amp; video/audio)') + '</div>' +
        '<h3 style="margin:6px 0;">' + (hubCardFlipped ? (c.back || '') : (c.front || '')) + '</h3>' +
        mediaHtml +
      '</div>' +
      '<div style="display:flex; gap:8px; justify-content:space-between;">' +
        '<div style="display:flex; gap:8px;">' +
          '<button type="button" class="hub-pill" onclick="stepHubFlashcard(-1)">◀ Prev</button>' +
          '<button type="button" class="hub-pill active" onclick="flipHubFlashcard()">Flip Card</button>' +
          '<button type="button" class="hub-pill" onclick="stepHubFlashcard(1)">Next ▶</button>' +
        '</div>' +
        '<button type="button" class="hub-pill" onclick="deleteHubFlashcard(\'' + c.id + '\')">🗑 Delete</button>' +
      '</div>';
  }

  window.deleteHubFlashcard = function (fid) {
    fetch('/api/flashcards/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: fid })
    }).then(window.openHubFlashcardsModal);
  };

  // --- 8. Keyboard Shortcuts ---
  document.addEventListener('keydown', function (e) {
    if (e.altKey && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      window.openWheelModal();
    } else if (e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      window.toggleStickyBar();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      window.openSearchModal();
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    window.refreshStickyBar();
  });
})();
