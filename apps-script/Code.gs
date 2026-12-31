/**
 * Greaseboard backend. Lives inside the Fuel work log Google Sheet
 * (Extensions > Apps Script). Needs Core.gs (a copy of core.js) next to it.
 *
 * Script properties (Project Settings > Script properties):
 *   PIN                 the PIN you type into the app
 *   ANTHROPIC_API_KEY   your Claude API key
 *   CLAUDE_MODEL        optional, defaults to claude-haiku-5-5
 */

var EV = { id: 0, ts: 1, type: 2, vehicle: 3, client: 4, ctank: 5, product: 6, fuel: 7, gal: 8, ppg: 9, amount: 10,
           tank: 11, hose: 12, odo: 13, miles: 14, state: 15, gap: 16, note: 17, raw: 18 };
var NCOL = 19;

// ---------- HTTP ----------
// The phone checks this to warn when the deployed backend is older than the app.
var BACKEND_VERSION = '2026-12-31';

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!pinOk(p.pin)) return json({ error: 'bad-pin' });
  return json({ ok: true, backend: BACKEND_VERSION, state: buildState() });
}

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json({ error: 'bad-json' }); }
  if (!pinOk(body.pin)) return json({ error: 'bad-pin' });
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var results = sync(body);
    SpreadsheetApp.flush();
    return json({ ok: true, backend: BACKEND_VERSION, results: results, state: buildState() });
  } catch (err) {
    return json({ error: String(err && err.stack || err) });
  } finally {
    lock.releaseLock();
  }
}

function pinOk(pin) {
  var want = PropertiesService.getScriptProperties().getProperty('PIN');
  return !!want && String(pin) === String(want);
}
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// ---------- sync ----------
function sync(body) {
  var ss = SpreadsheetApp.getActive();
  var ev = ss.getSheetByName('Events');
  var state = buildState();
  var have = existingIds(ev);
  var ctx = { ss: ss, ev: ev, state: state, idMap: {} };
  var results = [];

  (body.entries || []).forEach(function (en) {
    if (have[en.id]) { results.push({ id: en.id, status: 'dup' }); return; }
    try {
      results.push(processEntry(ctx, en));
    } catch (err) {
      results.push({ id: en.id, status: 'error', message: String(err) });
    }
  });
  (body.resolves || []).forEach(function (rv) { results.push(resolvePending(ctx, rv)); });
  (body.voids || []).forEach(function (id) { results.push(voidEntry(ctx, id)); });
  return results;
}

function processEntry(ctx, en) {
  var ts = en.ts ? new Date(en.ts) : new Date();
  var cmds = [], readAs = null, out0 = null;
  if (en.cmd) {
    cmds = [en.cmd];
  } else {
    var c0 = GB.parse(en.raw, ctx.state);
    if (c0) cmds = [c0];
    else {
      // Claude rewrites what the phone couldn't read. Anything that still doesn't read as a real
      // entry is not saved: the phone shows "Line not recognized".
      var lines = askClaude(en.raw, ctx.state), missed = [];
      lines.forEach(function (l) {
        var c = GB.parse(l, ctx.state);
        if (c && trustedFromClaude(c)) cmds.push(c); else missed.push(l);
      });
      readAs = cmds.length ? lines.filter(function (l) { return missed.indexOf(l) < 0; }).join(' / ') : null;
      if (!cmds.length) return { id: en.id, status: 'unrecognized', readAs: null, items: [] };
      out0 = { missed: missed };
    }
  }
  var out = { id: en.id, status: 'ok', readAs: readAs, items: [] };
  if (out0 && out0.missed.length) out.unrecognized = out0.missed;
  cmds.forEach(function (cmd, i) {
    var rowId = i === 0 ? en.id : en.id + '-' + (i + 1);
    remapIds(ctx, cmd);
    var r = en.cmd ? { cmd: cmd, line: en.line || '', warnings: [], chips: [], ask: null } : GB.resolve(cmd, ctx.state, ts);
    var c = r.cmd;
    ctx.undo = [];
    sideEffects(ctx, c, ts);
    var st = r.ask ? 'PENDING' : 'OK';
    ctx.ev.appendRow(eventRow(rowId, ts, c, en.raw, st));
    saveUndo(ctx, ctx.ev.getLastRow());
    ctx.undo = null;
    if (r.ask) savePendingCmd(rowId, c, en.raw);
    else { hoseRows(ctx, rowId, ts, c, en.raw); GB.apply(c, ctx.state, ts); }
    if (r.ask) out.status = 'pending';
    out.items.push({ rowId: rowId, line: r.line, warnings: r.warnings, chips: r.chips, ask: r.ask,
                     openClient: !!r.openClient, clientName: c.clientName || null });
  });
  return out;
}

// Claude may only fill in real entries. Free-text work and notes about nobody don't count.
function trustedFromClaude(c) {
  if (c.type === 'WORK' && !c.vehicleId) return false;
  if (c.type === 'NOTE' && !c.clientId) return false;
  return true;
}

