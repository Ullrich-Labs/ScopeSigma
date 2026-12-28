# Concept Brief: Engineering PSP Application

**Database-backed work breakdown, estimation, verification, and commercial control for custom industrial engineering projects**

**Status:** Draft 0.1 - Deep research input  
**Date:** 26 August 2026

> This document consolidates prior PSP, Excel, Jira, PlantUML, estimation, change-control, actual-hours, and offer-generation work into a product concept for validation.

## Executive summary

This concept proposes a standalone application for creating and controlling a Projektstrukturplan (PSP), also known as a Work Breakdown Structure (WBS), for custom industrial engineering projects. The application would replace a fragile network of Excel workbooks, lookup tables, Power Query transformations, Jira exports, architecture diagrams, manually maintained change requests, and separate offer calculations with one database-backed source of truth.

> **Key point:** Preliminary verdict: the idea is worth researching, but it is not yet ready to build as described. The current feature list is too broad. Built all at once, it becomes an undifferentiated mixture of project management, ERP, Jira, BI, estimating, document generation, and engineering-data integration. The commercially credible wedge is narrower: architecture-driven work-package planning with versioned estimates, verified actual hours, and controlled change-to-offer traceability.

The strongest target market hypothesis is custom machine builders, industrial automation integrators, and engineering organizations that repeatedly deliver complex one-off systems. Their planning data is often distributed across technical architecture, work packages, project phases, supplier scopes, Jira issues, time records, and commercial documents. Generic project-management tools usually manage tasks and dates, but do not make the engineering scope, estimate history, actual-hour verification, and customer change process one coherent model.

The immediate objective should therefore be a disciplined validation effort: determine whether the problem is frequent, painful, budgeted, and poorly served; identify the buyer; verify whether existing project data can be imported with acceptable effort; and test whether customers will pay for a pilot before a full application is developed.


## 1. Origin and evidence from previous work

The concept is grounded in recurring workflow problems observed while building and maintaining project-planning tools and engineering documentation. The examples below are not isolated spreadsheet errors; together they indicate a structural data-management problem.

### 1.1 Excel-based PSP and phase planning

- Separate PSP worksheets and Excel tables are maintained for different scope categories, including internal engineering, administration, service, and supplier work.
- Work-package hours are aggregated by phase and buffer category through structured SUMIFS formulas.
- Phase definitions and phase durations are retrieved from central lookup areas such as a DB Phases sheet.
- Power Query is used to unpivot phase columns into a normalized list for reporting.
- Small naming differences, changed table names, shifted columns, leading spaces, or changed spill ranges can silently return blanks and corrupt downstream totals.
- The recent lookup failure caused by leading or trailing spaces is a useful example: the formula was syntactically correct, but the data was not normalized. The workbook therefore produced an apparently valid blank result rather than an obvious structural failure.
### 1.2 Project, issue, and status systems

- Jira is used for issues, workflows, work tracking, and exports, but the project estimate and PSP logic remains elsewhere.
- Status updates require manual coordination and can become stale without an explicit verification cycle.
- Problem-impact-resolution records and project risks may exist independently from the affected work packages and estimates.
### 1.3 Engineering architecture and PLC context

- PlantUML is already used to create hierarchical architecture diagrams and export visual representations.
- PLC and automation projects contain useful hierarchy and scope metadata. Structured exports from those engineering tools could become an input, but vendor-specific formats are difficult to connect reliably to commercial planning.
- The architecture should become an input to scope planning, not merely a picture added after the plan is created.
### 1.4 Estimation, resources, changes, and commercial output

- PERT-style estimates, phase splits, buffers, travel effort, and resource scenarios are calculated separately.
- Change requests must be isolated from the project baseline, including future implementation and testing tasks, commercial impact, and acceptance assumptions.
- Actual hours must be compared with planned hours, but source records may not map cleanly to work packages.
- Offers and change-order documents are generated manually from information already present in the planning model.
The repeated pattern is clear: the data exists, but its relationships, history, ownership, and validation state are not controlled consistently.


