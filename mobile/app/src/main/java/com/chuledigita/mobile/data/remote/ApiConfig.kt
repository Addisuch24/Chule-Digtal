package com.chuledigita.mobile.data.remote

import android.content.Context
import com.chuledigita.mobile.BuildConfig
import java.net.URI

/**
 * Central API configuration for Chule Digital backend connection.
 * Release builds are unconditionally locked to the HTTPS Production backend URL.
 * Debug builds allow isolated local/LAN development server configuration.
 */
object ApiConfig {
    const val PREFS_NAME = "chule_network_prefs"
    const val KEY_CUSTOM_BASE_URL = "custom_base_url"

    /** Connection timeouts in seconds */
    const val CONNECT_TIMEOUT_SECONDS = 30L
    const val READ_TIMEOUT_SECONDS = 30L

    private val IPV4_WITH_OPTIONAL_PORT_REGEX = Regex(
        "^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})(?::(\\d{1,5}))?$"
    )
    private val LOCALHOST_WITH_OPTIONAL_PORT_REGEX = Regex(
        "^localhost(?::(\\d{1,5}))?$",
        RegexOption.IGNORE_CASE
    )

    /** Production API Base URL compiled into BuildConfig (enforces HTTPS and single /api/ suffix) */
    val PRODUCTION_BASE_URL: String = normalizeAndValidateProductionUrl(BuildConfig.PRODUCTION_API_URL)

    /** Default base URL: Production HTTPS in Release builds; debug preset in Debug builds */
    val DEFAULT_BASE_URL: String = resolveInitialBaseUrl(
        savedUrl = null,
        isDebug = BuildConfig.DEBUG,
        enforceHttps = BuildConfig.ENFORCE_HTTPS,
        productionUrl = PRODUCTION_BASE_URL,
        debugDefaultUrl = BuildVariantNetworkConfig.DEFAULT_DEBUG_BASE_URL
    )

    /** Active base URL used across the mobile application (Debug tests may override directly) */
    var BASE_URL: String = DEFAULT_BASE_URL

    /**
     * Returns the authoritative runtime base URL.
     * Release builds always return [PRODUCTION_BASE_URL] regardless of mutable state.
     */
    fun getEffectiveBaseUrl(
        isDebug: Boolean = BuildConfig.DEBUG,
        enforceHttps: Boolean = BuildConfig.ENFORCE_HTTPS,
        currentBaseUrl: String = BASE_URL,
        productionUrl: String = PRODUCTION_BASE_URL
    ): String {
        return if (!isDebug || enforceHttps) {
            normalizeAndValidateProductionUrl(productionUrl)
        } else {
            currentBaseUrl
        }
    }

    /**
     * Derives the Socket.IO root URL consistently from the authoritative API base URL.
     */
    fun getEffectiveSocketBaseUrl(baseUrl: String = getEffectiveBaseUrl()): String {
        return baseUrl.trim().removeSuffix("api/").removeSuffix("/api").removeSuffix("/")
    }