// A hose cycle is two rows: the main row puts the hose's old fuel into the destination tank
// (HOSE_RETURN), and a '-f' row draws the refill from the source tank (HOSE_FILL). Both count in
// the Wagon tab's tank math, and HOSE_FILL sets the hose's fuel.
function hoseRows(ctx, rowId, ts, c, raw) {
  if (c.type !== 'HOSE_CYCLE') return;
  var fill = { type: 'HOSE_FILL', vehicleId: c.vehicleId, gallons: c.gallons, hose: c.hose, tank: c.srcTank, fuelId: c.fuelId,
               note: 'Refilled the ' + c.hose + ' hose (from ' + rowId + ')' };
  ctx.ev.appendRow(eventRow(rowId + '-f', ts, fill, raw, 'OK'));
}

// Entries waiting on an answer keep their whole command here until the answer arrives.
function savePendingCmd(id, c, raw) {
  PropertiesService.getScriptProperties().setProperty('pending_' + id, JSON.stringify({ cmd: c, raw: raw }));
}
function loadPendingCmd(id) {
  var v = PropertiesService.getScriptProperties().getProperty('pending_' + id);
  return v ? JSON.parse(v) : null;
}
function dropPendingCmd(id) { PropertiesService.getScriptProperties().deleteProperty('pending_' + id); }

// Ids made up on the phone while offline (C-new-xxxx) are matched by name, or created.
function remapIds(ctx, c) {
  var s = ctx.state;
  if (c.clientId && /-new-/.test(c.clientId)) {
    if (ctx.idMap[c.clientId]) c.clientId = ctx.idMap[c.clientId];
    else { var old = c.clientId; c.clientId = null; ctx.pendingMap = old; }
  }
  if (c.clientTankId && /-new-/.test(c.clientTankId)) {
    c.clientTankId = ctx.idMap[c.clientTankId] || null;
  }
  if (c.vehicleId && /-new-/.test(c.vehicleId)) c.vehicleId = ctx.idMap[c.vehicleId] || c.vehicleId;
  if (!c.clientId && c.clientName) {
    var ex = GB.clientByName(s, c.clientName);
    if (ex) c.clientId = ex.id;
  }
}

// ---------- writes beyond the Events row ----------
function sideEffects(ctx, c, ts) {
  var needsClient = ['SALE', 'TANK_ADD', 'CLIENT_ADD', 'HISTORY'].indexOf(c.type) >= 0 ||
    (['NOTE', 'TANK_STATUS', 'TANK_CAPACITY'].indexOf(c.type) >= 0 && c.clientName);
  if (needsClient && !c.clientId && c.clientName) c.clientId = createClient(ctx, c.clientName);
  if (ctx.pendingMap) { ctx.idMap[ctx.pendingMap] = c.clientId; ctx.pendingMap = null; }

  var needsTank = c.type === 'SALE' || c.type === 'TANK_STATUS' || c.type === 'TANK_CAPACITY' ||
    (c.type === 'NOTE' && c.productId && c.clientId);
  if (needsTank && !c.clientTankId && c.clientId && c.productId) {
    var hit = (ctx.state.ctanks || []).filter(function (t) { return t.clientId === c.clientId && t.productId === c.productId; })[0];
    c.clientTankId = hit ? hit.id : createTank(ctx, c.clientId, c.productId);
  }
  if (c.type === 'TANK_ADD') c.clientTankId = createTank(ctx, c.clientId, c.productId);

  switch (c.type) {
    case 'CLIENT_FIELD':
      setCell(ctx, 'Clients', c.clientId, { address: 3, phone: 4, billing: 5, gate: 6, plusCode: 19 }[c.field], c.value, true);
      if (c.field === 'address') geocodeClient(ctx, c.clientId, c.value);
      if (c.field === 'plusCode') plusPin(ctx, c.clientId, c.value);
      break;
    case 'CLIENT_DELETE':
      setCell(ctx, 'Clients', c.clientId, 8, false);
      break;
    case 'CLIENT_ADD':
      if (c.address) setCell(ctx, 'Clients', c.clientId, 3, c.address, true);
      if (c.phone) setCell(ctx, 'Clients', c.clientId, 4, c.phone, true);
      (c.notes || []).forEach(function (n) { appendCell(ctx, 'Clients', c.clientId, 7, n); });
      if (c.plusCode) { setCell(ctx, 'Clients', c.clientId, 19, c.plusCode, true); plusPin(ctx, c.clientId, c.plusCode); }
      else if (c.address) geocodeClient(ctx, c.clientId, c.address);
      break;
    case 'SALE':
      if (c.lat != null) pinClient(ctx, c.clientId, c.lat, c.lng, false);
      break;
    case 'CLIENT_PIN':
      if (c.lat != null) pinClient(ctx, c.clientId, c.lat, c.lng, true);
      break;
    case 'HOSE_VOLUME': {
      var wg = ctx.ss.getSheetByName('Wagon'), wv = wg.getRange(1, 1, 20, 3).getValues();
      for (var wi = 0; wi < wv.length; wi++) if (String(wv[wi][0]).indexOf('V') === 0 && wv[wi][2] === c.hose) { rec(ctx, wg, wi + 1, 8, 1); wg.getRange(wi + 1, 8).setValue(c.gallons); }
      break;
    }
    case 'TANK_STATUS': setCell(ctx, 'Client tanks', c.clientTankId, 4, c.status); break;
    case 'TANK_CAPACITY': setCell(ctx, 'Client tanks', c.clientTankId, 5, c.capacity); break;
    case 'NOTE':
      if (c.clientTankId) appendCell(ctx, 'Client tanks', c.clientTankId, 6, c.text);
      else if (c.clientId) appendCell(ctx, 'Clients', c.clientId, 7, c.text);
      break;
    case 'VEHICLE_ADD':
      if (c.existing) { if (c.unit) setCell(ctx, 'Vehicles', c.vehicleId, 2, c.unit, true); }
      else c.vehicleId = createVehicle(ctx, c.vtype, c.unit);
      break;
    case 'VEHICLE_UNIT': setCell(ctx, 'Vehicles', c.vehicleId, 2, c.unit, true); break;
    case 'PRICE': {
      var sh = ctx.ss.getSheetByName('Prices'), r = sh.getLastRow() + 1;
      sh.getRange(r, 1, 1, 6).setValues([[ts, c.productId, c.prices[0], c.prices[1], c.prices[2],
        '=IFERROR(INDEX(Products!$B:$B,MATCH(B' + r + ',Products!$A:$A,0)),"")']]);
      break;
    }
  }
}

