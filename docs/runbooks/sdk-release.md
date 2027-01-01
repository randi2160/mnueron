# Release an SDK

Nothing is published automatically. Each release needs the founder's approval.

## Once, before the first release

1. GitHub > Settings > Environments > New: `release`. Add yourself under **Required
   reviewers** and allow only `main`. Without this the workflow publishes without asking.
2. Tell each registry to trust `release-sdk.yml` in `randi2160/mnueron`, environment
   `release`. There is then no password to store or leak.
   - PyPI: project `mnueron` > Publishing > GitHub.
   - npm: the `@mnueron` organisation must exist and be yours first. npm lets you add a
     trusted publisher only to a package that exists, so publish the first version by hand
     with two-factor sign-in.
   - NuGet: reserve the id `Mnueron`, add a trusted publishing policy, and set the GitHub
     variable `NUGET_USER`.
3. Maven Central: prove that you own `mnueron.com` for the group `com.mnueron`. Releases also
   need a signing key. Not in the workflow yet.
4. Go needs no account: a tag `sdks/go/v0.1.0` is the release. A tag can't be taken back.

## Each release

1. The "SDKs" workflow is green on `main`.
2. Raise the version in the package file **and** in the client (`VERSION`), and write what
   changed in `docs/sdk/CHANGELOG.md`. Leaving something out or renaming it is a major version;
   below 1.0 a minor one.
3. Actions > Release an SDK > Run workflow. Look at the package in the `build` job, then approve.
4. In an empty folder: install it from the registry and save and find one made-up memory.

## When a release is bad

Don't delete it: people who pinned it would break, and the version number is used up.

| Registry | Hide the bad version |
| --- | --- |
| PyPI | Project > Releases > Yank |
| npm | `npm deprecate @mnueron/sdk@1.2.3 "Use 1.2.4: reason"` |
| NuGet | Unlist |
| Maven Central | Can't be changed. Release a new version |
| Go | `retract v0.1.0 // reason` in `go.mod`, then a new tag |

Then release a fixed version. If it leaked a secret, replace the secret first.
