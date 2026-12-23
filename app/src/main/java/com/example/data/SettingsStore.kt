package com.example.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private val Context.handsDataStore: DataStore<Preferences> by preferencesDataStore(name = "handsmobile_prefs")

class SettingsStore(private val context: Context) {
    private object Keys {
        val BACKEND_URL = stringPreferencesKey("backend_url")
        val GITHUB_REPO = stringPreferencesKey("github_repo")
        val AUTO_CHECK_UPDATES = booleanPreferencesKey("auto_check_updates")
        val AUTO_CLOUD_SYNC = booleanPreferencesKey("auto_cloud_sync")
        val AUTONOMY_MODE = stringPreferencesKey("autonomy_mode")
        val REASONING_MODE = stringPreferencesKey("reasoning_mode")
        val AI_PROVIDER = stringPreferencesKey("ai_provider")
        val CLOUDFLARE_ACCOUNT_ID = stringPreferencesKey("cloudflare_account_id")
        val CLOUDFLARE_API_KEY_ENC = stringPreferencesKey("cloudflare_api_key_enc")
        val CLOUDFLARE_MODEL = stringPreferencesKey("cloudflare_model")
        val SYNC_MANIFESTS_JSON = stringPreferencesKey("sync_manifests_json")
    }

    val settingsFlow: Flow<AppSettings> = context.handsDataStore.data.map { prefs ->
        AppSettings(
            backendUrl = prefs[Keys.BACKEND_URL].orEmpty(),
            githubRepo = prefs[Keys.GITHUB_REPO] ?: "alexa-like/HandsMobile",
            autoCheckUpdates = prefs[Keys.AUTO_CHECK_UPDATES] ?: false,
            autoCloudSync = prefs[Keys.AUTO_CLOUD_SYNC] ?: true,
            autonomyMode = AutonomyMode.fromKey(prefs[Keys.AUTONOMY_MODE]),
            reasoningMode = ReasoningMode.fromKey(prefs[Keys.REASONING_MODE]),
            aiProvider = AiProvider.fromKey(prefs[Keys.AI_PROVIDER]),
            cloudflareAccountId = prefs[Keys.CLOUDFLARE_ACCOUNT_ID].orEmpty(),
            cloudflareApiKey = decryptSecret(prefs[Keys.CLOUDFLARE_API_KEY_ENC].orEmpty()),
            cloudflareModel = prefs[Keys.CLOUDFLARE_MODEL]?.takeIf { it.isNotBlank() } ?: DEFAULT_CLOUDFLARE_MODEL,
        )
    }

    suspend fun saveSettings(settings: AppSettings) {
        val trimmedKey = settings.cloudflareApiKey.trim()
        val encryptedKey = if (trimmedKey.isEmpty()) "" else encryptSecret(trimmedKey)
        context.handsDataStore.edit { prefs ->
            prefs[Keys.BACKEND_URL] = settings.backendUrl.trim().trimEnd('/')
            prefs[Keys.GITHUB_REPO] = settings.githubRepo.trim().ifEmpty { "alexa-like/HandsMobile" }
            prefs[Keys.AUTO_CHECK_UPDATES] = settings.autoCheckUpdates
            prefs[Keys.AUTO_CLOUD_SYNC] = settings.autoCloudSync
            prefs[Keys.AUTONOMY_MODE] = settings.autonomyMode.key
            prefs[Keys.REASONING_MODE] = settings.reasoningMode.key
            prefs[Keys.AI_PROVIDER] = settings.aiProvider.key
            prefs[Keys.CLOUDFLARE_ACCOUNT_ID] = settings.cloudflareAccountId.trim()
            if (encryptedKey.isEmpty()) {
                prefs.remove(Keys.CLOUDFLARE_API_KEY_ENC)
            } else {
                prefs[Keys.CLOUDFLARE_API_KEY_ENC] = encryptedKey
            }
            prefs[Keys.CLOUDFLARE_MODEL] = settings.cloudflareModel.trim().ifEmpty { DEFAULT_CLOUDFLARE_MODEL }
        }
    }

    suspend fun clearCloudflareApiKey() {
        context.handsDataStore.edit { prefs ->
            prefs.remove(Keys.CLOUDFLARE_API_KEY_ENC)
        }
    }

    suspend fun loadSyncManifest(projectId: String): Map<String, String> {
        val raw = context.handsDataStore.data.first()[Keys.SYNC_MANIFESTS_JSON].orEmpty()
        if (raw.isBlank()) return emptyMap()
        return try {
            val root = JSONObject(raw)
            val obj = root.optJSONObject(projectId) ?: return emptyMap()
            val map = mutableMapOf<String, String>()
            obj.keys().forEach { key ->
                map[key] = obj.optString(key, "")
            }
            map
        } catch (_: Exception) {
            emptyMap()
        }
    }

    suspend fun saveSyncManifest(projectId: String, manifest: Map<String, String>) {
        context.handsDataStore.edit { prefs ->
            val root = try {
                JSONObject(prefs[Keys.SYNC_MANIFESTS_JSON].orEmpty().ifBlank { "{}" })
            } catch (_: Exception) {
                JSONObject()
            }
            val projObj = JSONObject()
            manifest.forEach { (k, v) -> projObj.put(k, v) }
            root.put(projectId, projObj)
            prefs[Keys.SYNC_MANIFESTS_JSON] = root.toString()
        }
    }

    private fun getOrCreateSecretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(API_KEY_ALIAS, null)
        if (existing is SecretKey) return existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            API_KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun encryptSecret(plainText: String): String = try {
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey())
        val iv = cipher.iv
        val cipherText = cipher.doFinal(plainText.toByteArray(Charsets.UTF_8))
        val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
        val ctB64 = Base64.encodeToString(cipherText, Base64.NO_WRAP)
        "$ivB64:$ctB64"
    } catch (_: Exception) {
        ""
    }

    private fun decryptSecret(encoded: String): String {
        if (encoded.isBlank() || ':' !in encoded) return ""
        return try {
            val parts = encoded.split(':', limit = 2)
            if (parts.size != 2) return ""
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val cipherText = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateSecretKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(cipherText), Charsets.UTF_8)
        } catch (_: Exception) {
            ""
        }
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val API_KEY_ALIAS = "handsmobile_ai_api_key_v1"
        private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
