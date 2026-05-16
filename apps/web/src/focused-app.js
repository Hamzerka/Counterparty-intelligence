const API_ORIGIN = "http://127.0.0.1:4000";
const API_TOKEN_STORAGE_KEY = "counterparty-exposure-review:api-token";
const REPORTING_CURRENCY = "USD";
const FX_POLICY = Object.freeze({
  policyId: "demo-usd-reporting-policy",
  policyVersion: "fx-policy/demo-v1",
  baseCurrency: REPORTING_CURRENCY,
  rateSource: "Static demo rates. Replace with treasury-approved rate sets before production use.",
  ratesToUsd: {
    USD: 1,
    EUR: 1.09,
    GBP: 1.27
  }
});

const state = {
  entities: [],
  counterparties: [],
  candidates: [],
  assertions: [],
  importJobs: [],
  findings: [],
  exposureGroups: [],
  parentGroups: [],
  scenarios: [],
  scenarioResult: null,
  scenarioReport: null,
  apiToken: initializeApiToken(),
  activeSection: "dashboard",
  lastReportStatus: "No report saved in this browser session."
};

const elements = {
  apiOrigin: document.querySelector("#api-origin"),
  apiToken: document.querySelector("#api-token"),
  saveApiToken: document.querySelector("#save-api-token"),
  clearApiToken: document.querySelector("#clear-api-token"),
  authStatus: document.querySelector("#auth-status"),
  navItems: document.querySelectorAll("[data-section-target]"),
  sections: document.querySelectorAll("[data-section]"),
  refresh: document.querySelector("#refresh"),
  runExact: document.querySelector("#run-exact"),
  runFuzzy: document.querySelector("#run-fuzzy"),
  dashboardSummary: document.querySelector("#dashboard-summary"),
  dashboardWorkflow: document.querySelector("#dashboard-workflow"),
  dashboardExposures: document.querySelector("#dashboard-exposures"),
  dashboardParentExposures: document.querySelector("#dashboard-parent-exposures"),
  dashboardAttention: document.querySelector("#dashboard-attention"),
  reportStatus: document.querySelector("#report-status"),
  exportExposureReport: document.querySelector("#export-exposure-report"),
  exportExposureReportJson: document.querySelector("#export-exposure-report-json"),
  saveExposureReport: document.querySelector("#save-exposure-report"),
  importSummary: document.querySelector("#import-summary"),
  importSource: document.querySelector("#import-source"),
  referenceImportSource: document.querySelector("#reference-import-source"),
  counterpartyFile: document.querySelector("#counterparty-file"),
  exposureFile: document.querySelector("#exposure-file"),
  referenceEntityFile: document.querySelector("#reference-entity-file"),
  referenceRelationshipFile: document.querySelector("#reference-relationship-file"),
  runImport: document.querySelector("#run-import"),
  runReferenceImport: document.querySelector("#run-reference-import"),
  importStatus: document.querySelector("#import-status"),
  referenceImportStatus: document.querySelector("#reference-import-status"),
  importHistory: document.querySelector("#import-history"),
  downloadCounterpartyTemplate: document.querySelector("#download-counterparty-template"),
  downloadExposureTemplate: document.querySelector("#download-exposure-template"),
  downloadReferenceEntityTemplate: document.querySelector("#download-reference-entity-template"),
  downloadReferenceRelationshipTemplate: document.querySelector("#download-reference-relationship-template"),
  resolutionSummary: document.querySelector("#resolution-summary"),
  candidateStatus: document.querySelector("#candidate-status"),
  candidateList: document.querySelector("#candidate-list"),
  counterpartyRows: document.querySelector("#counterparty-rows"),
  scenarioEntity: document.querySelector("#scenario-entity"),
  scenarioDirection: document.querySelector("#scenario-direction"),
  scenarioDepth: document.querySelector("#scenario-depth"),
  runScenario: document.querySelector("#run-scenario"),
  shockSummary: document.querySelector("#shock-summary"),
  scenarioStatus: document.querySelector("#scenario-status"),
  scenarioResults: document.querySelector("#scenario-results"),
  drawer: document.querySelector("#claim-drawer"),
  drawerTitle: document.querySelector("#drawer-title"),
  drawerSubtitle: document.querySelector("#drawer-subtitle"),
  drawerContent: document.querySelector("#drawer-content"),
  closeDrawer: document.querySelector("#close-drawer")
};

elements.apiOrigin.textContent = API_ORIGIN;
elements.apiToken.value = state.apiToken;
updateAuthStatus();

