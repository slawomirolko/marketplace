import { CallsList } from "../Calls.tsx";
import { Details } from "../Details.tsx";
import { QuestionsList } from "../Questions.tsx";
import type { Item, Workflow } from "../types.ts";
import { OpenCodeOptimize, optimizerAvailable } from "./OpenCodeOptimize.tsx";
import type { ViewMode } from "./view-mode.ts";

export type DetailsTab = "node" | "calls" | "questions" | "opencode";

const TABS: { id: DetailsTab; label: string }[] = [
  { id: "node", label: "Node" },
  { id: "calls", label: "All calls" },
  { id: "questions", label: "Questions" },
];

const OPTIMIZE_TAB: { id: DetailsTab; label: string } = { id: "opencode", label: "OpenCode" };

export interface DetailsPanelProps {
  tab: DetailsTab;
  mode: ViewMode;
  onTab: (tab: DetailsTab) => void;
  selected: Item | null;
  teamNodes: Set<string>;
  onSelectKey: (key: string) => void;
  workflows: Workflow[];
  workflow: string;
  projects: string[];
  liveRefreshMs: number;
}

export interface TabContentProps {
  tab: DetailsTab;
  selected: Item | null;
  teamNodes: Set<string>;
  onSelectKey: (key: string) => void;
  workflow: string;
  projects: string[];
  liveRefreshMs: number;
}

const TabContent = ({ tab, selected, teamNodes, onSelectKey, workflow, projects, liveRefreshMs }: TabContentProps) => {
  switch (tab) {
    case "node":
      return <Details item={selected} projects={projects} workflow={workflow} />;
    case "calls":
      return <CallsList selectedKey={selected?.key ?? null} teamNodes={teamNodes} onSelect={onSelectKey} />;
    case "questions":
      return <QuestionsList item={selected} />;
    case "opencode":
      return <OpenCodeOptimize key={workflow} workflow={workflow} projects={projects} liveRefreshMs={liveRefreshMs} />;
  }
};

export const DetailsPanel = ({ tab, mode, onTab, selected, teamNodes, onSelectKey, workflows, workflow, projects, liveRefreshMs }: DetailsPanelProps) => {
  const optimize = mode === "workflows" && optimizerAvailable(workflows, projects);
  const tabs = optimize ? [...TABS, OPTIMIZE_TAB] : TABS;
  const active = tabs.some((candidate) => candidate.id === tab) ? tab : "node";
  return (
    <aside>
      <div className="tabs" role="tablist" aria-label="Details">
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            data-testid={`details-tab-${id}`}
            aria-selected={active === id}
            aria-controls={`panel-${id}`}
            className={active === id ? "active" : ""}
            onClick={() => onTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`}>
        <TabContent tab={active} selected={selected} teamNodes={teamNodes} onSelectKey={onSelectKey} workflow={workflow} projects={projects} liveRefreshMs={liveRefreshMs} />
      </div>
    </aside>
  );
};
