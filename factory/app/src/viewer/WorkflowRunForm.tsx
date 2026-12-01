import { useState } from "react";
import type { FormEvent } from "react";
import type { Workflow } from "../types.ts";
import type { WorkflowNote } from "./useFactoryData.ts";

/** What the run form sends: the workflow, its goal, and the project and inputs when they are set. */
export interface RunRequest {
  workflow: string;
  goal: string;
  projectId?: string;
  input?: Record<string, unknown>;
}

export interface WorkflowRunFormProps {
  workflow: Workflow;
  projects: string[];
  starting: boolean;
  hidden: boolean;
  note: WorkflowNote | null;
  startedRun: { runId: string; workflow: string } | null;
  onStart: (request: RunRequest) => void;
  onOpenRun: (runId: string) => void;
  onCancel: () => void;
}

const UNKNOWN_INPUTS = "Optional JSON object with the workflow inputs (repo, pr, plan, criteria, project, marketplace, stateDir, ...).";
const NOT_AN_OBJECT = "Inputs must be a JSON object.";

function parseInputs(text: string): Record<string, unknown> | null {
  if (!text.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The form of a run the page starts: its goal, an optional registered project and optional input values. */
export function WorkflowRunForm({ workflow, projects, starting, hidden, note, startedRun, onStart, onOpenRun, onCancel }: WorkflowRunFormProps) {
  const [goal, setGoal] = useState(`Run ${workflow.name}`);
  const [projectId, setProjectId] = useState("");
  const [inputText, setInputText] = useState("{}");
  const [inputError, setInputError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const input = parseInputs(inputText);
    if (!input) {
      setInputError(NOT_AN_OBJECT);
      return;
    }
    setInputError(null);
    onStart({ workflow: workflow.name, goal: goal.trim() || `Run ${workflow.name}`, ...(projectId ? { projectId } : {}), input });
  };

  return (
    <form id="run-form" className="run-form" hidden={hidden} onSubmit={submit}>
      <label>
        Goal <input data-testid="run-goal" value={goal} onChange={(event) => setGoal(event.target.value)} />
      </label>
      <label>
        Project{" "}
        <select data-testid="run-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
          <option value="">(none)</option>
          {projects.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      <label>
        Inputs <textarea data-testid="run-input" rows={2} value={inputText} onChange={(event) => setInputText(event.target.value)} placeholder="{}" />
      </label>
      <span className="muted">{workflow.inputs ?? UNKNOWN_INPUTS}</span>
      {inputError && (
        <span className="error" role="alert">
          {inputError}
        </span>
      )}
      <button type="submit" data-testid="run-start" disabled={starting}>
        {starting ? "Starting…" : "Start run"}
      </button>
      <button type="button" data-testid="run-cancel" onClick={onCancel}>
        Cancel
      </button>
      {note?.workflow === workflow.name && (
        <span className="muted" role="status">
          {note.text}
        </span>
      )}
      {startedRun?.workflow === workflow.name && (
        <button type="button" data-testid="open-started-run" onClick={() => onOpenRun(startedRun.runId)}>
          Open run
        </button>
      )}
    </form>
  );
}
