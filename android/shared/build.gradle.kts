import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// The platform-neutral engine: personas, planning, link rules, URL health, stats, points,
// scheduling and the session runner. No Android or Java APIs in commonMain, so the iOS app can
// use the same code as a Kotlin/Native framework (targets are declared on macOS only).
plugins {
    id("org.jetbrains.kotlin.multiplatform")
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.serialization")
}

kotlin {
    androidTarget {
        compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
    }
    // Plain JVM target: lets the engine's unit tests run fast on any desktop (`:shared:jvmTest`).
    jvm {
        compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
    }
    if (System.getProperty("os.name").startsWith("Mac")) {
        listOf(iosArm64(), iosSimulatorArm64(), iosX64()).forEach {
            it.binaries.framework { baseName = "ChaffEngine" }
        }
    }

    sourceSets {
        commonMain.dependencies {
            implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.8.1")
            implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.8.1")
        }
    }
}

android {
    namespace = "app.chaff.engine"
    compileSdk = 35
    defaultConfig { minSdk = 26 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// The JVM tests read the shared JSON/JS assets straight from shared/assets.
tasks.withType<Test>().configureEach {
    workingDir = projectDir
    inputs.dir("assets").withPropertyName("sharedAssets")  // re-run when personas/trackers/page.js change
    testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
