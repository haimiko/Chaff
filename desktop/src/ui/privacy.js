'use strict';
/* Privacy: what Chaff does and does not do, stated plainly. */
const main = $('#main');
main.classList.add('narrow');
const card = (title, ...paras) => h('section', { class: 'card', style: 'margin-top:16px' }, h('h2', {}, title), ...paras.map((t) => (typeof t === 'string' ? h('p', {}, t) : t)));
(async () => {
  const st = await renderTop();
  main.append(backLink(),
    card('What it is for', 'Chaff makes the profile that trackers and data brokers keep about your connection less accurate, by adding browsing from made-up people. It also lets you measure whether shops treat a browsing history differently from a stranger, and whether the noise reaches the ads that get shown.'),
    card('Where your data lives', h('p', {}, 'Settings, stats, points, persona browser profiles, scan and validation reports stay on this computer, in ', h('code', {}, st.dataFolder), '. There are no accounts, no analytics and no telemetry.')),
    card('What goes over the internet',
      h('ul', {},
        h('li', {}, 'Persona browsing: real pages on real websites, loaded from your internet connection in a real browser (Edge or Chrome) with a separate profile per persona. Those sites and their trackers see the visits; that is the point.'),
        h('li', {}, 'Searches: about a third of persona visits start with a real search for the site on Bing (or DuckDuckGo) and a click on the result, so the site sees the search engine as where the visit came from, as it would for a person. Other visits type the address in and send no referrer. Chaff never makes up a referrer.'),
        h('li', {}, 'Finding new sites: after a session, one search for a persona topic (you can turn this off).'),
        h('li', {}, 'Scans: shop and travel pages loaded twice, once in a persona\'s aged profile and once in an empty profile. Both are Chaff\'s own profiles; your own browser is never opened, copied or read.'),
        h('li', {}, 'Validation (only if you turn the probe on): news and recipe pages loaded twice a day in persona profiles and a control profile, and once a day a few shop pages for each persona in the study.'),
        h('li', {}, 'Updates: only if you turn on automatic checks, or click Check for updates, Chaff asks GitHub whether a newer release exists. It downloads and installs one only when you click.'),
        h('li', {}, 'Nothing else: no IP lookups, no web fonts, no analytics, no crash reports, no feedback or report uploads.'))),
    card('What scans keep', 'Reports keep page titles, prices and tracker lists. Screenshots are kept only for pages that get flagged; they come from Chaff\'s own profiles, which are never signed in to anything. Chaff does not save network logs (HAR files) or cookies.'),
    card('What Chaff never does', h('ul', {},
      h('li', {}, 'Log in, fill or submit forms, add to cart, buy, download files or click ads, sponsored or affiliate links. (With linked accounts, you sign in yourself; Chaff still never types or submits anything.)'),
      h('li', {}, 'Pretend to be a different browser or device, fake where a visit came from, hide that the browser is automated, or solve CAPTCHAs and bot checks. A site that shows one is skipped, and after three failures in a row it is dropped from that persona.'),
      h('li', {}, 'Open, copy or read your own browser, its cookies or its logged-in sessions.'),
      h('li', {}, 'Use a proxy or VPN: the noise comes from your own connection, on purpose.'))),
    card('Linked accounts (optional, off unless you set them up)', 'If you link an account on the Linked accounts page, you sign in to it yourself in a separate browser profile kept only for this, inside the data folder. Linked sessions then browse persona sites while signed in there, under strict rules: no typing, no forms, no button or ad clicks, no account, settings, payment, cart, messaging or posting pages (blocked at the network level), sensitive personas never, a few sessions a day at most. Chaff checks only whether the sign-in cookie is present, never its value. The linked profile is never used for scans, validation captures or reports, and Sign out & wipe or Wipe all linked accounts removes it. Linking can get an account flagged by its provider: read each provider\'s risk note first.'),
    card('Things to know', 'Personas plant interests in the profile of everyone who shares your connection. Pick and add sites with that in mind; personas marked sensitive (health, family, money) stay off until you switch them on. Persona browser profiles grow over time; you can delete them in Settings.'));
  await renderFooter();
})();
