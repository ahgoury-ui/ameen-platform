/** The rules and dashboards of deploy/observability, read. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './files.mjs';
import { readWorkflow } from './workflow-yaml.mjs';

/** @typedef {{ readonly record?: string, readonly alert?: string, readonly expr: string, readonly for?: string, readonly labels?: Readonly<Record<string, string>>, readonly annotations?: Readonly<Record<string, string>> }} Rule */
/** @typedef {{ readonly name: string, readonly rules: readonly Rule[] }} Group */
/** @typedef {{ readonly uid: string, readonly title: string, readonly file: string, readonly content: Record<string, any> }} Board */

export const RULES = 'deploy/observability/prometheus/ameen.rules.yaml';
export const BOARDS = 'deploy/observability/grafana';

/** @returns {readonly Group[]} */
export const readRules = () => readWorkflow(readFileSync(join(repoRoot, RULES), 'utf8').replaceAll('\r\n', '\n')).groups;

/** @returns {readonly Board[]} */
export const readBoards = () => readdirSync(join(repoRoot, BOARDS)).filter((name) => name.endsWith('.json')).map((file) => {
  const content = JSON.parse(readFileSync(join(repoRoot, BOARDS, file), 'utf8'));
  return { uid: content.uid, title: content.title, file, content };
});

/** Every query of a dashboard, those of its variables included. @param {Board} board @returns {readonly string[]} */
export const queriesOf = ({ content }) => [
  ...content['panels'].flatMap((/** @type {any} */ panel) => (panel.targets ?? []).map((/** @type {any} */ target) => target.expr)),
  ...content['templating'].list.filter((/** @type {any} */ one) => one.type === 'query').map((/** @type {any} */ one) => /^label_values\((.*), *\w+\)$/.exec(one.definition)?.[1] ?? one.definition),
];

/** A query as Grafana would send it, for one service and all tenants. @param {string} expr */
export const filledIn = (expr) => expr.replaceAll('$__rate_interval', '5m').replaceAll('$tenant', '.*').replaceAll('$job', 'ameen');
