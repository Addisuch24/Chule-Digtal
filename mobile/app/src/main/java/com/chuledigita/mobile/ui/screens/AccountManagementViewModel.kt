package com.chuledigita.mobile.ui.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.chuledigita.mobile.ChuleApplication
import com.chuledigita.mobile.data.remote.model.AccountAuditLogDto
import com.chuledigita.mobile.data.remote.model.CreateInvitationDataDto
import com.chuledigita.mobile.data.remote.model.InvitationDto
import com.chuledigita.mobile.data.remote.model.UserDto
import com.chuledigita.mobile.domain.repository.AccountManagementRepository
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class AccountManagementUiState(
    val isLoading: Boolean = true,
    val isSubmitting: Boolean = false,
    val generatedInvite: CreateInvitationDataDto? = null,
    val invitations: List<InvitationDto> = emptyList(),
    val members: List<UserDto> = emptyList(),
    val activityLogs: List<AccountAuditLogDto> = emptyList(),
    val selectedFilter: String = "ALL",
    val errorMessage: String? = null,
    val successMessage: String? = null
)

class AccountManagementViewModel(
    private val repository: AccountManagementRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(AccountManagementUiState())
    val uiState: StateFlow<AccountManagementUiState> = _uiState.asStateFlow()

    init {
        loadAll()
    }

    fun loadAll(preserveError: Boolean = false) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isLoading = true,
                errorMessage = if (preserveError) _uiState.value.errorMessage else null
            )
            val invDeferred = async { repository.getInvitations() }
            val memDeferred = async { repository.getMembers() }
            val actDeferred = async { repository.getAccountActivity() }

            val invRes = invDeferred.await()
            val memRes = memDeferred.await()
            val actRes = actDeferred.await()

            val firstFailure = invRes.exceptionOrNull()
                ?: memRes.exceptionOrNull()
                ?: actRes.exceptionOrNull()

            _uiState.value = _uiState.value.copy(
                isLoading = false,
                invitations = invRes.getOrElse { _uiState.value.invitations },
                members = memRes.getOrElse { _uiState.value.members },
                activityLogs = actRes.getOrElse { _uiState.value.activityLogs },
                errorMessage = if (preserveError) {
                    _uiState.value.errorMessage ?: firstFailure?.message
                } else {
                    firstFailure?.message
                }
            )
        }
    }

    fun setFilter(status: String) {
        _uiState.value = _uiState.value.copy(selectedFilter = status)
    }

    fun createInvitation(email: String) {
        val trimmed = email.trim().lowercase()
        if (trimmed.isBlank() || !EMAIL_REGEX.matches(trimmed)) {
            _uiState.value = _uiState.value.copy(
                errorMessage = "Please enter a valid email address.",
                successMessage = null
            )
            return
        }

        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isSubmitting = true,
                errorMessage = null,
                successMessage = null
            )
            val result = repository.createInvitation(trimmed)
            result.fold(
                onSuccess = { data ->
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        generatedInvite = data,
                        successMessage = "Invitation created. Copy and share the link manually."
                    )
                    loadAll()
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        errorMessage = error.message ?: "Failed to create invitation."
                    )
                }
            )
        }
    }

    fun revokeInvitation(invitationId: Long) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isSubmitting = true,
                errorMessage = null,
                successMessage = null
            )
            val result = repository.revokeInvitation(invitationId)
            result.fold(
                onSuccess = {
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        successMessage = "Invitation revoked."
                    )
                    loadAll()
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        errorMessage = error.message ?: "Failed to revoke invitation."
                    )
                }
            )
        }
    }

    fun suspendMember(memberId: Long) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isSubmitting = true,
                errorMessage = null,
                successMessage = null
            )
            val result = repository.suspendMember(memberId)
            result.fold(
                onSuccess = {
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        successMessage = "Member account suspended."
                    )
                    loadAll()
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        errorMessage = error.message ?: "Failed to suspend member."
                    )
                }
            )
        }
    }

    fun reactivateMember(memberId: Long) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isSubmitting = true,
                errorMessage = null,
                successMessage = null
            )
            val result = repository.reactivateMember(memberId)
            result.fold(
                onSuccess = {
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        successMessage = "Member account reactivated."
                    )
                    loadAll()
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        errorMessage = error.message ?: "Failed to reactivate member."
                    )
                }
            )
        }
    }

    fun deleteMember(memberId: Long, targetUsername: String, confirmUsername: String) {
        val trimmed = confirmUsername.trim()
        if (trimmed != targetUsername) {
            _uiState.value = _uiState.value.copy(
                errorMessage = "Type \"$targetUsername\" exactly to confirm permanent deletion.",
                successMessage = null
            )
            return
        }

        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isSubmitting = true,
                errorMessage = null,
                successMessage = null
            )
            val result = repository.deleteMember(memberId, trimmed)
            result.fold(
                onSuccess = {
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        successMessage = "Account @$targetUsername permanently deleted. Business history remains preserved."
                    )
                    loadAll()
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        errorMessage = error.message ?: "Failed to permanently delete member."
                    )
                    loadAll(preserveError = true)
                }
            )
        }
    }

    companion object {
        private val EMAIL_REGEX = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                val application = (this[APPLICATION_KEY] as ChuleApplication)
                AccountManagementViewModel(
                    repository = application.container.accountManagementRepository
                )
            }
        }
    }
}
