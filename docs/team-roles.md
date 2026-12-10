# StockRoom Phase 1 – Team Roles and Module Distribution

## Purpose

This document records the proposed owners for the eight Phase 1 modules and the team's working roles.

**Status:** Proposed — pending confirmation from all team members  
**Project:** StockRoom Phase 1: Inventory Core

## Module Ownership

| No. | Phase 1 module | Owner | Main responsibility |
|---:|---|---|---|
| 1 | Organisation | Kriti | Manage organisation details and organisation records. |
| 2 | Item Master | Deep Ankush Sawant | Manage item/product information and related frontend screens. |
| 3 | Ledger | Matte Bharath | Record stock movements and maintain the inventory transaction history. |
| 4 | Receiving | Komal Shailesh Ayya | Record stock received into inventory. |
| 5 | Transfers | Komal Shailesh Ayya | Manage stock transfers between locations. |
| 6 | Counts | Kriti | Record physical stock counts and identify differences from system quantities. |
| 7 | Data Loader | Matte Bharath | Import client data, including supported spreadsheet files. |
| 8 | Live Updates | Deep Ankush Sawant | Display inventory changes and updates in the application. |

## Team Roles

| Team member | Role | Assigned modules / responsibilities |
|---|---|---|
| Kriti | Organisation and Stock Count Module Developer; task documentation | Organisation, Counts; prepare and maintain this team-roles document. |
| Deep Ankush Sawant | Frontend Developer | Item Master, Live Updates; frontend screens and user interface. |
| Matte Bharath | Backend and Data Integration Developer | Ledger, Data Loader; backend logic and data import. |
| Komal Shailesh Ayya | Inventory Operations Module Developer; repository owner | Receiving, Transfers; maintain repository access and coordinate team collaboration. |

## Collaboration and Git Workflow

- Each module has one primary owner.
- Team members should coordinate API contracts and database requirements with the relevant teammates before integrating their work.
- Work should be done on a separate feature branch; do not push directly to `main`.
- Push the branch and open a pull request for review before merging.
- Do not commit passwords, secrets, or `.env` files.
- Use clear, small commits and update the team when work is ready for review.

## Team Agreement

This distribution is a proposed allocation based on the preferences and information shared so far. All four team members must review it and confirm that they agree before it is treated as final.

| Team member | Agreement / confirmation |
|---|---|
| Kriti | Pending |
| Deep Ankush Sawant | Pending |
| Matte Bharath | Pending |
| Komal Shailesh Ayya | Pending |

**Document path in the repository:** `docs/team-roles.md`
