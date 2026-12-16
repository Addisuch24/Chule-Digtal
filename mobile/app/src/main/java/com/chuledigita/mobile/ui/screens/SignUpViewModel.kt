package com.chuledigita.mobile.ui.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.chuledigita.mobile.ChuleApplication
import com.chuledigita.mobile.data.remote.model.ValidateInvitationDataDto
import com.chuledigita.mobile.domain.repository.AuthRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * ViewModel managing two-step invitation validation and family member registration for [SignUpScreen].
 */
class SignUpViewModel(
    private val authRepository: AuthRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow<SignUpUiState>(SignUpUiState.Idle)
    val uiState: StateFlow<SignUpUiState> = _uiState.asStateFlow()

    private val _verifiedInvitation = MutableStateFlow<ValidateInvitationDataDto?>(null)
    val verifiedInvitation: StateFlow<ValidateInvitationDataDto?> = _verifiedInvitation.asStateFlow()

    private var verifiedInvitationLink: String = ""

    fun validateInvitation(invitationLink: String) {
        val trimmed = invitationLink.trim()
        if (trimmed.isBlank()) {
            _uiState.value = SignUpUiState.Error("Please paste the invitation link received from the Super Admin.")
            return
        }

        viewModelScope.launch {
            _uiState.value = SignUpUiState.Loading
            val result = authRepository.validateInvitation(trimmed)
            result.fold(
                onSuccess = { data ->
                    verifiedInvitationLink = trimmed
                    _verifiedInvitation.value = data
                    _uiState.value = SignUpUiState.InvitationVerified(
                        invitationLink = trimmed,
                        invitation = data
                    )
                },
                onFailure = { error ->
                    _verifiedInvitation.value = null
                    verifiedInvitationLink = ""
                    _uiState.value = SignUpUiState.Error(
                        error.message ?: "Invitation link is invalid, expired, or revoked."
                    )
                }
            )
        }
    }

    fun clearVerifiedInvitation() {
        _verifiedInvitation.value = null
        verifiedInvitationLink = ""
        _uiState.value = SignUpUiState.Idle
    }

    fun register(
        fullName: String,
        phone: String,
        email: String,
        username: String,
        password: String
    ) {
        val invitation = _verifiedInvitation.value
        if (invitation == null || verifiedInvitationLink.isBlank()) {
            _uiState.value = SignUpUiState.Error("Please validate your invitation link first.")
            return
        }

        val trimmedFullName = fullName.trim()
        val trimmedPhone = phone.trim().ifBlank { null }
        val lockedEmail = (invitation.email ?: email).trim()
        val trimmedUsername = username.trim()

        if (trimmedFullName.isBlank()) {
            _uiState.value = SignUpUiState.Error("Name is required.")
            return
        }

        if (lockedEmail.isBlank()) {
            _uiState.value = SignUpUiState.Error("Google account email is required.")
            return
        }

        if (!EMAIL_REGEX.matches(lockedEmail)) {
            _uiState.value = SignUpUiState.Error("Please enter a valid Google account email address.")
            return
        }

        if (trimmedUsername.isBlank()) {
            _uiState.value = SignUpUiState.Error("Username is required.")
            return
        }

        if (password.isBlank()) {
            _uiState.value = SignUpUiState.Error("Password is required.")
            return
        }

        if (password.length < 4) {
            _uiState.value = SignUpUiState.Error("Password must be at least 4 characters.")
            return
        }

        viewModelScope.launch {
            _uiState.value = SignUpUiState.Loading
            val result = authRepository.register(
                invitationLink = verifiedInvitationLink,
                fullName = trimmedFullName,
                phone = trimmedPhone,
                email = lockedEmail,
                username = trimmedUsername,
                password = password
            )

            result.fold(
                onSuccess = { member ->
                    _verifiedInvitation.value = null
                    verifiedInvitationLink = ""
                    _uiState.value = SignUpUiState.Success(
                        familyMember = member,
                        message = "Account registered successfully! Please sign in with your username and password."
                    )
                },
                onFailure = { error ->
                    _uiState.value = SignUpUiState.Error(
                        error.message ?: "Registration failed. Please try again."
                    )
                }
            )
        }
    }

    fun resetState() {
        _verifiedInvitation.value = null
        verifiedInvitationLink = ""
        _uiState.value = SignUpUiState.Idle
    }

    companion object {
        private val EMAIL_REGEX = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                val application = (this[APPLICATION_KEY] as ChuleApplication)
                SignUpViewModel(authRepository = application.container.authRepository)
            }
        }
    }
}
