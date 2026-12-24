# Maison

The home's digital twin: a 2D plan drawn by hand and its generated 3D view with the real sun, the light estimated per zone and season, readings and comfort, appliance care with QR labels, an inventory and move-in photos. An installable web app, in French.

## Run it

Node.js 24 or later, and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm dev      # http://127.0.0.1:8810
pnpm test     # the tests; also pnpm typecheck and pnpm lint
```

## Your data

The app keeps its data in `data/`, on the machine that runs it. Git ignores that folder. The files in `fixtures/` are invented.

The code's comments cite an internal specification (`SPEC §…`, `ADR`, `wi-…`) that is not part of this repository.
