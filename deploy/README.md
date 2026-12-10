# Savior CI cache

Savior’s cache already uses a dedicated KMS key and S3 Bucket Keys. The
organization owns the OpenTofu module. Use its maintainer command with the
existing private tfvars file and state for future changes.
[Module and maintainer command at the migration revision](https://github.com/yourmoodai/artifact-store-action/tree/590bc49a5bb0afa63d04d61357cb68add2156fce/deploy)

## Migrating an older SSE-S3 store

Pause cache writers and let active uploads finish. Back up the original tfvars
and the adjacent `<tfvars-path>.<account>.<region>.tfstate` together. From the
linked checkout, select that account’s `AWS_PROFILE` and `AWS_REGION`, then
run `deploy/bin/apply.sh /absolute/path/to/existing.tfvars`. Keep the original
repository list, role prefix and OIDC provider ownership setting.

Review the plan before confirming. The bucket, role ARNs and any managed OIDC
provider must be preserved. The expected changes add a KMS key, grant each
writer `kms:GenerateDataKey` and `kms:Decrypt` through S3 for this bucket, and
update default encryption in place. Stop if an existing resource would be
created again, replaced or destroyed.

After applying, use the writer role to save and restore a fresh cache entry.
Check its `HeadObject` response for `aws:kms`, the module’s `kms_key_arn` and
`BucketKeyEnabled: true` before resuming ordinary uploads. Existing objects
keep their encryption until they expire or are copied with the new key.
