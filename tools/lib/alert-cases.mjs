/**
 * Made-up days for the alerts: for each one a day on which it fires, with the labels it fires with, and one that is
 * near it on which it does not. tools/test-observability.mjs gives them to Prometheus' own test program.
 */

const SHOP = 'job="ameen", ameen_tenant_id="demo-shop"';
const HOTEL = 'job="ameen", ameen_tenant_id="demo-hotel"';
const PLATFORM = 'job="ameen", ameen_tenant_id="ameen-platform", instance="n-1"';
const OF_SHOP = { job: 'ameen', ameen_tenant_id: 'demo-shop' };
const HOURS = 8 * 60;

/** @typedef {{ readonly at: string, readonly series: Readonly<Record<string, string>>, readonly fires?: readonly Readonly<Record<string, string>>[] }} Day `values` as Prometheus writes them, one a minute */

/** Turns of two tenants, of which the first fails more than the second. @param {string} failed @param {string} answered */
const turns = (failed, answered) => ({
  [`ameen_turns_total{${SHOP}, instance="n-1", ameen_turn_status="failed"}`]: failed,
  [`ameen_turns_total{${SHOP}, instance="n-1", ameen_turn_status="answered"}`]: answered,
  [`ameen_turns_total{${HOTEL}, instance="n-1", ameen_turn_status="failed"}`]: `0+0x${HOURS}`,
  [`ameen_turns_total{${HOTEL}, instance="n-1", ameen_turn_status="answered"}`]: `0+100x${HOURS}`,
});
/** @param {number} late of 100 a minute that did not fail; those that failed took long and are not counted here */
const times = (late) => ({
  ...turns(`0+0x${HOURS}`, `0+100x${HOURS}`),
  [`gen_ai_invoke_agent_duration_seconds_bucket{${SHOP}, le="12.8"}`]: `0+${100 - late}x${HOURS}`,
  [`gen_ai_invoke_agent_duration_seconds_bucket{${SHOP}, le="+Inf"}`]: `0+100x${HOURS}`,
  [`gen_ai_invoke_agent_duration_seconds_count{${SHOP}}`]: `0+100x${HOURS}`,
  [`gen_ai_invoke_agent_duration_seconds_count{${SHOP}, error_type="internal"}`]: `0+100x${HOURS}`,
});
/** @param {number} failed @param {number} good */
const requests = (failed, good) => ({ 'http_server_request_duration_seconds_count{job="ameen", ameen_tenant_id="demo-shop", http_response_status_code="503"}': `0+${failed}x60`, 'http_server_request_duration_seconds_count{job="ameen", ameen_tenant_id="demo-shop", http_response_status_code="200"}': `0+${good}x60` });
/** @param {number} failed @param {number} good */
const actions = (failed, good) => ({ [`ameen_action_requests_total{${SHOP}, ameen_action_outcome="failed"}`]: `0+${failed}x60`, [`ameen_action_requests_total{${SHOP}, ameen_action_outcome="executed"}`]: `0+${good}x60`, [`ameen_action_requests_total{${SHOP}, ameen_action_outcome="denied"}`]: '0+90x60' });
const MODEL = 'job="ameen", gen_ai_provider_name="near", gen_ai_request_model="now-model"';
/** @param {string} error @param {number} failed @param {number} good */
const calls = (error, failed, good) => ({ [`ameen_model_calls_total{${MODEL}, ameen_tenant_id="demo-shop", ameen_model_outcome="failed", error_type="${error}"}`]: `0+${failed}x60`, [`ameen_model_calls_total{${MODEL}, ameen_tenant_id="demo-hotel", ameen_model_outcome="served", ameen_model_fallback="false"}`]: `0+${good}x60` });
/** @param {number} other */
const fallbacks = (other) => ({ [`ameen_model_calls_total{${MODEL}, ameen_model_outcome="served", ameen_model_fallback="true"}`]: `0+${other}x90`, [`ameen_model_calls_total{${MODEL}, ameen_model_outcome="served", ameen_model_fallback="false"}`]: `0+${10 - other}x90` });
/** Told from the start with 0, and once more at half an hour. @param {string} name */
const incident = (name) => ({ [`ameen_incidents_total{${PLATFORM}, ameen_incident="${name}"}`]: '0x30 1x30', [`ameen_incidents_total{${PLATFORM}, ameen_incident="lateRequests"}`]: '0x60' });
/** @param {string} name @returns {{ fires: Day, quiet: Day }} */
const once = (name) => ({ fires: { at: '35m', series: incident(name), fires: [{ job: 'ameen', ameen_incident: name }] }, quiet: { at: '55m', series: incident(name) } });

