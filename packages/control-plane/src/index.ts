/**
 * Control plane: the admin API over what the other modules hold. It decides who may ask for what,
 * and nothing about how a request arrives: the server signs the caller in, finds the tenant by the
 * host name, and hands both over. See docs/guides/control-plane.md.
 */
import { permissionsOf, type Permission } from '@ameen/identity';
import { ErrorCodes, PlatformError, bindTenantIterable, isTrialId, isoTimestamp, type JsonObject, type JsonValue, type Principal, type TenantScope } from '@ameen/kernel';
import type { ApprovalCheck, ChangeKind } from '@ameen/policy';
import { archiveKind } from './archive/archive.js';
import { MAX_BUNDLE_CHARS } from './bundle/format.js';
import { createBundles } from './bundle/import.js';
import { createConnecting } from './connect/service.js';
import { actorOf, type ControlPlaneDeps } from './deps.js';
import { createEffects } from './effects/index.js';
import { createFigures } from './figures/index.js';
import { Input } from './input.js';
import { personDigest, tenantKinds } from './kinds.js';
import { maskAnswer } from './mask.js';
import { knowledgeKinds } from './knowledge/kinds.js';
import { createTenantUsage } from './metering/usage.js';
import { createPlatformKinds } from './platform/kinds.js';
import { createTenants } from './platform/tenants.js';
import { Download, type Route } from './route.js';
import { createMatcher, tableOf } from './routes.js';
import { createTrials, type Trials } from './trials/index.js';
import { mayInTrial } from './trials/may.js';
import { createOpening } from './trials/opening.js';

export interface AdminRequest {
  readonly level: Route['level'];
  readonly method: string;
  /** Below the API's prefix. */
  readonly path: string;
  /** The query of a GET, or the parsed body. */
  readonly input: unknown;
  /** The tenant of the host name, whose flow is running; at the platform's host its reserved scope, outside every flow. */
  readonly scope: TenantScope;
  readonly by: Principal;
}

export interface ControlPlane {
  /** Every endpoint: for the description of the API, and for tests that try each of them. */
  readonly routes: readonly Route[];
  /** The kinds of change this module adds. The composition root registers them with the approvals. */
  readonly kinds: readonly ChangeKind[];
  /** What must hold before rules are approved. The composition root gives it to the policy module. */
  readonly beforeRules: ApprovalCheck;
  /** Whether a path is one of the API's at this level. */
  knows(level: Route['level'], path: string): boolean;
  /** How long the body of a request may be. */
  bodyLimit(level: Route['level'], method: string, path: string): number;
  /** Removes what the platform kept for requests that are over: carried out, refused or run out. */
  tidy(): Promise<number>;
  /** Removes what was kept for requests of this tenant that nobody waits for any more. Within the tenant's own context. */
  tidyTenant(scope: TenantScope): Promise<number>;
  /** Counts what came in for the views of cost and quality. Within the tenant's own context. */
  tendFigures(scope: TenantScope): Promise<void>;
  /** Counts what every tenant used, closes months that are over, and goes on with invoices, until it is told to stop. Outside every tenant's flow. */
  tendUsage(stopped?: () => boolean): Promise<void>;
  /** Trials that nobody of the operator's makes. Outside every tenant's flow. */
  readonly trials: Trials;
  /** Serves one request, or throws: `not_found`, `forbidden`, `validation_failed` and what the modules throw. */
  handle(request: AdminRequest): Promise<JsonValue | Download>;
}

const BODY_BYTES = 512 * 1024;
/** A bundle, in which a character may take up to three bytes. */
const LARGE_BYTES = 3 * MAX_BUNDLE_CHARS;

/** The permission the caller holds, or the first that would do: that one is then refused, and the refusal recorded. */
function wantedOf(route: Route, held: ReadonlySet<Permission>): Permission | undefined {
  return route.permission === 'signed-in' ? undefined : (route.permission.find((permission) => held.has(permission)) ?? route.permission[0]);
}

/** Everything behind the endpoints, and the table of them. */
function partsOf(deps: ControlPlaneDeps) {
  const tenants = createTenants(deps);
  const bundles = createBundles(deps);
  const usage = createTenantUsage(deps, tenants);
  const platformKinds = createPlatformKinds(deps, tenants, bundles, usage);
  const trials = createTrials(deps, { tenants, usage, kinds: platformKinds });
  const opening = createOpening(deps, { book: trials.book, catalogue: platformKinds.catalogue, tenants });
  const connecting = createConnecting(deps, bundles.parts);
  const figures = createFigures(deps);
  const effects = createEffects(deps);
  const table = tableOf(deps, { tenants, bundles, platformKinds: { ...platformKinds, contents: { ...platformKinds.contents, ...opening.contents } }, trials, opening, connecting, figures, effects, usage });
  return { table, platformKinds, bundles, connecting, figures, effects, usage, trials, opening };
}

