/**
 * @ameen/trust: the audit ledger with signed checkpoints and receipts, consent, retention and
 * data-subject requests, and the offline verifier of an exported ledger. See docs/guides/trust.md.
 */
import { createIdGenerator, cryptoRegistry, systemClock, type DataSubjectSource, type ErasurePort, type IdGenerator, type RetentionTarget, type TenantKeysPort } from '@ameen/kernel';
import { personNames, type PersonNames } from './persons.js';
import { createConsentRegister, type ConsentRegister } from './consent.js';
import { createAuditLedger, type AuditLedger, type AuditLedgerOptions } from './ledger.js';
import { createErasures } from './erasures.js';
import { checkSources, createDataSubjectRequests, type DataSubjectRequests } from './requests.js';
import { checkTargets, createRetention, type Retention } from './retention.js';
import { builtInTargets, consentSource, ledgerSource, type TurnsOf } from './sources.js';

export * from './format.js';
export { availableSigningAlgorithms, checkOwnSignature, checkSignature, createLocalSigner, importVerifyKeys, keysToCheck } from './signer.js';
export type { KeyName } from './signing-keys.js';
export { createServiceSigner, type ServiceSignerOptions, type SignerNotice } from './service-signer.js';
export { timedMessage, validAt, type KeyValidity } from './key-validity.js';
export type { LedgerSigner, LocalSignerOptions } from './signer.js';
export { ChainVerifier, verifyChain } from './verify.js';
export type { ChainExpectation, Finding, FindingCode, LedgerVerification, VerifierOptions } from './verify.js';
export { ExportVerifier, verifyLedgerExport } from './verify-export.js';
export type { ExportVerifierOptions } from './verify-export.js';
export { runsSaid, wrongIn, type Verdict } from './said.js';
export type { FindingRun } from './finding-runs.js';
export { MANIFEST, PARCEL_FORMAT, SIGNATURE, jsonBytes, jsonLines, sealParcel, type ParcelHead, type ParcelManifest, type SealOptions } from './parcel/seal.js';
export { MOST_FILE_BYTES, readTar, tarEnd, tarFile, type TarFile } from './parcel/tar.js';
export { compareMissing, compareRecords, verifyParcel, type MissingRecords, type ParcelFinding, type ParcelVerification, type ParcelVerifierOptions } from './parcel/verify-parcel.js';
export { LEDGER_STREAM, STATE_NAMESPACE } from './targets.js';
export type { LedgerScope, PlatformEventLog } from './targets.js';
export * from './metering/count.js';
export { NO_CHANNEL, NO_FIGURES, endOf, isPeriod, periodAfter, periodOf, type Figures, type ModelsCounted } from './metering/figures.js';
export { CLOCKS_MS, Marks } from './metering/marks.js';
export { Recounter, type CountedPeriod, type Recount } from './metering/recount.js';
export { tenantTurnClaim, type TurnClaim } from './turns.js';
export { createAuditLedger } from './ledger.js';
export type { AuditLedger, AuditLedgerOptions, LedgerPage } from './ledger.js';
export type { LedgerVerifyOptions } from './stored.js';
export type { LedgerDamage, LedgerRecovery } from './recovery.js';
export type { LedgerPurgeResult } from './purge.js';
export { RECEIPT_INDEX } from './receipts.js';
export { CONSENT_ACTIVE, CONSENT_RECORDS, CONSENT_VERSIONS, createConsentRegister } from './consent.js';
export { personNames, pseudonymOf, subjectDigest, type PersonDigest, type PersonNames } from './persons.js';
export type { ConsentGrant, ConsentOptions, ConsentRecord, ConsentRegister, ConsentVersion, ConsentVersionStatus } from './consent.js';
export { PURGE_QUEUE, createRetention } from './retention.js';
export type { Retention, RetentionOptions, RetentionRun, RetentionSchedule } from './retention.js';
export { ERASURES, createErasures, type Erasures } from './erasures.js';
export type { DataSubjectSource, RetentionTarget } from '@ameen/kernel';
export { REQUESTS, REQUEST_TYPES, createDataSubjectRequests } from './requests.js';
export type { DataSubjectRequest, DataSubjectRequests, Fulfilment, RequestClock, RequestNote, RequestStatus, RequestType, RequestsOptions } from './requests.js';
export { builtInTargets, consentSource, ledgerSource, type TurnsOf } from './sources.js';