elements.saveApiToken.addEventListener("click", async () => {
  setApiToken(elements.apiToken.value.trim());
  await safeRefresh();
});
elements.clearApiToken.addEventListener("click", async () => {
  setApiToken("");
  await safeRefresh();
});
elements.refresh.addEventListener("click", safeRefresh);
elements.runExact.addEventListener("click", () => runResolutionJob("EXACT_LEI"));
elements.runFuzzy.addEventListener("click", () => runResolutionJob("FUZZY_NAME_JURISDICTION"));
elements.runImport.addEventListener("click", runClientImport);
elements.runReferenceImport.addEventListener("click", runReferenceImport);
elements.runScenario.addEventListener("click", runScenario);
elements.closeDrawer.addEventListener("click", closeDrawer);
elements.exportExposureReport.addEventListener("click", exportExposureConcentrationReport);
elements.exportExposureReportJson.addEventListener("click", exportServerExposureConcentrationReport);
elements.saveExposureReport.addEventListener("click", saveServerExposureConcentrationReport);
elements.downloadCounterpartyTemplate.addEventListener("click", downloadCounterpartyTemplate);
elements.downloadExposureTemplate.addEventListener("click", downloadExposureTemplate);
elements.downloadReferenceEntityTemplate.addEventListener("click", downloadReferenceEntityTemplate);
elements.downloadReferenceRelationshipTemplate.addEventListener("click", downloadReferenceRelationshipTemplate);
elements.counterpartyFile.addEventListener("change", renderImportSummary);
elements.exposureFile.addEventListener("change", renderImportSummary);
for (const item of elements.navItems) {
  item.addEventListener("click", () => switchSection(item.dataset.sectionTarget));
}
document.addEventListener("click", async (event) => {
  const sectionLink = event.target.closest("[data-section-link]");
  if (sectionLink) {
    switchSection(sectionLink.dataset.sectionLink);
    return;
  }
  const concentration = event.target.closest("[data-open-concentration]");
  if (concentration) {
    await openConcentrationDrawer(
      concentration.dataset.openConcentration,
      concentration.dataset.groupBy
    );
    return;
  }
  const shock = event.target.closest("[data-run-shock]");
  if (shock) {
    prepareShockTest(shock.dataset.runShock);
    return;
  }
  const approve = event.target.closest("[data-approve-candidate]");
  if (approve) {
    await decideCandidate(approve.dataset.approveCandidate, "approve");
    return;
  }
  const reject = event.target.closest("[data-reject-candidate]");
  if (reject) {
    await decideCandidate(reject.dataset.rejectCandidate, "reject");
    return;
  }
  const doNotMerge = event.target.closest("[data-do-not-merge-candidate]");
  if (doNotMerge) {
    await decideCandidate(doNotMerge.dataset.doNotMergeCandidate, "do-not-merge");
  }
});

await safeRefresh();

async function safeRefresh() {
  try {
    await refresh();
  } catch (error) {
    setInlineStatus(elements.candidateStatus, `Refresh failed: ${error.message}`, "error");
    if (error.status === 401 || error.status === 403) {
      updateAuthStatus(error.status);
    } else {
      throw error;
    }
  }
}

async function refresh() {
  const [
    entities,
    counterparties,
    candidates,
    assertions,
    imports,
    findings,
    exposureGroups,
    parentGroups,
    scenarios
  ] = await Promise.all([
    api("/entities"),
    api("/counterparties?statuses=REVIEW_REQUIRED,MATCHED"),
    api("/entity-resolution/candidates?statuses=PROPOSED"),
    optionalApi("/assertions?assertionType=DO_NOT_MERGE", { data: [] }),
    optionalApi("/imports", { data: [] }),
    optionalApi("/data-quality/findings", { data: [], summary: null }),
    api("/exposures/aggregations?groupBy=entity"),
    api("/exposures/aggregations?groupBy=ultimate_parent"),
    optionalApi("/scenarios", { data: [] })
  ]);

  state.entities = entities.data ?? [];
  state.counterparties = counterparties.data ?? [];
  state.candidates = candidates.data ?? [];
  state.assertions = assertions.data ?? [];
  state.importJobs = imports.data ?? [];
  state.findings = findings.data ?? [];
  state.exposureGroups = exposureGroups.data ?? [];
  state.parentGroups = parentGroups.data ?? [];
  state.scenarios = scenarios.data ?? [];
  render();
}

function render() {
  renderSections();
  renderScenarioEntitySelector();
  renderDashboardSummary();
  renderWorkflow();
  renderConcentrations();
  renderAttention();
  renderImportSummary();
  renderImportHistory();
  renderResolution();
  renderCounterparties();
  renderShockSummary(state.scenarioResult, state.scenarioReport);
  renderScenarioResults(state.scenarioResult, state.scenarioReport);
  elements.reportStatus.textContent = state.lastReportStatus;
}

function switchSection(section) {
  state.activeSection = section;
  renderSections();
}

function renderSections() {
  for (const section of elements.sections) {
    section.classList.toggle("active", section.dataset.section === state.activeSection);
  }
  for (const item of elements.navItems) {
    item.classList.toggle("active", item.dataset.sectionTarget === state.activeSection);
  }
}

