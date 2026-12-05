package app.chaff.android

import android.app.NotificationManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The foreground service ("tray"): Background mode on/off from its action, scheduling, and stopping itself. */
@RunWith(AndroidJUnit4::class)
class NoiseServiceTest {
    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val engine get() = ChaffApp.engine

    private fun waitFor(what: String, timeoutMs: Long = 10_000, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) { if (cond()) return; Thread.sleep(200) }
        throw AssertionError("timed out waiting for $what")
    }

    private fun serviceRunning(): Boolean = NoiseService.running

    /** Where notifications are allowed, the tray notification is posted while the service runs. */
    private fun notificationShown(): Boolean {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        return !nm.areNotificationsEnabled() || nm.activeNotifications.any { it.id == NoiseService.NOTIFICATION_ID }
    }

    @org.junit.Before fun allowNotifications() {
        // The service's notification is how the test sees it running; a fresh emulator may not have granted it yet.
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(ctx.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    @After fun off() {
        engine.update { it.copy(settings = it.settings.copy(backgroundEnabled = false), nextSessionAt = 0) }
        NoiseService.send(ctx, NoiseService.ACTION_ENSURE)
    }

    @Test fun backgroundModeSchedulesAndStops() {
        engine.update { it.copy(settings = it.settings.copy(backgroundEnabled = false), nextSessionAt = 0) }
        NoiseService.send(ctx, NoiseService.ACTION_TOGGLE_BACKGROUND)
        waitFor("background mode on") { engine.state.value.settings.backgroundEnabled }
        waitFor("next session planned") { engine.state.value.nextSessionAt > System.currentTimeMillis() }
        waitFor("service running") { serviceRunning() }
        waitFor("notification") { notificationShown() }
        assertTrue(ChaffApp.instance.schedulerStatus.value.isNotBlank())

        NoiseService.send(ctx, NoiseService.ACTION_TOGGLE_BACKGROUND)
        waitFor("background mode off") { !engine.state.value.settings.backgroundEnabled }
        waitFor("schedule cleared") { engine.state.value.nextSessionAt == 0L }
        waitFor("service stopped") { !serviceRunning() }
        assertEquals("", ChaffApp.instance.schedulerStatus.value)
    }

    @Test fun stopWithoutASessionIsHarmless() {
        NoiseService.send(ctx, NoiseService.ACTION_STOP_SESSION)
        waitFor("service settles") { !engine.isRunning }
        waitFor("service stops (background off)") { !serviceRunning() }
    }
}
