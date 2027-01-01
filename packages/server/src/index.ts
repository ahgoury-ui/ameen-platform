/**
 * @ameen/server: the composition root and one process of the platform. It reads the configuration,
 * gives the modules to each other, serves the public API and the widget, runs the worker, and stops
 * without losing a turn. See docs/guides/server.md.
 */
export { startServer, type PlatformServer, type ServerOptions } from './server.js';
export type { ConnectorParts, OwnConnectors } from './own-connectors.js';
export { runServer, type RunOptions } from './run.js';
export { startReader, type ReaderService, type ReaderServiceOptions } from './reader/service.js';
/** For whoever plays a customer who speaks: tests, the demonstration. */
export { madeUpSound, saidIn } from './voice/offline.js';
export { RESERVED_TENANT } from './platform-log.js';
export { makeSigningKeys } from './secrets.js';
export { parseSigningKeySet, signerFromSecret, signerOver, type SigningKeySet } from './signing.js';
export { changeSigningKeys, forgetSigningKey, publicSigningKeys, retireSigningKey, type SigningKeyFile } from './signing-change.js';
export { createLog, type Log, type LogFields, type LogLevel } from './log.js';
export type { Counters } from './monitor.js';
export type { Modules } from './modules.js';
export type { PlatformMode } from './platform-mode.js';
export type { IdentityReads } from './identity-reads.js';
export type { OperatorSettings, SecretStoreSetting } from './settings.js';
export type { WebLimits, WebSettings, WebSettingsStore } from './web-settings.js';
export { createExaminationWorld, createExaminer, engineDigest, packIdentity, type ExaminationOptions, type ExaminationWorld } from './examination.js';
export { takeBackup, type BackupOptions, type BackupTaken } from './backup/backup.js';
export { restoreBackup, type RestoreDone, type RestoreOptions } from './backup/restore.js';
export { runBackup, runRestore } from './backup/programs.js';
