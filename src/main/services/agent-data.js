'use strict';

/**
 * Client-side knowledge of every Valorant agent: the roster, each agent's role
 * and its ability names.
 *
 * Verified game data is generated from valorant-api.com by
 * `npm run sync:valorant`, so it never drifts when Riot adds or reworks an
 * agent. If the generated file is ever missing, agent features degrade off,
 * no crash.
 *
 * The tip era's parts went in 9.2 (the agent tips, the role tips, the per agent
 * kit and the gate that checked a tip's ability against it, the ability name
 * rewriting and the free typed name resolver): live tips were removed in 8.0,
 * and nothing has read them since.
 */
let GENERATED = { agents: {} };
try { GENERATED = require('../../shared/valorant-data.generated.json'); }
catch (e) { console.error('[agent-data] generated Valorant data missing, agent features limited:', e.message); }

const AGENTS = {};
for (const [name, info] of Object.entries(GENERATED.agents || {})) {
  AGENTS[name] = { role: info.role, abilities: [...(info.abilities || [])] };
}

function getAgent(name) {
  return name && AGENTS[name] ? AGENTS[name] : null;
}

function getAbilities(name) {
  const a = getAgent(name);
  return a ? a.abilities : [];
}

function getRole(name) {
  const a = getAgent(name);
  return a ? a.role : null;
}

function allNames() {
  return Object.keys(AGENTS);
}

module.exports = { AGENTS, getAgent, getAbilities, getRole, allNames };
