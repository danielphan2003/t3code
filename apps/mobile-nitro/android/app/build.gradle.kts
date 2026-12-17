plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("com.margelo.nitroui")
}

// CI writes the Firebase config for published builds; without it, push stays off.
if (file("google-services.json").exists()) {
  apply(plugin = "com.google.gms.google-services")
}

android {
  val forkPackage = System.getenv("T3CODE_FORK_ANDROID_PACKAGE")?.trim()?.ifEmpty { null }
  val forkAppName = System.getenv("T3CODE_FORK_APP_NAME")?.trim()?.ifEmpty { null }
  val forkVersionName = System.getenv("T3CODE_FORK_ANDROID_VERSION_NAME")?.trim()?.ifEmpty { null }
  val forkVersionCode =
    System.getenv("T3CODE_FORK_ANDROID_VERSION_CODE")?.trim()?.toIntOrNull()
  val forkUnifiedPush = System.getenv("T3CODE_ANDROID_PUSH")?.trim() == "unifiedpush"
  val abiFiltersEnv =
    System.getenv("T3CODE_ANDROID_ABI_FILTERS")
      ?.split(',')
      ?.map { it.trim() }
      ?.filter { it.isNotEmpty() }
      .orEmpty()
  val releaseKeystorePath =
    (System.getenv("T3CODE_ANDROID_KEYSTORE_FILE") ?: System.getenv("NITRO_ANDROID_KEYSTORE_PATH"))
      ?.trim()
      ?.ifEmpty { null }
  val releaseKeystorePassword =
    System.getenv("T3CODE_ANDROID_KEYSTORE_PASSWORD") ?:
      System.getenv("NITRO_ANDROID_KEYSTORE_PASSWORD")
  val releaseKeyAlias =
    (System.getenv("T3CODE_ANDROID_KEY_ALIAS") ?: System.getenv("NITRO_ANDROID_KEY_ALIAS"))
      ?.trim()
      ?.ifEmpty { null }
  val releaseKeyPassword =
    System.getenv("T3CODE_ANDROID_KEY_PASSWORD") ?:
      System.getenv("NITRO_ANDROID_KEY_PASSWORD") ?:
      releaseKeystorePassword

  namespace = "com.t3tools.nitrotrial"
  compileSdk = 36
  ndkVersion = "29.0.14206865"
  defaultConfig {
    applicationId = forkPackage ?: "com.t3tools.nitrotrial"
    minSdk = 26
    targetSdk = 36
    versionCode =
      forkVersionCode ?: providers.gradleProperty("nitroVersionCode").orNull?.toInt() ?: 1
    versionName =
      forkVersionName ?: providers.gradleProperty("nitroVersionName").orNull ?: "1.0"
    manifestPlaceholders["appName"] = forkAppName ?: "T3 Code"
    resValue("bool", "t3_unified_push_enabled", forkUnifiedPush.toString())
    if (abiFiltersEnv.isNotEmpty()) {
      ndk {
        abiFilters.addAll(abiFiltersEnv)
      }
    }
  }
  sourceSets["main"].jniLibs.srcDir("../../../mobile/modules/t3-terminal/android/src/main/jniLibs")
  signingConfigs {
    getByName("debug") {
      storeFile = file("debug.keystore")
      storePassword = "android"
      keyAlias = "androiddebugkey"
      keyPassword = "android"
    }
    if (
      releaseKeystorePath != null &&
      releaseKeystorePassword != null &&
      releaseKeyAlias != null &&
      releaseKeyPassword != null
    ) {
      create("release") {
        storeFile = file(releaseKeystorePath)
        storePassword = releaseKeystorePassword
        keyAlias = releaseKeyAlias
        keyPassword = releaseKeyPassword
      }
    }
  }
  buildTypes {
    getByName("debug") {
      signingConfig = signingConfigs.getByName("debug")
    }
    getByName("release") {
      signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
    }
  }
}

dependencies {
  val runtime = project(":runtime")
  implementation(runtime)
}
