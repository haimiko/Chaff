package app.chaff.android

import android.content.Context
import app.chaff.engine.BrowserFactory
import app.chaff.engine.LinkedRules
import app.chaff.engine.NoiseBrowser
import app.chaff.engine.Provider

/**
 * Browser profiles and factories for every kind of run. Noise sessions use one profile per
 * persona; the price check's fresh side a throwaway profile; validation level 3 a control profile
 * that never runs noise; linked accounts their own profile, which nothing else ever uses (not price
 * checks, not validation, not "clear noise profiles").
 */
object Profiles {
    const val FRESH_PREFIX = "chaff-fresh-"
    const val CONTROL = "chaff-control"
    const val LINKED = "chaff-linked"

    fun persona(id: String) = WebViewBrowser.profileName(id)

    /** Plain noise sessions: nothing injected, nothing blocked, the WebView as it is. */
    fun noiseFactory(ctx: Context): BrowserFactory = { p -> WebViewBrowser.create(ctx, p, ChaffApp.instance.pageJs) }

    /** The price check's fresh side: a new, empty profile, deleted afterwards. */
    fun freshFactory(ctx: Context): suspend () -> NoiseBrowser = {
        WebViewBrowser.create(ctx, BrowserOptions(FRESH_PREFIX + System.currentTimeMillis(), deleteProfileOnClose = true), ChaffApp.instance.pageJs)
    }

    /** Level 3 probes: persona or control profile, with the ad reader in every frame. */
    fun probeFactory(ctx: Context): BrowserFactory = { p ->
        WebViewBrowser.create(ctx, BrowserOptions(persona(p.id), frameScripts = listOf(ChaffApp.instance.adScanJs)), ChaffApp.instance.pageJs)
    }

    fun controlFactory(ctx: Context): suspend () -> NoiseBrowser = {
        WebViewBrowser.create(ctx, BrowserOptions(CONTROL, frameScripts = listOf(ChaffApp.instance.adScanJs)), ChaffApp.instance.pageJs)
    }

    /** Linked sessions: the linked profile, every request checked by [LinkedRules.check]. */
    fun linkedFactory(ctx: Context): BrowserFactory = { _ ->
        WebViewBrowser.create(ctx, linkedOptions(ChaffApp.engine.state.value.linked.activeProviders()), ChaffApp.instance.pageJs)
    }

    fun linkedOptions(active: Set<Provider>, profile: String = LINKED) = BrowserOptions(
        profile,
        guard = { url, method, main -> LinkedRules.check(url, method, main, active) == LinkedRules.Verdict.ALLOW },
    )

    /** Signed-in state per provider from login-cookie names in the linked profile (values never read). */
    suspend fun signedIn(providers: Set<Provider>): Map<Provider, Boolean> = providers.associateWith { p ->
        LinkedRules.signedIn(p, WebViewBrowser.cookieNames(LINKED, p.cookieUrl))
    }
}
