// Runs Code.gs + core.js against an in-memory fake of Google Sheets.
// Formulas are not computed here; the Wagon tab is given fixed values.
// Usage: node test/backend.test.js
var fs = require('fs');
var vm = require('vm');
var assert = require('assert');

function Sheet(name, rows) { this.name = name; this.data = rows.map(function (r) { return r.slice(); }); }
Sheet.prototype.getLastRow = function () {
  for (var i = this.data.length - 1; i >= 0; i--) if (this.data[i].some(function (v) { return v !== '' && v != null; })) return i + 1;
  return 0;
};
Sheet.prototype.cell = function (r, c) { while (this.data.length < r) this.data.push([]); var row = this.data[r - 1]; return row[c - 1] == null ? '' : row[c - 1]; };
Sheet.prototype.put = function (r, c, v) { while (this.data.length < r) this.data.push([]); this.data[r - 1][c - 1] = v; };
Sheet.prototype.appendRow = function (row) { this.data.splice(this.getLastRow(), 0, row.slice()); };
Sheet.prototype.getName = function () { return this.name; };
Sheet.prototype.getMaxColumns = function () { return this.maxCols || 30; };
Sheet.prototype.insertColumnsAfter = function (c, n) { this.maxCols = (this.maxCols || 30) + n; };
Sheet.prototype.deleteRow = function (r) { this.data.splice(r - 1, 1); };
Sheet.prototype.getRange = function (r, c, nr, nc) {
  var sh = this; nr = nr || 1; nc = nc || 1;
  return {
    getValues: function () { var out = []; for (var i = 0; i < nr; i++) { var row = []; for (var j = 0; j < nc; j++) row.push(sh.cell(r + i, c + j)); out.push(row); } return out; },
    setValues: function (v) { v.forEach(function (row, i) { row.forEach(function (x, j) { sh.put(r + i, c + j, x); }); }); },
    getValue: function () { return sh.cell(r, c); },
    setValue: function (v) { sh.put(r, c, typeof v === 'string' && v[0] === "'" ? v.slice(1) : v); }
  };
};

var sheets = {
  'Events': new Sheet('Events', [['Entry ID']]),
  'Fuels': new Sheet('Fuels', [['h'], ['F01', 'UNL', 'gasoline', 'gasoline', true], ['F02', 'K2', 'kerosene', 'distillate', true],
    ['F03', 'CD', 'clear diesel', 'distillate', true], ['F04', 'DD', 'dyed diesel', 'distillate', true], ['F05', 'E10', 'e10', 'gasoline', true]]),
  'Products': new Sheet('Products', [['h'], ['P01', 'UNL', 'gas', 'unleaded, gasoline', true], ['P02', 'HF1', 'kerosene', 'kero, k, K2', true],
    ['P03', 'B5', 'auto diesel', 'clear diesel, CD', true], ['P04', 'PUC', 'puc diesel', '', true], ['P05', 'OR', 'off road diesel', 'off-road, dyed diesel, DD', true],
    ['P06', 'HF2', 'heating oil', '', true], ['P07', 'E10', 'e10', 'ethanol gasoline', true]]),
  'Current prices': new Sheet('Current prices', [['h'], ['P01', 'UNL', '', '', 5.349, 5.309, 5.269, 'UNL'], ['P02', 'HF1', '', '', 5.999, 5.959, 5.919, 'K2'],
    ['P03', 'B5', '', '', 6.499, 6.459, 6.419, 'CD'], ['P04', 'PUC', '', '', 6.099, 6.059, 6.019, 'CD'], ['P05', 'OR', '', '', 5.999, 5.959, 5.919, 'DD'],
    ['P06', 'HF2', '', '', 6.099, 6.059, 6.019, 'DD'], ['P07', 'E10', '', '', 4.549, 4.509, 4.469, 'E10']]),
  'Tiers': new Sheet('Tiers', [['h'], ['T1', '', 0], ['T2', '', 100], ['T3', '', 400.001]]),
  'Vehicles': new Sheet('Vehicles', [['h'], ['V01', '188', 'Tank wagon', 'Me', true], ['V02', '', 'Tank wagon', 'Coworker', true],
    ['V03', '', 'Pickup', '', true], ['V04', '', 'One-ton', '', true]]),
  'Wagon': new Sheet('Wagon', [['h'],
    ['V01', '188', 'T1', 650, 'DD', '', 200, '', '', '', '', '', '', 'F04'],
    ['V01', '188', 'T2', 250, 'UNL', '', 95, '', '', '', '', '', '', 'F01'],
    ['V01', '188', 'T3', 950, 'DD', '', 133, '', '', '', '', '', '', 'F04'],
    [], ['Vehicle ID', 'Unit', 'Hose'], ['V01', '188', 'DS', '', '', '', 'F01'], ['V01', '188', 'CS', '', '', '', 'F04']]),
  'Clients': new Sheet('Clients', [['h']]),
  'Client tanks': new Sheet('Client tanks', [['h']]),
  'Prices': new Sheet('Prices', [['h']])
};

