import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.chuledigita.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.chuledigita.mobile"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        val rawProductionApiUrl = (project.findProperty("CHULE_PRODUCTION_API_URL") as? String)
            ?.trim()
            ?.takeIf { it.isNotBlank() }
            ?: "https://chule-digita-backend.vercel.app/api/"
        val trimmedProductionUrl = rawProductionApiUrl.trimEnd('/')
        val productionApiUrl = if (trimmedProductionUrl.endsWith("/api")) {
            "$trimmedProductionUrl/"
        } else {
            "$trimmedProductionUrl/api/"
        }
        require(productionApiUrl.startsWith("https://")) {
            "CHULE_PRODUCTION_API_URL must use https:// (got: $productionApiUrl)"
        }

        debug {
            buildConfigField("String", "PRODUCTION_API_URL", "\"$productionApiUrl\"")
            buildConfigField("Boolean", "ENFORCE_HTTPS", "false")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            buildConfigField("String", "PRODUCTION_API_URL", "\"$productionApiUrl\"")
            buildConfigField("Boolean", "ENFORCE_HTTPS", "true")

            // Release signing configuration loaded from environment variables or gitignored keystore.properties
            val keystorePropsFile = rootProject.file("keystore.properties")
            val keystoreProps = Properties()
            if (keystorePropsFile.exists()) {
                keystorePropsFile.inputStream().use { stream -> keystoreProps.load(stream) }
            }
            val keystorePath = System.getenv("KEYSTORE_PATH")
                ?.takeIf { it.isNotBlank() }
                ?: keystoreProps.getProperty("storeFile")?.takeIf { it.isNotBlank() }
            val storePass = System.getenv("KEYSTORE_PASSWORD")
                ?.takeIf { it.isNotBlank() }
                ?: keystoreProps.getProperty("storePassword")?.takeIf { it.isNotBlank() }
            val alias = System.getenv("KEY_ALIAS")
                ?.takeIf { it.isNotBlank() }
                ?: keystoreProps.getProperty("keyAlias")?.takeIf { it.isNotBlank() }
            val keyPass = System.getenv("KEY_PASSWORD")
                ?.takeIf { it.isNotBlank() }
                ?: keystoreProps.getProperty("keyPassword")?.takeIf { it.isNotBlank() }
            if (!keystorePath.isNullOrBlank() &&
                !storePass.isNullOrBlank() &&
                !alias.isNullOrBlank() &&
                !keyPass.isNullOrBlank() &&
                file(keystorePath).exists()
            ) {
                val releaseSigning = signingConfigs.create("release") {
                    storeFile = file(keystorePath)
                    storePassword = storePass
                    keyAlias = alias
                    keyPassword = keyPass
                }
                signingConfig = releaseSigning
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
    lint {
        // Release lint checks run whenever dependencies are resolvable (enabled online;
        // skipped only in --offline mode when uncached KMP *-jvmstubs lint artifacts are absent).
        checkReleaseBuilds = !gradle.startParameter.isOffline
        abortOnError = true
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.navigation.compose)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.extended)

    // Networking
    implementation(libs.retrofit)
    implementation(libs.retrofit.converter.gson)
    implementation(libs.okhttp)
    implementation(libs.okhttp.logging.interceptor)
    implementation(libs.gson)
    implementation(libs.socket.io.client)

    // Local Storage
    implementation(libs.androidx.datastore.preferences)

    testImplementation(libs.junit)
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}
