package com.chuledigita.mobile.data.remote

import com.google.gson.JsonParser
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.InetAddress
import java.net.URLEncoder
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * DNS resolver that delegates to Android's system DNS first and falls back to
 * HTTPS-authenticated DNS-over-HTTPS (Cloudflare 1.1.1.1 / Google 8.8.8.8 IPv4 A lookup)
 * when a local hotspot or carrier DNS proxy spuriously returns NXDOMAIN on IPv6 AAAA queries
 * for IPv4-only HTTPS domains (such as *.vercel.app).
 *
 * Security guarantees:
 * - Never sends private/localhost hostnames to external DoH resolvers.
 * - Connects to DoH endpoints directly over HTTPS IP SANs using system TLS trust anchors.
 * - Rejects loopback, link-local, site-local, multicast, or unspecified addresses returned by DoH.
 * - TLS SNI and certificate hostname verification remain strictly bound to the original HTTPS host.
 */
class ResilientProductionDns internal constructor(
    private val systemLookup: (String) -> List<InetAddress> = { host -> Dns.SYSTEM.lookup(host) },
    private val dohLookup: (String) -> DohLookupResult? = { host -> defaultDohLookup(host) },
    private val clockMs: () -> Long = { System.currentTimeMillis() }
) : Dns {

    internal data class DohLookupResult(
        val addresses: List<InetAddress>,
        val ttlSeconds: Long
    )

    private data class CachedEntry(
        val addresses: List<InetAddress>,
        val expiresAtMs: Long
    )

    private val cache = ConcurrentHashMap<String, CachedEntry>()
    private val lastSystemFailureMs = ConcurrentHashMap<String, Long>()

    override fun lookup(hostname: String): List<InetAddress> {
        val trimmedHost = hostname.trim()
        if (trimmedHost.isEmpty()) {
            throw UnknownHostException("Empty hostname")
        }

        // Fast-path: if system DNS failed recently and we have a valid DoH entry within TTL,
        // avoid stalling every request against broken hotspot DNS proxies.
        val cacheKey = trimmedHost.lowercase()
        val now = clockMs()
        val cached = cache[cacheKey]
        val recentSysFail = lastSystemFailureMs[cacheKey]
        if (cached != null &&
            now < cached.expiresAtMs &&
            cached.addresses.isNotEmpty() &&
            recentSysFail != null &&
            (now - recentSysFail) < SYSTEM_DNS_NEGATIVE_TTL_MS
        ) {
            return cached.addresses
        }

        val systemFailure: UnknownHostException = try {
            val resolved = systemLookup(trimmedHost)
            if (resolved.isNotEmpty()) {
                lastSystemFailureMs.remove(cacheKey)
                return resolved
            }
            UnknownHostException("System DNS returned no addresses for $trimmedHost")
        } catch (e: UnknownHostException) {
            e
        } catch (e: Exception) {
            UnknownHostException("System DNS failed for $trimmedHost: ${e.message}").apply {
                initCause(e)
            }
        }

        lastSystemFailureMs[cacheKey] = now

        // Never forward local/private/raw-IP hostnames to external DoH resolvers
        if (isIpLiteral(trimmedHost) || ApiConfig.isPrivateOrLocalHost(trimmedHost)) {
            throw systemFailure
        }

        if (cached != null && now < cached.expiresAtMs && cached.addresses.isNotEmpty()) {
            return cached.addresses
        }

        val dohResult = dohLookup(trimmedHost)
        val filtered = dohResult?.addresses
            ?.filter { isPublicRoutableAddress(it) }
            .orEmpty()

        if (filtered.isEmpty()) {
            throw systemFailure
        }

        val boundedTtlMs = (dohResult?.ttlSeconds ?: DEFAULT_TTL_SECONDS)
            .coerceIn(MIN_CACHE_TTL_SECONDS, MAX_CACHE_TTL_SECONDS) * 1000L
        cache[cacheKey] = CachedEntry(
            addresses = filtered,
            expiresAtMs = now + boundedTtlMs
        )
        return filtered
    }

    companion object {
        private const val MIN_CACHE_TTL_SECONDS = 30L
        private const val DEFAULT_TTL_SECONDS = 60L
        private const val MAX_CACHE_TTL_SECONDS = 300L
        private const val SYSTEM_DNS_NEGATIVE_TTL_MS = 60_000L

        private val IPV4_REGEX = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

        private val DOH_ENDPOINTS = listOf(
            "https://1.1.1.1/dns-query",
            "https://8.8.8.8/resolve",
            "https://1.0.0.1/dns-query",
            "https://8.8.4.4/resolve"
        )

        val shared: ResilientProductionDns by lazy { ResilientProductionDns() }

        private val dohHttpClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(5, TimeUnit.SECONDS)
                .readTimeout(5, TimeUnit.SECONDS)
                .build()
        }

        private fun isIpLiteral(host: String): Boolean {
            val cleaned = host.removePrefix("[").removeSuffix("]")
            return isValidIpv4(cleaned) || cleaned.contains(':')
        }

        internal fun isValidIpv4(ip: String): Boolean {
            val match = IPV4_REGEX.matchEntire(ip) ?: return false
            return (1..4).all { idx ->
                val value = match.groupValues[idx].toIntOrNull()
                value != null && value in 0..255
            }
        }

        internal fun isPublicRoutableAddress(address: InetAddress): Boolean {
            if (address.isAnyLocalAddress ||
                address.isLoopbackAddress ||
                address.isLinkLocalAddress ||
                address.isSiteLocalAddress ||
                address.isMulticastAddress
            ) {
                return false
            }
            val hostAddress = address.hostAddress ?: return false
            return !ApiConfig.isPrivateOrLocalHost(hostAddress)
        }

        internal fun parseDohAnswersJson(jsonBody: String, hostname: String? = null): DohLookupResult? {
            val rootEl = runCatching { JsonParser.parseString(jsonBody) }.getOrNull() ?: return null
            if (!rootEl.isJsonObject) return null
            val root = rootEl.asJsonObject
            val status = runCatching { root.get("Status")?.asInt }.getOrNull() ?: -1
            if (status != 0) {
                return null
            }
            val answersEl = root.get("Answer") ?: return null
            if (!answersEl.isJsonArray) return null
            val answers = answersEl.asJsonArray

            val addresses = mutableListOf<InetAddress>()
            var minTtl = Long.MAX_VALUE

            for (element in answers) {
                if (!element.isJsonObject) continue
                val entry = element.asJsonObject
                val recordType = runCatching { entry.get("type")?.asInt }.getOrNull() ?: -1
                if (recordType != 1) {
                    continue
                }
                val ip = runCatching { entry.get("data")?.asString?.trim() }.getOrNull() ?: continue
                if (!isValidIpv4(ip)) {
                    continue
                }
                val bytes = ip.split('.').map { it.toInt().toByte() }.toByteArray()
                val cleanHostname = hostname?.trim()?.takeIf { it.isNotEmpty() }
                val inetAddr = if (cleanHostname != null) {
                    InetAddress.getByAddress(cleanHostname, bytes)
                } else {
                    InetAddress.getByAddress(bytes)
                }
                if (isPublicRoutableAddress(inetAddr)) {
                    addresses.add(inetAddr)
                    val ttl = runCatching { entry.get("TTL")?.asLong }.getOrNull() ?: DEFAULT_TTL_SECONDS
                    if (ttl > 0 && ttl < minTtl) {
                        minTtl = ttl
                    }
                }
            }

            if (addresses.isEmpty()) {
                return null
            }
            val effectiveTtl = if (minTtl == Long.MAX_VALUE) DEFAULT_TTL_SECONDS else minTtl
            return DohLookupResult(addresses = addresses, ttlSeconds = effectiveTtl)
        }

        private fun defaultDohLookup(hostname: String): DohLookupResult? {
            val encodedName = URLEncoder.encode(hostname, "UTF-8")
            for (endpoint in DOH_ENDPOINTS) {
                val request = Request.Builder()
                    .url("$endpoint?name=$encodedName&type=A")
                    .header("Accept", "application/dns-json")
                    .get()
                    .build()

                val parsed = runCatching {
                    dohHttpClient.newCall(request).execute().use { response ->
                        if (!response.isSuccessful) {
                            return@use null
                        }
                        val body = response.body?.string() ?: return@use null
                        parseDohAnswersJson(body, hostname)
                    }
                }.getOrNull()

                if (parsed != null && parsed.addresses.isNotEmpty()) {
                    return parsed
                }
            }
            return null
        }
    }
}
