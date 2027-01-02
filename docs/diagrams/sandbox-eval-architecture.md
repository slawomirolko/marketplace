# Wspólny sandbox z wstrzykiwaną polityką egressu i adapterem modelu — plan architektury

Jeden sandbox (jeden runtime i jeden gateway) obsługuje dwa cele: hermetyczne testy workflow firmware/factory offline z canned odpowiedziami modelu oraz live ewaluacje skilli Promptfoo z prawdziwym modelem. Różnica między nimi siedzi wyłącznie w adapterze modelu i polityce egressu, nie w dwóch równoległych runnerach.

**Legenda kształtów:** prostokąt — komponent, proces lub adapter; zaokrąglony prostokąt decyzji `{...}` — decyzja; cylinder `[("...")]` — dane lub kontrakt. Każda strzałka ma etykietę; linia kreskowana oznacza zależność, zapis lub ścieżkę błędu.

## 1. Architektura komponentów — wspólny rdzeń, wstrzykiwane adaptery

**Tekst alternatywny:** Testy workflow factory (offline) i runner ewaluacji Promptfoo (live) uruchamiają wspólny SandboxRuntime, który startuje kontener z proxy na SandboxGateway; gateway kieruje ruch git/GitHub do shimów offline, host modelu przez port ModelProvider do ReplayModelAdapter lub LiveModelAdapter, a każdy inny host odrzuca fail-closed; oba profile zwracają wspólny kontrakt SandboxGatewayResult i SandboxRunResult.

```mermaid
flowchart TB
  accTitle: Architektura sandboxa ewaluacji i testów workflow
  accDescr: Testy workflow factory offline i runner ewaluacji Promptfoo live uruchamiają wspólny SandboxRuntime, który startuje kontener z proxy na SandboxGateway. Gateway kieruje ruch git i GitHub do shimów zawsze offline, host modelu przez port ModelProvider do ReplayModelAdapter w offline lub LiveModelAdapter w live, a każdy inny host odrzuca jako denied 403. Gateway i runtime zasilają wspólny kontrakt SandboxGatewayResult i SandboxRunResult.
  subgraph Consumers["Konsumenci"]
    WF["Testy workflow factory (offline)"]
    EV["Runner ewaluacji Promptfoo (live)"]
  end
  subgraph Core["Rdzeń sandboxa — wspólny runtime i gateway"]
    RT["SandboxRuntime: runSandboxWorkflow (factory/src/sandbox-runner.ts)"]
    SB["Kontener sandbox: factory-sandbox:node24-git; proxy na gateway, NODE_EXTRA_CA_CERTS"]
    GW["SandboxGateway: jedyny egress, własne CA (factory/src/sandbox-gateway.ts)"]
  end
  subgraph Adapters["Porty, adaptery i shimy"]
    GIT["Shimy Git/GitHub: git http-backend, fałszywe repo/PR, gh shim — zawsze offline"]
    MP["Port ModelProvider"]
    RE["ReplayModelAdapter (offline): canned modelReply/modelReplies, zero sieci"]
    LI["LiveModelAdapter (live): forward tylko allowlistowany host, metryki i zapis"]
  end
  EXT["Endpoint modelu — allowlist hosta, tylko live"]
  RES[("Kontrakt dowodów: SandboxGatewayResult / SandboxRunResult — records, modelRequests, metryki modelu, gitActions, pullRequests, denied")]

  WF -->|"start: egress closed, model replay"| RT
  EV -->|"start: egress model-only, model live"| RT
  RT -->|"start kontenera, montuje fixture, proxy i CA"| SB
  SB -->|"HTTP/HTTPS przez proxy"| GW
  GW -->|"git/GitHub: shimy zawsze offline"| GIT
  GW -->|"host modelu (allowlist)"| MP
  MP -->|"offline: replay"| RE
  MP -->|"live: live"| LI
  LI -->|"HTTPS tylko allowlistowany host"| EXT
  GW -->|"zapisuje records, denied"| RES
  RT -->|"zwraca SandboxRunResult"| RES
```

## 2. Przepływ egressu przez proxy — routing, allowlista i fail-closed

**Tekst alternatywny:** Żądanie z kontenera idzie przez proxy z własnym CA do SandboxGateway, które kieruje git/GitHub do shimów zawsze offline, host modelu przy profilu model-only do portu ModelProvider (Replay w offline albo Live z allowlistą w live), a każdy inny host lub profil closed odrzuca jako Denied 403; każda ścieżka zapisuje wpis w records.

