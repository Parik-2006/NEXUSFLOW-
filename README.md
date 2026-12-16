<p align="center"><img src="client/assets/branding/nexusflow-logo-app-512.webp" width="160" alt="NEXUSFLOW logo"></p>

# 🚀 NexusFlow – AI Powered Agile Project Management System

> **An Intelligent Project Management Platform powered by AI and Design & Analysis Algorithms.**  
> *Built for Smart Project Planning, Task Scheduling, Team Collaboration, and Project Intelligence.*

---

# 📖 Project Objective

Managing software projects manually becomes difficult as project size grows. Traditional project management tools require users to create tasks, prioritize work, coordinate teammates, and track progress manually.

**NexusFlow** combines Artificial Intelligence with Design & Analysis of Algorithms (DAA) to simplify project planning, task management, team collaboration, sprint planning, dependency management, and project monitoring.

**Problem.** Planning work by hand (prioritising, ordering dependencies, fitting sprints, assigning people) is slow and inconsistent, and "AI assistants" alone give unverifiable answers.

**Solution.** NexusFlow computes the planning decisions with deterministic, tested algorithms (priority scoring, dependency ordering, sprint selection, assignment) and uses free-tier AI only for language tasks (task drafting, Q&A, summaries) — every AI output is validated, labelled with its provenance, and optional.

---

# 🏗️ System Workflow

<p align="center">
<img src="images/workflow-version3.0.png" width="100%">
</p>

The workflow takes a project from idea to execution through planning, task creation, team collaboration, sprint management, and continuous monitoring.  
AI assists users with project understanding and recommendations, while deterministic DAA algorithms handle optimization and structured decision-making.  
Real-time synchronization keeps tasks, teams, chats, notifications, and project activity consistent for everyone.

---

# 🏛️ System Architecture

<p align="center">
<img src="images/architecture-version3.0.png" width="100%">
</p>

NexusFlow uses a React Native + Expo frontend connected to a Node.js + Express backend and MongoDB database.  
Socket.IO provides real-time collaboration, while authentication, project services, DAA algorithms, GitHub integration, and AI services operate through the backend.  
AI requests are routed through the zero-cost OmniRoute layer with free-provider routes and deterministic fallback support.

---

# ⚙️ DAA Algorithms Used

| Algorithm | Purpose |
|------------|---------|
| 🟢 Greedy Algorithm | Calculates and ranks task priority |
| 🟠 0/1 Knapsack | Selects valuable tasks within sprint capacity |
| 🔵 DFS | Detects dependency cycles |
| 🔵 BFS | Determines dependency levels and execution waves |
| 🟣 Topological Sort | Generates dependency-aware execution order |
| 🟣 Branch & Bound | Finds suitable team-member/task assignments |
| 🟡 Merge Sort | Provides efficient task ordering |
| 🔍 Boyer–Moore–Horspool | Enables fast task searching |
| 🧮 Kahn / Execution Waves | Deterministic topological order and parallel dependency levels |

Formulas, complexity, guarantees and benchmarks: [`docs/DAAIntegration.md`](docs/DAAIntegration.md).

# 🧭 Methodology Support

| Methodology | Availability |
|---|---|
| Classic | Available |
| Waterfall | Available (phase gates, artifact approval, plan lifecycle) |
| Scrum | Available (enabled in production with `SCRUM_PRODUCTION_ENABLED=true`) |
| Kanban | Feature-gated (development channel only) |
| Hybrid | Experimental, hidden in production |

---

# 🌍 Key Features

### 🤖 AI & Project Assistance
- AI project understanding
- Intelligent task generation
- AI-assisted recommendations
- Project-aware Copilot
- AI sprint retrospective
- Historical learning and recommendations
- AI & dataset resource discovery

### 👥 Team & Collaboration
- Google OAuth authentication
- Email/password authentication
- Forgot-password flow (needs an e-mail transport; not configured in the free-tier production deployment)
- Team invitations
- Role-based team management
- Verified member skills
- Skill quizzes and badges
- Team skill graph and skill-gap detection
- Global Chat
- Private Team Chat
- Real-time notifications

### 📋 Project Management
- Workspace creation and management
- Interactive step-by-step tutorials for Classic, Waterfall and Scrum workspaces (opened after project creation, reopen with **Guide**)
- Task creation and tracking
- Task priority scoring
- Sprint planning
- Dependency graph
- Analytics dashboard
- Team Health monitoring
- Risk Intelligence
- Decision and opinion tracking

### 🔗 Development Integration
- GitHub repository integration
- Commit / PR / issue activity
- Project activity tracking
- Development progress signals

# 🛠️ Technology Stack