var props = { PIN: '4321' };
var sandbox = {
  console: console,
  SpreadsheetApp: { getActive: function () { return { getSheetByName: function (n) { return sheets[n]; }, getSpreadsheetTimeZone: function () { return 'America/Los_Angeles'; }, getUrl: function () { return 'https://docs.google.com/spreadsheets/d/TEST/edit'; } }; }, flush: function () {} },
  Utilities: { formatDate: function (d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); } },
  PropertiesService: { getScriptProperties: function () { return { getProperty: function (k) { return props[k] || null; }, setProperty: function (k, v) { props[k] = v; }, deleteProperty: function (k) { delete props[k]; } }; } },
  Maps: { newGeocoder: function () { return { setRegion: function () { return this; }, geocode: function () { return { results: [{ geometry: { location: { lat: 44.5, lng: -121.2 } } }] }; } }; } },
  LockService: { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: function (t) { return { text: t, setMimeType: function () { return this; } }; } },
  UrlFetchApp: { fetch: function (url, opt) {
    var body = JSON.parse(opt.payload);
    sandbox.lastClaude = body;
    var txt = sandbox.claudeReply || '{"lines":["pickup drop off 2 cases DEF at the shop"]}';
    return { getContentText: function () { return JSON.stringify({ content: [{ type: 'text', text: txt }] }); } };
  } },
  Logger: { log: console.log }
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/../core.js', 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/Code.gs', 'utf8'), sandbox);

function post(body) {
  body.pin = body.pin || '4321';
  var out = JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(body) } }).text);
  if (out.error) throw new Error(out.error);
  return out;
}

// 1. A sale the phone already read (new client, made-up ids)
var GB = sandbox.GB;
var st = JSON.parse(sandbox.doGet({ parameter: { pin: '4321' } }).text).state;
assert.equal(st.products.length, 7);
assert.equal(st.wagon.tanks.T3.gal, 133);
var cmd = GB.parse('cs 100 hf2 to haystack $678.90', st);
var r = GB.resolve(cmd, st);
assert.equal(r.ask.field, 'tank', 'T1 and T3 both hold DD');
cmd = r.cmd; cmd.tank = 'T3'; r = GB.resolve(cmd, st);
GB.apply(r.cmd, st);
r.cmd.clientName = 'Haystack';
var out = post({ entries: [{ id: 'Eaaa', ts: '2026-12-14T16:00:00Z', raw: 'cs 100 hf2 to haystack $678.90', cmd: r.cmd }] });
assert.equal(out.results[0].status, 'ok');
assert.equal(sheets['Clients'].cell(2, 1), 'C001');
assert.equal(sheets['Clients'].cell(2, 2), 'Haystack');
assert.equal(sheets['Client tanks'].cell(2, 1), 'CT001');
var ev = sheets['Events'].data[1];
assert.deepEqual([ev[0], ev[2], ev[4], ev[5], ev[6], ev[7], ev[8], ev[11], ev[12], ev[15]],
  ['Eaaa', 'SALE', 'C001', 'CT001', 'P06', 'F04', 100, 'T3', 'CS', 'OK']);
console.log('phone-read sale written:', ev.slice(0, 16).join(' | '));

// 2. Same entry again (retry after a dropped connection) is ignored
out = post({ entries: [{ id: 'Eaaa', ts: '2026-12-14T16:00:00Z', raw: 'x', cmd: r.cmd }] });
assert.equal(out.results[0].status, 'dup');
assert.equal(sheets['Events'].getLastRow(), 2);

