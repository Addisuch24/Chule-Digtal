package com.chuledigita.mobile.ui.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.chuledigita.mobile.ChuleApplication
import com.chuledigita.mobile.domain.model.UserSession
import com.chuledigita.mobile.domain.repository.AuthRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface ProfileUiState {
    data object Loading : ProfileUiState
    data class Success(val userSession: UserSession) : ProfileUiState
    data class Error(val message: String) : ProfileUiState
}

class ProfileViewModel(
    private val authRepository: AuthRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow<ProfileUiState>(ProfileUiState.Loading)
    val uiState: StateFlow<ProfileUiState> = _uiState.asStateFlow()

    private val _actionStatus = MutableStateFlow<Pair<Boolean, String>?>(null)
    val actionStatus: StateFlow<Pair<Boolean, String>?> = _actionStatus.asStateFlow()

    private val _isSaving = MutableStateFlow(false)
    val isSaving: StateFlow<Boolean> = _isSaving.asStateFlow()

    init {
        loadProfile()
    }

    fun loadProfile() {
        viewModelScope.launch {
            _uiState.value = ProfileUiState.Loading
            val result = authRepository.getProfile()
            result.fold(
                onSuccess = { session ->
                    _uiState.value = ProfileUiState.Success(session)
                },
                onFailure = { error ->
                    _uiState.value = ProfileUiState.Error(
                        error.message ?: "Failed to retrieve user profile."
                    )
                }
            )
        }
    }

    fun updateProfile(fullName: String, phone: String?) {
        val trimmedName = fullName.trim()
        if (trimmedName.isBlank()) {
            _actionStatus.value = false to "Full name is required."
            return
        }

        viewModelScope.launch {
            _isSaving.value = true
            _actionStatus.value = null
            val result = authRepository.updateProfile(trimmedName, phone?.trim()?.ifBlank { null })
            result.fold(
                onSuccess = { updatedSession ->
                    _uiState.value = ProfileUiState.Success(updatedSession)
                    _actionStatus.value = true to "Profile updated successfully."
                },
                onFailure = { error ->
                    _actionStatus.value = false to (error.message ?: "Failed to update profile.")
                }
            )
            _isSaving.value = false
        }
    }

    fun changePassword(currentPassword: String, newPassword: String, confirmPassword: String) {
        if (currentPassword.isBlank()) {
            _actionStatus.value = false to "Current password is required."
            return
        }
        if (newPassword.length < 4) {
            _actionStatus.value = false to "New password must be at least 4 characters."
            return
        }
        if (newPassword != confirmPassword) {
            _actionStatus.value = false to "New password and confirmation do not match."
            return
        }

        viewModelScope.launch {
            _isSaving.value = true
            _actionStatus.value = null
            val result = authRepository.changePassword(currentPassword, newPassword)
            result.fold(
                onSuccess = {
                    _actionStatus.value = true to "Password updated successfully."
                },
                onFailure = { error ->
                    _actionStatus.value = false to (error.message ?: "Failed to update password.")
                }
            )
            _isSaving.value = false
        }
    }

    fun clearActionStatus() {
        _actionStatus.value = null
    }

    fun logout(onComplete: () -> Unit) {
        viewModelScope.launch {
            authRepository.logout()
            onComplete()
        }
    }

    companion object {
        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                val application = (this[APPLICATION_KEY] as ChuleApplication)
                ProfileViewModel(authRepository = application.container.authRepository)
            }
        }
    }
}
