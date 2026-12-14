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

var state = freshState();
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
assert.equal(s1.chips.length, 6, 'all six missing-info chips for a new client');
run('Cs 267 or to haystack $1232.12');
assert.equal(state.wagon.tanks.T3.gal, 133);
assert.equal(state.clients.length, 1, 'second Haystack sale matched the same client');
var n1 = run('Note haystack or tank is red'); assert.equal(n1.cmd.text, 'Red');
var n2 = run('Note haystack k tank is behind shed'); assert.ok(n2.cmd.newTank);
run('Ds 105 unl to sunrise builders $699.19');
assert.equal(state.wagon.tanks.T2.gal, 95);
run('Add vehicle pickup');
run('Add vehicle one ton');
var w1 = run('Pickup to the dalles to pick up oil order');
assert.equal(w1.cmd.vehicleId, 'V03'); assert.equal(w1.cmd.task, 'pick up oil order');
var w2 = run('One ton to haystack to drop hydraulic oil tote');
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
assert.ok(r.warnings.some(function (w) { return /DS hose last ran UNL \(gasoline\)/.test(w); }));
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

console.log('\nThings the phone hands to Claude:');
['dropped 2 cases def at the shop', 'Hank called, wants a fill on the red tank next week'].forEach(function (t) {
  assert.equal(GB.parse(t, state), null);
  console.log('  ' + t);
});
console.log('\nAll checks passed.');
