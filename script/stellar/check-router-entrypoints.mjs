#!/usr/bin/env node
/** Validate documented router entrypoint examples against a generated contract spec. */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SHELL_LANGUAGES = new Set(["bash", "sh", "shell"]);
const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const CONTRACT_RE = /^C[A-Z2-7]{55}$/;
const ACCOUNT_RE = /^G[A-Z2-7]{55}$/;
const INTEGER_RE = /^-?(0|[1-9][0-9]*)$/;
const SIGNING_FLAGS = new Set([
  "--sign-with-key",
  "--sign-with-lab",
  "--sign-with-ledger",
  "--auto-sign",
  "--hd-path",
]);
const FORBIDDEN_DOC_PATTERNS = [
  /--send(?:\s+|=)yes\b/i,
  /--is-view\b/i,
  /--sign-with-/i,
  /--auto-sign\b/i,
  /\bstellar\s+keys\b/i,
  /\bstellar\s+contract\s+(?:upload|deploy|install)\b/i,
];
const ROUTE_CHECK_METHODS = new Set([
  "get_config",
  "get_adapter",
  "get_rail_receiver",
  "is_route_enabled",
  "get_route_config",
  "get_token",
  "flow_available",
  "destination_flow_available",
  "destination_flow_limit",
  "effective_destination_flow_limit",
  "supports_paid_route",
]);
const FEE_QUOTE_METHODS = new Set([
  "quote_routes",
  "quote_routes_for_destination",
  "quote_routes_v2",
  "quote_fingerprint",
]);
const RECOVERY_METHODS = new Set([
  "get_migration_status",
  "claim_count",
  "last_out_nonce",
  "claim_history",
  "get_claim",
  "audit_claim",
  "get_claim_provenance",
  "claim_failure_reason",
  "preview_claim_recipient",
  "claim_liability",
  "get_transfer",
  "was_processed",
]);

function codeLines(markdown) {
  const lines = markdown.split(/\r?\n/);
  const entries = [];
  let language = null;
  let buffer = "";
  let startLine = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = line.match(/^\s*```\s*([A-Za-z0-9_-]*)\s*$/);
    if (fence) {
      if (language === null) {
        language = fence[1].toLowerCase();
      } else {
        if (buffer.trim()) {
          entries.push({ line: startLine, text: buffer.trim() });
          buffer = "";
        }
        language = null;
      }
      continue;
    }
    if (language === null || !SHELL_LANGUAGES.has(language)) continue;
    if (!buffer) startLine = index + 1;
    buffer += buffer ? ` ${line.trim()}` : line;
    if (buffer.trimEnd().endsWith("\\")) {
      buffer = buffer.trimEnd().slice(0, -1);
      continue;
    }
    const text = buffer.trim();
    buffer = "";
    if (!text || text.startsWith("#")) continue;
    entries.push({ line: startLine, text });
  }
  if (buffer.trim()) entries.push({ line: startLine, text: buffer.trim() });
  return entries;
}

function shellSplit(text) {
  const tokens = [];
  let current = "";
  let hasToken = false;
  let quote = null;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      hasToken = true;
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null;
      } else if (char === "\\" && index + 1 < text.length) {
        current += text[++index];
      } else {
        current += char;
      }
      hasToken = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasToken = true;
      continue;
    }
    if (char === "\\") {
      if (index + 1 >= text.length) throw new Error("trailing backslash");
      current += text[++index];
      hasToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    if (";|&`<>".includes(char) || (char === "$" && text[index + 1] === "(")) {
      throw new Error(`unsupported shell operator '${char}'`);
    }
    current += char;
    hasToken = true;
  }
  if (quote) throw new Error("unterminated shell quote");
  if (hasToken) tokens.push(current);
  return tokens;
}

function expandVariables(value, variables, stack = []) {
  const expanded = value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (_, braced, plain) => {
      const name = braced || plain;
      if (stack.includes(name)) throw new Error(`cyclic variable $${name}`);
      if (!variables.has(name)) throw new Error(`unresolved variable $${name}`);
      return expandVariables(variables.get(name), variables, [...stack, name]);
    },
  );
  if (expanded.includes("$")) throw new Error(`unsupported shell expansion in '${value}'`);
  return expanded;
}

