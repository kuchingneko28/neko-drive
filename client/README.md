# Neko Drive — Client

React 19 + Vite + Tailwind 4 frontend. See the [root README](../README.md) for
setup, architecture, and configuration.

```bash
bun run dev     # Vite dev server (proxies /api to the server)
bun run build   # typecheck + production build
bun run test    # unit tests
```

No client-side environment variables are needed. The vault password is entered
at the unlock screen and kept in `sessionStorage` for the current tab.
