import type { GateMap, GateOptions, GateRule, GateSelection, PathDecision } from "./gate-tier";

export const RELEASE_TAG: RegExp;
export function globToRegExp(glob: string): RegExp;
export function gateRuleForPath(path: string, map: GateMap): GateRule | undefined;
export function isTestSupportPath(path: string): boolean;
export function isGateDependencyPath(path: string): boolean;
export function classifyPath(path: string, map: GateMap): PathDecision;
export function selectGate(changedPaths: readonly string[], map: GateMap, options?: GateOptions): GateSelection;
