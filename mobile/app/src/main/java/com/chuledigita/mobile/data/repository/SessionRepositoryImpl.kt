package com.chuledigita.mobile.data.repository

import com.chuledigita.mobile.data.local.TokenStorage
import com.chuledigita.mobile.domain.model.UserSession
import com.chuledigita.mobile.domain.repository.SessionRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.runBlocking
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Implementation of [SessionRepository] wrapping [TokenStorage] DataStore manager.
 * Maintains eager in-memory session and token caches so network interceptors and navigation
 * never block on disk I/O after initial DataStore emission.
 */
class SessionRepositoryImpl(
    private val tokenStorage: TokenStorage
) : SessionRepository {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var inMemoryToken: String? = null

    @Volatile
    private var inMemorySession: UserSession? = null

    private val initialSessionLoaded = AtomicBoolean(false)

    private val sessionState: StateFlow<UserSession?> = tokenStorage.userSessionFlow
        .onEach { session ->
            inMemorySession = session
            inMemoryToken = session?.token
            initialSessionLoaded.set(true)
        }
        .stateIn(
            scope = scope,
            started = SharingStarted.Eagerly,
            initialValue = null
        )

    override val tokenFlow: Flow<String?> = tokenStorage.tokenFlow

    override val userSessionFlow: Flow<UserSession?> = tokenStorage.userSessionFlow

    override fun getCachedToken(): String? {
        val current = inMemoryToken ?: sessionState.value?.token
        if (current != null || initialSessionLoaded.get()) {
            return current
        }
        return runCatching {
            runBlocking(Dispatchers.IO) {
                tokenStorage.tokenFlow.firstOrNull()
            }
        }.getOrNull().also {
            inMemoryToken = it
            initialSessionLoaded.set(true)
        }
    }

    override fun getCachedSession(): UserSession? {
        return inMemorySession ?: sessionState.value
    }

    override suspend fun saveSession(session: UserSession) {
        inMemorySession = session
        inMemoryToken = session.token
        initialSessionLoaded.set(true)
        tokenStorage.saveSession(session)
    }

    override suspend fun saveToken(token: String) {
        inMemoryToken = token
        inMemorySession = inMemorySession?.copy(token = token)
        initialSessionLoaded.set(true)
        tokenStorage.saveToken(token)
    }

    override suspend fun clearSession() {
        inMemorySession = null
        inMemoryToken = null
        initialSessionLoaded.set(true)
        tokenStorage.clearSession()
    }

    override fun clearSessionSync() {
        inMemorySession = null
        inMemoryToken = null
        initialSessionLoaded.set(true)
        runCatching {
            runBlocking(Dispatchers.IO) {
                tokenStorage.clearSession()
            }
        }
    }
}
