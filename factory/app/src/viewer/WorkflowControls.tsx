import { useState } from "react";
import type { StaleWorkflow, Workflow } from "../types.ts";
import type { WorkflowNote } from "./useFactoryData.ts";
import { WorkflowOptions } from "./WorkflowOptions.tsx";
import { WorkflowRunForm } from "./WorkflowRunForm.tsx";
import type { RunRequest } from "./WorkflowRunForm.tsx";

export interface WorkflowControlsProps {
  workflows: Workflow[];
  stale: Record<string, StaleWorkflow>;
  workflowName: string;
  onWorkflowName: (name: string) => void;
  projects: string[];
  checking: boolean;
  checkNote: WorkflowNote | null;
  onCheck: (name: string) => void;
  starting: boolean;
  startNote: WorkflowNote | null;
  startedRun: { runId: string; workflow: string } | null;
  onStart: (request: RunRequest) => void;
  onOpenRun: (runId: string) => void;
}

/** The header controls of the workflows view: the workflow to draw, its static check and a run started from the page. */
export function WorkflowControls({ workflows, stale, workflowName, onWorkflowName, projects, checking, checkNote, onCheck, starting, startNote, startedRun, onStart, onOpenRun }: WorkflowControlsProps) {
  const [runOpen, setRunOpen] = useState(false);
  const workflow = workflows.find((candidate) => candidate.name === workflowName) ?? null;
  return (
    <>
      <label>
        Workflow{" "}
        <select data-testid="workflow-select" value={workflowName} onChange={(event) => onWorkflowName(event.target.value)}>
          <WorkflowOptions workflows={workflows} stale={stale} />
        </select>
      </label>
      <button type="button" data-testid="validate-workflow" onClick={() => onCheck(workflowName)} disabled={checking} title="Static check: schema, agent names, descriptions and state references. No model runs.">
        {checking ? "Validating…" : "Validate"}
      </button>
      <button type="button" data-testid="run-workflow" aria-expanded={runOpen} aria-controls="run-form" onClick={() => setRunOpen((open) => !open)} title="Start this workflow as a run on the configured CLI backend, with the tier models of this device; the run asks you its own questions.">
        Run…
      </button>
      {checkNote?.workflow === workflowName && (
        <span className="muted" role="status" data-testid="check-note">
          {checkNote.text}
        </span>
      )}
      {workflow && <WorkflowRunForm key={workflow.name} workflow={workflow} projects={projects} starting={starting} hidden={!runOpen} note={startNote} startedRun={startedRun} onStart={onStart} onOpenRun={onOpenRun} onCancel={() => setRunOpen(false)} />}
    </>
  );
}
