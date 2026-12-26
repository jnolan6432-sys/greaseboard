// Calculator: product buttons are prices that need a coefficient; the coefficient picks the tier.
var assert = require('assert');
global.GB = require('../core.js');
var C = require('../calc.js');
var state = {
  tiers: [0, 100, 400.001],
  products: [{ id: 'P01', code: 'UNL' }, { id: 'P05', code: 'OR' }],
  prices: { P01: [4.799, 4.759, 4.719], P05: [4.729, 4.689, 4.649] }
};
function T(s) {
  return s.split(' ').map(function (x) {
    if (x === 'UNL') return { t: 'fuel', id: 'P01' };
    if (x === 'OR') return { t: 'fuel', id: 'P05' };
    if (C.OPS[x]) return { t: 'op', s: x };
    if (x === '@') return { t: 'at', s: '@' };
    return { t: 'num', s: x };
  });
}
function ev(s, o) { return C.evaluate(T(s), state, o); }
assert.equal(ev('UNL 200').text, '951.80');
assert.equal(ev('UNL 99').text, '475.10');
assert.equal(ev('200 UNL').text, '951.80');
assert.equal(ev('UNL × 200').text, '951.80');
assert.equal(ev('500 ÷ OR').text, '106.63');
assert.equal(C.command(ev('UNL 200'), state), 'SALE UNL 200 gal $951.80');
assert.equal(C.command(ev('500 ÷ OR'), state), 'SALE OR 106.63 gal $500.00');
assert.ok(ev('UNL').error, 'a product alone needs a number');
assert.ok(/needs a number/.test(ev('UNL').error));
assert.equal(ev('7 × 8').text, '56');
assert.equal(ev('10 ÷ 4').text, '2.5');
assert.equal(ev('1 + 2 × 3').text, '7');
assert.equal(ev('UNL 200 + UNL 99').text, '1426.90');
assert.equal(C.command(ev('UNL 200 + UNL 99'), state), '1426.90', 'two sales added: just the number');
// division at a tier line: $470 of OR fits <100 (99.39) and 100-400 (100.23)
var tie = ev('470 ÷ OR');
assert.equal(tie.text, '100.23'); assert.ok(tie.tieNote);   // lower price wins (Chief, 2026-12-24)
assert.equal(ev('470 ÷ OR', { divTie: 'fewer' }).text, '99.39');
// big orders land in the top tier both ways
assert.equal(ev('UNL 500').text, '2359.50');
assert.equal(ev('2359.50 ÷ UNL').text, '500.00');
// @ dispatch price replaces the tiers, both ways
assert.equal(ev('UNL 200 @ 5.10').text, '1020.00');
assert.equal(C.command(ev('UNL 200 @ 5.10'), state), 'SALE UNL 200 gal $1020.00 @5.1');
assert.equal(ev('500 ÷ UNL @ 5.10').text, '98.04');
assert.equal(C.command(ev('500 ÷ UNL @ 5.10'), state), 'SALE UNL 98.04 gal $500.00 @5.1');
assert.ok(ev('200 @ 5.10').error, '@ needs a product');
// translation line: products shown as the $/gal used
assert.equal(C.translate(T('UNL 44'), state), '4.799 × 44');
assert.equal(C.translate(T('UNL 44 +'), state), '4.799 × 44 +');
assert.equal(C.translate(T('500 ÷ OR'), state), '500 ÷ 4.689');
assert.equal(C.translate(T('UNL 200 @ 5.10'), state), '5.10 × 200');
assert.equal(C.translate(T('UNL'), state), '');
assert.equal(C.translate(T('7 × 8'), state), '');
console.log('Calculator checks passed.');
