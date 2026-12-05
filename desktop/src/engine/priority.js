'use strict';
// Persona/URL weighting: personas whose sites load the same trackers that follow the user's real
// profile get picked more often. weight = 1 + min(overlap, 5); cold start = uniform.
const { readJson } = require('../core/store');
const roster = require('./roster');

const CAP = 5;

function priorityDomains() {
  const d = readJson('scans/priority-trackers.json', { domains: [] });
  return new Set(Array.isArray(d.domains) ? d.domains : []);
}

function personaPriorityDetail(id, prio = priorityDomains(), obs = roster.observations()) {
  const seen = new Set();
  for (const domains of Object.values(obs[id] || {})) for (const d of domains) if (prio.has(d)) seen.add(d);
  return { weight: 1 + Math.min(seen.size, CAP), overlapDomains: [...seen] };
}

function urlWeight(id, url, prio, obs) {
  const list = (obs[id] || {})[url] || [];
  return 1 + Math.min(list.filter((d) => prio.has(d)).length, CAP);
}

function weightedPick(items, weightOf) {
  if (!items.length) return null;
  const ws = items.map(weightOf);
  let r = Math.random() * ws.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) { r -= ws[i]; if (r < 0) return items[i]; }
  return items[items.length - 1];
}

function weightedShuffle(items, weightOf) {
  const pool = items.slice();
  const out = [];
  while (pool.length) {
    const it = weightedPick(pool, weightOf);
    out.push(it);
    pool.splice(pool.indexOf(it), 1);
  }
  return out;
}

function randInt(min, max) { return min + Math.floor(Math.random() * (max - min + 1)); }

/** 5..8 landing URLs for one session, weighted toward priority-tracker overlap. */
function pickSessionUrls(id, urls = roster.liveUrls(id)) {
  const prio = priorityDomains();
  const obs = roster.observations();
  const count = Math.min(urls.length, 5 + randInt(0, 3));
  return weightedShuffle(urls, (u) => urlWeight(id, u, prio, obs)).slice(0, count);
}

function pickPersona(candidates = roster.all()) {
  const prio = priorityDomains();
  const obs = roster.observations();
  return weightedPick(candidates, (p) => personaPriorityDetail(p.id, prio, obs).weight);
}

function allWeights() {
  const prio = priorityDomains();
  const obs = roster.observations();
  return roster.all().map((p) => ({ id: p.id, name: p.name, ...personaPriorityDetail(p.id, prio, obs) }))
    .sort((a, b) => b.weight - a.weight);
}

module.exports = { pickSessionUrls, pickPersona, weightedShuffle, weightedPick, personaPriorityDetail, allWeights, randInt, priorityDomains };
