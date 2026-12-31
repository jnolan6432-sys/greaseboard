/*
 * Greaseboard pump clock: estimates gallons from time × the pump's rate, for when the truck meter is out of sight.
 * Each pump keeps its own clock { ms, startedAt, target, warned, alarmed }: ms is the held time, startedAt is
 * set while it runs. Gallons are always worked out from the time, so they stay right after the phone sleeps or
 * the app closes, and fixing the rate fixes the held count too. Pure logic here; the screen lives in app.js.
 */
var GBPump = (function () {
  'use strict';
  var MAX = 9999.9, WARN = 10;                    // the meter's 5 figures; early warning, gallons before the target
  var RATES = { CS: 45, DS: 47 };

  function fresh() { return { ms: 0, startedAt: null, target: null, warned: false, alarmed: false }; }
  function elapsed(c, now) { return c.ms + (c.startedAt != null ? Math.max(0, now - c.startedAt) : 0); }
  function gallons(c, gpm, now) { return Math.min(MAX, elapsed(c, now) / 60000 * gpm); }

  function go(c, gpm, now) {
    if (c.startedAt != null) return;
    c.startedAt = now;
    // Picking back up past a mark that already sounded: don't sound it again.
    var g = gallons(c, gpm, now);
    c.warned = c.target != null && g >= c.target - WARN;
    c.alarmed = c.target != null && g >= c.target;
  }
  function stop(c, now) { c.ms = elapsed(c, now); c.startedAt = null; }
  function setTarget(c, gal) { c.target = gal > 0 ? Math.min(gal, MAX) : null; c.warned = c.alarmed = false; }

  // What should sound now: 'warn' once 10 gal before the target, 'alarm' once at it. Marks it as sounded.
  // A target of 10 gal or less gets no early warning.
  function due(c, gpm, now) {
    if (c.startedAt == null || c.target == null) return null;
    var g = gallons(c, gpm, now);
    if (!c.alarmed && g >= c.target) { c.warned = c.alarmed = true; return 'alarm'; }
    if (!c.warned && c.target > WARN && g >= c.target - WARN) { c.warned = true; return 'warn'; }
    return null;
  }

  // The pump's real rate, from what the truck meter read over the same time. null if it can't be right.
  function rateFrom(meterGal, ms) { return ms > 0 ? validRate(meterGal / (ms / 60000)) : null; }
  function validRate(r) { r = Math.round(r * 100) / 100; return r >= 1 && r <= 300 ? r : null; }

  // Where each of the 5 wheels sits, left to right (tenths last). While running, the tenths wheel rolls
  // smoothly and each other wheel turns over as the one to its right goes 9 -> 0. Held, they rest on the nearest tenth.
  function wheels(gal, rolling) {
    var x = Math.min(gal, MAX) * 10, out = [];
    if (!rolling) x = Math.round(x);
    for (var i = 4; i >= 0; i--) {
      var p = Math.pow(10, i), lower = x % p;
      out.push(i === 0 ? x % 10 : Math.floor(x / p) % 10 + Math.max(0, lower - (p - 1)));
    }
    return out;
  }
  function text(gal) { return ('0000' + (Math.round(gal * 10) / 10).toFixed(1)).slice(-6); }
  function clock(ms) { var s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2); }

  return { MAX: MAX, WARN: WARN, RATES: RATES, fresh: fresh, elapsed: elapsed, gallons: gallons, go: go, stop: stop, setTarget: setTarget,
           due: due, rateFrom: rateFrom, validRate: validRate, wheels: wheels, text: text, clock: clock };
})();
if (typeof module !== 'undefined') module.exports = GBPump;