// Client map pins (Clients columns P, Q, R). A pin from the phone's GPS at a delivery wins over one
// looked up from the address; a sale only fills in a missing GPS pin, "<client> pin here" always moves it.
function pinClient(ctx, clientId, lat, lng, force) {
  var sh = ctx.ss.getSheetByName('Clients'), r = findRow(sh, clientId);
  if (!r) return;
  var src = String(sh.getRange(r, 18).getValue() || '');
  if ((src === 'gps' || src === 'plus') && !force) return;
  rec(ctx, sh, r, 16, 3);
  sh.getRange(r, 16, 1, 3).setValues([[lat, lng, 'gps']]);
  var cl = GB.clientById(ctx.state, clientId); if (cl) { cl.lat = lat; cl.lng = lng; cl.pinSrc = 'gps'; }
}
function geocodeClient(ctx, clientId, address) {
  var sh = ctx.ss.getSheetByName('Clients'), r = findRow(sh, clientId);
  if (!r || /^(gps|plus)$/.test(String(sh.getRange(r, 18).getValue() || ''))) return;
  var ll = geocode(address);
  if (ll) { rec(ctx, sh, r, 16, 3); sh.getRange(r, 16, 1, 3).setValues([[ll.lat, ll.lng, 'address']]); }
}
// A plus code sets the map pin: full codes decode right here, short ones go through the geocoder.
function plusPin(ctx, clientId, code) {
  var sh = ctx.ss.getSheetByName('Clients'), r = findRow(sh, clientId);
  if (!r) return;
  var ll = GB.plusDecode(code) || geocode(GB.navTarget({ plusCode: code, address: String(sh.getRange(r, 3).getValue() || '') }));
  if (!ll) return;
  rec(ctx, sh, r, 16, 3);
  sh.getRange(r, 16, 1, 3).setValues([[ll.lat, ll.lng, 'plus']]);
  var cl = GB.clientById(ctx.state, clientId); if (cl) { cl.lat = ll.lat; cl.lng = ll.lng; cl.pinSrc = 'plus'; cl.plusCode = code; }
}
function geocode(address) {
  try {
    var q = /\b(or|oregon)\b/i.test(address) ? address : address + ', OR';
    var res = Maps.newGeocoder().setRegion('us').geocode(q);
    var loc = res && res.results && res.results[0] && res.results[0].geometry.location;
    return loc ? { lat: loc.lat, lng: loc.lng } : null;
  } catch (err) { return null; }
}
var HOME_ADDRESS = '213 E Antler Ave, Redmond, OR 97756';
function homeLatLng() {
  var props = PropertiesService.getScriptProperties(), v = props.getProperty('HOME_LATLNG');
  if (v) return JSON.parse(v);
  var ll = geocode(HOME_ADDRESS);
  if (ll) { props.setProperty('HOME_LATLNG', JSON.stringify(ll)); return ll; }
  return { lat: 44.2726, lng: -121.1709 };
}

function nextId(sheet, prefix, width) {
  var vals = sheet.getRange(2, 1, Math.max(sheet.getLastRow() - 1, 1), 1).getValues();
  var max = 0;
  vals.forEach(function (v) { var m = String(v[0]).match(new RegExp('^' + prefix + '(\\d+)$')); if (m) max = Math.max(max, +m[1]); });
  var n = String(max + 1);
  while (n.length < width) n = '0' + n;
  return prefix + n;
}

function createClient(ctx, name) {
  var sh = ctx.ss.getSheetByName('Clients'), r = sh.getLastRow() + 1, id = nextId(sh, 'C', 3);
  var A = 'A' + r, L = 'L' + r;
  var ct = "'Client tanks'";
  sh.getRange(r, 1, 1, 15).setValues([[id, name, '', '', '', '', '', true,
    '=IF(COUNTIFS(' + ct + '!$B:$B,' + A + ',' + ct + '!$D:$D,"Keep-fill")>0,"Keep-fill",IF(COUNTIFS(' + ct + '!$B:$B,' + A + ',' + ct + '!$D:$D,"Will-call")>0,"Will-call","Not set"))',
    '=COUNTIF(' + ct + '!$B:$B,' + A + ')',
    '=IF(' + L + '=0,"",MAXIFS(Events!$B:$B,Events!$E:$E,' + A + ',Events!$C:$C,"SALE"))',
    '=COUNTIFS(Events!$E:$E,' + A + ',Events!$C:$C,"SALE",Events!$P:$P,"OK")',
    '=SUMIFS(Events!$I:$I,Events!$E:$E,' + A + ',Events!$C:$C,"SALE",Events!$P:$P,"OK")',
    '=SUMIFS(Events!$K:$K,Events!$E:$E,' + A + ',Events!$C:$C,"SALE",Events!$P:$P,"OK")',
    '=TEXTJOIN(", ",TRUE,IF(C' + r + '="","Address",""),IF(D' + r + '="","Phone",""),IF(COUNTIFS(' + ct + '!$B:$B,' + A + ',' + ct + '!$E:$E,"")>0,"Tank capacity",""))'
  ]]);
  if (ctx.undo) ctx.undo.push({ del: 'Clients', id: id });
  ctx.state.clients.push({ id: id, name: name, row: r });
  return id;
}

