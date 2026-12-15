// Checks the itinerary's counterclockwise stop order on Chief's own example.
// Usage: node test/route.test.js
var R = require('../route.js'), assert = require('assert');
var pts = { 'W Terrebonne': [44.36, -121.20], 'E Redmond': [44.27, -121.14], 'W Redmond': [44.27, -121.21],
  'E Culver': [44.52, -121.14], 'W Culver': [44.525, -121.212], 'E Terrebonne': [44.355, -121.16], 'No pin': [null, null] };
var out = R.order(Object.keys(pts).map(function (k) { return { n: k, lat: pts[k][0], lng: pts[k][1] }; })).map(function (s) { return s.n; });
assert.deepEqual(out, ['E Redmond', 'E Terrebonne', 'E Culver', 'W Culver', 'W Terrebonne', 'W Redmond', 'No pin']);
console.log(out.join(' > ') + '\nRoute checks passed.');
