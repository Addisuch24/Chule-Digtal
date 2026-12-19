package com.chuledigita.mobile.data.remote

import com.chuledigita.mobile.BuildConfig

/**
 * Debug-only network configuration enabling local backend development presets
 * and runtime server switching. Never included in Release builds.
 */
object BuildVariantNetworkConfig {
    const val ALLOW_CUSTOM_SERVER_CONFIG: Boolean = true
    const val DEFAULT_DEBUG_BASE_URL: String = "http://10.0.2.2:5000/api/"

    val PRESETS: List<Pair<String, String>> = listOf(
        "Emulator" to "http://10.0.2.2:5000/api/",
        "Localhost" to "http://127.0.0.1:5000/api/",
        "Production" to BuildConfig.PRODUCTION_API_URL
    )
}
