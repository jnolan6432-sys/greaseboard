/*
 * Greaseboard calculator: an Android-style calculator with a button per product.
 * A product button is a price that always needs a coefficient, and the coefficient picks the tier:
 *   UNL 200   -> 200 gal of UNL at the 100-400 price  (4.759 x 200 = 951.80)
 *   500 ÷ OR  -> how many gallons $500 buys, at the tier those gallons fall in (106.63)
 * Answers use the company rounding. Pure logic here; the screen lives in app.js.
 */
var GBCalc = (function () {
  'use strict';
  var OPS = { '+': 1, '−': 1, '×': 2, '÷': 2 };
  // "@ 5.10" after a product (UNL 200 @ 5.10, 500 ÷ UNL @ 5.10) is a dispatch price: it replaces the tiers.

  function tiers(state) { return state.tiers || [0, 100, 400.001]; }
  function priceAt(state, productId, gallons, ppg) { return ppg != null ? ppg : GB.tierPrice(state, productId, Math.abs(gallons)); }

  // $X ÷ product: the tier whose price gives gallons inside that same tier. Near a tier line two can fit
  // (e.g. $470 of OR is 99.39 gal at the <100 price or 100.23 gal at the 100-400 price).
  // opts.divTie: 'more' (the lower price, Chief's rule 2026-12-24; app default) or 'fewer' (the higher price).
  function divide(state, amount, productId, opts, ppg) {
    if (ppg != null) return { gallons: amount / ppg, ppg: ppg, tier: null, both: false };
    var pr = (state.prices || {})[productId], tl = tiers(state), fits = [];
    if (!pr) return null;
    for (var i = 0; i < tl.length; i++) {
      if (pr[i] == null) continue;
      var g = amount / pr[i], hi = tl[i + 1];
      if (Math.abs(g) >= tl[i] && (hi == null || Math.abs(g) < hi)) fits.push({ gallons: g, ppg: pr[i], tier: i });
    }
    if (!fits.length) return null;
    var pick = fits.length > 1 && !(opts && opts.divTie === 'fewer') ? fits[fits.length - 1] : fits[0];
    pick.both = fits.length > 1;
    return pick;
  }

  function code(state, productId) { var p = GB.productById(state, productId); return p ? p.code : productId; }
  function isNum(t) { return t && t.t === 'num'; }

  // tokens: { t: 'num', s: '200' } | { t: 'op', s: '+−×÷' } | { t: 'fuel', id: 'P01' }
  function evaluate(tokens, state, opts) {
    var err = function (m) { return { error: m }; };
    if (!tokens.length) return err('Nothing to work out');
    var toks = tokens.map(function (t) { return t.t === 'num' ? { t: 'num', v: parseFloat(t.s), s: t.s } : { t: t.t, s: t.s, id: t.id }; });
    for (var k = 0; k < toks.length; k++) if (toks[k].t === 'num' && isNaN(toks[k].v)) return err('Check the number');
    // @ price: attach to the product it follows
    for (var q = 0; q < toks.length; q++) {
      if (toks[q].t !== 'at') continue;
      var pv = toks[q + 1];
      if (!pv || pv.t !== 'num') return err('Type the dispatch price after @');
      var back = q - 1;
      while (back >= 0 && toks[back].t === 'num') back--;
      if (back < 0 || toks[back].t !== 'fuel') return err('@ goes after a product (UNL 200 @ 5.10)');
      toks[back].ppg = pv.v; toks.splice(q, 2); q--;
    }
    var info = { sale: null, tieNote: null };

    // 1. a product next to a number: "UNL 200" or "200 UNL" -> dollars at that tier
    var merged = [];
    for (var i = 0; i < toks.length; i++) {
      var a = toks[i], b = toks[i + 1];
      if (a.t === 'fuel' && b && b.t === 'num' || a.t === 'num' && b && b.t === 'fuel') {
        var f = a.t === 'fuel' ? a : b, n = a.t === 'num' ? a : b, pp = priceAt(state, f.id, n.v, f.ppg);
        if (pp == null) return err('No price for ' + code(state, f.id));
        f.used = pp;
        merged.push({ t: 'num', v: pp * n.v, sale: { productId: f.id, gallons: n.v, ppg: pp, custom: f.ppg != null } });
        i++;
      } else merged.push(a);
    }
    // a leading minus
    if (merged[0] && merged[0].t === 'op' && merged[0].s === '−' && merged[1] && merged[1].t === 'num') {
      merged.splice(0, 2, { t: 'num', v: -merged[1].v, sale: merged[1].sale });
    }
    if (merged[merged.length - 1].t === 'op') return err('Finish the line');

    // 2. split into + / − terms, each a chain of × and ÷
    var terms = [[]], signs = [1];
    merged.forEach(function (t) {
      if (t.t === 'op' && (t.s === '+' || t.s === '−') && terms[terms.length - 1].length) { terms.push([]); signs.push(t.s === '+' ? 1 : -1); }
      else terms[terms.length - 1].push(t);
    });
    var total = 0, oneTerm = terms.length === 1;
    for (var ti = 0; ti < terms.length; ti++) {
      var tm = terms[ti];
      if (!tm.length) return err('Two signs in a row');
      // "UNL × 200" reads like "UNL 200"
      if (tm[0].t === 'fuel') {
        if (tm[1] && tm[1].s === '×' && tm[2] && tm[2].t === 'num') {
          var p2 = priceAt(state, tm[0].id, tm[2].v, tm[0].ppg);
          if (p2 == null) return err('No price for ' + code(state, tm[0].id));
          tm[0].used = p2;
          tm = [{ t: 'num', v: p2 * tm[2].v, sale: { productId: tm[0].id, gallons: tm[2].v, ppg: p2, custom: tm[0].ppg != null } }].concat(tm.slice(3));
        } else return err(code(state, tm[0].id) + ' needs a number: how many gallons?');
      }
      if (tm[0].t !== 'num') return err('Start with a number');
      var acc = tm[0].v, sale = tm[0].sale || null, plain = tm.length === 1;
      for (var j = 1; j < tm.length; j += 2) {
        var op = tm[j], v = tm[j + 1];
        if (!op || op.t !== 'op' || !v) return err('Check the line');
        if (v.t === 'op') return err('Two signs in a row');
        if (v.t === 'fuel') {
          if (op.s === '×') {
            var p3 = priceAt(state, v.id, acc, v.ppg);
            if (p3 == null) return err('No price for ' + code(state, v.id));
            v.used = p3;
            sale = { productId: v.id, gallons: acc, ppg: p3, custom: v.ppg != null }; acc = p3 * acc;
          } else if (op.s === '÷') {
            var d = divide(state, acc, v.id, opts, v.ppg);
            if (!d) return err('No price for ' + code(state, v.id));
            v.used = d.ppg;
            sale = { productId: v.id, amount: acc, gallons: d.gallons, ppg: d.ppg, byAmount: true, custom: v.ppg != null };
            if (d.both) info.tieNote = 'Near a price tier line: used the ' + (opts && opts.divTie === 'fewer' ? 'higher' : 'lower') + ' price.';
            acc = d.gallons;
          }
        } else {
          if (op.s === '×') acc *= v.v;
          else if (op.s === '÷') { if (v.v === 0) return err('Can\'t divide by 0'); acc /= v.v; }
          sale = null;
        }
      }
      total += signs[ti] * acc;
      if (oneTerm && sale && (plain || sale.byAmount || tm.length === 3)) info.sale = sale;
    }
    var value = GB.companyRound(total), usesFuel = tokens.some(function (t) { return t.t === 'fuel'; });
    var out = { value: value, text: usesFuel ? value.toFixed(2) : String(value), tieNote: info.tieNote,
                trans: usesFuel ? translation(toks) : null };
    if (info.sale) {
      var s = info.sale;
      out.sale = s.byAmount
        ? { productId: s.productId, gallons: value, amount: GB.companyRound(s.amount) }
        : { productId: s.productId, gallons: s.gallons, amount: value };
      if (s.custom) out.sale.ppg = s.ppg;
    }
    return out;
  }

  // The "translation" line under the calculation: each product shown as the $/gal it used (UNL 44 -> 4.799 × 44).
  function ppgText(p) { var t = p.toFixed(3); return /0$/.test(t) ? t.slice(0, -1) : t; }
  function translation(toks) {
    var out = [];
    toks.forEach(function (t, i) {
      var prev = toks[i - 1];
      if (prev && (prev.t === 'fuel' && t.t === 'num' || prev.t === 'num' && t.t === 'fuel')) out.push('×');
      out.push(t.t === 'fuel' ? (t.used != null ? ppgText(t.used) : '?') : t.s);
    });
    return out.join(' ');
  }
  // Live translation while typing: works out the line so far (minus a trailing sign), never the answer.
  function translate(tokens, state, opts) {
    var tk = tokens.slice();
    while (tk.length && (tk[tk.length - 1].t === 'op' || tk[tk.length - 1].t === 'at')) tk.pop();
    if (!tk.some(function (t) { return t.t === 'fuel'; })) return '';
    var r = evaluate(tk, state, opts);
    if (r.error || !r.trans) return '';
    var tail = tokens.slice(tk.length).map(function (t) { return t.t === 'at' ? '@' : t.s; }).join(' ');
    return r.trans + (tail ? ' ' + tail : '');
  }

  // What "enter" puts on the command line.
  function command(result, state) {
    if (!result || result.error) return '';
    if (!result.sale) return result.text;
    var s = result.sale;
    return 'SALE ' + code(state, s.productId) + ' ' + trim(s.gallons) + ' gal ' + GB.money(s.amount).replace(/,/g, '') + (s.ppg != null ? ' @' + s.ppg : '');
  }
  function trim(n) { var x = Math.round(n * 100) / 100; return String(x); }

  function display(tokens, state) {
    return tokens.map(function (t) { return t.t === 'fuel' ? code(state, t.id) : t.t === 'at' ? '@' : t.s; }).join(' ').replace(/@ /g, '@');
  }

  return { evaluate: evaluate, command: command, display: display, translate: translate, divide: divide, OPS: OPS };
})();
if (typeof module !== 'undefined') module.exports = GBCalc;