function renderDashboardSummary() {
  const groups = enrichedGroups(state.exposureGroups);
  const totalExposureUsd = groups.reduce((sum, group) => sum + usdValueForGroup(group), 0);
  const unresolvedExposureUsd = groups
    .filter((group) => !group.entity)
    .reduce((sum, group) => sum + usdValueForGroup(group), 0);
  const topGroup = groups[0];
  const topGroupUsd = topGroup ? usdValueForGroup(topGroup) : 0;
  const topShare = topGroup && totalExposureUsd > 0 ? topGroupUsd / totalExposureUsd : 0;
  const blockers = state.findings.filter((finding) => finding.blocking).length;
  elements.dashboardSummary.innerHTML = [
    metric("Total mapped exposure", formatUsd(totalExposureUsd), `${groups.length} legal-entity groups, USD equivalent`),
    metric("Largest concentration", topGroup ? formatUsd(topGroupUsd) : "n/a", topGroup ? `${formatPercent(topShare)} in ${entityName(topGroup)}` : "No exposure loaded"),
    metric("Unresolved exposure", formatUsd(unresolvedExposureUsd), unresolvedExposureUsd > 0 ? "Needs resolution" : "No unresolved group exposure"),
    metric("Decision blockers", String(blockers), blockers > 0 ? "Review before export" : "No blocking findings")
  ].join("");
}

function renderWorkflow() {
  const hasImports = state.importJobs.length > 0;
  const hasExposures = state.exposureGroups.length > 0;
  const needsResolution = state.counterparties.some((item) => item.status !== "MATCHED");
  const readyToExplain = hasExposures && !needsResolution;
  elements.dashboardWorkflow.innerHTML = [
    workflowStep("1", "Upload data", hasImports, hasImports ? `${state.importJobs.length} import jobs` : "Load client and LEI data", "Upload", "import"),
    workflowStep("2", "Resolve entities", !needsResolution && state.counterparties.length > 0, needsResolution ? "Review unmatched counterparties" : "Counterparties linked", "Resolve", "review"),
    workflowStep("3", "Review concentration", hasExposures, hasExposures ? `${state.exposureGroups.length} groups` : "No exposure loaded", "Review", "dashboard"),
    workflowStep("4", "Explain a number", readyToExplain, readyToExplain ? "Open a concentration row" : "Resolve first", "Open rows", "dashboard"),
    workflowStep("5", "Export evidence report", readyToExplain, "Package the result with warnings", "Export", "dashboard")
  ].join("");
}

function workflowStep(number, title, ready, detailText, action, section) {
  return `
    <div class="workflow-step ${ready ? "ready" : "next"}">
      <strong>${escapeHtml(number)}. ${escapeHtml(title)}</strong>
      <small>${escapeHtml(detailText)}</small>
      <button class="secondary small" type="button" data-section-link="${escapeHtml(section)}">${escapeHtml(action)}</button>
    </div>
  `;
}

function renderConcentrations() {
  const legalRows = enrichedGroups(state.exposureGroups).slice(0, 6);
  const parentRows = enrichedGroups(state.parentGroups).slice(0, 8);
  elements.dashboardExposures.innerHTML = legalRows.length
    ? legalRows.map((group) => renderGroup(group, "entity")).join("")
    : '<div class="empty">No exposure groups loaded. Upload data or run npm run dev:seed.</div>';
  elements.dashboardParentExposures.innerHTML = parentRows.length
    ? parentRows.map((group) => renderGroup(group, "ultimate_parent")).join("")
    : '<div class="empty">No parent-group concentration yet. Load ownership relationships and resolve counterparties.</div>';
}

function renderGroup(group, groupBy) {
  const evidence = group.evidenceSummary ?? {};
  const warnings = [
    group.normalized ? null : "amounts may be mixed currency",
    evidence.missingEvidenceIds?.length ? `${evidence.missingEvidenceIds.length} missing evidence records` : null
  ].filter(Boolean);
  return `
    <article class="item">
      <div class="item-row">
        <div>
          <div class="item-title">${escapeHtml(entityName(group))}</div>
          <div class="item-meta">${escapeHtml(group.entity?.lei ?? "No LEI")} - ${group.exposureIds?.length ?? 0} exposure rows - ${escapeHtml(currencyBreakdown(group))}</div>
        </div>
        <div class="amount">${formatUsd(usdValueForGroup(group))}</div>
      </div>
      <div class="item-meta">${warnings.length ? escapeHtml(warnings.join("; ")) : "USD equivalent using explicit FX policy"}</div>
      <div class="button-row">
        <button class="secondary small" type="button" data-open-concentration="${escapeHtml(group.groupEntityId ?? "")}" data-group-by="${escapeHtml(groupBy)}">Explain</button>
        ${group.entity ? `<button class="secondary small" type="button" data-run-shock="${escapeHtml(group.entity.id)}">Shock Test</button>` : ""}
      </div>
    </article>
  `;
}

function renderAttention() {
  const unresolved = state.counterparties.filter((item) => item.status !== "MATCHED").length;
  const unresolvedGroups = state.exposureGroups.filter((group) => !entityById(group.groupEntityId)).length;
  const blockers = state.findings.filter((finding) => finding.blocking).length;
  const failedImports = state.importJobs.filter((job) => job.status === "FAILED").length;
  elements.dashboardAttention.innerHTML = [
    attention("Counterparties to resolve", unresolved, unresolved > 0 ? "review" : "ok"),
    attention("Unresolved exposure groups", unresolvedGroups, unresolvedGroups > 0 ? "review" : "ok"),
    attention("Data blockers", blockers, blockers > 0 ? "blocked" : "ok"),
    attention("Failed imports", failedImports, failedImports > 0 ? "blocked" : "ok")
  ].join("");
}

