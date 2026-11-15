---
id: FAC-2
status: ready
owner:
dependsOn: [FAC-1]
created: 2026-12-01T08:02:00.000Z
---
Add a farewell option to the greeting script

`sh greet.sh --farewell` must print `goodbye`.

## Acceptance criteria

- `sh greet.sh` prints `hello`, as before.
- `sh greet.sh --farewell` prints `goodbye`.
- `sh check.sh` passes.
