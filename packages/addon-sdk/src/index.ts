// Intent citation: docs/architecture/ADR-018-addon-sdk-v0.md

export type {
  AddOnAugmentorSkill,
  AddOnArtifactReference,
  AddOnConnectorDefinition,
  AddOnHookDefinition,
  AddOnEngineerSetupRunbook,
  AddOnRegistryEntry,
  AddOnRegistryReviewState,
  AddOnRegistrySource,
  AddOnManifest,
  AddOnScriptDefinition,
  AddOnSkillDefinition,
  AddOnToolDefinition,
  AddOnWorkflowBoundary,
  Capability,
  CapabilityGrant,
} from "../../../src/core/contracts";
export {
  ADDON_CAPABILITIES,
  ADDON_SDK_VERSION,
  ADDON_SERVICE_PROTOCOLS,
  type AddOnManifestSource,
  type AddOnManifestValidationResult,
  type AddOnSdkManifest,
  type AddOnValidationIssue,
} from "./contracts";
export { createAddOnRegistryEntry, createAddOnRegistrySnapshot } from "./registry";
export type { AddOnRegistryBuildInput, AddOnRegistryEntryOptions, AddOnRegistrySnapshot } from "./registry";
export { createAddOnSurfaceDockRoutes } from "./surface-routing";
export type { AddOnSurfaceDockRoute } from "./surface-routing";
export { assertValidAddOnManifest, validateAddOnManifest } from "./validation";
export { buildWorkerKey, shouldRebindWorker, validateRuntimeIsolationForManifest } from "./isolation";
export type { IsolationCheckError, IsolationCheckResult, WorkerKey } from "./isolation";
export {
  classifyAddOnToolName,
  isAddOnToolNameAllowed,
  NATIVE_TOOL_CAPABILITIES,
  NATIVE_TOOL_RESERVED_LITERALS,
} from "./native-tools";
export type { NativeToolNameClassification, NativeToolNameKind } from "./native-tools";
export { diffAddOnManifest } from "./permission-diff";
export type {
  AddOnPermissionDelta,
  AddOnPermissionDeltaEntry,
  AddOnPermissionDeltaKind,
  AddOnPermissionDeltaSeverity,
} from "./permission-diff";
