package com.chuledigita.mobile.data.repository

import com.chuledigita.mobile.data.remote.ApiService
import com.chuledigita.mobile.data.remote.model.AccountAuditLogDto
import com.chuledigita.mobile.data.remote.model.ApiErrorResponse
import com.chuledigita.mobile.data.remote.model.CreateInvitationDataDto
import com.chuledigita.mobile.data.remote.model.CreateInvitationRequest
import com.chuledigita.mobile.data.remote.model.InvitationDto
import com.chuledigita.mobile.data.remote.model.UserDto
import com.chuledigita.mobile.domain.repository.AccountManagementRepository
import com.google.gson.Gson

class AccountManagementRepositoryImpl(
    private val apiService: ApiService
) : AccountManagementRepository {

    private val gson = Gson()

    private fun parseError(errorJson: String?, fallback: String): String {
        return try {
            gson.fromJson(errorJson, ApiErrorResponse::class.java)?.message ?: fallback
        } catch (_: Exception) {
            fallback
        }
    }

    override suspend fun createInvitation(email: String): Result<CreateInvitationDataDto> {
        return try {
            val response = apiService.createInvitation(CreateInvitationRequest(email = email.trim()))
            if (response.isSuccessful && response.body()?.success == true && response.body()?.data != null) {
                Result.success(response.body()!!.data!!)
            } else {
                Result.failure(Exception(parseError(response.errorBody()?.string(), "Failed to create invitation")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to create invitation"))
        }
    }

    override suspend fun getInvitations(): Result<List<InvitationDto>> {
        return try {
            val response = apiService.getInvitations()
            if (response.isSuccessful && response.body()?.success == true) {
                Result.success(response.body()?.data ?: emptyList())
            } else {
                Result.failure(Exception(parseError(response.errorBody()?.string(), "Failed to load invitations")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to load invitations"))
        }
    }

    override suspend fun revokeInvitation(invitationId: Long): Result<InvitationDto> {
        return try {
            val response = apiService.revokeInvitation(invitationId)
            if (response.isSuccessful && response.body()?.success == true && response.body()?.data != null) {
                Result.success(response.body()!!.data!!)
            } else {
                Result.failure(Exception(parseError(response.errorBody()?.string(), "Failed to revoke invitation")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to revoke invitation"))
        }
    }

    override suspend fun getMembers(): Result<List<UserDto>> {
        return try {
            val response = apiService.getMembers()
            if (response.isSuccessful && response.body()?.success == true) {
                Result.success(response.body()?.data ?: emptyList())
            } else {
                Result.failure(Exception(parseError(response.errorBody()?.string(), "Failed to load members")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to load members"))
        }
    }

    override suspend fun suspendMember(memberId: Long): Result<UserDto> {
        return try {
            val response = apiService.suspendMember(memberId)
            if (response.isSuccessful && response.body()?.success == true && response.body()?.data != null) {
                Result.success(response.body()!!.data!!)
            } else {
                Result.failure(Exception(parseError(response.errorBody()?.string(), "Failed to suspend member")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to suspend member"))
        }
    }

    override suspend fun reactivateMember(memberId: Long): Result<UserDto> {
        return try {
            val response = apiService.reactivateMember(memberId)
            if (response.isSuccessful && response.body()?.success == true && response.body()?.data != null) {
                Result.success(response.body()!!.data!!)
            } else {
                Result.failure(Exception(parseError(response.errorBody()?.string(), "Failed to reactivate member")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to reactivate member"))
        }
    }

    override suspend fun deleteMember(memberId: Long, confirmUsername: String): Result<Unit> {
        return try {
            val response = apiService.deleteMember(memberId, confirmUsername)
            if (response.isSuccessful && response.body()?.success == true) {
                Result.success(Unit)
            } else {
                Result.failure(Exception(parseError(response.errorBody()?.string(), "Failed to permanently delete member")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to permanently delete member"))
        }
    }

    override suspend fun getAccountActivity(): Result<List<AccountAuditLogDto>> {
        return try {
            val response = apiService.getAccountActivity()
            if (response.isSuccessful && response.body()?.success == true) {
                Result.success(response.body()?.data ?: emptyList())
            } else {
                Result.failure(Exception(parseError(response.errorBody()?.string(), "Failed to load account activity")))
            }
        } catch (e: Exception) {
            Result.failure(Exception(e.message ?: "Failed to load account activity"))
        }
    }
}
