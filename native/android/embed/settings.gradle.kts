// 配る形（:globe:publish が出したフォルダ）だけを読んで、よそのアプリとして組めるかを確かめる小さなアプリ。手順書（EMBED.md）のコードと同じ
pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement {
	repositories {
		maven { url = uri("../globe/build/repo") }
		google()
		mavenCentral()
	}
}
rootProject.name = "ortho-embed"
