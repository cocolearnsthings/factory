---
id: DEMO-4
status: needsInput
owner: demo
dependsOn: []
created: 2026-12-01T08:04:00.000Z
---
Print the greeting in upper case

`sh greet.sh --upper` must print `HELLO`.

## Acceptance criteria

- `sh greet.sh --upper` prints `HELLO`.
- `sh check.sh` passes.

## Updates

### 2026-12-01T09:14:00.000Z u-5a01c3e2

Question: must `--upper` also change the farewell text?

### 2026-12-01T09:40:00.000Z u-9b7d04f1

No. Change only the greeting.
