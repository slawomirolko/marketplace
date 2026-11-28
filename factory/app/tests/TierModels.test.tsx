import { TierModels } from "../src/projects/TierModels.tsx";
import type { TierModelsView } from "../src/types.ts";
import { render, screen, userEvent, within } from "./test-utils/index.ts";

function view(overrides: Partial<TierModelsView> = {}): TierModelsView {
  return {
    cli: "opencode",
    tiers: { low: "opencode/a", medium: "opencode/a", high: "opencode/a" },
    saved: {},
    configured: false,
    available: ["opencode/a", "opencode/b"],
    missing: [],
    cliModels: { low: "opencode/a", medium: "opencode/a", high: "opencode/a" },
    envPinned: [],
    ...overrides,
  };
}

describe("TierModels", () => {
  test("offers the listed models and keeps the current one even when the CLI does not list it", () => {
    render(<TierModels models={view({ tiers: { low: "gone/model", medium: "opencode/a", high: "opencode/b" }, cliModels: { low: "gone/model", medium: "opencode/a", high: "opencode/b" } })} busy={false} onSave={() => {}} />);

    const low = screen.getByRole("combobox", { name: "low tier model" });
    expect(low).toHaveValue("gone/model");
    expect(within(low).getAllByRole("option").map((option) => option.textContent)).toEqual(["gone/model", "opencode/a", "opencode/b"]);
    expect(screen.getByRole("combobox", { name: "high tier model" })).toHaveValue("opencode/b");
  });

  test("a default alias keeps its option even when the CLI lists it under the provider id", () => {
    render(
      <TierModels
        models={view({ tiers: { low: "claude-haiku-5-5", medium: "claude-haiku-5-5", high: "claude-haiku-5-5" }, cliModels: { low: "anthropic/claude-haiku-5-5", medium: "anthropic/claude-haiku-5-5", high: "anthropic/claude-haiku-5-5" }, available: ["anthropic/claude-haiku-5-5"] })}
        busy={false}
        onSave={() => {}}
      />,
    );
    const low = screen.getByRole("combobox", { name: "low tier model" });
    expect(low).toHaveValue("claude-haiku-5-5");
    expect(within(low).getAllByRole("option").map((option) => option.textContent)).toEqual(["anthropic/claude-haiku-5-5", "claude-haiku-5-5"]);
  });

  test("says when the CLI lists no models at all", () => {
    render(<TierModels models={view({ available: [] })} busy={false} onSave={() => {}} />);
    expect(screen.getByText(/lists no models here/)).toBeInTheDocument();
  });

  test("saves the edited tier models and says which models the CLI lists", async () => {
    const saved: Record<string, string>[] = [];
    const user = userEvent.setup();
    render(<TierModels models={view()} busy={false} onSave={(tiers) => saved.push(tiers)} />);

    expect(screen.getByText(/The models the opencode CLI lists/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("No tier models are set on this machine: the factory proposes opencode/a for every tier.");
    await user.selectOptions(screen.getByRole("combobox", { name: "low tier model" }), "opencode/b");
    await user.click(screen.getByTestId("save-models"));

    expect(saved).toEqual([{ low: "opencode/b" }]);
  });

  test("Save stays disabled until a tier changes, and again once the server has that change", async () => {
    const saved: Record<string, string>[] = [];
    const user = userEvent.setup();
    const { rerender } = render(<TierModels models={view()} busy={false} onSave={(tiers) => saved.push(tiers)} />);
    const save = screen.getByTestId("save-models");
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", "The saved models already match the ones in force.");

    await user.selectOptions(screen.getByRole("combobox", { name: "low tier model" }), "opencode/b");
    expect(save).toBeEnabled();
    await user.click(save);
    expect(saved).toEqual([{ low: "opencode/b" }]);

    rerender(<TierModels models={view({ configured: true, saved: { low: "opencode/b" }, tiers: { low: "opencode/b", medium: "opencode/a", high: "opencode/a" } })} busy={false} onSave={() => {}} />);
    expect(screen.getByTestId("save-models")).toBeDisabled();
  });

  test("names the tiers whose model is missing and hides the unconfigured hint", () => {
    render(
      <TierModels
        models={view({ tiers: { low: "claude-haiku-5-5", medium: "opencode/a", high: "opencode/a" }, cliModels: { low: "anthropic/claude-haiku-5-5", medium: "opencode/a", high: "opencode/a" }, missing: ["low"] })}
        busy={false}
        onSave={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Not available in opencode: low (anthropic/claude-haiku-5-5).");
    expect(screen.getByRole("combobox", { name: "low tier model" })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("combobox", { name: "low tier model" })).toHaveAttribute("aria-describedby", "tier-models-missing");
    expect(screen.getByRole("combobox", { name: "medium tier model" })).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("says so when the CLI cannot list its models, and cannot be edited while an action runs", () => {
    const { rerender } = render(<TierModels models={view({ available: null })} busy={false} onSave={() => {}} />);
    expect(screen.getByText(/cannot list its models/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "low tier model" })).toBeEnabled();

    rerender(<TierModels models={view({ available: null })} busy onSave={() => {}} />);
    expect(screen.getByRole("combobox", { name: "low tier model" })).toBeDisabled();
    expect(screen.getByTestId("save-models")).toBeDisabled();
  });

  test("a tier pinned by FACTORY_TIER_MODELS cannot be changed in the page", () => {
    render(<TierModels models={view({ envPinned: ["low"] })} busy={false} onSave={() => {}} />);
    expect(screen.getByRole("note")).toHaveTextContent("FACTORY_TIER_MODELS sets low on this machine, so the page cannot change it.");
    expect(screen.getByRole("combobox", { name: "low tier model" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "medium tier model" })).toBeEnabled();
  });

  test("shows the saved choice when the device already set some tiers", () => {
    render(<TierModels models={view({ configured: true, saved: { low: "opencode/b" }, tiers: { low: "opencode/b", medium: "opencode/a", high: "opencode/a" } })} busy={false} onSave={() => {}} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "low tier model" })).toHaveValue("opencode/b");
  });
});
