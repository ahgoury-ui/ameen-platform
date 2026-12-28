/** Looks through a plan or a state of OpenTofu for what must never be in one: a secret, or something that makes one. */

/** What makes a secret, or carries one into the state, by the way it works. */
const MAKERS = /^(random_(password|string|bytes|id)|tls_private_key|.*_(access_key|service_account_key|iam_service_specific_credential)|google_sql_user|google_secret_manager_secret_version(_access)?|google_secret_manager_regional_secret_version|aws_secretsmanager_(secret_version|random_password)|aws_ssm_parameter|azurerm_key_vault_(secret|certificate|key)|azuread_application_password)$/;
/** Names of fields that hold a secret where they hold anything. */
const FIELDS = /(^|_)(password|secret_data|secret_string|secret_binary|private_key|client_secret|connection_string|shared_key|token|access_key)$/;

/** @typedef {{ readonly address: string, readonly type: string, readonly name: string, readonly mode: string, readonly values?: unknown }} Resource */

/** @param {any} module @returns {Resource[]} */
const resourcesOf = (module) => (module === undefined ? [] : [...(module.resources ?? []), ...(module.child_modules ?? []).flatMap(resourcesOf)]);

/** The files of the operator, which Container Apps can mount only as if they were secrets. */
const FILES = new Set(['settings', 'model-routes', 'pack-keys']);

/** @param {any} value @param {string} path @returns {string[]} */
function fields(value, path) {
  if (typeof value !== 'object' || value === null) return [];
  // What names a place in a vault and has a value as well holds that secret itself.
  if ('key_vault_secret_id' in value && value.value && !FILES.has(value.name)) return [`${path}.value`];
  return Object.entries(value).flatMap(([name, inner]) => [...(FIELDS.test(name) && typeof inner === 'string' && inner !== '' ? [`${path}.${name}`] : []), ...fields(inner, `${path}.${name}`)]);
}

/**
 * Every place where a secret is or could be. `written` names the resources that carry files without a secret.
 * @param {any} found what `tofu show -json` or a verbose test gives
 * @param {{ readonly planted?: string | undefined, readonly written?: string | undefined }} [options]
 * @returns {string[]}
 */
export function secretsIn(found, { planted, written } = {}) {
  const resources = resourcesOf((found.planned_values ?? found.values)?.root_module);
  // What a module reads is in the state as well.
  const read = resourcesOf(found.prior_state?.values?.root_module).filter(({ mode }) => mode === 'data');
  const said = [...resources, ...read].filter(({ address }) => written === undefined || !address.startsWith(`${written}[`)).flatMap(({ address, type, values }) => [...(MAKERS.test(type) ? [`${address}: a ${type} puts a secret into the state`] : []), ...fields(values, address).map((path) => `${path} has a value`)]);
  if (planted !== undefined && JSON.stringify(found).includes(planted)) said.push('the planted secret is in it');
  return said;
}
