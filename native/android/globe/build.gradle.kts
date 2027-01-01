// 他のアプリに組み込む部品（AAR）：GlobeView と、Rust の芯。Rust は cargo-ndk で先に組む。
plugins {
	id("com.android.library")
	id("org.jetbrains.kotlin.android")
}
android {
	namespace = "org.orthoearth.globe"
	compileSdk = 36
	buildToolsVersion = "36.0.0"
	ndkVersion = "28.2.13676358"
	defaultConfig { minSdk = 29 }
	compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }

val rust = tasks.register<Exec>("rust") {
	workingDir = file("../..")
	val sdk = android.sdkDirectory
	environment("ANDROID_NDK_HOME", "$sdk/ndk/${android.ndkVersion}")
	commandLine("cargo", "ndk", "-t", "arm64-v8a", "-P", "29", "-o", "android/globe/src/main/jniLibs", "build", "--release", "-p", "ortho-android")
	// 出す先を Gradle に伝える＝伝えないと、前の .so のまま詰めることがある。古いかどうかは cargo が見る
	outputs.dir("src/main/jniLibs")
	outputs.upToDateWhen { false }
}
tasks.named("preBuild") { dependsOn(rust) }
