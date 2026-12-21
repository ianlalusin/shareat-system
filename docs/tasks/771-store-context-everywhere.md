# T-771 — The store comes from the top bar or the tablet, everywhere

> **Status (21 Dec 2026):** TODO, not specified. Ian's ruling is bible row 599. Spec in plan mode before any build.

## Goal

One rule for "which store am I working on", with no exceptions:

- **ERP:** the store chosen in the top-bar picker. The picker lists only the stores the person may access.
- **Tablet (POS and Clock):** the store the tablet is linked to. A tablet shows no store picker. Moving a tablet to another store means linking it again (T-766).
- **Forms:** no form has its own store selector.

## Scope

1. Map every page and form in the app: which ones read a store, and where from (top bar, own selector, tablet, nothing). Record the map in this doc.
2. Fix the top-bar picker: only stores the person may access.
3. Remove every in-form store selector; read the top-bar store or the tablet's store instead.
4. Pages follow the top-bar store (DEF-1081), starting with Settings, Face clock-in (DEF-1080).
5. Tablets: hide the store picker; the linked store decides.

## Open for the spec

- How "All stores" (T-764, row 589) fits: which pages may show several stores, and which must ask for one first.
- What a page that needs one store shows while "All stores" is chosen.

## Linked

DEF-1080, DEF-1081, bible row 599, T-764, T-766. DEF-1082 (cashier Home) is checked alongside.