function attention(label, value, status) {
  return `
    <div class="item">
      <div class="item-row">
        <div class="item-title">${escapeHtml(label)}</div>
        <span class="tag ${escapeHtml(status)}">${escapeHtml(String(value))}</span>
      </div>
    </div>
  `;
}

function renderImportSummary() {
  const latest = state.importJobs[0];
  const unresolved = state.counterparties.filter((item) => item.status !== "MATCHED").length;
  const blockers = state.findings.filter((finding) => finding.blocking).length;
  elements.importSummary.innerHTML = [
    metric("Selected counterparties", elements.counterpartyFile.files[0]?.name ?? "Not selected", "CSV required"),
    metric("Selected exposures", elements.exposureFile.files[0]?.name ?? "Not selected", "CSV required"),
    metric("Latest import", latest ? latest.status : "No import yet", latest ? formatDate(latest.createdAt) : "Upload data"),
    metric("Needs attention", String(unresolved + blockers), `${unresolved} unresolved, ${blockers} blockers`)
  ].join("");
}

function renderImportHistory() {
  elements.importHistory.innerHTML = state.importJobs.length
    ? state.importJobs.slice(0, 8).map(renderImportJob).join("")
    : '<div class="empty">No import jobs yet.</div>';
}

function renderImportJob(job) {
  const errors = job.errors ?? [];
  return `
    <article class="item">
      <div class="item-row">
        <div>
          <div class="item-title">${escapeHtml(job.importType)} - ${escapeHtml(job.sourceName)}</div>
          <div class="item-meta">${escapeHtml(formatDate(job.createdAt))}</div>
        </div>
        ${statusTag(job.status)}
      </div>
      <div class="item-meta">${escapeHtml(JSON.stringify(job.summary ?? {}))}</div>
      ${errors.length ? `<div class="item-meta">${errors.slice(0, 5).map((error) => escapeHtml(`${error.file ?? "file"} row ${error.row ?? "?"}: ${error.message}`)).join("<br>")}</div>` : ""}
    </article>
  `;
}

function renderResolution() {
  const unresolved = state.counterparties.filter((item) => item.status !== "MATCHED").length;
  const unresolvedExposure = enrichedGroups(state.exposureGroups)
    .filter((group) => !group.entity)
    .reduce((sum, group) => sum + usdValueForGroup(group), 0);
  elements.resolutionSummary.innerHTML = [
    metric("Unresolved counterparties", String(unresolved), "Must be resolved before trust"),
    metric("Proposed matches", String(state.candidates.length), "Review candidate evidence"),
    metric("Unresolved exposure", formatUsd(unresolvedExposure), "USD equivalent not tied to a trusted legal entity"),
    metric("Do not merge blocks", String(state.assertions.length), "Unsafe matches blocked")
  ].join("");

  elements.candidateList.innerHTML = state.candidates.length
    ? state.candidates.map(renderCandidate).join("")
    : '<div class="empty">No proposed candidates. Run LEI or name matching, or review concentrations if everything is resolved.</div>';
}

function renderCandidate(candidate) {
  const counterparty = state.counterparties.find((item) => item.id === candidate.internalCounterpartyId);
  const entity = entityById(candidate.candidateEntityId);
  const explanation = candidate.explanation ?? {};
  return `
    <article class="item">
      <div class="item-row">
        <div>
          <div class="item-title">${escapeHtml(counterparty?.displayName ?? candidate.internalCounterpartyId)}</div>
          <div class="item-meta">Proposed legal entity: ${escapeHtml(entity?.legalName ?? candidate.candidateEntityId)}</div>
        </div>
        <div class="amount">${formatPercent(candidate.score)}</div>
      </div>
      <div class="detail-grid">
        ${detail("Provided LEI", counterparty?.providedLei ?? "n/a")}
        ${detail("Candidate LEI", entity?.lei ?? "n/a")}
        ${detail("Country", `${counterparty?.country ?? "n/a"} -> ${entity?.jurisdiction ?? "n/a"}`)}
        ${detail("Method", candidate.matchMethod)}
      </div>
      <div class="item-meta">${escapeHtml(explanation.decisionQuestion ?? "Does this counterparty resolve to this legal entity?")}</div>
      <div class="button-row">
        <button class="primary small" type="button" data-approve-candidate="${escapeHtml(candidate.id)}">Approve</button>
        <button class="secondary small" type="button" data-reject-candidate="${escapeHtml(candidate.id)}">Reject</button>
        <button class="danger small" type="button" data-do-not-merge-candidate="${escapeHtml(candidate.id)}">Do Not Merge</button>
      </div>
    </article>
  `;
}

function renderCounterparties() {
  elements.counterpartyRows.innerHTML = state.counterparties.map((counterparty) => `
    <tr>
      <td>${escapeHtml(counterparty.displayName)}</td>
      <td>${escapeHtml(counterparty.country ?? "n/a")}</td>
      <td>${escapeHtml(counterparty.providedLei ?? "n/a")}</td>
      <td>${statusTag(counterparty.status)}</td>
    </tr>
  `).join("");
}

