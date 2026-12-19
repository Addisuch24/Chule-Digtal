package com.chuledigita.mobile.data.remote

import android.util.Log
import com.chuledigita.mobile.BuildConfig
import io.socket.client.IO
import io.socket.client.Manager
import io.socket.client.Socket
import io.socket.engineio.client.transports.WebSocket
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import org.json.JSONObject
import java.net.URISyntaxException

/**
 * Manages the lifecycle and events of the Socket.IO real-time connection.
 * Configured for direct WebSocket transport (compatible with Vercel Fluid Compute WebSockets)
 * and bounded exponential reconnection with token re-authentication.
 */
class SocketManager(private val baseUrl: String) {

    private var socket: Socket? = null
    @Volatile
    private var currentToken: String? = null
    private var tokenProvider: (() -> String?)? = null

    private val _notificationsFlow = MutableSharedFlow<JSONObject>(replay = 0, extraBufferCapacity = 64)
    val notificationsFlow: SharedFlow<JSONObject> = _notificationsFlow.asSharedFlow()

    private val _notificationDeletedFlow = MutableSharedFlow<String>(replay = 0, extraBufferCapacity = 64)
    val notificationDeletedFlow: SharedFlow<String> = _notificationDeletedFlow.asSharedFlow()

    private val _notificationBulkDeletedFlow = MutableSharedFlow<List<String>>(replay = 0, extraBufferCapacity = 64)
    val notificationBulkDeletedFlow: SharedFlow<List<String>> = _notificationBulkDeletedFlow.asSharedFlow()

    private val _notificationAllDeletedFlow = MutableSharedFlow<Unit>(replay = 0, extraBufferCapacity = 64)
    val notificationAllDeletedFlow: SharedFlow<Unit> = _notificationAllDeletedFlow.asSharedFlow()

    private val _dashboardRefreshFlow = MutableSharedFlow<Unit>(replay = 0, extraBufferCapacity = 64)
    val dashboardRefreshFlow: SharedFlow<Unit> = _dashboardRefreshFlow.asSharedFlow()

    private val _accountSuspendedFlow = MutableSharedFlow<String>(replay = 0, extraBufferCapacity = 8)
    val accountSuspendedFlow: SharedFlow<String> = _accountSuspendedFlow.asSharedFlow()

    private val _connectionEvents = MutableSharedFlow<String>(extraBufferCapacity = 5)
    val connectionEvents: SharedFlow<String> = _connectionEvents.asSharedFlow()

    companion object {
        const val EVENT_CONNECTED = "connected"
        const val EVENT_DISCONNECTED = "disconnected"
        const val EVENT_RECONNECTING = "reconnecting"
        const val RECONNECT_ATTEMPTS = 10
        const val RECONNECT_DELAY_MS = 1000L
        const val RECONNECT_DELAY_MAX_MS = 15000L
    }

    private fun logDebug(tag: String, message: String) {
        runCatching {
            if (BuildConfig.DEBUG) Log.d(tag, message)
        }
    }

    private fun logError(tag: String, message: String, throwable: Throwable? = null) {
        runCatching {
            if (BuildConfig.DEBUG) Log.e(tag, message, throwable)
        }
    }

    private fun isTerminalAuthError(reason: Any?): Boolean {
        val text = reason?.toString()?.lowercase() ?: return false
        return text.contains("suspended") ||
            text.contains("inactive") ||
            text.contains("revoked") ||
            text.contains("deleted") ||
            text.contains("account not found")
    }