## 2. Problem statement

Custom engineering projects need a stable connection between technical scope, effort estimate, schedule, execution data, and commercial commitments. In the current tool landscape, this connection is often assembled manually.

| Problem | Operational consequence | Commercial consequence |
| --- | --- | --- |
| Fragmented source data | Duplicate entry and inconsistent status | Estimates and offers drift apart |
| Spreadsheet formula fragility | Silent blanks, broken references, manual repair | Wrong totals or delayed offers |
| No item-level version history | Unclear who changed scope or hours | Weak change justification and audit trail |
| Stale status information | Project reviews use unverified data | Late discovery of overruns |
| Actual hours not reconciled | No reliable learning loop | Future estimates repeat the same bias |
| Change requests outside the baseline model | Scope changes are copied manually | Unpriced or disputed work |
| Architecture disconnected from planning | Missing or duplicated work packages | Incomplete scope and risk |

The core problem is not the absence of another task board. It is the absence of a controlled engineering scope model that survives from early estimate through execution, change control, and final commercial verification.


## 3. Product vision and positioning

> **Key point:** Product vision: turn an engineering architecture into a versioned, phase-aware work-package model; baseline it; verify execution against actual hours; and generate controlled commercial outputs from the same data.

### 3.1 Initial target customer hypothesis

- Custom machine builders and special-purpose machinery companies.
- Industrial automation and systems-integration companies.
- Engineering SMEs and project organizations with repeated one-off delivery projects.
- Organizations with approximately 20 to 500 engineering users are a plausible initial segment, but this range must be validated rather than assumed.
### 3.2 Primary users

- Project managers and project controllers.
- Technical leads and discipline leads for automation, mechanics, electronics, software, and commissioning.
- Estimators, sales engineers, and change-request owners.
- Heads of Engineering, PMO leaders, and operations management as budget owners or sponsors.
### 3.3 Differentiated value proposition

The application should not compete by offering a prettier Gantt chart. Its differentiation should be the closed data chain below:

1. Architecture node -> work package -> phase allocation -> estimate version -> baseline -> Jira or time record -> actual-hour verification -> variance -> change request -> offer or change order.
That chain is specific enough to solve a real industrial-engineering problem and broad enough to become a platform later.


## 4. Product principles and non-goals

| Principle | Implication |
| --- | --- |
| Database is the source of truth | Spreadsheets become import/export formats, not the primary data store |
| Stable identifiers, not names, define relationships | Whitespace, renamed labels, and reordered columns cannot break links |
| Every important change is attributable | Item history includes author, timestamp, reason, and before/after values |
| Baselines are immutable | Changes are proposed in a controlled branch or overlay and merged only after approval |
| Status has a verification state | A value is not current merely because a cell contains text |
| Integrate rather than replace | Jira, ERP, time tracking, PLC tools, and document systems remain systems of record where appropriate |
| Import must be repeatable | Imports are idempotent, traceable, and reversible |
| Commercial output derives from engineering scope | Offers and change orders cannot silently diverge from the approved work-package model |

### Explicit non-goals for the first product

- Do not build a PLC programming environment.
- Do not replace Jira, an ERP, payroll, or the official time-recording system.
- Do not build a generic document-management platform.
- Do not attempt full MBSE, requirements management, resource scheduling, CRM, and accounting in the first release.
- Do not promise bidirectional synchronization with every engineering tool before the core work-package model is validated.

## 5. Core functional concept

### 5.1 Standard project templates

- Create a project from a controlled template containing disciplines, phase definitions, default buffers, rate cards, status values, approval roles, and document templates.
- Support company-level templates and customer-specific variants without copying uncontrolled spreadsheets.
- Version templates so existing projects retain the exact configuration used when they were created.
### 5.2 Hierarchical architecture as a source

