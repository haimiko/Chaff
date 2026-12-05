package app.chaff.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.chaff.android.ChaffApp
import app.chaff.android.NoiseService
import app.chaff.engine.Ledger
import app.chaff.engine.Progress
import app.chaff.engine.RunKind

@Composable
fun HomeScreen(modifier: Modifier, onWatch: () -> Unit, onPersonas: () -> Unit) {
    val ctx = LocalContext.current
    val engine = ChaffApp.engine
    val s by engine.state.collectAsStateWithLifecycle()
    val live by engine.live.collectAsStateWithLifecycle()
    val status by ChaffApp.instance.schedulerStatus.collectAsStateWithLifecycle()
    val today = engine.today()
    val points = Progress.points(s)
    val rank = Progress.rank(points)
    val streak = Progress.streak(s.stats.activityDates, today)
    val day = s.stats.today.on(today)

    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Chaff", fontSize = 28.sp, fontWeight = FontWeight.Black, color = Ink)
                Hint("Browsing noise, so trackers profile someone who isn't you.")
            }
            Column(horizontalAlignment = Alignment.End) {
                Text("$points pts", color = Accent, fontWeight = FontWeight.Bold)
                Text(if (streak > 0) "${plural(streak, "day")} streak" else "no streak yet", color = Muted, fontSize = 12.sp)
            }
        }
        Section(null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(rank.current.title, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                Text(rank.next?.let { "${it.threshold - points} pts to ${it.title}" } ?: "Top rank", color = Muted, fontSize = 12.sp)
            }
            LinearProgressIndicator(progress = { rank.progressPercent / 100f }, modifier = Modifier.fillMaxWidth(), color = if (rank.next == null) Good else Accent, trackColor = Surface2)
        }

        Section("Now") {
            if (live.running) {
                val p = live.personaId?.let { engine.catalog[it] }
                val what = if (live.kind == RunKind.SCRAMBLE) "Scrambling" else "Browsing as"
                Text("$what ${p?.emoji ?: ""} ${p?.name ?: ""}", fontWeight = FontWeight.SemiBold)
                LinearProgressIndicator(
                    progress = { if (live.steps == 0) 0f else live.step / live.steps.toFloat() },
                    modifier = Modifier.fillMaxWidth(), color = Good, trackColor = Surface2,
                )
                Text("Step ${live.step} of ${live.steps} · ${plural(live.pages, "page")} · ${live.trackers} tracker contacts", fontSize = 13.sp)
                Text(live.activity, color = Muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                live.currentUrl?.let { Text(it, color = Muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onWatch) { Text("Watch") }
                    OutlinedButton(enabled = !live.stopping, onClick = { NoiseService.send(ctx, NoiseService.ACTION_STOP_SESSION) }) {
                        Text(if (live.stopping) "Stopping…" else "Stop")
                    }
                }
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Background mode", fontWeight = FontWeight.SemiBold)
                        Hint(
                            if (s.settings.backgroundEnabled) status.ifBlank { "Scheduling…" }
                            else "Off. Turn on to run ${s.settings.intensity.runsPerDay} sessions a day at random times.",
                        )
                    }
                    Switch(
                        checked = s.settings.backgroundEnabled,
                        onCheckedChange = { NoiseService.send(ctx, NoiseService.ACTION_TOGGLE_BACKGROUND) },
                    )
                }
                Spacer(Modifier.height(4.dp))
                val left = Ledger.manualRemaining(s, today)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Button(enabled = left > 0, onClick = { NoiseService.send(ctx, NoiseService.ACTION_RUN_NOW) }) { Text("Run a session now") }
                    Spacer(Modifier.width(12.dp))
                    Hint("${plural(left, "manual session")} left today")
                }
            }
        }

        Section("Today") {
            StatRow(day.sessions.toString() to "sessions", day.pages.toString() to "pages", day.trackers.toString() to "tracker contacts")
            Hint("All time: ${plural(s.stats.sessions, "session")}, ${plural(s.stats.pages, "page")}, ${s.stats.trackers} tracker contacts fed.")
        }

        Section("Scramble") {
            val blocker = engine.scrambleBlocker()
            val locked = points < Progress.SCRAMBLE_UNLOCK
            Hint("Mixes two sites from every unlocked persona into one shuffled run, each in its own profile. Each persona used costs one manual session.")
            if (locked) {
                Text("🔒 ${Progress.SCRAMBLE_UNLOCK} pts (you have $points)", color = Muted)
            } else {
                Button(enabled = blocker == null, onClick = { NoiseService.send(ctx, NoiseService.ACTION_SCRAMBLE) }) { Text("Scramble everything") }
                if (blocker != null && !live.running) Hint(blocker)
            }
        }

        Section("Personas") {
            val unlocked = engine.catalog.personas.count { Progress.isUnlocked(it, points) }
            Hint("$unlocked of ${engine.catalog.personas.size} personas unlocked. Pages and tracker contacts earn points; points unlock more personas.")
            OutlinedButton(onClick = onPersonas) { Text("Choose personas") }
        }

        if (s.log.isNotEmpty()) {
            Section("Recent") {
                s.log.takeLast(6).asReversed().forEach {
                    Text("${timeOf(it.at)}  ${it.text}", fontSize = 12.sp, color = Muted, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}
