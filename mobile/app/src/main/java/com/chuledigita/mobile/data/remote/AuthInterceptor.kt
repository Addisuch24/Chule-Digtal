package com.chuledigita.mobile.data.remote

import android.util.Log
import com.chuledigita.mobile.BuildConfig
import com.chuledigita.mobile.domain.repository.SessionRepository
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.Response

/**
 * OkHttp Interceptor that automatically injects the active JWT Bearer authentication token
 * into the 'Authorization' header of all outgoing network requests.
 *
 * Uses synchronous cached token from SessionRepository to avoid blocking network threads.
 * Safely handles 401 Unauthorized responses for protected endpoints by clearing expired sessions.
 */
class AuthInterceptor(private val sessionRepository: SessionRepository) : Interceptor {

    private fun logDebug(tag: String, message: String) {
        runCatching {
            if (BuildConfig.DEBUG) Log.d(tag, message)
        }
    }

    private fun logError(tag: String, message: String) {
        runCatching {
            if (BuildConfig.DEBUG) Log.e(tag, message)
        }
    }

    companion object {
        internal fun resolveTargetUrl(
            originalUrl: okhttp3.HttpUrl,
            isDebug: Boolean = BuildConfig.DEBUG,
            enforceHttps: Boolean = BuildConfig.ENFORCE_HTTPS,
            effectiveBaseUrl: String = ApiConfig.getEffectiveBaseUrl(
                isDebug = isDebug,
                enforceHttps = enforceHttps
            )
        ): okhttp3.HttpUrl {
            // In Release builds, never allow runtime base-URL redirection away from original HTTPS Production URL
            if (!isDebug || enforceHttps) {
                return originalUrl
            }
            return runCatching {
                val configuredUrl = effectiveBaseUrl.toHttpUrlOrNull()
                if (configuredUrl != null &&
                    (originalUrl.host != configuredUrl.host || originalUrl.port != configuredUrl.port)
                ) {
                    originalUrl.newBuilder()
                        .scheme(configuredUrl.scheme)
                        .host(configuredUrl.host)
                        .port(configuredUrl.port)
                        .build()
                } else {
                    originalUrl
                }
            }.getOrDefault(originalUrl)
        }
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val originalRequest = chain.request()

        // Dynamically redirect host and port if ApiConfig.BASE_URL was updated at runtime (Debug only)
        val targetHttpUrl = resolveTargetUrl(originalRequest.url)

        val path = originalRequest.url.encodedPath
        val isPublicAuthPath =
            path.endsWith("/auth/login") ||
            path.endsWith("/auth/register") ||
            path.endsWith("/auth/invitations/validate") ||
            path.endsWith("/health") ||
            path.endsWith("/health/ready")

        val requestBuilder = originalRequest.newBuilder().url(targetHttpUrl)

        // Skip token storage lookups for public auth/health endpoints to minimize login latency
        if (!isPublicAuthPath && originalRequest.header("Authorization") == null) {
            val token = sessionRepository.getCachedToken()
            if (!token.isNullOrBlank()) {
                requestBuilder.addHeader("Authorization", "Bearer $token")
            }
        }

        val startTime = System.currentTimeMillis()
        try {
            val response = chain.proceed(requestBuilder.build())
            val duration = System.currentTimeMillis() - startTime

            logDebug("NetworkDiagnostic", "[HTTP ${response.code}] ${originalRequest.method} ${originalRequest.url.encodedPath} (${duration}ms)")

            // If an authenticated request (excluding public login/register/validation) returns 401,
            // the session token has expired, been revoked, or the account was suspended.
            if (response.code == 401 && !isPublicAuthPath) {
                sessionRepository.clearSessionSync()
            }

            return response
        } catch (e: Exception) {
            val duration = System.currentTimeMillis() - startTime
            logError("NetworkDiagnostic", "[NETWORK FAILURE] ${originalRequest.method} ${originalRequest.url} failed after ${duration}ms: ${e.javaClass.simpleName} - ${e.message}")
            throw e
        }
    }
}