function createTank(ctx, clientId, productId) {
  var sh = ctx.ss.getSheetByName('Client tanks'), r = sh.getLastRow() + 1, id = nextId(sh, 'CT', 3);
  sh.getRange(r, 1, 1, 10).setValues([[id, clientId, productId, 'Will-call', '', '',
    '=IFERROR(INDEX(Clients!$B:$B,MATCH(B' + r + ',Clients!$A:$A,0)),"")',
    '=IFERROR(INDEX(Products!$B:$B,MATCH(C' + r + ',Products!$A:$A,0)),"")',
    '=IF(MAXIFS(Events!$B:$B,Events!$F:$F,A' + r + ',Events!$C:$C,"SALE")=0,"",MAXIFS(Events!$B:$B,Events!$F:$F,A' + r + ',Events!$C:$C,"SALE"))',
    '=IF(E' + r + '="","Capacity","")']]);
  if (ctx.undo) ctx.undo.push({ del: 'Client tanks', id: id });
  ctx.state.ctanks.push({ id: id, clientId: clientId, productId: productId, status: 'Will-call', capacity: '', notes: '', row: r });
  return id;
}

function createVehicle(ctx, type, unit) {
  var sh = ctx.ss.getSheetByName('Vehicles'), r = sh.getLastRow() + 1, id = nextId(sh, 'V', 2);
  sh.getRange(r, 1, 1, 7).setValues([[id, unit ? "'" + unit : '', type, '', true, '',
    '=TEXTJOIN(", ",TRUE,IF(B' + r + '="","Unit #",""),IF(D' + r + '="","Driver",""))']]);
  if (ctx.undo) ctx.undo.push({ del: 'Vehicles', id: id });
  ctx.state.vehicles.push({ id: id, unit: unit || '', type: type });
  return id;
}

function findRow(sh, id) {
  var vals = sh.getRange(1, 1, sh.getLastRow(), 1).getValues();
  for (var i = vals.length - 1; i >= 1; i--) if (String(vals[i][0]) === String(id)) return i + 1;
  return 0;
}
// ---------- undo ----------
// Everything an entry changes outside the Events log (a client or tank it created, a field it set,
// a pin, a hose volume) is remembered in the entry's Events row, column T. ✎ Fix (VOID) puts it all
// back. Tank levels, hoses and sales need nothing: they are figured from the log, so a VOID row
// simply stops counting and everything after it recalculates.
var UNDO_COL = 20;
function rec(ctx, sh, r, col, n) {
  if (!ctx.undo) return;
  var old = sh.getRange(r, col, 1, n).getValues()[0].map(function (v) { return v instanceof Date ? v.toISOString() : v; });
  var e = { s: sh.getName(), c: col, v: old };
  if (sh.getName() === 'Wagon') e.r = r; else e.id = String(sh.getRange(r, 1).getValue());
  ctx.undo.push(e);
}
function saveUndo(ctx, rowNum) {
  if (!ctx.undo || !ctx.undo.length) return;
  if (ctx.ev.getMaxColumns() < UNDO_COL) ctx.ev.insertColumnsAfter(ctx.ev.getMaxColumns(), UNDO_COL - ctx.ev.getMaxColumns());
  if (!ctx.ev.getRange(1, UNDO_COL).getValue()) ctx.ev.getRange(1, UNDO_COL).setValue('Undo (for ✎ Fix)');
  ctx.ev.getRange(rowNum, UNDO_COL).setValue(JSON.stringify(ctx.undo));
}
function saveUndoAppend(ctx, rowNum) {
  var cur = String(ctx.ev.getMaxColumns() >= UNDO_COL ? ctx.ev.getRange(rowNum, UNDO_COL).getValue() || '' : '');
  var list = cur ? JSON.parse(cur) : [];
  ctx.undo = list.concat(ctx.undo); saveUndo(ctx, rowNum);
}
function runUndo(ctx, rowNum, voided) {
  if (ctx.ev.getMaxColumns() < UNDO_COL) return;
  var txt = String(ctx.ev.getRange(rowNum, UNDO_COL).getValue() || '');
  if (!txt) return;
  var list; try { list = JSON.parse(txt); } catch (e) { return; }
  var used = null;
  list.slice().reverse().forEach(function (u) {
    if (u.del) {
      // a client, tank or vehicle this entry made goes away, unless another live entry uses it
      used = used || ctx.ev.getRange(2, 1, Math.max(1, ctx.ev.getLastRow() - 1), NCOL).getValues();
      var col = { 'Clients': EV.client, 'Client tanks': EV.ctank, 'Vehicles': EV.vehicle }[u.del];
      var inUse = used.some(function (row) { return row[col] === u.id && row[EV.state] !== 'VOID' && !voided[row[EV.id]]; });
      var sh = ctx.ss.getSheetByName(u.del), r = findRow(sh, u.id);
      if (!inUse && r) {
        sh.deleteRow(r);
        // its id may be handed out again, so the voided rows stop pointing at it (the raw text stays)
        used.forEach(function (row, i) { if (row[col] === u.id && voided[row[EV.id]]) ctx.ev.getRange(i + 2, col + 1).setValue(''); });
      }
      return;
    }
    var sh2 = ctx.ss.getSheetByName(u.s), r2 = u.r || findRow(sh2, u.id);
    if (r2) sh2.getRange(r2, u.c, 1, u.v.length).setValues([u.v]);
  });
  ctx.ev.getRange(rowNum, UNDO_COL).setValue('');
}

