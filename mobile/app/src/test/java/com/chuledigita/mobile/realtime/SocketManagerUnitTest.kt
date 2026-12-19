package com.chuledigita.mobile.realtime

import com.chuledigita.mobile.BuildConfig
import com.chuledigita.mobile.data.remote.ApiConfig
import com.chuledigita.mobile.data.remote.SocketManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SocketManagerUnitTest {

    @Test
    fun testSocketManager_configuresBoundedExponentialBackoffAndLifecycle() {
        assertEquals(10, SocketManager.RECONNECT_ATTEMPTS)
        assertEquals(1000L, SocketManager.RECONNECT_DELAY_MS)
        assertEquals(15000L, SocketManager.RECONNECT_DELAY_MAX_MS)

        val manager = SocketManager("https://chule-digita-backend.vercel.app/api/")
        assertFalse(manager.isConnected())

        manager.connect("mock.jwt.token") { "mock.jwt.token.refreshed" }
        manager.disconnect()
        assertFalse(manager.isConnected())
    }

    @Test
    fun testBuildConfig_targetsHttpsVercelProductionUrl() {
        assertTrue(BuildConfig.PRODUCTION_API_URL.startsWith("https://"))
        assertTrue(BuildConfig.PRODUCTION_API_URL.endsWith("/api/"))
        assertEquals("https://chule-digita-backend.vercel.app/api/", BuildConfig.PRODUCTION_API_URL)

        val releaseApiUrl = ApiConfig.getEffectiveBaseUrl(isDebug = false, enforceHttps = true)
        val releaseSocketUrl = ApiConfig.getEffectiveSocketBaseUrl(releaseApiUrl)
        assertEquals("https://chule-digita-backend.vercel.app/api/", releaseApiUrl)
        assertEquals("https://chule-digita-backend.vercel.app", releaseSocketUrl)
    }
}