// 3. An entry the phone could not read goes to the server parser (no tank given -> pending)
out = post({ entries: [{ id: 'Ebbb', ts: '2026-12-14T16:10:00Z', raw: 'cs 50 or to haystack 297.95', cmd: null }] });
assert.equal(out.results[0].status, 'pending');
assert.equal(out.state.pending.length, 1);
assert.equal(out.state.pending[0].ask.field, 'tank');
console.log('server-read sale is pending, asks:', out.state.pending[0].ask.question, out.state.pending[0].ask.options.map(function (o) { return o.label; }).join(' / '));
out = post({ resolves: [{ id: 'Ebbb', field: 'tank', value: 'T1' }] });
assert.equal(out.results[0].status, 'ok');
assert.equal(sheets['Events'].data[2][15], 'OK');
assert.equal(out.state.pending.length, 0);

// 4. Free text goes to Claude, which rewrites it into shorthand
var nEv = sheets['Events'].getLastRow();
out = post({ entries: [{ id: 'Eccc', ts: '2026-12-14T17:00:00Z', raw: 'dropped 2 cases of def at the shop in the pickup', cmd: null }] });
assert.equal(out.results[0].status, 'unrecognized', 'no Claude key: not recognized, nothing saved');
assert.equal(sheets['Events'].getLastRow(), nEv, 'no row written for an unrecognized line');
props.ANTHROPIC_API_KEY = 'test';
out = post({ entries: [{ id: 'Eddd', ts: '2026-12-14T17:05:00Z', raw: 'dropped 2 cases of def at the shop in the pickup', cmd: null }] });
assert.equal(out.results[0].readAs, 'pickup drop off 2 cases DEF at the shop');
assert.ok(/Known clients: Haystack/.test(sandbox.lastClaude.system));
console.log('Claude read free text as:', out.results[0].readAs, '->', out.results[0].items[0].line);

// 5. Client details and status
out = post({ entries: [
  { id: 'Eeee', ts: '2026-12-14T17:10:00Z', raw: 'Haystack address: 4410 Fivemile Rd', cmd: null },
  { id: 'Efff', ts: '2026-12-14T17:11:00Z', raw: 'Haystack hf2 tank status: keep fill', cmd: null },
  { id: 'Eggg', ts: '2026-12-14T17:12:00Z', raw: 'note haystack or tank is red', cmd: null },
  { id: 'Ehhh', ts: '2026-12-14T17:13:00Z', raw: 'pickup unit #: 214', cmd: null },
  { id: 'Eiii', ts: '2026-12-14T17:14:00Z', raw: 'price hf1 6.019 5.979 5.939', cmd: null }] });
assert.equal(sheets['Clients'].cell(2, 3), '4410 Fivemile Rd');
assert.equal(sheets['Client tanks'].cell(2, 4), 'Keep-fill');
assert.equal(sheets['Client tanks'].cell(3, 3), 'P05', 'OR tank created by the note');
assert.equal(sheets['Client tanks'].cell(3, 6), 'Red');
assert.equal(sheets['Vehicles'].cell(4, 2), '214');
assert.equal(sheets['Prices'].cell(2, 2), 'P02');

assert.equal(sheets['Clients'].cell(2, 18), 'address', 'address looked up for a map pin');

// 5b. Day 1 fixes: decimal mileage, hose pumped back (asked by the server), GPS pin from a sale
out = post({ entries: [{ id: 'Ejjj', ts: '2026-12-14T17:20:00Z', raw: '188 mileage 263673.5', cmd: null }] });
var mrow = sheets['Events'].data[sheets['Events'].getLastRow() - 1];
assert.deepEqual([mrow[2], mrow[3], mrow[13], mrow[14]], ['MILES', 'V01', 263673.5, 'START']);
// the sheet above still has the old codes; the phone gets the new ones
assert.deepEqual(['F05', 'F01', 'F03', 'F04', 'F02'].map(function (f) { return out.state.fuels[f].code; }), ['ULE', 'UL', 'DC', 'DD', 'LSD1']);
assert.ok(out.state.products.every(function (p) { return p.fuelId; }), 'every product still finds its fuel');
assert.deepEqual(out.state.dayLogs[0].fuels, ['ULE', 'UL', 'DC', 'DD', 'LSD1']);

