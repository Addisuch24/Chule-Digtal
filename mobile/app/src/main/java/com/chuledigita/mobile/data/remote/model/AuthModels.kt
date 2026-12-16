package com.chuledigita.mobile.data.remote.model

import com.google.gson.JsonElement
import com.google.gson.annotations.SerializedName

/**
 * Request payload for POST /api/auth/login endpoint.
 */
data class LoginRequest(
    val username: String,
    val password: String
)

/**
 * Request payload for POST /api/auth/invitations/validate endpoint.
 */
data class ValidateInvitationRequest(
    val invitationLink: String
)

data class ValidateInvitationDataDto(
    val valid: Boolean = false,
    val email: String? = null,
    val maskedEmail: String? = null,
    val expiresAt: String? = null,
    val status: String? = null
)

data class ValidateInvitationResponse(
    val success: Boolean,
    val message: String,
    val data: ValidateInvitationDataDto?
)

/**
 * Request payload for POST /api/auth/register endpoint.
 */
data class RegisterRequest(
    val invitationLink: String,
    val fullName: String,
    val phone: String?,
    val email: String?,
    val googleAccount: String?,
    val username: String,
    val password: String
)

data class UpdateProfileRequest(
    val fullName: String,
    val phone: String?
)

data class ChangePasswordRequest(
    val currentPassword: String,
    val newPassword: String
)

data class ChangePasswordDataDto(
    val token: String? = null
)

data class ChangePasswordResponse(
    val success: Boolean,
    val message: String,
    val data: ChangePasswordDataDto? = null
)

/**
 * User DTO object inside backend login, register, profile, and admin member responses.
 */
data class UserDto(
    val id: Long = 0L,
    @SerializedName("full_name") val fullName: String? = null,
    val phone: String? = null,
    val email: String? = null,
    val username: String? = null,
    @SerializedName("is_active") val rawIsActive: JsonElement? = null,
    @SerializedName("account_role") val accountRole: String? = null,
    @SerializedName("suspended_at") val suspendedAt: String? = null,
    @SerializedName("suspended_by") val suspendedBy: Long? = null,
    @SerializedName("suspension_reason") val suspensionReason: String? = null,
    @SerializedName("created_at") val createdAt: String? = null,
    @SerializedName("updated_at") val updatedAt: String? = null
) {
    val isUserActive: Boolean
        get() {
            return try {
                when {
                    rawIsActive == null || rawIsActive.isJsonNull -> true
                    rawIsActive.isJsonPrimitive && rawIsActive.asJsonPrimitive.isBoolean -> rawIsActive.asBoolean
                    rawIsActive.isJsonPrimitive && rawIsActive.asJsonPrimitive.isNumber -> rawIsActive.asInt == 1
                    else -> true
                }
            } catch (_: Exception) {
                true
            }
        }
}

/**
 * Data payload inside backend login response.
 */
data class AuthDataDto(
    val token: String,
    val user: UserDto
)

/**
 * Response payload returned from POST /api/auth/login endpoint.
 */
data class LoginResponse(
    val success: Boolean,
    val message: String,
    val data: AuthDataDto?
)

/**
 * Response payload returned from POST /api/auth/register endpoint.
 */
data class RegisterResponse(
    val success: Boolean,
    val message: String,
    val data: UserDto?
)

/**
 * Response payload returned from GET /api/auth/me and PATCH /api/auth/me endpoints.
 */
data class ProfileResponse(
    val success: Boolean,
    val message: String,
    val data: UserDto?
)

/**
 * Standard backend error response structure.
 */
data class ApiErrorResponse(
    val success: Boolean?,
    val message: String?,
    val code: String? = null
)

// ============================================================
// SUPER ADMIN ACCOUNT MANAGEMENT DTOs
// ============================================================

data class CreateInvitationRequest(
    val email: String
)

data class InvitationDto(
    val id: Long = 0L,
    val email: String = "",
    val status: String = "PENDING",
    @SerializedName("invited_by") val invitedBy: Long? = null,
    @SerializedName("invited_by_name") val invitedByName: String? = null,
    @SerializedName("invited_by_username") val invitedByUsername: String? = null,
    @SerializedName("accepted_by") val acceptedBy: Long? = null,
    @SerializedName("accepted_by_name") val acceptedByName: String? = null,
    @SerializedName("accepted_by_username") val acceptedByUsername: String? = null,
    @SerializedName("revoked_by") val revokedBy: Long? = null,
    @SerializedName("expires_at") val expiresAt: String? = null,
    @SerializedName("accepted_at") val acceptedAt: String? = null,
    @SerializedName("revoked_at") val revokedAt: String? = null,
    @SerializedName("created_at") val createdAt: String? = null,
    @SerializedName("updated_at") val updatedAt: String? = null
)

data class CreateInvitationDataDto(
    val invitation: InvitationDto,
    val invitationUrl: String
)

data class CreateInvitationResponse(
    val success: Boolean,
    val message: String,
    val data: CreateInvitationDataDto?
)

data class InvitationListResponse(
    val success: Boolean,
    val message: String,
    val data: List<InvitationDto>?
)

data class InvitationActionResponse(
    val success: Boolean,
    val message: String,
    val data: InvitationDto?
)

data class MemberListResponse(
    val success: Boolean,
    val message: String,
    val data: List<UserDto>?
)

data class MemberActionResponse(
    val success: Boolean,
    val message: String,
    val data: UserDto?
)

data class DeleteMemberDataDto(
    val id: Long = 0L,
    val deleted: Boolean = false,
    val deletedAt: String? = null,
    val preservedBusinessHistory: Boolean = true
)

data class DeleteMemberResponse(
    val success: Boolean,
    val message: String,
    val data: DeleteMemberDataDto? = null
)

data class AccountAuditLogDto(
    val id: Long = 0L,
    @SerializedName("actor_id") val actorId: Long? = null,
    @SerializedName("actor_name") val actorName: String? = null,
    @SerializedName("actor_username") val actorUsername: String? = null,
    @SerializedName("target_member_id") val targetMemberId: Long? = null,
    @SerializedName("target_name") val targetName: String? = null,
    @SerializedName("target_username") val targetUsername: String? = null,
    val action: String = "",
    val details: JsonElement? = null,
    @SerializedName("created_at") val createdAt: String? = null
)

data class AccountAuditListResponse(
    val success: Boolean,
    val message: String,
    val data: List<AccountAuditLogDto>?
)
