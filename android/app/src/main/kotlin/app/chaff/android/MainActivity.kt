package app.chaff.android

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import app.chaff.android.ui.ChaffTheme
import androidx.compose.material.icons.filled.Build
import app.chaff.android.ui.HomeScreen
import app.chaff.android.ui.LinkedSignInScreen
import app.chaff.android.ui.ToolsScreen
import app.chaff.engine.Provider
import app.chaff.android.ui.PersonasScreen
import app.chaff.android.ui.SettingsScreen
import app.chaff.android.ui.StatsScreen
import app.chaff.android.ui.WatchScreen

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
        // If Background mode was on and the service was killed, bring it back.
        if (ChaffApp.engine.state.value.settings.backgroundEnabled) NoiseService.send(this, NoiseService.ACTION_ENSURE)
        val startTab = intent?.getStringExtra("tab")
        setContent {
            ChaffTheme {
                var tab by rememberSaveable { mutableStateOf(startTab ?: "home") }
                var watching by rememberSaveable { mutableStateOf(intent?.getBooleanExtra("watch", false) == true) }
                var signingIn by rememberSaveable { mutableStateOf<String?>(null) }
                if (watching) {
                    BackHandler { watching = false }
                    WatchScreen(onClose = { watching = false })
                    return@ChaffTheme
                }
                signingIn?.let { name -> Provider.byName(name) }?.let { p ->
                    LinkedSignInScreen(p, onDone = { signingIn = null })
                    return@ChaffTheme
                }
                Scaffold(
                    bottomBar = {
                        NavigationBar {
                            listOf(
                                Triple("home", "Home", Icons.Filled.Home),
                                Triple("personas", "Personas", Icons.Filled.Groups),
                                Triple("stats", "Activity", Icons.Filled.BarChart),
                                Triple("tools", "Tools", Icons.Filled.Build),
                                Triple("settings", "Settings", Icons.Filled.Settings),
                            ).forEach { (id, label, icon) ->
                                NavigationBarItem(
                                    selected = tab == id,
                                    onClick = { tab = id },
                                    icon = { Icon(icon, contentDescription = null) },
                                    label = { Text(label) },
                                )
                            }
                        }
                    },
                ) { pad ->
                    val m = Modifier.padding(pad)
                    when (tab) {
                        "personas" -> PersonasScreen(m)
                        "stats" -> StatsScreen(m)
                        "settings" -> SettingsScreen(m)
                        "tools" -> ToolsScreen(m, onSignIn = { p -> signingIn = p.name })
                        else -> HomeScreen(m, onWatch = { watching = true }, onPersonas = { tab = "personas" })
                    }
                }
            }
        }
    }
}
