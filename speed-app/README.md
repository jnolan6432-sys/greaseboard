# Greaseboard Speed

A small Android companion to Greaseboard: one ongoing notification with your current speed and the speed limit. It keeps updating while another app is on screen, which the Greaseboard web app cannot do, because Chrome stops GPS for a web app once it is in the background.

- **Speed** is the phone's GPS speed, once a second. After 5 seconds without a fix it shows a dash.
- **Limit** comes from road data saved in the app (`assets/limits.bin`), so it needs no signal. A road with no listed limit shows a dash. Where trucks have a lower limit (60 against 65 on US-97), the truck limit is shown and the car limit goes on the second line.
- **On/off:** the Speed tile in the pull-down menu, the app's button, or Turn off on the notification. It turns itself off after two hours parked.
- The app has no internet permission, so your location stays on the phone.

Truck limits come from the map data, or from ORS 811.111 for US-97, US-197 and US-20 where the map only has the 65. The area is latitude 43.3 to 45.75, longitude -122.1 to -119.9.

Road data © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/), via [Overture Maps](https://overturemaps.org) release 2026-12-16.

## Building

`build.sh` explains what it needs. Raise `versionCode` in `AndroidManifest.xml` for every update, and sign with the same key, or the phone refuses to install over the old one. The key is not in this repo.

## Tests

- `test/RoadsTest.java`: plain Java, takes `assets/limits.bin` and optionally a file of fixes (`lat lon bearing road limit`, tab separated).
- `test/ServiceTest.java`: the real service, tile and screen on Robolectric (SDK 36). Pass the same fixes file as `-Ddrive=`.

## Refreshing the limits

`tools/fetch_roads.py`, then `tools/encode_limits.py assets/limits.bin`.
