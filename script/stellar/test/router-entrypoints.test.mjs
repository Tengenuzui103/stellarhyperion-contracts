import assert from "node:assert/strict";
import { test } from "node:test";
import { validateRouterEntrypoints } from "../check-router-entrypoints.mjs";

const SPEC = [
  {
    function_v0: {
      name: "get_adapter",
      inputs: [{ name: "route", type: { udt: { name: "RouteKind" } } }],
      outputs: [{ result: { ok_type: "address", error_type: { udt: { name: "HyperionError" } } } }],
    },
  },
  {
    function_v0: {
      name: "quote_routes_for_destination",
      inputs: [
        { name: "token", type: "address" },
        { name: "amount", type: "i128" },
        { name: "destination_decimals", type: "u32" },
        { name: "destination_chain", type: { option: { value_type: "string" } } },
      ],
      outputs: [],
    },
  },
  {
    function_v0: {
      name: "get_claim",
      inputs: [{ name: "id", type: "u64" }],
      outputs: [{ result: { ok_type: "u64", error_type: { udt: { name: "HyperionError" } } } }],
    },
  },
  {
    function_v0: {
      name: "was_processed",
      inputs: [
        { name: "route", type: { udt: { name: "RouteKind" } } },
        { name: "message_id", type: { bytes_n: { n: 32 } } },
      ],
      outputs: [],
    },
  },
  {
    udt_enum_v0: {
      name: "RouteKind",
      cases: [
        { name: "Cctp", value: 0 },
        { name: "AxelarIts", value: 1 },
        { name: "AxelarGmp", value: 2 },
        { name: "Allbridge", value: 3 },
      ],
    },
  },
];

const SETUP = `
\`\`\`bash
ROUTER=CCXPCT3YFLVANSF3AQMYCCZVGCMLTURAYQ6O6DYGQJMTKVYQL6NTOC2V
TOKEN=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
ACCOUNT=GDXRQQETEZHGRJTE3U7DYGIWGGYGMM6EAS5NWGPGN2WXFXZYZ6QZIANA
AMOUNT=1000000
MESSAGE_ID=0000000000000000000000000000000000000000000000000000000000000000
\`\`\`
`;

function command(method, args = "") {
  return `stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no -- ${method}${args}`;
}

test("accepts exact typed read-only examples and optional arguments", () => {
  const markdown = `${SETUP}
\`\`\`bash
${command("get_adapter", ' --route 0')}
${command("quote_routes_for_destination", ' --token "$TOKEN" --amount "$AMOUNT" --destination_decimals 7 --destination_chain sepolia')}
${command("quote_routes_for_destination", ' --token "$TOKEN" --amount "$AMOUNT" --destination_decimals 7')}
${command("get_claim", ' --id 1')}
${command("was_processed", ' --route 1 --message_id "$MESSAGE_ID"')}
\`\`\`
`;
  const result = validateRouterEntrypoints(markdown, SPEC, { requireCategories: true });
  assert.deepEqual(result.errors, []);
  assert.equal(result.examples.length, 5);
});

test("rejects route names instead of exact u32 tags", () => {
  const markdown = `${SETUP}\n\`\`\`bash\n${command("get_adapter", " --route cctp")}\n\`\`\`\n`;
  const result = validateRouterEntrypoints(markdown, SPEC);
  assert.match(result.errors[0].message, /RouteKind expects one of/);
});

test("rejects out-of-range enum tags and decimal i128 amounts", () => {
  const markdown = `${SETUP}
\`\`\`bash
${command("get_adapter", " --route 9")}
${command("quote_routes_for_destination", ' --token "$TOKEN" --amount 0.1 --destination_decimals 7')}
\`\`\`
`;
  const result = validateRouterEntrypoints(markdown, SPEC);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0].message, /RouteKind expects one of/);
  assert.match(result.errors[1].message, /expected i128 integer/);
});

test("rejects unknown methods and arguments and missing required arguments", () => {
  const markdown = `${SETUP}
\`\`\`bash
${command("get_missing")}
${command("get_adapter", " --route 0 --extra 1")}
${command("get_claim", "")}
\`\`\`
`;
  const result = validateRouterEntrypoints(markdown, SPEC);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0].message, /not in the generated contract spec/);
  assert.match(result.errors[1].message, /unknown argument --extra/);
  assert.match(result.errors[2].message, /missing required argument --id/);
});

test("rejects non-read-only or non-testnet invocations and signing options", () => {
  const write = `stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send yes -- get_claim --id 1`;
  const mainnet = `stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network mainnet --send=no -- get_claim --id 1`;
  const signing = `stellar contract invoke --id "$ROUTER" --source-account "$ACCOUNT" --network testnet --send=no --sign-with-key alice -- get_claim --id 1`;
  const markdown = `${SETUP}\n\`\`\`bash\n${write}\n${mainnet}\n${signing}\n\`\`\`\n`;
  const result = validateRouterEntrypoints(markdown, SPEC);
  assert.ok(result.errors.some((error) => /forbidden signing\/write/.test(error.message)));
  assert.ok(result.errors.some((error) => /--network testnet/.test(error.message)));
  assert.ok(result.errors.some((error) => /--send=no/.test(error.message)));
  assert.ok(result.errors.some((error) => /signing option/.test(error.message)));
});

test("rejects unresolved variables and malformed addresses or bytes", () => {
  const markdown = `${SETUP}
\`\`\`bash
${command("get_adapter", " --route $ROUTE")}
${command("quote_routes_for_destination", ' --token not-an-address --amount "$AMOUNT" --destination_decimals 7')}
${command("was_processed", ' --route 1 --message_id 1234')}
\`\`\`
`;
  const result = validateRouterEntrypoints(markdown, SPEC);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0].message, /unresolved variable \$ROUTE/);
  assert.match(result.errors[1].message, /expected Stellar address/);
  assert.match(result.errors[2].message, /expected 64 hex characters/);
});

test("rejects examples without route, fee quote or recovery coverage when required", () => {
  const markdown = `${SETUP}\n\`\`\`bash\n${command("get_adapter", " --route 0")}\n\`\`\`\n`;
  const result = validateRouterEntrypoints(markdown, SPEC, { requireCategories: true });
  assert.deepEqual(
    result.errors.map((error) => error.message),
    ["missing fee quotes example", "missing recovery inspection example"],
  );
});
