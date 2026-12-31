/*
 * Greaseboard core: reads an entry, works out what it means against the
 * current state, and applies it. The same file runs in the phone app and in
 * Google Apps Script (copied there as Core.gs), so both sides agree.
 */
var GB = (function () {
  'use strict';

  var HOSES = { ds: 'DS', dh: 'DS', cs: 'CS', ch: 'CS' };
  var CLIENT_FIELDS = {
    'address': 'address', 'addr': 'address',
    'phone': 'phone', 'phone number': 'phone', 'number': 'phone',
    'billing': 'billing', 'billing account': 'billing',
    'gate': 'gate', 'gate code': 'gate', 'code': 'gate',
    'plus code': 'plusCode', 'pluscode': 'plusCode', 'plus': 'plusCode'
  };
  var FIELD_LABEL = { address: 'address', phone: 'phone', billing: 'billing account', gate: 'gate code', plusCode: 'plus code' };

  // Plus codes (Google's "84MXVJ89+J2"). A full code decodes to a spot without any service;
  // a short one ("VJ89+J2 Brothers") still works for Navigate.
  var OLC = '23456789CFGHJMPQRVWX';
  var PLUS_RE = /\b([23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{0,3})\b/i;
  var PLUS_REF = { lat: 44.2726, lng: -121.1739 };   // the shop in Redmond: short codes are taken as nearby
  function plusEncode(lat, lng) {
    var a = lat + 90, o = lng + 180, res = 20, out = '';
    for (var i = 0; i < 5; i++) {
      var da = Math.min(19, Math.floor(a / res + 1e-9)), dn = Math.min(19, Math.floor(o / res + 1e-9));
      out += OLC[da] + OLC[dn]; a -= da * res; o -= dn * res; res /= 20;
      if (i === 3) out += '+';
    }
    return out;
  }
  // Any plus code -> a full code. A short one ("XJHQ+P5M") is completed from the nearest match to ref.
  function plusFull(code, ref) {
    var c = String(code || '').toUpperCase().trim();
    if (/\s/.test(c) && !/^\S{8}\+/.test(c)) return null;   // a short code with a town: leave it to Google
    c = c.replace(/\s.*$/, '');
    var m = c.match(/^([23456789CFGHJMPQRVWX]{2,8})\+([23456789CFGHJMPQRVWX]{2,3})$/);
    if (!m || m[1].length % 2) return null;
    if (m[1].length === 8) return c;
    ref = ref && ref.lat != null ? ref : PLUS_REF;
    var pad = 8 - m[1].length, res = Math.pow(20, 2 - pad / 2);
    var guess = plusEncode(ref.lat, ref.lng).replace('+', '').slice(0, pad) + m[1];
    var d = plusDecode(guess.slice(0, 8) + '+' + m[2].slice(0, 2));
    if (!d) return null;
    if (d.lat < ref.lat - res / 2) d.lat += res; else if (d.lat > ref.lat + res / 2) d.lat -= res;
    if (d.lng < ref.lng - res / 2) d.lng += res; else if (d.lng > ref.lng + res / 2) d.lng -= res;
    return plusEncode(d.lat, d.lng) + m[2].slice(2);
  }
  function plusDecode(code, ref) {
    var c = plusFull(code, ref);
    if (!c) return null;
    var d = c.replace('+', ''), lat = -90, lng = -180, res = 20;
    for (var i = 0; i < 10 && i < d.length; i += 2) {
      lat += OLC.indexOf(d[i]) * res; lng += OLC.indexOf(d[i + 1]) * res;
      if (i < 8) res /= 20;
    }
    // centre of the 10-digit cell (an 11th digit only refines it a little further)
    return { lat: Math.round((lat + res / 2) * 1e6) / 1e6, lng: Math.round((lng + res / 2) * 1e6) / 1e6 };
  }

  // "John Smith 38225 merrill rd, brothers oregon. phone 541-306-9359. charge to big foot rentals"
  // -> name, address, phone, plus code, and anything else as notes. New lines also split the parts.
  function splitNewClient(text) {
    var out = { name: '', address: '', phone: '', plusCode: '', notes: [] }, m;
    var t = String(text || '');
    if ((m = t.match(PLUS_RE))) { out.plusCode = m[1].toUpperCase(); t = t.replace(m[0], ' ').replace(/\bplus\s*code\s*:?\s*(?=[\s.;\n]|$)/i, ' '); }
    var PH = /(?:\b(?:phone|ph|cell|tel)\b\.?\s*(?:#|number)?\s*:?\s*)?(\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})(?!\d)/i;
    if ((m = t.match(PH))) { out.phone = m[1].trim(); t = t.replace(m[0], ' '); }
    var parts = t.split(/\n|;|\.(?=\s|$)/).map(function (x) { return x.replace(/\s+/g, ' ').replace(/^[\s,:-]+|[\s,:-]+$/g, ''); }).filter(String);
    parts.forEach(function (seg, i) {
      var mm;
      if (i === 0) {
        mm = seg.match(/^(.*?)(?:\s*,\s*|\s+)(?:address\s*:?\s*)?(\d+\s+\S.*)$/i);
        if (mm && mm[1]) { out.name = mm[1]; out.address = mm[2]; } else out.name = seg;
        return;
      }
      if ((mm = seg.match(/^(?:address|addr)\s*:?\s*(.+)$/i))) out.address = mm[1];
      else if (!out.address && /^\d+\s+\S/.test(seg)) out.address = seg;
      else if ((mm = seg.match(/^gate(?:\s*code)?\s*:?\s*(.+)$/i))) out.notes.push('Gate code: ' + mm[1]);
      else if ((mm = seg.match(/^(?:charge|bill)(?:\s+it)?\s+to\s+(.+)$/i)) || (mm = seg.match(/^billing(?:\s+account)?\s*:?\s*(.+)$/i))) out.notes.push('Billing: ' + mm[1]);
      else out.notes.push(seg.charAt(0).toUpperCase() + seg.slice(1));
    });
    out.name = titleCase(out.name.replace(/[,:]+$/, '').trim());
    return out;
  }

  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  function num(s) { return parseFloat(String(s).replace(/[$,]/g, '')); }
  function money(n) { return '$' + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function gal(n) { return (Math.round(n * 10) / 10) + ' gal'; }
  // Company rounding: every decimal counts toward the total, then the cents round up only when the
  // third decimal is 6-9 (113.456 -> 113.46, 113.455 -> 113.45, 113.4559 -> 113.45).
  function companyRound(x) {
    var neg = x < 0, t = Math.floor(Math.abs(x) * 1000 + 1e-6), cents = Math.floor(t / 10);
    if (t % 10 >= 6) cents += 1;
    return (neg ? -cents : cents) / 100;
  }
  function saleTotal(ppg, gallons) { return companyRound(ppg * gallons); }
  // "2969 sw ford ln, culver" -> "Culver"; "12 Main St, Redmond, OR 97756" -> "Redmond"
  function cityOf(address) {
    var parts = String(address || '').split(',').map(function (x) { return x.trim(); }).filter(String);
    for (var i = parts.length - 1; i >= 1; i--) {
      var c = parts[i].replace(/\b(or|oregon)\b\.?/i, '').replace(/\d{5}(-\d{4})?/, '').trim();
      // a town is letters only: "#1", "Suite 4" or "Unit B2" is not (MW Civil: "60005 Cinder Butte Rd, #1")
      if (c && !/^usa?$/i.test(c) && /^[a-z][a-z .'-]*$/i.test(c) && !/^(suite|ste|unit|apt|bldg|po box)\b/i.test(c)) return titleCase(c.toLowerCase());
    }
    return '';
  }
  function ppgText(p) { var t = Number(p).toFixed(3); return /0$/.test(t) ? t.slice(0, -1) : t; }
  function titleCase(s) { return String(s).replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }); }

  // ---------- fuel codes ----------
  // Codes as of 2026-12-31 (Chief). The sheet, a backend that hasn't been re-deployed or the copy saved
  // on the phone may still say the old ones, so every state goes through recode() and only the new
  // codes are ever shown. The old codes still work when typed. Product codes did not change: UNL and E10
  // are still products (what a sale or the calculator says), while the fuel in a tank or hose is UL or ULE.
  var RECODE = { UNL: 'UL', E10: 'ULE', K2: 'LSD1', CD: 'DC' };
  var CODE_ALIASES = { UNL: ['UL'], E10: ['ULE'], HF1: ['LSD1', 'LSD', 'K2'], B5: ['DC', 'CD'], OR: ['DD'] };
  var FUEL_ORDER = ['ULE', 'UL', 'DC', 'DD', 'LSD1'];
  function newCode(c) { return Object.prototype.hasOwnProperty.call(RECODE, c) ? RECODE[c] : c; }
  function recode(state) {
    if (!state) return state;
    Object.keys(state.fuels || {}).forEach(function (f) { state.fuels[f].code = newCode(state.fuels[f].code); });
    (state.products || []).forEach(function (p) {
      p.aliases = p.aliases || [];
      (CODE_ALIASES[p.code] || []).forEach(function (a) {
        if (!p.aliases.some(function (x) { return norm(x) === norm(a); })) p.aliases.push(a);
      });
    });
    function keys(o) {   // gallons by code; an old and a new entry for the same fuel are added together
      if (!o) return o;
      var out = {};
      Object.keys(o).forEach(function (k) { var n = newCode(k); out[n] = n in out ? Math.round((out[n] + o[k]) * 100) / 100 : o[k]; });
      return out;
    }
    (state.dayLogs || []).forEach(function (d) {
      d.fuels = (d.fuels || []).map(newCode).filter(function (c, i, all) { return all.indexOf(c) === i; });
      ['before', 'toAccount', 'retained', 'billed', 'accounted', 'overShort'].forEach(function (k) { d[k] = keys(d[k]); });
      d.loads = (d.loads || []).map(keys);
    });
    return state;
  }

  // ---------- lookups ----------
  function product(state, token) {
    var t = norm(token);
    if (!t) return null;
    var ps = state.products || [];
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i];
      if (norm(p.code) === t || norm(p.name) === t) return p;
      var al = (p.aliases || []);
      for (var j = 0; j < al.length; j++) if (norm(al[j]) === t) return p;
    }
    return null;
  }
  function productById(state, id) {
    var ps = state.products || [];
    for (var i = 0; i < ps.length; i++) if (ps[i].id === id) return ps[i];
    return null;
  }
  function fuel(state, id) { return (state.fuels || {})[id] || null; }
  function fuelCode(state, id) { var f = fuel(state, id); return f ? f.code : '?'; }

  function clientByName(state, name) {
    var n = norm(name);
    if (!n) return null;
    var cs = state.clients || [];
    for (var i = 0; i < cs.length; i++) if (norm(cs[i].name) === n) return cs[i];
    // allow "haystack" to match "Haystack Farms" when it's the only one that starts that way
    var hits = cs.filter(function (c) { return norm(c.name).indexOf(n + ' ') === 0; });
    return hits.length === 1 ? hits[0] : null;
  }
  function clientById(state, id) {
    var cs = state.clients || [];
    for (var i = 0; i < cs.length; i++) if (cs[i].id === id) return cs[i];
    return null;
  }
  // Longest run of leading words that names a known client.
  function clientPrefix(state, words) {
    for (var k = words.length; k >= 1; k--) {
      var c = clientByName(state, words.slice(0, k).join(' '));
      if (c) return { client: c, rest: words.slice(k) };
    }
    return null;
  }
  function clientTanks(state, clientId, productId) {
    return (state.ctanks || []).filter(function (t) {
      return t.clientId === clientId && (!productId || t.productId === productId);
    });
  }
  function vehicle(state, token) {
    var t = norm(token).replace(/^the /, '');
    if (!t) return null;
    var vs = state.vehicles || [];
    for (var i = 0; i < vs.length; i++) {
      var v = vs[i];
      if (v.unit && norm(v.unit) === t) return v;
      var ty = norm(v.type);
      if (ty === t || ty.replace(/ /g, '') === t.replace(/ /g, '') ||
          (t === '1 ton' && ty === 'one ton') || (t === 'truck' && ty === 'pickup')) return v;
    }
    return null;
  }
  function hoseVol(state, h) { var v = ((state.wagon || {}).hoseVol || {})[h]; return v > 0 ? Number(v) : 10; }
  function myWagon(state) { return (state.wagon && state.wagon.vehicleId) || 'V01'; }
  function vehicleLabel(state, id) {
    var vs = state.vehicles || [];
    for (var i = 0; i < vs.length; i++) if (vs[i].id === id) return vs[i].unit ? vs[i].unit : vs[i].type;
    return id;
  }

  // ---------- parse: text -> command ----------
  // Words after a sale's client that aren't part of the name ("to sky service. ds pump", "cs hose")
  var SKIP = { pump: 1, hose: 1, 'for': 1, at: 1 };
  // A sale with a date in it is a past sale (Chief, 2026-12-26): "sale unl 44 to sky service 12/20".
  // Anything without a date is a sale now. Past sales go to the client's History only for now:
  // no wagon tanks, no Stock Control (open question for Chief).
  var DATE_RE = /(?:^|\s)(?:on\s+)?(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?![\d.]|\s*gal))(?=\s|$|,)/i;
  function parse(text, state) {
    var dm = String(text || '').match(DATE_RE);
    if (dm) {
      var dt = dm[1].replace(/\./g, ''), mm2 = dt.match(/^([a-z]+)\s+(\d+)$/i);
      var day = parseDay(mm2 ? mm2[2] + ' ' + mm2[1] : dt, state && state.now);
      var sp = day ? parseNow(String(text).replace(dm[0], ' '), state) : null;
      if (sp && sp.type === 'SALE')
        return { type: 'HISTORY', clientId: sp.clientId, clientName: sp.clientName, productId: sp.productId, gallons: sp.gallons,
                 amount: sp.amount, ppgCustom: sp.ppgCustom, fillDate: day };
    }
    return parseNow(text, state);
  }
  function parseNow(text, state) {
    var raw = String(text || '').trim();
    var s = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    var m;
    if (!s) return null;

    if ((m = s.match(/^clock(?:\s+(in|out))?$/))) return { type: 'CLOCK', dir: m[1] || null };

    // Vehicle fuel use (not a load): "188 fuel up 64.3 gals", "fuel up 188 64.3 gals"
    if ((m = s.match(/^(?:(\S+(?: ton)?)\s+)?fuel(?:ed|ing)?\s*up\s+(?:(\S+(?: ton)?)\s+)?([\d,]*\.?\d+)\s*(?:gal\w*)?$/))) {
      var fu = m[1] || m[2], fv = fu ? vehicle(state, fu) : null;
      if (!fu || fv) return { type: 'FUEL_UP', vehicleId: fv ? fv.id : null, gallons: num(m[3]) };
    }

    if (/\b(?:mileage|miles|odometer|odo)\b/.test(s)) {
      var kind = null, ms = s.replace(/\b(start(?:ing)?|begin(?:ning)?|end(?:ing)?|finish)\b/g, function (w) {
        kind = /^(start|begin)/.test(w) ? 'START' : 'END'; return ' ';
      }).replace(/:/g, ' ').replace(/\s+/g, ' ').trim();
      if ((m = ms.match(/^(?:(\S+(?: ton)?)\s+)?(?:mileage|miles|odometer|odo)\s+([\d,]*\.?\d+)$/)) ||
          (m = ms.match(/^(?:(\S+(?: ton)?)\s+)?([\d,]*\.?\d+)\s+(?:mileage|miles|odometer|odo)$/)))
        return { type: 'MILES', unit: m[1] || null, odometer: num(m[2]), milesKind: kind };
    }

    if ((m = s.match(/^set\s+t([123])\s+(?:to\s+)?(.+)$/))) {
      var rest = m[2].split(' '), g = null, ptoks = [];
      rest.forEach(function (w) {
        if (g === null && /^[\d.,]+$/.test(w)) g = num(w);
        else if (w !== 'gal' && w !== 'gals' && w !== 'of') ptoks.push(w);
      });
      var p = product(state, ptoks.join(' '));
      if (g !== null && p) return { type: 'ADJUST_TANK', tank: 'T' + m[1], gallons: g, productId: p.id };
      if (g !== null && !ptoks.length) return { type: 'ADJUST_TANK', tank: 'T' + m[1], gallons: g, productId: null };
      return null;
    }
    if ((m = s.match(/^set\s+(ds|cs|dh|ch)(?:\s+hose)?\s+(?:to\s+)?(.+)$/))) {
      var hp = product(state, m[2]);
      return hp ? { type: 'ADJUST_HOSE', hose: HOSES[m[1]], productId: hp.id } : null;
    }
    if ((m = s.match(/^(?:delete|remove)\s+client\s*:?\s+(.+)$/))) {
      var dc = clientByName(state, m[1]);
      return dc ? { type: 'CLIENT_DELETE', clientId: dc.id, clientName: dc.name } : null;
    }
    if ((m = s.match(/^(?:new|add)\s+client\s*:?\s+(.+)$/))) {
      var nc = splitNewClient(raw.replace(/^\s*(?:new|add)\s+client\s*:?\s+/i, ''));
      if (!nc.name) return null;
      return { type: 'CLIENT_ADD', clientName: nc.name, address: nc.address || null, phone: nc.phone || null,
               plusCode: nc.plusCode || null, notes: nc.notes };
    }
    if ((m = s.match(/^cycle\s+(ds|cs|dh|ch)(?:\s+hose)?\s+(.+)$/))) {
      var cr = m[2], dest = null, src = null, cg = null, mm;
      if ((mm = cr.match(/\b(?:into|to|in)\s+t([123])\b/))) dest = 'T' + mm[1];
      if ((mm = cr.match(/\b(?:with|from|using)\s+t([123])\b/))) src = 'T' + mm[1];
      if ((mm = cr.match(/^t([123])\s+(?:to|into)\s+t([123])\b/))) { src = 'T' + mm[1]; dest = 'T' + mm[2]; }
      if ((mm = cr.match(/(?:^|\s)([\d.]+)\s*(?:gal\w*)?\s*$/))) cg = num(mm[1]);
      if (dest && src && dest !== src) return { type: 'HOSE_CYCLE', hose: HOSES[m[1]], tank: dest, srcTank: src, gallons: cg };
      return null;
    }
    if ((m = s.match(/^(ds|cs|dh|ch)(?:\s+hose)?\s+holds\s+([\d.]+)(?:\s*gal\w*)?$/)))
      return { type: 'HOSE_VOLUME', hose: HOSES[m[1]], gallons: num(m[2]) };
    if ((m = s.replace(/,/g, ' ').replace(/\s+/g, ' ').match(/^(?:prices?\s+(\S+)|(\S+)\s+prices?)\s+\$?([\d.]+)\s+\$?([\d.]+)\s+\$?([\d.]+)$/))) {
      var pp0 = product(state, m[1] || m[2]);
      if (pp0) return { type: 'PRICE', productId: pp0.id, prices: [num(m[3]), num(m[4]), num(m[5])] };
    }
    if ((m = s.match(/^price\s+(\S+)\s+\$?([\d.]+)\s+\$?([\d.]+)\s+\$?([\d.]+)$/))) {
      var pp = product(state, m[1]);
      return pp ? { type: 'PRICE', productId: pp.id, prices: [num(m[2]), num(m[3]), num(m[4])] } : null;
    }
    if ((m = s.match(/^add vehicle\s+(.+?)(?:\s+(?:unit\s*#?\s*)?(\d{3}))?$/)))
      return { type: 'VEHICLE_ADD', vtype: m[1], unit: m[2] || null };
    if ((m = s.match(/^add tank\s+(.+)$/))) {
      var aw = m[1].split(' '), ap = product(state, aw[aw.length - 1]);
      if (!ap) return null;
      var acp = clientPrefix(state, aw.slice(0, -1));
      return { type: 'TANK_ADD', clientId: acp ? acp.client.id : null, clientName: acp ? null : titleCase(aw.slice(0, -1).join(' ')), productId: ap.id };
    }
    // "<client> pin here" or "<client> address here": pin the client where the phone is
    if ((m = s.match(/^(.+?)\s+(?:pin(?:\s+here)?|(?:address|location)\s*:?\s*(?:is\s+)?(?:right\s+)?here)$/))) {
      var pc = clientByName(state, m[1]);
      if (pc) return { type: 'CLIENT_PIN', clientId: pc.id };
    }
    // "<client> plus code: 84MXVJ89+J2" or "<client> pin 84MXVJ89+J2"
    if ((m = s.match(/^(.+?)\s+(?:plus\s*code|pluscode|plus|pin)\s*:?\s*([23456789cfghjmpqrvwx]{2,8}\+[23456789cfghjmpqrvwx]{0,3}(?:\s+.*)?)$/))) {
      var pcc = clientByName(state, m[1]);
      if (pcc) return { type: 'CLIENT_FIELD', clientId: pcc.id, field: 'plusCode', value: m[2].replace(/^\S+/, function (x) { return x.toUpperCase(); }) };
    }
    if ((m = s.match(/^note\s+(.+)$/))) {
      var nw = raw.replace(/^\s*note\s+/i, '').split(/\s+/);
      var ncp = clientPrefix(state, nw.map(function (w) { return w.toLowerCase(); }));
      if (!ncp) return { type: 'NOTE', text: nw.join(' ') };
      var after = nw.slice(nw.length - ncp.rest.length);
      var np = after.length >= 2 && after[1].toLowerCase() === 'tank' ? product(state, after[0]) : null;
      var ntext = (np ? after.slice(2) : after).join(' ').replace(/^(is|was|are)\s+/i, '');
      ntext = ntext.charAt(0).toUpperCase() + ntext.slice(1);
      return { type: 'NOTE', clientId: ncp.client.id, productId: np ? np.id : null, text: ntext };
    }
    if ((m = s.match(/^(.+?)\s+unit\s*#?\s*:?\s*(\d+)$/))) {
      var uv = vehicle(state, m[1]);
      if (uv) return { type: 'VEHICLE_UNIT', vehicleId: uv.id, unit: m[2] };
    }

    // A past fill-up for the card's History (no tanks, no stock count): "sky service history: 12/20 unl 44"
    if ((m = s.match(/^(.+?)\s+history\s*:?\s+(.+)$/))) {
      var hcl = clientByName(state, m[1]);
      if (hcl) {
        var hw = m[2].replace(/,/g, ' ').split(/\s+/).filter(String), hd = null, hp = null, hg = null, hrest = [];
        for (var hi = 0; hi < hw.length; hi++) {
          var x = hw[hi], y = hw[hi + 1];
          var dd = parseDay(x + (y && MONTHS[y.slice(0, 3)] != null ? ' ' + y : ''), state.now);
          if (!hd && dd) { hd = dd; if (y && MONTHS[y.slice(0, 3)] != null) hi++; continue; }
          if (!hd && MONTHS[x.slice(0, 3)] != null && y && (hd = parseDay(y + ' ' + x, state.now))) { hi++; continue; }
          if (!hp && product(state, x)) { hp = product(state, x); continue; }
          if (hg == null && /^[\d.]+(?:gal\w*)?$/.test(x)) { hg = num(x); continue; }
          if (/^gal\w*$/.test(x)) continue;
          hrest.push(x);
        }
        if (hd && hp && hg != null && !hrest.length) return { type: 'HISTORY', clientId: hcl.id, productId: hp.id, gallons: hg, fillDate: hd };
      }
    }

    // From the calculator: "sale unl 200 gal $951.80 [to haystack] [cs]"
    if ((m = s.match(/^(?:(ds|cs|dh|ch)\s+)?sale\s+(\S+)\s+([\d.,]+)\s*(?:gal\w*)?(.*)$/))) {
      var cp0 = product(state, m[2]);
      if (cp0) {
        var rest0 = m[4].replace(/,/g, ' ').trim().split(/\s+/).filter(String), amt0 = null, h0 = m[1] ? HOSES[m[1]] : null, t0 = null, ppc0 = null, nm0 = [];
        rest0.forEach(function (w) {
          if (!/^\$/.test(w) && !/^@/.test(w)) w = w.replace(/[.;:!?]+$/, '');
          if (!w || SKIP[w]) return;
          if (/^\$[\d,]*\.?\d+$/.test(w)) amt0 = num(w);
          else if (/^@\$?[\d.]+$/.test(w)) ppc0 = num(w.slice(1));
          else if (HOSES[w]) { if (!h0) h0 = HOSES[w]; }
          else if (/^t[123]$/.test(w)) t0 = w.toUpperCase();
          else if (w !== 'to' && w !== 'for' && w !== 'at') nm0.push(w);
        });
        var cl0 = nm0.length ? clientByName(state, nm0.join(' ')) : null;
        return { type: 'SALE', hose: h0, gallons: num(m[3]), productId: cp0.id, amount: amt0, tank: t0, ppgCustom: ppc0,
                 clientId: cl0 ? cl0.id : null, clientName: cl0 || !nm0.length ? null : titleCase(nm0.join(' ')) };
      }
    }

    // SALE or LOAD: [hose] <gallons> <product> to <client | tN> [$amount] [tN]
    var hose = null, body = s.replace(/^((?:ds|cs|dh|ch)\s+)?sale\s+(?=[\d.])/, '$1');
    if ((m = body.match(/^(ds|cs|dh|ch)\s+(.+)$/))) { hose = HOSES[m[1]]; body = m[2]; }
    if ((m = body.match(/^([\d.,]+)\s*(?:gal(?:lons?|s)?\s+)?(\S+)\s+(?:to|into|in)\s+(.+)$/))) {
      var gp = product(state, m[2]);
      if (gp) {
        var g2 = num(m[1]), target = m[3];
        var lt = target.match(/^t([123])$/);
        if (lt) return { type: 'LOAD', tank: 'T' + lt[1], gallons: g2, productId: gp.id };
        var amount = null, tank = null, ppgCustom = null, keep = [];
        var words = target.replace(/@\s+/g, '@').replace(/,/g, ' ').trim().split(/\s+/);
        for (var wi = 0; wi < words.length; wi++) {
          var w = words[wi];
          if (!/^\$/.test(w) && !/^@/.test(w)) w = w.replace(/[.;:!?]+$/, '');
          if (!w || SKIP[w]) continue;
          if (/^@\$?[\d.]+$/.test(w)) ppgCustom = num(w.slice(1));
          else if (/^\$[\d,]+(\.\d+)?$/.test(w) || /^[\d,]*\.\d{2}$/.test(w)) amount = num(w);
          else if (/^t[123]$/.test(w)) tank = w.toUpperCase();
          else if (HOSES[w] && !hose) hose = HOSES[w];
          else if (w === 'for' || w === 'at' || w === 'hose') { /* "for $1799.17", "cs hose" */ }
          else if (w === 'mixed') { /* the hose went into the client: that's the default now */ }
          else if (w !== 'from' && w !== 'custom') keep.push(w);
        }
        var name = keep.join(' ');
        var sc = clientByName(state, name);
        return {
          type: 'SALE', hose: hose, gallons: g2, productId: gp.id, amount: amount, tank: tank,
          ppgCustom: ppgCustom,
          clientId: sc ? sc.id : null, clientName: sc ? null : titleCase(name)
        };
      }
    }

    // Client details: "<client> address: ...", "<client> <product> tank status: keep fill"
    var words2 = s.split(' ');
    var cp = clientPrefix(state, words2);
    if (cp && cp.rest.length) {
      var r = cp.rest.join(' ');
      if ((m = r.match(/^(\S+)\s+tank\s+(?:status\s*:?\s*|is\s+)?(keep[ -]?fill|will[ -]?call)$/))) {
        var sp = product(state, m[1]);
        if (sp) return { type: 'TANK_STATUS', clientId: cp.client.id, productId: sp.id, status: /keep/.test(m[2]) ? 'Keep-fill' : 'Will-call' };
      }
      if ((m = r.match(/^(\S+)\s+tank\s+(?:capacity|cap|size)\s*:?\s*([\d,]+)(?:\s*gal\w*)?$/))) {
        var kp = product(state, m[1]);
        if (kp) return { type: 'TANK_CAPACITY', clientId: cp.client.id, productId: kp.id, capacity: num(m[2]) };
      }
      var fieldKeys = Object.keys(CLIENT_FIELDS).sort(function (a, b) { return b.length - a.length; });
      for (var fi = 0; fi < fieldKeys.length; fi++) {
        var fk = fieldKeys[fi];
        if (r.indexOf(fk) === 0 && (r.length === fk.length || /[\s:]/.test(r.charAt(fk.length)))) {
          var val = raw.split(/\s+/).slice(words2.length - cp.rest.length).join(' ').slice(fk.length).replace(/^\s*:?\s*/, '');
          if (val && (CLIENT_FIELDS[fk] === 'gate' || CLIENT_FIELDS[fk] === 'billing'))
            return { type: 'NOTE', clientId: cp.client.id, productId: null, text: { gate: 'Gate code', billing: 'Billing account' }[CLIENT_FIELDS[fk]] + ': ' + val };
          if (val) return { type: 'CLIENT_FIELD', clientId: cp.client.id, field: CLIENT_FIELDS[fk], value: val };
        }
      }
    }

    // Work (Chief's pattern): "<pickup | one-ton | unit #> drop off <what> at <where>" / "... pick up <what> at <where>".
    // Tank wagons don't log work this way; anything else isn't a work entry.
    if ((m = s.match(/^(.+?)\s+(drop(?:ped)?\s+off|pick(?:ed)?\s+up)\s+(.+?)\s+(?:at|from|to)\s+(.+)$/))) {
      var wv = vehicle(state, m[1]);
      if (wv && !/wagon/i.test(wv.type || '')) {
        var act = /^drop/.test(m[2]) ? 'Drop off' : 'Pick up';
        var low = raw.toLowerCase().replace(/\s+/g, ' '), rw = raw.replace(/\s+/g, ' ').trim();
        var iStart = low.indexOf(m[3], low.indexOf(m[2]) + m[2].length);
        var what = rw.substr(iStart, m[3].length), where = rw.slice(rw.length - m[4].length);
        var wc = clientByName(state, m[4]);
        return { type: 'WORK', vehicleId: wv.id, action: act, what: what, clientId: wc ? wc.id : null,
                 place: wc ? wc.name : titleCase(where), task: act.toLowerCase() + ' ' + what };
      }
    }

    return null;
  }

  // ---------- missing-info chips ----------
  function chipsForClient(state, clientId) {
    var c = clientById(state, clientId);
    var chips = [];
    if (!c) return chips;
    ['address', 'phone'].forEach(function (f) {
      if (!c[f]) chips.push({ label: c.name + ' ' + FIELD_LABEL[f], fill: c.name + ' ' + FIELD_LABEL[f] + ': ' });
    });
    clientTanks(state, clientId).forEach(function (t) {
      var p = productById(state, t.productId), code = p ? p.code : t.productId;
      if (!t.capacity) chips.push({ label: c.name + ' ' + code + ' tank capacity', fill: c.name + ' ' + code + ' tank capacity: ' });
    });
    return chips;
  }
  function chipsForVehicle(state, vehicleId) {
    var vs = state.vehicles || [], chips = [];
    for (var i = 0; i < vs.length; i++) if (vs[i].id === vehicleId && !vs[i].unit)
      chips.push({ label: vs[i].type + ' unit #', fill: vs[i].type + ' unit #: ' });
    return chips;
  }

  function tierPrice(state, productId, gallons) {
    var pr = (state.prices || {})[productId];
    if (!pr) return null;
    var tiers = state.tiers || [0, 100, 400.001], idx = 0;
    for (var i = 0; i < tiers.length; i++) if (gallons >= tiers[i]) idx = i;
    return pr[idx] != null ? pr[idx] : null;
  }

  // "12/20", "12/20/26", "20 dec", "dec 20" -> "2026-12-20"; no year = the latest such date not after today
  var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  function parseDay(t, now) {
    var n = now ? new Date(now) : new Date(), m, mo, d, y = null;
    t = String(t).toLowerCase().replace(/\./g, '');
    if ((m = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/))) { mo = +m[1] - 1; d = +m[2]; if (m[3]) y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; }
    else if ((m = t.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*$/)) && MONTHS[m[2]] != null) { d = +m[1]; mo = MONTHS[m[2]]; }
    else return null;
    if (mo < 0 || mo > 11 || d < 1 || d > 31) return null;
    if (y == null) { y = n.getFullYear(); if (new Date(y, mo, d) > n) y--; }
    return y + '-' + (mo < 9 ? '0' : '') + (mo + 1) + '-' + (d < 10 ? '0' : '') + d;
  }
  function today(ts) {
    var d = ts ? new Date(ts) : new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  // ---------- resolve: command + state -> final command, confirmation, or a question ----------
  function resolve(cmd, state, ts) {
    var c = JSON.parse(JSON.stringify(cmd));
    var out = { cmd: c, line: '', warnings: [], chips: [], ask: null, isNewClient: false };
    var w = state.wagon || { tanks: {}, hoses: {} };
    var tanks = w.tanks || {}, hoses = w.hoses || {};
    var p = c.productId ? productById(state, c.productId) : null;
    if (p) c.fuelId = p.fuelId;

    switch (c.type) {
      case 'CLOCK':
        c.type = c.dir === 'in' ? 'TIME_IN' : c.dir === 'out' ? 'TIME_OUT' : (state.clockedIn ? 'TIME_OUT' : 'TIME_IN');
        c.vehicleId = myWagon(state);
        out.line = c.type === 'TIME_IN' ? 'Clocked in' : 'Clocked out';
        if (c.dir && ((c.dir === 'in') === !!state.clockedIn)) out.warnings.push('You were already clocked ' + c.dir + '.');
        break;

      case 'MILES': {
        var v = c.unit ? vehicle(state, c.unit) : null;
        if (c.unit && !v) { out.warnings.push('No vehicle "' + c.unit + '". Logged to ' + vehicleLabel(state, myWagon(state)) + '.'); }
        c.vehicleId = c.vehicleId || (v ? v.id : myWagon(state));
        if (!c.milesKind) {
          var mt = (state.milesToday || {})[c.vehicleId];
          var n = mt && mt.date === today(ts) ? mt.count : 0;
          c.milesKind = n % 2 === 0 ? 'START' : 'END';
        }
        c.type = 'MILES';
        out.line = vehicleLabel(state, c.vehicleId) + ' ' + c.milesKind + ' · ' + c.odometer.toLocaleString('en-US') + ' mi';
        out.chips = chipsForVehicle(state, c.vehicleId);
        break;
      }

      case 'LOAD': {
        c.vehicleId = myWagon(state);
        var lt = tanks[c.tank] || { gal: 0, cap: 0 };
        var after = (lt.fuelId === c.fuelId || !lt.gal ? lt.gal : lt.gal) + c.gallons;
        out.line = 'LOAD · ' + gal(c.gallons) + ' ' + fuelCode(state, c.fuelId) + ' → ' + c.tank + ' · now ' + gal(after);
        if (lt.gal > 0 && lt.fuelId && lt.fuelId !== c.fuelId)
          out.warnings.push(c.tank + ' still had ' + gal(lt.gal) + ' ' + fuelCode(state, lt.fuelId) + '. Mixing fuels. Use SET if the tank was emptied.');
        if (lt.cap && after > lt.cap) out.warnings.push(c.tank + ' holds ' + gal(lt.cap) + '. This would put it at ' + gal(after) + '.');
        break;
      }

      case 'SALE': {
        c.vehicleId = myWagon(state);
        // client
        if (!c.clientId) {
          var existing = clientByName(state, c.clientName);
          if (existing) c.clientId = existing.id; else out.isNewClient = true;
        }
        // no client named (e.g. a sale sent from the calculator): ask, offering today's stops first
        if (!c.clientId && !c.clientName) {
          var sug = (state.suggestClients || []).map(function (id) { return clientById(state, id); }).filter(Boolean);
          if (sug.length < 6) (state.clients || []).slice().sort(function (a, b) { return String(b.lastDelivery || '').localeCompare(String(a.lastDelivery || '')); })
            .forEach(function (x) { if (sug.length < 6 && sug.indexOf(x) < 0) sug.push(x); });
          out.ask = { field: 'clientId', question: 'Which client? (Or ✎ Fix and add "to <name>".)',
            options: sug.map(function (x) { return { value: x.id, label: x.name }; }) };
          out.isNewClient = false;
          out.line = 'SALE · ? · ' + p.code + ' · ' + gal(c.gallons) + (c.amount != null ? ' · ' + money(c.amount) : '');
          break;
        }
        var cname = c.clientId ? clientById(state, c.clientId).name : c.clientName;
        // client tank
        if (c.clientId && !c.clientTankId) {
          var cts = clientTanks(state, c.clientId, c.productId);
          if (cts.length === 1) c.clientTankId = cts[0].id;
          else if (cts.length > 1) {
            out.ask = { field: 'clientTankId', question: 'Which ' + cname + ' ' + p.code + ' tank?',
              options: cts.map(function (t, i) { return { value: t.id, label: (t.notes ? t.notes.replace(/^Example\.?\s*/, '') : 'Tank ' + (i + 1)) || ('Tank ' + (i + 1)) }; }) };
          }
        }
        // wagon tank
        if (!out.ask && !c.tank) {
          var holding = Object.keys(tanks).filter(function (k) { return tanks[k].fuelId === c.fuelId && tanks[k].gal > 0; });
          if (holding.length === 1) c.tank = holding[0];
          else {
            var opts = holding.length ? holding : Object.keys(tanks);
            out.ask = { field: 'tank', question: holding.length ? 'Which tank?' : 'Which tank? None shows ' + fuelCode(state, c.fuelId) + '.',
              options: opts.map(function (k) { return { value: k, label: k + ' · ' + gal(tanks[k].gal) + ' ' + fuelCode(state, tanks[k].fuelId) }; }) };
          }
        }
        // hose
        if (!out.ask && !c.hose) {
          out.ask = { field: 'hose', question: 'Which hose?',
            options: ['DS', 'CS'].map(function (h) { return { value: h, label: h + (hoses[h] ? ' · holds ' + fuelCode(state, hoses[h]) : '') }; }) };
        }
        // A sale never asks about the hose: whatever was in it went into the client's tank.
        // (Pumping it back into a wagon tank is its own entry: cycle cs into t1 with t3.)
        var oldHoseFuel = c.hose ? hoses[c.hose] : null;
        var hv = hoseVol(state, c.hose);
        if (c.hose && oldHoseFuel && oldHoseFuel !== c.fuelId) c.hoseOldFuel = oldHoseFuel; else delete c.hoseOldFuel;
        // price
        var sheetPpg = tierPrice(state, c.productId, c.gallons);
        var ppg = c.ppgCustom != null ? c.ppgCustom : sheetPpg;
        c.customPrice = c.ppgCustom != null;
        if (ppg != null) c.ppg = ppg;
        if ((c.amount == null || c.amountFromSheet) && ppg != null) { c.amount = saleTotal(ppg, c.gallons); c.amountFromSheet = true; }
        var st = c.tank ? tanks[c.tank] : null;
        var left = st ? st.gal - c.gallons : null;
        // $/gal always shown, for the customer's receipt: SALE · Sky Service · UNL @ 4.799 · 44 gal · $211.16
        out.line = 'SALE · ' + cname + ' · ' + p.code + (ppg != null ? ' @ ' + ppgText(ppg) + (c.customPrice ? ' custom' : '') : '') +
          ' · ' + gal(c.gallons) + (c.amount != null ? ' · ' + money(c.amount) : '') +
          (c.tank ? ' · ' + c.tank + ' → ' + gal(left) + ' left' : '') + (c.hose ? ' · ' + c.hose : '');
        if (out.isNewClient) out.warnings.push('New client: ' + cname + '.');
        if (c.amountFromSheet) out.warnings.push('No amount given. Used ' + (c.customPrice ? 'the custom price' : 'the price sheet') + ': ' + money(c.amount) + '.');
        else if (ppg != null && c.amount != null && Math.abs(c.amount - saleTotal(ppg, c.gallons)) >= 0.005)
          out.warnings.push((c.customPrice ? 'At the custom price that\'s ' : 'Price sheet says ') + money(saleTotal(ppg, c.gallons)) + ' (' + gal(c.gallons) + ' at $' + ppg.toFixed(3) + ').');
        if (st && st.fuelId && st.fuelId !== c.fuelId)
          out.warnings.push(c.tank + ' holds ' + fuelCode(state, st.fuelId) + ', not ' + fuelCode(state, c.fuelId) + '.');
        if (left != null && left < 0) out.warnings.push(c.tank + ' only shows ' + gal(st.gal) + '.');
        if (c.hoseOldFuel) {
          var hf = fuel(state, c.hoseOldFuel), pf = fuel(state, c.fuelId);
          if (hf && pf && hf.cls !== pf.cls) out.warnings.push('⚠ ' + c.hose + ' hose holds ' + hf.code + ' (' + hf.cls + '). This is ' + pf.code + '.');
          out.warnings.push('About ' + gal(hv) + ' ' + hf.code + ' from the ' + c.hose + ' hose went into ' + cname + '\'s tank.');
          c.note = 'About ' + gal(hv) + ' ' + hf.code + ' from the ' + c.hose + ' hose went into this delivery';
        }
        if (c.customPrice) c.note = (c.note ? c.note + '. ' : '') + 'Custom price';
        if (c.clientId) out.chips = chipsForClient(state, c.clientId);
        else out.chips = [
          { label: cname + ' address', fill: cname + ' address: ' }, { label: cname + ' phone', fill: cname + ' phone: ' },
          { label: cname + ' ' + p.code + ' tank capacity', fill: cname + ' ' + p.code + ' tank capacity: ' }];
        break;
      }

      case 'ADJUST_TANK': {
        c.vehicleId = myWagon(state);
        var at = tanks[c.tank] || { gal: 0 };
        if (!c.fuelId) c.fuelId = at.fuelId || null;
        c.gap = Math.round((c.gallons - (at.gal || 0)) * 10) / 10;
        c.note = 'Break in chain: log had ' + gal(at.gal || 0) + (at.fuelId ? ' ' + fuelCode(state, at.fuelId) : '');
        out.line = 'SET · ' + c.tank + ' = ' + gal(c.gallons) + ' ' + fuelCode(state, c.fuelId) + ' · was ' + gal(at.gal || 0) +
          (at.fuelId ? ' ' + fuelCode(state, at.fuelId) : '') + ' (' + (c.gap >= 0 ? '+' : '') + c.gap + ')';
        out.warnings.push('Marked as a break in the chain.');
        break;
      }

      case 'HOSE_CYCLE': {
        c.vehicleId = myWagon(state);
        if (!c.gallons) c.gallons = hoseVol(state, c.hose);
        var hold = hoses[c.hose] || null, dt = tanks[c.tank] || { gal: 0 }, stk = tanks[c.srcTank] || { gal: 0 };
        c.hoseOldFuel = hold; c.fuelId = stk.fuelId || null;
        out.line = 'CYCLE · ' + c.hose + ' · ' + gal(c.gallons) + ' ' + fuelCode(state, hold) + ' → ' + c.tank + ' (now ' + gal(dt.gal + c.gallons) + ')' +
          ' · refilled from ' + c.srcTank + ' (' + fuelCode(state, c.fuelId) + ', now ' + gal(stk.gal - c.gallons) + ')';
        if (hold && dt.fuelId && hold !== dt.fuelId && dt.gal > 0)
          out.warnings.push('⚠ ' + c.hose + ' held ' + fuelCode(state, hold) + ', but ' + c.tank + ' holds ' + fuelCode(state, dt.fuelId) + '. Mixing fuels.');
        if (hold && hold === c.fuelId) out.warnings.push(c.hose + ' already held ' + fuelCode(state, hold) + '. Nothing changes in the hose.');
        if (stk.gal - c.gallons < 0) out.warnings.push(c.srcTank + ' only shows ' + gal(stk.gal) + '.');
        c.note = 'Cycled ' + c.hose + ': ' + gal(c.gallons) + ' ' + fuelCode(state, hold) + ' into ' + c.tank + ', refilled from ' + c.srcTank;
        break;
      }

      case 'CLIENT_DELETE': {
        var dl = clientById(state, c.clientId);
        out.line = 'DELETE CLIENT · ' + (dl ? dl.name : c.clientName);
        if (dl && dl.deliveries) out.warnings.push('Their ' + dl.deliveries + ' past deliver' + (dl.deliveries === 1 ? 'y stays' : 'ies stay') + ' in the log. ✎ Fix brings the client back.');
        else out.warnings.push('✎ Fix brings the client back.');
        break;
      }

      case 'CLIENT_ADD': {
        var ex0 = clientByName(state, c.clientName);
        if (ex0) { c.clientId = ex0.id; out.line = ex0.name + ' · already on file'; out.chips = chipsForClient(state, ex0.id); break; }
        out.isNewClient = true;
        out.line = ['NEW CLIENT · ' + c.clientName, c.address, c.phone, c.plusCode ? 'plus code ' + c.plusCode : '']
          .concat(c.notes || []).filter(Boolean).join(' · ');
        out.chips = [];
        if (!c.address) out.chips.push({ label: c.clientName + ' address', fill: c.clientName + ' address: ' });
        if (!c.phone) out.chips.push({ label: c.clientName + ' phone', fill: c.clientName + ' phone: ' });
        out.openClient = true;
        break;
      }

      case 'HOSE_VOLUME':
        c.vehicleId = myWagon(state);
        out.line = c.hose + ' hose holds ' + gal(c.gallons);
        break;

      case 'CLIENT_PIN': {
        var pcl = clientById(state, c.clientId);
        out.line = pcl.name + ' · pinned here';
        if (c.lat == null) out.warnings.push('No location from the phone. Turn on location and try again.');
        break;
      }

      case 'ADJUST_HOSE':
        c.vehicleId = myWagon(state);
        c.note = 'Break in chain: hose set by hand';
        out.line = 'SET · ' + c.hose + ' hose = ' + fuelCode(state, c.fuelId);
        break;

      case 'PRICE':
        out.line = 'PRICE · ' + p.code + ' · ' + c.prices.map(function (x) { return '$' + x.toFixed(3); }).join(' / ');
        break;

      case 'NOTE': {
        var nc = c.clientId ? clientById(state, c.clientId) : null;
        if (nc && c.productId) {
          var nts = clientTanks(state, c.clientId, c.productId);
          if (nts.length) c.clientTankId = nts[0].id; else c.newTank = true;
        }
        out.line = 'NOTE · ' + (nc ? nc.name + (p ? ' ' + p.code + ' tank' : '') + ' · ' : '') + c.text;
        if (c.newTank) out.warnings.push('New tank on file: ' + nc.name + ' ' + p.code + '.');
        if (nc) out.chips = chipsForClient(state, nc.id);
        break;
      }

      case 'CLIENT_FIELD': {
        var fc = clientById(state, c.clientId);
        out.line = fc.name + ' · ' + FIELD_LABEL[c.field] + ' = ' + c.value;
        if (c.field === 'plusCode') {
          var pd = plusDecode(c.value);
          if (pd) { c.lat = pd.lat; c.lng = pd.lng; }
          out.warnings.push('Navigate now goes to the plus code. The address stays for receipts.');
        }
        out.chips = chipsForClient(state, c.clientId).filter(function (ch) { return ch.label !== fc.name + ' ' + FIELD_LABEL[c.field]; });
        break;
      }

      case 'TANK_STATUS':
      case 'TANK_CAPACITY': {
        var tc = clientById(state, c.clientId);
        var tts = clientTanks(state, c.clientId, c.productId);
        if (tts.length === 1) c.clientTankId = tts[0].id;
        else if (tts.length > 1 && !c.clientTankId)
          out.ask = { field: 'clientTankId', question: 'Which ' + tc.name + ' ' + p.code + ' tank?',
            options: tts.map(function (t, i) { return { value: t.id, label: t.notes || ('Tank ' + (i + 1)) }; }) };
        else if (!tts.length) c.newTank = true;
        out.line = tc.name + ' ' + p.code + ' tank · ' + (c.type === 'TANK_STATUS' ? c.status : gal(c.capacity) + ' capacity');
        if (c.newTank) out.warnings.push('New tank on file: ' + tc.name + ' ' + p.code + '.');
        var lbl = tc.name + ' ' + p.code + ' tank ' + (c.type === 'TANK_STATUS' ? 'status' : 'capacity');
        out.chips = chipsForClient(state, c.clientId).filter(function (ch) { return ch.label !== lbl; });
        break;
      }

      case 'TANK_ADD': {
        if (!c.clientId) { var ec = clientByName(state, c.clientName); if (ec) c.clientId = ec.id; else out.isNewClient = true; }
        var tn = c.clientId ? clientById(state, c.clientId).name : c.clientName;
        var count = c.clientId ? clientTanks(state, c.clientId, c.productId).length : 0;
        out.line = 'TANK ADDED · ' + tn + ' · ' + p.code + (count ? ' (now ' + (count + 1) + ' ' + p.code + ' tanks)' : '');
        if (out.isNewClient) out.warnings.push('New client: ' + tn + '.');
        break;
      }

      case 'VEHICLE_ADD': {
        var vt = titleCase(c.vtype.replace(/^1 ton$/, 'one-ton').replace(/^one ton$/, 'one-ton'));
        var ev = vehicle(state, c.vtype);
        if (ev && (!ev.unit || !c.unit)) { c.vehicleId = ev.id; c.existing = true; }
        c.vtype = ev ? ev.type : vt;
        out.line = (c.existing ? 'VEHICLE · ' : 'VEHICLE ADDED · ') + c.vtype + (c.unit ? ' · unit ' + c.unit : '');
        if (c.existing && !c.unit) out.warnings.push('Already on file.');
        if (!c.unit) out.chips = [{ label: c.vtype + ' unit #', fill: c.vtype + ' unit #: ' }];
        break;
      }

      case 'VEHICLE_UNIT':
        out.line = vehicleLabel(state, c.vehicleId) + ' · unit # = ' + c.unit;
        break;

      case 'HISTORY': {
        if (!c.clientId && c.clientName) { var hx = clientByName(state, c.clientName); if (hx) c.clientId = hx.id; else out.isNewClient = true; }
        var hc2 = c.clientId ? clientById(state, c.clientId) : null, hname = hc2 ? hc2.name : (c.clientName || '?');
        var hppg = c.ppgCustom != null ? c.ppgCustom : tierPrice(state, c.productId, c.gallons);
        if (hppg != null) c.ppg = hppg;
        if (c.amount == null && hppg != null) { c.amount = saleTotal(hppg, c.gallons); out.warnings.push('No amount given. Used today\'s price sheet: ' + money(c.amount) + '.'); }
        out.line = 'PAST SALE · ' + hname + ' · ' + p.code + (hppg != null ? ' @ ' + ppgText(hppg) : '') + ' · ' + gal(c.gallons) +
          (c.amount != null ? ' · ' + money(c.amount) : '') + ' · ' + c.fillDate;
        out.warnings.push('Dated, so it\'s a past sale: it goes in History. Wagon tanks and Stock Control are unchanged.');
        if (out.isNewClient) out.warnings.push('New client: ' + hname + '.');
        c.note = 'Past sale ' + c.fillDate;
        break;
      }

      case 'FUEL_UP': {
        c.vehicleId = c.vehicleId || myWagon(state);
        out.line = 'FUEL UP · ' + vehicleLabel(state, c.vehicleId) + ' · ' + gal(c.gallons);
        c.note = 'Vehicle fuel (not cargo)';
        break;
      }

      case 'WORK':
        out.line = ['WORK', vehicleLabel(state, c.vehicleId), c.action + ' ' + c.what + ' at ' + c.place].join(' · ');
        c.note = c.action + ' ' + c.what + ' at ' + c.place;
        if (c.clientId) out.chips = chipsForClient(state, c.clientId);
        if (c.vehicleId) out.chips = out.chips.concat(chipsForVehicle(state, c.vehicleId));
        break;
    }
    // every entry offers a note: about the client when there is one, else a plain note
    if (out.line && !out.ask) {
      var nC0 = c.clientId ? clientById(state, c.clientId) : null, nn = nC0 ? nC0.name : (c.clientName || '');
      out.chips = (out.chips || []).concat([{ label: 'Add note', fill: 'note ' + (nn ? nn + ' ' : '') }]);
    }
    return out;
  }

  // ---------- apply: update state after a confirmed command ----------
  function apply(cmd, state, ts) {
    var w = state.wagon = state.wagon || { vehicleId: 'V01', tanks: {}, hoses: {} };
    var t;
    switch (cmd.type) {
      case 'TIME_IN': state.clockedIn = true; break;
      case 'HISTORY': {
        if (!cmd.clientId && cmd.clientName) ensureClient(state, cmd);
        var hcl2 = clientById(state, cmd.clientId);
        if (hcl2) (hcl2.fills = hcl2.fills || []).push({ ts: cmd.fillDate + 'T12:00:00', productId: cmd.productId, gallons: cmd.gallons, past: true });
        break;
      }
      case 'TIME_OUT': state.clockedIn = false; break;
      case 'MILES': {
        state.milesToday = state.milesToday || {};
        var mt = state.milesToday[cmd.vehicleId], d = today(ts);
        state.milesToday[cmd.vehicleId] = { date: d, count: (mt && mt.date === d ? mt.count : 0) + 1 };
        break;
      }
      case 'LOAD':
        t = w.tanks[cmd.tank] = w.tanks[cmd.tank] || { gal: 0, cap: 0 };
        t.gal = (t.gal || 0) + cmd.gallons; t.fuelId = cmd.fuelId; break;
      case 'SALE': {
        if (cmd.tank) { t = w.tanks[cmd.tank]; if (t) t.gal -= cmd.gallons; }
        if (cmd.hose) w.hoses[cmd.hose] = cmd.fuelId;
        ensureClientTank(state, cmd);
        var sct = (state.ctanks || []).filter(function (x) { return x.id === cmd.clientTankId; })[0];
        if (sct) { sct.lastGal = cmd.gallons; sct.lastFill = ts || new Date().toISOString(); }
        var scl = clientById(state, cmd.clientId);
        if (scl) {
          scl.lastDelivery = ts || new Date().toISOString();
          (scl.fills = scl.fills || []).push({ ts: scl.lastDelivery, productId: cmd.productId, gallons: cmd.gallons });
          if (cmd.lat != null && scl.pinSrc !== 'gps' && scl.pinSrc !== 'plus') { scl.lat = cmd.lat; scl.lng = cmd.lng; scl.pinSrc = 'gps'; }
        }
        break;
      }
      case 'HOSE_VOLUME': w.hoseVol = w.hoseVol || {}; w.hoseVol[cmd.hose] = cmd.gallons; break;
      case 'HOSE_CYCLE': {
        var dtk = w.tanks[cmd.tank], stk2 = w.tanks[cmd.srcTank];
        if (dtk) { dtk.gal += cmd.gallons; if (!dtk.fuelId && cmd.hoseOldFuel) dtk.fuelId = cmd.hoseOldFuel; }
        if (stk2) stk2.gal -= cmd.gallons;
        if (cmd.fuelId) w.hoses[cmd.hose] = cmd.fuelId;
        break;
      }
      case 'CLIENT_DELETE':
        state.clients = (state.clients || []).filter(function (x) { return x.id !== cmd.clientId; });
        break;
      case 'CLIENT_ADD': {
        if (!cmd.clientId) ensureClient(state, cmd);
        var na = clientById(state, cmd.clientId);
        if (na) {
          if (cmd.address && !na.address) na.address = cmd.address;
          if (cmd.phone && !na.phone) na.phone = cmd.phone;
          if (cmd.plusCode) setPlus(na, cmd.plusCode);
          if (cmd.notes && cmd.notes.length && !na.notes) na.notes = cmd.notes.join('. ');
        }
        break;
      }
      case 'CLIENT_PIN': {
        var pc = clientById(state, cmd.clientId);
        if (pc && cmd.lat != null) { pc.lat = cmd.lat; pc.lng = cmd.lng; pc.pinSrc = 'gps'; }
        break;
      }
      case 'ADJUST_TANK':
        t = w.tanks[cmd.tank] = w.tanks[cmd.tank] || { gal: 0, cap: 0 };
        t.gal = cmd.gallons; if (cmd.fuelId) t.fuelId = cmd.fuelId; break;
      case 'ADJUST_HOSE': w.hoses[cmd.hose] = cmd.fuelId; break;
      case 'PRICE': state.prices = state.prices || {}; state.prices[cmd.productId] = cmd.prices.slice(); break;
      case 'NOTE':
        if (cmd.clientId && cmd.productId) ensureClientTank(state, cmd);
        break;
      case 'CLIENT_FIELD': {
        var c = clientById(state, cmd.clientId);
        if (c) { if (cmd.field === 'plusCode') setPlus(c, cmd.value); else c[cmd.field] = cmd.value; }
        break;
      }
      case 'TANK_STATUS':
      case 'TANK_CAPACITY': {
        ensureClientTank(state, cmd);
        var ct = (state.ctanks || []).filter(function (x) { return x.id === cmd.clientTankId; })[0];
        if (ct) { if (cmd.type === 'TANK_STATUS') ct.status = cmd.status; else ct.capacity = cmd.capacity; }
        break;
      }
      case 'TANK_ADD':
        ensureClient(state, cmd);
        state.ctanks.push({ id: cmd.clientTankId || tmpId('CT'), clientId: cmd.clientId, productId: cmd.productId, status: 'Will-call', capacity: '', notes: '' });
        break;
      case 'VEHICLE_ADD':
        if (cmd.existing) { vehicleSet(state, cmd.vehicleId, 'unit', cmd.unit || ''); }
        else { cmd.vehicleId = cmd.vehicleId || tmpId('V'); (state.vehicles = state.vehicles || []).push({ id: cmd.vehicleId, unit: cmd.unit || '', type: cmd.vtype }); }
        break;
      case 'VEHICLE_UNIT': vehicleSet(state, cmd.vehicleId, 'unit', cmd.unit); break;
    }
    return state;
  }
  // Where Navigate goes: the plus code if there is one, else the map pin, else the address.
  // What Navigate sends to Google Maps: the plus code by default, else the address (unit / suite / # dropped,
  // Google only needs the street), else a pin. The card keeps the full address for receipts.
  function mapsAddress(address) {
    return String(address || '').split(',').map(function (x) { return x.trim(); }).filter(function (x) {
      return x && !/^(#|(apt|apartment|unit|suite|ste|bldg|building|space|spc|lot|no\.?)\b)/i.test(x);
    }).map(function (x) {
      return x.replace(/\s+(?:#\s*\w+|(?:apt|apartment|unit|suite|ste|bldg|space|spc)\.?\s*\w+)$/i, '');
    }).join(', ');
  }
  function navTarget(c) {
    if (!c) return '';
    if (c.plusCode) {
      var pc = String(c.plusCode).trim(), full = /^\S{8}\+/.test(pc);
      if (!full && !/\s/.test(pc) && cityOf(c.address)) return pc + ' ' + cityOf(c.address);   // Google finds it near that town
      return full || /\s/.test(pc) ? pc : (plusFull(pc) || pc);
    }
    if (c.address) return mapsAddress(c.address);
    if (c.lat != null && c.lng != null && c.lat !== '') return c.lat + ',' + c.lng;
    return '';
  }

  // ---------- day log (the company's fuel in / out sheet) ----------
  // events: OK rows, oldest first: { ts (ms), type, vehicle, tank, fuelId, gal, odo, milesKind }.
  // For each day: fuel on board before the day, each load (loads more than 45 min apart are separate
  // trips), billed, and what's left at the end. Over / short = (left + billed) - (before + loads):
  // 0 means every gallon is accounted for. It only moves off 0 when a "set tN to" reading corrects
  // the log, or a hose cycle moves fuel between tanks of different fuels.
  function dayLog(events, opts) {
    opts = opts || {};
    var fuels = opts.fuels || {}, vid = opts.vehicleId, gapMs = (opts.loadGapMin || 45) * 60000;
    var tanks = {}, days = [], byKey = {}, lastLoad = {};
    function code(fid) { return fuels[fid] ? fuels[fid].code : null; }
    function snap() {
      var o = {};
      Object.keys(tanks).forEach(function (k) { var t = tanks[k], cd = code(t.fuelId); if (cd) o[cd] = r1((o[cd] || 0) + t.gal); });
      return o;
    }
    function r1(x) { return Math.round(x * 100) / 100; }
    function add(o, k, v) { if (k) o[k] = r1((o[k] || 0) + v); }
    var TANK = { LOAD: 1, SALE: 1, ADJUST_TANK: 1, HOSE_RETURN: 1, HOSE_FILL: 1 };
    (events || []).forEach(function (e) {
      if (vid && e.vehicle && e.vehicle !== vid) return;
      var key = opts.dayOf ? opts.dayOf(e.ts) : new Date(e.ts).toISOString().slice(0, 10);
      var d = byKey[key];
      if (!d) { d = byKey[key] = { day: key, before: snap(), loads: [], billed: {}, retained: null, milesStart: null, milesEnd: null, active: false }; days.push(d); }
      var t = e.tank ? (tanks[e.tank] = tanks[e.tank] || { gal: 0, fuelId: null }) : null;
      var g = Number(e.gal) || 0;
      if (e.type === 'LOAD' && t) {
        t.gal += g; t.fuelId = e.fuelId || t.fuelId;
        var prev = lastLoad[key];
        if (!d.loads.length || (prev != null && e.ts - prev > gapMs)) d.loads.push({});
        add(d.loads[d.loads.length - 1], code(e.fuelId), g);
        lastLoad[key] = e.ts;
      } else if (e.type === 'SALE') {
        if (t) t.gal -= g;
        add(d.billed, code(e.fuelId), g);
      } else if (e.type === 'ADJUST_TANK' && t) { t.gal = g; if (e.fuelId) t.fuelId = e.fuelId; }
      else if (e.type === 'HOSE_RETURN' && t) t.gal += g;
      else if (e.type === 'HOSE_FILL' && t) t.gal -= g;
      else if (e.type === 'MILES' && e.odo != null && e.odo !== '') {
        var o = Number(e.odo);
        if (e.milesKind === 'END') d.milesEnd = o;
        else if (e.milesKind === 'START') { if (d.milesStart == null) d.milesStart = o; }
        else if (d.milesStart == null) d.milesStart = o; else d.milesEnd = o;
      }
      if (TANK[e.type] || e.type === 'MILES') d.active = true;
      d.retained = snap();
    });
    var order = opts.order || FUEL_ORDER;
    var allCodes = order.slice();
    Object.keys(fuels).forEach(function (f) { var cd = fuels[f].code; if (cd && allCodes.indexOf(cd) < 0) allCodes.push(cd); });
    return days.filter(function (d) { return d.active || d.day === opts.todayKey; }).map(function (d) {
      var toAcc = {}, acc = {}, os = {};
      allCodes.forEach(function (cd) {
        var a = (d.before[cd] || 0); d.loads.forEach(function (l) { a += l[cd] || 0; });
        toAcc[cd] = r1(a);
        acc[cd] = r1((d.retained[cd] || 0) + (d.billed[cd] || 0));
        os[cd] = Math.round((acc[cd] - toAcc[cd]) * 10) / 10;
      });
      return { day: d.day, fuels: allCodes, before: d.before, loads: d.loads, toAccount: toAcc, retained: d.retained,
               billed: d.billed, accounted: acc, overShort: os, milesStart: d.milesStart, milesEnd: d.milesEnd };
    });
  }

  function setPlus(c, code) {
    c.plusCode = code;
    var d = plusDecode(code);
    if (d) { c.lat = d.lat; c.lng = d.lng; c.pinSrc = 'plus'; }
  }
  function vehicleSet(state, id, k, v) { (state.vehicles || []).forEach(function (x) { if (x.id === id && v) x[k] = v; }); }
  function tmpId(prefix) { return prefix + '-new-' + Math.random().toString(36).slice(2, 7); }
  function ensureClient(state, cmd) {
    state.clients = state.clients || [];
    if (!cmd.clientId) {
      var ex = clientByName(state, cmd.clientName);
      if (ex) cmd.clientId = ex.id;
      else { cmd.clientId = tmpId('C'); state.clients.push({ id: cmd.clientId, name: cmd.clientName }); }
    }
  }
  function ensureClientTank(state, cmd) {
    ensureClient(state, cmd);
    state.ctanks = state.ctanks || [];
    if (!cmd.clientTankId) {
      var ts = clientTanks(state, cmd.clientId, cmd.productId);
      if (ts.length) cmd.clientTankId = ts[0].id;
      else { cmd.clientTankId = tmpId('CT'); state.ctanks.push({ id: cmd.clientTankId, clientId: cmd.clientId, productId: cmd.productId, status: 'Will-call', capacity: '', notes: '' }); }
    }
  }

  return {
    parse: parse, resolve: resolve, apply: apply, chipsForClient: chipsForClient,
    product: product, productById: productById, clientByName: clientByName, clientById: clientById,
    fuelCode: fuelCode, money: money, gal: gal, norm: norm, tierPrice: tierPrice,
    companyRound: companyRound, saleTotal: saleTotal, hoseVol: hoseVol, cityOf: cityOf,
    plusDecode: plusDecode, plusFull: plusFull, splitNewClient: splitNewClient, navTarget: navTarget, mapsAddress: mapsAddress, dayLog: dayLog,
    recode: recode, FUEL_ORDER: FUEL_ORDER
  };
})();
if (typeof module !== 'undefined') module.exports = GB;
