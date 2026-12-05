'use strict';
// Built-in scan targets: a few travel searches (dates computed per run) and a list of everyday
// retail searches. Chaff's own picks.
const TRIP = { origin: 'SEA', destination: 'DEN', city: 'Denver, Colorado', daysOut: 45, nights: 4 };

const PRODUCTS = [
  'https://www.amazon.com/s?k=air+fryer',
  'https://www.amazon.com/s?k=noise+cancelling+headphones',
  'https://www.walmart.com/search?q=laundry+detergent',
  'https://www.target.com/s?searchTerm=coffee+maker',
  'https://www.bestbuy.com/site/searchpage.jsp?st=robot+vacuum',
  'https://www.homedepot.com/s/cordless%20leaf%20blower',
  'https://www.lowes.com/search?searchTerm=ceiling+fan',
  'https://www.cvs.com/search?searchTerm=sunscreen',
  'https://www.walgreens.com/search/results.jsp?Ntt=vitamin%20d',
  'https://www.kroger.com/search?query=coffee',
  'https://www.officedepot.com/a/search/?q=desk+chair',
  'https://www.chewy.com/s?query=cat+litter',
  'https://www.petco.com/shop/SearchDisplay?searchTerm=dog+bed',
  'https://www.sephora.com/search?keyword=sunscreen',
  'https://www.macys.com/shop/search?keyword=bath+towels',
  'https://www.kohls.com/search.jsp?search=bed+sheets',
  'https://www.wayfair.com/keyword.php?keyword=bookshelf',
  'https://www.ikea.com/us/en/search/?q=desk',
  'https://www.rei.com/search?q=rain+jacket',
  'https://www.dickssportinggoods.com/search/SearchDisplay?searchTerm=yoga+mat',
  'https://www.newegg.com/p/pl?d=ssd',
  'https://www.ebay.com/sch/i.html?_nkw=mechanical+keyboard',
  'https://www.zappos.com/search?term=running+shoes',
  'https://www.staples.com/printer+paper/directory_printer+paper',
  'https://www.instacart.com/store/s?k=eggs',
];

// Sites whose deep links are not followed (heavy ad-tracking redirect links).
const NO_DEEP = ['wayfair.com', 'birchlane.com'];

function ymd(d) { return d.toISOString().slice(0, 10); }

function travelTargets(now = new Date()) {
  const dep = new Date(now.getTime() + TRIP.daysOut * 86400000);
  const ret = new Date(dep.getTime() + TRIP.nights * 86400000);
  const d = ymd(dep);
  const r = ymd(ret);
  const city = encodeURIComponent(TRIP.city);
  const base = { deep: false, divergence: false };
  return [
    { ...base, label: `Google Flights ${TRIP.origin}→${TRIP.destination}`, url: `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights to ${TRIP.destination} from ${TRIP.origin} on ${d} through ${r}`)}` },
    { ...base, label: `Booking.com hotel: ${TRIP.city}`, url: `https://www.booking.com/searchresults.html?ss=${city}&checkin=${d}&checkout=${r}&group_adults=1&no_rooms=1&group_children=0` },
    { ...base, label: `Expedia hotel: ${TRIP.city}`, url: `https://www.expedia.com/Hotel-Search?destination=${city}&startDate=${d}&endDate=${r}&rooms=1&adults=1` },
    { ...base, label: `Hotels.com: ${TRIP.city}`, url: `https://www.hotels.com/Hotel-Search?destination=${city}&startDate=${d}&endDate=${r}&rooms=1&adults=1` },
    { ...base, label: `Kayak rental car: ${TRIP.destination}`, url: `https://www.kayak.com/cars/${TRIP.destination}/${d}/${r}` },
  ];
}

const LISTING_HINTS = [/\/pl\b/i, /\/search/i, /[?&](q|k|query|keyword|searchterm|st|ntt|_nkw|term|d)=/i, /\/category\//i, /\/productlist\//i, /\/hc\b/i, /\/s\?/i, /\/s\//i, /\/directory_/i];
const PRODUCT_HINTS = [/\/dp\//i, /\/gp\/product\//i, /\/ip\//i, /\/p\/[^/]+\/-\/A-\d+/i, /\/p\/[^/]+\/\d+/i, /\/product\//i, /\/products\/\d/i, /-prodid-\d/i, /id=prod\d+-product/i, /\/itm\//i, /\/pdp\//i];

function isListing(url) { return LISTING_HINTS.some((re) => re.test(url)); }

function productTarget(url) {
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* keep '' */ }
  const deep = !NO_DEEP.some((d) => host === d || host.endsWith(`.${d}`));
  return { label: `product price (${url})`, url, deep, divergence: !isListing(url) };
}

module.exports = { TRIP, PRODUCTS, travelTargets, productTarget, isListing, PRODUCT_HINTS, LISTING_HINTS };