// hose cycle from free text: CS holds DD; push it into T3, refill from T2 (UNL)
out = post({ entries: [{ id: 'Ekkk', ts: '2026-12-14T17:30:00Z', raw: 'cycle cs into t3 with t2', cmd: null }] });
assert.equal(out.results[0].status, 'ok', JSON.stringify(out.results[0]));
var evs = sheets['Events'].data;
var types = evs.slice(-2).map(function (x) { return x[0] + ':' + x[2] + ':' + x[11] + ':' + x[7] + ':' + x[8] + ':' + x[12]; });
assert.deepEqual(types, ['Ekkk:HOSE_RETURN:T3:F04:10:', 'Ekkk-f:HOSE_FILL:T2:F01:10:CS']);
// new client
out = post({ entries: [{ id: 'Ennn', ts: '2026-12-14T17:35:00Z', raw: 'new client Palmer - Shop', cmd: null }] });
assert.ok(out.state.clients.some(function (c) { return c.name === 'Palmer - Shop'; }), 'new client row created');
var sc = GB.parse('ds 10 unl to haystack $53.49', out.state); var sr = GB.resolve(sc, out.state);
sr.cmd.lat = 44.51; sr.cmd.lng = -121.22; sr.cmd.clientName = 'Haystack';
out = post({ entries: [{ id: 'Elll', ts: '2026-12-14T17:40:00Z', raw: 'ds 10 unl to haystack $53.49', cmd: sr.cmd }] });
assert.deepEqual([sheets['Clients'].cell(2, 16), sheets['Clients'].cell(2, 18)], [44.51, 'gps']);
assert.equal(out.state.clients[0].pinSrc, 'gps');
post({ voids: ['Ekkk'] });
assert.equal(evs.filter(function (x) { return x[0] === 'Ekkk-f'; })[0][15], 'VOID', 'cycle refill row voided with its entry');

// 5c. Claude can't place it: nothing saved, and no free-text work fallback
sandbox.claudeReply = '{"lines":[]}';
nEv = sheets['Events'].getLastRow();
out = post({ entries: [{ id: 'Eooo', ts: '2026-12-14T17:45:00Z', raw: 'what a day', cmd: null }] });
assert.equal(out.results[0].status, 'unrecognized');
sandbox.claudeReply = '{"lines":["work what a day"]}';
out = post({ entries: [{ id: 'Eppp', ts: '2026-12-14T17:46:00Z', raw: 'what a day', cmd: null }] });
assert.equal(out.results[0].status, 'unrecognized', 'Claude may not invent a free-text work entry');
assert.equal(sheets['Events'].getLastRow(), nEv);
sandbox.claudeReply = null;
// new client with details and a plus code
out = post({ entries: [{ id: 'Eqqq', ts: '2026-12-14T17:50:00Z', raw: 'new client John Smith 38225 merrill rd, brothers oregon. phone 541-306-9359. plus code 84MXVJ89+J2. charge to big foot rentals', cmd: null }] });
var jsm = out.state.clients.filter(function (c) { return c.name === 'John Smith'; })[0];
assert.ok(jsm, 'new client visible in state');
assert.equal(jsm.address, '38225 merrill rd, brothers oregon'); assert.equal(jsm.phone, '541-306-9359');
assert.equal(jsm.plusCode, '84MXVJ89+J2'); assert.equal(jsm.pinSrc, 'plus'); assert.ok(/Billing: big foot rentals/.test(jsm.notes));
assert.ok(out.results[0].items[0].openClient);
out = post({ entries: [{ id: 'Errr', ts: '2026-12-14T17:51:00Z', raw: 'haystack plus code VJ89+J2', cmd: null }] });
assert.equal(out.state.clients.filter(function (c) { return c.name === 'Haystack'; })[0].plusCode, 'VJ89+J2');
assert.ok(out.state.dayLogs && out.state.dayLogs.length, 'day log sent to the phone');
var tankRows = sheets['Client tanks'].data.slice(1);
assert.ok(tankRows.slice(-1)[0][3] === 'Will-call', 'new tanks start as will-call');

