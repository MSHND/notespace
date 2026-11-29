"use strict";

const http = require("node:http");
const path = require("node:path");
const { createProductionServerConfig } = require("./pocket-sync-server-config.js");
const { createSyncServerApplication } = require("./pocket-sync-server-runtime.js");
const { createPrivateAlphaGate } = require("./pocket-sync-private-alpha-gate.js");
const { createProductionSecurityPolicy } = require("./pocket-sync-production-security-policy.js");
const {
  createReviewedStaticHandler,
  createReviewedStaticManifest,
} = require("./pocket-sync-static-assets.js");
const surfaceDependencies = require("../js/pocket-surface-dependencies.js");
const { createProjectDocumentsConfig } = require("./pocket-project-documents-config.js");
const { createProjectDocumentsRuntime } = require("./pocket-project-documents-runtime.js");

const BROWSER_ROOT = path.resolve(__dirname, "..");
const LOCAL_MODULE_PATH = "/js/pocket-sync-local-integration.js";
const ADDITIONAL_MODULE_PATH = "/js/pocket-sync-additional-device.js";
const RECOVERY_MODULE_PATH = "/js/pocket-sync-emergency-recovery.js";
const PRODUCTION_BOOTSTRAP_PATH = "/js/pocket-sync-production-bootstrap.js";
const STARLING_BOOTSTRAP_PATHS = Object.freeze([
  "/js/pocket-starling-shadow.js",
  "/js/pocket-starling-sequence-shadow.js",
  "/js/pocket-starling-placement-shadow.js",
  "/js/pocket-starling-bridge-shadow.js",
  "/js/pocket-starling-root-shadow.js",
  "/js/pocket-starling-object-seal-shadow.js",
  "/js/pocket-starling-semantic-authority-shadow.js",
  "/js/pocket-starling-crypto-shadow.js",
  "/js/pocket-starling-storage-shadow.js",
  "/js/pocket-starling-head-shadow.js",
  "/js/pocket-starling-publication-shadow.js",
  "/js/pocket-starling-remote-open-shadow.js",
  "/js/pocket-starling-materialize-shadow.js",
  "/js/pocket-starling-logical-edit-shadow.js",
  "/js/pocket-starling-remote-edit-shadow.js",
  "/js/pocket-starling-durable-publication.js",
  "/js/pocket-starling-owner-state.js",
  "/js/pocket-starling-owner-bootstrap.js",
  "/js/pocket-starling-owner-successor.js",
  "/js/pocket-starling-real-truth-admission.js",
  "/js/pocket-starling-save-diagnostic.js",
]);
const SERVICE_ROOT_MODULE_PATHS = Object.freeze([
  "/js/pocket-starling-owner-bootstrap.js",
  "/js/pocket-starling-owner-successor.js",
  "/js/pocket-starling-real-truth-admission.js",
]);
const STARLING_BOOTSTRAP_TAG = STARLING_BOOTSTRAP_PATHS.map((modulePath) => (
  SERVICE_ROOT_MODULE_PATHS.includes(modulePath)
    ? `<script src="${modulePath}" data-service-root="%SERVICE_ROOT%"></script>`
    : `<script src="${modulePath}"></script>`
)).join("\n  ");
const PRODUCTION_MODULE_TAG = `<script src="${ADDITIONAL_MODULE_PATH}"></script>\n  <script src="${RECOVERY_MODULE_PATH}"></script>\n  <script src="${LOCAL_MODULE_PATH}" data-service-root="%SERVICE_ROOT%"></script>\n  ${STARLING_BOOTSTRAP_TAG}\n  <script src="${PRODUCTION_BOOTSTRAP_PATH}"></script>`;

const PROJECT_DOCUMENTS_PRODUCTION_ENABLED = true;

function productionError() {
  const error = new Error("Pocket Sync production composition failed.");
  error.code = "sync-production-composition-failed";
  return error;
}

function injectedIndex(index, serviceRoot) {
  if (typeof index !== "string" || !index.includes("</body>")) throw productionError();
  return index.replace("</body>", `  ${PRODUCTION_MODULE_TAG.replaceAll("%SERVICE_ROOT%", serviceRoot)}\n</body>`);
}

