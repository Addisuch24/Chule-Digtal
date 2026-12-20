package com.chuledigita.mobile

import android.app.Application
import com.chuledigita.mobile.data.mock.MockDataProvider
import com.chuledigita.mobile.data.remote.ApiConfig
import com.chuledigita.mobile.data.remote.RetrofitClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Application class initializing global application state and [AppContainer].
 */
class ChuleApplication : Application() {

    /**
     * AppContainer instance used by ViewModels to access repositories.
     */
    lateinit var container: AppContainer

    override fun onCreate() {
        super.onCreate()
        
        // Initialize saved network configuration if present
        ApiConfig.init(this)

        // Pre-warm DNS and TLS/HTTP2 socket asynchronously before the user taps Sign In
        RetrofitClient.prewarmProductionConnection(ApiConfig.getEffectiveBaseUrl())

        // Initialize and seed MockDataProvider outside of any Compose snapshots.
        // This prevents IllegalStateException: "Cannot modify a state object in a read-only snapshot"
        // which occurs if the data lists are first populated inside a snapshotFlow or composition.
        MockDataProvider.seedMockData()

        container = DefaultAppContainer(this)

        // Register device push token asynchronously after giving login prewarm priority
        CoroutineScope(Dispatchers.IO).launch {
            delay(500)
            container.deviceTokenManager.registerDevice()
        }
    }
}
