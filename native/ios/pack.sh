#!/bin/sh
# 組み込み用の部品を作る：ios/build/OrthoGlobe（Swift のパッケージ）。実機とシミュレータ（Apple シリコンの Mac）の両方で使える
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root="$here/.."
to="$here/build/OrthoGlobe"
# 前に作った物だけを片付ける
rm -rf "$to"
mkdir -p "$to/Sources/OrthoGlobe" "$here/build/headers"
cd "$root"
set --
for triple in aarch64-apple-ios aarch64-apple-ios-sim; do
	IPHONEOS_DEPLOYMENT_TARGET=17.0 cargo build --release -p ortho-ios --target "$triple"
	set -- "$@" -library "target/$triple/release/libortho.a" -headers "$here/build/headers"
done
cp "$here/globe/ortho.h" "$here/build/headers/ortho.h"
printf 'module OrthoCore {\n\theader "ortho.h"\n\texport *\n}\n' > "$here/build/headers/module.modulemap"
xcodebuild -create-xcframework "$@" -output "$to/OrthoCore.xcframework"
cp "$here"/globe/*.swift "$to/Sources/OrthoGlobe/"
cp -R "$root/../v3/public/world" "$to/Sources/OrthoGlobe/world"
cp "$root/NOTICES.txt" "$to/Sources/OrthoGlobe/NOTICES.txt"
cp "$root/../LICENSE" "$to/LICENSE"
cp "$here/Package.swift.in" "$to/Package.swift"
echo "$to"
