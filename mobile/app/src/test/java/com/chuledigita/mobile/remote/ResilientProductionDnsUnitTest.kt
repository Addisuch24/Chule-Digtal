package com.chuledigita.mobile.remote

import com.chuledigita.mobile.data.remote.ResilientProductionDns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.UnknownHostException

class ResilientProductionDnsUnitTest {

    @Test
    fun systemDnsSuccessSkipsDohFallback() {
        val systemAddr = InetAddress.getByAddress(byteArrayOf(64, 29, 17, 3))
        var dohCalled = false

        val resolver = ResilientProductionDns(
            systemLookup = { listOf(systemAddr) },
            dohLookup = {
                dohCalled = true
                null
            }
        )

        val result = resolver.lookup("chule-digita-backend.vercel.app")
        assertEquals(listOf(systemAddr), result)
        assertTrue("DoH should not be called when system DNS succeeds", !dohCalled)
    }

    @Test
    fun fallsBackToDohAndNegativeCachesBrokenHotspotDnsWithinTtl() {
        val dohAddr = InetAddress.getByAddress(byteArrayOf(216.toByte(), 198.toByte(), 79, 67))
        var systemCalls = 0
        var dohCalls = 0
        var nowMs = 1_000L

        val resolver = ResilientProductionDns(
            systemLookup = {
                systemCalls += 1
                throw UnknownHostException("Unable to resolve host \"chule-digita-backend.vercel.app\": No address associated with hostname")
            },
            dohLookup = {
                dohCalls += 1
                ResilientProductionDns.DohLookupResult(
                    addresses = listOf(dohAddr),
                    ttlSeconds = 60L
                )
            },
            clockMs = { nowMs }
        )

        val first = resolver.lookup("chule-digita-backend.vercel.app")
        assertEquals(listOf(dohAddr), first)
        assertEquals(1, systemCalls)
        assertEquals(1, dohCalls)

        // Within negative-cache + DoH TTL window: skips broken system DNS AND skips DoH
        nowMs = 30_000L
        val second = resolver.lookup("chule-digita-backend.vercel.app")
        assertEquals(listOf(dohAddr), second)
        assertEquals(1, systemCalls)
        assertEquals(1, dohCalls)

        // Refreshes cleanly after TTL expiry
        nowMs = 62_000L
        val third = resolver.lookup("chule-digita-backend.vercel.app")
        assertEquals(listOf(dohAddr), third)
        assertEquals(2, systemCalls)
        assertEquals(2, dohCalls)
    }

    @Test
    fun rejectsPrivateOrLoopbackAddressesFromDohAndNeverQueriesDohForPrivateHosts() {
        var dohCalled = false
        val resolverForLocal = ResilientProductionDns(
            systemLookup = { throw UnknownHostException("nxdomain") },
            dohLookup = {
                dohCalled = true
                null
            }
        )

        val localResult = runCatching { resolverForLocal.lookup("192.168.188.3") }
        assertTrue(localResult.isFailure)
        assertTrue(!dohCalled)

        val localhostResult = runCatching { resolverForLocal.lookup("localhost") }
        assertTrue(localhostResult.isFailure)
        assertTrue(!dohCalled)

        val resolverReturningPrivate = ResilientProductionDns(
            systemLookup = { throw UnknownHostException("nxdomain") },
            dohLookup = {
                ResilientProductionDns.DohLookupResult(
                    addresses = listOf(
                        InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)),
                        InetAddress.getByAddress(byteArrayOf(10, 0, 2, 2)),
                        InetAddress.getByAddress(byteArrayOf(192.toByte(), 168.toByte(), 188.toByte(), 3)),
                        InetAddress.getByAddress(byteArrayOf(172.toByte(), 16, 0, 1))
                    ),
                    ttlSeconds = 60L
                )
            }
        )
        val filteredOut = runCatching { resolverReturningPrivate.lookup("chule-digita-backend.vercel.app") }
        assertTrue("Private/loopback DoH addresses must be rejected", filteredOut.isFailure)
    }

    @Test
    fun parsesValidDohJsonAndFiltersNonPublicOrNonARecords() {
        val json = """
            {
              "Status": 0,
              "Answer": [
                {"name": "chule-digita-backend.vercel.app.", "type": 5, "TTL": 120, "data": "cname.vercel-dns.com."},
                {"name": "chule-digita-backend.vercel.app.", "type": 1, "TTL": 300, "data": "127.0.0.1"},
                {"name": "chule-digita-backend.vercel.app.", "type": 1, "TTL": 273, "data": "64.29.17.67"},
                {"name": "chule-digita-backend.vercel.app.", "type": 1, "TTL": 273, "data": "216.198.79.67"}
              ]
            }
        """.trimIndent()

        val parsed = ResilientProductionDns.parseDohAnswersJson(json, "chule-digita-backend.vercel.app")
        assertNotNull(parsed)
        assertEquals(listOf("64.29.17.67", "216.198.79.67"), parsed!!.addresses.map { it.hostAddress })
        assertTrue(parsed.addresses.all { it.hostName == "chule-digita-backend.vercel.app" })
        assertEquals(273L, parsed.ttlSeconds)

        val nxdomain = ResilientProductionDns.parseDohAnswersJson("""{"Status": 3, "Answer": []}""")
        assertNull(nxdomain)
    }
}
