import { useEffect, useState } from "react";
import { API, getJson, messageOf, postAction } from "../api.ts";
import type { AgentStepsResponse, AnalysisHistory } from "../types.ts";
import { ANALYSIS_TOOL, measuredStages, normalizeSteps } from "./analysis.ts";
import type { StepRow } from "./analysis.ts";
import { StepsDialog } from "./StepsDialog.tsx";

export interface AgentStepsButtonProps {
  agent: string;
  project: string;
  workflow: string;
}

const stepsForAgent = (rows: StepRow[], agent: string): StepRow[] => rows.filter((row) => row.agents.length === 0 || row.agents.includes(agent));

export const AgentStepsButton = ({ agent, project, workflow }: AgentStepsButtonProps) => {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<StepRow[] | null>(null);
  const [measured, setMeasured] = useState<Map<string, number | null>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !project || !workflow) {
      return;
    }
    let live = true;
    const query = `projectId=${encodeURIComponent(project)}&workflow=${encodeURIComponent(workflow)}&tool=${encodeURIComponent(ANALYSIS_TOOL)}`;
    const historyQuery = `projectId=${encodeURIComponent(project)}&workflow=${encodeURIComponent(workflow)}`;
    Promise.allSettled([getJson<AgentStepsResponse>(`/agent-steps?${query}`), getJson<AnalysisHistory>(`/analysis/history?${historyQuery}`)]).then(
      ([stepsResult, historyResult]) => {
        if (!live) {
          return;
        }
        if (stepsResult.status === "fulfilled") {
          setRows(stepsForAgent(normalizeSteps(stepsResult.value.steps), agent));
        } else {
          setRows([]);
          setError(messageOf(stepsResult.reason));
        }
        if (historyResult.status === "fulfilled") {
          setMeasured(measuredStages(historyResult.value));
        }
        setLoaded(true);
      },
    );
    return () => {
      live = false;
    };
  }, [open, project, workflow, agent]);

  const show = (): void => {
    setLoaded(false);
    setRows(null);
    setError(null);
    setOpen(true);
  };

  const close = (): void => {
    setOpen(false);
  };

  const approve = async (step: StepRow): Promise<StepRow[]> => {
    const response = await postAction<AgentStepsResponse>(`${API}/agent-steps/approve`, "agent-steps", { projectId: project, workflow, step: step.id });
    return stepsForAgent(normalizeSteps(response.steps), agent);
  };

  return (
    <>
      <button type="button" className="details-action" onClick={show}>
        details
      </button>
      {open && loaded && rows && <StepsDialog title={`${agent} measurement steps`} steps={rows} measured={measured} onClose={close} onApprove={approve} />}
      {open && loaded && error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
};
