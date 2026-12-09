# CI Artifact Store Infrastructure (OpenTofu)

This directory contains a generic, parameterized OpenTofu module that provisions:

- An encrypted, private S3 bucket for GitHub Actions artifact caching (`SSE-S3`, Block Public Access, versioning disabled).
- A lifecycle rule expiring cached objects after `expiration_days` (default `30` days) and aborting incomplete multipart uploads after `1` day.
- GitHub OIDC IAM role(s) trusting `token.actions.githubusercontent.com` with least-privilege S3 access (`GetObject`, `PutObject`, `AbortMultipartUpload`, `ListBucket`).

## Security & Operational Rules

- **No secrets or account-specific values in git**: `deploy/*.tfvars` (other than `terraform.tfvars.example`), `.terraform/`, `tfplan`, and `*.tfstate*` are gitignored.
- **No CI applies**: CI only runs `tofu fmt -check`, `tofu validate`, and `tflint`. Applies are executed manually by a maintainer from a local workstation via `deploy/scripts/apply.sh`.
- **Strict PR boundary**: Pull requests touching `deploy/` cannot modify any non-`deploy/` files in the same PR.

## Local Usage

```bash
cp deploy/terraform.tfvars.example deploy/local.tfvars
# Edit deploy/local.tfvars with real values (gitignored)
./deploy/scripts/apply.sh
```

After applying, configure the printed outputs (`bucket_name`, `org_role_arn`) as GitHub organization Actions variables:
- `ARTIFACT_STORE_BUCKET`
- `ARTIFACT_STORE_ROLE_ARN`
