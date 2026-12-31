// Pump clock: gallons from time × rate, target beeps, hold/resume, and correcting the rate from the truck meter.
var assert = require('assert');
var P = require('../pump.js');
var MIN = 60000, c = P.fresh();

assert.equal(P.text(P.gallons(c, 45, 0)), '0000.0');
P.go(c, 45, 1000);
assert.equal(P.gallons(c, 45, 1000 + 2 * MIN), 90);
P.stop(c, 1000 + 2 * MIN);
assert.equal(P.gallons(c, 45, 99 * MIN), 90, 'Stop holds the count');
P.go(c, 45, 100 * MIN);
assert.equal(P.gallons(c, 45, 101 * MIN), 135, 'Go picks it back up');
assert.equal(P.gallons(c, 45, 99 * MIN), 90, 'a clock change never runs the count backwards');
assert.equal(P.gallons(c, 45, 1e9), 9999.9);

// target: early warning 10 gal before, alarm at it, once each
c = P.fresh(); P.setTarget(c, 100); P.go(c, 60, 0);          // 1 gal a second
assert.equal(P.due(c, 60, 89900), null);
assert.equal(P.due(c, 60, 90000), 'warn'); assert.equal(P.due(c, 60, 90100), null);
assert.equal(P.due(c, 60, 100000), 'alarm'); assert.equal(P.due(c, 60, 101000), null);
P.stop(c, 101000); P.go(c, 60, 200000); assert.equal(P.due(c, 60, 201000), null, 'topping off past the target stays quiet');
P.setTarget(c, 120); assert.equal(P.due(c, 60, 201000), null); assert.equal(P.due(c, 60, 209000), 'warn', 'a new target sounds again');
P.setTarget(c, 50); assert.equal(P.due(c, 60, 209100), 'alarm', 'a target already passed');
c = P.fresh(); P.setTarget(c, 100); P.go(c, 60, 0); assert.equal(P.due(c, 60, 150000), 'alarm', 'phone was asleep through both marks');
c = P.fresh(); P.setTarget(c, 8); P.go(c, 60, 0); assert.equal(P.due(c, 60, 1000), null); assert.equal(P.due(c, 60, 8000), 'alarm');
P.setTarget(c, NaN); assert.equal(c.target, null);

// rate correction
assert.equal(P.rateFrom(86, 2 * MIN), 43);
assert.equal(P.rateFrom(0, 2 * MIN), null); assert.equal(P.rateFrom(NaN, MIN), null);
assert.equal(P.rateFrom(50, 0), null); assert.equal(P.rateFrom(5000, MIN), null);

// wheels
assert.deepEqual(P.wheels(1234.5, false), [1, 2, 3, 4, 5]);
assert.deepEqual(P.wheels(99.96, false), [0, 1, 0, 0, 0]);
assert.deepEqual(P.wheels(9999.9, true), [9, 9, 9, 9, 9]);
var w = P.wheels(9.95, true);                                  // 9.9 -> 10.0, halfway: three wheels turn together
[0, 0, 0.5, 9.5, 9.5].forEach(function (v, i) { assert.ok(Math.abs(w[i] - v) < 1e-6); });
assert.equal(P.clock(83999), '1:23');
console.log('pump tests passed');
