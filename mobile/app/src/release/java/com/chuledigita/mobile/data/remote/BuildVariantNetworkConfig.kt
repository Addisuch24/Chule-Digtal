package com.chuledigita.mobile.data.remote

/**
 * Release network configuration locking the client to HTTPS Production endpoints
 * with no development addresses or runtime server switching.
 */
object BuildVariantNetworkConfig {
    const val ALLOW_CUSTOM_SERVER_CONFIG: Boolean = false
    val DEFAULT_DEBUG_BASE_URL: String? = null
    val PRESETS: List<Pair<String, String>> = emptyList()
}
