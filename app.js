/* Greaseboard phone app: terminal thread, offline queue, State page, and the clients page with the itinerary. */
(function () {
  'use strict';

  // ---------- storage ----------
  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem('gb_' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('gb_' + k, JSON.stringify(v)); } catch (e) {} }
  };
  var cfg = LS.get('cfg', { url: '', pin: '' });
  var base = LS.get('base', null);               // last state from the sheet
  var queue = LS.get('queue', { entries: [], resolves: [], voids: [] });
  var thread = LS.get('thread', []);             // bubbles, newest last
  var localAsk = LS.get('localAsk', {});         // entries waiting for an answer on this phone
  var lastSync = LS.get('lastSync', null);
  var itin = LS.get('itin', { stops: [], manual: false });  // itinerary: stays on the phone, carried over day to day
  var here = LS.get('here', null);                          // last phone location {lat, lng, acc, ts}
  var viewDay = null;                                       // terminal day shown; null = today
  var stickBottom = true;
  var state;                                      // base + queued entries
  var inflight = false, inflightIds = {};

  function emptyState() {
    return { products: [], fuels: {}, prices: {}, tiers: [0, 100, 400.001], vehicles: [],
             wagon: { vehicleId: 'V01', tanks: {}, hoses: {} }, clients: [], ctanks: [], clockedIn: false, milesToday: {}, pending: [] };
  }
  function derive() {
    state = JSON.parse(JSON.stringify(base || emptyState()));
    queue.entries.forEach(function (e) { if (e.cmd) GB.apply(e.cmd, state, e.ts); });
    // a sale with no client asks "Which client?", offering today's stops first
    state.suggestClients = (typeof itin !== 'undefined' && itin ? itin.stops : []).map(function (s) {
      var c = s.clientId ? GB.clientById(state, s.clientId) : GB.clientByName(state, s.name); return c && c.id; }).filter(Boolean);
  }
  function save() {
    LS.set('queue', queue); LS.set('thread', thread.slice(-600)); LS.set('localAsk', localAsk); LS.set('itin', itin);
  }

  // ---------- helpers ----------
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function newId() { return 'E' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function hhmm(ts) { var d = new Date(ts); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function dayOf(ts) { return new Date(ts).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); }
  function dayKey(ts) { var d = ts ? new Date(ts) : new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }

  // ---------- phone location (for client pins) ----------
  function refreshHere() {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(function (p) {
      here = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), acc: p.coords.accuracy, ts: Date.now() };
      LS.set('here', here);
    }, function () {}, { enableHighAccuracy: true, maximumAge: 60000, timeout: 15000 });
  }
  var pinWait = false;
  function freshHere() { return here && Date.now() - here.ts < 5 * 60000 && here.acc < 150 ? here : null; }
  function bubble(id) { for (var i = thread.length - 1; i >= 0; i--) if (thread[i].id === id && thread[i].kind === 'sys') return thread[i]; return null; }
  function meBubble(id) { for (var i = thread.length - 1; i >= 0; i--) if (thread[i].id === id && thread[i].kind === 'me') return thread[i]; return null; }

  // Tack the client's name onto a command so the sheet can match it even if the id was made up offline.
  function withNames(cmd) {
    if (cmd.clientId && !cmd.clientName) { var c = GB.clientById(state, cmd.clientId); if (c) cmd.clientName = c.name; }
    return cmd;
  }

  // ---------- the terminal ----------
  // Several lines in one go: if each line reads on its own, each is its own entry. Otherwise the
  // lines belong together ("new client" on one line, the address on the next) and go as one.
  function sendLines(text) {
    var lines = String(text || '').split('\n').map(function (l) { return l.trim(); }).filter(String);
    if (lines.length <= 1) return send(lines[0] || '');
    var each = lines.every(function (l) { return !!GB.parse(l, state); });
    if (!each) return send(lines.join('\n'));
    for (var i = 0; i < lines.length; i++) {
      if (locked()) { var i2 = $('entry'); i2.value = lines.slice(i).join('\n'); sizeEntry(); return; }
      send(lines[i]);
    }
  }

  function send(text, noLoc) {
    text = text.trim();
    if (!text || locked()) return;
    var pre = GB.parse(text, state);
    if (pre && pre.type === 'CLIENT_PIN' && !noLoc && !freshHere() && navigator.geolocation && !pinWait) {
      // "<client> address here": find the phone first, then log it
      pinWait = true;
      navigator.geolocation.getCurrentPosition(function (p) {
        here = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), acc: p.coords.accuracy, ts: Date.now() };
        pinWait = false; LS.set('here', here); send(text, true);
      }, function () { pinWait = false; send(text, true); }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
      return;
    }
    var id = newId(), ts = new Date().toISOString();
    thread.push({ kind: 'me', id: id, text: text, ts: ts });
    var cmd = GB.parse(text, state);
    if (cmd && (cmd.type === 'SALE' || cmd.type === 'CLIENT_PIN')) { var h = freshHere(); if (h) { cmd.lat = h.lat; cmd.lng = h.lng; } }
    stickBottom = true; viewDay = null;
    if (cmd) {
      var r = GB.resolve(cmd, state, ts);
      if (r.ask) {
        localAsk[id] = { cmd: r.cmd, raw: text, ts: ts };
        thread.push({ kind: 'sys', id: id, ts: ts, line: r.line, warnings: r.warnings, ask: r.ask, status: 'ask' });
      } else finalize(id, text, ts, r);
    } else {
      queue.entries.push({ id: id, ts: ts, raw: text, cmd: null });
      thread.push({ kind: 'sys', id: id, ts: ts, line: '', status: navigator.onLine && cfg.url ? 'reading' : 'waiting' });
    }
    save(); render(); flush();
  }

  function finalize(id, raw, ts, r) {
    var cmd = withNames(r.cmd);
    queue.entries.push({ id: id, ts: ts, raw: raw, cmd: cmd });
    delete localAsk[id];
    derive();
    var chips = (r.chips || []).slice();
    if (r.openClient && cmd.clientName) chips.unshift({ label: 'Open ' + cmd.clientName, open: cmd.clientName });
    var b = bubble(id), data = { kind: 'sys', id: id, ts: ts, line: r.line, warnings: r.warnings, chips: chips, ask: null, status: 'queued' };
    if (b) Object.assign(b, data); else thread.push(data);
    if (cmd.type === 'SALE') stopDone(cmd.clientId, cmd.clientName, ts);
  }

  function answer(id, field, value) {
    stickBottom = true;
    var la = localAsk[id];
    if (la) {
      la.cmd[field] = value;
      var r = GB.resolve(la.cmd, state, la.ts);
      if (r.ask) { var b = bubble(id); b.ask = r.ask; b.line = r.line; b.warnings = r.warnings; }
      else finalize(id, la.raw, la.ts, r);
    } else {
      queue.resolves.push({ id: id, field: field, value: value });
      var sb = bubble(id); sb.ask = null; sb.status = 'answering';
    }
    save(); render(); flush();
  }

  function fix(id) {
    var me = meBubble(id), b = bubble(id);
    var qi = queue.entries.findIndex(function (e) { return e.id === id; });
    // Not sent yet: just drop it. Already sent (or on its way right now): mark it VOID in the sheet,
    // which also takes back everything it did there (a client it made, a field it set, the tank math).
    if (qi >= 0 && !inflightIds[id]) queue.entries.splice(qi, 1);
    else { if (qi >= 0) queue.entries.splice(qi, 1); queue.voids.push(id); }
    delete localAsk[id];
    if (me) me.void = true;
    if (b) { b.void = true; b.ask = null; b.chips = []; }
    derive(); save(); render();
    var input = $('entry'); input.value = me ? me.text : ''; input.focus();
    flush();
  }

  function locked() {
    return thread.some(function (b) { return b.kind === 'sys' && b.ask && !b.void; });
  }

  // ---------- sync ----------
  function setPill() {
    var p = $('syncPill'), n = queue.entries.length + queue.resolves.length + queue.voids.length;
    if (!cfg.url) { p.className = 'pill off'; p.textContent = 'Not connected'; return; }
    if (!navigator.onLine) { p.className = 'pill off'; p.textContent = n ? 'Offline · ' + n + ' waiting' : 'Offline'; return; }
    if (inflight) { p.className = 'pill wait'; p.textContent = 'Syncing…'; return; }
    if (n) { p.className = 'pill wait'; p.textContent = n + ' waiting'; return; }
    p.className = 'pill ok'; p.textContent = '● Synced';
  }

  // The sheet's code has to be re-deployed after some app updates. Until it is, say so plainly.
  var NEED_BACKEND = '2026-12-26', backendOld = LS.get('backendOld', false);
  function noteBackend(out) { backendOld = !out.backend || out.backend < NEED_BACKEND; LS.set('backendOld', backendOld); }
  function flush() {
    setPill();
    if (inflight || !cfg.url || !navigator.onLine) return;
    var sent = { entries: queue.entries.slice(), resolves: queue.resolves.slice(), voids: queue.voids.slice() };
    var hasWork = sent.entries.length || sent.resolves.length || sent.voids.length;
    inflight = true; setPill();
    inflightIds = {}; sent.entries.forEach(function (e) { inflightIds[e.id] = 1; });
    var req = hasWork
      ? fetch(cfg.url, { method: 'POST', body: JSON.stringify({ pin: cfg.pin, entries: sent.entries, resolves: sent.resolves, voids: sent.voids }) })
      : fetch(cfg.url + (cfg.url.indexOf('?') < 0 ? '?' : '&') + 'pin=' + encodeURIComponent(cfg.pin));
    req.then(function (res) { return res.json(); }).then(function (out) {
      inflight = false; inflightIds = {};
      if (out.error === 'bad-pin') { openSettings('The PIN didn\'t match. Check it and try again.'); setPill(); return; }
      if (out.error) throw new Error(out.error);
      (out.results || []).forEach(applyResult);
      // drop what was sent
      var ids = {}; sent.entries.forEach(function (e) { ids[e.id] = 1; });
      queue.entries = queue.entries.filter(function (e) { return !ids[e.id]; });
      queue.resolves = queue.resolves.slice(sent.resolves.length);
      queue.voids = queue.voids.slice(sent.voids.length);
      base = out.state; LS.set('base', base); noteBackend(out);
      lastSync = new Date().toISOString(); LS.set('lastSync', lastSync);
      adoptServerPending(out.state.pending || []);
      (out.state.recent || []).forEach(function (e) {
        if (e.type === 'SALE' && e.state === 'OK' && e.ts) stopDone(e.clientId, null, e.ts);
      });
      derive(); save(); render();
      if (queue.entries.length || queue.resolves.length || queue.voids.length) flush();
    }).catch(function () {
      inflight = false; inflightIds = {}; setPill();
    });
  }

  function applyResult(res) {
    var b = bubble(res.id);
    if (!b) return;
    if (res.status === 'error') { b.status = 'error'; b.warnings = (b.warnings || []).concat(['The sheet couldn\'t save this: ' + res.message]); return; }
    if (res.status === 'void') return;
    if (res.status === 'unrecognized') {
      b.status = 'unrecognized'; b.line = ''; b.chips = []; b.ask = null;
      b.warnings = ['⚠ Line not recognized. Nothing was saved. Tap Fix to reword it.'];
      return;
    }
    if (res.items && (b.status === 'reading' || b.status === 'waiting' || b.status === 'answering')) {
      var first = res.items[0] || {};
      if (b.status !== 'answering') {
        b.line = res.items.map(function (it) { return it.line; }).filter(Boolean).join('\n');
        b.warnings = [].concat.apply([], res.items.map(function (it) { return it.warnings || []; }));
        b.chips = [].concat.apply([], res.items.map(function (it) { return it.chips || []; }));
        b.readAs = res.readAs || null;
        (res.unrecognized || []).forEach(function (l) { b.warnings.push('⚠ Not recognized, not saved: "' + l + '"'); });
        res.items.forEach(function (it) {
          if (it.openClient && it.clientName) b.chips.unshift({ label: 'Open ' + it.clientName, open: it.clientName });
        });
      }
      b.ask = first.ask || null;
    }
    b.status = res.status === 'pending' ? 'pending' : 'synced';
  }

  // A question the sheet is waiting on (from Claude-read entries) shows up as a bubble with buttons.
  function adoptServerPending(list) {
    list.forEach(function (p) {
      var b = bubble(p.id);
      if (b) { if (!b.void) { b.ask = p.ask; b.status = 'pending'; } }
      else thread.push({ kind: 'sys', id: p.id, ts: p.ts, line: p.raw, warnings: [], ask: p.ask, status: 'pending' });
    });
  }

  // ---------- rendering ----------
  function render() {
    renderThread(); renderState(); renderClients(); setPill();
    var lk = locked();
    $('lockBanner').hidden = !lk;
    $('oldBanner').hidden = !backendOld;
    $('entry').disabled = lk; $('sendBtn').disabled = lk;
  }

  function renderThread() {
    var el = $('thread'), html = [];
    var today = dayKey(), show = viewDay || today;
    var nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80, keepTop = el.scrollTop;
    var days = [];
    thread.forEach(function (b) { var k = dayKey(b.ts); if (days.indexOf(k) < 0) days.push(k); });
    var older = days.filter(function (k) { return dayTs(k) < dayTs(show); });
    var prev = older.length ? older[older.length - 1] : null;
    var nav = '<div class="daynav">';
    if (prev) nav += '<button type="button" class="chip" data-day="' + prev + '">‹ ' + esc(dayOf(firstTs(prev))) + '</button>';
    nav += '<span class="dayname">' + (show === today ? 'Today' : esc(dayOf(firstTs(show)))) + '</span>';
    if (show !== today) nav += '<button type="button" class="chip" data-day="' + today + '">Today ›</button>';
    html.push(nav + '</div>');
    var list = thread.filter(function (b) { return dayKey(b.ts) === show || (b.kind === 'sys' && b.ask && !b.void); });
    if (!list.length) html.push('<div class="empty">' + (show === today ? 'Nothing yet today. Type an entry the way you\'d text it.<br>Example: <b>cs 100 hf2 to haystack $678.90</b>' : 'Nothing logged that day.') + '</div>');
    list.forEach(function (b) {
      if (b.kind === 'me') {
        html.push('<div class="me' + (b.void ? ' void' : '') + '">' + esc(b.text) + '<span class="t">' + hhmm(b.ts) + '</span></div>');
        return;
      }
      var h = '<div class="sys' + (b.void ? ' void' : '') + '">';
      if (b.readAs) h += '<div class="readas">Read as: ' + esc(b.readAs) + '</div>';
      if (b.line) h += '<div class="line">' + esc(b.line).replace(/\n/g, '<br>') + '</div>';
      if (b.status === 'reading') h += '<div class="status">Reading…</div>';
      if (b.status === 'waiting') h += '<div class="status">Saved. I\'ll read this when you have signal.</div>';
      (b.warnings || []).forEach(function (w) { h += '<div class="warn' + (/^⚠/.test(w) ? ' hot' : '') + '">' + esc(w) + '</div>'; });
      if (b.ask && !b.void) {
        h += '<div class="ask"><div class="q">' + esc(b.ask.question) + '</div><div class="opts">';
        b.ask.options.forEach(function (o) {
          h += '<button type="button" data-ans="' + esc(b.id) + '" data-field="' + esc(b.ask.field) + '" data-val="' + esc(o.value) + '">' + esc(o.label) + '</button>';
        });
        h += '</div></div>';
      }
      if (b.chips && b.chips.length && !b.void) {
        h += '<div class="chips">' + b.chips.map(function (c) {
          return c.open ? '<button type="button" class="chip go" data-openname="' + esc(c.open) + '">' + esc(c.label) + ' ›</button>'
            : '<button type="button" class="chip" data-fill="' + esc(c.fill) + '">+ ' + esc(c.label) + '</button>'; }).join('') + '</div>';
      }
      if (!b.void && !b.ask && !b.note && b.status !== 'reading') {
        var st = b.status === 'synced' ? '<span class="status ok">✓ in sheet</span>' :
                 b.status === 'error' ? '<span class="status">Not saved</span>' : '<span class="status">Saved on phone</span>';
        h += '<div class="acts">' + st + '<button type="button" class="fix" data-fix="' + esc(b.id) + '">✎ Fix</button></div>';
      }
      if (b.void) h += '<div class="status">Removed</div>';
      html.push(h + '</div>');
    });
    el.innerHTML = html.join('');
    // Only jump to the newest entry after you send or answer something, or if you were already at the bottom.
    if (stickBottom || nearBottom) el.scrollTop = el.scrollHeight; else el.scrollTop = keepTop;
    stickBottom = false;
  }
  function dayTs(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).getTime(); }
  function firstTs(k) { for (var i = 0; i < thread.length; i++) if (dayKey(thread[i].ts) === k) return thread[i].ts; return dayTs(k); }

  function fuelTag(fuelId) {
    var f = (state.fuels || {})[fuelId];
    return f ? '<span class="fuel ' + esc(f.cls) + '">' + esc(f.code) + '</span>' : '<span class="fuel">—</span>';
  }

  function renderState() {
    var w = state.wagon || { tanks: {}, hoses: {} }, h = [];
    var unit = (state.vehicles || []).filter(function (v) { return v.id === w.vehicleId; })[0];
    function hoseBox(k) {
      return '<button type="button" class="hose" data-pump="' + k + '" aria-label="' + k + ' pump clock"><div class="hname">' + k + ' ⏱</div>' + (w.hoses[k] ? fuelTag(w.hoses[k]) : '<span class="fuel">—</span>') +
        '<div class="hgal">' + GB.hoseVol(state, k) + ' gal</div></button>';
    }
    h.push('<div class="card wagon"><h3>Unit ' + esc(unit && unit.unit || '') + ' · cab → rear</h3><div class="rig">' + hoseBox('DS') + '<div class="tanks">');
    var keys = Object.keys(w.tanks).sort();
    if (!keys.length) h.push('<div class="empty">Connect to your sheet to load the wagon.</div>');
    keys.forEach(function (k) {
      var t = w.tanks[k], f = (state.fuels || {})[t.fuelId] || {}, pct = t.cap ? Math.max(0, Math.min(100, t.gal / t.cap * 100)) : 0;
      h.push('<div class="tank"><div class="trow"><b>' + esc(k) + '</b>' + fuelTag(t.fuelId) +
        '<span class="tgal">' + (Math.round(t.gal * 10) / 10).toFixed(1) + '<small>/' + (t.cap || '?') + '</small></span></div>' +
        '<div class="bar"><i class="' + esc(f.cls || '') + '" style="width:' + pct.toFixed(0) + '%"></i></div></div>');
    });
    h.push('</div>' + hoseBox('CS') + '</div></div>');
    // prices, all tiers
    var tiers = state.tiers || [0, 100, 400.001];
    var lab = tiers.map(function (t, i) {
      var lo = Math.round(t), hi = tiers[i + 1] != null ? Math.round(tiers[i + 1]) : null;
      return i === 0 ? '&lt;' + hi : hi == null ? '&gt;' + lo : lo + '–' + hi;
    });
    h.push('<div class="card prices"><table><thead><tr><th></th>' + lab.map(function (l) { return '<th>' + l + '</th>'; }).join('') + '</tr></thead><tbody>');
    (state.products || []).forEach(function (p) {
      var pr = (state.prices || {})[p.id] || [], f = (state.fuels || {})[p.fuelId] || {};
      h.push('<tr><td><span class="fuel ' + esc(f.cls || '') + '">' + esc(p.code) + '</span></td>' +
        tiers.map(function (t, i) { return '<td>' + (pr[i] != null ? Number(pr[i]).toFixed(3) : '—') + '</td>'; }).join('') + '</tr>');
    });
    h.push('</tbody></table></div>');
    var mt = (state.milesToday || {})[w.vehicleId];
    h.push('<div class="today">' + (state.clockedIn ? 'Clocked in' : 'Clocked out') + ' · ' + (mt ? mt.count : 0) + ' mileage reading' + ((mt ? mt.count : 0) === 1 ? '' : 's') +
      ' · Synced ' + (lastSync ? hhmm(lastSync) : 'never') + '</div>');
    h.push('<div class="fuelbtns"><button type="button" class="daylogbtn" data-daylog="1">Stock Control</button><button type="button" class="daylogbtn" data-bol="1">BOL</button>' +
      (state.sheetUrl ? '<a class="daylogbtn" href="' + esc(state.sheetUrl) + '" target="_blank" rel="noopener">Work Log</a>' : '') +
      '<button type="button" class="daylogbtn" id="pumpBtn" data-pump="1">' + pumpLabel() + '</button></div>');
    $('stateBody').innerHTML = h.join('');
    if (!$('dayLog').hidden) renderDayLog();
  }


  // ---------- calculator ----------
  // Opens over the Terminal from the Calc button. The line stays until AC, even if you close it.
  var calcOpen = false, calcToks = LS.get('calcToks', []), calcRes = null;
  var CALC_KEYS = [
    ['AC', 'exit', '@', 'enter'],
    ['E10', 'PUC', 'HF2', 'HF1'],
    ['UNL', 'B5', 'OR', '÷'],
    ['7', '8', '9', '×'],
    ['4', '5', '6', '−'],
    ['1', '2', '3', '+'],
    ['0', '.', '⌫', '=']
  ];
  function calcProduct(codeTxt) { return (state.products || []).filter(function (p) { return p.code === codeTxt; })[0]; }
  function renderCalcKeys() {
    $('calcKeys').innerHTML = CALC_KEYS.map(function (row) {
      return row.map(function (k) {
        if (!k) return '<span></span>';
        var p = calcProduct(k), f = p && (state.fuels || {})[p.fuelId] || {};
        if (k === 'exit') return '<button type="button" class="k exit" id="calcClose" aria-label="Close calculator">exit</button>';
        var cls = k === '@' ? 'k op at' : k === 'AC' ? 'k ac' : k === 'enter' ? 'k enter' : k === '=' ? 'k eq' : GBCalc.OPS[k] ? 'k op' : k === '⌫' ? 'k bs' :
          /^[\d.]$/.test(k) ? 'k num' : 'k fuel ' + (f.cls || '');
        return '<button type="button" class="' + cls + '" data-ck="' + esc(k) + '">' + esc(k) + '</button>';
      }).join('');
    }).join('');
  }
  function renderCalc() {
    var expr = GBCalc.display(calcToks, state);
    $('calcExpr').innerHTML = esc(expr || '0') + (calcRes && !calcRes.error ? ' <b>= ' + esc(calcRes.text) + '</b>' : '');
    $('calcTrans').textContent = GBCalc.translate(calcToks, state, { divTie: 'more' });
    $('calcTrans').scrollLeft = $('calcTrans').scrollWidth;
    $('calcMsg').textContent = calcRes ? (calcRes.error || calcRes.tieNote || '') : '';
    $('calcMsg').className = 'cmsg' + (calcRes && calcRes.error ? ' err' : '');
    LS.set('calcToks', calcToks);
    var d = $('calcExpr'), n = d.textContent.length;
    d.style.fontSize = n > 30 ? '20px' : n > 22 ? '25px' : n > 16 ? '30px' : '';   // shrink to keep the whole line in view
    d.scrollLeft = d.scrollWidth;
  }
  function calcKey(k) {
    var last = calcToks[calcToks.length - 1], done = calcRes && !calcRes.error;
    if (k === 'AC') { calcToks = []; calcRes = null; }
    else if (k === 'enter') {
      if (!calcRes) calcRes = GBCalc.evaluate(calcToks, state, { divTie: 'more' });
      if (calcRes.error) { renderCalc(); return; }
      var line = GBCalc.command(calcRes, state);
      closeCalc(); fill(line + (/^SALE /.test(line) ? ' to ' : ''));
      return;
    }
    else if (k === '=') { if (calcToks.length) calcRes = GBCalc.evaluate(calcToks, state, { divTie: 'more' }); }
    else if (k === '⌫') {
      if (calcRes) calcRes = null;
      else if (last && last.t === 'num' && last.s.length > 1) last.s = last.s.slice(0, -1);
      else calcToks.pop();
    }
    else if (/^[\d.]$/.test(k)) {
      if (done) { calcToks = []; calcRes = null; last = null; }
      calcRes = null;
      if (last && last.t === 'num') { if (k !== '.' || last.s.indexOf('.') < 0) last.s += k; }
      else calcToks.push({ t: 'num', s: k === '.' ? '0.' : k });
    }
    else if (k === '@') {
      if (done) return;
      calcRes = null;
      if (last && last.t !== 'op' && last.t !== 'at') calcToks.push({ t: 'at', s: '@' });
    }
    else if (GBCalc.OPS[k]) {
      if (done) { calcToks = [{ t: 'num', s: calcRes.text.replace(/,/g, '') }]; last = calcToks[0]; }
      calcRes = null;
      if (last && last.t === 'op') last.s = k;
      else if (last || k === '−') calcToks.push({ t: 'op', s: k });
    }
    else {
      var p = calcProduct(k); if (!p) return;
      if (done) { calcToks = []; last = null; }
      calcRes = null;
      if (last && last.t === 'fuel') last.id = p.id; else calcToks.push({ t: 'fuel', id: p.id, s: k });
    }
    renderCalc();
  }
  function openCalc() {
    calcOpen = true; $('calc').hidden = false;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    renderCalcKeys(); renderCalc();
  }
  function closeCalc() { calcOpen = false; $('calc').hidden = true; }


  // ---------- pump clock ----------
  // Opens from the Fuel page: the Pump Clock button, or a hose (which picks that pump). CS and DS each keep their
  // own count, target and rate, on this phone only. One runs at a time, and it keeps counting with the clock closed.
  var pump = LS.get('pump', null) || { sel: 'CS', rates: { CS: GBPump.RATES.CS, DS: GBPump.RATES.DS }, clocks: { CS: GBPump.fresh(), DS: GBPump.fresh() } };
  var pumpTyping = 0, pumpUndo = null, pumpNote = '', pumpFrame = 0, pumpTimer = 0, alarmTimer = 0, audio = null, wake = null;
  function pumpSave() { LS.set('pump', pump); }
  function pc() { return pump.clocks[pump.sel]; }
  function pumpGal() { return GBPump.gallons(pc(), pump.rates[pump.sel], Date.now()); }
  function pumpOn() { return pc().startedAt != null; }
  function pumpLabel() { return pumpOn() ? esc(pump.sel) + ' ' + pumpGal().toFixed(1) : 'Pump Clock'; }
  function decimal(el) { var s = el.value.trim().replace(',', '.'); return /^(\d+\.?\d*|\.\d+)$/.test(s) ? parseFloat(s) : NaN; }

  // Sound: phones only allow it after a tap, so every tap on the clock (and Go) makes sure it's on.
  function audioOn() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state !== 'running') audio.resume().then(renderPump, function () {});
    } catch (e) {}
  }
  function tone(at, len) {
    if (!audio || audio.state !== 'running') return;
    var o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
    o.type = 'square'; o.frequency.value = 2700;                 // high and harsh, to cut through a low pump
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.9, t + 0.01);
    g.gain.setValueAtTime(0.9, t + len - 0.02); g.gain.linearRampToValueAtTime(0, t + len);
    o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + len);
  }
  function buzz(p) { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) {} }
  function warnBeep() { tone(0, 0.12); tone(0.22, 0.12); buzz([120, 100, 120]); }
  function alarmBeep() { tone(0, 0.45); buzz(450); }
  function alarmStart() {
    if (alarmTimer) return;
    alarmBeep(); alarmTimer = setInterval(alarmBeep, 600);
    $('pump').classList.add('alarm');
  }
  function alarmStop() { if (alarmTimer) { clearInterval(alarmTimer); buzz(0); } alarmTimer = 0; $('pump').classList.remove('alarm'); }

  // Screen stays awake while the clock is open.
  function pumpWake() {
    var want = !$('pump').hidden && !document.hidden;
    if (want && !wake && navigator.wakeLock) {
      wake = 'asking';
      navigator.wakeLock.request('screen').then(function (l) {
        wake = l; l.addEventListener('release', function () { if (wake === l) wake = null; });
        pumpWake();
      }, function () { wake = null; });
    } else if (!want && wake && wake.release) wake.release();
  }

  // Checks the marks. Runs whenever a pump is on, even with the clock closed.
  function pumpTick() {
    if (!pumpOn()) { clearInterval(pumpTimer); pumpTimer = 0; return; }
    // A target typed digit by digit passes through small numbers (1, 15, 150): nothing sounds until it's done.
    var typing = document.activeElement === $('pumpTarget') && pumpTyping;
    var d = typing ? null : GBPump.due(pc(), pump.rates[pump.sel], Date.now());
    if (d) pumpSave();
    if (d === 'warn') warnBeep();
    if (d === 'alarm') { if ($('pump').hidden) openPump(); alarmStart(); }
    if (pumpGal() >= GBPump.MAX) { pumpStop(); return; }
    if (d) renderPump();
    var b = $('pumpBtn'); if (b) b.textContent = pumpLabel();
  }
  function pumpRun() { if (!pumpTimer) pumpTimer = setInterval(pumpTick, 100); }
  function pumpStop() { GBPump.stop(pc(), Date.now()); alarmStop(); pumpSave(); renderPump(); renderState(); }
  function pumpGoStop() {
    if (pumpOn()) return pumpStop();
    pumpUndo = null; pumpNote = ''; $('pumpRead').value = '';
    GBPump.go(pc(), pump.rates[pump.sel], Date.now()); pumpSave(); pumpRun(); renderPump(); renderState();
  }
  function pumpReset() {
    if (alarmTimer) { alarmStop(); renderPump(); return; }       // the button reads Silence while the alarm sounds
    if (pumpOn()) return;
    var c = pc();
    if (c.ms) { pumpUndo = { sel: pump.sel, ms: c.ms }; c.ms = 0; }
    else if (pumpUndo && pumpUndo.sel === pump.sel) { c.ms = pumpUndo.ms; pumpUndo = null; }
    pumpNote = ''; $('pumpRead').value = ''; pumpSave(); renderPump();
  }
  function pumpSelect(k) {
    if (!pump.clocks[k] || k === pump.sel) return;
    if (pumpOn()) { pumpNote = pump.sel + ' is still running. Stop it to switch to ' + k + '.'; renderPump(); return; }
    pump.sel = k; pumpNote = ''; pumpUndo = null; $('pumpRead').value = ''; pumpSave(); fillPump(); renderPump();
  }
  function fillPump() { $('pumpTarget').value = pc().target != null ? pc().target : ''; $('pumpRate').value = pump.rates[pump.sel]; }
  function openPump(k) {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    pumpNote = '';
    if ($('pump').hidden) fillPump();
    $('pump').hidden = false;
    if (k) pumpSelect(k);
    pumpWake(); renderPump();
  }
  function closePump() { alarmStop(); $('pump').hidden = true; cancelAnimationFrame(pumpFrame); pumpWake(); renderState(); }

  $('pumpTicks').innerHTML = Array.apply(null, Array(60)).map(function (_, i) {
    return '<line x1="100" y1="37" x2="100" y2="' + (i % 5 ? 42 : 48) + '"' + (i % 5 ? '' : ' class="five"') + ' transform="rotate(' + i * 6 + ' 100 122)"/>'; }).join('') +
    [60, 30].map(function (n, i) { var a = i * Math.PI; return '<text x="' + (100 + 66 * Math.sin(a)) + '" y="' + (127 - 66 * Math.cos(a)) + '">' + n + '</text>'; }).join('');
  $('pumpMeter').innerHTML = [0, 1, 2, 3, 4].map(function (i) {
    return (i === 4 ? '<i class="dot"></i>' : '') + '<span class="wheel' + (i === 4 ? ' tenth' : '') + '"><span class="strip">' + '01234567890'.split('').map(function (n) { return '<b>' + n + '</b>'; }).join('') + '</span></span>'; }).join('');
  var strips = $('pumpMeter').querySelectorAll('.strip');

  function drawPump() {                                          // the parts that move
    cancelAnimationFrame(pumpFrame);
    if ($('pump').hidden) return;
    var c = pc(), g = pumpGal(), ms = GBPump.elapsed(c, Date.now());
    GBPump.wheels(g, pumpOn()).forEach(function (p, i) { strips[i].style.transform = 'translateY(' + (-p / 11 * 100) + '%)'; });
    $('pumpHand').setAttribute('transform', 'rotate(' + (ms / 1000 % 60 * 6) + ' 100 122)');
    $('pumpTime').textContent = GBPump.clock(ms);
    var m = pumpNote;
    if (alarmTimer) m = 'TARGET REACHED: ' + c.target + ' gal';
    else if (!m && pumpOn() && c.target != null && (!audio || audio.state !== 'running')) m = 'Tap the screen to turn the beep back on.';
    else if (!m && c.target != null) m = g < c.target ? (c.target - g).toFixed(1) + ' gal to go' : (g - c.target).toFixed(1) + ' gal past target';
    m = m || 'Estimate. Bill from the truck meter.';
    if ($('pumpMsg').textContent !== m) $('pumpMsg').textContent = m;
    if (pumpOn()) pumpFrame = requestAnimationFrame(drawPump);
  }
  function renderPump() {
    if ($('pump').hidden) return;
    var on = pumpOn(), c = pc(), rate = pump.rates[pump.sel], hoses = (state.wagon || {}).hoses || {};
    document.querySelectorAll('[data-pumpsel]').forEach(function (b) {
      var k = b.dataset.pumpsel;
      b.classList.toggle('on', k === pump.sel);
      b.innerHTML = '<b>' + k + '</b> ' + (hoses[k] ? fuelTag(hoses[k]) : '') + '<small>' + pump.rates[k] + ' gpm</small>';
    });
    $('pumpGo').textContent = on ? 'STOP' : 'GO'; $('pumpGo').classList.toggle('halt', on);
    $('pumpRateLab').textContent = pump.sel + ' rate, gpm'; $('pumpRate').disabled = on;
    $('pumpReadWrap').hidden = on || !c.ms;
    var undo = !on && !c.ms && pumpUndo && pumpUndo.sel === pump.sel;
    $('pumpReset').textContent = alarmTimer ? 'Silence' : undo ? 'Undo reset' : 'Reset';
    $('pumpReset').disabled = !alarmTimer && !undo && (on || !c.ms);
    var fixed = !on && GBPump.rateFrom(decimal($('pumpRead')), c.ms);
    $('pumpFix').hidden = !fixed || fixed === rate;
    if (fixed) { $('pumpFix').textContent = 'Set ' + pump.sel + ' to ' + fixed + ' gpm (was ' + rate + ')'; $('pumpFix').dataset.rate = fixed; }
    $('pumpMeter').setAttribute('aria-label', GBPump.text(pumpGal()) + ' gallons');
    drawPump();
  }
  function setRate(r) { pump.rates[pump.sel] = r; pumpSave(); $('pumpRate').value = r; renderPump(); }

  $('pumpTarget').addEventListener('input', function () {
    var v = decimal($('pumpTarget'));
    alarmStop(); GBPump.setTarget(pc(), v); pumpSave(); renderPump();
    clearTimeout(pumpTyping); pumpTyping = setTimeout(function () { pumpTyping = 0; }, 1500);
  });
  $('pumpRate').addEventListener('change', function () { var r = GBPump.validRate(decimal($('pumpRate'))); setRate(r || pump.rates[pump.sel]); });
  $('pumpRead').addEventListener('input', renderPump);
  $('pump').addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); e.target.blur(); } });
  $('pump').addEventListener('click', audioOn);
  document.addEventListener('visibilitychange', function () { pumpWake(); if (!document.hidden) { pumpTick(); renderPump(); } });

  // ---------- BOL ----------
  function openBol() {
    var L = GBBol.lines(state, new Date()), b = state.bol || {};
    var h = '<div class="dlhead"><h2>BOL · ' + esc(GBBol.dateLine(new Date())) + '</h2><button type="button" id="bolClose" class="x" aria-label="Close">✕</button></div>';
    if (!b.company) h += '<p class="dlnote">⚠ The sheet\'s BOL tab is empty (company, address, driver). Update the backend, or fill in that tab.</p>';
    h += '<div class="card bolprev"><div class="bco">' + esc(L.company) + '</div><div class="brow"><div>' + L.info.map(esc).join('<br>') + '</div><div class="br">' +
      L.right.map(esc).join('<br>') + '</div></div>' + L.tanks.map(function (t) {
        return '<div class="bt"><b>' + esc(t.label) + '</b><span>' + (esc(t.ship) || '<i>no fuel set</i>') + '</span></div>'; }).join('') +
      '<div class="bsp">' + esc(L.spill) + '</div></div>';
    h += '<div class="fuelbtns"><button type="button" class="daylogbtn" id="bolPdf">Download PDF</button>' +
      (navigator.share ? '<button type="button" class="daylogbtn" id="bolShare">Share / Print</button>' : '') + '</div>';
    h += '<p class="dlnote">Each tank gets the shipping description for the fuel it\'s set up for, even when empty. Change a tank\'s fuel with <code>set t2 to 0 unl</code>.</p>';
    $('bolBody').innerHTML = h; $('bol').hidden = false;
  }
  function bolPdf(share) {
    var name = 'BOL ' + new Date().toISOString().slice(0, 10) + '.pdf';
    GBBol.pdf(state, new Date()).then(function (bytes) {
      var blob = new Blob([bytes], { type: 'application/pdf' });
      if (share && navigator.canShare) {
        var file = new File([blob], name, { type: 'application/pdf' });
        if (navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: name }).catch(function () {});
      }
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    }).catch(function () { alertLine('Couldn\'t build the BOL. Open the app once with signal so it can save the BOL fonts.'); });
  }

  // ---------- day log ----------
  // The company's sheet: fuel before loading, each load, total to account for, what's left, billed,
  // total accounted for, and over / short (0 = every gallon accounted for). Figured by the sheet
  // from the log; entries still waiting to sync aren't in it yet.
  var dayLogDay = null;
  function dayLabel(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); }
  function openDayLog(day) {
    var logs = (base && base.dayLogs) || [];
    dayLogDay = day || (logs.length ? logs[logs.length - 1].day : null);
    $('dayLog').hidden = false;
    renderDayLog();
  }
  function closeDayLog() { $('dayLog').hidden = true; }
  function renderDayLog() {
    var logs = (base && base.dayLogs) || [], i = -1;
    logs.forEach(function (d, k) { if (d.day === dayLogDay) i = k; });
    var d = logs[i], nav = '';
    if (i > 0) nav += '<button type="button" class="chip" data-daylog="' + esc(logs[i - 1].day) + '">‹ ' + esc(dayLabel(logs[i - 1].day)) + '</button>';
    if (i >= 0 && i < logs.length - 1) nav += '<button type="button" class="chip" data-daylog="' + esc(logs[i + 1].day) + '">' + esc(dayLabel(logs[i + 1].day)) + ' ›</button>';
    var h = '<div class="dlhead"><h2>Stock Control' + (d ? ' · ' + esc(dayLabel(d.day)) : '') + '</h2><button type="button" id="dayLogClose" class="x" aria-label="Close">✕</button></div>';
    if (nav) h += '<div class="daynav">' + nav + '</div>';
    if (!d) { $('dayLogBody').innerHTML = h + '<div class="empty">Connect to your sheet to see stock control.</div>'; return; }
    var F = d.fuels;
    function cell(v, blankZero) { if (v == null || (blankZero && !v)) return ''; return String(Math.round(v * 10) / 10); }
    function row(label, o, cls, blankZero) {
      return '<tr class="' + (cls || '') + '"><th>' + label + '</th>' + F.map(function (f) { return '<td>' + cell((o || {})[f], blankZero) + '</td>'; }).join('') + '</tr>';
    }
    var t = '<table class="dl"><thead><tr><th></th>' + F.map(function (f) { return '<th>' + esc(f) + '</th>'; }).join('') + '</tr></thead><tbody>';
    t += row('before loading', d.before, '', true);
    var nl = Math.max(3, d.loads.length), names = ['1st', '2nd', '3rd'];
    for (var k = 0; k < nl; k++) t += row((names[k] || (k + 1) + 'th') + ' load', d.loads[k], '', true);
    t += row('total to account for', d.toAccount, 'calc');
    t += row('retained after all', d.retained, '', true);
    t += row('total billed', d.billed, '', true);
    t += row('total accounted for', d.accounted, 'calc');
    t += '<tr class="os"><th>over / short</th>' + F.map(function (f) {
      var v = (d.overShort || {})[f] || 0;
      return '<td class="' + (Math.abs(v) >= 0.05 ? 'off' : 'ok') + '">' + (v > 0 ? '+' : '') + cell(v) + '</td>'; }).join('') + '</tr>';
    t += '</tbody></table>';
    t += '<table class="dl miles"><tbody><tr><th>mileage end</th><td>' + (d.milesEnd != null ? esc(d.milesEnd) : '') + '</td></tr>' +
      '<tr><th>mileage start</th><td>' + (d.milesStart != null ? esc(d.milesStart) : '') + '</td></tr></tbody></table>';
    var off = F.filter(function (f) { return Math.abs((d.overShort || {})[f] || 0) >= 0.05; });
    t += '<p class="dlnote">' + (off.length ? 'Not accounted for: ' + off.map(function (f) { return f + ' ' + (d.overShort[f] > 0 ? '+' : '') + cell(d.overShort[f]) + ' gal'; }).join(', ') +
      '. This comes from a "set tN to" reading that didn\'t match the log, or a hose cycle between tanks of different fuels.' : 'Every gallon is accounted for.') +
      (queue.entries.length ? ' ' + queue.entries.length + (queue.entries.length === 1 ? ' entry hasn\'t' : ' entries haven\'t') + ' synced yet and isn\'t counted.' : '') +
      ' As of ' + (lastSync ? hhmm(lastSync) : 'never') + '.</p>';
    $('dayLogBody').innerHTML = h + t;
  }

  // ---------- itinerary + clients ----------
  var openClient = null, openStop = null, listOpen = false, delArm = null;

  function clientOf(stop) {
    return (stop.clientId && GB.clientById(state, stop.clientId)) || GB.clientByName(state, stop.name) || null;
  }
  function defaultNeeds(c) {
    var needs = {};
    if (!c) return needs;
    (state.ctanks || []).filter(function (t) { return t.clientId === c.id; }).forEach(function (t) {
      var p = GB.productById(state, t.productId), f = p && p.fuelId;
      if (f) needs[f] = (needs[f] || 0) + (Number(t.lastGal) || 0);
    });
    return needs;
  }
  function onItin(c) { return itin.stops.some(function (s) { return clientOf(s) === c; }); }
  function addStop(c, name) {
    if (c && onItin(c)) return;
    itin.stops.push({ id: 'S' + Date.now().toString(36), clientId: c ? c.id : null, name: c ? c.name : name, needs: defaultNeeds(c), added: new Date().toISOString() });
    if (!itin.manual) autoOrder(); save(); renderClients();
  }
  function stopLoc(s) {
    var c = clientOf(s);
    return c && c.lat != null ? { lat: c.lat, lng: c.lng } : {};
  }
  function autoOrder() {
    var withLoc = itin.stops.map(function (s) { var l = stopLoc(s); return { s: s, lat: l.lat, lng: l.lng }; });
    itin.stops = GBRoute.order(withLoc).map(function (x) { return x.s; });
    itin.manual = false;
  }
  // A completed sale takes its client off the itinerary. Stops with no sale carry over to the next day.
  function stopDone(clientId, clientName, saleTs) {
    var before = itin.stops.length;
    itin.stops = itin.stops.filter(function (s) {
      if (saleTs && s.added && new Date(saleTs) < new Date(s.added)) return true;   // sale was before the stop was added
      var c = clientOf(s);
      if (clientId && (s.clientId === clientId || (c && c.id === clientId))) return false;
      if (clientName && GB.norm(s.name) === GB.norm(clientName)) return false;
      return true;
    });
    if (itin.stops.length !== before) LS.set('itin', itin);
  }
  function needsText(needs) {
    var parts = Object.keys(needs || {}).filter(function (f) { return needs[f] > 0; })
      .map(function (f) { return GB.fuelCode(state, f) + ' ' + Math.round(needs[f]); });
    return parts.length ? parts.join(' · ') : 'gal?';
  }

  function renderClients() {
    if (openClient) {
      var oc = GB.clientById(state, openClient);
      if (oc) { $('itinWrap').hidden = true; $('clientCard').hidden = false; $('clientCard').innerHTML = clientCard(oc); return; }
      openClient = null;
    }
    $('itinWrap').hidden = false; $('clientCard').hidden = true;
    // itinerary
    var h = [];
    if (!itin.stops.length) h.push('<div class="empty small">No stops yet. Tap a client below, or type a name in the box.</div>');
    itin.stops.forEach(function (s, i) {
      var c = clientOf(s), city = c ? GB.cityOf(c.address) : '';
      var noPin = !(c && c.lat != null);
      h.push('<div class="stop" data-idx="' + i + '"><span class="handle" data-handle="' + i + '">≡</span>' +
        '<button type="button" class="sname" data-stopcard="' + esc(s.id) + '"><b>' + esc(s.name) + '</b><span class="sub">' + esc(city || (c ? 'No city yet' : 'New')) +
        (noPin ? ' · no pin' : '') + '</span></button>' +
        '<button type="button" class="needs" data-needs="' + esc(s.id) + '">' + esc(needsText(s.needs)) + '</button>' +
        '<button type="button" class="x" data-unstop="' + esc(s.id) + '" aria-label="Remove">×</button></div>');
      if (openStop === s.id) {
        var fuels = Object.keys(state.fuels || {});
        h.push('<div class="neededit">' + fuels.map(function (f) {
          return '<label>' + esc(GB.fuelCode(state, f)) + '<input type="number" inputmode="decimal" min="0" data-need="' + esc(s.id) + '" data-fuel="' + esc(f) + '" value="' + (s.needs[f] ? Math.round(s.needs[f]) : '') + '" placeholder="0"></label>';
        }).join('') + '</div>');
      }
    });
    // totals against what's on board
    var tot = {};
    itin.stops.forEach(function (s) { Object.keys(s.needs || {}).forEach(function (f) { tot[f] = (tot[f] || 0) + (Number(s.needs[f]) || 0); }); });
    var onboard = {};
    var tanks = (state.wagon || {}).tanks || {};
    Object.keys(tanks).forEach(function (k) { var t = tanks[k]; if (t.fuelId) onboard[t.fuelId] = (onboard[t.fuelId] || 0) + t.gal; });
    var totH = Object.keys(tot).filter(function (f) { return tot[f] > 0; }).map(function (f) {
      var short = tot[f] > (onboard[f] || 0);
      return '<span class="' + (short ? 'short' : '') + '">' + esc(GB.fuelCode(state, f)) + ' ' + Math.round(tot[f]) + ' / ' + Math.round(onboard[f] || 0) + '</span>';
    });
    $('itinTotals').innerHTML = totH.length ? 'Need / on board: ' + totH.join(' ') : '';
    $('reorder').hidden = !itin.manual || itin.stops.length < 2;
    $('itinList').innerHTML = h.join('');

    // client list (alphabetical for now)
    var q = GB.norm($('clientSearch').value);
    var all = (state.clients || []).slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    var list = all.filter(function (c) { return !q || GB.norm(c.name).indexOf(q) >= 0; });
    $('listToggle').textContent = (listOpen || q ? '▾' : '▸') + ' All clients (' + all.length + ')';
    if (!(listOpen || q)) { $('clientList').innerHTML = ''; return; }
    var lh = list.map(function (c) {
      var miss = GB.chipsForClient(state, c.id).length, inIt = onItin(c);
      return '<div class="client"><button type="button" class="nm" data-addstop="' + esc(c.id) + '">' + esc(c.name) +
        '<span class="sub">' + esc(GB.cityOf(c.address) || c.address || 'No address yet') + (miss ? ' · ' + miss + ' missing' : '') + (inIt ? ' · on itinerary' : '') + '</span></button>' +
        '<button type="button" class="open" data-client="' + esc(c.id) + '">›</button></div>';
    });
    if (q && !list.some(function (c) { return GB.norm(c.name) === q; }))
      lh.push('<button type="button" class="newstop" data-newstop="1">+ Add "' + esc($('clientSearch').value.trim()) + '" as a new stop</button>');
    if (!lh.length) lh.push('<div class="empty small">No clients yet. They\'re added as you deliver.</div>');
    $('clientList').innerHTML = lh.join('');
  }

  // Fill-up dates: "21 Dec." this year, "21 Dec. 25" an earlier year, weekday added for this week and last week.
  var WD = ['Sun.', 'Mon.', 'Tues.', 'Wed.', 'Thurs.', 'Fri.', 'Sat.'];
  var MO = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
  function fillDate(ts, now) {
    var d = new Date(ts), n = now ? new Date(now) : new Date();
    var mon = new Date(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7) - 7);   // Monday of last week
    var out = d.getDate() + ' ' + MO[d.getMonth()];
    if (d.getFullYear() !== n.getFullYear()) out += ' ' + String(d.getFullYear()).slice(-2);
    if (d >= mon) out = WD[d.getDay()] + ' ' + out;
    return out;
  }
  function fillHistory(c) {
    var days = {}, order = [];
    (c.fills || []).slice().sort(function (a, b) { return String(b.ts).localeCompare(String(a.ts)); }).forEach(function (f) {
      var k = dayKey(f.ts);
      if (!days[k]) { days[k] = { ts: f.ts, items: [] }; order.push(k); }
      var p = GB.productById(state, f.productId) || { code: f.productId };
      days[k].items.push('<b>' + esc(p.code) + '</b> ' + esc(String(Math.round(f.gallons * 10) / 10)));
    });
    return order.map(function (k) {
      return '<div class="kv"><span>' + esc(fillDate(days[k].ts)) + '</span><span>' + days[k].items.join(' · ') + '</span></div>';
    }).join('');
  }

  function clientCard(c) {
    var h = '<button type="button" class="back" data-back="1">‹ Itinerary</button><h2 class="cname">' + esc(c.name) + '</h2>';
    var dest = GB.navTarget(c);
    var maps = dest ? 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(dest) : '#';
    var tel = c.phone ? 'tel:' + c.phone.replace(/[^\d+]/g, '') : '#';
    function add(fillText) { return '<button type="button" class="chip" data-fill="' + esc(fillText) + '">+ Add</button>'; }
    h += '<div class="btns"><a href="' + esc(tel) + '" class="' + (c.phone ? '' : 'dis') + '">Call</a><a href="' + esc(maps) + '" target="_blank" rel="noopener" class="' + (dest ? '' : 'dis') + '">Navigate</a></div>';
    h += '<div class="card"><div class="kv"><span>Address</span><span>' + (c.address ? esc(c.address) : add(c.name + ' address: ')) + '</span></div>' +
      '<div class="kv"><span>Phone</span><span>' + (c.phone ? esc(c.phone) : add(c.name + ' phone: ')) + '</span></div>' +
      '<div class="kv"><span>Plus code</span><span>' + (c.plusCode ? esc(c.plusCode) : add(c.name + ' plus code: ')) + '</span></div>' +
      (c.notes ? '<div class="kv"><span>Notes</span><span>' + esc(c.notes) + '</span></div>' : '') + '</div>';
    var tanks = (state.ctanks || []).filter(function (t) { return t.clientId === c.id; });
    h += '<div class="card" style="margin-top:12px"><div class="chead"><h3>Tanks</h3>' + add('add tank ' + c.name + ' ') + '</div>';
    if (!tanks.length) h += '<div class="empty">No tanks yet.</div>';
    tanks.forEach(function (t) {
      var p = GB.productById(state, t.productId) || { code: t.productId };
      h += '<div class="kv"><span><b style="color:var(--text)">' + esc(p.code) + '</b>' + (t.notes ? ' · ' + esc(t.notes) : '') +
        (t.status === 'Keep-fill' ? ' <span class="badge kf">Keep-fill</span>' : '') + '</span><span>' +
        (t.capacity ? esc(t.capacity) + ' gal' : '<button type="button" class="chip" data-fill="' + esc(c.name + ' ' + p.code + ' tank capacity: ') + '">+ Add</button>') + '</span></div>';
    });
    h += '</div>';
    var hist = fillHistory(c);
    h += '<div class="card" style="margin-top:12px"><div class="chead"><h3>History</h3>' + add('SALE | to ' + c.name) + '</div>' + (hist || '<div class="empty">None yet.</div>') + '</div>';
    h += '<button type="button" class="delclient' + (delArm === c.id ? ' armed' : '') + '" data-delclient="' + esc(c.id) + '">' +
      (delArm === c.id ? 'Tap again to delete ' + esc(c.name) : 'Delete client') + '</button>';
    return h;
  }

  // Drag a stop by its ≡ handle to change the order.
  var drag = null;
  function dragStart(e, idx) {
    e.preventDefault();
    drag = { idx: idx, y: e.clientY };
    var row = document.querySelector('.stop[data-idx="' + idx + '"]'); if (row) row.classList.add('dragging');
  }
  function dragMove(e) {
    if (!drag) return;
    var rows = Array.prototype.slice.call(document.querySelectorAll('#itinList .stop'));
    var to = drag.idx;
    rows.forEach(function (r, i) { var b = r.getBoundingClientRect(); if (e.clientY > b.top && e.clientY < b.bottom) to = i; });
    if (to !== drag.idx) {
      var s = itin.stops.splice(drag.idx, 1)[0]; itin.stops.splice(to, 0, s);
      drag.idx = to; itin.manual = true; openStop = null; renderClients();
      var row = document.querySelector('.stop[data-idx="' + to + '"]'); if (row) row.classList.add('dragging');
    }
  }
  function dragEnd() { if (!drag) return; drag = null; save(); renderClients(); }

  // ---------- settings ----------
  function openSettings(msg) {
    $('setUrl').value = cfg.url; $('setPin').value = cfg.pin; $('setMsg').textContent = msg || '';
    if (!$('settings').open) $('settings').showModal();
  }
  function trySettings(url, pin) {
    $('setMsg').textContent = 'Connecting…';
    fetch(url + (url.indexOf('?') < 0 ? '?' : '&') + 'pin=' + encodeURIComponent(pin)).then(function (r) { return r.json(); }).then(function (out) {
      if (out.error === 'bad-pin') { $('setMsg').textContent = 'Connected, but the PIN didn\'t match.'; return; }
      if (!out.state) { $('setMsg').textContent = 'That URL answered, but not like the Greaseboard script.'; return; }
      cfg = { url: url, pin: pin }; LS.set('cfg', cfg);
      base = out.state; LS.set('base', base); noteBackend(out); lastSync = new Date().toISOString(); LS.set('lastSync', lastSync);
      adoptServerPending(base.pending || []);
      derive(); save(); render(); $('settings').close(); flush();
    }).catch(function () { $('setMsg').textContent = 'Couldn\'t reach that URL. Check it, and that you have signal.'; });
  }

  // ---------- events ----------
  var VIEWS = ['state', 'terminal', 'clients'];   // Fuel · Terminal · Itinerary, left to right
  function trackTo(px, animate) {
    var tr = $('track');
    tr.classList.toggle('snap', !!animate);
    tr.style.transform = 'translateX(' + px + 'px)';
  }
  // The keyboard comes up on the Terminal and goes away on Fuel and Itinerary. You can still put it
  // away on the Terminal yourself; it only comes back when you return to the Terminal.
  function show(view, animate, keepKeyboard) {
    var i = Math.max(0, VIEWS.indexOf(view));
    if (!keepKeyboard) {
      if (view === 'terminal' && !$('entry').disabled && !calcOpen) { try { $('entry').focus({ preventScroll: true }); } catch (e) { $('entry').focus(); } }
      else if (document.activeElement && document.activeElement.blur && view !== 'terminal') document.activeElement.blur();
    }
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('on', t.dataset.view === view); });
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('on', v.id === view); });
    trackTo(-i * $('main').clientWidth, animate !== false);
  }
  window.addEventListener('resize', function () { show(current(), false, true); });
  function current() { var v = document.querySelector('.view.on'); return v ? v.id : 'terminal'; }
  // "|" in a chip's text marks where the cursor goes ("SALE | to Sky Service")
  function fill(text) {
    show('terminal'); var i = $('entry'), at = text.indexOf('|');
    if (at >= 0) text = text.replace('|', ''); else at = text.length;
    i.value = text; sizeEntry(); i.focus(); i.setSelectionRange(at, at);
  }
  function pinHere(clientId) {
    var c = GB.clientById(state, clientId); if (!c) return;
    $('entry').value = '';
    if (freshHere()) { show('terminal'); send(c.name + ' pin here'); return; }
    if (!navigator.geolocation) { alertLine('This phone can\'t share its location.'); return; }
    navigator.geolocation.getCurrentPosition(function (p) {
      here = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), acc: p.coords.accuracy, ts: Date.now() };
      LS.set('here', here); show('terminal'); send(c.name + ' pin here');
    }, function () { alertLine('Location is off. Allow location for this app, then try again.'); },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  }
  function alertLine(text) {
    thread.push({ kind: 'sys', id: newId(), ts: new Date().toISOString(), line: '', warnings: [text], status: 'note', void: false, note: true });
    stickBottom = true; save(); show('terminal'); render();
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('button, a');
    if (!t) return;
    if (t.dataset.view) show(t.dataset.view);
    else if (t.dataset.ans) answer(t.dataset.ans, t.dataset.field, t.dataset.val);
    else if (t.dataset.fill) fill(t.dataset.fill);
    else if (t.dataset.fix) fix(t.dataset.fix);
    else if (t.dataset.day) { viewDay = t.dataset.day === dayKey() ? null : t.dataset.day; stickBottom = true; renderThread(); }
    else if (t.dataset.client) { openClient = t.dataset.client; renderClients(); $('clients').scrollTop = 0; }
    else if (t.dataset.stopcard) {
      var st = itin.stops.filter(function (x) { return x.id === t.dataset.stopcard; })[0], sc = st && clientOf(st);
      if (sc) { openClient = sc.id; renderClients(); $('clients').scrollTop = 0; }
      else { openStop = openStop === t.dataset.stopcard ? null : t.dataset.stopcard; renderClients(); }
    }
    else if (t.dataset.back) { openClient = null; renderClients(); }
    else if (t.dataset.addstop) addStop(GB.clientById(state, t.dataset.addstop));
    else if (t.dataset.newstop) { var nm = $('clientSearch').value.trim(); if (nm) { addStop(null, nm.replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); })); $('clientSearch').value = ''; renderClients(); } }
    else if (t.dataset.unstop) { itin.stops = itin.stops.filter(function (x) { return x.id !== t.dataset.unstop; }); save(); renderClients(); }
    else if (t.dataset.needs) { openStop = openStop === t.dataset.needs ? null : t.dataset.needs; renderClients(); }
    else if (t.dataset.pin) pinHere(t.dataset.pin);
    else if (t.dataset.delclient) {
      // two taps, no pop-up: the first arms the button, the second sends "delete client <name>"
      var dcl = GB.clientById(state, t.dataset.delclient);
      if (delArm !== t.dataset.delclient) { delArm = t.dataset.delclient; renderClients(); setTimeout(function () { if (delArm) { delArm = null; renderClients(); } }, 4000); }
      else if (dcl) {
        delArm = null; openClient = null;
        itin.stops = itin.stops.filter(function (x) { return clientOf(x) !== dcl; });
        send('delete client ' + dcl.name); renderClients();
      }
    }
    else if (t.dataset.bol) openBol();
    else if (t.dataset.pump) openPump(t.dataset.pump === '1' ? null : t.dataset.pump);
    else if (t.dataset.pumpsel) pumpSelect(t.dataset.pumpsel);
    else if (t.id === 'pumpGo') pumpGoStop();
    else if (t.id === 'pumpReset') pumpReset();
    else if (t.id === 'pumpTest') { audioOn(); setTimeout(warnBeep, 80); }
    else if (t.id === 'pumpFix') { $('pumpRead').value = ''; setRate(+t.dataset.rate); }
    else if (t.id === 'pumpClose') closePump();
    else if (t.dataset.ck != null) calcKey(t.dataset.ck);
    else if (t.id === 'calcBtn') openCalc();
    else if (t.id === 'calcClose') { closeCalc(); show('terminal', false); }
    else if (t.id === 'bolClose') $('bol').hidden = true;
    else if (t.id === 'bolPdf') bolPdf(false);
    else if (t.id === 'bolShare') bolPdf(true);
    else if (t.dataset.openname) {
      var oc = GB.clientByName(state, t.dataset.openname);
      if (oc) { openClient = oc.id; renderClients(); show('clients'); $('clients').scrollTop = 0; }
    }
    else if (t.dataset.daylog) openDayLog(t.dataset.daylog === '1' ? null : t.dataset.daylog);
    else if (t.id === 'dayLogClose') closeDayLog();
    else if (t.id === 'listToggle') { listOpen = !listOpen; renderClients(); }
    else if (t.id === 'reorder') { autoOrder(); save(); renderClients(); }
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.dataset && t.dataset.need) {
      var st = itin.stops.filter(function (x) { return x.id === t.dataset.need; })[0];
      if (st) { var v = parseFloat(t.value); if (v > 0) st.needs[t.dataset.fuel] = v; else delete st.needs[t.dataset.fuel]; save(); renderClients(); }
    }
  });
  document.addEventListener('pointerdown', function (e) {
    var hd = e.target.closest && e.target.closest('[data-handle]');
    if (hd) dragStart(e, +hd.dataset.handle);
  });
  document.addEventListener('pointermove', dragMove);
  document.addEventListener('pointerup', dragEnd);
  document.addEventListener('pointercancel', dragEnd);

  // Swipe between pages like home screen pages: the page follows your finger, and a short flick
  // or a drag past a quarter of the screen moves to the next one. Mostly-sideways is enough.
  var sw = null;
  $('main').addEventListener('touchstart', function (e) {
    if (e.touches.length !== 1 || drag || e.target.closest('textarea, input, [data-handle], .neededit, dialog')) { sw = null; return; }
    sw = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), dir: null, i: VIEWS.indexOf(current()), w: $('main').clientWidth };
  }, { passive: true });
  $('main').addEventListener('touchmove', function (e) {
    if (!sw || drag) return;
    var dx = e.touches[0].clientX - sw.x, dy = e.touches[0].clientY - sw.y;
    if (!sw.dir) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      sw.dir = Math.abs(dx) > Math.abs(dy) * 0.8 ? 'x' : 'y';
    }
    if (sw.dir !== 'x') return;
    e.preventDefault();
    var edge = (sw.i === 0 && dx > 0) || (sw.i === VIEWS.length - 1 && dx < 0);
    sw.dx = dx;
    trackTo(-sw.i * sw.w + (edge ? dx * 0.3 : dx), false);
  }, { passive: false });
  function swipeEnd() {
    if (!sw) return;
    if (sw.dir === 'x') {
      var dx = sw.dx || 0, v = dx / Math.max(1, Date.now() - sw.t), i = sw.i;
      if ((Math.abs(dx) > sw.w * 0.25 || (Math.abs(v) > 0.3 && Math.abs(dx) > 24))) i += dx < 0 ? 1 : -1;
      show(VIEWS[Math.max(0, Math.min(VIEWS.length - 1, i))], true);
    }
    sw = null;
  }
  $('main').addEventListener('touchend', swipeEnd, { passive: true });
  $('main').addEventListener('touchcancel', swipeEnd, { passive: true });

  // The entry box is a textarea, not a form field, so Android doesn't offer its autofill bar.
  // The keyboard's return key starts a new line; only the orange Send button sends.
  function submitEntry() { var i = $('entry'), v = i.value; i.value = ''; sizeEntry(); sendLines(v); }
  function sizeEntry() { var i = $('entry'); i.style.height = 'auto'; i.style.height = Math.min(Math.max(i.scrollHeight, 48), 150) + 'px'; }
  $('sendBtn').addEventListener('click', submitEntry);
  $('sendBtn').addEventListener('mousedown', function (e) { e.preventDefault(); });   // keep the keyboard up
  $('calc').addEventListener('mousedown', function (e) { if (e.target.closest('button')) e.preventDefault(); });
  $('entry').addEventListener('input', sizeEntry);
  $('entry').addEventListener('focus', refreshHere);
  $('clientSearch').addEventListener('input', function () {
    if (/\n/.test($('clientSearch').value)) { $('clientSearch').value = $('clientSearch').value.replace(/\n/g, ''); searchEnter(); }
    else renderClients();
  });
  $('clientSearch').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); searchEnter(); } });
  function searchEnter() {
    var v = $('clientSearch').value.trim(); if (!v) return;
    var q = GB.norm(v), hits = (state.clients || []).filter(function (c) { return GB.norm(c.name).indexOf(q) >= 0; });
    var exact = (state.clients || []).filter(function (c) { return GB.norm(c.name) === q; })[0];
    if (exact || hits.length === 1) addStop(exact || hits[0]);
    else if (!hits.length) addStop(null, v.replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }));
    else return;
    $('clientSearch').value = ''; $('clientSearch').blur(); renderClients();
  }
  $('settingsBtn').addEventListener('click', function () { openSettings(); });
  $('syncPill').addEventListener('click', function () { if (!cfg.url) openSettings(); else flush(); });
  $('setCancel').addEventListener('click', function () { $('settings').close(); });
  $('settingsForm').addEventListener('submit', function (e) { e.preventDefault(); trySettings($('setUrl').value.trim(), $('setPin').value.trim()); });
  window.addEventListener('online', flush);
  window.addEventListener('offline', setPill);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) flush(); });
  setInterval(flush, 30000);

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) { reg.update(); });
    // When a new version takes over, reload once so it shows right away.
    var hadController = !!navigator.serviceWorker.controller, reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (hadController && !reloaded && !locked() && !pumpOn()) { reloaded = true; location.reload(); }
    });
  }

  derive(); render(); show('terminal', false);
  if (pumpOn()) { pc().alarmed = false; pumpRun(); openPump(); }   // the app was closed or reloaded mid-pump
  if (!cfg.url) openSettings('Paste the web app URL from Apps Script and your PIN.');
  else flush();

  window.GBApp = { state: function () { return state; }, send: send, sendLines: sendLines, dayLog: openDayLog, itin: function () { return itin; }, show: show };
})();
