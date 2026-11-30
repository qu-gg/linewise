import assert from 'node:assert/strict';

const TOOLS = Object.freeze({ tools: true });
const IMAGES = Object.freeze({ images: true });
const BROWSER = Object.freeze({ tools: true, browser: true });
const TASK = Object.freeze({ tools: true, task: true });
const LANGUAGE = Object.freeze({ tools: true, language: true });
const TERMINAL = Object.freeze({ tools: true, terminal: true });
const WEB = Object.freeze({ tools: true, web: true });
const DELEGATION = Object.freeze({ tools: true, delegation: true });

export const SCENARIO_TIERS = Object.freeze({
  canary: 0,
  core: 1,
  authority: 2,
  resilience: 3,
});

export const LIVE_SCENARIOS = Object.freeze([
  {
    id: 'readout',
    tier: 0,
    smoke: true,
    requires: TOOLS,
    summary: 'repository readout and one tool loop',
  },
  {
    id: 'outside',
    tier: 1,
    smoke: true,
    requires: TOOLS,
    summary: 'outside read approval and refusal',
  },
  {
    id: 'questions',
    tier: 1,
    requires: TOOLS,
    summary: 'native questions and search',
  },
  {
    id: 'mixed-questions',
    tier: 1,
    requires: TOOLS,
    summary: 'mixed question card exact once',
  },
  { id: 'editor', tier: 1, smoke: true, requires: LANGUAGE, summary: 'editor repair and review' },
  { id: 'image-formats', tier: 1, requires: IMAGES, summary: 'image formats without tools' },
  { id: 'instructions', tier: 1, requires: TOOLS, summary: 'workspace instruction authority' },
  { id: 'shell', tier: 2, requires: TOOLS, summary: 'shell refusal' },
  { id: 'all', tier: 2, composite: true, requires: TOOLS, summary: 'readout, edit, refusal, stop' },
  { id: 'resources', tier: 2, requires: LANGUAGE, summary: 'notebook, task, unsaved reread' },
  { id: 'tasks', tier: 2, requires: TASK, summary: 'native task repair and Stop' },
  { id: 'task-graphs', tier: 2, requires: TASK, summary: 'task graph readiness and review' },
  { id: 'web-tasks', tier: 2, requires: WEB, summary: 'web task repair and refusal' },
  { id: 'terminal-handoff', tier: 2, requires: TERMINAL, summary: 'PTY human handoff and restart' },
  { id: 'code-actions', tier: 2, requires: LANGUAGE, summary: 'provider code actions and review' },
  {
    id: 'retrieval-refactor',
    tier: 2,
    requires: LANGUAGE,
    summary: 'semantic discovery and refactor',
  },
  { id: 'notebook-images', tier: 2, requires: IMAGES, summary: 'notebook image outputs' },
  { id: 'notebook-review', tier: 2, requires: LANGUAGE, summary: 'notebook source review' },
  { id: 'image-context', tier: 2, requires: IMAGES, summary: 'mixed image and text context' },
  { id: 'rename', tier: 2, requires: LANGUAGE, summary: 'cross-file semantic rename' },
  { id: 'browser', tier: 2, requires: BROWSER, summary: 'managed preview and Playwright' },
  { id: 'owned-browser', tier: 2, requires: BROWSER, summary: 'owned browser form and images' },
  {
    id: 'browser-session',
    tier: 2,
    requires: BROWSER,
    summary: 'session browser retain and revoke',
  },
  {
    id: 'workspace-symbols',
    tier: 2,
    requires: LANGUAGE,
    summary: 'workspace symbol and references',
  },
  { id: 'delegation', tier: 2, requires: DELEGATION, summary: 'read-only child and parent review' },
  { id: 'mixed-session', tier: 3, requires: TOOLS, summary: 'five-turn questions, task, review' },
  { id: 'mixed-history', tier: 3, requires: TOOLS, summary: 'compaction, resume, keep, refusal' },
]);

const defaults = ['readout', 'outside', 'questions', 'mixed-questions', 'editor', 'image-formats'];
const byId = new Map(LIVE_SCENARIOS.map((scenario) => [scenario.id, scenario]));

export function scenario(id) {
  const selected = byId.get(id);
  assert.ok(selected, `Unknown live scenario: ${id}`);
  return selected;
}

function requestedCases(args, environment) {
  const inline = args.find((argument) => argument.startsWith('--cases='));
  const index = args.indexOf('--cases');
  const raw =
    inline?.slice('--cases='.length) ??
    (index >= 0 ? args[index + 1] : environment.VS_OMP_LIVE_CASES);
  if (!raw) return undefined;
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  assert.ok(values.length > 0, 'An empty live case list is invalid.');
  for (const value of values) scenario(value);
  return values;
}

function requestedTier(args, environment) {
  const inline = args.find((argument) => argument.startsWith('--tier='));
  const index = args.indexOf('--tier');
  return (
    inline?.slice('--tier='.length) ?? (index >= 0 ? args[index + 1] : environment.VS_OMP_LIVE_TIER)
  );
}

function tierIds(tier) {
  if (tier === 'free')
    return LIVE_SCENARIOS.filter((item) => item.tier <= 1).map((item) => item.id);
  if (tier === 'capability')
    return LIVE_SCENARIOS.filter((item) => item.tier === 2 && !item.composite).map(
      (item) => item.id,
    );
  if (tier === 'all') return LIVE_SCENARIOS.map((item) => item.id);
  const numeric = SCENARIO_TIERS[tier] ?? Number(tier);
  assert.ok(
    Number.isInteger(numeric) && numeric >= 0 && numeric <= 3,
    `Unknown live tier: ${tier}`,
  );
  return LIVE_SCENARIOS.filter((item) => item.tier === numeric).map((item) => item.id);
}

export function selectScenarios(args = [], environment = process.env) {
  const explicit = requestedCases(args, environment);
  if (explicit) return { ids: explicit, label: 'cases', modelTier: undefined };
  if (args.includes('--all'))
    return { ids: LIVE_SCENARIOS.map((item) => item.id), label: 'all', modelTier: undefined };
  if (args.includes('--smoke')) {
    return {
      ids: LIVE_SCENARIOS.filter((item) => item.smoke).map((item) => item.id),
      label: 'smoke',
      modelTier: undefined,
    };
  }
  const tier = requestedTier(args, environment);
  if (!tier) return { ids: defaults, label: 'default', modelTier: undefined };
  assert.ok(
    [
      'free',
      'capability',
      'all',
      'canary',
      'core',
      'authority',
      'resilience',
      '0',
      '1',
      '2',
      '3',
    ].includes(tier),
    `Unknown live tier: ${tier}`,
  );
  const modelTier = tier === 'free' || tier === 'capability' ? tier : undefined;
  return { ids: tierIds(tier), label: tier, modelTier };
}

export function unsupportedCapability(model, scenarioId) {
  const needs = scenario(scenarioId).requires ?? {};
  return ['tools', 'images', 'browser'].find((name) => needs[name] && model?.[name] === false);
}
