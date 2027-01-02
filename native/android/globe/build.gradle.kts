// 他のアプリに組み込む部品（AAR）：GlobeView と、Rust の芯。Rust は cargo-ndk で先に組む。
plugins {
	id("com.android.library")
	id("org.jetbrains.kotlin.android")
	`maven-publish`
}
android {
	namespace = "org.orthoearth.globe"
	compileSdk = 36
	buildToolsVersion = "36.0.0"
	ndkVersion = "28.2.13676358"
	defaultConfig {
		minSdk = 29
		consumerProguardFiles("consumer-rules.pro")
	}
	sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("bundles"))
	publishing { singleVariant("release") { withSourcesJar() } }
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
// 引いた時の国境・川・湖の束（Web 版でも頁と一緒に置いてある物）と、使っている部品の利用条件を、部品に入れる
val bundles = tasks.register<Sync>("bundles") {
	from("../../../v3/public/world") { into("ortho-world") }
	from("../../NOTICES.txt") { into("ortho") }
	from("../../LICENSE") { into("ortho") }
	into(layout.buildDirectory.dir("bundles"))
}
tasks.named("preBuild") { dependsOn(rust, bundles) }
// ./gradlew :globe:publish → build/repo に、ほかのアプリの Gradle がそのまま読める形で出す
publishing {
	publications.register<MavenPublication>("release") {
		groupId = "org.orthoearth"
		artifactId = "globe"
		version = "0.1.0"
		pom { licenses { license { name = "GPL-3.0-or-later"; url = "https://www.gnu.org/licenses/gpl-3.0.html" } } }
		afterEvaluate { from(components["release"]) }
	}
	repositories.maven {
		name = "folder"
		url = uri(layout.buildDirectory.dir("repo"))
	}
}
