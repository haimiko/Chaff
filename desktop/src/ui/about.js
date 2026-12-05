'use strict';
/* About: why and how, with small looping illustrations. */
const main = $('#main');
main.classList.add('narrow');
(async () => {
  await renderTop();
  const urls = ['beeculture.com/varroa-control', 'cloudynights.com/forum', 'operawire.com/reviews', 'estesrockets.com/kits', 'reef2reef.com/threads', 'beeculture.com/varroa-control'];
  main.append(backLink(),
    h('section', { class: 'card' }, h('div', { class: 'kicker' }, 'Why'), h('h2', {}, 'Your connection has a profile'),
      h('p', {}, 'Ad networks and data brokers tie what is browsed on a connection together, through cookies, fingerprints and the shared home IP address, and sell the result: interests, life events, income guesses. Clearing cookies or using private windows does not stop the profile; it just starts a fresh one that fills up again.'),
      h('div', { class: 'illus' }, h('div', { class: 'profile-card' }, h('b', {}, 'Household profile'), h('div', { class: 'tagrow' },
        h('span', {}, 'beekeeping'), h('span', {}, 'opera'), h('span', {}, 'narrowboats'), h('span', {}, 'ham radio'), h('span', {}, 'bonsai'))))),
    h('section', { class: 'card', style: 'margin-top:16px' }, h('div', { class: 'kicker' }, 'What'), h('h2', {}, 'A cast of people who are not you'),
      h('p', {}, 'Chaff keeps 30 made-up personas, each with its own interests, its own list of sites and its own browser profile that builds up cookies and history over time. A session opens one persona\'s browser, reads 5 to 8 of its sites, scrolls and lingers like a reader, and follows a couple of ordinary links on each. It never clicks ads, logs in or fills forms. Now and then a persona finds a new site in its niche and keeps it.'),
      h('div', { class: 'illus' }, h('div', { class: 'urlbar' }, h('span', { class: 'cycle' }, ...urls.map((u) => h('div', {}, `https://${u}`)))))),
    h('section', { class: 'card', style: 'margin-top:16px' }, h('div', { class: 'kicker' }, 'How'), h('h2', {}, 'Using Chaff'),
      h('ol', {},
        h('li', {}, h('b', {}, 'Turn on background mode. '), 'While you are away, Chaff runs personas on its own, up to the number of sessions a day you pick. The tray icon shows when one is running, and you can stop it from there.'),
        h('li', {}, h('b', {}, 'Scan your baseline. '), 'See which trackers follow a persona\'s aged profile and whether shops show it different prices than a stranger.'),
        h('li', {}, h('b', {}, 'Catch price tricks. '), 'Point the scanner at shops you suspect; every site caught is listed under Activity.'),
        h('li', {}, h('b', {}, 'Pick the cast. '), 'Every persona has its own switch. Six everyday ones are on at the start; switch on any of the others, run one yourself (up to 10 sessions a day), or start the Scatter, which shuffles every switched-on persona into one long run.'),
        h('li', {}, h('b', {}, 'Let the scans steer the noise. '), 'Analysis finds trackers that follow only aged profiles; personas whose sites load those same trackers are then picked more often.'))),
    h('section', { class: 'card', style: 'margin-top:16px' }, h('h2', {}, 'Free and local'), h('p', {}, 'Chaff has no account, no server and no telemetry. Found a problem? ', h('a', { href: 'https://github.com/haimiko/Chaff/issues', target: '_blank', rel: 'noopener' }, 'Report an issue'), '.')));
  await renderFooter();
})();
