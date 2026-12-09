output "bucket_name" {
  description = "Name of the S3 artifact store bucket (set as ARTIFACT_STORE_BUCKET)."
  value       = aws_s3_bucket.artifact_store.id
}

output "bucket_arn" {
  description = "ARN of the S3 artifact store bucket."
  value       = aws_s3_bucket.artifact_store.arn
}

output "org_role_arn" {
  description = "ARN of the org-wide OIDC IAM role (set as ARTIFACT_STORE_ROLE_ARN when using single-role mode)."
  value       = length(aws_iam_role.org_artifact_store) > 0 ? aws_iam_role.org_artifact_store[0].arn : null
}

output "repo_role_arns" {
  description = "Map of repository name to OIDC IAM role ARN (when repositories list is non-empty)."
  value       = { for k, role in aws_iam_role.repo_artifact_store : k => role.arn }
}
