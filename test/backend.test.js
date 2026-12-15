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
  SpreadsheetApp: { getActive: function () { return { getSheetByName: function (n) { return sheets[n]; }, getSpreadsheetTimeZone: function () { return 'America/Los_Angeles'; } }; }, flush: function () {} },
  Utilities: { formatDate: function (d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); } },
  PropertiesService: { getScriptProperties: function () { return { getProperty: function (k) { return props[k] || null; }, setProperty: function (k, v) { props[k] = v; }, deleteProperty: function (k) { delete props[k]; } }; } },
  Maps: { newGeocoder: function () { return { setRegion: function () { return this; }, geocode: function () { return { results: [{ geometry: { location: { lat: 44.5, lng: -121.2 } } }] }; } }; } },
  LockService: { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: function (t) { return { text: t, setMimeType: function () { return this; } }; } },
  UrlFetchApp: { fetch: function (url, opt) {
    var body = JSON.parse(opt.payload);
    sandbox.lastClaude = body;
    return { getContentText: function () { return JSON.stringify({ content: [{ type: 'text', text: '{"lines":["pickup to the shop to drop 2 cases DEF"]}' }] }); } };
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
out = post({ entries: [{ id: 'Eccc', ts: '2026-12-14T17:00:00Z', raw: 'dropped 2 cases of def at the shop in the pickup', cmd: null }] });
assert.equal(out.results[0].status, 'ok');
props.ANTHROPIC_API_KEY = 'test';
out = post({ entries: [{ id: 'Eddd', ts: '2026-12-14T17:05:00Z', raw: 'dropped 2 cases of def at the shop in the pickup', cmd: null }] });
assert.equal(out.results[0].readAs, 'pickup to the shop to drop 2 cases DEF');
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
// CS holds DD; a K2 sale through CS from T2? use UNL from T2 so the hose fuel differs
out = post({ entries: [{ id: 'Ekkk', ts: '2026-12-14T17:30:00Z', raw: 'cs 20 unl to haystack $106.98', cmd: null }] });
assert.equal(out.results[0].status, 'pending');
assert.equal(out.state.pending[0].ask.field, 'hoseFate');
out = post({ resolves: [{ id: 'Ekkk', field: 'hoseFate', value: 'back' }] });
assert.equal(out.results[0].items[0].ask.field, 'backTank', 'two DD tanks: asks which one');
out = post({ resolves: [{ id: 'Ekkk', field: 'backTank', value: 'T3' }] });
assert.equal(out.results[0].status, 'ok', JSON.stringify(out.results[0]));
var evs = sheets['Events'].data;
var types = evs.slice(-3).map(function (x) { return x[0] + ':' + x[2] + ':' + x[11] + ':' + x[8]; });
assert.deepEqual(types, ['Ekkk:SALE:T2:20', 'Ekkk-r:HOSE_RETURN:T3:10', 'Ekkk-f:HOSE_FILL:T2:10']);
assert.equal(props.pending_Ekkk, undefined, 'saved command cleaned up');
var sc = GB.parse('ds 10 unl to haystack $53.49', out.state); var sr = GB.resolve(sc, out.state);
sr.cmd.lat = 44.51; sr.cmd.lng = -121.22; sr.cmd.clientName = 'Haystack';
out = post({ entries: [{ id: 'Elll', ts: '2026-12-14T17:40:00Z', raw: 'ds 10 unl to haystack $53.49', cmd: sr.cmd }] });
assert.deepEqual([sheets['Clients'].cell(2, 16), sheets['Clients'].cell(2, 18)], [44.51, 'gps']);
assert.equal(out.state.clients[0].pinSrc, 'gps');
post({ voids: ['Ekkk'] });
assert.equal(evs[evs.length - 2][15], 'VOID', 'pump-back rows voided with their sale');

// 6. Void
out = post({ voids: ['Eccc'] });
assert.equal(sheets['Events'].data[3][15], 'VOID');

// 7. Wrong PIN
assert.equal(JSON.parse(sandbox.doGet({ parameter: { pin: '0000' } }).text).error, 'bad-pin');
console.log('\nBackend checks passed. Events written:');
sheets['Events'].data.slice(1).forEach(function (r) { console.log('  ' + [r[0], r[2], r[4], r[6], r[8], r[11], r[12], r[15], r[17]].join(' | ')); });
