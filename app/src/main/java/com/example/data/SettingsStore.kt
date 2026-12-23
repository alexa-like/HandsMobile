package com.example.data

import android.content.Context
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

private val Context.handsDataStore: DataStore<Preferences> by preferencesDataStore(name = "handsmobile_prefs")

class SettingsStore(private val context: Context) {
    private object Keys {
        val BACKEND_URL = stringPreferencesKey("backend_url")
        val GITHUB_REPO = stringPreferencesKey("github_repo")
        val AUTO_CHECK_UPDATES = booleanPreferencesKey("auto_check_updates")
        val AUTO_CLOUD_SYNC = booleanPreferencesKey("auto_cloud_sync")
        val AUTONOMY_MODE = stringPreferencesKey("autonomy_mode")
        val REASONING_MODE = stringPreferencesKey("reasoning_mode")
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
        )
    }

    suspend fun saveSettings(settings: AppSettings) {
        context.handsDataStore.edit { prefs ->
            prefs[Keys.BACKEND_URL] = settings.backendUrl.trim().trimEnd('/')
            prefs[Keys.GITHUB_REPO] = settings.githubRepo.trim().ifEmpty { "alexa-like/HandsMobile" }
            prefs[Keys.AUTO_CHECK_UPDATES] = settings.autoCheckUpdates
            prefs[Keys.AUTO_CLOUD_SYNC] = settings.autoCloudSync
            prefs[Keys.AUTONOMY_MODE] = settings.autonomyMode.key
            prefs[Keys.REASONING_MODE] = settings.reasoningMode.key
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
}
