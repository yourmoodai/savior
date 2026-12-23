# Security reporting

Report vulnerabilities privately through
[GitHub vulnerability reporting](https://github.com/yourmoodai/savior/security/advisories/new).
Include the affected Savior and Claude versions, operating system, failure code,
and a minimal synthetic reproduction. Do not include credentials, private
prompts, or private trace exports.

Use public issues for ordinary bugs that do not expose a security problem.
Discuss disclosure and a publication date with the maintainer in the private
report before posting exploit details publicly.

Savior has no published release yet. Supported client versions and artifact
qualification are recorded in [release preparation](docs/releases.md).
Installation success does not establish interception coverage or publisher trust.

## Optional filters

Native filters run with user permissions and receive the entire input. Only test trusted code with synthetic requests. Report unexpected library loading or fallback privately.
