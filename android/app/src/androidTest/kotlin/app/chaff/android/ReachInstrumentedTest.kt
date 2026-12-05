package app.chaff.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.chaff.engine.Validation
import app.chaff.engine.takeReach
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** A tracker request refused at the network (as behind a DNS ad blocker) is reported as unreachable, not as a contact. */
@RunWith(AndroidJUnit4::class)
class ReachInstrumentedTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private lateinit var server: FixtureServer

    @Before fun start() { server = FixtureServer(inst.context.assets) }
    @After fun stop() { server.close() }

    @Test fun refusedTrackerRequestsAreUnreachable() = runBlocking {
        val b = WebViewBrowser.create(inst.targetContext, BrowserOptions("chaff-reach-test", mapRequestUrl = Validation::unwrapPathScheme), ChaffApp.instance.pageJs)
        try {
            assertTrue(b.load("${server.base}/reach.html").ok)
            delay(2_000)
            val r = b.takeReach()
            assertTrue("refused: $r", r.unreachable.any { it.contains("broker-c.test/refused.gif") })
            assertTrue("reached: $r", r.reached.any { it.contains("tracker-a.test/ok.gif") })
            assertTrue("not both: $r", r.reached.none { it.contains("refused.gif") })
        } finally {
            b.close()
            WebViewBrowser.deleteProfile("chaff-reach-test")
        }
        Unit
    }
}