| Layer | Technology |
|-------|------------|
| Frontend | Expo SDK 58 · React 19.3 · React Native 0.88 · Expo Router · TypeScript 6 |
| Web | React Native Web |
| Backend | Node.js + Express |
| Real-Time | Socket.IO 4.8 (+ MongoDB adapter for multiple instances) |
| Database | MongoDB ≥ 4.4 (replica set) + Mongoose 9 |
| Authentication | JWT + Google OAuth |
| AI | OmniRoute → verified free tiers only (Gemini, Groq, OpenRouter `:free`); fail-closed zero-cost policy |
| Repository Integration | GitHub |
| Frontend Deployment | Vercel |
| Backend Deployment | Render |
| Database Hosting | MongoDB Atlas |

---

# 🧪 Installation & Testing

See [`RUN.md`](RUN.md). In short: `cd server && npm ci && npm run verify` and `cd client && npm ci && npx tsc --noEmit && npm test`. All automated tests run on isolated in-memory databases with mocked AI providers. CI: `.github/workflows/`.

# 📚 Documentation

| Document | Content |
|---|---|
| [`MD FILES/NEXUSFLOW_RELEASE_HANDOVER.md`](MD%20FILES/NEXUSFLOW_RELEASE_HANDOVER.md) | **Final release status**: production commit, deployment, migrations, acceptance, open risks, repository layout |
| [`MD FILES/NEXUSFLOW_PHASE_5_1_VERIFICATION_LEDGER.md`](MD%20FILES/NEXUSFLOW_PHASE_5_1_VERIFICATION_LEDGER.md) | Every verification command, commit and result |
| [`docs/Architecture.md`](docs/Architecture.md) | Current architecture, modules, distributed coordination |
| [`docs/DAAIntegration.md`](docs/DAAIntegration.md) | DAA formulas, complexity, guarantees, benchmarks |
| [`SECURITY.md`](SECURITY.md) | Security controls, vulnerability status, reporting |
| [`MD FILES/NEXUSFLOW_DEPLOYMENT_AND_MIGRATION_GUIDE.md`](MD%20FILES/NEXUSFLOW_DEPLOYMENT_AND_MIGRATION_GUIDE.md) | Environment, migrations, release and rollback |
| [`MD FILES/NEXUSFLOW_FINAL_RELEASE_ACCEPTANCE_AUDIT.md`](MD%20FILES/NEXUSFLOW_FINAL_RELEASE_ACCEPTANCE_AUDIT.md) | Release gates, D-1…D-36 re-verification, readiness verdicts (Phase 5.1) |
| [`MD FILES/NEXUSFLOW_RELEASE_CHECKLIST.md`](MD%20FILES/NEXUSFLOW_RELEASE_CHECKLIST.md) | Operator release checklist |
| [`MD FILES/NEXUSFLOW_FINAL_ENGINEERING_AUDIT.md`](MD%20FILES/NEXUSFLOW_FINAL_ENGINEERING_AUDIT.md) | Phase 5 feature status and D-1…D-36 baseline |
| [`MD FILES/README.md`](MD%20FILES/README.md) | Index of current documents; historical material in `MD FILES/archive/` |

# 🚀 Deployment Status & Limitations

- **Live:** frontend on Vercel (`nexusflow-eta.vercel.app`, `/api` proxied to the backend), backend on a single Render instance, database on MongoDB Atlas, all on free tiers. Phase 5.1 functional production acceptance is complete (Google and e-mail sign-in, GitHub connection, Classic / Waterfall / Scrum, DAA planning, real-time collaboration, free-tier AI).
- **Open security items** (see [`SECURITY.md`](SECURITY.md)): previously shared credentials have not yet been rotated, and the application's database user has broader privileges than it needs. Public-production security is therefore **not certified** until both are resolved.
- AI features depend on free-tier provider availability; deterministic features never do. No paid AI is ever called.
- The free Render instance sleeps when idle, so the first request after a pause is slow.
- Password recovery by e-mail is unavailable (no e-mail transport). Native Android/iOS Google sign-in has not been verified on devices.
- Kanban and Hybrid stay disabled in production.

# 🌿 Repository Layout

| Branch | Content |
|---|---|
| `main` | Final production code (deployed automatically by Vercel and Render) |
| `version4.0` | Identical to `main` (final release line) |
| `version3.0`, `version2.0` | Earlier releases, unchanged |

Earlier working branches were retired after a verified backup; their tips are preserved as `archive/*` tags. Release tags: `phase5.1-final-07bcd7b` (Phase 5.1 freeze) and `rv-*` (release-validation runs).

# 📜 License

This project is developed for **RV College of Engineering** as part of the **Design and Analysis of Algorithms Laboratory (DAA EL)**.

---

# ⭐ NexusFlow

**Plan smarter. Collaborate better. Execute together.**
