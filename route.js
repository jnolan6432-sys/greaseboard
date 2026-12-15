/*
 * Itinerary stop order, worked out on the phone with no paid map service.
 *
 * Chief's rule: every trip is a round trip from the shop, and left turns onto US-97 and OR-126
 * are the ones to avoid. Driving a counterclockwise loop does that: go out along the east side
 * of US-97 heading north, then come back down the west side heading south. Every stop is then on
 * the right-hand side, and every turn back onto the highway is a right turn.
 *
 * Here that becomes: stops east of US-97 first, south to north; then stops west of it, north to
 * south. Stops along OR-126 fall in the same sweep (south side going out, north side coming back).
 * Dirt roads aren't known, so the order can be fixed by dragging a stop in the list.
 */
var GBRoute = (function () {
  'use strict';

  // US-97 through Central Oregon, south to north, as [lat, lng] (approximate, good to a few hundred metres).
  var US97 = [
    [43.90, -121.40], [44.05, -121.31], [44.10, -121.30], [44.17, -121.27], [44.22, -121.22], [44.245, -121.19],
    [44.26, -121.178], [44.29, -121.176], [44.32, -121.177], [44.353, -121.178], [44.38, -121.185], [44.40, -121.195],
    [44.43, -121.19], [44.47, -121.175], [44.50, -121.165], [44.55, -121.15], [44.60, -121.135], [44.633, -121.129],
    [44.70, -121.13], [44.80, -121.15]
  ];
  var SHOP = { lat: 44.2726, lng: -121.1709, address: '213 E Antler Ave, Redmond, OR 97756' };

  function lng97(lat) {
    if (lat <= US97[0][0]) return US97[0][1];
    for (var i = 1; i < US97.length; i++) {
      if (lat <= US97[i][0]) {
        var a = US97[i - 1], b = US97[i], f = (lat - a[0]) / (b[0] - a[0]);
        return a[1] + f * (b[1] - a[1]);
      }
    }
    return US97[US97.length - 1][1];
  }
  function side(lat, lng) { return lng >= lng97(lat) ? 'east' : 'west'; }

  // stops: [{..., lat, lng}] -> the same stops in driving order. Stops with no location go last, as they were.
  function order(stops) {
    var east = [], west = [], unknown = [];
    stops.forEach(function (s) {
      if (s.lat == null || s.lng == null || isNaN(s.lat)) unknown.push(s);
      else (side(s.lat, s.lng) === 'east' ? east : west).push(s);
    });
    east.sort(function (a, b) { return a.lat - b.lat; });
    west.sort(function (a, b) { return b.lat - a.lat; });
    return east.concat(west, unknown);
  }

  return { order: order, side: side, lng97: lng97, SHOP: SHOP };
})();
if (typeof module !== 'undefined') module.exports = GBRoute;
