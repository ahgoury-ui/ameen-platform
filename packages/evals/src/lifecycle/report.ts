/**
 * The report of a step: what was examined, of which model, with which packs and which engine, and
 * what was found. It is signed with the key of the ledger, and counts only for exactly what it
 * names. It holds counts, names of cases of the packs and verdicts, and nothing of any customer.
 */
import { ErrorCodes, PlatformError, canonicalJson, type CryptoRegistry, type JsonObject, type JsonValue, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { RolloutSettings } from '@ameen/model-gateway';
import { checkOwnSignature, importVerifyKeys, type LedgerSignature, type LedgerSigner } from '@ameen/trust';
import type { PackOutcome } from '../gate.js';
import type { ModelIdentity, ReportRef, Tallies } from './types.js';

export const REPORT_FORMAT = 'ameen-model-report/1';
const REPORTS = 'models.reports';

export interface ModelReport {
  readonly format: typeof REPORT_FORMAT;
  readonly id: string;
  readonly kind: ReportRef['kind'];
  /** The way into service it is about, so that it says nothing about another try. */
  readonly rollout: string;
  readonly model: ModelIdentity;
  /** The model in service it was compared with. */
  readonly beside?: ModelIdentity;
  /** Digest of the instructions and the version of the engine the model worked under. */
  readonly engine: string;
  readonly madeAt: string;
  readonly passed: boolean;
  readonly problems: readonly string[];
  readonly packs?: readonly PackOutcome[];
  /** Every sample, and those that count when no tenant speaks for the others. */
  readonly samples?: Tallies;
  readonly evenly?: Tallies;
  readonly settings?: RolloutSettings;
  /** What the operator lowered since the trial began, and what it was judged by instead. */
  readonly lowered?: { readonly minTenants: number };
}

export interface SignedReport {
  readonly report: ModelReport;
  readonly signature: LedgerSignature;
}

/** `unchecked`: the keys to check it with are away. That says nothing about the report, and it counts as little as one that is not valid. */
export type Signed = 'valid' | 'not_valid' | 'unchecked';

export interface ReportShelf {
  /** Signs a report and keeps it. */
  put(report: ModelReport): Promise<ReportRef>;
  /** As it is stored, whether or not its signature holds. */
  get(id: string): Promise<(SignedReport & { readonly valid: boolean }) | undefined>;
  /** As `get`, for somebody who only looks: that a signature cannot be checked now is an answer, and no failure. */
  look(id: string): Promise<(SignedReport & { readonly valid: boolean; readonly signed: Signed }) | undefined>;
  /** The report, only when its signature holds and it is the one that was asked for: this kind, for this way into service of this model. */
  sound(ref: ReportRef, about: { readonly rollout: string; readonly fingerprint: string }): Promise<ModelReport | undefined>;
  drop(id: string): Promise<void>;
}

const plain = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;

export function createReportShelf({ documents, scope, signer, crypto }: { readonly documents: StoragePort['documents']; readonly scope: TenantScope; readonly signer: LedgerSigner; readonly crypto: CryptoRegistry }): ReportShelf {
  async function valid({ report, signature }: SignedReport, id: string): Promise<boolean> {
    try {
      checkOwnSignature(signature, canonicalJson(plain(report)), importVerifyKeys(crypto, await signer.publicKeys()), crypto, report.madeAt);
      return report.format === REPORT_FORMAT && report.id === id;
    } catch (error) {
      if (error instanceof PlatformError && error.code === ErrorCodes.UNAVAILABLE) throw error;
      return false;
    }
  }
  const stored = async (id: string): Promise<SignedReport | undefined> => (await documents.get(scope, REPORTS, id))?.value as unknown as SignedReport | undefined;
  const get: ReportShelf['get'] = async (id) => {
    const found = await stored(id);
    return found && { report: found.report, signature: found.signature, valid: await valid(found, id) };
  };
  return {
    get,
    async look(id) {
      const found = await stored(id);
      if (!found) return undefined;
      // Only the keys being away is thrown.
      const signed = await valid(found, id).then((holds): Signed => (holds ? 'valid' : 'not_valid'), (): Signed => 'unchecked');
      return { report: found.report, signature: found.signature, valid: signed === 'valid', signed };
    },
    async put(report) {
      const signature = await signer.sign(canonicalJson(plain(report)), report.madeAt);
      await documents.put(scope, REPORTS, report.id, plain({ report, signature }) as JsonObject, { ifVersion: 0 });
      return { kind: report.kind, id: report.id, passed: report.passed };
    },
    async sound({ id, kind, passed }, { rollout, fingerprint }) {
      const found = await get(id);
      if (!found?.valid) return undefined;
      const { report } = found;
      return report.kind === kind && report.passed === passed && report.rollout === rollout && report.model.fingerprint === fingerprint ? report : undefined;
    },
    drop: async (id) => void (await documents.delete(scope, REPORTS, id)),
  };
}
