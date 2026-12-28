<h1 align="center">ScopeΣ</h1>

<p align="center">
  <strong>Traceable scope and effort estimates for custom machinery and industrial automation projects.</strong><br>
  <sub>ASCII spelling: ScopeSigma. Formerly ScopeDelta.</sub>
</p>

<p align="center">
  <a href="LICENSING.md"><img alt="Licence: AGPL-3.0-or-later or commercial" src="https://img.shields.io/badge/licence-AGPL--3.0--or--later%20%7C%20commercial-blue"></a>
  <a href="https://github.com/Ullrich-Labs/ScopeSigma/releases/latest"><img alt="Release: v0.8.4" src="https://img.shields.io/badge/release-v0.8.4-blue"></a>
  <img alt="Platform: Docker; Linux production, Windows local (not verified)" src="https://img.shields.io/badge/platform-Docker%20%7C%20Linux%20production%20%7C%20Windows%20local%20(not%20verified)-lightgrey">
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/workspace-dark.png">
  <img alt="ScopeΣ scope workspace: a synthetic packaging-line project as a tree of groups and work packages, with expected and quoted effort per row and project totals" src="docs/assets/readme/workspace-light.png">
</picture>

One server and one PostgreSQL database hold all your projects. Build the scope as a tree,
estimate each work package with a versioned calculator, freeze the project as a baseline and
see exactly what changed between two versions, down to the work package.

## Why ScopeΣ

- **Estimates you can trace.** Every result shows its calculator version, inputs, components,
  warnings and rounding steps. No hidden spreadsheet formulas.
- **Baselines and deltas.** Freeze the whole project as an immutable baseline, then compare two
  baselines by work package, hierarchy, phase and project total.
- **History that is never overwritten.** Every change is an immutable revision inside a named
  Change Set, so you can always see who changed what, when and why.

## How it works

```mermaid
flowchart LR
  S["<b>Scope</b><br/>groups and<br/>work packages"] --> E["<b>Estimate</b><br/>versioned calculators,<br/>phases and resources"]
  E --> B["<b>Baseline</b><br/>immutable whole-<br/>project snapshot"]
  B --> C["<b>Compare</b><br/>delta between two<br/>baselines, traced"]
  C -. "scope changes" .-> S
```

## Feature gallery

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/calculator-trace-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/calculator-trace-dark.png">
          <img alt="ScopeΣ calculation details: a synthetic work package with its published calculator model version and the expanded calculation trace" src="docs/assets/readme/calculator-trace-light.png">
        </picture>
      </a>
      <p><strong>Calculator trace.</strong> Every estimate keeps its inputs, components and trace.</p>
    </td>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/baseline-comparison-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/baseline-comparison-dark.png">
          <img alt="ScopeΣ baseline comparison: synthetic baselines A and B with the net effort delta and the work packages that were moved, renamed, removed or changed" src="docs/assets/readme/baseline-comparison-light.png">
        </picture>
      </a>
      <p><strong>Baseline comparison.</strong> See what was added, removed, moved or recalculated, and by how much.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/phases-resources-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/phases-resources-dark.png">
          <img alt="ScopeΣ resource requirements: a synthetic work package with its staffing phase, a 30% FTE assignment and the calculated demand in hours" src="docs/assets/readme/phases-resources-light.png">
        </picture>
      </a>
      <p><strong>Phases and resources.</strong> Assign roles to a work package per phase as FTE; the demand in hours follows from the phase.</p>
    </td>
    <td width="50%" valign="top">
      <p><strong>Also included</strong></p>
      <ul>
        <li>Project export and import from a ScopeΣ export file</li>
        <li>Customer delta reports and CSV exports</li>
        <li>View mode by default; every edit names its author</li>
        <li>Browser backup download and verified server backups</li>
        <li>Light and dark themes</li>
      </ul>
    </td>
  </tr>
</table>

Select a screenshot to open it at full size. All screenshots show synthetic demo data and can be
refreshed with [docs/assets/readme/capture/run.sh](docs/assets/readme/capture/run.sh).

## Quick start

Choose a guide on the [installation page](docs/install/README.md).
The current release is **v0.8.4**. [Download the latest release](https://github.com/Ullrich-Labs/ScopeSigma/releases/latest)
or read the [v0.8.4 release notes](docs/releases/v0.8.4.md) and [change log](CHANGELOG.md).

> [!WARNING]
> The Linux bundle defaults to unprotected local mode. Use this mode only on
> a trusted network. Anyone who can reach the app can access projects,
> including hidden projects. Plain HTTP is unencrypted. Microsoft Entra ID
> sign-in and project access grants require a separate setup. Keep protected
> backups on another device and verify a backup before every update.
> [Sign-in and security model](docs/operations/SELF_HOSTING_REFERENCE.md#sign-in-mode)

## Local deploy (any Docker host)

Choose a local testing path on the [installation page](docs/install/README.md).
The self-hosting reference covers [Linux testing from source](docs/operations/SELF_HOSTING_REFERENCE.md#docker-setup)
and [localhost setup in WSL2](docs/operations/SELF_HOSTING_REFERENCE.md#wsl2-with-docker-desktop-localhost).
Windows local deployment is **NOT VERIFIED** until the owner's Windows test passes.

## Documentation

| Topic | Read |
|---|---|
| Install | [Choose an installation guide](docs/install/README.md) |
| Security model | [Security model and self-hosting](docs/11_OPERATIONS_BACKUP_AND_SECURITY.md#security-model-and-self-hosting) |
| Update | [Release update procedure](scripts/release/INSTALL.md#update-an-existing-release-installation), [update and recovery reference](docs/operations/SELF_HOSTING_REFERENCE.md#update-and-recovery) |
| Backup and restore | [Backups](scripts/release/INSTALL.md#backups-and-super-admin), [recovery runbook](docs/operations/RECOVERY_RUNBOOK.md) |
| Manuals | [Manual library](docs/manuals/index.html) (HTML, works offline). PDFs: [project manager](docs/manuals/pm-manual.pdf), [guided tour](docs/manuals/guided-tour.pdf), [calculators](docs/manuals/calculators.pdf), [known limitations](docs/manuals/known-limitations.pdf) |
| Architecture | [Architecture](docs/03_ARCHITECTURE.md), [repository layout](docs/14_REPOSITORY_ARCHITECTURE.md#repository-layout), [documentation index](docs/README.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Licence | [LICENSE](LICENSE), [LICENSING.md](LICENSING.md) |

## Licence and disclaimer

ScopeΣ is licensed under AGPL-3.0-or-later, with a commercial licence by arrangement ([LICENSING.md](LICENSING.md)).
It is provided free of charge: use it at your own risk, without warranty or liability, to the extent permitted by law.
