package com.chuledigita.mobile.auth

import com.chuledigita.mobile.data.remote.ApiConfig
import com.chuledigita.mobile.data.remote.ApiService
import com.chuledigita.mobile.data.remote.AuthInterceptor
import com.chuledigita.mobile.data.remote.LoginPerformanceTracker
import com.chuledigita.mobile.data.repository.AuthRepositoryImpl
import com.chuledigita.mobile.domain.model.UserSession
import com.chuledigita.mobile.domain.repository.SessionRepository
import com.chuledigita.mobile.ui.screens.LoginUiState
import com.chuledigita.mobile.ui.screens.LoginViewModel
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.net.InetSocketAddress
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@OptIn(ExperimentalCoroutinesApi::class)
class LoginPerformanceAndSessionFlowUnitTest {

    private val testDispatcher = UnconfinedTestDispatcher()

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
        LoginPerformanceTracker.resetForTesting()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
        LoginPerformanceTracker.resetForTesting()
    }

    private suspend fun awaitUntil(timeoutMs: Long = 5_000L, condition: () -> Boolean) {
        withTimeout(timeoutMs) {
            while (!condition()) {
                delay(2)
            }
        }
    }

    private class InMemorySessionRepository : SessionRepository {
        private val _sessionFlow = MutableStateFlow<UserSession?>(null)
        private val _tokenFlow = MutableStateFlow<String?>(null)
        val cachedTokenReadCount = AtomicInteger(0)

        override val tokenFlow: Flow<String?> = _tokenFlow.asStateFlow()
        override val userSessionFlow: Flow<UserSession?> = _sessionFlow.asStateFlow()

        override fun getCachedToken(): String? {
            cachedTokenReadCount.incrementAndGet()
            return _tokenFlow.value
        }

        override fun getCachedSession(): UserSession? = _sessionFlow.value

        override suspend fun saveSession(session: UserSession) {
            _tokenFlow.value = session.token
            _sessionFlow.value = session
        }

        override suspend fun saveToken(token: String) {
            _tokenFlow.value = token
            _sessionFlow.value = _sessionFlow.value?.copy(token = token)
        }

        override suspend fun clearSession() {
            _tokenFlow.value = null
            _sessionFlow.value = null
        }

        override fun clearSessionSync() {
            _tokenFlow.value = null
            _sessionFlow.value = null
        }
    }

    @Test
    fun loginBenchmarkMeasuresStageLatenciesAndSkipsTokenLookupOnPublicAuth() = runBlocking {
        val currentRoleResponse = AtomicReference("SUPER_ADMIN")
        val currentStatusCode = AtomicInteger(200)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/auth/login") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            val body = """
                {
                  "success": true,
                  "message": "Login successful",
                  "data": {
                    "token": "bench-jwt-token",
                    "user": {
                      "id": 1,
                      "full_name": "Chule Owner",
                      "phone": "0911000000",
                      "email": "chule@example.com",
                      "username": "chule",
                      "is_active": 1,
                      "account_role": "${currentRoleResponse.get()}"
                    }
                  }
                }
            """.trimIndent().toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/api/auth/me") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            val code = currentStatusCode.get()
            val body = if (code == 200) {
                """
                    {
                      "success": true,
                      "data": {
                        "id": 1,
                        "full_name": "Chule Owner",
                        "phone": "0911000000",
                        "email": "chule@example.com",
                        "username": "chule",
                        "is_active": 1,
                        "account_role": "${currentRoleResponse.get()}"
                      }
                    }
                """.trimIndent().toByteArray()
            } else {
                """{"success":false,"message":"Unauthorized"}""".toByteArray()
            }
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(code, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        val previousBaseUrl = ApiConfig.BASE_URL
        val benchBaseUrl = "http://127.0.0.1:${server.address.port}/api/"
        ApiConfig.BASE_URL = benchBaseUrl

        try {
            val sessionRepo = InMemorySessionRepository()
            val okHttp = OkHttpClient.Builder()
                .connectionPool(ConnectionPool(6, 5, TimeUnit.MINUTES))
                .eventListenerFactory(LoginPerformanceTracker.eventListenerFactory)
                .addInterceptor(AuthInterceptor(sessionRepo))
                .build()
            val apiService = Retrofit.Builder()
                .baseUrl(benchBaseUrl)
                .client(okHttp)
                .addConverterFactory(GsonConverterFactory.create())
                .build()
                .create(ApiService::class.java)

            val authRepo = AuthRepositoryImpl(apiService, sessionRepo)
            val samples = mutableListOf<Long>()
            val snapshots = mutableListOf<LoginPerformanceTracker.LoginMetricsSnapshot>()

            repeat(20) {
                val vm = LoginViewModel(authRepo)
                vm.login("chule", "valid-pass")
                awaitUntil {
                    val state = vm.uiState.value
                    if (state is LoginUiState.Error) {
                        error("Login failed unexpectedly: ${state.message}")
                    }
                    state is LoginUiState.Success
                }
                LoginPerformanceTracker.markDashboardNavigated()
                val snap = LoginPerformanceTracker.lastSnapshot()
                assertNotNull(snap)
                snapshots.add(snap!!)
                samples.add(snap.totalMs)
            }

            // AuthInterceptor must skip reading SessionRepository token on public /auth/login requests
            assertEquals(0, sessionRepo.cachedTokenReadCount.get())

            // Connection pooling ensures warm requests reuse the socket cleanly
            assertTrue(snapshots.drop(1).any { it.connectionReused })

            val stats = LoginPerformanceTracker.calculateStats(samples)
            println(
                "LOGIN_BENCHMARK_LOCAL count=${stats.count} min=${stats.minMs}ms " +
                    "median=${stats.medianMs}ms p95=${stats.p95Ms}ms max=${stats.maxMs}ms"
            )
            assertTrue("Expected median local latency < 250ms, was ${stats.medianMs}ms", stats.medianMs < 250L)
            assertTrue("Expected p95 local latency < 500ms, was ${stats.p95Ms}ms", stats.p95Ms < 500L)

            // Role preservation & refresh: SUPER_ADMIN -> downgraded NORMAL_MEMBER overwrites stale cache
            assertTrue(sessionRepo.getCachedSession()!!.isSuperAdmin)
            currentRoleResponse.set("NORMAL_MEMBER")
            val refreshed = authRepo.getProfile()
            assertTrue(refreshed.isSuccess)
            assertFalse("Stale SUPER_ADMIN role must be overwritten on refresh", sessionRepo.getCachedSession()!!.isSuperAdmin)

            // Revoked/401 response on /api/auth/me clears persisted session automatically
            currentStatusCode.set(401)
            val revoked = authRepo.getProfile()
            assertTrue(revoked.isFailure)
            assertNull(sessionRepo.getCachedSession())
        } finally {
            ApiConfig.BASE_URL = previousBaseUrl
            server.stop(0)
        }
    }

    @Test
    fun latencyPercentileCalculatorComputesMedianAndP95Accurately() {
        val samples = listOf(180L, 210L, 240L, 260L, 300L, 320L, 350L, 400L, 450L, 1200L)
        val stats = LoginPerformanceTracker.calculateStats(samples)
        assertEquals(10, stats.count)
        assertEquals(180L, stats.minMs)
        assertEquals(310L, stats.medianMs)
        assertEquals(1200L, stats.p95Ms)
        assertEquals(1200L, stats.maxMs)
    }
}