function describeType(type) {
  if (typeof type === "string") return type;
  if (type.option) return `Option<${describeType(type.option.value_type)}>`;
  if (type.udt) return type.udt.name;
  if (type.bytes_n) return `BytesN<${type.bytes_n.n}>`;
  if (type.vec) return `Vec<${describeType(type.vec.element_type)}>`;
  return JSON.stringify(type);
}

function indexContractSpec(entries) {
  if (!Array.isArray(entries)) throw new Error("contract spec must be a JSON array");
  const methods = new Map();
  const types = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.function_v0) methods.set(entry.function_v0.name, entry.function_v0);
    if (entry.udt_struct_v0) types.set(entry.udt_struct_v0.name, { kind: "struct", value: entry.udt_struct_v0 });
    if (entry.udt_enum_v0) types.set(entry.udt_enum_v0.name, { kind: "enum", value: entry.udt_enum_v0 });
    if (entry.udt_error_enum_v0) types.set(entry.udt_error_enum_v0.name, { kind: "enum", value: entry.udt_error_enum_v0 });
    if (entry.udt_union_v0) types.set(entry.udt_union_v0.name, { kind: "union", value: entry.udt_union_v0 });
  }
  return { methods, types };
}

function requireCanonicalInteger(value, min, max, typeName) {
  if (!INTEGER_RE.test(value)) {
    throw new Error(`expected ${typeName} integer, got '${value}'`);
  }
  const parsed = BigInt(value);
  if (parsed < min || parsed > max) throw new Error(`${value} is outside ${typeName}`);
}

function validateValue(value, type, types) {
  if (typeof type === "string") {
    switch (type) {
      case "address":
        if (!ADDRESS_RE.test(value)) throw new Error(`expected Stellar address, got '${value}'`);
        return;
      case "bool":
        if (value !== "true" && value !== "false") throw new Error(`expected bool, got '${value}'`);
        return;
      case "string":
        if (!value) throw new Error("expected non-empty string");
        return;
      case "bytes":
        if (!/^(?:[0-9a-fA-F]{2})*$/.test(value)) throw new Error(`expected hex bytes, got '${value}'`);
        return;
      case "u32":
        requireCanonicalInteger(value, 0n, (1n << 32n) - 1n, "u32");
        return;
      case "u64":
        requireCanonicalInteger(value, 0n, (1n << 64n) - 1n, "u64");
        return;
      case "u128":
        requireCanonicalInteger(value, 0n, (1n << 128n) - 1n, "u128");
        return;
      case "i32":
        requireCanonicalInteger(value, -(1n << 31n), (1n << 31n) - 1n, "i32");
        return;
      case "i64":
        requireCanonicalInteger(value, -(1n << 63n), (1n << 63n) - 1n, "i64");
        return;
      case "i128":
        requireCanonicalInteger(value, -(1n << 127n), (1n << 127n) - 1n, "i128");
        return;
      case "u256":
        requireCanonicalInteger(value, 0n, (1n << 256n) - 1n, "u256");
        return;
      case "i256":
        requireCanonicalInteger(value, -(1n << 255n), (1n << 255n) - 1n, "i256");
        return;
      default:
        throw new Error(`unsupported example type '${type}'`);
    }
  }
  if (type.option) {
    validateValue(value, type.option.value_type, types);
    return;
  }
  if (type.bytes_n) {
    const expected = Number(type.bytes_n.n) * 2;
    if (!new RegExp(`^[0-9a-fA-F]{${expected}}$`).test(value)) {
      throw new Error(`expected ${expected} hex characters for BytesN<${type.bytes_n.n}>, got '${value}'`);
    }
    return;
  }
  if (type.udt) {
    const typeName = type.udt.name;
    const definition = types.get(typeName);
    if (!definition) throw new Error(`type '${typeName}' is missing from the contract spec`);
    if (definition.kind === "enum") {
      const cases = definition.value.cases ?? [];
      const choices = cases.map((entry) => `${entry.value} (${entry.name})`).join(", ");
      if (!INTEGER_RE.test(value)) {
        throw new Error(`${typeName} expects one of ${choices}; got '${value}'`);
      }
      requireCanonicalInteger(value, 0n, (1n << 32n) - 1n, typeName);
      const numeric = Number(value);
      if (!cases.some((entry) => entry.value === numeric)) {
        throw new Error(`${typeName} expects one of ${choices}; got '${value}'`);
      }
      return;
    }
    throw new Error(`unsupported argument type '${typeName}' (${definition.kind})`);
  }
  if (type.vec) {
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error(`expected JSON array for Vec<${describeType(type.vec.element_type)}>, got '${value}'`);
    }
    if (!Array.isArray(parsed)) throw new Error(`expected JSON array for Vec, got '${value}'`);
    for (const item of parsed) validateValue(String(item), type.vec.element_type, types);
    return;
  }
  throw new Error(`unsupported argument type ${JSON.stringify(type)}`);
}

