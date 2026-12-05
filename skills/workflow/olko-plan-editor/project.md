# olko-plan-editor project adapter

## uses
- olko-project-architecture
- olko-dotnet-architecture
- olko-dotnet-security
- olko-dotnet-style
- olko-dotnet-testing
- olko-dotnet-build
- olko-dotnet-migration
- olko-create-saga
- olko-docker-style
- olko-python-architecture
- olko-python-style
- olko-python-testing
- olko-kotlin-architecture
- olko-kotlin-security
- olko-kotlin-style
- olko-kotlin-testing
- olko-react-native-architecture
- olko-react-native-style
- olko-react-native-testing
- olko-react-native-security
- olko-test

## config
- planDirectory: plans
- readArchitectureDocs: true
- readTestingDocs: true

## Task planning packages
- A child Task of an accepted Feature inherits the Feature's business goal, progress map and decision register: keep its planning technical and scoped to one Task/PR.
- During Feature implementation planning, create one Task implementation file for every current child in the same session, at `plans/features/<feature-id>/tasks/<task-id>-implementation.md`. Do not create a directory per Task.
- For a child Task, reuse the accepted Feature business plan and shared Feature tracker; do not copy them into per-Task `business.md`, `stack.md`, or `tracker.md` files.
- A standalone Task (no Feature plan above it) owns the full package: `business.md`, `technical.md`, `stack.md`, `tracker.md`, `questions.json`, `tasks/<task-id>-implementation.md`, `e2e/<task-id>.acceptance.json`. The inheritance exemptions above never apply to it.
- Keep the Task file even when the YouTrack description is detailed: it is the approved implementation contract consumed by that Task's implementation run.
