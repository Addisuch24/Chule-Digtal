package com.chuledigita.mobile.security

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class ReleaseSecurityConfigUnitTest {

    private fun resolveAppPath(relativePath: String): File {
        val candidates = listOf(
            File(relativePath),
            File("app/$relativePath"),
            File("mobile/app/$relativePath")
        )
        return candidates.firstOrNull { it.exists() }
            ?: error("Could not locate $relativePath from working directory ${File(".").absolutePath}")
    }

    @Test
    fun backupRulesExcludeSensitiveSessionAndDeviceStores() {
        val backupRulesFile = resolveAppPath("src/main/res/xml/backup_rules.xml")
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(backupRulesFile)
        val excludes = doc.getElementsByTagName("exclude")

        val excludedEntries = (0 until excludes.length).map { i ->
            val attrs = excludes.item(i).attributes
            attrs.getNamedItem("domain")?.nodeValue to attrs.getNamedItem("path")?.nodeValue
        }.toSet()

        assertTrue(excludedEntries.contains("file" to "datastore/chule_user_session.preferences_pb"))
        assertTrue(excludedEntries.contains("file" to "datastore/"))
        assertTrue(excludedEntries.contains("sharedpref" to "chule_session_pref.xml"))
        assertTrue(excludedEntries.contains("sharedpref" to "chule_device_prefs.xml"))
    }

    @Test
    fun dataExtractionRulesExcludeSensitiveStoresForCloudBackupAndDeviceTransfer() {
        val extractionFile = resolveAppPath("src/main/res/xml/data_extraction_rules.xml")
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(extractionFile)

        for (sectionName in listOf("cloud-backup", "device-transfer")) {
            val sectionList = doc.getElementsByTagName(sectionName)
            assertTrue("Expected <$sectionName> section in data_extraction_rules.xml", sectionList.length == 1)

            val sectionEl = sectionList.item(0) as org.w3c.dom.Element
            val excludes = sectionEl.getElementsByTagName("exclude")
            val excludedEntries = (0 until excludes.length).map { i ->
                val attrs = excludes.item(i).attributes
                attrs.getNamedItem("domain")?.nodeValue to attrs.getNamedItem("path")?.nodeValue
            }.toSet()

            assertTrue(
                "<$sectionName> must exclude chule_user_session DataStore",
                excludedEntries.contains("file" to "datastore/chule_user_session.preferences_pb")
            )
            assertTrue(
                "<$sectionName> must exclude datastore directory",
                excludedEntries.contains("file" to "datastore/")
            )
            assertTrue(
                "<$sectionName> must exclude session sharedpref",
                excludedEntries.contains("sharedpref" to "chule_session_pref.xml")
            )
            assertTrue(
                "<$sectionName> must exclude device token sharedpref",
                excludedEntries.contains("sharedpref" to "chule_device_prefs.xml")
            )
        }
    }

    @Test
    fun manifestAndProguardRulesEnforceReleaseSecurityContracts() {
        val manifest = resolveAppPath("src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("""android:fullBackupContent="@xml/backup_rules""""))
        assertTrue(manifest.contains("""android:dataExtractionRules="@xml/data_extraction_rules""""))
        assertTrue(manifest.contains("""android:networkSecurityConfig="@xml/network_security_config""""))

        val proguard = resolveAppPath("proguard-rules.pro").readText()
        assertTrue(proguard.contains("com.chuledigita.mobile.data.remote.model.**"))
        assertTrue(proguard.contains("com.chuledigita.mobile.domain.model.**"))
        assertTrue(proguard.contains("com.chuledigita.mobile.data.remote.ApiService"))
        assertTrue(proguard.contains("io.socket.**"))
    }
}
