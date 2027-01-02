# Atlas Orders Platform — Visual Plan

A fictional plan used as a reference output for `olko-plan-graphs`. Five views carry the plan: structure, request flow, interaction sequence, lifecycle and roadmap. Every diagram is text-based Mermaid with an accessible title and description; each has a one-line text alternative underneath.

## 1. Architecture and dependencies

**Text alternative:** Web and CLI clients call the API Gateway over HTTPS; the gateway routes to Orders Service, which calls Pricing Service, Inventory Service, PostgreSQL and publishes OrderPlaced to the event bus, which Notification Service subscribes to.

```mermaid
flowchart LR
  accTitle: Atlas Orders component view
  accDescr: Clients reach an API gateway that routes to the orders service; the orders service uses pricing and inventory services, writes to PostgreSQL and publishes OrderPlaced to the event bus for notifications.
  subgraph Clients["Clients"]
    Web["Web App"]
    CLI["Operations CLI"]
  end
  subgraph Edge["Edge"]
    Gateway["API Gateway"]
  end
  subgraph Services["Services"]
    Orders["Orders Service"]
    Pricing["Pricing Service"]
    Inventory["Inventory Service"]
    Notify["Notification Service"]
  end
  subgraph Data["Data"]
    DB[("Orders DB (PostgreSQL)")]
    Bus{{"Event Bus"}}
  end
  Web -->|"HTTPS"| Gateway
  CLI -->|"HTTPS"| Gateway
  Gateway -->|"gRPC"| Orders
  Orders -->|"gRPC: quote"| Pricing
  Orders -->|"gRPC: reserve"| Inventory
  Orders -->|"SQL"| DB
  Orders -->|"publish OrderPlaced"| Bus
  Bus -->|"subscribe"| Notify
```

## 2. Order request flow

**Text alternative:** A customer posts an order through the gateway to the orders service; when stock is available the service reserves items, saves the order, publishes an event and returns 201, otherwise it returns 409.

```mermaid
flowchart LR
  accTitle: Order placement request flow
  accDescr: The customer posts an order, the gateway forwards it to the orders service, stock is checked, and the happy path reserves items, saves the order, publishes an event and returns 201 while the failure path returns 409.
  Customer["Customer"] -->|"POST /orders"| Gateway["API Gateway"]
  Gateway -->|"CreateOrder"| Orders["Orders Service"]
  Orders --> Decision{"Stock available?"}
  Decision -->|"Yes"| Reserve["Reserve Inventory"]
  Decision -->|"No"| Conflict["Return 409 Conflict"]
  Reserve --> Save["Save Order"]
  Save --> Publish["Publish OrderPlaced"]
  Publish --> Created["Return 201 Created"]
```

## 3. Placement sequence

**Text alternative:** The customer posts an order, the gateway asks the orders service to create it, the orders service requests a price from pricing, reserves stock in inventory, saves the order, publishes OrderPlaced and returns 201.

```mermaid
sequenceDiagram
  accTitle: Order placement sequence
  accDescr: Browser posts an order, gateway calls orders service, which prices items, reserves inventory, saves the order, publishes OrderPlaced and returns 201 Created.
  autonumber
  actor Customer as Customer
  participant Gateway as API Gateway
  participant Orders as Orders Service
  participant Pricing as Pricing Service
  participant Inventory as Inventory Service
  participant DB as Orders DB
  participant Bus as Event Bus
  Customer->>Gateway: POST /orders
  Gateway->>Orders: CreateOrder
  Orders->>Pricing: Quote(items)
  Pricing-->>Orders: Price
  Orders->>Inventory: Reserve(items)
  Inventory-->>Orders: Reservation
  Orders->>DB: Save order
  Orders->>Bus: Publish OrderPlaced
  Orders-->>Gateway: 201 Created
  Gateway-->>Customer: Order confirmation
```

## 4. Order lifecycle

**Text alternative:** An order starts in Draft, moves to Pending Payment, then Paid, Reserved and Fulfilled; payment failure goes to Failed, while cancellation and refund lead to terminal Cancelled and Refunded states.

```mermaid
stateDiagram-v2
  accTitle: Order lifecycle state machine
  accDescr: Orders start as draft, move to pending payment and paid, then reserved and fulfilled; failed payment, cancellation and refund are terminal branches.
  [*] --> Draft
  Draft --> PendingPayment: submit
  PendingPayment --> Paid: payment captured
  PendingPayment --> Failed: payment failed
  Paid --> Reserved: stock reserved
  Paid --> Refunded: refund
  Reserved --> Fulfilled: ship
  Reserved --> Cancelled: cancel
  Failed --> [*]
  Fulfilled --> [*]
  Cancelled --> [*]
  Refunded --> [*]
```

## 5. Delivery roadmap

**Text alternative:** Discovery runs in weeks 1-2, core orders in weeks 3-5, reliability in weeks 6-7 and rollout in week 8, with milestones for the architecture decision, load test, canary and general availability.

```mermaid
timeline
  title Atlas Orders Delivery Roadmap
  accTitle: Atlas Orders delivery roadmap
  accDescr: Four delivery phases across eight weeks with milestones for architecture decision, load test, canary release and general availability.
  Weeks 1-2 : Discovery : Architecture decision
  Weeks 3-5 : Core orders : API and pricing integration
  Weeks 6-7 : Reliability : Load test : Runbooks
  Week 8 : Rollout : Canary release : Team training
```
