package app.chaff.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.chaff.android.ChaffApp
import app.chaff.engine.Progress

@Composable
fun StatsScreen(modifier: Modifier) {
    val engine = ChaffApp.engine
    val s by engine.state.collectAsStateWithLifecycle()
    val today = engine.today()
    var allLog by rememberSaveable { mutableStateOf(false) }
    val topTrackers = s.stats.trackerDomains.entries.sortedByDescending { it.value }.take(12)
    val categories = s.stats.trackerCategories.entries.sortedByDescending { it.value }

    LazyColumn(modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Text("Activity", fontSize = 24.sp, fontWeight = FontWeight.Bold) }
        item {
            Section("All time") {
                StatRow(
                    s.stats.sessions.toString() to "sessions",
                    s.stats.pages.toString() to "pages",
                    s.stats.trackers.toString() to "tracker contacts",
                )
                val streak = Progress.streak(s.stats.activityDates, today)
                Hint("Streak: ${if (streak == 0) "none yet" else plural(streak, "day")}. A tracker contact is one tracker domain that one page actually reached.")
            }
        }
        item { NetworkReachSection(s.reach, always = false) }
        item {
            Section("By persona") {
                engine.catalog.personas.filter { s.persona(it.id).runs > 0 || s.persona(it.id).pages > 0 }.ifEmpty {
                    Hint("Nothing yet. Run a session from Home or Personas."); emptyList()
                }.forEach { p ->
                    val d = s.persona(p.id)
                    Row {
                        Text("${p.emoji} ${p.name}", modifier = Modifier.weight(1f), fontSize = 14.sp)
                        Text("${plural(d.runs, "run")} · ${d.pages} pg · ${d.trackers} tr", fontSize = 13.sp, color = Muted)
                    }
                }
            }
        }
        item {
            Section("Trackers fed most") {
                if (topTrackers.isEmpty()) Hint("No trackers seen yet.")
                topTrackers.forEach { (domain, n) ->
                    val hit = engine.trackers.classify("https://$domain")
                    val cat = hit?.category?.let { engine.trackers.categories[it]?.label } ?: ""
                    Row {
                        Column(Modifier.weight(1f)) {
                            Text(domain, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(listOfNotNull(hit?.company, cat.ifBlank { null }).joinToString(" · "), fontSize = 12.sp, color = Muted)
                        }
                        Text(plural(n, "page"), fontSize = 13.sp, color = Accent)
                    }
                }
            }
        }
        if (categories.isNotEmpty()) item {
            Section("What kind of trackers") {
                categories.forEach { (id, n) ->
                    val c = engine.trackers.categories[id]
                    Column {
                        Row {
                            Text(c?.label ?: id, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                            Text(n.toString(), color = Accent, fontSize = 13.sp)
                        }
                        c?.description?.let { Hint(it) }
                    }
                }
            }
        }
        item {
            Row {
                Text("Log", fontWeight = FontWeight.SemiBold, fontSize = 16.sp, modifier = Modifier.weight(1f).padding(top = 12.dp))
                if (s.log.size > 30) TextButton(onClick = { allLog = !allLog }) { Text(if (allLog) "Show less" else "Show all ${s.log.size}") }
            }
        }
        val log = s.log.asReversed().let { if (allLog) it else it.take(30) }
        items(log) {
            Row {
                Text(timeOf(it.at), fontSize = 12.sp, color = Muted, modifier = Modifier.width(64.dp))
                Text(it.text, fontSize = 12.sp)
            }
        }
    }
}