/** @type {Readonly<Record<string, { readonly fires: Day, readonly quiet: Day, readonly fires_for_one_of_two?: Day }>>} */
export const ALERT_CASES = Object.freeze({
  AmeenTurnsFailingFast: { fires: { at: '2h', series: turns(`0+1x${HOURS}`, `0+9x${HOURS}`), fires: [OF_SHOP] }, quiet: { at: '2h', series: turns(`0+1x${HOURS}`, `0+99x${HOURS}`) } },
  AmeenTurnsFailingSlowly: { fires: { at: '7h', series: turns(`0+4x${HOURS}`, `0+96x${HOURS}`), fires: [OF_SHOP] }, quiet: { at: '7h', series: turns(`0+4x300 1200+0x180`, `0+96x${HOURS}`) } },
  AmeenTurnsLate: { fires: { at: '7h', series: times(35), fires: [OF_SHOP] }, quiet: { at: '7h', series: times(20) } },
  AmeenRequestsFailing: { fires: { at: '30m', series: requests(1, 9), fires: [{ job: 'ameen' }] }, quiet: { at: '30m', series: requests(1, 30) } },
  AmeenActionsFailing: { fires: { at: '30m', series: actions(1, 2), fires: [OF_SHOP] }, quiet: { at: '30m', series: actions(1, 9) } },
  // Every node with a worker says the same number: two of them are not twice as many.
  AmeenWritesUnfinished: { fires: { at: '30m', series: { [`ameen_actions_unfinished{${SHOP}, instance="n-1"}`]: '2x60', [`ameen_actions_unfinished{${SHOP}, instance="n-2"}`]: '2x60' }, fires: [OF_SHOP] }, quiet: { at: '30m', series: { [`ameen_actions_unfinished{${SHOP}, instance="n-1"}`]: '2x10 0x50' } } },
  AmeenModelNotAnswering: { fires: { at: '30m', series: calls('timeout', 3, 2), fires: [{ job: 'ameen', gen_ai_provider_name: 'near', gen_ai_request_model: 'now-model' }] }, quiet: { at: '30m', series: calls('budget', 3, 2) } },
  AmeenModelsSteppingIn: { fires: { at: '1h', series: fallbacks(3), fires: [{ job: 'ameen' }] }, quiet: { at: '1h', series: fallbacks(1) } },
  AmeenBudgetSpent: { fires: { at: '30m', series: calls('budget', 1, 9), fires: [OF_SHOP] }, quiet: { at: '30m', series: calls('timeout', 1, 9) } },
  AmeenLedgerDamaged: once('damagedLedgers'),
  AmeenRecordsLost: once('signInsUnrecorded'),
  AmeenDataRequestsLate: { fires: { at: '35m', series: { [`ameen_incidents_total{${PLATFORM}, ameen_incident="lateRequests"}`]: '0x30 1x30' }, fires: [{ job: 'ameen', ameen_incident: 'lateRequests' }] }, quiet: { at: '35m', series: incident('damagedLedgers') } },
  AmeenAttacksBlocked: { fires: { at: '2h', series: { [`ameen_checks_total{${SHOP}, ameen_check_name="input", ameen_check_result="rejected", ameen_check_reason="prompt_injection"}`]: '0+1x180' }, fires: [OF_SHOP] }, quiet: { at: '2h', series: { [`ameen_checks_total{${SHOP}, ameen_check_name="answer", ameen_check_result="rejected"}`]: '0+1x180' } } },
  AmeenSecurityExportFailing: { fires: { at: '40m', series: { [`ameen_security_export_failing_seconds{${SHOP}, instance="n-1"}`]: '0+60x60', [`ameen_security_export_failing_seconds{${SHOP}, instance="n-2"}`]: '0+59x60' }, fires: [OF_SHOP] }, quiet: { at: '40m', series: { [`ameen_security_export_failing_seconds{${SHOP}, instance="n-1"}`]: '0+60x20 0x40' } } },
  AmeenSecurityEventsLost: once('securityEventsLost'),
  AmeenNothingHeard: { fires: { at: '30m', series: { [`ameen_incidents_total{${PLATFORM}, ameen_incident="lateRequests"}`]: '0x10' }, fires: [{}] }, quiet: { at: '30m', series: { [`ameen_incidents_total{${PLATFORM}, ameen_incident="lateRequests"}`]: '0x60' } }, fires_for_one_of_two: { at: '30m', series: { [`ameen_incidents_total{${PLATFORM}, ameen_incident="lateRequests"}`]: '0x10', 'ameen_incidents_total{job="ameen-second", ameen_tenant_id="ameen-platform", instance="n-1", ameen_incident="lateRequests"}': '0x60' }, fires: [{ job: 'ameen' }] } },
  AmeenTelemetryLost: { fires: { at: '50m', series: { [`ameen_telemetry_lost_total{${SHOP}, ameen_telemetry_signal="traces", ameen_telemetry_loss="queue_full"}`]: '0+1x60' }, fires: [{ job: 'ameen', ameen_telemetry_signal: 'traces', ameen_telemetry_loss: 'queue_full' }] }, quiet: { at: '50m', series: { [`ameen_telemetry_lost_total{${SHOP}, ameen_telemetry_signal="traces", ameen_telemetry_loss="queue_full"}`]: '3x60' } } },
});

/** @typedef {{ readonly alert: string, readonly labels: Readonly<Record<string, string>>, readonly annotations: Readonly<Record<string, string>> }} Alert */

/** The file for `promtool test rules`; JSON is YAML too. @param {readonly Alert[]} alerts @param {string} rules the file of the rules, as seen from this one */
export function promtoolFile(alerts, rules) {
  const tests = alerts.flatMap(({ alert, labels, annotations }) => Object.entries(ALERT_CASES[alert] ?? {}).map(([which, { at, series, fires = [] }]) => ({
    name: `${alert} ${which}`,
    interval: '1m',
    input_series: Object.entries(series).map(([name, values]) => ({ series: name, values })),
    alert_rule_test: [{ eval_time: at, alertname: alert, exp_alerts: fires.map((own) => ({ exp_labels: { ...labels, ...own }, exp_annotations: annotations })) }],
  })));
  return JSON.stringify({ rule_files: [rules], evaluation_interval: '1m', tests }, null, 1);
}