export interface TrustOptions extends AuditLedgerOptions {
  readonly ids?: IdGenerator;
  /** Days from the receipt of a data-subject request to its deadline. Default 30. */
  readonly responseDays?: number;
  /** Where other packages hold personal data: asked for access requests, told to erase. */
  readonly sources?: readonly DataSubjectSource[];
  /** What other packages keep for a limited time. They run before trust's own targets. */
  readonly targets?: readonly RetentionTarget[];
  readonly turnsOf?: TurnsOf;
  /** The keys of each tenant: with them a person is named in the ledger by a keyed digest, which nobody can compute from a guessed customer number. */
  readonly keys?: Pick<TenantKeysPort, 'digest'>;
}

/** Where the other packages hold personal data, and what they keep for a limited time. */
export interface Keeping {
  readonly sources?: readonly DataSubjectSource[];
  readonly targets?: readonly RetentionTarget[];
  /** The turns that are known to be a person's, so that an access request finds the entries of the ledger about them. */
  readonly turnsOf?: TurnsOf;
}

export interface Trust {
  readonly ledger: AuditLedger;
  readonly consent: ConsentRegister;
  readonly requests: DataSubjectRequests;
  readonly retention: Retention;
  /** For whoever keeps something about a person: keeps their work from undoing an erasure. */
  readonly erasures: ErasurePort;
  /** How a person is named in the ledger, now and before. */
  readonly persons: PersonNames;
  /** For the composition root, before anything is served: the packages that keep personal data are made after trust, because they write to its ledger. */
  register(keeping: Keeping): void;
}

/** Everything trust offers, wired together over one storage port and one signer. Called by the composition root. */
export function createTrust(options: TrustOptions): Trust {
  const { storage, clock, crypto } = options;
  const shared = { storage, ...(clock ? { clock } : {}), ...(crypto ? { crypto } : {}) };
  const ledger = createAuditLedger(options);
  const erasures = createErasures({ storage, crypto: crypto ?? cryptoRegistry, now: () => (clock ?? systemClock).now() });
  const persons = personNames(crypto ?? cryptoRegistry, options.keys);
  const consent = createConsentRegister({ ...shared, ledger, erasures, persons });
  let turnsOf = options.turnsOf;
  const sources = [consentSource(consent), ledgerSource(ledger, crypto, async (scope, subjectId) => (await turnsOf?.(scope, subjectId)) ?? [], persons), ...(options.sources ?? [])];
  const ids = options.ids ?? createIdGenerator(clock ? { clock } : {});
  const requests = createDataSubjectRequests({ ...shared, ledger, sources, ids, erasures, persons, ...(options.responseDays === undefined ? {} : { responseDays: options.responseDays }) });
  const targets = [...(options.targets ?? []), ...builtInTargets({ storage, ledger, consent, requests })];
  const retention = createRetention({ storage, ledger, targets, ...(clock ? { clock } : {}) });
  return Object.freeze({
    ledger, consent, requests, retention, erasures, persons,
    register(keeping: Keeping) {
      const more = { sources: [...sources, ...(keeping.sources ?? [])], targets: [...(keeping.targets ?? []), ...targets] };
      checkSources(more.sources);
      checkTargets(more.targets);
      sources.push(...(keeping.sources ?? []));
      // Before trust's own: the ledger, which reports on the others, goes last.
      targets.unshift(...(keeping.targets ?? []));
      turnsOf = keeping.turnsOf ?? turnsOf;
    },
  });
}
