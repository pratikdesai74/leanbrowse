# Releasing to npm

The package name `leanbrowse` is free on npm (checked 2026-12-10).

One-time setup:

```sh
npm login        # opens the browser; use your npm account (create one at npmjs.com/signup)
```

Each release:

```sh
git checkout main && git pull
npm version patch            # or minor / major; creates a commit and a tag
npm publish --access public  # prepublishOnly builds and runs the smoke tests first
git push --follow-tags
```

After the first publish, users can run it with no clone:

```sh
claude mcp add leanbrowse -- npx -y leanbrowse
```