function validServiceRoot(value) {
  return typeof value === "string" && value.length > 1 && value === value.trim()
    && value.startsWith("/") && !value.startsWith("//") && !value.includes("//")
    && !value.endsWith("/") && !/[:?#\\@%]/.test(value)
    && !value.split("/").some((part, index) => index > 0 && ["", ".", ".."].includes(part));
}

function productionStaticInput(browserRoot, serviceRoot) {
  return Object.freeze({
    browserRoot,
    additionalAssets: Object.freeze([
      LOCAL_MODULE_PATH, ADDITIONAL_MODULE_PATH, RECOVERY_MODULE_PATH, PRODUCTION_BOOTSTRAP_PATH,
      ...surfaceDependencies.scriptsFor("pe").map((asset) => `/${asset}`),
      ...STARLING_BOOTSTRAP_PATHS,
    ]),
    transformIndex(index) { return injectedIndex(index, serviceRoot); },
  });
}

function createProductionReleaseManifest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 2
      || typeof input.browserRoot !== "string" || !validServiceRoot(input.serviceRoot)) throw productionError();
  return createReviewedStaticManifest(productionStaticInput(input.browserRoot, input.serviceRoot));
}

function isApiPath(request, serviceRoot) {
  if (!request || typeof request.url !== "string" || !request.url.startsWith("/") || request.url.startsWith("//")) return false;
  let parsed;
  try { parsed = new URL(request?.url, "https://pocket.invalid"); } catch (_error) { return false; }
  return parsed.pathname === serviceRoot || parsed.pathname.startsWith(`${serviceRoot}/`);
}

function createProductionIntegrationHandler(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).length !== 3
      || typeof input.browserRoot !== "string" || !validServiceRoot(input.serviceRoot)
      || !input.application || typeof input.application.handle !== "function") {
    throw productionError();
  }
  const serveStatic = createReviewedStaticHandler(productionStaticInput(input.browserRoot, input.serviceRoot));
  return async function handle(request, response) {
    if (isApiPath(request, input.serviceRoot)) return input.application.handle(request, response);
    return serveStatic(request, response);
  };
}

function validProjectDocumentsApplication(value) {
  return value === null || value === undefined || (
    value && typeof value === "object" && !Array.isArray(value)
    && ["matches", "handle", "preflight", "close"].every((name) => typeof value[name] === "function")
  );
}

function createProductionRequestHandler(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).some((key) => ![
        "application", "browserRoot", "serviceRoot", "privateAlpha", "projectDocuments",
      ].includes(key))
      || !["application", "browserRoot", "serviceRoot", "privateAlpha"].every((field) => Object.hasOwn(input, field))
      || !validProjectDocumentsApplication(input.projectDocuments)) throw productionError();
  const integrationHandler = createProductionIntegrationHandler({
    application: input.application, browserRoot: input.browserRoot, serviceRoot: input.serviceRoot,
  });
  const privateAlphaHandler = createPrivateAlphaGate({
    accessSecret: input.privateAlpha.accessSecret,
    trustedOrigin: input.privateAlpha.trustedOrigin,
    serviceRoot: input.serviceRoot,
    handler: integrationHandler,
  });
  const projectDocuments = input.projectDocuments || null;
  return async function productionRequestHandler(request, response) {
    if (projectDocuments && projectDocuments.matches(request)) {
      return projectDocuments.handle(request, response);
    }
    return privateAlphaHandler(request, response);
  };
}

