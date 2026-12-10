/**
 * NEXUSFLOW Phase 5.1 — Task 10: methodology availability end to end through
 * the real API (team creation, project creation, registry endpoint) in every
 * release mode. Classic and Waterfall are always available; Scrum only with
 * SCRUM_PRODUCTION_ENABLED in production; Kanban and Hybrid never in
 * production, even if ENABLE_EXPERIMENTAL_METHODOLOGIES is set.
 */
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startTestEnvironment, makeClient } from "../helpers/testEnv.js";
import { createUser } from "../helpers/fixtures.js";

const KEYS = ["NODE_ENV", "METHODOLOGY_RELEASE_CHANNEL", "SCRUM_PRODUCTION_ENABLED", "ENABLE_EXPERIMENTAL_METHODOLOGIES"];
let env, req, owner, saved;
const description = Array.from({ length: 40 }, (_, i) =>
  `Requirement ${i + 1}: the platform shall let students plan coursework milestones, assign owners and track progress.`).join(" ");

before(async () => {
  env = await startTestEnvironment();
  req = makeClient(env.baseUrl);
  owner = await createUser("Methodology Owner");
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
});
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
after(async () => { await env?.stop(); });

function mode(vars) {
  for (const k of KEYS) delete process.env[k];
  process.env.NODE_ENV = "test";
  Object.assign(process.env, vars);
}
let n = 0;
const createTeam = (methodology) => req("POST", "/api/teams", {
  token: owner.token,
  body: { name: `Gate ${methodology} ${++n}`, methodology, projectTitle: `Gate project ${n}`, projectDescription: description },
});

const MODES = [
  { label: "production channel", vars: { METHODOLOGY_RELEASE_CHANNEL: "production" },
    expect: { CLASSIC: true, WATERFALL: true, SCRUM: false, KANBAN: false, HYBRID: false } },
  { label: "production + experimental flag (must not unlock)", vars: { METHODOLOGY_RELEASE_CHANNEL: "production", ENABLE_EXPERIMENTAL_METHODOLOGIES: "true" },
    expect: { CLASSIC: true, WATERFALL: true, SCRUM: false, KANBAN: false, HYBRID: false } },
  { label: "production + SCRUM_PRODUCTION_ENABLED", vars: { METHODOLOGY_RELEASE_CHANNEL: "production", SCRUM_PRODUCTION_ENABLED: "true", ENABLE_EXPERIMENTAL_METHODOLOGIES: "true" },
    expect: { CLASSIC: true, WATERFALL: true, SCRUM: true, KANBAN: false, HYBRID: false } },
  { label: "default channel, no flags", vars: {},
    expect: { CLASSIC: true, WATERFALL: true, SCRUM: false, KANBAN: false, HYBRID: false } },
  { label: "non-production + experimental", vars: { ENABLE_EXPERIMENTAL_METHODOLOGIES: "true" },
    expect: { CLASSIC: true, WATERFALL: true, SCRUM: true, KANBAN: true, HYBRID: true } },
];

for (const m of MODES) {
  test(`team creation gates — ${m.label}`, async () => {
    mode(m.vars);
    for (const [methodology, allowed] of Object.entries(m.expect)) {
      const r = await createTeam(methodology);
      if (allowed) assert.ok(r.status === 200 || r.status === 201, `${methodology} expected allowed, got ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      else {
        assert.equal(r.status, 403, `${methodology} expected 403, got ${r.status}`);
        assert.equal(r.body.error, "METHODOLOGY_UNAVAILABLE");
      }
    }
  });
}

test("NODE_ENV=production alone is treated as the production channel", async () => {
  mode({ NODE_ENV: "production", ENABLE_EXPERIMENTAL_METHODOLOGIES: "true" });
  for (const m of ["KANBAN", "HYBRID", "SCRUM"]) assert.equal((await createTeam(m)).status, 403, m);
  assert.ok([200, 201].includes((await createTeam("CLASSIC")).status));
});

test("final release configuration: NODE_ENV=production + SCRUM_PRODUCTION_ENABLED=true (no channel variable)", async () => {
  mode({ NODE_ENV: "production", SCRUM_PRODUCTION_ENABLED: "true", ENABLE_EXPERIMENTAL_METHODOLOGIES: "true" });
  for (const m of ["CLASSIC", "WATERFALL", "SCRUM"]) assert.ok([200, 201].includes((await createTeam(m)).status), m);
  for (const m of ["KANBAN", "HYBRID"]) {
    const r = await createTeam(m);
    assert.equal(r.status, 403, m); assert.equal(r.body.error, "METHODOLOGY_UNAVAILABLE");
  }
  // A development channel value copied from a local .env must not unlock Kanban/Hybrid in production.
  mode({ NODE_ENV: "production", SCRUM_PRODUCTION_ENABLED: "true", METHODOLOGY_RELEASE_CHANNEL: "development", ENABLE_EXPERIMENTAL_METHODOLOGIES: "true" });
  for (const m of ["KANBAN", "HYBRID"]) assert.equal((await createTeam(m)).status, 403, `${m} with stray development channel`);
});

test("registry endpoint reports the same availability the API enforces (production)", async () => {
  mode({ METHODOLOGY_RELEASE_CHANNEL: "production", ENABLE_EXPERIMENTAL_METHODOLOGIES: "true" });
  const r = await req("GET", "/api/methodologies");
  assert.equal(r.status, 200);
  const reg = r.body.registry;
  assert.ok(reg && typeof reg === "object", "registry present");
  for (const [id, allowed] of Object.entries({ CLASSIC: true, WATERFALL: true, SCRUM: false, KANBAN: false, HYBRID: false })) {
    assert.ok(reg[id], `${id} listed`);
    assert.equal(reg[id].allowNewProjects, allowed, id);
  }
  const flat = JSON.stringify(r.body);
  assert.ok(flat.includes("CLASSIC") && flat.includes("WATERFALL"));
});

test("unknown methodology is rejected (400), never silently defaulted", async () => {
  mode({});
  const r = await createTeam("SPIRAL");
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "INVALID_METHODOLOGY");
});
