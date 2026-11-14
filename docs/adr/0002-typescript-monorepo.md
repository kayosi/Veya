# 0002 — TypeScript pnpm monorepo
**Status:** accepted

**Context:** Web and API must share validation schemas and error contract. **Decision:** pnpm workspaces: `apps/api`, `apps/web`, `packages/shared`, `packages/design-tokens`. Workspace packages ship TypeScript source; Next transpiles them, the API bundles them with esbuild. **Consequences:** one language, shared types; native mobile apps (if any) can reuse `shared` and `design-tokens`. No build orchestrator (Turborepo/Nx) yet — add if build times hurt.
