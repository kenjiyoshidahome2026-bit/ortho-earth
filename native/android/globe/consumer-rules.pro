# 組み込んだアプリが縮小（R8）しても、Rust の芯が名前で呼ぶ所を残す
-keep class org.orthoearth.globe.Native { *; }
-keep class org.orthoearth.globe.Ink { *; }
