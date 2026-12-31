#!/bin/bash
# Builds greaseboard-speed.apk without Android Studio.
# Needs: apt install aapt apksigner zipalign dalvik-exchange, a JDK, and an android.jar for API 36.
#   ANDROID_JAR=…/android.jar KEYSTORE=…/greaseboard-speed.jks KEYPASS=… ./build.sh out/
#   Ubuntu's aapt2 cannot read API 36 resources, so also set RES_JAR to an API 33 android.jar with it.
# Updates only install over the old app when they are signed with the same KEYSTORE.
set -euo pipefail
cd "$(dirname "$0")"; OUT=$(mkdir -p "$1" && cd "$1" && pwd); W=$(mktemp -d)
aapt2 compile --dir res -o "$W/res.zip"
aapt2 link -o "$W/a.apk" -I "${RES_JAR:-$ANDROID_JAR}" --manifest AndroidManifest.xml --java "$W/gen" -A assets "$W/res.zip"
mkdir "$W/cls"
javac -nowarn --release 8 -cp "$ANDROID_JAR" -d "$W/cls" $(find src "$W/gen" -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output="$W/classes.dex" "$W/cls"
(cd "$W" && zip -q a.apk classes.dex)
zipalign -f -p 4 "$W/a.apk" "$W/b.apk"
apksigner sign --ks "$KEYSTORE" --ks-pass env:KEYPASS --out "$OUT/greaseboard-speed.apk" "$W/b.apk"
apksigner verify --min-sdk-version 26 "$OUT/greaseboard-speed.apk" && ls -l "$OUT/greaseboard-speed.apk"
rm -rf "$W"
