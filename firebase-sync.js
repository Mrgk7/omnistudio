/**
 * OmniStudy Studio 2 — Firebase Cloud Sync Bridge
 * Real-time sync for notes, GazBoard boards, flashcards, and study sessions
 * across ForgeStore, Edge PWA, and mobile browsers.
 *
 * Stays safely idle (zero errors) until firebase-config.js has a projectId.
 */
(function () {
  const cfg = window.OMNI_FIREBASE_CONFIG || {};
  const ownerEmail = (window.OMNI_FIREBASE_OWNER_EMAIL || "").trim().toLowerCase();
  const isConfigured = Boolean(cfg.apiKey && cfg.projectId && cfg.authDomain);

  const SYNC_COLLECTIONS = ["notes", "boards", "flashcards", "study_sessions"];
  let db = null;
  let auth = null;
  let currentUser = null;
  let unsubscribers = [];

  function createStatusPill() {
    if (document.getElementById("omniCloudSyncPill")) return;
    const pill = document.createElement("button");
    pill.id = "omniCloudSyncPill";
    pill.type = "button";
    pill.style.cssText = [
      "position:fixed",
      "right:14px",
      "bottom:14px",
      "z-index:9999",
      "display:flex",
      "align-items:center",
      "gap:6px",
      "padding:6px 11px",
      "border-radius:999px",
      "border:1px solid rgba(255,255,255,0.2)",
      "background:rgba(15,23,42,0.82)",
      "backdrop-filter:blur(10px)",
      "color:#e2e8f0",
      "font-family:Segoe UI Variable Text,Segoe UI,sans-serif",
      "font-size:11.5px",
      "font-weight:600",
      "cursor:pointer",
      "box-shadow:0 4px 14px rgba(0,0,0,0.25)"
    ].join(";");
    document.body.appendChild(pill);
    return pill;
  }

  function setStatus(label, dotColor, onClick) {
    const pill = document.getElementById("omniCloudSyncPill") || createStatusPill();
    if (!pill) return;
    pill.innerHTML = `<span style="width:7px;height:7px;border-radius:50%;background:${dotColor};display:inline-block;"></span><span>${label}</span>`;
    pill.onclick = onClick || null;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function initFirebaseSdk() {
    const base = "https://www.gstatic.com/firebasejs/10.14.1";
    await loadScript(`${base}/firebase-app-compat.js`);
    await loadScript(`${base}/firebase-auth-compat.js`);
    await loadScript(`${base}/firebase-firestore-compat.js`);

    if (!firebase.apps.length) {
      firebase.initializeApp(cfg);
    }
    auth = firebase.auth();
    db = firebase.firestore();
    try {
      await db.enablePersistence({ synchronizeTabs: true });
    } catch (_) {
      // Multi-tab or unsupported browser: continue online-only gracefully.
    }
  }

  function stopListeners() {
    unsubscribers.forEach((fn) => { try { fn(); } catch (_) {} });
    unsubscribers = [];
  }

  async function pullLocalApi(endpoint) {
    try {
      const res = await fetch(endpoint);
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  async function pushLocalSnapshotToCloud(uid) {
    if (!db || !uid) return;
    const base = db.collection("users").doc(uid);

    // Push notes from local Python API if running
    const notes = await pullLocalApi("/api/notes");
    if (Array.isArray(notes) && notes.length) {
      const batch = db.batch();
      notes.forEach((n) => {
        const id = String(n.id || n.key || Date.now()).replace(/[^A-Za-z0-9_.:-]/g, "_");
        batch.set(base.collection("notes").doc(id), { ...n, updatedAt: Date.now() }, { merge: true });
      });
      await batch.commit();
    }

    // Push flashcards if available
    const cards = await pullLocalApi("/api/flashcards");
    if (Array.isArray(cards) && cards.length) {
      const batch = db.batch();
      cards.forEach((c) => {
        const id = String(c.id || Date.now()).replace(/[^A-Za-z0-9_.:-]/g, "_");
        batch.set(base.collection("flashcards").doc(id), { ...c, updatedAt: Date.now() }, { merge: true });
      });
      await batch.commit();
    }

    // Push study sessions if available
    const sessions = await pullLocalApi("/api/sessions");
    if (Array.isArray(sessions) && sessions.length) {
      const batch = db.batch();
      sessions.forEach((s) => {
        const id = String(s.id || s.date || Date.now()).replace(/[^A-Za-z0-9_.:-]/g, "_");
        batch.set(base.collection("study_sessions").doc(id), { ...s, updatedAt: Date.now() }, { merge: true });
      });
      await batch.commit();
    }
  }

  function startRealtimeListeners(uid) {
    stopListeners();
    if (!db || !uid) return;
    const base = db.collection("users").doc(uid);

    SYNC_COLLECTIONS.forEach((col) => {
      const unsub = base.collection(col).onSnapshot(
        (snap) => {
          const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          window.dispatchEvent(new CustomEvent("omni:firebase-sync", { detail: { collection: col, items } }));
          if (col === "notes") window.__omniCloudNotes = items;
          if (col === "boards") window.__omniCloudBoards = items;
          if (col === "flashcards") window.__omniCloudFlashcards = items;
          if (col === "study_sessions") window.__omniCloudSessions = items;
        },
        (err) => {
          console.warn("[OmniFirebaseSync]", col, err?.message || err);
        }
      );
      unsubscribers.push(unsub);
    });
  }

  // Expose helper for GazBoard bridge & UI to save documents live to Firestore
  window.OmniFirebaseSync = {
    isConfigured,
    async upsert(collectionName, docId, payload) {
      if (!db || !currentUser || !docId) return false;
      const safeId = String(docId).replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 150);
      await db
        .collection("users")
        .doc(currentUser.uid)
        .collection(collectionName)
        .doc(safeId)
        .set({ ...payload, updatedAt: Date.now() }, { merge: true });
      return true;
    },
    async syncNow() {
      if (!currentUser) return;
      setStatus("Syncing...", "#f59e0b");
      await pushLocalSnapshotToCloud(currentUser.uid);
      setStatus("Cloud Synced", "#10b981", () => this.signOut());
    },
    async signIn() {
      if (!auth) return;
      const provider = new firebase.auth.GoogleAuthProvider();
      try {
        await auth.signInWithPopup(provider);
      } catch (err) {
        const msg = (err && (err.code || err.message)) || "popup failed";
        console.warn("[OmniFirebaseSync] signInWithPopup failed:", msg);
        setStatus("Sign-in: " + msg, "#f59e0b", () => this.signIn());
      }
    },
    async signOut() {
      if (!auth) return;
      if (confirm("Sign out of Firebase Cloud Sync on this device?")) {
        stopListeners();
        await auth.signOut();
      }
    }
  };

  // Capture GazBoard dirty events automatically so drawings sync to Firestore too
  window.addEventListener("message", (ev) => {
    const msg = ev.data || {};
    if (msg && msg.type === "gazboard-dirty" && currentUser && db) {
      window.OmniFirebaseSync.upsert("boards", msg.boardId || "default", {
        title: msg.title || msg.boardId,
        thumbPng: msg.thumbPng || "",
        boardData: msg.boardData || null,
        updatedAt: msg.updatedAt || Date.now()
      }).catch(() => {});
    }
  });

  async function boot() {
    if (!isConfigured) {
      setStatus("Cloud: Setup Needed", "#94a3b8", () => {
        alert("Paste your Firebase Web config into ./firebase-config.js to turn on live anywhere sync.");
      });
      return;
    }

    try {
      setStatus("Connecting...", "#f59e0b");
      await initFirebaseSdk();
      auth.onAuthStateChanged(async (user) => {
        if (!user) {
          currentUser = null;
          stopListeners();
          setStatus("Sign in to Sync", "#60a5fa", () => window.OmniFirebaseSync.signIn());
          return;
        }
        if (ownerEmail && (user.email || "").toLowerCase() !== ownerEmail) {
          await auth.signOut();
          setStatus("Account Blocked", "#ef4444");
          return;
        }
        currentUser = user;
        startRealtimeListeners(user.uid);
        try { await pushLocalSnapshotToCloud(user.uid); } catch (_) {}
        setStatus("Cloud Synced", "#10b981", () => window.OmniFirebaseSync.syncNow());
      });
    } catch (err) {
      console.warn("[OmniFirebaseSync] boot failed:", err);
      setStatus("Cloud Offline", "#ef4444", () => boot());
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
