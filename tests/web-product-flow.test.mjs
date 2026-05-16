import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const indexHtml = await readFile("apps/web/src/index.html", "utf8");
const appJs = await readFile("apps/web/src/focused-app.js", "utf8");

const tests = [];

test("web app exposes the simplified product workflow", () => {
  assertIncludes(indexHtml, 'data-section-target="dashboard">Review');
  assertIncludes(indexHtml, 'data-section-target="import">Upload');
  assertIncludes(indexHtml, 'data-section-target="review">Resolve');
  assertIncludes(indexHtml, 'data-section-target="scenario">Shock Test');
  assertIncludes(indexHtml, "Exposure Concentration Review");
  assertIncludes(appJs, "Explain a number");
  assertIncludes(appJs, "Export evidence report");
  assertIncludes(appJs, 'const REPORTING_CURRENCY = "USD"');
});

test("upload workflow has summary and next-action wiring", () => {
  assertIncludes(indexHtml, 'id="import-summary"');
  assertIncludes(indexHtml, 'id="download-counterparty-template"');
  assertIncludes(indexHtml, 'id="download-exposure-template"');
  assertIncludes(indexHtml, 'id="run-reference-import"');
  assertIncludes(indexHtml, 'id="download-reference-entity-template"');
  assertIncludes(indexHtml, 'id="download-reference-relationship-template"');
  assertIncludes(appJs, "function renderImportSummary()");
  assertIncludes(appJs, "function downloadCounterpartyTemplate()");
  assertIncludes(appJs, "function downloadExposureTemplate()");
  assertIncludes(appJs, "function runReferenceImport()");
  assertIncludes(appJs, "function downloadReferenceEntityTemplate()");
  assertIncludes(appJs, "function downloadReferenceRelationshipTemplate()");
  assertIncludes(appJs, "/imports/reference-csv");
  assertIncludes(appJs, "function renderImportSummary()");
  assertIncludes(appJs, "Needs attention");
  assertIncludes(appJs, "Review concentration");
});

test("resolution workflow guards exposure attribution decisions", () => {
  assertIncludes(indexHtml, 'id="resolution-summary"');
  assertIncludes(appJs, "function renderResolution()");
  assertIncludes(appJs, "Unresolved exposure");
  assertIncludes(appJs, "Proposed legal entity");
  assertIncludes(appJs, "Do not merge blocks");
});

test("exposure workflow supports explanation drawer and report export", () => {
  assertIncludes(indexHtml, 'id="export-exposure-report"');
  assertIncludes(indexHtml, 'id="export-exposure-report-json"');
  assertIncludes(indexHtml, 'id="save-exposure-report"');
  assertIncludes(indexHtml, 'id="dashboard-parent-exposures"');
  assertIncludes(appJs, "function openConcentrationDrawer(groupEntityId, groupBy = \"entity\")");
  assertIncludes(appJs, "function renderConcentrationDrawer(group, profile)");
  assertIncludes(appJs, "function renderConcentrations()");
  assertIncludes(appJs, "groupBy=ultimate_parent");
  assertIncludes(appJs, "function exportExposureConcentrationReport()");
  assertIncludes(appJs, "function exportServerExposureConcentrationReport()");
  assertIncludes(appJs, "function saveServerExposureConcentrationReport()");
  assertIncludes(appJs, "/reports/exposure-concentration");
  assertIncludes(appJs, "Exposure Concentration Report");
  assertIncludes(indexHtml, "Parent Group Concentration");
  assertIncludes(appJs, "Concentration Explanation");
  assertIncludes(appJs, "function usdValueForGroup(group)");
  assertIncludes(appJs, "function currencyBreakdown(group)");
  assertIncludes(appJs, "function fxPolicyLabel()");
  assertIncludes(appJs, "formatUsd");
});

test("shock workflow presents impact before deep scenario internals", () => {
  assertIncludes(indexHtml, 'id="shock-summary"');
  assertIncludes(indexHtml, "Run Shock Test");
  assertIncludes(appJs, "function renderShockSummary(result, report)");
  assertIncludes(appJs, "Impacted counterparties");
  assertIncludes(appJs, "Run Shock Test");
});

function assertIncludes(value, expected) {
  assert.equal(
    value.includes(expected),
    true,
    `Expected static web app to include ${expected}`
  );
}

function test(name, fn) {
  tests.push({ name, fn });
}

for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}
