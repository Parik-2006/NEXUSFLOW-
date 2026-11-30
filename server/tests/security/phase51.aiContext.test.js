/**
 * NEXUSFLOW Phase 5.1 — Task 8: AI context security.
 * Revocation during generation, central membership re-check, context
 * minimisation, repository secret exclusions. Mocked provider only.
 */
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startTestEnvironment, makeClient } from "../helpers/testEnv.js";
import { createSecurityWorld, createUser, createWorkspace } from "../helpers/fixtures.js";

let env, req, W, R, Team, Task, providerCalls, providerDelay, providerPrompts;
before(async () => {
  env = await startTestEnvironment();
  process.env.GEMINI_API_KEY = "mock-gemini-key-not-real";
  req = makeClient(env.baseUrl);
  R = await import("../../services/omniRoute.js");
  Team = (await import("../../models/Team.js")).default;
  Task = (await import("../../models/Task.js")).default;
  R.aiDeps.fetch = async (url, init) => {
    providerCalls++;
    providerPrompts.push(String(init?.body || ""));
    if (providerDelay) await new Promise((r) => setTimeout(r, providerDelay));
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ text: "SECRET-GENERATED-ANSWER about the private project." }] } }], usageMetadata: { totalTokenCount: 2 } }), text: async () => "" };
  };
  W = await createSecurityWorld();
});
after(async () => { R?.stopAiBackground(); await env?.stop(); });
beforeEach(async () => { providerCalls = 0; providerDelay = 0; providerPrompts = []; await R.resetAiRoutingState(); });

describe("revocation during generation", () => {
  test("member removed while the provider is generating receives no AI output and no private fallback", async () => {
    const owner = await createUser("Revoke Owner");
    const member = await createUser("Revoke Member");
    const P = await createWorkspace("RV", { owner, members: [[member, "member"]] });
    providerDelay = 800;
    const pending = req("POST", `/api/projects/${P.projectId}/context/query`, { token: member.token, body: { query: "Summarise the private plan" } });
    await new Promise((r) => setTimeout(r, 250));
    await Team.updateOne({ _id: P.teamId }, { $pull: { members: { userId: member.user._id } } });
    const r = await pending;
    assert.ok([403, 404].includes(r.status), `status ${r.status}`);
    assert.ok(!JSON.stringify(r.body).includes("SECRET-GENERATED-ANSWER"));
    assert.ok(!JSON.stringify(r.body).includes("Project RV"), "no deterministic private context either");
  });

  test("central check: OmniRoute discards a result when the scoped user is no longer a member (fresh and cached)", async () => {
    const owner = await createUser("Scope Owner");
    const member = await createUser("Scope Member");
    const P = await createWorkspace("SC", { owner, members: [[member, "member"]] });
    const scope = { userId: member.id, teamId: P.teamId };
    const ok = await R.omniRouteGenerate({ prompt: "hello", scope, cache: { input: "q1" } });
    assert.equal(ok.status, "ok");
    await Team.updateOne({ _id: P.teamId }, { $pull: { members: { userId: member.user._id } } });
    const cachedAfter = await R.omniRouteGenerate({ prompt: "hello", scope, cache: { input: "q1" } });
    assert.equal(cachedAfter.status, "access_revoked");
    assert.equal(cachedAfter.content, null);
    const fresh = await R.omniRouteGenerate({ prompt: "other", scope });
    assert.equal(fresh.status, "access_revoked");
    assert.equal(await R.scopeStillAuthorized({ userId: owner.id, teamId: P.teamId }), true);
  });

  test("outsider cannot obtain AI context for a workspace (rejected before any provider call)", async () => {
    const r = await req("POST", `/api/projects/${W.A.projectId}/context/query`, { token: W.outsider.token, body: { query: "x" } });
    assert.ok([403, 404].includes(r.status));
    assert.equal(providerCalls, 0);
  });
});

describe("context minimisation", () => {
  test("prompts never contain password hashes, other users' e-mails or token-like secrets", async () => {
    const owner = await createUser("Minimal Owner");
    const P = await createWorkspace("MN", { owner });
    await Task.create({ teamId: P.teamId, projectId: P.projectId, title: "Rotate keys", description: "old key ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123 and AKIAABCDEFGHIJKLMNOP leaked" });
    const r = await req("POST", `/api/projects/${P.projectId}/context/query`, { token: owner.token, body: { query: "What should we rotate?" } });
    assert.equal(r.status, 200);
    assert.equal(providerCalls, 1);
    const sent = providerPrompts.join("\n");
    assert.ok(!/\$2[aby]\$\d\d\$/.test(sent), "no bcrypt hashes");
    assert.ok(!sent.includes(owner.user.email), "no account e-mail");
    assert.ok(!sent.includes("ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123"), "GitHub token redacted");
    assert.ok(!sent.includes("AKIAABCDEFGHIJKLMNOP"), "AWS key redacted");
    assert.ok(/untrusted/i.test(sent), "retrieved content is delimited as untrusted");
  });
});

describe("repository secret exclusions", () => {
  test("credential, auth-database and backup files are never indexed; source files are", async () => {
    const { isSecretOrBinary } = await import("../../services/repositoryIndexingService.js");
    for (const p of [".env", "config/.env.production", "deploy/id_rsa", "certs/server.pem", ".netrc", ".git-credentials", ".pgpass",
      "secrets.yaml", "config/secret.prod.json", "vault.kdbx", "release.keystore", "infra/terraform.tfstate", "kubeconfig-prod",
      "backup/users.sql", "data/app.sqlite", "db/prod.dump", "old/settings.bak", ".aws/credentials", "node_modules/x/index.js"]) {
      assert.equal(isSecretOrBinary(p), true, p);
    }
    for (const p of ["src/app.ts", "README.md", "server/routes/secretsRoutes.js", "docs/database.md"]) {
      assert.equal(isSecretOrBinary(p), false, p);
    }
  });
});
