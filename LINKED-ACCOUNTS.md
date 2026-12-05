# Linked accounts (optional)

By default Chaff browses in its own anonymous profile, so trackers build a separate fake person.
Linked accounts let the user sign in to their own ad-platform accounts in a dedicated Chaff profile,
so persona noise is attached to their real advertising profile. This is off by default, opt-in per
provider, and carries real account risk, which the app explains before anything is linked.

## Which accounts are worth linking

Value = how many sites carry the provider's trackers × whether signed-in activity feeds the account's
ad profile × whether the user can check the effect. Risk = how likely automated activity gets the
account flagged, and how bad losing that account would be.

| Provider | Value | Can the user see the effect? | Account risk | Default |
|---|---|---|---|---|
| Google (Search, YouTube, DoubleClick) | Highest. DoubleClick is the top third-party cookie setter on the web; YouTube and google.com follow. YouTube watches (and searches, though automated Google Search breaks Google's terms, so that's off by default) feed the account's ad profile directly. | Yes: My Ad Center lists the ad categories Google has inferred. | Moderate. Google blocks sign-in from automation-controlled browsers and embedded web views, but sessions signed in by a person persist. Losing a primary Google account is severe. | Recommended first |
| Microsoft (Bing, MSN, Clarity, UET) | Medium. bing.com and clarity.ms are among the most common non-Google third-party cookie setters. | Partly, through the Microsoft privacy dashboard. | Low–moderate. Severe if the account is also the Windows sign-in or OneDrive. | Optional |
| TikTok (TikTok Pixel) | Medium–low reach. | Yes: Ads → Your off-TikTok activity lists partner-shared activity. | Low–moderate. | Optional |
| LinkedIn, Pinterest, X | Low–medium reach (LinkedIn Insight is fairly common on B2B sites). | Partly, through each ad-preferences page. | Low–moderate. | Optional |
| Amazon (Amazon Ads, product pages) | Medium. Product-page visits feed recommendations and Amazon DSP strongly. | Partly, through Advertising Preferences. | High: the account holds payment methods, Buy Now exists, and anti-bot systems are strict. | Off; extra warning |
| Meta (Facebook / Instagram Pixel) | High reach, and since mid-2026 off-Meta activity also personalises feeds. | Limited: Meta removed the "Your activity off Meta technologies" view in the US in July 2026. | Highest. Meta's terms ban using accounts through automated means, it restricts accounts for "suspected automated behaviour", and appeals are weak. An account suspension tied to automated browsing was reported in Oct 2026. | Off; secondary account strongly advised |

Recommendation: start with Google only, for two weeks, ideally with a secondary account first to see
whether it gets challenged. Add Microsoft and TikTok next. Use Meta and Amazon only with secondary
accounts, accepting that a secondary account doesn't pollute the primary one.

Sensitive personas (health, pregnancy, financial hardship, etc.) are not allowed on linked profiles.
Google's and Meta's ad policies don't target on those categories anyway, so the noise would be
wasted, and it would stay in the user's real account history.

## Safety rules (all platforms)

### Signing in
1. The person signs in, never the app. "Link account" opens the dedicated linked profile in the
   normal browser without automation attached (desktop: Edge/Chrome launched with only
   `--user-data-dir`; no Playwright, no DevTools port). The user signs in, completes 2FA and closes
   the window. The app never sees, types, stores or autofills a password or code.
2. Never try to get past a sign-in block, CAPTCHA, "unusual activity" page or checkpoint. If one
   appears, that provider is paused and the user is told.
3. Signed-in state is detected only from the presence of the provider's login cookie (e.g. Google
   `SID`/`__Secure-1PSID`, Microsoft `MSPAuth`, TikTok `sessionid`). Cookie values are never read
   into logs or reports.

### What automation may do on a linked profile
4. Provider first-party sites are allow-listed per provider, read-only:
   - Google: `youtube.com/watch` pages (muted, 20–90 s, no autoplay chaining) plus Google's trackers
     on third-party pages. Automated `google.com/search` is OFF by default: Google's terms forbid
     automated access that ignores its robots.txt, which disallows `/search`. If the user turns it
     on anyway (explicit warning), at most 3 signed-in searches a day. Nothing else on Google domains.
   - Amazon (if enabled): product detail pages only.
   - Meta, TikTok, X, LinkedIn, Pinterest, Microsoft: never load their own sites. Noise reaches
     them only through their pixels on third-party pages.
5. On a linked profile the engine blocks, at the network layer, every non-GET navigation and every
   request to account, settings, payment, cart/checkout, messaging, posting, follow/like/subscribe,
   sign-out, delete and ad-click (`/aclk`, `/pagead/aclk`, `googleadservices.com/pagead/aclk`) paths.
   No typing into inputs, no form submission and no clicks on buttons. Only same-site link following
   and scrolling are allowed.
6. Ads are never clicked, on any profile. (That would be ad fraud against advertisers.)

### Pace and monitoring
7. Linked sessions are capped (default 4 a day, maximum 8), only between 08:00 and 23:00 local
   time, with at least 45 minutes between them. They never run back-to-back with anonymous sessions
   on the same provider.
8. Before and after each linked session, check that the user is still signed in. On an unexpected
   sign-out, a challenge page, an "unusual activity" interstitial or an HTTP 429 from the provider,
   pause that provider, notify the user and require them to re-enable it by hand.
9. A per-provider activity log (time, persona, domains, pages) lets the user see exactly what ran
   under their account.

### Data protection
10. The linked profile holds live sessions for real accounts. Keep it in the app data directory only
    (Chromium already encrypts cookies with DPAPI on Windows and Keychain on macOS). It is excluded
    from every validation capture, HAR and report.
11. "Sign out & wipe" per provider (clears that provider's cookies and storage) and "Wipe all
    linked accounts" (deletes the linked profile). Uninstall offers to wipe it.
12. Linked profiles are never used by price-check scans.

### Consent
13. Each provider has its own consent screen stating the value, the specific risk (including the
    terms-of-service note), what automation will and won't do, and how to check the effect. The user
    must tick a confirmation before Link appears. Meta and Amazon show an extra warning recommending
    a secondary account.

## Checking that it works

Add a "linked" leg to validation level 3: record the provider's interest view (Google My Ad Center
categories, TikTok off-TikTok activity) before linking and after 7 and 14 days. The app opens those
pages in the normal browser for the user to look at and enter what changed. Automation never reads
account pages.

## Platform notes

- Windows / macOS: full support (normal-browser sign-in, then automation on the same profile).
- Android / iOS: Google blocks sign-in inside embedded web views, so Google isn't supported on
  phones. Other providers may work in the app's WebView; offer only those that are confirmed
  working, and apply the same rules. Never route noise through the user's own browser or Custom Tabs.
