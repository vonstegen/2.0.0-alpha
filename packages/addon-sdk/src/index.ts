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
  MANIFEST_SIGNATURE_ALGORITHM,
  type AddOnManifestSignature,
  type AddOnManifestSource,
  type AddOnManifestValidationResult,
  type AddOnSdkManifest,
  type AddOnValidationIssue,
} from "./contracts";
export { createAddOnRegistryEntry, createAddOnRegistrySnapshot, detectRegistryIdCollisions } from "./registry";
export type {
  AddOnRegistryBuildInput,
  AddOnRegistryEntryOptions,
  AddOnRegistryIdCollision,
  AddOnRegistrySnapshot,
} from "./registry";
export {
  createAddOnRailMenus,
  createAddOnSurfaceDockRoutes,
  createRosHarnessMenu,
  createShellRailMenus,
  ROS_HARNESS_MENU_ID,
} from "./surface-routing";
export type {
  AddOnRailMenu,
  AddOnSurfaceDockRoute,
  NativeToolRailEntry,
  NativeToolSupersede,
} from "./surface-routing";
export {
  ADDON_CATEGORY_BLUEPRINT,
  ADDON_RUNTIME_TYPE_BLUEPRINT,
  G0_HARNESS_TOOL_CATALOG,
  G0_HARNESS_TOOL_NAMES,
  GROUND_ZERO_INVARIANT,
  ROS_ARCHITECTURE_VOCABULARY,
  ROS_FUSED_CORE,
  ROS_SCOPING,
  railMenuKindForCategory,
} from "./architecture";
export type {
  AddOnCategoryBlueprint,
  AddOnRailMenuKind,
  AddOnRuntimeTypeBlueprint,
  G0HarnessTool,
} from "./architecture";
export {
  assertValidAddOnManifest,
  canonicalizeManifestBody,
  resolveRuntimeShellVersion,
  signManifest,
  validateAddOnManifest,
  validateAddOnRuntimeBlocks,
  validateManifestSignature,
  validateManifestVersionRange,
  verifyManifestSignature,
} from "./validation";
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
