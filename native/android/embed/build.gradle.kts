plugins {
	id("com.android.application") version "8.13.0"
	id("org.jetbrains.kotlin.android") version "2.2.21"
}
android {
	namespace = "org.orthoearth.embed"
	compileSdk = 36
	buildToolsVersion = "36.0.0"
	defaultConfig {
		applicationId = "org.orthoearth.embed"
		minSdk = 29
		targetSdk = 36
		ndk { abiFilters += "arm64-v8a" }
	}
	// 縮小（R8）を通しても動くかまで見る
	buildTypes { getByName("release") { isMinifyEnabled = true; proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt")); signingConfig = signingConfigs.getByName("debug") } }
	compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }
dependencies { implementation("org.orthoearth:globe:0.1.0") }