function parseInvocation(text, variables, spec, line) {
  const tokens = shellSplit(text);
  if (tokens[0] !== "stellar") return null;
  if (tokens[1] === "keys") throw new Error("signing/key commands are not allowed in read-only examples");
  if (tokens[1] !== "contract" || tokens[2] !== "invoke") {
    throw new Error("only read-only 'stellar contract invoke' examples are allowed");
  }
  const separator = tokens.indexOf("--", 3);
  if (separator < 0) throw new Error("missing '--' before contract method");
  if (tokens.indexOf("--", separator + 1) >= 0) throw new Error("multiple '--' separators");

  const options = new Map();
  for (let index = 3; index < separator; ) {
    let key = tokens[index];
    if (!key.startsWith("--")) throw new Error(`unexpected invoke option '${key}'`);
    let value;
    if (key.includes("=")) {
      const at = key.indexOf("=");
      value = key.slice(at + 1);
      key = key.slice(0, at);
      index += 1;
    } else {
      if (index + 1 >= separator) throw new Error(`option ${key} needs a value`);
      value = tokens[index + 1];
      index += 2;
    }
    if (SIGNING_FLAGS.has(key) || key.startsWith("--sign-")) {
      throw new Error(`signing option '${key}' is not allowed`);
    }
    const canonical =
      key === "--id" ? "--contract-id" :
      key === "--source" || key === "-s" ? "--source-account" :
      key === "-n" ? "--network" :
      key;
    if (!["--contract-id", "--source-account", "--network", "--send", "--rpc-url"].includes(canonical)) {
      throw new Error(`unexpected invoke option '${key}'`);
    }
    options.set(canonical, expandVariables(value, variables));
  }

  const network = options.get("--network");
  if (!network || network !== "testnet") throw new Error("read examples must use --network testnet");
  if (!options.has("--send")) throw new Error("missing --send=no");
  if (options.get("--send") !== "no") throw new Error("read examples must use --send=no");
  const contract = options.get("--contract-id");
  if (!contract || !CONTRACT_RE.test(contract)) throw new Error(`expected contract address for --id, got '${contract ?? ""}'`);
  const source = options.get("--source-account");
  if (!source || !ACCOUNT_RE.test(source)) throw new Error(`expected public G account for --source-account, got '${source ?? ""}'`);

  const method = tokens[separator + 1];
  if (!method || method.startsWith("--")) throw new Error("missing contract method after '--'");
  const definition = spec.methods.get(method);
  if (!definition) throw new Error(`method '${method}' is not in the generated contract spec`);
  const inputs = new Map((definition.inputs ?? []).map((input) => [input.name, input]));
  const args = new Map();
  for (let index = separator + 2; index < tokens.length; ) {
    let key = tokens[index];
    if (!key.startsWith("--") || key.length === 2) throw new Error(`unexpected argument '${key}'`);
    let raw;
    if (key.includes("=")) {
      const at = key.indexOf("=");
      raw = key.slice(at + 1);
      key = key.slice(2, at);
      index += 1;
    } else {
      key = key.slice(2);
      if (index + 1 >= tokens.length) throw new Error(`argument --${key} needs a value`);
      raw = tokens[index + 1];
      index += 2;
    }
    if (args.has(key)) throw new Error(`duplicate argument --${key}`);
    const input = inputs.get(key);
    if (!input) throw new Error(`unknown argument --${key} for ${method}`);
    const value = expandVariables(raw, variables);
    try {
      validateValue(value, input.type, spec.types);
    } catch (error) {
      throw new Error(`--${key} for ${method}: ${error.message}`);
    }
    args.set(key, value);
  }
  for (const input of definition.inputs ?? []) {
    if (args.has(input.name)) continue;
    if (input.type && input.type.option) continue;
    throw new Error(`missing required argument --${input.name} (${describeType(input.type)}) for ${method}`);
  }
  return { line, method, args: [...args.keys()] };
}

