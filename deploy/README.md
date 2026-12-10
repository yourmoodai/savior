# Savior CI cache

The organization’s [artifact-store infrastructure module](https://github.com/yourmoodai/artifact-store-action/tree/main/deploy) owns Savior’s S3 cache, KMS key and GitHub OIDC role. Use its maintainer command with the existing external tfvars and state. Keep any local configuration and state in this directory private.