function setCell(ctx, sheetName, id, col, value, asText) {
  var sh = ctx.ss.getSheetByName(sheetName), r = findRow(sh, id);
  if (!r) return;
  rec(ctx, sh, r, col, 1);
  sh.getRange(r, col).setValue(asText ? "'" + value : value);
}
function appendCell(ctx, sheetName, id, col, text) {
  var sh = ctx.ss.getSheetByName(sheetName), r = findRow(sh, id);
  if (!r) return;
  rec(ctx, sh, r, col, 1);
  var cell = sh.getRange(r, col), cur = String(cell.getValue() || '');
  cell.setValue(cur ? cur + '. ' + text : text);
}

// ---------- the Events row ----------
function eventRow(id, ts, c, raw, st) {
  var row = new Array(NCOL);
  for (var i = 0; i < NCOL; i++) row[i] = '';
  var type = c.type, note = c.note || '';
  if (type === 'NOTE') note = (c.productId ? (GB.productById(SNAP, c.productId) || {}).code + ' tank: ' : '') + c.text;
  if (type === 'CLIENT_FIELD') { type = 'CLIENT'; note = c.field + ': ' + c.value; }
  if (type === 'TANK_CAPACITY') { type = 'CLIENT'; note = 'Tank capacity: ' + c.capacity; }
  if (type === 'TANK_STATUS') note = c.status;
  if (type === 'VEHICLE_ADD') note = c.vtype + (c.unit ? ' unit ' + c.unit : '');
  if (type === 'VEHICLE_UNIT') { type = 'VEHICLE_ADD'; note = 'Unit # ' + c.unit; }
  if (type === 'PRICE') note = c.prices.join(' / ');
  if (type === 'HOSE_VOLUME') { type = 'SETTING'; note = c.hose + ' hose holds ' + c.gallons + ' gal'; c = Object.assign({}, c, { gallons: null, hose: '' }); }
  if (type === 'HOSE_CYCLE') { type = 'HOSE_RETURN'; c = Object.assign({}, c, { fuelId: c.hoseOldFuel || '', hose: '' }); }
  if (type === 'CLIENT_DELETE') { type = 'CLIENT'; note = 'Deleted client: ' + (c.clientName || ''); }
  if (type === 'CLIENT_ADD') { type = 'CLIENT'; note = 'New client: ' + (c.clientName || ''); }
  if (type === 'CLIENT_PIN') { type = 'CLIENT'; note = 'Pinned at ' + c.lat + ', ' + c.lng; }
  row[EV.id] = id; row[EV.ts] = ts; row[EV.type] = type;
  row[EV.vehicle] = c.vehicleId || '';
  row[EV.client] = c.clientId || '';
  row[EV.ctank] = c.clientTankId || '';
  row[EV.product] = c.productId || '';
  row[EV.fuel] = c.fuelId || '';
  row[EV.gal] = c.gallons != null ? c.gallons : '';
  row[EV.ppg] = c.ppg != null ? c.ppg : '';
  row[EV.amount] = c.amount != null ? c.amount : '';
  row[EV.tank] = c.tank || '';
  row[EV.hose] = c.hose || '';
  row[EV.odo] = c.odometer != null ? c.odometer : '';
  row[EV.miles] = c.milesKind || '';
  row[EV.state] = st;
  row[EV.gap] = c.gap != null ? c.gap : '';
  row[EV.note] = note;
  row[EV.raw] = raw || '';
  return row;
}

