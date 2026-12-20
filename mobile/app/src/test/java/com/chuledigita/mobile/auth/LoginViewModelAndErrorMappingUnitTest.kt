package com.chuledigita.mobile.auth

import com.chuledigita.mobile.data.remote.model.ValidateInvitationDataDto
import com.chuledigita.mobile.data.repository.LoginErrorMapper
import com.chuledigita.mobile.domain.model.FamilyMember
import com.chuledigita.mobile.domain.model.UserSession
import com.chuledigita.mobile.domain.repository.AuthRepository
import com.chuledigita.mobile.ui.screens.LoginUiState
import com.chuledigita.mobile.ui.screens.LoginViewModel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import javax.net.ssl.SSLHandshakeException

@OptIn(ExperimentalCoroutinesApi::class)
class LoginViewModelAndErrorMappingUnitTest {

    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private class FakeAuthRepository(
        private val onLogin: suspend (String, String) -> Result<UserSession>
    ) : AuthRepository {
        var loginInvocationCount: Int = 0
            private set

        override val currentSessionFlow: Flow<UserSession?> = MutableStateFlow(null)

        override suspend fun login(username: String, password: String): Result<UserSession> {
            loginInvocationCount += 1
            return onLogin(username, password)
        }

        override suspend fun validateInvitation(invitationLink: String): Result<ValidateInvitationDataDto> =
            Result.failure(UnsupportedOperationException())

        override suspend fun register(
            invitationLink: String,
            fullName: String,
            phone: String?,
            email: String,
            username: String,
            password: String
        ): Result<FamilyMember> = Result.failure(UnsupportedOperationException())

        override suspend fun getProfile(): Result<UserSession> =
            Result.failure(UnsupportedOperationException())

        override suspend fun updateProfile(fullName: String, phone: String?): Result<UserSession> =
            Result.failure(UnsupportedOperationException())

        override suspend fun changePassword(currentPassword: String, newPassword: String): Result<Unit> =
            Result.failure(UnsupportedOperationException())

        override suspend fun logout() {}
    }

    @Test
    fun loginErrorMapperProducesSafeAndConsistentUserMessages() {
        // Invalid credentials must not reveal whether username or password was wrong
        assertEquals("Invalid username or password", LoginErrorMapper.mapHttpError(401, null))
        assertEquals(
            "Invalid username or password",
            LoginErrorMapper.mapHttpError(401, "User not found")
        )

        // HTTP 5xx must map to service unavailable without leaking internal bodies
        assertEquals("Service temporarily unavailable.", LoginErrorMapper.mapHttpError(500, "pg stack"))
        assertEquals("Service temporarily unavailable.", LoginErrorMapper.mapHttpError(503, "Security rate limiter..."))

        // DNS failure must never leak raw hostname or technical exception text
        val dnsMsg = LoginErrorMapper.mapThrowable(
            UnknownHostException("Unable to resolve host \"chule-digita-backend.vercel.app\": No address associated with hostname")
        )
        assertEquals("Unable to connect. Check your internet connection.", dnsMsg)
        assertFalse(dnsMsg.contains("vercel.app"))
        assertFalse(dnsMsg.contains("UnknownHostException"))

        // Wrapped UnknownHostException inside IOException must still map cleanly
        val wrappedDnsMsg = LoginErrorMapper.mapThrowable(
            IOException("Request failed", UnknownHostException("chule-digita-backend.vercel.app"))
        )
        assertEquals("Unable to connect. Check your internet connection.", wrappedDnsMsg)

        // SocketTimeoutException
        assertEquals(
            "Connection timed out. Please try again.",
            LoginErrorMapper.mapThrowable(SocketTimeoutException("timeout after 30000ms"))
        )

        // TLS / Certificate exceptions
        assertEquals(
            "Secure connection failed. Please try again later.",
            LoginErrorMapper.mapThrowable(SSLHandshakeException("Chain validation failed"))
        )
        assertEquals(
            "Secure connection failed. Please try again later.",
            LoginErrorMapper.mapThrowable(IOException("TLS error", CertificateException("Untrusted")))
        )

        // Generic ConnectException must never leak internal IPs
        val connectMsg = LoginErrorMapper.mapThrowable(
            ConnectException("Failed to connect to /10.0.2.2:5000")
        )
        assertEquals(
            "Unable to connect. Please check your internet connection and try again.",
            connectMsg
        )
        assertFalse(connectMsg.contains("10.0.2.2"))
    }

    @Test
    fun loginViewModelIgnoresDuplicateSubmissionsWhileLoadingAndAllowsRetryAfterFailure() = runTest {
        val gate = CompletableDeferred<Result<UserSession>>()
        var attempt = 0
        val repo = FakeAuthRepository { username, _ ->
            attempt += 1
            if (attempt == 1) {
                gate.await()
            } else {
                Result.success(
                    UserSession(
                        id = 1L,
                        fullName = "Chule Admin",
                        phone = "0911000000",
                        username = username,
                        isActive = true,
                        token = "jwt-token",
                        accountRole = "SUPER_ADMIN"
                    )
                )
            }
        }
        val viewModel = LoginViewModel(repo)

        // Trigger first login (enters Loading until gate completes)
        viewModel.login("  chule  ", "secret")
        testDispatcher.scheduler.runCurrent()
        assertTrue(viewModel.uiState.value is LoginUiState.Loading)

        // Second tap while Loading must be ignored
        viewModel.login("chule", "secret")
        testDispatcher.scheduler.runCurrent()
        assertEquals(1, repo.loginInvocationCount)

        // Fail the in-flight login -> transitions to Error and re-enables Sign In
        gate.complete(Result.failure(Exception("Unable to connect. Check your internet connection.")))
        advanceUntilIdle()
        val errorState = viewModel.uiState.value
        assertTrue(errorState is LoginUiState.Error)
        assertEquals("Unable to connect. Check your internet connection.", (errorState as LoginUiState.Error).message)

        // Retry after failure succeeds with backend accountRole preserved
        viewModel.login("chule", "secret")
        advanceUntilIdle()
        val successState = viewModel.uiState.value
        assertTrue(successState is LoginUiState.Success)
        assertEquals(2, repo.loginInvocationCount)
        assertTrue((successState as LoginUiState.Success).userSession.isSuperAdmin)
        assertEquals("chule", successState.userSession.username)
    }

    @Test
    fun loginViewModelValidatesRequiredFieldsBeforeNetworkCall() = runTest {
        val repo = FakeAuthRepository { _, _ ->
            error("Network should not be called when inputs are blank")
        }
        val viewModel = LoginViewModel(repo)

        viewModel.login("   ", "password")
        assertEquals(LoginUiState.Error("Username is required."), viewModel.uiState.value)

        viewModel.login("chule", "   ")
        assertEquals(LoginUiState.Error("Password is required."), viewModel.uiState.value)
        assertEquals(0, repo.loginInvocationCount)
    }
}