export function validateRouterEntrypoints(markdown, rawSpec, options = {}) {
  const { requireCategories = false } = options;
  const errors = [];
  const examples = [];
  for (const pattern of FORBIDDEN_DOC_PATTERNS) {
    const match = markdown.match(pattern);
    if (match) errors.push({ line: null, method: null, message: `forbidden signing/write instruction '${match[0]}'` });
  }
  let spec;
  try {
    spec = indexContractSpec(rawSpec);
  } catch (error) {
    return { examples, errors: [{ line: null, method: null, message: error.message }] };
  }
  let entries;
  try {
    entries = codeLines(markdown);
  } catch (error) {
    return { examples, errors: [{ line: null, method: null, message: error.message }] };
  }
  const variables = new Map();
  const commands = [];
  for (const entry of entries) {
    const assignment = entry.text.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (assignment) {
      try {
        const values = shellSplit(assignment[2]);
        if (values.length !== 1) throw new Error("assignment must have one shell value");
        variables.set(assignment[1], values[0]);
      } catch (error) {
        errors.push({ line: entry.line, method: null, message: error.message });
      }
    } else {
      commands.push(entry);
    }
  }
  for (const entry of commands) {
    try {
      const example = parseInvocation(entry.text, variables, spec, entry.line);
      if (example) examples.push(example);
    } catch (error) {
      errors.push({ line: entry.line, method: null, message: error.message });
    }
  }
  if (examples.length === 0 && commands.length === 0) {
    errors.push({ line: null, method: null, message: "no read-only stellar contract invoke examples found" });
  }
  if (requireCategories) {
    const methods = new Set(examples.map((example) => example.method));
    for (const [label, set] of [
      ["route checks", ROUTE_CHECK_METHODS],
      ["fee quotes", FEE_QUOTE_METHODS],
      ["recovery inspection", RECOVERY_METHODS],
    ]) {
      if (![...methods].some((method) => set.has(method))) {
        errors.push({ line: null, method: null, message: `missing ${label} example` });
      }
    }
  }
  return { examples, errors };
}

function readWasmSpec(wasmPath) {
  const output = execFileSync(
    "stellar",
    ["contract", "info", "interface", "--wasm", wasmPath, "--output", "json"],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
  );
  return JSON.parse(output);
}

function main(argv) {
  let doc = "docs/SOROBAN_ROUTER_ENTRYPOINTS.md";
  let specPath = null;
  let wasmPath = null;
  let requireCategories = true;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--doc") doc = argv[++index];
    else if (arg === "--spec") specPath = argv[++index];
    else if (arg === "--wasm") wasmPath = argv[++index];
    else if (arg === "--no-require-categories") requireCategories = false;
    else {
      console.error("router-entrypoints: unknown option", arg);
      return 2;
    }
  }
  if ((specPath && wasmPath) || (!specPath && !wasmPath)) {
    console.error("router-entrypoints: provide exactly one of --spec or --wasm");
    return 2;
  }
  const markdown = readFileSync(doc, "utf8");
  const spec = specPath ? JSON.parse(readFileSync(specPath, "utf8")) : readWasmSpec(wasmPath);
  const { examples, errors } = validateRouterEntrypoints(markdown, spec, { requireCategories });
  if (errors.length > 0) {
    console.error(`router-entrypoints: ${errors.length} issue(s)`);
    for (const error of errors) {
      const location = error.line ? `line ${error.line}: ` : "";
      console.error(`  - ${location}${error.message}`);
    }
    return 1;
  }
  console.log(`Validated ${examples.length} read-only router entrypoint examples against the generated contract spec.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