// ---------- answering a pending entry, or voiding one ----------
function resolvePending(ctx, rv) {
  var r = findRow(ctx.ev, rv.id);
  if (!r) return { id: rv.id, status: 'error', message: 'not found' };
  var saved = loadPendingCmd(rv.id);
  if (saved) {
    var c = saved.cmd;
    c[rv.field] = rv.value;
    if (rv.field === 'clientId') {   // the client was only just named: make its tank now, undoable with the entry
      ctx.undo = []; sideEffects(ctx, c, new Date()); var ur = r; ctx.undo.length && saveUndoAppend(ctx, ur); ctx.undo = null;
    }
    var old = ctx.ev.getRange(r, 1, 1, NCOL).getValues()[0];
    var ts = old[EV.ts] instanceof Date ? old[EV.ts] : new Date();
    var res = GB.resolve(c, ctx.state, ts);
    var c2 = res.cmd;
    ctx.ev.getRange(r, 1, 1, NCOL).setValues([eventRow(rv.id, ts, c2, saved.raw, res.ask ? 'PENDING' : 'OK')]);
    if (res.ask) savePendingCmd(rv.id, c2, saved.raw);
    else { dropPendingCmd(rv.id); hoseRows(ctx, rv.id, ts, c2, saved.raw); GB.apply(c2, ctx.state, ts); }
    return { id: rv.id, status: res.ask ? 'pending' : 'ok', items: [{ rowId: rv.id, line: res.line, warnings: res.warnings, ask: res.ask }] };
  }
  var col = { tank: EV.tank, hose: EV.hose, clientTankId: EV.ctank }[rv.field];
  if (col == null) return { id: rv.id, status: 'error', message: 'bad field' };
  ctx.ev.getRange(r, col + 1).setValue(rv.value);
  var row = ctx.ev.getRange(r, 1, 1, NCOL).getValues()[0];
  var ask = pendingAsk(ctx.state, row);
  if (!ask) ctx.ev.getRange(r, EV.state + 1).setValue('OK');
  return { id: rv.id, status: ask ? 'pending' : 'ok', items: [{ rowId: rv.id, ask: ask }] };
}
function voidEntry(ctx, id) {
  // the entry and every row it wrote (id, id-2, id-f, ...), newest first so undo runs in reverse
  var ids = ctx.ev.getRange(1, 1, ctx.ev.getLastRow(), 1).getValues(), rowsHit = [], voided = {};
  for (var i = 1; i < ids.length; i++) {
    var x = String(ids[i][0]);
    if (x === String(id) || x.indexOf(id + '-') === 0) { rowsHit.push(i + 1); voided[x] = true; }
  }
  if (!rowsHit.length) return { id: id, status: 'void', message: 'never reached the sheet' };
  rowsHit.forEach(function (r) { ctx.ev.getRange(r, EV.state + 1).setValue('VOID'); });
  rowsHit.slice().reverse().forEach(function (r) { runUndo(ctx, r, voided); });
  dropPendingCmd(id);
  return { id: id, status: 'void' };
}

function pendingAsk(state, row) {
  var saved = loadPendingCmd(row[EV.id]);
  if (saved) return GB.resolve(saved.cmd, state).ask;
  if (row[EV.type] !== 'SALE') return null;
  var cmd = { type: 'SALE', productId: row[EV.product], gallons: row[EV.gal], amount: row[EV.amount] === '' ? null : row[EV.amount],
              clientId: row[EV.client], clientTankId: row[EV.ctank] || null, tank: row[EV.tank] || null, hose: row[EV.hose] || null };
  var r = GB.resolve(cmd, state);
  return r.ask;
}

function existingIds(ev) {
  var n = ev.getLastRow();
  var out = {};
  if (n < 2) return out;
  ev.getRange(2, 1, n - 1, 1).getValues().forEach(function (v) { if (v[0]) out[v[0]] = true; });
  return out;
}

