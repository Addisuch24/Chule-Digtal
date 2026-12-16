package com.chuledigita.mobile.auth

import com.chuledigita.mobile.data.remote.ApiService
import com.chuledigita.mobile.data.remote.AuthInterceptor
import com.chuledigita.mobile.data.remote.model.CreateInvitationDataDto
import com.chuledigita.mobile.data.remote.model.InvitationDto
import com.chuledigita.mobile.data.remote.model.UserDto
import com.chuledigita.mobile.data.repository.AccountManagementRepositoryImpl
import com.chuledigita.mobile.data.repository.AuthRepositoryImpl
import com.chuledigita.mobile.domain.model.UserSession
import com.chuledigita.mobile.domain.repository.SessionRepository
import com.chuledigita.mobile.ui.screens.AccountManagementViewModel
import com.chuledigita.mobile.ui.screens.SignUpUiState
import com.chuledigita.mobile.ui.screens.SignUpViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory

@OptIn(ExperimentalCoroutinesApi::class)
class InvitationAndAccountManagementUnitTest {

    private val testDispatcher = UnconfinedTestDispatcher()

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

    private data class MockInvite(
        val id: Long,
        val email: String,
        val rawToken: String,
        var status: String = "PENDING"
    )

    private lateinit var sessionRepository: FakeSessionRepository
    private lateinit var apiService: ApiService
    private lateinit var authRepository: AuthRepositoryImpl
    private lateinit var accountRepository: AccountManagementRepositoryImpl

    private val invites = mutableListOf<MockInvite>()
    private val members = mutableListOf<JSONObject>()
    private var nextInviteId = 1L
    private var nextUserId = 10L
    private var currentRole = "SUPER_ADMIN"
    private var currentSuspended = false

    private fun jsonResponse(request: okhttp3.Request, code: Int, json: String): Response {
        return Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message(if (code in 200..299) "OK" else "Error")
            .body(json.toResponseBody("application/json".toMediaType()))
            .build()
    }

    private fun readBody(request: okhttp3.Request): JSONObject {
        val buffer = Buffer()
        request.body?.writeTo(buffer)
        val str = buffer.readUtf8()
        return if (str.isBlank()) JSONObject() else JSONObject(str)
    }

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
        com.chuledigita.mobile.data.remote.ApiConfig.BASE_URL = "http://127.0.0.1:5000/api/"
        sessionRepository = FakeSessionRepository()
        invites.clear()
        members.clear()
        currentRole = "SUPER_ADMIN"
        currentSuspended = false

        invites.add(MockInvite(nextInviteId++, "invited@gmail.com", "valid_token_12345678901234567890"))
        invites.add(MockInvite(nextInviteId++, "expired@gmail.com", "expired_token_12345678901234567890", status = "EXPIRED"))
        invites.add(MockInvite(nextInviteId++, "revoked@gmail.com", "revoked_token_12345678901234567890", status = "REVOKED"))

        members.add(
            JSONObject()
                .put("id", 1L)
                .put("full_name", "Super Admin")
                .put("email", "admin@example.com")
                .put("username", "superadmin")
                .put("is_active", 1)
                .put("account_role", "SUPER_ADMIN")
        )
        members.add(
            JSONObject()
                .put("id", 2L)
                .put("full_name", "Normal Member")
                .put("email", "normal@example.com")
                .put("username", "normaluser")
                .put("is_active", 1)
                .put("account_role", "NORMAL_MEMBER")
        )

