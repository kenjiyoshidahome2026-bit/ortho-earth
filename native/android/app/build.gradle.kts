// 部品を試すための小さなアプリ
plugins {
	id("com.android.application")
	id("org.jetbrains.kotlin.android")
}
// 引いた時の国境・川・湖の束は、Web 版でも頁と一緒に置いてある物（v3/public/world）を、アプリに入れる
val world = tasks.register<Sync>("world") {
	from("../../../v3/public/world") { into("world") }
	into(layout.buildDirectory.dir("bundles"))
}
android {
	namespace = "org.orthoearth.app"
	compileSdk = 36
	buildToolsVersion = "36.0.0"
	defaultConfig {
		applicationId = "org.orthoearth.trial"
		minSdk = 29
		targetSdk = 36
		versionCode = 1
		versionName = "0.0.1"
		ndk { abiFilters += "arm64-v8a" }
	}
	// 速さは release で測る。ストアに出す鍵はまだ無い＝試す時だけ、端末の外へ出さない鍵で署名する
	buildTypes { getByName("release") { if (project.hasProperty("trial")) signingConfig = signingConfigs.getByName("debug") } }
	sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("bundles"))
	compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }
tasks.named("preBuild") { dependsOn(world) }
dependencies { implementation(project(":globe")) }