// ---------- state for the phone ----------
var SNAP = null;
function buildState() {
  var ss = SpreadsheetApp.getActive();
  SpreadsheetApp.flush();
  var tz = ss.getSpreadsheetTimeZone();
  function rows(name, cols) {
    var sh = ss.getSheetByName(name), n = sh.getLastRow();
    return n < 2 ? [] : sh.getRange(2, 1, n - 1, cols).getValues();
  }

  var fuels = {}, fuelByCode = {};
  rows('Fuels', 6).forEach(function (r) {
    if (!r[0]) return;
    fuels[r[0]] = { code: String(r[1]), name: String(r[2]), cls: String(r[3]), ship: String(r[5] || '') };
    fuelByCode[String(r[1])] = r[0];
  });

  var cur = {};
  rows('Current prices', 8).forEach(function (r) { if (r[0]) cur[r[0]] = r; });
  var products = [], prices = {};
  rows('Products', 5).forEach(function (r) {
    if (!r[0] || r[4] === false) return;
    var cp = cur[r[0]] || [];
    products.push({ id: r[0], code: String(r[1]), name: String(r[2]),
      aliases: String(r[3] || '').split(',').map(function (a) { return a.trim(); }).filter(String),
      fuelId: fuelByCode[String(cp[7] || '')] || null });
    if (cp[4] !== '' && cp[4] != null) prices[r[0]] = [cp[4], cp[5], cp[6]];
  });

  var tiers = rows('Tiers', 3).map(function (r) { return Number(r[2]); }).filter(function (x) { return !isNaN(x); });

  var vehicles = rows('Vehicles', 5).filter(function (r) { return r[0] && r[4] !== false; })
    .map(function (r) { return { id: r[0], unit: String(r[1] || ''), type: String(r[2] || ''), driver: String(r[3] || '') }; });

  var wagon = { vehicleId: 'V01', tanks: {}, hoses: {} };
  var wv = ss.getSheetByName('Wagon').getRange(1, 1, 20, 14).getValues();
  var inHoses = false;
  for (var i = 1; i < wv.length; i++) {
    var r = wv[i];
    if (r[2] === 'Hose') { inHoses = true; continue; }
    if (!r[0] || String(r[0]).indexOf('V') !== 0) continue;
    if (!inHoses) { wagon.vehicleId = r[0]; wagon.tanks[r[2]] = { gal: Number(r[6]) || 0, cap: Number(r[3]) || 0, fuelId: r[13] || null }; }
    else { wagon.hoses[r[2]] = r[6] || null; wagon.hoseVol = wagon.hoseVol || {}; wagon.hoseVol[r[2]] = Number(r[7]) || 10; }
  }

  var clients = rows('Clients', 19).filter(function (r) { return r[0] && r[7] !== false; }).map(function (r) {
    return { id: r[0], name: String(r[1]), address: String(r[2] || ''), phone: String(r[3] || ''), billing: String(r[4] || ''),
             gate: String(r[5] || ''), notes: String(r[6] || ''), status: String(r[8] || ''),
             lastDelivery: r[10] instanceof Date ? r[10].toISOString() : '', deliveries: Number(r[11]) || 0,
             lat: r[15] === '' ? null : Number(r[15]), lng: r[16] === '' ? null : Number(r[16]), pinSrc: String(r[17] || ''),
             plusCode: String(r[18] || '') };
  });
  var ctanks = rows('Client tanks', 9).filter(function (r) { return r[0]; }).map(function (r) {
    return { id: r[0], clientId: r[1], productId: r[2], status: String(r[3] || 'Will-call'), capacity: r[4] === '' ? '' : Number(r[4]),
             notes: String(r[5] || ''), lastFill: r[8] instanceof Date ? r[8].toISOString() : '' };
  });

  // BOL tab: label in A, value in B (Company, Address 1, Address 2, Phone, Driver, Spill line)
  var bol = {}, bsh = ss.getSheetByName('BOL');
  if (bsh && bsh.getLastRow() > 1) bsh.getRange(2, 1, bsh.getLastRow() - 1, 2).getValues().forEach(function (r) {
    var k = { 'company': 'company', 'address 1': 'address1', 'address 2': 'address2', 'phone': 'phone', 'driver': 'driver', 'spill line': 'spill' }[String(r[0]).trim().toLowerCase()];
    if (k) bol[k] = String(r[1] || '');
  });

  var state = { products: products, bol: bol, fuels: fuels, prices: prices, tiers: tiers.length ? tiers : [0, 100, 400.001],
    vehicles: vehicles, wagon: wagon, clients: clients, ctanks: ctanks, clockedIn: false, milesToday: {}, pending: [],
    home: homeLatLng(), sheetUrl: ss.getUrl() };
  GB.recode(state);   // new fuel codes, even if the Fuels tab still has the old ones
  SNAP = state;

  var todayKey = Utilities.formatDate(new Date(), tz, 'yyyy-M-d');
  var evs = rows('Events', NCOL);
  evs.forEach(function (r) {
    if (r[EV.state] !== 'OK' && r[EV.state] !== 'PENDING') return;
    var t = r[EV.type];
    if (r[EV.state] === 'OK') {
      if (t === 'TIME_IN') state.clockedIn = true;
      if (t === 'TIME_OUT') state.clockedIn = false;
      if (t === 'SALE' && r[EV.ctank]) {
        var ct = ctanks.filter(function (x) { return x.id === r[EV.ctank]; })[0];
        if (ct) ct.lastGal = Number(r[EV.gal]) || ct.lastGal;
      }
      if (t === 'HISTORY' && r[EV.client]) {
        var hh = clients.filter(function (x) { return x.id === r[EV.client]; })[0], hm = String(r[EV.note]).match(/(\d{4}-\d{2}-\d{2})/);
        if (hh && hm) (hh.fills = hh.fills || []).push({ id: r[EV.id], ts: hm[1] + 'T12:00:00', productId: r[EV.product], gallons: Number(r[EV.gal]) || 0, past: true });
      }
      // fill-up history for the client card (newest first on the phone)
      if (t === 'SALE' && r[EV.client] && r[EV.ts] instanceof Date) {
        var hc = clients.filter(function (x) { return x.id === r[EV.client]; })[0];
        if (hc) (hc.fills = hc.fills || []).push({ id: r[EV.id], ts: r[EV.ts].toISOString(), productId: r[EV.product], gallons: Number(r[EV.gal]) || 0 });
      }
      if (t === 'MILES' && r[EV.ts] instanceof Date && Utilities.formatDate(r[EV.ts], tz, 'yyyy-M-d') === todayKey) {
        var m = state.milesToday[r[EV.vehicle]] || { date: todayKey, count: 0 };
        m.count++; state.milesToday[r[EV.vehicle]] = m;
      }
    }
  });
  evs.forEach(function (r) {
    if (r[EV.state] === 'PENDING') {
      state.pending.push({ id: r[EV.id], raw: r[EV.raw], ts: r[EV.ts] instanceof Date ? r[EV.ts].toISOString() : '', ask: pendingAsk(state, r) });
    }
  });
  state.dayLogs = dayLogs(evs, fuels, wagon.vehicleId, tz, todayKey);
  state.recent = evs.slice(-40).filter(function (r) { return r[EV.id]; }).map(function (r) {
    return { id: r[EV.id], ts: r[EV.ts] instanceof Date ? r[EV.ts].toISOString() : '', type: r[EV.type], raw: r[EV.raw], state: r[EV.state], clientId: r[EV.client] };
  });
  return state;
}

