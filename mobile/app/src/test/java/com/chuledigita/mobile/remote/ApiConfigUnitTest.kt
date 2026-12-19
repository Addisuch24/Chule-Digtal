package com.chuledigita.mobile.remote

import android.content.ContextWrapper
import android.content.SharedPreferences
import com.chuledigita.mobile.BuildConfig
import com.chuledigita.mobile.data.remote.ApiConfig
import com.chuledigita.mobile.data.remote.AuthInterceptor
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ApiConfigUnitTest {

    private class InMemorySharedPreferences : SharedPreferences {
        private val map = mutableMapOf<String, Any?>()
        override fun getAll(): MutableMap<String, *> = map.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? = (map[key] as? String) ?: defValue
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

    private fun fakeContextWithPrefs(prefs: SharedPreferences): ContextWrapper =
        object : ContextWrapper(null) {
            override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences = prefs
        }

    companion object {
        private const val EXPECTED_PRODUCTION_URL = "https://chule-digita-backend.vercel.app/api/"
        private const val LEGACY_DEV_URL = "http://192.168.188.3:5000/api/"
    }

    @Test
    fun releaseConfigurationResolvesToProductionHttpsBackendAndRejectsLegacyLocalIp() {
        val resolved = ApiConfig.resolveInitialBaseUrl(
            savedUrl = null,
            isDebug = false,
            enforceHttps = true,
            productionUrl = BuildConfig.PRODUCTION_API_URL,
            debugDefaultUrl = "http://10.0.2.2:5000/api/"
        )

        assertEquals(EXPECTED_PRODUCTION_URL, resolved)
        assertFalse(resolved.contains("192.168.188.3"))
        assertFalse(resolved.contains("localhost"))
        assertTrue(resolved.startsWith("https://"))
    }

    @Test
    fun releaseConfigurationIgnoresPersistedDevelopmentOrArbitrarySavedUrls() {
        val overrides = listOf(
            LEGACY_DEV_URL,
            "http://192.168.137.176:5000/api/",
            "http://10.0.2.2:5000/api/",
            "http://127.0.0.1:5000/api/",
            "https://preview-branch.vercel.app/api/",
            "http://example.com/api/"
        )

        for (savedOverride in overrides) {
            val resolved = ApiConfig.resolveInitialBaseUrl(
                savedUrl = savedOverride,
                isDebug = false,
                enforceHttps = true,
                productionUrl = BuildConfig.PRODUCTION_API_URL,
                debugDefaultUrl = "http://10.0.2.2:5000/api/"
            )
            assertEquals(
                "Release must ignore persisted URL $savedOverride",
                EXPECTED_PRODUCTION_URL,
                resolved
            )
        }
    }

    @Test
    fun releaseEffectiveBaseUrlIgnoresMutableBaseUrlAndRequiresHttps() {
        val effective = ApiConfig.getEffectiveBaseUrl(
            isDebug = false,
            enforceHttps = true,
            currentBaseUrl = LEGACY_DEV_URL,
            productionUrl = EXPECTED_PRODUCTION_URL
        )
        assertEquals(EXPECTED_PRODUCTION_URL, effective)

        val rejectedHttp = runCatching {
            ApiConfig.normalizeAndValidateProductionUrl("http://chule-digita-backend.vercel.app/api/")
        }
        assertTrue("HTTP production URL must be rejected", rejectedHttp.isFailure)

        val rejectedLocal = runCatching {
            ApiConfig.normalizeAndValidateProductionUrl("https://192.168.188.3:5000/api/")
        }
        assertTrue("Private LAN production URL must be rejected", rejectedLocal.isFailure)

        val rejectedLocalhost = runCatching {
            ApiConfig.normalizeAndValidateProductionUrl("https://localhost:5000/api/")
        }
        assertTrue("Localhost production URL must be rejected", rejectedLocalhost.isFailure)
    }

    @Test
    fun apiPathNormalizationConstructsSingleApiSlashWithoutDuplication() {
        assertEquals(
            EXPECTED_PRODUCTION_URL,
            ApiConfig.normalizeApiBaseUrl("https://chule-digita-backend.vercel.app")
        )
        assertEquals(
            EXPECTED_PRODUCTION_URL,
            ApiConfig.normalizeApiBaseUrl("https://chule-digita-backend.vercel.app/")
        )
        assertEquals(
            EXPECTED_PRODUCTION_URL,
            ApiConfig.normalizeApiBaseUrl("https://chule-digita-backend.vercel.app/api")
        )
        assertEquals(
            EXPECTED_PRODUCTION_URL,
            ApiConfig.normalizeApiBaseUrl("https://chule-digita-backend.vercel.app/api/")
        )
        assertEquals(
            EXPECTED_PRODUCTION_URL,
            ApiConfig.normalizeApiBaseUrl("https://chule-digita-backend.vercel.app/api/api/")
        )
    }

    @Test
    fun debugConfigurationRemainsUsableForLocalAndLanDevelopment() {
        val debugDefault = ApiConfig.resolveInitialBaseUrl(
            savedUrl = null,
            isDebug = true,
            enforceHttps = false,
            productionUrl = BuildConfig.PRODUCTION_API_URL,
            debugDefaultUrl = "http://10.0.2.2:5000/api/"
        )
        assertEquals("http://10.0.2.2:5000/api/", debugDefault)

        val debugSaved = ApiConfig.resolveInitialBaseUrl(
            savedUrl = "http://127.0.0.1:5000",
            isDebug = true,
            enforceHttps = false,
            productionUrl = BuildConfig.PRODUCTION_API_URL,
            debugDefaultUrl = "http://10.0.2.2:5000/api/"
        )
        assertEquals("http://127.0.0.1:5000/api/", debugSaved)

        val debugEffective = ApiConfig.getEffectiveBaseUrl(
            isDebug = true,
            enforceHttps = false,
            currentBaseUrl = "http://127.0.0.1:5000/api/",
            productionUrl = BuildConfig.PRODUCTION_API_URL
        )
        assertEquals("http://127.0.0.1:5000/api/", debugEffective)
    }

    @Test
    fun serverUrlValidationAcceptsValidInputsAndRejectsMalformedOrReleaseOverrides() {
        assertEquals(
            "http://10.0.2.2:5000/api/",
            ApiConfig.validateAndNormalizeServerInput(
                rawInput = "10.0.2.2",
                isDebug = true,
                enforceHttps = false
            ).getOrThrow()
        )
        assertEquals(
            "http://192.168.1.40:8080/api/",
            ApiConfig.validateAndNormalizeServerInput(
                rawInput = "192.168.1.40:8080",
                isDebug = true,
                enforceHttps = false
            ).getOrThrow()
        )
        assertEquals(
            EXPECTED_PRODUCTION_URL,
            ApiConfig.validateAndNormalizeServerInput(
                rawInput = "https://chule-digita-backend.vercel.app",
                isDebug = true,
                enforceHttps = false
            ).getOrThrow()
        )

        assertTrue(
            ApiConfig.validateAndNormalizeServerInput(
                rawInput = "",
                isDebug = true,
                enforceHttps = false
            ).isFailure
        )
        assertTrue(
            ApiConfig.validateAndNormalizeServerInput(
                rawInput = "not a valid host",
                isDebug = true,
                enforceHttps = false
            ).isFailure
        )
        assertTrue(
            ApiConfig.validateAndNormalizeServerInput(
                rawInput = "999.168.1.1",
                isDebug = true,
                enforceHttps = false
            ).isFailure
        )
        assertTrue(
            ApiConfig.validateAndNormalizeServerInput(
                rawInput = "ftp://example.com/api/",
                isDebug = true,
                enforceHttps = false
            ).isFailure
        )
        assertTrue(
            "Release must reject runtime server overrides",
            ApiConfig.validateAndNormalizeServerInput(
                rawInput = "http://10.0.2.2:5000/api/",
                isDebug = false,
                enforceHttps = true
            ).isFailure
        )
    }

    @Test
    fun releaseStartupMigratesStaleDevelopmentUrlAndPreservesOtherPreferencesAcrossRestarts() {
        val prefs = InMemorySharedPreferences().apply {
            edit()
                .putString(ApiConfig.KEY_CUSTOM_BASE_URL, "http://192.168.188.3:5000/api/")
                .putString("unrelated_setting", "preserve_value")
                .commit()
        }
        val context = fakeContextWithPrefs(prefs)
        val originalBaseUrl = ApiConfig.BASE_URL
        try {
            // Fresh or upgraded Release startup rejects and removes stale dev override without deleting other prefs
            ApiConfig.initForVariant(
                context = context,
                isDebug = false,
                enforceHttps = true,
                productionUrl = EXPECTED_PRODUCTION_URL,
                debugDefaultUrl = "http://10.0.2.2:5000/api/"
            )
            assertEquals(EXPECTED_PRODUCTION_URL, ApiConfig.BASE_URL)
            assertFalse(prefs.contains(ApiConfig.KEY_CUSTOM_BASE_URL))
            assertEquals("preserve_value", prefs.getString("unrelated_setting", null))

            // Simulated restart keeps Production URL
            ApiConfig.initForVariant(
                context = context,
                isDebug = false,
                enforceHttps = true,
                productionUrl = EXPECTED_PRODUCTION_URL,
                debugDefaultUrl = "http://10.0.2.2:5000/api/"
            )
            assertEquals(EXPECTED_PRODUCTION_URL, ApiConfig.BASE_URL)

            // Runtime override attempt in Release fails and stays locked to Production
            val overrideResult = ApiConfig.updateBaseUrlForVariant(
                context = context,
                newUrl = "http://10.0.2.2:5000/api/",
                isDebug = false,
                enforceHttps = true,
                productionUrl = EXPECTED_PRODUCTION_URL
            )
            assertTrue(overrideResult.isFailure)
            assertEquals(EXPECTED_PRODUCTION_URL, ApiConfig.BASE_URL)
            assertFalse(prefs.contains(ApiConfig.KEY_CUSTOM_BASE_URL))
        } finally {
            ApiConfig.BASE_URL = originalBaseUrl
        }
    }

    @Test
    fun releaseRejectsPrivate172AndMappedIpv6HostsAndAuthInterceptorNeverRewritesReleaseUrl() {
        assertTrue(ApiConfig.isPrivateOrLocalHost("172.16.0.1"))
        assertTrue(ApiConfig.isPrivateOrLocalHost("172.31.255.254"))
        assertTrue(ApiConfig.isPrivateOrLocalHost("::ffff:127.0.0.1"))
        assertTrue(ApiConfig.isPrivateOrLocalHost("::ffff:192.168.188.3"))
        assertFalse(ApiConfig.isPrivateOrLocalHost("chule-digita-backend.vercel.app"))

        val originalUrl = "${EXPECTED_PRODUCTION_URL}auth/login".toHttpUrl()
        val resolvedReleaseUrl = AuthInterceptor.resolveTargetUrl(
            originalUrl = originalUrl,
            isDebug = false,
            enforceHttps = true,
            effectiveBaseUrl = LEGACY_DEV_URL
        )
        assertEquals(originalUrl, resolvedReleaseUrl)
    }
}