    /**
     * Connects to the socket server using the provided JWT token for authentication.
     */
    fun connect(token: String, latestTokenProvider: (() -> String?)? = null) {
        if (latestTokenProvider != null) {
            this.tokenProvider = latestTokenProvider
        }
        if (socket != null) {
            if (currentToken != token) {
                disconnect()
            } else {
                return
            }
        }
        currentToken = token

        try {
            val authMap = mutableMapOf<String, String>("token" to token)
            val socketOkHttpClient = RetrofitClient.createSocketOkHttpClient()
            val options = IO.Options.builder()
                .setAuth(authMap)
                .setTransports(arrayOf(WebSocket.NAME))
                .setUpgrade(false)
                .setForceNew(true)
                .setReconnection(true)
                .setReconnectionAttempts(RECONNECT_ATTEMPTS)
                .setReconnectionDelay(RECONNECT_DELAY_MS)
                .setReconnectionDelayMax(RECONNECT_DELAY_MAX_MS)
                .setRandomizationFactor(0.5)
                .build().apply {
                    callFactory = socketOkHttpClient
                    webSocketFactory = socketOkHttpClient
                }

            // Remove 'api/' suffix from base URL for socket connection if present
            val socketUrl = ApiConfig.getEffectiveSocketBaseUrl(baseUrl)
            val instance = IO.socket(socketUrl, options)
            socket = instance

            instance.io()?.on(Manager.EVENT_RECONNECT_ATTEMPT) {
                val refreshed = tokenProvider?.invoke()?.takeIf { it.isNotBlank() } ?: currentToken
                if (refreshed.isNullOrBlank()) {
                    disconnect()
                } else {
                    currentToken = refreshed
                    authMap["token"] = refreshed
                }
                _connectionEvents.tryEmit(EVENT_RECONNECTING)
            }

            instance.on(Socket.EVENT_CONNECT) {
                logDebug("SocketManager", "Connected to socket server")
                _connectionEvents.tryEmit(EVENT_CONNECTED)
            }

            instance.on(Socket.EVENT_DISCONNECT) {
                logDebug("SocketManager", "Disconnected from socket server")
                _connectionEvents.tryEmit(EVENT_DISCONNECTED)
            }

            instance.on("reconnect") {
                logDebug("SocketManager", "Reconnected to socket server")
                _connectionEvents.tryEmit(EVENT_CONNECTED)
            }

            instance.on(Socket.EVENT_CONNECT_ERROR) { args ->
                val reason = args.firstOrNull()
                logError("SocketManager", "Connection error: $reason")
                if (isTerminalAuthError(reason)) {
                    disconnect()
                    _accountSuspendedFlow.tryEmit("Your session is no longer active. Please sign in again.")
                }
            }

            // Real-time notification event from verified backend contract
            instance.on("notification:new") { args ->
                val data = args.firstOrNull() as? JSONObject
                if (data != null) {
                    logDebug("SocketManager", "Received notification: $data")
                    _notificationsFlow.tryEmit(data)
                }
            }

            instance.on("notification:deleted") { args ->
                val data = args.firstOrNull() as? JSONObject
                val id = data?.optString("notificationId", data.optString("id", ""))
                if (!id.isNullOrBlank()) {
                    logDebug("SocketManager", "Received notification:deleted for $id")
                    _notificationDeletedFlow.tryEmit(id)
                }
            }

            instance.on("notification:bulk_deleted") { args ->
                val data = args.firstOrNull() as? JSONObject
                val idsArray = data?.optJSONArray("notificationIds") ?: data?.optJSONArray("ids")
                val idsList = mutableListOf<String>()
                if (idsArray != null) {
                    for (i in 0 until idsArray.length()) {
                        idsList.add(idsArray.optString(i))
                    }
                }
                if (idsList.isNotEmpty()) {
                    logDebug("SocketManager", "Received notification:bulk_deleted for $idsList")
                    _notificationBulkDeletedFlow.tryEmit(idsList)
                }
            }

            instance.on("notification:all_deleted") {
                logDebug("SocketManager", "Received notification:all_deleted")
                _notificationAllDeletedFlow.tryEmit(Unit)
            }

            // Real-time dashboard refresh and customer change events
            instance.on("dashboard:refresh") {
                logDebug("SocketManager", "Received dashboard:refresh")
                _dashboardRefreshFlow.tryEmit(Unit)
            }
            instance.on("customer:deleted") {
                logDebug("SocketManager", "Received customer:deleted")
                _dashboardRefreshFlow.tryEmit(Unit)
            }
            instance.on("customer:created") {
                logDebug("SocketManager", "Received customer:created")
                _dashboardRefreshFlow.tryEmit(Unit)
            }
            instance.on("customer:updated") {
                logDebug("SocketManager", "Received customer:updated")
                _dashboardRefreshFlow.tryEmit(Unit)
            }
            instance.on("account:suspended") { args ->
                val data = args.firstOrNull() as? JSONObject
                val message = data?.optString("message", "Your account has been suspended.")
                    ?: "Your account has been suspended."
                logDebug("SocketManager", "Received account:suspended")
                _accountSuspendedFlow.tryEmit(message)
            }

            instance.connect()
        } catch (e: URISyntaxException) {
            logError("SocketManager", "Invalid socket URL", e)
        }
    }

    /**
     * Disconnects and releases resources.
     */
    fun disconnect() {
        currentToken = null
        socket?.io()?.off(Manager.EVENT_RECONNECT_ATTEMPT)
        socket?.disconnect()
        socket?.off()
        socket = null
    }

    fun isConnected(): Boolean = socket?.connected() ?: false
}