- Import a hierarchy from PlantUML, CSV, JSON, or another structured representation.
- Assign stable IDs to architecture nodes and link one or more work packages to each node.
- Highlight architecture nodes with missing scope, duplicate scope, unresolved changes, or unverified estimates.
- Initially support read-only import and generated diagrams. Round-trip diagram editing should be deferred until a real customer need is proven.
### 5.3 Work-package model

- Each work package contains scope, discipline, owner, phase allocation, estimate, uncertainty, dependencies, assumptions, exclusions, acceptance criteria, source links, status, and commercial classification.
- Work packages may represent internal engineering, administration, service, supplier scope, travel, commissioning, or other configured categories.
- Every work package has a stable ID and an immutable version history.
### 5.4 Phase split

- Allocate a work package across project phases by hours, percentage, or a template rule.
- Enforce reconciliation so phase allocations always equal the total planned effort.
- Allow phase-specific owners, statuses, dates, and actual-hour comparisons where needed.
### 5.5 Improved PERT and uncertainty calculation

- Store optimistic, most-likely, and pessimistic estimates at work-package level.
- Calculate expected effort and variance, while keeping explicit contingency and management reserve separate to avoid double counting.
- Use dependencies and calendars to calculate critical paths and forecast phase completion.
- Later, add Monte Carlo simulation and confidence intervals if users can understand and act on the result.
- Use verified historical actuals to calibrate future estimate bias by discipline, phase, project type, or estimator.
### 5.6 Individual version history

- Record every material edit to scope, hours, owner, phase allocation, dependency, assumptions, status, or commercial classification.
- Display created, last modified, and last verified timestamps directly on each item.
- Show a human-readable diff, author, timestamp, reason, source, and approval state.
- Allow a project baseline to reference the exact version of every included work package.
### 5.7 Global status update and verification campaign

- A project-level status campaign marks all relevant items as verification required.
- Owners review each item, update it or confirm that it remains valid, then provide an authenticated attestation.
- The project dashboard distinguishes current, changed, verified, overdue, and not-applicable items.
- The first implementation should use identity-based attestation. Legally qualified electronic signatures are a separate requirement and should not be implied.
### 5.8 Change-request branch

- Create a change request as an isolated branch or overlay against a defined project baseline.
- Add, remove, or modify work packages without changing the live baseline.
- Calculate incremental hours, phase impact, dependencies, risk, schedule, supplier cost, travel, and assumptions.
- After approval, merge the accepted change into a new baseline while preserving the full decision history.
### 5.9 Closed-loop actual-hour verification

- Import actual hours from Jira, an ERP, a time-recording system, or CSV.
- Map entries to work packages through stable IDs where possible; flag unmatched or ambiguous records for reconciliation.
- Require a closing verification that explains material variances and confirms whether the estimate should be used for future calibration.
- Separate productive project work, internal administration, support, rework, travel, and unplanned change where the business needs that distinction.
### 5.10 Analytics and pivot-style reporting

- Provide interactive analysis by project, phase, discipline, owner, buffer class, status, architecture node, customer, supplier, and change request.
- Support planned vs. actual, estimate accuracy, burn, remaining effort, phase readiness, stale status, and unpriced change.
- Allow controlled export to Excel for ad hoc analysis without making the exported workbook the new master.
### 5.11 Automatic offer generation

- Generate a customer-facing offer or change-order document from selected approved work packages.
- Include scope, deliverables, phase assumptions, exclusions, acceptance conditions, effort or price, schedule impact, travel, supplier content, validity, and optional items.
- Use controlled templates and retain a snapshot of the exact data used for each generated document.
- Export at minimum to DOCX, PDF, and XLSX or CSV where commercial workflows require it.

## 6. Import and export concept

The integration layer is essential, but it is also the largest scope risk. The product should define a canonical import model and add adapters incrementally.

