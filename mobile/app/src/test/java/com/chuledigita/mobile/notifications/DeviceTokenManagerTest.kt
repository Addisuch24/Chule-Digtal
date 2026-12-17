package com.chuledigita.mobile.notifications

import android.content.SharedPreferences
import com.chuledigita.mobile.data.remote.ApiService
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.io.File

class DeviceTokenManagerTest {

    private class InMemorySharedPreferences : SharedPreferences {
        private val map = mutableMapOf<String, Any?>()

        override fun getAll(): MutableMap<String, *> = map.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? =
            (map[key] as? String) ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = (map[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (map[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (map[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = (map[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = map.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}

        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = mutableMapOf<String, Any?>()
            private var clearAll = false

            override fun putString(key: String?, value: String?) = apply { if (key != null) pending[key] = value }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = apply {}
            override fun putInt(key: String?, value: Int) = apply { if (key != null) pending[key] = value }
            override fun putLong(key: String?, value: Long) = apply { if (key != null) pending[key] = value }
            override fun putFloat(key: String?, value: Float) = apply { if (key != null) pending[key] = value }
            override fun putBoolean(key: String?, value: Boolean) = apply { if (key != null) pending[key] = value }
            override fun remove(key: String?) = apply { if (key != null) pending[key] = null }
            override fun clear() = apply { clearAll = true }
            override fun commit(): Boolean {
                if (clearAll) map.clear()
                pending.forEach { (k, v) -> if (v == null) map.remove(k) else map[k] = v }
                return true
            }
            override fun apply() { commit() }
        }
    }

    private fun createStubApiService(): ApiService {
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"success":true,"message":"OK"}""".toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

        return Retrofit.Builder()
            .baseUrl("https://example.invalid/api/")
            .client(client)
            .addConverterFactory(GsonConverterFactory.create())
            .build()
            .create(ApiService::class.java)
    }

    @Test
    fun deviceTokenLifecycleLogsNoFullOrPartialTokenValues() {
        val prefs = InMemorySharedPreferences()
        val capturedLogs = mutableListOf<String>()
        val manager = DeviceTokenManager(
            context = null,
            apiService = createStubApiService(),
            customPrefs = prefs,
            eventLogger = { msg -> capturedLogs.add(msg) }
        )

        val token1 = manager.getOrCreateDeviceToken()
        val token2 = manager.getOrCreateDeviceToken()

        assertTrue(token1.startsWith("android_"))
        assertEquals(token1, token2)
        assertTrue("Expected diagnostic event log on initial generation", capturedLogs.isNotEmpty())

        manager.registerDevice(userId = 42L, receiveLoggedOut = true)
        manager.logoutDevice()
        Thread.sleep(150)

        val uuidPart = token1.removePrefix("android_")
        val sensitiveSlices = (0..(uuidPart.length - 6)).map { idx ->
            uuidPart.substring(idx, idx + 6)
        }

        for (logLine in capturedLogs) {
            assertFalse("Raw token must never appear in logs", logLine.contains(token1))
            assertFalse("UUID part must never appear in logs", logLine.contains(uuidPart))
            for (slice in sensitiveSlices) {
                assertFalse("Partial token slice '$slice' must never appear in logs", logLine.contains(slice))
            }
        }
    }

    @Test
    fun deviceTokenManagerSourceNeverInterpolatesTokenInLogCalls() {
        val candidates = listOf(
            File("src/main/java/com/chuledigita/mobile/notifications/DeviceTokenManager.kt"),
            File("app/src/main/java/com/chuledigita/mobile/notifications/DeviceTokenManager.kt"),
            File("mobile/app/src/main/java/com/chuledigita/mobile/notifications/DeviceTokenManager.kt")
        )
        val source = candidates.first { it.exists() }.readText()
        assertFalse(source.contains("\$token"))
        assertFalse(source.contains("token.take("))
        assertFalse(source.contains("token.substring("))
    }
}
