// Runs Chief's 15 example entries through the core and checks the results.
// Usage: node test/core.test.js
var GB = require('../core.js');
var assert = require('assert');

function freshState() {
  return {
    products: [
      { id: 'P01', code: 'UNL', name: 'gas', aliases: ['unleaded', 'gasoline'], fuelId: 'F01' },
      { id: 'P02', code: 'HF1', name: 'kerosene', aliases: ['kero', 'k', 'K2'], fuelId: 'F02' },
      { id: 'P03', code: 'B5', name: 'auto diesel', aliases: ['clear diesel', 'CD'], fuelId: 'F03' },
      { id: 'P04', code: 'PUC', name: 'puc diesel', aliases: [], fuelId: 'F03' },
      { id: 'P05', code: 'OR', name: 'off road diesel', aliases: ['off-road', 'dyed diesel', 'DD'], fuelId: 'F04' },
      { id: 'P06', code: 'HF2', name: 'heating oil', aliases: [], fuelId: 'F04' },
      { id: 'P07', code: 'E10', name: 'e10', aliases: ['ethanol gasoline'], fuelId: 'F05' }
    ],
    fuels: { F01: { code: 'UNL', cls: 'gasoline' }, F02: { code: 'K2', cls: 'distillate' }, F03: { code: 'CD', cls: 'distillate' },
             F04: { code: 'DD', cls: 'distillate' }, F05: { code: 'E10', cls: 'gasoline' } },
    prices: { P01: [5.349, 5.309, 5.269], P02: [5.999, 5.959, 5.919], P05: [5.999, 5.959, 5.919], P06: [6.099, 6.059, 6.019] },
    tiers: [0, 100, 400.001],
    vehicles: [{ id: 'V01', unit: '188', type: 'Tank wagon' }, { id: 'V02', unit: '', type: 'Tank wagon' },
               { id: 'V03', unit: '', type: 'Pickup' }, { id: 'V04', unit: '', type: 'One-ton' }],
    wagon: { vehicleId: 'V01', tanks: { T1: { gal: 0, cap: 650 }, T2: { gal: 0, cap: 250 }, T3: { gal: 0, cap: 950 } }, hoses: {} },
    clients: [], ctanks: [], clockedIn: false, milesToday: {}
  };
}

var state = GB.recode(freshState());   // the fixture has the old codes, like the sheet before 2026-12-31
var TS = '2026-12-14T14:00:00Z';
function run(text, answers) {
  var cmd = GB.parse(text, state);
  assert.ok(cmd, 'did not parse: ' + text);
  var r = GB.resolve(cmd, state, TS);
  answers = answers || {};
  while (r.ask) {
    assert.ok(r.ask.field in answers, 'unexpected question for "' + text + '": ' + r.ask.question);
    cmd = r.cmd; cmd[r.ask.field] = answers[r.ask.field];
    r = GB.resolve(cmd, state, TS);
  }
  GB.apply(r.cmd, state, TS);
  console.log(('  ' + text).padEnd(52) + '→ ' + r.line + (r.warnings.length ? '  [' + r.warnings.join(' | ') + ']' : ''));
  return r;
}

console.log('Chief\'s example day (reordered into a real day):');
assert.equal(run('Clock').cmd.type, 'TIME_IN');
var m1 = run('188 mileage 644599'); assert.equal(m1.cmd.milesKind, 'START'); assert.equal(m1.cmd.vehicleId, 'V01');
run('200 unl to t2');
run('500 or to t3');
run('150 k to t1');
assert.equal(state.wagon.tanks.T1.fuelId, 'F02');
var s1 = run('Cs 100 hf2 to haystack $678.90');
assert.equal(s1.cmd.tank, 'T3', 'HF2 comes from DD, only T3 holds DD');
assert.ok(s1.isNewClient);
assert.ok(s1.warnings.some(function (w) { return /Price sheet says \$605.90/.test(w); }));
assert.equal(s1.chips.length, 4, 'address, phone, tank capacity chips for a new client (no tank status: will-call by default)');
assert.ok(!s1.chips.some(function (c) { return /status/.test(c.label); }));
run('Cs 267 or to haystack $1232.12');
assert.equal(state.wagon.tanks.T3.gal, 133);
assert.equal(state.clients.length, 1, 'second Haystack sale matched the same client');
var n1 = run('Note haystack or tank is red'); assert.equal(n1.cmd.text, 'Red');
var n2 = run('Note haystack k tank is behind shed'); assert.ok(n2.cmd.newTank);
run('Ds 105 unl to sunrise builders $699.19');
assert.equal(state.wagon.tanks.T2.gal, 95);
run('Add vehicle pickup');
run('Add vehicle one ton');
var w1 = run('Pickup pick up oil order at the dalles');
assert.equal(w1.cmd.vehicleId, 'V03'); assert.equal(w1.cmd.task, 'pick up oil order');
var w2 = run('One ton drop off hydraulic oil tote at haystack');
assert.equal(w2.cmd.vehicleId, 'V04'); assert.ok(w2.cmd.clientId);
var a1 = run('Set t1 to 200 or');
assert.equal(state.wagon.tanks.T1.fuelId, 'F04'); assert.equal(a1.cmd.gap, 50);
var m2 = run('188 mileage 695933'); assert.equal(m2.cmd.milesKind, 'END');
assert.equal(run('Clock').cmd.type, 'TIME_OUT');