| Source or target | Initial capability | Later capability |
| --- | --- | --- |
| Excel | Mapped import from existing PSP tables; validation report; export views | Template-aware round trip for selected fields |
| Jira | Import or export issues and actual work using stable external IDs | Controlled synchronization with conflict handling |
| PlantUML | Import hierarchy and relationships; generate diagram | Selective round-trip editing |
| PLC or engineering tools | Generic CSV/JSON/XML connector contract | Vendor-specific adapters after feasibility and licensing research |
| ERP or time tracking | CSV/API actual-hour import | Scheduled synchronization and rate/cost mapping |
| Commercial documents | Generate DOCX/PDF/XLSX from approved scope | Customer portal and electronic approval |

### Canonical connector record

Every imported object should carry at least: source system, external object ID, object type, hierarchy path, name, source version, source timestamp, checksum, attributes, import batch, and mapping status. This makes imports repeatable and auditable.

### Data-quality controls

- Normalize whitespace, case rules, data types, units, and identifiers during import.
- Reject or quarantine duplicate keys and structurally invalid records.
- Produce an import report showing created, changed, unchanged, skipped, ambiguous, and failed records.
- Never silently convert a failed lookup into an apparently valid blank value.

## 7. Conceptual data model

| Entity | Purpose |
| --- | --- |
| Organization / Customer | Tenant, ownership, customer-specific rules |
| User / Role / Team | Access, ownership, approval, and attestation |
| Project | Commercial and technical project container |
| Project Template / Template Version | Reusable phases, categories, fields, rates, and workflows |
| Architecture Node | Hierarchical technical source object |
| Work Package | Stable identity of a scope item |
| Work Package Version | Immutable content snapshot and diff source |
| Phase / Phase Allocation | Distribution of effort, dates, and status across phases |
| Estimate / Uncertainty | Three-point estimate, buffers, cost, and confidence data |
| Dependency | Precedence and logical relationship between items |
| Baseline | Approved set of exact work-package versions |
| Status Campaign / Verification | Project-wide refresh request and item attestation |
| Change Request | Isolated change scope, impact, approval, and merge record |
| Actual Hour Entry | Imported execution data and reconciliation state |
| Source Link / Import Batch | Traceability to external systems and import history |
| Offer / Document Snapshot | Generated commercial output and source snapshot |
| Audit Event | Immutable security and business audit trail |

The central modeling decision is to separate the stable work-package identity from its versions. A baseline points to versions, not mutable rows. This enables reliable comparison between the original estimate, later status updates, approved changes, and final actuals.


## 8. End-to-end reference workflow

1. Create a project from a versioned company or customer template.
2. Import the technical hierarchy from PlantUML or a structured source.
3. Import or create work packages and link them to architecture nodes.
4. Assign phases, owners, dependencies, assumptions, and three-point estimates.
5. Run validation for missing scope, duplicate IDs, phase imbalance, dependency errors, and incomplete approvals.
6. Approve a project baseline that freezes the exact work-package versions.
7. Export execution items to Jira or link existing Jira issues.
8. Import actual hours and reconcile unmatched records throughout execution.
9. Trigger periodic status campaigns; owners update or attest each relevant item.
10. Create customer changes in a separate change-request branch, calculate impact, and generate an offer.
11. Merge approved changes into a new baseline and preserve the previous baseline.
12. At closure, verify actuals, document variances, and feed trusted history into future estimates.

## 9. User-interface concept

A practical desktop-oriented web interface could use four coordinated areas:

| Area | Purpose |
| --- | --- |
| Hierarchy panel | Architecture tree and PSP structure with status indicators |
| Work-package grid | Fast spreadsheet-like editing, filtering, bulk actions, and phase allocation |
| Detail and history panel | Scope, estimate, dependencies, source links, versions, comments, and approvals |
| Project command bar | Baseline, status campaign, change request, import, export, validation, and offer generation |

