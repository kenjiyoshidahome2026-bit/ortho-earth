#!/bin/sh
# Xcode から呼ぶ：Rust の芯を、今の組み立て先（実機かシミュレータ）向けに組む。速さは release で測る＝いつも release
set -eu
case "$PLATFORM_NAME" in
	iphoneos) triple=aarch64-apple-ios ;;
	iphonesimulator) triple=aarch64-apple-ios-sim ;;
	*) echo "error: unknown platform $PLATFORM_NAME" >&2; exit 1 ;;
esac
cd "$SRCROOT/.."
# Xcode の変数（SDKROOT など）が残ると、Mac で動かす部品まで iPhone 向けに組もうとして失敗する
env -i HOME="$HOME" PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" DEVELOPER_DIR="$DEVELOPER_DIR" IPHONEOS_DEPLOYMENT_TARGET="$IPHONEOS_DEPLOYMENT_TARGET" \
	cargo build --release -p ortho-ios --target "$triple"
mkdir -p "$BUILT_PRODUCTS_DIR"
cp "target/$triple/release/libortho.a" "$BUILT_PRODUCTS_DIR/libortho.a"
# 引いた時の国境・川・湖の束は、Web 版でも頁と一緒に置いてある物を、アプリに入れる
rsync -a --delete "$SRCROOT/../../v3/public/world" "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/"
