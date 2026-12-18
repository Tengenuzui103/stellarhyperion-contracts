# Recovery semantics for old claim metadata formats

Claims written before later storage additions keep their original `PendingClaim` record. Newer
facts live in separate sidecar entries, so an older claim can simply lack them. This page lists
what may be missing, what can still be established by a read, and how a client should show an
unknown value. Source: `soroban/crates/hyperion-router/src/storage.rs` and `types.rs`.

## Which historical fields may be missing

| Fact                       | Where it is stored            | Older claims                                                      |
| -------------------------- | ----------------------------- | ----------------------------------------------------------------- |
| Core claim record          | `Claim(id)` (`PendingClaim`)  | Always present while live: `id`, `recipient`, `token`, `amount`, `route`, `source_chain`, `source_nonce`, `created_at`, `settled` |
| Full provenance            | `ClaimProvenance(id)`         | May be absent; `get_claim_provenance(id)` returns `None`          |
| Settlement time            | `ClaimSettledAt(id)`          | May be absent for a settled claim; it is then never archived      |
| Failure reason             | failure sidecar               | Absent reads as reason `0` (no retained failure)                  |
| Schema version             | instance `SchemaVersion`      | Missing on an initialized router reads as `LEGACY_SCHEMA_VERSION` (1); current is 3 |
| Liability tracking marker  | instance liability marker     | Missing means `claim_liability(token).known = false`              |
| Build compatibility        | derived from instance state   | `get_build_compatibility()` reports `build_version`, stored `schema_version` and a `compatible` boolean |

## Reads that still establish recovery facts

- `audit_claim(id)` reads the original record without extending its TTL, so a report does not
  change what it measures. `get_claim(id)` returns the same record and does extend TTL.
- `claim_history(id)` answers `Live`, `Archived` or `Unavailable`. `Archived` is permanent.
  `Unavailable` inside the claim counter means the live entry needs RPC restoration; an id above
  `claim_count` was never created.
- `get_migration_status()` reports `current_version`, `target_version` and migrated totals, so an
  operator can tell whether a router still reads legacy records.
- `get_build_compatibility()` returns one read-only response for local reconciliation:
  `build_version` identifies this router build and `compatible` is `true` only for a current
  schema with no pending migration and with liability tracking present. Historical schemas,
  future schemas, pending migrations, missing liability markers and uninitialized routers report
  `compatible = false`. The view changes no storage, TTL or events.
- A legacy claim stays readable and settleable. Settlement always pays the saved `recipient` and
  `amount`; restoration or migration never redirects it.

## Displaying unknown values

- Show a claim from its `PendingClaim` record even when every sidecar is missing. A missing
  sidecar never hides the claim.
- Render a missing field as "not recorded" (provenance, settlement time) rather than as zero,
  an empty string, the current ledger time or a guessed route.
- Do not infer a failure reason, source message id or settlement time from defaults.
- If `claim_liability(token).known` is `false`, display liability as unknown and not as solvent.
- If `claim_history(id)` is `Unavailable`, say the entry is unavailable and needs restoration;
  do not display it as settled, archived or nonexistent.
