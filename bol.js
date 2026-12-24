/*
 * Bill of lading as a PDF, laid out like the company's BOL template (EB Garamond, letter size).
 * Company, address and driver come from the sheet's BOL tab; each tank line uses the proper shipping
 * description of the fuel the tank is set up for, even at 0 gal. Built right on the phone, no service.
 */
var GBBol = (function () {
  'use strict';
  var W = { regular: [200, 250, 330, 468, 441, 650, 756, 200, 315, 315, 340, 590, 230, 274, 230, 399, 480, 480, 480, 480, 480, 480, 480, 480, 480, 480, 248, 228, 560, 566, 560, 376, 749, 692, 587, 710, 754, 564, 512, 729, 810, 340, 340, 681, 584, 901, 792, 763, 552, 763, 713, 465, 670, 738, 672, 916, 707, 578, 603, 331, 399, 331, 500, 500, 200, 399, 515, 407, 506, 390, 318, 435, 515, 245, 226, 469, 240, 778, 528, 495, 519, 522, 334, 323, 314, 527, 438, 685, 430, 438, 377, 376, 260, 376, 500], bold: [237, 290, 398, 484, 461, 702, 799, 237, 304, 304, 357, 601, 247, 316, 247, 406, 529, 529, 529, 529, 529, 529, 529, 529, 529, 529, 282, 247, 541, 629, 541, 395, 781, 720, 626, 709, 766, 575, 546, 719, 801, 364, 370, 763, 586, 917, 809, 760, 607, 760, 760, 494, 695, 745, 706, 1020, 750, 654, 596, 356, 406, 356, 514, 590, 237, 438, 542, 411, 553, 417, 360, 500, 559, 295, 266, 546, 285, 807, 566, 503, 551, 536, 414, 360, 375, 551, 483, 752, 505, 481, 437, 373, 276, 373, 545] };
  var BBOX = { regular: [-290, -294, 2500, 980], bold: [-313, -316, 2689, 1005] };
  // Fallback when the sheet's Fuels tab has no shipping description (ontology, fuels page)
  var SHIP = { gasoline: 'UN1203, Gasoline, 3, PG II', distillate: 'NA1993, Diesel fuel, 3, PG III' };
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function ascii(s) { return String(s == null ? '' : s).replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7e]/g, ''); }
  function width(text, font, size) {
    var t = ascii(text), w = 0;
    for (var i = 0; i < t.length; i++) w += W[font][t.charCodeAt(i) - 32] || 0;
    return w * size / 1000;
  }
  function pdfStr(s) { return '(' + ascii(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')'; }
  function dateLine(d) { return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }

  function shipFor(state, fuelId) {
    var f = (state.fuels || {})[fuelId];
    if (!f) return '';
    return f.ship || SHIP[f.cls] || '';
  }

  // What goes on the page, top to bottom (coordinates in points from the top-left, like the template).
  function lines(state, now) {
    var b = state.bol || {}, out = [];
    var tanks = (state.wagon || {}).tanks || {};
    var info = [b.address1, b.address2, b.phone].filter(Boolean);
    return {
      company: b.company || '', info: info,
      right: ['Bill of Lading', b.driver ? 'Driver: ' + b.driver : '', dateLine(now || new Date())].filter(Boolean),
      tanks: Object.keys(tanks).sort().map(function (k) { return { label: 'Tank ' + k.replace(/^T/, ''), ship: shipFor(state, tanks[k].fuelId) }; }),
      spill: b.spill || ''
    };
  }

  function content(L) {
    var ops = [], H = 792;
    function text(font, size, x, yTop, s) {
      ops.push('BT /' + (font === 'bold' ? 'F2' : 'F1') + ' ' + size + ' Tf ' + x.toFixed(2) + ' ' + (H - yTop).toFixed(2) + ' Td ' + pdfStr(s) + ' Tj ET');
    }
    // heading in small caps: first letter of each word 27 pt, the rest 23 pt, bold
    var x = 72.1;
    L.company.toUpperCase().split(' ').forEach(function (word, i) {
      if (i) { x += width(' ', 'bold', 23); }
      if (!word) return;
      text('bold', 27, x, 99.2, word[0]); x += width(word[0], 'bold', 27);
      if (word.length > 1) { text('bold', 23, x, 99.2, word.slice(1)); x += width(word.slice(1), 'bold', 23); }
    });
    L.info.forEach(function (s, i) { text('regular', 12, 72.1, 160.4 + i * 17.95, s); });
    L.right.forEach(function (s, i) { text('regular', 12, 540.16 - width(s, 'regular', 12), 172.85 + i * 17.95, s); });
    L.tanks.forEach(function (t, i) {
      text('bold', 12, 72.1, 352.35 + i * 53.85, t.label);
      text('regular', 12, 216.1, 352.35 + i * 53.85, t.ship);
    });
    if (L.spill) text('bold', 12, 306.07 - width(L.spill, 'bold', 12) / 2, 729.3, L.spill);
    return ops.join('\n');
  }

  // A small PDF writer: one page, two embedded TrueType fonts (ASCII subset of EB Garamond).
  function build(L, fonts) {
    var enc = new TextEncoder(), parts = [], offsets = [], len = 0;
    function push(x) { var b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; }
    function obj(n, body) { offsets[n] = len; push(n + ' 0 obj\n'); (Array.isArray(body) ? body : [body]).forEach(push); push('\nendobj\n'); }
    var stream = content(L);
    push('%PDF-1.4\n'); push(new Uint8Array([37, 226, 227, 207, 211, 10]));
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 8 0 R >> >> /Contents 4 0 R >>');
    obj(4, '<< /Length ' + enc.encode(stream).length + ' >>\nstream\n' + stream + '\nendstream');
    [['regular', 5, 'EBGaramond-Regular', 34], ['bold', 8, 'EBGaramond-Bold', 262178]].forEach(function (f) {
      var key = f[0], n = f[1], bb = BBOX[key], bytes = fonts[key];
      obj(n, '<< /Type /Font /Subtype /TrueType /BaseFont /' + f[2] + ' /FirstChar 32 /LastChar 126 /Widths [' + W[key].join(' ') +
        '] /FontDescriptor ' + (n + 1) + ' 0 R /Encoding /WinAnsiEncoding >>');
      obj(n + 1, '<< /Type /FontDescriptor /FontName /' + f[2] + ' /Flags ' + f[3] + ' /FontBBox [' + bb.join(' ') +
        '] /ItalicAngle 0 /Ascent 1007 /Descent -298 /CapHeight 650 /StemV ' + (key === 'bold' ? 120 : 80) + ' /FontFile2 ' + (n + 2) + ' 0 R >>');
      obj(n + 2, ['<< /Length ' + bytes.length + ' /Length1 ' + bytes.length + ' >>\nstream\n', bytes, '\nendstream']);
    });
    var xref = len, count = 11;
    push('xref\n0 ' + count + '\n0000000000 65535 f \n');
    for (var i = 1; i < count; i++) push(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
    push('trailer\n<< /Size ' + count + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    var out = new Uint8Array(len), at = 0;
    parts.forEach(function (p) { out.set(p, at); at += p.length; });
    return out;
  }

  var fontCache = null;
  function loadFonts() {
    if (fontCache) return Promise.resolve(fontCache);
    return Promise.all(['regular', 'bold'].map(function (k) {
      return fetch('fonts/ebgaramond-' + k + '.ttf').then(function (r) { if (!r.ok) throw new Error('font'); return r.arrayBuffer(); });
    })).then(function (b) { fontCache = { regular: new Uint8Array(b[0]), bold: new Uint8Array(b[1]) }; return fontCache; });
  }
  function pdf(state, now) { return loadFonts().then(function (f) { return build(lines(state, now), f); }); }

  return { lines: lines, pdf: pdf, build: build, width: width, dateLine: dateLine, SHIP: SHIP };
})();
if (typeof module !== 'undefined') module.exports = GBBol;
