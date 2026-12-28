#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")/.."
root="$PWD"
kit="$root/.local/android-kit"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
tools="${ANDROID_BUILD_TOOLS:-$sdk/build-tools/35.0.0}"
platform="${ANDROID_JAR:-$sdk/platforms/android-35/android.jar}"
export PATH="$JAVA_HOME/bin:$PATH"
dir="$kit/apk"
mkdir -p "$dir" build/android
work="$(mktemp -d "$dir/stage-XXXXXX")"
mkdir "$work/classes" "$work/dex"
zxing="$kit/zxing.jar"
if [ ! -f "$zxing" ]; then
  curl -fsSL https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar -o "$zxing"
fi
echo "8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82  $zxing" | shasum -a 256 -c -
javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$tools/core-lambda-stubs.jar:$platform" -cp "$zxing" -d "$work/classes" android/src/local/opengod/mobile/*.java
javac -encoding UTF-8 -cp "$work/classes" -d "$work/test" android/test/*.java
java -cp "$work/classes:$work/test" local.opengod.mobile.RulesTest
jar cf "$work/mobile.jar" -C "$work/classes" .
"$tools/aapt2" link -I "$platform" --manifest android/AndroidManifest.xml -o "$work/base.apk"
java -cp "$tools/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 26 --lib "$platform" --output "$work/dex" "$work/mobile.jar" "$zxing"
(cd "$work/dex"; zip -q -j "$work/base.apk" classes.dex "$root/android/NOTICE.txt")
"$tools/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"
keys="${OPENGOD_SIGNING_DIR:-$HOME/.opengod-android-signing}"
mkdir -p "$keys"
if [ ! -f "$keys/mobile.p12" ]; then
  /usr/bin/openssl rand -hex 32 >"$keys/password"
  keytool -genkeypair -alias mobile -keystore "$keys/mobile.p12" -storepass:file "$keys/password" -keyalg RSA -keysize 3072 -validity 7300 -dname "CN=OpenGod Local"
fi
out="$root/build/android/OpenGod.apk"
java -jar "$tools/lib/apksigner.jar" sign --ks "$keys/mobile.p12" --ks-pass "file:$keys/password" --out "$out" "$work/aligned.apk"
java -jar "$tools/lib/apksigner.jar" verify --verbose "$out"
shasum -a 256 "$out"