    /**
     * Normalizes an http/https API base URL so it ends with a single `/api/` path segment.
     */
    fun normalizeApiBaseUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        require(trimmed.isNotEmpty()) { "Server URL cannot be empty." }
        require(!trimmed.any { it.isWhitespace() }) { "Server URL cannot contain whitespace." }

        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            throw IllegalArgumentException("Invalid server URL format.")
        }

        val scheme = uri.scheme?.lowercase()
            ?: throw IllegalArgumentException("Server URL must start with http:// or https://.")
        require(scheme == "http" || scheme == "https") {
            "Unsupported URL scheme: $scheme. Only http:// or https:// is allowed."
        }
        require(uri.rawUserInfo.isNullOrEmpty()) {
            "Server URL must not include embedded credentials."
        }
        require(uri.rawQuery.isNullOrEmpty() && uri.rawFragment.isNullOrEmpty()) {
            "Server URL must not include query parameters or fragments."
        }

        val host = uri.host?.takeIf { it.isNotBlank() }
            ?: throw IllegalArgumentException("Server URL is missing a valid hostname or IP.")
        if (uri.port != -1) {
            require(uri.port in 1..65535) { "Server port must be between 1 and 65535." }
        }

        val rawSegments = (uri.rawPath ?: "")
            .split('/')
            .filter { it.isNotEmpty() }
            .toMutableList()
        while (rawSegments.isNotEmpty() && rawSegments.last().equals("api", ignoreCase = true)) {
            rawSegments.removeAt(rawSegments.lastIndex)
        }
        val normalizedPath = if (rawSegments.isEmpty()) {
            "/api/"
        } else {
            "/${rawSegments.joinToString("/")}/api/"
        }

        val portSuffix = if (uri.port != -1) ":${uri.port}" else ""
        val formattedHost = if (host.contains(':') && !host.startsWith("[")) "[$host]" else host
        return "$scheme://$formattedHost$portSuffix$normalizedPath"
    }

    /**
     * Checks whether a hostname or IP address targets loopback or a private local network.
     */
    fun isPrivateOrLocalHost(host: String): Boolean {
        val cleaned = host.trim().lowercase()
            .removePrefix("[")
            .removeSuffix("]")
            .removePrefix("::ffff:")
        if (cleaned == "localhost" ||
            cleaned.endsWith(".local") ||
            cleaned == "::1" ||
            cleaned == "0:0:0:0:0:0:0:1" ||
            cleaned == "0.0.0.0"
        ) {
            return true
        }
        if (cleaned.startsWith("127.") || cleaned.startsWith("10.") || cleaned.startsWith("192.168.") || cleaned.startsWith("169.254.")) {
            return true
        }
        if (cleaned.startsWith("fc") || cleaned.startsWith("fd") || cleaned.startsWith("fe80:")) {
            return true
        }
        val octets = cleaned.split('.')
        if (octets.size == 4) {
            val first = octets[0].toIntOrNull()
            val second = octets[1].toIntOrNull()
            if (first == 172 && second != null && second in 16..31) {
                return true
            }
        }
        return false
    }

    /**
     * Ensures the Production URL is HTTPS, non-local, and normalized to `/api/`.
     */
    fun normalizeAndValidateProductionUrl(rawUrl: String): String {
        val normalized = normalizeApiBaseUrl(rawUrl)
        val uri = URI(normalized)
        require(uri.scheme.equals("https", ignoreCase = true)) {
            "Production API URL must use https:// (got: $normalized)"
        }
        require(!isPrivateOrLocalHost(uri.host ?: "")) {
            "Production API URL must not target localhost or a private LAN host (got: $normalized)"
        }
        return normalized
    }

    /**
     * Validates a server URL or (in Debug builds) bare IPv4/localhost input.
     * Release builds reject all custom overrides.
     */
    fun validateAndNormalizeServerInput(
        rawInput: String,
        isDebug: Boolean = BuildConfig.DEBUG,
        enforceHttps: Boolean = BuildConfig.ENFORCE_HTTPS,
        expectedProductionUrl: String = PRODUCTION_BASE_URL
    ): Result<String> {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) {
            return Result.failure(IllegalArgumentException("Server address cannot be empty."))
        }

        val canonicalProduction = try {
            normalizeAndValidateProductionUrl(expectedProductionUrl)
        } catch (e: Exception) {
            return Result.failure(e)
        }

        if (!isDebug || enforceHttps) {
            return Result.failure(
                IllegalStateException("Custom server configuration is disabled in Release builds ($canonicalProduction).")
            )
        }

        return runCatching {
            if (trimmed.contains("://")) {
                normalizeApiBaseUrl(trimmed)
            } else {
                val ipv4Match = IPV4_WITH_OPTIONAL_PORT_REGEX.matchEntire(trimmed)
                if (ipv4Match != null) {
                    val octets = (1..4).map { ipv4Match.groupValues[it].toInt() }
                    require(octets.all { it in 0..255 }) { "Invalid IPv4 address: $trimmed" }
                    val portStr = ipv4Match.groupValues[5].ifEmpty { "5000" }
                    val port = portStr.toInt()
                    require(port in 1..65535) { "Port must be between 1 and 65535." }
                    return@runCatching normalizeApiBaseUrl("http://${octets.joinToString(".")}:$port/api/")
                }

                val localhostMatch = LOCALHOST_WITH_OPTIONAL_PORT_REGEX.matchEntire(trimmed)
                if (localhostMatch != null) {
                    val portStr = localhostMatch.groupValues[1].ifEmpty { "5000" }
                    val port = portStr.toInt()
                    require(port in 1..65535) { "Port must be between 1 and 65535." }
                    return@runCatching normalizeApiBaseUrl("http://localhost:$port/api/")
                }

                throw IllegalArgumentException(
                    "Enter a full URL (http:// or https://) or a valid IPv4[:port] address."
                )
            }
        }
    }

    /**
     * Computes initial BASE_URL while preventing any persisted development override
     * from taking effect in Release builds.
     */
    fun resolveInitialBaseUrl(
        savedUrl: String?,
        isDebug: Boolean = BuildConfig.DEBUG,
        enforceHttps: Boolean = BuildConfig.ENFORCE_HTTPS,
        productionUrl: String = BuildConfig.PRODUCTION_API_URL,
        debugDefaultUrl: String? = BuildVariantNetworkConfig.DEFAULT_DEBUG_BASE_URL
    ): String {
        val canonicalProduction = normalizeAndValidateProductionUrl(productionUrl)
        if (!isDebug || enforceHttps) {
            return canonicalProduction
        }

        if (!savedUrl.isNullOrBlank()) {
            val validatedSaved = validateAndNormalizeServerInput(
                rawInput = savedUrl,
                isDebug = true,
                enforceHttps = false,
                expectedProductionUrl = canonicalProduction
            ).getOrNull()
            if (validatedSaved != null) {
                return validatedSaved
            }
        }

        return debugDefaultUrl
            ?.takeIf { it.isNotBlank() }
            ?.let { normalizeApiBaseUrl(it) }
            ?: canonicalProduction
    }

    /**
     * Initializes BASE_URL from SharedPreferences in Debug builds only.
     * In Release builds, clears any stale saved override and locks to Production HTTPS.
     */
    fun init(context: Context) {
        initForVariant(
            context = context,
            isDebug = BuildConfig.DEBUG,
            enforceHttps = BuildConfig.ENFORCE_HTTPS,
            productionUrl = PRODUCTION_BASE_URL,
            debugDefaultUrl = BuildVariantNetworkConfig.DEFAULT_DEBUG_BASE_URL
        )
    }

    internal fun initForVariant(
        context: Context,
        isDebug: Boolean,
        enforceHttps: Boolean,
        productionUrl: String = PRODUCTION_BASE_URL,
        debugDefaultUrl: String? = BuildVariantNetworkConfig.DEFAULT_DEBUG_BASE_URL
    ) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val saved = prefs.getString(KEY_CUSTOM_BASE_URL, null)
        val canonicalProduction = normalizeAndValidateProductionUrl(productionUrl)

        if (!isDebug || enforceHttps) {
            if (prefs.contains(KEY_CUSTOM_BASE_URL)) {
                prefs.edit().remove(KEY_CUSTOM_BASE_URL).apply()
            }
            BASE_URL = canonicalProduction
            return
        }

        val resolved = resolveInitialBaseUrl(
            savedUrl = saved,
            isDebug = true,
            enforceHttps = false,
            productionUrl = canonicalProduction,
            debugDefaultUrl = debugDefaultUrl
        )
        if (!saved.isNullOrBlank() && runCatching { normalizeApiBaseUrl(saved) }.isFailure) {
            prefs.edit().remove(KEY_CUSTOM_BASE_URL).apply()
        }
        BASE_URL = resolved
    }

    /**
     * Validates and updates BASE_URL at runtime in Debug builds only.
     * Release builds ignore overrides and stay locked on [PRODUCTION_BASE_URL].
     */
    fun updateBaseUrl(context: Context, newUrl: String): Result<String> {
        return updateBaseUrlForVariant(
            context = context,
            newUrl = newUrl,
            isDebug = BuildConfig.DEBUG,
            enforceHttps = BuildConfig.ENFORCE_HTTPS,
            productionUrl = PRODUCTION_BASE_URL
        )
    }

    internal fun updateBaseUrlForVariant(
        context: Context,
        newUrl: String,
        isDebug: Boolean,
        enforceHttps: Boolean,
        productionUrl: String = PRODUCTION_BASE_URL
    ): Result<String> {
        val canonicalProduction = normalizeAndValidateProductionUrl(productionUrl)
        val validation = validateAndNormalizeServerInput(
            rawInput = newUrl,
            isDebug = isDebug,
            enforceHttps = enforceHttps,
            expectedProductionUrl = canonicalProduction
        )
        if (validation.isFailure) {
            if (!isDebug || enforceHttps) {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                if (prefs.contains(KEY_CUSTOM_BASE_URL)) {
                    prefs.edit().remove(KEY_CUSTOM_BASE_URL).apply()
                }
                BASE_URL = canonicalProduction
            }
            return validation
        }

        val normalized = validation.getOrThrow()
        BASE_URL = normalized
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_CUSTOM_BASE_URL, normalized)
            .apply()
        return Result.success(normalized)
    }

    /**
     * Clears any persisted custom server URL and restores variant default.
     */
    fun resetToDefault(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_CUSTOM_BASE_URL)
            .apply()
        BASE_URL = if (!BuildConfig.DEBUG || BuildConfig.ENFORCE_HTTPS) {
            PRODUCTION_BASE_URL
        } else {
            DEFAULT_BASE_URL
        }
    }
}
