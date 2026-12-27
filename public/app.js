/* SevaAngan (सेवा आँगन) — Plain JavaScript Offline-First PWA Frontend
   Zero frameworks. Connected to Node.js + Express + SQLite backend with IndexedDB outbox sync,
   Service Worker offline boot, Gemini speech-to-translated-text input, server-side AI, and PDF reports. */
(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var iso = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  var today = new Date(); today.setHours(0, 0, 0, 0);
  var TODAY = iso(today);
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function daysAgo(n) { return iso(addDays(today, -n)); }
  function fmt(s) { if (!s) return ''; var p = s.split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function fmtShort(s) { if (!s) return ''; var p = s.split('-'); return p[2] + '/' + p[1]; }
  function monthsOld(dob) {
    if (!dob) return 0;
    var p = dob.split('-').map(Number);
    var mo = (today.getFullYear() - p[0]) * 12 + (today.getMonth() + 1 - p[1]);
    if (today.getDate() < p[2]) mo--;
    return Math.max(0, mo);
  }
  function splitAge(dob) {
    var mo = monthsOld(dob);
    return { years: Math.floor(mo / 12), months: mo % 12, totalMonths: mo };
  }
  function dobFromAge(years, months) {
    var y = Math.max(0, Math.min(18, parseInt(years, 10) || 0));
    var m = Math.max(0, Math.min(11, parseInt(months, 10) || 0));
    var d = new Date(today.getFullYear() - y, today.getMonth() - m, 1);
    return iso(d);
  }
  function hhmm(t) { var d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  /* ---- Runtime state (Auth token stays strictly in JS memory — never localStorage) ---- */
  var authToken = null;
  var deviceId = null;
  try {
    deviceId = localStorage.getItem('sevaangan-device-id');
    if (!deviceId) {
      deviceId = 'dev-' + uuid();
      localStorage.setItem('sevaangan-device-id', deviceId);
    }
  } catch (e) {
    deviceId = 'dev-' + uuid();
  }

  var ui = {
    lang: (function () { try { return localStorage.getItem('sevaangan-lang') || 'hi'; } catch (e) { return 'hi'; } })(),
    theme: (function () { try { return localStorage.getItem('sevaangan-theme') || ''; } catch (e) { return ''; } })(),
    tab: 'att',
    gmode: 'q',
    open: null,
    sub: 'rep',
    vChild: '',
    vReason: '',
    vNote: '',
    lastRes: null,
    resetArm: false,
    authErr: '',
    authBusy: false,
    setupMode: false,
    demoMode: true,
    firebaseEnabled: false,
    needsSetup: false,
    aiProvider: 'none',
    netState: navigator.onLine ? 'online' : 'offline', // 'online' | 'slow' | 'offline'
    lastLatencyMs: null,
    syncing: false,
    pendingCount: 0,
    supData: null,
    supLoading: false,
    conflicts: [],
    voiceStatus: null,
    voiceTargetLang: '', // '' follows ui.lang, or explicit 'hi' | 'en'
    noteMic: { listening: false, transcribing: false, seconds: 0, error: '', lastOriginal: '', lastDetected: '' },
    manualH: 3,
    deferredInstallPrompt: null,
    isInstalled: window.matchMedia && window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true,
    isIOS: /iphone|ipad|ipod/i.test(window.navigator.userAgent || ''),
  };

  if (ui.theme) document.documentElement.setAttribute('data-theme', ui.theme);

  var S = {
    user: null,
    centres: [],
    activeCentre: null,
    children: [],
    attendance: {}, // { 'YYYY-MM-DD': { childId: true/false } }
    weights: [],    // [{ id, cid, date, kg, cm, ts }]
    visits: [],     // [{ id, cid, date, reason, note_hi, note_en, ts }]
    activities: [],
    actLogs: [],    // [{ id, date, activity_id, done }]
    whoAnchors: null,
    whoWarning: 'Approximate WHO weight-for-age limits — verify against the official WHO table before real use.',
    lastSave: null,
    lastSync: null,
    conflictCount: 0,
  };

  /* Bilingual text helper */
  function T(h, e) { return ui.lang === 'en' ? e : h; }
  function ageText(mo) { var y = Math.floor(mo / 12), m = mo % 12; return T(y + ' वर्ष' + (m ? ' ' + m + ' माह' : ''), y + ' yr' + (m ? ' ' + m + ' mo' : '')); }
  function nm(c) { return c ? T(c.name_hi, c.name_en) : '—'; }
  function sexLabel(c) { return c.sex === 'M' ? T('लड़का', 'Boy') : T('लड़की', 'Girl'); }

  /* ---- WHO Weight-for-Age limits (loaded from server config / fallback matches config/who-weight-for-age.ts) ---- */
  var WHO_DEFAULT = {
    M: { 36: [10.0, 11.3, 14.3], 48: [11.2, 12.7, 16.3], 60: [12.4, 14.1, 18.3] },
    F: { 36: [9.6, 10.8, 13.9], 48: [10.8, 12.3, 16.1], 60: [11.8, 13.7, 18.2] },
  };
  function thresholds(sex, mo) {
    var table = (S.whoAnchors && S.whoAnchors[sex]) || WHO_DEFAULT[sex];
    var m = Math.max(36, Math.min(60, mo));
    var lo = m <= 48 ? 36 : 48;
    var hi = lo + 12;
    var f = (m - lo) / 12;
    return table[lo].map(function (v, i) { return v + (table[hi][i] - v) * f; });
  }
  function classify(sex, mo, kg) {
    var th = thresholds(sex, mo);
    return { code: kg < th[0] ? 'severe' : (kg < th[1] ? 'under' : 'ok'), s3: th[0], s2: th[1], med: th[2] };
  }
  var LV = {
    severe: [['गंभीर कम वज़न', 'Severely underweight'], 'bad'],
    under: [['कम वज़न', 'Underweight'], 'warn'],
    watch: [['वज़न गिरा', 'Weight dropped'], 'warn'],
    ok: [['सामान्य', 'Normal'], 'ok'],
    none: [['वज़न बाकी', 'Not weighed'], 'mute'],
  };
  function lvName(lv) { return T(LV[lv][0][0], LV[lv][0][1]); }
  function chip(lv) { return '<span class="chip ' + LV[lv][1] + '">' + lvName(lv) + '</span>'; }

  /* ---- Toast ---- */
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.h);
    toast.h = setTimeout(function () { t.hidden = true; }, 3000);
  }

  /* ---- Real API helper ---- */
  function apiFetch(url, opts) {
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    if (authToken) headers['Authorization'] = 'Bearer ' + authToken;
    if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    return fetch(url, Object.assign({}, opts, { headers: headers })).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error(data.error || ('HTTP ' + res.status));
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  /* ---- Real network state detector (replaces simulated toggle!) ---- */
  function updateNetUI() {
    var n = $('#net');
    if (!n) return;
    n.className = 'net' + (ui.netState === 'offline' ? ' off' : (ui.netState === 'slow' ? ' slow' : ''));
    $('#net-t').textContent =
      ui.netState === 'offline' ? T('ऑफ़लाइन', 'Offline') :
      ui.netState === 'slow' ? T('धीमा', 'Slow') : T('ऑनलाइन', 'Online');
    drawBanner();
  }

  function probeNetwork() {
    if (!navigator.onLine) {
      ui.netState = 'offline';
      updateNetUI();
      return;
    }
    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    var connSlow = conn && (conn.effectiveType === '2g' || conn.effectiveType === 'slow-2g' || (conn.downlink > 0 && conn.downlink < 0.5));
    var t0 = performance.now();
    fetch('/api/health', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('offline');
        ui.lastLatencyMs = Math.round(performance.now() - t0);
        ui.netState = (connSlow || ui.lastLatencyMs > 1800) ? 'slow' : 'online';
        return r.json();
      })
      .then(function (info) {
        if (info && typeof info.demoMode === 'boolean') ui.demoMode = info.demoMode;
        if (info && info.aiProvider) ui.aiProvider = info.aiProvider;
        updateNetUI();
        if (ui.netState === 'online' && authToken && ui.pendingCount > 0) {
          syncNow(true);
        }
      })
      .catch(function () {
        ui.netState = 'offline';
        updateNetUI();
      });
  }

  window.addEventListener('online', function () {
    probeNetwork();
    toast(T('इंटरनेट वापस आ गया, सिंक हो रहा है…', 'Back online, syncing pending entries…'));
  });
  window.addEventListener('offline', function () {
    ui.netState = 'offline';
    updateNetUI();
    toast(T('ऑफ़लाइन मोड: सारा डेटा फ़ोन में सुरक्षित रहेगा', 'Offline mode: all data stays safe on this phone'));
  });

  /* ---- IndexedDB Cache & Outbox Sync ---- */
  function getStoredDemoResetAt() {
    try { return Number(localStorage.getItem('sevaangan-demo-reset-at') || 0) || 0; } catch (err) { return 0; }
  }
  function setStoredDemoResetAt(ts) {
    try { localStorage.setItem('sevaangan-demo-reset-at', String(Number(ts) || 0)); } catch (err) {}
  }
  function clearPhoneDataForReset(newResetAt) {
    Object.keys(qkTimers).forEach(function (k) { clearTimeout(qkTimers[k]); });
    qkTimers = {};
    qkPend = {};
    ui.pendingCount = 0;
    if (newResetAt) setStoredDemoResetAt(newResetAt);
    if (!window.SevaIDB) return Promise.resolve();
    return window.SevaIDB.clearAll();
  }

  function saveCache() {
    S.lastSave = Date.now();
    if (!window.SevaIDB) return;
    var key = S.activeCentre ? 'centre:' + S.activeCentre.id : 'last';
    window.SevaIDB.setState(key, S);
    window.SevaIDB.setState('last_centre_id', S.activeCentre ? S.activeCentre.id : null);
  }

  function refreshPendingCount() {
    if (!window.SevaIDB) return Promise.resolve(0);
    return window.SevaIDB.getOutbox().then(function (rows) {
      ui.pendingCount = rows.length;
      drawBanner();
      return rows.length;
    });
  }

  function queueMutation(entity, recordId, operation, payload) {
    var mut = {
      clientMutationId: uuid(),
      entity: entity,
      recordId: recordId,
      operation: operation,
      clientTs: Date.now(),
      payload: Object.assign({ centre_id: S.activeCentre ? S.activeCentre.id : '' }, payload || {}),
    };
    saveCache();
    if (!window.SevaIDB) return;
    window.SevaIDB.enqueue(mut).then(function () {
      return refreshPendingCount();
    }).then(function () {
      if (authToken && ui.netState === 'online') {
        scheduleAutoSync();
      }
    });
  }

  var syncTimer = null;
  function scheduleAutoSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { syncNow(true); }, 900);
  }

  function syncNow(silent) {
    if (!authToken || ui.syncing || !window.SevaIDB) return Promise.resolve();
    if (!navigator.onLine || ui.netState === 'offline') {
      if (!silent) toast(T('इंटरनेट नहीं है। डेटा फ़ोन में सुरक्षित है।', 'No internet. Data stays safe on the phone.'));
      return Promise.resolve();
    }
    return window.SevaIDB.getOutbox().then(function (rows) {
      if (!rows.length) {
        if (!silent) toast(T('सिंक के लिए कुछ बाकी नहीं', 'Everything is already synced'));
        return;
      }
      ui.syncing = true;
      drawBanner();
      return apiFetch('/api/sync', {
        method: 'POST',
        body: JSON.stringify({
          deviceId: deviceId,
          demoResetAt: getStoredDemoResetAt(),
          mutations: rows,
        }),
      }).then(function (res) {
        if (res && res.resetRequired) {
          return clearPhoneDataForReset(res.demoResetAt).then(function () {
            ui.syncing = false;
            return loadCentreData(S.activeCentre ? S.activeCentre.id : undefined);
          }).then(function () {
            toast(T('डेमो डेटा रीसेट हुआ — फ़ोन का पुराना डेटा साफ किया गया', 'Demo was reset — old phone data cleared'));
          });
        }
        if (res && res.demoResetAt && res.demoResetAt > getStoredDemoResetAt()) {
          setStoredDemoResetAt(res.demoResetAt);
        }
        var applied = 0;
        var conflicts = 0;
        var chain = Promise.resolve();
        (res.outcomes || []).forEach(function (o) {
          if (o.result !== 'rejected') {
            applied++;
            if (o.conflict) conflicts++;
            chain = chain.then(function () { return window.SevaIDB.removeOutbox(o.clientMutationId); });
          }
        });
        return chain.then(function () {
          S.lastSync = Date.now();
          S.conflictCount = (S.conflictCount || 0) + conflicts;
          saveCache();
          return refreshPendingCount();
        }).then(function () {
          ui.syncing = false;
          drawBanner();
          if (!silent || conflicts > 0) {
            toast(
              conflicts > 0
                ? T(applied + ' सिंक हुए (' + conflicts + ' टकराव लॉग में सुरक्षित)', applied + ' synced (' + conflicts + ' conflict logged safely)')
                : T(applied + ' प्रविष्टियाँ सर्वर पर सिंक हुईं', applied + ' entries synced to server')
            );
          }
        });
      }).catch(function (err) {
        ui.syncing = false;
        drawBanner();
        if (!silent) {
          toast(T('सिंक अभी नहीं हुआ, डेटा फ़ोन में सुरक्षित है: ', 'Sync paused, data is safe on phone: ') + err.message);
        }
      });
    });
  }

  /* ---- Data transforms from server bootstrap ---- */
  function hydrateFromBootstrap(data) {
    S.user = data.user;
    S.centres = data.centres || [];
    S.activeCentre = data.activeCentre || S.centres[0] || null;
    S.children = data.children || [];
    S.attendance = {};
    (data.attendance || []).forEach(function (a) {
      if (!S.attendance[a.att_date]) S.attendance[a.att_date] = {};
      S.attendance[a.att_date][a.child_id] = a.present === 1;
    });
    S.weights = (data.weights || []).map(function (w) {
      return {
        id: w.id,
        cid: w.child_id,
        date: w.entry_date,
        kg: Number(w.weight_kg),
        cm: w.height_cm === null ? null : Number(w.height_cm),
        ts: Number(w.updated_at),
      };
    });
    S.visits = (data.visits || []).map(function (v) {
      return {
        id: v.id,
        cid: v.child_id,
        date: v.visit_date,
        reason: v.reason,
        note_hi: v.note_hi || '',
        note_en: v.note_en || '',
        ts: Number(v.updated_at),
      };
    });
    S.activities = data.activities || [];
    S.actLogs = (data.activityLogs || []).map(function (l) {
      return { id: l.id, date: l.log_date, activity_id: l.activity_id, done: l.done === 1 };
    });
    if (data.whoReference && data.whoReference.anchors) {
      var map = { M: {}, F: {} };
      data.whoReference.anchors.forEach(function (a) {
        map[a.sex][a.ageMonths] = [a.sd3, a.sd2, a.median];
      });
      S.whoAnchors = map;
      S.whoWarning = data.whoReference.warning || S.whoWarning;
    }
    S.conflictCount = data.conflictCount || 0;
    S.lastSync = Date.now();
    var serverResetAt = Number(data.demoResetAt) || 0;
    var localResetAt = getStoredDemoResetAt();
    if (serverResetAt > localResetAt) {
      var hadOlderLocal = localResetAt > 0;
      clearPhoneDataForReset(serverResetAt).then(function () {
        saveCache();
        refreshPendingCount();
        if (hadOlderLocal) {
          toast(T('डेमो डेटा रीसेट हुआ — फ़ोन का पुराना डेटा साफ किया गया', 'Demo was reset — old phone data cleared'));
        }
      });
    } else {
      saveCache();
    }
  }

  function loadCentreData(centreId) {
    var qs = centreId ? '?centreId=' + encodeURIComponent(centreId) : '';
    return apiFetch('/api/bootstrap' + qs).then(function (data) {
      hydrateFromBootstrap(data);
      return refreshPendingCount();
    }).then(function () {
      showMainApp();
      fetchVoiceStatus();
      if (ui.tab === 'rep' && ui.sub === 'sup' && S.user.role === 'supervisor') loadSupervisorOverview();
    }).catch(function (err) {
      // Offline fallback: try loading cached centre state from IndexedDB
      if (window.SevaIDB && centreId) {
        return window.SevaIDB.getState('centre:' + centreId).then(function (cached) {
          if (cached && cached.children) {
            S = cached;
            showMainApp();
            toast(T('ऑफ़लाइन कैश से डेटा खुला', 'Loaded saved data from phone cache'));
          } else {
            throw err;
          }
        });
      }
      throw err;
    });
  }

  /* ---- Helpers ---- */
  function kid(id) { return S.children.filter(function (c) { return c.id === id; })[0]; }
  function childState(c) {
    var w = S.weights.filter(function (x) { return x.cid === c.id; }).sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : a.ts - b.ts;
    });
    var last = w[w.length - 1], prev = w[w.length - 2];
    if (!last) return { lv: 'none' };
    var k = classify(c.sex, monthsOld(c.dob), last.kg);
    var lv = k.code;
    var drop = prev ? Math.round((prev.kg - last.kg) * 100) / 100 : 0;
    if (lv === 'ok' && drop >= 0.3) lv = 'watch';
    return { lv: lv, last: last, prev: prev, drop: drop, k: k };
  }
  function recentAbsent(cid) {
    var days = Object.keys(S.attendance).sort().slice(-5), a = 0;
    days.forEach(function (d) { if (S.attendance[d][cid] === false) a++; });
    return a;
  }
  function visitedRecently(cid) {
    var from = daysAgo(7);
    return S.visits.some(function (v) { return v.cid === cid && v.date >= from; });
  }
  function todayW(cid) { return S.weights.filter(function (w) { return w.cid === cid && w.date === TODAY; })[0]; }
  function lastW(cid) {
    return S.weights.filter(function (w) { return w.cid === cid && w.date < TODAY; }).sort(function (a, b) { return b.ts - a.ts; })[0];
  }

  /* ---- Auth / First-run setup screen ---- */
  function showAuthScreen() {
    $('#auth-screen').hidden = false;
    $('#main-app').hidden = true;
    $('#navwrap').hidden = true;
    $('#fab').hidden = true;
    renderAuth();
  }

  function showMainApp() {
    $('#auth-screen').hidden = true;
    $('#main-app').hidden = false;
    $('#navwrap').hidden = false;
    $('#fab').hidden = false;
    drawTop();
    render();
  }

  function renderAuth() {
    var html = '<div class="auth-wrap">';
    html += '<div class="auth-head">' +
      '<div class="auth-logo"><svg viewBox="0 0 128 128" width="38" height="38"><circle cx="92" cy="34" r="12" fill="#f0a24a"/><path d="M64 26L26 58h12v38a6 6 0 0 0 6 6h40a6 6 0 0 0 6-6V58h12L64 26z" fill="#fff"/><rect x="54" y="72" width="20" height="30" rx="4" fill="#0e7a6e"/></svg></div>' +
      '<h1>' + T('सेवा आँगन', 'SevaAngan') + '</h1>' +
      '<p>' + T('आँगनवाड़ी कार्यकर्ता सहायता ऐप (ऑफ़लाइन-फ़र्स्ट)', 'Anganwadi Worker Support App (Offline-First)') + '</p>' +
      '<div style="margin-top:10px;display:flex;justify-content:center;gap:8px;align-items:center">' +
      '<div class="seg lang"><button data-a="lang" data-v="hi" class="' + (ui.lang === 'hi' ? 'on acc' : '') + '">हिं</button><button data-a="lang" data-v="en" class="' + (ui.lang === 'en' ? 'on acc' : '') + '">EN</button></div>' +
      '<button class="icon-btn" data-a="theme" aria-label="Theme">' + (isDarkActive() ? '☀' : '☾') + '</button>' +
      '</div></div>';

    var googleSvg = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>';
    var googleBtn = ui.firebaseEnabled
      ? '<button class="btn google" type="button" data-a="gsignin"' + (ui.authBusy ? ' disabled' : '') + '>' +
          googleSvg + '<span>' + (ui.authBusy ? T('साइन इन हो रहा है…', 'Signing in…') : T('Google से साइन इन करें', 'Continue with Google')) + '</span></button>' +
        '<div class="auth-or"><span>' + T('या फ़ोन नंबर से', 'or use phone number') + '</span></div>'
      : '';

    if (ui.needsSetup) {
      html += '<section class="card"><h2>' + T('पहली बार सेटअप', 'First-time Supervisor Setup') + '</h2>' +
        '<p class="sub" style="margin:6px 0 12px">' + T('प्रोडक्शन मोड (DEMO=false): पहला सुपरवाइज़र खाता बनाएँ।', 'Production mode (DEMO=false): Create the initial supervisor account.') + '</p>' +
        (ui.authErr ? '<div class="auth-err">' + esc(ui.authErr) + '</div>' : '') +
        googleBtn +
        '<form id="setup-form">' +
        '<div class="field"><label for="s-name">' + T('पूरा नाम', 'Full name') + '</label><input id="s-name" type="text" required placeholder="Kavita Sharma"></div>' +
        '<div class="field"><label for="s-phone">' + T('फ़ोन नंबर', 'Phone number') + '</label><input id="s-phone" type="tel" required placeholder="9876543200"></div>' +
        '<div class="field"><label for="s-pw">' + T('पासवर्ड (कम से कम 6 अक्षर)', 'Password (min 6 chars)') + '</label><input id="s-pw" type="password" required minlength="6"></div>' +
        '<div class="field"><label for="s-cname">' + T('केंद्र का नाम', 'Centre name') + '</label><input id="s-cname" type="text" required placeholder="Rampur AWC-1"></div>' +
        '<div class="field"><label for="s-ccode">' + T('केंद्र कोड', 'Centre code') + '</label><input id="s-ccode" type="text" required placeholder="AWC-01"></div>' +
        '<button class="btn primary block" type="submit"' + (ui.authBusy ? ' disabled' : '') + '>' + (ui.authBusy ? T('बन रहा है…', 'Creating…') : T('खाता बनाएँ और शुरू करें', 'Create account & start')) + '</button>' +
        '</form></section>';
    } else {
      html += '<section class="card"><h2>' + T('साइन इन करें', 'Sign in') + '</h2>' +
        '<p class="sub" style="margin:4px 0 12px">' + T('कार्यकर्ता अपने केंद्र का डेटा देखेंगी; सुपरवाइज़र सभी केंद्र देख सकेंगी।', 'Workers see their own centre; Supervisors see all assigned centres.') + '</p>' +
        (ui.authErr ? '<div class="auth-err">' + esc(ui.authErr) + '</div>' : '') +
        googleBtn +
        '<form id="login-form">' +
        '<div class="field"><label for="l-phone">' + T('फ़ोन नंबर', 'Phone number') + '</label><input id="l-phone" type="tel" autocomplete="username" required placeholder="9876543210"></div>' +
        '<div class="field"><label for="l-pw">' + T('पासवर्ड', 'Password') + '</label><input id="l-pw" type="password" autocomplete="current-password" required placeholder="••••••"></div>' +
        '<button class="btn primary block" type="submit"' + (ui.authBusy ? ' disabled' : '') + '>' + (ui.authBusy ? T('जाँच रहे हैं…', 'Signing in…') : T('साइन इन', 'Sign in')) + '</button>' +
        '</form>';
      if (ui.demoMode) {
        html += '<div class="demo-box"><b>' + T('डेमो लॉगिन (सिर्फ़ DEMO=true में)', 'Demo logins (DEMO=true only)') + '</b>' +
          '<p class="note" style="margin:4px 0 0">' + T('असली बच्चों का कोई डेटा नहीं। एक टैप में भरें:', 'No real children data. Tap to fill:') + '</p>' +
          '<div class="demo-btns">' +
          '<button class="btn small" type="button" data-a="filldemo" data-role="worker">' + T('कार्यकर्ता (AWC-A)', 'Worker (AWC-A)') + '</button>' +
          '<button class="btn small" type="button" data-a="filldemo" data-role="supervisor">' + T('सुपरवाइज़र (3 केंद्र)', 'Supervisor (3 centres)') + '</button>' +
          '</div></div>';
      }
      html += '</section>';
    }

    html += '<div class="privacy-note"><b>' + T('गोपनीयता एवं DPDP अधिनियम:', 'Privacy & DPDP Act:') + '</b> ' +
      T('कोई फ़ेस रिकॉग्निशन या फ़ोटो संग्रह नहीं। केवल आवश्यक डेटा सुरक्षित रखा जाता है और माता-पिता की सहमति से कभी भी हटाया जा सकता है।', 'No face recognition or photo storage. Only essential data is collected and can be erased anytime on guardian request.') +
      '</div></div>';
    $('#auth-screen').innerHTML = html;
  }

  /* ---- Header ---- */
  function isDarkActive() {
    if (ui.theme === 'dark') return true;
    if (ui.theme === 'light') return false;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function installBtnHtml() {
    if (ui.isInstalled) return '';
    if (ui.deferredInstallPrompt) {
      return '<button class="btn xs primary" data-a="install">' + T('ऐप इंस्टॉल', 'Install App') + '</button>';
    }
    if (ui.isIOS) {
      return '<button class="btn xs" data-a="iosguide">' + T('iOS इंस्टॉल', 'Install on iOS') + '</button>';
    }
    return '';
  }

  function drawBanner() {
    var b = $('#banner');
    if (!b) return;
    var st = ui.netState === 'offline' ? T('ऑफ़लाइन', 'Offline') : (ui.netState === 'slow' ? T('नेटवर्क धीमा', 'Slow network') : '');
    if (st || ui.pendingCount > 0 || ui.syncing) {
      b.innerHTML = '<div class="banner"><span>' +
        (st ? '<b>' + st + '</b> · ' : '') +
        (ui.syncing ? T('सिंक हो रहा है…', 'Syncing…') :
          ui.pendingCount > 0
            ? '<b class="num">' + ui.pendingCount + '</b> ' + T('प्रविष्टियाँ फ़ोन में सुरक्षित, सिंक बाकी', 'entries safe on phone, sync pending')
            : T('सिंक के लिए कुछ बाकी नहीं', 'Nothing waiting to sync')) +
        '</span>' +
        (ui.netState !== 'offline' && ui.pendingCount > 0 && !ui.syncing
          ? '<button class="btn xs" data-a="sync">' + T('सिंक करें', 'Sync now') + '</button>'
          : '') +
        '</div>';
    } else {
      b.innerHTML = '<p class="saved">✓ ' + T('सब कुछ फ़ोन में सुरक्षित', 'Everything is saved on the phone') +
        (S.lastSave ? ' · ' + hhmm(S.lastSave) : '') +
        (S.lastSync ? ' · ' + T('सिंक', 'Synced') + ' ' + hhmm(S.lastSync) : '') +
        (S.conflictCount > 0 ? ' · <button class="btn xs" data-a="showconflicts">' + S.conflictCount + ' ' + T('टकराव लॉग', 'conflicts') + '</button>' : '') +
        '</p>';
    }
  }

  function drawTop() {
    $('#h-title').textContent = T('सेवा आँगन', 'SevaAngan');
    var cName = S.activeCentre ? T(S.activeCentre.name_hi, S.activeCentre.name_en) : '';
    $('#today-line').textContent = fmt(TODAY) + (ui.demoMode ? ' · ' + T('डेमो डेटा', 'Demo data') : '') + (cName ? ' · ' + S.activeCentre.code : '');
    $('#lang').innerHTML =
      '<button data-a="lang" data-v="hi" class="' + (ui.lang === 'hi' ? 'on acc' : '') + '" aria-pressed="' + (ui.lang === 'hi') + '">हिं</button>' +
      '<button data-a="lang" data-v="en" class="' + (ui.lang === 'en' ? 'on acc' : '') + '" aria-pressed="' + (ui.lang === 'en') + '">EN</button>';
    $('#theme-btn').textContent = isDarkActive() ? '☀' : '☾';
    try { document.documentElement.lang = ui.lang === 'en' ? 'en' : 'hi'; } catch (e) {}

    var centreSelect = '';
    if (S.centres.length > 1) {
      centreSelect = '<select id="centre-switch" aria-label="Centre" style="min-height:32px;padding:3px 8px;font-size:.76rem;width:auto;max-width:140px">' +
        S.centres.map(function (c) {
          return '<option value="' + esc(c.id) + '"' + (S.activeCentre && c.id === S.activeCentre.id ? ' selected' : '') + '>' + esc(c.code) + '</option>';
        }).join('') + '</select>';
    }
    var userName = S.user ? esc(S.user.name) + ' (' + (S.user.role === 'supervisor' ? T('सुपरवाइज़र', 'Supervisor') : T('कार्यकर्ता', 'Worker')) + ')' : '';
    $('#header-actions').innerHTML =
      '<span class="user-pill">' + userName + '</span>' +
      '<div class="header-btns">' + centreSelect + installBtnHtml() +
      '<button class="btn xs ghost" data-a="logout">' + T('बाहर निकलें', 'Sign out') + '</button></div>';

    updateNetUI();
    drawFab();
  }

  /* ---- Bottom Nav ---- */
  var ICON = {
    att: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M8 2v4M16 2v4M8 14l3 3 5-6"/></svg>',
    grow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21h14l-1.5-12h-11z"/><path d="M9 9a3 3 0 0 1 6 0M12 9l2-2"/></svg>',
    visit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10M10 20v-6h4v6"/></svg>',
    act: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5M9 8h6"/></svg>',
    rep: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h5"/></svg>',
  };
  var TABS = [['att', 'हाज़िरी', 'Attendance'], ['grow', 'वज़न', 'Weight'], ['visit', 'दौरा', 'Visits'], ['act', 'गतिविधि', 'Activities'], ['rep', 'रिपोर्ट', 'Report']];
  function drawNav() {
    $('#navwrap').setAttribute('aria-label', T('मुख्य मेन्यू', 'Main menu'));
    $('#nav').innerHTML = TABS.map(function (t) {
      return '<button data-a="tab" data-t="' + t[0] + '" class="' + (ui.tab === t[0] ? 'on' : '') + '" aria-current="' + (ui.tab === t[0]) + '">' +
        ICON[t[0]] + '<b>' + T(t[1], t[2]) + '</b><em>' + T(t[2], t[1]) + '</em></button>';
    }).join('');
  }

  /* ---- TAB 1: Attendance ---- */
  function renderAtt() {
    var rec = S.attendance[TODAY] || {}, N = S.children.length || 0;
    var pres = 0, marked = 0;
    S.children.forEach(function (c) { if (rec[c.id] !== undefined) { marked++; if (rec[c.id]) pres++; } });
    var pct = N ? Math.round((marked / N) * 100) : 0;
    var rows = S.children.length ? S.children.map(function (c) {
      var v = rec[c.id];
      return '<div class="row"><div class="who"><b>' + esc(nm(c)) + '</b><span>' + ageText(monthsOld(c.dob)) + ' · ' + sexLabel(c) + '</span></div>' +
        '<div class="seg" role="group" aria-label="' + esc(nm(c)) + '">' +
        '<button class="' + (v === true ? 'on ok' : '') + '" data-a="att" data-id="' + esc(c.id) + '" data-v="1" aria-pressed="' + (v === true) + '">' + T('उपस्थित', 'Present') + '</button>' +
        '<button class="' + (v === false ? 'on bad' : '') + '" data-a="att" data-id="' + esc(c.id) + '" data-v="0" aria-pressed="' + (v === false) + '">' + T('अनुपस्थित', 'Absent') + '</button></div></div>';
    }).join('') : '<p class="sub">' + T('इस केंद्र में अभी कोई बच्चा पंजीकृत नहीं है। रिपोर्ट टैब से जोड़ें।', 'No children registered yet. Add a child from the Report tab.') + '</p>';

    return '<section class="card"><div class="head"><h2>' + T('आज की हाज़िरी', "Today's attendance") + '</h2><span class="sub num">' + marked + ' / ' + N + ' ' + T('दर्ज', 'marked') + '</span></div>' +
      '<div class="meter" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' +
      '<p class="sub num" style="margin-top:8px">' + T('उपस्थित', 'Present') + ': <b>' + pres + '</b> · ' + T('अनुपस्थित', 'Absent') + ': <b>' + (marked - pres) + '</b></p>' +
      '<div class="btn-row" style="margin-top:10px"><button class="btn small" data-a="allpresent"' + (N ? '' : ' disabled') + '>' + T('सभी उपस्थित करें', 'Mark all present') + '</button></div></section>' +
      '<section class="card">' + rows + '</section>' +
      '<p class="note">' + T('एक बार की एंट्री से हाज़िरी, गतिविधि सुझाव और मासिक रिपोर्ट तीनों बनते हैं।', 'One entry feeds attendance, activity suggestions, and the monthly report.') + '</p>';
  }

  /* ---- TAB 2: Weight & Height ---- */
  function qkStatus(c) {
    var st = childState(c);
    return todayW(c.id)
      ? chip(st.lv) + ' <span class="chip ok">✓ ' + T('सुरक्षित', 'Saved') + '</span>'
      : '<span class="chip mute">' + T('आज बाकी', 'To do') + '</span>';
  }
  function qkHead() {
    var n = 0, N = S.children.length;
    S.children.forEach(function (c) { if (todayW(c.id)) n++; });
    return '<div class="head"><h2>' + T('आज का वज़न', "Today's weights") + '</h2><span class="sub num">' + n + ' / ' + N + ' ' + T('दर्ज', 'done') + '</span></div>' +
      '<div class="meter" aria-hidden="true"><span style="width:' + (N ? Math.round((n / N) * 100) : 0) + '%"></span></div>';
  }
  function qkRow(c) {
    var tw = todayW(c.id), lw = lastW(c.id), id = esc(c.id), n = esc(nm(c));
    return '<div class="row"><div class="who"><b>' + n + '</b><span>' + ageText(monthsOld(c.dob)) + ' · ' + T('पिछली बार', 'last') + ' ' + (lw ? lw.kg.toFixed(1) + ' kg' : '—') + '</span></div>' +
      '<div class="qk-ctl">' +
      '<button class="st" data-a="qstep" data-id="' + id + '" data-d="-0.1" aria-label="' + n + ' −0.1 kg">−</button>' +
      '<input class="qk-kg" id="kg-' + id + '" data-q="kg" data-id="' + id + '" type="number" inputmode="decimal" step="0.1" min="5" max="40" placeholder="' + (lw ? lw.kg.toFixed(1) : 'kg') + '" value="' + (tw ? tw.kg.toFixed(1) : '') + '" aria-label="' + n + ' kg">' +
      '<button class="st" data-a="qstep" data-id="' + id + '" data-d="0.1" aria-label="' + n + ' +0.1 kg">+</button>' +
      '<input class="qk-cm" id="cm-' + id + '" data-q="cm" data-id="' + id + '" type="number" inputmode="decimal" step="0.5" placeholder="' + (lw && lw.cm ? lw.cm : 'cm') + '" value="' + (tw && tw.cm ? tw.cm : '') + '" aria-label="' + n + ' cm">' +
      '<button class="btn small" data-a="qsame" data-id="' + id + '">' + T('वही', 'Same') + '</button></div>' +
      '<div class="qk-st" id="qs-' + id + '">' + qkStatus(c) + '</div></div>';
  }

  var qkTimers = {}, qkPend = {};
  function upsertWeightLocal(cid, kg, cm) {
    var existing = todayW(cid);
    var recId = existing ? existing.id : uuid();
    var rec = { id: recId, cid: cid, date: TODAY, kg: Math.round(kg * 10) / 10, cm: (cm !== null && !isNaN(cm) && cm >= 40 && cm <= 140) ? cm : null, ts: Date.now() };
    var ix = -1;
    S.weights.forEach(function (w, i) { if (w.cid === cid && w.date === TODAY) ix = i; });
    if (ix >= 0) S.weights[ix] = rec; else S.weights.push(rec);
    queueMutation('growth_entries', recId, 'upsert', {
      child_id: cid,
      entry_date: TODAY,
      weight_kg: rec.kg,
      height_cm: rec.cm,
    });
    return rec;
  }

  function qkSave(id) {
    delete qkPend[id]; clearTimeout(qkTimers[id]);
    var ke = document.getElementById('kg-' + id), ce = document.getElementById('cm-' + id);
    if (!ke) return;
    var kg = parseFloat(ke.value), cm = ce ? parseFloat(ce.value) : NaN;
    if (!(kg >= 5 && kg <= 40)) return;
    upsertWeightLocal(id, kg, isNaN(cm) ? null : cm);
    var s = document.getElementById('qs-' + id); if (s) s.innerHTML = qkStatus(kid(id));
    var h = $('#qk-head'); if (h) h.innerHTML = qkHead();
  }
  function qkDebounce(id) { qkPend[id] = true; clearTimeout(qkTimers[id]); qkTimers[id] = setTimeout(function () { qkSave(id); }, 450); }
  function qkFlush() { Object.keys(qkPend).forEach(function (k) { qkSave(k); }); }

  function formHtml(c) {
    var st = childState(c), def = st.last ? st.last.kg : 12, cm = st.last && st.last.cm ? st.last.cm : 95;
    var th = thresholds(c.sex, monthsOld(c.dob));
    return '<div class="form"><div class="field"><label for="kg-in">' + T('आज का वज़न (किलो)', "Today's weight (kg)") + '</label><div class="stepper">' +
      '<button data-a="step" data-d="-0.1" aria-label="-0.1 kg">−</button>' +
      '<input id="kg-in" type="number" inputmode="decimal" step="0.1" min="5" max="40" value="' + def + '" data-id="' + esc(c.id) + '">' +
      '<button data-a="step" data-d="0.1" aria-label="+0.1 kg">+</button></div></div>' +
      '<div class="field"><label for="cm-in">' + T('ऊँचाई (सेमी, वैकल्पिक)', 'Height (cm, optional)') + '</label><input id="cm-in" type="number" inputmode="decimal" step="0.5" value="' + cm + '"></div>' +
      '<div id="live" class="live mute"></div>' +
      '<p class="note" style="margin:0 0 10px">' + T('इस उम्र की अनुमानित सीमा', 'Approx limits for this age') + ': −3SD ' + th[0].toFixed(1) + ' · −2SD ' + th[1].toFixed(1) + ' · ' + T('औसत', 'median') + ' ' + th[2].toFixed(1) + ' kg</p>' +
      '<div style="display:flex;gap:8px"><button class="btn primary" data-a="saveW" data-id="' + esc(c.id) + '">' + T('वज़न दर्ज करें', 'Save weight') + '</button><button class="btn ghost" data-a="closeW">' + T('बंद करें', 'Close') + '</button></div></div>';
  }
  function resAdvice(lv) {
    if (lv === 'severe') return T('तुरंत सुपरवाइज़र या ANM को बताएँ और गृह दौरा तय करें।', 'Tell the supervisor or ANM now and plan a home visit.');
    if (lv === 'under') return T('अगले दौरे में पोषण पर बात करें और अगले हफ़्ते दोबारा वज़न लें।', 'Discuss nutrition at the next visit and weigh again next week.');
    if (lv === 'watch') return T('वज़न घटा है, अगले हफ़्ते दोबारा जाँचें।', 'Weight has dropped, check again next week.');
    return T('वज़न ठीक चल रहा है।', 'Weight is on track.');
  }
  function previewW() {
    var inp = $('#kg-in'); if (!inp) return;
    var c = kid(inp.dataset.id), kg = parseFloat(inp.value), el = $('#live');
    if (!c || !el) return;
    if (!(kg >= 5 && kg <= 40)) { el.className = 'live warn'; el.textContent = T('वज़न 5 से 40 किलो के बीच भरें', 'Enter a weight between 5 and 40 kg'); return; }
    var k = classify(c.sex, monthsOld(c.dob), kg), lw = lastW(c.id), drop = lw ? Math.round((lw.kg - kg) * 100) / 100 : 0;
    var lv = k.code; if (lv === 'ok' && drop >= 0.3) lv = 'watch';
    el.className = 'live ' + LV[lv][1];
    el.innerHTML = '<b>' + lvName(lv) + '</b>' +
      (drop >= 0.3 ? ' · ' + T('पिछली बार से ' + drop.toFixed(1) + ' किलो कम', drop.toFixed(1) + ' kg less than last time') : (lw ? ' · ' + T('पिछली बार ', 'last time ') + lw.kg.toFixed(1) + ' kg' : ''));
  }
  function renderGrow() {
    var sw = '<div class="seg wide"><button class="' + (ui.gmode === 'q' ? 'on acc' : '') + '" data-a="gmode" data-v="q">' + T('तेज़ एंट्री', 'Quick entry') + '</button><button class="' + (ui.gmode === 'o' ? 'on acc' : '') + '" data-a="gmode" data-v="o">' + T('एक-एक करके', 'One by one') + '</button></div>';
    if (ui.gmode === 'o') {
      var rows = S.children.map(function (c) {
        var st = childState(c), open = ui.open === c.id;
        var info = st.last ? '<span class="num">' + st.last.kg.toFixed(1) + ' kg</span> · ' + fmtShort(st.last.date) + (st.drop >= 0.3 ? ' · <b style="color:var(--bad)">−' + st.drop.toFixed(1) + '</b>' : '') : T('अभी तक नहीं', 'not yet');
        return '<div class="row"><div class="who"><b>' + esc(nm(c)) + '</b><span>' + ageText(monthsOld(c.dob)) + ' · ' + info + '</span></div>' +
          '<div style="display:flex;align-items:center;gap:8px">' + chip(st.lv) + '<button class="btn small" data-a="openW" data-id="' + esc(c.id) + '">' + (open ? T('खुला', 'Open') : T('वज़न लें', 'Weigh')) + '</button></div>' +
          (open ? formHtml(c) : '') + '</div>';
      }).join('');
      var res = ui.lastRes ? '<section class="card" style="border-color:var(--accent)"><div class="head"><h2>' + T('दर्ज हो गया', 'Saved') + '</h2><span class="sub">' + esc(nm(kid(ui.lastRes.cid))) + ' · ' + ui.lastRes.kg.toFixed(1) + ' kg</span></div><p>' + lvName(ui.lastRes.lv) + '. ' + resAdvice(ui.lastRes.lv) + '</p></section>' : '';
      return sw + res + '<section class="card"><div class="head"><h2>' + T('वज़न और ऊँचाई', 'Weight and height') + '</h2><span class="sub">' + T('बच्चे पर टैप करें', 'Tap a child') + '</span></div>' + rows +
        '<p class="note">' + esc(T('कम वज़न सीमाएँ अनुमानित हैं। असली उपयोग से पहले आधिकारिक WHO तालिका से मिलान करें।', S.whoWarning)) + '</p></section>';
    }
    return sw + '<section class="card"><div id="qk-head">' + qkHead() + '</div><p class="note">' + T('हर बदलाव अपने आप फ़ोन में सेव होता है और नेटवर्क आने पर सिंक होता है। "वही" से पिछला वज़न एक टैप में भर जाता है।', 'Every change autosaves to the phone and syncs when online. "Same" fills the previous weight in one tap.') + '</p></section>' +
      '<section class="card">' + S.children.map(qkRow).join('') +
      '<p class="note">' + esc(T('कम वज़न सीमाएँ अनुमानित हैं। असली उपयोग से पहले आधिकारिक WHO तालिका से मिलान करें।', S.whoWarning)) + '</p></section>';
  }

  /* ---- TAB 3: Home Visits ---- */
  var REASONS = [
    ['ab', ['अनुपस्थित बच्चा', 'Absent child']],
    ['wt', ['वज़न चिंता', 'Weight concern']],
    ['mo', ['गर्भवती या धात्री माँ', 'Pregnant or nursing mother']],
    ['vx', ['टीकाकरण याद दिलाना', 'Vaccination reminder']],
  ];
  function reasonName(k) { var r = REASONS.filter(function (x) { return x[0] === k; })[0]; return r ? T(r[1][0], r[1][1]) : k; }
  function suggestions() {
    var out = [];
    S.children.forEach(function (c) {
      var st = childState(c), why = [];
      if (st.lv === 'severe' || st.lv === 'under' || st.lv === 'watch') why.push(lvName(st.lv));
      var ab = recentAbsent(c.id);
      if (ab >= 3) why.push(T('पिछले 5 दिन में ' + ab + ' दिन अनुपस्थित', 'Absent ' + ab + ' of last 5 days'));
      if (why.length) out.push({ c: c, why: why, done: visitedRecently(c.id), absent: ab >= 3, low: st.lv !== 'ok' && st.lv !== 'none' });
    });
    return out;
  }
  function renderVisit() {
    var sg = suggestions();
    var sgHtml = sg.length ? sg.map(function (s) {
      return '<div class="row"><div class="who"><b>' + esc(nm(s.c)) + '</b><span>' + esc(s.why.join(' · ')) + '</span></div>' +
        (s.done ? '<span class="chip ok">' + T('दौरा हो चुका', 'Visited') + '</span>' : '<button class="btn small" data-a="vpick" data-id="' + esc(s.c.id) + '" data-r="' + (s.absent && !s.low ? 'ab' : 'wt') + '">' + T('दौरा लिखें', 'Log visit') + '</button>') + '</div>';
    }).join('') : '<p class="sub">' + T('आज कोई ज़रूरी दौरा नहीं।', 'No urgent visits today.') + '</p>';

    var opts = '<option value="">' + T('बच्चा चुनें', 'Choose a child') + '</option>' +
      S.children.map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === ui.vChild ? ' selected' : '') + '>' + esc(nm(c)) + '</option>'; }).join('');
    var chips = REASONS.map(function (r) {
      return '<button class="pick' + (ui.vReason === r[0] ? ' on' : '') + '" data-a="vreason" data-r="' + r[0] + '">' + T(r[1][0], r[1][1]) + '</button>';
    }).join('');
    var recent = S.visits.slice().sort(function (a, b) { return b.ts - a.ts; }).slice(0, 6).map(function (v) {
      var c = kid(v.cid), nt = T(v.note_hi || v.note_en, v.note_en || v.note_hi);
      return '<div class="row"><div class="who"><b>' + esc(c ? nm(c) : '—') + '</b><span>' + fmtShort(v.date) + ' · ' + esc(reasonName(v.reason)) + (nt ? ' · ' + esc(nt) : '') + '</span></div></div>';
    }).join('');

      var nmState = ui.noteMic;
      var noteMicBtnCls = 'btn small' + (nmState.listening ? ' rec' : '');
      var noteMicIcon = SVG_MIC;
      var noteTarget = getVoiceTargetLang();
      var noteMicLbl = nmState.transcribing
        ? noteMicIcon + ' ' + T('अनुवाद हो रहा है…', 'Translating…')
        : nmState.listening
          ? noteMicIcon + ' ' + T('रोकें', 'Stop') + ' · ' + fmtRecTime(nmState.seconds)
          : noteMicIcon + ' ' + T('बोलकर लिखें', 'Voice note');
      var noteStatusHtml = '';
      if (nmState.listening) {
        noteStatusHtml = '<div class="note-rec-bar" role="status"><span><span class="rec-dot"></span>' + T('सुन रहे हैं… बोलिए', 'Listening… speak now') + ' (<span id="v-mic-time">' + fmtRecTime(nmState.seconds) + '</span>)</span><button type="button" class="btn xs rec" data-a="vmic">' + T('रोकें', 'Stop') + '</button></div>';
      } else if (nmState.transcribing) {
        noteStatusHtml = '<div class="note-rec-bar busy" role="status"><span>' + T('Gemini आवाज़ को अनुवादित टेक्स्ट में बदल रहा है…', 'Gemini is translating speech to text…') + '</span></div>';
      } else if (nmState.error) {
        noteStatusHtml = '<p class="note" style="color:var(--bad)" role="alert">' + esc(nmState.error) + '</p>';
      } else if (nmState.lastOriginal) {
        noteStatusHtml = '<p class="note" style="color:var(--accent)"><b>' + T('सुना गया', 'Heard') + ' (' + esc(nmState.lastDetected || 'Speech') + '):</b> ' + esc(nmState.lastOriginal) + '</p>';
      }

    return '<section class="card"><div class="head"><h2>' + T('आज देखने योग्य', 'To visit today') + '</h2><span class="sub">' + T('अपने आप सुझाए गए', 'suggested automatically') + '</span></div>' + sgHtml + '</section>' +
      '<section class="card"><div class="head"><h2>' + T('गृह दौरा दर्ज करें', 'Log a home visit') + '</h2></div>' +
      '<div class="field"><label for="v-child">' + T('बच्चा', 'Child') + '</label><select id="v-child">' + opts + '</select></div>' +
      '<div class="field"><label>' + T('कारण', 'Reason') + '</label><div class="chips">' + chips + '</div></div>' +
      '<div class="field">' +
        '<div class="note-head"><label for="v-note">' + T('टिप्पणी (वैकल्पिक)', 'Note (optional)') + '</label>' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
            '<div class="seg lang" role="group" aria-label="' + T('अनुवाद भाषा', 'Translate speech to') + '">' +
              '<button type="button" data-a="vtarget" data-v="hi" class="' + (noteTarget === 'hi' ? 'on acc' : '') + '">→ हिं</button>' +
              '<button type="button" data-a="vtarget" data-v="en" class="' + (noteTarget === 'en' ? 'on acc' : '') + '">→ EN</button>' +
            '</div>' +
            '<button type="button" class="' + noteMicBtnCls + '" id="v-mic" data-a="vmic"' + (nmState.transcribing ? ' disabled' : '') + ' aria-pressed="' + (nmState.listening ? 'true' : 'false') + '">' + noteMicLbl + '</button>' +
          '</div>' +
        '</div>' +
        '<textarea id="v-note" placeholder="' + T('जैसे: माँ से पोषण पर बात हुई', 'e.g. talked to mother about feeding') + '">' + esc(ui.vNote) + '</textarea>' +
        noteStatusHtml +
        '<p class="note">' + T('किसी भी भाषा में बोलें — Gemini अनुवाद करके टिप्पणी में जोड़ेगा। ऑफ़लाइन होने पर कीबोर्ड माइक इस्तेमाल करें।', 'Speak in any language — Gemini translates it into the selected language. When offline, use your keyboard mic.') + '</p>' +
      '</div>' +
      '<button class="btn primary block" data-a="saveV">' + T('दौरा दर्ज करें', 'Save visit') + '</button></section>' +
      '<section class="card"><div class="head"><h2>' + T('हाल के दौरे', 'Recent visits') + '</h2></div>' + (recent || '<p class="sub">' + T('अभी कोई दौरा दर्ज नहीं।', 'No visits logged yet.') + '</p>') + '</section>';
  }

  /* ---- TAB 4: Activities ---- */
  var CAT = { kahani: ['कहानी', 'Story'], geet: ['गीत', 'Song'], khel: ['खेल', 'Game'] };
  function presentKids() {
    var rec = S.attendance[TODAY] || {}, p = S.children.filter(function (c) { return rec[c.id] === true; });
    return { list: p.length ? p : S.children, real: p.length > 0 };
  }
  function pickActs() {
    var pk = presentKids();
    var ages = pk.list.length ? pk.list.map(function (c) { return monthsOld(c.dob); }).sort(function (a, b) { return a - b; }) : [48];
    var med = ages[Math.floor(ages.length / 2)] / 12;
    var day = Math.floor(today.getTime() / 864e5), out = [];
    ['kahani', 'geet', 'khel'].forEach(function (cat, i) {
      var all = S.activities.filter(function (a) { return a.cat === cat; });
      if (!all.length) return;
      var fit = all.filter(function (a) { return med >= a.min && med < a.max + 1; });
      var pool = fit.length ? fit : all;
      out.push(pool[(day + i) % pool.length]);
    });
    return { picks: out, pk: pk, ages: ages };
  }
  function doneToday(aid) { return S.actLogs.some(function (l) { return l.date === TODAY && l.activity_id === aid && l.done; }); }
  function actCard(a, open) {
    var d = doneToday(a.id);
    return '<div class="act"><div style="display:flex;gap:6px;flex-wrap:wrap">' +
      '<span class="chip acc">' + T(CAT[a.cat][0], CAT[a.cat][1]) + '</span>' +
      '<span class="chip mute">' + esc(T(a.area[0], a.area[1])) + '</span>' +
      '<span class="chip mute num">' + a.min + '–' + a.max + ' ' + T('वर्ष', 'yrs') + '</span></div>' +
      '<h3>' + esc(T(a.t[0], a.t[1])) + '</h3><p class="sub">' + T('सामग्री', 'Materials') + ': ' + esc(T(a.mat[0], a.mat[1])) + '</p>' +
      '<details' + (open ? ' open' : '') + '><summary>' + T('कैसे कराएँ', 'How to do it') + '</summary><ol>' +
      a.s.map(function (x) { return '<li>' + esc(T(x[0], x[1])) + '</li>'; }).join('') + '</ol></details>' +
      '<button class="btn small ' + (d ? '' : 'primary') + '" data-a="actdone" data-id="' + esc(a.id) + '">' + (d ? '✓ ' + T('आज कराई गई', 'Done today') : T('आज कराई', 'Mark as done')) + '</button></div>';
  }
  function renderAct() {
    var r = pickActs(), n = r.pk.list.length, lo = Math.floor(r.ages[0] / 12), hi = Math.floor(r.ages[r.ages.length - 1] / 12);
    var rest = S.activities.filter(function (a) { return r.picks.indexOf(a) < 0; });
    return '<section class="card"><div class="head"><h2>' + T('आज की योजना', "Today's plan") + '</h2></div>' +
      '<p class="sub">' + (r.pk.real ? T('आज उपस्थित ' + n + ' बच्चे', n + ' children present today') : T('हाज़िरी भरी नहीं है, सभी ' + n + ' बच्चों के हिसाब से', 'Attendance not marked, planned for all ' + n + ' children')) + ' · ' + T('उम्र ' + lo + '–' + hi + ' वर्ष', 'ages ' + lo + '–' + hi) + '</p>' +
      '<div style="margin-top:12px">' + r.picks.map(function (a, i) { return actCard(a, i === 0); }).join('') + '</div></section>' +
      '<section class="card"><details><summary>' + T('सभी गतिविधियाँ (' + S.activities.length + ' कुल, ' + rest.length + ' और)', 'All activities (' + S.activities.length + ' total, ' + rest.length + ' more)') + '</summary><div style="margin-top:10px">' + rest.map(function (a) { return actCard(a, false); }).join('') + '</div></details></section>';
  }

  /* ---- TAB 5: Report, Supervisor & DPDP Management ---- */
  function metrics() {
    var from = daysAgo(29);
    var days = Object.keys(S.attendance).filter(function (d) { return d >= from && d <= TODAY && Object.keys(S.attendance[d]).length > 0; }).sort();
    var pres = 0, tot = 0;
    days.forEach(function (d) { var r = S.attendance[d]; for (var id in r) { tot++; if (r[id]) pres++; } });
    var weighed = 0, severe = 0, under = 0, watch = 0, risk = [];
    S.children.forEach(function (c) {
      var st = childState(c);
      if (st.last && st.last.date >= from) weighed++;
      if (st.lv === 'severe') severe++; else if (st.lv === 'under') under++; else if (st.lv === 'watch') watch++;
      if (st.lv === 'severe' || st.lv === 'under' || st.lv === 'watch') risk.push({ c: c, st: st });
    });
    var visits = S.visits.filter(function (v) { return v.date >= from; }).length;
    var actDays = {}; S.actLogs.forEach(function (a) { if (a.date >= from && a.done) actDays[a.date] = 1; });
    return {
      from: from, days: days.length, att: tot ? Math.round((pres / tot) * 100) : 0,
      weighed: weighed, N: S.children.length, severe: severe, under: under, watch: watch,
      visits: visits, actDays: Object.keys(actDays).length, risk: risk,
    };
  }
  function reportText(m) {
    var cn = S.activeCentre ? T(S.activeCentre.name_hi, S.activeCentre.name_en) + ' (' + S.activeCentre.code + ')' : 'AWC';
    if (ui.lang === 'en') {
      return 'Anganwadi monthly report (last 30 days)\n' +
        'Period: ' + fmt(m.from) + ' to ' + fmt(TODAY) + '\n' +
        'Centre: ' + cn + '\n\n' +
        'Registered children: ' + m.N + '\n' +
        'Days with attendance recorded: ' + m.days + '\n' +
        'Average attendance: ' + m.att + '%\n' +
        'Children weighed: ' + m.weighed + ' / ' + m.N + '\n' +
        'Underweight: ' + m.under + '\n' +
        'Severely underweight: ' + m.severe + '\n' +
        'Weight drop, under watch: ' + m.watch + '\n' +
        'Home visits: ' + m.visits + '\n' +
        'Days with activities held: ' + m.actDays;
    }
    return 'आँगनवाड़ी मासिक रिपोर्ट (पिछले 30 दिन)\n' +
      'अवधि: ' + fmt(m.from) + ' से ' + fmt(TODAY) + '\n' +
      'केंद्र: ' + cn + '\n\n' +
      'पंजीकृत बच्चे: ' + m.N + '\n' +
      'हाज़िरी दर्ज दिन: ' + m.days + '\n' +
      'औसत उपस्थिति: ' + m.att + '%\n' +
      'वज़न लिए गए बच्चे: ' + m.weighed + ' / ' + m.N + '\n' +
      'कम वज़न: ' + m.under + '\n' +
      'गंभीर कम वज़न: ' + m.severe + '\n' +
      'वज़न गिरावट पर निगरानी: ' + m.watch + '\n' +
      'गृह दौरे: ' + m.visits + '\n' +
      'गतिविधि कराए गए दिन: ' + m.actDays;
  }

  function loadSupervisorOverview() {
    if (!S.user || S.user.role !== 'supervisor') return;
    ui.supLoading = true;
    apiFetch('/api/supervisor/overview').then(function (data) {
      ui.supData = data;
      ui.supLoading = false;
      if (ui.tab === 'rep' && ui.sub === 'sup') render();
    }).catch(function (err) {
      ui.supLoading = false;
      toast(err.message);
    });
  }

  function renderSup() {
    if (!S.user || S.user.role !== 'supervisor') {
      return '<section class="card"><h2>' + T('सुपरवाइज़र डैशबोर्ड', 'Supervisor dashboard') + '</h2>' +
        '<p class="sub">' + T('यह दृश्य केवल सुपरवाइज़र खाते के लिए उपलब्ध है।', 'This view is restricted to supervisor accounts.') + '</p></section>';
    }
    if (ui.supLoading && !ui.supData) {
      return '<section class="card"><p class="sub">' + T('डेटा लोड हो रहा है…', 'Loading multi-centre data…') + '</p></section>';
    }
    var d = ui.supData;
    if (!d) {
      return '<section class="card"><button class="btn primary block" data-a="loadsup">' + T('केंद्र आँकड़े लोड करें', 'Load centre overview') + '</button></section>';
    }
    var t = d.totals;
    var centreRows = d.centres.map(function (c) {
      return '<tr><td><b>' + esc(T(c.centreNameHi, c.centreNameEn)) + '</b><br><span class="sub">' + esc(c.centreCode) + '</span></td>' +
        '<td class="num">' + c.coveragePct + '%</td><td class="num">' + c.avgAttendancePct + '%</td>' +
        '<td class="num">' + (c.underweight + c.severe) + '</td><td class="num">' + c.pendingVisits + '</td></tr>';
    }).join('');
    var riskRows = d.riskChildren.map(function (r) {
      return '<tr><td><b>' + esc(T(r.nameHi, r.nameEn)) + '</b><br><span class="sub">' + esc(r.centreCode) + ' · ' + ageText(r.ageMonths) + '</span></td>' +
        '<td class="num">' + (r.lastWeightKg !== null ? r.lastWeightKg.toFixed(1) + ' kg' : '—') + '</td>' +
        '<td>' + chip(r.status) + '</td>' +
        '<td>' + (r.visitedLast7 ? '<span class="chip ok">' + T('हुआ', 'Done') + '</span>' : '<span class="chip bad">' + T('बाकी', 'Pending') + '</span>') + '</td></tr>';
    }).join('');

    return '<div class="tiles">' +
      '<div class="tile"><b>' + t.coveragePct + '%</b><span>' + T('वज़न कवरेज', 'Weighing coverage') + '</span></div>' +
      '<div class="tile"><b>' + t.avgAttendancePct + '%</b><span>' + T('औसत उपस्थिति', 'Avg attendance') + '</span></div>' +
      '<div class="tile ' + (t.underweight + t.severe ? 'alert' : '') + '"><b>' + (t.underweight + t.severe) + '</b><span>' + T('कम वज़न बच्चे', 'Underweight children') + '</span></div>' +
      '<div class="tile"><b>' + t.pendingVisits + '</b><span>' + T('बाकी गृह दौरे', 'Pending visits') + '</span></div></div>' +
      '<section class="card"><div class="head"><h2>' + T('सभी केंद्रों की स्थिति', 'Per-centre coverage') + '</h2><span class="chip acc">' + d.centresCount + ' ' + T('केंद्र', 'centres') + '</span></div>' +
      '<div class="scroll"><table><thead><tr><th>' + T('केंद्र', 'Centre') + '</th><th>' + T('कवरेज', 'Coverage') + '</th><th>' + T('हाज़िरी', 'Att.') + '</th><th>' + T('कम वज़न', 'Low wt') + '</th><th>' + T('बाकी दौरे', 'Pending') + '</th></tr></thead><tbody>' + centreRows + '</tbody></table></div></section>' +
      '<section class="card"><div class="head"><h2>' + T('जोखिम वाले बच्चे', 'Children at risk') + '</h2></div>' +
      (riskRows ? '<div class="scroll"><table><thead><tr><th>' + T('बच्चा', 'Child') + '</th><th>' + T('वज़न', 'Weight') + '</th><th>' + T('स्थिति', 'Status') + '</th><th>' + T('दौरा', 'Visit') + '</th></tr></thead><tbody>' + riskRows + '</tbody></table></div>' : '<p class="sub">' + T('कोई बच्चा जोखिम में नहीं।', 'No child at risk.') + '</p>') +
      '</section>' +
      '<div class="btn-row"><button class="btn small" data-a="loadsup">' + T('रीफ़्रेश करें', 'Refresh') + '</button>' +
      '<button class="btn small" data-a="showconflicts">' + T('सिंक टकराव लॉग', 'Conflict log') + ' (' + t.conflicts + ')</button></div>' +
      (ui.demoMode ? '<button class="btn ghost block" style="margin-top:10px" data-a="reset">' + (ui.resetArm ? T('पक्का? फिर से दबाएँ', 'Sure? Tap again') : T('डेमो डेटा रीसेट करें', 'Reset demo data')) + '</button>' : '');
  }

  function renderDobSection() {
    var rows = S.children.map(function (c) {
      var dobText = c.dob ? fmt(c.dob) : '—';
      return '<div class="row"><div class="who"><b>' + esc(nm(c)) + '</b>' +
        '<span>' + T('उम्र', 'Age') + ': <b>' + ageText(monthsOld(c.dob)) + '</b> · ' + T('जन्म तिथि', 'DOB') + ': <b class="num">' + esc(dobText) + '</b> · ' + sexLabel(c) + '</span></div>' +
        '<button class="btn xs primary" data-a="editdob" data-id="' + esc(c.id) + '">' + T('बदलें', 'Update') + '</button></div>';
    }).join('');
    return '<section class="card" id="dob-section"><div class="head"><h2>' + T('जन्म तिथि एवं उम्र', 'Date of birth & age') + '</h2><span class="chip mute">' + S.children.length + ' ' + T('बच्चे', 'children') + '</span></div>' +
      '<p class="sub" style="margin:-4px 0 8px">' + T('बच्चे की जन्म तिथि या उम्र (वर्ष और महीने) बदलें — वज़न जाँच और रिपोर्ट अपने आप अपडेट होंगी।', 'Update a child’s date of birth or age (years & months) — growth flags and reports update automatically.') + '</p>' +
      (rows || '<p class="sub">' + T('कोई रिकॉर्ड नहीं।', 'No records.') + '</p>') +
      '</section>';
  }

  function renderChildMgmt() {
    var rows = S.children.map(function (c) {
      return '<div class="row"><div class="who"><b>' + esc(nm(c)) + '</b><span>' + ageText(monthsOld(c.dob)) + ' · ' + T('जन्म', 'DOB') + ': ' + esc(fmt(c.dob)) + ' · ' + sexLabel(c) + (c.guardian_name ? ' · ' + esc(c.guardian_name) : '') + '</span></div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
        '<button class="btn xs" data-a="editchild" data-id="' + esc(c.id) + '">' + T('बदलें', 'Edit') + '</button>' +
        '<button class="btn xs danger" data-a="delchild" data-id="' + esc(c.id) + '">' + T('डेटा हटाएँ', 'Erase') + '</button></div></div>';
    }).join('');
    return '<section class="card"><details open><summary>' + T('बच्चों की सूची एवं DPDP गोपनीयता (' + S.children.length + ')', 'Children & DPDP Erasure (' + S.children.length + ')') + '</summary>' +
      '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn small primary" data-a="openaddchild">+ ' + T('नया बच्चा जोड़ें', 'Add child') + '</button>' +
      (ui.demoMode ? '<button class="btn small ghost" data-a="reset">' + (ui.resetArm ? T('पक्का? फिर से दबाएँ', 'Sure? Tap again') : T('डेमो रीसेट करें', 'Reset demo data')) + '</button>' : '') +
      '</div>' +
      '<div style="margin-top:8px">' + (rows || '<p class="sub">' + T('कोई रिकॉर्ड नहीं।', 'No records.') + '</p>') + '</div>' +
      '<p class="note">' + T('DPDP अधिनियम: बिना फ़ोटो या बायोमेट्रिक के न्यूनतम डेटा। "डेटा हटाएँ" से बच्चे की पहचान गुमनाम (anonymize) हो जाती है और ऑडिट लॉग में दर्ज होता है।', 'DPDP Act: minimum data only, no photos or biometrics. "Erase" anonymizes the child record and records the action in the audit log.') + '</p></details></section>';
  }

  function renderRep() {
    var m = metrics();
    var isSup = S.user && S.user.role === 'supervisor';
    var sw = isSup ? '<div class="seg wide"><button class="' + (ui.sub === 'rep' ? 'on acc' : '') + '" data-a="sub" data-v="rep">' + T('मेरी रिपोर्ट', 'My report') + '</button><button class="' + (ui.sub === 'sup' ? 'on acc' : '') + '" data-a="sub" data-v="sup">' + T('सुपरवाइज़र', 'Supervisor') + '</button></div>' : '';
    if (isSup && ui.sub === 'sup') return sw + renderSup();
    var saved = Math.max(0, ui.manualH - 2 / 60);
    return sw + '<section class="card"><div class="head"><h2>' + T('मासिक रिपोर्ट', 'Monthly report') + '</h2><span class="chip ok">' + T('सर्वर से बनी', 'Server-generated') + '</span></div>' +
      '<div class="report" id="rep-text">' + esc(reportText(m)) + '</div>' +
      '<div class="btn-row" style="margin-top:10px">' +
      '<button class="btn primary" data-a="copy">' + T('रिपोर्ट कॉपी करें', 'Copy report') + '</button>' +
      '<button class="btn" data-a="pdf">' + T('PDF डाउनलोड', 'Export PDF') + '</button>' +
      '</div></section>' +
      '<section class="card"><div class="head"><h2>' + T('बचा हुआ समय', 'Time saved') + '</h2></div>' +
      '<div class="field"><label for="manual-h">' + T('हाथ से रिपोर्ट बनाने में कितने घंटे लगते हैं?', 'How many hours does the report take by hand?') + '</label><input id="manual-h" type="number" inputmode="decimal" step="0.5" min="0" value="' + ui.manualH + '"></div>' +
      '<p>' + T('ऐप से लगभग 2 मिनट। बचत: ', 'About 2 minutes in the app. Saved: ') + '<b class="num" id="saved">' + saved.toFixed(1) + '</b> ' + T('घंटे प्रति माह।', 'hours per month.') + '</p>' +
      '<p class="note">' + T('ये घंटे अनुमान हैं। असली संख्या के लिए किसी आँगनवाड़ी कार्यकर्ता से पूछकर भरें।', 'These hours are an estimate. Enter an actual worker estimate if known.') + '</p></section>' +
      renderDobSection() +
      renderChildMgmt();
  }

  /* ---- New Entry (+ FAB: Local Parser + Gemini Voice Translation + Server AI) ---- */
  var asst = { open: false, mode: 'entry', text: '', q: '', res: null, busy: false, answer: '', listening: false, transcribing: false, mediaRec: null, chunks: [], stream: null };
  var SVG_MIC = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  var SVG_PLUS = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

  var DEVN = '०१२३४५६७८९';
  function normT(s) {
    return String(s || '').normalize('NFD').replace(/[०-९]/g, function (d) { return DEVN.indexOf(d); }).replace(/\u093c/g, '').replace(/[\u200b-\u200d]/g, '').toLowerCase();
  }
  function findHits(t) {
    var hits = [];
    S.children.forEach(function (c) {
      [normT(c.name_hi), normT(c.name_en)].forEach(function (f) {
        if (!f) return;
        var from = 0, i;
        while ((i = t.indexOf(f, from)) >= 0) {
          var latin = /^[a-z]/.test(f), pb = t.charAt(i - 1), nb = t.charAt(i + f.length);
          if (!latin || (!/[a-z0-9]/.test(pb) && !/[a-z0-9]/.test(nb))) hits.push({ id: c.id, s: i, e: i + f.length });
          from = i + f.length;
        }
      });
    });
    hits.sort(function (a, b) { return a.s - b.s || (b.e - a.e); });
    var out = [], last = -1;
    hits.forEach(function (h) { if (h.s >= last) { out.push(h); last = h.e; } });
    return out;
  }
  function numsIn(seg) {
    var re = /(\d+(?:[.,]\d+)?)\s*(kgs?|kilos?|किलो|केजी|किग्रा|कि\.?ग्रा\.?|cms?|सेमी|सेंटीमीटर|centimet(?:er|re)s?|gms?|grams?|ग्राम)?/g;
    var m, w = null, h = null, u = [];
    while ((m = re.exec(seg))) {
      var n = parseFloat(m[1].replace(',', '.')), un = m[2] || '';
      if (/^(cm|सेमी|सेंटीमीटर|centimet)/.test(un)) { if (h === null) h = n; }
      else if (/^(gm|gram|ग्राम)/.test(un)) { if (w === null) w = n / 1000; }
      else if (un) { if (w === null) w = n; }
      else u.push(n);
    }
    u.forEach(function (n) { if (w === null && n >= 5 && n <= 40) w = n; else if (h === null && n >= 40 && n <= 140) h = n; });
    return { kg: w, cm: h };
  }
  var ABS = /(अनुपस्थित|absent|गैरहाजिर|नहीं आया|नहीं आई|नहीं आए|नहीं आये|नही आया|नही आई|नही आए|nahi aaya|nahi aayi|nahi aaye|not come|did not come|didn't come|छुट्टी पर)/;
  var PRE = /(उपस्थित|present|आया|आई|आए|आये|हाजिर|aaya|aayi|aaye)/;
  var GL = /(?:बाकी(?:\s*के)?|बाकि|\bbaaki\b|\bbaki\b|\bbaqi\b|\brest(?:\s+of\s+the)?\b|\bothers\b|\bremaining\b|सभी|सब|\bsabhi\b|\bsab\b|\ball\b|\beveryone\b|\beverybody\b)(?:\s*(?:बच्चे|बच्चों|children|kids))?\s*(?:सब\s*)?(उपस्थित|present|आए|आये|आया|आई|हाजिर|absent|अनुपस्थित|गैरहाजिर)/g;

  function parseLocal(raw) {
    var t = normT(raw), def = null;
    t = t.replace(GL, function (_all, w) { def = /absent|अनुपस्थित|गैरहाजिर/.test(w) ? 'absent' : 'present'; return ' '; });
    var hits = findHits(t), W = {}, A = {}, pend = [], i;
    for (i = 0; i < hits.length; i++) {
      var seg = t.slice(hits[i].e, i + 1 < hits.length ? hits[i + 1].s : t.length);
      pend.push(hits[i]);
      var jo = seg.replace(/और|and|&|,|;|।|\.|\/|\s/g, '') === '';
      if (jo) { if (i + 1 < hits.length) continue; pend = []; continue; }
      var nu = numsIn(seg), st = ABS.test(seg) ? false : (PRE.test(seg) ? true : null);
      pend.forEach(function (h, k) {
        if (st !== null) A[h.id] = st;
        if (k === pend.length - 1 && nu.kg !== null) W[h.id] = { kg: nu.kg, cm: nu.cm };
      });
      pend = [];
    }
    var R = { weights: [], absent: [], present: [], def: def, src: 'rules' };
    Object.keys(W).forEach(function (k) { var w = W[k]; R.weights.push({ id: k, kg: w.kg, cm: w.cm, bad: !(w.kg >= 5 && w.kg <= 40) }); });
    Object.keys(A).forEach(function (k) { (A[k] ? R.present : R.absent).push(k); });
    return R;
  }

  function attMap(R) {
    var m = {};
    S.children.forEach(function (c) {
      var v;
      if (R.absent.indexOf(c.id) >= 0) v = false;
      else if (R.present.indexOf(c.id) >= 0) v = true;
      else if (R.def === 'present') v = true;
      else if (R.def === 'absent') v = false;
      if (v !== undefined) m[c.id] = v;
    });
    return m;
  }

  var EX_HI = 'आरव 13 किलो, सिया 11.2 किलो। कबीर और मीरा अनुपस्थित, बाकी सब उपस्थित।';
  var EX_EN = 'Aarav 13 kg, Siya 11.2 kg. Kabir and Meera absent, rest present.';

  function fetchVoiceStatus() {
    apiFetch('/api/voice/status').then(function (st) {
      ui.voiceStatus = st;
      if (asst.open) drawSheet();
    }).catch(function () {});
  }

  function drawFab() {
    var f = $('#fab'); if (!f) return;
    var lbl = T('नई एंट्री जोड़ें', 'Add new entry');
    f.innerHTML = SVG_PLUS;
    f.setAttribute('aria-label', lbl);
    f.setAttribute('title', lbl);
  }
  function micLabel(big) {
    var ic = big ? SVG_MIC.replace('width="18" height="18"', 'width="24" height="24"') : SVG_MIC;
    if (asst.transcribing) return ic + ' ' + T('आवाज़ पढ़ रहे हैं…', 'Transcribing…');
    if (big) return ic + ' ' + (asst.listening ? T('बोलिए… रोकने के लिए दबाएँ', 'Speak now… tap to stop') : T('बोलकर एंट्री करें', 'Tap and speak'));
    return ic + ' ' + (asst.listening ? T('रोकें', 'Stop') : T('बोलें', 'Speak'));
  }
  function getVoiceTargetLang() {
    return ui.voiceTargetLang === 'hi' || ui.voiceTargetLang === 'en' ? ui.voiceTargetLang : ui.lang;
  }
  function voiceBadgeHtml() {
    var st = ui.voiceStatus;
    if (!st) return '';
    if (st.geminiConfigured) {
      return '<span class="chip ok">Gemini · ' + T('आवाज़ → अनुवाद', 'Speech → Translated') + '</span>';
    }
    return '<span class="chip mute">' + T('कीबोर्ड माइक उपलब्ध', 'Keyboard mic fallback') + '</span>';
  }
  function drawSheet() {
    var sh = $('#sheet'); sh.hidden = false;
    sh.innerHTML = '<div class="sheet-bg" data-a="aclose"></div>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + T('नई एंट्री', 'New entry') + '">' +
      '<div class="head"><h2>' + T('नई एंट्री', 'New entry') + '</h2><button class="btn small" data-a="aclose">' + T('बंद करें', 'Close') + '</button></div>' +
      '<p class="sub" style="margin:-4px 0 12px">' + T('वज़न और हाज़िरी बोलकर या लिखकर एक साथ दर्ज करें।', 'Submit weights and attendance together by speaking or typing.') + '</p>' +
      '<div id="as-body"></div></div>';
    drawSheetBody();
  }
  function drawSheetBody() {
    var b = $('#as-body'); if (!b) return;
    var vt = getVoiceTargetLang();
    var vtSwitch = '<div class="seg lang" role="group" aria-label="' + T('अनुवाद भाषा', 'Translate speech to') + '">' +
      '<button type="button" data-a="vtarget" data-v="hi" class="' + (vt === 'hi' ? 'on acc' : '') + '">→ हिं</button>' +
      '<button type="button" data-a="vtarget" data-v="en" class="' + (vt === 'en' ? 'on acc' : '') + '">→ EN</button>' +
      '</div>';
    var heardHtml = asst.lastOriginal
      ? '<p class="note" style="margin:4px 0 8px;color:var(--accent)"><b>' + T('सुना गया', 'Heard') + ' (' + esc(asst.lastDetected || 'Speech') + '):</b> ' + esc(asst.lastOriginal) + '</p>'
      : '';
    b.innerHTML = '<button class="btn mic-big' + (asst.listening ? ' rec' : '') + '" id="as-mic" data-a="amic"' + (asst.transcribing ? ' disabled' : '') + '>' + micLabel(true) + '</button>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:8px 0 10px">' +
      vtSwitch +
      voiceBadgeHtml() + '</div>' +
      heardHtml +
      '<p class="note" style="margin:0 0 8px">' + T('किसी भी भाषा में बोलें — Gemini अनुवाद करके नीचे लिखेगा। फ़ोन कीबोर्ड का माइक भी चलेगा।', 'Speak in any language — Gemini translates it into the box below. Keyboard mic also works.') + '</p>' +
      '<div class="field"><label for="as-text">' + T('या यहाँ लिखिए', 'Or type here') + '</label><textarea id="as-text" placeholder="' + esc(T(EX_HI, EX_EN)) + '">' + esc(asst.text) + '</textarea></div>' +
      '<div class="as-actions">' +
      '<button class="btn primary" data-a="aparse">' + T('समझो', 'Understand') + '</button>' +
      '<button class="btn" data-a="aai">' + T('AI से समझो', 'Ask AI') + '</button>' +
      '<button class="btn" data-a="aadd">' + T('एंट्री जोड़ें', 'Add entry') + '</button>' +
      '<button class="btn ghost" data-a="aex">' + T('उदाहरण भरें', 'Fill example') + '</button></div>' +
      '<p class="note" style="margin:0">' + T('सेव करने से पहले आप सब जाँच कर टिक हटा सकती हैं।', 'Nothing is saved until you check and tap Save.') + '</p>' +
      '<div id="as-result"></div>' +
      '<div class="as-actions" style="margin-top:12px">' +
      '<button class="btn primary block" id="as-save-btn" data-a="asave"' + (asst.transcribing || asst.busy ? ' disabled' : '') + '>' + T('एंट्री सेव करें', 'Save entry') + '</button>' +
      '</div>';
    if (asst.res) drawResult();
  }
  function closeSheet() {
    stopMicStream();
    asst.open = false; asst.busy = false;
    var sh = $('#sheet'); sh.hidden = true; sh.innerHTML = '';
  }

  function renderResult(R) {
    var rows = R.weights.map(function (w) {
      var c = kid(w.id); if (!c) return '';
      var lv = (w.kg >= 5 && w.kg <= 40) ? classify(c.sex, monthsOld(c.dob), w.kg).code : null;
      return '<label class="as-row"><input type="checkbox" id="as-w-' + esc(w.id) + '"' + (w.bad ? ' disabled' : ' checked') + '>' +
        '<span class="who"><b>' + esc(nm(c)) + '</b><span>' + (w.bad ? T('वज़न ठीक नहीं (5-40 kg से बाहर)', 'Weight out of 5–40 kg range') + ' (' + w.kg + ')' : w.kg.toFixed(1) + ' kg' + (w.cm ? ' · ' + w.cm + ' cm' : '')) + '</span></span>' +
        (lv ? chip(lv) : '') + '</label>';
    }).join('');
    var am = attMap(R), ids = Object.keys(am), pc = 0, ac = [];
    ids.forEach(function (k) { if (am[k]) pc++; else { var kc = kid(k); if (kc) ac.push(nm(kc)); } });
    var att = ids.length ? '<label class="as-row"><input type="checkbox" id="as-att" checked><span class="who"><b>' + T('हाज़िरी', 'Attendance') + '</b><span>' + T('उपस्थित', 'Present') + ' ' + pc + ' · ' + T('अनुपस्थित', 'Absent') + ' ' + ac.length + (ac.length ? ': ' + esc(ac.join(', ')) : '') + '</span></span></label>' : '';
    if (!rows && !att) {
      return '<div class="live warn" style="margin-top:10px">' + T('कुछ समझ नहीं आया। बच्चे का नाम और वज़न बोलें, या "AI से समझो" दबाएँ।', 'Could not find matching entries. Say a child name and weight, or tap "Ask AI".') + '</div>';
    }
    return '<div style="margin-top:10px"><p class="sub" style="margin-bottom:4px"><b>' + T('मैंने ये समझा', 'This is what I understood') + '</b> · ' + (R.src === 'ai' ? 'AI' : T('सरल नियम', 'simple rules')) + '. ' + T('गलत हो तो टिक हटा दें।', 'Untick anything wrong.') + '</p>' +
      rows + att + '<div class="as-actions" style="margin-top:10px"><button class="btn ghost" data-a="acancel">' + T('रद्द करें', 'Cancel') + '</button></div></div>';
  }
  function drawResult() { var el = $('#as-result'); if (el && asst.res) el.innerHTML = renderResult(asst.res); }

  function applyResult() {
    var R = asst.res; if (!R) return;
    var nW = 0, nA = 0, cb;
    R.weights.forEach(function (w) {
      cb = document.getElementById('as-w-' + w.id);
      if (w.bad || !cb || !cb.checked) return;
      upsertWeightLocal(w.id, w.kg, w.cm);
      nW++;
    });
    cb = $('#as-att');
    if (cb && cb.checked) {
      var am = attMap(R), r = S.attendance[TODAY] || (S.attendance[TODAY] = {});
      Object.keys(am).forEach(function (k) {
        r[k] = am[k];
        queueMutation('attendance', k + ':' + TODAY, 'upsert', { child_id: k, att_date: TODAY, present: am[k] });
        nA++;
      });
    }
    asst.res = null; asst.text = ''; asst.lastOriginal = ''; asst.lastDetected = '';
    closeSheet(); render();
    toast(nW || nA ? T(nW + ' वज़न और ' + nA + ' हाज़िरी सेव हुई', nW + ' weights and ' + nA + ' attendance saved') : T('कुछ चुना नहीं गया', 'Nothing selected'));
  }

  /* Voice Recording -> POST /api/voice/transcribe (Gemini speech-to-translated-text) */
  function stopMicStream() {
    if (asst.mediaRec && asst.mediaRec.state !== 'inactive') {
      try { asst.mediaRec.stop(); } catch (e) {}
    }
    if (asst.stream) {
      asst.stream.getTracks().forEach(function (t) { t.stop(); });
      asst.stream = null;
    }
    asst.listening = false;
  }

  function micClick() {
    if (asst.listening) {
      if (asst.mediaRec && asst.mediaRec.state !== 'inactive') asst.mediaRec.stop();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      var tg = $('#' + (asst.mode === 'ask' ? 'as-q' : 'as-text'));
      if (tg) tg.focus();
      toast(T('कीबोर्ड के माइक बटन से बोलिए', 'Tap your phone keyboard mic to speak'));
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      asst.stream = stream;
      asst.chunks = [];
      var mr = new MediaRecorder(stream);
      asst.mediaRec = mr;
      asst.listening = true;
      drawSheetBody();

      mr.ondataavailable = function (e) { if (e.data && e.data.size > 0) asst.chunks.push(e.data); };
      mr.onstop = function () {
        var blob = new Blob(asst.chunks, { type: mr.mimeType || 'audio/webm' });
        stopMicStream();
        if (blob.size < 400) { drawSheetBody(); return; }
        asst.transcribing = true;
        drawSheetBody();
        var fd = new FormData();
        var vt = getVoiceTargetLang();
        fd.append('audio', blob, 'entry.webm');
        fd.append('lang', ui.lang);
        fd.append('targetLang', vt);
        fd.append('translate', 'true');
        apiFetch('/api/voice/transcribe', { method: 'POST', body: fd })
          .then(function (res) {
            asst.transcribing = false;
            var outText = (res.translatedText || res.text || '').trim();
            if (outText) {
              if (asst.mode === 'ask') asst.q = (asst.q ? asst.q + ' ' : '') + outText;
              else asst.text = (asst.text ? asst.text + ' ' : '') + outText;
              if (res.translated && res.originalText && res.originalText !== outText) {
                asst.lastOriginal = res.originalText;
                asst.lastDetected = res.detectedLanguage || 'Speech';
                toast(T('अनुवाद हो गया (' + asst.lastDetected + ' → ' + (vt === 'hi' ? 'हिंदी' : 'EN') + ')', 'Translated (' + asst.lastDetected + ' → ' + (vt === 'hi' ? 'Hindi' : 'EN') + ')'));
              } else {
                asst.lastOriginal = '';
                asst.lastDetected = '';
                toast(T('सुना गया', 'Voice added'));
              }
            } else {
              asst.lastOriginal = '';
              toast(T('कुछ सुनाई नहीं दिया, फिर बोलें।', 'Heard nothing, please speak again.'));
            }
            drawSheetBody();
            if (asst.mode === 'entry' && asst.text.trim()) parseNow(true);
          })
          .catch(function (err) {
            asst.transcribing = false;
            drawSheetBody();
            toast(err.message + ' — ' + T('कीबोर्ड माइक उपयोग करें।', 'Use keyboard mic as fallback.'));
          });
      };
      mr.start();
    }).catch(function () {
      toast(T('माइक अनुमति नहीं मिली। कीबोर्ड माइक इस्तेमाल करें।', 'Mic permission denied. Use keyboard mic as fallback.'));
    });
  }

  /* Voice Recording for Home Visit Notes -> POST /api/voice/transcribe */
  var noteRec = { mediaRec: null, stream: null, chunks: [], timer: null, cancelled: false };
  function fmtRecTime(sec) {
    var s = Math.max(0, sec | 0);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function stopNoteMic(cancel) {
    if (noteRec.timer) { clearInterval(noteRec.timer); noteRec.timer = null; }
    if (cancel) noteRec.cancelled = true;
    if (noteRec.mediaRec && noteRec.mediaRec.state !== 'inactive') {
      try { noteRec.mediaRec.stop(); } catch (e) {}
    }
    if (noteRec.stream) {
      noteRec.stream.getTracks().forEach(function (t) { t.stop(); });
      noteRec.stream = null;
    }
    ui.noteMic.listening = false;
    ui.noteMic.seconds = 0;
  }
  function noteMicClick() {
    // Capture latest typed note & selected child before any re-render
    var nf = $('#v-note'); if (nf) ui.vNote = nf.value;
    var cf = $('#v-child'); if (cf) ui.vChild = cf.value;

    if (ui.noteMic.listening) {
      noteRec.cancelled = false;
      if (noteRec.mediaRec && noteRec.mediaRec.state !== 'inactive') noteRec.mediaRec.stop();
      return;
    }
    if (ui.noteMic.transcribing) return;
    if (ui.netState === 'offline') {
      ui.noteMic.error = T('ऑफ़लाइन हैं — फ़ोन कीबोर्ड का माइक इस्तेमाल करें।', 'You are offline — use your phone keyboard mic.');
      render();
      var nfOff = $('#v-note'); if (nfOff) nfOff.focus();
      toast(ui.noteMic.error);
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      ui.noteMic.error = T('यह ब्राउज़र रिकॉर्डिंग सपोर्ट नहीं करता — कीबोर्ड का माइक इस्तेमाल करें।', 'Audio recording is unavailable — use your phone keyboard mic.');
      render();
      var nfNo = $('#v-note'); if (nfNo) nfNo.focus();
      toast(ui.noteMic.error);
      return;
    }

    ui.noteMic.error = '';
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      noteRec.stream = stream;
      noteRec.chunks = [];
      noteRec.cancelled = false;
      var mimeOpts = {};
      if (typeof MediaRecorder.isTypeSupported === 'function') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) mimeOpts.mimeType = 'audio/webm;codecs=opus';
        else if (MediaRecorder.isTypeSupported('audio/webm')) mimeOpts.mimeType = 'audio/webm';
      }
      var mr = new MediaRecorder(stream, mimeOpts);
      noteRec.mediaRec = mr;
      ui.noteMic.listening = true;
      ui.noteMic.seconds = 0;
      if (noteRec.timer) clearInterval(noteRec.timer);
      noteRec.timer = setInterval(function () {
        ui.noteMic.seconds += 1;
        if (ui.noteMic.seconds >= 60) {
          noteRec.cancelled = false;
          if (noteRec.mediaRec && noteRec.mediaRec.state !== 'inactive') noteRec.mediaRec.stop();
          return;
        }
        var tEl = $('#v-mic-time');
        if (tEl) tEl.textContent = fmtRecTime(ui.noteMic.seconds);
        var bEl = $('#v-mic');
        if (bEl && ui.noteMic.listening) bEl.innerHTML = SVG_MIC + ' ' + T('रोकें', 'Stop') + ' · ' + fmtRecTime(ui.noteMic.seconds);
      }, 1000);
      render();

      mr.ondataavailable = function (e) { if (e.data && e.data.size > 0) noteRec.chunks.push(e.data); };
      mr.onstop = function () {
        var wasCancelled = noteRec.cancelled;
        var blobType = mr.mimeType || 'audio/webm';
        var blob = new Blob(noteRec.chunks, { type: blobType });
        stopNoteMic(false);
        if (wasCancelled || blob.size < 400) {
          if (!wasCancelled) ui.noteMic.error = T('रिकॉर्डिंग बहुत छोटी थी, फिर से बोलें।', 'Recording was too short, please speak again.');
          if (ui.tab === 'visit') render();
          return;
        }
        ui.noteMic.transcribing = true;
        if (ui.tab === 'visit') render();
        var fd = new FormData();
        var nvt = getVoiceTargetLang();
        fd.append('audio', blob, 'note.webm');
        fd.append('lang', ui.lang);
        fd.append('targetLang', nvt);
        fd.append('translate', 'true');
        apiFetch('/api/voice/transcribe', { method: 'POST', body: fd })
          .then(function (res) {
            ui.noteMic.transcribing = false;
            var clean = ((res && (res.translatedText || res.text)) || '').trim();
            if (clean) {
              ui.vNote = ui.vNote.trim() ? ui.vNote.trim() + ' ' + clean : clean;
              ui.noteMic.error = '';
              if (res.translated && res.originalText && res.originalText !== clean) {
                ui.noteMic.lastOriginal = res.originalText;
                ui.noteMic.lastDetected = res.detectedLanguage || 'Speech';
                toast(T('अनुवाद जुड़ गया (' + ui.noteMic.lastDetected + ' → ' + (nvt === 'hi' ? 'हिंदी' : 'EN') + ')', 'Translated note added (' + ui.noteMic.lastDetected + ' → ' + (nvt === 'hi' ? 'Hindi' : 'EN') + ')'));
              } else {
                ui.noteMic.lastOriginal = '';
                ui.noteMic.lastDetected = '';
                toast(T('टिप्पणी जुड़ गई', 'Voice note added'));
              }
            } else {
              ui.noteMic.lastOriginal = '';
              ui.noteMic.error = T('कुछ सुनाई नहीं दिया, फिर बोलें।', 'Heard nothing, please speak again.');
              toast(ui.noteMic.error);
            }
            if (ui.tab === 'visit') render();
          })
          .catch(function (err) {
            ui.noteMic.transcribing = false;
            ui.noteMic.error = (err && err.message ? err.message + ' — ' : '') + T('कीबोर्ड माइक उपयोग करें।', 'Use keyboard mic as fallback.');
            toast(ui.noteMic.error);
            if (ui.tab === 'visit') render();
          });
      };
      mr.start();
    }).catch(function () {
      ui.noteMic.error = T('माइक अनुमति नहीं मिली। कीबोर्ड माइक इस्तेमाल करें।', 'Mic permission denied. Use keyboard mic as fallback.');
      if (ui.tab === 'visit') render();
      toast(ui.noteMic.error);
    });
  }

  function parseNow(auto) {
    var t = (asst.text || '').trim();
    if (!t) { if (!auto) toast(T('पहले कुछ लिखें या बोलें', 'Type or speak first')); return; }
    asst.res = parseLocal(t);
    var has = asst.res.weights.length || Object.keys(attMap(asst.res)).length;
    if (!has && !auto && ui.netState !== 'offline') aiEntry();
    else drawResult();
  }

  function aiEntry() {
    var text = (asst.text || '').trim();
    if (!text) { toast(T('पहले कुछ लिखें या बोलें', 'Type or speak first')); return; }
    var box = $('#as-result'); if (!box) return;
    asst.res = null; asst.busy = true;
    box.innerHTML = '<div class="live mute" style="margin-top:10px">' + T('सर्वर AI समझ रहा है…', 'Server AI is reading…') + '</div>';
    apiFetch('/api/ai/parse-entry', {
      method: 'POST',
      body: JSON.stringify({ text: text, centreId: S.activeCentre ? S.activeCentre.id : undefined }),
    }).then(function (data) {
      asst.busy = false;
      var j = data.result || {};
      asst.res = {
        weights: (j.weights || []).map(function (w) { return { id: w.id, kg: w.kg, cm: w.cm, bad: !(w.kg >= 5 && w.kg <= 40) }; }),
        absent: j.absent || [],
        present: j.present || [],
        def: j.present_default || null,
        src: 'ai',
      };
      drawResult();
    }).catch(function (err) {
      asst.busy = false;
      box.innerHTML = '<div class="live bad" style="margin-top:10px">' + esc(err.message) + '</div>';
    });
  }

  function aiAsk(question) {
    var out = $('#as-answer'); if (!out) return;
    if (ui.netState === 'offline') {
      out.textContent = T('ऑफ़लाइन हैं। ऊपर के तीन बटन बिना इंटरनेट चलते हैं।', 'You are offline. The 3 quick chips above work offline.');
      return;
    }
    asst.busy = true; out.textContent = T('सोच रहा हूँ…', 'Thinking…');
    apiFetch('/api/ai/ask', {
      method: 'POST',
      body: JSON.stringify({ question: question, lang: ui.lang, centreId: S.activeCentre ? S.activeCentre.id : undefined }),
    }).then(function (data) {
      asst.busy = false; asst.answer = data.answer || ''; out.textContent = asst.answer;
    }).catch(function (err) {
      asst.busy = false; out.textContent = err.message;
    });
  }

  function localToday() {
    var sg = suggestions();
    if (!sg.length) return T('आज कोई ज़रूरी दौरा नहीं है।', 'No urgent visits today.');
    return sg.map(function (s) { return '• ' + nm(s.c) + ' — ' + s.why.join(', ') + ' (' + (s.done ? T('दौरा हो चुका', 'visited') : T('बाकी', 'pending')) + ')'; }).join('\n');
  }
  function localReport() {
    var m = metrics();
    return T(
      'पिछले 30 दिन में ' + m.N + ' बच्चों में से ' + m.weighed + ' का वज़न लिया गया। औसत उपस्थिति ' + m.att + '% रही। ' + (m.under + m.severe) + ' बच्चे कम वज़न के हैं (' + m.severe + ' गंभीर)। ' + m.visits + ' गृह दौरे हुए।',
      'In the last 30 days, ' + m.weighed + ' of ' + m.N + ' children were weighed. Average attendance was ' + m.att + '%. ' + (m.under + m.severe) + ' are underweight (' + m.severe + ' severe). ' + m.visits + ' home visits logged.'
    ) + '\n\n' + reportText(m);
  }
  function staticAdvice() {
    return T(
      'कम वज़न वाले बच्चे के लिए सामान्य कदम:\n• माँ से खान-पान और ऊपरी आहार के बारे में पूछें।\n• देखें कि टेक-होम राशन बच्चे को ही मिल रहा है।\n• हाथ धोने और साफ़ पानी पर बात करें।\n• एक हफ़्ते में दोबारा वज़न लें और गृह दौरा करें।\n• गंभीर कम वज़न या बीमारी होने पर सुपरवाइज़र या ANM को बताएँ और स्वास्थ्य केंद्र भेजें।',
      'General steps for an underweight child:\n• Ask the mother about feeding and complementary food.\n• Check that take-home ration reaches the child.\n• Discuss handwashing and clean water.\n• Re-weigh in one week and do a home visit.\n• For severe underweight or illness, inform your Supervisor or ANM and refer to the health centre.'
    );
  }

  /* ---- Modals (Add Child, iOS PWA guide, Conflicts log) ---- */
  function openModal(html) {
    var m = $('#modal'); m.hidden = false;
    m.innerHTML = '<div class="sheet-bg" data-a="mclose"></div><div class="modal-card" role="dialog" aria-modal="true">' + html + '</div>';
  }
  function closeModal() { var m = $('#modal'); m.hidden = true; m.innerHTML = ''; }

  function dobAgeFieldsHtml(prefix, dobVal) {
    var a = splitAge(dobVal);
    return '<div class="field"><label for="' + prefix + '-dob">' + T('जन्म तिथि (Date of Birth)', 'Date of birth') + '</label>' +
      '<input id="' + prefix + '-dob" type="date" max="' + TODAY + '" required value="' + esc(dobVal) + '"></div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
      '<div class="field"><label for="' + prefix + '-age-y">' + T('उम्र (वर्ष)', 'Age (years)') + '</label>' +
      '<input id="' + prefix + '-age-y" type="number" inputmode="numeric" min="0" max="10" step="1" value="' + a.years + '"></div>' +
      '<div class="field"><label for="' + prefix + '-age-m">' + T('अतिरिक्त महीने', 'Extra months') + '</label>' +
      '<input id="' + prefix + '-age-m" type="number" inputmode="numeric" min="0" max="11" step="1" value="' + a.months + '"></div></div>' +
      '<p class="note" id="' + prefix + '-age-preview" style="margin:-2px 0 10px">' +
      T('गणना की गई उम्र: ', 'Calculated age: ') + '<b>' + ageText(a.totalMonths) + '</b> · ' + T('जन्म तिथि: ', 'DOB: ') + '<b class="num">' + esc(fmt(dobVal)) + '</b></p>';
  }

  function syncAgePreview(prefix, source) {
    var dobEl = document.getElementById(prefix + '-dob');
    var yEl = document.getElementById(prefix + '-age-y');
    var mEl = document.getElementById(prefix + '-age-m');
    var prev = document.getElementById(prefix + '-age-preview');
    if (!dobEl || !yEl || !mEl || !prev) return;
    if (source === 'dob' && dobEl.value) {
      var sp = splitAge(dobEl.value);
      yEl.value = String(sp.years);
      mEl.value = String(sp.months);
    } else if (source === 'age') {
      dobEl.value = dobFromAge(yEl.value, mEl.value);
    }
    var finalDob = dobEl.value;
    var finalAge = splitAge(finalDob);
    prev.innerHTML = T('गणना की गई उम्र: ', 'Calculated age: ') + '<b>' + ageText(finalAge.totalMonths) + '</b> · ' + T('जन्म तिथि: ', 'DOB: ') + '<b class="num">' + esc(fmt(finalDob)) + '</b>';
  }

  function openAddChildModal() {
    var defaultDob = daysAgo(1200);
    openModal(
      '<div class="head"><h2>' + T('नया बच्चा जोड़ें', 'Add child') + '</h2><button class="btn xs" data-a="mclose">✕</button></div>' +
      '<form id="add-child-form">' +
      '<div class="field"><label for="c-hi">' + T('नाम (हिंदी में)', 'Name (Hindi)') + '</label><input id="c-hi" type="text" required placeholder="आरव"></div>' +
      '<div class="field"><label for="c-en">' + T('नाम (अंग्रेज़ी में)', 'Name (English)') + '</label><input id="c-en" type="text" required placeholder="Aarav"></div>' +
      '<div class="field"><label for="c-sex">' + T('लिंग', 'Sex') + '</label><select id="c-sex"><option value="M">' + T('लड़का (M)', 'Boy (M)') + '</option><option value="F">' + T('लड़की (F)', 'Girl (F)') + '</option></select></div>' +
      dobAgeFieldsHtml('c', defaultDob) +
      '<div class="field"><label for="c-guard">' + T('अभिभावक का नाम (वैकल्पिक)', 'Guardian name (optional)') + '</label><input id="c-guard" type="text"></div>' +
      '<label class="check-line"><input id="c-consent" type="checkbox" required><span>' + T('DPDP अधिनियम: मैंने माता-पिता/अभिभावक से केवल आँगनवाड़ी रिकॉर्ड के लिए सहमति ली है।', 'DPDP Act: I confirm parent/guardian consent for essential Anganwadi records only.') + '</span></label>' +
      '<button class="btn primary block" type="submit">' + T('बच्चा जोड़ें', 'Save child') + '</button></form>'
    );
  }

  function openEditChildModal(id) {
    var c = kid(id);
    if (!c) return;
    openModal(
      '<div class="head"><h2>' + T('बच्चे की जानकारी बदलें', 'Edit child') + '</h2><button class="btn xs" data-a="mclose">✕</button></div>' +
      '<form id="edit-child-form" data-id="' + esc(c.id) + '">' +
      '<div class="field"><label for="ec-hi">' + T('नाम (हिंदी में)', 'Name (Hindi)') + '</label><input id="ec-hi" type="text" required value="' + esc(c.name_hi) + '"></div>' +
      '<div class="field"><label for="ec-en">' + T('नाम (अंग्रेज़ी में)', 'Name (English)') + '</label><input id="ec-en" type="text" required value="' + esc(c.name_en) + '"></div>' +
      '<div class="field"><label for="ec-sex">' + T('लिंग', 'Gender / Sex') + '</label><select id="ec-sex"><option value="M"' + (c.sex === 'M' ? ' selected' : '') + '>' + T('लड़का (M)', 'Boy (M)') + '</option><option value="F"' + (c.sex === 'F' ? ' selected' : '') + '>' + T('लड़की (F)', 'Girl (F)') + '</option></select></div>' +
      dobAgeFieldsHtml('ec', c.dob || daysAgo(1200)) +
      '<div class="field"><label for="ec-guard">' + T('अभिभावक का नाम (वैकल्पिक)', 'Guardian name (optional)') + '</label><input id="ec-guard" type="text" value="' + esc(c.guardian_name || '') + '"></div>' +
      '<button class="btn primary block" type="submit">' + T('बदलाव सेव करें', 'Save changes') + '</button></form>'
    );
  }

  function openDobModal(id) {
    var c = kid(id);
    if (!c) return;
    openModal(
      '<div class="head"><h2>' + T('जन्म तिथि एवं उम्र बदलें', 'Update DOB & age') + '</h2><button class="btn xs" data-a="mclose">✕</button></div>' +
      '<p class="sub" style="margin:-4px 0 12px"><b>' + esc(nm(c)) + '</b> · ' + sexLabel(c) + '</p>' +
      '<form id="dob-form" data-id="' + esc(c.id) + '">' +
      dobAgeFieldsHtml('ud', c.dob || daysAgo(1200)) +
      '<p class="note" style="margin:0 0 12px">' + T('आप या तो जन्म तिथि चुन सकती हैं या उम्र (वर्ष और महीने) भर सकती हैं — दूसरा मान अपने आप अपडेट हो जाएगा।', 'Pick a date of birth OR enter age (years and months) — the other updates automatically.') + '</p>' +
      '<button class="btn primary block" type="submit">' + T('जन्म तिथि व उम्र सेव करें', 'Save DOB & age') + '</button></form>'
    );
  }

  function showConflictsModal() {
    apiFetch('/api/sync/conflicts').then(function (data) {
      var list = data.conflicts || [];
      var body = list.length ? list.map(function (c) {
        return '<div class="row"><div class="who"><b>' + esc(c.entity) + ' · ' + esc(c.result) + '</b>' +
          '<span>' + esc(c.reason || '') + ' · ' + hhmm(c.server_ts) + '</span>' +
          '<span style="font-size:.72rem;word-break:break-all">' + T('हटाया गया मान सुरक्षित:', 'Losing value saved:') + ' ' + esc(c.losing_payload || '—') + '</span></div></div>';
      }).join('') : '<p class="sub">' + T('कोई टकराव नहीं मिला।', 'No sync conflicts recorded.') + '</p>';
      openModal('<div class="head"><h2>' + T('सिंक टकराव लॉग', 'Sync conflict log') + '</h2><button class="btn xs" data-a="mclose">✕</button></div>' + body);
    }).catch(function (err) { toast(err.message); });
  }

  /* ---- Render Main View ---- */
  function render() {
    var v = $('#view'); if (!v) return;
    var t = ui.tab;
    v.innerHTML = t === 'att' ? renderAtt() : t === 'grow' ? renderGrow() : t === 'visit' ? renderVisit() : t === 'act' ? renderAct() : renderRep();
    drawNav();
    if (t === 'grow' && ui.open) previewW();
  }

  /* ---- Events ---- */
  document.addEventListener('submit', function (e) {
    if (e.target.id === 'login-form') {
      e.preventDefault();
      var phone = $('#l-phone').value.trim(), pw = $('#l-pw').value;
      ui.authBusy = true; ui.authErr = ''; renderAuth();
      apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ phone: phone, password: pw }) })
        .then(function (data) {
          authToken = data.token;
          ui.authBusy = false;
          ui.lang = data.user.preferredLang || ui.lang;
          return loadCentreData(data.user.centreIds[0]);
        })
        .catch(function (err) { ui.authBusy = false; ui.authErr = err.message; renderAuth(); });
    } else if (e.target.id === 'setup-form') {
      e.preventDefault();
      ui.authBusy = true; ui.authErr = ''; renderAuth();
      apiFetch('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify({
          name: $('#s-name').value.trim(),
          phone: $('#s-phone').value.trim(),
          password: $('#s-pw').value,
          centreNameEn: $('#s-cname').value.trim(),
          centreCode: $('#s-ccode').value.trim(),
        }),
      }).then(function (data) {
        authToken = data.token;
        ui.authBusy = false;
        ui.needsSetup = false;
        return loadCentreData(data.user.centreIds[0]);
      }).catch(function (err) { ui.authBusy = false; ui.authErr = err.message; renderAuth(); });
    } else if (e.target.id === 'add-child-form') {
      e.preventDefault();
      if (!$('#c-consent').checked) {
        toast(T('पहले अभिभावक की सहमति चुनें', 'Confirm guardian consent first'));
        return;
      }
      var newId = uuid();
      var newChild = {
        id: newId,
        centre_id: S.activeCentre ? S.activeCentre.id : '',
        name_hi: $('#c-hi').value.trim(),
        name_en: $('#c-en').value.trim(),
        sex: $('#c-sex').value,
        dob: $('#c-dob').value,
        guardian_name: $('#c-guard').value.trim() || null,
        consent_recorded_at: Date.now(),
        is_demo: ui.demoMode ? 1 : 0,
        updated_at: Date.now(),
      };
      S.children.push(newChild);
      queueMutation('children', newId, 'upsert', newChild);
      closeModal();
      render();
      toast(
        ui.netState === 'offline'
          ? T('नया बच्चा फ़ोन में जुड़ा — इंटरनेट आने पर सिंक होगा', 'Child saved offline — will sync when online')
          : T('नया बच्चा जोड़ा गया', 'Child added & queued to sync')
      );
    } else if (e.target.id === 'edit-child-form') {
      e.preventDefault();
      var editId = e.target.dataset.id;
      var target = kid(editId);
      if (!target) return;
      var updated = {
        id: editId,
        centre_id: S.activeCentre ? S.activeCentre.id : target.centre_id,
        name_hi: $('#ec-hi').value.trim(),
        name_en: $('#ec-en').value.trim(),
        sex: $('#ec-sex').value,
        dob: $('#ec-dob').value,
        guardian_name: $('#ec-guard').value.trim() || null,
        consent_recorded_at: target.consent_recorded_at || Date.now(),
        is_demo: target.is_demo,
        updated_at: Date.now(),
      };
      S.children = S.children.map(function (c) { return c.id === editId ? updated : c; });
      queueMutation('children', editId, 'upsert', updated);
      closeModal();
      render();
      toast(
        ui.netState === 'offline'
          ? T('बदलाव फ़ोन में सेव हुए — इंटरनेट आने पर सिंक होंगे', 'Edit saved offline — will sync when online')
          : T('बच्चे की जानकारी अपडेट हुई', 'Child details updated')
      );
    } else if (e.target.id === 'dob-form') {
      e.preventDefault();
      var dobId = e.target.dataset.id;
      var dobTarget = kid(dobId);
      if (!dobTarget) return;
      var nextDob = $('#ud-dob').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDob) || nextDob > TODAY) {
        toast(T('सही जन्म तिथि चुनें (आज के बाद नहीं)', 'Pick a valid date of birth (not in the future)'));
        return;
      }
      var dobUpdated = {
        id: dobId,
        centre_id: S.activeCentre ? S.activeCentre.id : dobTarget.centre_id,
        name_hi: dobTarget.name_hi,
        name_en: dobTarget.name_en,
        sex: dobTarget.sex,
        dob: nextDob,
        guardian_name: dobTarget.guardian_name || null,
        consent_recorded_at: dobTarget.consent_recorded_at || Date.now(),
        is_demo: dobTarget.is_demo,
        updated_at: Date.now(),
      };
      S.children = S.children.map(function (c) { return c.id === dobId ? dobUpdated : c; });
      queueMutation('children', dobId, 'upsert', dobUpdated);
      closeModal();
      render();
      toast(
        ui.netState === 'offline'
          ? T('जन्म तिथि व उम्र फ़ोन में सेव हुई — इंटरनेट आने पर सिंक होगी', 'DOB & age saved offline — will sync when online')
          : T('जन्म तिथि व उम्र अपडेट हुई (' + ageText(monthsOld(nextDob)) + ')', 'DOB & age updated (' + ageText(monthsOld(nextDob)) + ')')
      );
    }
  });

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-a]'); if (!b) return;
    var a = b.dataset.a, id = b.dataset.id;

    if (a === 'lang') {
      qkFlush();
      ui.lang = b.dataset.v;
      try { localStorage.setItem('sevaangan-lang', ui.lang); } catch (err) {}
      if (authToken) apiFetch('/api/auth/language', { method: 'POST', body: JSON.stringify({ lang: ui.lang }) }).catch(function () {});
      if ($('#auth-screen').hidden) { drawTop(); render(); if (asst.open) drawSheet(); }
      else renderAuth();
    } else if (a === 'theme') {
      ui.theme = isDarkActive() ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', ui.theme);
      try { localStorage.setItem('sevaangan-theme', ui.theme); } catch (err) {}
      if ($('#auth-screen').hidden) drawTop(); else renderAuth();
    } else if (a === 'gsignin') {
      if (!window.SevaFirebase) {
        ui.authErr = T('Firebase लोड नहीं हुआ — पृष्ठ रिफ्रेश करें।', 'Firebase failed to load — please refresh.');
        renderAuth();
        return;
      }
      manualLoggedOut = false;
      ui.authBusy = true; ui.authErr = ''; renderAuth();
      window.SevaFirebase.signInWithGoogle()
        .then(function (res) { return exchangeFirebaseToken(res.idToken); })
        .catch(function (err) {
          ui.authBusy = false;
          var code = err && err.code ? err.code : '';
          if (code === 'auth/popup-closed-by-user') {
            ui.authErr = '';
          } else {
            ui.authErr = (err && err.message) ? err.message : T('Google साइन इन नहीं हो सका।', 'Google sign-in failed.');
          }
          renderAuth();
        });
    } else if (a === 'filldemo') {
      var role = b.dataset.role;
      $('#l-phone').value = role === 'supervisor' ? '9876543200' : '9876543210';
      $('#l-pw').value = role === 'supervisor' ? 'super2026' : 'seva2026';
    } else if (a === 'logout') {
      manualLoggedOut = true;
      qkFlush();
      stopNoteMic(true);
      apiFetch('/api/auth/logout', { method: 'POST' }).catch(function () {});
      if (window.SevaFirebase && window.SevaFirebase.signOut) window.SevaFirebase.signOut();
      authToken = null;
      ui.supData = null;
      closeSheet();
      showAuthScreen();
    } else if (a === 'install') {
      if (ui.deferredInstallPrompt) {
        ui.deferredInstallPrompt.prompt();
        ui.deferredInstallPrompt.userChoice.then(function (r) {
          if (r && r.outcome === 'accepted') ui.isInstalled = true;
          ui.deferredInstallPrompt = null;
          drawTop();
        });
      }
    } else if (a === 'iosguide') {
      openModal('<div class="head"><h2>' + T('iPhone पर इंस्टॉल करें', 'Install on iPhone / iPad') + '</h2><button class="btn xs" data-a="mclose">✕</button></div>' +
        '<p class="sub">' + T('1. Safari में Share बटन दबाएँ।<br>2. नीचे स्क्रॉल करके "Add to Home Screen" चुनें।', '1. Tap the <b>Share</b> button in Safari.<br>2. Scroll down and tap <b>Add to Home Screen</b>.') + '</p>');
    } else if (a === 'mclose') { closeModal(); }
    else if (a === 'showconflicts') { showConflictsModal(); }
    else if (a === 'openaddchild') { openAddChildModal(); }
    else if (a === 'editchild') { openEditChildModal(id); }
    else if (a === 'editdob') { openDobModal(id); }
    else if (a === 'delchild') {
      var targetKid = kid(id);
      var kLabel = targetKid ? esc(nm(targetKid)) : esc(id);
      openModal('<div class="head"><h2>' + T('DPDP रिकॉर्ड हटाएँ', 'DPDP Erase Record') + '</h2><button class="btn xs" data-a="mclose">✕</button></div>' +
        '<p class="sub">' + T('क्या आप <b>' + kLabel + '</b> का रिकॉर्ड हटाना/गुमनाम करना चाहती हैं? यह कार्यवाही वापस नहीं होगी।', 'Erase and anonymize the record for <b>' + kLabel + '</b>? This action cannot be undone.') + '</p>' +
        '<div class="acts" style="margin-top:14px"><button class="btn no" data-a="delchild_confirm" data-id="' + esc(id) + '">' + T('हाँ, हटाएँ', 'Yes, erase') + '</button><button class="btn" data-a="mclose">' + T('रद्द करें', 'Cancel') + '</button></div>');
    } else if (a === 'delchild_confirm') {
      closeModal();
      S.children = S.children.filter(function (c) { return c.id !== id; });
      S.weights = S.weights.filter(function (w) { return w.cid !== id; });
      S.visits = S.visits.filter(function (v) { return v.cid !== id; });
      Object.keys(S.attendance).forEach(function (dt) { delete S.attendance[dt][id]; });
      queueMutation('children', id, 'delete', {});
      render();
      toast(
        ui.netState === 'offline'
          ? T('रिकॉर्ड फ़ोन से हटाया गया — इंटरनेट आने पर सिंक होगा', 'Child removed offline — will sync when online')
          : T('रिकॉर्ड हटा दिया गया', 'Record anonymized & erased')
      );
    } else if (a === 'tab') {
      qkFlush();
      if (ui.tab === 'visit' && b.dataset.t !== 'visit') stopNoteMic(true);
      ui.tab = b.dataset.t; ui.open = null; render(); window.scrollTo(0, 0);
      if (ui.tab === 'rep' && ui.sub === 'sup' && S.user && S.user.role === 'supervisor') loadSupervisorOverview();
    } else if (a === 'sync') { syncNow(false); }
    else if (a === 'att') {
      var r = S.attendance[TODAY] || (S.attendance[TODAY] = {});
      var present = b.dataset.v === '1';
      r[id] = present;
      queueMutation('attendance', id + ':' + TODAY, 'upsert', { child_id: id, att_date: TODAY, present: present });
      render();
    } else if (a === 'allpresent') {
      var r2 = S.attendance[TODAY] || (S.attendance[TODAY] = {});
      S.children.forEach(function (c) {
        r2[c.id] = true;
        queueMutation('attendance', c.id + ':' + TODAY, 'upsert', { child_id: c.id, att_date: TODAY, present: true });
      });
      render(); toast(T('सभी बच्चे उपस्थित किए गए', 'All children marked present'));
    } else if (a === 'gmode') { qkFlush(); ui.gmode = b.dataset.v; ui.open = null; render(); }
    else if (a === 'qstep') {
      var ki = document.getElementById('kg-' + id);
      var bs = parseFloat(ki.value); if (isNaN(bs)) { var l0 = lastW(id); bs = l0 ? l0.kg : 12; }
      ki.value = (Math.round((bs + parseFloat(b.dataset.d)) * 10) / 10).toFixed(1);
      qkSave(id);
    } else if (a === 'qsame') {
      var l1 = lastW(id); if (!l1) { toast(T('पिछला वज़न नहीं मिला', 'No previous weight found')); return; }
      document.getElementById('kg-' + id).value = l1.kg.toFixed(1);
      var ce = document.getElementById('cm-' + id); if (ce && !ce.value && l1.cm) ce.value = l1.cm;
      qkSave(id);
    } else if (a === 'openW') { ui.open = ui.open === id ? null : id; ui.lastRes = null; render(); }
    else if (a === 'closeW') { ui.open = null; render(); }
    else if (a === 'step') {
      var inp = $('#kg-in'), v = (parseFloat(inp.value) || 12) + parseFloat(b.dataset.d);
      inp.value = (Math.round(v * 10) / 10).toFixed(1); previewW();
    } else if (a === 'saveW') {
      var c = kid(id), kg = parseFloat($('#kg-in').value), cm = parseFloat($('#cm-in').value);
      if (!(kg >= 5 && kg <= 40)) { toast(T('वज़न 5 से 40 किलो के बीच भरें', 'Enter a weight between 5 and 40 kg')); return; }
      var rec = upsertWeightLocal(id, kg, isNaN(cm) ? null : cm);
      var after = childState(c);
      ui.lastRes = { cid: id, kg: rec.kg, lv: after.lv };
      ui.open = null; render(); toast(T(nm(c) + ' का वज़न दर्ज हुआ', 'Weight saved for ' + nm(c)));
    } else if (a === 'vpick') {
      ui.vChild = id; ui.vReason = b.dataset.r; render();
      var vf = $('#v-note'); if (vf) vf.scrollIntoView({ block: 'center' });
    } else if (a === 'vreason') {
      ui.vNote = ($('#v-note') || {}).value || ui.vNote;
      ui.vChild = ($('#v-child') || {}).value || ui.vChild;
      ui.vReason = b.dataset.r; render();
    } else if (a === 'vtarget') {
      var vnf = $('#v-note'); if (vnf) ui.vNote = vnf.value;
      var vcf = $('#v-child'); if (vcf) ui.vChild = vcf.value;
      ui.voiceTargetLang = b.dataset.v === 'en' ? 'en' : 'hi';
      if (asst.open) drawSheetBody();
      if (ui.tab === 'visit') render();
    } else if (a === 'vmic') { noteMicClick(); }
    else if (a === 'saveV') {
      stopNoteMic(true);
      var cid = $('#v-child').value;
      if (!cid) { toast(T('पहले बच्चा चुनें', 'Choose a child first')); return; }
      if (!ui.vReason) { toast(T('दौरे का कारण चुनें', 'Choose a reason')); return; }
      var note = ($('#v-note').value || '').trim();
      var vid = uuid();
      S.visits.unshift({ id: vid, cid: cid, date: TODAY, reason: ui.vReason, note_hi: note, note_en: note, ts: Date.now() });
      queueMutation('home_visits', vid, 'upsert', { child_id: cid, visit_date: TODAY, reason: ui.vReason, note_hi: note, note_en: note });
      ui.vChild = ''; ui.vReason = ''; ui.vNote = ''; ui.noteMic.error = ''; ui.noteMic.lastOriginal = ''; ui.noteMic.lastDetected = ''; render();
      toast(T('गृह दौरा दर्ज हुआ', 'Home visit saved'));
    } else if (a === 'actdone') {
      var ix = -1;
      S.actLogs.forEach(function (x, j) { if (x.date === TODAY && x.activity_id === id) ix = j; });
      var newDone = true;
      var logId;
      if (ix >= 0) {
        logId = S.actLogs[ix].id;
        newDone = !S.actLogs[ix].done;
        S.actLogs[ix].done = newDone;
      } else {
        logId = uuid();
        S.actLogs.push({ id: logId, date: TODAY, activity_id: id, done: true });
      }
      queueMutation('activity_logs', logId, newDone ? 'upsert' : 'delete', { activity_id: id, log_date: TODAY, done: newDone });
      render();
    } else if (a === 'sub') {
      ui.sub = b.dataset.v; render();
      if (ui.sub === 'sup' && S.user && S.user.role === 'supervisor') loadSupervisorOverview();
    } else if (a === 'loadsup') { loadSupervisorOverview(); }
    else if (a === 'copy') {
      var txt = reportText(metrics());
      try {
        navigator.clipboard.writeText(txt).then(
          function () { toast(T('रिपोर्ट कॉपी हो गई', 'Report copied')); },
          function () { toast(T('टेक्स्ट चुनकर कॉपी करें', 'Select text and copy')); }
        );
      } catch (err) { toast(T('टेक्स्ट चुनकर कॉपी करें', 'Select text and copy')); }
    } else if (a === 'pdf') {
      if (!authToken || !S.activeCentre) return;
      fetch('/api/reports/monthly.pdf?centreId=' + encodeURIComponent(S.activeCentre.id) + '&manualHours=' + encodeURIComponent(ui.manualH), {
        headers: { Authorization: 'Bearer ' + authToken },
      }).then(function (r) {
        if (!r.ok) throw new Error('PDF export failed');
        return r.blob();
      }).then(function (blob) {
        var url = URL.createObjectURL(blob);
        var link = document.createElement('a');
        link.href = url;
        link.download = 'SevaAngan-Report-' + S.activeCentre.code + '-' + TODAY + '.pdf';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        toast(T('PDF डाउनलोड शुरू हुई', 'PDF downloaded'));
      }).catch(function (err) { toast(err.message); });
    } else if (a === 'reset') {
      if (!ui.resetArm) {
        ui.resetArm = true; render();
        setTimeout(function () { ui.resetArm = false; if (ui.tab === 'rep') render(); }, 3500);
      } else {
        ui.resetArm = false;
        apiFetch('/api/demo/reset', {
          method: 'POST',
          body: JSON.stringify({ centreId: S.activeCentre ? S.activeCentre.id : undefined }),
        }).then(function (res) {
          return clearPhoneDataForReset(res.demoResetAt).then(function () {
            return loadCentreData(S.activeCentre ? S.activeCentre.id : undefined);
          });
        }).then(function () {
          toast(T('डेमो डेटा और फ़ोन कैश रीसेट कर दिया गया', 'Demo data restored and old phone cache cleared'));
        }).catch(function (err) { toast(err.message); });
      }
    } else if (a === 'aopen') { asst.open = true; asst.mode = 'entry'; asst.res = null; drawSheet(); }
    else if (a === 'aclose') { closeSheet(); }
    else if (a === 'amode') { asst.mode = b.dataset.v; drawSheet(); }
    else if (a === 'aex') { asst.text = T(EX_HI, EX_EN); var tx = $('#as-text'); if (tx) tx.value = asst.text; }
    else if (a === 'aparse') { parseNow(false); }
    else if (a === 'aai') { aiEntry(); }
    else if (a === 'acancel') { asst.res = null; var rs = $('#as-result'); if (rs) rs.innerHTML = ''; }
    else if (a === 'asave' || a === 'aadd') {
      if (asst.res && (asst.res.weights.length || Object.keys(attMap(asst.res)).length)) {
        applyResult();
      } else {
        var entryText = (asst.text || '').trim();
        if (!entryText) {
          toast(T('पहले कुछ लिखें या बोलें', 'Type or speak an entry first'));
        } else {
          parseNow(false);
          if (asst.res && (asst.res.weights.length || Object.keys(attMap(asst.res)).length)) {
            toast(T('जाँचकर फिर से "एंट्री सेव करें" दबाएँ', 'Review and tap "Save entry" again to confirm'));
          }
        }
      }
    }
    else if (a === 'amic') { micClick(); }
    else if (a === 'aq') {
      var ans = $('#as-answer'), k = b.dataset.k;
      if (k === 'today') ans.textContent = localToday();
      else if (k === 'report') ans.textContent = localReport();
      else if (ui.netState !== 'offline' && ui.aiProvider !== 'none') aiAsk(T('कम वज़न वाले बच्चों के लिए मुझे क्या करना चाहिए?', 'What should I do for underweight children?'));
      else ans.textContent = staticAdvice();
    } else if (a === 'aask') {
      var qq = (asst.q || '').trim();
      if (!qq) { toast(T('पहले सवाल लिखें', 'Type a question first')); return; }
      aiAsk(qq);
    }
  });

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'kg-in') previewW();
    else if (t.dataset && t.dataset.q) qkDebounce(t.dataset.id);
    else if (t.id === 'as-text') {
      asst.text = t.value;
      if (asst.res) {
        asst.res = null;
        var rs0 = $('#as-result');
        if (rs0) rs0.innerHTML = '';
      }
    }
    else if (t.id === 'as-q') asst.q = t.value;
    else if (t.id === 'v-note') ui.vNote = t.value;
    else if (t.id === 'c-dob') syncAgePreview('c', 'dob');
    else if (t.id === 'c-age-y' || t.id === 'c-age-m') syncAgePreview('c', 'age');
    else if (t.id === 'ec-dob') syncAgePreview('ec', 'dob');
    else if (t.id === 'ec-age-y' || t.id === 'ec-age-m') syncAgePreview('ec', 'age');
    else if (t.id === 'ud-dob') syncAgePreview('ud', 'dob');
    else if (t.id === 'ud-age-y' || t.id === 'ud-age-m') syncAgePreview('ud', 'age');
    else if (t.id === 'manual-h') {
      var h = parseFloat(t.value); ui.manualH = h >= 0 ? h : 0;
      var el = $('#saved'); if (el) el.textContent = Math.max(0, ui.manualH - 2 / 60).toFixed(1);
    }
  });

  document.addEventListener('change', function (e) {
    if (e.target.id === 'v-child') ui.vChild = e.target.value;
    else if (e.target.id === 'centre-switch') {
      qkFlush();
      loadCentreData(e.target.value);
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (asst.open) closeSheet();
      if (!$('#modal').hidden) closeModal();
    }
  });

  /* ---- PWA Install prompt ---- */
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    ui.deferredInstallPrompt = e;
    if ($('#auth-screen').hidden) drawTop();
  });
  window.addEventListener('appinstalled', function () {
    ui.isInstalled = true;
    ui.deferredInstallPrompt = null;
    if ($('#auth-screen').hidden) drawTop();
  });

  /* ---- Service Worker registration ---- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    });
  }

  var fbExchangeInFlight = false;
  var manualLoggedOut = false;
  function exchangeFirebaseToken(idToken) {
    if (!idToken || fbExchangeInFlight) return Promise.resolve();
    fbExchangeInFlight = true;
    return fetch('/api/auth/firebase', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + idToken, 'Content-Type': 'application/json' },
    })
      .then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) throw new Error(data.error || 'Firebase sign-in failed');
          return data;
        });
      })
      .then(function (data) {
        fbExchangeInFlight = false;
        authToken = data.token;
        ui.authBusy = false;
        ui.needsSetup = false;
        ui.lang = data.user.preferredLang || ui.lang;
        return loadCentreData(data.user.centreIds[0]);
      })
      .catch(function (err) {
        fbExchangeInFlight = false;
        throw err;
      });
  }

  /* ---- Boot ---- */
  apiFetch('/api/auth/status')
    .then(function (st) {
      ui.demoMode = !!st.demoMode;
      ui.firebaseEnabled = !!st.firebaseEnabled;
      ui.needsSetup = !!st.needsSetup;
      ui.aiProvider = st.aiProvider || 'none';
      if (st.demoResetAt && st.demoResetAt > getStoredDemoResetAt()) {
        clearPhoneDataForReset(st.demoResetAt);
      }
      showAuthScreen();
      probeNetwork();

      // Silently resume Firebase Auth session if the user is already signed in with Google
      if (ui.firebaseEnabled && window.SevaFirebase) {
        window.SevaFirebase.isReady().then(function (ok) {
          if (!ok) return;
          window.SevaFirebase.onAuthChange(function (fbUser) {
            if (!fbUser || manualLoggedOut || authToken || fbExchangeInFlight || ui.authBusy) return;
            fbUser.getIdToken().then(function (tok) {
              exchangeFirebaseToken(tok).catch(function () {});
            }).catch(function () {});
          });
        });
      }
    })
    .catch(function () {
      ui.netState = 'offline';
      showAuthScreen();
    });

  // Periodic connectivity probe every 30s
  setInterval(probeNetwork, 30000);
})();
