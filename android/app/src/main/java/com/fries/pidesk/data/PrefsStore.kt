package com.fries.pidesk.data

import android.content.Context
import android.os.Build
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.util.UUID

class PrefsStore(context: Context) {
    private val sp = context.getSharedPreferences("fries_pidesk_prefs", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    fun loadProfiles(): List<ServerProfile> {
        val raw = sp.getString(KEY_PROFILES, null)
        if (raw.isNullOrBlank()) {
            return listOf(
                ServerProfile(
                    id = "default-lan",
                    name = "局域网主机",
                    baseUrl = "http://192.168.1.100:7788",
                    token = "",
                ),
            )
        }
        return runCatching { json.decodeFromString<List<ServerProfile>>(raw) }
            .getOrDefault(emptyList())
    }

    fun saveProfiles(profiles: List<ServerProfile>) {
        sp.edit().putString(KEY_PROFILES, json.encodeToString(profiles)).apply()
    }

    fun loadActiveProfileId(): String? = sp.getString(KEY_ACTIVE_PROFILE, null)

    fun saveActiveProfileId(id: String) {
        sp.edit().putString(KEY_ACTIVE_PROFILE, id).apply()
    }

    fun upsertProfile(profile: ServerProfile): List<ServerProfile> {
        val list = loadProfiles().toMutableList()
        val idx = list.indexOfFirst { it.id == profile.id }
        val clean = profile.copy(
            id = profile.id.ifBlank { UUID.randomUUID().toString() },
            baseUrl = profile.baseUrl.trim().trimEnd('/'),
        )
        if (idx >= 0) list[idx] = clean else list.add(0, clean)
        saveProfiles(list)
        saveActiveProfileId(clean.id)
        return list
    }

    fun deleteProfile(id: String): List<ServerProfile> {
        val list = loadProfiles().filterNot { it.id == id }
        saveProfiles(list)
        if (loadActiveProfileId() == id) {
            list.firstOrNull()?.let { saveActiveProfileId(it.id) }
        }
        return list
    }

    fun loadPrefs(): AppPrefs {
        val raw = sp.getString(KEY_APP_PREFS, null)
        val parsed = if (raw.isNullOrBlank()) {
            AppPrefs()
        } else {
            runCatching { json.decodeFromString<AppPrefs>(raw) }.getOrDefault(AppPrefs())
        }
        return if (parsed.deviceName.isBlank()) {
            parsed.copy(deviceName = "${Build.MODEL} · Fries")
        } else {
            parsed
        }
    }

    fun savePrefs(prefs: AppPrefs) {
        sp.edit().putString(KEY_APP_PREFS, json.encodeToString(prefs)).apply()
    }

    companion object {
        private const val KEY_PROFILES = "server_profiles_v1"
        private const val KEY_ACTIVE_PROFILE = "active_profile_id_v1"
        private const val KEY_APP_PREFS = "app_prefs_v1"
    }
}