```mermaid
flowchart LR
  accTitle: Przepływ egressu przez SandboxGateway
  accDescr: Kontener wysyła żądanie HTTP lub HTTPS przez proxy z własnym CA do SandboxGateway. Gateway klasyfikuje host: git i GitHub trafiają do shimów zawsze offline, host modelu przy profilu model-only do portu ModelProvider, a każdy inny host lub profil closed jest odrzucany jako denied 403 fail-closed. Port wybiera ReplayModelAdapter w offline albo LiveModelAdapter w live, który forwarduje wyłącznie do allowlistowanego hosta modelu. Każda ścieżka zapisuje wpis w records.
  A["Kontener sandbox: żądanie HTTP/HTTPS"] -->|"proxy z własnym CA"| B["SandboxGateway: jedyny punkt egressu"]
  B -->|"routing wg hosta i profilu"| D1{"Route hosta?"}
  D1 -->|"git/GitHub"| GIT["Shimy Git/GitHub: zawsze offline"]
  D1 -->|"model + egress model-only"| MP["Port ModelProvider"]
  D1 -->|"inny host, closed lub spoza allowlisty"| DENY["Denied 403: fail-closed"]
  MP -->|"profil offline: replay"| RE["ReplayModelAdapter: canned, zero sieci"]
  MP -->|"profil live: live"| LI["LiveModelAdapter (live)"]
  LI -->|"tylko allowlistowany host (HTTPS)"| EXT["Endpoint modelu"]
  GIT -.->|"gitActions, pullRequests"| REC[("records")]
  DENY -.->|"denied"| REC
  MP -.->|"modelRequests, metryki"| REC
```

## 3. Cykl życia ewaluacji Promptfoo — od zmiany artefaktu do bramki publish

**Tekst alternatywny:** Zmiana artefaktu skilla wyzwala runner ewaluacji Promptfoo, który buduje fixture WITH i WITHOUT, uruchamia Promptfoo i OpenCode SDK w sandboxie przez runSandboxWorkflow, w live pyta model przez SandboxGateway i allowlistowany host, ocenia gradery, liczy pass rate WITH/WITHOUT, deltę i koszty, a wynik w progu daje exit 0, regresja exit 1, błąd infrastruktury exit 2; raport trafia do bramki publish (advisory, potem blocking).

```mermaid
flowchart TB
  accTitle: Cykl życia ewaluacji Promptfoo
  accDescr: Zmiana artefaktu skilla wyzwala runner ewaluacji Promptfoo, który buduje fixture WITH i WITHOUT i uruchamia je w sandboxie z Promptfoo oraz OpenCode SDK przez runSandboxWorkflow. Sandbox w profilu live pyta model przez SandboxGateway i allowlistowany host. Gradery oceniają odpowiedzi, runner liczy pass rate WITH i WITHOUT, deltę oraz koszt, tokeny i czas. Wynik w progu daje exit 0, regresja lub porażka exit 1, a błąd infrastruktury exit 2. Raport trafia do bramki publish, najpierw advisory, potem blocking.
  T["Zmiana artefaktu skilla"] -->|"wyzwala"| R["Runner ewaluacji Promptfoo: scripts/evals/run-skill-evals.mjs"]
  R -->|"buduje fixture WITH"| FW["Fixture WITH: bieżąca wersja skilla"]
  R -->|"buduje fixture WITHOUT"| FO["Fixture WITHOUT: origin/main albo brak skilla"]
  R -->|"uruchamia runSandboxWorkflow"| SB["Sandbox: Promptfoo + OpenCode SDK; prompt naturalny; narzędzia read, grep, glob, list, skill bez bash/edit; przypadek x ramię x 3 powtórzenia"]
  FW -->|"montuje"| SB
  FO -->|"montuje"| SB
  SB -->|"request przez proxy i CA"| ML["Model live przez SandboxGateway: allowlist hosta"]
  SB -->|"odpowiedzi do oceny"| GR["Gradery: skill-used, not-skill-used, contains, is-json, własne JS; opcjonalnie llm-rubric z osobnym modelem-sędzią"]
  GR -->|"wyniki przebiegów"| DL["Pass rate WITH i WITHOUT: delta = WITH - WITHOUT; koszt, tokeny, czas"]
  DL -->|"porównanie z progiem"| DEC{"Delta i próg OK?"}
  DEC -->|"tak"| E0["Exit 0: OK"]
  DEC -->|"regresja, porażka lub pod progiem"| E1["Exit 1: regresja"]
  SB -.->|"błąd infrastruktury"| E2["Exit 2: błąd infrastruktury"]
  E0 -->|"raport"| REP["Raport do bramki publish: advisory, potem blocking"]
  E1 -->|"raport"| REP
  E2 -->|"raport błędu"| REP
```

## 4. Profile scenariusza: offline vs live eval — decyzja i porównanie

**Tekst alternatywny:** Profil scenariusza jest deklaratywny i fail-closed: offline łączy egress closed z modelem replay, ReplayModelAdapterem bez sieci, testami workflow factory i brakiem kosztu, a live eval łączy egress model-only z modelem live, LiveModelAdapterem z allowlistą hosta, runnerem Promptfoo, oceną pass rate i delty oraz płatną siecią tylko do hosta modelu; git/GitHub w obu profilach idzie do shimów.

