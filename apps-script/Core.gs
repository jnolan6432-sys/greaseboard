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
    'gate': 'gate', 'gate code': 'gate', 'code': 'gate'
  };
  var FIELD_LABEL = { address: 'address', phone: 'phone', billing: 'billing account', gate: 'gate code' };

  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  function num(s) { return parseFloat(String(s).replace(/[$,]/g, '')); }
  function money(n) { return '$' + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function gal(n) { return (Math.round(n * 10) / 10) + ' gal'; }
  function titleCase(s) { return String(s).replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }); }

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
  function myWagon(state) { return (state.wagon && state.wagon.vehicleId) || 'V01'; }
  function vehicleLabel(state, id) {
    var vs = state.vehicles || [];
    for (var i = 0; i < vs.length; i++) if (vs[i].id === id) return vs[i].unit ? vs[i].unit : vs[i].type;
    return id;
  }

  // ---------- parse: text -> command ----------
  function parse(text, state) {
    var raw = String(text || '').trim();
    var s = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    var m;
    if (!s) return null;

    if ((m = s.match(/^clock(?:\s+(in|out))?$/))) return { type: 'CLOCK', dir: m[1] || null };

    if ((m = s.match(/^(?:(\S+(?: ton)?)\s+)?(?:mileage|miles|odometer|odo)\s+([\d,]+)$/)))
      return { type: 'MILES', unit: m[1] || null, odometer: num(m[2]) };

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

    // SALE or LOAD: [hose] <gallons> <product> to <client | tN> [$amount] [tN]
    var hose = null, body = s;
    if ((m = body.match(/^(ds|cs|dh|ch)\s+(.+)$/))) { hose = HOSES[m[1]]; body = m[2]; }
    if ((m = body.match(/^([\d.,]+)\s*(?:gal(?:lons?|s)?\s+)?(\S+)\s+(?:to|into|in)\s+(.+)$/))) {
      var gp = product(state, m[2]);
      if (gp) {
        var g2 = num(m[1]), target = m[3];
        var lt = target.match(/^t([123])$/);
        if (lt) return { type: 'LOAD', tank: 'T' + lt[1], gallons: g2, productId: gp.id };
        var amount = null, tank = null, words = target.split(' '), keep = [];
        words.forEach(function (w) {
          if (/^\$[\d,]+(\.\d+)?$/.test(w) || /^[\d,]*\.\d{2}$/.test(w)) amount = num(w);
          else if (/^t[123]$/.test(w)) tank = w.toUpperCase();
          else if (w !== 'from') keep.push(w);
        });
        var name = keep.join(' ');
        var sc = clientByName(state, name);
        return {
          type: 'SALE', hose: hose, gallons: g2, productId: gp.id, amount: amount, tank: tank,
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
          if (val) return { type: 'CLIENT_FIELD', clientId: cp.client.id, field: CLIENT_FIELDS[fk], value: val };
        }
      }
    }

    // Work: "<vehicle> to <place> [to <task>]"
    if ((m = s.match(/^(.+?)\s+to\s+(.+?)(?:\s+to\s+(.+))?$/))) {
      var wv = vehicle(state, m[1]);
      if (wv) {
        var place = m[2], wc = clientByName(state, place);
        var rawWords = raw.split(/\s+/);
        var task = m[3] ? raw.slice(raw.toLowerCase().lastIndexOf(' to ' + m[3]) + 4) : '';
        return { type: 'WORK', vehicleId: wv.id, clientId: wc ? wc.id : null, place: wc ? wc.name : titleCase(place), task: task };
      }
    }
    if ((m = s.match(/^work\s+(.+)$/))) return { type: 'WORK', vehicleId: null, clientId: null, place: '', task: raw.replace(/^\s*work\s+/i, '') };

    return null;
  }

  // ---------- missing-info chips ----------
  function chipsForClient(state, clientId) {
    var c = clientById(state, clientId);
    var chips = [];
    if (!c) return chips;
    ['address', 'phone', 'billing', 'gate'].forEach(function (f) {
      if (!c[f]) chips.push({ label: c.name + ' ' + FIELD_LABEL[f], fill: c.name + ' ' + FIELD_LABEL[f] + ': ' });
    });
    clientTanks(state, clientId).forEach(function (t) {
      var p = productById(state, t.productId), code = p ? p.code : t.productId;
      if (!t.status) chips.push({ label: c.name + ' ' + code + ' tank status', fill: c.name + ' ' + code + ' tank status: ' });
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
        out.line = c.type === 'TIME_IN' ? 'Clocked IN' : 'Clocked OUT';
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
            options: ['DS', 'CS'].map(function (h) { return { value: h, label: h + (hoses[h] ? ' · last ' + fuelCode(state, hoses[h]) : '') }; }) };
        }
        // price
        var ppg = tierPrice(state, c.productId, c.gallons);
        if (ppg != null) c.ppg = ppg;
        if (c.amount == null && ppg != null) { c.amount = Math.round(ppg * c.gallons * 100) / 100; c.amountFromSheet = true; }
        var st = c.tank ? tanks[c.tank] : null;
        var left = st ? st.gal - c.gallons : null;
        out.line = 'SALE · ' + cname + ' · ' + p.code + ' · ' + gal(c.gallons) + (c.amount != null ? ' · ' + money(c.amount) : '') +
          (c.tank ? ' · ' + c.tank + ' → ' + gal(left) + ' left' : '') + (c.hose ? ' · ' + c.hose : '');
        if (out.isNewClient) out.warnings.push('New client: ' + cname + '.');
        if (c.amountFromSheet) out.warnings.push('No amount given. Used the price sheet: ' + money(c.amount) + '.');
        else if (ppg != null && c.amount != null && Math.abs(c.amount - ppg * c.gallons) >= 0.5)
          out.warnings.push('Price sheet says ' + money(ppg * c.gallons) + ' (' + gal(c.gallons) + ' at $' + ppg.toFixed(3) + ').');
        if (st && st.fuelId && st.fuelId !== c.fuelId)
          out.warnings.push(c.tank + ' holds ' + fuelCode(state, st.fuelId) + ', not ' + fuelCode(state, c.fuelId) + '.');
        if (left != null && left < 0) out.warnings.push(c.tank + ' only shows ' + gal(st.gal) + '.');
        if (c.hose && hoses[c.hose] && hoses[c.hose] !== c.fuelId) {
          var hf = fuel(state, hoses[c.hose]), pf = fuel(state, c.fuelId);
          if (hf && pf && hf.cls !== pf.cls) out.warnings.push('⚠ ' + c.hose + ' hose last ran ' + hf.code + ' (' + hf.cls + '). This is ' + pf.code + '.');
          else if (hf) out.warnings.push(c.hose + ' hose last ran ' + hf.code + '.');
        }
        if (c.clientId) out.chips = chipsForClient(state, c.clientId);
        else out.chips = [
          { label: cname + ' address', fill: cname + ' address: ' }, { label: cname + ' phone', fill: cname + ' phone: ' },
          { label: cname + ' billing account', fill: cname + ' billing account: ' }, { label: cname + ' gate code', fill: cname + ' gate code: ' },
          { label: cname + ' ' + p.code + ' tank status', fill: cname + ' ' + p.code + ' tank status: ' },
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

      case 'WORK':
        var head = [c.vehicleId ? vehicleLabel(state, c.vehicleId) : '', c.place || ''].filter(Boolean).join(' → ');
        out.line = ['WORK', head, c.task].filter(Boolean).join(' · ');
        c.note = [c.place ? 'To ' + c.place : '', c.task].filter(Boolean).join(': ');
        if (c.clientId) out.chips = chipsForClient(state, c.clientId);
        if (c.vehicleId) out.chips = out.chips.concat(chipsForVehicle(state, c.vehicleId));
        break;
    }
    return out;
  }

  // ---------- apply: update state after a confirmed command ----------
  function apply(cmd, state, ts) {
    var w = state.wagon = state.wagon || { vehicleId: 'V01', tanks: {}, hoses: {} };
    var t;
    switch (cmd.type) {
      case 'TIME_IN': state.clockedIn = true; break;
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
      case 'SALE':
        if (cmd.tank) { t = w.tanks[cmd.tank]; if (t) t.gal -= cmd.gallons; }
        if (cmd.hose) w.hoses[cmd.hose] = cmd.fuelId;
        ensureClientTank(state, cmd);
        break;
      case 'ADJUST_TANK':
        t = w.tanks[cmd.tank] = w.tanks[cmd.tank] || { gal: 0, cap: 0 };
        t.gal = cmd.gallons; if (cmd.fuelId) t.fuelId = cmd.fuelId; break;
      case 'ADJUST_HOSE': w.hoses[cmd.hose] = cmd.fuelId; break;
      case 'PRICE': state.prices = state.prices || {}; state.prices[cmd.productId] = cmd.prices.slice(); break;
      case 'NOTE':
        if (cmd.clientId && cmd.productId) ensureClientTank(state, cmd);
        break;
      case 'CLIENT_FIELD': { var c = clientById(state, cmd.clientId); if (c) c[cmd.field] = cmd.value; break; }
      case 'TANK_STATUS':
      case 'TANK_CAPACITY': {
        ensureClientTank(state, cmd);
        var ct = (state.ctanks || []).filter(function (x) { return x.id === cmd.clientTankId; })[0];
        if (ct) { if (cmd.type === 'TANK_STATUS') ct.status = cmd.status; else ct.capacity = cmd.capacity; }
        break;
      }
      case 'TANK_ADD':
        ensureClient(state, cmd);
        state.ctanks.push({ id: cmd.clientTankId || tmpId('CT'), clientId: cmd.clientId, productId: cmd.productId, status: '', capacity: '', notes: '' });
        break;
      case 'VEHICLE_ADD':
        if (cmd.existing) { vehicleSet(state, cmd.vehicleId, 'unit', cmd.unit || ''); }
        else { cmd.vehicleId = cmd.vehicleId || tmpId('V'); (state.vehicles = state.vehicles || []).push({ id: cmd.vehicleId, unit: cmd.unit || '', type: cmd.vtype }); }
        break;
      case 'VEHICLE_UNIT': vehicleSet(state, cmd.vehicleId, 'unit', cmd.unit); break;
    }
    return state;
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
      else { cmd.clientTankId = tmpId('CT'); state.ctanks.push({ id: cmd.clientTankId, clientId: cmd.clientId, productId: cmd.productId, status: '', capacity: '', notes: '' }); }
    }
  }

  return {
    parse: parse, resolve: resolve, apply: apply, chipsForClient: chipsForClient,
    product: product, productById: productById, clientByName: clientByName, clientById: clientById,
    fuelCode: fuelCode, money: money, gal: gal, norm: norm, tierPrice: tierPrice
  };
})();
if (typeof module !== 'undefined') module.exports = GB;