function renderScenarioEntitySelector() {
  const current = elements.scenarioEntity.value;
  elements.scenarioEntity.innerHTML = state.entities.map((entity) => `
    <option value="${escapeHtml(entity.id)}" ${entity.id === current ? "selected" : ""}>${escapeHtml(entity.legalName)}</option>
  `).join("");
}

function renderShockSummary(result, report) {
  const selected = entityById(elements.scenarioEntity.value) ?? state.entities[0];
  elements.shockSummary.innerHTML = result
    ? [
        metric("Selected entity", selected?.legalName ?? "n/a", selected?.lei ?? "No LEI"),
        metric("Impacted exposure", formatUsd(usdValueFromScenarioReport(report, result.impactedExposureAmount)), `${result.impactedExposureIds?.length ?? 0} exposure rows`),
        metric("Impacted entities", String(result.impactedEntities?.length ?? 0), `${result.paths?.length ?? 0} paths`),
        metric("Decision state", report?.dataQualitySummary?.decisionReady ? "Ready" : "Review", `${report?.dataQualitySummary?.blocking ?? 0} blockers`)
      ].join("")
    : [
        metric("Selected entity", selected?.legalName ?? "None", selected?.lei ?? "Choose an entity"),
        metric("Impacted exposure", "n/a", "Run a shock test"),
        metric("Impacted entities", "n/a", "Calculated from ownership paths"),
        metric("Decision state", "Not run", "No evidence packet yet")
      ].join("");
}

function renderScenarioResults(result, report) {
  if (!result) {
    elements.scenarioResults.innerHTML = '<div class="empty">Run a shock test to see impacted exposure, affected entities, and propagation paths.</div>';
    return;
  }
  const impactedCounterparties = new Set((report?.exposureDetails ?? []).map((item) => item.counterpartyId).filter(Boolean)).size;
  elements.scenarioResults.innerHTML = `
    <article class="item">
      <div class="item-row">
        <div>
          <div class="item-title">Impacted exposure</div>
          <div class="item-meta">Impacted counterparties: ${impactedCounterparties}</div>
        </div>
        <div class="amount">${formatUsd(usdValueFromScenarioReport(report, result.impactedExposureAmount))}</div>
      </div>
    </article>
    ${(result.paths ?? []).slice(0, 8).map((path) => `
      <article class="item">
        <div class="item-title">${escapeHtml(entityNameById(path.fromEntityId))} -> ${escapeHtml(entityNameById(path.toEntityId))}</div>
        <div class="item-meta">${escapeHtml(path.relationshipType)} - confidence ${formatPercent(path.confidence ?? 0)}</div>
      </article>
    `).join("")}
  `;
}

async function runResolutionJob(method) {
  setInlineStatus(elements.candidateStatus, `Running ${method}`);
  await api("/entity-resolution/jobs", {
    method: "POST",
    body: JSON.stringify({ method })
  });
  await refresh();
  switchSection("review");
  setInlineStatus(elements.candidateStatus, "Ready", "ready");
}

async function decideCandidate(candidateId, action) {
  const path = action === "do-not-merge"
    ? `/entity-resolution/candidates/${candidateId}/do-not-merge`
    : `/entity-resolution/candidates/${candidateId}/${action}`;
  await api(path, {
    method: "POST",
    body: action === "do-not-merge" ? JSON.stringify({ reason: "Analyst blocked merge from review queue." }) : undefined
  });
  await refresh();
}

async function runClientImport() {
  setInlineStatus(elements.importStatus, "Reading files");
  const counterpartiesCsv = await readFileText(elements.counterpartyFile.files[0]);
  const exposuresCsv = await readFileText(elements.exposureFile.files[0]);
  await api("/imports/client-csv", {
    method: "POST",
    body: JSON.stringify({
      sourceName: elements.importSource.value || "client-upload",
      counterpartiesCsv,
      exposuresCsv
    })
  });
  setInlineStatus(elements.importStatus, "Imported", "ready");
  await refresh();
}

async function runReferenceImport() {
  setInlineStatus(elements.referenceImportStatus, "Reading files");
  const entitiesCsv = await readFileText(elements.referenceEntityFile.files[0]);
  const relationshipsCsv = await readFileText(elements.referenceRelationshipFile.files[0]);
  await api("/imports/reference-csv", {
    method: "POST",
    body: JSON.stringify({
      sourceName: elements.referenceImportSource.value || "gleif-upload",
      entitiesCsv,
      relationshipsCsv
    })
  });
  setInlineStatus(elements.referenceImportStatus, "Imported", "ready");
  await refresh();
}

