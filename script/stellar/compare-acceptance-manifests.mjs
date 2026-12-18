#!/usr/bin/env node
/** Compare two signed acceptance evidence manifests offline without claiming delivery or accepting transactions. */
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { pathToFileURL } from "node:url";

const MAX_MANIFEST_BYTES = 1048576;

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const sortStrings = (values) =>
  [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

function isFixturePath(path) {
  return (
    path === "fixture" ||
    path.startsWith("fixture.") ||
    path === "fixtures" ||
    path.startsWith("fixtures.") ||
    path === "evidenceOrigin" ||
    path.endsWith(".developmentOnly") ||
    path.endsWith(".status") ||
    path.startsWith("candidate.")
  );
}

function collectLeafEntries(value, prefix = "", out = new Map()) {
  if (value === undefined || value === null) return out;
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.set(prefix, "[]");
      return out;
    }
    value.forEach((item, index) => {
      collectLeafEntries(item, `${prefix}[${index}]`, out);
    });
    return out;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    if (keys.length === 0 && prefix) {
      out.set(prefix, "{}");
      return out;
    }
    for (const key of keys) {
      const next = prefix ? `${prefix}.${key}` : key;
      collectLeafEntries(value[key], next, out);
    }
    return out;
  }
  out.set(prefix, value);
  return out;
}

function addRefs(target, value) {
  if (typeof value === "string" && value.trim().length > 0) {
    target.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) addRefs(target, item);
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value).sort()) {
      addRefs(target, value[key]);
    }
  }
}

function extractProofReferences(manifest) {
  const source = [];
  const destination = [];

  addRefs(source, manifest.sourceHash);
  addRefs(source, manifest.source?.transactionHash);
  addRefs(source, manifest.source?.references);
  addRefs(source, manifest.proofs?.source);
  addRefs(source, manifest.evidence?.authorization?.references);
  addRefs(source, manifest.evidence?.pool?.references);
  addRefs(source, manifest.evidence?.liquidity?.references);
  addRefs(source, manifest.evidence?.validator?.references);

  addRefs(destination, manifest.destinationHash);
  addRefs(destination, manifest.destination?.transactionHash);
  addRefs(destination, manifest.destination?.references);
  addRefs(destination, manifest.proofs?.destination);
  addRefs(destination, manifest.evidence?.railValidation?.references);

  if (Array.isArray(manifest.transfers)) {
    for (const transfer of manifest.transfers) {
      if (!isPlainObject(transfer)) continue;
      addRefs(source, transfer.sourceHash);
      addRefs(destination, transfer.destinationHash);
    }
  }

  return {
    source: sortStrings(source),
    destination: sortStrings(destination),
  };
}

function diffReferenceSet(leftRefs, rightRefs) {
  const leftSet = new Set(leftRefs);
  const rightSet = new Set(rightRefs);
  const onlyInLeft = leftRefs.filter((ref) => !rightSet.has(ref));
  const onlyInRight = rightRefs.filter((ref) => !leftSet.has(ref));
  return {
    left: leftRefs,
    right: rightRefs,
    onlyInLeft,
    onlyInRight,
    identical: onlyInLeft.length === 0 && onlyInRight.length === 0,
  };
}

export function compareAcceptanceManifests(left, right) {
  if (!isPlainObject(left) || !isPlainObject(right)) {
    throw new Error("both manifests must be JSON objects");
  }

  const leftLeaves = collectLeafEntries(left);
  const rightLeaves = collectLeafEntries(right);
  const allPaths = sortStrings([...leftLeaves.keys(), ...rightLeaves.keys()]);

  const missingFields = [];
  const differingFields = [];
  const differingFixtures = [];

  for (const fieldPath of allPaths) {
    const hasLeft = leftLeaves.has(fieldPath);
    const hasRight = rightLeaves.has(fieldPath);
    if (!hasLeft) {
      if (/\[\d+\]$/.test(fieldPath)) continue;
      missingFields.push({
        path: fieldPath,
        missingIn: "left",
        presentValue: rightLeaves.get(fieldPath),
      });
      if (isFixturePath(fieldPath)) {
        differingFixtures.push({
          path: fieldPath,
          left: null,
          right: rightLeaves.get(fieldPath),
        });
      }
      continue;
    }
    if (!hasRight) {
      if (/\[\d+\]$/.test(fieldPath)) continue;
      missingFields.push({
        path: fieldPath,
        missingIn: "right",
        presentValue: leftLeaves.get(fieldPath),
      });
      if (isFixturePath(fieldPath)) {
        differingFixtures.push({
          path: fieldPath,
          left: leftLeaves.get(fieldPath),
          right: null,
        });
      }
      continue;
    }
    const leftValue = leftLeaves.get(fieldPath);
    const rightValue = rightLeaves.get(fieldPath);
    if (leftValue !== rightValue) {
      const diff = { path: fieldPath, left: leftValue, right: rightValue };
      differingFields.push(diff);
      if (isFixturePath(fieldPath)) {
        differingFixtures.push(diff);
      }
    }
  }

  const leftProofs = extractProofReferences(left);
  const rightProofs = extractProofReferences(right);
  const sourceProofs = diffReferenceSet(leftProofs.source, rightProofs.source);
  const destinationProofs = diffReferenceSet(
    leftProofs.destination,
    rightProofs.destination,
  );

  const identical =
    missingFields.length === 0 &&
    differingFields.length === 0 &&
    differingFixtures.length === 0 &&
    sourceProofs.identical &&
    destinationProofs.identical;

  return {
    evidenceOrigin: "offline-manifest-comparison",
    identical,
    claims: {
      provesDelivery: false,
      acceptsTransactions: false,
      verifiesLiveNetworkState: false,
    },
    effects: {
      transactionSubmitted: false,
      routeEnabled: false,
    },
    differingFixtures,
    proofReferences: {
      source: sourceProofs,
      destination: destinationProofs,
    },
    missingFields,
    differingFields,
    counts: {
      differingFixtures: differingFixtures.length,
      missingFields: missingFields.length,
      differingFields: differingFields.length,
      sourceProofDifferences:
        sourceProofs.onlyInLeft.length + sourceProofs.onlyInRight.length,
      destinationProofDifferences:
        destinationProofs.onlyInLeft.length +
        destinationProofs.onlyInRight.length,
    },
  };
}

function readManifestFile(filename) {
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) {
      throw new Error("manifest must be a regular file below 1MiB");
    }
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const args = process.argv.slice(2);
    if (
      args.length !== 4 ||
      args[0] !== "--left" ||
      args[2] !== "--right"
    ) {
      throw new Error(
        "usage: compare-acceptance-manifests.mjs --left LEFT.json --right RIGHT.json",
      );
    }
    const report = compareAcceptanceManifests(
      readManifestFile(args[1]),
      readManifestFile(args[3]),
    );
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.identical) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`compare-acceptance-manifests: ${error.message}\n`);
    process.exitCode = 2;
  }
}