The interface must preserve the speed of Excel for bulk editing while enforcing database integrity. A slow form-only interface will fail because users will return to spreadsheets.


## 10. Reference technical architecture

The implementation should remain technology-neutral during market validation. A credible reference architecture is:

- Web client with a high-performance hierarchical grid and diagram viewer.
- Versioned API and application service for business rules, permissions, baselines, imports, and document generation.
- Relational database, preferably PostgreSQL-class, for normalized transactional data and auditability.
- Background workers for imports, synchronization, PERT or simulation runs, and document generation.
- Object storage for source files, generated offers, and immutable document snapshots.
- Connector framework for Excel, Jira, time systems, PlantUML, and later PLC or engineering-tool exports.
- OIDC or SAML-based identity integration for enterprise customers.
- Cloud SaaS as the default operating model, with single-tenant or on-premises deployment evaluated for customers with strict engineering-IP requirements.
### Important engineering properties

- Optimistic concurrency and clear conflict handling.
- Transactional baseline creation and change merging.
- Immutable audit events and item-version snapshots.
- Role-based permissions down to project, discipline, and commercial data where required.
- Import idempotency and source checksums.
- Export reproducibility: the same approved snapshot must regenerate the same commercial content.

## 11. Security, governance, and trust

- Engineering hierarchies, customer requirements, rate cards, estimates, and offers are commercially sensitive. Security is part of the product, not an enterprise add-on.
- Provide strict tenant isolation, encryption in transit and at rest, least-privilege access, audit logs, backup and restore, and configurable retention.
- Separate technical users from users allowed to see cost, rates, margin, or customer price.
- Make every automated calculation explainable and traceable to source inputs.
- Research customer requirements for Swiss and EU data location, supplier access, and on-premises deployment.
- Define the legal meaning of an in-app user attestation before describing it as a signature.

## 12. MVP and staged product scope

> **Key point:** Do not build the entire original feature list as an MVP. That would be a scope failure.

| Stage | Purpose | Included scope |
| --- | --- | --- |
| Validation prototype | Prove the workflow and import burden | Import one existing Excel PSP; hierarchy; work-package grid; version history; phase split; three-point estimate; baseline; simple change branch; Excel export |
| Paid pilot MVP | Prove operational value on a live project | Status campaign; actual-hour CSV/Jira import; reconciliation; planned-vs-actual analytics; controlled offer or change-order export; read-only PlantUML hierarchy import |
| Product V1 | Repeat the pilot across customers | Template management; permissions; connector configuration; dashboards; approval workflow; document snapshots; SaaS administration |
| Expansion | Add defensible automation and enterprise features | Advanced PERT/Monte Carlo; vendor-specific PLC/engineering adapters; scheduled Jira/ERP sync; on-premises deployment; historical estimation models |

### Minimum proof before a production build

- Import a representative existing project in hours, not weeks.
- Allow users to perform core bulk edits at near-spreadsheet speed.
- Demonstrate an item-level history and baseline diff that users trust.
- Reconcile actual hours and explain a meaningful project variance.
- Generate a usable change offer from approved work packages without manual re-entry.

## 13. Monetization hypotheses

The business model must be validated with buyers. Plausible options include:

| Revenue component | Rationale | Risk |
| --- | --- | --- |
| Paid discovery and pilot | Funds customer-specific mapping and proves value | Can become consulting unless product boundaries are enforced |
| Subscription per active user | Simple and familiar | Discourages broad participation in status verification |
| Subscription per active project or portfolio | Aligns price with project value | Requires clear definition of active usage |
| Enterprise or single-tenant license | Fits security-sensitive engineering customers | Long sales cycle and support burden |
| Connector modules | Charges for high-value integrations | Fragmented product and maintenance cost |
| Implementation and template migration | Reduces adoption friction | Low margin if every customer is unique |

