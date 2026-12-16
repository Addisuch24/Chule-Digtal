package com.chuledigita.mobile.domain.repository

import com.chuledigita.mobile.data.remote.model.AccountAuditLogDto
import com.chuledigita.mobile.data.remote.model.CreateInvitationDataDto
import com.chuledigita.mobile.data.remote.model.InvitationDto
import com.chuledigita.mobile.data.remote.model.UserDto

interface AccountManagementRepository {
    suspend fun createInvitation(email: String): Result<CreateInvitationDataDto>
    suspend fun getInvitations(): Result<List<InvitationDto>>
    suspend fun revokeInvitation(invitationId: Long): Result<InvitationDto>
    suspend fun getMembers(): Result<List<UserDto>>
    suspend fun suspendMember(memberId: Long): Result<UserDto>
    suspend fun reactivateMember(memberId: Long): Result<UserDto>
    suspend fun deleteMember(memberId: Long, confirmUsername: String): Result<Unit>
    suspend fun getAccountActivity(): Result<List<AccountAuditLogDto>>
}
