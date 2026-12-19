package com.chuledigita.mobile.data.remote

import com.chuledigita.mobile.BuildConfig
import com.chuledigita.mobile.domain.repository.SessionRepository
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.util.concurrent.TimeUnit

/**
 * Singleton factory for configuring OkHttpClient and Retrofit API Service.
 */
object RetrofitClient {

    /**
     * Builds and returns OkHttpClient configured with authentication and logging interceptors.
     */
    private fun createOkHttpClient(sessionRepository: SessionRepository): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .dns(ResilientProductionDns.shared)
            .connectTimeout(ApiConfig.CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(ApiConfig.READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            // Add automatic JWT header injection interceptor using cached token
            .addInterceptor(AuthInterceptor(sessionRepository))

        // Enable HTTP header logging in debug mode with sensitive headers redacted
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
     * Builds an OkHttpClient for Socket.IO WebSocket transport sharing the resilient DNS resolver.
     */
    fun createSocketOkHttpClient(): OkHttpClient {
        return OkHttpClient.Builder()
            .dns(ResilientProductionDns.shared)
            .connectTimeout(ApiConfig.CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(ApiConfig.READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .build()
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