A likely commercial path is a paid pilot followed by a recurring subscription, with implementation and advanced connectors priced separately. The exact pricing unit and level should not be guessed from the current concept; it must be tested against quantified customer value and procurement behavior.


## 14. Main risks and failure modes

| Risk | Why it matters | Mitigation or research test |
| --- | --- | --- |
| Feature sprawl | The concept can absorb every PM, ERP, and engineering feature | Lock the product around the scope-to-actual-to-change loop |
| Weak differentiation | Buyers may see it as another planning tool | Test positioning against Jira, MS Project, ERP/PSA, and MBSE alternatives |
| Import complexity | Existing data is inconsistent and customer-specific | Build a mapping prototype before the application |
| Spreadsheet inertia | Excel is fast, flexible, and already approved | Match bulk-edit speed and provide reversible import/export |
| No clear budget owner | Users may love it but lack purchasing authority | Interview champions and economic buyers separately |
| Enterprise sales burden | Security and integration reviews can dominate | Start with paid pilots and a narrow deployment model |
| Vendor-specific PLC integration | APIs, versions, and licenses may vary | Defer vendor adapters until demand and feasibility are proven |
| Bad historical data | Actuals may not be trustworthy enough for calibration | Track verification quality and do not train estimates on unverified records |
| Over-automation of offers | Commercial documents require judgment and legal review | Generate controlled drafts from approved data, not autonomous commitments |


## 15. Validation hypotheses and kill criteria

### Hypotheses to test

1. Target companies experience recurring estimate, traceability, status, and change-control pain at work-package level.
2. A Head of Engineering, PMO, project operations, or commercial lead owns enough budget to buy a solution.
3. The architecture-to-work-package relationship is a meaningful differentiator rather than a niche preference.
4. Existing Excel and Jira data can be imported without a bespoke software project for every customer.
5. Closed-loop actual-hour verification produces measurable improvement in estimates, status quality, or change recovery.
6. Customers will pay for a pilot before all integrations and enterprise features exist.
### Suggested proceed criteria

- At least 10 to 15 relevant customer interviews across several companies and roles.
- A clear majority reports the problem as recurring and costly, not merely annoying.
- At least five organizations agree to review a workflow prototype, and at least two show credible willingness to run a paid pilot or sign a meaningful letter of intent.
- A representative project can be imported and normalized with a reusable mapping process.
- The pilot can demonstrate economic value that materially exceeds software and onboarding cost.
### Suggested stop or pivot criteria

- Most pain is caused by poor process discipline and is adequately solved by configuring existing tools.
- Every customer requires a fundamentally different data model or months of integration work.
- Users want the application but no role owns a purchase budget.
- The architecture link is not valued and the remaining concept reduces to a generic project-planning product.
- Customers refuse to move sensitive project data into any deployable model the product can support economically.

## 16. Recommended immediate next steps

1. Freeze the product thesis in one sentence: architecture-driven work-package planning with versioned estimates, verified actuals, and controlled change-to-offer traceability.
2. Inventory the current Excel workbook structure, formulas, Power Query steps, phase database, tables, exports, and document templates. Convert that inventory into a canonical data dictionary.
3. Create a low-fidelity clickable prototype covering project import, work-package hierarchy, version diff, phase split, baseline, status campaign, change request, and planned-vs-actual view.
4. Build an import spike before a full product: take one representative workbook and normalize it into a relational schema with validation errors.
5. Conduct structured interviews with both users and buyers. Do not present the full feature list first; validate the underlying workflow and cost of failure.
6. Request a paid pilot or concrete commercial commitment before building enterprise integrations.

## 17. Preliminary recommendation

> **Key point:** Research: yes. Full build now: no. Paid import-and-workflow prototype: potentially yes.

The concept has credible domain value because it is based on repeated, concrete failures in industrial project planning rather than a speculative consumer idea. The combination of architecture, work-package estimates, actual-hour verification, change requests, and offer generation is commercially relevant.