// The company's day log, for the last two weeks with activity (newest last).
function dayLogs(evs, fuels, vehicleId, tz, todayKey) {
  var since = Date.now() - 15 * 864e5;
  var list = evs.filter(function (r) { return r[EV.state] === 'OK' && r[EV.ts] instanceof Date; })
    .map(function (r) {
      return { ts: r[EV.ts].getTime(), type: r[EV.type], vehicle: r[EV.vehicle], tank: r[EV.tank], fuelId: r[EV.fuel],
               gal: r[EV.gal], odo: r[EV.odo], milesKind: r[EV.miles] };
    }).sort(function (a, b) { return a.ts - b.ts; });
  var out = GB.dayLog(list, { fuels: fuels, vehicleId: vehicleId, todayKey: todayKey,
    dayOf: function (ms) { return Utilities.formatDate(new Date(ms), tz, 'yyyy-M-d'); } });
  if (!out.length || out[out.length - 1].day !== todayKey) {
    // nothing logged yet today: start from where the last day ended
    var last = out[out.length - 1], cur = last ? last.retained : {};
    var codes = last ? last.fuels : GB.FUEL_ORDER, z = {};
    codes.forEach(function (c) { z[c] = cur[c] || 0; });
    out.push({ day: todayKey, fuels: codes, before: z, loads: [], toAccount: z, retained: z, billed: {}, accounted: z,
               overShort: {}, milesStart: null, milesEnd: null });
  }
  return out.filter(function (d) { var p = d.day.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).getTime() >= since; });
}

// ---------- Claude, for entries the phone couldn't read ----------
function askClaude(raw, state) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('ANTHROPIC_API_KEY');
  if (!key) return [];
  var model = props.getProperty('CLAUDE_MODEL') || 'claude-haiku-5-5';
  var products = state.products.map(function (p) { return p.code + ' (' + [p.name].concat(p.aliases).join(', ') + ')'; }).join('; ');
  var clients = state.clients.map(function (c) { return c.name; }).join('; ');
  var vehicles = state.vehicles.map(function (v) { return v.type + (v.unit ? ' unit ' + v.unit : ''); }).join('; ');
  var system = [
    'You rewrite a fuel delivery driver\'s log entry into his standard shorthand so a strict parser can read it.',
    'Reply with JSON only: {"lines": ["..."]}. One line per separate thing he recorded. Never invent numbers, names or amounts he did not give.',
    'Shorthand forms:',
    '  clock | clock in | clock out',
    '  <unit #> mileage [start|end] <odometer>   (odometer may have a decimal, e.g. 263673.5)',
    '  <ds|cs> <gallons> <product code> to <client name> $<amount> [@<custom $/gal>] [t1|t2|t3]   (a delivery; hose ds=drive side, cs=curb side; @ only when dispatch quoted a different price; leave out what he did not say)',
    '  cycle <ds|cs> into t<1-3> with t<1-3> [gallons]   (pumping the hose contents back into the first tank, refilling the hose from the second)',
    '  new client <name> [<address>] [phone <number>] [plus code <code>] [gate <code>] [charge to <account>]',
    '  <gallons> <product code> to t<1-3>   (loading the wagon)',
    '  set t<1-3> to <gallons> <product code>   |   set <ds|cs> to <product code>',
    '  note <client name> [<product code> tank] <text>',
    '  <client name> address: <text> | <client name> phone: <text> | <client name> plus code: <code>   (gate codes and anything else about a client go in a note)',
    '  <ds|cs> holds <gallons>   (how much the hose line holds)',
    '  <client name> <product code> tank status: keep fill|will call   (tanks are will call unless he says keep fill)   |   <client name> <product code> tank capacity: <gallons>',
    '  add tank <client name> <product code>   |   add vehicle <type> [unit #]   |   <vehicle type> unit #: <number>',
    '  <pickup|one-ton|unit #> drop off <what> at <place>   |   <pickup|one-ton|unit #> pick up <what> at <place>   (work with a non-tank-wagon vehicle; nothing else is a work entry)',
    '  <unit #|vehicle type> fuel up <gallons> gal   (fuel put into a vehicle\'s own tank at a station, not a wagon load)',
    '  price <product code> <t1> <t2> <t3>',
    'If a part of the entry doesn\'t fit one of these forms, leave it out. If nothing fits, reply {"lines": []}. Never use any other form.',
    'Product codes: ' + products,
    'Known clients: ' + (clients || 'none yet') + '. Use the known spelling when he clearly means one of them.',
    'Vehicles: ' + vehicles
  ].join('\n');
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({ model: model, max_tokens: 400, system: system, messages: [{ role: 'user', content: raw }] })
  });
  try {
    var data = JSON.parse(res.getContentText());
    var text = (data.content || []).map(function (b) { return b.text || ''; }).join('').replace(/^```(json)?|```$/g, '').trim();
    var lines = JSON.parse(text).lines;
    return lines && lines.length ? lines : [];
  } catch (err) {
    return [];
  }
}

// Run this once from the editor to check the setup.
function testSetup() {
  var props = PropertiesService.getScriptProperties();
  Logger.log('PIN set: ' + !!props.getProperty('PIN'));
  Logger.log('API key set: ' + !!props.getProperty('ANTHROPIC_API_KEY'));
  var s = buildState();
  Logger.log('Products: ' + s.products.length + ', clients: ' + s.clients.length + ', tanks: ' + JSON.stringify(s.wagon.tanks));
  if (props.getProperty('ANTHROPIC_API_KEY')) Logger.log('Claude reads "dropped 2 cases of DEF at the shop" as: ' + askClaude('dropped 2 cases of DEF at the shop', s));
}
