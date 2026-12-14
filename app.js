/* Greaseboard phone app: terminal thread, offline queue, wagon and client views. */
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
  var state;                                      // base + queued entries
  var inflight = false;

  function emptyState() {
    return { products: [], fuels: {}, prices: {}, tiers: [0, 100, 400.001], vehicles: [],
             wagon: { vehicleId: 'V01', tanks: {}, hoses: {} }, clients: [], ctanks: [], clockedIn: false, milesToday: {}, pending: [] };
  }
  function derive() {
    state = JSON.parse(JSON.stringify(base || emptyState()));
    queue.entries.forEach(function (e) { if (e.cmd) GB.apply(e.cmd, state, e.ts); });
  }
  function save() {
    LS.set('queue', queue); LS.set('thread', thread.slice(-300)); LS.set('localAsk', localAsk);
  }

  // ---------- helpers ----------
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function newId() { return 'E' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function hhmm(ts) { var d = new Date(ts); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function dayOf(ts) { return new Date(ts).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); }
  function bubble(id) { for (var i = thread.length - 1; i >= 0; i--) if (thread[i].id === id && thread[i].kind === 'sys') return thread[i]; return null; }
  function meBubble(id) { for (var i = thread.length - 1; i >= 0; i--) if (thread[i].id === id && thread[i].kind === 'me') return thread[i]; return null; }

  // Tack the client's name onto a command so the sheet can match it even if the id was made up offline.
  function withNames(cmd) {
    if (cmd.clientId && !cmd.clientName) { var c = GB.clientById(state, cmd.clientId); if (c) cmd.clientName = c.name; }
    return cmd;
  }

  // ---------- the terminal ----------
  function send(text) {
    text = text.trim();
    if (!text || locked()) return;
    var id = newId(), ts = new Date().toISOString();
    thread.push({ kind: 'me', id: id, text: text, ts: ts });
    var cmd = GB.parse(text, state);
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
    var b = bubble(id), data = { kind: 'sys', id: id, ts: ts, line: r.line, warnings: r.warnings, chips: r.chips, ask: null, status: 'queued' };
    if (b) Object.assign(b, data); else thread.push(data);
  }

  function answer(id, field, value) {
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
    if (qi >= 0) queue.entries.splice(qi, 1);      // never reached the sheet: just drop it
    else queue.voids.push(id);                       // already in the sheet: mark it VOID there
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

  function flush() {
    setPill();
    if (inflight || !cfg.url || !navigator.onLine) return;
    var sent = { entries: queue.entries.slice(), resolves: queue.resolves.slice(), voids: queue.voids.slice() };
    var hasWork = sent.entries.length || sent.resolves.length || sent.voids.length;
    inflight = true; setPill();
    var req = hasWork
      ? fetch(cfg.url, { method: 'POST', body: JSON.stringify({ pin: cfg.pin, entries: sent.entries, resolves: sent.resolves, voids: sent.voids }) })
      : fetch(cfg.url + (cfg.url.indexOf('?') < 0 ? '?' : '&') + 'pin=' + encodeURIComponent(cfg.pin));
    req.then(function (res) { return res.json(); }).then(function (out) {
      inflight = false;
      if (out.error === 'bad-pin') { openSettings('The PIN didn\'t match. Check it and try again.'); setPill(); return; }
      if (out.error) throw new Error(out.error);
      (out.results || []).forEach(applyResult);
      // drop what was sent
      var ids = {}; sent.entries.forEach(function (e) { ids[e.id] = 1; });
      queue.entries = queue.entries.filter(function (e) { return !ids[e.id]; });
      queue.resolves = queue.resolves.slice(sent.resolves.length);
      queue.voids = queue.voids.slice(sent.voids.length);
      base = out.state; LS.set('base', base);
      lastSync = new Date().toISOString(); LS.set('lastSync', lastSync);
      adoptServerPending(out.state.pending || []);
      derive(); save(); render();
      if (queue.entries.length || queue.resolves.length || queue.voids.length) flush();
    }).catch(function () {
      inflight = false; setPill();
    });
  }

  function applyResult(res) {
    var b = bubble(res.id);
    if (!b) return;
    if (res.status === 'error') { b.status = 'error'; b.warnings = (b.warnings || []).concat(['The sheet couldn\'t save this: ' + res.message]); return; }
    if (res.status === 'void') return;
    if (res.items && (b.status === 'reading' || b.status === 'waiting' || b.status === 'answering')) {
      var first = res.items[0] || {};
      if (b.status !== 'answering') {
        b.line = res.items.map(function (it) { return it.line; }).filter(Boolean).join('\n');
        b.warnings = [].concat.apply([], res.items.map(function (it) { return it.warnings || []; }));
        b.chips = [].concat.apply([], res.items.map(function (it) { return it.chips || []; }));
        b.readAs = res.readAs || null;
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
    renderThread(); renderWagon(); renderClients(); setPill();
    var lk = locked();
    $('lockBanner').hidden = !lk;
    $('entry').disabled = lk; $('sendBtn').disabled = lk;
  }

  function renderThread() {
    var el = $('thread'), html = [], lastDay = '';
    if (!thread.length) html.push('<div class="empty">Type an entry the way you\'d text it.<br>Example: <b>cs 100 hf2 to haystack $678.90</b></div>');
    thread.forEach(function (b) {
      var d = dayOf(b.ts);
      if (d !== lastDay) { html.push('<div class="day">' + esc(d) + '</div>'); lastDay = d; }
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
        h += '<div class="chips">' + b.chips.map(function (c) { return '<button type="button" class="chip" data-fill="' + esc(c.fill) + '">+ ' + esc(c.label) + '</button>'; }).join('') + '</div>';
      }
      if (!b.void && !b.ask && b.status !== 'reading') {
        var st = b.status === 'synced' ? '<span class="status ok">✓ in sheet</span>' :
                 b.status === 'error' ? '<span class="status">Not saved</span>' : '<span class="status">Saved on phone</span>';
        h += '<div class="acts">' + st + '<button type="button" class="fix" data-fix="' + esc(b.id) + '">✎ Fix</button></div>';
      }
      if (b.void) h += '<div class="status">Removed</div>';
      html.push(h + '</div>');
    });
    el.innerHTML = html.join('');
    el.scrollTop = el.scrollHeight;
  }

  function fuelTag(fuelId) {
    var f = (state.fuels || {})[fuelId];
    return f ? '<span class="fuel ' + esc(f.cls) + '">' + esc(f.code) + '</span>' : '<span class="fuel">—</span>';
  }

  function renderWagon() {
    var w = state.wagon || { tanks: {}, hoses: {} }, h = [];
    var unit = (state.vehicles || []).filter(function (v) { return v.id === w.vehicleId; })[0];
    h.push('<div class="card"><h3>Unit ' + esc(unit && unit.unit || '') + ' tanks</h3>');
    var keys = Object.keys(w.tanks).sort();
    if (!keys.length) h.push('<div class="empty">Connect to your sheet to load the wagon.</div>');
    keys.forEach(function (k) {
      var t = w.tanks[k], f = (state.fuels || {})[t.fuelId] || {}, pct = t.cap ? Math.max(0, Math.min(100, t.gal / t.cap * 100)) : 0;
      h.push('<div class="tankrow"><div class="tname">' + esc(k) + '</div><div>' + fuelTag(t.fuelId) +
        '<div class="bar" style="margin-top:6px"><i class="' + esc(f.cls || '') + '" style="width:' + pct.toFixed(0) + '%"></i></div></div>' +
        '<div class="tgal">' + Math.round(t.gal) + '<small>of ' + (t.cap || '?') + '</small></div></div>');
    });
    h.push('</div><div class="card"><h3>Hoses</h3>');
    ['DS', 'CS'].forEach(function (k) {
      h.push('<div class="kv"><span>' + (k === 'DS' ? 'Drive side' : 'Curb side') + '</span><span>' + (w.hoses[k] ? fuelTag(w.hoses[k]) : '—') + '</span></div>');
    });
    h.push('</div><div class="card"><h3>Today</h3>');
    h.push('<div class="kv"><span>Clock</span><span>' + (state.clockedIn ? 'In' : 'Out') + '</span></div>');
    var mt = (state.milesToday || {})[w.vehicleId];
    h.push('<div class="kv"><span>Mileage readings</span><span>' + (mt ? mt.count : 0) + '</span></div>');
    h.push('<div class="kv"><span>Last sync</span><span>' + (lastSync ? hhmm(lastSync) : 'never') + '</span></div></div>');
    $('wagonBody').innerHTML = h.join('');
  }

  var openClient = null;
  function renderClients() {
    var q = GB.norm($('clientSearch').value);
    if (openClient) {
      var c = GB.clientById(state, openClient);
      if (c) { $('clientList').hidden = true; $('clientSearch').hidden = true; $('clientCard').hidden = false; $('clientCard').innerHTML = clientCard(c); return; }
      openClient = null;
    }
    $('clientList').hidden = false; $('clientSearch').hidden = false; $('clientCard').hidden = true;
    var list = (state.clients || []).filter(function (c) { return !q || GB.norm(c.name).indexOf(q) >= 0; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
    if (!list.length) { $('clientList').innerHTML = '<div class="empty">' + (q ? 'No match.' : 'No clients yet. They\'re added as you deliver.') + '</div>'; return; }
    $('clientList').innerHTML = list.map(function (c) {
      var st = c.status || statusOf(c.id), miss = GB.chipsForClient(state, c.id).length;
      return '<button type="button" class="client" data-client="' + esc(c.id) + '"><span class="nm">' + esc(c.name) +
        '<span class="sub">' + esc(c.address || 'No address yet') + (miss ? ' · ' + miss + ' missing' : '') + '</span></span>' +
        '<span class="badge ' + (st === 'Keep-fill' ? 'kf' : st === 'Will-call' ? 'wc' : '') + '">' + esc(st || 'Not set') + '</span></button>';
    }).join('');
  }
  function statusOf(clientId) {
    var ts = (state.ctanks || []).filter(function (t) { return t.clientId === clientId; });
    if (ts.some(function (t) { return t.status === 'Keep-fill'; })) return 'Keep-fill';
    if (ts.some(function (t) { return t.status === 'Will-call'; })) return 'Will-call';
    return 'Not set';
  }
  function clientCard(c) {
    var h = '<button type="button" class="back" data-back="1">‹ All clients</button><h2 class="cname">' + esc(c.name) + '</h2>';
    var maps = c.address ? 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(c.address) : '#';
    var tel = c.phone ? 'tel:' + c.phone.replace(/[^\d+]/g, '') : '#';
    h += '<div class="btns"><a href="' + esc(tel) + '" class="' + (c.phone ? '' : 'dis') + '">Call</a><a href="' + esc(maps) + '" target="_blank" rel="noopener" class="' + (c.address ? '' : 'dis') + '">Navigate</a></div>';
    h += '<div class="card"><div class="kv"><span>Address</span><span>' + esc(c.address || '—') + '</span></div>' +
      '<div class="kv"><span>Phone</span><span>' + esc(c.phone || '—') + '</span></div>' +
      '<div class="kv"><span>Gate code</span><span>' + esc(c.gate || '—') + '</span></div>' +
      '<div class="kv"><span>Billing account</span><span>' + esc(c.billing || '—') + '</span></div>' +
      (c.notes ? '<div class="kv"><span>Notes</span><span>' + esc(c.notes) + '</span></div>' : '') +
      (c.lastDelivery ? '<div class="kv"><span>Last delivery</span><span>' + esc(dayOf(c.lastDelivery)) + '</span></div>' : '') + '</div>';
    var tanks = (state.ctanks || []).filter(function (t) { return t.clientId === c.id; });
    h += '<div class="card" style="margin-top:12px"><h3>Tanks</h3>';
    if (!tanks.length) h += '<div class="empty">No tanks yet.</div>';
    tanks.forEach(function (t) {
      var p = GB.productById(state, t.productId) || { code: t.productId };
      h += '<div class="kv"><span><b style="color:var(--text)">' + esc(p.code) + '</b>' + (t.notes ? ' · ' + esc(t.notes) : '') +
        (t.capacity ? ' · ' + esc(t.capacity) + ' gal' : '') + '</span><span class="badge ' + (t.status === 'Keep-fill' ? 'kf' : t.status === 'Will-call' ? 'wc' : '') + '">' +
        esc(t.status || 'Not set') + '</span></div>';
    });
    h += '</div>';
    var chips = GB.chipsForClient(state, c.id);
    if (chips.length) h += '<div class="chips" style="margin-top:12px">' + chips.map(function (ch) {
      return '<button type="button" class="chip" data-fill="' + esc(ch.fill) + '">+ ' + esc(ch.label) + '</button>'; }).join('') + '</div>';
    return h;
  }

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
      base = out.state; LS.set('base', base); lastSync = new Date().toISOString(); LS.set('lastSync', lastSync);
      adoptServerPending(base.pending || []);
      derive(); save(); render(); $('settings').close(); flush();
    }).catch(function () { $('setMsg').textContent = 'Couldn\'t reach that URL. Check it, and that you have signal.'; });
  }

  // ---------- events ----------
  function show(view) {
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('on', t.dataset.view === view); });
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('on', v.id === view); });
    if (view === 'terminal') { var t = $('thread'); t.scrollTop = t.scrollHeight; }
  }
  function fill(text) { show('terminal'); var i = $('entry'); i.value = text; i.focus(); i.setSelectionRange(text.length, text.length); }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('button, a');
    if (!t) return;
    if (t.dataset.view) show(t.dataset.view);
    else if (t.dataset.ans) answer(t.dataset.ans, t.dataset.field, t.dataset.val);
    else if (t.dataset.fill) fill(t.dataset.fill);
    else if (t.dataset.fix) fix(t.dataset.fix);
    else if (t.dataset.client) { openClient = t.dataset.client; renderClients(); $('clients').scrollTop = 0; }
    else if (t.dataset.back) { openClient = null; renderClients(); }
  });
  $('entryForm').addEventListener('submit', function (e) { e.preventDefault(); var i = $('entry'); var v = i.value; i.value = ''; send(v); });
  $('clientSearch').addEventListener('input', renderClients);
  $('settingsBtn').addEventListener('click', function () { openSettings(); });
  $('syncPill').addEventListener('click', function () { if (!cfg.url) openSettings(); else flush(); });
  $('setCancel').addEventListener('click', function () { $('settings').close(); });
  $('settingsForm').addEventListener('submit', function (e) { e.preventDefault(); trySettings($('setUrl').value.trim(), $('setPin').value.trim()); });
  window.addEventListener('online', flush);
  window.addEventListener('offline', setPill);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) flush(); });
  setInterval(flush, 30000);

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');

  derive(); render();
  if (!cfg.url) openSettings('Paste the web app URL from Apps Script and your PIN.');
  else flush();

  window.GBApp = { state: function () { return state; }, send: send };
})();