function createProductionServer(input) {
  const fields = Object.keys(input || {});
  if (!input || typeof input !== "object" || Array.isArray(input)
      || fields.some((key) => !["application", "browserRoot", "serviceRoot", "listen", "http", "privateAlpha", "projectDocuments", "hostedFictional"].includes(key))
      || !["application", "browserRoot", "serviceRoot", "listen", "privateAlpha"].every((field) => Object.hasOwn(input, field))
      || !input.application || typeof input.application.handle !== "function"
      || typeof input.application.preflight !== "function" || typeof input.application.close !== "function"
      || typeof input.browserRoot !== "string" || typeof input.serviceRoot !== "string"
      || !input.listen || typeof input.listen !== "object"
      || input.listen.host !== "0.0.0.0" || !Number.isSafeInteger(input.listen.port)
      || input.listen.port < 1 || input.listen.port > 65535
      || (input.http !== undefined && (!input.http || typeof input.http.createServer !== "function"))
      || !input.privateAlpha || typeof input.privateAlpha !== "object" || Array.isArray(input.privateAlpha)
      || Object.keys(input.privateAlpha).length !== 2
      || !Object.hasOwn(input.privateAlpha, "accessSecret") || !Object.hasOwn(input.privateAlpha, "trustedOrigin")
      || !validProjectDocumentsApplication(input.projectDocuments)) {
    throw productionError();
  }
  const requestHandler = createProductionRequestHandler({
    application: input.application,
    browserRoot: input.browserRoot,
    serviceRoot: input.serviceRoot,
    privateAlpha: input.privateAlpha,
    ...(input.projectDocuments ? { projectDocuments: input.projectDocuments } : {}),
  });
  const hosted = input.hostedFictional;
  if (hosted && (input.projectDocuments || !/^pocket-we01-fictional(?:-[a-z0-9]+)?\.onrender\.com$/.test(hosted.host)
      || input.privateAlpha.trustedOrigin !== "https://" + hosted.host
      || !/^[a-f0-9]{40}$/.test(hosted.commit) || !Number.isFinite(Date.parse(hosted.expiresAt)))) throw productionError();
  const handler = createProductionSecurityPolicy(hosted ? async (request,response) => {
    // Reject alternate host and expired test deployment before any route.
    if (request.headers.host !== hosted.host || Date.parse(hosted.expiresAt) <= Date.now()) {
      response.statusCode=404; response.setHeader("Cache-Control","no-store"); response.end(); return;
    }
    response.setHeader("X-Pocket-Build",hosted.commit);
    return requestHandler(request,response);
  } : requestHandler);
  const server = (input.http || http).createServer(handler);
  if (!server || typeof server.listen !== "function" || typeof server.close !== "function") throw productionError();
  let started = false;
  let serverMayBeOpen = false;
  let closing = null;
  async function listen() {
    if (started || closing) throw productionError();
    await input.application.preflight();
    if (input.projectDocuments) await input.projectDocuments.preflight();
    try {
      await new Promise((resolve, reject) => {
        const failed = () => { server.off("error", failed); reject(productionError()); };
        server.once("error", failed);
        serverMayBeOpen = true;
        server.listen(input.listen.port, input.listen.host, () => {
          server.off("error", failed);
          resolve();
        });
      });
    } catch (error) {
      await close();
      throw error;
    }
    started = true;
  }
  function closeServer() {
    if (!serverMayBeOpen) return Promise.resolve();
    return new Promise((resolve) => {
      try { server.close(() => resolve()); } catch (_error) { resolve(); }
    });
  }
  function close() {
    if (closing) return closing;
    closing = (async () => {
      await closeServer();
      started = false;
      serverMayBeOpen = false;
      try { await input.application.close(); }
      finally {
        if (input.projectDocuments) await input.projectDocuments.close();
      }
    })();
    return closing;
  }
  return Object.freeze({ listen, close, handler });
}

function createProductionProjectDocuments(input, dependencies = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)
      || typeof input.enabled !== "boolean") throw productionError();
  if (!input.enabled) return null;
  if (!input.environment || typeof input.environment !== "object" || Array.isArray(input.environment)
      || !validServiceRoot(input.serviceRoot)
      || !input.postgres || typeof input.postgres !== "object") throw productionError();
  const createConfig = dependencies.createConfig || createProjectDocumentsConfig;
  const createRuntime = dependencies.createRuntime || createProjectDocumentsRuntime;
  if (typeof createConfig !== "function" || typeof createRuntime !== "function") throw productionError();
  const projectDocumentsConfig = createConfig({ environment: input.environment });
  if (!projectDocumentsConfig || projectDocumentsConfig.mcpRoot === input.serviceRoot) throw productionError();
  return createRuntime({ config: projectDocumentsConfig, postgres: input.postgres });
}

async function startProductionServer() {
  const config = createProductionServerConfig({ environment: process.env });
  const application = createSyncServerApplication(config.runtime);
  const projectDocuments = createProductionProjectDocuments({
    enabled: PROJECT_DOCUMENTS_PRODUCTION_ENABLED && !config.hostedFictional,
    environment: process.env,
    postgres: config.runtime.postgres,
    serviceRoot: config.runtime.serviceRoot,
  });
  const server = createProductionServer({
    application, browserRoot: BROWSER_ROOT, serviceRoot: config.runtime.serviceRoot, listen: config.listen,
    privateAlpha: Object.freeze({
      accessSecret: config.productionShell.alphaAccessSecret,
      trustedOrigin: config.runtime.trustedOrigin,
    }),
    ...(projectDocuments ? { projectDocuments } : {}),
    ...(config.hostedFictional ? {hostedFictional:config.hostedFictional} : {}),
  });
  try {
    await server.listen();
  } catch (error) {
    await server.close();
    throw error;
  }
  const stop = () => { server.close().catch(() => { process.exitCode = 1; }); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return server;
}

if (require.main === module) startProductionServer().catch(() => { process.exitCode = 1; });

module.exports = Object.freeze({
  PROJECT_DOCUMENTS_PRODUCTION_ENABLED,
  createProductionIntegrationHandler,
  createProductionProjectDocuments,
  createProductionReleaseManifest,
  createProductionRequestHandler,
  createProductionServer,
  startProductionServer,
});