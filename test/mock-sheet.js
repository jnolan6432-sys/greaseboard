// Runs Code.gs + core.js against an in-memory fake of Google Sheets.
// Formulas are not computed here; the Wagon tab is given fixed values.
// Usage: node test/backend.test.js
var fs = require('fs');
var vm = require('vm');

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
  'BOL': new Sheet('BOL', [['Field', 'Value'], ['Company', 'Example Oil Co.'], ['Address 1', '1 Main St'], ['Address 2', 'Redmond, OR 97756'],
    ['Phone', '541-555-0100'], ['Driver', 'Test Driver'], ['Spill line', 'SPILL RESPONSE: 1-800-555-0100']]),
  'Events': new Sheet('Events', [['Entry ID']]),
  'Fuels': new Sheet('Fuels', [['h'], ['F01', 'UL', 'gasoline', 'gasoline', true], ['F02', 'LSD1', 'kerosene', 'distillate', true],
    ['F03', 'DC', 'clear diesel', 'distillate', true], ['F04', 'DD', 'dyed diesel', 'distillate', true], ['F05', 'ULE', 'e10', 'gasoline', true]]),
  'Products': new Sheet('Products', [['h'], ['P01', 'UNL', 'gas', 'unleaded, gasoline, UL', true], ['P02', 'HF1', 'kerosene', 'kero, k, LSD1, LSD, K2', true],
    ['P03', 'B5', 'auto diesel', 'clear diesel, DC, CD', true], ['P04', 'PUC', 'puc diesel', '', true], ['P05', 'OR', 'off road diesel', 'off-road, dyed diesel, DD', true],
    ['P06', 'HF2', 'heating oil', '', true], ['P07', 'E10', 'e10', 'ethanol gasoline, ULE', true]]),
  'Current prices': new Sheet('Current prices', [['h'], ['P01', 'UNL', '', '', 5.349, 5.309, 5.269, 'UL'], ['P02', 'HF1', '', '', 5.999, 5.959, 5.919, 'LSD1'],
    ['P03', 'B5', '', '', 6.499, 6.459, 6.419, 'DC'], ['P04', 'PUC', '', '', 6.099, 6.059, 6.019, 'DC'], ['P05', 'OR', '', '', 5.999, 5.959, 5.919, 'DD'],
    ['P06', 'HF2', '', '', 6.099, 6.059, 6.019, 'DD'], ['P07', 'E10', '', '', 4.549, 4.509, 4.469, 'ULE']]),
  'Tiers': new Sheet('Tiers', [['h'], ['T1', '', 0], ['T2', '', 100], ['T3', '', 400.001]]),
  'Vehicles': new Sheet('Vehicles', [['h'], ['V01', '188', 'Tank wagon', 'Me', true], ['V02', '', 'Tank wagon', 'Coworker', true],
    ['V03', '', 'Pickup', '', true], ['V04', '', 'One-ton', '', true]]),
  'Wagon': new Sheet('Wagon', [['h'],
    ['V01', '188', 'T1', 650, 'DD', '', 200, '', '', '', '', '', '', 'F04'],
    ['V01', '188', 'T2', 250, 'UL', '', 95, '', '', '', '', '', '', 'F01'],
    ['V01', '188', 'T3', 950, 'DD', '', 133, '', '', '', '', '', '', 'F04'],
    [], ['Vehicle ID', 'Unit', 'Hose'], ['V01', '188', 'DS', '', '', '', 'F01'], ['V01', '188', 'CS', '', '', '', 'F04']]),
  'Clients': new Sheet('Clients', [['h']]),
  'Client tanks': new Sheet('Client tanks', [['h']]),
  'Prices': new Sheet('Prices', [['h']])
};

var props = { PIN: '4321' };
// Mimics the Wagon tab formulas: from the last SET forward, SET + loads - OK sales.
function recomputeWagon() {
  var ev = sheets['Events'].data.slice(1).filter(function (r) { return r[15] === 'OK'; });
  var caps = { T1: 650, T2: 250, T3: 950 }, rows = [['h']];
  ['T1', 'T2', 'T3'].forEach(function (t) {
    var gal = 0, fuel = '';
    ev.forEach(function (r) {
      if (r[11] !== t) return;
      if (r[2] === 'ADJUST_TANK') { gal = r[8]; fuel = r[7] || fuel; }
      if (r[2] === 'LOAD') { gal += r[8]; fuel = r[7]; }
      if (r[2] === 'SALE' || r[2] === 'HOSE_FILL') gal -= r[8];
      if (r[2] === 'HOSE_RETURN') gal += r[8];
    });
    rows.push(['V01', '188', t, caps[t], '', '', gal, '', '', '', '', '', '', fuel]);
  });
  rows.push([]); rows.push(['Vehicle ID', 'Unit', 'Hose']);
  ['DS', 'CS'].forEach(function (h) {
    var f = '';
    ev.forEach(function (r) { if (r[12] === h && (r[2] === 'SALE' || r[2] === 'ADJUST_HOSE' || r[2] === 'HOSE_FILL')) f = r[7]; });
    rows.push(['V01', '188', h, '', '', '', f, 10]);
  });
  sheets['Wagon'].data = rows;
}
var sandbox = {
  console: console,
  SpreadsheetApp: { getActive: function () { return { getSheetByName: function (n) { return sheets[n]; }, getSpreadsheetTimeZone: function () { return 'America/Los_Angeles'; }, getUrl: function () { return 'https://docs.google.com/spreadsheets/d/TEST/edit'; } }; }, flush: function () { recomputeWagon(); } },
  Utilities: { formatDate: function (d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); } },
  PropertiesService: { getScriptProperties: function () { return { getProperty: function (k) { return props[k] || null; }, setProperty: function (k, v) { props[k] = v; }, deleteProperty: function (k) { delete props[k]; } }; } },
  Maps: { newGeocoder: function () { return { setRegion: function () { return this; }, geocode: function () { return { results: [{ geometry: { location: { lat: 44.5, lng: -121.2 } } }] }; } }; } },
  LockService: { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: function (t) { return { text: t, setMimeType: function () { return this; } }; } },
  UrlFetchApp: { fetch: function (url, opt) {
    var body = JSON.parse(opt.payload);
    sandbox.lastClaude = body;
    return { getContentText: function () { return JSON.stringify({ content: [{ type: 'text', text: '{"lines":["pickup drop off 2 cases DEF at the shop"]}' }] }); } };
  } },
  Logger: { log: console.log }
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/../core.js', 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/Code.gs', 'utf8'), sandbox);


module.exports = { sandbox: sandbox, sheets: sheets, props: props };
