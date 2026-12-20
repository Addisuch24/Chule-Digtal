package com.chuledigita.mobile.data.repository

import com.chuledigita.mobile.data.remote.ApiService
import com.chuledigita.mobile.data.remote.LoginPerformanceTracker
import com.chuledigita.mobile.data.remote.model.ApiErrorResponse
import com.chuledigita.mobile.data.remote.model.ChangePasswordRequest
import com.chuledigita.mobile.data.remote.model.LoginRequest
import com.chuledigita.mobile.data.remote.model.RegisterRequest
import com.chuledigita.mobile.data.remote.model.UpdateProfileRequest
import com.chuledigita.mobile.data.remote.model.ValidateInvitationDataDto
import com.chuledigita.mobile.data.remote.model.ValidateInvitationRequest
import com.chuledigita.mobile.domain.model.FamilyMember
import com.chuledigita.mobile.domain.model.UserSession
import com.chuledigita.mobile.domain.repository.AuthRepository
import com.chuledigita.mobile.domain.repository.SessionRepository
import com.google.gson.Gson
import kotlinx.coroutines.flow.Flow

/**
 * Implementation of [AuthRepository] attempting real backend JWT authentication.
 */
class AuthRepositoryImpl(
    private val apiService: ApiService,
    private val sessionRepository: SessionRepository
) : AuthRepository {

    private val gson = Gson()

    override val currentSessionFlow: Flow<UserSession?> = sessionRepository.userSessionFlow

    private fun parseErrorMessage(errorJson: String?, fallback: String): String {
        return try {
            val errorObj = gson.fromJson(errorJson, ApiErrorResponse::class.java)
            errorObj?.message ?: fallback
        } catch (_: Exception) {
            fallback
        }
    }

    override suspend fun login(username: String, password: String): Result<UserSession> {
        return try {
            val response = apiService.login(LoginRequest(username = username.trim(), password = password))

            if (response.isSuccessful) {
                val loginResponse = response.body()
                val authData = loginResponse?.data
                if (loginResponse != null && loginResponse.success && authData != null && !authData.token.isNullOrBlank()) {
                    val userDto = authData.user
                    val userSession = UserSession(
                        id = userDto.id,
                        fullName = userDto.fullName ?: userDto.username ?: username,
                        phone = userDto.phone ?: "",
                        email = userDto.email,
                        username = userDto.username ?: username,
                        isActive = userDto.isUserActive,
                        token = authData.token,
                        accountRole = userDto.accountRole ?: "NORMAL_MEMBER"
                    )
                    val persistStartNs = System.nanoTime()
                    sessionRepository.saveSession(userSession)
                    LoginPerformanceTracker.markTokenPersist(
                        durationNs = System.nanoTime() - persistStartNs,
                        succeeded = true
                    )
                    Result.success(userSession)
                } else {
                    Result.failure(Exception(loginResponse?.message ?: "Login failed"))
                }
            } else {
                val errorJson = response.errorBody()?.string()
                val parsedMessage = parseErrorMessage(errorJson, fallback = "")
                val message = LoginErrorMapper.mapHttpError(
                    statusCode = response.code(),
                    serverMessage = parsedMessage.ifBlank { null }
                )
                Result.failure(Exception(message))
            }
        } catch (e: Exception) {
            Result.failure(Exception(LoginErrorMapper.mapThrowable(e)))
        }
    }

    override suspend fun validateInvitation(invitationLink: String): Result<ValidateInvitationDataDto> {
        return try {
            val response = apiService.validateInvitation(
                ValidateInvitationRequest(invitationLink = invitationLink.trim())
            )
            if (response.isSuccessful && response.body()?.success == true && response.body()?.data != null) {
                Result.success(response.body()!!.data!!)
            } else {
                val errorJson = response.errorBody()?.string()
                val fallback = when (response.code()) {
                    404 -> "Invitation link is invalid or could not be found."
                    410 -> "This invitation has expired, been revoked, or was already used."
                    429 -> "Too many validation attempts. Please wait and try again."
                    else -> "Invalid invitation link."
                }
                Result.failure(Exception(parseErrorMessage(errorJson, fallback)))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Network error validating invitation."))
        }
    }

    override suspend fun register(
        invitationLink: String,
        fullName: String,
        phone: String?,
        email: String,
        username: String,
        password: String
    ): Result<FamilyMember> {
        return try {
            val trimmedEmail = email.trim()
            val response = apiService.register(
                RegisterRequest(
                    invitationLink = invitationLink.trim(),
                    fullName = fullName.trim(),
                    phone = phone?.trim()?.ifBlank { null },
                    email = trimmedEmail,
                    googleAccount = trimmedEmail,
                    username = username.trim(),
                    password = password
                )
            )

            if (response.isSuccessful) {
                val registerResponse = response.body()
                val userDto = registerResponse?.data
                if (registerResponse != null && registerResponse.success && userDto != null) {
                    val familyMember = FamilyMember(
                        id = userDto.id.toString(),
                        name = userDto.fullName ?: userDto.username ?: username,
                        role = userDto.accountRole ?: if (userDto.isUserActive) "Active Member" else "Inactive Member"
                    )
                    Result.success(familyMember)
                } else {
                    Result.failure(Exception(registerResponse?.message ?: "Registration failed."))
                }
            } else {
                val errorJson = response.errorBody()?.string()
                val fallback = when (response.code()) {
                    409 -> "Username or Google account email already exists."
                    410 -> "This invitation has expired, been revoked, or was already used."
                    else -> "Registration failed (HTTP ${response.code()})"
                }
                Result.failure(Exception(parseErrorMessage(errorJson, fallback)))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Network error during registration."))
        }
    }

    override suspend fun getProfile(): Result<UserSession> {
        return try {
            val response = apiService.getProfile()
            if (response.isSuccessful && response.body()?.success == true && response.body()?.data != null) {
                val userDto = response.body()!!.data!!
                val token = sessionRepository.getCachedToken()
                if (token.isNullOrBlank()) {
                    return Result.failure(Exception("Session expired. Please sign in again."))
                }
                val session = UserSession(
                    id = userDto.id,
                    fullName = userDto.fullName ?: userDto.username ?: "",
                    phone = userDto.phone ?: "",
                    email = userDto.email,
                    username = userDto.username ?: "",
                    isActive = userDto.isUserActive,
                    token = token,
                    accountRole = userDto.accountRole ?: "NORMAL_MEMBER"
                )
                sessionRepository.saveSession(session)
                Result.success(session)
            } else {
                val errorJson = response.errorBody()?.string()
                Result.failure(Exception(parseErrorMessage(errorJson, "Failed to retrieve profile")))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    override suspend fun updateProfile(fullName: String, phone: String?): Result<UserSession> {
        return try {
            val response = apiService.updateProfile(
                UpdateProfileRequest(
                    fullName = fullName.trim(),
                    phone = phone?.trim()?.ifBlank { null }
                )
            )
            if (response.isSuccessful && response.body()?.success == true && response.body()?.data != null) {
                val userDto = response.body()!!.data!!
                val token = sessionRepository.getCachedToken() ?: ""
                val session = UserSession(
                    id = userDto.id,
                    fullName = userDto.fullName ?: userDto.username ?: "",
                    phone = userDto.phone ?: "",
                    email = userDto.email,
                    username = userDto.username ?: "",
                    isActive = userDto.isUserActive,
                    token = token,
                    accountRole = userDto.accountRole ?: "NORMAL_MEMBER"
                )
                sessionRepository.saveSession(session)
                Result.success(session)
            } else {
                val errorJson = response.errorBody()?.string()
                Result.failure(Exception(parseErrorMessage(errorJson, "Failed to update profile")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to update profile"))
        }
    }

    override suspend fun changePassword(currentPassword: String, newPassword: String): Result<Unit> {
        return try {
            val response = apiService.changePassword(
                ChangePasswordRequest(
                    currentPassword = currentPassword,
                    newPassword = newPassword
                )
            )
            if (response.isSuccessful && response.body()?.success == true) {
                val newToken = response.body()?.data?.token
                if (!newToken.isNullOrBlank()) {
                    sessionRepository.saveToken(newToken)
                }
                Result.success(Unit)
            } else {
                val errorJson = response.errorBody()?.string()
                Result.failure(Exception(parseErrorMessage(errorJson, "Failed to change password")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to change password"))
        }
    }

    override suspend fun logout() {
        sessionRepository.clearSession()
    }
}
