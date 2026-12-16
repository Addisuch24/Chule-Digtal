package com.chuledigita.mobile.auth

import com.chuledigita.mobile.data.remote.ApiService
import com.chuledigita.mobile.data.remote.AuthInterceptor
import com.chuledigita.mobile.data.remote.model.*
import com.chuledigita.mobile.data.repository.AuthRepositoryImpl
import com.chuledigita.mobile.domain.model.UserSession
import com.chuledigita.mobile.domain.repository.SessionRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.util.concurrent.TimeUnit

class AuthIntegrationTest {

    private class FakeSessionRepository : SessionRepository {
        var token: String? = null
        var session: UserSession? = null

        override val tokenFlow: Flow<String?> get() = flowOf(token)
        override val userSessionFlow: Flow<UserSession?> get() = flowOf(session)

        override fun getCachedToken(): String? = token

        override suspend fun saveSession(session: UserSession) {
            this.session = session
            this.token = session.token
        }

        override suspend fun saveToken(token: String) {
            this.token = token
        }

        override suspend fun clearSession() {
            this.token = null
            this.session = null
        }

        override fun clearSessionSync() {
            this.token = null
            this.session = null
        }
    }

    private lateinit var fakeSessionRepository: FakeSessionRepository
    private lateinit var apiService: ApiService
    private lateinit var authRepository: AuthRepositoryImpl

    private val localApiBaseUrl = "http://127.0.0.1:5000/api/"

    @Before
    fun setUp() {
        com.chuledigita.mobile.data.remote.ApiConfig.BASE_URL = localApiBaseUrl
        fakeSessionRepository = FakeSessionRepository()

        val okHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .addInterceptor(AuthInterceptor(fakeSessionRepository))
            .build()

        apiService = Retrofit.Builder()
            .baseUrl(localApiBaseUrl)
            .client(okHttpClient)
            .addConverterFactory(GsonConverterFactory.create())
            .build()
            .create(ApiService::class.java)

        authRepository = AuthRepositoryImpl(
            apiService = apiService,
            sessionRepository = fakeSessionRepository
        )
    }

    @Test
    fun testHealthEndpoint_returns200() = runBlocking {
        val response = apiService.getHealthStatus()
        assertTrue("Backend health check must be successful", response.isSuccessful)
        assertEquals(200, response.code())
        val body = response.body()
        assertNotNull(body)
        assertTrue(body!!.success)
    }

    @Test
    fun testLogin_invalidCredentials_returnsFailure() = runBlocking {
        val result = authRepository.login("non_existent_user_999", "wrong_password")
        assertTrue("Invalid login must fail", result.isFailure)
        val message = result.exceptionOrNull()?.message ?: ""
        assertTrue(
            "Error message should mention invalid credentials: $message",
            message.contains("Invalid username or password", ignoreCase = true)
        )
        assertNull("No session should be saved on failed login", fakeSessionRepository.getCachedToken())
    }

    @Test
    fun testLogin_missingUsernameOrPassword_returns400ValidationError() = runBlocking {
        val missingUserRes = apiService.login(LoginRequest("", "pass1234"))
        assertEquals("Missing username must return 400", 400, missingUserRes.code())

        val missingPassRes = apiService.login(LoginRequest("someuser", ""))
        assertEquals("Missing password must return 400", 400, missingPassRes.code())
    }

    @Test
    fun testRegister_withoutInvitation_returnsFailure() = runBlocking {
        val result = authRepository.register(
            invitationLink = "",
            fullName = "Uninvited User",
            phone = null,
            email = "uninvited@gmail.com",
            username = "uninvited_${System.currentTimeMillis()}",
            password = "securePassword123"
        )
        assertTrue("Public registration without invitation must fail", result.isFailure)
    }

    @Test
    fun testRegister_invalidInvitation_returnsFailure() = runBlocking {
        val timestamp = System.currentTimeMillis()
        val result = authRepository.register(
            invitationLink = "http://localhost:5173/register?invite=invalid_token_12345678901234567890",
            fullName = "Invalid Invite User",
            phone = null,
            email = "invalid_$timestamp@gmail.com",
            username = "invalid_$timestamp",
            password = "validPassword123"
        )
        assertTrue("Registration with invalid invitation must fail", result.isFailure)
    }

    @Test
    fun testValidateInvitation_invalidLink_returnsFailure() = runBlocking {
        val result = authRepository.validateInvitation(
            "http://localhost:5173/register?invite=invalid_token_12345678901234567890"
        )
        assertTrue("Invalid invitation validation must fail", result.isFailure)
    }

    @Test
    fun testInvitationRegistration_login_profileUpdate_and_normalMemberAuthorization() = runBlocking {
        val ts = System.currentTimeMillis()
        val username = "auth_test_user_$ts"
        val email = "$username@gmail.com"
        val password = "AuthTest_${java.util.UUID.randomUUID()}!"
        val inviteUrl = IntegrationAuthHelper.createLocalTestInvitationUrl(localApiBaseUrl, email)

        try {
            // 1. Validate invitation succeeds and returns bound email
            val validateRes = authRepository.validateInvitation(inviteUrl)
            assertTrue("Valid test invitation must validate: ${validateRes.exceptionOrNull()?.message}", validateRes.isSuccess)
            assertEquals(email, validateRes.getOrNull()?.email)

            // 2. Email mismatch fails
            val mismatchRes = authRepository.register(
                invitationLink = inviteUrl,
                fullName = "Mismatch User",
                phone = null,
                email = "wrong_$email",
                username = "wrong_$username",
                password = password
            )
            assertTrue("Email mismatch must be rejected", mismatchRes.isFailure)

            // 3. Valid registration succeeds and creates NORMAL_MEMBER
            val regRes = authRepository.register(
                invitationLink = inviteUrl,
                fullName = "Auth Lifecycle User",
                phone = "0911000222",
                email = email,
                username = username,
                password = password
            )
            assertTrue("Invited registration must succeed: ${regRes.exceptionOrNull()?.message}", regRes.isSuccess)
            assertEquals("NORMAL_MEMBER", regRes.getOrNull()?.role)

            // 4. Reusing consumed invitation fails
            val reuseVal = authRepository.validateInvitation(inviteUrl)
            assertTrue("Reusing consumed invitation must fail", reuseVal.isFailure)

            // 5. Login succeeds and profile retrieval/update works
            val loginRes = authRepository.login(username, password)
            assertTrue("Login must succeed: ${loginRes.exceptionOrNull()?.message}", loginRes.isSuccess)
            assertEquals("NORMAL_MEMBER", loginRes.getOrNull()?.accountRole)

            val profUpdate = authRepository.updateProfile("Auth Lifecycle Updated", "0911999000")
            assertTrue("Profile update must succeed", profUpdate.isSuccess)
            assertEquals("Auth Lifecycle Updated", profUpdate.getOrNull()?.fullName)

            // 6. Normal member is rejected (403) from Super Admin account management endpoint
            val adminRes = apiService.getMembers()
            assertEquals("Normal member must get 403 on Super Admin endpoint", 403, adminRes.code())
        } finally {
            authRepository.logout()
            IntegrationAuthHelper.cleanupTestUser(username)
        }
    }
}
