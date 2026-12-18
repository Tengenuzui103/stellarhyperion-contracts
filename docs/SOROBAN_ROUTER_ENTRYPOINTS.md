# Soroban router read-only entrypoint examples

These Stellar Testnet examples cover route checks, fee quotes and recovery inspection for the
current Soroban router contract specification (`testdata/capabilities/soroban-router.cap`).
Every command uses `--send=no`, so it only simulates a read and never signs or submits a
transaction. `--source-account` is a public account address used only to build that simulation.

Set these public values in the shell before running the commands. `TOKEN` is the Stellar Testnet
USDC Stellar Asset Contract and `ACCOUNT` is a public account address:

```bash
ROUTER=CCXPCT3YFLVANSF3AQMYCCZVGCMLTURAYQ6O6DYGQJMTKVYQL6NTOC2V
TOKEN=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
ACCOUNT=GDXRQQETEZHGRJTE3U7DYGIWGGYGMM6EAS5NWGPGN2WXFXZYZ6QZIANA
AMOUNT=1000000
DESTINATION_DECIMALS=7
CLAIM_ID=1
TRANSFER_NONCE=1
MESSAGE_ID=0000000000000000000000000000000000000000000000000000000000000000
```

Route tags are exact `u32` integers: `0` CCTP, `1` Axelar ITS, `2` Axelar GMP and `3`
Allbridge. Amounts are exact `i128` base-unit integers, never decimal or floating-point values.
Destination decimals are exact `u32` integers, addresses are StrKey `Address` strings, and
`message_id` is a 32-byte value as 64 hexadecimal characters.

The active deployment exposes a subset of the current specification until it is upgraded. Use a
Testnet deployment built from the current source when an example names a newer entrypoint.

## Route checks

```bash
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_config
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_adapter --route 0
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_rail_receiver --route 1
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- is_route_enabled --route 1
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_route_config --route 1
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_token --token "$TOKEN"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- flow_available --token "$TOKEN" --route 1
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- destination_flow_available --token "$TOKEN" --route 1 --chain sepolia
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- destination_flow_limit --token "$TOKEN" --route 1 --chain sepolia
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- effective_destination_flow_limit --token "$TOKEN" --route 1 --chain sepolia
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- supports_paid_route --route 1
```

## Fee quotes

```bash
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- quote_routes --token "$TOKEN" --amount "$AMOUNT" --destination_decimals "$DESTINATION_DECIMALS"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- quote_routes_for_destination --token "$TOKEN" --amount "$AMOUNT" --destination_decimals "$DESTINATION_DECIMALS" --destination_chain sepolia
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- quote_routes_v2 --token "$TOKEN" --amount "$AMOUNT" --destination_decimals "$DESTINATION_DECIMALS"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- quote_fingerprint --route 1 --token "$TOKEN" --destination_decimals "$DESTINATION_DECIMALS"
```

## Recovery inspection

```bash
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_migration_status
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- claim_count
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- last_out_nonce
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- claim_history --id "$CLAIM_ID"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_claim --id "$CLAIM_ID"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- audit_claim --id "$CLAIM_ID"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_claim_provenance --id "$CLAIM_ID"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- claim_failure_reason --id "$CLAIM_ID"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- preview_claim_recipient --id "$CLAIM_ID"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- claim_liability --token "$TOKEN"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- get_transfer --nonce "$TRANSFER_NONCE"
stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- was_processed --route 0 --message_id "$MESSAGE_ID"
```

The examples are checked against the generated contract specification with:

```bash
node script/stellar/check-router-entrypoints.mjs \
  --doc docs/SOROBAN_ROUTER_ENTRYPOINTS.md \
  --wasm soroban/target/wasm32v1-none/release/hyperion_router.wasm
```

The checker rejects unknown methods or argument names, missing required arguments, values whose
types do not match the generated specification, non-Testnet reads, non-read-only invocations and
signing options.
