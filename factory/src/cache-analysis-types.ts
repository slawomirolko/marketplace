export interface StageSpec {
  name: string;
  args: string[];
  logFile: string;
  mirrorDir: string;
  stateDir: string;
  stage: string;
  runId: string;
  projectId: string;
}

export interface StageMeasurement {
  systemChars: number;
  toolCount: number;
  requestBytes: number;
}

export type RecoverWithIds = (projectId: string, liveRunIds: string[]) => string[] | Promise<string[]>;
export type RecoverWithInput = (input: { projectId: string; live: readonly string[] }) => readonly string[] | Promise<readonly string[]>;

export interface AnalysisRunner {
  available?: () => boolean | Promise<boolean>;
  imageComponent?: () => string | Promise<string>;
  pull?: () => void | Promise<void>;
  ensureImage?: () => string | Promise<string>;
  fingerprint?: (projectDir: string, image?: string) => string | Promise<string>;
  runStage: (spec: StageSpec) => StageMeasurement | Promise<StageMeasurement>;
  remove?: (name: string) => void | Promise<void>;
  stopRun?: (input: { projectId: string; runId: string; stages: readonly string[] }) => void | Promise<void>;
  recover?: RecoverWithIds | RecoverWithInput;
}

export interface StartAnalysisInput {
  projectDir: string;
  workflow: string;
  tool: "opencode" | "codex";
  consent: string;
  projectId?: string;
}

export interface DockerStageInput {
  projectId: string;
  runId: string;
  stage: string;
  runDir: string;
  cacheDir: string;
  opencodeBin: string;
  uid: number;
  gid: number;
  agent: string;
  model: string;
  mcpPaths: string[];
  port?: number;
  mcpServers?: number;
}

export interface DockerStage {
  name: string;
  args: string[];
  logFile: string;
  mirrorDir: string;
  stateDir: string;
}

export interface StepAudit {
  blocks: readonly { id: string; layer?: string; agents?: readonly string[] }[];
}

export interface LiveAnalysis {
  runId: string;
  projectId: string;
  projectDir: string;
  workflow: string;
  tool: string;
  status: "running";
}
