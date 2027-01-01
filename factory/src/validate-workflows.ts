import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { validate } from "./spec.ts";
import { expandWorkflowDir, listWorkflowFiles, loadWorkflowDir } from "./workflow-yaml.ts";
import { stateReferenceErrors } from "./state-refs.ts";
import { describeAgent } from "./marketplace-agents.ts";
import type { WorkflowSpec } from "./types.ts";

export interface WorkflowCheck {
  ok: boolean;
  errors: string[];
  workflows: number;
}

type AgentExists = (name: string) => boolean;

const marketplaceAgentExists: AgentExists = (name) => describeAgent(name) !== null;

/** The rules of one workflow file: its schema, its name, its descriptions and the agents and skills it names. */
function checkFile(dir: string, file: string, agentExists: AgentExists, errors: string[]): WorkflowSpec | null {
  try {
    const spec = parseYaml(fs.readFileSync(path.join(dir, file), "utf8")) as WorkflowSpec;
    const result = validate("workflow", spec);
    if (!result.valid) errors.push(...result.errors.map((e) => `${file}: ${e}`));
    if (spec.name !== file.replace(/\.ya?ml$/, "")) errors.push(`${file}: name ${spec.name} does not match the file name`);
    if (!spec.description) errors.push(`${file}: workflow has no description`);
    for (const node of spec.nodes ?? []) {
      if (!node.description) errors.push(`${file}: node ${node.id} has no description`);
      if (node.required && !node.enabledWhen) errors.push(`${file}: node ${node.id}: required is only for a switched subgraph (enabledWhen)`);
      for (const name of [node.agent, node.skill, ...(node.agents ?? []).map((a) => a.agent)]) {
        if (typeof name === "string" && !agentExists(name)) errors.push(`${file}: node ${node.id}: agent or skill ${name} is not in the marketplace`);
      }
    }
    for (const edge of spec.edges ?? []) {
      const branching = (spec.edges ?? []).filter((e) => e.from === edge.from).length > 1;
      if (branching && !edge.description) errors.push(`${file}: edge ${edge.from} -> ${edge.to} branches without a description`);
    }
    return spec;
  } catch (error) {
    errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** The workflow names the folder inlines as a group or a subgraph: their state references are checked with their parent. */
function inlinedFrom(specs: WorkflowSpec[]): Set<string> {
  return new Set(specs.flatMap((s) => (s.nodes ?? []).flatMap((n) => ((n.kind === "group" || n.kind === "subgraph") && n.workflow ? [n.workflow] : []))));
}

/** The static check of one workflow of a folder: the rules of its file, then its load and, for a root, its state references. */
export function checkWorkflow(dir: string, name: string, agentExists: AgentExists = marketplaceAgentExists): WorkflowCheck {
  const errors: string[] = [];
  const file = listWorkflowFiles(dir).find((candidate) => candidate.replace(/\.ya?ml$/, "") === name);
  if (!file) {
    return { ok: false, errors: [`no workflow file ${name}.yaml in ${dir}`], workflows: 0 };
  }
  const spec = checkFile(dir, file, agentExists, errors);
  try {
    loadWorkflowDir(dir);
    const siblings = listWorkflowFiles(dir).flatMap((other) => {
      try {
        return [parseYaml(fs.readFileSync(path.join(dir, other), "utf8")) as WorkflowSpec];
      } catch {
        return [];
      }
    });
    if (!inlinedFrom(siblings).has(name)) {
      const expanded = expandWorkflowDir(dir).get(name);
      if (expanded) errors.push(...stateReferenceErrors(expanded).map((e) => `state reference: ${e}`));
    }
  } catch (error) {
    errors.push(`load (an unknown operation or parser needs engine work): ${error instanceof Error ? error.message : String(error)}`);
  }
  return { ok: errors.length === 0, errors, workflows: spec ? 1 : 0 };
}

export function checkWorkflows(dir: string, agentExists: AgentExists = marketplaceAgentExists): WorkflowCheck {
  const errors: string[] = [];
  const files = listWorkflowFiles(dir);
  const specs: WorkflowSpec[] = [];
  for (const file of files) {
    const spec = checkFile(dir, file, agentExists, errors);
    if (spec) specs.push(spec);
  }
  try {
    loadWorkflowDir(dir);
    const inlined = inlinedFrom(specs);
    for (const [name, spec] of expandWorkflowDir(dir)) if (!inlined.has(name)) errors.push(...stateReferenceErrors(spec).map((e) => `state reference: ${e}`));
  } catch (error) {
    errors.push(`load (an unknown operation or parser needs engine work): ${error instanceof Error ? error.message : String(error)}`);
  }
  return { ok: errors.length === 0, errors, workflows: specs.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const countMode = process.argv[2] === "--count";
  const dir = path.resolve(
    (countMode ? process.argv[3] : process.argv[2]) ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "workflows"),
  );
  const result = checkWorkflows(dir);
  for (const error of result.errors) console.error(error);
  console.log(countMode ? result.workflows : result.ok ? `workflows ok: ${result.workflows} files in ${dir}` : `${result.errors.length} problems in ${dir}`);
  process.exitCode = result.ok ? 0 : 1;
}
