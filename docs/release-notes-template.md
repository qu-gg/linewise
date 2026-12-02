# Release Notes Template

Use the matching `CHANGELOG.md` version section as the GitHub release body. Keep it short, factual, and tied to the exact merged changes.

```md
## <version>

<one-sentence release summary>. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#<number>](https://github.com/qu-gg/linewise/pull/<number>) — <merged PR title>
- [#<number>](https://github.com/qu-gg/linewise/pull/<number>) — <merged PR title>

### Changes

- <user-visible change, limit, or verification boundary>
```

List every PR whose merge commit is included in the release range. Do not list unmerged issues, draft PRs, private evidence, or generated commit text. The release verifier requires the `### Included PRs` section and at least one merged PR link for the version being released.
