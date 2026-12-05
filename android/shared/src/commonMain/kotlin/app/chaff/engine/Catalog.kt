package app.chaff.engine

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Serializable
data class Persona(
    val id: String,
    val name: String,
    val emoji: String = "",
    val blurb: String = "",
    /** The persona's public pages ("urls" in the shared catalogue). */
    @SerialName("urls") val sites: List<String> = emptyList(),
    val searches: List<String> = emptyList(),
    /** Health, pregnancy, money and similar themes: never on by default. */
    val sensitive: Boolean = false,
    /** On after a fresh install. */
    val defaultOn: Boolean = false,
)

@Serializable
private data class PersonaFile(val version: Int = 1, val personas: List<Persona>)

/**
 * The built-in persona roster: personas.json, a copy of the repository's shared/personas.json
 * (schema version 3; the desktop-only "icon" field is ignored). Shipped lists are read-only.
 */
class Catalog(val personas: List<Persona>) {
    private val byId = personas.associateBy { it.id }
    operator fun get(id: String): Persona? = byId[id]

    companion object {
        private val json = Json { ignoreUnknownKeys = true }
        fun parse(text: String): Catalog = Catalog(json.decodeFromString(PersonaFile.serializer(), text).personas)
    }
}

data class TrackerHit(val domain: String, val company: String, val category: String)
data class TrackerCategory(val id: String, val label: String, val description: String)

/**
 * Classifies request URLs against trackers.json. A key is either a host suffix ("doubleclick.net"
 * matches "stats.g.doubleclick.net") or a host + path prefix ("facebook.com/tr").
 */
class TrackerList(
    private val hostRules: Map<String, Pair<String, String>>,
    private val pathRules: List<Triple<String, String, Pair<String, String>>>,
    val categories: Map<String, TrackerCategory>,
) {
    val size: Int get() = hostRules.size + pathRules.size

    fun classify(url: String): TrackerHit? {
        val u = Urls.parse(url) ?: return null
        val host = u.host
        for ((h, p, info) in pathRules) {
            if (Urls.hostMatches(host, h) && u.path.startsWith(p)) return TrackerHit(h + p, info.first, info.second)
        }
        val parts = host.split('.')
        for (i in 0 until parts.size - 1) {
            val suffix = parts.subList(i, parts.size).joinToString(".")
            hostRules[suffix]?.let { return TrackerHit(suffix, it.first, it.second) }
        }
        return null
    }

    /** True when [host] belongs to a listed tracker domain (path rules ignored). */
    fun isTrackerHost(host: String): Boolean = classify("https://$host/") != null

    companion object {
        fun parse(text: String): TrackerList {
            val root = Json.parseToJsonElement(text).jsonObject
            val cats = (root["categories"] as? JsonObject).orEmpty().mapValues { (id, v) ->
                val o = v.jsonObject
                TrackerCategory(id, o["label"]?.jsonPrimitive?.content ?: id, o["description"]?.jsonPrimitive?.content ?: "")
            }
            val hosts = HashMap<String, Pair<String, String>>()
            val paths = ArrayList<Triple<String, String, Pair<String, String>>>()
            for ((key, v) in (root["domains"] as? JsonObject).orEmpty()) {
                val arr = v as? JsonArray ?: continue
                val info = arr[0].jsonPrimitive.content to arr[1].jsonPrimitive.content
                val k = key.lowercase()
                val slash = k.indexOf('/')
                if (slash < 0) hosts[k] = info else paths.add(Triple(k.substring(0, slash), k.substring(slash), info))
            }
            return TrackerList(hosts, paths, cats)
        }
    }
}

private fun JsonObject?.orEmpty(): Map<String, kotlinx.serialization.json.JsonElement> = this ?: emptyMap()

@Suppress("unused")
private fun JsonArray.strings(): List<String> = jsonArray.map { it.jsonPrimitive.content }