console.log('\nWhich tank? (T1 and T3 both hold DD now):');
var cmd = GB.parse('cs 50 or to haystack 297.95', state);
var r = GB.resolve(cmd, state, TS);
assert.equal(r.ask.field, 'tank');
assert.deepEqual(r.ask.options.map(function (o) { return o.value; }), ['T1', 'T3']);
console.log('  asks: ' + r.ask.question + ' ' + r.ask.options.map(function (o) { return '[' + o.label + ']'; }).join(' '));

console.log('\nNo hose given:');
r = GB.resolve(GB.parse('25 unl to sunrise builders t2', state), state, TS);
assert.equal(r.ask.field, 'hose');
console.log('  asks: ' + r.ask.question + ' ' + r.ask.options.map(function (o) { return '[' + o.label + ']'; }).join(' '));

console.log('\nHose contamination warning:');
r = GB.resolve(GB.parse('ds 40 or to haystack t3', state), state, TS);
assert.ok(!r.ask, 'a sale never asks about the hose');
assert.ok(r.warnings.some(function (w) { return /DS hose holds UL \(gasoline\)/.test(w); }));
assert.ok(r.warnings.some(function (w) { return /About 10 gal UL from the DS hose went into Haystack's tank/.test(w); }));
console.log('  ' + r.warnings.join(' | '));

console.log('\nChips and client details:');
r = run('Haystack address: 4410 Fivemile Rd, The Dalles OR');
assert.equal(state.clients[0].address, '4410 Fivemile Rd, The Dalles OR');
r = run('Haystack or tank status: keep fill');
r = run('haystack hf2 tank capacity: 500');
r = run('Haystack phone: 541-555-0100');
console.log('  remaining chips: ' + r.chips.map(function (c) { return c.label; }).join(', '));
r = run('Pickup unit #: 214');
assert.equal(state.vehicles[2].unit, '214');
r = run('price hf1 6.019 5.979 5.939');
assert.deepEqual(state.prices.P02, [6.019, 5.979, 5.939]);

console.log('\nDay 1 fixes:');
var mm = GB.parse('188 mileage 263673.5', state); assert.equal(mm.type, 'MILES'); assert.equal(mm.odometer, 263673.5);
mm = GB.parse('end 188 mileage 263720.1', state); assert.equal(mm.milesKind, 'END'); assert.equal(mm.unit, '188');
mm = GB.parse('188 mileage start 263,673', state); assert.equal(mm.milesKind, 'START'); assert.equal(mm.odometer, 263673);
mm = GB.parse('mileage: 263673.5', state); assert.equal(mm.odometer, 263673.5);
assert.equal(GB.companyRound(113.456), 113.46); assert.equal(GB.companyRound(113.455), 113.45);
assert.equal(GB.companyRound(113.4559), 113.45); assert.equal(GB.saleTotal(6.069, 101.4), 615.40);
var pr = GB.parse('unl prices 4.999, 4.959, 4.919', state); assert.deepEqual(pr.prices, [4.999, 4.959, 4.919]);
var gn = GB.parse('haystack gate code: 1234', state); assert.equal(gn.type, 'NOTE'); assert.equal(gn.text, 'Gate code: 1234');
// custom price
state.wagon.hoses.CS = 'F04';
var cpr = run('cs 50 or to haystack @5.10 t3');
assert.ok(cpr.cmd.customPrice); assert.equal(cpr.cmd.amount, 255); assert.ok(/Custom price/.test(cpr.cmd.note));
cpr = GB.resolve(GB.parse('cs 101.4 or to haystack @6.069 $615.39 t3', state), state, TS);
assert.ok(cpr.warnings.some(function (w) { return /\$615\.40/.test(w); }), 'one-cent difference is flagged');
// hose cycling is its own entry: CS holds DD; push it into T3 using K2 from T1
run('100 k to t1');
state.wagon.hoses.CS = 'F04';
var t1 = state.wagon.tanks.T1.gal, t3 = state.wagon.tanks.T3.gal;
['cycle CS into t3 with t1', 'cycle cs t1 to t3', 'cycle cs to t3 from t1'].forEach(function (t) {
  var cc = GB.parse(t, state); assert.equal(cc.type, 'HOSE_CYCLE', t); assert.equal(cc.tank, 'T3', t); assert.equal(cc.srcTank, 'T1', t);
});
var cy = run('cycle CS into t3 with t1');
assert.equal(state.wagon.tanks.T3.gal, t3 + 10); assert.equal(state.wagon.tanks.T1.gal, t1 - 10); assert.equal(state.wagon.hoses.CS, 'F02');
assert.equal(GB.parse('cycle ds into t1 with t3 9.5', state).gallons, 9.5);
cy = GB.resolve(GB.parse('cycle cs into t2 with t1', state), state, TS);
assert.ok(cy.warnings.some(function (w) { return /Nothing changes/.test(w); }), 'hose already holds the source fuel');
// a sale without cycling: tank drops by the sale only, hose takes the sale fuel
state.wagon.hoses.CS = 'F04'; t1 = state.wagon.tanks.T1.gal;
var hb = run('cs 20 k to haystack t1');
assert.equal(state.wagon.tanks.T1.gal, t1 - 20); assert.equal(state.wagon.hoses.CS, 'F02');
// new client
var nc = run('new client Palmer - Shop');
assert.equal(nc.cmd.type, 'CLIENT_ADD'); assert.ok(nc.isNewClient); assert.equal(nc.chips.length, 3);
assert.ok(GB.clientByName(state, 'palmer - shop'));
assert.equal(run('new client palmer - shop').line, 'Palmer - Shop · already on file');
run('cs holds 12'); assert.equal(GB.hoseVol(state, 'CS'), 12);
assert.equal(GB.cityOf('2969 sw ford ln, culver'), 'Culver'); assert.equal(GB.cityOf('12 Main St, Redmond, OR 97756'), 'Redmond');

// round 3: new client with details, plus codes, will-call default, day log
var jn = run('new client John Smith 38225 merrill rd, brothers oregon. phone 541-306-9359. charge to big foot rentals');
assert.equal(jn.cmd.clientName, 'John Smith'); assert.equal(jn.cmd.address, '38225 merrill rd, brothers oregon');
assert.equal(jn.cmd.phone, '541-306-9359'); assert.deepEqual(jn.cmd.notes, ['Billing: big foot rentals']);
assert.equal(jn.chips.length, 1); assert.ok(jn.openClient);
var john = GB.clientByName(state, 'john smith'); assert.equal(john.address, '38225 merrill rd, brothers oregon');
var ml = run('new client Rocky Road\n1300 eureka st\ngate 4411');
assert.equal(ml.cmd.clientName, 'Rocky Road'); assert.equal(ml.cmd.address, '1300 eureka st'); assert.deepEqual(ml.cmd.notes, ['Gate code: 4411']);
var pc = run('john smith plus code: 84mxvj89+j2');
assert.equal(pc.cmd.type, 'CLIENT_FIELD'); assert.equal(pc.cmd.field, 'plusCode'); assert.equal(pc.cmd.value, '84MXVJ89+J2');
assert.equal(john.plusCode, '84MXVJ89+J2'); assert.equal(john.pinSrc, 'plus'); assert.ok(Math.abs(john.lat - 43.8666) < 0.001);
assert.equal(GB.navTarget(john), '84MXVJ89+J2', 'navigate goes to the plus code, address stays');
assert.equal(john.address, '38225 merrill rd, brothers oregon');
assert.equal(run('john smith pin 84MXVJ89+J2').cmd.field, 'plusCode');
assert.equal(GB.navTarget({ plusCode: 'VJ89+J2', address: '1 Main St, Brothers' }), 'VJ89+J2 Brothers');
assert.equal(GB.navTarget({ address: '1 Main St', lat: 44, lng: -121 }), '1 Main St', 'address beats a pin (Chief, 2026-12-26)');
assert.equal(GB.navTarget({ lat: 44, lng: -121 }), '44,-121', 'a pin when there is nothing else');
run('ds 5 unl to john smith $25'); 
assert.equal(john.lat < 44, true, 'a sale GPS pin does not replace a plus code');
var jt = state.ctanks.filter(function (t) { return t.clientId === john.id; })[0];
assert.equal(jt.status, 'Will-call', 'tanks are will-call by default');
assert.equal(GB.parse('what a nice day', state), null, 'free text does not become a work entry on the phone');
var wk = run('pickup drop off 2 cases DEF at the shop');
assert.equal(wk.cmd.type, 'WORK'); assert.equal(wk.line, 'WORK · 214 · Drop off 2 cases DEF at The Shop');
assert.equal(run('one ton picked up 3 drums from Haystack').cmd.place, 'Haystack');
assert.equal(GB.parse('188 drop off 2 cases at the shop', state), null, 'tank wagons are not work vehicles');
assert.equal(GB.parse('pickup to the dalles to pick up oil order', state), null, 'old to/to form retired');
assert.equal(GB.parse('work hauled trash', state), null);

// Fuel codes, 2026-12-31: old sheet, old backend or old saved copy in, new codes out; both are accepted when typed
(function () {
  var s = GB.recode(freshState());
  assert.deepEqual(['F05', 'F01', 'F03', 'F04', 'F02'].map(function (f) { return GB.fuelCode(s, f); }), ['ULE', 'UL', 'DC', 'DD', 'LSD1']);
  assert.deepEqual(s.products.map(function (p) { return p.code; }), ['UNL', 'HF1', 'B5', 'PUC', 'OR', 'HF2', 'E10'], 'product codes stay');
  assert.equal(JSON.stringify(GB.recode(JSON.parse(JSON.stringify(s)))), JSON.stringify(s), 'running it twice changes nothing');
  assert.equal(GB.recode(null), null);
  [['ul', 'unl', 'F01'], ['ule', 'e10', 'F05'], ['lsd1', 'k2', 'F02'], ['LSD', 'K2', 'F02'], ['dc', 'cd', 'F03'], ['dd', 'DD', 'F04']].forEach(function (x) {
    [['200 # to t1', 'LOAD'], ['set t1 to 110 #', 'ADJUST_TANK'], ['set cs to #', 'ADJUST_HOSE'],
     ['# price 6.109 6.069 6.029', 'PRICE'], ['price # 6.109 6.069 6.029', 'PRICE'],
     ['cs 20 # to haystack', 'SALE'], ['SALE # 20 gal $100.00 to haystack', 'SALE'], ['add tank haystack #', 'TANK_ADD']].forEach(function (f) {
      var a = GB.parse(f[0].replace('#', x[0]), s), b = GB.parse(f[0].replace('#', x[1]), s);
      assert.ok(a && a.type === f[1], 'did not parse: ' + f[0].replace('#', x[0]));
      assert.deepEqual(a, b, f[0] + ' ' + x[0]);
      assert.equal(GB.productById(s, a.productId).fuelId, x[2]);
    });
  });
  // Stock Control from a backend that still has the old codes (or an old order list over a renamed sheet)
  var d = GB.recode({ dayLogs: [{ day: 'x', fuels: ['E10', 'UNL', 'CD', 'DD', 'K2', 'UL', 'LSD1'], before: { UNL: 0, UL: 95, K2: 10 }, loads: [{ CD: 5 }],
    toAccount: {}, retained: {}, billed: {}, accounted: {}, overShort: {} }] }).dayLogs[0];
  assert.deepEqual(d.fuels, ['ULE', 'UL', 'DC', 'DD', 'LSD1']);
  assert.deepEqual([d.before, d.loads], [{ UL: 95, LSD1: 10 }, [{ DC: 5 }]]);
})();

// Day log: the company's in/out sheet (numbers from the Ontology "day log" example)
var F = { F05: { code: 'ULE' }, F01: { code: 'UL' }, F03: { code: 'DC' }, F04: { code: 'DD' }, F02: { code: 'LSD1' } };
var H = 3600e3, D0 = Date.UTC(2026, 11, 20, 18), D1 = Date.UTC(2026, 11, 21, 16);
var dl = GB.dayLog([
  { ts: D0, type: 'ADJUST_TANK', vehicle: 'V01', tank: 'T1', fuelId: 'F02', gal: 100 },
  { ts: D0 + 1, type: 'ADJUST_TANK', vehicle: 'V01', tank: 'T2', fuelId: 'F01', gal: 100 },
  { ts: D0 + 2, type: 'ADJUST_TANK', vehicle: 'V01', tank: 'T3', fuelId: 'F04', gal: 100 },
  { ts: D1, type: 'MILES', vehicle: 'V01', odo: 100000, milesKind: 'START' },
  { ts: D1 + 60000, type: 'LOAD', vehicle: 'V01', tank: 'T2', fuelId: 'F01', gal: 100 },
  { ts: D1 + 120000, type: 'LOAD', vehicle: 'V01', tank: 'T3', fuelId: 'F04', gal: 150 },
  { ts: D1 + H, type: 'SALE', vehicle: 'V01', tank: 'T2', fuelId: 'F01', gal: 113 },
  { ts: D1 + 2 * H, type: 'SALE', vehicle: 'V01', tank: 'T3', fuelId: 'F04', gal: 172 },
  { ts: D1 + 3 * H, type: 'MILES', vehicle: 'V01', odo: 100190, milesKind: 'END' }
], { fuels: F, vehicleId: 'V01', dayOf: function (ms) { return new Date(ms).toISOString().slice(0, 10); } });
var d21 = dl[dl.length - 1];
assert.equal(d21.day, '2026-12-21');
assert.deepEqual(d21.fuels, ['ULE', 'UL', 'DC', 'DD', 'LSD1']);
assert.deepEqual([d21.before.UL, d21.before.DD, d21.before.LSD1], [100, 100, 100]);
assert.deepEqual(d21.loads, [{ UL: 100, DD: 150 }], 'two loads two minutes apart are one trip');
assert.deepEqual([d21.toAccount.UL, d21.toAccount.DD, d21.toAccount.LSD1], [200, 250, 100]);
assert.deepEqual([d21.retained.UL, d21.retained.DD, d21.retained.LSD1], [87, 78, 100]);
assert.deepEqual([d21.accounted.UL, d21.accounted.DD, d21.accounted.LSD1], [200, 250, 100]);
assert.deepEqual([d21.overShort.UL, d21.overShort.DD, d21.overShort.LSD1, d21.overShort.ULE], [0, 0, 0, 0]);
assert.deepEqual([d21.milesStart, d21.milesEnd], [100000, 100190]);
// a gauge reading that doesn't match the log shows as short
var dl2 = GB.dayLog([
  { ts: D0, type: 'ADJUST_TANK', vehicle: 'V01', tank: 'T2', fuelId: 'F01', gal: 100 },
  { ts: D1, type: 'LOAD', vehicle: 'V01', tank: 'T2', fuelId: 'F01', gal: 100 },
  { ts: D1 + 5 * H, type: 'LOAD', vehicle: 'V01', tank: 'T2', fuelId: 'F01', gal: 50 },
  { ts: D1 + 6 * H, type: 'ADJUST_TANK', vehicle: 'V01', tank: 'T2', fuelId: 'F01', gal: 245 }
], { fuels: F, vehicleId: 'V01', dayOf: function (ms) { return new Date(ms).toISOString().slice(0, 10); } });
var e21 = dl2[dl2.length - 1];
assert.equal(e21.loads.length, 2, 'loads hours apart are separate trips');
assert.equal(e21.overShort.UL, -5);

// round 4: Tuesday's misreads, calculator sales, delete client
var tb = GB.parse('383.7 or to haystack, cs, for $1799.17', state);
assert.equal(tb.hose, 'CS'); assert.equal(tb.amount, 1799.17); assert.ok(tb.clientId, '"cs," and "for" are not part of the name');
var cs1 = GB.parse('SALE UNL 200 gal $951.80', state);
assert.equal(cs1.type, 'SALE'); assert.equal(cs1.gallons, 200); assert.equal(cs1.amount, 951.8); assert.equal(cs1.clientId, null); assert.equal(cs1.clientName, null);
var cr1 = GB.resolve(cs1, state); assert.equal(cr1.ask.field, 'clientId', 'no client: it asks which');
assert.equal(GB.parse('sale or 106.63 gal $500 to haystack cs', state).hose, 'CS');
assert.ok(GB.parse('sale or 106.63 gal $500 to haystack', state).clientId);
var dc = run('delete client palmer - shop'); assert.equal(dc.cmd.type, 'CLIENT_DELETE');
assert.ok(!GB.clientByName(state, 'palmer - shop'), 'gone from the phone');

// round 5: "sky service. ds pump", hose before SALE, $/gal in the line, address here, fuel up, note chip
var sk = GB.parse('SALE UNL 44 gal $211.16 to haystack. ds pump', state);
assert.equal(sk.hose, 'DS'); assert.ok(sk.clientId, '". ds pump" is not part of the name');
var sk2 = GB.parse('cs SALE OR 245.6 gal $1151.62 to haystack', state);
assert.equal(sk2.type, 'SALE'); assert.equal(sk2.hose, 'CS'); assert.equal(sk2.gallons, 245.6);
var skr = GB.resolve(GB.parse('cs SALE UNL 44 gal $235.36 to haystack t2', state), state);
assert.ok(/^SALE · Haystack · UNL @ 5\.349 · 44 gal · \$235\.36/.test(skr.line), skr.line);
assert.equal(skr.chips[skr.chips.length - 1].label, 'Add note');
assert.equal(skr.chips[skr.chips.length - 1].fill, 'note Haystack ');
assert.equal(GB.parse('haystack address here', state).type, 'CLIENT_PIN');
assert.equal(GB.parse('haystack pin here', state).type, 'CLIENT_PIN');
var fu1 = GB.parse('188 fuel up 64.3gals', state), fu2 = GB.parse('fuel up 188 64.3 gals', state);
assert.equal(fu1.type, 'FUEL_UP'); assert.equal(fu1.vehicleId, 'V01'); assert.equal(fu1.gallons, 64.3);
assert.deepEqual(fu2, fu1);
assert.ok(/^FUEL UP · .*64\.3 gal/.test(GB.resolve(fu1, state).line));
assert.equal(GB.navTarget({ plusCode: 'XJHQ+J6W', address: '60005 Cinder Butte Rd, #1' }).indexOf('#'), -1, 'no "#1" after the plus code');

assert.equal(GB.navTarget({ plusCode: 'XJHQ+J6W', address: '60005 Cinder Butte Rd, #1, Bend, OR 97702' }), 'XJHQ+J6W Bend');
assert.equal(GB.navTarget({ address: '60005 Cinder Butte Rd, #1', lat: 44, lng: -121 }), '60005 Cinder Butte Rd', 'address beats a pin; unit dropped');
assert.equal(GB.mapsAddress('123 Main St Apt 4, Redmond'), '123 Main St, Redmond');
// History + Add starts "SALE | to <client>"; a sale with a date is a past sale (History only)
var N = Object.assign({}, state, { now: '2026-12-26T12:00:00' });
var hs0 = JSON.stringify(state.wagon);
assert.equal(GB.parse('SALE unl 44 to haystack', N).type, 'SALE', 'no date: a sale now');
assert.equal(GB.parse('SALE 44 unl to haystack', N).type, 'SALE');
var hs = GB.parse('SALE unl 44 to haystack 12/20', N);
assert.equal(hs.type, 'HISTORY'); assert.equal(hs.fillDate, '2026-12-20'); assert.equal(hs.gallons, 44); assert.ok(hs.clientId);
assert.equal(GB.parse('cs 245.6 or to haystack on dec 20 $1151.62', N).fillDate, '2026-12-20');
assert.equal(GB.parse('cs 245.6 or to haystack 20 dec', N).amount, null);
assert.equal(GB.parse('SALE unl 44 to haystack 12/28', N).fillDate, '2025-12-28', 'no year: the last one that has happened');
assert.equal(GB.parse('note haystack gate opens 12/20', N).type, 'NOTE', 'dates elsewhere are left alone');
var hr = run('SALE unl 44 to haystack 12/20/26');
assert.ok(/^PAST SALE · Haystack · UNL @ 5\.349 · 44 gal · \$235\.36 · 2026-12-20/.test(hr.line), hr.line);
assert.equal(JSON.stringify(state.wagon), hs0, 'wagon untouched');
console.log('\nThings the phone hands to Claude:');
['dropped 2 cases def at the shop', 'Hank called, wants a fill on the red tank next week'].forEach(function (t) {
  assert.equal(GB.parse(t, state), null);
  console.log('  ' + t);
});
console.log('\nAll checks passed.');
