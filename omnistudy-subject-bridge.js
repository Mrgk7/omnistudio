(function () {
  if (window.__OMNI_BRIDGE_LOADED__) return;
  window.__OMNI_BRIDGE_LOADED__ = true;

  var HUB_ORIGIN = 'http://127.0.0.1:8105';
  var SUBJECT_ID = window.OMNISTUDY_SUBJECT_ID || 'sub_entrepreneurship';
  var SUBJECT_LABEL = SUBJECT_ID === 'sub_ecommerce' ? 'DBB3117 e-Commerce' : 'DBB3114 Entrepreneurship';
  var activeTab = 'media';
  var panelWidth = '480px';
  var gazLoaded = false;
  var hubOnline = false;
  var savedNotebookUrl = '';

  function detectActiveUnit() {
    try {
      if (window.DBB_STUDIO && typeof window.DBB_STUDIO.getActiveUnit === 'function') {
        var u = window.DBB_STUDIO.getActiveUnit();
        if (u && u.id) return Number(u.id);
      }
      var sel = document.getElementById('dock-unit-sel');
      if (sel && sel.value) return Number(sel.value) || 1;
      var activeBtn = document.querySelector('.unit-pill.active, .unit-btn.active, [data-unit].active');
      if (activeBtn) {
        var m = (activeBtn.textContent || '').match(/\d+/);
        if (m) return Number(m[0]);
      }
    } catch (e) {}
    return 1;
  }

  function getContextKey() {
    return SUBJECT_ID + '::week_' + detectActiveUnit();
  }

  function formatTime(sec) {
    var s = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }

  function checkHubHeartbeat() {
    fetch(HUB_ORIGIN + '/api/notebooklm?subject_id=' + encodeURIComponent(SUBJECT_ID))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var wasOffline = !hubOnline;
        hubOnline = true;
        savedNotebookUrl = (d && d.link && d.link.notebook_url) || '';
        updateStatusUI();
        if (wasOffline) {
          var drawer = document.getElementById('omniBridgeDrawer');
          if (drawer && drawer.classList.contains('open')) renderActiveTab();
        }
      })
      .catch(function () {
        hubOnline = false;
        updateStatusUI();
      });
  }

  function updateStatusUI() {
    var dot = document.getElementById('omniLiveDot');
    if (dot) {
      dot.textContent = hubOnline ? '🟢 Live' : '🟡 Reconnecting...';
      dot.style.color = hubOnline ? '#86efac' : '#fde68a';
    }
    var nlmBtn = document.getElementById('omniNlmBtn');
    if (nlmBtn) {
      nlmBtn.title = savedNotebookUrl ? ('Open ' + SUBJECT_LABEL + ' NotebookLM') : 'Set NotebookLM URL once';
    }
  }

  function injectStyles() {
    var style = document.createElement('style');
    style.textContent = [
      '#omniBridgeFab{position:fixed;right:18px;bottom:68px;z-index:9200;background:#1B365D;color:#FAF5EB;border:2px solid #E9CD92;border-radius:999px;padding:10px 16px;font-weight:800;font-size:13px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,0.28);display:flex;align-items:center;gap:7px;font-family:system-ui,sans-serif;}',
      '#omniBridgeFab:hover{transform:translateY(-2px);background:#25497d;}',
      '#omniBridgeDrawer{position:fixed;top:0;right:0;height:100vh;width:480px;max-width:96vw;background:#FAF5EB;color:#1B365D;border-left:2px solid #1B365D;z-index:9300;display:none;flex-direction:column;box-shadow:-12px 0 40px rgba(0,0,0,0.25);font-family:system-ui,sans-serif;}',
      '#omniBridgeDrawer.open{display:flex;}',
      '.omni-br-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#1B365D;color:#FAF5EB;gap:8px;flex-wrap:wrap;}',
      '.omni-br-tabs{display:flex;gap:6px;padding:8px 12px;background:#F2EBD9;border-bottom:1.5px solid #CFC7B4;flex-wrap:wrap;}',
      '.omni-br-tab{padding:5px 10px;border-radius:8px;border:1.5px solid #1B365D;background:#fff;color:#1B365D;font-size:12px;font-weight:700;cursor:pointer;}',
      '.omni-br-tab.active{background:#1B365D;color:#FAF5EB;}',
      '.omni-br-body{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px;}',
      '.omni-br-card{background:#fff;border:1.5px solid #CFC7B4;border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;}',
      '.omni-br-btn{padding:5px 10px;border-radius:7px;border:1px solid #1B365D;background:#1B365D;color:#fff;font-size:11.5px;font-weight:700;cursor:pointer;}',
      '.omni-br-btn.sec{background:#fff;color:#1B365D;}',
      '#omniGazWrap{display:none;flex:1;flex-direction:column;min-height:420px;border:1.5px solid #CFC7B4;border-radius:10px;overflow:hidden;background:#faf9f8;}',
      '#omniGazWrap.active{display:flex;}'
    ].join('\n');
    document.head.appendChild(style);
  }

  function buildUI() {
    var fab = document.createElement('button');
    fab.id = 'omniBridgeFab';
    fab.type = 'button';
    fab.innerHTML = '⚡ OmniStudy Hub';
    fab.onclick = toggleDrawer;
    document.body.appendChild(fab);

    var drawer = document.createElement('aside');
    drawer.id = 'omniBridgeDrawer';
    drawer.innerHTML =
      '<div class="omni-br-head">' +
        '<div><strong>⚡ OmniStudy 2.0</strong> <span id="omniLiveDot" style="font-size:11px;margin-left:6px;">🟡 Connecting...</span><div id="omniBridgeCtx" style="font-size:11px;opacity:0.85;"></div></div>' +
        '<div style="display:flex;gap:5px;align-items:center;">' +
          '<button type="button" class="omni-br-btn sec" id="omniNlmBtn" style="padding:3px 7px;">✨ NotebookLM</button>' +
          '<button type="button" class="omni-br-btn sec" id="omniSizeBtn" style="padding:3px 7px;">480px</button>' +
          '<button type="button" class="omni-br-btn sec" id="omniCloseBtn" style="padding:3px 8px;">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="omni-br-tabs">' +
        '<button type="button" class="omni-br-tab active" data-tab="media">🎬 Media &amp; Vault</button>' +
        '<button type="button" class="omni-br-tab" data-tab="notes">📝 Notes &amp; Stickies</button>' +
        '<button type="button" class="omni-br-tab" data-tab="cards">🃏 Cards</button>' +
        '<button type="button" class="omni-br-tab" data-tab="gazboard">🎨 GazBoard</button>' +
        '<button type="button" class="omni-br-tab" data-tab="wheel">🎡 Wheel</button>' +
      '</div>' +
      '<div class="omni-br-body" id="omniBridgeBody"></div>' +
      '<div id="omniGazWrap"><iframe id="omniGazIframe" style="width:100%;height:100%;flex:1;border:none;" title="GazBoard"></iframe></div>';
    document.body.appendChild(drawer);

    document.getElementById('omniCloseBtn').onclick = toggleDrawer;
    document.getElementById('omniSizeBtn').onclick = function () {
      panelWidth = panelWidth === '480px' ? '62vw' : (panelWidth === '62vw' ? '92vw' : '480px');
      drawer.style.width = panelWidth;
      this.textContent = panelWidth;
    };
    document.getElementById('omniNlmBtn').onclick = openOrSetupNotebookLM;

    drawer.querySelectorAll('.omni-br-tab').forEach(function (btn) {
      btn.onclick = function () {
        activeTab = btn.getAttribute('data-tab');
        drawer.querySelectorAll('.omni-br-tab').forEach(function (b) {
          b.classList.toggle('active', b === btn);
        });
        renderActiveTab();
      };
    });
  }

  function openOrSetupNotebookLM() {
    var unitNum = detectActiveUnit();
    var promptText = SUBJECT_LABEL + ' — Unit ' + unitNum + ': Explain key concepts, 10-mark MUJ exam structure, and common exam traps.';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(promptText).catch(function () {});
    }
    if (savedNotebookUrl) {
      window.open(savedNotebookUrl, '_blank', 'noopener');
      return;
    }
    var url = prompt('Paste your ' + SUBJECT_LABEL + ' NotebookLM URL once (saved permanently):', 'https://notebooklm.google.com/');
    if (!url || !url.trim()) return;
    savedNotebookUrl = url.trim();
    fetch(HUB_ORIGIN + '/api/notebooklm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject_id: SUBJECT_ID, notebook_url: savedNotebookUrl })
    }).then(function () {
      updateStatusUI();
      window.open(savedNotebookUrl, '_blank', 'noopener');
    });
  }

  function toggleDrawer() {
    var drawer = document.getElementById('omniBridgeDrawer');
    if (!drawer) return;
    drawer.classList.toggle('open');
    if (drawer.classList.contains('open')) {
      renderActiveTab();
    }
  }

  window.__omniCreateMediaFlashcard = function (mediaElId, mediaUrl, mediaType, title) {
    var el = document.getElementById(mediaElId);
    var tSec = el ? Math.floor(el.currentTime || 0) : 0;
    var stamp = formatTime(tSec);
    var unitNum = detectActiveUnit();
    var q = prompt('Flashcard Question (Front) for [' + stamp + ']:', 'Unit ' + unitNum + ' [' + stamp + '] — ' + title);
    if (!q) return;
    var a = prompt('Flashcard Answer (Back):', 'Key explanation at ' + stamp + ' in ' + title) || '';
    fetch(HUB_ORIGIN + '/api/flashcards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject_id: SUBJECT_ID,
        context_key: getContextKey(),
        front: q,
        back: a,
        media_url: mediaUrl,
        media_type: mediaType,
        time_sec: tSec
      })
    }).then(function () {
      alert('Saved ' + mediaType + ' flashcard at [' + stamp + ']!');
    });
  };

  function renderActiveTab() {
    var unitNum = detectActiveUnit();
    var ctx = getContextKey();
    var ctxEl = document.getElementById('omniBridgeCtx');
    if (ctxEl) ctxEl.textContent = SUBJECT_LABEL + ' • Unit ' + unitNum;

    var body = document.getElementById('omniBridgeBody');
    var gazWrap = document.getElementById('omniGazWrap');
    if (!body || !gazWrap) return;

    if (activeTab === 'gazboard') {
      body.style.display = 'none';
      gazWrap.classList.add('active');
      var iframe = document.getElementById('omniGazIframe');
      if (iframe && !gazLoaded) {
        iframe.src = HUB_ORIGIN + '/gazboard/index.html';
        gazLoaded = true;
        iframe.addEventListener('load', function () {
          iframe.contentWindow.postMessage({ type: 'load-board', boardId: ctx, title: SUBJECT_LABEL + ' • Unit ' + unitNum }, '*');
        });
      } else if (iframe && iframe.contentWindow) {
        iframe.contentWindow.postMessage({ type: 'load-board', boardId: ctx, title: SUBJECT_LABEL + ' • Unit ' + unitNum }, '*');
      }
      return;
    }

    gazWrap.classList.remove('active');
    body.style.display = 'flex';

    if (activeTab === 'media') {
      body.innerHTML = '<div style="font-size:12px;">Loading Study_Vault files for Unit ' + unitNum + '...</div>';
      fetch(HUB_ORIGIN + '/api/vault/scan')
        .then(function (r) { return r.json(); })
        .then(function (d) {
          var all = (d && d.items) || [];
          var unitItems = all.filter(function (it) { return it.sectionKey === ctx; });
          var subjItems = all.filter(function (it) { return it.subjectId === SUBJECT_ID && it.sectionKey !== ctx; });
          var html = '<div style="display:flex;justify-content:space-between;align-items:center;">' +
            '<strong style="font-size:13px;">Unit ' + unitNum + ' Materials (' + unitItems.length + ')</strong>' +
            '<a href="' + HUB_ORIGIN + '/OmniStudy_Studio_2.html" target="_blank" class="omni-br-btn sec" style="text-decoration:none;">Open Full Hub ↗</a>' +
          '</div>';
          if (!unitItems.length) {
            html += '<div class="omni-br-card"><div style="font-size:12px;">No files in Unit ' + unitNum + ' yet. Drop NotebookLM audio, video, slides, or PDFs into <code>Study_Vault/_Inbox/</code> for auto-import.</div></div>';
          }
          unitItems.forEach(function (it, idx) {
            var fullUrl = HUB_ORIGIN + it.url;
            var mid = 'omniMedia_' + idx;
            html += '<div class="omni-br-card">' +
              '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
                '<strong style="font-size:12.5px;">[' + it.category.toUpperCase() + '] ' + it.title + '</strong>' +
                '<a href="' + fullUrl + '" target="_blank" class="omni-br-btn sec" style="text-decoration:none;">Open</a>' +
              '</div>';
            if (it.category === 'video') {
              html += '<video id="' + mid + '" controls src="' + fullUrl + '" style="width:100%;max-height:220px;border-radius:8px;background:#000;"></video>' +
                '<button type="button" class="omni-br-btn" onclick="window.__omniCreateMediaFlashcard(\'' + mid + '\',\'' + fullUrl + '\',\'video\',\'' + it.title.replace(/'/g, "\\'") + '\')">🃏 + Flashcard at [mm:ss]</button>';
            } else if (it.category === 'audio') {
              html += '<audio id="' + mid + '" controls src="' + fullUrl + '" style="width:100%;"></audio>' +
                '<button type="button" class="omni-br-btn" onclick="window.__omniCreateMediaFlashcard(\'' + mid + '\',\'' + fullUrl + '\',\'audio\',\'' + it.title.replace(/'/g, "\\'") + '\')">🃏 + Flashcard at [mm:ss]</button>';
            } else if (it.category === 'image') {
              html += '<img src="' + fullUrl + '" style="max-width:100%;max-height:200px;border-radius:8px;" />';
            }
            html += '</div>';
          });
          if (subjItems.length) {
            html += '<div style="font-size:12px;font-weight:700;margin-top:6px;">Other Units in ' + SUBJECT_LABEL + ' (' + subjItems.length + ')</div>';
            subjItems.slice(0, 12).forEach(function (it) {
              html += '<div class="omni-br-card" style="padding:7px 10px;flex-direction:row;justify-content:space-between;align-items:center;">' +
                '<span style="font-size:12px;">' + it.sectionId.toUpperCase() + ' • ' + it.title + '</span>' +
                '<a href="' + HUB_ORIGIN + it.url + '" target="_blank" class="omni-br-btn sec" style="text-decoration:none;">Open</a>' +
              '</div>';
            });
          }
          body.innerHTML = html;
        })
        .catch(function () {
          body.innerHTML = '<div class="omni-br-card"><strong>OmniStudy Server (port 8105) is reconnecting...</strong><div style="font-size:12px;">Run <code>Launch-Study-Studio-2.bat</code>; this panel will auto-connect as soon as it is live.</div></div>';
        });
      return;
    }

    if (activeTab === 'cards') {
      body.innerHTML = '<div style="font-size:12px;">Loading flashcards for ' + SUBJECT_LABEL + '...</div>';
      fetch(HUB_ORIGIN + '/api/flashcards?subject_id=' + encodeURIComponent(SUBJECT_ID))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          var cards = (d && d.flashcards) || [];
          if (!cards.length) {
            body.innerHTML = '<div class="omni-br-card">No flashcards yet for ' + SUBJECT_LABEL + '. Play any video/audio in Media & Vault and click <strong>🃏 + Flashcard at [mm:ss]</strong>!</div>';
            return;
          }
          body.innerHTML = cards.map(function (c) {
            var src = c.media_url ? (c.media_url + (c.time_sec ? '#t=' + Math.floor(c.time_sec) : '')) : '';
            var mHtml = '';
            if (src && c.media_type === 'video') {
              mHtml = '<video controls src="' + src + '" style="width:100%;max-height:180px;border-radius:8px;background:#000;"></video>';
            } else if (src && c.media_type === 'audio') {
              mHtml = '<audio controls src="' + src + '" style="width:100%;"></audio>';
            }
            return '<div class="omni-br-card">' +
              '<span style="font-size:10.5px;font-weight:800;opacity:0.75;">' + (c.context_key || '') + (c.time_sec ? ' • [' + formatTime(c.time_sec) + ']' : '') + '</span>' +
              '<strong>' + c.front + '</strong>' +
              '<div style="font-size:12px;white-space:pre-wrap;">' + c.back + '</div>' +
              mHtml +
            '</div>';
          }).join('');
        });
      return;
    }

    if (activeTab === 'notes') {
      body.innerHTML =
        '<div class="omni-br-card">' +
          '<strong style="font-size:12.5px;">Add Note / Pin Sticky for Unit ' + unitNum + '</strong>' +
          '<input id="omniNewNoteTitle" placeholder="Title (e.g. Key Formula / Exam Trap)" style="padding:7px;border-radius:6px;border:1px solid #CFC7B4;" />' +
          '<textarea id="omniNewNoteBody" rows="3" placeholder="Write note..." style="padding:7px;border-radius:6px;border:1px solid #CFC7B4;"></textarea>' +
          '<div style="display:flex;gap:8px;align-items:center;">' +
            '<label style="font-size:12px;display:flex;align-items:center;gap:4px;"><input type="checkbox" id="omniNewNotePin" checked /> Pin to Top</label>' +
            '<button type="button" class="omni-br-btn" id="omniSaveNoteBtn">Save to OmniStudy</button>' +
          '</div>' +
        '</div>' +
        '<div id="omniNotesList">Loading notes...</div>';

      document.getElementById('omniSaveNoteBtn').onclick = function () {
        var t = document.getElementById('omniNewNoteTitle').value.trim();
        var b = document.getElementById('omniNewNoteBody').value.trim();
        var pin = document.getElementById('omniNewNotePin').checked;
        if (!t && !b) return;
        fetch(HUB_ORIGIN + '/api/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            context_key: ctx,
            subject_id: SUBJECT_ID,
            title: t || ('Unit ' + unitNum + ' Note'),
            body: b,
            is_pinned: pin,
            pin_color: 'yellow'
          })
        }).then(function () { renderActiveTab(); });
      };

      fetch(HUB_ORIGIN + '/api/notes?context_key=' + encodeURIComponent(ctx))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          var notes = (d && d.notes) || [];
          var el = document.getElementById('omniNotesList');
          if (!el) return;
          if (!notes.length) {
            el.innerHTML = '<div style="font-size:12px;opacity:0.75;">No OmniStudy notes for Unit ' + unitNum + ' yet.</div>';
            return;
          }
          el.innerHTML = notes.map(function (n) {
            return '<div class="omni-br-card" style="margin-bottom:8px;">' +
              '<div style="display:flex;justify-content:space-between;"><strong>' + (n.is_pinned ? '📌 ' : '') + n.title + '</strong></div>' +
              '<div style="font-size:12px;white-space:pre-wrap;">' + n.body + '</div>' +
            '</div>';
          }).join('');
        });
      return;
    }

    if (activeTab === 'wheel') {
      body.innerHTML = '<div style="font-size:12px;">Loading saved wheel cards...</div>';
      fetch(HUB_ORIGIN + '/api/wheel?subject_id=' + encodeURIComponent(SUBJECT_ID))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          var cards = (d && d.cards) || [];
          if (!cards.length) {
            body.innerHTML = '<div class="omni-br-card">No saved notes/whiteboards yet for ' + SUBJECT_LABEL + '.</div>';
            return;
          }
          var pick = cards[Math.floor(Math.random() * cards.length)];
          body.innerHTML =
            '<button type="button" class="omni-br-btn" id="omniSpinBtn">🎲 Spin Random Recall (' + cards.length + ' items)</button>' +
            '<div class="omni-br-card">' +
              '<span style="font-size:11px;font-weight:800;">' + pick.kind.toUpperCase() + ' • ' + (pick.contextKey || '') + '</span>' +
              '<strong>' + (pick.title || 'Untitled') + '</strong>' +
              (pick.thumbUrl ? '<img src="' + HUB_ORIGIN + pick.thumbUrl + '" style="max-height:160px;border-radius:8px;" />' : '') +
              '<div style="font-size:12.5px;white-space:pre-wrap;">' + (pick.body || '') + '</div>' +
            '</div>';
          document.getElementById('omniSpinBtn').onclick = renderActiveTab;
        });
    }
  }

  document.addEventListener('click', function () {
    var drawer = document.getElementById('omniBridgeDrawer');
    if (drawer && drawer.classList.contains('open')) {
      setTimeout(function () {
        var ctxEl = document.getElementById('omniBridgeCtx');
        var nextText = SUBJECT_LABEL + ' • Unit ' + detectActiveUnit();
        if (ctxEl && ctxEl.textContent !== nextText) renderActiveTab();
      }, 150);
    }
  });

  function boot() {
    injectStyles();
    buildUI();
    checkHubHeartbeat();
    setInterval(checkHubHeartbeat, 5000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