async function runScenario() {
  const startEntityId = elements.scenarioEntity.value;
  if (!startEntityId) {
    setInlineStatus(elements.scenarioStatus, "Choose an entity", "error");
    return;
  }
  const relationshipTypes = [...document.querySelectorAll('input[name="scenario-rel"]:checked')].map((item) => item.value);
  setInlineStatus(elements.scenarioStatus, "Running");
  const response = await api("/scenarios", {
    method: "POST",
    body: JSON.stringify({
      name: "Entity shock",
      shockType: "ENTITY",
      parameters: {
        startEntityIds: [startEntityId],
        direction: elements.scenarioDirection.value,
        maxDepth: Number(elements.scenarioDepth.value),
        relationshipTypes
      },
      ruleVersion: "entity-shock/v1"
    })
  });
  state.scenarioResult = response.data.result;
  state.scenarioReport = response.data.report ?? null;
  setInlineStatus(elements.scenarioStatus, "Complete", "ready");
  renderShockSummary(state.scenarioResult, state.scenarioReport);
  renderScenarioResults(state.scenarioResult, state.scenarioReport);
}

function prepareShockTest(entityId) {
  switchSection("scenario");
  elements.scenarioEntity.value = entityId;
  renderShockSummary(null, null);
}

async function openConcentrationDrawer(groupEntityId, groupBy = "entity") {
  const source = groupBy === "ultimate_parent" ? state.parentGroups : state.exposureGroups;
  const group = enrichedGroups(source).find((item) => item.groupEntityId === groupEntityId);
  if (!group) {
    return;
  }
  const profile = group.entity ? await optionalApi(`/entities/${group.entity.id}/profile`, { data: null }) : { data: null };
  elements.drawerTitle.textContent = "Concentration Explanation";
  elements.drawerSubtitle.textContent = `${entityName(group)} - ${formatUsd(usdValueForGroup(group))}`;
  elements.drawerContent.innerHTML = renderConcentrationDrawer(group, profile.data);
  elements.drawer.classList.add("open");
  elements.drawer.setAttribute("aria-hidden", "false");
}

function renderConcentrationDrawer(group, profile) {
  const exposureRows = profile?.exposureSummary?.directExposures ?? [];
  const relationships = profile?.relationships ?? [];
  const evidence = group.evidenceSummary ?? {};
  return `
    <article class="item">
      <div class="item-title">What this number means</div>
      <div class="detail-grid">
        ${detail("Entity", entityName(group))}
        ${detail("LEI", group.entity?.lei ?? "No LEI")}
        ${detail("USD equivalent", formatUsd(usdValueForGroup(group)))}
        ${detail("Original currency", currencyBreakdown(group))}
        ${detail("Exposure rows", String(group.exposureIds?.length ?? 0))}
      </div>
    </article>
    <article class="item">
      <div class="item-title">Evidence and limitations</div>
      <div class="detail-grid">
        ${detail("Requested evidence", String(evidence.requestedEvidenceCount ?? 0))}
        ${detail("Found evidence", String(evidence.foundEvidenceCount ?? 0))}
        ${detail("Missing evidence", String(evidence.missingEvidenceIds?.length ?? 0))}
        ${detail("Reliability", evidence.minReliabilityScore === undefined || evidence.minReliabilityScore === null ? "n/a" : formatPercent(evidence.minReliabilityScore))}
      </div>
      <div class="item-meta">${escapeHtml(fxPolicyLabel())}</div>
    </article>
    <article class="item">
      <div class="item-title">Contributing exposure rows</div>
      ${exposureRows.length ? exposureRows.slice(0, 10).map((exposure) => `
        <div class="detail">
          <strong>${escapeHtml(exposure.sourceRecordId ?? exposure.id)}</strong>
          ${escapeHtml(exposure.exposureType ?? "Exposure")} - ${formatOriginalAmount(exposure.amount, exposure.currency)} - ${escapeHtml(exposure.asOfDate ?? "no date")}
        </div>
      `).join("") : '<div class="empty">No full exposure rows available for this drilldown. The aggregate still lists linked exposure IDs.</div>'}
    </article>
    <article class="item">
      <div class="item-title">Ownership relationships</div>
      ${relationships.length ? relationships.slice(0, 10).map((relationship) => `
        <div class="detail">
          <strong>${escapeHtml(relationship.relationshipType)}</strong>
          ${escapeHtml(entityNameById(relationship.sourceEntityId))} -> ${escapeHtml(entityNameById(relationship.targetEntityId))} - confidence ${formatPercent(relationship.confidence ?? 0)}
        </div>
      `).join("") : '<div class="empty">No ownership relationship rows found for this entity.</div>'}
    </article>
    <div class="button-row">
      ${group.entity ? `<button class="primary" type="button" data-run-shock="${escapeHtml(group.entity.id)}">Run Shock Test</button>` : ""}
    </div>
  `;
}

function closeDrawer() {
  elements.drawer.classList.remove("open");
  elements.drawer.setAttribute("aria-hidden", "true");
}

