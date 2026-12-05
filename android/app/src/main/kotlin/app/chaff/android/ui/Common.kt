package app.chaff.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.DateFormat
import java.util.Date

val Ink = Color(0xFFECF0E8)
val Accent = Color(0xFFFFB03B)
val Bg = Color(0xFF182126)
val Surface1 = Color(0xFF212C32)
val Surface2 = Color(0xFF2A373E)
val Muted = Color(0xFF9AA7A6)
val Good = Color(0xFF4CC978)
val Bad = Color(0xFFE65046)

@Composable
fun ChaffTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Accent, onPrimary = Bg, secondary = Good, onSecondary = Bg,
            secondaryContainer = Color(0xFF3A4A2E), onSecondaryContainer = Accent,
            primaryContainer = Surface2, onPrimaryContainer = Accent, surfaceContainerHighest = Surface2, background = Bg, onBackground = Ink,
            surface = Bg, onSurface = Ink, surfaceVariant = Surface1, onSurfaceVariant = Muted,
            surfaceContainer = Surface1, surfaceContainerHigh = Surface2, surfaceContainerLow = Surface1,
            outline = Color(0xFF4A5A60), error = Bad,
        ),
        content = content,
    )
}

@Composable
fun Section(title: String?, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = Surface1, contentColor = Ink),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (title != null) Text(title, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
            content()
        }
    }
}

@Composable
fun Stat(value: String, label: String, modifier: Modifier = Modifier) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, fontSize = 22.sp, fontWeight = FontWeight.Bold, color = Ink)
        Text(label, fontSize = 12.sp, color = Muted)
    }
}

@Composable
fun StatRow(vararg items: Pair<String, String>) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
        items.forEach { (v, l) -> Stat(v, l, Modifier.weight(1f)) }
    }
}

@Composable
fun Hint(text: String) = Text(text, color = Muted, fontSize = 13.sp, lineHeight = 18.sp)

fun timeOf(ms: Long): String = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(ms))
fun dateTimeOf(ms: Long): String = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(ms))
fun plural(n: Int, one: String, many: String = one + "s") = "$n ${if (n == 1) one else many}"

/**
 * What this phone's network lets through to trackers, and the third-party cookie setting, in
 * plain words. Shown on the Validation screen (always) and in Activity (when trackers are blocked).
 */
@Composable
fun NetworkReachSection(reach: app.chaff.engine.TrackerReach, always: Boolean) {
    val summary = reach.summary()
    if (!always && (summary == null || reach.unreachableShare < 0.10)) return
    Section("This phone's network") {
        Hint(summary ?: "Not measured yet: run a session first.")
        if (reach.blocked.isNotEmpty()) {
            Hint("Most often blocked: " + reach.blocked.entries.sortedByDescending { it.value }.take(6).joinToString { it.key })
        }
        if (always) {
            Hint("Third-party cookies are allowed in Chaff's own browsing profiles, as in Chrome, so trackers that connect can set their ID cookies there (partitioned cookies stay per site). Trackers also keep IDs in first-party cookies on the sites themselves.")
        }
    }
}

/** "about every 3 h" / "about every 45 min" for a gap in minutes. */
fun gapLabel(minutes: Double): String {
    val m = minutes.toInt().coerceAtLeast(1)
    return if (m < 90) "about every $m min" else "about every ${(m + 30) / 60} h"
}