export function createControlPlane(deps: ControlPlaneDeps): ControlPlane {
  const { identity, trust, clock } = deps;
  const { table, platformKinds, bundles, connecting, figures, effects, usage, trials, opening } = partsOf(deps);
  const match = createMatcher(table);

  /** Reading what is held about people is itself on record, before it is shown. */
  async function noteReading({ scope, by, input }: AdminRequest, route: Route, item: string | undefined, clear: boolean): Promise<void> {
    if (!route.personal) return;
    const { subjectId } = (input ?? {}) as { readonly subjectId?: unknown };
    const data: JsonObject = { what: route.personal.what, route: `${route.method} ${route.path}`, masked: !clear, ...(item === undefined ? {} : { item }), ...(typeof subjectId === 'string' ? { person: await personDigest(deps, scope, subjectId) } : {}) };
    await trust.ledger.append(scope, { type: 'admin.personal_data.read', actor: actorOf(by), subject: `admin:${route.section}`, data, occurredAt: isoTimestamp(clock) });
  }

  return Object.freeze({
    routes: table,
    beforeRules: effects.check,
    kinds: Object.freeze([...tenantKinds(deps), archiveKind, ...knowledgeKinds(deps), bundles.kind, connecting.publishing.kind, ...platformKinds.kinds, opening.kind]),
    bodyLimit(level: Route['level'], method: string, path: string) {
      const found = match(level, method, path);
      return typeof found === 'object' && found.route.large === true ? LARGE_BYTES : BODY_BYTES;
    },
    knows: (level: Route['level'], path: string) => match(level, 'GET', path) !== undefined,
    tidy: () => platformKinds.shelf.tidy(),
    tidyTenant: (scope: TenantScope) => connecting.publishing.tidy(scope),
    tendFigures: (scope: TenantScope) => figures.tend(scope),
    trials,
    tendUsage: (stopped?: () => boolean) => usage.tend(stopped),
    async handle(request: AdminRequest): Promise<JsonValue | Download> {
      const { level, method, path, scope, by } = request;
      // A customer, an API key and an agent have no business here, whatever roles they were given.
      if (by.kind !== 'staff') throw new PlatformError(ErrorCodes.FORBIDDEN, 'control plane: this is for staff who signed in themselves', { details: { reason: 'not_staff' } });
      const found = match(level, method, path);
      if (found === undefined || found === 'other_method') throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such endpoint', { details: { reason: found ?? 'no_such_endpoint' } });
      const { route, params } = found;
      if (isTrialId(scope.tenantId) && !mayInTrial(route)) throw new PlatformError(ErrorCodes.FORBIDDEN, 'control plane: this is not part of a trial', { details: { reason: 'trial' } });
      const held = permissionsOf(by.roles);
      const wanted = wantedOf(route, held);
      if (wanted !== undefined) await identity.authorize(scope, by, wanted);
      const input = new Input(route.input, request.input ?? {});
      const { personal } = route;
      const holds = personal === undefined || held.has(personal.clearWith);
      if (!personal?.ifYours) await noteReading(request, route, params['id'], holds);
      const given = (await route.run({ scope, by, params, input, holds: (permission) => held.has(permission) })) ?? {};
      // It is made while it is sent, when this call is long over: it goes on as the tenant's.
      if (given instanceof Download) return new Download(given.name, bindTenantIterable(given.body));
      const answer = JSON.parse(JSON.stringify(given)) as JsonValue;
      const clear = holds && (!personal?.ifYours || (answer as JsonObject)['yours'] === true);
      if (personal?.ifYours && !clear) await noteReading(request, route, params['id'], false);
      return clear ? answer : maskAnswer(answer);
    },
  } satisfies ControlPlane);
}

export { NO_FRAMEWORKS, loadFrameworks, readFrameworks, standingOf, type Control, type Framework, type FrameworkRow, type Frameworks } from './evidence/frameworks.js';
export { Download, SECTIONS, type Method, type Route, type Section } from './route.js';
export { describeRoutes } from './describe.js';
export type { FieldKind, Shape } from './input.js';
export { MASKED, maskAnswer } from './mask.js';
export type { ControlPlaneDeps, PlatformSwitchPort, WebSettingsPort } from './deps.js';
export { BUNDLE_FORMAT, MAX_BUNDLE_CHARS, type Bundle } from './bundle/format.js';
export { CONSENT_KIND, MODELS_KIND, RETENTION_KIND } from './kinds.js';
export { ANSWER_KIND, SOURCE_KIND } from './knowledge/kinds.js';
export { CONNECT_KIND } from './connect/publish.js';
export { SANDBOX_CUSTOMER, type SandboxInput, type SandboxPort, type SandboxReply, type SandboxTurn } from './connect/sandbox.js';
export { ARCHIVE_KIND } from './archive/archive.js';
export { EFFECTS_NAMESPACE, type EffectState } from './effects/index.js';
export type { Effect } from './effects/effect.js';
export { fateOf } from './archive/groups.js';
export { IMPORT_KIND } from './bundle/import.js';
export { createMetering, type Metering, type MeteringDeps } from './metering/index.js';
export { CLOSE_AFTER_MS, METERING } from './metering/meter.js';
export { INVOICES, SENDING_MS, type Invoice } from './metering/invoices.js';
export { FEATURES, linesOf, readPlan, usedOf, type Line, type Lines, type Plan, type PlanVersion } from './metering/plans.js';
export { PLANS, PLAN_KIND, TENANT_PLAN } from './platform/plans.js';
export { TRIAL_ADDRESSES, TRIAL_COUNTS, TRIAL_LINKS, TRIALS, SIGN_UP_STATE } from './trials/records.js';
export { TRIAL_ENDED } from './trials/end.js';
export { TRIAL_OPENED } from './trials/make.js';
export { SIGN_UP_OPEN } from './trials/opening.js';
export { mayInTrial } from './trials/may.js';
export type { Answered, Offer, Trials } from './trials/index.js';
export type { SignUp, SignUpSettings } from './trials/settings.js';
export { MODEL_ADVANCE } from './platform/models.js';
export { LEDGER_RECOVER, QUIET_MS, TENANT_ERASE, TENANT_IDENTITY, TENANT_RESTORE } from './platform/kinds.js';