function buildExposureConcentrationReport() {
  const groups = enrichedGroups(state.exposureGroups);
  const parentGroups = enrichedGroups(state.parentGroups);
  const totalExposureUsd = groups.reduce((sum, group) => sum + usdValueForGroup(group), 0);
  const unresolvedGroups = groups.filter((group) => !group.entity);
  return {
    reportType: "EXPOSURE_CONCENTRATION",
    schemaVersion: "exposure-concentration-browser/v1",
    generatedAt: new Date().toISOString(),
    reportingCurrency: REPORTING_CURRENCY,
    fxPolicy: FX_POLICY,
    totalExposureUsd,
    topGroups: groups.slice(0, 10).map(reportGroup),
    topParentGroups: parentGroups.slice(0, 10).map(reportGroup),
    unresolvedGroups: unresolvedGroups.slice(0, 10).map(reportGroup),
    dataQuality: {
      findings: state.findings.length,
      blocking: state.findings.filter((finding) => finding.blocking).length
    },
    assumptions: [
      "Exposure is only as current as the loaded client files.",
      "USD equivalents use the displayed FX policy and are not treasury-approved production rates.",
      "Parent-group concentration depends on available ownership relationships.",
      "Unresolved exposure is not tied to a trusted legal entity."
    ]
  };
}

function reportGroup(group) {
  return {
    entityName: entityName(group),
    lei: group.entity?.lei ?? null,
    usdEquivalent: usdValueForGroup(group),
    amountByCurrency: group.amountByCurrency ?? {},
    exposureIds: group.exposureIds ?? [],
    evidenceSummary: group.evidenceSummary ?? {}
  };
}

function exportExposureConcentrationReport() {
  const report = buildExposureConcentrationReport();
  const html = `
    <!doctype html>
    <html><head><meta charset="utf-8"><title>Exposure Concentration Report</title></head>
    <body>
      <h1>Exposure Concentration Report</h1>
      <p>Generated ${escapeHtml(formatDate(report.generatedAt))}</p>
      <p>${escapeHtml(fxPolicyLabel())}</p>
      <h2>Total Exposure: ${escapeHtml(formatUsd(report.totalExposureUsd))}</h2>
      <h2>Top Parent Groups</h2>
      <pre>${escapeHtml(JSON.stringify(report.topParentGroups, null, 2))}</pre>
      <h2>Unresolved Exposure</h2>
      <pre>${escapeHtml(JSON.stringify(report.unresolvedGroups, null, 2))}</pre>
      <h2>Warnings</h2>
      <pre>${escapeHtml(JSON.stringify(report.dataQuality, null, 2))}</pre>
    </body></html>
  `;
  downloadTextFile("exposure-concentration-report.html", html, "text/html");
}

async function exportServerExposureConcentrationReport() {
  const response = await api("/reports/exposure-concentration");
  downloadTextFile(
    "exposure-concentration-report.json",
    JSON.stringify(response.data, null, 2),
    "application/json"
  );
}

async function saveServerExposureConcentrationReport() {
  const response = await api("/reports/exposure-concentration", {
    method: "POST",
    body: JSON.stringify({})
  });
  state.lastReportStatus = `Saved ${response.data.title ?? "report"} at ${formatDate(response.data.createdAt)}. Hash ${response.data.contentHash ?? response.data.integrity?.contentHash ?? "n/a"}.`;
  elements.reportStatus.textContent = state.lastReportStatus;
}

function downloadCounterpartyTemplate() {
  downloadTextFile(
    "counterparties-template.csv",
    [
      "source_system,source_record_id,display_name,country,address,provided_lei",
      "treasury,CP-001,Example Bank AG,DE,\"Mainzer Landstrasse Frankfurt\",529900T8BM49AURSDO55"
    ].join("\n"),
    "text/csv"
  );
}

function downloadExposureTemplate() {
  downloadTextFile(
    "exposures-template.csv",
    [
      "source_system,source_record_id,counterparty_source_record_id,exposure_type,exposure_measure,amount,currency,as_of_date",
      "treasury,EXP-001,CP-001,DEPOSIT,OUTSTANDING,25000000,EUR,2026-04-30"
    ].join("\n"),
    "text/csv"
  );
}

function downloadReferenceEntityTemplate() {
  downloadTextFile(
    "reference-entities-template.csv",
    [
      "lei,legal_name,jurisdiction,legal_form_code,entity_status,observed_at",
      "529900T8BM49AURSDO55,Example Bank AG,DE,2HBR,ACTIVE,2026-04-30"
    ].join("\n"),
    "text/csv"
  );
}

function downloadReferenceRelationshipTemplate() {
  downloadTextFile(
    "reference-relationships-template.csv",
    [
      "source_lei,target_lei,relationship_type,ownership_percentage,confidence,status,valid_from,valid_to",
      "529900T8BM49AURSDO55,5493001KJTIIGC8Y1R12,ULTIMATE_ACCOUNTING_PARENT,100,0.9,APPROVED,2024-01-01,"
    ].join("\n"),
    "text/csv"
  );
}

async function api(path, options = {}) {
  const headers = {
    "content-type": "application/json",
    ...(state.apiToken ? { authorization: `Bearer ${state.apiToken}` } : {}),
    ...(options.headers ?? {})
  };
  const response = await fetch(`${API_ORIGIN}${path}`, {
    ...options,
    headers
  });
  if (!response.ok) {
    const text = await response.text();
    const error = new Error(`${response.status} ${text}`);
    error.status = response.status;
    updateAuthStatus(response.status);
    throw error;
  }
  updateAuthStatus(response.status);
  if (response.status === 204) {
    return {};
  }
  return response.json();
}

