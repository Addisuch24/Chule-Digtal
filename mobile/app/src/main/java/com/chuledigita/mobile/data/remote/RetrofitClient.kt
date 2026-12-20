package com.chuledigita.mobile.data.remote

import com.chuledigita.mobile.BuildConfig
import com.chuledigita.mobile.domain.repository.SessionRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * Singleton factory for configuring OkHttpClient, HTTP/2 connection pooling,
 * non-blocking connection pre-warming, and Retrofit API Service.
 */
object RetrofitClient {

    private const val PREWARM_COOLDOWN_MS = 45_000L
    private val lastPrewarmAttemptMs = AtomicLong(0L)
    private val prewarmScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val sharedBaseOkHttpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .dns(ResilientProductionDns.shared)
            .connectionPool(ConnectionPool(6, 5, TimeUnit.MINUTES))
            .connectTimeout(ApiConfig.CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(ApiConfig.READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .eventListenerFactory(LoginPerformanceTracker.eventListenerFactory)
            .build()
    }

    /**
     * Builds and returns an OkHttpClient sharing the global DNS and HTTP/2 connection pool.
     */
    private fun createOkHttpClient(sessionRepository: SessionRepository): OkHttpClient {
        val builder = sharedBaseOkHttpClient.newBuilder()
            .addInterceptor(AuthInterceptor(sessionRepository))

        if (BuildConfig.DEBUG) {
            val loggingInterceptor = HttpLoggingInterceptor().apply {
                level = HttpLoggingInterceptor.Level.HEADERS
                redactHeader("Authorization")
            }
            builder.addInterceptor(loggingInterceptor)
        }

        return builder.build()
    }

    /**
     * Builds an OkHttpClient for Socket.IO WebSocket transport sharing the resilient DNS resolver
     * and base dispatcher/pool resources.
     */
    fun createSocketOkHttpClient(): OkHttpClient {
        return sharedBaseOkHttpClient.newBuilder().build()
    }

    /**
     * Pre-warms DNS resolution, TLS handshake, HTTP/2 connection pool, and the Vercel function
     * off the main thread so Sign In executes immediately over a warm connection.
     */
    fun prewarmProductionConnection(baseUrl: String = ApiConfig.getEffectiveBaseUrl()) {
        val now = System.currentTimeMillis()
        val prev = lastPrewarmAttemptMs.get()
        if (now - prev < PREWARM_COOLDOWN_MS) {
            return
        }
        if (!lastPrewarmAttemptMs.compareAndSet(prev, now)) {
            return
        }

        prewarmScope.launch {
            runCatching {
                val healthUrl = "${baseUrl.trimEnd('/')}/health"
                val request = Request.Builder()
                    .url(healthUrl)
                    .get()
                    .build()
                sharedBaseOkHttpClient.newCall(request).execute().use { /* consume & pool connection */ }
            }
        }
    }

    /**
     * Creates and returns configured [ApiService] instance.
     */
    fun createApiService(
        sessionRepository: SessionRepository,
        baseUrl: String = ApiConfig.getEffectiveBaseUrl()
    ): ApiService {
        val effectiveBaseUrl = if (!BuildConfig.DEBUG || BuildConfig.ENFORCE_HTTPS) {
            ApiConfig.normalizeAndValidateProductionUrl(ApiConfig.PRODUCTION_BASE_URL)
        } else {
            baseUrl
        }
        return Retrofit.Builder()
            .baseUrl(effectiveBaseUrl)
            .client(createOkHttpClient(sessionRepository))
            .addConverterFactory(GsonConverterFactory.create())
            .build()
            .create(ApiService::class.java)
    }
}
