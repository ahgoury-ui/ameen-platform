/** The record of a tenant as an operator writes it, checked: the store takes any. */
import { AUTONOMY_LEVELS, ErrorCodes, isPlatformError, isRegionAllowed, isTenantId, type JsonObject, type Tenant } from '@ameen/kernel';
import { readPackReference } from '@ameen/packs';
import type { ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';

const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;
const REGION = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FIELDS = ['displayName', 'mode', 'status', 'residency', 'autonomyCeiling', 'defaultLocale', 'locales', 'packIds', 'privacy'];

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const texts = (value: unknown, pattern: RegExp, most: number): value is string[] => Array.isArray(value) && value.length <= most && new Set(value).size === value.length && value.every((item) => typeof item === 'string' && pattern.test(item));
const exactly = (value: JsonObject, names: readonly string[]): boolean => Object.keys(value).sort().join() === [...names].sort().join();

export function checkTenantId(id: string): Tenant['id'] {
  if (!isTenantId(id)) throw invalid('the id of a tenant is lowercase letters, digits and hyphens');
  return id;
}

function checkResidency(value: unknown, region: string | undefined): Tenant['residency'] {
  if (!isObject(value) || !exactly(value, ['restrict', 'home', 'allowed']) || typeof value['restrict'] !== 'boolean' || typeof value['home'] !== 'string' || !REGION.test(value['home']) || !texts(value['allowed'], REGION, 64)) throw invalid('residency has restrict, home and allowed');
  const residency = value as unknown as Tenant['residency'];
  if (region !== undefined && !isRegionAllowed(residency, region)) throw invalid(`the data of this tenant may not be in ${region}, where this deployment runs`);
  return residency;
}

/** What an operator may set, without the times. `validation_failed` for anything else. Whether the packs can be served together is asked of the registry (`checkServed`). */
export function checkTenantRecord({ region }: Pick<ControlPlaneDeps, 'region'>, value: JsonObject): Omit<Tenant, 'id' | 'createdAt' | 'updatedAt'> {
  if (!exactly(value, FIELDS)) throw invalid(`a tenant has exactly ${FIELDS.join(', ')}`);
  const { displayName, mode, status, residency, autonomyCeiling, defaultLocale, locales, packIds, privacy } = value;
  if (typeof displayName !== 'string' || displayName.trim() === '' || displayName.length > 200) throw invalid('displayName is a text of up to 200 characters');
  if (mode !== 'demo' && mode !== 'live') throw invalid('mode is demo or live');
  if (status !== 'provisioning' && status !== 'active' && status !== 'suspended') throw invalid('status is provisioning, active or suspended');
  if (!(AUTONOMY_LEVELS as readonly unknown[]).includes(autonomyCeiling)) throw invalid('there is no such autonomy level');
  if (!texts(locales, LOCALE, 40) || locales.length === 0 || typeof defaultLocale !== 'string' || !locales.includes(defaultLocale)) throw invalid('locales lists the languages, the default one among them');
  if (!isObject(privacy) || !exactly(privacy, ['anonymiseModelInput']) || typeof privacy['anonymiseModelInput'] !== 'boolean') throw invalid('privacy has anonymiseModelInput');
  if (!Array.isArray(packIds) || packIds.length > 32 || packIds.some((reference) => readPackReference(reference) === undefined)) throw invalid('packIds names packs, as id or id@version');
  if (new Set(packIds.map((reference) => readPackReference(reference)?.id)).size !== packIds.length) throw invalid('packIds names each pack once');
  return { displayName: displayName.trim(), mode, status, residency: checkResidency(residency, region), autonomyCeiling: autonomyCeiling as Tenant['autonomyCeiling'], defaultLocale, locales, packIds: packIds as string[], privacy: { anonymiseModelInput: privacy['anonymiseModelInput'] } };
}

/** The packs are loaded here and can be served together, as the registry itself would build them: otherwise the tenant would be out of service from the moment it is written. */
export async function checkServed({ registry }: Pick<ControlPlaneDeps, 'registry'>, packIds: readonly string[]): Promise<void> {
  try {
    await registry.tryPacks(packIds);
  } catch (error) {
    if (isPlatformError(error) && error.code === ErrorCodes.UNAVAILABLE) throw invalid(error.message);
    throw error;
  }
}
