# Repository Separation and Source of Truth

Kanban Gravity is maintained across two distinct GitHub repositories. Their roles must never be confused.

## 1. V1 — Legacy Reference Repository

Repository: <https://github.com/groovybronx/kanban-gravity>

This repository contains the existing, functional Kanban Gravity V1 plugin.

It is the reference source for:

- Understanding existing functionality and user workflows.
- Auditing the current implementation and technical architecture.
- Identifying reusable components, services, utilities and integrations.
- Understanding existing data structures and migration requirements.
- Evaluating what should be preserved, redesigned or discarded.

**V1 is a reference repository. Do not implement V2 features or make changes to V1 unless explicitly instructed.**

Existing V1 implementation decisions are not automatically binding for V2.

## 2. V2 — New Development Repository

Repository: <https://github.com/groovybronx/kanban-gravity-v2>

This is the dedicated repository for Kanban Gravity V2.

It currently contains the V2 product, domain, memory, architecture and migration specifications. It will become the repository containing the complete V2 implementation.

All V2 development work must take place in this repository.

The V2 documentation is the source of truth for target product behavior, domain modeling, architecture and implementation decisions.

## 3. Mandatory Working Rules

When working on Kanban Gravity V2:

1. Treat V1 exclusively as a legacy reference and source of implementation knowledge.
2. Treat V2 as the sole target for new development.
3. Never modify V1 unless explicitly requested.
4. Never assume that V1 behavior or architecture must be reproduced in V2.
5. Reuse V1 code only when justified by the V2 specifications and reuse strategy.
6. Do not confuse an existing V1 capability with an implemented or validated V2 capability.
7. When documentation, implementation status or technical assumptions conflict, explicitly report the discrepancy rather than silently choosing one.

**Fundamental distinction: V1 explains where the project comes from. V2 defines where the project is going and where all new development must happen.**
