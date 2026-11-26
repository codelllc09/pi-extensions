# pi-extensions

Monorepo for [Pi](https://pi.dev) extensions. Each package under
`packages/` is an independent npm package with its own version and
changelog.

| Package | What |
|---|---|
| [`pi-img-paste`](packages/pi-img-paste) | image paste: `[figN]` labels, figure chips, thumbnails, in-terminal viewer |

## Rules

- Packages never import each other: Pi loads each package with its own
  module root. Share code by publishing it as a package.
- Each package lists the host packages it imports under `peerDependencies`.

## Develop

```bash
npm install
npm run check        # typecheck + tests for every package
```

## Release

Publishing runs on GitHub Actions with OIDC; there is no npm token. Bump
the package version (and the lockfile), commit, then push one tag per
package, named after its directory:

```text
pi-img-paste@v0.1.0
```

## License

MIT
