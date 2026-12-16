package com.chuledigita.mobile.domain.repository

import com.chuledigita.mobile.data.remote.model.ValidateInvitationDataDto
import com.chuledigita.mobile.domain.model.FamilyMember
import com.chuledigita.mobile.domain.model.UserSession
import kotlinx.coroutines.flow.Flow

/**
 * Repository interface defining authentication and family member identification contracts.
 * Decouples domain logic from Retrofit API network calls and DataStore local persistence.
 */
interface AuthRepository {
    /**
     * Authenticates a user and starts a session.
     */
    suspend fun login(username: String, password: String): Result<UserSession>

    /**
     * Validates an invitation link or token before showing the registration form.
     */
    suspend fun validateInvitation(invitationLink: String): Result<ValidateInvitationDataDto>

    /**
     * Registers a new family member using a verified invitation link and the 5 required fields.
     */
    suspend fun register(
        invitationLink: String,
        fullName: String,
        phone: String?,
        email: String,
        username: String,
        password: String
    ): Result<FamilyMember>

    /**
     * Fetches current authenticated user's profile from /api/auth/me.
     */
    suspend fun getProfile(): Result<UserSession>

    /**
     * Updates current authenticated user's permitted personal profile fields (full name, phone).
     */
    suspend fun updateProfile(fullName: String, phone: String?): Result<UserSession>

    /**
     * Changes current authenticated user's password after verifying current password.
     */
    suspend fun changePassword(currentPassword: String, newPassword: String): Result<Unit>

    /**
     * Flow emitting the current active session.
     */
    val currentSessionFlow: Flow<UserSession?>

    /**
     * Ends the current session and clears local credentials.
     */
    suspend fun logout()
}