// 5d. ✎ Fix undoes everything an entry did: Tuesday's misread sale made a client "Brian Tobias, Cs, For"
var nCl = sheets['Clients'].getLastRow(), nCt = sheets['Client tanks'].getLastRow();
var bad = { type: 'SALE', hose: null, gallons: 383.7, productId: 'P05', amount: 1799.17, tank: 'T3', clientId: null, clientName: 'Brian Tobias, Cs, For', vehicleId: 'V01', fuelId: 'F04', clientTankId: null };
out = post({ entries: [{ id: 'Etue', ts: '2026-12-22T21:02:17Z', raw: '383.7 or to brian tobias, cs, for $1799.17', cmd: bad }] });
assert.equal(sheets['Clients'].getLastRow(), nCl + 1, 'misread made a client');
assert.equal(sheets['Client tanks'].getLastRow(), nCt + 1, 'and a tank');
out = post({ voids: ['Etue'] });
assert.equal(out.results[0].status, 'void');
assert.equal(sheets['Clients'].getLastRow(), nCl, 'Fix removed the client it made');
assert.equal(sheets['Client tanks'].getLastRow(), nCt, 'and the tank');
assert.ok(!out.state.clients.some(function (c) { return /Cs, For/.test(c.name); }));
// a field it set goes back to what it was
var hay = out.state.clients.filter(function (c) { return c.name === 'Haystack'; })[0];
var oldPhone = hay.phone;
out = post({ entries: [{ id: 'Ephn', ts: '2026-12-22T21:05:00Z', raw: 'haystack phone: 541-000-1111', cmd: null }] });
assert.equal(out.state.clients.filter(function (c) { return c.id === hay.id; })[0].phone, '541-000-1111');
out = post({ voids: ['Ephn'] });
assert.equal(out.state.clients.filter(function (c) { return c.id === hay.id; })[0].phone, oldPhone, 'phone restored');
// delete client, then Fix brings it back
out = post({ entries: [{ id: 'Edel', ts: '2026-12-22T21:06:00Z', raw: 'delete client palmer - shop', cmd: null }] });
assert.ok(!out.state.clients.some(function (c) { return c.name === 'Palmer - Shop'; }), 'deleted client hidden');
out = post({ voids: ['Edel'] });
assert.ok(out.state.clients.some(function (c) { return c.name === 'Palmer - Shop'; }), 'Fix brought it back');
// a Fix for an entry that never reached the sheet is quiet
assert.equal(post({ voids: ['Enever'] }).results[0].status, 'void');

// 6. Void
out = post({ voids: ['Eddd'] });
assert.equal(sheets['Events'].data.filter(function (x) { return x[0] === 'Eddd'; })[0][15], 'VOID');

// 7. Wrong PIN
assert.equal(JSON.parse(sandbox.doGet({ parameter: { pin: '0000' } }).text).error, 'bad-pin');
// round 5: fill-up history on clients, sheet link, vehicle fuel-up
var s5 = JSON.parse(sandbox.doGet({ parameter: { pin: '4321' } }).text).state;
assert.ok(/docs\.google\.com/.test(s5.sheetUrl));
var hay = s5.clients.filter(function (c) { return c.name === 'Haystack'; })[0];
assert.ok(hay.fills && hay.fills.length >= 1 && hay.fills[0].productId, 'client carries its fill-ups');
var fu = GB.resolve(GB.parse('188 fuel up 64.3 gals', s5), s5);
out = post({ entries: [{ id: 'Efu1', ts: '2026-12-26T16:00:00Z', raw: '188 fuel up 64.3 gals', cmd: fu.cmd }] });
assert.equal(out.results[0].status, 'ok');
var fr = sheets['Events'].data.filter(function (r) { return r[0] === 'Efu1'; })[0];
assert.equal(fr[2], 'FUEL_UP'); assert.equal(fr[8], 64.3); assert.equal(fr[11], '', 'no wagon tank');
var hcmd = GB.resolve(GB.parse('SALE unl 44 to haystack 12/20/26', s5), s5).cmd;
out = post({ entries: [{ id: 'Ehi1', ts: '2026-12-26T16:05:00Z', raw: 'SALE unl 44 to haystack 12/20/26', cmd: hcmd }] });
assert.equal(out.results[0].status, 'ok');
var s6 = JSON.parse(sandbox.doGet({ parameter: { pin: '4321' } }).text).state;
var hay6 = s6.clients.filter(function (c) { return c.name === 'Haystack'; })[0];
assert.ok(hay6.fills.some(function (f) { return f.past && /^2026-12-20/.test(f.ts) && f.gallons === 44; }), 'past fill-up in History');
console.log('\nBackend checks passed. Events written:');
sheets['Events'].data.slice(1).forEach(function (r) { console.log('  ' + [r[0], r[2], r[4], r[6], r[8], r[11], r[12], r[15], r[17]].join(' | ')); });