        val mockInterceptor = Interceptor { chain ->
            val req = chain.request()
            val path = req.url.encodedPath
            val method = req.method
            val body = readBody(req)

            if (currentSuspended && !path.endsWith("/auth/login") && !path.endsWith("/auth/register") && !path.endsWith("/auth/invitations/validate")) {
                return@Interceptor jsonResponse(req, 401, """{"success":false,"code":"ACCOUNT_SUSPENDED","message":"Your account has been suspended."}""")
            }

            when {
                path.endsWith("/auth/invitations/validate") && method == "POST" -> {
                    val link = body.optString("invitationLink")
                    val invite = invites.find { link.contains(it.rawToken) }
                    when {
                        invite == null -> jsonResponse(req, 404, """{"success":false,"message":"Invitation link is invalid or could not be found."}""")
                        invite.status == "REVOKED" -> jsonResponse(req, 410, """{"success":false,"message":"This invitation has been revoked by the Super Admin."}""")
                        invite.status == "EXPIRED" -> jsonResponse(req, 410, """{"success":false,"message":"This invitation has expired."}""")
                        invite.status == "ACCEPTED" -> jsonResponse(req, 410, """{"success":false,"message":"This invitation has already been used."}""")
                        else -> jsonResponse(req, 200, """{"success":true,"message":"Invitation is valid","data":{"valid":true,"email":"${invite.email}","maskedEmail":"i*****d@gmail.com","status":"PENDING"}}""")
                    }
                }
                path.endsWith("/auth/register") && method == "POST" -> {
                    val link = body.optString("invitationLink")
                    val email = body.optString("email").lowercase()
                    val invite = invites.find { link.contains(it.rawToken) }
                    when {
                        invite == null -> jsonResponse(req, 400, """{"success":false,"message":"A valid invitation link is required to register."}""")
                        invite.status != "PENDING" -> jsonResponse(req, 410, """{"success":false,"message":"This invitation is no longer valid."}""")
                        email != invite.email -> jsonResponse(req, 403, """{"success":false,"message":"The email address does not match the invited email."}""")
                        else -> {
                            invite.status = "ACCEPTED"
                            val id = nextUserId++
                            val userJson = JSONObject()
                                .put("id", id)
                                .put("full_name", body.optString("fullName"))
                                .put("phone", body.optString("phone"))
                                .put("email", invite.email)
                                .put("username", body.optString("username"))
                                .put("is_active", 1)
                                .put("account_role", "NORMAL_MEMBER")
                            members.add(userJson)
                            jsonResponse(req, 201, JSONObject().put("success", true).put("message", "Registered").put("data", userJson).toString())
                        }
                    }
                }
                path.endsWith("/auth/me") && method == "GET" -> {
                    jsonResponse(req, 200, """{"success":true,"message":"OK","data":{"id":1,"full_name":"Super Admin","phone":"0911","email":"admin@example.com","username":"superadmin","is_active":1,"account_role":"$currentRole"}}""")
                }
                path.endsWith("/auth/me") && method == "PATCH" -> {
                    val fullName = body.optString("fullName")
                    val phone = body.optString("phone")
                    jsonResponse(req, 200, """{"success":true,"message":"Updated","data":{"id":1,"full_name":"$fullName","phone":"$phone","email":"admin@example.com","username":"superadmin","is_active":1,"account_role":"$currentRole"}}""")
                }
                path.endsWith("/auth/me/password") && method == "PATCH" -> {
                    jsonResponse(req, 200, """{"success":true,"message":"Password updated","data":{"token":"new_refreshed_token"}}""")
                }
                path.endsWith("/admin/accounts/invitations") && method == "POST" -> {
                    if (currentRole != "SUPER_ADMIN") {
                        jsonResponse(req, 403, """{"success":false,"message":"Forbidden: Super Admin access is required"}""")
                    } else {
                        val email = body.optString("email").lowercase()
                        val raw = "generated_token_${nextInviteId}_123456789012345678"
                        val inv = MockInvite(nextInviteId++, email, raw)
                        invites.add(inv)
                        jsonResponse(req, 201, """{"success":true,"message":"Created","data":{"invitation":{"id":${inv.id},"email":"$email","status":"PENDING","expires_at":"2026-12-17T20:00:00Z"},"invitationUrl":"http://localhost:5173/register?invite=$raw"}}""")
                    }
                }
                path.endsWith("/admin/accounts/invitations") && method == "GET" -> {
                    if (currentRole != "SUPER_ADMIN") {
                        jsonResponse(req, 403, """{"success":false,"message":"Forbidden"}""")
                    } else {
                        val arr = JSONArray()
                        invites.forEach {
                            arr.put(JSONObject().put("id", it.id).put("email", it.email).put("status", it.status))
                        }
                        jsonResponse(req, 200, JSONObject().put("success", true).put("message", "OK").put("data", arr).toString())
                    }
                }
                path.contains("/admin/accounts/invitations/") && path.endsWith("/revoke") && method == "POST" -> {
                    val id = path.split("/").dropLast(1).last().toLong()
                    val inv = invites.first { it.id == id }
                    inv.status = "REVOKED"
                    jsonResponse(req, 200, """{"success":true,"message":"Revoked","data":{"id":${inv.id},"email":"${inv.email}","status":"REVOKED"}}""")
                }
                path.endsWith("/admin/accounts/members") && method == "GET" -> {
                    val arr = JSONArray(members)
                    jsonResponse(req, 200, JSONObject().put("success", true).put("message", "OK").put("data", arr).toString())
                }
                path.contains("/admin/accounts/members/") && path.endsWith("/suspend") && method == "POST" -> {
                    val id = path.split("/").dropLast(1).last().toLong()
                    val member = members.first { it.getLong("id") == id }
                    member.put("is_active", 0)
                    jsonResponse(req, 200, JSONObject().put("success", true).put("message", "Suspended").put("data", member).toString())
                }
                path.contains("/admin/accounts/members/") && path.endsWith("/reactivate") && method == "POST" -> {
                    val id = path.split("/").dropLast(1).last().toLong()
                    val member = members.first { it.getLong("id") == id }
                    member.put("is_active", 1)
                    jsonResponse(req, 200, JSONObject().put("success", true).put("message", "Reactivated").put("data", member).toString())
                }
                path.contains("/account-management/members/") && method == "DELETE" -> {
                    if (currentRole != "SUPER_ADMIN") {
                        jsonResponse(req, 403, """{"success":false,"message":"Forbidden: Super Admin access is required"}""")
                    } else {
                        val id = path.split("/").last().toLongOrNull() ?: -1L
                        val member = members.firstOrNull { it.getLong("id") == id }
                        val confirmHeader = req.header("X-Confirm-Username")
                        when {
                            member == null -> jsonResponse(req, 404, """{"success":false,"message":"Member account not found or already deleted."}""")
                            member.getString("account_role") == "SUPER_ADMIN" -> jsonResponse(req, 403, """{"success":false,"message":"Super Admin accounts cannot be permanently deleted."}""")
                            member.getInt("is_active") == 1 -> jsonResponse(req, 409, """{"success":false,"message":"Member account must be suspended before permanent deletion."}""")
                            confirmHeader != member.getString("username") -> jsonResponse(req, 400, """{"success":false,"message":"Confirmation username does not match."}""")
                            else -> {
                                members.removeAll { it.getLong("id") == id }
                                jsonResponse(req, 200, """{"success":true,"message":"Member account permanently deleted","data":{"id":$id,"deleted":true,"preservedBusinessHistory":true}}""")
                            }
                        }
                    }
                }
                path.endsWith("/admin/accounts/activity") && method == "GET" -> {
                    jsonResponse(req, 200, """{"success":true,"message":"OK","data":[]}""")
                }
                else -> jsonResponse(req, 404, """{"success":false,"message":"Not found"}""")
            }
        }

