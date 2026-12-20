package com.chuledigita.mobile.data.repository

import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import javax.net.ssl.SSLException

/**
 * Maps authentication HTTP status codes and network exceptions into concise,
 * user-safe messages without exposing internal hostnames, IPs, or stack traces.
 */
object LoginErrorMapper {
    const val INVALID_CREDENTIALS_MESSAGE = "Invalid username or password"
    const val ACCOUNT_SUSPENDED_DEFAULT = "Your account is suspended. Please contact the Super Admin."
    const val RATE_LIMITED_DEFAULT = "Too many login attempts. Please wait and try again."
    const val NO_INTERNET_DNS_MESSAGE = "Unable to connect. Check your internet connection."
    const val CONNECTION_FAILED_MESSAGE = "Unable to connect. Please check your internet connection and try again."
    const val TIMEOUT_MESSAGE = "Connection timed out. Please try again."
    const val TLS_ERROR_MESSAGE = "Secure connection failed. Please try again later."
    const val SERVICE_UNAVAILABLE_MESSAGE = "Service temporarily unavailable."

    fun mapHttpError(statusCode: Int, serverMessage: String?): String {
        val cleanServerMessage = serverMessage?.trim()?.takeIf { it.isNotEmpty() }
        return when (statusCode) {
            401 -> INVALID_CREDENTIALS_MESSAGE
            403 -> cleanServerMessage ?: ACCOUNT_SUSPENDED_DEFAULT
            429 -> cleanServerMessage ?: RATE_LIMITED_DEFAULT
            in 500..599 -> SERVICE_UNAVAILABLE_MESSAGE
            else -> cleanServerMessage ?: "Authentication failed (HTTP $statusCode)"
        }
    }

    fun mapThrowable(throwable: Throwable): String {
        var current: Throwable? = throwable
        var depth = 0
        while (current != null && depth < 12) {
            when (current) {
                is UnknownHostException -> return NO_INTERNET_DNS_MESSAGE
                is SocketTimeoutException -> return TIMEOUT_MESSAGE
                is SSLException, is CertificateException -> return TLS_ERROR_MESSAGE
            }
            current = current.cause
            depth++
        }

        if (throwable is IOException) {
            return CONNECTION_FAILED_MESSAGE
        }

        return SERVICE_UNAVAILABLE_MESSAGE
    }
}
