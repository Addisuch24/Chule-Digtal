package com.chuledigita.mobile.data.remote

import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Handshake
import okhttp3.Protocol
import okhttp3.Response
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.ceil
import kotlin.math.roundToLong

/**
 * Lightweight, credential-safe monotonic performance tracker for authentication flows.
 * Measures button click, request start, DNS resolution, TCP/TLS connection, backend response,
 * token persistence, dashboard navigation, and end-to-end login latency.
 */
object LoginPerformanceTracker {

    data class LoginMetricsSnapshot(
        val buttonClickNs: Long = 0L,
        val requestStartMs: Long = 0L,
        val dnsMs: Long = 0L,
        val connectTlsMs: Long = 0L,
        val connectionReused: Boolean = false,
        val backendMs: Long = 0L,
        val tokenPersistMs: Long = 0L,
        val dashboardNavMs: Long = 0L,
        val totalMs: Long = 0L,
        val httpStatus: Int? = null,
        val succeeded: Boolean = false
    )

    data class LatencyPercentiles(
        val count: Int,
        val minMs: Long,
        val medianMs: Long,
        val p95Ms: Long,
        val maxMs: Long
    )

    @Volatile
    private var activeButtonClickNs: Long = 0L

    private val lastSnapshotRef = AtomicReference<LoginMetricsSnapshot?>(null)
    private val inFlightCalls = ConcurrentHashMap<Call, MutableCallTiming>()

    private data class MutableCallTiming(
        val callStartNs: Long = System.nanoTime(),
        var dnsStartNs: Long = 0L,
        var dnsDurationNs: Long = 0L,
        var connectStartNs: Long = 0L,
        var connectDurationNs: Long = 0L,
        var connectionAcquiredFromPool: Boolean = false,
        var responseStartNs: Long = 0L,
        var responseEndNs: Long = 0L,
        var statusCode: Int? = null
    )

    val eventListenerFactory: EventListener.Factory = EventListener.Factory { call ->
        val path = call.request().url.encodedPath
        if (!path.endsWith("/auth/login")) {
            EventListener.NONE
        } else {
            val timing = MutableCallTiming()
            inFlightCalls[call] = timing
            LoginOkHttpEventListener(timing)
        }
    }

    private class LoginOkHttpEventListener(
        private val timing: MutableCallTiming
    ) : EventListener() {
        override fun dnsStart(call: Call, domainName: String) {
            timing.dnsStartNs = System.nanoTime()
        }

        override fun dnsEnd(call: Call, domainName: String, inetAddressList: List<InetAddress>) {
            if (timing.dnsStartNs > 0L) {
                timing.dnsDurationNs += (System.nanoTime() - timing.dnsStartNs).coerceAtLeast(0L)
            }
        }

        override fun connectStart(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy) {
            timing.connectStartNs = System.nanoTime()
        }

        override fun secureConnectStart(call: Call) {
            if (timing.connectStartNs == 0L) {
                timing.connectStartNs = System.nanoTime()
            }
        }

        override fun secureConnectEnd(call: Call, handshake: Handshake?) {
            // connectEnd handles full TCP+TLS duration
        }

        override fun connectEnd(
            call: Call,
            inetSocketAddress: InetSocketAddress,
            proxy: Proxy,
            protocol: Protocol?
        ) {
            if (timing.connectStartNs > 0L) {
                timing.connectDurationNs += (System.nanoTime() - timing.connectStartNs).coerceAtLeast(0L)
            }
        }

        override fun connectionAcquired(call: Call, connection: okhttp3.Connection) {
            if (timing.connectStartNs == 0L && timing.dnsStartNs == 0L) {
                timing.connectionAcquiredFromPool = true
            }
        }

        override fun responseHeadersStart(call: Call) {
            timing.responseStartNs = System.nanoTime()
        }

        override fun responseHeadersEnd(call: Call, response: Response) {
            timing.statusCode = response.code
        }

        override fun responseBodyEnd(call: Call, byteCount: Long) {
            timing.responseEndNs = System.nanoTime()
        }

        override fun callEnd(call: Call) {
            recordCallCompletion(call, succeeded = true)
        }

        override fun callFailed(call: Call, ioe: IOException) {
            recordCallCompletion(call, succeeded = false)
        }
    }

    private fun recordCallCompletion(call: Call, succeeded: Boolean) {
        val timing = inFlightCalls.remove(call) ?: return
        val endNs = if (timing.responseEndNs > 0L) timing.responseEndNs else System.nanoTime()
        val clickNs = activeButtonClickNs
        val reqStartMs = if (clickNs in 1L until timing.callStartNs) {
            nsToMs(timing.callStartNs - clickNs)
        } else {
            0L
        }
        val current = lastSnapshotRef.get() ?: LoginMetricsSnapshot(buttonClickNs = clickNs)
        lastSnapshotRef.set(
            current.copy(
                buttonClickNs = clickNs,
                requestStartMs = reqStartMs,
                dnsMs = nsToMs(timing.dnsDurationNs),
                connectTlsMs = nsToMs(timing.connectDurationNs),
                connectionReused = timing.connectionAcquiredFromPool || timing.connectDurationNs == 0L,
                backendMs = nsToMs(endNs - timing.callStartNs),
                httpStatus = timing.statusCode,
                succeeded = succeeded
            )
        )
    }

    fun markButtonClick(nowNs: Long = System.nanoTime()) {
        activeButtonClickNs = nowNs
        lastSnapshotRef.set(LoginMetricsSnapshot(buttonClickNs = nowNs))
    }

    fun markTokenPersist(durationNs: Long, succeeded: Boolean) {
        val current = lastSnapshotRef.get() ?: LoginMetricsSnapshot(buttonClickNs = activeButtonClickNs)
        lastSnapshotRef.set(
            current.copy(
                tokenPersistMs = nsToMs(durationNs),
                succeeded = succeeded
            )
        )
    }

    fun markDashboardNavigated(nowNs: Long = System.nanoTime()) {
        val current = lastSnapshotRef.get() ?: return
        val clickNs = activeButtonClickNs
        val totalMs = if (clickNs in 1L..nowNs) nsToMs(nowNs - clickNs) else current.totalMs
        val navDeltaMs = (totalMs - current.requestStartMs - current.backendMs - current.tokenPersistMs)
            .coerceAtLeast(0L)
        lastSnapshotRef.set(
            current.copy(
                dashboardNavMs = navDeltaMs,
                totalMs = totalMs,
                succeeded = true
            )
        )
    }

    fun lastSnapshot(): LoginMetricsSnapshot? = lastSnapshotRef.get()

    fun resetForTesting() {
        activeButtonClickNs = 0L
        lastSnapshotRef.set(null)
        inFlightCalls.clear()
    }

    fun calculateStats(samplesMs: List<Long>): LatencyPercentiles {
        require(samplesMs.isNotEmpty()) { "Latency sample list must not be empty." }
        val sorted = samplesMs.sorted()
        val count = sorted.size
        val median = if (count % 2 == 1) {
            sorted[count / 2]
        } else {
            ((sorted[count / 2 - 1] + sorted[count / 2]) / 2.0).roundToLong()
        }
        val p95Index = (ceil(0.95 * count).toInt() - 1).coerceIn(0, count - 1)
        return LatencyPercentiles(
            count = count,
            minMs = sorted.first(),
            medianMs = median,
            p95Ms = sorted[p95Index],
            maxMs = sorted.last()
        )
    }

    private fun nsToMs(ns: Long): Long = (ns.coerceAtLeast(0L) / 1_000_000L)
}
