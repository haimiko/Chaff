package app.chaff.android.ui

import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.provider.Settings as AndroidSettings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RangeSlider
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.chaff.android.BuildConfig
import app.chaff.android.ChaffApp
import app.chaff.android.NoiseService
import app.chaff.android.WebViewBrowser
import app.chaff.engine.Intensity
import app.chaff.engine.Ledger
import app.chaff.engine.Pacing
import app.chaff.engine.SearchEngine
import app.chaff.engine.Settings
import kotlinx.coroutines.launch

@Composable
fun SettingsScreen(modifier: Modifier) {
    val ctx = LocalContext.current
    val engine = ChaffApp.engine
    val s by engine.state.collectAsStateWithLifecycle()
    val live by engine.live.collectAsStateWithLifecycle()
    val st = s.settings
    val scope = rememberCoroutineScope()
    var confirm by remember { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    fun set(f: (Settings) -> Settings) {
        engine.update { it.copy(settings = f(it.settings), nextSessionAt = 0) }
        if (engine.state.value.settings.backgroundEnabled) NoiseService.send(ctx, NoiseService.ACTION_ENSURE)
    }

    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Settings", fontSize = 24.sp, fontWeight = FontWeight.Bold)

        Section("Background mode") {
            Toggle("Run sessions automatically", "A random unlocked persona at random times. Shows a notification while on.", st.backgroundEnabled) {
                NoiseService.send(ctx, NoiseService.ACTION_TOGGLE_BACKGROUND)
            }
            Text("Intensity", fontWeight = FontWeight.SemiBold)
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                Intensity.entries.forEachIndexed { i, it ->
                    SegmentedButton(
                        selected = st.intensity == it, onClick = { set { s -> s.copy(intensity = it) } },
                        shape = SegmentedButtonDefaults.itemShape(i, Intensity.entries.size),
                    ) { Text("${it.name.lowercase().replaceFirstChar { c -> c.uppercase() }} · ${it.runsPerDay}/day", fontSize = 12.sp) }
                }
            }
            Toggle("Only during active hours", "${st.activeStartHour}:00 to ${st.activeEndHour}:00", st.activeHoursEnabled) {
                set { s -> s.copy(activeHoursEnabled = it) }
            }
            if (st.activeHoursEnabled) {
                RangeSlider(
                    value = st.activeStartHour.toFloat()..st.activeEndHour.toFloat(),
                    onValueChange = { r -> set { s -> s.copy(activeStartHour = r.start.toInt(), activeEndHour = r.endInclusive.toInt().coerceAtLeast(r.start.toInt() + 1)) } },
                    valueRange = 0f..24f, steps = 23,
                )
            }
            Toggle("Only on Wi-Fi", "Sessions use data; skip them on mobile or metered networks.", st.wifiOnly) { set { s -> s.copy(wifiOnly = it) } }
            Toggle("Only while charging", null, st.chargingOnly) { set { s -> s.copy(chargingOnly = it) } }
            Toggle("Only when the phone isn't in use", "Waits for the screen to be off, and stops a scheduled session when you pick the phone up.", st.onlyWhenIdle) {
                set { s -> s.copy(onlyWhenIdle = it) }
            }
            Toggle("Resume after a restart", "Start Background mode again when the phone boots.", st.startOnBoot) { set { s -> s.copy(startOnBoot = it) } }
            BatteryRow(ctx)
        }

        Section("Browsing") {
            Text("Search engine", fontWeight = FontWeight.SemiBold)
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                SearchEngine.entries.forEachIndexed { i, e ->
                    SegmentedButton(selected = st.searchEngine == e, onClick = { set { s -> s.copy(searchEngine = e) } }, shape = SegmentedButtonDefaults.itemShape(i, SearchEngine.entries.size)) {
                        Text(e.label)
                    }
                }
            }
            Toggle(
                "Let personas discover new sites", "After a session, search for \"<one of its sites> alternatives\" and add one new site. Off by default.",
                st.discoveryEnabled,
            ) { set { s -> s.copy(discoveryEnabled = it) } }
            Hint(
                if (WebViewBrowser.profilesSupported) "Each persona has its own browser profile (cookies, storage, cache)."
                else "This phone's WebView can't keep separate profiles, so all personas share Chaff's one browser profile.",
            )
        }

        Section("Validation") {
            Toggle(
                "Retargeting probe, twice a day",
                "Validation level 3: compares the ads that persona profiles and a never-used control profile are shown. Off by default; details and results in Tools > Validation.",
                st.probeEnabled,
            ) { on ->
                engine.update { it.copy(settings = it.settings.copy(probeEnabled = on)) }
                app.chaff.android.ProbeWorker.sync(ctx)
            }
        }

        Section("Data") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(enabled = !live.running, onClick = { confirm = "profiles" }) { Text("Clear noise profiles") }
                OutlinedButton(onClick = { confirm = "stats" }) { Text("Reset stats") }
            }
            note?.let { Hint(it) }
        }

        if (BuildConfig.DEBUG) {
            Section("Developer (debug build)") {
                val prefs = ctx.getSharedPreferences("dev", Context.MODE_PRIVATE)
                var fast by remember { mutableStateOf(prefs.getBoolean("fastPacing", false)) }
                Toggle("Fast pacing", "Short dwells and gaps, for testing only.", fast) {
                    fast = it
                    prefs.edit().putBoolean("fastPacing", it).apply()
                    engine.pacing = if (it) ChaffApp.FAST_PACING else Pacing.HUMAN
                }
                OutlinedButton(onClick = {
                    // Exercises the real scheduler path: Background mode on, next session due in a minute.
                    engine.update { it.copy(settings = it.settings.copy(backgroundEnabled = true), nextSessionAt = System.currentTimeMillis() + 60_000) }
                    NoiseService.send(ctx, NoiseService.ACTION_ENSURE)
                }) { Text("Schedule a background session in 1 minute") }
            }
        }

        Section("Privacy") {
            Hint(
                "Everything Chaff records stays on this phone. There are no accounts, no analytics and no update checks.\n\n" +
                    "What does leave the phone: the persona browsing itself. Chaff's own browser visits the personas' sites, follows a few links on them " +
                    "and searches ${st.searchEngine.label} for persona topics, from your network, with the cookies of that persona's profile. " +
                    "Those sites and their trackers see the visits; that is the point. With discovery on, it also searches for similar sites.\n\n" +
                    "Chaff never logs in, fills forms, buys anything, clicks ads or downloads files, and does not try to get past bot checks: a site that " +
                    "challenges it is skipped and, after ${Ledger.STRIKES_TO_REMOVE} failures in a row, taken out of rotation. It does not disguise " +
                    "itself: sites see an ordinary Android WebView.",
            )
        }
        TextButton(onClick = {
            // Opens the project's public issue tracker in the user's own browser; nothing is sent by the app.
            runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(ISSUES_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }) { Text("Report an issue") }
        Text("Chaff ${BuildConfig.VERSION_NAME}", color = Muted, fontSize = 12.sp, modifier = Modifier.padding(bottom = 24.dp))
    }

    confirm?.let { what ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(if (what == "profiles") "Clear noise profiles?" else "Reset stats?") },
            text = {
                Text(
                    if (what == "profiles") "Deletes every persona's cookies, storage and cache. Trackers will meet them as strangers again."
                    else "Sets sessions, pages, tracker counts, points and the log back to zero. Personas you unlocked will lock again.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirm = null
                    if (what == "profiles") scope.launch {
                        val n = WebViewBrowser.clearAllProfiles(engine.catalog.personas.map { it.id })
                        engine.log("Noise profiles cleared")
                        note = "Cleared ${if (WebViewBrowser.profilesSupported) "$n persona profiles" else "Chaff's browser data"}."
                    } else {
                        engine.update { Ledger.resetStats(it) }
                        note = "Stats reset."
                    }
                }) { Text(if (what == "profiles") "Clear" else "Reset") }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Cancel") } },
        )
    }
}

@Composable
internal fun Toggle(title: String, sub: String?, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(value = checked, role = Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(end = 8.dp)) {
            Text(title, fontSize = 15.sp)
            sub?.let { Hint(it) }
        }
        Switch(checked = checked, onCheckedChange = null)
    }
}

@Composable
private fun BatteryRow(ctx: Context) {
    val pm = ctx.getSystemService(PowerManager::class.java)
    val exempt = pm.isIgnoringBatteryOptimizations(ctx.packageName)
    Column {
        Hint(
            if (exempt) "Battery optimisation is off for Chaff, so scheduled sessions run close to their time."
            else "Android may delay scheduled sessions while the phone sleeps (Doze). For steadier timing, turn battery optimisation off for Chaff.",
        )
        if (!exempt) TextButton(onClick = {
            ctx.startActivity(Intent(AndroidSettings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }) { Text("Open battery settings") }
    }
}

private const val ISSUES_URL = "https://github.com/fexare/myOpenFrankOS/issues"