        val okHttpClient = OkHttpClient.Builder()
            .addInterceptor(AuthInterceptor(sessionRepository))
            .addInterceptor(mockInterceptor)
            .build()

        apiService = Retrofit.Builder()
            .baseUrl("http://127.0.0.1:5000/api/")
            .client(okHttpClient)
            .addConverterFactory(GsonConverterFactory.create())
            .build()
            .create(ApiService::class.java)

        authRepository = AuthRepositoryImpl(apiService, sessionRepository)
        accountRepository = AccountManagementRepositoryImpl(apiService)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private suspend fun awaitUntil(timeoutMs: Long = 2000L, predicate: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!predicate()) {
            if (System.currentTimeMillis() - start > timeoutMs) {
                break
            }
            kotlinx.coroutines.delay(15)
        }
    }

    @Test
    fun testSignUpViewModel_validatesInvitationThenRegistersAndPreventsReuse() = runBlocking {
        val vm = SignUpViewModel(authRepository)

        // Invalid token fails
        vm.validateInvitation("http://localhost:5173/register?invite=does_not_exist")
        awaitUntil { vm.uiState.value is SignUpUiState.Error }
        assertTrue(vm.uiState.value is SignUpUiState.Error)
        assertNull(vm.verifiedInvitation.value)

        // Expired token fails
        vm.validateInvitation("http://localhost:5173/register?invite=expired_token_12345678901234567890")
        awaitUntil { vm.uiState.value is SignUpUiState.Error }
        assertTrue(vm.uiState.value is SignUpUiState.Error)

        // Revoked token fails
        vm.validateInvitation("http://localhost:5173/register?invite=revoked_token_12345678901234567890")
        awaitUntil { vm.uiState.value is SignUpUiState.Error }
        assertTrue(vm.uiState.value is SignUpUiState.Error)

        // Valid token succeeds & binds email
        val validUrl = "http://localhost:5173/register?invite=valid_token_12345678901234567890"
        vm.validateInvitation(validUrl)
        awaitUntil { vm.uiState.value is SignUpUiState.InvitationVerified }
        assertTrue(vm.uiState.value is SignUpUiState.InvitationVerified)
        assertEquals("invited@gmail.com", vm.verifiedInvitation.value?.email)

        // Email mismatch at API level is rejected
        val mismatchRes = authRepository.register(
            invitationLink = validUrl,
            fullName = "Wrong Email",
            phone = null,
            email = "different@gmail.com",
            username = "wrong_u",
            password = "Pass1234!"
        )
        assertTrue(mismatchRes.isFailure)

        // Registration succeeds once
        vm.register("Invited User", "0911223344", "invited@gmail.com", "invited_u", "Pass1234!")
        awaitUntil { vm.uiState.value is SignUpUiState.Success }
        assertTrue(vm.uiState.value is SignUpUiState.Success)

        // Reusing accepted token fails
        vm.validateInvitation(validUrl)
        awaitUntil { vm.uiState.value is SignUpUiState.Error }
        assertTrue(vm.uiState.value is SignUpUiState.Error)
    }

    @Test
    fun testAccountManagementViewModel_invitationSuspendAndReactivateFlow() = runBlocking {
        val vm = AccountManagementViewModel(accountRepository)
        awaitUntil { !vm.uiState.value.isLoading && vm.uiState.value.invitations.size == 3 }
        assertEquals(3, vm.uiState.value.invitations.size)
        assertEquals(2, vm.uiState.value.members.size)

        vm.createInvitation("newmember@gmail.com")
        awaitUntil { vm.uiState.value.generatedInvite != null && !vm.uiState.value.isSubmitting }
        val generated = vm.uiState.value.generatedInvite
        assertNotNull(generated)
        assertTrue(generated!!.invitationUrl.contains("/register?invite="))

        vm.revokeInvitation(generated.invitation.id)
        awaitUntil {
            !vm.uiState.value.isSubmitting &&
                vm.uiState.value.invitations.any { it.id == generated.invitation.id && it.status == "REVOKED" }
        }
        val revoked = vm.uiState.value.invitations.first { it.id == generated.invitation.id }
        assertEquals("REVOKED", revoked.status)

        vm.suspendMember(2L)
        awaitUntil {
            !vm.uiState.value.isSubmitting &&
                vm.uiState.value.members.any { it.id == 2L && !it.isUserActive }
        }
        val suspendedMember = vm.uiState.value.members.first { it.id == 2L }
        assertFalse(suspendedMember.isUserActive)

        vm.reactivateMember(2L)
        awaitUntil {
            !vm.uiState.value.isSubmitting &&
                vm.uiState.value.members.any { it.id == 2L && it.isUserActive }
        }
        val reactivatedMember = vm.uiState.value.members.first { it.id == 2L }
        assertTrue(reactivatedMember.isUserActive)

        // Normal member cannot create invitations
        currentRole = "NORMAL_MEMBER"
        val forbiddenCreate = accountRepository.createInvitation("blocked@gmail.com")
        assertTrue(forbiddenCreate.isFailure)

        // Profile update & password change succeed
        val profRes = authRepository.updateProfile("Updated Name", "0911999888")
        assertTrue(profRes.isSuccess)
        assertEquals("Updated Name", profRes.getOrNull()?.fullName)

        val passRes = authRepository.changePassword("oldPass", "newPass123")
        assertTrue(passRes.isSuccess)
        assertEquals("new_refreshed_token", sessionRepository.getCachedToken())

        // Restore SUPER_ADMIN role for permanent deletion ViewModel tests
        currentRole = "SUPER_ADMIN"

        // Cannot delete active member
        vm.deleteMember(2L, "normaluser", "normaluser")
        awaitUntil { !vm.uiState.value.isSubmitting && vm.uiState.value.errorMessage != null }
        assertTrue(vm.uiState.value.errorMessage?.contains("suspended", ignoreCase = true) == true)
        assertTrue(vm.uiState.value.members.any { it.id == 2L })

        // Suspend member first
        vm.suspendMember(2L)
        awaitUntil { !vm.uiState.value.isSubmitting && vm.uiState.value.members.any { it.id == 2L && !it.isUserActive } }

        // Mismatched username confirmation is rejected client-side without deleting
        vm.deleteMember(2L, "normaluser", "wrong_user")
        assertTrue(vm.uiState.value.errorMessage?.contains("normaluser") == true)
        assertTrue(vm.uiState.value.members.any { it.id == 2L })

        // Exact username confirmation deletes suspended normal member and refreshes list
        vm.deleteMember(2L, "normaluser", "normaluser")
        awaitUntil { !vm.uiState.value.isSubmitting && vm.uiState.value.members.none { it.id == 2L } }
        assertFalse(vm.uiState.value.members.any { it.id == 2L })
        assertTrue(vm.uiState.value.successMessage?.contains("permanently deleted", ignoreCase = true) == true)
    }

    @Test
    fun testAuthInterceptor_clearsSessionWhenSuspendedOnProtectedEndpoint() = runBlocking {
        sessionRepository.saveSession(
            UserSession(
                id = 2L,
                fullName = "Normal Member",
                phone = "",
                email = "normal@example.com",
                username = "normaluser",
                isActive = true,
                token = "active_jwt_token",
                accountRole = "NORMAL_MEMBER"
            )
        )
        currentSuspended = true

        val res = authRepository.getProfile()
        assertTrue(res.isFailure)
        assertNull("Session must be cleared immediately when account is suspended", sessionRepository.getCachedToken())
    }
}
