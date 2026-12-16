package com.chuledigita.mobile.auth

import com.chuledigita.mobile.data.repository.AuthRepositoryImpl
import com.chuledigita.mobile.domain.model.UserSession
import com.chuledigita.mobile.domain.repository.SessionRepository
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Local test-only fixture helper for Android JVM integration tests.
 *
 * Provisions a dedicated test-only NORMAL_MEMBER account through the real
 * invitation validation + registration + login endpoints against localhost,
 * using a local-only test invitation fixture script. Never touches production
 * and never promotes any account.
 */
object IntegrationAuthHelper {

    data class ProvisionedAccount(
        val username: String,
        val email: String,
        val password: String,
        val fullName: String,
        val session: UserSession? = null
    )

    private val classAccountCache = ConcurrentHashMap<String, ProvisionedAccount>()
    private val cleanupUsernames = ConcurrentHashMap.newKeySet<String>()

    init {
        Runtime.getRuntime().addShutdownHook(Thread {
            for (username in cleanupUsernames) {
                runCatching { cleanupTestUser(username) }
            }
        })
    }

    private fun assertLocalUrl(baseUrl: String) {
        val lower = baseUrl.lowercase()
        val isLocal = lower.startsWith("http://127.0.0.1:") ||
            lower.startsWith("http://localhost:") ||
            lower.startsWith("http://10.0.2.2:")
        if (!isLocal) {
            throw SecurityException("Refusing to run test-only invitation fixture against non-local URL: $baseUrl")
        }
    }

    private fun resolveFixtureScript(): File {
        val candidates = listOf(
            File("backend/scripts/test-invitation-fixture.js"),
            File("../backend/scripts/test-invitation-fixture.js"),
            File("../../backend/scripts/test-invitation-fixture.js")
        )
        return candidates.firstOrNull { it.exists() && it.isFile }
            ?: throw IllegalStateException("Could not locate backend/scripts/test-invitation-fixture.js from ${File("").absolutePath}")
    }

    private fun resolveNodeBinary(): String {
        val nvmDefault = File(System.getProperty("user.home"), ".nvm/versions/node")
        if (nvmDefault.exists() && nvmDefault.isDirectory) {
            val found = nvmDefault.listFiles()
                ?.sortedDescending()
                ?.map { File(it, "bin/node") }
                ?.firstOrNull { it.exists() && it.canExecute() }
            if (found != null) return found.absolutePath
        }
        return "node"
    }

    fun createLocalTestInvitationUrl(baseUrl: String, email: String): String {
        assertLocalUrl(baseUrl)
        val script = resolveFixtureScript()
        val node = resolveNodeBinary()
        val process = ProcessBuilder(
            node,
            script.absolutePath,
            "--create-invite",
            "--email",
            email
        )
            .redirectErrorStream(false)
            .start()

        val stdout = process.inputStream.bufferedReader().readText().trim()
        val stderr = process.errorStream.bufferedReader().readText().trim()
        val finished = process.waitFor(15, TimeUnit.SECONDS)
        if (!finished || process.exitValue() != 0) {
            throw IllegalStateException("Failed to create local test invitation (exit=${if (finished) process.exitValue() else "timeout"}): $stderr")
        }

        val lastLine = stdout.lineSequence().lastOrNull { it.trim().startsWith("{") }
            ?: throw IllegalStateException("Unexpected fixture output")
        val json = JSONObject(lastLine)
        return json.getString("invitationUrl")
    }

    fun cleanupTestUser(username: String) {
        val script = resolveFixtureScript()
        val node = resolveNodeBinary()
        val process = ProcessBuilder(
            node,
            script.absolutePath,
            "--cleanup",
            "--username",
            username
        )
            .redirectErrorStream(true)
            .start()
        process.waitFor(15, TimeUnit.SECONDS)
    }

    /**
     * Provisions (once per cacheKey / test class) a dedicated NORMAL_MEMBER account
     * via the real invitation validation -> registration -> login flow, or logs in
     * again if the class account was already provisioned.
     */
    suspend fun authenticateTestUser(
        baseUrl: String,
        targetAuthRepo: AuthRepositoryImpl,
        fullName: String,
        phone: String?,
        email: String,
        username: String,
        password: String,
        cacheKey: String? = null,
        targetSessionRepo: SessionRepository? = null
    ): Result<UserSession> {
        assertLocalUrl(baseUrl)

        if (cacheKey != null) {
            val cached = classAccountCache[cacheKey]
            if (cached != null) {
                if (cached.session != null && targetSessionRepo != null) {
                    targetSessionRepo.saveSession(cached.session)
                    return Result.success(cached.session)
                }
                val relogin = targetAuthRepo.login(cached.username, cached.password)
                if (relogin.isSuccess) {
                    return relogin
                }
            }
        }

        val ephemeralPassword = "Test_${UUID.randomUUID()}!"
        val inviteUrl = createLocalTestInvitationUrl(baseUrl, email)

        val validateRes = targetAuthRepo.validateInvitation(inviteUrl)
        if (validateRes.isFailure) {
            return Result.failure(validateRes.exceptionOrNull() ?: Exception("Invitation validation failed"))
        }

        val regRes = targetAuthRepo.register(
            invitationLink = inviteUrl,
            fullName = fullName,
            phone = phone,
            email = email,
            username = username,
            password = ephemeralPassword
        )
        if (regRes.isFailure) {
            return Result.failure(regRes.exceptionOrNull() ?: Exception("Invited registration failed"))
        }

        cleanupUsernames.add(username)
        val loginRes = targetAuthRepo.login(username, ephemeralPassword)
        if (loginRes.isSuccess && cacheKey != null) {
            classAccountCache[cacheKey] = ProvisionedAccount(
                username = username,
                email = email,
                password = ephemeralPassword,
                fullName = fullName,
                session = loginRes.getOrNull()
            )
        }
        return loginRes
    }
}