However, the original feature list is not a product scope; it is a multi-year platform backlog. The standalone application is only justified if the validation proves three things: the architecture-to-commercial traceability is valued, onboarding can be standardized, and a budget owner will pay. Without those three, the product will become an expensive internal tool or a consulting-heavy custom solution.

The most defensible first product is therefore not a universal PSP application. It is an engineering scope-control system for custom machinery and automation projects, with Excel and Jira interoperability and a strict baseline/change/actuals model.


## Appendix A - Copy-ready deep research prompt

```text
Conduct a skeptical, evidence-based deep research assessment of the product concept below.

CONCEPT
A database-backed Engineering PSP / Work Breakdown Structure application for custom industrial engineering projects. It converts a hierarchical technical architecture into versioned work packages, supports phase allocation and improved PERT estimates, creates immutable project baselines, triggers status-verification campaigns, isolates change requests from the main project, imports actual hours from Jira/ERP/time systems, reconciles planned versus actual effort, and generates controlled offers or change orders from approved scope. It integrates with Excel, Jira, PlantUML, and later vendor-specific PLC or engineering-tool exports.

CORE PRODUCT THESIS
Architecture-driven work-package planning with versioned estimates, verified actuals, and controlled change-to-offer traceability for custom machine builders, industrial automation integrators, and engineering SMEs.

RESEARCH OBJECTIVE
Determine whether this should become a monetized standalone application, a narrower product, an integration add-on, an internal tool, or should not be built.

RESEARCH REQUIREMENTS
1. Validate the severity and frequency of the problem in custom machine building, industrial automation, systems integration, and engineering project organizations, especially in Switzerland, Germany, Austria, and the wider European market.
2. Identify users, champions, economic buyers, procurement barriers, security expectations, and deployment preferences.
3. Map direct and indirect competitors across project management, WBS/estimating, professional-services automation, ERP project controlling, Jira add-ons, requirements/ALM, MBSE, engineering change control, cost estimation, and proposal generation.
4. Compare the concept against credible alternatives such as better Excel governance, Jira configuration, Microsoft Project/Planner, Primavera-class tools, Smartsheet-class tools, ERP/PSA modules, and systems-engineering platforms.
5. Determine whether architecture-to-work-package-to-actual-to-change-to-offer traceability is differentiated and valuable, or whether it is too narrow.
6. Assess technical feasibility and integration risk for Excel, Jira, PlantUML, time systems, and vendor-specific PLC/engineering exports. Separate generic connector feasibility from vendor/version/licensing constraints.
7. Evaluate data-model and audit requirements for versioned work packages, immutable baselines, status attestations, change branches, actual-hour reconciliation, and reproducible offer generation.
8. Assess SaaS, single-tenant, and on-premises deployment requirements for sensitive engineering and commercial data.
9. Propose and compare monetization models: paid pilot, per-user subscription, per-project subscription, enterprise license, connector modules, implementation, and support.
10. Estimate plausible customer value and ROI drivers without inventing precision. Identify what metrics a pilot must measure.
11. Define a sharply limited MVP, a 12-month staged roadmap, required team capabilities, major cost drivers, and build-versus-buy decisions.
12. Produce explicit go, narrow, pivot, and stop criteria. Avoid confirmation bias.

EXPECTED OUTPUT
- Executive recommendation with confidence level.
- Problem and customer validation summary.
- Market and competitor landscape with a comparison matrix.
- Differentiation and positioning options.
- Buyer and go-to-market analysis.
- Technical feasibility and architecture assessment.
- Security and deployment assessment.
- Monetization and pricing hypotheses.
- MVP definition and staged roadmap.
- Critical assumptions, risks, and falsification tests.
- Customer interview guide for users and budget owners.
- Final recommendation: build, narrow, integrate, keep internal, or stop.

Use current, reputable sources and cite all market, product, pricing, and technical claims. Clearly separate verified facts, estimates, and inferences.
```

