plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

val spatial = "0.15.0"
val docs = rootProject.projectDir.resolve("../../docs")

// The web player, as it is in docs/, goes inside the app.
val webPlayer = tasks.register<Sync>("webPlayer") {
  from(docs) { include("player.html", "icon.svg", "player/**", "demos/**"); into("web") }
  into(layout.buildDirectory.dir("webPlayer"))
}

android {
  namespace = "com.jodeit.keysquest"
  compileSdk = 34
  defaultConfig {
    applicationId = "com.jodeit.keysquest"
    minSdk = 34
    targetSdk = 34
    versionCode = 1
    versionName = "0.1"
    ndk { abiFilters += "arm64-v8a" }
  }
  sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("webPlayer"))
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  lint { abortOnError = false; checkReleaseBuilds = false }
  packaging { resources.excludes.add("META-INF/LICENSE") }
}
tasks.named("preBuild") { dependsOn(webPlayer) }

dependencies {
  implementation("com.meta.spatial:meta-spatial-sdk:$spatial")
  implementation("com.meta.spatial:meta-spatial-sdk-toolkit:$spatial")
  implementation("com.meta.spatial:meta-spatial-sdk-vr:$spatial")
  implementation("androidx.webkit:webkit:1.12.1")
  testImplementation("junit:junit:4.13.2")
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
