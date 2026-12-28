export const performanceLaneManifest: string;

export interface PerformanceLaneConfig {
  files: string[];
  triggers: string[];
}

export function loadPerformanceLaneConfig(file?: URL, configDirectory?: URL): PerformanceLaneConfig;
