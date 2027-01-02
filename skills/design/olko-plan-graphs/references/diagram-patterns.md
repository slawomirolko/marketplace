# Diagram Patterns

Match the information type to the graph that communicates it fastest. Prefer fewer, clearer views over one overloaded canvas.

| Information in the input | Best view | HTML/SVG form | Mermaid type | Watch out for |
|---|---|---|---|---|
| System components, boundaries, dependencies | Architecture / component graph | Zones + labeled nodes + directed edges | `flowchart LR/TB` with `subgraph` | one abstraction level; label zones and arrows |
| End-to-end request or business process | Flow / process diagram | Left-to-right or top-to-bottom swimlanes | `flowchart LR/TD` | one happy path first; failure branch optional |
| Interactions between services/actors over time | Sequence diagram | Vertical lifelines, horizontal arrows | `sequenceDiagram` | order messages top to bottom; label every arrow |
| Lifecycle of an order/entity/job | State machine | States + transitions + terminal markers | `stateDiagram-v2` | show terminal states; no unreachable states |
| Delivery stages and milestones | Roadmap / timeline | Phase rows + time grid + milestones | `timeline` or `gantt` | few phases; mark dependencies; keep date labels short |
| Choosing between options | Decision tree or 2×2 matrix | Question nodes + outcome leaves / quadrant | `flowchart TD` or `quadrantChart` | outcomes should be concrete actions |
| Domain entities and relations | ER / class diagram | Entity boxes with relationship lines | `erDiagram` / `classDiagram` | omit fields that do not matter to the message |
| Priorities, trade-offs, options | Quadrant / comparison matrix | 2×2 labeled axes or option cards | `quadrantChart` | label axes; explain quadrant meaning |
| Data or event flow across systems | Flowchart / event flow | Pipes between systems with payload labels | `flowchart LR` | label what flows, not only names |
| Requirements traceability | Requirement graph | Requirement nodes linked to components | `requirementDiagram` (if supported) | keep it small or use a table |

## Diagram selection order

1. Ask what decision or question the reader must answer.
2. Pick the view that answers it with the fewest elements.
3. Add a second view only if it adds a different perspective (structure vs behaviour vs time vs choice).
4. For a mixed plan, default to this stack:
   - Architecture/components (structure)
   - Main flow or sequence (behaviour)
   - Roadmap (time)
   - Decision tree (choice)
   - State lifecycle or detail view (behaviour edge cases)

## Readability budgets

| Budget | Target | Hard rule |
|---|---|---|
| Elements per view | 5–15 | split above 20 |
| Edges per view | ≤ 2× elements | remove redundant/transitive edges; name edge groups |
| Abstraction levels | 1 | never mix system context, containers and classes on one view |
| Label length | ≤ 32 characters | shorten or move detail to legend/text alternative |
| Views for one plan | 3–5 | max 7 |
| Color families | 3–5 semantic types | always pair with shape/label/pattern |
| Legend | required when >1 visual type | must explain shape/color/line meaning |

## Visual encoding

- Use zones/boundaries for trust, runtime or team boundaries; title each zone.
- Use shape consistently: actor/client, service, data store, decision, outcome, event bus.
- Use color for meaning (type/owner/status), not decoration. Keep contrast WCAG AA in light and dark themes.
- Use solid arrows for primary flow and dashed for secondary/asynchronous/dependency-only; say so in the legend.
- Arrows follow one direction convention per view (for example caller → callee, or data flow direction), left-to-right or top-to-bottom.
- Put a verb on every arrow; include protocol or condition in parentheses when it matters ("publishes OrderPlaced (Kafka)", "reserve (gRPC)", "No", "Yes").
- Name things the way the user/team names them; avoid generic "business logic" or "integration layer".
- Every diagram carries a title describing type and scope, and a text alternative (one or two sentences reading the diagram aloud).

## Splitting rules

Split a view when:

- more than 20 elements or a dense hairball of crossing lines appears;
- two or more abstraction levels are mixed;
- one area dominates and the rest is a long tail;
- the topic has natural bounded contexts/functional groups.

Keep the overview at a consistent level and put detail on a named drill-down view ("Orders — component detail"). Do not duplicate the overview inside the detail view.