```mermaid
flowchart LR
  accTitle: Porównanie profili offline i live eval
  accDescr: Profil scenariusza jest deklaratywny i fail-closed. Profil offline łączy egress closed z modelem replay, ReplayModelAdapterem bez sieci, testami workflow factory i brakiem kosztu. Profil live eval łączy egress model-only z modelem live, LiveModelAdapterem z allowlistą hosta, runnerem Promptfoo, oceną pass rate i delty oraz płatną siecią tylko do hosta modelu; git i GitHub nadal trafiają do shimów.
  P{"Profil scenariusza: deklaratywny, fail-closed"}
  subgraph OFF["Profil offline — testy workflow factory"]
    O1["egress: closed"]
    O2["model: replay"]
    O3["ReplayModelAdapter: canned, zero sieci"]
    O4["Konsument: testy workflow factory"]
    O5["Sprawdza: hermetyczność, determinizm, dowody z gateway"]
    O6["Koszt: brak; sieć: żadna"]
  end
  subgraph LIVE["Profil live eval — Promptfoo"]
    L1["egress: model-only"]
    L2["model: live"]
    L3["LiveModelAdapter: forward tylko allowlistowany host"]
    L4["Konsument: runner ewaluacji Promptfoo"]
    L5["Sprawdza: pass rate WITH i WITHOUT, delta, koszt, tokeny, czas"]
    L6["Koszt: płatny; sieć: tylko host modelu, git/GitHub przez shimy"]
  end
  P -->|"offline: closed + replay"| O1
  O1 -->|"parametr"| O2
  O2 -->|"adapter"| O3
  O3 -->|"konsument"| O4
  O4 -->|"sprawdza"| O5
  O5 -->|"charakter"| O6
  P -->|"live eval: model-only + live"| L1
  L1 -->|"parametr"| L2
  L2 -->|"adapter"| L3
  L3 -->|"konsument"| L4
  L4 -->|"sprawdza"| L5
  L5 -->|"charakter"| L6
```

## 5. Wspólny kontrakt dowodów i pętla record → replay

**Tekst alternatywny:** Oba profile zwracają ten sam kontrakt SandboxGatewayResult i SandboxRunResult z polami records, modelRequests, metrykami modelu, gitActions, pullRequests i denied; LiveModelAdapter nagrywa odpowiedzi z redakcją sekretów jako fixture, ReplayModelAdapter odtwarza je offline bez kosztu i sieci, a testy kontraktowe sprawdzają allowlistę live, brak egressu replay i to, że denied rośnie tylko tam, gdzie powinien.

```mermaid
flowchart LR
  accTitle: Wspólny kontrakt dowodów i pętla record do replay
  accDescr: Obie ścieżki zwracają ten sam kontrakt SandboxGatewayResult i SandboxRunResult z polami records, modelRequests, metrykami modelu, gitActions, pullRequests i denied. LiveModelAdapter zapisuje odpowiedzi z redakcją sekretów jako fixture, a ReplayModelAdapter odtwarza je offline bez kosztu i sieci, zasilając testy regresyjne. Testy kontraktowe weryfikują granice: live odrzuca host spoza allowlisty, replay nie wychodzi na zewnątrz, a denied rośnie tylko tam, gdzie powinien.
  subgraph Contract["Kontrakt dowodów — wspólny dla obu profili"]
    CR[("SandboxGatewayResult / SandboxRunResult")]
    CR1["records: model, git, github, denied, gateway"]
    CR2["modelRequests i metryki: requests, systemChars, toolCount, requestBytes, estimatedTokens"]
    CR3["gitActions, pullRequests, denied"]
    CR --> CR1
    CR --> CR2
    CR --> CR3
  end
  Core["Wspólny rdzeń: SandboxRuntime + SandboxGateway"] -->|"zwraca i zapisuje"| CR
  Live["LiveModelAdapter (live)"] -->|"record: zapis odpowiedzi z redakcją sekretów"| Fix["Fixture odpowiedzi (JSON)"]
  Fix -->|"replay: odtworzenie bez sieci"| Replay["ReplayModelAdapter (offline)"]
  Replay -->|"zasila bez kosztu"| Reg["Testy regresyjne offline"]
  Live -->|"wynik do kontraktu"| CR
  Replay -->|"wynik do kontraktu"| CR
  Tests["Kontrola granic: testy kontraktowe"] -->|"live: host spoza allowlisty daje denied"| Live
  Tests -->|"replay: zero wyjścia na zewnątrz"| Replay
  Tests -->|"oba profile: ten sam runtime i kontrakt"| Core
```