async function optionalApi(path, fallback) {
  try {
    return await api(path);
  } catch (error) {
    if ([403, 404].includes(error.status)) {
      return fallback;
    }
    throw error;
  }
}

function enrichedGroups(groups) {
  return [...groups]
    .map((group) => ({
      ...group,
      entity: entityById(group.groupEntityId),
      usdEquivalent: usdValueForGroup(group)
    }))
    .sort((left, right) => Number(right.usdEquivalent ?? 0) - Number(left.usdEquivalent ?? 0));
}

function entityById(id) {
  return state.entities.find((entity) => entity.id === id) ?? null;
}

function entityName(group) {
  return group.entity?.legalName ?? group.groupEntityId ?? "Unresolved";
}

function entityNameById(id) {
  return entityById(id)?.legalName ?? id ?? "Unknown";
}

function metric(label, value, detailText) {
  return `
    <div class="metric">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value)}</strong>
      <small>${escapeHtml(detailText)}</small>
    </div>
  `;
}

function detail(label, value) {
  return `
    <div class="detail">
      <strong>${escapeHtml(label)}</strong>
      ${escapeHtml(value)}
    </div>
  `;
}

function statusTag(status) {
  const className = ["MATCHED", "READY", "ACTIVE", "APPROVED", "CLOSED", "COMPLETED"].includes(status)
    ? "ok"
    : status === "FAILED"
      ? "blocked"
      : "review";
  return `<span class="tag ${className}">${escapeHtml(status ?? "UNKNOWN")}</span>`;
}

function setInlineStatus(element, text, status = "") {
  element.textContent = text;
  element.classList.remove("ready", "error");
  if (status) {
    element.classList.add(status);
  }
}

function initializeApiToken() {
  try {
    const params = new URLSearchParams(window.location.search);
    const tokenFromUrl = params.get("apiToken");
    if (tokenFromUrl) {
      localStorage.setItem(API_TOKEN_STORAGE_KEY, tokenFromUrl);
      params.delete("apiToken");
      const nextQuery = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`);
      return tokenFromUrl;
    }
    return localStorage.getItem(API_TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function setApiToken(token) {
  state.apiToken = token;
  elements.apiToken.value = token;
  try {
    if (token) {
      localStorage.setItem(API_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(API_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Keep the in-memory token usable even if storage is unavailable.
  }
  updateAuthStatus();
}

function updateAuthStatus(statusCode = null) {
  elements.authStatus.classList.remove("ready", "error");
  if (statusCode === 401) {
    elements.authStatus.textContent = "Token rejected";
    elements.authStatus.classList.add("error");
    return;
  }
  if (statusCode === 403) {
    elements.authStatus.textContent = "Role limited";
    return;
  }
  if (state.apiToken) {
    elements.authStatus.textContent = "Token saved";
    elements.authStatus.classList.add("ready");
    return;
  }
  elements.authStatus.textContent = "Development access";
}

function readFileText(file) {
  if (!file) {
    throw new Error("Choose the required CSV file first.");
  }
  return file.text();
}

function downloadTextFile(filename, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function formatAmount(value) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Number(value ?? 0));
}

function formatUsd(value) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: REPORTING_CURRENCY,
    maximumFractionDigits: 0
  }).format(Number(value ?? 0));
}

function formatOriginalAmount(value, currency) {
  return `${formatAmount(value)} ${currency ?? ""}`.trim();
}

function usdValueForGroup(group) {
  const entries = Object.entries(group.amountByCurrency ?? {});
  if (entries.length === 0) {
    return convertToUsd(Number(group.amount ?? 0), group.baseCurrency ?? REPORTING_CURRENCY);
  }
  return entries.reduce(
    (sum, [currency, amount]) => sum + convertToUsd(Number(amount), currency),
    0
  );
}

function usdValueFromScenarioReport(report, fallbackAmount) {
  const exposureDetails = report?.exposureDetails ?? [];
  if (exposureDetails.length === 0) {
    return convertToUsd(Number(fallbackAmount ?? 0), REPORTING_CURRENCY);
  }
  return exposureDetails.reduce(
    (sum, exposure) => sum + convertToUsd(Number(exposure.amount ?? 0), exposure.currency),
    0
  );
}

function convertToUsd(amount, currency) {
  const rate = FX_POLICY.ratesToUsd[currency] ?? null;
  return rate === null ? amount : amount * rate;
}

function currencyBreakdown(group) {
  const entries = Object.entries(group.amountByCurrency ?? {});
  if (entries.length === 0) {
    return "No currency breakdown";
  }
  return entries.map(([currency, amount]) => formatOriginalAmount(amount, currency)).join(", ");
}

function fxPolicyLabel() {
  const rates = Object.entries(FX_POLICY.ratesToUsd)
    .map(([currency, rate]) => `${currency}=${rate}`)
    .join(", ");
  return `USD equivalent using ${FX_POLICY.policyId} (${FX_POLICY.policyVersion}); rates to USD: ${rates}. ${FX_POLICY.rateSource}`;
}

function formatPercent(value) {
  return `${Math.round(Number(value ?? 0) * 1000) / 10}%`;
}

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : "n/a";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
